/* ============================================================
 * 建模 App · 属性面板「纹理生成」页（md-view-render）
 *
 * 页内按三步流程排：① 渲染模型结构（多视图预览，参数折叠段默认收起）
 * ② AI 生成上色（Tripo 生图） ③ 纹理生成（区块在 model-desk，宿主 #mdTexHost）。
 *
 * 与「视图工坊」（apps/multiview）共用：
 *   - js/view-settings.js  参数表 / 默认值 / 校验 / 存档 / renderOpts
 *   - js/model3d.js        Model3D.viewGrid 渲染核
 * 两边的配置参数、缩略图算法、导出结果完全一致，并且读写同一个存档 key
 * （ViewSettings.SET_KEY）：任意一边改参数，另一边立即收到内存广播并跟上。
 *
 * 本文件只负责属性面板里的这一块 UI 与调度，且与建模 App 的文档解耦：
 *   getSource()  由外壳注入，返回当前网格对象的 GLB dataURL
 *   saveToLib()  由外壳注入，把 PNG 写进资产库
 * 它不读 window.MV.state，也不碰 MV 的 DOM。
 * ============================================================ */
(function (global) {
  'use strict';

  var VS = global.ViewSettings;
  if (!VS) throw new Error('md-view-render.js 必须在 view-settings.js 之后加载');

  var KEY = VS.SET_KEY;
  var LABELS = {
    gap: '间距', margin: '留白', lineWidth: '线宽',
    wire: '线框', wireAngle: '角度线框', wireAngleDeg: '折角阈值',
    creaseScale: '线宽倍数', creaseTaper: '渐细', creaseColor: '结构线色',
    uvEdge: 'UV 描边', uvIsland: 'UV 岛色', outline: '外轮廓',
    depthEdge: '深度描边', depthEdgeThresh: '深度差',
    depthGray: '深度灰', depthGrayRange: '深度范围', depthGrayBg: '远景色',
    grade: '后期处理', gradeSat: '饱和度', gradeContrast: '对比度', gradeBright: '亮度',
    bg: '背景', bgColor: '背景色', labels: '视图标签'
  };
  /* 显示区的勾选项顺序（与视图工坊的图层含义一致，但这里只做开关） */
  var TOGGLES = ['wire', 'wireAngle', 'uvEdge', 'uvIsland', 'outline',
    'depthEdge', 'depthGray', 'grade', 'bg', 'labels'];

  var settings = null;
  var active = null;               // { host, ctx, cacheKey }
  var cache = Object.create(null); // cacheKey -> viewGrid 结果
  var last = null;                 // { pass, out }
  var busy = '';                   // '' | 'preview' | 'export' | 'lib'
  var err = '';
  var log = '';
  var seq = 0;
  var timer = 0;
  var running = false;
  var dirty = false;
  var saveTimer = 0;
  var overlay = null;
  /* 纹理生成三步流程：① 渲染模型结构（预览 + 参数折叠）② AI 生成上色 ③ 纹理生成（在 model-desk）。
   * 参数折叠段默认全部收起，页面上先看到三步流程，需要调参数再展开。 */
  var ui = { views: false, canvas: false, show: false, layers: false, export: false, gen: true };
  /* Tripo 生图（着色效果）：图1 = 当前渲染视图的彩色输出，自动作为第一张参考；
   * 用户可改写提示词、再补最多 2 张参考图（原画 / 设定）。固定 1:1、只要 1 张。
   * 结果只在本面板预览，可存入图库 / 下载，不写进模型文档。
   * 站点固定走国际版（studio.tripo3d.ai），与 Tripo 工坊 App 的「生图」一致：
   * 浏览器由本地助手驱动，页面没就绪时先调 /login 打开并等登录完成。 */
  var GEN_SITE = 'https://studio.tripo3d.ai/?openagi_embed=1';
  var gen = { prompt: '', refs: [], model: '', count: 1, busy: false, outs: [], out: '', err: '', log: '' };
  var genConn = { state: 'unknown', text: '检测中…', ready: false, checked: 0, busy: false };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function S() { return settings.state; }
  function byKey(k) {
    for (var i = 0; i < VS.FIELDS.length; i++) if (VS.FIELDS[i].k === k) return VS.FIELDS[i];
    return null;
  }
  function ensureSettings() {
    if (settings) return settings;
    settings = VS.createSettings({ key: KEY });
    settings.load();
    /* 视图工坊那边改了参数：把新配置灌进来，刷新控件与预览。
     * src === settings 表示这次广播是自己发起的，不用回灌。 */
    if (VS.watch) {
      VS.watch(KEY, function (d, src) {
        if (!settings || src === settings) return;
        settings.apply(d);
        if (active) { paint(); paintPreview(); schedule(160); }
      });
    }
    return settings;
  }
  /* ?nostore=1 只禁写：不落盘，但仍广播给同页的另一边，保证「共用配置」成立 */
  function persist() {
    if (!settings) return;
    if (typeof STORE_SYNC_OFF !== 'undefined' && STORE_SYNC_OFF) settings.publish();
    else settings.save();
  }
  function cacheKey() {
    if (!active) return '';
    return active.ctx.nodeId + ':' + (active.ctx.rev == null ? '' : active.ctx.rev);
  }
  function currentOut() {
    var k = cacheKey();
    return (k && cache[k]) || null;
  }

  /* ---------------- 控件 ---------------- */

  function segHtml(attr, items, cur) {
    return '<div class="md-rv-seg">' + items.map(function (it) {
      return '<button type="button" class="md-rv-sb' + (String(it.k) === String(cur) ? ' on' : '') +
        '" data-md-rv="' + attr + '" data-v="' + esc(it.k) + '" title="' + esc(it.t || it.n) + '">' + esc(it.n) + '</button>';
    }).join('') + '</div>';
  }

  function rangeRow(k) {
    var f = byKey(k), s = S();
    if (!f) return '';
    var scale = f.scale || 1;
    var min = Math.round(f.min * scale), max = Math.round(f.max * scale);
    var val = Math.round(s[k] * scale);
    var step = f.int && scale === 1 ? 1 : 1;
    return '<label class="md-rv-range" title="' + esc(LABELS[k] || k) + '">' +
      '<span>' + esc(LABELS[k] || k) + '</span>' +
      '<input type="range" data-md-rv="range" data-k="' + k + '" data-scale="' + scale + '"' +
        ' min="' + min + '" max="' + max + '" step="' + step + '" value="' + val + '">' +
      '<output data-md-rv-out="' + k + '">' + esc(f.txt ? f.txt(s[k]) : s[k]) + '</output>' +
      '</label>';
  }

  function colorRow(k) {
    var s = S();
    return '<label class="md-rv-color"><span>' + esc(LABELS[k] || k) + '</span>' +
      '<input type="color" data-md-rv="color" data-k="' + k + '" value="' + esc(s[k]) + '"></label>';
  }

  function checkChip(k) {
    var s = S();
    return '<label class="md-rv-chk"><input type="checkbox" data-md-rv="check" data-k="' + k + '"' +
      (s[k] ? ' checked' : '') + '><span>' + esc(LABELS[k] || k) + '</span></label>';
  }

  function subParams(k) {
    if (k === 'wireAngle') return rangeRow('wireAngleDeg') + rangeRow('creaseScale') + rangeRow('creaseTaper') + colorRow('creaseColor');
    if (k === 'depthEdge') return rangeRow('depthEdgeThresh');
    if (k === 'depthGray') return rangeRow('depthGrayRange') + colorRow('depthGrayBg');
    if (k === 'grade') return rangeRow('gradeSat') + rangeRow('gradeContrast') + rangeRow('gradeBright');
    if (k === 'bg') return colorRow('bgColor');
    return '';
  }

  function viewsHtml() {
    var s = S();
    var chips = VS.VIEW_ORDER.map(function (k) {
      return '<button type="button" class="md-rv-chip' + (s.views.indexOf(k) >= 0 ? ' on' : '') +
        '" data-md-rv="view" data-v="' + k + '">' + esc(VS.viewName(k)) + '</button>';
    }).join('');
    var presets = VS.PRESETS.map(function (p) {
      return '<button type="button" class="md-rv-pre" data-md-rv="preset" data-v="' + p.k + '">' + esc(p.n) + '</button>';
    }).join('');
    return '<div class="md-rv-views">' +
      '<div class="md-rv-chips">' + chips + '</div>' +
      '<div class="md-rv-presets">' + presets + '</div>' +
      '<div class="md-rv-count">' + esc(VS.countLabel(s.views.length)) + '</div>' +
      '</div>';
  }

  function canvasHtml() {
    var s = S();
    return segHtml('cam', VS.CAMS, s.cam) +
      segHtml('mode', VS.MODES, s.mode) +
      '<div class="md-rv-grid2">' + segHtml('cols', VS.COLS, s.cols) +
        '<div class="md-rv-seg"><button type="button" class="md-rv-sb' + (s.compact ? ' on' : '') +
          '" data-md-rv="compact" data-v="' + (s.compact ? 0 : 1) + '" title="矩形格子铺满正方形画布">紧凑</button></div>' +
      '</div>' +
      rangeRow('gap') + rangeRow('margin') + rangeRow('lineWidth');
  }

  function showHtml() {
    var s = S();
    return '<div class="md-rv-checks">' + TOGGLES.map(function (k) {
      return '<div class="md-rv-chkcell' + (s[k] ? ' on' : '') + '">' + checkChip(k) +
        (subParams(k) ? '<div class="md-rv-sub">' + subParams(k) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
  }

  function layersHtml() {
    var s = S();
    var arr = s.layerOrder || [];
    var display = arr.slice().reverse();
    var rows = display.map(function (k) {
      var meta = VS.LAYER_META[k];
      if (!meta) return '';
      var on = meta.f ? !!s[meta.f] : true;
      var fixed = !!meta.fixed;
      var op = Math.round(Number(s.opacity && s.opacity[k]) || 0);
      return '<div class="md-rv-lrow' + (on ? '' : ' off') + '">' +
        '<span class="md-rv-ltag">' + esc(meta.tag || '') + '</span>' +
        '<span class="md-rv-lname" title="' + esc(meta.d || '') + '">' + esc(meta.n) + '</span>' +
        '<input type="range" class="md-rv-lop" data-md-rv="opacity" data-k="' + k + '" min="0" max="100" value="' + op + '">' +
        '<output data-md-rv-opout="' + k + '">' + op + '%</output>' +
        '<button type="button" class="md-rv-lbtn" data-md-rv="lup" data-k="' + k + '"' + (fixed ? ' disabled' : '') + ' title="上移">↑</button>' +
        '<button type="button" class="md-rv-lbtn" data-md-rv="ldn" data-k="' + k + '"' + (fixed ? ' disabled' : '') + ' title="下移">↓</button>' +
        '</div>';
    }).join('');
    return '<div class="md-rv-layers">' + rows + '</div>' +
      '<div class="md-rv-note">上层显示在前；背景固定在底部、后期处理固定在顶部。滑条是每层不透明度。</div>';
  }

  function cellsHtml() {
    var o = currentOut() || (last && last.pass === 'color' ? last.out : null);
    if (!o || !o.cells || !o.cells.length) return '';
    return '<div class="md-rv-cells">' + o.cells.map(function (c, i) {
      return '<button type="button" class="md-rv-cell" data-md-rv="cell" data-i="' + i + '" title="下载「' + esc(c.name) + '」">' +
        esc(c.name) + '</button>';
    }).join('') + '</div>';
  }

  function exportHtml() {
    var s = S();
    return segHtml('exSize', VS.EX_SIZES.map(function (n) { return { k: n, n: String(n) }; }), s.exSize) +
      segHtml('exGap', VS.EX_GAPS.map(function (n) { return { k: n, n: String(n) }; }), s.exGap) +
      '<div class="md-rv-actions">' +
        '<button type="button" class="md-rv-btn primary" data-md-rv="export" data-pass="color">导出彩色</button>' +
        '<button type="button" class="md-rv-btn" data-md-rv="export" data-pass="depth">深度图</button>' +
        '<button type="button" class="md-rv-btn" data-md-rv="export" data-pass="mask">遮罩图</button>' +
      '</div>' +
      '<div class="md-rv-actions">' +
        '<button type="button" class="md-rv-btn" data-md-rv="preview-xl">导出预览</button>' +
        '<button type="button" class="md-rv-btn" data-md-rv="lib">存入图库</button>' +
        '<button type="button" class="md-rv-btn" data-md-rv="reset">恢复默认参数</button>' +
      '</div>' +
      cellsHtml();
  }

  /* ---------------- Tripo 生图（着色效果） ---------------- */

  /* 本地助手请求：优先用全局 tripoWebFetch（带统一超时与报错文案），没有就自己拼 */
  function genFetch(pathname, opts, ms) {
    if (typeof tripoWebFetch === 'function') return tripoWebFetch(pathname, opts, ms);
    var base = (typeof TRIPO_WEB_BASE !== 'undefined' && TRIPO_WEB_BASE) || 'http://127.0.0.1:8790';
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms || 8000) : 0;
    return fetch(base + pathname, Object.assign(ctrl ? { signal: ctrl.signal } : {}, opts || {}))
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          if (!r.ok) throw new Error((d && d.message) || ('HTTP ' + r.status));
          return d || {};
        });
      })
      .finally(function () { if (timer) clearTimeout(timer); });
  }

  function genConnHtml() {
    var cls = genConn.state === 'ready' ? ' ok'
      : (genConn.state === 'login' || genConn.state === 'warn') ? ' warn' : '';
    return '<div class="md-gen-conn' + cls + '">' +
      '<span class="md-gen-dot"></span>' +
      '<span class="md-gen-conn-t">国际站 · ' + esc(genConn.text) + '</span>' +
      '<button type="button" data-md-gen="login">' + (genConn.ready ? '重新检测' : '连接国际版') + '</button>' +
    '</div>';
  }

  function paintGenConn() {
    var el = active && active.host.querySelector('.md-gen-conn');
    if (!el) return;
    var wrap = document.createElement('div');
    wrap.innerHTML = genConnHtml();
    var next = wrap.firstElementChild;
    if (next) el.parentNode.replaceChild(next, el);
  }

  async function checkGenConn() {
    try {
      var d = await genFetch('/status', {}, 6000);
      genConn.ready = !!d.ready;
      genConn.embedded = !!d.embedded;
      genConn.state = d.running ? (d.ready ? 'ready' : 'login') : (d.embedded ? 'warn' : 'off');
      genConn.text = d.running
        ? (d.ready ? ('已连接 · ' + (d.title || '生图页就绪')) : '页面已打开，等待登录并进入生图页')
        : (d.embedded
          ? '内嵌网页未连接 · Tripo 工坊点「登录」'
          : '助手未启动（桌面端双击 start.bat）');
    } catch (e) {
      genConn.ready = false;
      genConn.embedded = false;
      genConn.state = 'off';
      genConn.text = '助手未启动（桌面端双击 start.bat）';
    }
    genConn.checked = Date.now();
    paintGenConn();
    return genConn.ready;
  }

  /* 和工坊 App 的「登录」一致：页面没就绪就带着国际站地址调 /login，再轮询等 ready */
  async function connectGen() {
    if (genConn.busy) return;
    genConn.busy = true;
    if (!genConn.ready) {
      genConn.text = '正在打开 Tripo 国际版…';
      genConn.state = 'login';
      paintGenConn();
    }
    try {
      if (await checkGenConn()) return;
      var resp = await genFetch('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: GEN_SITE })
      }, 25000);
      if (resp && resp.needOpen) {
        genConn.ready = false;
        genConn.state = 'warn';
        genConn.text = '内嵌网页未连接 · Tripo 工坊点「登录」';
        paintGenConn();
        return;
      }
      genConn.text = '已打开国际版，请在页面里登录并进入生图页…';
      paintGenConn();
      for (var i = 0; i < 20; i++) {
        await new Promise(function (r) { setTimeout(r, 1500); });
        if (await checkGenConn()) break;
      }
    } catch (e) {
      genConn.ready = false;
      genConn.state = 'off';
      genConn.text = '连接失败：' + ((e && e.message) || e);
    } finally {
      genConn.busy = false;
      paintGenConn();
    }
  }

  /* 图1 = 当前渲染视图的彩色输出；预览是异步出来的，单独抽出来方便局部刷新 */
  function genSrcHtml() {
    var o = currentOut() || (last && last.pass === 'color' ? last.out : null);
    return '<div class="md-gen-src">' +
      (o && o.png ? '<img alt="模型渲染图" src="' + o.png + '">' : '<span class="md-gen-empty">等待渲染图…（先让预览出来）</span>') +
      '<div class="md-gen-src-t">图1 · 当前渲染视图，自动作为第一张参考</div>' +
    '</div>';
  }

  /* 生图模型 / 数量下拉：模型留空表示沿用 Tripo 页面当前设置 */
  function genOptHtml(kind) {
    var list = kind === 'model'
      ? [['', '页面默认'], ['nano', 'Nano Banana 2'], ['gpt', 'GPT Image 2.5']]
      : [['1', '1 张'], ['2', '2 张'], ['3', '3 张'], ['4', '4 张']];
    var cur = String(kind === 'model' ? gen.model : (gen.count || 1));
    return list.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (o[0] === cur ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('');
  }

  function genHtml() {
    var refs = gen.refs.map(function (r, i) {
      return '<span class="md-gen-ref"><img alt="' + esc(r.name) + '" src="' + r.data + '">' +
        '<button type="button" data-md-gen="ref-del" data-i="' + i + '" title="移除这张参考图">×</button></span>';
    }).join('');
    return '<details class="md-rv-sec md-tx-gen" data-md-rv-sec="gen" data-md-tx-step="2"' + (ui.gen ? ' open' : '') + '>' +
      '<summary><span class="md-tx-no">2</span><span class="md-tx-name">AI 生成上色</span>' +
        '<span class="md-tx-hint">Tripo 生图（着色效果）</span></summary>' +
      '<div class="md-gen">' +
        genSrcHtml() +
        genConnHtml() +
        '<label class="md-gen-p"><span>提示词</span>' +
          '<textarea data-md-gen="prompt" rows="2" placeholder="例：改成青铜材质的着色效果，保留造型与视角">' + esc(gen.prompt) + '</textarea></label>' +
        '<div class="md-gen-refs">' + refs +
          (gen.refs.length < 2 ? '<label class="md-gen-add" title="再补一张参考图（原画 / 设定）">' +
            '<input type="file" accept="image/*" multiple data-md-gen="file">＋ 参考图</label>' : '') +
        '</div>' +
        '<div class="md-gen-fix">' +
          '<label class="md-gen-sel">生图模型<select data-md-gen="model">' + genOptHtml('model') + '</select></label>' +
          '<label class="md-gen-sel">数量<select data-md-gen="count">' + genOptHtml('count') + '</select></label>' +
          '<span>比例 1:1</span><span>参考图最多 3 张（含图1）</span>' +
        '</div>' +
        '<div class="md-gen-actions">' +
          '<button type="button" class="md-rv-btn primary" data-md-gen="run"' + (gen.busy ? ' disabled' : '') + '>' +
            (gen.busy ? '生成中…（约 1–3 分钟）' : '用 Tripo 生成') + '</button>' +
          (gen.outs.length ? '<button type="button" class="md-rv-btn" data-md-gen="lib">存入图库</button>' +
            '<button type="button" class="md-rv-btn" data-md-gen="dl">下载</button>' : '') +
        '</div>' +
        (gen.err ? '<div class="md-rv-note bad">' + esc(gen.err) + '</div>' : '') +
        (gen.log ? '<div class="md-rv-note">' + esc(gen.log) + '</div>' : '') +
        (gen.outs.length ? '<div class="md-gen-outs">' + gen.outs.map(function (src, i) {
          return '<div class="md-gen-out"><img alt="Tripo 生成结果 ' + (i + 1) + '" src="' + src +
            '" title="右键复制图片，可直接粘贴为参考图"></div>';
        }).join('') + '</div>' : '') +
        '<div class="md-rv-note">走 Tripo 网页账号（国际站 studio.tripo3d.ai），与工坊 App「生图」同一套助手；' +
          '图1 = 当前渲染视图，另可补 2 张参考图；比例 1:1、模型与数量可选，结果不写进模型。</div>' +
      '</div></details>';
  }

  /* 任何来源（远程 URL / dataURL）→ 长边 ≤1024 的 PNG dataURL。
   * 远程图走 loadImageForCanvas 的 relay 拉回，画布不会被跨域污染。 */
  function pullBack(src) {
    return new Promise(function (resolve) {
      if (typeof loadImageForCanvas !== 'function') { resolve(src); return; }
      loadImageForCanvas(src).then(function (r) {
        var img = r && r.img;
        try { if (r && r.revoke) r.revoke(); } catch (e) {}
        if (!img || !(img.naturalWidth || img.width)) { resolve(src); return; }
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        var k = Math.min(1, 1024 / Math.max(w, h));
        var cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(w * k));
        cv.height = Math.max(1, Math.round(h * k));
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        try { resolve(cv.toDataURL('image/png')); } catch (e) { resolve(src); }
      }).catch(function () { resolve(src); });
    });
  }

  function addGenRefs(files) {
    var list = Array.prototype.slice.call(files || []).filter(function (f) {
      return f && /^image\//.test(f.type || '');
    });
    var room = 2 - gen.refs.length;
    if (list.length > room) gen.err = '最多再加 2 张参考图（合计 3 张，含图1）';
    var take = list.slice(0, Math.max(0, room));
    take.forEach(function (f) {
      var fr = new FileReader();
      fr.onload = function () {
        pullBack(String(fr.result || '')).then(function (d) {
          if (gen.refs.length >= 2) return;
          gen.refs.push({ data: d, name: f.name || '参考图' });
          gen.err = '';
          paint();
        });
      };
      fr.readAsDataURL(f);
    });
    if (room <= 0) gen.err = '已满 2 张参考图（合计 3 张，含图1）';
    paint();
    return take.length;
  }

  /* 参考图要按原尺寸发给 Tripo：2048² 的 PNG 数据 URL 动辄十几 MB（助手单请求上限 25MB），
     转成 JPEG 把体积压到一两 MB，像素不变。 */
  function refJpeg(dataURL) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var cv = document.createElement('canvas');
          cv.width = img.naturalWidth;
          cv.height = img.naturalHeight;
          var g = cv.getContext('2d');
          g.fillStyle = '#ffffff';
          g.fillRect(0, 0, cv.width, cv.height);
          g.drawImage(img, 0, 0);
          resolve(cv.toDataURL('image/jpeg', 0.95));
        } catch (e) { resolve(dataURL); }
      };
      img.onerror = function () { resolve(dataURL); };
      img.src = dataURL;
    });
  }

  async function generate() {
    if (gen.busy || !active) return;
    if (typeof wfTripoWebImage !== 'function') {
      gen.err = '生图运行时未加载（blueprint-runtime.js）';
      paint();
      return;
    }
    gen.busy = true;
    gen.err = '';
    gen.log = '检查 Tripo 国际版连接…';
    paint();
    var t0 = Date.now();
    try {
      if (!(await checkGenConn())) {
        throw new Error('国际版页面未就绪：先点上方「连接国际版」，完成登录并停在生图页');
      }
      /* 参考图必须用「导出尺寸」重渲（2K / 4K、正方形画布），不能用面板里的预览图：
       * 预览单格只有 160px，发给 Tripo 就是一张糊图；而且预览按视图数横向拼接
       * （2 视图 = 2:1），Tripo 会跟着参考图的比例出长方形图。导出画布固定是正方形，
       * 和「视图工坊」发出去的图完全一致。 */
      var o = null;
      gen.log = '渲染参考图（' + (S().exSize || 2048) + '² 导出尺寸）…';
      paint();
      try { o = await renderExport('color'); } catch (e) { o = null; }
      if (!o || !o.png) o = currentOut() || (last && last.pass === 'color' ? last.out : null);
      if (!o || !o.png) o = await exportPass('color', true);
      if (!o || !o.png) throw new Error('还没有可用的渲染图，等预览出来再试');
      gen.log = '生成中…（参考图 ' + o.width + '×' + o.height + '，生图通常 1–3 分钟）';
      paint();
      var images = [await refJpeg(o.png)].concat(gen.refs.map(function (r) { return r.data; }));
      var prompt = String(gen.prompt || '').trim() ||
        '按参考图生成这个模型的着色效果：保留造型与视角，重绘材质与颜色，统一光照，高清细节';
      var count = Math.max(1, Math.min(4, Number(gen.count) || 1));
      var r = await wfTripoWebImage(prompt, images, {
        ratio: '1:1', mode: 'image', version: gen.model || '', count: count, timeoutSec: 300
      });
      if (!r || !r.url) throw new Error('Tripo 没有返回图片地址');
      var results = (r.results && r.results.length ? r.results : [{ url: r.url }]).slice(0, count);
      gen.log = '图片拉回中…（' + results.length + ' 张）';
      paint();
      var outs = [];
      for (var i = 0; i < results.length; i++) {
        outs.push(await pullBack(results[i].url));
      }
      gen.outs = outs.filter(Boolean);
      gen.out = gen.outs[0] || '';
      if (!gen.out) throw new Error('Tripo 返回的图片拉回失败');
      gen.log = '已生成 ' + gen.outs.length + ' 张（1:1）· ' + Math.round((Date.now() - t0) / 1000) + 's';
    } catch (e) {
      gen.err = 'Tripo 生图失败：' + ((e && e.message) || e);
      gen.log = '';
    } finally {
      gen.busy = false;
      paint();
    }
  }

  async function saveGenToLib() {
    var a = active;
    if (!a || !gen.outs.length || gen.busy) return;
    if (!a.ctx || typeof a.ctx.saveToLib !== 'function') {
      gen.err = '当前环境不支持存入图库，请用「下载」';
      paint();
      return;
    }
    try {
      var n = gen.outs.length;
      for (var i = 0; i < n; i++) {
        var fn = baseName() + '_tripo' + (n > 1 ? (i + 1) : '') + '.png';
        await a.ctx.saveToLib(fn, gen.outs[i]);
      }
      gen.log = '已存入图库：' + n + ' 张';
      gen.err = '';
    } catch (e) {
      gen.err = '存入图库失败：' + VS.friendly(e);
    }
    paint();
  }

  function statusHtml() {
    if (busy === 'preview') return '<span class="md-rv-dot on"></span>渲染中…';
    if (busy === 'export') return '<span class="md-rv-dot on"></span>导出中…';
    if (busy === 'lib') return '<span class="md-rv-dot on"></span>写入图库…';
    if (err) return '<span class="md-rv-dot bad"></span>' + esc(err);
    if (log) return '<span class="md-rv-dot ok"></span>' + esc(log);
    return '<span class="md-rv-dot"></span>参数与「视图工坊」共用一份配置，改动双向同步';
  }

  function previewHtml() {
    var o = currentOut();
    if (o && o.png) {
      return '<div class="md-rv-prev"><img alt="渲染视图预览" src="' + o.png +
        '" title="右键复制图片，可直接粘贴为参考图">' +
        '<div class="md-rv-meta">' + o.width + '×' + o.height + ' · ' + o.cells.length + ' 视图 · 单格 ' +
        esc(VS.cellTxt(o.cellW, o.cellH)) + '</div></div>';
    }
    return '<div class="md-rv-prev empty"><div>' + (busy === 'preview' ? '正在生成预览…' : '等待预览') + '</div></div>';
  }

  function html() {
    var nm = (active && active.ctx.nodeName) || '对象';
    var sel = (active && active.ctx.selCount) || 0;
    return '<div class="md-tx-step" data-md-tx-step="1">' +
        '<div class="md-tx-head"><span class="md-tx-no">1</span>' +
          '<span class="md-tx-name">渲染模型结构</span>' +
          /* 明确写出渲染的是哪个对象：多选时只取激活对象，避免「选衣服却渲染头发」的误解 */
          '<span class="md-tx-hint" title="多视图版式，与视图工坊共用参数">当前对象 · ' + esc(nm) +
            (sel > 1 ? '（已选 ' + sel + ' 个，用激活对象）' : '') + '</span></div>' +
        previewHtml() +
        '<div class="md-rv-status">' + statusHtml() + '</div>' +
        '<details class="md-rv-sec" data-md-rv-sec="views"' + (ui.views ? ' open' : '') + '>' +
          '<summary>视图组</summary>' + viewsHtml() + '</details>' +
        '<details class="md-rv-sec" data-md-rv-sec="canvas"' + (ui.canvas ? ' open' : '') + '>' +
          '<summary>画布与相机</summary>' + canvasHtml() + '</details>' +
        '<details class="md-rv-sec" data-md-rv-sec="show"' + (ui.show ? ' open' : '') + '>' +
          '<summary>显示</summary>' + showHtml() + '</details>' +
        '<details class="md-rv-sec" data-md-rv-sec="layers"' + (ui.layers ? ' open' : '') + '>' +
          '<summary>图层顺序与不透明度</summary>' + layersHtml() + '</details>' +
        '<details class="md-rv-sec" data-md-rv-sec="export"' + (ui.export ? ' open' : '') + '>' +
          '<summary>导出</summary>' + exportHtml() + '</details>' +
      '</div>' +
      genHtml();
  }

  function paint() {
    if (!active) return;
    active.host.innerHTML = html();
  }

  function paintStatus() {
    var el = active && active.host.querySelector('.md-rv-status');
    if (el) el.innerHTML = statusHtml();
  }

  function paintPreview() {
    var el = active && active.host.querySelector('.md-rv-prev');
    if (!el) return;
    var wrap = document.createElement('div');
    wrap.innerHTML = previewHtml();
    var next = wrap.firstElementChild;
    if (next) el.parentNode.replaceChild(next, el);
  }

  /* 预览出来 / 换过之后，把 Tripo 区的「图1」也跟着换掉（面板不整体重画） */
  function paintGenSrc() {
    var el = active && active.host.querySelector('.md-gen-src');
    if (!el) return;
    var wrap = document.createElement('div');
    wrap.innerHTML = genSrcHtml();
    var next = wrap.firstElementChild;
    if (next) el.parentNode.replaceChild(next, el);
  }

  /* ---------------- 渲染调度 ---------------- */

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 320);
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(runPreview, ms == null ? 220 : ms);
  }

  async function runPreview() {
    if (running) { dirty = true; return; }
    running = true;
    try {
      do {
        dirty = false;
        await previewOnce();
      } while (dirty);
    } finally {
      running = false;
    }
  }

  async function previewOnce() {
    var a = active;
    if (!a || busy === 'export' || busy === 'lib') return;
    var my = ++seq;
    busy = 'preview';
    err = '';
    paintStatus();
    try {
      var st = S();
      if (!st.views.length) throw new Error('至少保留一个视图');
      if (!global.Model3D || typeof Model3D.viewGrid !== 'function' || !Model3D.ready()) {
        throw new Error('three.js 未就绪');
      }
      var src = await a.ctx.getSource();
      if (my !== seq) return;
      /* 预览必须和导出（也就是发给 Tripo 的参考图）用同一个版式：
       * 导出按 VS.exportLayout 算，紧凑模式下整张画布是正方形；预览如果只按固定
       * cell 拼，2 个视图就会变成 2:1，和实际导出/上传的图对不上。这里把导出版式
       * 等比缩到预览尺寸，形状（含紧凑格）与导出完全一致。 */
      var full = VS.exportLayout(st.views.length, st.exSize, st.gap, st.cols, st.compact);
      var f = 320 / Math.max(1, Math.max(full.w, full.h));
      var L = {
        cell: Math.max(64, Math.round(Math.min(full.cellW, full.cellH) * f)),
        cellW: Math.max(64, Math.round(full.cellW * f)),
        cellH: Math.max(64, Math.round(full.cellH * f)),
        cols: full.cols,
        gap: Math.round(full.gap * f),
        w: 0,
        compact: full.compact
      };
      var o = await Model3D.viewGrid(src, settings.renderOpts('color', L, false));
      if (my !== seq) return;
      cache[a.cacheKey] = o;
      log = '预览 ' + o.width + '×' + o.height + ' · ' + o.cells.length + ' 视图';
    } catch (e) {
      if (my !== seq) return;
      err = '渲染失败：' + VS.friendly(e);
    } finally {
      if (my === seq) {
        busy = '';
        paintStatus();
        paintPreview();
        paintGenSrc();
      }
    }
  }

  /* ---------------- 导出 ---------------- */

  function baseName() {
    var n = active ? String(active.ctx.nodeName || 'object') : 'object';
    return n.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'object';
  }

  function saveURL(name, url) {
    if (global.Model3D && typeof Model3D.saveDataURL === 'function') {
      Model3D.saveDataURL(name, url);
      return;
    }
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function renderExport(pass) {
    var a = active;
    if (!a) return null;
    if (!global.Model3D || typeof Model3D.viewGrid !== 'function' || !Model3D.ready()) {
      throw new Error('three.js 未就绪');
    }
    var st = S();
    var L = VS.exportLayout(st.views.length, st.exSize, st.exGap, st.cols, st.compact);
    var src = await a.ctx.getSource();
    return Model3D.viewGrid(src, settings.renderOpts(pass, L, true));
  }

  var EX_SUFFIX = { color: '', depth: '_depth', mask: '_mask' };

  async function exportPass(pass, silent) {
    if (busy || !active) return null;
    busy = 'export';
    err = '';
    paintStatus();
    try {
      var o = await renderExport(pass);
      last = { pass: pass, out: o };
      if (!silent) {
        var fn = baseName() + '_' + o.cells.length + '视图' + (EX_SUFFIX[pass] || '') + '.png';
        saveURL(fn, o.png);
        log = '已导出 ' + fn + ' · ' + o.width + '×' + o.height;
      }
      return o;
    } catch (e) {
      err = '导出失败：' + VS.friendly(e);
      return null;
    } finally {
      busy = '';
      paintStatus();
      paint();
    }
  }

  async function downloadCell(index) {
    var o = currentOut() || (last && last.pass === 'color' ? last.out : null);
    if (!o || !o.cells || !o.cells[index] || busy) return;
    var c = o.cells[index];
    busy = 'export';
    err = '';
    paintStatus();
    try {
      var img = await new Promise(function (resolve, reject) {
        var im = new Image();
        im.onload = function () { resolve(im); };
        im.onerror = function () { reject(new Error('结果图读不出来')); };
        im.src = o.png;
      });
      var cv = document.createElement('canvas');
      cv.width = c.w;
      cv.height = c.h;
      cv.getContext('2d').drawImage(img, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
      var url = cv.toDataURL('image/png');
      var fn = baseName() + '_' + c.key + '.png';
      saveURL(fn, url);
      log = '已导出单格 ' + fn;
    } catch (e) {
      err = '单格导出失败：' + VS.friendly(e);
    } finally {
      busy = '';
      paintStatus();
      paint();
    }
  }

  function openOverlay(o) {
    closeOverlay();
    if (!active) return;
    var app = active.host.closest('.md-app') || document.body;
    var el = document.createElement('div');
    el.className = 'md-rv-xl';
    el.innerHTML = '<div class="md-rv-xl-card" role="dialog" aria-label="导出预览">' +
      '<div class="md-rv-xl-head"><b>导出预览</b>' +
        '<button type="button" class="md-rv-xl-x" aria-label="关闭">×</button></div>' +
      '<div class="md-rv-xl-body"><img alt="导出预览" src="' + o.png + '"></div>' +
      '<div class="md-rv-xl-foot"><span>' + o.width + '×' + o.height + ' · ' + o.cells.length +
        ' 格 · 单格 ' + esc(VS.cellTxt(o.cellW, o.cellH)) + '</span>' +
        '<button type="button" class="md-rv-btn primary md-rv-xl-dl">下载 PNG</button></div></div>';
    app.appendChild(el);
    overlay = el;
    el.addEventListener('click', function (e) { if (e.target === el) closeOverlay(); });
    el.querySelector('.md-rv-xl-x').onclick = closeOverlay;
    el.querySelector('.md-rv-xl-dl').onclick = function () {
      saveURL(baseName() + '_' + o.cells.length + '视图.png', o.png);
    };
  }

  function closeOverlay() {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  async function previewExport() {
    if (busy || !active) return;
    busy = 'export';
    err = '';
    paintStatus();
    try {
      var o = await renderExport('color');
      last = { pass: 'color', out: o };
      openOverlay(o);
      log = '导出预览 ' + o.width + '×' + o.height + ' · ' + o.cells.length + ' 视图';
    } catch (e) {
      err = '预览失败：' + VS.friendly(e);
    } finally {
      busy = '';
      paintStatus();
      paint();
    }
  }

  async function saveToLib() {
    var a = active;
    if (!a || busy) return;
    if (!a.ctx || typeof a.ctx.saveToLib !== 'function') {
      err = '当前环境不支持存入图库，请用「导出彩色」下载';
      paintStatus();
      return;
    }
    var o = (last && last.pass === 'color' && last.out) || currentOut();
    if (!o) {
      o = await exportPass('color', true);
      if (!o) return;
    }
    busy = 'lib';
    err = '';
    paintStatus();
    try {
      var fn = baseName() + '_' + o.cells.length + '视图.png';
      await a.ctx.saveToLib(fn, o.png);
      log = '已存入图库：' + fn;
    } catch (e) {
      err = '存入图库失败：' + VS.friendly(e);
    } finally {
      busy = '';
      paintStatus();
      paint();
    }
  }

  /* ---------------- 事件 ---------------- */

  function repaintAndSchedule(ms) {
    paint();
    schedule(ms == null ? 240 : ms);
  }

  function onToggle(k, el) {
    settings.set(k, !!el.checked);
    saveSoon();
    repaintAndSchedule();
  }

  function onClick(e) {
    var gb = e.target && e.target.closest ? e.target.closest('[data-md-gen]') : null;
    if (gb && active && active.host.contains(gb)) {
      var gact = gb.dataset.mdGen;
      if (gact === 'run') { generate(); return; }
      if (gact === 'login') { connectGen(); return; }
      if (gact === 'ref-del') { gen.refs.splice(Number(gb.dataset.i) || 0, 1); paint(); return; }
      if (gact === 'lib') { saveGenToLib(); return; }
      if (gact === 'dl') {
        gen.outs.forEach(function (src, i) {
          setTimeout(function () {
            saveURL(baseName() + '_tripo' + (gen.outs.length > 1 ? (i + 1) : '') + '.png', src);
          }, i * 300);
        });
        return;
      }
    }
    var b = e.target && e.target.closest ? e.target.closest('[data-md-rv]') : null;
    if (!b || !active || !active.host.contains(b)) return;
    var act = b.dataset.mdRv;
    var st = S();
    if (act === 'view') {
      var k = b.dataset.v;
      var i = st.views.indexOf(k);
      if (i >= 0) {
        if (st.views.length <= 1) return;
        st.views.splice(i, 1);
      } else {
        st.views = VS.VIEW_ORDER.filter(function (v) { return st.views.indexOf(v) >= 0 || v === k; });
      }
      persist();
      repaintAndSchedule();
      return;
    }
    if (act === 'preset') {
      var p = null;
      for (var pi = 0; pi < VS.PRESETS.length; pi++) if (VS.PRESETS[pi].k === b.dataset.v) p = VS.PRESETS[pi];
      if (!p) return;
      st.views = p.v.slice();
      persist();
      repaintAndSchedule();
      return;
    }
    if (act === 'cam' || act === 'mode') {
      settings.set(act, b.dataset.v);
      persist();
      repaintAndSchedule();
      return;
    }
    if (act === 'cols' || act === 'exSize' || act === 'exGap') {
      settings.set(act, Number(b.dataset.v));
      persist();
      repaintAndSchedule();
      return;
    }
    if (act === 'compact') {
      st.compact = b.dataset.v === '1';
      persist();
      repaintAndSchedule();
      return;
    }
    if (act === 'lup' || act === 'ldn') {
      moveLayer(b.dataset.k, act === 'lup' ? -1 : 1);
      return;
    }
    if (act === 'export') { exportPass(b.dataset.pass); return; }
    if (act === 'cell') { downloadCell(Number(b.dataset.i)); return; }
    if (act === 'preview-xl') { previewExport(); return; }
    if (act === 'lib') { saveToLib(); return; }
    if (act === 'reset') {
      /* 这里恢复的是「渲染视图」的整套默认参数：视图组 / 相机 / 列数 / 图层顺序
       * 一起回默认（VS.resetTo 只重置带控件的参数，留给视图工坊自己的「恢复默认」）。 */
      VS.applyTo(S(), VS.defaults());
      persist();
      last = null;
      log = '已恢复默认参数';
      err = '';
      repaintAndSchedule(0);
      return;
    }
  }

  function onInput(e) {
    var el = e.target;
    if (!el || !el.dataset) return;
    if (el.dataset.mdGen === 'prompt') {
      if (active && active.host.contains(el)) gen.prompt = el.value;
      return;
    }
    if (!el.dataset.mdRv) return;
    var act = el.dataset.mdRv, k = el.dataset.k;
    if (!active || !active.host.contains(el)) return;
    if (act === 'range') {
      /* 拖动中不重画面板：重画会把正在拖的滑条换掉 */
      var scale = Number(el.dataset.scale) || 1;
      var f = byKey(k);
      var v = Number(el.value) / scale;
      if (f && f.int) v = Math.round(v);
      settings.set(k, v);
      var out = active.host.querySelector('[data-md-rv-out="' + k + '"]');
      if (out && f && f.txt) out.textContent = f.txt(S()[k]);
      var cell = el.closest('.md-rv-chkcell');
      if (cell) cell.classList.toggle('on', !!S()[k]);
      saveSoon();
      schedule(260);
      return;
    }
    if (act === 'opacity') {
      var op = Math.max(0, Math.min(100, Math.round(Number(el.value) || 0)));
      S().opacity[k] = op;
      var oo = active.host.querySelector('[data-md-rv-opout="' + k + '"]');
      if (oo) oo.textContent = op + '%';
      saveSoon();
      schedule(260);
      return;
    }
    if (act === 'color') {
      settings.set(k, el.value);
      saveSoon();
      schedule(220);
    }
  }

  function onChange(e) {
    var el = e.target;
    if (!el || !el.dataset) return;
    if (el.dataset.mdGen === 'file') {
      if (active && active.host.contains(el)) addGenRefs(el.files);
      return;
    }
    if (el.dataset.mdGen === 'model') {
      if (active && active.host.contains(el)) gen.model = el.value || '';
      return;
    }
    if (el.dataset.mdGen === 'count') {
      if (active && active.host.contains(el)) gen.count = Math.max(1, Math.min(4, Number(el.value) || 1));
      return;
    }
    if (el.dataset.mdRv !== 'check') return;
    if (!active || !active.host.contains(el)) return;
    onToggle(el.dataset.k, el);
  }

  function moveLayer(k, dir) {
    var arr = S().layerOrder || [];
    var i = arr.indexOf(k);
    if (i < 0) return;
    var j = i + (dir < 0 ? 1 : -1);
    if (j < 0 || j >= arr.length) return;
    var a = VS.LAYER_META[k], b = VS.LAYER_META[arr[j]];
    if ((a && a.fixed) || (b && b.fixed)) return;
    var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    S().layerOrder = VS.normalizeLayerOrder(arr);
    persist();
    repaintAndSchedule();
  }

  function onKey(e) {
    if (e.key === 'Escape' && overlay) { closeOverlay(); }
  }

  /* ---------------- 右键复制图片 ----------------
   * 预览图与 Tripo 结果图常被拿去当参考图（纹理生成 / Tripo 生图），
   * 右键直接复制成 PNG 进剪贴板，省掉「下载 → 再上传」。
   * 剪贴板优先走 Electron 的 copyImage（主进程 clipboard.writeImage），
   * 浏览器走 ClipboardItem；图片用 Promise 传给 ClipboardItem，避免异步准备时丢掉用户激活。 */
  function imgPngBlob(src) {
    src = String(src || '');
    var m = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(src);
    if (m && m[2]) {
      var bin = atob(m[3]);
      var buf = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      return Promise.resolve(new Blob([buf], { type: m[1] || 'image/png' }));
    }
    if (m) return fetch(src).then(function (r) { return r.blob(); });
    return fetch(src).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).catch(function () {
      /* 远程图直连失败（跨域 / 网络）时走 loadImageForCanvas 的 relay 再导一份 PNG */
      if (typeof loadImageForCanvas !== 'function') throw new Error('图片读不出来');
      return loadImageForCanvas(src).then(function (r) {
        var img = r && r.img;
        try { if (r && r.revoke) r.revoke(); } catch (e) {}
        var cv = document.createElement('canvas');
        cv.width = img.naturalWidth || img.width;
        cv.height = img.naturalHeight || img.height;
        cv.getContext('2d').drawImage(img, 0, 0);
        return new Promise(function (resolve, reject) {
          cv.toBlob(function (b) { b ? resolve(b) : reject(new Error('图片编码失败')); }, 'image/png');
        });
      });
    });
  }

  function copyImageSrc(src) {
    var png = imgPngBlob(src);
    var br = global.openagiDesktop;
    if (br && typeof br.copyImage === 'function') {
      return png.then(function (blob) {
        return new Promise(function (resolve, reject) {
          var fr = new FileReader();
          fr.onload = function () { resolve(String(fr.result || '')); };
          fr.onerror = function () { reject(new Error('图片编码失败')); };
          fr.readAsDataURL(blob);
        });
      }).then(function (url) { return br.copyImage(url); });
    }
    if (global.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
      return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    }
    return Promise.reject(new Error('当前环境不支持写剪贴板'));
  }

  function copyImg(img) {
    var src = img.getAttribute('src') || '';
    var tip = function (text, bad) {
      if (active && typeof active.ctx.setStatus === 'function') active.ctx.setStatus(text, !!bad);
    };
    copyImageSrc(src).then(function () {
      tip('已复制图片，可直接粘贴为参考图');
    }).catch(function (e) {
      tip('复制图片失败：' + ((e && e.message) || e), true);
    });
  }

  function onContextMenu(e) {
    if (!active) return;
    var img = e.target && e.target.closest ? e.target.closest('img') : null;
    if (!img) return;
    var inPanel = active.host.contains(img) && img.closest('.md-gen-outs, .md-rv-prev');
    var inOverlay = !!(overlay && overlay.contains(img));
    if (!inPanel && !inOverlay) return;
    e.preventDefault();
    copyImg(img);
  }

  /* ---------------- 对外 ---------------- */

  function mount(host, ctx) {
    if (!host || !ctx) return null;
    ensureSettings();
    seq++;  /* 让上一个节点还在跑的预览结果作废 */
    /* 换对象时清掉上一张 Tripo 结果：它属于上一个模型，留着会误导 */
    if (!active || active.ctx.nodeId !== ctx.nodeId) {
      gen.outs = []; gen.out = ''; gen.err = ''; gen.log = '';
    }
    active = { host: host, ctx: ctx, cacheKey: ctx.nodeId + ':' + (ctx.rev == null ? '' : ctx.rev) };
    host.classList.add('md-rv');
    host.onclick = onClick;
    host.oninput = onInput;
    host.onchange = onChange;
    host.addEventListener('toggle', function (e) {
      var d = e.target && e.target.closest ? e.target.closest('details[data-md-rv-sec]') : null;
      if (d) ui[d.dataset.mdRvSec] = d.open;
    }, true);
    paint();
    if (!cache[active.cacheKey]) schedule(90);
    else paintPreview();
    checkGenConn();  /* 顺手刷新「国际站 · 已连接 / 等待登录」 */
    return api;
  }

  function unmount() {
    if (overlay) closeOverlay();
    clearTimeout(timer);
    active = null;
  }

  /* Esc 关导出预览 / 右键复制图片：只挂一次，不随面板重画重复添加 */
  document.addEventListener('keydown', onKey);
  document.addEventListener('contextmenu', onContextMenu);

  var api = {
    mount: mount,
    unmount: unmount,
    settings: function () { return settings; },
    state: function () { return settings ? settings.state : null; },
    render: function () { return runPreview(); },
    exportPass: exportPass,
    downloadCell: downloadCell,
    previewExport: previewExport,
    saveToLib: saveToLib,
    output: function (nodeId) { return cache[nodeId] || null; },
    /* Tripo 生图面板的状态（探针只读） */
    genState: function () {
      return { prompt: gen.prompt, refs: gen.refs.length, model: gen.model || '', busy: gen.busy,
        hasOut: !!gen.out, outs: gen.outs.length, err: gen.err, log: gen.log, ratio: '1:1', count: Number(gen.count) || 1,
        conn: genConn.state, connText: genConn.text };
    },
    generate: generate,
    /* 剪贴板粘贴参考图：走和「＋ 参考图」文件框同一条路（上限 2 张，含图1 共 3 张）。
     * 返回本次接收的张数，方便调用方给状态提示。 */
    addRefs: addGenRefs
  };
  global.MDViewRender = api;
})(window);

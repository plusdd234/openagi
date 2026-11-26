/* ============================================================
 * 多视图渲染 · 参数内核（view-settings）
 *
 * 这一层是「视图工坊」与「建模 App 属性面板 · 渲染视图」的**唯一参数真源**：
 *   - 常量表：视图顺序 / 预设 / 模式 / 相机 / 画布尺寸 / 列数
 *   - 图层表：名字、固定位、默认顺序、不透明度
 *   - 参数表 FIELDS：默认值、校验、控件类型、传给渲染核的字段
 *   - 纯函数：布局计算、存档读写、renderOpts
 *
 * 这里不碰 DOM、不碰任何 App 的 state。两个 App 各自 createSettings() 得到
 * 一份独立配置；参数名、默认值、校验与 renderOpts 完全一致，不会各写一份。
 *
 * 加载顺序：本文件必须排在 mv-core.js / mv-layers.js / mv-state.js 之前，
 * 也必须排在 md-view-render.js 之前。渲染核 js/model3d.js 不依赖本文件。
 * ============================================================ */
(function (global) {
  'use strict';

  var VS = global.ViewSettings = global.ViewSettings || {};

  /* 共享配置的存档 key：视图工坊与建模 App「渲染视图」读写同一份。
   * 任何一边改参数都会写到这里，另一边重新打开或常驻时收到通知后立即跟上。 */
  VS.SET_KEY = 'hf_mv_set';

  /* ---------- 视图与画布 ---------- */

  /* 视图顺序只在这里定义；真正的方向表在 Model3D.VIEWS，前端不抄第二份 */
  VS.VIEW_ORDER = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso', 'isoAlt'];

  VS.PRESETS = [
    { k: 'three', n: '三视图', v: ['front', 'left', 'right'] },
    { k: 'four',  n: '四视图', v: ['front', 'back', 'left', 'right'] },
    { k: 'six',   n: '六视图', v: ['front', 'back', 'left', 'right', 'top', 'bottom'] },
    { k: 'all',   n: '八视图', v: VS.VIEW_ORDER.slice() }
  ];

  /* 「线框」不再是模式之一，而是一个独立开关。模式只决定**面**怎么填。 */
  VS.MODES = [
    { k: 'shaded',   n: '素模', t: '中性灰打光，最接近建模参考图' },
    { k: 'material', n: '材质', t: '模型自带的材质与贴图' },
    { k: 'solid',    n: '纯色', t: '平涂白面，不加明暗' }
  ];

  VS.CAMS = [
    { k: 'ortho', n: '正交', t: '各格比例一致，多视图必须正交' },
    { k: 'persp', n: '透视', t: '近大远小，适合出效果图' }
  ];

  VS.EX_SIZES = [2048, 4096];
  VS.EX_GAPS = [0, 16, 32, 64];
  VS.COLS = [{ k: 0, n: '自动' }, { k: 2, n: '2 列' }, { k: 3, n: '3 列' }, { k: 4, n: '4 列' }];

  /* ---------- 图层 ---------- */

  VS.LAYER_META = {
    grade:    { n: '后期处理', f: 'grade',      tag: '2D', fixed: 'top',
      d: '调最终输出图像的饱和度 / 对比度 / 亮度。它永远在最上面，不参与拖拽。' },
    bg:       { n: '背景',     f: 'bg',         tag: '2D', fixed: 'bottom',
      d: '整幅铺一层纯色底（含格间距）。固定在最底下，拖到模型上面会把模型盖掉。' },
    labels:   { n: '视图标签', f: 'labels',     tag: '2D',
      d: '每格左下角烘一个视角名。它是画上去的字，导出的 PNG 不带。' },
    dedge:    { n: '深度描边', f: 'depthEdge',  tag: '2D',
      d: '相邻像素的前后距离差超过阈值就描线。剪影之外还能描出遮挡边界。' },
    outline:  { n: '外轮廓',   f: 'outline',    tag: '2D',
      d: '沿「模型 / 背景」的交界描一圈，纯剪影，不管物体内部结构。' },
    dgray:    { n: '深度灰',   f: 'depthGray',  tag: '2D',
      d: '把表面到相机的距离画成灰度（近白远黑），用来看前后层次。' },
    uvseam:   { n: 'UV 描边',  f: 'uvEdge',     tag: '3D',
      d: '沿 UV 岛边界画线：岛内部不画，只有被撕开的接缝才画。' },
    crease:   { n: '角度线框', f: 'wireAngle',  tag: '3D',
      d: '只画折角大于阈值的边，按折角给粗细。跟「线框」只能开一个。' },
    wire:     { n: '线框',     f: 'wire',       tag: '3D',
      d: '所有边都画、粗细一致。跟「角度线框」是同一个开关的两档。' },
    uvisland: { n: 'UV 岛色',  f: 'uvIsland',   tag: '3D',
      d: '每只 UV 岛一个颜色，一眼看出 UV 切得碎不碎。' }
  };

  VS.LAYER_ORDER_DEF = ['bg', 'uvisland', 'dgray', 'wire', 'crease', 'uvseam', 'outline', 'dedge', 'labels', 'grade'];
  VS.LAYER_ORDER_OLD = ['uvisland', 'wire', 'crease', 'uvseam', 'dgray', 'outline', 'dedge', 'labels'];
  VS.LAYER_ORDER_OLD2 = ['bg', 'uvisland', 'dgray', 'wire', 'crease', 'uvseam', 'outline', 'dedge', 'labels'];

  /* ---------- 纯函数 ---------- */

  VS.fmtMB = function (b) {
    var n = Number(b) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  };

  VS.autoCols = function (n) {
    n = Math.max(1, Math.min(16, Math.round(Number(n) || 1)));
    if (n === 1) return 1;
    var best = 1, bestScore = Infinity;
    for (var c = 1; c <= n; c++) {
      var r = Math.ceil(n / c);
      var score = (c * r - n) * 100 + Math.abs(c - r);
      if (score < bestScore || (score === bestScore && c > best)) { bestScore = score; best = c; }
    }
    return best;
  };

  VS.viewName = function (k) {
    var t = (global.Model3D && Model3D.VIEWS) || {};
    return (t[k] && t[k].name) || k;
  };

  VS.countLabel = function (n) {
    if (n === 1) return '单视图';
    if (n === 2) return '双视图';
    return n + ' 视图';
  };

  VS.isHex = function (v) { return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v); };

  VS.cloneDef = function (v) {
    if (Array.isArray(v)) return v.slice();
    if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
    return v;
  };

  VS.fmtN = function (n) {
    return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  };

  VS.exportLayout = function (nViews, size, gap, colsOpt, compact) {
    nViews = Math.max(1, Math.min(16, Math.round(Number(nViews) || 1)));
    size = VS.EX_SIZES.indexOf(Number(size)) >= 0 ? Number(size) : 2048;
    gap = Math.max(0, Math.min(256, Math.round(Number(gap) || 0)));
    var cols = Math.round(Number(colsOpt) || 0);
    if (cols < 1) cols = VS.autoCols(nViews);
    cols = Math.min(cols, nViews);
    var rows = Math.ceil(nViews / cols);
    var cellW, cellH;
    if (compact) {
      cellW = Math.floor((size - gap * (cols - 1)) / cols);
      cellH = Math.floor((size - gap * (rows - 1)) / rows);
      if (cellW % 2) cellW -= 1;
      if (cellH % 2) cellH -= 1;
    } else {
      var cell = Math.floor((size - gap * (cols - 1)) / cols);
      if (cell % 2) cell -= 1;
      cellW = cellH = cell;
    }
    return {
      cols: cols, rows: rows, cell: cellW, cellW: cellW, cellH: cellH,
      gap: gap, w: size, h: size, compact: !!compact
    };
  };

  VS.cellTxt = function (w, h) {
    w = Math.round(Number(w) || 0);
    h = Math.round(Number(h) || 0);
    return (w && h && w !== h) ? (w + '×' + h) : String(w || h);
  };

  VS.depthThreshOf = function (v) {
    var t = Math.max(0, Math.min(100, Number(v) || 0));
    return 0.001 * Math.pow(400, t / 100);
  };

  VS.fmtPct = function (v) {
    var p = VS.depthThreshOf(v) * 100;
    if (p >= 10) return p.toFixed(0) + '%';
    if (p >= 1) return p.toFixed(1) + '%';
    if (p >= 0.1) return p.toFixed(2) + '%';
    return p.toFixed(3) + '%';
  };

  VS.fieldValid = function (f, v) {
    if (f.check) return !!f.check(v);
    if (typeof f.def === 'boolean') return typeof v === 'boolean';
    if (typeof f.def === 'number') {
      if (typeof v !== 'number' || !isFinite(v)) return false;
      if (f.min != null && v < f.min) return false;
      if (f.max != null && v > f.max) return false;
      return true;
    }
    if (typeof f.def === 'string') return typeof v === 'string' && v.length <= 64;
    if (Array.isArray(f.def)) return Array.isArray(v);
    return false;
  };

  VS.friendly = function (e) {
    var m = String((e && e.message) || e || '未知错误');
    if (/three\.js 未就绪/.test(m)) return '3D 组件还没加载完，稍等一下再试';
    if (/包围盒为空/.test(m)) return '这个模型没有可渲染的网格（可能是空文件或纯点线）';
    if (/没有可渲染的网格/.test(m)) return '这个模型里没有网格，只有空节点';
    if (/画布过大/.test(m)) return '尺寸太大，画布撑爆了——换成 2K 画布或减少视图数量';
    if (/Failed to fetch|NetworkError/.test(m)) return '模型读不出来：文件可能已丢失，重新导入一次';
    return m;
  };

  /* ---------- 图层纯逻辑 ---------- */

  VS.defaultOpacity = function () {
    var o = {};
    for (var k in VS.LAYER_META) o[k] = 100;
    return o;
  };

  VS.normalizeOpacity = function (raw) {
    var d = VS.defaultOpacity();
    if (!raw || typeof raw !== 'object') return d;
    for (var k in d) {
      var v = Number(raw[k]);
      if (isFinite(v)) d[k] = Math.max(0, Math.min(100, Math.round(v)));
    }
    return d;
  };

  VS.normalizeLayerOrder = function (arr) {
    var META = VS.LAYER_META, DEF = VS.LAYER_ORDER_DEF;
    var out = [], seen = {};
    (Array.isArray(arr) ? arr : []).forEach(function (k) {
      if (META[k] && !seen[k]) { seen[k] = 1; out.push(k); }
    });
    DEF.forEach(function (k) {
      if (seen[k]) return;
      if (k === 'bg') out.unshift(k);
      else out.push(k);
    });
    var bi = out.indexOf('bg');
    if (bi > 0) { out.splice(bi, 1); out.unshift('bg'); }
    var gi = out.indexOf('grade');
    if (gi >= 0) { out.splice(gi, 1); out.push('grade'); }
    return out;
  };

  /* ---------- 参数表（唯一真源） ----------
   * 字段说明同 mv-state：
   *   k / def / ui / id / scale / div / pass / colorOnly / ly / txt / check / fix
   * onChange(state)：只做状态层面的副作用（两个线框互斥），不碰 DOM；
   * 展开哪一层面板属于 App 的 UI 行为，由各自的绑定层处理。 */
  VS.FIELDS = [
    { k: 'views', def: ['front', 'back', 'left', 'right'], ui: 'none' },
    { k: 'mode',  def: 'solid', ui: 'none', pass: true,
      check: function (v) { return VS.MODES.some(function (m) { return m.k === v; }); } },
    { k: 'cols',  def: 0, ui: 'none', int: true,
      check: function (v) { return VS.COLS.some(function (m) { return m.k === Number(v); }); } },
    { k: 'compact', def: false, ui: 'none' },
    { k: 'cam',   def: 'ortho', ui: 'none', pass: true,
      check: function (v) { return VS.CAMS.some(function (m) { return m.k === v; }); } },

    { k: 'gap', def: 0, ui: 'range', id: 'mvGap', label: 'mvGapV', min: 0, max: 48, pass: true, int: true,
      txt: function (v) { return String(v); } },
    { k: 'margin', def: 1.08, ui: 'range', id: 'mvMargin', label: 'mvMarginV',
      min: 1, max: 1.6, scale: 100, pass: true,
      txt: function (v) { return String(Math.round(v * 100)); } },
    { k: 'lineWidth', def: 1.4, ui: 'range', id: 'mvLineW', label: 'mvLineWV',
      min: 0.4, max: 6, scale: 10, pass: true,
      txt: function (v) { return v.toFixed(1); } },

    { k: 'wire', def: true, ui: 'check', id: 'mvWire', pass: true, colorOnly: true,
      onChange: function (s) { if (s.wire && s.wireAngle) s.wireAngle = false; } },
    { k: 'wireAngle', def: false, ui: 'check', id: 'mvAngleWire', pass: true, colorOnly: true,
      onChange: function (s) { if (s.wireAngle && s.wire) s.wire = false; } },
    { k: 'wireAngleDeg', def: 30, ui: 'range', id: 'mvWireAngle', label: 'mvWireAngleV', ly: 'crease',
      min: 0, max: 90, pass: true, colorOnly: true, int: true,
      txt: function (v) { return Math.round(v) + '°'; } },
    { k: 'creaseScale', def: 1, ui: 'range', id: 'mvCreaseWidth', label: 'mvCreaseWidthV', ly: 'crease',
      min: 0.2, max: 3, scale: 100, pass: true, colorOnly: true,
      txt: function (v) { return v.toFixed(1) + '×'; } },
    { k: 'creaseTaper', def: 50, ui: 'range', id: 'mvCreaseTaper', label: 'mvCreaseTaperV', ly: 'crease',
      min: 0, max: 100, div: 100, pass: true, colorOnly: true, int: true,
      txt: function (v) { return Math.round(v) + '%'; } },
    { k: 'creaseColor', def: '#2b2b2b', ui: 'color', id: 'mvCreaseColor', ly: 'crease', pass: true, colorOnly: true, check: VS.isHex },

    { k: 'uvEdge', def: false, ui: 'check', id: 'mvUvEdge', pass: true, colorOnly: true },
    { k: 'uvIsland', def: false, ui: 'check', id: 'mvUvIsland', pass: true, colorOnly: true },

    { k: 'outline', def: false, ui: 'check', id: 'mvOutline', pass: true, colorOnly: true },

    { k: 'depthEdge', def: false, ui: 'check', id: 'mvDepthEdge', pass: true, colorOnly: true },
    { k: 'depthEdgeThresh', def: 40, ui: 'range', id: 'mvDepthThresh', label: 'mvDepthThreshV', ly: 'dedge',
      min: 0, max: 100, pass: true, colorOnly: true, int: true,
      txt: function (v) { return VS.fmtPct(v); } },
    { k: 'depthGray', def: false, ui: 'check', id: 'mvDepthGray', pass: true, colorOnly: true },
    { k: 'depthGrayRange', def: 100, ui: 'range', id: 'mvDepthGrayRange', label: 'mvDepthGrayRangeV', ly: 'dgray',
      min: 10, max: 100, div: 100, pass: true, int: true,
      txt: function (v) { return Math.round(v) + '%'; } },
    { k: 'depthGrayBg', def: '#000000', ui: 'color', id: 'mvDepthGrayBg', ly: 'dgray', pass: true, check: VS.isHex },

    { k: 'grade', def: false, ui: 'check', id: 'mvGrade', pass: true, colorOnly: true },
    { k: 'gradeSat', def: 1, ui: 'range', id: 'mvGradeSat', label: 'mvGradeSatV', ly: 'grade',
      min: 0, max: 2, scale: 100, pass: true, colorOnly: true,
      txt: function (v) { return Math.round(v * 100) + '%'; } },
    { k: 'gradeContrast', def: 1, ui: 'range', id: 'mvGradeContrast', label: 'mvGradeContrastV', ly: 'grade',
      min: 0, max: 2, scale: 100, pass: true, colorOnly: true,
      txt: function (v) { return Math.round(v * 100) + '%'; } },
    { k: 'gradeBright', def: 0, ui: 'range', id: 'mvGradeBright', label: 'mvGradeBrightV', ly: 'grade',
      min: -1, max: 1, scale: 100, pass: true, colorOnly: true,
      txt: function (v) { return (v > 0 ? '+' : '') + Math.round(v * 100); } },

    { k: 'bg', def: false, ui: 'check', id: 'mvBg', pass: true, colorOnly: true },
    { k: 'bgColor', def: '#ffffff', ui: 'color', id: 'mvBgColor', ly: 'bg',
      pass: true, colorOnly: true, check: VS.isHex },

    { k: 'labels', def: true, ui: 'check', id: 'mvLabels', pass: true, colorOnly: true },
    { k: 'exSize', def: 2048, ui: 'none', int: true,
      check: function (v) { return VS.EX_SIZES.indexOf(Number(v)) >= 0; } },
    { k: 'exGap', def: 0, ui: 'none', int: true,
      check: function (v) { return VS.EX_GAPS.indexOf(Number(v)) >= 0; } },
    { k: 'layerOrder', def: VS.LAYER_ORDER_DEF, ui: 'none', pass: true,
      check: function (v) { return Array.isArray(v); } },
    { k: 'opacity', def: VS.defaultOpacity(), ui: 'none',
      check: function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); },
      fix: VS.normalizeOpacity }
  ];

  /* ---------- 存档与状态 ---------- */

  VS.defaults = function () {
    var d = {};
    VS.FIELDS.forEach(function (f) { d[f.k] = VS.cloneDef(f.def); });
    return d;
  };

  /* 读存档 → 合并默认值 / 校验 / 迁移，返回一份完整配置对象（不写 state） */
  VS.merged = function (key) {
    var d = VS.defaults();
    var raw = {};
    try { raw = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { /* 坏数据整份用默认 */ }
    VS.FIELDS.forEach(function (f) {
      var v = raw[f.k];
      if (v === undefined || !VS.fieldValid(f, v)) return;
      d[f.k] = f.fix ? f.fix(v) : (f.int ? Math.round(v) : v);
    });
    /* 老版本的 mode='line'（白面 + 黑线）拆成「纯色 + 线框」 */
    if (raw.mode === 'line') { d.mode = 'solid'; d.wire = true; }
    if (Array.isArray(d.layerOrder) &&
      (d.layerOrder.join() === VS.LAYER_ORDER_OLD.join() || d.layerOrder.join() === VS.LAYER_ORDER_OLD2.join())) {
      d.layerOrder = VS.LAYER_ORDER_DEF.slice();
    }
    if (Array.isArray(raw.views) && raw.views.length) {
      var v2 = VS.VIEW_ORDER.filter(function (k) { return raw.views.indexOf(k) >= 0; });
      if (v2.length) d.views = v2;
    }
    d.layerOrder = VS.normalizeLayerOrder(d.layerOrder);
    return d;
  };

  /* 把一份配置写进 state（只写参数表里的键，不动 App 的 UI 状态） */
  VS.applyTo = function (state, d) {
    VS.FIELDS.forEach(function (f) {
      if (d && d[f.k] !== undefined) state[f.k] = VS.cloneDef(d[f.k]);
    });
    if (state.wire && state.wireAngle) state.wire = false;
    state.layerOrder = VS.normalizeLayerOrder(state.layerOrder);
    return state;
  };

  /* 从 state 里摘出参数表覆盖的那一份纯配置（不含 App 的 UI 状态） */
  VS.collect = function (state) {
    var o = {};
    VS.FIELDS.forEach(function (f) { o[f.k] = state[f.k]; });
    return o;
  };

  /* ---------- 共享配置的变更通知 ----------
   * 两个 App 在同一页面里常驻时，仅靠 localStorage 不会互相刷新：
   * 这里是同页内存级广播。src 是发起方的标识，发起方据此忽略自己的那一次。 */
  var watchMap = Object.create(null);

  VS.watch = function (key, fn) {
    var list = watchMap[key] || (watchMap[key] = []);
    list.push(fn);
    return function () {
      var i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    };
  };

  VS.publish = function (key, d, src) {
    var list = watchMap[key];
    if (!list || !list.length) return;
    list.slice().forEach(function (fn) {
      try { fn(d, src); } catch (e) { /* 单个订阅者出错不该影响另一边 */ }
    });
  };

  VS.saveFrom = function (state, key, src) {
    var o = VS.collect(state);
    try { localStorage.setItem(key, JSON.stringify(o)); } catch (e) { /* 配额满了不该让 UI 崩 */ }
    VS.publish(key, o, src);
    return o;
  };

  /* 恢复默认：只重置带控件的参数与每层不透明度；不改视图组 / 相机 / 列数 / 顺序 */
  VS.resetTo = function (state) {
    VS.FIELDS.forEach(function (f) {
      if (f.ui === 'none') return;
      state[f.k] = VS.cloneDef(f.def);
    });
    state.opacity = VS.defaultOpacity();
    if (state.wire && state.wireAngle) state.wire = false;
    return state;
  };

  /* 改一个参数：类型归一 + 互斥副作用（不落盘） */
  VS.setField = function (state, k, v) {
    var f = null;
    for (var i = 0; i < VS.FIELDS.length; i++) { if (VS.FIELDS[i].k === k) { f = VS.FIELDS[i]; break; } }
    if (!f) return null;
    state[k] = f.int ? Math.round(Number(v) || 0) : v;
    if (f.onChange) f.onChange(state);
    return f;
  };

  /* 渲染参数：pass:true 的字段按名字对齐 Model3D.viewGrid 的 opts */
  VS.renderOptsFor = function (state, pass, layout, forExport) {
    var o = {
      views: state.views.slice(),
      cell: layout ? layout.cell : 768,
      cellW: layout ? (layout.cellW || layout.cell) : 768,
      cellH: layout ? (layout.cellH || layout.cell) : 768,
      cols: layout ? layout.cols : (state.cols || VS.autoCols(state.views.length)),
      transparent: pass === 'color',
      pass: pass,
      canvasSize: layout ? layout.w : 0
    };
    VS.FIELDS.forEach(function (f) {
      if (!f.pass) return;
      var v = f.div ? state[f.k] / f.div : state[f.k];
      if (f.colorOnly && pass !== 'color') v = false;
      o[f.k] = v;
    });
    o.layerOpacity = {};
    for (var lk in state.opacity) {
      o.layerOpacity[lk] = Math.max(0, Math.min(100, Number(state.opacity[lk]) || 0)) / 100;
    }
    if (layout) o.gap = layout.gap;
    if (forExport) {
      o.labels = false;
      if (pass !== 'color') o.mode = 'solid';
    }
    return o;
  };

  /* ---------- 配置实例 ----------
   * 视图工坊与建模 App 共用同一个存档 key（VS.SET_KEY）：参数名 / 默认值 / 校验 /
   * renderOpts 同源，改任意一边都会广播给另一边。state 仍是各自的对象，
   * 避免把 App 的界面状态混进共享配置。 */
  VS.createSettings = function (opts) {
    opts = opts || {};
    var key = opts.key || VS.SET_KEY;
    var state = opts.state || {};
    VS.FIELDS.forEach(function (f) {
      if (state[f.k] === undefined) state[f.k] = VS.cloneDef(f.def);
    });
    var api = {
      key: key,
      state: state,
      fields: VS.FIELDS,
      load: function () {
        VS.applyTo(state, VS.merged(key));
        return state;
      },
      /* 落盘 + 广播；?nostore=1 时调用方改用 publish()，只在内存里同步 */
      save: function () { return VS.saveFrom(state, key, api); },
      publish: function () { return VS.publish(key, VS.collect(state), api); },
      reset: function () { VS.resetTo(state); api.save(); return state; },
      apply: function (d) { return VS.applyTo(state, d); },
      set: function (k, v) { return VS.setField(state, k, v); },
      renderOpts: function (pass, layout, forExport) {
        return VS.renderOptsFor(state, pass, layout, forExport);
      },
      layout: function (size, gap, cols, compact) {
        return VS.exportLayout(
          state.views.length,
          size == null ? state.exSize : size,
          gap == null ? state.exGap : gap,
          cols == null ? state.cols : cols,
          compact == null ? state.compact : compact
        );
      }
    };
    return api;
  };
})(window);

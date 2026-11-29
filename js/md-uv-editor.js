/* 建模 App · UV 编辑器（从 model-desk.js 抽出的独立模块，约 1.5k 行）
 *
 * 为什么要有这个文件：UV 窗口的绘制、拾取、变换、命令全是一套自洽的东西，
 * 但它当时长在外壳里，让 model-desk.js 变成了 8 千行的单文件。
 * 这里只搬位置、不改逻辑：模块通过 ctx 拿到 st 和外壳动作，
 * 外部调用点仍是 openUVEditor / closeUVEditor / uvCommand / uvRefresh / uvToast。
 *
 * 加载顺序：先于 js/model-desk.js。别在别的文件里重复定义这些 uv* 函数。
 */
(function (global) {
  'use strict';

  function create(ctx) {
    var st = ctx.st, $ = ctx.$;
    var esc = ctx.esc, SeedModel = ctx.SeedModel;
    var setStatus = ctx.setStatus, updateChrome = ctx.updateChrome, updateHud = ctx.updateHud;
    var undo = ctx.undo, redo = ctx.redo, snap = ctx.snap, pushHistory = ctx.pushHistory;
    var paintAll = ctx.paintAll, paintSelection = ctx.paintSelection, applyShading = ctx.applyShading;
    var syncSelectionDoc = ctx.syncSelectionDoc, islandFacesOf = ctx.islandFacesOf;
    /* 「视口里这一槽现在真正显示的那张图」：UV 底图优先用它 —— 节点级 AI 贴图 /
     * 组件表面 / 只挂了 material.map 的老资产都不在图层栈里 */
    var liveSlotImage = ctx.liveSlotImage;

    var UV_SNAP = 0.1;          /* 网格吸附步长（与画布 0.1 网格一致） */
    var UV_ROT_SNAP = 15;       /* 旋转吸附角度 */
    var UV_SCALE_SNAP = 0.05;   /* 缩放的吸附步长 */

    var UV_ICONS = {
      point: '<svg viewBox="0 0 18 18" fill="none"><rect x="6" y="6" width="6" height="6" fill="currentColor"/>' +
        '<path d="M9 1.6v3.8M9 12.6v3.8M1.6 9h3.8M12.6 9h3.8" stroke="currentColor" stroke-width="1"/></svg>',
      edge: '<svg viewBox="0 0 18 18" fill="none"><path d="M4 14 14 4" stroke="currentColor" stroke-width="1.5"/>' +
        '<rect x="2.2" y="12.2" width="3.6" height="3.6" fill="currentColor"/>' +
        '<rect x="12.2" y="2.2" width="3.6" height="3.6" fill="currentColor"/></svg>',
      shell: '<svg viewBox="0 0 18 18" fill="none"><path d="M4.2 5.4 9 3l4.8 2.4v6.6L9 15l-4.8-3z" stroke="currentColor" stroke-width="1.1"/>' +
        '<path d="M4.2 5.4 9 8l4.8-2.6M9 8V15" stroke="currentColor" stroke-width=".8" opacity=".75"/></svg>',
      move: '<svg viewBox="0 0 18 18" fill="none"><path d="M9 2.4v13.2M2.4 9h13.2" stroke="currentColor" stroke-width="1.2"/>' +
        '<path d="m6.8 4.6 2.2-2.2 2.2 2.2M6.8 13.4l2.2 2.2 2.2-2.2M4.6 6.8 2.4 9l2.2 2.2M13.4 6.8 15.6 9l-2.2 2.2" stroke="currentColor" stroke-width="1"/></svg>',
      rotate: '<svg viewBox="0 0 18 18" fill="none"><path d="M15 9a6 6 0 1 1-2.4-4.8" stroke="currentColor" stroke-width="1.2"/>' +
        '<path d="M15.2 2.4v4h-4" stroke="currentColor" stroke-width="1.1"/></svg>',
      scale: '<svg viewBox="0 0 18 18" fill="none"><rect x="3" y="3" width="12" height="12" stroke="currentColor" stroke-width=".9" stroke-dasharray="2 1.6"/>' +
        '<rect x="3" y="10.4" width="4.6" height="4.6" fill="currentColor"/>' +
        '<path d="m10 8 5-5M15 3h-3.4M15 3v3.4" stroke="currentColor" stroke-width="1"/></svg>'
    };

    /* 菜单只放**已经能用**的命令；截图里有、还没做的项标 todo，点一下只在状态行说明计划编号。
     * 这样「分析截图 UI」和「不撒谎」两件事能同时成立。 */
    var UV_MENUS = [
      { k: '编辑', items: [
        { t: '撤销', c: 'undo', s: 'Ctrl+Z' }, { t: '重做', c: 'redo', s: 'Ctrl+Y' }, { sep: 1 },
        { t: '全选 UV', c: 'selAll', s: 'Ctrl+A' }, { t: '清除选择', c: 'selNone' }, { t: '反向选择', c: 'selInvert' }
      ] },
      { k: '创建', items: [
        { t: '平面投影（XZ）', c: 'projXZ' }, { t: '平面投影（XY）', c: 'projXY' }, { t: '平面投影（ZY）', c: 'projZY' },
        { t: '圆柱投影（绕 Y）', c: 'projCyl' }, { t: '球形投影（绕 Y）', c: 'projSphere' },
        { t: '盒式投影', c: 'projBox' }, { sep: 1 }, { t: '自动展开', c: 'unwrap' }
      ] },
      { k: '选择', items: [
        { t: '点模式', c: 'modePoint', s: '1' }, { t: '边模式', c: 'modeEdge', s: '2' }, { t: '壳模式', c: 'modeShell', s: '3' },
        { sep: 1 }, { t: '全选', c: 'selAll' }, { t: '清除选择', c: 'selNone' }, { t: '反向选择', c: 'selInvert' },
        { t: '扩选到整个壳', c: 'growShell' }
      ] },
      { k: '切割/缝合', items: [
        { t: '沿边切割', c: 'seamCut' }, { t: '缝合 UV', c: 'stitch' }, { t: '分离 UV 壳', c: 'sepShells' }
      ] },
      { k: '修改', items: [
        { t: '对齐 U 最小', c: 'alignU0' }, { t: '对齐 U 中心', c: 'alignUC' }, { t: '对齐 U 最大', c: 'alignU1' },
        { t: '对齐 V 最小', c: 'alignV0' }, { t: '对齐 V 中心', c: 'alignVC' }, { t: '对齐 V 最大', c: 'alignV1' },
        { sep: 1 }, { t: '反转 U', c: 'flipU' }, { t: '反转 V', c: 'flipV' }, { t: '旋转 90°', c: 'rot90' },
        { t: '统一尺寸', c: 'normalize' }, { t: '排布 UV', c: 'pack' }, { t: '重排 UV（铺满）', c: 'repack' }
      ] },
      { k: '工具', items: [
        { t: '移动 UV', c: 'tmMove', s: 'W' }, { t: '旋转 UV', c: 'tmRotate', s: 'E' }, { t: '缩放 UV', c: 'tmScale', s: 'R' },
        { sep: 1 }, { t: '网格吸附 0.1', c: 'snap' }
      ] },
      { k: '视图', items: [
        { t: '适应视图', c: 'fit', s: 'F' }, { t: '放大', c: 'zoomIn' }, { t: '缩小', c: 'zoomOut' },
        { sep: 1 }, { t: '显示网格', c: 'grid' }, { t: '显示标尺', c: 'ruler' }
      ] },
      { k: '图像', items: [
        { t: '载入图片', c: 'imgLoad' }, { t: '清除图片', c: 'imgClear' }, { sep: 1 },
        { t: '投射烘焙（从原画重采样）…', c: 'projbake' }, { sep: 1 },
        { t: '棋盘格底图', c: 'checkerToggle' }
      ] },
      { k: '纹理', items: [
        { t: '模型贴图', c: 'mapTex' }, { t: '棋盘格底图', c: 'checkerToggle' },
        { sep: 1 }, { t: '刷新画布', c: 'refresh' }
      ] },
      { k: 'UV 集', items: [
        { t: '默认 UV 集', c: 'uvsetNone' }, { t: '新建 UV 集（待做）', todo: 'X5g' }
      ] },
      { k: '帮助', items: [{ t: '快捷键与操作说明', c: 'help' }] }
    ];

    function uvWin() { return $('mdUvWin'); }

    /* 画布内的轻提示：2.2 秒淡出。所有命令 / 未实现项 / 空点选择都走这里，
     * 避免「点了没反应」的错觉。 */
    var uvToastTimer = 0;
    function uvToast(text, isErr) {
      var el = $('mdUvToast');
      if (!el) return;
      clearTimeout(uvToastTimer);
      if (!text) { el.classList.remove('on'); return; }
      el.textContent = text;
      el.classList.toggle('err', !!isErr);
      el.classList.add('on');
      uvToastTimer = setTimeout(function () {
        var now = $('mdUvToast');
        if (now) now.classList.remove('on');
      }, 2200);
    }
    function uvMeshReady() {
      if (!st.mesh || !st.doc) return false;
      if (global.SeedUV) global.SeedUV.ensure(st.mesh);
      return true;
    }

    /* ---------- 材质槽（与材质页 / 绘画工具箱同源） ---------- */
    function uvCurrentSlot() {
      if (!st.uv.open && ctx.mix && ctx.mix.currentSlot) return ctx.mix.currentSlot() | 0;
      var s = st.uv.slot;
      /* 换对象（新建 / 点大纲 / 左栏切组件）之后，st.uv.slot 还停在上一个对象的槽号，
       * 而新网格根本不用这个槽 —— 于是「当前槽」读出来是一张空图：左栏只剩自己、
       * 底图空白、独立重排报「取不到可用贴图」。这里以当前网格的 faceSlots 为准校一次，
       * 不属于这张网格就退到它自己的第一个槽（并写回，免得每帧都算）。 */
      var m = st.mesh;
      if (m && m.faceSlots && m.faceSlots.length) {
        var owned = false;
        if (s != null && s >= 0) {
          for (var i = 0; i < m.faceSlots.length; i++) {
            if ((m.faceSlots[i] | 0) === (s | 0)) { owned = true; break; }
          }
        }
        if (!owned) {
          s = m.faceSlots[0] | 0;
          st.uv.slot = s;
        }
      }
      if (s == null || s < 0) s = (ctx.mix && ctx.mix.currentSlot) ? ctx.mix.currentSlot() : 0;
      return s | 0;
    }
    function uvSlotNames() {
      return (st.doc && st.doc.materials && st.doc.materials.slotNames) || [];
    }
    function uvSlotName(slot) {
      var names = uvSlotNames();
      return names[slot] || ('槽 ' + (slot + 1));
    }
    /* 下拉里只放「这个对象实际用到」的槽：场景里并排几个模型时，
     * 不该出现别人模型的材质。
     * 以当前网格的 faceSlots 为准 —— doc.meshSlots 是「归属」缓存，只增不减，
     * 面被改派到别的槽之后它还留着旧下标，拿它当依据会列出空槽。
     * 网格没有逐面槽信息时才退回归属表 / 全量。 */
    function uvSlotList() {
      var out = [], seen = Object.create(null), i;
      var m = st.mesh, names = uvSlotNames();
      if (m && m.faceSlots && m.faceSlots.length) {
        for (i = 0; i < m.faceSlots.length; i++) {
          var s = m.faceSlots[i] | 0;
          if (s < 0 || (names.length && s >= names.length)) continue;
          if (!seen[s]) { seen[s] = 1; out.push(s); }
        }
      }
      if (!out.length) {
        try {
          var own = SeedModel.Scene && SeedModel.Scene.slotsOf && SeedModel.Scene.slotsOf(st.doc, st.node);
          if (own) for (i = 0; i < own.length; i++) {
            s = own[i] | 0;
            if (!seen[s]) { seen[s] = 1; out.push(s); }
          }
        } catch (e) {}
      }
      if (!out.length) {
        var n = Math.max(1, names.length);
        for (i = 0; i < n; i++) out.push(i);
      }
      out.sort(function (a, b) { return a - b; });
      return out;
    }
    /* 选择 / 拾取只命中当前槽的面；其它槽在画布上只做灰显参考 */
    function uvFaceAllowed(faceIndex) {
      var m = st.mesh;
      if (!m || !m.faceSlots || !m.faceSlots.length) return true;
      return (m.faceSlots[faceIndex] | 0) === uvCurrentSlot();
    }
    function uvCornerAllowed(corner) {
      var m = st.mesh;
      if (!m || !m.faceSlots || !m.faceSlots.length || !global.SeedUV) return true;
      var pg = global.SeedUV.pointGroups(m);
      var f = pg.faceOfCorner ? pg.faceOfCorner[corner] : -1;
      return f == null || f < 0 ? true : uvFaceAllowed(f);
    }
    function uvFilterCornersAllowed(arr) {
      var m = st.mesh;
      if (!m || !m.faceSlots || !m.faceSlots.length) return arr || [];
      var pg = global.SeedUV ? global.SeedUV.pointGroups(m) : null;
      if (!pg) return arr || [];
      var out = [];
      for (var i = 0; i < (arr || []).length; i++) {
        var f = pg.faceOfCorner ? pg.faceOfCorner[arr[i]] : -1;
        if (f == null || f < 0 || uvFaceAllowed(f)) out.push(arr[i]);
      }
      return out;
    }

    function uvRenderSlots() {
      var sel = $('mdUvSlot');
      if (!sel) return;
      var slots = uvSlotList(), html = '';
      for (var i = 0; i < slots.length; i++) {
        html += '<option value="' + slots[i] + '">' + esc(uvSlotName(slots[i])) + '</option>';
      }
      sel.innerHTML = html;
      /* 当前槽可能不在列表里（材质页切到了这个网格没用到的槽）：落到第一个可用槽，
       * 否则下拉会显示空白，底图 / 图层列表也跟着指向一个没有面的槽 */
      var cur = uvCurrentSlot();
      if (slots.indexOf(cur) < 0) { cur = slots[0]; st.uv.slot = cur; }
      sel.value = String(cur);
    }

    /* 只读图层面板：按合成顺序列出当前槽的层。
     * 眼睛只改预览显隐（不写配置、不进历史），点行 = 只看这一层，再点回到合成。 */
  /* ---------- 共享贴图的组件（左栏） ----------
   * 同一个材质槽可能被多个对象共用：它们共享同一张贴图，各占自己的 UV 区域。
   * 这里算出「谁在用这张贴图」，点一行就切到那个对象；画布上只高亮它占的部位，
   * 其余共用者以淡蓝轮廓作为参照画出来。 */
  /* 当前槽用的这张图（空串 = 白模，没有贴图） */
  function uvSlotImageUrl(slot) {
    return ((st.doc && st.doc.materials && st.doc.materials.slotMaps) || [])[slot] || '';
  }
  /* 一个网格里「落在这张图上」的面下标。
   * 有图：所有指向同一张图（地址相同）的槽都算 —— 复制出来的组件用的是自己的槽号，
   * 但槽里放的是同一张图，对用户来说就是「共享这张贴图」；
   * 没图（白模）：退回「同一槽号」，因为此时没有图可判断。 */
  function uvFacesOnImage(mesh, slot, url) {
    var out = [];
    if (!mesh || !mesh.faceSlots) return out;
    var maps = (st.doc && st.doc.materials && st.doc.materials.slotMaps) || [];
    for (var i = 0; i < mesh.faceSlots.length; i++) {
      var s = mesh.faceSlots[i] | 0;
      if (url ? ((maps[s] || '') === url) : (s === slot)) out.push(i);
    }
    return out;
  }
  function uvSharedOwners(slot) {
    var doc = st.doc, S = SeedModel.Scene, out = [];
    if (!doc || !S || !S.getMesh) return out;
    var url = uvSlotImageUrl(slot);
    (doc.nodes || []).forEach(function (n) {
      if (!n || n.type !== 'mesh' || !n.meshRef) return;
      var mesh = null;
      try { mesh = S.getMesh(doc, { meshRef: n.meshRef, type: 'mesh' }); } catch (e) { mesh = null; }
      if (!mesh || !mesh.faceSlots) return;
      var hits = uvFacesOnImage(mesh, slot, url);
      if (!hits.length) return;
      out.push({
        id: n.id, name: n.name || n.meshRef, ref: n.meshRef,
        faces: hits.length, total: mesh.faceSlots.length,
        active: !!(st.node && st.node.id === n.id)
      });
    });
    return out;
  }
  function uvRenderComps() {
    var host = $('mdUvComps');
    if (!host) return;
    var slot = uvCurrentSlot();
    var rows = uvSharedOwners(slot);
    /* 勾选态按「还在这张图上」过滤一次：换对象 / 换槽后旧勾选自动失效，
     * 免得批量重排去打一个已经不在这张图上的组件。 */
    var alive = Object.create(null), picked = 0;
    rows.forEach(function (r) { if (st.uv.batchSel[r.id]) { alive[r.id] = 1; picked++; } });
    st.uv.batchSel = alive;
    var html = '<div class="md-uvc-h">共享这张贴图的组件 <em>' + rows.length + '</em></div>';
    if (!rows.length) {
      host.innerHTML = html + '<div class="md-uvk-note">当前槽没有组件占用</div>';
      return;
    }
    html += '<div class="md-uvc-list">';
    rows.forEach(function (r) {
      var on = !!alive[r.id];
      html += '<div class="md-uvc-line">' +
        '<button type="button" class="md-uvc-chk' + (on ? ' on' : '') + '" data-uvbatch="' + esc(r.id) +
          '" title="勾选后加入批量独立重排" aria-pressed="' + (on ? 'true' : 'false') + '">' +
          (on ? '✓' : '') + '</button>' +
        '<button type="button" class="md-uvc-row' + (r.active ? ' on' : '') +
          '" data-uvcomp="' + esc(r.id) + '" title="' + esc(r.name) + '：占用 ' + r.faces + ' / ' + r.total + ' 面">' +
          '<i></i><span>' + esc(r.name) + '</span><b>' + r.faces + ' 面</b></button>' +
        '</div>';
    });
    html += '</div>';
    html += '<div class="md-uvc-acts">' +
      '<button type="button" data-uvact="batchAll">全选</button>' +
      '<button type="button" data-uvact="batchNone">清空</button>' +
      '<button type="button" class="md-uvc-go" data-uvact="batchDetach"' + (picked ? '' : ' disabled') + '>' +
        '批量重排' + (picked ? '（' + picked + '）' : '') + '</button>' +
      '</div>';
    html += '<div class="md-uvc-note">槽 <b>' + esc(uvSlotName(slot)) + '</b> · 点名字切过去看它占的部位；' +
      '勾选几个就批量重排几个，每个各自脱离原贴图</div>';
    host.innerHTML = html;
  }
  /* 切到某个组件：走大纲行点击（与手动选中同一条路径，选择集 / 激活对象一起切） */
  function uvPickComp(id) {
    if (!id || !st.doc) return false;
    var row = document.querySelector('[data-md-node="' + id + '"]');
    if (!row) return false;
    row.click();
    st.uv.viewNode = id;
    st.uv.corners = [];
    st.uv.cornerSet = Object.create(null);
    st.uv.selFaces = Object.create(null);
    st.uv.faceCache = null;
    st.uv.ghostCache = null;
    setTimeout(function () {
      if (!st.uv.open) return;
      uvMeshReady();
      uvRenderComps();
      uvRenderSlots();
      uvRenderLayerPanel();
      uvFit();
      uvRefresh();
      setStatus('UV 编辑器：已切到「' + ((st.node && st.node.name) || id) + '」');
    }, 0);
    return true;
  }
  /* 其它共用者：淡蓝只读轮廓。
   * 这一层不受「显示其它槽的岛」开关管：左栏既然列出「共享这张贴图的组件」，
   * 画布上就得能看到别人占的那块，否则点组件切过去也只能看到孤零零一个自己。
   * 开关管的只是「其它槽」的灰显参照。 */
  function uvDrawGhost(ctx) {
    var slot = uvCurrentSlot();
    var owners = uvSharedOwners(slot).filter(function (o) { return !o.active; });
    if (!owners.length) return;
    var url = uvSlotImageUrl(slot);
    var key = slot + '|' + (url ? String(url.length) + url.slice(-24) : '-') + '|' +
      owners.map(function (o) { return o.id + ':' + o.faces; }).join(',') +
      '|' + Math.round(st.uv.cu * 1e5) + ',' + Math.round(st.uv.cv * 1e5) + ',' + Math.round(st.uv.scale * 1e3);
    var cache = st.uv.ghostCache;
    if (!cache || cache.key !== key) {
      var S = SeedModel.Scene;
      var path = typeof global.Path2D === 'function' ? new global.Path2D() : null;
      if (path) {
        owners.forEach(function (o) {
          var mesh = null;
          try { mesh = S.getMesh(st.doc, { meshRef: o.ref, type: 'mesh' }); } catch (e) { mesh = null; }
          if (!mesh || !mesh.faceSlots) return;
          if (global.SeedUV) global.SeedUV.ensure(mesh);
          var off = mesh.faceOffsets, uv = mesh.uvs;
          var drawn = 0;
          /* 共用者占的「同一张图」上的面（复制出来的组件槽号不同、图相同） */
          var faces = uvFacesOnImage(mesh, slot, url);
          for (var fi = 0; fi < faces.length && drawn < 4000; fi++) {
            var f = faces[fi];
            var s0 = off[f], e0 = off[f + 1];
            if (e0 - s0 < 3) continue;
            var first = true;
            for (var k = s0; k < e0; k++) {
              var pt = uvProject(uv[k * 2] || 0, uv[k * 2 + 1] || 0);
              if (first) { path.moveTo(pt[0], pt[1]); first = false; }
              else path.lineTo(pt[0], pt[1]);
            }
            path.closePath();
            drawn++;
          }
        });
      }
      cache = st.uv.ghostCache = { key: key, path: path };
    }
    if (!cache.path) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(96,132,180,.42)';
    ctx.lineWidth = 1;
    ctx.stroke(cache.path);
    ctx.restore();
  }

  /* ---------- 独立重排：重排 UV + 用旧 UV 从旧贴图重采样 ---------- */
  /* 目标三角放大 1.5% 再画：相邻三角之间不留发丝缝（重叠区颜色本来就一致） */
  function uvWarpTri(g, src, S, D) {
    var cx = (D[0] + D[2] + D[4]) / 3, cy = (D[1] + D[3] + D[5]) / 3;
    var E = [];
    for (var i = 0; i < 6; i += 2) E.push(cx + (D[i] - cx) * 1.015, cy + (D[i + 1] - cy) * 1.015);
    var x1 = S[0], y1 = S[1], x2 = S[2], y2 = S[3], x3 = S[4], y3 = S[5];
    var den = (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3);
    if (!den) return;
    var a = ((E[0] - E[4]) * (y2 - y3) - (E[2] - E[4]) * (y1 - y3)) / den;
    var c = ((x1 - x3) * (E[2] - E[4]) - (x2 - x3) * (E[0] - E[4])) / den;
    var b = ((E[1] - E[5]) * (y2 - y3) - (E[3] - E[5]) * (y1 - y3)) / den;
    var d = ((x1 - x3) * (E[3] - E[5]) - (x2 - x3) * (E[1] - E[5])) / den;
    var e = E[0] - a * x1 - c * y1;
    var f = E[1] - b * x1 - d * y1;
    g.save();
    g.beginPath();
    g.moveTo(E[0], E[1]); g.lineTo(E[2], E[3]); g.lineTo(E[4], E[5]);
    g.closePath();
    g.clip();
    g.setTransform(a, b, c, d, e, f);
    g.drawImage(src, 0, 0, src.width, src.height, 0, 0, src.width, src.height);
    g.restore();
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  /* 新图 = 旧贴图在旧 UV 处的样子，铺到新 UV 的位置上。
   * 逐面按三角扇做仿射重投影 —— 与绘制同构，保证每个角都覆盖到。 */
  function uvResampleFromOld(oldUvs, newUvs, src, mesh, slot, size) {
    var out = document.createElement('canvas');
    out.width = size; out.height = size;
    var g = out.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, size, size);
    var SW = src.width || size, SH = src.height || size;
    var off = mesh.faceOffsets, fs = mesh.faceSlots;
    for (var f = 0; f < mesh.faceIds.length; f++) {
      if (fs && (fs[f] | 0) !== slot) continue;
      var s0 = off[f], e0 = off[f + 1];
      if (e0 - s0 < 3) continue;
      for (var k = s0 + 1; k < e0 - 1; k++) {
        var i0 = s0, i1 = k, i2 = k + 1;
        var sT = [
          oldUvs[i0 * 2] * SW, (1 - oldUvs[i0 * 2 + 1]) * SH,
          oldUvs[i1 * 2] * SW, (1 - oldUvs[i1 * 2 + 1]) * SH,
          oldUvs[i2 * 2] * SW, (1 - oldUvs[i2 * 2 + 1]) * SH
        ];
        var dT = [
          newUvs[i0 * 2] * size, (1 - newUvs[i0 * 2 + 1]) * size,
          newUvs[i1 * 2] * size, (1 - newUvs[i1 * 2 + 1]) * size,
          newUvs[i2 * 2] * size, (1 - newUvs[i2 * 2 + 1]) * size
        ];
        uvWarpTri(g, src, sT, dT);
      }
    }
    return out;
  }
  /* 取「这一槽现在看起来的样子」当重采样源。三种来源按可靠性排：
   * ① 图层栈合成图 —— 有笔迹 / 图层时这就是屏幕上那张；
   * ② 视口材质上真正挂着的图 —— 导入的 atlas 走这条（slotMaps 可能还没解码完）；
   * ③ 文档里的 slotMaps 地址，异步解码兜底。
   * 三条都取不到才算「没有贴图」，不能只认 ① —— 只认 ① 会把「导入的 atlas」
   * 误报成「还没有贴图」，这正是独立重排按不动的原因。 */
  function uvDetachSource(slot, cb) {
    var MIX = ctx.mix;
    var src = null;
    try { src = (MIX && MIX.composedCanvas) ? MIX.composedCanvas(slot) : null; } catch (e) { src = null; }
    if (src && (src.width || src.naturalWidth)) { cb(src); return; }
    try { src = (MIX && MIX.liveSlotImage) ? MIX.liveSlotImage(slot) : null; } catch (e) { src = null; }
    if (src && (src.width || src.naturalWidth)) { cb(src); return; }
    var url = ((st.doc && st.doc.materials && st.doc.materials.slotMaps) || [])[slot] || '';
    if (!url) { cb(null); return; }
    var img = new global.Image();
    img.onload = function () {
      var cv = document.createElement('canvas');
      cv.width = img.naturalWidth || img.width;
      cv.height = img.naturalHeight || img.height;
      cv.getContext('2d').drawImage(img, 0, 0);
      cb(cv);
    };
    img.onerror = function () { cb(null); };
    img.src = url;
  }
  /* 选中的面（UV 角 → 面稳定 ID）；没选就退回「这一槽的全部面」。
   * 重排的单位是 UV 岛，所以选到岛里任一面就会带出整座岛 —— 这是 DCC 的常规行为。 */
  function uvDetachFaces(slot) {
    var mesh = st.mesh, S = global.SeedUV;
    var all = [];
    for (var i = 0; i < mesh.faceSlots.length; i++) {
      if ((mesh.faceSlots[i] | 0) === slot) all.push(mesh.faceIds[i]);
    }
    if (!all.length) return { faces: all, whole: true };
    var corners = st.uv.corners || [];
    if (!corners.length || !S || !S.faceIdsOfCorners) return { faces: all, whole: true };
    var picked = S.faceIdsOfCorners(mesh, corners) || [];
    var want = Object.create(null);
    for (var k = 0; k < all.length; k++) want[all[k]] = 1;
    var use = [];
    for (var j = 0; j < picked.length; j++) if (want[picked[j]]) use.push(picked[j]);
    return use.length ? { faces: use, whole: false } : { faces: all, whole: true };
  }
  /* 独立重排：把这批面的 UV 重新铺满，再用旧 UV 从旧贴图重采样出一张新图，
   * 最后把新图写成「这个对象独占的一个新槽」的底座，并清掉旧槽复制过来的图层栈 ——
   * 这样视觉上一模一样，但已经不再引用原贴图（导出 / 存盘都只带新图）。 */
  /* 单个组件：重排 + 重采样 + 落到独占槽。cb(ok, why) 必须在**每个出口**都调 ——
   * 批量重排靠它串行推进，漏一个出口整批就卡在那儿不动了。 */
  function uvDetachRepackOne(slot, cb) {
    var done = function (ok, why) { if (cb) cb(!!ok, why || ''); };
    var mesh = st.mesh;
    var MIX = ctx.mix, S = SeedModel.Scene;
    if (!mesh || !mesh.faceSlots) { uvToast('没有可重排的网格'); done(false, '没有网格'); return false; }
    if (!MIX) { uvToast('贴图模块不可用'); done(false, '贴图模块不可用'); return false; }
    var plan = uvDetachFaces(slot);
    if (!plan.faces.length) { uvToast('这个槽没有面可以重排'); done(false, '这个槽没有面'); return false; }
    /* 旧 UV 必须在重排前拷一份：重排是原地改写 mesh.uvs */
    var oldUvs = new Float32Array(mesh.uvs);
    setStatus('独立重排：正在取当前贴图…');
    uvDetachSource(slot, function (src) {
      if (!src || !(src.width || src.naturalWidth)) {
        uvToast('这一槽取不到可用贴图（白模或贴图未就绪）');
        done(false, '取不到可用贴图');
        return;
      }
      var faceIds = plan.faces;
      var repacked = false;
      var ok = uvApplyEdit('独立重排并脱离原贴图', function () {
        repacked = !!(global.SeedUV && global.SeedUV.repack(mesh, { faceIds: faceIds }));
        return repacked;
      }, '重排中…');
      if (!ok || !repacked) {
        uvToast('重排没有产生变化（岛可能已经铺满）');
        done(false, '重排没有产生变化');
        return;
      }
      /* 重采样：新 UV 位置上补旧 UV 处取来的颜色，等效于「按新布局重烤一遍贴图」 */
      var size = Math.min(2048, Math.max(512, src.width || 1024));
      var tex = uvResampleFromOld(oldUvs, mesh.uvs, src, mesh, slot, size);
      var dataUrl = tex.toDataURL('image/png');
      /* 脱离：先切出这个对象独占的槽（贴图与配置一起复制），再把自己的图写回去 */
      var target = slot;
      try {
        var ref = (st.node && st.node.meshRef) || 'main';
        var map = S.isolateMeshSlots ? S.isolateMeshSlots(st.doc, mesh, ref, [slot]) : null;
        if (map && map[slot] != null) target = map[slot] | 0;
      } catch (e) {}
      var finish = function () {
        /* 新图写进独占槽的底座；旧槽的图层栈不跟过来（否则旧贴图会被再叠一遍，等于没脱离） */
        if (MIX.clearLayers) { try { MIX.clearLayers(target); } catch (e) {} }
        if (ctx.setSlotMap) { try { ctx.setSlotMap(target, dataUrl); } catch (e) {} }
        else if (st.doc && st.doc.materials) {
          st.doc.materials.slotMaps = st.doc.materials.slotMaps || [];
          st.doc.materials.slotMaps[target] = dataUrl;
        }
        /* 挂到材质上：applySlotTexture 要的是 Texture，不是 data URL ——
         * 直接把字符串塞进去会让材质 map 变成字符串，three 内部 copy() 抛错。 */
        if (ctx.applySlotTexture) {
          try {
            var tex2 = ctx.sharedTexture ? ctx.sharedTexture(dataUrl) : null;
            if (tex2) ctx.applySlotTexture(target, tex2);
          } catch (e) {}
        }
        st.uv.slot = target;
        st.uv.preview = 'all';
        st.uv.previewHidden = Object.create(null);
        st.uv.faceCache = null;
        st.uv.ghostCache = null;
        uvRenderComps();
        uvRenderSlots();
        uvRenderLayerPanel();
        uvSyncModelMap();
        uvRefresh();
        setStatus('独立重排完成：' + faceIds.length + ' 面（' + (plan.whole ? '整槽' : '选中部位') +
          '）已重排，新贴图 ' + tex.width + '²，落到独占槽「' + uvSlotName(target) + '」，不再引用原贴图');
      };
      finish();
      done(true);
    });
    return true;
  }
  /* 工具栏那颗按钮：只处理当前激活对象 */
  function uvDetachRepack() { return uvDetachRepackOne(uvCurrentSlot(), null); }

  /* 在某个网格上找「映射到这张图」的槽号。批量重排时每个组件有各自的槽，
   * 不能沿用切换前的 st.uv.slot —— 那是上一个对象的。 */
  function uvSlotForUrl(mesh, url) {
    if (!mesh || !mesh.faceSlots) return -1;
    var maps = (st.doc && st.doc.materials && st.doc.materials.slotMaps) || [];
    for (var i = 0; i < mesh.faceSlots.length; i++) {
      var s = mesh.faceSlots[i] | 0;
      if (!url || ((maps[s] || '') === url)) return s;
    }
    return -1;
  }
  function uvBatchAll(on) {
    var rows = uvSharedOwners(uvCurrentSlot());
    var next = Object.create(null);
    if (on) rows.forEach(function (r) { next[r.id] = 1; });
    st.uv.batchSel = next;
    uvRenderComps();
    setStatus((on ? '已全选 ' + rows.length + ' 个共用组件' : '已清空勾选') + '（批量独立重排）');
  }
  /* 批量独立重排：对勾选的每个组件逐个「切过去 → 重排 → 脱离」。
   *
   * 必须串行：每一步都要改 st.mesh / st.uv.slot / st.node（全局单例），
   * 并发会让后一个把前一个的网格换掉，重采样就写到别人身上。
   * 每个组件重排完会切出自己的独占槽，所以原共享图上的人会一个个减少 ——
   * 这正是「脱离」的意思，因此待办列表要在开始时就定下来。 */
  function uvDetachRepackBatch() {
    var slot = uvCurrentSlot();
    var url = uvSlotImageUrl(slot);
    var rows = uvSharedOwners(slot);
    var sel = rows.filter(function (r) { return st.uv.batchSel[r.id]; });
    if (!sel.length) { uvToast('先在左栏勾选要重排的组件'); return false; }
    /* 勾的是「组件」，就按整个组件处理：清掉 UV 选择，
     * 否则第一个对象会沿用上一次的零散选中，只重排局部（其余对象在 uvPickComp 里已被清空）。 */
    st.uv.corners = [];
    st.uv.cornerSet = Object.create(null);
    st.uv.selFaces = Object.create(null);
    var i = 0, okCount = 0, skipped = [];
    var step = function () {
      if (i >= sel.length) {
        st.uv.batchSel = Object.create(null);
        uvRenderComps();
        setStatus('批量独立重排：' + okCount + ' / ' + sel.length + ' 个组件已脱离原贴图' +
          (skipped.length ? '；跳过 ' + skipped.join('、') : ''));
        if (!okCount) uvToast('批量重排没有成功（' + skipped.join('、') + '）', true);
        return;
      }
      var r = sel[i++];
      uvPickComp(r.id);
      /* uvPickComp 里换 st.mesh 是排在 setTimeout(0) 的，等它落地再动手 */
      setTimeout(function () {
        var s2 = uvSlotForUrl(st.mesh, url);
        if (s2 >= 0) st.uv.slot = s2;
        uvDetachRepackOne(s2 >= 0 ? s2 : uvCurrentSlot(), function (good, why) {
          if (good) okCount++; else skipped.push(r.name + '（' + why + '）');
          step();
        });
      }, 280);
    };
    setStatus('批量独立重排：共 ' + sel.length + ' 个组件，逐个重排并脱离原贴图…');
    step();
    return true;
  }
  function uvRenderLayerPanel() {
      var host = $('mdUvLayers');
      if (!host) return;
      var MIX = ctx.mix;
      var rows = (MIX && MIX.layersOf) ? MIX.layersOf(uvCurrentSlot()) : [];
      if (!rows.length) {
        host.innerHTML = '<div class="md-uvk-note">当前槽没有图层（白模）</div>';
        return;
      }
      var preview = st.uv.preview || 'all';
      var hidden = st.uv.previewHidden || {};
      var html = '';
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var solo = preview === r.id;
        var off = !!hidden[r.id] || r.visible === false;
        var eye = r.readOnly ? '<span class="md-uvk-eye off">—</span>' :
          '<button type="button" class="md-uvk-eye' + (off ? ' off' : '') + '" data-uvlid="' +
          esc(r.id) + '" title="仅预览显隐（不改图层配置）">' + (off ? '○' : '●') + '</button>';
        var mask = r.hasMask ? '<b class="md-uvk-lmask" title="该层有遮罩">遮罩</b>' : '';
        var pct = r.opacity != null && r.opacity < 1 ? Math.round(r.opacity * 100) + '%' : '';
        html += '<div class="md-uvk-lrow' + (solo ? ' on' : '') + (off ? ' off' : '') +
          '" data-uvsolo="' + esc(r.id) + '" title="点击只看这一层，再点回到合成">' +
          eye + '<span class="md-uvk-lname">' + esc(r.name) + '</span>' +
          (pct ? '<b class="md-uvk-lop">' + pct + '</b>' : '') + mask + '</div>';
      }
      host.innerHTML = html;
    }
    function uvAfterPreviewChange() {
      uvRenderLayerPanel();
      uvSyncModelMap();
      uvUpdateChrome();
      uvDraw();
    }
    function uvToggleSolo(id) {
      st.uv.preview = (st.uv.preview === id) ? 'all' : id;
      uvAfterPreviewChange();
      setStatus(st.uv.preview === 'all' ? '图层预览：合成' : '图层预览：只看这一层（再点一次取消）');
    }
    function uvToggleLayerEye(id) {
      var hidden = st.uv.previewHidden || (st.uv.previewHidden = Object.create(null));
      if (hidden[id]) delete hidden[id]; else hidden[id] = true;
      st.uv.preview = 'all';
      uvAfterPreviewChange();
      setStatus(hidden[id] ? '已隐藏该层的预览（不修改图层配置）' : '已恢复该层的预览');
    }
    function uvAfterSlotChange(changed, fromUser) {
      if (st.uv.corners.length) uvSetCornersRaw(st.uv.corners);
      uvRenderSlots();
      uvRenderLayerPanel();
      uvSyncModelMap();
      uvUpdateChrome();
      uvDraw();
      if (fromUser) setStatus('UV 当前材质槽：' + uvSlotName(uvCurrentSlot()));
    }
    function uvSetSlot(slot) {
      slot = Math.round(Number(slot) || 0);
      var prev = uvCurrentSlot();
      st.uv.preview = 'all';
      st.uv.previewHidden = Object.create(null);
      st.uv.slot = slot;
      if (ctx.setSlot) {
        /* MIX 是单一真源；它可能拒绝不在对象上的槽，所以写完要读回真实值 */
        ctx.setSlot(slot);
        if (ctx.mix && ctx.mix.currentSlot) st.uv.slot = ctx.mix.currentSlot() | 0;
      }
      uvAfterSlotChange(prev !== st.uv.slot, true);
    }
    /* 材质页 / 绘画工具箱切槽时跟着换底图与列表；窗口没开只记下槽位 */
    if (ctx.mix && ctx.mix.onSlotChange) {
      ctx.mix.onSlotChange(function (slot) {
        slot = slot | 0;
        if (st.uv.open && st.uv.slot === slot) return;
        st.uv.slot = slot;
        st.uv.preview = 'all';
        st.uv.previewHidden = Object.create(null);
        if (st.uv.open) uvAfterSlotChange(true, false);
      });
    }

    /* ---------- 窗口 DOM ---------- */
    function uvModeBtn(mode, label) {
      var cmd = 'mode' + mode.charAt(0).toUpperCase() + mode.slice(1);
      return '<button type="button" class="md-uv-tbtn" data-uvact="' + cmd + '" title="' + label + '模式">' +
        UV_ICONS[mode] + '<span>' + label + '</span></button>';
    }

    function uvKitGroup(key, title, body, open) {
      return '<div class="md-uvk-grp' + (open ? ' open' : '') + '" data-uvgrp="' + key + '">' +
        '<button type="button" class="md-uvk-gt" data-uvsec="' + key + '"><i>▸</i><span>' + title + '</span></button>' +
        '<div class="md-uvk-gb">' + body + '</div></div>';
    }

    function uvKitHtml() {
      var selBtns = uvModeBtn('point', '点') + uvModeBtn('edge', '边') + uvModeBtn('shell', '壳');
      return [
        '<div class="md-uvk-head"><b>UV 工具包</b><button type="button" class="md-uvk-help" data-uvact="help" title="操作说明">帮助</button></div>',
        '<div class="md-uvk-sec">',
        '  <div class="md-uvk-title">选择</div>',
        '  <div class="md-uvk-grid">' + selBtns + '</div>',
        '  <div class="md-uvk-row"><span>拾取</span><b>点 / 边 / 壳</b></div>',
        '  <div class="md-uvk-row"><span>框选</span><b>空白处拖矩形</b></div>',
        '  <div class="md-uvk-row"><span>对象</span><b class="off">禁用</b></div>',
        '  <div class="md-uvk-row"><span>选择约束</span><b class="off">禁用</b></div>',
        '  <div class="md-uvk-acts">',
        '    <button type="button" data-uvact="selAll">全部</button>',
        '    <button type="button" data-uvact="selNone">清除</button>',
        '    <button type="button" data-uvact="selInvert">反向选择</button>',
        '  </div>',
        '</div>',
        uvKitGroup('layers', '图层（当前槽）', [
          '<div class="md-uvk-layers" id="mdUvLayers"></div>',
          '<div class="md-uvk-note">编辑仍在「绘画工具箱 &gt; 图层」，这里只做预览</div>'
        ].join(''), true),
        uvKitGroup('pin', '固定', '<div class="md-uvk-note">固定 / 释放 UV（计划 X5g）</div>', false),
        uvKitGroup('type', '按类型选择', '<div class="md-uvk-note">按面 / 边 / 壳类型过滤（计划 X5g）</div>', false),
        uvKitGroup('soft', '软选择', '<div class="md-uvk-note">UV 软选择衰减（计划 X5g）</div>', false),
        uvKitGroup('transform', '变换', [
          '<div class="md-uvk-grid">' +
          '<button type="button" class="md-uv-tbtn" data-uvact="tmMove">' + UV_ICONS.move + '<span>移动</span></button>' +
          '<button type="button" class="md-uv-tbtn" data-uvact="tmRotate">' + UV_ICONS.rotate + '<span>旋转</span></button>' +
          '<button type="button" class="md-uv-tbtn" data-uvact="tmScale">' + UV_ICONS.scale + '<span>缩放</span></button>' +
          '</div>',
          '<div class="md-uvk-acts">',
          '<button type="button" data-uvact="flipU">反转 U</button>',
          '<button type="button" data-uvact="flipV">反转 V</button>',
          '<button type="button" data-uvact="rot90">旋转 90°</button>',
          '</div>'
        ].join(''), true),
        uvKitGroup('create', '创建', [
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="projXZ">平面 XZ</button>',
          '<button type="button" data-uvact="projXY">平面 XY</button>',
          '<button type="button" data-uvact="projZY">平面 ZY</button>',
          '</div>',
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="projCyl">圆柱</button>',
          '<button type="button" data-uvact="projSphere">球形</button>',
          '<button type="button" data-uvact="projBox">盒式</button>',
          '</div>'
        ].join(''), false),
        uvKitGroup('seam', '切割和缝合', [
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="seamCut">沿边切割</button>',
          '<button type="button" data-uvact="stitch">缝合 UV</button>',
          '</div>',
          '<div class="md-uvk-acts"><button type="button" data-uvact="sepShells">分离 UV 壳</button></div>',
          '<div class="md-uvk-row"><span>缝合容差</span><b>2%</b></div>'
        ].join(''), false),
        uvKitGroup('unwrap', '展开', [
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="unwrap">自动展开</button>',
          '<button type="button" data-uvact="projBox">盒式投影</button>',
          '</div>',
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="projXZ">平面 XZ</button>',
          '<button type="button" data-uvact="projXY">平面 XY</button>',
          '<button type="button" data-uvact="projZY">平面 ZY</button>',
          '</div>'
        ].join(''), true),
        uvKitGroup('align', '对齐和捕捉', [
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="alignU0">U 最小</button>',
          '<button type="button" data-uvact="alignUC">U 中心</button>',
          '<button type="button" data-uvact="alignU1">U 最大</button>',
          '</div>',
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="alignV0">V 最小</button>',
          '<button type="button" data-uvact="alignVC">V 中心</button>',
          '<button type="button" data-uvact="alignV1">V 最大</button>',
          '</div>',
          '<div class="md-uvk-acts"><button type="button" data-uvact="snap">网格吸附</button></div>'
        ].join(''), true),
        uvKitGroup('layout', '排列和布局', [
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="pack">排布 UV</button>',
          '<button type="button" data-uvact="normalize">统一尺寸</button>',
          '</div>',
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="repack">重排 UV（铺满）</button>',
          '</div>',
          '<div class="md-uvk-acts wide">',
          '<button type="button" data-uvact="detachRepack" title="重排当前槽的 UV，再用旧 UV 从旧贴图重采样出一张新贴图 —— 这一份从此不依赖旧贴图">' +
            '独立重排并脱离原贴图</button>',
          '</div>',
          '<div class="md-uvk-row"><span>排布间距</span><b>2%</b></div>'
        ].join(''), true)
      ].join('');
    }

    function uvWindowHtml() {
      var menus = UV_MENUS.map(function (m) {
        return '<button type="button" class="md-uv-mitem" data-uvmenuopen="' + m.k + '">' + m.k + '</button>';
      }).join('');
      return [
        '<div class="md-uv-head" data-uvdrag="win">',
        '  <b>UV 编辑器</b><span class="md-uv-target" id="mdUvTarget"></span>',
        '  <span class="md-uv-headbtns">',
        '    <button type="button" class="md-uv-hbtn" data-uvact="fit" title="适应视图（F）">适应</button>',
        '    <button type="button" class="md-uv-hbtn" data-uvact="close" title="关闭">×</button>',
        '  </span>',
        '</div>',
        '<div class="md-uv-menubar" id="mdUvMenu">' + menus + '</div>',
        '<div class="md-uv-drop" id="mdUvDrop" hidden></div>',
        '<div class="md-uv-tools">',
        '  <div class="md-uv-tgrp">' + uvModeBtn('point', '点') + uvModeBtn('edge', '边') + uvModeBtn('shell', '壳') + '</div>',
        '  <span class="md-uv-tsep"></span>',
        '  <div class="md-uv-tgrp">',
        '    <button type="button" class="md-uv-tbtn" data-uvact="tmMove" title="移动（W）">' + UV_ICONS.move + '</button>',
        '    <button type="button" class="md-uv-tbtn" data-uvact="tmRotate" title="旋转（E）">' + UV_ICONS.rotate + '</button>',
        '    <button type="button" class="md-uv-tbtn" data-uvact="tmScale" title="缩放（R）">' + UV_ICONS.scale + '</button>',
        '  </div>',
        '  <span class="md-uv-tsep"></span>',
        '  <div class="md-uv-tgrp">',
        '    <button type="button" class="md-uv-tbtn txt" data-uvact="grid" title="显示 / 隐藏网格">网格</button>',
        '    <button type="button" class="md-uv-tbtn txt" data-uvact="ruler" title="显示 / 隐藏标尺">标尺</button>',
        '    <button type="button" class="md-uv-tbtn txt" data-uvact="snap" title="拖动时吸附到 0.1 网格">吸附</button>',
        '  </div>',
        '  <span class="md-uv-tsep"></span>',
        '  <button type="button" class="md-uv-tbtn txt" data-uvact="fit" title="适应视图（F）">适应</button>',
        '  <button type="button" class="md-uv-tbtn txt" data-uvact="zoomOut" title="缩小">−</button>',
        '  <button type="button" class="md-uv-tbtn txt" data-uvact="zoomIn" title="放大">+</button>',
        '  <span class="md-uv-tsep"></span>',
        '  <label class="md-uv-slotwrap" title="当前材质槽（与材质页 / 绘画工具箱同一状态）"><span>槽</span>' +
          '<select id="mdUvSlot" class="md-uv-slot"></select></label>',
        '  <button type="button" class="md-uv-tbtn txt" data-uvact="showOther" id="mdUvShowOther" title="其它槽的岛只做灰显参考，不可选">其它槽</button>',
        '  <span class="md-uv-badge" id="mdUvBadge"></span>',
        '  <span class="md-uv-tread" id="mdUvRead"></span>',
        '  <button type="button" class="md-uv-tex" id="mdUvTex" data-uvact="texToggle" title="切换棋盘格底图">无纹理</button>',
        '</div>',
        '<div class="md-uv-body">',
        '  <aside class="md-uv-comps" id="mdUvComps"></aside>',
        '  <div class="md-uv-cvwrap"><canvas id="mdUvCanvas"></canvas>' +
          '<div class="md-uv-toast" id="mdUvToast"></div><div class="md-uv-hint" id="mdUvHint"></div></div>',
        '  <aside class="md-uv-kit" id="mdUvKit">' + uvKitHtml() + '</aside>',
        '</div>',
        '<input type="file" id="mdUvFile" accept="image/*" hidden>',
        '<i class="md-uv-rs" data-uvresize="br" title="拖动调整窗口大小"></i>'
      ].join('');
    }

    function openUVEditor() {
      if (!st.doc || !st.mesh) { setStatus('UV 编辑器：先新建或打开一个模型', true); return false; }
      /* 修改器生效时 st.mesh 是求值网格（缓存共享），UV 命令会原地改 uvs 写坏它。
       * 要么先应用修改器，要么删掉修改器；不做「偷偷把求值结果当 base」。 */
      if (ctx.nodeModsActive && ctx.nodeModsActive(st.node)) {
        setStatus('UV 编辑器：该对象有修改器，先「应用修改器」或删掉修改器，再编辑 UV', true);
        return false;
      }
      if (st.uv.win) {
        st.uv.win.classList.add('pulse');
        setTimeout(function () { if (st.uv.win) st.uv.win.classList.remove('pulse'); }, 260);
        setStatus('UV 编辑器已经打开（点窗口里的按钮即可操作）');
        return true;
      }
      var app = st.host && st.host.querySelector('.md-app');
      if (!app) return false;
      uvMeshReady();
      var box = document.createElement('div');
      box.className = 'md-uvwin';
      box.id = 'mdUvWin';
      box.tabIndex = -1;
      box.innerHTML = uvWindowHtml();
      app.appendChild(box);
      st.uv.win = box;
      st.uv.open = true;
      st.uv.canvas = $('mdUvCanvas');
      st.uv.ctx = st.uv.canvas ? st.uv.canvas.getContext('2d') : null;
      st.uv.corners = [];
      st.uv.cornerSet = Object.create(null);
      st.uv.syncedFaces = '';
      st.uv.drag = null;
      st.uv.marquee = null;
      st.uv.hover = null;
      /* 槽与底图状态：跟随材质页当前槽，预览口径回到合成 */
      st.uv.slot = (ctx.mix && ctx.mix.currentSlot) ? (ctx.mix.currentSlot() | 0) : 0;
      st.uv.preview = 'all';
      st.uv.previewHidden = Object.create(null);
      uvBind(box);
      uvRenderSlots();
      uvRenderLayerPanel();
      uvRenderComps();
      /* 图片底图：菜单 / 工具包只负责触发，真正的解码走这里。
       * input 必须挂在窗口里（不在画面外），否则部分浏览器会拒绝 click()。 */
      var fileInput = $('mdUvFile');
      if (fileInput) {
        fileInput.addEventListener('change', function () {
          uvLoadImageFile(fileInput.files && fileInput.files[0]);
          fileInput.value = '';          /* 同一张图再选一次也要能触发 change */
        });
      }
      /* 焦点可能落在画布/工具包里，键盘监听挂在 document 捕获阶段，
       * 这样 W/E/R、1/2/3、F、Esc 不管点过哪里都生效；关闭时移除。 */
      document.addEventListener('keydown', uvKeyDown, true);
      box.focus();
      /* 首帧布局还没算出来，等一帧再 fit；同时先同步 3D 选择 */
      global.requestAnimationFrame(function () {
        if (!st.uv.open) return;
        uvFit();
        uvRefresh();
        /* 贴图合成（多层 2048² 混合）放到首帧之后：打开先出窗口和 UV 线框，
         * 别让用户在「点了没反应」里等。 */
        st.uv.mapOn = true;
        uvSyncModelMap();
        uvRenderLayerPanel();
      });
      setStatus('UV 编辑器已打开：点/边/壳选择，空白拖框选；Alt+左键或中键平移，滚轮缩放');
      return true;
    }

    function closeUVEditor() {
      document.removeEventListener('keydown', uvKeyDown, true);
      uvCancelDrag(true);
      uvCancelPendingDraw();
      uvCloseMenu();
      if (st.uv.win && st.uv.win.parentNode) st.uv.win.parentNode.removeChild(st.uv.win);
      st.uv.win = null;
      st.uv.canvas = null;
      st.uv.ctx = null;
      st.uv.open = false;
      st.uv.drag = null;
      st.uv.marquee = null;
      st.uv.hover = null;
      setStatus('UV 编辑器已关闭');
      return true;
    }

    /* ---------- 菜单 ---------- */
    function uvCloseMenu() {
      var drop = $('mdUvDrop');
      if (drop) { drop.hidden = true; drop.innerHTML = ''; }
      st.uv.menu = null;
    }

    function uvOpenMenu(key, btn) {
      var drop = $('mdUvDrop');
      if (!drop || !st.uv.win) return;
      if (st.uv.menu === key) { uvCloseMenu(); return; }
      var spec = null;
      for (var i = 0; i < UV_MENUS.length; i++) if (UV_MENUS[i].k === key) spec = UV_MENUS[i];
      if (!spec) return;
      var html = '<div class="md-uv-mtitle">' + esc(key) + '</div>';
      spec.items.forEach(function (it) {
        if (it.sep) { html += '<i class="md-uv-msep"></i>'; return; }
        var dis = !!it.todo;
        html += '<button type="button" class="md-uv-mi' + (dis ? ' off' : '') + '"' +
          (dis ? ' data-uvtodo="' + esc(it.todo) + '"' : ' data-uvcmd="' + it.c + '"') + '>' +
          '<span>' + esc(it.t) + '</span><b>' + esc(it.s || '') + '</b></button>';
      });
      drop.innerHTML = html;
      var wr = st.uv.win.getBoundingClientRect();
      var br = btn.getBoundingClientRect();
      drop.style.left = Math.max(4, br.left - wr.left) + 'px';
      drop.style.top = (br.bottom - wr.top) + 'px';
      drop.hidden = false;
      st.uv.menu = key;
    }

    /* ---------- 选择集 ---------- */
    function uvSetCornersRaw(arr) {
      /* 其它槽的面只做灰显参考，永远不进选择集 */
      arr = uvFilterCornersAllowed(arr);
      var set = Object.create(null), out = [];
      for (var i = 0; i < (arr || []).length; i++) {
        var c = arr[i];
        if (set[c]) continue;
        set[c] = 1;
        out.push(c);
      }
      st.uv.corners = out;
      st.uv.cornerSet = set;
    }

    function uvAllCorners() {
      if (!st.mesh || !global.SeedUV) return [];
      var m = st.mesh;
      /* 全选 = 当前槽的全部岛（没有归属信息时退回整张网格） */
      if (!m.faceSlots || !m.faceSlots.length) return global.SeedUV.cornersForFaces(m, null);
      var ids = [];
      for (var f = 0; f < m.faceIds.length; f++) if (uvFaceAllowed(f)) ids.push(m.faceIds[f]);
      return global.SeedUV.cornersForFaces(m, ids);
    }

    function uvSelectedFaceIds() {
      if (!st.mesh || !global.SeedUV) return [];
      return global.SeedUV.faceIdsOfCorners(st.mesh, st.uv.corners);
    }

    /* 把 UV 选择写回 3D：点/边 → 面模式，壳 → 岛模式；这是「联动」的唯一入口 */
    function uvSyncFromCorners() {
      if (!st.mesh || !st.doc) return;
      var ids = uvSelectedFaceIds();
      var mode = st.uv.mode === 'shell' ? 'island' : 'face';
      st.selMode = mode;
      st.lastCompMode = mode;
      st.sel = { vertexIds: [], edgeIds: [], faceIds: ids };
      st.uv.syncedFaces = ids.slice().sort().join(',');
      syncSelectionDoc();
      applyShading();
      paintSelection();
      updateHud();
      updateChrome();
      uvUpdateChrome();
      uvDraw();
    }

    function uvApplyCorners(arr, op) {
      var set = st.uv.cornerSet;
      if (op === 'replace') {
        uvSetCornersRaw(arr);
      } else if (op === 'add') {
        var out = st.uv.corners.slice();
        for (var i = 0; i < arr.length; i++) if (!set[arr[i]]) { set[arr[i]] = 1; out.push(arr[i]); }
        uvSetCornersRaw(out);
      } else {
        for (var k = 0; k < arr.length; k++) {
          if (set[arr[k]]) delete set[arr[k]]; else set[arr[k]] = 1;
        }
        uvSetCornersRaw(Object.keys(set).map(function (x) { return Number(x); }));
      }
      uvSyncFromCorners();
    }

    function uvIslandCornersOfFace(faceIndex) {
      var idxs = islandFacesOf(faceIndex);
      var ids = [];
      for (var i = 0; i < idxs.length; i++) {
        if (!uvFaceAllowed(idxs[i])) continue;
        ids.push(st.mesh.faceIds[idxs[i]]);
      }
      return global.SeedUV.cornersForFaces(st.mesh, ids);
    }

    function uvHitSelection(hit) {
      if (!hit) return [];
      if (hit.kind === 'point' || hit.kind === 'edge') return hit.corners;
      if (hit.kind === 'face') return uvIslandCornersOfFace(hit.face);
      return [];
    }

    function uvPickAt(lx, ly) {
      if (!st.mesh || !global.SeedUV) return null;
      var p = uvScreenToUV(lx, ly);
      var tol = 7 / Math.max(1, st.uv.scale);
      var hit = st.uv.mode === 'point' ? global.SeedUV.pickPoint(st.mesh, p.u, p.v, tol)
        : st.uv.mode === 'edge' ? global.SeedUV.pickEdge(st.mesh, p.u, p.v, tol)
          : global.SeedUV.pickFace(st.mesh, p.u, p.v);
      /* 其它槽的岛虽然画出来当参考，但不可拾取 */
      if (!hit) return null;
      if (hit.kind === 'face' || hit.kind === 'edge') return uvFaceAllowed(hit.face) ? hit : null;
      if (hit.kind === 'point') {
        for (var i = 0; i < hit.corners.length; i++) if (uvCornerAllowed(hit.corners[i])) return hit;
        return null;
      }
      return hit;
    }

    /* ---------- 坐标系 ---------- */
    /* 尺寸只在 uvResizeCanvas 里量一次。
     * 以前这里每次都读 clientWidth/clientHeight —— 而 uvProject 每个面角都要调一次，
     * 一个 3000 面的球就是上万次强制布局，单帧直接 40ms，看起来就是「打开 UV 很卡」。 */
    function uvSize() {
      var c = st.uv.canvas;
      if (st.uv.w && st.uv.h) return { w: st.uv.w, h: st.uv.h };
      return {
        w: (c && c.clientWidth) || 800,
        h: (c && c.clientHeight) || 600
      };
    }
    function uvProject(u, v) {
      var w = st.uv.w, h = st.uv.h;
      if (!w || !h) { var s = uvSize(); w = s.w; h = s.h; }
      return [w / 2 + (u - st.uv.cu) * st.uv.scale, h / 2 - (v - st.uv.cv) * st.uv.scale];
    }
    function uvScreenToUV(x, y) {
      var w = st.uv.w, h = st.uv.h;
      if (!w || !h) { var s = uvSize(); w = s.w; h = s.h; }
      return { u: st.uv.cu + (x - w / 2) / st.uv.scale, v: st.uv.cv - (y - h / 2) / st.uv.scale };
    }

    function uvFit() {
      if (!st.uv.open) return;
      var minU = 0, maxU = 1, minV = 0, maxV = 1;
      if (st.mesh && global.SeedUV) {
        var b = global.SeedUV.boundsOf(st.mesh, uvAllCorners());
        if (b) {
          minU = Math.min(minU, b.u0); maxU = Math.max(maxU, b.u1);
          minV = Math.min(minV, b.v0); maxV = Math.max(maxV, b.v1);
        }
      }
      var s = uvSize();
      var spanU = Math.max(1e-6, maxU - minU), spanV = Math.max(1e-6, maxV - minV);
      st.uv.cu = (minU + maxU) / 2;
      st.uv.cv = (minV + maxV) / 2;
      st.uv.scale = Math.max(24, Math.min(20000, Math.min((s.w - 54) / spanU, (s.h - 54) / spanV)));
      uvUpdateChrome();
      uvDraw();
    }

    function uvZoomAt(factor, x, y, defer) {
      var s = uvSize();
      var before = uvScreenToUV(x == null ? s.w / 2 : x, y == null ? s.h / 2 : y);
      st.uv.scale = Math.max(24, Math.min(20000, st.uv.scale * factor));
      st.uv.cu = before.u - ((x == null ? s.w / 2 : x) - s.w / 2) / st.uv.scale;
      st.uv.cv = before.v + ((y == null ? s.h / 2 : y) - s.h / 2) / st.uv.scale;
      uvUpdateChrome();
      if (defer) uvRequestDraw(); else uvDraw();
    }

    /* ---------- 画布绘制 ---------- */
    function uvResizeCanvas(force) {
      var c = st.uv.canvas;
      if (!c) return;
      var w = Math.max(1, c.clientWidth), h = Math.max(1, c.clientHeight);
      if (!force && w === st.uv.w && h === st.uv.h) return;
      var dpr = Math.min(2, global.devicePixelRatio || 1);
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      st.uv.w = w;
      st.uv.h = h;
      st.uv.dpr = dpr;
      if (st.uv.ctx) st.uv.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function uvDrawGrid(ctx, w, h) {
      if (!st.uv.grid) return;
      var step = 0.1;
      var p0 = uvScreenToUV(0, 0), p1 = uvScreenToUV(w, h);
      var minU = Math.min(p0.u, p1.u), maxU = Math.max(p0.u, p1.u);
      var minV = Math.min(p0.v, p1.v), maxV = Math.max(p0.v, p1.v);
      var i0 = Math.floor(minU / step), i1 = Math.ceil(maxU / step);
      var j0 = Math.floor(minV / step), j1 = Math.ceil(maxV / step);
      /* 0–1 的空白区域铺一层淡蓝，提示贴图范围 */
      var a = uvProject(0, 0), b = uvProject(1, 1);
      ctx.fillStyle = 'rgba(43,124,211,.04)';
      ctx.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      ctx.lineWidth = 1;
      for (var i = i0; i <= i1; i++) {
        var u = i * step;
        var x = Math.round(uvProject(u, 0)[0]) + .5;
        if (Math.abs(u) < 1e-9 || Math.abs(u - 1) < 1e-9) ctx.strokeStyle = '#8a95a5';
        else if (i % 5 === 0) ctx.strokeStyle = '#c9d0d9';
        else ctx.strokeStyle = '#e6e9ee';
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
      for (var j = j0; j <= j1; j++) {
        var v = j * step;
        var y = Math.round(uvProject(0, v)[1]) + .5;
        if (Math.abs(v) < 1e-9 || Math.abs(v - 1) < 1e-9) ctx.strokeStyle = '#8a95a5';
        else if (j % 5 === 0) ctx.strokeStyle = '#c9d0d9';
        else ctx.strokeStyle = '#e6e9ee';
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }
      /* 0–1 方框再压一道，方便判断 UV 是否越界 */
      ctx.strokeStyle = '#8a95a5';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    }

    /* 棋盘格底图：只铺 0–1 范围，8×8 格。放在网格线下面，方便看 UV 与贴图的对应 */
    function uvDrawTexture(ctx) {
      if (!st.uv.tex) return;
      var a = uvProject(0, 0), b = uvProject(1, 1);
      var x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
      var w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
      if (w < 2 || h < 2) return;
      var N = 8;
      for (var i = 0; i < N; i++) {
        for (var j = 0; j < N; j++) {
          ctx.fillStyle = ((i + j) & 1) ? 'rgba(180,196,214,.28)' : 'rgba(255,255,255,.85)';
          ctx.fillRect(x0 + i * w / N, y0 + j * h / N, w / N + .5, h / N + .5);
        }
      }
      ctx.strokeStyle = 'rgba(138,149,165,.45)';
      ctx.strokeRect(x0, y0, w, h);
    }

    /* 图片底图：铺满 0–1 贴图范围，压在网格 / 棋盘格之上、UV 面层之下。
     * 半透明是为了既看得清图、也看得清 UV 线。 */
    function uvDrawImage(ctx) {
      var a = uvProject(0, 0), b = uvProject(1, 1);
      var x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
      var w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
      if (w < 2 || h < 2) return;
      function draw(img) {
        /* 底图可能是 <img>（模型贴图），也可能是 MIX 合成出来的 <canvas>。
         * canvas 没有 naturalWidth，只认它会让「有图层栈的槽」画不出底图 ——
         * 徽标显示「合成（1 层）」但画布一片空白，正是这个原因。 */
        if (!img) return;
        var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
        if (!iw || !ih) return;
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, x0, y0, w, h);
        ctx.restore();
      }
      /* 模型贴图先铺，用户载入的参考图后铺（参考图优先，方便对照） */
      if (st.uv.mapOn) draw(st.uv.mapImg);
      draw(st.uv.img);
    }

    /* UV 底图 = 当前材质槽在视口上真正显示的那张（图层 + 笔迹的合成结果）。
     * 优先问「材质上挂着的图」：节点级 AI 贴图（node.surface）/ 组件表面 /
     * 只挂 material.map 的老资产都不在图层栈里，只看 MIX 会被当成「无纹理」。
     * 材质上没有、或用户在 UV 里切了单层预览 / 关了某层预览，再问 MIX 的预览合成。
     * 合成结果由 MDTexMix 维护，这里只读，不复制状态。 */
    function uvSyncModelMap() {
      var names = uvSlotNames();
      var slot = uvCurrentSlot();
      var MIX = ctx.mix;
      var preview = st.uv.preview || 'all';
      var hidden = st.uv.previewHidden || {};
      var hiddenN = 0, k;
      for (k in hidden) if (Object.prototype.hasOwnProperty.call(hidden, k) && hidden[k]) hiddenN++;
      var needPreview = preview !== 'all' || hiddenN > 0;

      var got = null;
      if (!needPreview && liveSlotImage) {
        try { got = liveSlotImage(slot); } catch (e) { got = null; }
        if (got && !(got.width || got.naturalWidth)) got = null;
      }
      if (!got && MIX && MIX.previewCanvas) {
        try { got = MIX.previewCanvas(slot, preview, { hidden: hidden }); } catch (e) { got = null; }
      }
      if (!got && MIX && MIX.composedCanvas) {
        try { got = MIX.composedCanvas(slot); } catch (e) { got = null; }
      }
      if (!got && MIX && MIX.texFor) {
        /* 刚改完还没走完刷新时，退到材质上那张合成纹理的 image */
        try { var tx = MIX.texFor(slot); got = (tx && tx.image) || null; } catch (e) { got = null; }
      }
      if (!got || !(got.width || got.naturalWidth)) {
        st.uv.mapImg = null; st.uv.mapName = ''; st.uv.mapUrl = '';
        uvSyncTexButton();
        return;
      }
      var w = got.width || got.naturalWidth, h = got.height || got.naturalHeight;
      /* key 带槽位 / 预览口径 / 尺寸：换槽、切层、重新合成后都会重铺 */
      var key = 'mix|' + slot + '|' + preview + '|' + hiddenN + '|' + w + 'x' + h;
      if (key === st.uv.mapUrl) { uvSyncTexButton(); uvDraw(); return; }
      st.uv.mapUrl = key;
      st.uv.mapName = names[slot] || '模型贴图';
      st.uv.mapImg = got;
      uvSyncTexButton();
      uvDraw();
    }

    /* 工具栏那颗「纹理」按钮的文案只反映当前真实状态：模型贴图 / 棋盘格 / 无 */
    function uvSyncTexButton() {
      var btn = $('mdUvTex');
      var hasMap = !!st.uv.mapImg;
      if (btn) {
        var shown = hasMap ? st.uv.mapOn : st.uv.tex;
        btn.textContent = hasMap ? (shown ? '模型贴图' : '无纹理') : (shown ? '棋盘格' : '无纹理');
        btn.title = hasMap ? '切换模型贴图底图（' + (st.uv.mapName || '') + '）' : '切换棋盘格底图';
        btn.classList.toggle('on', !!shown);
      }
      var badge = $('mdUvBadge');
      if (!badge) return;
      var slot = uvCurrentSlot();
      var preview = st.uv.preview || 'all';
      var hidden = st.uv.previewHidden || {};
      var MIX = ctx.mix;
      var rows = (MIX && MIX.layersOf) ? MIX.layersOf(slot) : [];
      var state = '白底', i;
      if (preview !== 'all') {
        var nm = preview;
        for (i = 0; i < rows.length; i++) if (rows[i].id === preview) { nm = rows[i].name; break; }
        state = '单层预览：' + nm;
      } else if (hasMap) {
        var n = 0;
        for (i = 0; i < rows.length; i++) {
          if (rows[i].readOnly || rows[i].visible === false || hidden[rows[i].id]) continue;
          n++;
        }
        state = '合成（' + n + ' 层）';
      } else if (st.uv.tex) {
        state = '棋盘格';
      }
      badge.textContent = state + ' · ' + uvSlotName(slot);
      badge.title = '当前材质槽：' + uvSlotName(slot) + (hasMap ? '（' + (st.uv.mapName || '') + '）' : '');
    }

    /* 载入 / 清除图片底图：读成 Image 只存在内存（st.uv.img），不写文档。
     * 这样「看参考图对 UV」不会悄悄改资产，也不用 File 对象留在 state 里。 */
    function uvPickImage() {
      var f = $('mdUvFile');
      if (!f) { uvToast('图片选择器不可用', true); return; }
      f.click();
    }

    function uvLoadImageFile(file) {
      if (!file) return;
      if (!/^image\//.test(file.type || '')) { uvToast('请选择图片文件', true); return; }
      var fr = new FileReader();
      fr.onload = function () {
        var img = new Image();
        img.onload = function () {
          st.uv.img = img;
          st.uv.imgName = file.name || '图片';
          /* 图片优先：棋盘格会让底图看起来发花，载入时自动关掉 */
          st.uv.tex = false;
          uvSyncTexButton();
          uvUpdateChrome();
          uvDraw();
          uvToast('已载入图片底图：' + st.uv.imgName);
          setStatus('UV 底图：' + st.uv.imgName + '（' + img.naturalWidth + '×' + img.naturalHeight + '）');
        };
        img.onerror = function () { uvToast('图片解码失败', true); };
        img.src = String(fr.result);
      };
      fr.onerror = function () { uvToast('读取图片失败', true); };
      fr.readAsDataURL(file);
    }

    function uvClearImage() {
      if (!st.uv.img) { uvToast('当前没有图片底图'); return; }
      st.uv.img = null;
      st.uv.imgName = '';
      uvUpdateChrome();
      uvDraw();
      uvToast('已清除图片底图');
    }

    function uvDrawRulers(ctx, w, h) {
      if (!st.uv.ruler) return;
      var step = st.uv.scale > 260 ? 0.1 : 0.5;
      var p0 = uvScreenToUV(0, 0), p1 = uvScreenToUV(w, h);
      var minU = Math.min(p0.u, p1.u), maxU = Math.max(p0.u, p1.u);
      var minV = Math.min(p0.v, p1.v), maxV = Math.max(p0.v, p1.v);
      var TOP = 18, LEFT = 20;
      ctx.fillStyle = 'rgba(255,255,255,.94)';
      ctx.fillRect(0, 0, w, TOP);
      ctx.fillRect(0, 0, LEFT, h);
      ctx.strokeStyle = '#e3e6ea';
      ctx.beginPath(); ctx.moveTo(0, TOP + .5); ctx.lineTo(w, TOP + .5); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(LEFT + .5, 0); ctx.lineTo(LEFT + .5, h); ctx.stroke();
      ctx.fillStyle = '#5a6068';
      ctx.strokeStyle = '#8a9098';
      ctx.font = '9px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.textBaseline = 'middle';
      var i0 = Math.floor(minU / step), i1 = Math.ceil(maxU / step);
      for (var i = i0; i <= i1; i++) {
        var u = i * step, x = Math.round(uvProject(u, 0)[0]);
        if (x < LEFT) continue;
        var major = Math.abs(Math.round(u * 10) % 5) === 0;
        ctx.beginPath(); ctx.moveTo(x + .5, TOP); ctx.lineTo(x + .5, TOP - (major ? 6 : 3)); ctx.stroke();
        if (major) ctx.fillText(u.toFixed(1), x - 8, TOP - 4);
      }
      var j0 = Math.floor(minV / step), j1 = Math.ceil(maxV / step);
      for (var j = j0; j <= j1; j++) {
        var v = j * step, y = Math.round(uvProject(0, v)[1]);
        if (y < TOP) continue;
        var majorV = Math.abs(Math.round(v * 10) % 5) === 0;
        ctx.beginPath(); ctx.moveTo(LEFT, y + .5); ctx.lineTo(LEFT - (majorV ? 6 : 3), y + .5); ctx.stroke();
        if (majorV) ctx.fillText(v.toFixed(1), 2, y - 6);
      }
    }

    /* 重网格（>400 面）把「面」这一层画进一张 UV 空间的离屏位图：
     * 画布路径 API 在这个环境里每条约 2–3µs，3000 个四边形光建路径就要 30ms+，
     * 平移 / 缩放时每帧重建必卡。位图只在网格版本或缩放档位变化时重建。
     * 选中的面仍然按屏幕坐标实时画在上面，避免「点一个点就整张重建」。 */
    function uvFaceCache(mesh) {
      var eminU = Infinity, eminV = Infinity, emaxU = -Infinity, emaxV = -Infinity;
      for (var c = 0; c < mesh.uvs.length; c += 2) {
        var u = mesh.uvs[c] || 0, v = mesh.uvs[c + 1] || 0;
        if (u < eminU) eminU = u;
        if (u > emaxU) emaxU = u;
        if (v < eminV) eminV = v;
        if (v > emaxV) emaxV = v;
      }
      if (!isFinite(eminU)) { eminU = 0; emaxU = 1; eminV = 0; emaxV = 1; }
      var du = Math.max(1e-3, emaxU - eminU), dv = Math.max(1e-3, emaxV - eminV);
      var pad = Math.max(du, dv) * 0.02;
      var u0 = eminU - pad, u1 = emaxU + pad, v0 = eminV - pad, v1 = emaxV + pad;
      du = u1 - u0; dv = v1 - v0;
      /* 位图是「按 UV 单位画、再缩到屏幕」的，分辨率不能写死 2048：
       * 缩放到 700% 时 0.6 UV 单位要占 1600+ 屏幕像素，2048 的位图被放大后
       * 1px 的线会变成 4–5px 的粗线。这里按当前缩放取 2 的幂：位图至少和屏幕一样密，
       * 只有缩放跨过一档（≈2×）才需要重建。 */
      var dpr = Math.min(2, st.uv.dpr || global.devicePixelRatio || 1);
      var screenW = Math.max(1, du * st.uv.scale);
      var W = Math.pow(2, Math.ceil(Math.log2(Math.max(512, screenW * dpr))));
      W = Math.min(4096, Math.max(256, W));
      var H = Math.max(128, Math.min(2048, Math.round(W * dv / du)));
      var key = mesh.version + '|' + mesh.faceIds.length + '|' + W + 'x' + H +
        '|s' + uvCurrentSlot() + (st.uv.showOther ? '|o1' : '|o0');
      var fc = st.uv.faceCache;
      if (fc && fc.key === key && fc.mesh === mesh) return fc;
      if (!fc) { fc = st.uv.faceCache = { cv: document.createElement('canvas'), ctx: null, key: '' }; }
      if (fc.cv.width !== W || fc.cv.height !== H) { fc.cv.width = W; fc.cv.height = H; }
      var cx = fc.cv.getContext('2d');
      cx.setTransform(1, 0, 0, 1, 0, 0);
      cx.clearRect(0, 0, W, H);
      /* 目标屏幕线宽 0.9 CSS px：位图里该画多宽 = 0.9 × (位图像素 / 屏幕像素) */
      var lw = Math.max(0.4, Math.min(4, 0.9 * W / screenW));
      var path = typeof global.Path2D === 'function' ? new global.Path2D() : null;
      var pathOther = typeof global.Path2D === 'function' ? new global.Path2D() : null;
      var mx = function (uu) { return (uu - u0) / du * W; };
      var my = function (vv) { return (v1 - vv) / dv * H; };
      function addFace(pathObj, s0, e0) {
        var pts = [];
        for (var k = s0; k < e0; k++) pts.push(mx(mesh.uvs[k * 2] || 0), my(mesh.uvs[k * 2 + 1] || 0));
        if (pathObj) {
          pathObj.moveTo(pts[0], pts[1]);
          for (var i = 2; i < pts.length; i += 2) pathObj.lineTo(pts[i], pts[i + 1]);
          pathObj.closePath();
        } else {
          cx.beginPath();
          cx.moveTo(pts[0], pts[1]);
          for (var j = 2; j < pts.length; j += 2) cx.lineTo(pts[j], pts[j + 1]);
          cx.closePath();
        }
      }
      for (var f = 0; f < mesh.faceIds.length; f++) {
        var s0 = mesh.faceOffsets[f], e0 = mesh.faceOffsets[f + 1];
        if (e0 - s0 < 3) continue;
        var allowed = uvFaceAllowed(f);
        if (!allowed && !st.uv.showOther) continue;
        addFace(allowed ? path : pathOther, s0, e0);
        if (!path) {
          if (allowed) {
            cx.fillStyle = 'rgba(23,160,190,.10)';
            cx.strokeStyle = '#17a0be';
          } else {
            cx.fillStyle = 'rgba(138,149,165,.08)';
            cx.strokeStyle = 'rgba(138,149,165,.55)';
          }
          cx.lineWidth = lw;
          cx.lineJoin = 'round';
          cx.fill(); cx.stroke();
        }
      }
      cx.fillStyle = 'rgba(23,160,190,.10)';
      cx.strokeStyle = '#17a0be';
      cx.lineWidth = lw;
      cx.lineJoin = 'round';
      if (path) { cx.fill(path); cx.stroke(path); }
      /* 其它槽只做 25% 灰参考，不参与拾取 */
      if (pathOther && st.uv.showOther) {
        cx.globalAlpha = 0.55;
        cx.fillStyle = 'rgba(138,149,165,.10)';
        cx.strokeStyle = 'rgba(138,149,165,.75)';
        cx.fill(pathOther); cx.stroke(pathOther);
        cx.globalAlpha = 1;
      }
      fc.key = key; fc.mesh = mesh; fc.u0 = u0; fc.u1 = u1; fc.v0 = v0; fc.v1 = v1;
      /* 调试口径：位图线宽 × 屏幕/位图比例 = 屏幕上的实际线宽（CSS px） */
      fc.lw = lw; fc.screenW = screenW;
      return fc;
    }

    function uvDrawFaceCache(ctx, s, mesh) {
      var fc = uvFaceCache(mesh);
      var dx = s.w / 2 + (fc.u0 - st.uv.cu) * st.uv.scale;
      var dy = s.h / 2 - (fc.v1 - st.uv.cv) * st.uv.scale;
      var dw = (fc.u1 - fc.u0) * st.uv.scale;
      var dh = (fc.v1 - fc.v0) * st.uv.scale;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(fc.cv, dx, dy, dw, dh);
    }

    function uvDraw() {
      var t0 = global.performance ? global.performance.now() : 0;
      var c = st.uv.canvas, ctx = st.uv.ctx;
      if (!st.uv.open || !c || !ctx) return;
      uvResizeCanvas();
      var s = uvSize();
      ctx.save();
      ctx.fillStyle = '#f4f6f9';
      ctx.fillRect(0, 0, s.w, s.h);
      uvDrawGrid(ctx, s.w, s.h);
      uvDrawTexture(ctx);
      uvDrawImage(ctx);

      var mesh = st.mesh;
      if (!mesh || !mesh.faceIds.length) {
        ctx.restore();
        uvDrawRulers(ctx, s.w, s.h);
        if (t0) st.uv.lastMs = global.performance.now() - t0;
        return;
      }
      var P = global.performance;
      var tBuild = P ? P.now() : 0;
      var set = st.uv.cornerSet;
      var selCount = st.uv.corners.length;
      var f, c0, e0, i, k;
      /* 重网格走位图缓存；只有正在拖 UV 点（UV 每帧在变）时才整层实时画 */
      var heavy = mesh.faceIds.length > 400;
      var liveAll = !heavy || !!(st.uv.drag && st.uv.drag.kind === 'transform');
      if (!liveAll) uvDrawFaceCache(ctx, s, mesh);
      /* 同一张贴图上其它组件占的区域：淡蓝参照，只读 */
      uvDrawGhost(ctx);

      function faceLive(f2, fill, stroke, lw) {
        c0 = mesh.faceOffsets[f2]; e0 = mesh.faceOffsets[f2 + 1];
        if (e0 - c0 < 3) return;
        ctx.beginPath();
        for (k = c0; k < e0; k++) {
          var pt = uvProject(mesh.uvs[k * 2], mesh.uvs[k * 2 + 1]);
          if (k === c0) ctx.moveTo(pt[0], pt[1]); else ctx.lineTo(pt[0], pt[1]);
        }
        ctx.closePath();
        ctx.fillStyle = fill; ctx.fill();
        ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke();
      }

      if (!liveAll) {
        for (f = 0; f < mesh.faceIds.length; f++) {
          c0 = mesh.faceOffsets[f]; e0 = mesh.faceOffsets[f + 1];
          if (e0 - c0 < 3) continue;
          var anySel = false, allSel = true;
          for (k = c0; k < e0; k++) { if (set[k]) anySel = true; else allSel = false; }
          if (!anySel) continue;
          faceLive(f, allSel ? 'rgba(232,138,0,.22)' : 'rgba(232,138,0,.10)',
            allSel ? '#c77500' : '#e88a00', allSel ? 1.7 : 1.2);
        }
        if (P) st.uv.parts = { build: +(P.now() - tBuild).toFixed(1), paint: 0, cache: true };
      } else {
      var hasPath = typeof global.Path2D === 'function';
      var pNone = hasPath ? new global.Path2D() : null;
      var pPart = hasPath ? new global.Path2D() : null;
      var pFull = hasPath ? new global.Path2D() : null;
      var pOther = hasPath ? new global.Path2D() : null;
      for (f = 0; f < mesh.faceIds.length; f++) {
        c0 = mesh.faceOffsets[f]; e0 = mesh.faceOffsets[f + 1];
        if (e0 - c0 < 3) continue;
        var allowedF = uvFaceAllowed(f);
        if (!allowedF && !st.uv.showOther) continue;
        var any = false, all = true;
        for (k = c0; k < e0; k++) {
          if (set[k]) any = true; else all = false;
        }
        var pts = [];
        for (k = c0; k < e0; k++) {
          var p = uvProject(mesh.uvs[k * 2], mesh.uvs[k * 2 + 1]);
          pts.push(p);
        }
        if (hasPath) {
          var path = !allowedF ? pOther : (!any ? pNone : (all ? pFull : pPart));
          path.moveTo(pts[0][0], pts[0][1]);
          for (i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
          path.closePath();
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        if (!allowedF) {
          ctx.fillStyle = 'rgba(138,149,165,.10)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(138,149,165,.6)';
          ctx.lineWidth = 1;
        } else if (any) {
          ctx.fillStyle = all ? 'rgba(232,138,0,.22)' : 'rgba(232,138,0,.10)';
          ctx.fill();
          ctx.strokeStyle = all ? '#c77500' : '#e88a00';
          ctx.lineWidth = all ? 1.7 : 1.2;
        } else {
          ctx.fillStyle = 'rgba(23,160,190,.08)';
          ctx.fill();
          ctx.strokeStyle = '#17a0be';
          ctx.lineWidth = 1;
        }
        ctx.stroke();
      }
      if (hasPath) {
        var tA = P ? P.now() : 0;
        ctx.fillStyle = 'rgba(23,160,190,.08)'; ctx.fill(pNone);
        ctx.strokeStyle = '#17a0be'; ctx.lineWidth = 1; ctx.stroke(pNone);
        ctx.fillStyle = 'rgba(232,138,0,.10)'; ctx.fill(pPart);
        ctx.strokeStyle = '#e88a00'; ctx.lineWidth = 1.2; ctx.stroke(pPart);
        ctx.fillStyle = 'rgba(232,138,0,.22)'; ctx.fill(pFull);
        ctx.strokeStyle = '#c77500'; ctx.lineWidth = 1.7; ctx.stroke(pFull);
        if (st.uv.showOther) {
          ctx.globalAlpha = 0.55;
          ctx.fillStyle = 'rgba(138,149,165,.10)'; ctx.fill(pOther);
          ctx.strokeStyle = 'rgba(138,149,165,.75)'; ctx.lineWidth = 1; ctx.stroke(pOther);
          ctx.globalAlpha = 1;
        }
        if (P) st.uv.parts = { build: +(tA - tBuild).toFixed(1), paint: +(P.now() - tA).toFixed(1), cache: false };
      }
      }


      /* 选中边：两个端点都在集合里才画，避免点模式下满屏白线 */
      if (st.uv.mode === 'edge' && selCount) {
        ctx.strokeStyle = '#c77500';
        ctx.lineWidth = 2;
        for (f = 0; f < mesh.faceIds.length; f++) {
          c0 = mesh.faceOffsets[f]; e0 = mesh.faceOffsets[f + 1];
          for (k = c0; k < e0; k++) {
            var nk = (k + 1 < e0) ? k + 1 : c0;
            if (!set[k] || !set[nk]) continue;
            var pa = uvProject(mesh.uvs[k * 2], mesh.uvs[k * 2 + 1]);
            var pb = uvProject(mesh.uvs[nk * 2], mesh.uvs[nk * 2 + 1]);
            ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
          }
        }
      }

      /* UV 点：点模式全画，其它模式只在放大后画淡点 */
      if (global.SeedUV) {
        var pg = global.SeedUV.pointGroups(mesh);
        var show = st.uv.mode === 'point';
        var tiny = st.uv.scale > 500;
        for (i = 0; i < pg.groups.length; i++) {
          var g = pg.groups[i];
          var sp = uvProject(g.u, g.v);
          var gsel = false, gallow = false;
          for (k = 0; k < g.corners.length; k++) {
            if (set[g.corners[k]]) gsel = true;
            if (!gallow && uvCornerAllowed(g.corners[k])) gallow = true;
          }
          if (!gallow && !gsel) {
            if (!st.uv.showOther) continue;
            ctx.fillStyle = 'rgba(138,149,165,.4)';
            ctx.fillRect(sp[0] - 1, sp[1] - 1, 2, 2);
            continue;
          }
          if (gsel) {
            ctx.fillStyle = '#e88a00';
            ctx.fillRect(sp[0] - 2.5, sp[1] - 2.5, 5, 5);
            ctx.strokeStyle = '#8a5a00';
            ctx.lineWidth = 1;
            ctx.strokeRect(sp[0] - 2.5, sp[1] - 2.5, 5, 5);
          } else if (show || tiny) {
            ctx.fillStyle = show ? '#2b7cd3' : 'rgba(43,124,211,.45)';
            ctx.fillRect(sp[0] - 1.2, sp[1] - 1.2, 2.4, 2.4);
          }
        }
      }

      /* 悬停反馈 */
      var hv = st.uv.hover;
      if (hv && !st.uv.drag) {
        if (hv.kind === 'point' && hv.group) {
          var hp = uvProject(hv.group.u, hv.group.v);
          ctx.strokeStyle = '#1d5fa5';
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(hp[0], hp[1], 6, 0, Math.PI * 2); ctx.stroke();
        } else if (hv.kind === 'edge') {
          ctx.strokeStyle = 'rgba(29,95,165,.75)';
          ctx.lineWidth = 2;
          var q1 = uvProject(mesh.uvs[hv.c0 * 2], mesh.uvs[hv.c0 * 2 + 1]);
          var q2 = uvProject(mesh.uvs[hv.c1 * 2], mesh.uvs[hv.c1 * 2 + 1]);
          ctx.beginPath(); ctx.moveTo(q1[0], q1[1]); ctx.lineTo(q2[0], q2[1]); ctx.stroke();
        } else if (hv.kind === 'face') {
          var fs = mesh.faceOffsets[hv.face], fe = mesh.faceOffsets[hv.face + 1];
          ctx.strokeStyle = 'rgba(199,117,0,.9)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          for (k = fs; k < fe; k++) {
            var hq = uvProject(mesh.uvs[k * 2], mesh.uvs[k * 2 + 1]);
            if (k === fs) ctx.moveTo(hq[0], hq[1]); else ctx.lineTo(hq[0], hq[1]);
          }
          ctx.closePath(); ctx.stroke();
        }
      }

      /* 框选预览 */
      if (st.uv.marquee && st.uv.marquee.active) {
        var m = st.uv.marquee;
        var x0 = Math.min(m.x, m.x2), y0 = Math.min(m.y, m.y2);
        var w0 = Math.abs(m.x2 - m.x), h0 = Math.abs(m.y2 - m.y);
        ctx.fillStyle = 'rgba(232,138,0,.08)';
        ctx.fillRect(x0, y0, w0, h0);
        ctx.strokeStyle = '#c77500';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + .5, y0 + .5, w0, h0);
        ctx.setLineDash([]);
      }
      ctx.restore();
      uvDrawRulers(ctx, s.w, s.h);
      if (t0) st.uv.lastMs = global.performance.now() - t0;
    }

    /* 指针连续操作（框选 / 平移 / 变换 / 悬停）每帧最多重绘一次。
     * 一次 pointermove 里可能连着调 uvDraw 两三次，复杂模型上会直接把一帧拖到几十毫秒。 */
    function uvRequestDraw() {
      if (st.uv.drawRaf) return;
      st.uv.drawRaf = global.requestAnimationFrame(function () {
        st.uv.drawRaf = 0;
        uvDraw();
      });
    }

    function uvCancelPendingDraw() {
      if (st.uv.drawRaf) { global.cancelAnimationFrame(st.uv.drawRaf); st.uv.drawRaf = 0; }
    }

    /* ---------- 状态文本 ---------- */
    function uvUpdateChrome() {
      var t = $('mdUvTarget'), read = $('mdUvRead'), hint = $('mdUvHint');
      var mesh = st.mesh;
      var islCount = 0;
      if (mesh && SeedModel.Mesh) {
        try { islCount = SeedModel.Mesh.uvIslands(mesh).islands.length; } catch (e) { islCount = 0; }
      }
      var groupSel = 0;
      if (mesh && global.SeedUV) {
        var pg = global.SeedUV.pointGroups(mesh);
        for (var i = 0; i < pg.groups.length; i++) {
          var g = pg.groups[i];
          for (var k = 0; k < g.corners.length; k++) if (st.uv.cornerSet[g.corners[k]]) { groupSel++; break; }
        }
      }
      if (t) {
        var slotTxt = '';
        if (mesh) {
          var cur = uvCurrentSlot(), curFaces = 0, otherFaces = 0;
          if (mesh.faceSlots && mesh.faceSlots.length) {
            for (var ff = 0; ff < mesh.faceSlots.length; ff++) {
              if ((mesh.faceSlots[ff] | 0) === cur) curFaces++; else otherFaces++;
            }
            slotTxt = ' · 槽 ' + curFaces + (otherFaces ? ' / 其它 ' + otherFaces : '');
          }
        }
        t.textContent = (st.node ? st.node.name : '—') + ' · ' + uvSlotName(uvCurrentSlot()) + ' · ' +
          (mesh ? mesh.faceIds.length + ' 面 / ' + islCount + ' 岛' + slotTxt : '无网格');
      }
      if (read) {
        read.textContent = '选中 ' + groupSel + ' 点 · ' + st.uv.corners.length + ' 角 · ' +
          Math.round(st.uv.scale / 3.8) + '%';
      }
      if (hint) {
        var modeTxt = st.uv.mode === 'point' ? '点' : st.uv.mode === 'edge' ? '边' : '壳';
        var tmTxt = st.uv.transform === 'move' ? '移动' : st.uv.transform === 'rotate' ? '旋转' : '缩放';
        hint.textContent = '选择：' + modeTxt + ' · 变换：' + tmTxt +
          (st.uv.snap ? ' · 吸附 0.1' : '') +
          '　左键点选 / 拖拽，Shift 加选，Ctrl 减选，空白拖框选；Alt+左键或中键平移，滚轮缩放';
      }
      var box = st.uv.win;
      if (!box) return;
      var acts = box.querySelectorAll('[data-uvact]');
      for (var a = 0; a < acts.length; a++) {
        var act = acts[a].getAttribute('data-uvact');
        var on = (act === 'mode' + (st.uv.mode.charAt(0).toUpperCase() + st.uv.mode.slice(1))) ||
          (act === 'tm' + (st.uv.transform.charAt(0).toUpperCase() + st.uv.transform.slice(1))) ||
          (act === 'grid' && st.uv.grid) || (act === 'ruler' && st.uv.ruler) || (act === 'snap' && st.uv.snap) ||
          (act === 'showOther' && st.uv.showOther);
        acts[a].classList.toggle('on', !!on);
      }
    }

    /* ---------- 刷新 / 外部选择同步 ---------- */
    function uvRefresh() {
      if (!st.uv.open || !st.uv.win) return;
      if (st.mesh) uvMeshReady();
      var key = st.sel.faceIds.slice().sort().join(',');
      /* 撤销 / 拓扑算子会把面角长度改掉：先丢掉越界角号，再按 3D 选择重建 */
      var stale = false;
      if (st.mesh && !st.uv.drag && st.uv.corners.length) {
        var maxCorner = st.mesh.faceIndices.length;
        for (var i = 0; i < st.uv.corners.length; i++) if (st.uv.corners[i] >= maxCorner) { stale = true; break; }
      }
      if (!st.uv.drag && (stale || key !== st.uv.syncedFaces)) {
        st.uv.syncedFaces = key;
        st.uv.corners = [];
        st.uv.cornerSet = Object.create(null);
        if (st.mesh && global.SeedUV) uvSetCornersRaw(global.SeedUV.cornersForFaces(st.mesh, st.sel.faceIds));
      }
      uvUpdateChrome();
      if (!st.uv.drag) uvDraw();
    }

    /* ---------- 变换 / 历史 ---------- */
    function uvCancelDrag(silent) {
      var d = st.uv.drag;
      if (!d || d.kind !== 'transform') { st.uv.drag = null; if (!silent) uvDraw(); return; }
      for (var i = 0; i < d.corners.length; i++) {
        st.mesh.uvs[d.corners[i] * 2] = d.base[i * 2];
        st.mesh.uvs[d.corners[i] * 2 + 1] = d.base[i * 2 + 1];
      }
      SeedModel.Mesh.bump(st.mesh);
      st.uv.drag = null;
      uvRefreshSolidGeometry();
      if (!silent) {
        uvUpdateChrome();
        uvDraw();
        setStatus('已取消本次 UV 变换');
      }
    }

    function uvBeginTransform(x, y) {
      if (!st.mesh || !st.uv.corners.length) return false;
      var b = global.SeedUV.boundsOf(st.mesh, st.uv.corners);
      if (!b) return false;
      var pivotPix = uvProject(b.cu, b.cv);
      var before = snap();
      st.uv.drag = {
        kind: 'transform',
        x: x, y: y,
        corners: st.uv.corners.slice(),
        base: global.SeedUV.baseOf(st.mesh, st.uv.corners),
        pivot: { u: b.cu, v: b.cv },
        pivotPix: pivotPix,
        startAngle: Math.atan2(y - pivotPix[1], x - pivotPix[0]),
        startDist: Math.sqrt(Math.pow(x - pivotPix[0], 2) + Math.pow(y - pivotPix[1], 2)) || 1,
        before: before,
        moved: false
      };
      return true;
    }

    function uvRefreshSolidGeometry() {
      if (!st.mesh || !st.pivot) return;
      var solid = null;
      st.pivot.traverse(function (o) {
        if (!solid && o.userData && o.userData.mdPart === 'solid') solid = o;
      });
      if (!solid || !solid.geometry) return;
      var next = SeedModel.Mesh.buildGeometry(st.mesh, { cache: true });
      if (next === solid.geometry) return;
      var old = solid.geometry;
      solid.geometry = next;
      try { old.dispose(); } catch (e) {}
    }

    function uvFinishTransform() {
      var d = st.uv.drag;
      st.uv.drag = null;
      if (!d || d.kind !== 'transform') return;
      if (!d.moved) { uvDraw(); return; }
      if (!st.mesh || !st.doc) return;
      SeedModel.Mesh.bump(st.mesh);
      SeedModel.Scene.revision(st.doc, 'mesh');
      uvRefreshSolidGeometry();
      var after = snap();
      var label = 'UV ' + (st.uv.transform === 'move' ? '移动' : st.uv.transform === 'rotate' ? '旋转' : '缩放');
      pushHistory(d.before, after, label);
      paintAll();
      setStatus(label + '完成（Ctrl+Z 可撤销）');
    }

    /* ---------- 指针交互 ---------- */
    function uvLocal(e) {
      var r = st.uv.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    function uvMarqueeCorners(rectUV) {
      var out = [];
      var pg = global.SeedUV.pointGroups(st.mesh);
      var i, k;
      if (st.uv.mode === 'point') {
        for (i = 0; i < pg.groups.length; i++) {
          var g = pg.groups[i];
          if (g.u >= rectUV.u0 && g.u <= rectUV.u1 && g.v >= rectUV.v0 && g.v <= rectUV.v1) {
            for (k = 0; k < g.corners.length; k++) out.push(g.corners[k]);
          }
        }
      } else if (st.uv.mode === 'edge') {
        var mesh = st.mesh;
        for (var f = 0; f < mesh.faceIds.length; f++) {
          var s0 = mesh.faceOffsets[f], e0 = mesh.faceOffsets[f + 1];
          for (k = s0; k < e0; k++) {
            var nk = (k + 1 < e0) ? k + 1 : s0;
            var mu = (mesh.uvs[k * 2] + mesh.uvs[nk * 2]) / 2;
            var mv = (mesh.uvs[k * 2 + 1] + mesh.uvs[nk * 2 + 1]) / 2;
            if (mu < rectUV.u0 || mu > rectUV.u1 || mv < rectUV.v0 || mv > rectUV.v1) continue;
            var g1 = pg.groups[pg.cornerGroup[k]], g2 = pg.groups[pg.cornerGroup[nk]];
            if (g1) for (i = 0; i < g1.corners.length; i++) out.push(g1.corners[i]);
            if (g2) for (i = 0; i < g2.corners.length; i++) out.push(g2.corners[i]);
          }
        }
      } else {
        for (var f2 = 0; f2 < st.mesh.faceIds.length; f2++) {
          var cs = st.mesh.faceOffsets[f2], ce = st.mesh.faceOffsets[f2 + 1];
          if (ce - cs < 3) continue;
          var cu = 0, cv = 0;
          for (k = cs; k < ce; k++) { cu += st.mesh.uvs[k * 2]; cv += st.mesh.uvs[k * 2 + 1]; }
          cu /= (ce - cs); cv /= (ce - cs);
          if (cu < rectUV.u0 || cu > rectUV.u1 || cv < rectUV.v0 || cv > rectUV.v1) continue;
          var islandCs = uvIslandCornersOfFace(f2);
          for (i = 0; i < islandCs.length; i++) out.push(islandCs[i]);
        }
      }
      return out;
    }

    function uvPointerDown(e) {
      if (!st.mesh || !st.uv.open) return;
      uvCancelPendingDraw();
      uvCloseMenu();
      var l = uvLocal(e);
      if (st.uv.canvas.setPointerCapture) {
        try { st.uv.canvas.setPointerCapture(e.pointerId); } catch (err) {}
      }
      if (e.button === 1 || (e.button === 0 && e.altKey)) {
        st.uv.drag = { kind: 'pan', x: l.x, y: l.y, cu: st.uv.cu, cv: st.uv.cv };
        e.preventDefault();
        return;
      }
      if (e.button !== 0) return;
      var hit = uvPickAt(l.x, l.y);
      var add = e.shiftKey, toggle = e.ctrlKey || e.metaKey;
      if (hit) {
        var picked = uvHitSelection(hit);
        var wasSel = picked.length > 0;
        for (var i = 0; i < picked.length; i++) if (!st.uv.cornerSet[picked[i]]) { wasSel = false; break; }
        if (!wasSel || add || toggle) uvApplyCorners(picked, add ? 'add' : toggle ? 'toggle' : 'replace');
        if (!add && !toggle) {
          if (st.uv.corners.length) uvBeginTransform(l.x, l.y);
        }
      } else {
        var hadSel = st.uv.corners.length;
        if (!add && !toggle) uvApplyCorners([], 'replace');
        if (hadSel && !st.uv.corners.length) setStatus('已清除 UV 选择（拖空白可框选）');
        st.uv.marquee = { active: true, x: l.x, y: l.y, x2: l.x, y2: l.y, add: add, toggle: toggle };
      }
      uvDraw();
      e.preventDefault();
    }

    function uvPointerMove(e) {
      if (!st.uv.open) return;
      var l = uvLocal(e);
      var drag = st.uv.drag;
      if (st.uv.marquee) {
        st.uv.marquee.x2 = l.x;
        st.uv.marquee.y2 = l.y;
        uvRequestDraw();
        return;
      }
      if (drag) {
        if (drag.kind === 'pan') {
          st.uv.cu = drag.cu - (l.x - drag.x) / st.uv.scale;
          st.uv.cv = drag.cv + (l.y - drag.y) / st.uv.scale;
          uvUpdateChrome();
          uvRequestDraw();
          return;
        }
        if (drag.kind === 'transform') {
          var dx = l.x - drag.x, dy = l.y - drag.y;
          if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
          if (!drag.moved) return;
          if (st.uv.transform === 'move') {
            global.SeedUV.writeMoved(st.mesh, drag.corners, drag.base,
              dx / st.uv.scale, -dy / st.uv.scale, st.uv.snap ? UV_SNAP : 0);
          } else if (st.uv.transform === 'rotate') {
            var a = Math.atan2(l.y - drag.pivotPix[1], l.x - drag.pivotPix[0]) - drag.startAngle;
            global.SeedUV.writeRotated(st.mesh, drag.corners, drag.base, -a, drag.pivot,
              st.uv.snap ? UV_ROT_SNAP : 0);
          } else {
            var dist = Math.sqrt(Math.pow(l.x - drag.pivotPix[0], 2) + Math.pow(l.y - drag.pivotPix[1], 2));
            global.SeedUV.writeScaled(st.mesh, drag.corners, drag.base, dist / drag.startDist,
              drag.pivot, st.uv.snap ? UV_SCALE_SNAP : 0);
          }
          uvUpdateChrome();
          uvRequestDraw();
          return;
        }
      }
      var hit = uvPickAt(l.x, l.y);
      var same = (!hit && !st.uv.hover) ||
        (hit && st.uv.hover && hit.kind === st.uv.hover.kind &&
          ((hit.kind === 'point' && hit.group === st.uv.hover.group) ||
           (hit.kind !== 'point' && hit.face === st.uv.hover.face)));
      if (!same) {
        st.uv.hover = hit;
        st.uv.canvas.style.cursor = hit ? 'crosshair' : 'default';
        uvRequestDraw();
      }
    }

    function uvPointerUp(e) {
      if (!st.uv.open) return;
      uvCancelPendingDraw();
      var l = uvLocal(e);
      if (st.uv.canvas.releasePointerCapture) {
        try { st.uv.canvas.releasePointerCapture(e.pointerId); } catch (err) {}
      }
      if (st.uv.marquee) {
        var m = st.uv.marquee;
        st.uv.marquee = null;
        if (Math.abs(m.x2 - m.x) > 3 || Math.abs(m.y2 - m.y) > 3) {
          var a = uvScreenToUV(m.x, m.y), b = uvScreenToUV(m.x2, m.y2);
          var rect = {
            u0: Math.min(a.u, b.u), u1: Math.max(a.u, b.u),
            v0: Math.min(a.v, b.v), v1: Math.max(a.v, b.v)
          };
          var cs = uvMarqueeCorners(rect);
          uvApplyCorners(cs, m.add ? 'add' : m.toggle ? 'toggle' : 'replace');
        }
        uvDraw();
        return;
      }
      if (st.uv.drag) {
        uvFinishTransform();
        uvDraw();
      }
    }

    function uvWheel(e) {
      if (!st.uv.open) return;
      e.preventDefault();
      var l = uvLocal(e);
      uvZoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, l.x, l.y, true);
    }

    /* 窗口拖动 / 缩放（用 pointer capture，拖到窗口外也不丢） */
    function uvBindDrag(handle, onMove, state, redraw) {
      handle.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        /* 标题栏上的「适应 / ×」是真按钮：不能把它们当拖动手柄，
         * 否则 pointerdown 被 preventDefault + capture，click 被重定向到标题栏，× 永远关不掉。 */
        var t = e.target;
        if (t && t.closest && t.closest('button')) return;
        e.preventDefault();
        e.stopPropagation();
        var win = st.uv.win;
        if (!win) return;
        state.x = e.clientX; state.y = e.clientY;
        state.w = win.offsetWidth; state.h = win.offsetHeight;
        state.left = win.offsetLeft; state.top = win.offsetTop;
        if (handle.setPointerCapture) { try { handle.setPointerCapture(e.pointerId); } catch (err) {} }
      });
      handle.addEventListener('pointermove', function (e) {
        if (state.x == null || !st.uv.win) return;
        onMove(e);
        /* 只移动窗口时画布内容没变，不必重绘；缩放才需要（尺寸变了）。
         * 每帧重绘 2D 画布是「拖窗口很卡」的主要原因。 */
        if (redraw) uvRequestDraw();
      });
      handle.addEventListener('pointerup', function (e) {
        state.x = null;
        if (handle.releasePointerCapture) { try { handle.releasePointerCapture(e.pointerId); } catch (err) {} }
        if (!redraw) return;
        uvResizeCanvas(true);
        uvUpdateChrome();
        uvDraw();
      });
    }

    function uvBind(box) {
      var c = st.uv.canvas;
      if (c) {
        c.addEventListener('pointerdown', uvPointerDown);
        c.addEventListener('pointermove', uvPointerMove);
        c.addEventListener('pointerup', uvPointerUp);
        c.addEventListener('pointercancel', function () { uvCancelDrag(true); st.uv.marquee = null; uvDraw(); });
        c.addEventListener('pointerleave', function () {
          if (!st.uv.drag && !st.uv.marquee && st.uv.hover) { st.uv.hover = null; uvRequestDraw(); }
        });
        c.addEventListener('wheel', uvWheel, { passive: false });
        c.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      }

      var slotSel = $('mdUvSlot');
      if (slotSel) {
        slotSel.addEventListener('change', function () {
          uvSetSlot(Number(slotSel.value) || 0);
        });
      }

      var head = box.querySelector('[data-uvdrag]');
      if (head) {
        var dragState = { x: null, y: null, left: 0, top: 0, w: 0, h: 0 };
        uvBindDrag(head, function (e) {
          var win = st.uv.win;
          if (!win) return;
          var host = win.offsetParent;
          var maxL = host ? Math.max(0, host.clientWidth - dragState.w) : 1e6;
          var maxT = host ? Math.max(0, host.clientHeight - dragState.h) : 1e6;
          win.style.right = 'auto';
          win.style.bottom = 'auto';
          win.style.width = dragState.w + 'px';
          win.style.height = dragState.h + 'px';
          /* 夹住窗口，别把标题栏的 × 拖到 .md-app 之外 —— 拖出去后 overflow:hidden 会把它裁掉，看起来就「关不掉」 */
          win.style.left = Math.max(0, Math.min(maxL, dragState.left + (e.clientX - dragState.x))) + 'px';
          win.style.top = Math.max(0, Math.min(maxT, dragState.top + (e.clientY - dragState.y))) + 'px';
        }, dragState, false);
      }

      var rs = box.querySelector('[data-uvresize]');
      if (rs) {
        var rsState = { x: null, y: null, left: 0, top: 0, w: 0, h: 0 };
        uvBindDrag(rs, function (e) {
          var win = st.uv.win;
          if (!win) return;
          var host = win.offsetParent;
          var maxW = host ? Math.max(480, host.clientWidth - win.offsetLeft) : 1e6;
          var maxH = host ? Math.max(320, host.clientHeight - win.offsetTop) : 1e6;
          win.style.right = 'auto';
          win.style.bottom = 'auto';
          win.style.width = Math.max(480, Math.min(maxW, rsState.w + (e.clientX - rsState.x))) + 'px';
          win.style.height = Math.max(320, Math.min(maxH, rsState.h + (e.clientY - rsState.y))) + 'px';
        }, rsState, true);
      }

      box.addEventListener('click', function (e) {
        /* 图层面板：眼睛 = 仅预览显隐；点行 = solo（再点回到合成） */
        var eye = e.target.closest && e.target.closest('[data-uvlid]');
        if (eye) {
          uvToggleLayerEye(eye.getAttribute('data-uvlid'));
          return;
        }
        var lrow = e.target.closest && e.target.closest('[data-uvsolo]');
        if (lrow) {
          uvToggleSolo(lrow.getAttribute('data-uvsolo'));
          return;
        }
        var t = e.target;
        if (t && t.closest) t = t.closest('button');
        if (!t) {
          /* 折叠组里的「计划 X5g」灰条也点得动：给出可见提示，别让点击像没反应 */
          var note = e.target.closest && e.target.closest('.md-uvk-note');
          if (note) {
            uvCloseMenu();
            setStatus('尚未接入：' + note.textContent.trim());
            return;
          }
          /* 点空白处关菜单 */
          if (!e.target.closest || !e.target.closest('.md-uv-drop')) uvCloseMenu();
          return;
        }
        if (t.dataset.uvmenuopen) { uvOpenMenu(t.dataset.uvmenuopen, t); return; }
        if (t.dataset.uvtodo) {
          uvCloseMenu();
          setStatus('「' + t.querySelector('span').textContent + '」尚未接入（计划表 ' + t.dataset.uvtodo + '）', true);
          return;
        }
        if (t.dataset.uvcmd) { uvCommand(t.dataset.uvcmd); return; }
        if (t.dataset.uvact) { uvCommand(t.dataset.uvact); return; }
        /* 勾选框只管「参与批量」，点名字仍是「切过去看」——两种操作不互相抢 */
        if (t.dataset.uvbatch) {
          var bid = t.dataset.uvbatch;
          if (st.uv.batchSel[bid]) delete st.uv.batchSel[bid]; else st.uv.batchSel[bid] = 1;
          uvRenderComps();
          return;
        }
        if (t.dataset.uvcomp) { uvPickComp(t.dataset.uvcomp); return; }
        if (t.dataset.uvsec) {
          var grp = t.parentNode;
          if (grp && grp.classList) grp.classList.toggle('open');
          return;
        }
        uvCloseMenu();
      });
    }

    function uvKeyDown(e) {
      if (!st.uv.open) return;
      var el = e.target;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      var key = e.key;
      if (key === 'Escape') {
        if (st.uv.drag) { uvCancelDrag(); e.preventDefault(); e.stopPropagation(); return; }
        if (st.uv.menu) { uvCloseMenu(); e.preventDefault(); e.stopPropagation(); return; }
        closeUVEditor();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (st.uv.drag || e.ctrlKey || e.metaKey || e.altKey) return;
      var handled = true;
      if (key === '1') uvCommand('modePoint');
      else if (key === '2') uvCommand('modeEdge');
      else if (key === '3') uvCommand('modeShell');
      else if (key === 'w' || key === 'W') uvCommand('tmMove');
      else if (key === 'e' || key === 'E') uvCommand('tmRotate');
      else if (key === 'r' || key === 'R') uvCommand('tmScale');
      else if (key === 'f' || key === 'F') uvCommand('fit');
      else if (key === 'g' || key === 'G') uvCommand('grid');
      else if (key === 's' || key === 'S') uvCommand('snap');
      else handled = false;
      if (handled) { e.preventDefault(); e.stopPropagation(); }
    }

    /* ---------- 命令 ---------- */
    function uvApplyEdit(label, fn, okNote) {
      if (!uvMeshReady()) { setStatus('UV 编辑器：没有可编辑的网格', true); return false; }
      var before = snap();
      var r = fn(st.mesh);
      if (r === false || r === 0 || r == null) { setStatus(label + '：没有可处理的 UV 面', true); return false; }
      SeedModel.Mesh.bump(st.mesh);
      SeedModel.Scene.revision(st.doc, 'mesh');
      uvRefreshSolidGeometry();
      var after = snap();
      pushHistory(before, after, label);
      paintAll();
      setStatus(label + '：' + (okNote || '完成（Ctrl+Z 可撤销）'));
      return true;
    }

    function uvSelectedOrAllFaceIds() {
      var ids = uvSelectedFaceIds();
      return ids.length ? ids : null;
    }

    function uvSelectAll() {
      if (!st.mesh) return;
      uvSetCornersRaw(uvAllCorners());
      uvSyncFromCorners();
      setStatus('已全选 UV（' + st.uv.corners.length + ' 个面角）');
    }

    function uvSelectNone() {
      uvSetCornersRaw([]);
      uvSyncFromCorners();
      setStatus('已清除 UV 选择');
    }

    function uvInvertSelection() {
      if (!st.mesh || !global.SeedUV) return;
      if (st.uv.mode === 'shell') {
        var cur = Object.create(null);
        uvSelectedFaceIds().forEach(function (id) { cur[id] = 1; });
        var rest = [];
        for (var i = 0; i < st.mesh.faceIds.length; i++) {
          if (!uvFaceAllowed(i)) continue;
          var id = st.mesh.faceIds[i];
          if (!cur[id]) rest.push(id);
        }
        uvSetCornersRaw(global.SeedUV.cornersForFaces(st.mesh, rest));
      } else {
        var set = st.uv.cornerSet, out = [];
        var all = uvAllCorners();
        for (var k = 0; k < all.length; k++) if (!set[all[k]]) out.push(all[k]);
        uvSetCornersRaw(out);
      }
      uvSyncFromCorners();
      setStatus('已反向选择 UV');
    }

    function uvGrowToShells() {
      if (!st.mesh || !global.SeedUV) return;
      var ids = uvSelectedFaceIds();
      if (!ids.length) { setStatus('先选中一些 UV 面角，再扩选到整个壳', true); return; }
      var keep = Object.create(null);
      ids.forEach(function (id) { keep[id] = 1; });
      var grown = Object.create(null), out = [];
      for (var i = 0; i < st.mesh.faceIds.length; i++) {
        if (!keep[st.mesh.faceIds[i]]) continue;
        var cs = uvIslandCornersOfFace(i);
        for (var k = 0; k < cs.length; k++) if (!grown[cs[k]]) { grown[cs[k]] = 1; out.push(cs[k]); }
      }
      uvSetCornersRaw(out);
      uvSyncFromCorners();
      setStatus('已扩选到整个 UV 壳');
    }

    function uvFlip(axis) {
      uvApplyEdit(axis === 'u' ? '反转 U' : '反转 V', function (mesh) {
        return global.SeedUV.flip(mesh, st.uv.corners, axis);
      });
    }

    function uvAlign(mode) {
      if (!st.uv.corners.length) { setStatus('对齐需要先选中 UV 点/壳', true); return; }
      uvApplyEdit('UV 对齐', function (mesh) {
        return global.SeedUV.align(mesh, st.uv.corners, mode);
      });
    }

    function uvCommand(cmd) {
      /* repack 允许在编辑器关闭时调用：材质页的「重排 UV（铺满）」是一键入口，
       * 不需要先弹开 UV 窗口；其余命令仍然要求窗口打开（它们会改画布 / 选择集）。 */
      if (!st.uv.open && cmd !== 'close' && cmd !== 'repack') return false;
      uvCloseMenu();
      var S = global.SeedUV;
      switch (cmd) {
        case 'close': closeUVEditor(); break;
        /* 从这里跳到投射烘焙：调 UV 的时候多数就是想修某块的贴图，就近给个入口 */
        case 'projbake': if (ctx.openProjBake) ctx.openProjBake(); break;
        case 'undo': undo(); break;
        case 'redo': redo(); break;
        case 'modePoint': st.uv.mode = 'point'; st.uv.hover = null; uvUpdateChrome(); uvDraw(); setStatus('UV 选择模式：点'); break;
        case 'modeEdge': st.uv.mode = 'edge'; st.uv.hover = null; uvUpdateChrome(); uvDraw(); setStatus('UV 选择模式：边'); break;
        case 'modeShell': st.uv.mode = 'shell'; st.uv.hover = null; uvUpdateChrome(); uvDraw(); setStatus('UV 选择模式：壳'); break;
        case 'tmMove': st.uv.transform = 'move'; uvUpdateChrome(); setStatus('UV 变换：移动（拖动选中点）'); break;
        case 'tmRotate': st.uv.transform = 'rotate'; uvUpdateChrome(); setStatus('UV 变换：旋转（左右拖动绕选择中心）'); break;
        case 'tmScale': st.uv.transform = 'scale'; uvUpdateChrome(); setStatus('UV 变换：缩放（拖动改变半径）'); break;
        case 'grid': st.uv.grid = !st.uv.grid; uvUpdateChrome(); uvDraw(); setStatus(st.uv.grid ? 'UV 网格开' : 'UV 网格关'); break;
        case 'ruler': st.uv.ruler = !st.uv.ruler; uvUpdateChrome(); uvDraw(); setStatus(st.uv.ruler ? 'UV 标尺开' : 'UV 标尺关'); break;
        case 'snap': st.uv.snap = !st.uv.snap; uvUpdateChrome(); setStatus(st.uv.snap ? 'UV 吸附开：移动 0.1 / 旋转 15° / 缩放 0.05' : 'UV 吸附关'); break;
        case 'fit': uvFit(); setStatus('UV 视图已适应'); break;
        case 'zoomIn': uvZoomAt(1.25); break;
        case 'zoomOut': uvZoomAt(1 / 1.25); break;
        case 'selAll': uvSelectAll(); break;
        case 'selNone': uvSelectNone(); break;
        case 'selInvert': uvInvertSelection(); break;
        case 'growShell': uvGrowToShells(); break;
        case 'projBox': uvApplyEdit('盒式投影', function (mesh) { return S.boxProject(mesh); }); break;
        case 'projXZ': uvApplyEdit('平面投影 XZ', function (mesh) {
          return S.projectPlanar(mesh, { axis: 'y', faceIds: uvSelectedOrAllFaceIds() });
        }, '完成（沿 Y 轴拍平到 0–1）'); break;
        case 'projXY': uvApplyEdit('平面投影 XY', function (mesh) {
          return S.projectPlanar(mesh, { axis: 'z', faceIds: uvSelectedOrAllFaceIds() });
        }, '完成（沿 Z 轴拍平到 0–1）'); break;
        case 'projZY': uvApplyEdit('平面投影 ZY', function (mesh) {
          return S.projectPlanar(mesh, { axis: 'x', faceIds: uvSelectedOrAllFaceIds() });
        }, '完成（沿 X 轴拍平到 0–1）'); break;
        case 'projCyl': uvApplyEdit('圆柱投影', function (mesh) {
          return S.projectCylindrical(mesh, { axis: 'y', faceIds: uvSelectedOrAllFaceIds() });
        }, '沿 Y 轴圆周展开，高度归一化到 0–1'); break;
        case 'projSphere': uvApplyEdit('球形投影', function (mesh) {
          return S.projectSpherical(mesh, { axis: 'y', faceIds: uvSelectedOrAllFaceIds() });
        }, '经度 → U、纬度 → V；极点附近会有挤压'); break;
        case 'stitch':
          if (!st.uv.corners.length) { setStatus('缝合需要先选中 UV 点或壳', true); break; }
          uvApplyEdit('缝合 UV', function (mesh) {
            return S.stitch(mesh, st.uv.corners, 0.02);
          }, '2% 容差内的选中 UV 点已并到平均位置');
          break;
        case 'seamCut': {
          var cutIds = uvSelectedOrAllFaceIds();
          if (!cutIds) { setStatus('沿边切割：先选中要切出的面', true); uvToast('先选面再切割', true); break; }
          uvApplyEdit('沿边切割', function (mesh) {
            return S.cutSeams(mesh, cutIds);
          }, '选中面的边界已标为 UV 缝（岛按缝重算，UV 坐标未动）');
          break;
        }
        case 'sepShells': {
          var sepIds = uvSelectedOrAllFaceIds();
          if (!sepIds) { setStatus('分离 UV 壳：先选中要分离的面', true); uvToast('先选面再分离', true); break; }
          uvApplyEdit('分离 UV 壳', function (mesh) {
            return S.separateShells(mesh, sepIds, 0.02);
          }, '壳边界已切开，所有岛按 2% 间隙重新排布');
          break;
        }
        case 'imgLoad': uvPickImage(); break;
        case 'imgClear': uvClearImage(); break;
        /* 工具栏那颗按钮 = 智能切换：有模型贴图就切贴图，没有就切棋盘格 */
        case 'texToggle':
          if (st.uv.mapImg) {
            st.uv.mapOn = !st.uv.mapOn;
            uvSyncTexButton(); uvDraw();
            setStatus(st.uv.mapOn ? '已显示模型贴图底图' : '已关闭模型贴图底图');
          } else {
            st.uv.tex = !st.uv.tex;
            uvSyncTexButton(); uvDraw();
            setStatus(st.uv.tex ? '已显示棋盘格底图（0–1 贴图范围）' : '已关闭棋盘格底图');
          }
          break;
        case 'mapTex':
          if (!st.uv.mapImg) {
            uvToast('当前模型没有基础色贴图（可在「图像 → 载入图片」放参考图）', true);
            setStatus('当前模型没有基础色贴图', true);
            break;
          }
          st.uv.mapOn = !st.uv.mapOn;
          uvSyncTexButton(); uvDraw();
          setStatus(st.uv.mapOn ? '已显示模型贴图底图：' + st.uv.mapName : '已关闭模型贴图底图');
          break;
        case 'checkerToggle':
          st.uv.tex = !st.uv.tex;
          uvSyncTexButton(); uvDraw();
          setStatus(st.uv.tex ? '已显示棋盘格底图（0–1 贴图范围）' : '已关闭棋盘格底图');
          break;
        case 'unwrap':
          uvApplyEdit('自动展开', function (mesh) {
            var r = S.unwrap(mesh, { faceIds: uvSelectedOrAllFaceIds(), gap: 0.02 });
            return r ? true : false;
          }, '每壳按主平面拍平后装箱（壳之间不重叠）');
          break;
        case 'pack':
          uvApplyEdit('排布 UV', function (mesh) {
            return S.pack(mesh, { faceIds: uvSelectedOrAllFaceIds(), gap: 0.02 });
          }, '已按货架装箱排布到 0–1');
          break;
        case 'repack': {
          /* 重排按「整个对象」处理：只选部分岛时若铺满 0–1 会压到别的岛，
           * 所以这里固定传全部岛（不传 faceIds）。repack 内部会在「原排布等比铺满」
           * 和「重新装箱」两种候选里择优，不会把本来就紧凑的 atlas 改差。 */
          var rep = null;
          uvApplyEdit('重排 UV', function (mesh) {
            rep = S.repack(mesh, {});
            return rep;
          }, '已把当前对象 UV 排布铺满 0–1');
          if (rep) {
            setStatus('重排 UV：' + (rep.mode === 'pack'
              ? '已把 ' + rep.count + ' 个 UV 岛重新装箱'
              : '原排布已较紧凑，保持排列') + '，等比铺满 0–1（Ctrl+Z 可撤销）');
          }
          break;
        }
        /* 独立重排：重排当前槽（有选择就只重排选中的岛），
         * 再用旧 UV 从旧贴图重采样出新图，落到这个对象独占的槽上 */
        case 'detachRepack':
          uvDetachRepack();
          break;
        case 'batchAll': uvBatchAll(true); break;
        case 'batchNone': uvBatchAll(false); break;
        case 'batchDetach': uvDetachRepackBatch(); break;
        case 'normalize':
          uvApplyEdit('统一尺寸', function (mesh) {
            return S.normalizeIslands(mesh, uvSelectedOrAllFaceIds(), 0.35);
          }, '每个壳的最长边统一为 0.35');
          break;
        case 'alignU0': uvAlign('u0'); break;
        case 'alignUC': uvAlign('uc'); break;
        case 'alignU1': uvAlign('u1'); break;
        case 'alignV0': uvAlign('v0'); break;
        case 'alignVC': uvAlign('vc'); break;
        case 'alignV1': uvAlign('v1'); break;
        case 'flipU': uvFlip('u'); break;
        case 'flipV': uvFlip('v'); break;
        case 'rot90':
          uvApplyEdit('旋转 90°', function (mesh) {
            return S.rotate90(mesh, st.uv.corners, 1);
          });
          break;
        case 'uvsetNone': setStatus('当前使用默认 UV 集（多 UV 集在计划 X5g）'); break;
        case 'showOther':
          st.uv.showOther = !st.uv.showOther;
          uvUpdateChrome(); uvDraw();
          setStatus(st.uv.showOther ? '其它槽的岛已显示（灰显，不可选）' : '已隐藏其它槽的岛');
          break;
        case 'refresh': uvRenderSlots(); uvSyncModelMap(); uvRenderLayerPanel(); uvRefresh(); setStatus('UV 画布已刷新'); break;
        case 'help':
          setStatus('UV 编辑器：左键点选/拖拽，Shift 加选、Ctrl 减选；空白拖矩形框选；Alt+左键或中键平移，滚轮缩放；1/2/3 点/边/壳，W/E/R 移动/旋转/缩放，F 适应，Esc 关闭。');
          break;
        default: break;
      }
      return true;
    }

    return {
      open: openUVEditor,
      close: closeUVEditor,
      command: uvCommand,
      refresh: uvRefresh,
      toast: uvToast,
      windowHtml: uvWindowHtml,
      draw: uvDraw,
      requestDraw: uvRequestDraw,
      updateChrome: uvUpdateChrome,
      syncModelMap: uvSyncModelMap,
      syncTexButton: uvSyncTexButton,
      keyDown: uvKeyDown,
      selectedFaceIds: uvSelectedFaceIds,
      refreshSolidGeometry: uvRefreshSolidGeometry
    };
  }

  global.MDUvEditor = { create: create };
})(window);

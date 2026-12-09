/* Open AGI · MCP 页面侧助手
 *
 * 这个文件不会被 index.html 加载：MCP 服务（server.js）通过调试端口把它整段注入到
 * 正在运行的应用页面里，挂成 window.__openagiMcp。所以它不改应用的任何源码。
 *
 * 约定：
 *   - 只走应用自己公开的入口：window.modelDesk / SeedCommands / SeedTools / Modeler，
 *     以及界面事件委托认的 data-md-* 属性（和 tools/ 下的探针用的是同一套口子）。
 *   - 每个动作都落成应用自己的历史记录，Ctrl+Z 能撤。
 *   - 对外只有一个入口：__openagiMcp.call(name, args) → JSON 字符串 { ok, result | error }。
 */
(function () {
  'use strict';
  var VERSION = '0.1.2';
  if (window.__openagiMcp && window.__openagiMcp.version === VERSION) return;

  /* ---------------- 基础 ---------------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function fail(msg) { var e = new Error(msg); e.expected = true; throw e; }
  function md() { return window.modelDesk || null; }
  function doc() { var m = md(); return m && m.getDocument ? m.getDocument() : null; }
  function Scene() { return window.SeedModel && window.SeedModel.Scene; }
  function host() { return document.getElementById('modelDeskHost'); }
  function round(v, d) { var k = Math.pow(10, d == null ? 4 : d); return Math.round(Number(v) * k) / k; }
  function statusText() { var el = document.getElementById('mdStatus'); return el ? el.textContent.trim() : ''; }

  async function waitFor(fn, ms, what) {
    var t0 = Date.now();
    for (;;) {
      var v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() - t0 > ms) fail('等待超时：' + what);
      await sleep(80);
    }
  }

  /* 建模 App 没开就打开它。打开会切换用户正在看的界面，所以只在确实需要时才调。 */
  async function ensureApp() {
    if (doc() && host()) return;
    if (typeof window.openDeskApp !== 'function') fail('应用页面还没加载完（找不到 openDeskApp）');
    window.openDeskApp('modeldesk');
    await waitFor(function () { return doc() && host(); }, 45000, '建模 App 打开');
    await sleep(300);
  }

  /* ---------------- 界面事件桥 ----------------
   * 应用在 #modelDeskHost 上做事件委托，只认 data-md-* 属性。这里造一个临时控件、
   * 派发一次事件、立刻移除 —— 走的路径与用户亲手点完全一样（含历史事务）。 */
  function fire(type, attrs, value, ctlNodeId) {
    var h = host();
    if (!h) fail('建模 App 没有打开');
    var wrap = document.createElement('div');
    wrap.hidden = true;
    if (ctlNodeId) wrap.setAttribute('data-md-ctl', ctlNodeId);
    var el = document.createElement(type === 'click' ? 'button' : 'input');
    if (type === 'click') el.type = 'button';
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (type !== 'click') {
      if (typeof value === 'boolean') { el.type = 'checkbox'; el.checked = value; }
      else el.value = String(value);
    }
    wrap.appendChild(el);
    h.appendChild(wrap);
    try {
      if (type === 'click') el.click();
      else el.dispatchEvent(new Event(type, { bubbles: true }));
    } finally {
      wrap.remove();
    }
  }
  /* 菜单 / 工具栏命令（mdRun）：dup / del / sel:object … 认的是 data-mdcmd */
  function action(id) { fire('click', { 'data-mdcmd': id }); }

  /* ---------------- 节点 ---------------- */
  function eulerDeg(q) {
    var T = window.THREE;
    if (!T || !q) return [0, 0, 0];
    var e = new T.Euler().setFromQuaternion(new T.Quaternion(q[0], q[1], q[2], q[3]), 'XYZ');
    var k = 180 / Math.PI;
    return [round(e.x * k, 3), round(e.y * k, 3), round(e.z * k, 3)];
  }
  function nodeInfo(n) {
    var d = doc(), S = Scene(), tf = n.transform || {};
    var stats = null;
    if (n.type !== 'group') { try { stats = S.stats(d, n); } catch (e) { stats = null; } }
    return {
      id: n.id,
      name: n.name,
      type: n.type,
      parent: n.parent || null,
      visible: n.visible !== false,
      component: (n.comp && n.comp.id) || null,
      position: (tf.position || [0, 0, 0]).map(function (v) { return round(v); }),
      rotationDeg: eulerDeg(tf.rotation),
      scale: (tf.scale || [1, 1, 1]).map(function (v) { return round(v); }),
      stats: stats
    };
  }
  function resolveNode(ref, opts) {
    var d = doc(), S = Scene();
    if (!d) fail('还没有打开文档');
    var n = null;
    if (ref == null || ref === '') {
      n = S.nodeOf(d);
      if (!n) fail('场景里没有对象');
      return n;
    }
    n = S.nodeById(d, String(ref));
    if (!n) {
      var hits = S.nodesOf(d).filter(function (x) { return x.name === String(ref); });
      if (hits.length === 1) n = hits[0];
      else if (hits.length > 1) fail('有 ' + hits.length + ' 个对象都叫「' + ref + '」，请改用 id');
    }
    if (!n) fail('找不到对象：' + ref + '（用 scene_get 查看可用的 id）');
    if (opts && opts.mesh && n.type === 'group') fail('「' + n.name + '」是组，这个操作需要网格对象');
    return n;
  }
  function select(n) {
    var ok = md().selectNodeById(n.id, 'replace');
    if (ok === false) fail('无法选中对象 ' + n.id);
  }
  function sceneSummary() {
    var d = doc(), S = Scene(), s = md().getState();
    return {
      document: { name: d.name, assetId: d.assetId, revision: s.revision },
      activeNodeId: s.activeNodeId || (S.nodeOf(d) || {}).id || null,
      selectedNodeIds: s.nodeIds || [],
      selection: { mode: s.selMode, faces: s.selFace, edges: s.selEdge, vertices: s.selVertex },
      history: { undo: s.undo, redo: s.redo },
      nodes: S.nodesOf(d).map(nodeInfo)
    };
  }

  /* ---------------- 工具实现 ---------------- */
  var T = {};

  T.app_status = async function (a) {
    var open = !!(doc() && host());
    if (!open && a && a.open) { await ensureApp(); open = true; }
    var out = {
      page: { title: document.title, url: location.protocol + '//…' + location.pathname.split('/').slice(-1)[0] },
      desktop: !!window.openagiDesktop,
      modelingAppOpen: open,
      agent: VERSION
    };
    if (open) {
      var s = md().getState();
      out.scene = { nodes: s.nodes, vertices: s.vertices, faces: s.faces, undo: s.undo, redo: s.redo, status: statusText() };
    }
    return out;
  };

  T.scene_get = async function () { await ensureApp(); return sceneSummary(); };

  T.scene_new = async function () {
    await ensureApp();
    md().newDocument();
    await sleep(200);
    return sceneSummary();
  };

  T.scene_select = async function (a) {
    await ensureApp();
    var ids = (a.nodeIds || []).map(function (r) { return resolveNode(r).id; });
    if (!ids.length) fail('nodeIds 不能为空');
    md().applyNodeSelection(ids, 'replace', ids[ids.length - 1]);
    await sleep(60);
    return { selectedNodeIds: md().getState().nodeIds, activeNodeId: md().getState().activeNodeId };
  };

  T.scene_rename = async function (a) {
    await ensureApp();
    var n = resolveNode(a.nodeId);
    var name = String(a.name || '').trim();
    if (!name) fail('name 不能为空');
    md().renameNode(n.id, name);
    await sleep(60);
    return nodeInfo(resolveNode(n.id));
  };

  function applyTransform(n, a) {
    var THREE = window.THREE;
    select(n);
    var s = md().getState();
    /* 整体变换只在对象模式下有意义：还停在面 / 顶点选择时先切回来，否则手柄拖的是顶点 */
    if (s.selMode && s.selMode !== 'object') {
      action('sel:object');
      if (md().getState().selMode !== 'object') fail('无法回到对象模式，当前是「' + md().getState().selMode + '」');
    }
    var dbg = md().__debug();
    var g = dbg.gizmo, p = dbg.pivot;
    if (!g || !p || typeof g.onStart !== 'function') fail('变换手柄不可用');
    g.onStart();
    if (a.position) p.position.set(Number(a.position[0]), Number(a.position[1]), Number(a.position[2]));
    if (a.rotationDeg) {
      var k = Math.PI / 180;
      p.quaternion.setFromEuler(new THREE.Euler(a.rotationDeg[0] * k, a.rotationDeg[1] * k, a.rotationDeg[2] * k, 'XYZ'));
    }
    if (a.scale != null) {
      var sc = typeof a.scale === 'number' ? [a.scale, a.scale, a.scale] : a.scale;
      p.scale.set(Number(sc[0]), Number(sc[1]), Number(sc[2]));
    }
    p.updateMatrixWorld(true);
    g.onChange();
    g.onEnd({ changed: true });
  }
  function checkVec(v, name) {
    if (v == null) return;
    if (!Array.isArray(v) || v.length !== 3 || v.some(function (x) { return !isFinite(Number(x)); })) {
      fail(name + ' 必须是 3 个数字');
    }
  }

  T.scene_transform = async function (a) {
    await ensureApp();
    var n = resolveNode(a.nodeId);
    checkVec(a.position, 'position'); checkVec(a.rotationDeg, 'rotationDeg');
    if (a.scale != null && typeof a.scale !== 'number') checkVec(a.scale, 'scale');
    if (a.position == null && a.rotationDeg == null && a.scale == null) fail('至少给 position / rotationDeg / scale 之一');
    applyTransform(n, a);
    await sleep(80);
    return nodeInfo(resolveNode(n.id));
  };

  T.scene_add_primitive = async function (a) {
    await ensureApp();
    var shape = String(a.shape || 'box');
    var d = doc(), S = Scene();
    var before = S.nodesOf(d).map(function (n) { return n.id; });
    md().openPrimitive(shape);
    await sleep(60);
    if (md().getState().primShape !== shape) { md().closeOverlay(); fail('不支持的基础体：' + shape + '（可用 box / sphere / cylinder / cone / torus / plane）'); }
    if (a.size) {
      checkVec(a.size, 'size');
      for (var i = 0; i < 3; i++) fire('input', { 'data-md-psize': String(i) }, Number(a.size[i]));
    }
    if (a.segments != null) fire('input', { 'data-md-pseg': '1' }, Number(a.segments));
    var ok = md().createPrimitive();
    md().closeOverlay();
    if (ok === false) fail('创建失败：' + statusText());
    var created = await waitFor(function () {
      var now = S.nodesOf(doc()).filter(function (n) { return before.indexOf(n.id) < 0; });
      return now.length ? now[now.length - 1] : null;
    }, 5000, '基础体出现在场景里');
    if (a.name) md().renameNode(created.id, String(a.name));
    if (a.position || a.rotationDeg || a.scale != null) {
      checkVec(a.position, 'position'); checkVec(a.rotationDeg, 'rotationDeg');
      applyTransform(resolveNode(created.id), a);
    }
    await sleep(80);
    return nodeInfo(resolveNode(created.id));
  };

  T.scene_duplicate = async function (a) {
    await ensureApp();
    var n = resolveNode(a.nodeId), S = Scene();
    var before = S.nodesOf(doc()).map(function (x) { return x.id; });
    select(n);
    action('dup');
    await sleep(150);
    var made = S.nodesOf(doc()).filter(function (x) { return before.indexOf(x.id) < 0; });
    if (!made.length) fail('复制没有产生新对象：' + statusText());
    return { created: made.map(nodeInfo) };
  };

  T.scene_delete = async function (a) {
    await ensureApp();
    if (a.nodeId == null || a.nodeId === '') fail('删除必须明确给出 nodeId');
    var n = resolveNode(a.nodeId), S = Scene();
    var info = nodeInfo(n);
    select(n);
    action('del');
    await sleep(150);
    if (S.nodeById(doc(), n.id)) fail('删除失败：' + statusText());
    return { deleted: info, remaining: S.nodesOf(doc()).length, note: '可用 history_undo 撤销' };
  };

  T.history = async function (a) {
    await ensureApp();
    var steps = Math.max(1, Math.min(50, Math.round(Number(a.steps) || 1)));
    var done = 0;
    for (var i = 0; i < steps; i++) {
      var s0 = md().getState();
      if (a.action === 'redo' ? !s0.redo : !s0.undo) break;
      var r = a.action === 'redo' ? md().redo() : md().undo();
      await sleep(120);
      if (r === false) break;
      done++;
    }
    var s = md().getState();
    return { action: a.action, stepsDone: done, undo: s.undo, redo: s.redo, status: statusText() };
  };

  /* ---------------- 网格编辑 ---------------- */
  T.mesh_select = async function (a) {
    await ensureApp();
    var n = resolveNode(a.nodeId, { mesh: true });
    select(n);
    var d = doc(), mesh = Scene().getMesh(d, n);
    if (!mesh) fail('这个对象没有可编辑网格');
    var mode = a.mode || 'face';
    var sel = { mode: mode, nodeIds: [n.id], vertexIds: [], edgeIds: [], faceIds: [] };
    if (mode === 'object') {
      /* 回到对象模式：清空组件选择 */
    } else if (mode === 'face') {
      var count = mesh.faceIds.length;
      var idx = a.all ? null : (a.indices || []);
      if (!a.all && !idx.length) fail('给 indices（面下标数组）或 all:true');
      if (a.all) sel.faceIds = Array.prototype.slice.call(mesh.faceIds);
      else sel.faceIds = idx.map(function (i) {
        if (!(i >= 0 && i < count)) fail('面下标越界：' + i + '（共 ' + count + ' 个面）');
        return mesh.faceIds[i];
      });
    } else if (mode === 'vertex') {
      var vc = mesh.vertexIds.length;
      if (a.all) sel.vertexIds = Array.prototype.slice.call(mesh.vertexIds);
      else sel.vertexIds = (a.indices || []).map(function (i) {
        if (!(i >= 0 && i < vc)) fail('顶点下标越界：' + i + '（共 ' + vc + ' 个顶点）');
        return mesh.vertexIds[i];
      });
      if (!sel.vertexIds.length) fail('给 indices（顶点下标数组）或 all:true');
    } else {
      fail('mode 只支持 object / face / vertex');
    }
    d.selection = sel;
    md().reselect();
    await sleep(80);
    var s = md().getState();
    return { nodeId: n.id, mode: s.selMode, faces: s.selFace, vertices: s.selVertex, totalFaces: mesh.faceIds.length, totalVertices: mesh.vertexIds.length };
  };

  T.mesh_commands = async function () {
    await ensureApp();
    var C = window.SeedCommands;
    return {
      commands: C.list().map(function (c) {
        return { id: c.id, label: c.label, available: !!C.available(c.id) };
      }),
      note: '不可用的命令通常是因为还没选中面 / 顶点（先用 mesh_select）'
    };
  };

  T.mesh_run = async function (a) {
    await ensureApp();
    var C = window.SeedCommands, ST = window.SeedTools;
    var id = String(a.command || '');
    if (!C.lookup(id)) fail('没有这个命令：' + id + '（用 mesh_commands 查看）');
    if (ST && ST.isLive()) md().cancelTool();
    var s0 = md().getState();
    var r = C.run(id, {});
    if (!r.ok) {
      fail('命令没有执行：' + (r.reason === 'not-available' ? '当前选择不满足条件（' + (statusText() || '先用 mesh_select 选中面或顶点') + '）' : r.reason));
    }
    await sleep(120);
    var out = { command: id, interactive: false };
    if (ST && ST.isLive()) {
      /* 交互式工具（挤出 / 内插 / 倒角…）：填参数后直接提交，相当于拖完按回车 */
      out.interactive = true;
      out.paramsAvailable = ST.listParams ? ST.listParams() : null;
      if (a.params && typeof a.params === 'object') ST.setParams(a.params);
      await sleep(60);
      out.paramsUsed = JSON.parse(JSON.stringify((ST.current() || {}).params || {}));
      var c = md().commitTool();
      await sleep(200);
      if (c === false || (c && c.ok === false)) { if (ST.isLive()) md().cancelTool(); fail('工具提交失败：' + ((c && c.reason) || statusText())); }
    }
    var s1 = md().getState();
    out.changed = s1.meshHash !== s0.meshHash || s1.nodes !== s0.nodes;
    out.before = { vertices: s0.vertices, faces: s0.faces };
    out.after = { vertices: s1.vertices, faces: s1.faces };
    out.undoAdded = s1.undo - s0.undo;
    out.status = statusText();
    return out;
  };

  /* ---------------- 导入 / 参数化建模 ---------------- */
  function bytesFromBase64(b64) {
    var bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function base64FromBytes(u8) {
    var s = '', step = 0x8000;
    for (var i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, i + step));
    return btoa(s);
  }
  async function importFile(file) {
    var S = Scene();
    var before = S.nodesOf(doc()).map(function (n) { return n.id; });
    var input = document.getElementById('mdImportFile');
    if (!input) fail('找不到导入入口');
    var dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    var s0 = md().getState();
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(function () {
      var st = statusText();
      if (/^已导入|导入完成|只支持|稍后再导入/.test(st)) return true;
      return md().getState().nodes !== s0.nodes;
    }, 120000, '模型导入');
    await sleep(250);
    var made = S.nodesOf(doc()).filter(function (n) { return before.indexOf(n.id) < 0; });
    if (!made.length) fail('导入没有产生对象：' + statusText());
    return { imported: made.map(nodeInfo), status: statusText() };
  }

  T.import_model = async function (a) {
    await ensureApp();
    var name = String(a.fileName || 'model.glb');
    var file = new File([bytesFromBase64(a.base64)], name);
    return importFile(file);
  };

  T.build_from_spec = async function (a) {
    await ensureApp();
    var M = window.Modeler;
    if (!M) fail('参数化建模内核未加载');
    var spec = a.spec;
    if (typeof spec === 'string') { try { spec = JSON.parse(spec); } catch (e) { fail('spec 不是合法 JSON'); } }
    var cmp = M.compile(spec);
    if (!cmp.ok) fail('建模规格有误：' + cmp.errors.join('；'));
    var r = await M.build(spec);
    var blob = await (await fetch(r.dataURL)).blob();
    var name = String((spec && spec.name) || '参数化模型').replace(/[\\/:*?"<>|]/g, '_');
    var out = await importFile(new File([blob], name + '.glb'));
    /* 规格建出来的模型总是落在原点，新文档里会和默认立方体叠在一起。
     * 给了 position 就把这批部件整体挪过去（部件的几何已含各自位置，节点都在原点，
     * 所以每个节点设成同一个偏移 = 整体平移）。每个部件记一条变换历史。 */
    if (a.position) {
      checkVec(a.position, 'position');
      var ids = out.imported.map(function (x) { return x.id; });
      ids.forEach(function (id) { applyTransform(resolveNode(id), { position: a.position }); });
      await sleep(80);
      out.imported = ids.map(function (id) { return nodeInfo(resolveNode(id)); });
    }
    out.parts = r.parts;
    out.sizeMeters = r.size;
    out.triangles = r.stats && r.stats.tris;
    out.warnings = r.warnings || [];
    return out;
  };

  T.spec_help = async function () {
    await ensureApp();
    var M = window.Modeler;
    return { version: M.version, help: M.schemaHelp ? String(M.schemaHelp()) : '' };
  };

  /* ---------------- 捏脸（流明头模组件） ---------------- */
  var HEAD = 'lumen-head';
  function bridge() { return window.MDLumenBridge && window.MDLumenBridge.component; }
  function headNode(ref) {
    var d = doc(), S = Scene();
    if (ref != null && ref !== '') {
      var n = resolveNode(ref);
      if (!n.comp || n.comp.id !== HEAD) fail('「' + n.name + '」不是头模组件（先用 face_add_head 添加）');
      return n;
    }
    var active = S.nodeOf(d);
    if (active && active.comp && active.comp.id === HEAD) return active;
    var heads = S.nodesOf(d).filter(function (x) { return x.comp && x.comp.id === HEAD; });
    if (!heads.length) fail('场景里还没有头模，先调用 face_add_head');
    if (heads.length > 1) fail('场景里有 ' + heads.length + ' 个头模，请用 nodeId 指定');
    return heads[0];
  }
  function headParams(n) { return JSON.parse(JSON.stringify((n.comp && n.comp.params) || {})); }
  function shapeInfo() { var b = bridge(); return b && b.shapeInfo ? b.shapeInfo() : { defs: [], groups: [], presets: [] }; }
  function morphNames(n) { var m = md().morphs(n.id); return m ? m.items.map(function (i) { return i.name; }) : []; }
  var EXPRESSIONS = ['neutral', 'smile', 'angry', 'sad', 'surprise', 'aa'];
  function faceState(n) {
    var p = headParams(n);
    return {
      nodeId: n.id,
      name: n.name,
      shape: p.shape || {},
      weights: p.weights || {},
      expression: p.expr || '',
      look: { skinColor: p.skinColor, irisColor: p.irisColor || '', browThick: p.browThick, blink: !!p.blink, gaze: !!p.gaze, gazeAmt: p.gazeAmt, mirror: p.mirror !== false }
    };
  }

  T.face_add_head = async function (a) {
    await ensureApp();
    var S = Scene();
    var before = S.nodesOf(doc()).map(function (n) { return n.id; });
    md().openComponent();
    await sleep(150);
    var r = md().addComponent();
    if (r === false) { md().closeOverlay(); fail('无法添加头模：' + statusText()); }
    var n;
    try {
      n = await waitFor(function () {
        return S.nodesOf(doc()).filter(function (x) { return before.indexOf(x.id) < 0 && x.comp && x.comp.id === HEAD; })[0];
      }, 60000, '头模资产读取');
    } finally {
      md().closeOverlay();
    }
    if (a && a.name) md().renameNode(n.id, String(a.name));
    await sleep(200);
    var out = faceState(resolveNode(n.id));
    out.node = nodeInfo(resolveNode(n.id));
    out.note = '参考脸授权为 CC BY-NC 4.0，仅限非商用';
    return out;
  };

  T.face_get = async function (a) {
    await ensureApp();
    var n = headNode(a.nodeId);
    var out = faceState(n);
    if (a.catalog !== false) {
      var si = shapeInfo();
      out.catalog = {
        shapeKeys: si.defs.map(function (d) { return { key: d.key, label: d.label, group: d.group }; }),
        shapeRange: '0–100，50 = 不改',
        shapePresets: si.presets.map(function (p) { return p.name; }),
        expressions: EXPRESSIONS,
        weightRange: '0–100，0 = 移除'
      };
      if (a.morphNames) out.catalog.morphNames = morphNames(n);
      else out.catalog.morphCount = morphNames(n).length;
    }
    return out;
  };

  T.face_set_shape = async function (a) {
    await ensureApp();
    var n = headNode(a.nodeId);
    var si = shapeInfo();
    var keys = {};
    si.defs.forEach(function (d) { keys[d.key] = 1; });
    var vals = a.values || {};
    Object.keys(vals).forEach(function (k) {
      if (!keys[k]) fail('没有这个脸型参数：' + k + '（可用：' + Object.keys(keys).join(', ') + '）');
      if (!isFinite(Number(vals[k]))) fail(k + ' 的值必须是 0–100 的数字');
    });
    if (a.preset != null && !si.presets.some(function (p) { return p.name === a.preset; })) {
      fail('没有这个预设：' + a.preset + '（可用：' + si.presets.map(function (p) { return p.name; }).join(' / ') + '）');
    }
    if (a.preset == null && !Object.keys(vals).length) fail('给 preset 或 values 至少一项');
    var u0 = md().getState().undo;
    if (a.preset != null) fire('click', { 'data-md-cev': 'shapePreset', 'data-md-cval': String(a.preset) }, null, n.id);
    /* 多个参数合成一条历史：前面的走 input（只改内存），最后一个走 change（提交事务） */
    var list = Object.keys(vals);
    list.forEach(function (k, i) {
      fire(i === list.length - 1 ? 'change' : 'input', { 'data-md-cev': 'shape', 'data-md-cval': k }, Number(vals[k]), n.id);
    });
    await sleep(120);
    var out = faceState(resolveNode(n.id));
    out.undoAdded = md().getState().undo - u0;
    return out;
  };

  T.face_set_expression = async function (a) {
    await ensureApp();
    var n = headNode(a.nodeId);
    var names = morphNames(n), known = {};
    names.forEach(function (x) { known[x] = 1; });
    var ws = a.weights || {};
    Object.keys(ws).forEach(function (k) {
      if (!known[k]) fail('没有这个形态键：' + k + '（用 face_get 并带 morphNames:true 查看全部）');
      if (!isFinite(Number(ws[k]))) fail(k + ' 的权重必须是 0–100 的数字');
    });
    if (a.expression != null && EXPRESSIONS.indexOf(a.expression) < 0) fail('没有这个表情：' + a.expression + '（可用：' + EXPRESSIONS.join(' / ') + '）');
    if (a.expression == null && !a.clear && !Object.keys(ws).length) fail('给 expression / weights / clear 至少一项');
    var u0 = md().getState().undo;
    if (a.clear) fire('click', { 'data-md-cev': 'clear' }, null, n.id);
    if (a.expression != null) fire('click', { 'data-md-cev': 'expr', 'data-md-cval': String(a.expression) }, null, n.id);
    var list = Object.keys(ws);
    list.forEach(function (k, i) {
      fire(i === list.length - 1 ? 'change' : 'input', { 'data-md-cev': 'chipw', 'data-md-cval': k }, Number(ws[k]), n.id);
    });
    await sleep(120);
    var out = faceState(resolveNode(n.id));
    out.undoAdded = md().getState().undo - u0;
    return out;
  };

  T.face_set_look = async function (a) {
    await ensureApp();
    var n = headNode(a.nodeId);
    var hex = /^#[0-9a-f]{6}$/i;
    if (a.skinColor != null && !hex.test(a.skinColor)) fail('skinColor 必须是 #rrggbb');
    if (a.irisColor != null && a.irisColor !== '' && !hex.test(a.irisColor)) fail('irisColor 必须是 #rrggbb');
    var u0 = md().getState().undo, did = 0;
    function ch(act, v) { fire('change', { 'data-md-cev': act }, v, n.id); did++; }
    if (a.reset) { fire('click', { 'data-md-cev': 'looksRst' }, null, n.id); did++; }
    if (a.skinColor != null) ch('skinColor', a.skinColor);
    if (a.irisColor != null && a.irisColor !== '') ch('irisColor', a.irisColor);
    if (a.browThick != null) ch('browThick', Number(a.browThick));
    if (a.blink != null) ch('blink', !!a.blink);
    if (a.mirror != null) ch('mirror', !!a.mirror);
    if (a.gazeAmt != null) { fire('input', { 'data-md-cev': 'gazeAmt' }, Number(a.gazeAmt), n.id); did++; if (a.gaze == null) a.gaze = headParams(resolveNode(n.id)).gaze !== false; }
    if (a.gaze != null) ch('gaze', !!a.gaze);
    if (!did) fail('至少给一项：skinColor / irisColor / browThick / blink / gaze / gazeAmt / mirror / reset');
    await sleep(120);
    var out = faceState(resolveNode(n.id));
    out.undoAdded = md().getState().undo - u0;
    return out;
  };

  /* ---------------- 视图 / 导出 ---------------- */
  /* 截图前的准备。clean（默认开）会暂时收起变换手柄、选中高亮和捏脸操控点，
   * 让画面只剩模型本身；截完由 view_restore 原样恢复，不留痕迹、不进历史。 */
  var viewSaved = null;
  T.view_prepare = async function (a) {
    await ensureApp();
    if (a.nodeId != null && a.nodeId !== '') select(resolveNode(a.nodeId));
    /* viewPreset 会把相机对准当前激活对象；不给 view 时保持用户现在的视角 */
    var VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'];
    if (a.view) {
      if (VIEWS.indexOf(String(a.view)) < 0) fail('不支持的视图：' + a.view + '（可用：' + VIEWS.join(' / ') + '）');
      md().viewPreset(String(a.view));
      /* 预设视角留白很多，拉近一些让对象占满画面 */
      var zoom = Math.max(0.5, Math.min(4, Number(a.zoom) || 1.8));
      var dbg0 = md().__debug();
      if (dbg0.camera && dbg0.controls) {
        var t = dbg0.controls.target, c = dbg0.camera.position;
        c.set(t.x + (c.x - t.x) / zoom, t.y + (c.y - t.y) / zoom, t.z + (c.z - t.z) / zoom);
        dbg0.controls.update();
      }
    }
    if (a.clean !== false) {
      var s = md().getState(), cl = md().__debug().ctrlLayer;
      viewSaved = { ids: (s.nodeIds || []).slice(), active: s.activeNodeId, root: cl && cl.root, vis: cl && cl.root ? cl.root.style.visibility : '' };
      md().clearSelection();
      if (viewSaved.root) viewSaved.root.style.visibility = 'hidden';
    }
    await sleep(350);
    var dbg = md().__debug();
    var el = dbg.stage || dbg.canvas;
    if (!el) fail('找不到视口');
    var r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) fail('视口不可见（应用窗口可能被最小化）');
    return { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, view: md().getState().viewName };
  };

  T.view_restore = async function () {
    var v = viewSaved;
    viewSaved = null;
    if (!v || !doc()) return { restored: false };
    if (v.root) v.root.style.visibility = v.vis || '';
    var S = Scene(), d = doc();
    var ids = v.ids.filter(function (id) { return !!S.nodeById(d, id); });
    if (ids.length) md().applyNodeSelection(ids, 'replace', ids.indexOf(v.active) >= 0 ? v.active : ids[ids.length - 1]);
    return { restored: true };
  };

  var exportBuf = null;
  T.export_chunk = async function (a) {
    if (exportBuf == null) fail('没有待取的导出数据');
    var from = Math.max(0, Number(a.offset) || 0), len = Math.max(1, Number(a.length) || 0);
    return { data: exportBuf.slice(from, from + len) };
  };
  T.export_done = async function () { exportBuf = null; return { cleared: true }; };

  T.export_model = async function (a) {
    await ensureApp();
    var fmt = String(a.format || 'glb');
    var exts = { glb: 'glb', gltf: 'gltf', obj: 'obj', stl: 'stl', objz: 'zip', fbxz: 'zip' };
    if (!exts[fmt]) fail('不支持的格式：' + fmt + '（可用：' + Object.keys(exts).join(' / ') + '）');
    var base = String(a.name || doc().name || 'model').replace(/[\\/:*?"<>|]/g, '_').trim() || 'model';
    var r = await md().exportPayload(fmt, base);
    var u8 = null;
    if (r instanceof ArrayBuffer) u8 = new Uint8Array(r);
    else if (ArrayBuffer.isView(r)) u8 = new Uint8Array(r.buffer, r.byteOffset, r.byteLength);
    else if (r && typeof r.text === 'string') u8 = new TextEncoder().encode(r.text);
    else if (r && r.bytes) u8 = ArrayBuffer.isView(r.bytes) ? new Uint8Array(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength) : new Uint8Array(r.bytes);
    else if (r && r.buffer instanceof ArrayBuffer) u8 = new Uint8Array(r.buffer);
    if (!u8 || !u8.length) fail('导出没有产生数据');
    /* 数据不随返回值走：带贴图的 GLB 动辄几十 MB，单条调试消息太大会被对端直接断开。
     * 先放在页面里，由服务端按片取走（export_chunk），取完清掉（export_done）。 */
    exportBuf = base64FromBytes(u8);
    return { base64Length: exportBuf.length, bytes: u8.length, ext: exts[fmt], baseName: base, files: (r && r.files) || null, format: fmt };
  };

  /* ---------------- 入口 ---------------- */
  window.__openagiMcp = {
    version: VERSION,
    tools: Object.keys(T),
    call: async function (name, args) {
      try {
        if (!T[name]) fail('页面助手里没有这个动作：' + name);
        var result = await T[name](args || {});
        return JSON.stringify({ ok: true, result: result });
      } catch (e) {
        return JSON.stringify({ ok: false, error: String((e && e.message) || e), expected: !!(e && e.expected) });
      }
    }
  };
})();

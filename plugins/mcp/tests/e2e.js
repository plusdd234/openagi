'use strict';
/* 端到端测试：真实页面 + 真实 MCP 协议。
 *
 * 用法（在仓库根目录）：
 *   node plugins/mcp/tests/e2e.js                 自己起一个无头浏览器加载 index.html
 *   node plugins/mcp/tests/e2e.js --port=9223     直接测正在运行的桌面应用（会新建文档！）
 *
 * 环境变量 MCP_TEST_CHANNEL 可换浏览器通道（默认 msedge，与仓库其它探针一致；可设 chrome）。
 * 判据全部读数值 / 文件内容，不看截图。成功 exit 0，失败 exit 1。产物只进系统临时目录。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SERVER = path.join(__dirname, '..', 'server.js');
const argPort = Number((process.argv.find((a) => a.startsWith('--port=')) || '').split('=')[1] || 0);
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'openagi-mcp-e2e-'));

let pass = 0, fails = 0;
function check(ok, name, extra) {
  console.log((ok ? ' ✅ ' : ' ❌ ') + name + (extra ? ' · ' + extra : ''));
  if (ok) pass++; else fails++;
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

/* 最小 MCP 客户端：stdio，一行一条 JSON-RPC */
function mcpClient(port) {
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, { OPENAGI_CDP_PORT: String(port), OPENAGI_MCP_EXPORT_DIR: path.join(OUT, 'exports') }),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let buf = '', seq = 0;
  const waiting = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      const w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); w(m); }
    }
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  function rpc(method, params) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('RPC 超时：' + method)), 300000);
      waiting.set(id, (m) => { clearTimeout(t); resolve(m); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async function tool(name, args) {
    const m = await rpc('tools/call', { name, arguments: args || {} });
    const r = m.result || {};
    const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    let json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    return { isError: !!r.isError, text, json, content: r.content || [], rpcError: m.error || null };
  }
  return {
    rpc, tool,
    notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'),
    close: () => { try { child.stdin.end(); } catch (e) {} child.kill(); },
    stderr: () => stderr
  };
}
const near = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-3);
const vecNear = (a, b, eps) => Array.isArray(a) && a.length === b.length && a.every((v, i) => near(v, b[i], eps));

(async () => {
  let browser = null, port = argPort;
  if (!port) {
    const { chromium } = require(require.resolve('playwright-core', { paths: [ROOT] }));
    port = await freePort();
    browser = await chromium.launch({
      channel: process.env.MCP_TEST_CHANNEL || 'msedge',
      args: ['--remote-debugging-port=' + port, '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader']
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href + '?nostore=1', { waitUntil: 'load' });
    await page.waitForTimeout(800);
  }
  const c = mcpClient(port);
  try {
    /* ---------- ① 协议 ---------- */
    const init = await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
    check(init.result && init.result.serverInfo.name === 'openagi-modeldesk' && init.result.protocolVersion === '2025-06-18',
      '① initialize 握手', JSON.stringify(init.result && init.result.serverInfo));
    c.notify('notifications/initialized');
    const list = await c.rpc('tools/list', {});
    const names = (list.result.tools || []).map((t) => t.name);
    check(names.length >= 20 && names.indexOf('run_js') < 0 && list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'),
      '①b tools/list：工具齐全、都有 schema、run_js 默认不开放', names.length + ' 个');
    const unknown = await c.rpc('nope/nope', {});
    check(unknown.error && unknown.error.code === -32601, '①c 未知方法回 -32601');

    /* ---------- ② 连接与场景 ---------- */
    const st = await c.tool('app_status', { open: true });
    check(!st.isError && st.json.modelingAppOpen === true, '② 连上应用并打开建模 App', st.text.slice(0, 120));
    const fresh = await c.tool('scene_new');
    check(!fresh.isError && fresh.json.nodes.length === 1 && fresh.json.nodes[0].stats.faces === 6, '②b 新建文档 = 1 个立方体（6 面）');
    const cubeId = fresh.json.nodes[0].id;

    /* ---------- ③ 基础体与变换 ---------- */
    const sph = await c.tool('scene_add_primitive', { shape: 'sphere', size: [0.3, 0.4, 0.3], name: '测试球', position: [1, 0.5, 0], rotationDeg: [0, 45, 0], scale: 2 });
    check(!sph.isError && sph.json.name === '测试球' && vecNear(sph.json.position, [1, 0.5, 0]) &&
      vecNear(sph.json.rotationDeg, [0, 45, 0], 0.01) && vecNear(sph.json.scale, [2, 2, 2]) && sph.json.stats.vertices > 20,
      '③ 加球体：名称 / 位置 / 旋转 / 缩放都按给的落到文档', sph.isError ? sph.text : JSON.stringify(sph.json).slice(0, 200));
    const sphId = sph.json && sph.json.id;
    const s1 = await c.tool('scene_get');
    const mv = await c.tool('scene_transform', { nodeId: sphId, position: [0, 2, -1] });
    const s2 = await c.tool('scene_get');
    check(!mv.isError && vecNear(mv.json.position, [0, 2, -1]) && vecNear(mv.json.scale, [2, 2, 2]) &&
      s2.json.history.undo === s1.json.history.undo + 1, '③b 只改位置：缩放不动，恰好多一条历史', mv.text.slice(0, 120));
    const un = await c.tool('history', { action: 'undo' });
    const s3 = await c.tool('scene_get');
    const sphBack = s3.json.nodes.find((n) => n.id === sphId);
    check(!un.isError && un.json.stepsDone === 1 && sphBack && vecNear(sphBack.position, [1, 0.5, 0]), '③c 撤销后位置回到移动前', JSON.stringify(sphBack && sphBack.position));
    const dup = await c.tool('scene_duplicate', { nodeId: '测试球' });
    const dupId = !dup.isError && dup.json.created[0] && dup.json.created[0].id;
    const del = await c.tool('scene_delete', { nodeId: dupId });
    const s4 = await c.tool('scene_get');
    check(!!dupId && !del.isError && del.json.remaining === 2 && !s4.json.nodes.some((n) => n.id === dupId),
      '③d 按名字复制、再按 id 删除副本', dup.isError ? dup.text : del.text.slice(0, 100));
    /* 停在面选择模式时做整体变换：应自动回到对象模式，而不是去拖顶点 */
    await c.tool('mesh_select', { nodeId: sphId, mode: 'face', indices: [0, 1] });
    const mv2 = await c.tool('scene_transform', { nodeId: sphId, rotationDeg: [0, 90, 0] });
    const s5 = await c.tool('scene_get');
    check(!mv2.isError && vecNear(mv2.json.rotationDeg, [0, 90, 0], 0.01) && s5.json.selection.mode === 'object' &&
      mv2.json.stats.vertices === sph.json.stats.vertices,
      '③f 面选择模式下做整体变换：自动回到对象模式，网格不被改动', mv2.isError ? mv2.text : JSON.stringify(mv2.json.rotationDeg));
    const delBad = await c.tool('scene_delete', {});
    check(delBad.isError, '③e 删除不给 nodeId 会被拒绝');

    /* ---------- ④ 网格算子 ---------- */
    const pick = await c.tool('mesh_select', { nodeId: cubeId, mode: 'face', indices: [0] });
    check(!pick.isError && pick.json.faces === 1 && pick.json.totalFaces === 6, '④ 选中立方体的 1 个面', pick.text.slice(0, 120));
    const cmds = await c.tool('mesh_commands');
    const ex = cmds.json.commands.find((x) => x.id === 'mesh.extrude');
    check(!!ex && ex.available === true, '④b 命令表里挤出可用');
    const run = await c.tool('mesh_run', { command: 'mesh.extrude', params: { dist: 0.3 } });
    check(!run.isError && run.json.changed && run.json.after.faces > run.json.before.faces && run.json.undoAdded === 1 &&
      near(run.json.paramsUsed.dist, 0.3),
      '④c 挤出 0.3：面数增加、参数生效、一条历史', run.isError ? run.text : JSON.stringify({ b: run.json.before, a: run.json.after, p: run.json.paramsUsed }));
    const back = await c.tool('mesh_select', { nodeId: cubeId, mode: 'object' });
    check(!back.isError && back.json.mode === 'object', '④d 回到对象模式');
    const sub = await c.tool('mesh_run', { command: 'mesh.subdivideOnce' });
    check(!sub.isError && sub.json.after.faces > sub.json.before.faces, '④e 细分一次：面数增加', sub.isError ? sub.text : JSON.stringify(sub.json.after));
    const noCmd = await c.tool('mesh_run', { command: 'mesh.nope' });
    check(noCmd.isError && /没有这个命令/.test(noCmd.text), '④f 不存在的命令给出明确错误');

    /* ---------- ⑤ 参数化建模 ---------- */
    const help = await c.tool('spec_help');
    check(!help.isError && help.json.help.length > 100 && /sphere/.test(help.json.help) && /mirror/.test(help.json.help), '⑤ 规格说明可读');
    const spec = { name: '测试人形', height: 1.6, parts: [
      { id: 'head', shape: 'sphere', size: [0.11, 0.13, 0.12], pos: [0, 1.47, 0], color: '#f2d9c9' },
      { id: 'torso', shape: 'capsule', size: [0.14, 0.32, 0.14], pos: [0, 1.1, 0] },
      { id: 'leg', shape: 'cylinder', size: [0.07, 0.6, 0.06], pos: [0.09, 0.4, 0], mirror: 'x' }
    ] };
    const built = await c.tool('build_from_spec', { spec });
    check(!built.isError && built.json.imported.length >= 1 && built.json.triangles > 100 && near(built.json.sizeMeters[1], 1.6, 0.02),
      '⑤b 按规格建出人形并加入场景（身高约束 1.6 米）', built.isError ? built.text : JSON.stringify({ n: built.json.imported.length, size: built.json.sizeMeters }));
    const placed = await c.tool('build_from_spec', { spec, position: [2, 0, -1] });
    check(!placed.isError && placed.json.imported.length === built.json.imported.length &&
      placed.json.imported.every((n) => vecNear(n.position, [2, 0, -1])),
      '⑤b2 带 position 建模：所有部件整体挪到指定位置', placed.isError ? placed.text : JSON.stringify(placed.json.imported[0].position));
    const badSpec = await c.tool('build_from_spec', { spec: { parts: [{ id: 'x', shape: 'banana' }] } });
    check(badSpec.isError && /规格有误/.test(badSpec.text), '⑤c 错误规格被拒绝并说明原因', badSpec.text.slice(0, 80));

    /* ---------- ⑥ 捏脸 ---------- */
    const head = await c.tool('face_add_head', { name: '测试头' });
    check(!head.isError && head.json.node.component === 'lumen-head' && head.json.node.name === '测试头', '⑥ 加入头模', head.isError ? head.text : head.json.node.id);
    const headId = head.json && head.json.nodeId;
    const info = await c.tool('face_get', { nodeId: headId, morphNames: true });
    check(!info.isError && info.json.catalog.shapeKeys.length === 20 && info.json.catalog.morphNames.length === 112 &&
      info.json.catalog.shapePresets.indexOf('Q版') >= 0, '⑥b 目录：20 个脸型参数 / 112 个形态键 / 预设');
    const q = await c.tool('face_set_shape', { nodeId: headId, preset: 'Q版', values: { width: 60 } });
    check(!q.isError && q.json.shape.width === 60 && q.json.shape.eyeWidth === 78 && q.json.shape.length === 30,
      '⑥c 预设 Q版 + 覆盖脸宽 60：预设值与覆盖值都落到参数', q.isError ? q.text : JSON.stringify(q.json.shape));
    const multi = await c.tool('face_set_shape', { nodeId: headId, values: { chin: 40, jaw: 65, eyeDist: 55 } });
    check(!multi.isError && multi.json.shape.chin === 40 && multi.json.shape.jaw === 65 && multi.json.shape.eyeDist === 55 &&
      multi.json.shape.eyeWidth === 78 && multi.json.undoAdded === 1,
      '⑥d 一次改三个参数：其它参数不动，合成一条历史', multi.isError ? multi.text : 'undo+' + multi.json.undoAdded);
    const mid = await c.tool('face_set_shape', { nodeId: headId, values: { chin: 50 } });
    check(!mid.isError && !('chin' in mid.json.shape), '⑥e 设回 50 = 从参数里删掉（不存冗余）');
    const undoFace = await c.tool('history', { action: 'undo' });
    const afterUndo = await c.tool('face_get', { nodeId: headId, catalog: false });
    check(!undoFace.isError && afterUndo.json.shape.chin === 40, '⑥f 撤销一次回到 chin=40', JSON.stringify(afterUndo.json.shape.chin));
    const smile = await c.tool('face_set_expression', { nodeId: headId, expression: 'smile' });
    check(!smile.isError && smile.json.weights.mouth_smile_1 === 70 && smile.json.expression === 'smile', '⑥g 表情预设「微笑」', JSON.stringify(smile.json && smile.json.weights));
    const mix = await c.tool('face_set_expression', { nodeId: headId, weights: { eye_close: 30, mouth_smile_1: 45 } });
    check(!mix.isError && mix.json.weights.eye_close === 30 && mix.json.weights.mouth_smile_1 === 45 && mix.json.weights.eye_smile === 55 && mix.json.undoAdded === 1,
      '⑥h 逐键叠加：只改给出的键，其余保留，一条历史', JSON.stringify(mix.json && mix.json.weights));
    const clr = await c.tool('face_set_expression', { nodeId: headId, clear: true });
    check(!clr.isError && Object.keys(clr.json.weights).length === 0, '⑥i 清空全部权重');
    const look = await c.tool('face_set_look', { nodeId: headId, skinColor: '#FFE0D0', browThick: 70, blink: false });
    check(!look.isError && look.json.look.skinColor === '#ffe0d0' && look.json.look.browThick === 70 && look.json.look.blink === false,
      '⑥j 外观：肤色 / 眉毛粗细 / 关闭眨眼', JSON.stringify(look.json && look.json.look));
    const badKey = await c.tool('face_set_shape', { nodeId: headId, values: { nope: 10 } });
    check(badKey.isError && /没有这个脸型参数/.test(badKey.text), '⑥k 不存在的参数名给出明确错误');
    const notHead = await c.tool('face_set_shape', { nodeId: cubeId, values: { width: 60 } });
    check(notHead.isError && /不是头模/.test(notHead.text), '⑥l 对非头模对象捏脸会被拒绝');

    /* ---------- ⑦ 截图 ---------- */
    const undoBeforeShot = (await c.tool('scene_get')).json.history.undo;
    const shot = await c.tool('view_screenshot', { nodeId: headId, view: 'front' });
    const img = shot.content.find((x) => x.type === 'image');
    const jpg = img ? Buffer.from(img.data, 'base64') : Buffer.alloc(0);
    check(!shot.isError && img && img.mimeType === 'image/jpeg' && jpg.length > 3000 && jpg[0] === 0xff && jpg[1] === 0xd8,
      '⑦ 视口截图返回 JPEG', jpg.length + ' 字节');
    const selAfter = await c.tool('scene_get');
    check(selAfter.json.selectedNodeIds.indexOf(headId) >= 0 && selAfter.json.activeNodeId === headId &&
      selAfter.json.history.undo === undoBeforeShot,
      '⑦b 截图后选择集原样恢复、不产生历史（隐藏手柄只是临时的）', JSON.stringify(selAfter.json.selectedNodeIds));

    /* ---------- ⑧ 导出 / 再导入 ---------- */
    const exp = await c.tool('export_model', { format: 'glb', name: 'e2e场景' });
    const glb = !exp.isError && fs.existsSync(exp.json.path) ? fs.readFileSync(exp.json.path) : Buffer.alloc(0);
    check(!exp.isError && glb.length === exp.json.bytes && glb.slice(0, 4).toString('latin1') === 'glTF' && glb.length > 200000,
      '⑧ 导出 GLB 写到磁盘（魔数 glTF、大小一致）', exp.isError ? exp.text : path.basename(exp.json.path) + ' · ' + Math.round(glb.length / 1024) + ' KB');
    const leak = await c.tool('app_status');
    check(!leak.isError, '⑧a 大文件导出后连接仍然可用（分片传输，不依赖单条大消息）');
    const exp2 = await c.tool('export_model', { format: 'glb', name: 'e2e场景' });
    check(!exp2.isError && exp2.json.path !== exp.json.path, '⑧b 同名再导出不覆盖（自动加序号）', exp2.json && path.basename(exp2.json.path));
    const objOut = await c.tool('export_model', { format: 'obj', path: OUT });
    const objTxt = !objOut.isError ? fs.readFileSync(objOut.json.path, 'utf8') : '';
    check(!objOut.isError && /^v /m.test(objTxt) && /^f /m.test(objTxt), '⑧c 导出 OBJ 到指定目录（含顶点与面）');
    const relPath = await c.tool('export_model', { format: 'glb', path: 'relative/x.glb' });
    check(relPath.isError && /绝对路径/.test(relPath.text), '⑧d 相对路径被拒绝');
    const before = await c.tool('scene_get');
    const imp = await c.tool('import_model', { path: objOut.json.path });
    const after = await c.tool('scene_get');
    check(!imp.isError && imp.json.imported.length >= 1 && after.json.nodes.length > before.json.nodes.length,
      '⑧e 把刚导出的 OBJ 再导入：场景多出对象', imp.isError ? imp.text : imp.json.imported.length + ' 个');
    const impBad = await c.tool('import_model', { path: path.join(OUT, 'nope.glb') });
    const impExt = await c.tool('import_model', { path: __filename });
    check(impBad.isError && /找不到文件/.test(impBad.text) && impExt.isError && /只支持/.test(impExt.text), '⑧f 不存在的文件 / 不支持的扩展名被拒绝');
  } catch (e) {
    check(false, '测试中途异常', (e && e.stack) || String(e));
    console.log(c.stderr().slice(-1500));
  } finally {
    c.close();
    if (browser) await browser.close();
  }
  console.log('\n' + (fails ? '❌ ' + fails + ' 条失败' : '✅ 全部通过') + ' · ' + pass + ' 项通过 · 产物 ' + OUT);
  process.exit(fails ? 1 : 0);
})();

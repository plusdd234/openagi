#!/usr/bin/env node
'use strict';
/* Open AGI · 建模 / 捏脸 MCP 服务
 *
 * 让支持 MCP 的 AI 助手（Claude 桌面端等）直接操作正在运行的 The seed 桌面应用：
 * 加基础体、摆位置、跑网格算子、捏脸、换表情、截图、导出。不需要任何模型 API Key。
 *
 * 原理：桌面应用启动时会在 127.0.0.1:9223 开一个调试端口（electron/main.js 的
 * OPENAGI_TRIPO_CDP_PORT）。本服务连上主窗口页面，把 page-agent.js 注入进去，
 * 之后每个工具调用都转成一次页面内的函数调用。应用源码一行不改。
 *
 * 启动：node plugins/mcp/server.js            （由 MCP 客户端通过 stdio 拉起）
 * 自检：node plugins/mcp/server.js --check    （只测能不能连上应用，然后退出）
 *
 * 环境变量：
 *   OPENAGI_CDP_PORT         调试端口，默认 9223（与应用的 OPENAGI_TRIPO_CDP_PORT 保持一致）
 *   OPENAGI_MCP_EXPORT_DIR   export_model 的默认输出目录，默认 <仓库>/out/mcp-exports
 *   OPENAGI_MCP_ALLOW_EVAL   设为 1 才开放 run_js（在应用页面里执行任意脚本，默认关闭）
 *
 * 零依赖：只用 Node 自带模块，Node 18 及以上都能跑（Node 22+ 用内置 WebSocket，
 * 更老的版本用本文件里的极简实现）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = '0.1.2';
const HOST = '127.0.0.1';                       /* 只连本机回环，不接受别的地址 */
const PORT = Number(process.env.OPENAGI_CDP_PORT || 9223);
const ROOT = path.resolve(__dirname, '..', '..');
const EXPORT_DIR = process.env.OPENAGI_MCP_EXPORT_DIR || path.join(ROOT, 'out', 'mcp-exports');
const ALLOW_EVAL = process.env.OPENAGI_MCP_ALLOW_EVAL === '1';
const AGENT_SRC = fs.readFileSync(path.join(__dirname, 'page-agent.js'), 'utf8');
const AGENT_VERSION = (AGENT_SRC.match(/var VERSION = '([^']+)'/) || [])[1] || '';
const IMPORT_EXTS = ['.glb', '.gltf', '.obj', '.fbx'];
const IMPORT_MAX = 64 * 1024 * 1024;
/* 单条调试消息的上限：不同 Node 版本的 WebSocket 对大消息的容忍度不一样（实测有的
 * 二十多 MB 就断开），所以大块数据一律切成 1 MB 的片来回传。 */
const CHUNK = 1024 * 1024;

function log() { process.stderr.write('[openagi-mcp] ' + Array.prototype.join.call(arguments, ' ') + '\n'); }

class UserError extends Error {}

/* ---------------- 调试端口客户端 ---------------- */
/* 极简 WebSocket 客户端（RFC 6455）：只给没有内置 WebSocket 的老 Node（18 / 20）兜底。
 * 只做调试端口用得到的部分：文本帧收发、分片重组、ping/pong、关闭。接口对齐浏览器 WebSocket。 */
class MiniWS {
  constructor(url) {
    this.readyState = 0;
    this.onopen = this.onmessage = this.onerror = this.onclose = null;
    this._chunks = []; this._size = 0; this._parts = []; this._sock = null;
    const u = new URL(url);
    const key = require('crypto').randomBytes(16).toString('base64');
    const req = require('http').request({
      host: u.hostname, port: u.port, path: u.pathname + u.search,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key }
    });
    req.on('upgrade', (res, sock, head) => {
      this._sock = sock;
      this.readyState = 1;
      sock.on('data', (d) => this._feed(d));
      sock.on('close', () => this._closed());
      sock.on('error', () => this._closed());
      if (this.onopen) this.onopen();
      if (head && head.length) this._feed(head);
    });
    req.on('response', () => { if (this.onerror) this.onerror(new Error('服务器拒绝升级为 WebSocket')); });
    req.on('error', (e) => { if (this.onerror) this.onerror(e); });
    req.end();
  }
  _closed() { if (this.readyState === 3) return; this.readyState = 3; if (this.onclose) this.onclose(); }
  _feed(d) {
    this._chunks.push(d); this._size += d.length;
    for (;;) {
      if (this._size < 2) return;
      /* 帧头最多 10 字节（服务器发来的帧不带掩码），不够就先只拼头部 */
      let buf = this._chunks.length === 1 ? this._chunks[0] : (this._chunks = [Buffer.concat(this._chunks)])[0];
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + len) return;
      const fin = !!(buf[0] & 0x80), op = buf[0] & 0x0f;
      const payload = buf.subarray(off, off + len);
      const rest = buf.subarray(off + len);
      this._chunks = rest.length ? [rest] : []; this._size = rest.length;
      if (op === 0x8) { this.close(); return; }
      if (op === 0x9) { this._frame(0xA, payload); continue; }
      if (op === 0xA) continue;
      this._parts.push(payload);
      if (fin) {
        const text = (this._parts.length === 1 ? this._parts[0] : Buffer.concat(this._parts)).toString('utf8');
        this._parts = [];
        if (this.onmessage) this.onmessage({ data: text });
      }
    }
  }
  _frame(op, payload) {
    if (!this._sock || this.readyState !== 1) return;
    const n = payload.length;
    const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    head[0] = 0x80 | op;
    if (n < 126) head[1] = 0x80 | n;
    else if (n < 65536) { head[1] = 0x80 | 126; head.writeUInt16BE(n, 2); }
    else { head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(n), 2); }
    /* 客户端发出的帧必须带掩码 */
    const mask = require('crypto').randomBytes(4);
    const body = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) body[i] = payload[i] ^ mask[i & 3];
    this._sock.write(Buffer.concat([head, mask, body]));
  }
  send(text) { this._frame(0x1, Buffer.from(String(text), 'utf8')); }
  close() { try { this._frame(0x8, Buffer.alloc(0)); } catch (e) {} if (this._sock) this._sock.destroy(); this._closed(); }
}

function getWebSocket() {
  if (process.env.OPENAGI_MCP_FORCE_MINIWS !== '1' && typeof globalThis.WebSocket === 'function') return globalThis.WebSocket;
  return MiniWS;
}

class Cdp {
  constructor() { this.ws = null; this.seq = 0; this.pending = new Map(); this.target = null; }

  async findTarget() {
    let list;
    try {
      const r = await fetch('http://' + HOST + ':' + PORT + '/json/list', { signal: AbortSignal.timeout(4000) });
      list = await r.json();
    } catch (e) {
      throw new UserError(
        '连不上 The seed 桌面应用（' + HOST + ':' + PORT + '）。请先在项目目录运行 npm start 把应用打开；' +
        '如果应用已经开着，确认没有把 OPENAGI_TRIPO_CDP_PORT 设成 0 或别的端口。');
    }
    const pages = (list || []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && !/^devtools:/.test(t.url || ''));
    const main = pages.find((t) => /index\.html/.test(t.url || '') && /^(app|file):/.test(t.url || '')) ||
      pages.find((t) => (t.title || '') === 'The seed');
    if (!main) {
      throw new UserError('调试端口通了，但没找到 The seed 的主窗口页面（看到的页面：' +
        (pages.map((t) => t.url).join(', ') || '无') + '）。');
    }
    return main;
  }

  async connect() {
    if (this.ws && this.ws.readyState === 1) return;
    const WS = getWebSocket();
    this.target = await this.findTarget();
    /* 调试地址由应用自己给出，这里只确认它仍指向本机 */
    const u = new URL(this.target.webSocketDebuggerUrl);
    if (u.hostname !== HOST && u.hostname !== 'localhost') throw new UserError('调试地址不在本机，拒绝连接：' + u.hostname);
    const ws = new WS(this.target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new UserError('连接应用页面超时')), 6000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new UserError('连接应用页面失败')); };
    });
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch (e) { return; }
      const p = msg.id != null ? this.pending.get(msg.id) : null;
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP 错误'));
      else p.resolve(msg.result);
    };
    ws.onclose = () => {
      this.ws = null;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new UserError('与应用的连接断开了（应用可能被关闭或刷新）')); }
      this.pending.clear();
    };
    this.ws = ws;
    log('已连接', this.target.url);
  }

  async send(method, params, timeoutMs) {
    await this.connect();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new UserError('应用没有在 ' + Math.round((timeoutMs || 60000) / 1000) + ' 秒内响应（' + method + '）'));
      }, timeoutMs || 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  async evaluate(expression, timeoutMs) {
    const r = await this.send('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true }, timeoutMs);
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception || {};
      throw new Error('页面脚本出错：' + (ex.description || ex.value || r.exceptionDetails.text || '未知错误'));
    }
    return r.result ? r.result.value : undefined;
  }

  /* 调页面助手；没注入或版本不对就先注入再调 */
  async call(name, args, timeoutMs) {
    const expr = '(async () => {' +
      'if (!(window.__openagiMcp && window.__openagiMcp.version === ' + JSON.stringify(AGENT_VERSION) + ')) return "__INJECT__";' +
      'return await window.__openagiMcp.call(' + JSON.stringify(name) + ', ' + JSON.stringify(args || {}) + ');' +
      '})()';
    let raw = await this.evaluate(expr, timeoutMs);
    if (raw === '__INJECT__') {
      await this.evaluate(AGENT_SRC + '\n;true', 15000);
      raw = await this.evaluate(expr, timeoutMs);
    }
    if (typeof raw !== 'string') throw new Error('页面助手没有返回结果');
    const out = JSON.parse(raw);
    if (!out.ok) throw new UserError(out.error);
    return out.result;
  }

  /* 大块数据分片送进页面（导入模型用），返回页面里的变量名 */
  async upload(base64) {
    const key = '__openagiMcpBuf';
    await this.evaluate('window.' + key + ' = []; true', 10000);
    for (let i = 0; i < base64.length; i += CHUNK) {
      await this.evaluate('window.' + key + '.push(' + JSON.stringify(base64.slice(i, i + CHUNK)) + '); true', 30000);
    }
    return key;
  }
}

const cdp = new Cdp();

/* ---------------- 工具表 ---------------- */
const vec3 = (d) => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: d });
const nodeRef = { type: 'string', description: '对象 id（如 obj-2）或唯一的对象名；省略 = 当前激活对象' };
const obj = (properties, required) => ({ type: 'object', properties: properties || {}, required: required || [], additionalProperties: false });

const TOOLS = [
  {
    name: 'app_status',
    description: '检查是否连上 The seed 桌面应用、建模 App 是否打开，以及当前场景概况。open:true 时会顺手打开建模 App。排查连接问题时先调它。',
    inputSchema: obj({ open: { type: 'boolean', description: '建模 App 没开时是否打开它' } })
  },
  {
    name: 'scene_get',
    description: '读取当前建模场景：所有对象的 id / 名称 / 类型 / 位置(米) / 旋转(度) / 缩放 / 顶点面数，以及激活对象、选择集、可撤销步数。改动前后都可以调它核对。',
    inputSchema: obj()
  },
  {
    name: 'scene_new',
    description: '新建文档（一个 1 米立方体）。会丢弃当前未保存的场景和撤销历史，只在用户明确要重新开始时使用。',
    inputSchema: obj()
  },
  {
    name: 'scene_add_primitive',
    description: '往场景里加一个基础体，可同时指定尺寸、名称和摆放。size 含义：box[宽,高,深] · sphere[半径X,Y,Z] · cylinder[上半径,高,下半径] · cone[底半径,高,-] · torus[主半径,管半径,-] · plane[宽,高,-]，单位米。',
    inputSchema: obj({
      shape: { type: 'string', enum: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane'] },
      size: vec3('三个尺寸参数（米），省略用默认值'),
      segments: { type: 'integer', minimum: 6, maximum: 64, description: '圆周分段数（曲面体有效）' },
      name: { type: 'string' },
      position: vec3('位置 [x,y,z] 米，Y 轴朝上'),
      rotationDeg: vec3('欧拉角 [x,y,z] 度，XYZ 顺序'),
      scale: { description: '缩放：一个数（等比）或 [x,y,z]', oneOf: [{ type: 'number' }, vec3('')] }
    }, ['shape'])
  },
  {
    name: 'scene_transform',
    description: '设置对象的绝对位置 / 旋转 / 缩放（只改给出的项）。记一条撤销历史。',
    inputSchema: obj({
      nodeId: nodeRef,
      position: vec3('位置 [x,y,z] 米'),
      rotationDeg: vec3('欧拉角 [x,y,z] 度，XYZ 顺序'),
      scale: { description: '缩放：一个数（等比）或 [x,y,z]', oneOf: [{ type: 'number' }, vec3('')] }
    })
  },
  { name: 'scene_select', description: '选中一个或多个对象（最后一个成为激活对象）。', inputSchema: obj({ nodeIds: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['nodeIds']) },
  { name: 'scene_rename', description: '给对象改名。', inputSchema: obj({ nodeId: nodeRef, name: { type: 'string' } }, ['name']) },
  { name: 'scene_duplicate', description: '复制一个对象，返回新对象。', inputSchema: obj({ nodeId: nodeRef }) },
  { name: 'scene_delete', description: '删除一个对象（必须明确给 nodeId）。可用 history 撤销。', inputSchema: obj({ nodeId: nodeRef }, ['nodeId']) },
  {
    name: 'history',
    description: '撤销或重做最近的建模操作。',
    inputSchema: obj({ action: { type: 'string', enum: ['undo', 'redo'] }, steps: { type: 'integer', minimum: 1, maximum: 50 } }, ['action'])
  },
  {
    name: 'mesh_select',
    description: '在某个网格对象上选面或顶点，供 mesh_run 的算子使用。mode: face / vertex（按下标选，或 all:true 全选）/ object（退出组件选择回到对象模式）。',
    inputSchema: obj({
      nodeId: nodeRef,
      mode: { type: 'string', enum: ['object', 'face', 'vertex'] },
      indices: { type: 'array', items: { type: 'integer', minimum: 0 }, description: '面或顶点的下标（从 0 起）' },
      all: { type: 'boolean' }
    }, ['mode'])
  },
  { name: 'mesh_commands', description: '列出可用的网格算子（挤出、内插、倒角、细分、平滑、三角转四边…）以及在当前选择下能否执行。', inputSchema: obj() },
  {
    name: 'mesh_run',
    description: '对当前选择执行一个网格算子（id 来自 mesh_commands，如 mesh.extrude / mesh.inset / mesh.bevel / mesh.subdivideOnce）。交互式算子会用 params 里的数值直接提交；返回值里的 paramsAvailable 说明该算子有哪些参数。记一条撤销历史。',
    inputSchema: obj({
      command: { type: 'string' },
      params: { type: 'object', description: '算子参数，例如挤出 {"dist":0.2}；不确定时先不传，看返回的 paramsAvailable', additionalProperties: true }
    }, ['command'])
  },
  { name: 'spec_help', description: '返回参数化建模规格（spec JSON）的写法说明和可用形状。写 build_from_spec 的规格前先看它。', inputSchema: obj() },
  {
    name: 'build_from_spec',
    description: '按参数化规格建模并加入当前场景：{"name","height","parts":[{"id","shape","size","pos","rot","mirror","repeat","color"}]}。适合用基础体、旋转体(lathe)、放样(loft)、管(tube)拼出人形、道具、装置。同一份规格永远得到同一个模型。模型默认落在原点，用 position 整体挪开。',
    inputSchema: obj({
      spec: { type: 'object', description: '规格对象，写法见 spec_help', additionalProperties: true },
      position: vec3('整体摆放位置 [x,y,z] 米；省略则落在原点（可能与已有对象重叠）')
    }, ['spec'])
  },
  {
    name: 'import_model',
    description: '把本机的一个模型文件（.glb / .gltf / .obj / .fbx，≤64MB）导入当前场景，用于「改模」。path 必须是绝对路径。',
    inputSchema: obj({ path: { type: 'string', description: '模型文件的绝对路径' } }, ['path'])
  },
  {
    name: 'face_add_head',
    description: '往场景里加一个可捏脸的头模（流明参考脸，112 个表情形态键 + 20 个脸型参数）。参考脸为 CC BY-NC 4.0，仅限非商用。',
    inputSchema: obj({ name: { type: 'string' } })
  },
  {
    name: 'face_get',
    description: '读取头模当前的脸型参数、表情权重、外观设置，并附可用项目录（20 个脸型参数的 key/中文名/分组、脸型预设、表情预设）。morphNames:true 时列出全部 112 个形态键名。',
    inputSchema: obj({ nodeId: nodeRef, catalog: { type: 'boolean', description: '是否附目录，默认 true' }, morphNames: { type: 'boolean' } })
  },
  {
    name: 'face_set_shape',
    description: '捏脸：改脸型参数。values 是 {参数key: 0–100}，50 = 不改（如 {"width":62,"eyeWidth":70,"chin":40}）；preset 先整套套用一个预设（原始 / Q版 / 幼态 / 少女 / 御姐 / 少年 / 冷峻 / 妖异），再叠加 values。key 列表见 face_get。',
    inputSchema: obj({
      nodeId: nodeRef,
      preset: { type: 'string' },
      values: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 100 } }
    })
  },
  {
    name: 'face_set_expression',
    description: '改表情：expression 整套替换为一个预设（neutral / smile / angry / sad / surprise / aa）；weights 逐个设置形态键权重 {键名: 0–100}（0 = 移除），与现有的叠加；clear:true 先清空全部权重。执行顺序：clear → expression → weights。',
    inputSchema: obj({
      nodeId: nodeRef,
      expression: { type: 'string', enum: ['neutral', 'smile', 'angry', 'sad', 'surprise', 'aa'] },
      weights: { type: 'object', additionalProperties: { type: 'number', minimum: 0, maximum: 100 } },
      clear: { type: 'boolean' }
    })
  },
  {
    name: 'face_set_look',
    description: '改头模外观与行为：肤色、瞳色（#rrggbb）、眉毛粗细(0–100)、自动眨眼、视线跟随及幅度(0–150)、左右对称；reset:true 把肤色/瞳色/眉毛恢复默认。',
    inputSchema: obj({
      nodeId: nodeRef,
      skinColor: { type: 'string' }, irisColor: { type: 'string' },
      browThick: { type: 'number', minimum: 0, maximum: 100 },
      blink: { type: 'boolean' }, gaze: { type: 'boolean' },
      gazeAmt: { type: 'number', minimum: 0, maximum: 150 },
      mirror: { type: 'boolean' }, reset: { type: 'boolean' }
    })
  },
  {
    name: 'view_screenshot',
    description: '截取建模视口的画面并返回图片，用来亲眼确认改动效果。给 nodeId 会先选中该对象；给 view 会把相机对准激活对象并拉近（front / back / left / right / top / bottom / iso），不给则保持当前视角。默认隐藏手柄和操控点，只拍模型本身。',
    inputSchema: obj({
      nodeId: nodeRef,
      view: { type: 'string', enum: ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'] },
      zoom: { type: 'number', minimum: 0.5, maximum: 4, description: '配合 view 使用的拉近倍数，默认 1.8' },
      clean: { type: 'boolean', description: '截图时暂时隐藏手柄与捏脸操控点，默认 true；截完自动恢复' }
    })
  },
  {
    name: 'export_model',
    description: '把当前场景导出成文件写到本机磁盘，返回文件路径。format: glb（默认，单文件带贴图与形态键）/ gltf / obj / stl / objz（OBJ+MTL+贴图压缩包）/ fbxz（FBX+贴图压缩包）。path 可以是目标文件或目录的绝对路径；省略则写到默认导出目录。',
    inputSchema: obj({
      format: { type: 'string', enum: ['glb', 'gltf', 'obj', 'stl', 'objz', 'fbxz'] },
      name: { type: 'string', description: '文件名（不含扩展名）' },
      path: { type: 'string', description: '绝对路径：文件或目录' },
      overwrite: { type: 'boolean', description: '目标已存在时是否覆盖，默认否（自动加序号）' }
    })
  }
];
if (ALLOW_EVAL) {
  TOOLS.push({
    name: 'run_js',
    description: '在应用页面里执行一段 JavaScript（async 函数体，用 return 返回可序列化的值）。仅在其它工具覆盖不到时使用。',
    inputSchema: obj({ code: { type: 'string' } }, ['code'])
  });
}

/* ---------------- 需要服务端参与的工具 ---------------- */
function uniquePath(file, overwrite) {
  if (overwrite || !fs.existsSync(file)) return file;
  const ext = path.extname(file), base = file.slice(0, file.length - ext.length);
  for (let i = 1; i < 1000; i++) { const f = base + '-' + i + ext; if (!fs.existsSync(f)) return f; }
  throw new UserError('目标目录里同名文件太多了');
}

const SERVER_SIDE = {
  async view_screenshot(args) {
    const prep = await cdp.call('view_prepare', args, 30000);
    const r = prep.rect;
    let shot;
    try {
      shot = await cdp.send('Page.captureScreenshot', {
        format: 'jpeg', quality: 85, captureBeyondViewport: false,
        clip: { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.width, height: r.height, scale: 1 }
      }, 30000);
    } finally {
      /* 无论截图成没成，都把选择和操控点恢复回去 */
      await cdp.call('view_restore', {}, 15000).catch(() => {});
    }
    return {
      content: [
        { type: 'image', data: shot.data, mimeType: 'image/jpeg' },
        { type: 'text', text: JSON.stringify({ view: prep.view, width: Math.round(r.width), height: Math.round(r.height) }) }
      ]
    };
  },

  async export_model(args) {
    /* 路径问题先于导出报出来，别让用户白等一次烘焙 */
    if (args.path && !path.isAbsolute(args.path)) throw new UserError('path 必须是绝对路径');
    const res = await cdp.call('export_model', { format: args.format, name: args.name }, 240000);
    let target;
    const fileName = res.baseName + '.' + res.ext;
    if (args.path) {
      if (!path.isAbsolute(args.path)) throw new UserError('path 必须是绝对路径');
      const isDir = (fs.existsSync(args.path) && fs.statSync(args.path).isDirectory()) || !path.extname(args.path);
      target = isDir ? path.join(args.path, fileName) : args.path;
      if (!isDir && path.extname(target).toLowerCase() !== '.' + res.ext) {
        throw new UserError('文件扩展名应为 .' + res.ext + '（' + res.format + ' 格式）');
      }
    } else {
      target = path.join(EXPORT_DIR, fileName);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    target = uniquePath(target, !!args.overwrite);
    /* 按片取回。CHUNK 是 4 的倍数，所以每片 base64 都能独立解码 */
    const parts = [];
    try {
      for (let off = 0; off < res.base64Length; off += CHUNK) {
        const c = await cdp.call('export_chunk', { offset: off, length: CHUNK }, 60000);
        parts.push(Buffer.from(c.data, 'base64'));
      }
    } finally {
      await cdp.call('export_done', {}, 15000).catch(() => {});
    }
    const data = Buffer.concat(parts);
    if (data.length !== res.bytes) throw new Error('导出数据不完整：应为 ' + res.bytes + ' 字节，实际取回 ' + data.length);
    fs.writeFileSync(target, data);
    return { path: target, bytes: data.length, format: res.format, files: res.files || undefined };
  },

  async import_model(args) {
    const p = String(args.path || '');
    if (!path.isAbsolute(p)) throw new UserError('path 必须是绝对路径');
    const ext = path.extname(p).toLowerCase();
    if (IMPORT_EXTS.indexOf(ext) < 0) throw new UserError('只支持 ' + IMPORT_EXTS.join(' / ') + ' 文件');
    let stat;
    try { stat = fs.statSync(p); } catch (e) { throw new UserError('找不到文件：' + p); }
    if (!stat.isFile()) throw new UserError('不是文件：' + p);
    if (stat.size > IMPORT_MAX) throw new UserError('文件太大（' + Math.round(stat.size / 1048576) + ' MB），上限 64 MB');
    const key = await cdp.upload(fs.readFileSync(p).toString('base64'));
    /* 页面里把分片拼回去再导入，用完即清 */
    const raw = await cdp.evaluate('(async () => { const b = window.' + key + '.join(""); window.' + key + ' = null;' +
      ' return await window.__openagiMcp.call("import_model", { base64: b, fileName: ' + JSON.stringify(path.basename(p)) + ' }); })()', 240000);
    const out = JSON.parse(raw);
    if (!out.ok) throw new UserError(out.error);
    return out.result;
  },

  async run_js(args) {
    if (!ALLOW_EVAL) throw new UserError('run_js 未开启');
    const v = await cdp.evaluate('(async () => { ' + String(args.code || '') + '\n })()', 120000);
    return { value: v === undefined ? null : v };
  }
};

async function callTool(name, args) {
  if (!TOOLS.some((t) => t.name === name)) throw new UserError('没有这个工具：' + name);
  /* import_model 的页面侧实现需要先注入助手 */
  if (name === 'import_model') await cdp.call('app_status', {}, 15000);
  const result = SERVER_SIDE[name]
    ? await SERVER_SIDE[name](args || {})
    : await cdp.call(name, args || {}, name === 'build_from_spec' || name === 'face_add_head' ? 240000 : 90000);
  if (result && Array.isArray(result.content)) return result;
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

/* ---------------- MCP（stdio，JSON-RPC 2.0，一行一条） ---------------- */
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => { if (id !== undefined) send({ jsonrpc: '2.0', id, result }); };
  const error = (code, message) => { if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code, message } }); };
  try {
    switch (method) {
      case 'initialize': {
        const want = params && params.protocolVersion;
        reply({
          protocolVersion: PROTOCOLS.indexOf(want) >= 0 ? want : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'openagi-modeldesk', title: 'Open AGI 建模 / 捏脸', version: VERSION },
          instructions: '操作正在运行的 The seed 桌面应用的建模 App。先调 app_status 确认已连接；改动前后用 scene_get / face_get 核对数值，用 view_screenshot 看效果。所有改动都进应用自己的撤销历史。'
        });
        return;
      }
      case 'ping': reply({}); return;
      case 'tools/list': reply({ tools: TOOLS }); return;
      case 'resources/list': reply({ resources: [] }); return;
      case 'prompts/list': reply({ prompts: [] }); return;
      case 'tools/call': {
        const name = params && params.name;
        try {
          reply(await callTool(name, (params && params.arguments) || {}));
        } catch (e) {
          if (!(e instanceof UserError)) log('工具出错', name, (e && e.stack) || e);
          reply({ content: [{ type: 'text', text: String((e && e.message) || e) }], isError: true });
        }
        return;
      }
      default:
        if (id === undefined) return;                 /* 通知（initialized / cancelled…）不用回 */
        error(-32601, 'Method not found: ' + method);
    }
  } catch (e) {
    error(-32603, String((e && e.message) || e));
  }
}

async function check() {
  try {
    const s = await cdp.call('app_status', {}, 15000);
    console.log('已连上 The seed：' + JSON.stringify(s));
    process.exit(0);
  } catch (e) {
    console.error('未连上：' + ((e && e.message) || e));
    process.exit(1);
  }
}

function main() {
  if (process.argv.indexOf('--check') >= 0) { check(); return; }
  log('v' + VERSION + ' 启动，调试端口 ' + HOST + ':' + PORT + (ALLOW_EVAL ? '，run_js 已开启' : ''));
  let buf = '';
  /* 串行处理：建模操作有先后依赖，不能让两条调用在页面里交叠 */
  let chain = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      chain = chain.then(() => handle(msg)).catch((e) => log('处理失败', e && e.message));
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

main();

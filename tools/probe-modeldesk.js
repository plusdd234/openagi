/* 探针：建模 App 真跑到哪一步（不改代码，只读+模拟操作）
 * 用法：node tools/probe-modeldesk.js
 *
 * 为什么要它：里程碑表是按「交付物」写的，但完成度必须看**实际能点出什么**。
 * 这里把窗口打开、数一遍可点控件与占位控件、逐项点过去，并把 state 打出来。
 * 输出重定向到文件再读（| tail 会吞退出码）。
 */
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const { createRun } = require('./probe-run');

const RUN = createRun('probe-modeldesk');

let fails = 0;
const check = (ok, name, extra) => {
  console.log((ok ? ' ✅ ' : ' ❌ ') + name + (extra ? ' · ' + extra : ''));
  if (!ok) fails++;
};
const info = (name, extra) => console.log(' ·· ' + name + (extra ? ' · ' + extra : ''));

/* ---- 分组运行：node tools/probe-modeldesk.js --group=bone ----
 * 全文 67 段 / 457 项断言，全量约 70 秒。改一行只想验相关部分时，用 --group 只跑那几段：
 * 跳过的段落是**整段包在 if 里**、连代码都不执行，省的是真实等待与绘图，不是把断言藏起来。
 * 每组要把「这一组的全部前置段」列全 —— 少列一段会 ReferenceError，这是刻意的：
 * 宁可直接报错，也不要静默跑一半还显示全绿。收尾区（汇总 / close / exit）永远在 if 外。
 * 段号带 #n 的表示同一编号在文件里出现了第 n 次（如 11.9 有内容浏览器与共享贴图两段）。 */
const GROUPS = {
  all: null,
  bone: ['1', '12.5', '12.6', '12.6b'],
  uv: ['1', '11.5#2', '11.6#2', '11.9#2', '11.9c', '11.23b', '11.23c'],
  view: ['1', '2', '2.5', '2.6', '4', '4b', '5', '6', '7', '7.2', '7.2b', '7.2c', '7.3', '7.3b', '7.4', '7.5'],
  /* 内容浏览器：库列表 / 置于 / 打开 + 关卡改名（11.9d 依赖 11.9 造的那份资产 mock） */
  dock: ['1', '11.9', '11.9d', '11.9e', '11.9f'],
};
const ARGV = process.argv.slice(2);
const GARG = ((ARGV.find(function (a) { return a.indexOf('--group=') === 0; }) || '').split('=')[1] || 'all').trim();
if (!Object.prototype.hasOwnProperty.call(GROUPS, GARG)) {
  console.error('未知分组 “' + GARG + '”，可用：' + Object.keys(GROUPS).join(' / '));
  process.exit(2);
}
const WANT = GROUPS[GARG];
const want = (id) => !WANT || WANT.indexOf(id) >= 0;
if (WANT) console.log('· 分组运行 --group=' + GARG + '（' + WANT.length + ' 段，其余段不执行）');

/* 跨段共享的中间量：在 A 段产生、B 段消费。整段包 if 之后必须提到外层，
 * 否则「包在块里」就成了「出了块就没了」。分组跑时未列的段不会给它们赋值 —— 见上面的硬失败约定。 */
let opened, st0, stateShape, tone, verts, inv, grid, quad, cube, VIEWS, moved, keys, pick, sel2, isl1, del, renamed, m1, m2, rt, dockAsset, dockOpen, placed, roundTrip, reopened, ext, uvOpen, du, restored, redCount, wire, slots, b64, iso, o, rig, rigUi;


(async () => {
  const root = path.join(__dirname, '..');
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  /* 带上调用栈前几帧：只报 message 时，「读 undefined 的 elements」这类错
   * 根本定位不到是哪一行触发的。 */
  page.on('pageerror', e => errors.push(String(e && e.message) +
    ' @ ' + String((e && e.stack) || '').split('\n').slice(1, 4).join(' / ')));
  await page.goto(pathToFileURL(path.join(root, 'index.html')).href + '?nostore=1', { waitUntil: 'load' });
  await page.waitForTimeout(1000);

  if (want('1')) { /* 1. 从桌面入口打开（走真实路径：翻页 + 骨架 + 模块 open） */
  opened = await page.evaluate(() => {
    if (typeof window.openDeskApp !== 'function') return 'no openDeskApp';
    window.openDeskApp('modeldesk');
    return 'ok';
  });
  check(opened === 'ok', '桌面入口 openDeskApp("modeldesk") 可调用', opened);
  await page.waitForTimeout(2600);

  st0 = await page.evaluate(() => window.modelDesk && window.modelDesk.getState());
  check(!!(st0 && st0.hasDoc), '打开后有文档', st0 ? JSON.stringify({ v: st0.vertices, f: st0.faces, e: st0.edges }) : 'null');

  /* 架构守卫（P0）：st 按所有者分区，st 上的同名访问器与分区是同一字段；
   * 材质槽贴图的读写 / 解码状态收在 MDMaterialStore，不再各模块各写一份。 */
  stateShape = await page.evaluate(() => {
    const API = window.modelDesk;
    const g = API.__debug();
    const sg = g.stateGroups || {};
    const before = sg.edit ? sg.edit.snap : null;
    if (sg.edit) sg.edit.snap = !before;          /* 写分区 */
    const aliasWrite = (API.__debug().stateGroups || {}).edit;
    const wroteThrough = aliasWrite ? aliasWrite.snap : null;   /* 立刻取值：还原后引用也会跟着变 */
    if (sg.edit) sg.edit.snap = before;           /* 还原 */
    return {
      hasGroups: !!(sg.view && sg.edit && sg.panel),
      docSame: !!sg.view && sg.view.doc === g.doc,
      meshSame: !!sg.view && sg.view.mesh === g.mesh,
      aliasWrite: wroteThrough,
      expectWrite: !before,
      store: !!(g.store && typeof g.store.applySlotTexture === 'function' &&
        typeof g.store.baseLoading === 'function' && typeof g.store.sharedTexture === 'function'),
      modStore: !!(window.MDMaterialStore && typeof window.MDMaterialStore.create === 'function')
    };
  });
  check(stateShape.hasGroups && stateShape.docSame && stateShape.meshSame,
    'st 已按 view / edit / panel 分区，且与 st 一级字段是同一引用',
    JSON.stringify(stateShape));
  check(stateShape.aliasWrite === stateShape.expectWrite,
    '写分区字段等于写 st 一级字段（迁移期访问器不复制值）', '');
  check(stateShape.store && stateShape.modStore,
    '材质槽贴图读写收口到 MDMaterialStore（sharedTexture / applySlotTexture / baseLoading）', '');

  /* Tripo 拉回贴图直接落到「纹理图层」：图层系统必须对外暴露 addLayer（入资产库 → 写层 → 重合成 → 视口更新） */
  const texApi = await page.evaluate(() => {
    const m = window.modelDesk.__debug().mix;
    return { addLayer: typeof (m && m.addLayer), slots: m && m.listSlots ? m.listSlots().length : -1 };
  });
  check(texApi.addLayer === 'function' && texApi.slots > 0,
    '材质图层系统暴露 addLayer（Tripo 贴图可自动叠到纹理图层并更新视口）', JSON.stringify(texApi));

  /* Tripo 拉回贴图后按当前对象自动生成 UV 覆盖遮罩：遮罩画布必须有白色采样区、
   * 能编码成 PNG；图层归一化也必须原样保留 mask（落盘 / 重开可还原）。 */
  const uvMask = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    if (typeof d.uvMask !== 'function' || !d.mesh) return { err: '没有 uvMask / 网格' };
    let hasUv = false;
    try { hasUv = !!(window.SeedModel && window.SeedModel.Mesh && window.SeedModel.Mesh.hasUV(d.mesh)); } catch (e) { hasUv = false; }
    const cv = d.uvMask(d.mesh, -1, 256);
    if (!hasUv) return { hasUv: false, noMask: !cv };
    if (!cv) return { hasUv: true, err: '有 UV 却生成不了遮罩' };
    const px = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let solid = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 0) solid++;
    /* 相邻面共享的 UV 边必须整条不透明：逐面填充时共享边覆盖率各半，
     * destination-in 裁贴图后会透出白底，视口里就是「纹理上的白色线框」。 */
    let seamN = 0, seamBad = 0, seamMin = 255;
    const m = d.mesh;
    if (m && m.uvs && m.faceOffsets) {
      const rk = (u, v) => Math.round(u * 1e5) + ',' + Math.round(v * 1e5);
      const edges = Object.create(null);
      const off2 = m.faceOffsets;
      for (let f = 0; f + 1 < off2.length; f++) {
        const s = off2[f], e = off2[f + 1], n = e - s;
        for (let k = 0; k < n; k++) {
          const a = s + k, b = s + ((k + 1) % n);
          const ua = m.uvs[a * 2], va = m.uvs[a * 2 + 1];
          const ub = m.uvs[b * 2], vb = m.uvs[b * 2 + 1];
          const ka = rk(ua, va), kb = rk(ub, vb);
          const kk = ka < kb ? ka + '|' + kb : kb + '|' + ka;
          const rec = edges[kk];
          if (rec) { rec.mid = [(ua + ub) / 2, (va + vb) / 2]; }
          else edges[kk] = { mid: null };
        }
      }
      Object.keys(edges).forEach(kk => {
        const r = edges[kk];
        if (!r.mid) return;
        const u = r.mid[0], v = r.mid[1];
        if (u < 0 || u > 1 || v < 0 || v > 1) return;
        const x = Math.min(cv.width - 1, Math.max(0, Math.round(u * cv.width)));
        const y = Math.min(cv.height - 1, Math.max(0, Math.round((1 - v) * cv.height)));
        const a = px[(y * cv.width + x) * 4 + 3];
        seamN++;
        if (a < 250) seamBad++;
        if (a < seamMin) seamMin = a;
      });
    }
    return {
      hasUv: true, w: cv.width, h: cv.height,
      ratio: solid / (cv.width * cv.height),
      url: cv.toDataURL('image/png').slice(0, 22),
      seamN, seamBad, seamMin
    };
  });
  check(uvMask && (uvMask.hasUv === false
    ? uvMask.noMask === true
    : (uvMask.w === 256 && uvMask.ratio > 0.01 && uvMask.url.indexOf('data:image/png') === 0 &&
       uvMask.seamBad === 0)),
    'Tripo 拉回后按当前对象生成 UV 覆盖遮罩（白色采样区 + PNG，共享边不露缝）', JSON.stringify(uvMask));

  /* 遮罩必须「一次填充整张并集」：逐面 fill 时共享边的覆盖率各半（约 0.75），
   * 用 destination-in 裁贴图后共享边会透出白底，看起来就是纹理上多了白色线框。 */
  const maskSeam = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    if (typeof d.uvMask !== 'function') return { err: '没有 uvMask' };
    const A = [0.2, 0.2], B = [0.8, 0.2], C = [0.8, 0.8], D = [0.2, 0.8];
    /* 四边形沿 A–C 对角线拆成两个三角形：共享边就是 A–C */
    const mesh = { uvs: [].concat(A, B, C, A, C, D), faceOffsets: [0, 3, 6], faceSlots: [0, 0] };
    const cv = d.uvMask(mesh, -1, 512);
    if (!cv) return { err: '合成不出遮罩' };
    const px = cv.getContext('2d').getImageData(0, 0, 512, 512).data;
    const at = (u, v) => {
      const x = Math.min(511, Math.max(0, Math.round(u * 512)));
      const y = Math.min(511, Math.max(0, Math.round((1 - v) * 512)));
      return px[(y * 512 + x) * 4 + 3];
    };
    return { seam: at(0.5, 0.5), tri1: at(0.6, 0.4), tri2: at(0.4, 0.6), outside: at(0.05, 0.05) };
  });
  check(maskSeam.seam === 255 && maskSeam.tri1 === 255 && maskSeam.tri2 === 255 && maskSeam.outside === 0,
    'UV 遮罩共享边不留缝（贴图不会透出白色线框）', JSON.stringify(maskSeam));

  /* Tripo 导出前会把模型「居中 + 缩放到 0–1 高度」，还会顺手摆正朝向（实测绕 Y 转 90°）。
   * 回写只做包围盒归一化时，转过的模型一个三角也对不上，表现就是「生成完了 UV 还是旧的」。
   * 这里造一个 3×2 的网格，把 Tripo 侧整体转 90° + 平移缩放，要求仍然全部对回原网格。 */
  const uvMapRot = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const T = window.THREE;
    if (typeof d.uvAiMapUvs !== 'function' || !T) return { err: '没有 uvAiMapUvs' };
    const nx = 3, nz = 2, W = 3.1, H = 2.2;
    const verts = [];
    for (let iz = 0; iz <= nz; iz++) for (let ix = 0; ix <= nx; ix++) verts.push([ix / nx * W, 0.1 * ix * iz, iz / nz * H]);
    const vid = (ix, iz) => iz * (nx + 1) + ix;
    const faceOffsets = [0], faceIndices = [], meshUv = [];
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const a = vid(ix, iz), b = vid(ix + 1, iz), c = vid(ix + 1, iz + 1), e = vid(ix, iz + 1);
        for (const q of [[a, b, c], [a, c, e]]) {
          for (const v of q) {
            faceIndices.push(v);
            meshUv.push(verts[v][0] / W, verts[v][2] / H);
          }
          faceOffsets.push(faceIndices.length);
        }
      }
    }
    const mesh = {
      positions: new Float32Array(verts.flat()),
      faceOffsets: faceOffsets,
      faceIndices: faceIndices,
      uvs: new Float32Array(meshUv),
      faceSlots: new Array(faceOffsets.length - 1).fill(0)
    };
    const k = 1.7, tx = 0.4, tz = -0.3;
    const pos = [], uv = [], idx = [];
    let t = 0;
    for (let f = 0; f + 1 < faceOffsets.length; f++) {
      for (let c = faceOffsets[f] + 1; c + 1 < faceOffsets[f + 1]; c++, t++) {
        [faceIndices[faceOffsets[f]], faceIndices[c], faceIndices[c + 1]].forEach((vi, j) => {
          const p = verts[vi];
          pos.push(k * p[2] + tx, k * p[1], -k * p[0] + tz);   /* 绕 Y 转 90° + 等比缩放 + 平移 */
          uv.push(p[0] * 3 + 10, p[2] * 5 + 20);           /* 新 UV 取什么值都行，只要和原 UV 不同 */
          idx.push(t * 3 + j);
        });
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    /* 对照组：同一几何不做旋转，确认测试数据本身能被对位（排查用） */
    const pos0 = [];
    for (let i = 0; i < pos.length; i += 3) {
      pos0.push((tz - pos[i + 2]) / k, pos[i + 1] / k, (pos[i] - tx) / k);
    }
    const geo0 = new T.BufferGeometry();
    geo0.setAttribute('position', new T.Float32BufferAttribute(pos0, 3));
    geo0.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    geo0.setIndex(idx);
    const r0 = d.uvAiMapUvs({ geo: geo0, matrix: new T.Matrix4() },
      { positions: mesh.positions, faceOffsets: mesh.faceOffsets, faceIndices: mesh.faceIndices, uvs: new Float32Array(meshUv) });
    const r = d.uvAiMapUvs({ geo: geo, matrix: new T.Matrix4() }, mesh);
    let changed = 0;
    if (r.ok) for (let i = 0; i < mesh.uvs.length; i++) if (Math.abs(r.uvs[i] - mesh.uvs[i]) > 1e-4) changed++;
    return { ok: r.ok, tris: r.tris, rot: r.diag && r.diag.rot, matched: r.diag && r.diag.matched,
      total: r.diag && r.diag.meshTris, changed: changed, why: r.why,
      plain: { ok: r0.ok, tris: r0.tris, matched: r0.diag && r0.diag.matched, why: r0.why } };
  });
  check(uvMapRot.ok === true && uvMapRot.tris === uvMapRot.total && uvMapRot.changed > 0,
    'Tripo 导出转过 90° 时 UV 仍能全部对回原网格（朝向搜索）', JSON.stringify(uvMapRot));

  const maskKeep = await page.evaluate(() => {
    const n = window.MDTexMix.normLayer({ id: 'x', mask: { id: 'm', flipY: true } });
    return !!(n && n.mask && n.mask.id === 'm' && n.mask.flipY === true);
  });
  check(maskKeep, '纹理图层归一化保留 mask（自动遮罩可落盘 / 还原）', '');

  /* 「纹理生成中」的世界空间滚动条带：注入材质 shader 后必须能编译（抓 console.error 里的 GLSL 报错），
   * 结束后把 onBeforeCompile 原样接回，不在材质上留下标记；
   * 带 nodeId 调用时只作用于该对象，场景里其它对象的材质不许被挂上。 */
  const busyFx = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    if (!d.pivot || typeof d.texBusyFx !== 'function') return { err: '没有视口 / 没有 texBusyFx' };
    const nodeId = String((d.pivot.userData && d.pivot.userData.mdNode) || '');
    const std = (o, out) => {
      if (!o.material) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => {
        if (m && m.isMeshStandardMaterial && out.indexOf(m) < 0) out.push(m);
      });
    };
    const mats = [];
    d.pivot.traverse(o => std(o, mats));
    const others = [];
    d.scene.traverse(o => {
      let p = o;
      while (p && p !== d.scene) { if (p === d.pivot) return; p = p.parent; }
      std(o, others);
    });
    const logs = [];
    const orig = console.error;
    console.error = function () { logs.push(Array.from(arguments).map(String).join(' ')); };
    d.texBusyFx(true, nodeId);
    try { d.renderer.compile(d.scene, d.camera); } catch (e) { logs.push(String(e && e.message)); }
    try { d.renderer.render(d.scene, d.camera); } catch (e) { logs.push(String(e && e.message)); }
    await new Promise(r => setTimeout(r, 120));
    const hooked = mats.filter(m => m.userData && m.userData.mdTxBusy).length;
    const otherHooked = others.filter(m => m.userData && m.userData.mdTxBusy).length;
    d.texBusyFx(false, nodeId);
    const left = mats.filter(m => m.userData && m.userData.mdTxBusy).length;
    const otherLeft = others.filter(m => m.userData && m.userData.mdTxBusy).length;
    console.error = orig;
    return {
      nodeId: !!nodeId, mats: mats.length, hooked, left,
      others: others.length, otherHooked, otherLeft,
      errs: logs.filter(x => /Shader Error|WebGLProgram|ERROR/i.test(x)).slice(0, 2)
    };
  });
  check(busyFx.mats > 0 && busyFx.hooked === busyFx.mats && busyFx.left === 0 &&
    busyFx.otherHooked === 0 && busyFx.otherLeft === 0 && busyFx.errs.length === 0,
    '纹理生成中的世界空间条带只挂在目标对象上，可编译且结束后原样还原', JSON.stringify(busyFx));  }

  if (want('2')) { /* 2. 视口是否真在渲染（拿 renderer.info，不信截图） */
  const gpu = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const i = d.renderer && d.renderer.info;
    return {
      tris: i ? i.render.triangles : -1,
      calls: i ? i.render.calls : -1,
      cw: d.stage ? d.stage.clientWidth : 0,
      ch: d.stage ? d.stage.clientHeight : 0,
      grid: !!(d.scene && d.scene.children.find(o => o.type === 'GridHelper')),
      overlayEdges: !!d.edgeLines,
      overlayVerts: !!d.vertPoints,
      gizmoVisible: !!(d.gizmo && d.gizmo.group && d.gizmo.group.visible)
    };
  });
  check(gpu.cw > 400 && gpu.ch > 300, '视口尺寸正常', gpu.cw + '×' + gpu.ch);
  check(gpu.tris > 0 && gpu.calls > 0, 'WebGL 每帧有绘制', 'tri=' + gpu.tris + ' calls=' + gpu.calls);
  check(gpu.overlayEdges && gpu.overlayVerts, '拓扑边线 / 顶点叠加层已建', '');
  info('栅格 / 手柄', JSON.stringify({ grid: gpu.grid, gizmo: gpu.gizmoVisible }));  }

  if (want('2.5')) { /* 2.5 V1 渲染校准：色调映射真开、标签与渲染器一致、像素不过曝、三个可见面有明暗差 */
  tone = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const THREE = window.THREE;
    const s = window.modelDesk.getState();
    const gl = d.renderer.getContext();
    d.renderer.render(d.scene, d.camera);
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const L = (x, y) => {
      const i = ((h - 1 - y) * w + x) * 4;
      return Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
    };
    const at = v => {
      const q = v.clone().project(d.camera);
      return L(Math.round((q.x * 0.5 + 0.5) * w), Math.round((-q.y * 0.5 + 0.5) * h));
    };
    /* 三个可见面的采样点要避开手柄（手柄正好压在模型中心） */
    const faces = {
      top: at(new THREE.Vector3(0.22, 0.5, 0.18)),
      front: at(new THREE.Vector3(-0.25, -0.22, 0.5)),
      right: at(new THREE.Vector3(0.5, -0.22, 0.18))
    };
    let max = 0, clip = 0, n = 0;
    for (let i = 0; i < px.length; i += 4) {
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      if (l > max) max = l;
      if (l > 250) clip++;
      n++;
    }
    /* 边线对比度：沿正面上沿取 6 个点，在 ±3px 内找最暗像素，与面亮度相减。
     * 1px 线有 MSAA 混合，不能用「绝对够黑」判，只能用「比面暗多少」。 */
    const a = new THREE.Vector3(-0.5, 0.5, 0.5).project(d.camera);
    const b2 = new THREE.Vector3(0.5, 0.5, 0.5).project(d.camera);
    const ax = Math.round((a.x * 0.5 + 0.5) * w), ay = Math.round((-a.y * 0.5 + 0.5) * h);
    const bx = Math.round((b2.x * 0.5 + 0.5) * w), by = Math.round((-b2.y * 0.5 + 0.5) * h);
    const contrasts = [];
    for (let t = 0.2; t <= 0.71; t += 0.1) {
      const x = Math.round(ax + (bx - ax) * t), y = Math.round(ay + (by - ay) * t);
      let minL = 255;
      for (let dy = -3; dy <= 3; dy++) minL = Math.min(minL, L(x, y + dy));
      contrasts.push(L(x, y + 6) - minL);
    }
    return {
      toneMapping: s.toneMapping, exposure: s.exposure,
      label: (document.querySelector('.md-vpstyle') || {}).textContent || '',
      expRead: (document.querySelectorAll('.md-vpnum .md-numb')[1] || {}).textContent || '',
      faces, max: Math.round(max), clipPct: +(clip / n * 100).toFixed(2),
      edgeContrast: Math.round(contrasts.reduce((x, y) => x + y, 0) / contrasts.length),
      faceSpread: Math.max(faces.top, faces.front, faces.right) - Math.min(faces.top, faces.front, faces.right)
    };
  });
  check(tone.toneMapping !== 0, '色调映射真的开了（不是 NoToneMapping）', 'toneMapping=' + tone.toneMapping);
  check(/ACES/.test(tone.label) && tone.expRead === tone.exposure.toFixed(2),
    '视口标签与实际渲染器一致', 'label="' + tone.label + '" 曝光读数=' + tone.expRead);
  check(tone.max <= 240 && tone.clipPct < 0.2, '面片不再过曝到纯白',
    '峰值=' + tone.max + '/255 过曝像素=' + tone.clipPct + '%');
  check(tone.faceSpread >= 30, '三个可见面有明暗差（不是一块白板）',
    '顶' + tone.faces.top + ' / 前' + tone.faces.front + ' / 右' + tone.faces.right + '，差 ' + tone.faceSpread);
  check(tone.edgeContrast >= 60, '边线压得住亮面（对比度）', '平均对比 ' + tone.edgeContrast + ' 级');  }

  if (want('2.6')) { /* 2.6 V2 顶点两层（白面上也能看见） */
  verts = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const THREE = window.THREE;
    const g = d.pivot && d.pivot.getObjectByName('topology-vertices');
    const gl = d.renderer.getContext();
    d.renderer.render(d.scene, d.camera);
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const L = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return null;
      const i = ((h - 1 - y) * w + x) * 4;
      return Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
    };
    /* 取一个立方体顶点，看它周围有没有「深环 + 亮芯」两种像素 */
    const q = new THREE.Vector3(0.5, 0.5, 0.5).project(d.camera);
    const cx = Math.round((q.x * 0.5 + 0.5) * w), cy = Math.round((-q.y * 0.5 + 0.5) * h);
    let dark = 0, bright = 0;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const l = L(cx + dx, cy + dy);
        if (l == null) continue;
        if (l < 120) dark++;
        if (l > 200) bright++;
      }
    }
    return {
      layers: g ? g.children.length : 0,
      colors: g ? g.children.map(c => c.material.color.getHexString()) : [],
      darkPx: dark, brightPx: bright
    };
  });
  check(verts.layers === 2 && verts.colors[0] !== verts.colors[1],
    '顶点是「深底盘 + 浅芯」两层', JSON.stringify({ layers: verts.layers, colors: verts.colors }));
  check(verts.darkPx > 8 && verts.brightPx > 4, '顶点在白面上可辨（深环 + 亮芯都在）',
    '深 ' + verts.darkPx + ' px / 亮 ' + verts.brightPx + ' px');  }


  if (want('3')) { /* 3. 控件盘点：可点 vs 占位 */
  inv = await page.evaluate(() => {
    const host = document.getElementById('modelDeskHost');
    const q = s => Array.from(host.querySelectorAll(s));
    const acts = q('[data-md-act]');
    const spanTitle = q('span[title]');
    const placeholder = spanTitle.filter(s => /接入/.test(s.getAttribute('title') || ''));
    const buttons = Array.from(host.querySelectorAll('button'));
    const disabledBtns = buttons.filter(b => b.disabled);
    return {
      hostNodes: host.querySelectorAll('*').length,
      acts: acts.map(b => b.dataset.mdAct),
      modes: q('[data-md-mode]').length,
      pages: q('[data-md-page]').map(b => b.dataset.mdPage),
      menuBtns: q('[data-md-menu]').length,
      buttons: buttons.length,
      disabled: disabledBtns.length,
      disabledText: disabledBtns.map(b => (b.textContent || '').trim()).slice(0, 12),
      spansWithTitle: spanTitle.length,
      placeholderSpans: placeholder.length,
      placeholderSample: placeholder.slice(0, 8).map(s => (s.getAttribute('title') || '').trim()),
      inputs: q('input').map(i => i.id || i.dataset.mdGlobal || ''),
      region: ['md-menu', 'md-strip', 'md-outline', 'md-stage', 'md-right', 'md-dock', 'md-cmdrow'].map(c => ({
        c, n: host.querySelectorAll('.' + c).length, h: (host.querySelector('.' + c) || {}).clientHeight || 0
      }))
    };
  });
  info('DOM 节点数', String(inv.hostNodes));
  info('可点命令(data-md-act)', inv.acts.join(','));
  info('按钮 / 禁用', inv.buttons + ' / ' + inv.disabled + (inv.disabledText.length ? ' → ' + inv.disabledText.join('|') : ''));
  info('占位 span(title 含"接入")', inv.placeholderSpans + ' / 带 title span ' + inv.spansWithTitle);
  info('占位样例', inv.placeholderSample.join(' ; '));
  info('输入框', inv.inputs.join(','));
  info('区域高度', inv.region.map(r => r.c + ':' + r.h).join(' '));
  check(inv.region.every(r => r.n === 1), '七大区域各存在一份', '');  }

  if (want('4')) { /* 4. 着色模式（实体 / 平涂 / 法线 / UV 岛）+ 独立「线框」叠加 */
  const shade = await page.evaluate(async () => {
    const sel = document.getElementById('mdShadeSel');
    const chk = document.getElementById('mdWireChk');
    const raf = () => new Promise(r => requestAnimationFrame(r));
    const apply = async (v) => {
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await raf();
    };
    const shot = (v) => {
      const d = window.modelDesk.__debug();
      const solid = [];
      d.pivot && d.pivot.traverse(o => { if (o.userData && o.userData.mdPart === 'solid') solid.push(o.visible); });
      const s = window.modelDesk.getState();
      return { v, state: s.shading, wire: s.wireframe, solid: solid[0], edge: d.edgeLines ? d.edgeLines.visible : null };
    };
    const out = { opts: Array.from(sel.options).map(o => o.value), chk: !!chk };
    out.initial = shot('');

    await apply('shaded');
    out.shaded = shot('shaded');

    chk.checked = false;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    await raf();
    out.noWire = shot('shaded');

    chk.checked = true;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    await raf();
    out.wireBack = shot('shaded');

    await apply('normals');
    const dN = window.modelDesk.__debug();
    let nSolid = null;
    dN.pivot && dN.pivot.traverse(o => { if (!nSolid && o.userData && o.userData.mdPart === 'solid') nSolid = o; });
    const nM = nSolid && (Array.isArray(nSolid.material) ? nSolid.material[0] : nSolid.material);
    out.normals = Object.assign(shot('normals'), {
      type: nM ? nM.type : null,
      toneMapped: nM ? nM.toneMapped : null
    });

    await apply('shaded');
    out.restored = shot('shaded');
    return out;
  });
  check(shade.chk, '视口条有独立的「线框」勾选项', '');
  check(shade.opts.join(',') === 'shaded,flat,normals,uv',
    '着色下拉只有四种材质模式（线框已移出）', shade.opts.join(','));
  check(shade.initial.state === 'shaded' && shade.initial.wire === true && shade.initial.edge === true,
    '默认实体 + 线框叠加（面与边同时在）', JSON.stringify(shade.initial));
  check(shade.noWire.state === 'shaded' && shade.noWire.solid === true && shade.noWire.edge === false,
    '取消线框只收边线，实体仍显示', JSON.stringify(shade.noWire));
  check(shade.wireBack.edge === true && shade.wireBack.solid === true,
    '重新勾线框后边线回到实体之上', JSON.stringify(shade.wireBack));
  check(shade.normals.state === 'normals' && shade.normals.type === 'MeshNormalMaterial' &&
    shade.normals.toneMapped === false && shade.normals.solid === true && shade.normals.edge === true,
    '法线着色 = MeshNormalMaterial（不参与色调映射），可与线框叠加共存', JSON.stringify(shade.normals));
  check(shade.restored.state === 'shaded' && shade.restored.solid === true,
    '切回实体恢复受光材质', JSON.stringify(shade.restored));  }


  if (want('4b')) { /* 4b. 平涂 / UV 岛着色（参考模型库的材质预览做法） */
  const shadeMore = await page.evaluate(async () => {
    const sel = document.getElementById('mdShadeSel');
    const apply = async (v) => {
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => requestAnimationFrame(r));
    };
    const firstSolid = () => {
      let s = null;
      const piv = window.modelDesk.__debug().pivots || {};
      Object.keys(piv).forEach(k => piv[k].traverse(o => {
        if (!s && o.userData && o.userData.mdPart === 'solid') s = o;
      }));
      return s;
    };
    const typeOf = o => {
      if (!o || !o.material) return null;
      return (Array.isArray(o.material) ? o.material[0] : o.material).type;
    };
    const out = {};
    await apply('flat');
    const s1 = firstSolid();
    const m1 = s1 && (Array.isArray(s1.material) ? s1.material[0] : s1.material);
    out.flat = {
      state: window.modelDesk.getState().shading,
      type: typeOf(s1), toneMapped: m1 ? m1.toneMapped : null, visible: !!(s1 && s1.visible)
    };
    await apply('uv');
    const d2 = window.modelDesk.__debug();
    let layer = null, solid2 = null;
    Object.keys(d2.pivots || {}).forEach(k => d2.pivots[k].traverse(o => {
      const part = o.userData && o.userData.mdPart;
      if (part === 'uvisland') layer = o;
      if (part === 'solid' && !solid2) solid2 = o;
    }));
    out.uv = {
      state: window.modelDesk.getState().shading,
      layer: !!layer, layerVisible: !!(layer && layer.visible),
      colors: !!(layer && layer.geometry && layer.geometry.attributes && layer.geometry.attributes.color),
      vertexColors: !!(layer && layer.material && layer.material.vertexColors),
      solidHidden: !(solid2 && solid2.visible)
    };
    await apply('shaded');
    out.restored = { state: window.modelDesk.getState().shading, type: typeOf(firstSolid()) };
    return out;
  });
  check(shadeMore.flat.state === 'flat' && shadeMore.flat.type === 'MeshBasicMaterial' &&
    shadeMore.flat.visible === true && shadeMore.flat.toneMapped === false,
    '平涂 = unlit 材质（不吃灯光 / 色调映射）', JSON.stringify(shadeMore.flat));
  check(shadeMore.uv.state === 'uv' && shadeMore.uv.layer === true && shadeMore.uv.layerVisible === true &&
    shadeMore.uv.colors === true && shadeMore.uv.vertexColors === true && shadeMore.uv.solidHidden === true,
    'UV 岛着色：实体收起、岛色层（顶点色）出场', JSON.stringify(shadeMore.uv));
  check(shadeMore.restored.state === 'shaded' && shadeMore.restored.type === 'MeshStandardMaterial',
    '切回实体恢复受光材质', JSON.stringify(shadeMore.restored));  }

  if (want('5')) { /* 5. 栅格按钮 */
  grid = await page.evaluate(async () => {
    const before = window.modelDesk.__debug().scene.children.find(o => o.type === 'GridHelper').visible;
    document.querySelector('[data-md-act="grid"]').click();
    await new Promise(r => requestAnimationFrame(r));
    const after = window.modelDesk.__debug().scene.children.find(o => o.type === 'GridHelper').visible;
    document.querySelector('[data-md-act="grid"]').click();
    return { before, after };
  });
  check(grid.before === true && grid.after === false, '栅格按钮真的切 GridHelper.visible', JSON.stringify(grid));  }

  if (want('6')) { /* 6. 四视图 */
  quad = await page.evaluate(async () => {
    document.querySelector('[data-md-act="quad"]').click();
    await new Promise(r => setTimeout(r, 260));
    const d = window.modelDesk.__debug();
    const s = window.modelDesk.getState();
    const out = {
      quad: s.quad, cls: d.stage.classList.contains('quad'),
      ctrl: d.controls ? d.controls.enabled : null,
      gizmo: d.gizmo && d.gizmo.group ? d.gizmo.group.visible : null,
      tris: d.renderer.info.render.triangles
    };
    document.querySelector('[data-md-act="quad"]').click();
    await new Promise(r => setTimeout(r, 260));
    return out;
  });
  check(quad.quad === true && quad.cls === true, '四视图开了并对 stage 打 .quad', JSON.stringify(quad));
  check(quad.ctrl === false && quad.gizmo === false, '四视图下禁用单视图导航与手柄', 'ctrl=' + quad.ctrl + ' gizmo=' + quad.gizmo);
  check(quad.tris > 0, '四视图仍在出图', 'tri=' + quad.tris);  }

  if (want('7')) { /* 7. ViewCube（真 3D 立方体）：点面切视图 + 朝向跟随主相机 */
  cube = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const c = d.cube;
    if (!c) return { view: '', err: 'cube 未初始化' };
    const T = window.THREE;
    const r = c.canvas.getBoundingClientRect();
    /* 「前」面中心 = 立方体局部 +Z 半边长 0.75，投影回屏幕就是这一面的位置 */
    const p = new T.Vector3(0, 0, 0.75).applyQuaternion(c.group.quaternion).project(c.cam);
    const x = r.left + (p.x * 0.5 + 0.5) * r.width;
    const y = r.top + (-p.y * 0.5 + 0.5) * r.height;
    const send = (type) => c.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y
    }));
    send('pointerdown'); send('pointerup');
    await new Promise(res => setTimeout(res, 520));
    return { view: window.modelDesk.getState().viewName, size: c.canvas.clientWidth };
  });
  check(cube.size > 0 && cube.view === '前视图', 'ViewCube 点面切正视图', JSON.stringify(cube));  }

  if (want('7.2')) { /* 7.2 转向三角：点一下 = 绕目标点翻 90°，落点是正轴视图且箭头继续显示 */
  const cubeTurn = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const box = document.getElementById('mdCube');
    const before = d.camera.position.clone().sub(d.controls.target).normalize();
    const shown = box.classList.contains('on');
    document.querySelector('[data-md-turn="right"]').click();
    await new Promise(r => setTimeout(r, 200));
    const after = d.camera.position.clone().sub(d.controls.target).normalize();
    return {
      deg: before.angleTo(after) * 180 / Math.PI,
      view: window.modelDesk.getState().viewName,
      shown: shown, still: box.classList.contains('on')
    };
  });
  VIEWS = ['前视图', '后视图', '左视图', '右视图', '顶视图', '底视图'];
  check(Math.abs(cubeTurn.deg - 90) < 5 && VIEWS.indexOf(cubeTurn.view) >= 0 &&
    cubeTurn.shown && cubeTurn.still, 'ViewCube 箭头 90° 转向', JSON.stringify(cubeTurn));  }

  if (want('7.2b')) { /* 7.2b 任意正视图 → 向上翻：必须落在正顶视图
   * （旧实现 phi 夹 0.08，会留下 4.6° 斜角，正是「前视图切顶视图没摆正」） */
  const cubeTop = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const box = document.getElementById('mdCube');
    document.querySelector('[data-md-turn="up"]').click();
    await new Promise(r => setTimeout(r, 200));
    const dir = d.camera.position.clone().sub(d.controls.target).normalize();
    return {
      view: window.modelDesk.getState().viewName,
      y: +dir.y.toFixed(6), x: +dir.x.toFixed(6), z: +dir.z.toFixed(6),
      shown: box.classList.contains('on')
    };
  });
  check(cubeTop.view === '顶视图' && cubeTop.y > 0.99999 && Math.abs(cubeTop.z) < 0.01 && cubeTop.shown,
    'ViewCube 翻到顶视图摆正', JSON.stringify(cubeTop));  }

  if (want('7.2c')) { /* 7.2c 极点不能把按钮吞掉：顶 → 下 → 前 → 下 → 底；
   * 底视图里「左 / 右」要还能转画面（相机右向量转 90°，仍在底视图），
   * 「下」要能离开极点落到另一个正轴视图。上一版在极点无条件 theta=0，这三个按钮等于失效。 */
  const cubePole = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const T = window.THREE;
    const box = document.getElementById('mdCube');
    const click = async (k) => {
      document.querySelector('[data-md-turn="' + k + '"]').click();
      await new Promise(r => setTimeout(r, 160));
    };
    const snap = () => {
      const dir = d.camera.position.clone().sub(d.controls.target).normalize();
      return {
        view: window.modelDesk.getState().viewName,
        y: +dir.y.toFixed(5), x: +dir.x.toFixed(5), z: +dir.z.toFixed(5),
        shown: box.classList.contains('on')
      };
    };
    const right = () => new T.Vector3().setFromMatrixColumn(d.camera.matrixWorld, 0).clone();
    await click('down');
    const seq1 = snap();
    await click('down');
    const seq2 = snap();
    const r0 = right();
    await click('left');
    const r1 = right();
    const leftRoll = +(r0.angleTo(r1) * 180 / Math.PI).toFixed(1);
    const afterLeft = snap();
    await click('right');
    const rightRoll = +(r1.angleTo(right()) * 180 / Math.PI).toFixed(1);
    const afterRight = snap();
    await click('down');
    const afterDown = snap();
    return {
      seq: [seq1.view, seq2.view], afterLeft, afterRight, afterDown,
      leftRoll, rightRoll
    };
  });
  check(cubePole.seq[0] === '前视图' && cubePole.seq[1] === '底视图',
    '顶视图按「下」两次落到正底视图', JSON.stringify(cubePole.seq));
  check(cubePole.afterLeft.view === '底视图' && cubePole.afterLeft.y < -0.99999 &&
    cubePole.afterLeft.shown && Math.abs(cubePole.leftRoll - 90) < 3,
    '底视图按「左」画面原地转 90°', JSON.stringify(cubePole.afterLeft) + ' roll=' + cubePole.leftRoll);
  check(cubePole.afterRight.view === '底视图' && cubePole.afterRight.y < -0.99999 &&
    cubePole.afterRight.shown && Math.abs(cubePole.rightRoll - 90) < 3,
    '底视图按「右」画面原地转 90°', JSON.stringify(cubePole.afterRight) + ' roll=' + cubePole.rightRoll);
  check(VIEWS.indexOf(cubePole.afterDown.view) >= 0 && cubePole.afterDown.view !== '底视图' &&
    cubePole.afterDown.shown, '底视图按「下」离开极点落到正轴视图',
    JSON.stringify(cubePole.afterDown));  }

  if (want('7.3')) { /* 7.3 立体跟随：拖立方体 → 相机绕模型转，立方体朝向同步反着转；
   * 转完不再归正，四个转向三角必须收起来 */
  const cubeSync = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const c = d.cube;
    const q0 = c.group.quaternion.clone();
    const r = c.canvas.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const send = (type, x) => c.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, button: 0, pointerId: 2, clientX: x, clientY: cy
    }));
    send('pointerdown', cx);
    for (let i = 1; i <= 5; i++) send('pointermove', cx + i * 8);
    send('pointerup', cx + 40);
    await new Promise(res => setTimeout(res, 240));
    return {
      dq: q0.angleTo(c.group.quaternion), view: window.modelDesk.getState().viewName,
      shown: document.getElementById('mdCube').classList.contains('on')
    };
  });
  check(cubeSync.dq > 0.05 && cubeSync.view === '自由' && !cubeSync.shown,
    'ViewCube 随相机同步旋转', JSON.stringify(cubeSync));  }

  if (want('7.3b')) { /* 7.3b 悬停与单击延迟：这两条是 `cubeHover` / `cubeClickTimer` 唯一的观测手段。
   * 2026-11-13 把这两个键（连同 cubeDrag）从 `st` 搬进 md-viewcube 的闭包 ——
   * 拖拽有 7.3 盯着，悬停和延迟此前**一条断言都没有**，所以补在这里。
   * 扫格找命中点而不是假定画布中心：7.3 之后视角是斜的，中心点不一定落在面上。 */
  const cubeHoverClick = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const c = d.cube, T = window.THREE;
    const box = document.getElementById('mdCube');
    const r = c.canvas.getBoundingClientRect();
    const pickAt = (x, y) => {
      c.group.updateMatrixWorld(true);
      c.ray.setFromCamera(new T.Vector2(((x - r.left) / r.width) * 2 - 1,
        -((y - r.top) / r.height) * 2 + 1), c.cam);
      const hit = c.ray.intersectObjects(c.planes, false)[0];
      return hit && typeof hit.object.userData.face === 'number' ? hit.object.userData.face : -1;
    };
    let px = -1, py = -1, face = -1;
    for (let iy = 2; iy <= 8 && face < 0; iy++) {
      for (let ix = 2; ix <= 8 && face < 0; ix++) {
        const x = r.left + r.width * ix / 10, y = r.top + r.height * iy / 10;
        const f = pickAt(x, y);
        if (f >= 0) { px = x; py = y; face = f; }
      }
    }
    if (face < 0) return { err: '画布上找不到能命中面的点' };

    const pv = (type, x, y) => box.dispatchEvent(new PointerEvent(type, {
      bubbles: true, button: 0, pointerId: 11, clientX: x, clientY: y
    }));

    /* ① 悬停：只移动不按下 */
    pv('pointermove', px, py);
    await new Promise(res => setTimeout(res, 60));
    const lit = c.mats[face].color.getHex();
    const othersWhite = c.mats.every((m, k) => k === face || m.color.getHex() === 0xffffff);
    const cursor = box.style.cursor;
    pv('pointermove', r.left - 300, r.top - 300);
    await new Promise(res => setTimeout(res, 60));
    const backWhite = c.mats.every(m => m.color.getHex() === 0xffffff);

    /* ② 单击延迟：按 260ms 才跳，立刻不跳（这个延迟是为了双击不先跳一次单面） */
    const start = window.modelDesk.getState().viewName;
    pv('pointerdown', px, py); pv('pointerup', px, py);
    await new Promise(res => setTimeout(res, 120));
    const mid = window.modelDesk.getState().viewName;
    await new Promise(res => setTimeout(res, 320));
    const end = window.modelDesk.getState().viewName;

    return { face, lit, othersWhite, cursor, backWhite, start, mid, end };
  });
  check(!cubeHoverClick.err && (cubeHoverClick.lit === 0xffcf86 && cubeHoverClick.othersWhite &&
    cubeHoverClick.cursor === 'pointer' && cubeHoverClick.backWhite),
    'ViewCube 悬停：命中面变暖色、其余回白、移开全白、光标 pointer', JSON.stringify(cubeHoverClick));
  check(!cubeHoverClick.err && (cubeHoverClick.mid === cubeHoverClick.start &&
    cubeHoverClick.end !== cubeHoverClick.start),
    'ViewCube 单击有 260ms 延迟（立刻不跳、到点才跳）',
    JSON.stringify({ start: cubeHoverClick.start, mid: cubeHoverClick.mid, end: cubeHoverClick.end }));  }

  if (want('7.4')) { /* 7.4 回轴测：后面的 Alt 导航与拾取断言都依赖这个视角 */
  await page.evaluate(async () => {
    document.getElementById('mdCube').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await new Promise(r => setTimeout(r, 200));
  });  }

  if (want('7.5')) { /* 7.5 Alt 导航门控：**不发 keydown**，只让指针事件带 altKey。
   * 真实浏览器里第一次按 Alt 常被窗口菜单吃掉 keydown，旧实现会「第一次拖拽无效」。 */
  const altState = await (async () => {
    const cdp = await page.context().newCDPSession(page);
    const base = await page.evaluate(() => {
      const b = window.modelDesk.__debug();
      b.controls.enableDamping = false;
      const q = b.canvas.getBoundingClientRect();
      return { x: q.left + q.width / 2, y: q.top + q.height / 2, x0: b.camera.position.x };
    });
    const drag = async (mods) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: base.x, y: base.y, modifiers: mods });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: base.x, y: base.y, button: 'left', buttons: 1, clickCount: 1, modifiers: mods });
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: base.x + i * 12, y: base.y, button: 'left', buttons: 1, modifiers: mods });
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: base.x + 96, y: base.y, button: 'left', buttons: 0, clickCount: 1, modifiers: mods });
      await page.waitForTimeout(140);
      return page.evaluate(() => window.modelDesk.__debug().camera.position.x);
    };
    const afterAlt = await drag(1);       // 1 = Alt
    const afterPlain = await drag(0);
    await page.evaluate(() => { window.modelDesk.__debug().controls.enableDamping = true; });
    /* 回轴测，后面的取景与拾取断言都依赖这个视角 */
    await page.evaluate(() => document.getElementById('mdCube').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await page.waitForTimeout(200);
    return { x0: base.x0, afterAlt, afterPlain };
  })();
  check(Math.abs(altState.afterAlt - altState.x0) > 0.2,
    'Alt 拖拽第一次就生效（不依赖 keydown）', altState.x0.toFixed(2) + ' → ' + altState.afterAlt.toFixed(2));
  check(Math.abs(altState.afterPlain - altState.afterAlt) < 0.01,
    '不按 Alt 的拖拽不会转相机', altState.afterAlt.toFixed(2) + ' → ' + altState.afterPlain.toFixed(2));  }

  if (want('8')) { /* 8. 变换手柄拖动（真拖，看文档与历史） */
  const dragInfo = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const THREE = window.THREE;
    const cam = d.camera, pivot = d.pivot;
    const box = new THREE.Box3().setFromObject(pivot);
    const c = box.getCenter(new THREE.Vector3());
    const dist = cam.position.distanceTo(c);
    const unit = Math.max(0.02, dist * 0.18);
    const p0 = c.clone().project(cam);
    const p1 = c.clone().add(new THREE.Vector3(unit * 0.55, 0, 0)).project(cam);
    const r = d.stage.getBoundingClientRect();
    const toXY = p => ({ x: r.left + (p.x * 0.5 + 0.5) * r.width, y: r.top + (-p.y * 0.5 + 0.5) * r.height });
    return { a: toXY(p0), b: toXY(p1), pos: pivot.position.toArray(), undo: window.modelDesk.getState().undo };
  });
  await page.mouse.move(dragInfo.b.x, dragInfo.b.y);
  await page.mouse.down();
  await page.mouse.move(dragInfo.b.x + 90, dragInfo.b.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const afterDrag = await page.evaluate(() => ({
    pos: window.modelDesk.getDocument().nodes[0].transform.position,
    undo: window.modelDesk.getState().undo
  }));
  moved = Math.abs(afterDrag.pos[0] - dragInfo.pos[0]) > 1e-4;
  check(moved, '拖 X 手柄能改文档里的位置', dragInfo.pos.map(n => n.toFixed(2)) + ' → ' + afterDrag.pos.map(n => n.toFixed(2)));
  check(afterDrag.undo === dragInfo.undo + 1, '一次拖动只进一条历史', dragInfo.undo + ' → ' + afterDrag.undo);  }

  if (want('8.5')) { /* 8.5 V3 历史认网格：换一份网格 → 一次历史 → 撤销能换回去，且只多存这一版 */
  const mv = await page.evaluate(() => {
    const M = window.SeedModel.Mesh;
    const before = window.modelDesk.getState();
    const moved = M.clone(window.modelDesk.__debug().mesh);
    M.translate(moved, 0.1, 0, 0);
    M.bump(moved);
    const ok = window.modelDesk.applyMesh(moved, '探针移动网格');
    const mid = window.modelDesk.getState();
    window.modelDesk.undo();
    const back = window.modelDesk.getState();
    window.modelDesk.redo();
    const again = window.modelDesk.getState();
    window.modelDesk.undo();
    const settled = window.modelDesk.getState();
    return {
      ok,
      beforeHash: before.meshHash, movedHash: mid.meshHash,
      backHash: back.meshHash, againHash: again.meshHash, settledHash: settled.meshHash,
      statesBefore: before.meshStates, statesAfter: mid.meshStates,
      undoBefore: before.undo, undoAfter: mid.undo,
      bytesBefore: before.historyBytes, bytesAfter: mid.historyBytes
    };
  });
  check(mv.ok === true && mv.undoAfter === mv.undoBefore + 1,
    '换网格算一次历史（以前会被 editKey 判成没变化）', 'undo ' + mv.undoBefore + ' → ' + mv.undoAfter);
  check(mv.movedHash !== mv.beforeHash, '网格指纹随内容变化', mv.beforeHash + ' → ' + mv.movedHash);
  check(mv.backHash === mv.beforeHash, '撤销真的换回旧网格', mv.backHash === mv.beforeHash ? '与 before 一致' : '不一致：' + mv.backHash);
  check(mv.againHash === mv.movedHash, '重做回到新网格', mv.againHash === mv.movedHash ? '与 after 一致' : '不一致');
  check(mv.settledHash === mv.beforeHash, '再撤销又回到旧网格（可反复）', mv.settledHash === mv.beforeHash ? 'ok' : 'drift');
  check(mv.statesAfter === mv.statesBefore + 1,
    '只多存一版网格（未改网格的历史不复制）', mv.statesBefore + ' → ' + mv.statesAfter + ' 版');
  check(mv.bytesAfter > mv.bytesBefore, '字节数按真实副本增长', mv.bytesBefore + ' → ' + mv.bytesAfter + ' B');  }

  if (want('9')) { /* 9. 细节面板改名 + 撤销 */  const ren = await page.evaluate(async () => {
    const el = document.querySelector('[data-md-global="name"]');
    if (!el) return { ok: false };
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    el.value = '探针改名';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    const named = window.modelDesk.getDocument().name;
    const undoN = window.modelDesk.getState().undo;
    window.modelDesk.undo();
    await new Promise(r => setTimeout(r, 60));
    return { ok: true, named, afterUndo: window.modelDesk.getDocument().name, undoN };
  });
  check(ren.named === '探针改名', '细节面板改名写进文档', JSON.stringify(ren));
  check(ren.afterUndo === '立方体', '撤销能还原名称', String(ren.afterUndo));  }

  if (want('10')) { /* 10. 大纲搜索 */
  const search = await page.evaluate(async () => {
    const el = document.getElementById('mdOutlineSearch');
    const total = document.querySelectorAll('#mdOutlineList .md-part-row').length;
    el.value = 'persp';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const filtered = document.querySelectorAll('#mdOutlineList .md-part-row').length;
    el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return { total, filtered, restored: document.querySelectorAll('#mdOutlineList .md-part-row').length };
  });
  check(search.filtered === 1 && search.restored === search.total, '大纲按名称过滤并可恢复', JSON.stringify(search));  }

  if (want('11')) { /* 11. 快捷键层（S4）：W/E/R 生效，且输入框里打字不会误触 */
  keys = await page.evaluate(async () => {
    const press = (k, target) => (target || window).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    const mode = () => window.modelDesk.getState().gizmoMode;
    const out = { start: mode() };
    press('e'); out.afterE = mode();
    press('r'); out.afterR = mode();
    press('w'); out.afterW = mode();
    press('k'); out.afterK = window.modelDesk.getState().tool;
    press('q'); out.afterQ = window.modelDesk.getState().tool;
    const inp = document.querySelector('[data-md-global="name"]');
    inp.focus(); press('e', inp); out.typingGuard = mode();
    inp.blur();
    out.backticks = (() => { press('`'); const a = document.activeElement; return a && a.id; })();
    return out;
  });
  check(keys.afterE === 'rotate' && keys.afterR === 'scale' && keys.afterW === 'translate',
    'W / E / R 真的切工具', JSON.stringify(keys));
  check(keys.typingGuard === 'translate', '在输入框里按 E 不会误切工具', keys.typingGuard);
  check(keys.afterK === 'knife' && keys.afterQ === 'select',
    'K 切多切割、Q 回选择工具', JSON.stringify({ k: keys.afterK, q: keys.afterQ }));
  check(keys.backticks === 'mdCmd', '反引号聚焦命令行', String(keys.backticks));  }

  if (want('11.5')) { /* 11.5 S1 拾取：点 / 边 / 面 + 加选 + 清空 + 遮挡剔除
   * 拾取前先把手柄摘掉：否则屏幕上的箭头会吃掉点击，测到的就不是拾取内核了。 */
  /* 先回到轴测视图并释放焦点：前视图下顶面是边缘朝向的，点不到；
   * 焦点还在命令行里的话，F9–F11 会被输入守卫挡住（这是设计，不是 bug）。 */
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const c = document.getElementById('mdCube');
    c.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  await page.waitForTimeout(260);
  pick = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    const r = d.canvas.getBoundingClientRect();
    const proj = (x, y, z) => {
      const v = new THREE.Vector3(x, y, z).applyMatrix4(d.pivot.matrixWorld).project(d.camera);
      return { cx: r.left + (v.x * 0.5 + 0.5) * r.width, cy: r.top + (-v.y * 0.5 + 0.5) * r.height };
    };
    d.gizmo.setTarget(null);
    return {
      v0: proj(0.5, 0.5, 0.5), v1: proj(-0.5, 0.5, 0.5),
      hidden: proj(-0.5, -0.5, -0.5),
      f1: proj(0.2, 0.2, 0.5), f2: proj(0.32, 0.5, 0.32),
      empty: { cx: r.left + 8, cy: r.top + 8 }
    };
  });
  await page.keyboard.press('F9');
  await page.mouse.click(pick.v0.cx, pick.v0.cy);
  const sel1 = await page.evaluate(() => ({ s: window.modelDesk.getState(), doc: window.modelDesk.getDocument().selection }));
  check(sel1.s.selMode === 'vertex' && sel1.s.selVertex === 1 && sel1.doc.vertexIds.length === 1,
    '顶点模式点中 1 个顶点（并写进文档选择集）', JSON.stringify({ mode: sel1.doc.mode, ids: sel1.doc.vertexIds }));
  check(sel1.s.selHighlight === true, '高亮对象真的生成了', String(sel1.s.selHighlight));

  await page.keyboard.down('Shift');
  await page.mouse.click(pick.v1.cx, pick.v1.cy);
  await page.keyboard.up('Shift');
  sel2 = await page.evaluate(() => window.modelDesk.getState().selVertex);
  check(sel2 === 2, 'Shift 加选到 2 个', String(sel2));

  await page.mouse.click(pick.empty.cx, pick.empty.cy);
  const sel3 = await page.evaluate(() => window.modelDesk.getState().selVertex);
  check(sel3 === 0, '点空白清空选择', String(sel3));

  await page.keyboard.press('F11');
  await page.mouse.click(pick.f1.cx, pick.f1.cy);
  await page.keyboard.down('Shift');
  await page.mouse.click(pick.f2.cx, pick.f2.cy);
  await page.keyboard.up('Shift');
  const sel4 = await page.evaluate(() => ({ s: window.modelDesk.getState(), doc: window.modelDesk.getDocument().selection }));
  check(sel4.s.selFace === 2 && sel4.doc.faceIds.length === 2,
    '面模式命中两个面（存的是文档面 ID，不是三角形下标）', JSON.stringify(sel4.doc.faceIds));

  /* S2b/B4：换模式按包含关系转换（两个相邻四边形的并集 = 6 个顶点） */
  await page.keyboard.press('F9');
  const conv1 = await page.evaluate(() => ({ s: window.modelDesk.getState(), doc: window.modelDesk.getDocument().selection }));
  check(conv1.s.selMode === 'vertex' && conv1.s.selVertex === 6 && conv1.doc.vertexIds.length === 6,
    '换模式不清空：面→顶点按包含关系转换', JSON.stringify({ mode: conv1.doc.mode, n: conv1.doc.vertexIds.length }));
  await page.keyboard.press('F11');
  const conv2 = await page.evaluate(() => ({ s: window.modelDesk.getState(), doc: window.modelDesk.getDocument().selection }));
  check(conv2.s.selMode === 'face' && conv2.s.selFace === 2,
    '顶点→面往返回到同一组面（少选一个点的面被丢弃）', JSON.stringify({ mode: conv2.doc.mode, n: conv2.doc.faceIds.length }));

  /* 面 = 多边形：被选中的面必须是 4 个角（导入时把三角对合并回了四边形） */
  const polyInfo = await page.evaluate(() => {
    const m = window.modelDesk.__debug().mesh;
    const ids = window.modelDesk.getDocument().selection.faceIds;
    const byId = {};
    for (let f = 0; f < m.faceIds.length; f++) byId[m.faceIds[f]] = m.faceOffsets[f + 1] - m.faceOffsets[f];
    return { corners: ids.map(function (id) { return byId[id] || 0; }), total: m.faceIds.length };
  });
  check(polyInfo.corners.length === 2 && polyInfo.corners.every(function (n) { return n === 4; }),
    '选中的面是四边形（多边形），不是三角面',
    '角数 ' + JSON.stringify(polyInfo.corners) + ' · 网格共 ' + polyInfo.total + ' 面');

  await page.keyboard.press('F9');
  await page.mouse.click(pick.hidden.cx, pick.hidden.cy);
  const sel5 = await page.evaluate(() => window.modelDesk.getState().selVertex);
  check(sel5 === 0, '背面的顶点点不到（遮挡剔除生效）', String(sel5));

  await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    d.gizmo.setTarget(d.pivot);
    window.modelDesk.getDocument().selection = { mode: 'object', nodeIds: [], vertexIds: [], edgeIds: [], faceIds: [] };
  });
  await page.keyboard.press('F8');  }

  if (want('11.55')) { /* 11.55 UV 岛：UV 数据、岛划分、点选整岛、落盘、老文件兼容 */
  const uvInfo = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), M = window.SeedModel.Mesh, S = window.SeedModel.Scene;
    const m = d.mesh;
    const isl = M.uvIslands(m);
    const json = S.toSeedModel(window.modelDesk.getDocument());
    const back = M.fromJSON(json.meshes.main);
    const legacy = JSON.parse(JSON.stringify(json.meshes.main));
    delete legacy.uvs;                       /* 老文件没有 UV 字段 */
    const old = M.fromJSON(legacy);
    const legacyHadUV = M.hasUV(old);
    M.ensureUV(old);
    return {
      hasUV: M.hasUV(m), corners: m.faceIndices.length * 2, uvLen: m.uvs.length,
      islands: isl.islands.length, sizes: isl.islands.map(function (i) { return i.faces.length; }),
      savedUV: M.hasUV(back), savedLen: back.uvs.length,
      legacyHadUV: legacyHadUV, legacyIslands: M.uvIslands(old).islands.length
    };
  });
  check(uvInfo.hasUV && uvInfo.uvLen === uvInfo.corners, '网格带 face-varying UV',
    uvInfo.uvLen + ' / ' + uvInfo.corners + ' 个面角');
  check(uvInfo.islands === 6 && uvInfo.sizes.every(function (n) { return n === 1; }),
    '立方体 6 个四边形面，每个面自成一个 UV 岛', JSON.stringify(uvInfo.sizes));
  check(uvInfo.savedUV && uvInfo.savedLen === uvInfo.corners, 'UV 跟着文档落盘',
    '读回 ' + uvInfo.savedLen + ' 个值');
  check(uvInfo.legacyHadUV === false && uvInfo.legacyIslands === 6,
    '老文件没有 UV → 盒式投影兜底，仍是 6 个岛', '老文件 UV=' + uvInfo.legacyHadUV + ' 岛=' + uvInfo.legacyIslands);

  const ip = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    const r = d.canvas.getBoundingClientRect();
    const proj = function (x, y, z) {
      const v = new THREE.Vector3(x, y, z).applyMatrix4(d.pivot.matrixWorld).project(d.camera);
      return { cx: r.left + (v.x * 0.5 + 0.5) * r.width, cy: r.top + (-v.y * 0.5 + 0.5) * r.height };
    };
    d.gizmo.setTarget(null);
    return { a: proj(0.2, 0.2, 0.5), b: proj(0.3, 0.5, 0.3) };
  });
  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.keyboard.press('F12');
  await page.mouse.click(ip.a.cx, ip.a.cy);
  isl1 = await page.evaluate(() => ({
    s: window.modelDesk.getState(), doc: window.modelDesk.getDocument().selection
  }));
  check(isl1.s.selMode === 'island' && isl1.s.selFace === 1 && isl1.doc.mode === 'island' && isl1.s.selHighlight,
    'F12 岛模式点一个面选中整个岛（1 个四边形）',
    JSON.stringify({ faces: isl1.s.selFace, docMode: isl1.doc.mode }));

  await page.keyboard.down('Shift');
  await page.mouse.click(ip.b.cx, ip.b.cy);
  await page.keyboard.up('Shift');
  const isl2 = await page.evaluate(() => window.modelDesk.getState().selFace);
  check(isl2 === 2, 'Shift 加选另一个岛 → 2 个面', String(isl2));

  await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    d.gizmo.setTarget(d.pivot);
    window.modelDesk.getDocument().selection = { mode: 'object', nodeIds: [], vertexIds: [], edgeIds: [], faceIds: [] };
  });
  await page.keyboard.press('F8');  }

  if (want('11.555')) { /* 11.555 热盒（按住空格）+ 对象级编辑（复制 / 删除 / 隐藏） */
  await page.mouse.move(700, 430);
  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.keyboard.down(' ');
  await page.waitForTimeout(180);
  const readHb = () => page.evaluate(() => {
    const box = document.getElementById('mdHotbox');
    return {
      on: box.classList.contains('on'),
      mode: window.modelDesk.getState().selMode,
      zones: Array.from(box.querySelectorAll('.md-hb-zone')).map(function (z) {
        return {
          t: z.querySelector('b').textContent,
          items: Array.from(z.querySelectorAll('.md-hb-run')).map(function (b) {
            var row = b.parentNode;
            return b.querySelector('span').textContent + (row && row.classList.contains('off') ? '·占位' : '');
          })
        };
      }),
      core: (box.querySelector('.md-hb-core') || {}).textContent || ''
    };
  });
  const hbRows = await page.evaluate(() => {
    const box = document.getElementById('mdHotbox');
    return {
      rows: box.querySelectorAll('.md-hb-row').length,
      icons: box.querySelectorAll('.md-hb-ico svg').length,
      opts: box.querySelectorAll('.md-hb-opt').length
    };
  });
  check(hbRows.rows === hbRows.icons && hbRows.icons === hbRows.opts && hbRows.rows >= 24,
    '每行 = 图标 + 名字 + 右侧方框（一一对应）', JSON.stringify(hbRows));

  const hb = await readHb();
  check(hb.on && hb.zones.length === 4 && hb.zones[1].t === '对象操作',
    '热盒四区：组件模式 / 当前模式操作 / 工具 / 显示（对象模式下右区=对象操作）', JSON.stringify(hb.zones.map(function (z) { return z.t; })));
  check(hb.zones[1].items.indexOf('复制对象') === 0 && hb.zones[1].items.filter(function (x) { return /占位$/.test(x); }).length === 2 &&
    hb.zones[1].items.indexOf('隔离') > 0,
    '对象操作区：4 个真命令 + 2 个占位（分组/父子），隔离已接入', JSON.stringify(hb.zones[1].items));

  /* 在热盒里点「面」→ 不关热盒，右区应换成「面操作」那一层 */
  const faceHbBtn = await page.$('#mdHotbox [data-hb="n:3"]');
  const fhb = await faceHbBtn.boundingBox();
  await page.mouse.click(fhb.x + fhb.width / 2, fhb.y + fhb.height / 2);
  await page.waitForTimeout(220);
  const hbFace = await readHb();
  check(hbFace.on && hbFace.mode === 'face' && hbFace.zones[1].t === '面操作' &&
    hbFace.zones[1].items.indexOf('挤出') > 0 && hbFace.zones[1].items.indexOf('内插') > 0,
    '点「面」后热盒不关，右区自动换成「面操作」层（挤出/内插/删除面已接入）', JSON.stringify(hbFace.zones[1]));
  check(hbFace.zones[0].items.join(',') === '对象,顶点,边,面,UV 岛',
    '切层后组件模式区仍在（可继续换模式）', JSON.stringify(hbFace.zones[0].items));

  /* 回对象模式再测悬停执行 / 占位 */
  const objHbBtn = await page.$('#mdHotbox [data-hb="n:0"]');
  const ohb = await objHbBtn.boundingBox();
  await page.mouse.click(ohb.x + ohb.width / 2, ohb.y + ohb.height / 2);
  await page.waitForTimeout(200);

  /* 悬停「法线」后松开空格 → 应该执行 */
  const normHbBtn = await page.$('#mdHotbox [data-hb="w:2"]');
  const nhb = await normHbBtn.boundingBox();
  await page.mouse.move(nhb.x + nhb.width / 2, nhb.y + nhb.height / 2);
  await page.waitForTimeout(60);
  await page.keyboard.up(' ');
  await page.waitForTimeout(150);
  const shadeAfterHb = await page.evaluate(() => window.modelDesk.getState().shading);
  check(shadeAfterHb === 'normals', '热盒悬停「法线」后松手即执行', shadeAfterHb);

  /* 再开热盒点「线框叠加」：只切线框，着色模式保持不变 */
  await page.keyboard.down(' ');
  await page.waitForTimeout(150);
  const hbWireBtn = await page.$('#mdHotbox [data-hb="w:4"]');
  const hwb = await hbWireBtn.boundingBox();
  await page.mouse.move(hwb.x + hwb.width / 2, hwb.y + hwb.height / 2);
  await page.waitForTimeout(60);
  await page.keyboard.up(' ');
  await page.waitForTimeout(150);
  const hbWire = await page.evaluate(() => ({ shading: window.modelDesk.getState().shading, wire: window.modelDesk.getState().wireframe }));
  check(hbWire.shading === 'normals' && hbWire.wire === false,
    '热盒「线框叠加」只切线框，不改当前着色', JSON.stringify(hbWire));
  await page.evaluate(() => {
    const s = document.getElementById('mdShadeSel');
    s.value = 'shaded'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const c = document.getElementById('mdWireChk');
    c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
  });

  /* 占位项：点了只说明，不改文档 */
  await page.keyboard.down(' ');
  await page.waitForTimeout(150);
  const stubBtn = await page.$('#mdHotbox [data-hb="e:3"]');
  const sb2 = await stubBtn.boundingBox();
  await page.mouse.click(sb2.x + sb2.width / 2, sb2.y + sb2.height / 2);
  await page.waitForTimeout(150);
  const stubStatus = await page.evaluate(() => document.getElementById('mdStatus').textContent);
  check(/尚未接入/.test(stubStatus) && /B6/.test(stubStatus),
    '占位项点了只回「尚未接入 + 计划编号」', stubStatus);

  /* 对象编辑：复制 / 删除 / 隐藏 */
  await page.keyboard.press('Control+d');
  await page.waitForTimeout(250);
  const dup = await page.evaluate(() => ({ n: window.modelDesk.getState().nodeCount, m: window.modelDesk.getState().meshCount, names: window.modelDesk.getState().docNodes.map(function (x) { return x.name; }) }));
  check(dup.n === 2 && dup.m === 2, 'Ctrl+D 复制对象（节点与网格都各多一份）', JSON.stringify(dup.names));

  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  del = await page.evaluate(() => ({ n: window.modelDesk.getState().nodeCount, m: window.modelDesk.getState().meshCount }));
  check(del.n === 1 && del.m === 1, 'Delete 删除对象并回收网格', JSON.stringify(del));  }

  if (want('6.0i')) { /* 6.0i 多对象：新建=追加、跨对象点选、最后一个不许删 */
  await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    d.doc.name = '立方体';            // 让 nameIsAuto() 成立，创建后自动改名成「球体」
    return true;
  });
  await page.evaluate(() => { window.modelDesk.createPrimitive(); });
  await page.waitForTimeout(300);
  const multi = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), s = window.modelDesk.getState();
    return {
      n: s.nodeCount, scene: s.sceneObjects,
      names: s.docNodes.map(function (x) { return x.name; }),
      /* 新对象必须是独立网格（复制才是共享 meshRef 的实例） */
      freshMesh: s.docNodes[s.docNodes.length - 1].meshRef !== s.docNodes[0].meshRef,
      activeIdx: s.docNodes.map(function (x) { return x.id; }).indexOf(s.activeNodeId),
      faces: s.faces
    };
  });
  check(multi.n === 2 && multi.scene === 2 && multi.freshMesh &&
    multi.names[0] === '立方体' && multi.activeIdx === 1,
    '新建基础体 = 追加第二个对象（独立网格 + 两个 pivot，激活切到新对象）', JSON.stringify(multi));

  /* 点另一个对象（立方体）→ 激活切换 */
  const otherPt = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    const r = d.canvas.getBoundingClientRect();
    const cube = d.pivots[d.doc.nodes[0].id];
    const v = new THREE.Vector3(0, 0, 0.5).applyMatrix4(cube.matrixWorld).project(d.camera);
    return { x: r.left + (v.x * .5 + .5) * r.width, y: r.top + (-v.y * .5 + .5) * r.height };
  });
  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.keyboard.press('F8');
  await page.mouse.click(otherPt.x, otherPt.y);
  await page.waitForTimeout(250);
  const pickOther = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { idx: s.docNodes.map(function (x) { return x.id; }).indexOf(s.activeNodeId), faces: s.faces };
  });
  check(pickOther.idx === 0 && pickOther.faces === 6,
    '对象模式点另一个对象 → 切成激活（统计跟着换成 6 面立方体）', JSON.stringify(pickOther));

  /* Delete 删掉的是「球体」（原激活对象），不是被点中的立方体 */
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  const delOne = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { n: s.nodeCount, scene: s.sceneObjects, names: s.docNodes.map(function (x) { return x.name; }) };
  });
  check(delOne.n === 1 && delOne.scene === 1 && delOne.names[0] === '立方体',
    'Delete 后场景真的只剩立方体（渲染层同步回收）', JSON.stringify(delOne));

  /* 最后一个对象也能删：场景变空是合法状态，渲染层跟着清空，Ctrl+Z 还能整份回来 */
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  const delLast = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { n: s.nodeCount, scene: s.sceneObjects, faces: s.faces, status: s.status };
  });
  check(delLast.n === 0 && delLast.scene === 0 && delLast.faces === 0 && /场景已空/.test(delLast.status),
    '最后一个对象可以删除，场景变空（渲染层同步清掉）', JSON.stringify(delLast));

  /* 空场景也要能导出（保存时 currentGLB 不再因为「没有网格」直接抛错） */
  const emptyGlb = await page.evaluate(async () => {
    try {
      const buf = await window.modelDesk.exportBytes();
      return { ok: true, bytes: buf.byteLength || buf.length };
    } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
  });
  check(emptyGlb.ok && emptyGlb.bytes > 0,
    '空场景能导出 GLB（保存链路不再抛「还没有网格」）', JSON.stringify(emptyGlb));

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(350);
  const undel = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { n: s.nodeCount, scene: s.sceneObjects, faces: s.faces, names: s.docNodes.map(x => x.name) };
  });
  check(undel.n === 1 && undel.scene === 1 && undel.faces === 6,
    '撤销删除：对象与网格一起回来', JSON.stringify(undel));

  /* 空场景里再从「新建」加对象：不能因为文档没有激活节点就卡住 */
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  await page.evaluate(() => window.modelDesk.createPrimitive());
  await page.waitForTimeout(350);
  const fromEmpty = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { n: s.nodeCount, scene: s.sceneObjects, faces: s.faces };
  });
  check(fromEmpty.n === 1 && fromEmpty.scene === 1 && fromEmpty.faces > 0,
    '空场景里「新建」能重新加对象', JSON.stringify(fromEmpty));

  /* 回到「立方体」单对象：撤销这次新建，再撤销删除，后续用例状态就绪 */
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  const backToCube = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { n: s.nodeCount, faces: s.faces, names: s.docNodes.map(x => x.name) };
  });
  check(backToCube.n === 1 && backToCube.faces === 6 && /立方体/.test(backToCube.names[0]),
    '两次撤销回到「立方体」单对象', JSON.stringify(backToCube));

  /* B2b 大纲层级：行数 = 假节点 + 真节点，点行 = 换激活对象 */
  await page.evaluate(() => window.modelDesk.createPrimitive('sphere'));
  await page.waitForTimeout(350);
  const outTwo = await page.evaluate(() => window.modelDesk.getState().outline);
  check(outTwo.real === 2 && outTwo.fake === 6 && outTwo.rows === 8,
    '大纲两行真节点（+6 行 Maya 默认假节点）', JSON.stringify(outTwo));
  check(outTwo.count === '2 个对象', '大纲角标 = 真节点数', outTwo.count);

  /* 每行面数是「该节点自己的」，不是激活对象的 */
  const outFaces = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('#mdOutlineList .md-part-row[data-md-node] em')).map(function (e) {
      return e.textContent.trim();
    });
  });
  const f0 = parseInt(outFaces[0], 10), f1 = parseInt(outFaces[1], 10);
  check(outFaces.length === 2 && f0 === 6 && f1 > 100 && f0 !== f1,
    '每行面数是该节点自己的（立方体 ' + f0 + ' / 球 ' + f1 + '）', JSON.stringify(outFaces));

  /* 点第一行（立方体）→ 激活切过去 */
  const row0id = await page.evaluate(() => {
    return document.querySelector('#mdOutlineList .md-part-row[data-md-node]').getAttribute('data-md-node');
  });
  await page.click('#mdOutlineList .md-part-row[data-md-node="' + row0id + '"]');
  await page.waitForTimeout(250);
  const outPick = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { sel: s.outline.sel, active: s.docNodes.map(function (x) { return x.id; }).indexOf(s.activeNodeId) };
  });
  check(outPick.active === 0 && /立方体/.test(outPick.sel),
    '点大纲第一行 → 激活切到立方体（行高亮跟着走）', JSON.stringify(outPick));

  /* 用 API 切到第二个对象 */
  const outApi = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    const id = s.docNodes[1].id;
    window.modelDesk.selectNodeById(id);
    return { sel: window.modelDesk.getState().outline.sel, active: window.modelDesk.getState().activeNodeId === id };
  });
  check(outApi.active === true, 'selectNodeById 切激活（大纲与视口同一入口）', JSON.stringify(outApi));

  /* 隐藏其中一个 → 行标 off */
  const outHide = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    const id = s.docNodes[1].id;
    window.modelDesk.getDocument().nodes.filter(function (n) { return n.id === id; })[0].visible = false;
    window.modelDesk.selectNodeById(s.docNodes[0].id);
    window.modelDesk.selectNodeById(id);
    return window.modelDesk.getState().outline;
  });
  check(outHide.off === 1, '隐藏的对象在大纲里标 off（压暗 + 划线）', JSON.stringify(outHide));

  /* 清回一个立方体（后面框选/套索/M5 都假设单个立方体、6 面、8 顶点） */
  await page.evaluate(() => {
    const doc = window.modelDesk.getDocument();
    const sphere = doc.nodes.filter(function (n) { return n.name !== '立方体'; })[0];
    if (sphere) window.modelDesk.selectNodeById(sphere.id);
  });
  await page.waitForTimeout(150);
  await page.keyboard.press('Delete');        /* 删掉球体 */
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const doc = window.modelDesk.getDocument();
    const cube = doc.nodes[0];
    window.modelDesk.selectNodeById(cube.id);
    cube.visible = true;
    window.modelDesk.reselect();
    window.modelDesk.selectNodeById(cube.id);
  });
  await page.waitForTimeout(150);
  const outBack = await page.evaluate(() => window.modelDesk.getState());
  check(outBack.nodeCount === 1 && outBack.outline.real === 1 && outBack.nodeVisible === true &&
    outBack.docNodes[0].name === '立方体',
    '大纲收回到 1 行真节点（立方体、可见）', JSON.stringify({ o: outBack.outline, v: outBack.nodeVisible, n: outBack.docNodes }));

  /* B2c 大纲：多选 → 导出所选 / 保存场景；右键对象 → 重命名 */
  await page.evaluate(() => window.modelDesk.createPrimitive('sphere'));
  await page.waitForTimeout(350);
  const osIds = await page.evaluate(() => window.modelDesk.getDocument().nodes.map(function (n) { return n.id; }));
  await page.click('#mdOutlineList .md-part-row[data-md-node="' + osIds[0] + '"]');
  await page.click('#mdOutlineList .md-part-row[data-md-node="' + osIds[1] + '"]', { modifiers: ['Control'] });
  await page.waitForTimeout(150);
  const osMulti = await page.evaluate(() => {
    const sel = window.modelDesk.getDocument().selection.nodeIds;
    const bar = document.querySelector('#mdOutlineList .md-oselops');
    const b = bar && bar.querySelector('[data-md-act="osel-export"]');
    return {
      n: sel.length,
      txt: b ? b.textContent.trim() : '',
      disabled: b ? b.disabled : true,
      hasSave: !!(bar && bar.querySelector('[data-md-act="save"]'))
    };
  });
  check(osMulti.n === 2 && !osMulti.disabled && /2/.test(osMulti.txt) && osMulti.hasSave,
    '大纲 Ctrl 点按多选两个对象，选择条显示所选项数并可保存场景', JSON.stringify(osMulti));

  /* 大纲类别筛选（新 UI）：网格只留对象行、视图只留内置行、全部还原。
   * 只改显示，不动选择集。 */
  const catPick = async (cat) => {
    await page.click('#mdOutlineFilters [data-md-ocat="' + cat + '"]');
    await page.waitForTimeout(120);
    return page.evaluate(() => {
      const list = document.getElementById('mdOutlineList');
      const on = document.querySelector('#mdOutlineFilters .md-ol-chip.on');
      return {
        on: on ? on.dataset.mdOcat : '',
        rows: list.querySelectorAll('.md-part-row[data-md-node]').length,
        fake: list.querySelectorAll('.md-part-row.fake').length
      };
    });
  };
  const catMesh = await catPick('mesh');
  const catView = await catPick('view');
  const catAll = await catPick('all');
  check(catMesh.on === 'mesh' && catMesh.fake === 0 && catMesh.rows === 2 &&
    catView.on === 'view' && catView.rows === 0 && catView.fake === 6 &&
    catAll.rows === 2 && catAll.fake === 6,
    '大纲类别筛选：网格只留对象、视图只留内置视图 / 集、全部还原',
    JSON.stringify({ catMesh, catView, catAll }));

  const selExp = await page.evaluate(async () => {
    const G = window.SeedGLB, S = window.SeedModel.Scene;
    const ids = window.modelDesk.getDocument().selection.nodeIds.slice();
    const a = await window.modelDesk.exportSelectionBytes(ids);
    const v = S.validate(G.readSeedModel(G.fromDataURL(a.dataURL)));
    /* 泄漏检查：只导 1 个之后，整场景导出必须仍是 2 个（按 GLB 里的 mesh 数比对） */
    const one = await window.modelDesk.exportSelectionBytes([ids[0]]);
    const full = await window.modelDesk.exportBytes();
    function meshes(buf) {
      try { return ((G.readJson(buf) || {}).meshes || []).length; } catch (e) { return -1; }
    }
    return {
      ids: ids.length,
      ok: v.ok,
      nodes: v.doc ? v.doc.nodes.length : 0,
      meshes: v.doc ? Object.keys(v.doc.meshes).length : 0,
      levels: v.doc ? (v.doc.levels || []).length : -1,
      name: v.doc ? v.doc.name : '',
      oneMeshes: meshes(one.buffer),
      selMeshes: meshes(a.buffer),
      fullMeshes: meshes(full)
    };
  });
  check(selExp.ids === 2 && selExp.ok && selExp.nodes === 2 && selExp.meshes === 2,
    '导出所选：往返后只有选中的 2 个对象（网格按引用回收）', JSON.stringify(selExp));
  check(selExp.levels === 0 && /_所选$/.test(selExp.name || ''),
    '导出所选：不带关卡结构，文档名标「所选」', JSON.stringify({ levels: selExp.levels, name: selExp.name }));
  check(selExp.oneMeshes === 1 && selExp.selMeshes === selExp.fullMeshes && selExp.fullMeshes >= 2,
    '导出所选不污染整场景导出（allowlist 用后复位）',
    JSON.stringify({ one: selExp.oneMeshes, sel: selExp.selMeshes, full: selExp.fullMeshes }));

  /* 大纲行内「眼睛」按钮：隐藏 → 行变 .off，再点一次恢复可见 */
  const eyeId = osIds[0];
  await page.click('#mdOutlineList .md-oe[data-md-oe="' + eyeId + '"]');
  await page.waitForTimeout(180);
  const eyeOff = await page.evaluate(function (id) {
    const n = window.modelDesk.getDocument().nodes.filter(function (x) { return x.id === id; })[0] || {};
    const row = document.querySelector('#mdOutlineList .md-part-row[data-md-node="' + id + '"]');
    return { v: n.visible !== false, off: !!(row && row.classList.contains('off')) };
  }, eyeId);
  await page.click('#mdOutlineList .md-oe[data-md-oe="' + eyeId + '"]');
  await page.waitForTimeout(180);
  const eyeOn = await page.evaluate(function (id) {
    const n = window.modelDesk.getDocument().nodes.filter(function (x) { return x.id === id; })[0] || {};
    return n.visible !== false;
  }, eyeId);
  check(eyeOff.v === false && eyeOff.off && eyeOn === true,
    '大纲行内眼睛按钮切换可见性（行状态同步，再点恢复）', JSON.stringify({ off: eyeOff, on: eyeOn }));

  /* 右键第一行：菜单弹出 → 重命名（行内编辑，不再依赖 window.prompt。
   * Electron 没有 prompt，旧实现会静默失败，所以这里必须验证真的出现了输入框） */
  const ctxRowId = await page.evaluate(() => window.modelDesk.getDocument().nodes[0].id);
  await page.click('#mdOutlineList .md-part-row[data-md-node="' + ctxRowId + '"]', { button: 'right' });
  await page.waitForTimeout(150);
  const ctxUi = await page.evaluate(() => {
    const m = document.getElementById('mdCtxMenu');
    return { open: !!m, items: m ? Array.from(m.querySelectorAll('[data-md-ctx]')).map(function (b) { return b.dataset.mdCtx; }) : [] };
  });
  await page.click('#mdCtxMenu [data-md-ctx="rename"]');
  await page.waitForTimeout(150);
  const renameInput = await page.$('#mdOutlineList .md-orename');
  const inlineOpen = !!renameInput;
  if (renameInput) { await renameInput.fill('主体'); await renameInput.press('Enter'); }
  await page.waitForTimeout(250);
  renamed = await page.evaluate(function (id) {
    const doc = window.modelDesk.getDocument();
    const row = document.querySelector('#mdOutlineList .md-part-row[data-md-node="' + id + '"]');
    return {
      name: (doc.nodes.filter(function (n) { return n.id === id; })[0] || {}).name,
      row: row ? row.querySelector('.md-part-id').textContent : '',
      menuGone: !document.getElementById('mdCtxMenu'),
      docName: doc.name
    };
  }, ctxRowId);
  check(ctxUi.open && ctxUi.items.join(',') === 'rename,export',
    '右键大纲对象弹出菜单（重命名 / 导出所选）', JSON.stringify(ctxUi));
  check(inlineOpen && renamed.name === '主体' && renamed.row === '主体' && renamed.menuGone && renamed.docName !== '主体',
    '右键重命行走行内编辑（不依赖 window.prompt，大纲同步且不动文档名）',
    JSON.stringify({ inlineOpen, renamed: renamed }));

  /* Esc 收起右键菜单 */
  await page.click('#mdOutlineList .md-part-row[data-md-node="' + ctxRowId + '"]', { button: 'right' });
  await page.waitForTimeout(120);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  const ctxEsc = await page.evaluate(() => !document.getElementById('mdCtxMenu'));
  check(ctxEsc, 'Esc 收起大纲右键菜单', '');

  /* 收尾：删掉球、把立方体名字还原（后面的用例假设单立方体） */
  await page.evaluate(() => {
    const doc = window.modelDesk.getDocument();
    const sphere = doc.nodes.filter(function (n) { return n.name !== '主体'; })[0];
    if (sphere) window.modelDesk.selectNodeById(sphere.id);
  });
  await page.waitForTimeout(150);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  const osClean = await page.evaluate(() => {
    const doc = window.modelDesk.getDocument();
    const id = doc.nodes[0] && doc.nodes[0].id;
    const ok = id ? window.modelDesk.renameNode(id, '立方体') : false;
    return { ok: ok, n: doc.nodes.length, name: doc.nodes[0] && doc.nodes[0].name };
  });
  check(osClean.ok && osClean.n === 1 && osClean.name === '立方体',
    '重命名 API 独立于文档名，收尾空间回到单立方体', JSON.stringify(osClean));

  await page.keyboard.press('h');
  await page.waitForTimeout(250);
  const hid = await page.evaluate(() => {
    window.modelDesk.reselect();
    return { v: window.modelDesk.getState().nodeVisible, pv: window.modelDesk.__debug().pivot.visible };
  });
  check(hid.v === false && hid.pv === false, 'H 隐藏对象（数据与视口同步）', JSON.stringify(hid));
  await page.keyboard.press('h');
  await page.waitForTimeout(250);
  await page.evaluate(() => window.modelDesk.reselect());  }

  if (want('11.5555')) { /* 11.5555 右侧方框 → 参数面板（Maya 的 option box） */
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('F8');
  await page.keyboard.up(' ');
  await page.waitForTimeout(80);
  await page.mouse.move(700, 430);
  await page.keyboard.down(' ');
  await page.waitForTimeout(150);
  const optCopy = await page.$('#mdHotbox [data-opt="e:0"]');
  const oc = await optCopy.boundingBox();
  await page.mouse.click(oc.x + oc.width / 2, oc.y + oc.height / 2);
  await page.waitForTimeout(200);
  const pnlCopy = await page.evaluate(() => {
    const el = document.getElementById('mdHbPanel');
    if (!el) return null;
    return {
      title: el.querySelector('b').textContent,
      fields: Array.from(el.querySelectorAll('.md-hbp-row')).map(function (r) {
        return r.querySelector('span').textContent + '=' + r.querySelector('input').value + (r.querySelector('input').disabled ? '·锁' : '');
      }),
      apply: !el.querySelector('.md-hbp-apply').disabled
    };
  });
  check(pnlCopy && pnlCopy.title === '复制对象' && pnlCopy.fields.length === 2 &&
    pnlCopy.fields[0].indexOf('数量=1') === 0 && pnlCopy.apply,
    '点「复制对象」的方框 → 参数面板（数量 / 偏移 可改）', JSON.stringify(pnlCopy));

  await page.fill('#mdHbPanel [data-hbp="0"]', '2');
  await page.click('#mdHbPanel .md-hbp-apply');
  await page.waitForTimeout(300);
  const dup2 = await page.evaluate(() => window.modelDesk.getState().nodeCount);
  check(dup2 === 3, '面板里填数量 2 → 真的多出两份', '节点数 ' + dup2);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  const backToOne = await page.evaluate(() => window.modelDesk.getState().nodeCount);
  check(backToOne === 1, '删回一个对象（收尾）', '节点数 ' + backToOne);

  /* 占位算子的面板：参数灰显 + 应用禁用 + 写明计划编号 */
  await page.keyboard.press('F11');
  await page.keyboard.up(' ');
  await page.waitForTimeout(80);
  await page.mouse.move(700, 430);
  await page.keyboard.down(' ');
  await page.waitForTimeout(180);
  const optEx = await page.$('#mdHotbox [data-opt="e:1"]');
  const oe = await optEx.boundingBox();
  await page.mouse.click(oe.x + oe.width / 2, oe.y + oe.height / 2);
  await page.waitForTimeout(200);
  const pnlEx = await page.evaluate(() => {
    const el = document.getElementById('mdHbPanel');
    if (!el) return null;
    return {
      title: el.querySelector('b').textContent,
      locked: Array.from(el.querySelectorAll('.md-hbp-row input')).filter(function (i) { return i.disabled; }).length,
      apply: !el.querySelector('.md-hbp-apply').disabled,
      note: (el.querySelector('.md-hbp-note') || {}).textContent || ''
    };
  });
  check(pnlEx && pnlEx.title === '挤出' && pnlEx.locked === 0 && pnlEx.apply === true,
    '已接入算子的参数面板：参数可调 + 应用可用', JSON.stringify(pnlEx));
  await page.evaluate(() => { const x = document.querySelector('#mdHbPanel [data-hbp-act="close"]'); if (x) x.click(); });
  await page.keyboard.up(' ');
  await page.keyboard.press('F8');  }

  if (want('11.56')) { /* 11.56 组件变换：手柄挂到「选中组件的中心」，位移经世界→局部换算写回顶点 */
  /* 前面多对象块把激活对象删到只剩「立方体」（可能被复制面板改过位置）。
   * 这里不靠点选（容易点到别的对象），直接选中「当前激活网格」的第一个顶点。 */
  const compInfo = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    d.gizmo.setTarget(null);                     // 先摘手柄，免得点顶点时先点到箭头
    const mesh = window.SeedModel.Scene.getMesh(d.doc);
    const corner = new THREE.Vector3(mesh.positions[0], mesh.positions[1], mesh.positions[2]);
    /* 清掉旧选择，按 ID 选中第一个顶点（ID 稳定，不随重建变） */
    const doc = d.doc;
    doc.selection = {
      mode: 'vertex', nodeIds: [doc.activeNodeId],
      vertexIds: [mesh.vertexIds ? mesh.vertexIds[0] : 0], edgeIds: [], faceIds: []
    };
    window.modelDesk.reselect();
    return {
      expect: corner.clone().applyMatrix4(d.pivot.matrixWorld).toArray().map(function (n) { return +n.toFixed(2); })
    };
  });
  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.keyboard.press('F9');
  await page.waitForTimeout(150);
  const compTarget = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    const m = window.SeedModel.Scene.getMesh(d.doc);
    const expect = new THREE.Vector3(m.positions[0], m.positions[1], m.positions[2])
      .applyMatrix4(d.pivot.matrixWorld).toArray().map(function (n) { return +n.toFixed(2); });
    return {
      name: d.gizmo.target && d.gizmo.target.name,
      pivot: d.pivot && d.pivot.name,
      pos: d.gizmo.target ? d.gizmo.target.position.toArray().map(function (n) { return +n.toFixed(2); }) : null,
      expect: expect,
      sel: window.modelDesk.getState().selVertex
    };
  });
  check(compTarget.name === 'comp-pivot' && compTarget.sel === 1 &&
    Math.abs(compTarget.pos[0] - compTarget.expect[0]) < 0.02 &&
    Math.abs(compTarget.pos[1] - compTarget.expect[1]) < 0.02 &&
    Math.abs(compTarget.pos[2] - compTarget.expect[2]) < 0.02,
    '选中顶点后手柄挂到组件中心（世界坐标 = 顶点世界坐标）', JSON.stringify(compTarget));

  /* 把对象绕 Y 转 45°，模拟手柄按世界 X 平移 0.3：世界位移必须是 (0.3,0,0)，局部则被旋转回去 */
  const compDrag = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    d.pivot.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
    d.pivot.updateMatrixWorld(true);
    const m = window.SeedModel.Scene.getMesh(d.doc);
    const wb = new THREE.Vector3(m.positions[0], m.positions[1], m.positions[2]).applyMatrix4(d.pivot.matrixWorld).toArray();
    const lb = [m.positions[0], m.positions[1], m.positions[2]];
    d.gizmo.onStart({ mode: 'translate', axis: 'x' });
    d.compPivot.position.x += 0.3;
    d.compPivot.updateMatrixWorld(true);
    d.gizmo.onChange();
    const wa = new THREE.Vector3(m.positions[0], m.positions[1], m.positions[2]).applyMatrix4(d.pivot.matrixWorld).toArray();
    const la = [m.positions[0], m.positions[1], m.positions[2]];
    d.gizmo.onEnd({ mode: 'translate', axis: 'x', changed: true });
    return {
      dw: [wa[0] - wb[0], wa[1] - wb[1], wa[2] - wb[2]].map(function (n) { return +n.toFixed(3); }),
      dl: [la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]].map(function (n) { return +n.toFixed(3); }),
      undo: window.modelDesk.getState().undo
    };
  });
  check(Math.abs(compDrag.dw[0] - 0.3) < 0.01 && Math.abs(compDrag.dw[1]) < 0.01 && Math.abs(compDrag.dw[2]) < 0.01,
    '世界 X 拖动 → 顶点世界位移正好沿 X（旋转对象也对）', JSON.stringify(compDrag.dw));
  check(Math.abs(compDrag.dl[0] - 0.212) < 0.02 && Math.abs(compDrag.dl[2] - 0.212) < 0.02,
    '局部坐标按对象旋转反算（0.3/√2 ≈ 0.212）', JSON.stringify(compDrag.dl));
  check(compDrag.undo >= 1, '组件变换记一条历史', String(compDrag.undo));

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(200);
  const compUndo = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    return { q: d.pivot.quaternion.toArray().map(function (n) { return +n.toFixed(3); }), undo: window.modelDesk.getState().undo };
  });
  check(compUndo.q[1] > 0.3 || Math.abs(compUndo.q[1]) < 0.01, '撤销回到拖动前（历史可回滚）', JSON.stringify(compUndo));

  await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    d.pivot.quaternion.set(0, 0, 0, 1);
    d.pivot.updateMatrixWorld(true);
    window.modelDesk.getDocument().selection = { mode: 'object', nodeIds: [], vertexIds: [], edgeIds: [], faceIds: [] };
  });
  await page.keyboard.press('F8');  }

  if (want('11.57')) { /* 11.57 左侧工具条：选择 / 套索 / 绘制选择 / 移动 / 旋转 / 缩放 */
  const toolInfo = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.md-tool[data-md-tool]'));
    return { ids: btns.map(function (b) { return b.dataset.mdTool; }), svgs: btns.filter(function (b) { return !!b.querySelector('svg'); }).length };
  });
  check(toolInfo.ids.join(',') === 'select,lasso,paint,move,rotate,scale' && toolInfo.svgs === 6,
    '左侧竖条六个工具（内联 SVG 图标）', toolInfo.ids.join(','));

  /* 与绘画模式同一套外观：图标下方是名称 + 快捷键小字，列宽与 .md-paintrail 对齐 */
  const toolLabels = await page.evaluate(() => {
    const strip = document.querySelector('.md-strip'), btns = Array.from(document.querySelectorAll('.md-tool[data-md-tool]'));
    const sr = strip.getBoundingClientRect();
    const first = btns[0], br = first.getBoundingClientRect();
    const name = first.querySelector('.md-toolname');
    return {
      stripW: Math.round(sr.width), btnW: Math.round(br.width), btnH: Math.round(br.height),
      nameTop: name ? Math.round(name.getBoundingClientRect().top - br.top) : -1,
      items: btns.map(b => ({
        id: b.dataset.mdTool,
        text: ((b.querySelector('.md-toolname') || {}).textContent || '').trim(),
        kbd: ((b.querySelector('.md-toolname kbd') || {}).textContent || '').trim()
      }))
    };
  });
  const kbdOf = {};
  toolLabels.items.forEach(t => { kbdOf[t.id] = t.kbd; });
  check(toolLabels.items.every(t => t.text.length >= 2) && kbdOf.select === 'Q' && kbdOf.move === 'W' &&
    kbdOf.rotate === 'E' && kbdOf.scale === 'R',
    '建模工具条：名称 + 快捷键小字在图标下方', JSON.stringify(toolLabels.items));
  check(toolLabels.stripW === 56 && toolLabels.btnW === 48 && toolLabels.btnH === 40 &&
    toolLabels.nameTop > 18,
    '建模 / 绘画左侧栏同宽同按钮尺寸，切换不跳宽',
    JSON.stringify({ stripW: toolLabels.stripW, btn: toolLabels.btnW + '×' + toolLabels.btnH, nameTop: toolLabels.nameTop }));

  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.click('.md-tool[data-md-tool="lasso"]');
  const toolSel = await page.evaluate(() => ({ tool: window.modelDesk.getState().tool, on: document.querySelector('.md-tool.on').dataset.mdTool }));
  check(toolSel.tool === 'lasso' && toolSel.on === 'lasso', '点图标切到套索且高亮同步', JSON.stringify(toolSel));

  await page.click('.md-tool[data-md-tool="rotate"]');
  const toolRot = await page.evaluate(() => ({ tool: window.modelDesk.getState().tool, gizmo: window.modelDesk.getState().gizmoMode }));
  check(toolRot.tool === 'rotate' && toolRot.gizmo === 'rotate', '旋转工具同时切换手柄模式', JSON.stringify(toolRot));

  const boxPts = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), THREE = window.THREE;
    const r = d.canvas.getBoundingClientRect();
    const proj = function (x, y, z) {
      const v = new THREE.Vector3(x, y, z).applyMatrix4(d.pivot.matrixWorld).project(d.camera);
      return { x: r.left + (v.x * .5 + .5) * r.width, y: r.top + (-v.y * .5 + .5) * r.height };
    };
    const c = [];
    [-0.5, 0.5].forEach(function (x) { [-0.5, 0.5].forEach(function (y) { [-0.5, 0.5].forEach(function (z) { c.push(proj(x, y, z)); }); }); });
    const xs = c.map(function (q) { return q.x; }), ys = c.map(function (q) { return q.y; });
    d.gizmo.setTarget(null);
    return { x1: Math.min.apply(null, xs) - 30, y1: Math.min.apply(null, ys) - 30, x2: Math.max.apply(null, xs) + 30, y2: Math.max.apply(null, ys) + 30 };
  });
  /* 框选：顶点模式下框住整个立方体 → 8 个顶点全中 */
  await page.click('.md-tool[data-md-tool="select"]');
  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.keyboard.press('F9');
  await page.mouse.move(boxPts.x1, boxPts.y1);
  await page.mouse.down();
  await page.mouse.move(boxPts.x2, boxPts.y2, { steps: 6 });
  const lassoCls = await page.evaluate(() => document.getElementById('mdGest').className);
  await page.mouse.up();
  const boxN = await page.evaluate(() => window.modelDesk.getState().selVertex);
  check(boxN === 8 && lassoCls.indexOf('box') >= 0, '选择工具拖动 = 框选，框住整块选中 8 个顶点',
    '选中 ' + boxN + ' · 覆盖层 ' + lassoCls);

  /* 套索：同样的矩形，但用自由手画一圈 */
  await page.keyboard.press('F10');
  await page.keyboard.press('F9');
  await page.click('.md-tool[data-md-tool="lasso"]');
  await page.mouse.move(boxPts.x1, boxPts.y1);
  await page.mouse.down();
  await page.mouse.move(boxPts.x2, boxPts.y1, { steps: 4 });
  await page.mouse.move(boxPts.x2, boxPts.y2, { steps: 4 });
  await page.mouse.move(boxPts.x1, boxPts.y2, { steps: 4 });
  await page.mouse.move(boxPts.x1, boxPts.y1, { steps: 4 });
  await page.mouse.up();
  const lassoN = await page.evaluate(() => window.modelDesk.getState().selVertex);
  check(lassoN === 8, '套索圈住整块也选中 8 个顶点', String(lassoN));

  /* 绘制选择：沿顶沿刷一道，至少刷到顶点 */
  await page.keyboard.press('F10');
  await page.keyboard.press('F9');
  await page.click('.md-tool[data-md-tool="paint"]');
  await page.mouse.move(boxPts.x1, boxPts.y1 + 30);
  await page.mouse.down();
  for (let i = 0; i <= 12; i++) {
    await page.mouse.move(boxPts.x1 + i * ((boxPts.x2 - boxPts.x1) / 12), boxPts.y1 + 30);
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
  const paintN = await page.evaluate(() => window.modelDesk.getState().selVertex);
  check(paintN > 0, '绘制选择刷过的范围进选择集', String(paintN));

  await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    d.gizmo.setTarget(d.pivot);
    window.modelDesk.getDocument().selection = { mode: 'object', nodeIds: [], vertexIds: [], edgeIds: [], faceIds: [] };
  });
  await page.click('.md-tool[data-md-tool="select"]');
  await page.keyboard.press('F8');  }

  if (want('11.58')) { /* 11.58 建模工具箱的模式条：五个图标 + 当前模式回显 */
  const modeBtns = await page.evaluate(() => Array.from(document.querySelectorAll('.md-mode[data-md-selmode]')).map(function (b) { return b.dataset.mdSelmode; }));
  check(modeBtns.join(',') === 'object,vertex,edge,face,island', '工具箱模式条五个图标（对象/点/边/面/UV 岛）', modeBtns.join(','));

  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.click('.md-mode[data-md-selmode="face"]');
  m1 = await page.evaluate(() => ({
    mode: window.modelDesk.getState().selMode,
    on: document.querySelector('.md-mode.on').dataset.mdSelmode,
    header: document.getElementById('mdTbMode').textContent,
    hint: document.getElementById('mdModeHint').textContent,
    tab: document.querySelector('.md-tbtab.on').textContent
  }));
  check(m1.mode === 'face' && m1.on === 'face' && m1.header === '面' && /F11/.test(m1.hint) && m1.tab === '多组件',
    '点面图标：模式/高亮/标题/提示/页签同步', JSON.stringify(m1));

  await page.keyboard.press('F12');
  m2 = await page.evaluate(() => ({
    mode: window.modelDesk.getState().selMode,
    on: document.querySelector('.md-mode.on').dataset.mdSelmode,
    header: document.getElementById('mdTbMode').textContent
  }));
  check(m2.mode === 'island' && m2.on === 'island' && m2.header === 'UV 岛', 'F12 切 UV 岛时模式条跟着走', JSON.stringify(m2));

  await page.click('.md-tbtab[data-md-tbtab="object"]');
  const m3 = await page.evaluate(() => ({ mode: window.modelDesk.getState().selMode, tab: document.querySelector('.md-tbtab.on').textContent }));
  check(m3.mode === 'object' && m3.tab === '对象', '「对象」页签回到对象模式', JSON.stringify(m3));  }

  if (want('11.6')) { /* 11.6 M5 基础体：工具箱 → 面板 → 创建 → 撤销 */
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    document.getElementById('mdCube').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  await page.waitForTimeout(200);
  await page.click('#mdToolbox button[data-md-prim="sphere"]');
  await page.waitForTimeout(120);
  const dlg = await page.evaluate(() => ({
    on: document.querySelector('.md-overlay').className.indexOf('on') >= 0,
    tab: (document.querySelector('.md-prim-tab.on') || {}).textContent,
    fields: document.querySelectorAll('[data-md-psize]').length,
    seg: !!document.querySelector('[data-md-pseg]')
  }));
  check(dlg.on && dlg.tab === '球体' && dlg.fields === 3 && dlg.seg, '工具箱图标打开基础体面板', JSON.stringify(dlg));

  /* 先清成单个立方体（前面复制面板可能留下副本） */
  await page.evaluate(() => {
    /* 直接删到只剩 1 个，再统一改名 + 显式可见 */
    const desk = window.modelDesk;
    const doc = desk.getDocument();
    while (doc.nodes.length > 1) {
      const extra = doc.nodes[doc.nodes.length - 1];
      desk.selectNodeById(extra.id);
      doc.nodes.pop();
      desk.reselect();
    }
    const cube = doc.nodes[0];
    cube.name = '立方体';
    cube.visible = true;
    doc.name = '立方体';
    desk.reselect();
    desk.selectNodeById(cube.id);
  });
  await page.waitForTimeout(250);
  const m5Base = await page.evaluate(() => window.modelDesk.getState());
  check(m5Base.nodeCount === 1 && m5Base.docNodes[0].name === '立方体' && m5Base.faces === 6,
    'M5 起点：单个立方体（6 面）', JSON.stringify(m5Base.docNodes) + ' / ' + m5Base.faces + ' 面');

  await page.fill('[data-md-pseg]', '24');
  const beforeM5 = await page.evaluate(() => window.modelDesk.getState());
  await page.click('[data-md-act="prim-create"]');
  await page.waitForTimeout(260);
  const m5 = await page.evaluate(() => ({ s: window.modelDesk.getState(), name: window.modelDesk.getDocument().name }));
  check(m5.s.nodeCount === 2 && m5.s.docNodes.length === 2 &&
    m5.s.docNodes[0].name === '立方体' && m5.s.docNodes[1].name === '球体' && m5.s.faces > 300,
    '创建球体 = 追加第二个对象（' + m5.s.faces + ' 面 + 自动改名）',
    JSON.stringify(m5.s.docNodes) + ' / 激活 ' + m5.s.faces + ' 面');
  check(m5.s.undo === beforeM5.undo + 1, '新建基础体只记一条历史', beforeM5.undo + ' → ' + m5.s.undo);

  /* 纹理生成的目标对象 = 选中的对象（不是残留的激活对象）：
   * 人为把 activeNodeId 错位成球体，选中立方体后点开「纹理生成」，
   * ① 预览标题与 ③ 上传标题都必须立刻指向立方体，激活对象也被对齐回来。 */
  const rvTarget = await page.evaluate(async () => {
    const desk = window.modelDesk;
    const doc = desk.getDocument();
    const cube = doc.nodes[0], ball = doc.nodes[1];
    desk.selectNodeById(cube.id, 'replace');
    doc.activeNodeId = ball.id;                       /* 造出「选中立方体、激活球体」 */
    document.querySelector('.md-pdock-b[data-md-page="render"]').click();
    await new Promise(r => setTimeout(r, 500));
    const h1 = (document.querySelector('[data-md-tx-step="1"] .md-tx-hint') || {}).textContent || '';
    const h3 = (document.querySelector('[data-md-tx-step="3"] .md-tx-hint') || {}).textContent || '';
    return { h1: h1.trim(), h3: h3.trim(), active: desk.getDocument().activeNodeId, cubeId: cube.id };
  });
  check(/立方体/.test(rvTarget.h1) && /立方体/.test(rvTarget.h3) && rvTarget.active === rvTarget.cubeId,
    '纹理生成只认选中的对象（①/③ 标题指向立方体，激活对象被对齐）', JSON.stringify(rvTarget));
  await page.evaluate(() => {
    const b = document.querySelector('.md-pdock-b[data-md-page="object"]');
    if (b) b.click();
  });
  await page.waitForTimeout(150);

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(220);
  const undoM5 = await page.evaluate(() => ({ s: window.modelDesk.getState(), name: window.modelDesk.getDocument().name }));
  check(undoM5.s.nodeCount === 1 && undoM5.s.docNodes[0].name === '立方体' && undoM5.s.faces === 6,
    '撤销一次回到立方体（新加的对象消失，名字与面数一起回）',
    undoM5.name + ' / ' + undoM5.s.faces + ' 面 / 节点 ' + undoM5.s.nodeCount);

  const curveGuard = await page.evaluate(() => {
    try { window.Modeler.geometryOf('tube', [0.1, 0.1, 0], 8); return 'no-throw'; } catch (e) { return e.message; }
  });
  check(/曲线|截面/.test(curveGuard), '曲线类形状不冒充基础体', curveGuard);

  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  const visObject = await page.evaluate(() => window.modelDesk.__debug().vertPoints.visible);
  await page.keyboard.press('F9');
  const visVertex = await page.evaluate(() => window.modelDesk.__debug().vertPoints.visible);
  await page.keyboard.press('F8');
  check(visObject === false && visVertex === true,
    '顶点层只在顶点模式显示（重建后也要生效）', '对象=' + visObject + ' 顶点=' + visVertex);  }

  if (want('11.7')) { /* 11.7 B2a 文档多网格：老格式迁移 / 两对象隔离 / 共享实例 / 回收 / 序列化 */
  const schema = await page.evaluate(() => {
    const S = window.SeedModel.Scene, M = window.SeedModel.Mesh, THREE = window.THREE;
    const live = S.toSeedModel(window.modelDesk.getDocument());

    /* 1) 老格式：只有 mesh 字段（v2.0 文件） */
    const legacy = JSON.parse(JSON.stringify(live));
    /* 不写死 'main'：当前文档的网格键可能已经是 mesh-N（复制/新建之后） */
    const firstKey = Object.keys(legacy.meshes)[0];
    legacy.mesh = legacy.meshes[firstKey];
    delete legacy.meshes;
    const v = S.validate(legacy);
    const d2 = v.doc;
    const migratedKeys = d2 ? Object.keys(d2.meshes) : [];

    /* 2) 加第二个对象，网格互不相同 */
    const g = new THREE.SphereGeometry(0.4, 12, 8);
    const sphere = M.fromBufferGeometry(g, { weld: true });
    g.dispose();
    const n1 = S.nodeOf(d2);
    const faces1 = S.stats(d2, n1).faces;
    const n2 = S.addMeshNode(d2, { name: '球', mesh: sphere, transform: { position: [1, 0, 0] } });
    const faces2 = S.stats(d2, n2).faces;

    /* 3) 只改第二个对象，第一个的网格必须一个字节都不动 */
    const h1 = M.hash(S.getMesh(d2, n1));
    const moved = M.clone(S.getMesh(d2, n2));
    M.translate(moved, 0.1, 0, 0);
    M.bump(moved);
    S.setMesh(d2, moved, n2);
    const h1After = M.hash(S.getMesh(d2, n1));

    /* 4) 共享同一个 meshId = 实例 */
    const n3 = S.addMeshNode(d2, { name: '球副本', meshId: n2.meshRef });
    const sharedRef = n3.meshRef === n2.meshRef;

    /* 5) 删节点：共享的网格不能跟着被删，最后一个引用走了才回收 */
    S.removeNode(d2, n3.id);
    const aliveAfterFirstRemove = !!d2.meshes[n2.meshRef];
    S.removeNode(d2, n2.id);
    const goneAfterLastRemove = !d2.meshes[n2.meshRef];

    /* 6) 序列化：只写 meshes，不写 mesh */
    const out = S.toSeedModel(d2);
    return {
      migratedKeys: migratedKeys, migratedWarn: (v.warnings || []).some(w => /迁移/.test(w)),
      faces1: faces1, faces2: faces2,
      node1Untouched: h1 === h1After, h1: h1.slice(0, 6), h1After: h1After.slice(0, 6),
      sharedRef: sharedRef, aliveAfterFirstRemove: aliveAfterFirstRemove, goneAfterLastRemove: goneAfterLastRemove,
      hasMeshKey: Object.prototype.hasOwnProperty.call(out, 'mesh'),
      meshCount: Object.keys(out.meshes).length, nodeCount: out.nodes.length,
      hasActive: !!out.activeNodeId
    };
  });
  check(schema.migratedKeys.length === 1 && schema.migratedKeys[0] === 'main' && schema.migratedWarn,
    '老文件（只有 mesh）自动迁移成 meshes.main', JSON.stringify(schema.migratedKeys));
  check(schema.faces1 === 6 && schema.faces2 > 6,
    '两个对象各自持有网格', '立方体 ' + schema.faces1 + ' 面 / 球 ' + schema.faces2 + ' 面');
  check(schema.node1Untouched,
    '改第二个对象不会动到第一个的网格', schema.h1 + ' → ' + schema.h1After);
  check(schema.sharedRef && schema.aliveAfterFirstRemove && schema.goneAfterLastRemove,
    'meshId 复用 = 实例，删节点按引用回收',
    JSON.stringify({ shared: schema.sharedRef, alive: schema.aliveAfterFirstRemove, gone: schema.goneAfterLastRemove }));
  check(!schema.hasMeshKey && schema.meshCount === 1 && schema.nodeCount === 1 && schema.hasActive,
    '保存只写 meshes + activeNodeId（不再写 mesh）',
    'mesh 键=' + schema.hasMeshKey + ' · 网格数=' + schema.meshCount + ' · 节点数=' + schema.nodeCount);  }

  if (want('11.8')) { /* 11.8 B2a 存取往返：GLB 里塞两个对象，读回来结构不变 */
  rt = await page.evaluate(async () => {
    const S = window.SeedModel.Scene, M = window.SeedModel.Mesh, THREE = window.THREE, G = window.SeedGLB;
    const copy = S.validate(S.toSeedModel(window.modelDesk.getDocument())).doc;
    const g = new THREE.SphereGeometry(0.35, 10, 8);
    const sphere = M.fromBufferGeometry(g, { weld: true });
    g.dispose();
    S.addMeshNode(copy, { name: '球', mesh: sphere, transform: { position: [1.2, 0, 0] } });
    const buf = await window.modelDesk.exportBytes();
    const withExtras = G.injectSeedModel(buf, S.toSeedModel(copy));
    const back = G.readSeedModel(G.fromDataURL(G.toDataURL(withExtras)));
    const v = S.validate(back);
    return {
      ok: v.ok, errors: v.errors,
      nodes: v.doc ? v.doc.nodes.length : 0,
      meshes: v.doc ? Object.keys(v.doc.meshes).length : 0,
      faces: v.doc ? v.doc.nodes.map(function (n) { return S.stats(v.doc, n).faces; }) : []
    };
  });
  check(rt.ok && rt.nodes === 2 && rt.meshes === 2 && rt.faces[0] >= 6 && rt.faces[1] > 6 && rt.faces[0] !== rt.faces[1],
    'GLB 往返后两个对象的网格与面数都还在',
    JSON.stringify({ nodes: rt.nodes, meshes: rt.meshes, faces: rt.faces }));  }

  if (want('11.8b')) { /* 11.8b 空场景也能存盘再读回：删光对象后的文档不该被「补一个幽灵节点」 */
  const emptyRt = await page.evaluate(() => {
    const S = window.SeedModel.Scene;
    const doc = S.validate(S.toSeedModel(window.modelDesk.getDocument())).doc;
    S.nodesOf(doc).forEach(function (n) { S.removeNode(doc, n.id); });
    const v = S.validate(S.toSeedModel(doc));
    return {
      ok: v.ok, errors: v.errors, warnEmpty: (v.warnings || []).some(w => /空场景/.test(w)),
      nodes: v.doc ? v.doc.nodes.length : -1,
      meshes: v.doc ? Object.keys(v.doc.meshes).length : -1,
      active: v.doc ? v.doc.activeNodeId : 'x'
    };
  });
  check(emptyRt.ok && emptyRt.nodes === 0 && emptyRt.meshes === 0 && emptyRt.active === '' && emptyRt.warnEmpty,
    '空场景可以序列化 / 校验（不会补幽灵节点）', JSON.stringify(emptyRt));  }

  if (want('11.8#2')) { /* 11.8 面数上限是策略线不是性能线：2 万面级网格应能直接转换 */
  const capite = await page.evaluate(() => {
    const THREE = window.THREE, M = window.SeedModel.Mesh;
    const g = new THREE.SphereGeometry(1, 150, 100);
    const t0 = performance.now();
    const mesh = M.fromBufferGeometry(g, {});
    const ms = performance.now() - t0;
    g.dispose();
    return { cap: M.MAX_FACES, faces: M.faceCount(mesh), ms: Math.round(ms) };
  });
  /* 上限是策略线，不是性能线：这里只拦住「转换卡死 / 指数级退化」，
   * 不拿固定毫秒数当硬件基准（同一台机器并行跑浏览器时 500ms 会假红）。 */
  check(capite.cap >= 50000 && capite.faces > 10000 && capite.ms < 1500,
    '面数上限抬到 50000，2 万面级网格可转换',
    JSON.stringify(capite));  }

  if (want('11.9')) { /* 11.9 底部「内容浏览器」：打开模型库 → 置于（追加）/ 打开（清空重载） */
  const dockCss = await page.evaluate(() => {
    const el = document.querySelector('.md-dock');
    return el ? { exists: true, on: el.classList.contains('on'), h: el.getBoundingClientRect().height } : { exists: false };
  });
  check(dockCss.exists && !dockCss.on && dockCss.h <= 28,
    '内容浏览器默认收起，只占一条页签', JSON.stringify(dockCss));

  dockAsset = await page.evaluate(async () => {
    const S = window.SeedModel.Scene, M = window.SeedModel.Mesh, G = window.SeedGLB, THREE = window.THREE;
    /* 用当前文档的副本 + 一个球，做成「两节点资产」，再塞进 GLB 的 extras */
    const copy = S.validate(S.toSeedModel(window.modelDesk.getDocument())).doc;
    const g = new THREE.SphereGeometry(0.4, 12, 8);
    const sphere = M.fromBufferGeometry(g, { weld: true });
    g.dispose();
    S.addMeshNode(copy, { name: '置于球', mesh: sphere, transform: { position: [1.2, 0, 0] } });
    const buf = await window.modelDesk.exportBytes();
    const withExtras = G.injectSeedModel(buf, S.toSeedModel(copy));
    const url = G.toDataURL(withExtras);
    const store = { 'asset-dock-1': url };
    window.openagiDesktop = {
      assetPut: async o => ({ ok: true, asset: { id: o.id, name: o.name } }),
      assetList: async () => ({ ok: true, assets: [
        { id: 'asset-dock-1', name: '置于测试.glb', kind: 'model', ext: 'glb', size: withExtras.length, updated: 1750000000000 }
      ] }),
      assetRead: async id => ({ ok: true, dataURL: store[id] }),
      assetThumb: async () => ({ ok: false })
    };
    return { bytes: withExtras.length, nodes: copy.nodes.length, slots: copy.materials.slotNames.length };
  });
  info('测试资产', JSON.stringify(dockAsset));

  /* 顶栏已移除：内容浏览器入口在「文件 → 打开资产…」菜单里 */
  const menuOpen = await page.evaluate(() => {
    const btn = document.querySelector('.md-mitem[data-md-menu="文件"]');
    if (!btn) return '没有文件菜单';
    btn.click();
    const item = document.querySelector('#mdDrop .md-mi[data-mdcmd="open"]');
    if (!item) return '菜单里没有打开资产';
    item.click();
    return 'ok';
  });
  check(menuOpen === 'ok', '文件菜单里有「打开资产…」入口', menuOpen);
  await page.waitForTimeout(500);
  dockOpen = await page.evaluate(() => ({
    on: document.querySelector('.md-dock').classList.contains('on'),
    tab: document.querySelector('.md-dock-tab.on').textContent,
    cards: document.querySelectorAll('.md-cb-card').length,
    sub: (document.getElementById('mdDockSub') || {}).textContent || '',
    buttons: Array.from(document.querySelectorAll('.md-cb-card:first-child button')).map(b => b.textContent),
    nodeCount: window.modelDesk.getState().nodeCount,
    slotNames: window.modelDesk.getState().slotNames,
    undo: window.modelDesk.getState().undo
  }));
  check(dockOpen.on && /内容浏览器/.test(dockOpen.tab) && dockOpen.cards === 1 && dockOpen.sub === '1 个资产',
    '文件 → 打开资产 展开内容浏览器并列出模型库', JSON.stringify(dockOpen));
  check(dockOpen.buttons.join(',') === '置于,打开',
    '每个资产都有「置于」「打开」两个动作', dockOpen.buttons.join(','));

  await page.click('.md-cb-card:first-child [data-md-cb-place]');
  await page.waitForTimeout(600);
  placed = await page.evaluate(() => ({
    nodeCount: window.modelDesk.getState().nodeCount,
    undo: window.modelDesk.getState().undo,
    status: window.modelDesk.getState().status,
    on: document.querySelector('.md-dock').classList.contains('on')
  }));
  check(placed.nodeCount === dockOpen.nodeCount + dockAsset.nodes && placed.undo === dockOpen.undo + 1,
    '「置于」把资产节点追加进当前场景（一条历史）',
    JSON.stringify({ before: dockOpen.nodeCount, after: placed.nodeCount, undo: dockOpen.undo + '→' + placed.undo }));
  check(/已置于/.test(placed.status) && placed.on,
    '置于后有状态提示，内容浏览器保持展开', placed.status);  }

  if (want('11.9b')) { /* 11.9b 材质不串：源材质整体并入后，新旧对象各用自己的槽位与稳定 id */


  const matIso = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    const doc = window.modelDesk.getDocument();
    const S = window.SeedModel.Scene;
    const nodes = S.nodesOf(doc);
    /* getMesh 拿到的是解码后的基础网格；doc.meshes[*].faceSlots 是 base64 压缩串 */
    const orig = (S.getMesh(doc, nodes[0]).faceSlots || []).slice();
    const app = (S.getMesh(doc, nodes[nodes.length - 1]).faceSlots || []).slice();
    return {
      names: s.slotNames.slice(), ids: s.slotIds.slice(),
      active: s.activeSlots.slice(), orig, app, meshSlots: s.meshSlots
    };
  });
  check(matIso.names.length === dockOpen.slotNames.length + dockAsset.slots &&
    matIso.ids.length === matIso.names.length &&
    matIso.ids.every((v, i, a) => a.indexOf(v) === i) &&
    matIso.orig.every(v => v < dockOpen.slotNames.length) &&
    matIso.app.every(v => v >= dockOpen.slotNames.length) &&
    matIso.active.every(v => v >= dockOpen.slotNames.length),
    '置于后材质整体后移且 id 唯一：新旧模型各用自己的槽，不再串通',
    JSON.stringify({ names: matIso.names.length, ids: matIso.ids, orig: matIso.orig.slice(0, 6), app: matIso.app.slice(0, 6), active: matIso.active }));

  const undoPlace = await page.evaluate(() => {
    window.modelDesk.undo();
    const s = window.modelDesk.getState();
    return {
      nodes: s.nodeCount, slots: s.slotNames.length, ids: s.slotIds.length,
      detail: (() => {
        const S = window.SeedModel.Scene, doc = window.modelDesk.getDocument();
        return S.nodesOf(doc).map(n => {
          const m = S.getMesh(doc, n);
          return { ref: n.meshRef, sl: m ? m.faceSlots.slice(0, 3) : [] };
        });
      })()
    };
  });
  check(undoPlace.nodes === dockOpen.nodeCount && undoPlace.slots === dockOpen.slotNames.length &&
    undoPlace.ids === undoPlace.slots,
    '撤销「置于」同时回滚节点与并进来的材质槽', JSON.stringify(undoPlace));

  const redoPlace = await page.evaluate(() => {
    window.modelDesk.redo();
    const s = window.modelDesk.getState();
    const S = window.SeedModel.Scene, doc = window.modelDesk.getDocument();
    return {
      nodes: s.nodeCount, slots: s.slotNames.length,
      detail: S.nodesOf(doc).map(n => {
        const m = S.getMesh(doc, n);
        return { ref: n.meshRef, sl: m ? m.faceSlots.slice(0, 3) : [] };
      })
    };
  });
  /* 重做后原对象必须还是自己的网格与槽 0：曾经这里被 active 兜底覆盖成副本（面槽 1） */
  check(redoPlace.nodes === placed.nodeCount && redoPlace.slots === matIso.names.length &&
    redoPlace.detail[0].sl.every(v => v < dockOpen.slotNames.length),
    '重做「置于」恢复节点与材质槽，原对象没被副本盖掉', JSON.stringify(redoPlace));

  roundTrip = await page.evaluate(() => {
    const S = window.SeedModel.Scene;
    /* 走真实落盘格式：toSeedModel → JSON 字符串 → validate，和保存/打开同一条归一化路径 */
    const raw = JSON.parse(JSON.stringify(S.toSeedModel(window.modelDesk.getDocument())));
    const back = S.validate(raw).doc;
    const nodes = S.nodesOf(back);
    return {
      ids: (back.materials.slotIds || []).slice(),
      meshSlots: back.meshSlots,
      orig: (S.getMesh(back, nodes[0]).faceSlots || []).slice(),
      app: (S.getMesh(back, nodes[nodes.length - 1]).faceSlots || []).slice()
    };
  });
  check(roundTrip.ids.length === matIso.ids.length &&
    roundTrip.ids.every((v, i) => v === matIso.ids[i]) &&
    roundTrip.orig.every(v => v < dockOpen.slotNames.length) &&
    roundTrip.app.every(v => v >= dockOpen.slotNames.length),
    '存盘往返（JSON → validate）后材质稳定 id 与每对象归属都还在',
    JSON.stringify({ ids: roundTrip.ids, orig: roundTrip.orig.slice(0, 6), app: roundTrip.app.slice(0, 6), meshSlots: roundTrip.meshSlots }));

  /* 对象级归属（纯函数，用副本验证，不动真实文档）：
   * 给 A 加槽 / 从 A 删槽，B 的归属与面槽都不能跟着变。 */
  const objScope = await page.evaluate(() => {
    const S = window.SeedModel.Scene;
    const raw = JSON.parse(JSON.stringify(S.toSeedModel(window.modelDesk.getDocument())));
    const doc = S.validate(raw).doc;
    const nodes = S.nodesOf(doc);
    const a = nodes[0], b = nodes[nodes.length - 1];
    const before = { a: S.slotsOf(doc, a).slice(), b: S.slotsOf(doc, b).slice() };
    const beforeNames = doc.materials.slotNames.length;
    const idx = S.addSlot(doc, { node: a, name: '只属于 A' });
    const added = { a: S.slotsOf(doc, a).slice(), b: S.slotsOf(doc, b).slice(), names: doc.materials.slotNames.length };
    S.removeSlot(doc, idx, { node: a });
    const removed = {
      a: S.slotsOf(doc, a).slice(), b: S.slotsOf(doc, b).slice(),
      names: doc.materials.slotNames.length,
      bFaces: (S.getMesh(doc, b).faceSlots || []).slice()
    };
    return { before, beforeNames, idx, added, removed };
  });
  check(objScope.added.a.indexOf(objScope.idx) >= 0 &&
    objScope.added.b.indexOf(objScope.idx) < 0 &&
    objScope.added.names === objScope.beforeNames + 1,
    '给一个对象加材质槽，不会出现在另一个对象上',
    JSON.stringify(objScope.added));
  check(objScope.removed.names === objScope.beforeNames,
    '删槽后材质库回收这一槽',
    JSON.stringify({ names: objScope.removed.names, before: objScope.beforeNames }));
  check(JSON.stringify(objScope.removed.b) === JSON.stringify(objScope.before.b) &&
    objScope.removed.bFaces.every(v => v < objScope.removed.names),
    '删 A 的槽不影响 B 的归属与面槽',
    JSON.stringify({ b: objScope.removed.b, faces: objScope.removed.bFaces.slice(0, 4) }));

  /* 老资产（材质库被回收过）的 faceSlots 可能指向已不存在的槽：这些面在视口里没有材质，
   * 绘画命中时拿不到槽 → 静默无反应。加载时必须夹回合法槽并给出提示。 */
  const slotClamp = await page.evaluate(() => {
    const S = window.SeedModel.Scene;
    const raw = JSON.parse(JSON.stringify(S.toSeedModel(window.modelDesk.getDocument())));
    const doc = S.validate(raw).doc;
    const node = S.nodesOf(doc)[0];
    const mesh = S.getMesh(doc, node);
    const slotN = doc.materials.slotNames.length;
    /* 造一个越界面槽，再走一遍真实落盘 → 加载路径 */
    mesh.faceSlots[0] = slotN + 3;
    S.setMesh(doc, mesh, node);
    const v = S.validate(JSON.parse(JSON.stringify(S.toSeedModel(doc))));
    const back = S.getMesh(v.doc, S.nodesOf(v.doc)[0]);
    return {
      ok: v.ok, slotN, first: back.faceSlots[0],
      allValid: back.faceSlots.every(s => s >= 0 && s < slotN),
      warned: v.warnings.some(w => /材质槽下标越界/.test(w))
    };
  });
  check(slotClamp.ok === true && slotClamp.first === 0 && slotClamp.allValid === true && slotClamp.warned === true,
    '越界 faceSlots 加载时夹回槽 0（老资产不再出现「点不到材质」的面）',
    JSON.stringify(slotClamp));

  await page.click('.md-cb-card:first-child [data-md-cb-open]');
  await page.waitForTimeout(600);
  reopened = await page.evaluate(() => ({
    nodeCount: window.modelDesk.getState().nodeCount,
    undo: window.modelDesk.getState().undo,
    names: window.modelDesk.getState().docNodes.map(n => n.name),
    status: window.modelDesk.getState().status,
    ids: window.modelDesk.getState().slotIds.slice()
  }));
  check(reopened.nodeCount === dockAsset.nodes && reopened.undo === 0 &&
    reopened.names.indexOf('置于球') >= 0,
    '「打开」清空场景并载入资产（历史重置）',
    JSON.stringify({ nodes: reopened.nodeCount, undo: reopened.undo, names: reopened.names }));
  check(/已打开/.test(reopened.status), '打开后有状态提示', reopened.status);
  check(reopened.ids.length === dockAsset.slots && reopened.ids.every((v, i, a) => a.indexOf(v) === i),
    '打开资产后材质 id 与资产一致且唯一', JSON.stringify(reopened.ids));  }

  if (want('11.10')) { /* 11.10 普通 GLB（没有 seedModel）也要能打开：转成可编辑网格 */
  const plainBytes = await page.evaluate(async () => {
    const G = window.SeedGLB;
    const buf = await window.modelDesk.exportBytes();
    const json = G.readJson(buf);
    if (json.asset && json.asset.extras) delete json.asset.extras.seedModel;
    const plain = G.writeJson(buf, json);
    const prevRead = window.openagiDesktop.assetRead;
    window.openagiDesktop.assetRead = async id => {
      if (id === 'asset-dock-plain') return { ok: true, dataURL: G.toDataURL(plain) };
      return prevRead(id);
    };
    const prevList = window.openagiDesktop.assetList;
    window.openagiDesktop.assetList = async () => {
      const l = await prevList();
      l.assets.push({ id: 'asset-dock-plain', name: '普通模型.glb', kind: 'model', ext: 'glb', size: plain.length, updated: 1749999999000 });
      return l;
    };
    return plain.length;
  });
  await page.click('.md-dock-mini[data-md-dock="refresh"]');
  await page.waitForTimeout(500);
  const twoCards = await page.evaluate(() => document.querySelectorAll('.md-cb-card').length);
  check(twoCards === 2, '刷新后模型库多出普通 GLB 卡片', String(twoCards));

  await page.click('[data-md-cb-id="asset-dock-plain"] [data-md-cb-open]');
  await page.waitForTimeout(900);
  const plainOpen = await page.evaluate(() => ({
    nodeCount: window.modelDesk.getState().nodeCount,
    status: window.modelDesk.getState().status
  }));
  check(/普通模型已转为可编辑网格/.test(plainOpen.status) && !/失败/.test(plainOpen.status) &&
    plainOpen.nodeCount >= 1,
    '普通 GLB 打开时自动转成可编辑网格（不再「打开失败」）',
    JSON.stringify({ nodes: plainOpen.nodeCount, status: plainOpen.status }));  }

  if (want('11.10b')) { /* 11.10b 零图层 = 白模：槽色 / 导入贴图仍在文档里（资产内容），
   * 但视口材质不能直接吃它们 —— 否则「图层 0 层却显示贴图颜色」。 */
  const importedColor = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const doc = window.modelDesk.getDocument();
    const mats = [];
    if (d.pivot) d.pivot.traverse(o => {
      if (o.userData && o.userData.mdPart === 'solid' && o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => mats.push(m));
      }
    });
    return {
      slotNames: doc.materials.slotNames.length,
      slotColors: doc.materials.slotColors,
      maps: (doc.materials.slotMaps || []).filter(Boolean).length,
      matColors: mats.map(m => '#' + m.color.getHexString()),
      matMaps: mats.map(m => !!m.map)
    };
  });
  check(importedColor.slotNames > 0 && importedColor.slotColors.length === importedColor.slotNames &&
    importedColor.matColors.length > 0 &&
    importedColor.matColors[0] === '#ffffff' && importedColor.matMaps[0] === false,
    '导入后零图层视口按白模显示（白底、无导入贴图），槽色仍留在文档',
    JSON.stringify({ doc: importedColor.slotColors[0], mat: importedColor.matColors[0],
      slots: importedColor.slotNames, maps: importedColor.maps }));  }

  if (want('11.10c')) { /* 11.10c 同名同材质碎片并成一个节点（导出器 16 位索引 / 按材质拆 primitive 的常见产物） */
  await page.evaluate(async () => {
    const THREE = window.THREE, G = window.SeedGLB;
    const scene = new THREE.Scene();
    const mat = new THREE.MeshStandardMaterial({ name: '同材质', color: 0xb0b4ba });
    const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    a.name = 'Body';
    a.position.set(-1.2, 0, 0);
    const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    b.name = 'Body';
    b.position.set(1.2, 0, 0);
    scene.add(a, b);
    const buf = await new Promise((res, rej) => new THREE.GLTFExporter().parse(scene, res, rej, { binary: true }));
    const prevRead = window.openagiDesktop.assetRead;
    window.openagiDesktop.assetRead = async id => {
      if (id === 'asset-dock-merge') return { ok: true, dataURL: G.toDataURL(buf) };
      return prevRead(id);
    };
    const prevList = window.openagiDesktop.assetList;
    window.openagiDesktop.assetList = async () => {
      const l = await prevList();
      l.assets.push({ id: 'asset-dock-merge', name: '同名碎片.glb', kind: 'model', ext: 'glb', size: buf.byteLength, updated: 1749999998000 });
      return l;
    };
  });
  await page.click('.md-dock-mini[data-md-dock="refresh"]');
  await page.waitForTimeout(500);
  await page.click('[data-md-cb-id="asset-dock-merge"] [data-md-cb-open]');
  await page.waitForTimeout(900);
  const mergedOpen = await page.evaluate(() => {
    const st = window.modelDesk.getState();
    const doc = window.modelDesk.getDocument();
    return {
      nodes: st.docNodes.map(n => n.name),
      faces: Object.keys(doc.meshes).map(k => doc.meshes[k].faceCount),
      status: st.status
    };
  });
  check(mergedOpen.nodes.length === 1 && mergedOpen.nodes[0] === 'Body' && mergedOpen.faces[0] === 12,
    '同名同材质碎片并成一个节点（不再裂成两个 Body）',
    JSON.stringify(mergedOpen));  }

  if (want('11.10d')) { /* 11.10d 多 object 各带一张贴图，但材质同名同色（Tripo 导出的常见形态）：
   * 旧逻辑按「名字 + 底色」给材质槽去重，两个对象会被并到一个槽、只剩第一张图；
   * 老资产里第二个槽的 slotMaps 为空时，补图又会按名字把第一张图补进第二个槽 ——
   * 用户看到的是「导出 gltf 贴图错位」。这里两条路径都要钉住。 */
  const multiTex = await page.evaluate(async () => {
    const THREE = window.THREE, G = window.SeedGLB, S = window.SeedModel.Scene, M = window.SeedModel.Mesh;
    function mk(hex) {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 32;
      const x = c.getContext('2d');
      x.fillStyle = hex; x.fillRect(0, 0, 32, 32);
      return { canvas: c, url: c.toDataURL('image/png') };
    }
    const red = mk('#ff0000'), green = mk('#00ff00');
    /* 两个网格、材质同名同色（都叫 Material / 纯白），只有贴图不同 */
    const scene = new THREE.Scene();
    [red, green].forEach(function (t, i) {
      const tex = new THREE.CanvasTexture(t.canvas);
      tex.flipY = false;
      const mat = new THREE.MeshStandardMaterial({ name: 'Material', color: 0xffffff, map: tex });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), mat);
      mesh.name = 'part' + i;
      mesh.position.x = i * 1.2;
      scene.add(mesh);
    });
    const buf = await new Promise((res, rej) =>
      new THREE.GLTFExporter().parse(scene, res, rej, { binary: true }));

    /* 老资产形态：两个槽同名同色，第二个槽贴图缺失 → 打开时应走 backfill 补图 */
    const mkBox = slot => {
      const m = M.fromBufferGeometry(new THREE.BoxGeometry(1, 1, 1), { weld: true });
      m.faceSlots = new Array(m.faceSlots.length).fill(slot);
      return m;
    };
    const seedDoc = S.createDoc({
      name: '两贴图', mesh: mkBox(0), nodeName: 'part0',
      materials: { slotNames: ['Material', 'Material'], slotColors: ['#ffffff', '#ffffff'], slotMaps: [red.url, ''] }
    });
    S.addMeshNode(seedDoc, { name: 'part1', mesh: mkBox(1), slots: [1] });
    const seedGlb = G.injectSeedModel(buf, S.toSeedModel(seedDoc));

    /* 普通 GLB 形态：没有 seedModel，只能按材质建槽 */
    const json = G.readJson(buf);
    if (json.asset && json.asset.extras) delete json.asset.extras.seedModel;
    const plainGlb = G.writeJson(buf, json);

    const store = { 'asset-2tex-seed': G.toDataURL(seedGlb), 'asset-2tex-plain': G.toDataURL(plainGlb) };
    const prevRead = window.openagiDesktop.assetRead;
    window.openagiDesktop.assetRead = async id => store[id]
      ? { ok: true, dataURL: store[id] } : prevRead(id);

    /* 槽贴图中心像素：同名不同图时必须是两种颜色 */
    async function px(u) {
      if (!u) return null;
      const img = await new Promise(res => {
        const x = new Image(); x.onload = () => res(x); x.onerror = () => res(null); x.src = u;
      });
      if (!img) return null;
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const x2 = c.getContext('2d');
      x2.drawImage(img, 0, 0);
      const d = x2.getImageData(img.width >> 1, img.height >> 1, 1, 1).data;
      return [d[0], d[1], d[2]];
    }
    const isRed = p => !!p && p[0] > 170 && p[1] < 90 && p[2] < 90;
    const isGreen = p => !!p && p[1] > 150 && p[0] < 90 && p[2] < 90;

    await window.modelDesk.openAsset('asset-2tex-seed');
    await new Promise(r => setTimeout(r, 300));
    const d1 = window.modelDesk.getDocument();
    const seed = {
      slots: d1.materials.slotNames.length,
      colors0: await px(d1.materials.slotMaps[0]),
      colors1: await px(d1.materials.slotMaps[1]),
      nodeSlots: S.nodesOf(d1).map(n => S.meshSlotsOf(d1, n).slice())
    };

    await window.modelDesk.openAsset('asset-2tex-plain');
    await new Promise(r => setTimeout(r, 300));
    const d2 = window.modelDesk.getDocument();
    const plain = {
      slots: d2.materials.slotNames.length,
      colors0: await px(d2.materials.slotMaps[0]),
      colors1: await px(d2.materials.slotMaps[1]),
      nodeSlots: S.nodesOf(d2).map(n => S.meshSlotsOf(d2, n).slice())
    };

    /* 再导出一次，核对 primitive → 图片下标不是同一个 */
    const out = await window.modelDesk.exportBytes();
    const oj = G.readJson(out);
    const primImgs = [];
    (oj.meshes || []).forEach(mm => (mm.primitives || []).forEach(p => {
      const mat = (oj.materials || [])[p.material] || {};
      const b = mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorTexture;
      primImgs.push(b ? ((oj.textures || [])[b.index] || {}).source : -1);
    }));

    window.openagiDesktop.assetRead = prevRead;
    /* 普通导入的槽号是按遍历顺序建的，而 GLTFLoader 返回网格的顺序不稳定
     * （贴图异步解析）。这里只钉住「两张图分别进了两个槽、两个对象各占一个槽」，
     * 不钉哪个槽是红 —— 否则测试会随加载顺序随机翻转。 */
    return { seed, plain, primImgs, red0: isRed(seed.colors0), green1: isGreen(seed.colors1),
      pTwo: (isRed(plain.colors0) && isGreen(plain.colors1)) || (isGreen(plain.colors0) && isRed(plain.colors1)),
      pSplit: plain.nodeSlots.length === 2 && plain.nodeSlots[0][0] !== plain.nodeSlots[1][0] };
  });
  check(multiTex.seed.slots === 2 && multiTex.red0 && multiTex.green1,
    '老资产补图：同名同色的第二个槽补的是自己那张图（不是第一张）',
    JSON.stringify({ slots: multiTex.seed.slots, px: [multiTex.seed.colors0, multiTex.seed.colors1],
      nodeSlots: multiTex.seed.nodeSlots }));
  check(multiTex.plain.slots === 2 && multiTex.pTwo && multiTex.pSplit,
    '普通 GLB 导入：同名同色但贴图不同的两个对象分成两个槽',
    JSON.stringify({ slots: multiTex.plain.slots, px: [multiTex.plain.colors0, multiTex.plain.colors1],
      nodeSlots: multiTex.plain.nodeSlots }));
  /* 零图层 = 白模：导出也不再回挂导入时抽出的 slotMaps。
   * 槽仍然按对象拆开（上面两条断言），但两个 primitive 都应是无贴图的白色材质。 */
  check(multiTex.primImgs.length === 2 && multiTex.primImgs.every(i => i === -1),
    '零图层导出为白模：两个 primitive 都无导入贴图', JSON.stringify(multiTex.primImgs));  }

  if (want('11.10b#2')) { /* 11.10b FBX：ASCII 网格走同一条「普通模型」导入路径 */
  const FBX_MINI = `; FBX 7.2.0 project file
; Copyright (C) 1997-2010 Autodesk Inc. and/or its licensors.
; All rights reserved.
; ----------------------------------------------------

FBXHeaderExtension:  {
	FBXHeaderVersion: 1003
	FBXVersion: 7200
}

Objects:  {
	Model: 10, "Model::Layer 01", "Null" {
	}
	Geometry: 2000, "Geometry::", "Mesh" {
		Vertices: *24 {
			a: -1,-1,-1, 1,-1,-1, 1,1,-1, -1,1,-1, -1,-1,1, 1,-1,1, 1,1,1, -1,1,1
		}
		PolygonVertexIndex: *24 {
			a: 0,1,2,-4, 0,4,7,-3, 4,5,6,-8, 1,5,6,-3, 0,4,5,-2, 2,6,7,-3
		}
		GeometryVersion: 124
	}
	Model: 200, "Model::MiniCube", "Mesh" {
		Properties70:  {
			P: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
			P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,0
			P: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1
		}
		Shading: T
		Culling: "CullingOff"
	}
}

Connections:  {
	C: "OO",10,0
	C: "OO",200,10
	C: "OO",2000,200
}`;
  const fbxAsset = await page.evaluate(async (text) => {
    const url = 'data:application/octet-stream;base64,' + btoa(text);
    const prevRead = window.openagiDesktop.assetRead;
    window.openagiDesktop.assetRead = async id => {
      if (id === 'asset-dock-fbx') return { ok: true, dataURL: url };
      return prevRead(id);
    };
    const prevList = window.openagiDesktop.assetList;
    window.openagiDesktop.assetList = async () => {
      const l = await prevList();
      l.assets.push({ id: 'asset-dock-fbx', name: '方盒.fbx', kind: 'model', ext: 'fbx', size: text.length, updated: 1749999998000 });
      return l;
    };
    return { loader: typeof window.THREE.FBXLoader, bytes: text.length };
  }, FBX_MINI);
  check(fbxAsset.loader === 'function', 'FBXLoader 已挂到全局 THREE', JSON.stringify(fbxAsset));

  await page.click('.md-dock-mini[data-md-dock="refresh"]');
  await page.waitForTimeout(500);
  const fbxCard = await page.evaluate(() => {
    const card = document.querySelector('[data-md-cb-id="asset-dock-fbx"]');
    return {
      cards: document.querySelectorAll('.md-cb-card').length,
      buttons: card ? Array.from(card.querySelectorAll('button')).map(b => b.textContent) : []
    };
  });
  check(fbxCard.cards >= 3 && fbxCard.buttons.join(',') === '置于,打开',
    'FBX 资产在内容浏览器里可置于/打开', JSON.stringify(fbxCard));

  await page.click('[data-md-cb-id="asset-dock-fbx"] [data-md-cb-open]');
  await page.waitForTimeout(900);
  const fbxOpen = await page.evaluate(() => ({
    nodeCount: window.modelDesk.getState().nodeCount,
    names: window.modelDesk.getState().docNodes.map(n => n.name),
    status: window.modelDesk.getState().status
  }));
  check(fbxOpen.nodeCount === 1 && !/失败/.test(fbxOpen.status) &&
    /普通模型已转为可编辑网格/.test(fbxOpen.status),
    'FBX 打开后转成 1 个可编辑节点',
    JSON.stringify(fbxOpen));  }

  if (want('11.11')) { /* 11.11 命令行输入框必须服从建模 App 的深色风格，且不越出命令行行高 */
  const cmdStyle = await page.evaluate(() => {
    const el = document.getElementById('mdCmd');
    const r = el.getBoundingClientRect();
    const row = el.closest('.md-cmdrow').getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      h: Math.round(r.height * 10) / 10,
      overTop: Math.round((r.top - row.top) * 10) / 10,
      overBottom: Math.round((r.bottom - row.bottom) * 10) / 10,
      bg: cs.backgroundColor, radius: cs.borderRadius, border: cs.borderColor
    };
  });
  check(cmdStyle.h <= 21 && cmdStyle.overTop >= -1 && cmdStyle.overBottom <= 1 &&
    cmdStyle.radius === '4px' && cmdStyle.border === 'rgb(217, 221, 227)',
    '命令行输入框沿用浅色字段样式（冷灰描边、4px 圆角、不越出命令行高度）',
    JSON.stringify(cmdStyle));

  await page.click('.md-dock-tab[data-md-dock="toggle"]');
  await page.waitForTimeout(200);
  const dockClosed = await page.evaluate(() => document.querySelector('.md-dock').classList.contains('on'));
  check(dockClosed === false, '再点页签可收起内容浏览器', String(dockClosed));
  await page.click('.md-dock-tab[data-md-dock="toggle"]');
  await page.waitForTimeout(300);  }

  if (want('11.11b')) { /* 11.11b 窗底快捷键提示条：常驻一行，且随当前工具 / 选择模式高亮 */
  await page.keyboard.press('w');
  await page.waitForTimeout(120);
  const keybar = await page.evaluate(() => {
    const bar = document.getElementById('mdKeyBar');
    if (!bar) return null;
    return {
      h: Math.round(bar.getBoundingClientRect().height),
      atBottom: Math.round(bar.getBoundingClientRect().bottom) >=
        Math.round(bar.closest('.md-app').getBoundingClientRect().bottom) - 1,
      chips: bar.querySelectorAll('.md-kb-chip').length,
      on: [...bar.querySelectorAll('.md-kb-chip.on')].map(c => c.querySelector('i').textContent)
    };
  });
  check(!!keybar && keybar.h > 0 && keybar.atBottom && keybar.chips >= 10 && keybar.on.includes('移动'),
    '窗底快捷键提示条常驻且随当前工具高亮', JSON.stringify(keybar));
  await page.keyboard.press('q');
  await page.waitForTimeout(120);  }

  if (want('11.12')) { /* 11.12 Maya 式变换手柄：中心 = 屏幕空间、平面手柄 = 两轴平面、外圈 = 屏幕旋转、
   *       中心方块 = 整体缩放、旋转 / 缩放环跟随对象朝向、悬停高亮 */
  const giz = await page.evaluate(async () => {
    const d = window.modelDesk.__debug(), g = d.gizmo, T = window.THREE;
    const pickAt = (h, local) => g._screenPoint(h.pickers[0].localToWorld(new T.Vector3().copy(local)));
    const send = (type, x, y, id) => d.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, button: 0, pointerId: id, clientX: x, clientY: y
    }));
    const drag = async (h, local, dx, dy, id) => {
      const a = pickAt(h, local || new T.Vector3());
      send('pointerdown', a.x, a.y, id);
      for (let i = 1; i <= 8; i++) send('pointermove', a.x + dx * i / 8, a.y + dy * i / 8, id);
      send('pointerup', a.x + dx, a.y + dy, id);
      await new Promise(r => setTimeout(r, 120));
    };
    const pos = () => d.pivot.position.clone();
    const out = {};

    g.setMode('translate');
    /* 中心方块：位移必须落在「正对相机」的平面里（与视线方向的点积 ≈ 0） */
    const cH = g.handles.find(h => h.kind === 'center');
    const camDir = g._cameraDir().clone();
    const p0 = pos();
    await drag(cH, new T.Vector3(), 60, -60, 11);
    const dvC = pos().sub(p0);
    out.center = { len: +dvC.length().toFixed(3), dotCam: +Math.abs(dvC.dot(camDir)).toFixed(4) };

    /* XY 平面手柄：法向 Z，位移不该有 Z 分量 */
    const pH = g.handles.find(h => h.kind === 'plane' && h.axes.join('') === 'xy');
    const p1 = pos();
    await drag(pH, new T.Vector3(), 56, 40, 12);
    const dvP = pos().sub(p1);
    out.plane = { len: +dvP.length().toFixed(3), dz: +Math.abs(dvP.z).toFixed(4) };

    /* X 轴：只沿 X 走 */
    const xH = g.handles.find(h => h.kind === 'axis' && h.mode === 'translate' && h.axis === 'x');
    const p2 = pos();
    await drag(xH, new T.Vector3(0, 0.21, 0), 72, 32, 13);
    const dvX = pos().sub(p2);
    out.axis = { len: +dvX.length().toFixed(3), dy: +Math.abs(dvX.y).toFixed(4), dz: +Math.abs(dvX.z).toFixed(4) };

    /* 外圈：绕相机视线旋转；环的朝向与对象一致 */
    g.setMode('rotate');
    const sH = g.handles.find(h => h.kind === 'screen');
    const q0 = d.pivot.quaternion.clone();
    const sp = pickAt(sH, new T.Vector3(sH.pickers[0].geometry.parameters.radius, 0, 0));
    const cen = pickAt(sH, new T.Vector3());
    const rr = Math.hypot(sp.x - cen.x, sp.y - cen.y), a0 = Math.atan2(sp.y - cen.y, sp.x - cen.x);
    send('pointerdown', sp.x, sp.y, 14);
    for (let i = 1; i <= 12; i++) {
      const ang = a0 + 1.2 * i / 12;
      send('pointermove', cen.x + Math.cos(ang) * rr, cen.y + Math.sin(ang) * rr, 14);
    }
    send('pointerup', cen.x + Math.cos(a0 + 1.2) * rr, cen.y + Math.sin(a0 + 1.2) * rr, 14);
    await new Promise(r => setTimeout(r, 120));
    const dq = q0.clone().invert().multiply(d.pivot.quaternion);
    const ang = 2 * Math.acos(Math.min(1, Math.abs(dq.w)));
    const ax = new T.Vector3(dq.x, dq.y, dq.z);
    if (ax.length() > 1e-6) ax.normalize();
    out.screenRot = {
      deg: +(ang * 180 / Math.PI).toFixed(1),
      axisDot: +Math.abs(ax.dot(camDir)).toFixed(3),
      follow: +g.group.quaternion.angleTo(d.pivot.getWorldQuaternion(new T.Quaternion())).toFixed(4)
    };

    /* 中心方块：整体缩放（右拖变大 / 左拖变小，三轴同步） */
    g.setMode('scale');
    const uH = g.handles.find(h => h.kind === 'uniform');
    const s0 = d.pivot.scale.clone();
    await drag(uH, new T.Vector3(), 80, 0, 15);
    const s1 = d.pivot.scale.clone();
    await drag(uH, new T.Vector3(), -80, 0, 16);
    const s2 = d.pivot.scale.clone();
    out.uniform = {
      right: +(s1.x / s0.x).toFixed(2),
      left: +(s2.x / s1.x).toFixed(2),
      skew: +Math.max(Math.abs(s1.y / s0.y - s1.x / s0.x), Math.abs(s1.z / s0.z - s1.x / s0.x)).toFixed(4)
    };

    /* 悬停高亮 */
    g.setMode('translate');
    const hp = pickAt(xH, new T.Vector3(0, 0.21, 0));
    send('pointermove', hp.x, hp.y, 17);
    await new Promise(r => setTimeout(r, 60));
    out.hover = { kind: g._hover ? g._hover.kind : null, axis: g._hover ? g._hover.axis : null };

    /* 内圈：拖三色环 = 绕该环自己的轴旋转（环在结构上是一根轴，走 axis 分支）；
     * 旧代码把环标成 kind='ring'，pointerdown 没有这个分支 → 拿不到起点方向，拖了完全没反应。
     * 三只环的拾取管互相叠着，射线命中哪只由 gizmo 判定，所以基准轴取「拖动记录里的轴」。 */
    g.setMode('rotate');
    const rH = g.handles.find(h => h.kind === 'ring' && h.axis === 'y');
    let rp = null;
    for (const c of [[1, 0, 0], [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, -1, 0]]) {
      rp = pickAt(rH, new T.Vector3(c[0], c[1], c[2]));
      send('pointermove', rp.x, rp.y, 18);
      await new Promise(r => setTimeout(r, 40));
      if (g._hover && g._hover.kind === 'ring') break;
    }
    const qR0 = d.pivot.quaternion.clone();
    const rc = pickAt(rH, new T.Vector3());
    const rad = { x: rp.x - rc.x, y: rp.y - rc.y };
    const rl = Math.hypot(rad.x, rad.y) || 1;
    const tx = -rad.y / rl, ty = rad.x / rl;      /* 屏幕上的切线方向 = 绕环拖动 */
    send('pointerdown', rp.x, rp.y, 18);
    const rKey = g.drag ? g.drag.axis : '';
    const rAxis = g.drag ? g.drag.dir.clone() : new T.Vector3();
    for (let i = 1; i <= 10; i++) send('pointermove', rp.x + tx * 90 * i / 10, rp.y + ty * 90 * i / 10, 18);
    send('pointerup', rp.x + tx * 90, rp.y + ty * 90, 18);
    await new Promise(r => setTimeout(r, 120));
    /* 世界空间的增量：q · q0⁻¹（premultiply 的旋转轴是世界轴，不能拿 q0⁻¹·q 来量） */
    const dqr = d.pivot.quaternion.clone().multiply(qR0.clone().invert());
    const angR = 2 * Math.acos(Math.min(1, Math.abs(dqr.w)));
    const axR = new T.Vector3(dqr.x, dqr.y, dqr.z);
    if (axR.length() > 1e-6) axR.normalize();
    out.ringRot = {
      axis: rKey, deg: +(angR * 180 / Math.PI).toFixed(1),
      axisDot: +Math.abs(axR.dot(rAxis)).toFixed(3)
    };
    return out;
  });
  check(giz.center.len > 0.05 && giz.center.dotCam < 0.01,
    '中心拖拽 = 屏幕空间平移（位移与视线垂直）', JSON.stringify(giz.center));
  check(giz.plane.len > 0.05 && giz.plane.dz < 0.005,
    '平面手柄 = 两轴平面内平移（XY 面不动 Z）', JSON.stringify(giz.plane));
  check(giz.axis.len > 0.05 && giz.axis.dy < 0.005 && giz.axis.dz < 0.005,
    '轴手柄 = 只沿该轴平移', JSON.stringify(giz.axis));
  check(Math.abs(giz.screenRot.deg - 68.8) < 6 && giz.screenRot.axisDot > 0.99 && giz.screenRot.follow < 0.001,
    '外圈 = 屏幕空间旋转，且旋转环跟随对象轴', JSON.stringify(giz.screenRot));
  check(giz.ringRot.deg > 5 && giz.ringRot.axisDot > 0.99,
    '内圈 = 绕该环自身轴旋转（拖了有反应）', JSON.stringify(giz.ringRot));
  check(giz.uniform.right > 1.2 && giz.uniform.left < 0.9 && giz.uniform.skew < 0.001,
    '中心方块整体缩放（右增大 / 左缩小 / 三轴同步）', JSON.stringify(giz.uniform));
  check(giz.hover.kind === 'axis' && giz.hover.axis === 'x', '悬停手柄高亮', JSON.stringify(giz.hover));  }

  if (want('11.13')) { /* 11.13 挤出：工具一启动就弹属性面板（厚度 / 局部平移 Z / 偏移 / 分段 / 保持面的连续性）；
   * 关闭连接性 = 每张面各自挤出（各长 4 面侧壁），开启 = 整块壳体（只在区域外边界长 6 面，
   * 内部共享边上没有隐藏的内接面）。 */
  ext = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const API = window.modelDesk;
    const m = d.mesh;
    /* 找一对共享一条边的四边形面 */
    const first = Object.create(null);
    let pair = null;
    for (let f = 0; f < m.faceIds.length && !pair; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1], n = e - s;
      if (n !== 4) continue;
      for (let c = 0; c < n; c++) {
        const a = m.faceIndices[s + c], b = m.faceIndices[s + (c + 1) % n];
        const k = a < b ? a + '_' + b : b + '_' + a;
        if (first[k] != null && first[k] !== f) { pair = [first[k], f]; break; }
        first[k] = f;
      }
    }
    const ids = [m.faceIds[pair[0]], m.faceIds[pair[1]]];
    const doc = API.getDocument();
    doc.selection = {
      mode: 'face', nodeIds: doc.selection.nodeIds || [],
      vertexIds: [], edgeIds: [], faceIds: ids
    };
    API.reselect();
    window.SeedCommands.run('mesh.extrude', {});
    await new Promise(r => setTimeout(r, 150));

    const panel = document.getElementById('mdToolPanel');
    const rows = panel ? Array.from(panel.querySelectorAll('.md-hbp-row > span')).map(s => s.textContent) : [];
    const sw = panel ? panel.querySelector('.md-tp-sw') : null;
    const live0 = window.modelDesk.getState().toolLive;
    const preview0 = !!d.scene.getObjectByName('tool-preview-mesh');
    const toggle0 = sw ? { text: sw.textContent.trim(), on: sw.classList.contains('on') } : null;
    /* 默认厚度必须是 0：一启动就沿法线顶出去 0.1 不是「开始挤出」，是「已经挤出过」 */
    const defDist = +Number(((window.SeedTools.current() || {}).params || {}).dist).toFixed(3);
    /* 数值参数全部用滑条：range 数量 = 四个数值参数，number 输入应为 0，右侧读数和参数一致 */
    const slider = {
      ranges: panel ? panel.querySelectorAll('input[type="range"]').length : 0,
      numbers: panel ? panel.querySelectorAll('input[type="number"]').length : 0,
      marks: panel ? Array.from(panel.querySelectorAll('[data-tp-out]')).map(b => b.textContent) : [],
      defDist: defDist
    };

    /* 面板上改厚度 → 预览立刻重算（不需要重新点工具） */
    const thick = panel ? panel.querySelector('input[data-tp="0"]') : null;
    if (thick) {
      thick.value = '0.25';
      thick.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await new Promise(r => setTimeout(r, 80));
    const live1 = window.modelDesk.getState().toolLive;
    const preview1 = !!d.scene.getObjectByName('tool-preview-mesh');
    /* 拖动滑条后，右侧读数必须同步成 0.25 */
    const mark1 = panel ? (panel.querySelector('[data-tp-out="0"]') || {}).textContent : '';

    /* 关掉「保持面的连续性」→ 预览还在，参数为 0 */
    if (sw) sw.click();
    await new Promise(r => setTimeout(r, 80));
    const offState = (window.SeedTools.current() || {}).params || null;

    /* × = 取消：面板收起、预览清掉、网格不动 */
    const closers = panel ? panel.querySelector('[data-tp-act="close"]') : null;
    if (closers) closers.click();
    await new Promise(r => setTimeout(r, 120));
    const afterCancel = {
      panel: !!document.getElementById('mdToolPanel'),
      live: window.modelDesk.getState().toolLive,
      preview: !!d.scene.getObjectByName('tool-preview-mesh')
    };

    const base = { faces: m.faceIds.length, verts: m.vertexIds.length };
    const E = o => window.SeedOps.extrudeFaces(m, Object.assign({ faceIds: ids, dist: 0.1 }, o));
    const on = E({ keepTogether: true });
    const off = E({ keepTogether: false });
    const div = E({ keepTogether: true, divisions: 2 });
    const plain = E({ keepTogether: true, dist: 0.1, offset: 0 });
    const inset = E({ keepTogether: true, dist: 0.1, offset: -0.05 });
    const area = mesh => {
      let sum = 0, p = mesh.positions;
      for (let f = 0; f < mesh.faceIds.length; f++) {
        if (ids.indexOf(mesh.faceIds[f]) < 0) continue;
        const s = mesh.faceOffsets[f], e = mesh.faceOffsets[f + 1], n = e - s;
        let ax = 0, ay = 0, az = 0;
        for (let c = 0; c < n; c++) {
          const i = mesh.faceIndices[s + c], j = mesh.faceIndices[s + ((c + 1) % n)];
          ax += p[i * 3] * p[j * 3 + 1] - p[j * 3] * p[i * 3 + 1];
          ay += p[i * 3 + 1] * p[j * 3 + 2] - p[j * 3 + 1] * p[i * 3 + 2];
          az += p[i * 3 + 2] * p[j * 3] - p[j * 3 + 2] * p[i * 3];
        }
        sum += Math.sqrt(ax * ax + ay * ay + az * az) * 0.5;
      }
      return sum;
    };
    return {
      pairing: pair, ids: ids,
      rows, toggle0, live0, preview0, live1, preview1, offState,
      slider, mark1,
      afterCancel,
      base,
      on: { faces: on.faceIds.length - base.faces, verts: on.vertexIds.length - base.verts },
      off: { faces: off.faceIds.length - base.faces, verts: off.vertexIds.length - base.verts },
      div: { faces: div.faceIds.length - base.faces, verts: div.vertexIds.length - base.verts },
      areaPlain: +area(plain).toFixed(4), areaInset: +area(inset).toFixed(4)
    };
  });
  check(ext.pairing && ext.rows.length === 5 &&
    ext.rows.join('|') === '厚度|局部平移 Z|偏移|分段|保持面的连续性',
    '挤出后弹出属性面板（五个参数齐全）', JSON.stringify(ext.rows));
  check(ext.toggle0 && ext.toggle0.text === '启用' && ext.toggle0.on && ext.live0 && ext.preview0,
    '面板绑在工具会话上（默认保持连接 + 实时预览）', JSON.stringify({ t: ext.toggle0, live: ext.live0, pv: ext.preview0 }));
  check(ext.slider && ext.slider.defDist === 0 && ext.slider.marks[0] === '0.00',
    '挤出默认厚度为 0（箭头停在面上，不是先顶出去）', JSON.stringify(ext.slider));
  check(ext.slider && ext.slider.ranges === 4 && ext.slider.numbers === 0 && ext.mark1 === '0.25',
    '数值参数全是滑条（4 个 range / 0 个 number），读数随拖动同步', JSON.stringify({ slider: ext.slider, mark1: ext.mark1 }));
  check(ext.live1 && ext.preview1 && ext.offState && ext.offState.keep === 0,
    '面板改厚度 / 切开关都实时重算预览', JSON.stringify({ live: ext.live1, pv: ext.preview1, keep: ext.offState && ext.offState.keep }));
  check(ext.afterCancel.live === false && ext.afterCancel.panel === false && ext.afterCancel.preview === false,
    '面板 × = 取消会话（预览与面板一起收起）', JSON.stringify(ext.afterCancel));

  /* 工具箱入口：点一下必须**留下**参数面板并进入 live 会话。
   * 以前的 bug 是走 runToolNow → 立刻 commit，面板只闪一帧，用户根本看不到。 */
  const shelfExtrude = await page.evaluate(async () => {
    const btn = document.querySelector('#mdToolbox [data-md-op="extrude"]');
    if (!btn) return { btn: false };
    btn.click();
    await new Promise(r => setTimeout(r, 180));
    const panel = document.getElementById('mdToolPanel');
    const out = {
      btn: true,
      panel: !!panel,
      live: window.modelDesk.getState().toolLive,
      rows: panel ? panel.querySelectorAll('.md-hbp-row').length : 0,
      title: panel ? (panel.querySelector('.md-hbp-h b') || {}).textContent || '' : '',
      preview: !!window.modelDesk.__debug().scene.getObjectByName('tool-preview-mesh')
    };
    if (panel) {
      const wr = document.getElementById('modelDeskWin').getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      out.insideWin = pr.left >= wr.left - 1 && pr.right <= wr.right + 1 &&
        pr.top >= wr.top - 1 && pr.bottom <= wr.bottom + 1;
      out.rect = { l: Math.round(pr.left), t: Math.round(pr.top), w: Math.round(pr.width) };
    }
    const closer = panel && panel.querySelector('[data-tp-act="close"]');
    if (closer) closer.click();
    await new Promise(r => setTimeout(r, 100));
    out.afterClose = { panel: !!document.getElementById('mdToolPanel'), live: window.modelDesk.getState().toolLive };
    return out;
  });
  check(shelfExtrude.btn && shelfExtrude.panel && shelfExtrude.live && shelfExtrude.rows === 5,
    '工具箱点「挤出」留下参数面板（不再闪一帧就提交）', JSON.stringify(shelfExtrude));
  check(shelfExtrude.insideWin === true,
    '参数面板落在建模窗口内（窗口没最大化也不会跑到屏幕角落）', JSON.stringify(shelfExtrude.rect));
  check(shelfExtrude.afterClose && shelfExtrude.afterClose.panel === false && shelfExtrude.afterClose.live === false,
    '工具箱挤出的面板可关闭并干净取消', JSON.stringify(shelfExtrude.afterClose));
  check(ext.on.faces === 6 && ext.on.verts === 6,
    '保持连接：只在区域外边界长 6 面、共享边共用 6 个新点（无内部隐藏面）', JSON.stringify(ext.on));
  check(ext.off.faces === 8 && ext.off.verts === 8,
    '关闭连接：两张面各自挤出（每张各 4 面侧壁 + 4 个新点）', JSON.stringify(ext.off));
  check(ext.div.faces === 12 && ext.div.verts === 12,
    '分段 2：侧壁拆成两圈（顶面仍是一张面）', JSON.stringify(ext.div));
  check(ext.areaInset < ext.areaPlain * 0.95 && ext.areaPlain > 0,
    '偏移 -0.05 让顶面内缩', 'plain=' + ext.areaPlain + ' inset=' + ext.areaInset);  }



  if (want('11.5#2')) { /* 11.5 UV 编辑器（X5a–X5e）：窗口结构 / 画布 / 拾取 / 变换 / 撤销 / 展开排布 */
  uvOpen = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[data-md-act="uv"]')];
    if (!btns.length) return { ok: false };
    btns[0].click();
    return { ok: true, clicked: btns.length };
  });
  await page.waitForTimeout(360);
  const uvSt0 = await page.evaluate(() => window.modelDesk.getState());
  check(uvOpen.ok && uvSt0.uvOpen && !!await page.$('#mdUvWin'), 'Shelf ◒ 打开 UV 编辑器窗口',
    JSON.stringify({ clicked: uvOpen.clicked, open: uvSt0.uvOpen }));
  /* 底图口径与视口一致：没有图层 / 笔迹 / 烘焙图时不铺任何贴图，
   * 尤其不能把导入时抽出的 slotMaps（已不参与渲染）当成 UV 底图。 */
  check(!uvSt0.uvMap && !uvSt0.uvMapName,
    'UV 底图不回落导入贴图：零图层（白模）不铺底图', JSON.stringify({
      map: uvSt0.uvMap, name: uvSt0.uvMapName
    }));

  const uvUi = await page.evaluate(() => {
    const win = document.getElementById('mdUvWin');
    if (!win) return null;
    return {
      title: win.querySelector('.md-uv-head b').textContent,
      menus: [...win.querySelectorAll('.md-uv-mitem')].map(b => b.textContent),
      groups: [...win.querySelectorAll('.md-uvk-gt span')].map(b => b.textContent),
      kit: (win.querySelector('.md-uvk-head b') || {}).textContent,
      modes: [...win.querySelectorAll('.md-uv-tools [data-uvact^="mode"]')].length,
      canvas: !!document.getElementById('mdUvCanvas'),
      tex: (win.querySelector('.md-uv-tex') || {}).textContent,
      hint: (document.getElementById('mdUvHint') || {}).textContent
    };
  });
  check(!!uvUi && uvUi.title === 'UV 编辑器' && uvUi.kit === 'UV 工具包' && uvUi.canvas,
    '标题栏 / UV 工具包 / 画布都在', uvUi && JSON.stringify({ title: uvUi.title, kit: uvUi.kit }));
  check(!!uvUi && uvUi.menus.length === 11 && uvUi.menus.indexOf('切割/缝合') >= 0,
    '11 个菜单（编辑 / 创建 / 选择 / 切割缝合 / 修改 / 工具 / 视图 / 图像 / 纹理 / UV 集 / 帮助）',
    uvUi && uvUi.menus.join('|'));
  check(!!uvUi && uvUi.groups.join('|') === '图层（当前槽）|固定|按类型选择|软选择|变换|创建|切割和缝合|展开|对齐和捕捉|排列和布局',
    '工具包 10 个折叠组与截图同名同序', uvUi && uvUi.groups.join('|'));

  const uvPix = await page.evaluate(() => {
    const c = document.getElementById('mdUvCanvas');
    if (!c) return null;
    const ctx = c.getContext('2d');
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    let cyan = 0, orange = 0, ink = 0;
    for (let i = 0; i < img.length; i += 4) {
      const r = img[i], g = img[i + 1], b = img[i + 2];
      if (Math.abs(r - 35) + Math.abs(g - 35) + Math.abs(b - 35) > 26) ink++;
      if (r < 130 && g > 140 && b > 160) cyan++;
      if (r > 170 && g > 100 && b < 130) orange++;
    }
    return { w: c.width, h: c.height, cyan, orange, ink };
  });
  check(!!uvPix && uvPix.w > 300 && uvPix.h > 200 && uvPix.cyan + uvPix.orange > 300 && uvPix.ink > 1000,
    '画布真的画出 UV 壳 + 网格（不是空画布）', uvPix && JSON.stringify(uvPix));

  /* 点选：按 uvState 的视图变换把面角 0 换算成屏幕坐标，再真实点一下 */
  const uvPick = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const uv = window.modelDesk.uvState();
    const c = document.getElementById('mdUvCanvas');
    if (!d.mesh || !c || !uv.canvas) return null;
    const rect = c.getBoundingClientRect();
    const meshes = d.mesh;
    let pick = null;
    for (let k = 0; k < meshes.faceIndices.length; k++) {
      const u = meshes.uvs[k * 2], v = meshes.uvs[k * 2 + 1];
      const x = rect.left + uv.canvas.w / 2 + (u - uv.view.cu) * uv.view.scale;
      const y = rect.top + uv.canvas.h / 2 - (v - uv.view.cv) * uv.view.scale;
      if (x > rect.left + 40 && x < rect.right - 12 && y > rect.top + 40 && y < rect.bottom - 12) {
        pick = { corner: k, u, v, x, y }; break;
      }
    }
    return pick;
  });
  check(!!uvPick, '找到一个可见面角用于点选', uvPick && JSON.stringify({ corner: uvPick.corner }));
  if (uvPick) {
    await page.mouse.click(uvPick.x, uvPick.y);
    await page.waitForTimeout(140);
  }
  const uvSel = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { corners: s.uvSelCorners, faces: s.uvSelFaces, mode: s.uvMode, selMode: s.selMode, selFace: s.selFace };
  });
  check(uvSel.corners > 0 && uvSel.faces > 0 && uvSel.selFace > 0,
    '点选 UV 点 → UV 选择集非空，并同步到 3D 面选择', JSON.stringify(uvSel));

  /* 壳模式：点一个壳只选这一个壳的面（回归：曾因 faceIds 过滤写错，点一处就全选）
   * 点击点取「面内质心」而不是顶点：UV 顶点落在多边形边界上，pickFace 的边界测试不稳定，
   * 会偶发点空。质心同时也决定预期：用 pickFace 的命中面反查岛，重叠岛也按实际命中算。 */
  const shellTarget = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    const M = window.SeedModel.Mesh;
    const isl = M.uvIslands(d.mesh);
    const uv = window.modelDesk.uvState();
    const rect = document.getElementById('mdUvCanvas').getBoundingClientRect();
    let best = null;
    for (let f = 0; f < d.mesh.faceIds.length && !best; f++) {
      const s = d.mesh.faceOffsets[f], e = d.mesh.faceOffsets[f + 1];
      if (e - s < 3) continue;
      let cu = 0, cv = 0;
      for (let k = s; k < e; k++) { cu += d.mesh.uvs[k * 2]; cv += d.mesh.uvs[k * 2 + 1]; }
      cu /= (e - s); cv /= (e - s);
      const x = rect.left + uv.canvas.w / 2 + (cu - uv.view.cu) * uv.view.scale;
      const y = rect.top + uv.canvas.h / 2 - (cv - uv.view.cv) * uv.view.scale;
      if (x < rect.left + 40 || x > rect.right - 12 || y < rect.top + 40 || y > rect.bottom - 12) continue;
      const hit = window.SeedUV.pickFace(d.mesh, cu, cv);
      if (!hit) continue;
      const iid = isl.faceIsland[hit.face];
      const faces = iid >= 0 ? isl.islands[iid].faces : [];
      let corners = 0;
      faces.forEach(q => { corners += d.mesh.faceOffsets[q + 1] - d.mesh.faceOffsets[q]; });
      best = { x, y, hitFace: hit.face, faces: faces.length, corners,
        islands: isl.islands.length, totalFaces: d.mesh.faceIds.length };
    }
    window.modelDesk.uvCommand('modeShell');
    /* 先清空：uvPointerDown 在「点中的岛已全选」时不会重设选择集，
     * 上一步点模式可能刚好已经选过这一组角，清掉才能验证壳点击真的写入了选择。 */
    window.modelDesk.uvCommand('selNone');
    return best;
  });
  check(!!shellTarget, '找到一个可点击的 UV 面（取面内质心）',
    shellTarget && JSON.stringify({ hitFace: shellTarget.hitFace, faces: shellTarget.faces }));
  if (shellTarget) {
    await page.mouse.click(shellTarget.x, shellTarget.y);
    await page.waitForTimeout(140);
  }
  const shellSel = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    return { corners: s.uvSelCorners, faces: s.uvSelFaces, mode: s.uvMode };
  });
  check(!!shellTarget && shellSel.mode === 'shell' && shellSel.faces === shellTarget.faces &&
    shellSel.corners === shellTarget.corners &&
    shellTarget.islands > 1 && shellSel.faces < shellTarget.totalFaces,
    '壳模式点一个壳只选该壳的面（不再全选）',
    JSON.stringify({ sel: shellSel, expect: shellTarget }));

  /* 回到点模式，重新点一次那个面角，后续拖动按点模式验证 */
  await page.evaluate(() => window.modelDesk.uvCommand('modePoint'));
  await page.mouse.click(uvPick.x, uvPick.y);
  await page.waitForTimeout(120);

  const uvDrag0 = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    const d = window.modelDesk.__debug();
    return { uvs: Array.from(d.mesh.uvs), undo: s.undo, scale: s.uvScale };
  });
  if (uvPick) {
    await page.mouse.move(uvPick.x, uvPick.y);
    await page.mouse.down();
    await page.mouse.move(uvPick.x + 40, uvPick.y + 20, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(160);
  }
  const uvDrag1 = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    const d = window.modelDesk.__debug();
    return { uvs: Array.from(d.mesh.uvs), undo: s.undo };
  });
  /* 点选可能命中的是一整组同 UV 的面角（接缝重复点），不一定是第一个面角：
   * 所以取全网格里位移最大的那个，断言「像素 → UV」的换算比例。 */
  du = 0, dv = 0, movedCount = 0;
  for (let i = 0; i < uvDrag0.uvs.length; i += 2) {
    const a = uvDrag1.uvs[i] - uvDrag0.uvs[i];
    const b = uvDrag1.uvs[i + 1] - uvDrag0.uvs[i + 1];
    if (Math.abs(a) + Math.abs(b) > 1e-9) movedCount++;
    if (Math.abs(a) > Math.abs(du)) du = a;
    if (Math.abs(b) > Math.abs(dv)) dv = b;
  }
  check(Math.abs(du - 40 / uvDrag0.scale) < 0.02 && Math.abs(dv + 20 / uvDrag0.scale) < 0.02,
    '拖动 UV 点按屏幕像素换算成 UV 位移（右 +40 / 下 +20）',
    JSON.stringify({ du: +du.toFixed(4), dv: +dv.toFixed(4), moved: movedCount, expect: [+(40 / uvDrag0.scale).toFixed(4), +(-20 / uvDrag0.scale).toFixed(4)] }));
  check(movedCount > 0 && uvDrag1.undo === uvDrag0.undo + 1, '一次 UV 拖动只进一条历史', uvDrag0.undo + ' → ' + uvDrag1.undo);

  const uvUndo = await page.evaluate(() => {
    window.modelDesk.undo();
    const d = window.modelDesk.__debug();
    const s = window.modelDesk.getState();
    return { uvs: Array.from(d.mesh.uvs), undo: s.undo };
  });
  restored = 0;
  for (let i = 0; i < uvUndo.uvs.length; i++) if (Math.abs(uvUndo.uvs[i] - uvDrag0.uvs[i]) < 1e-9) restored++;
  check(restored === uvUndo.uvs.length,
    'Ctrl+Z / undo 还原 UV 坐标', restored + '/' + uvUndo.uvs.length);

  const uvSelOps = await page.evaluate(() => {
    const before = window.modelDesk.getState();
    window.modelDesk.uvCommand('selAll');
    const all = { corners: window.modelDesk.getState().uvSelCorners, total: window.modelDesk.__debug().mesh.faceIndices.length };
    window.modelDesk.uvCommand('selNone');
    const none = window.modelDesk.getState().uvSelCorners;
    window.modelDesk.uvCommand('selInvert');
    const inv = window.modelDesk.getState().uvSelCorners;
    return { all, none, inv };
  });
  check(uvSelOps.all.corners === uvSelOps.all.total && uvSelOps.none === 0 && uvSelOps.inv > 0,
    '全选 / 清除 / 反向选择按面角工作', JSON.stringify(uvSelOps));

  /* 自动展开：清空选择 → 对全网格跑；断言 UV 全在 0–1 内、岛之间不重叠 */
  const uvUnwrap = await page.evaluate(() => {
    window.modelDesk.uvCommand('selNone');
    const undo0 = window.modelDesk.getState().undo;
    const ok = window.modelDesk.uvCommand('unwrap');
    const s = window.modelDesk.getState();
    const d = window.modelDesk.__debug();
    const m = d.mesh;
    const uvs = m.uvs;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < uvs.length; i += 2) {
      if (uvs[i] < minU) minU = uvs[i];
      if (uvs[i] > maxU) maxU = uvs[i];
      if (uvs[i + 1] < minV) minV = uvs[i + 1];
      if (uvs[i + 1] > maxV) maxV = uvs[i + 1];
    }
    const isl = window.SeedModel.Mesh.uvIslands(m);
    const boxes = isl.islands.map(is => {
      let a = Infinity, b = Infinity, c = -Infinity, e = -Infinity;
      for (const f of is.faces) {
        for (let k = m.faceOffsets[f]; k < m.faceOffsets[f + 1]; k++) {
          const u = uvs[k * 2], v = uvs[k * 2 + 1];
          if (u < a) a = u; if (u > c) c = u; if (v < b) b = v; if (v > e) e = v;
        }
      }
      return { a, b, c, e };
    });
    let overlap = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      const w = Math.min(A.c, B.c) - Math.max(A.a, B.a);
      const h = Math.min(A.e, B.e) - Math.max(A.b, B.b);
      if (w > 1e-6 && h > 1e-6) overlap++;
    }
    return {
      ok, islands: isl.islands.length, overlap,
      minU: +minU.toFixed(4), maxU: +maxU.toFixed(4), minV: +minV.toFixed(4), maxV: +maxV.toFixed(4),
      undo: s.undo - undo0, faces: m.faceIds.length
    };
  });
  check(uvUnwrap.ok && uvUnwrap.undo === 1 && uvUnwrap.islands > 0,
    '自动展开按壳拍平并记一条历史', JSON.stringify(uvUnwrap));
  check(uvUnwrap.minU >= -1e-6 && uvUnwrap.maxU <= 1 + 1e-6 && uvUnwrap.minV >= -1e-6 && uvUnwrap.maxV <= 1 + 1e-6,
    '展开后 UV 全部落在 0–1 空格内', JSON.stringify({ u: [uvUnwrap.minU, uvUnwrap.maxU], v: [uvUnwrap.minV, uvUnwrap.maxV] }));
  check(uvUnwrap.overlap === 0, '展开后排布的 UV 岛之间没有包围盒重叠', '重叠对数=' + uvUnwrap.overlap + ' / ' + uvUnwrap.islands + ' 岛');

  /* 重排 UV：全部岛装箱 + 等比放大铺满 0–1，互不重叠，可撤销。
   * 与「排布 UV」的区别是会把整批岛放大到接近贴图边界，而不是只按原尺寸摆。 */
  const uvRepack = await page.evaluate(() => {
    const desk = window.modelDesk;
    desk.uvCommand('selNone');
    const undo0 = desk.getState().undo;
    const ok = desk.uvCommand('repack');
    const d = desk.__debug();
    const m = d.mesh;
    const uvs = m.uvs;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < uvs.length; i += 2) {
      if (uvs[i] < minU) minU = uvs[i];
      if (uvs[i] > maxU) maxU = uvs[i];
      if (uvs[i + 1] < minV) minV = uvs[i + 1];
      if (uvs[i + 1] > maxV) maxV = uvs[i + 1];
    }
    const isl = window.SeedModel.Mesh.uvIslands(m);
    const boxes = isl.islands.map(is => {
      let a = Infinity, b = Infinity, c = -Infinity, e = -Infinity;
      for (const f of is.faces) {
        for (let k = m.faceOffsets[f]; k < m.faceOffsets[f + 1]; k++) {
          const u = uvs[k * 2], v = uvs[k * 2 + 1];
          if (u < a) a = u; if (u > c) c = u; if (v < b) b = v; if (v > e) e = v;
        }
      }
      return { a, b, c, e };
    });
    let overlap = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      const w = Math.min(A.c, B.c) - Math.max(A.a, B.a);
      const h = Math.min(A.e, B.e) - Math.max(A.b, B.b);
      if (w > 1e-6 && h > 1e-6) overlap++;
    }
    return {
      ok, undo: desk.getState().undo - undo0,
      islands: isl.islands.length, overlap,
      u: [+minU.toFixed(4), +maxU.toFixed(4)], v: [+minV.toFixed(4), +maxV.toFixed(4)]
    };
  });
  check(uvRepack.ok && uvRepack.undo === 1 && uvRepack.overlap === 0,
    '重排 UV：全部岛装箱后互不重叠，并记一条历史', JSON.stringify(uvRepack));
  check(uvRepack.u[0] >= -1e-6 && uvRepack.u[1] <= 1 + 1e-6 &&
    uvRepack.v[0] >= -1e-6 && uvRepack.v[1] <= 1 + 1e-6,
    '重排后 UV 仍全部落在 0–1 内', JSON.stringify(uvRepack));
  check(Math.max(uvRepack.u[1] - uvRepack.u[0], uvRepack.v[1] - uvRepack.v[0]) > 0.85,
    '重排后等比放大，UV 包围盒铺满贴图（长边 > 85%）', JSON.stringify(uvRepack));

  /* 重排的自适应分支：12 个方块排成一条横带时，装箱能把它们堆成多行放大，
   * 必须选 pack 分支且倍率明显大于「原排布等比铺满」。 */
  const uvRepackPack = await page.evaluate(() => {
    const n = 12, q = [[0, 0], [0.06, 0], [0.06, 0.06], [0, 0.06]];
    const mesh = { uvs: [], faceOffsets: [0], faceIndices: [], faceIds: [], faceSlots: [] };
    for (let i = 0; i < n; i++) {
      for (const c of q) mesh.uvs.push(0.01 + i * 0.07 + c[0], 0.01 + c[1]);
      mesh.faceOffsets.push(mesh.uvs.length / 2);
      mesh.faceIds.push(i);
      mesh.faceSlots.push(0);
      mesh.faceIndices.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3);
    }
    const r = window.SeedUV.repack(mesh, {});
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < mesh.uvs.length; i += 2) {
      if (mesh.uvs[i] < minU) minU = mesh.uvs[i];
      if (mesh.uvs[i] > maxU) maxU = mesh.uvs[i];
      if (mesh.uvs[i + 1] < minV) minV = mesh.uvs[i + 1];
      if (mesh.uvs[i + 1] > maxV) maxV = mesh.uvs[i + 1];
    }
    return {
      mode: r && r.mode, scale: r && +r.scale.toFixed(3),
      inside: minU >= -1e-6 && maxU <= 1 + 1e-6 && minV >= -1e-6 && maxV <= 1 + 1e-6,
      span: [+(maxU - minU).toFixed(3), +(maxV - minV).toFixed(3)]
    };
  });
  check(uvRepackPack.mode === 'pack' && uvRepackPack.scale > 2 && uvRepackPack.inside,
    '重排：横带型 UV 选装箱分支并放大（倍率 > 2），结果仍在 0–1',
    JSON.stringify(uvRepackPack));

  const uvToggles = await page.evaluate(() => {
    const g = document.querySelector('#mdUvWin [data-uvact="grid"]');
    const sn = document.querySelector('#mdUvWin [data-uvact="snap"]');
    const before = window.modelDesk.getState();
    if (g) g.click();
    if (sn) sn.click();
    const after = window.modelDesk.getState();
    return { grid: [before.uvGrid, after.uvGrid], snap: [before.uvSnap, after.uvSnap] };
  });
  check(uvToggles.grid[0] !== uvToggles.grid[1] && uvToggles.snap[0] !== uvToggles.snap[1],
    '工具栏「网格 / 吸附」按钮真的切换状态', JSON.stringify(uvToggles));

  const uvMenu = await page.evaluate(() => {
    const btn = document.querySelector('#mdUvWin .md-uv-mitem');
    btn.click();
    const drop = document.getElementById('mdUvDrop');
    const items = [...drop.querySelectorAll('.md-uv-mi')].map(b => b.querySelector('span').textContent);
    const shown = !drop.hidden;
    btn.click();
    return { label: btn.textContent, shown, items, closed: drop.hidden };
  });
  check(uvMenu.shown && uvMenu.items.indexOf('撤销') >= 0 && uvMenu.closed,
    '菜单能展开 / 收起，编辑菜单含撤销等命令', JSON.stringify({ label: uvMenu.label, items: uvMenu.items.length }));  }

  if (want('11.6#2')) { /* 11.6 X5f 已落地的一半：圆柱/球形投影、棋盘格、缝合、点击提示 */
  const uvProj = await page.evaluate(() => {
    const s0 = window.modelDesk.getState();
    const okCyl = window.modelDesk.uvCommand('projCyl');
    const okSph = window.modelDesk.uvCommand('projSphere');
    const m = window.modelDesk.__debug().mesh;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < m.uvs.length; i += 2) {
      if (m.uvs[i] < minU) minU = m.uvs[i];
      if (m.uvs[i] > maxU) maxU = m.uvs[i];
      if (m.uvs[i + 1] < minV) minV = m.uvs[i + 1];
      if (m.uvs[i + 1] > maxV) maxV = m.uvs[i + 1];
    }
    return {
      okCyl, okSph, undo: window.modelDesk.getState().undo - s0.undo,
      u: [+minU.toFixed(4), +maxU.toFixed(4)], v: [+minV.toFixed(4), +maxV.toFixed(4)]
    };
  });
  check(uvProj.okCyl && uvProj.okSph && uvProj.undo >= 1 &&
    uvProj.u[0] >= -1e-6 && uvProj.u[1] <= 1 + 1e-6 && uvProj.v[0] >= -1e-6 && uvProj.v[1] <= 1 + 1e-6,
    '圆柱 / 球形投影可用且归一化到 0–1', JSON.stringify(uvProj));

  const uvTex = await page.evaluate(() => {
    const c = document.getElementById('mdUvCanvas');
    const ctx = c.getContext('2d');
    const sum = () => {
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
      return s;
    };
    const before = sum();
    document.getElementById('mdUvTex').click();
    const after = sum();
    return { tex: window.modelDesk.getState().uvTex, before, after, label: document.getElementById('mdUvTex').textContent };
  });
  check(uvTex.tex && Math.abs(uvTex.after - uvTex.before) > 50000 && /棋盘格/.test(uvTex.label),
    '棋盘格底图开关真正改画布像素（浅色底上变暗也算）', JSON.stringify({ tex: uvTex.tex, delta: uvTex.after - uvTex.before, label: uvTex.label }));

  const uvStitch = await page.evaluate(() => {
    document.querySelector('#mdUvWin [data-uvact="selAll"]').click();
    const d = window.modelDesk.__debug();
    const m = d.mesh;
    const s = m.faceOffsets[0], e = m.faceOffsets[1];
    const before = [m.uvs[s * 2], m.uvs[s * 2 + 1]];
    for (let k = s; k < e; k++) { m.uvs[k * 2] += 0.015; m.uvs[k * 2 + 1] += 0.008; }
    window.SeedModel.Mesh.bump(m);
    const moved = [m.uvs[s * 2], m.uvs[s * 2 + 1]];
    const u0 = window.modelDesk.getState().undo;
    window.modelDesk.uvCommand('stitch');
    const after = [window.modelDesk.__debug().mesh.uvs[s * 2], window.modelDesk.__debug().mesh.uvs[s * 2 + 1]];
    return { before, moved, after, undo: window.modelDesk.getState().undo - u0, toast: document.getElementById('mdUvToast').textContent };
  });
  check(uvStitch.undo === 1 && Math.abs(uvStitch.after[0] - uvStitch.moved[0]) > 1e-4,
    '缝合把 2% 容差内的选中 UV 点吸到平均位置', JSON.stringify(uvStitch));

  const uvToast = await page.evaluate(() => {
    const mi = [...document.querySelectorAll('#mdUvWin .md-uv-mitem')].find(b => b.textContent === 'UV 集');
    mi.click();
    const todo = [...document.querySelectorAll('#mdUvDrop .md-uv-mi')].find(b => b.dataset.uvtodo);
    if (todo) todo.click();
    const el = document.getElementById('mdUvToast');
    return { has: !!el, on: el.classList.contains('on'), text: el.textContent, todo: !!todo };
  });
  check(uvToast.has && uvToast.todo && uvToast.on && uvToast.text.length > 0,
    '点未实现菜单项时画布内有可见提示（不是「点了没反应」）', JSON.stringify(uvToast));

  /* X5g：沿边切割 / 分离 UV 壳 / 图片底图 */
  /* 先点一个 UV 点，让选择集落在「一个角 + 它周围的几个面」上（与真实操作一致） */
  const seamPoint = await page.evaluate(() => {
    const desk = window.modelDesk;
    desk.uvCommand('selNone');
    desk.uvCommand('modePoint');
    const uv = desk.uvState();
    const d = desk.__debug();
    const c = document.getElementById('mdUvCanvas');
    const rect = c.getBoundingClientRect();
    for (let k = 0; k < d.mesh.faceIndices.length; k++) {
      const u = d.mesh.uvs[k * 2], v = d.mesh.uvs[k * 2 + 1];
      const x = rect.left + uv.canvas.w / 2 + (u - uv.view.cu) * uv.view.scale;
      const y = rect.top + uv.canvas.h / 2 - (v - uv.view.cv) * uv.view.scale;
      if (x > rect.left + 40 && x < rect.right - 12 && y > rect.top + 40 && y < rect.bottom - 12) {
        return { corner: k, x, y };
      }
    }
    return null;
  });
  check(!!seamPoint, '找到一个可见 UV 点用于切割', seamPoint && JSON.stringify({ corner: seamPoint.corner }));
  if (seamPoint) {
    await page.mouse.click(seamPoint.x, seamPoint.y);
    await page.waitForTimeout(160);
  }
  const uvSeam = await page.evaluate(() => {
    const desk = window.modelDesk;
    const Mesh = window.SeedModel.Mesh;
    const m0 = desk.__debug().mesh;
    const seams0 = Mesh.seamCount(m0);
    const isl0 = Mesh.uvIslands(m0).islands.length;
    const faces0 = m0.faceIds.length;
    const selFaces = desk.getState().uvSelFaces;
    const ok = desk.uvCommand('seamCut');
    const m1 = desk.__debug().mesh;
    return {
      ok, selFaces, seams0, seams1: Mesh.seamCount(m1),
      isl0, isl1: Mesh.uvIslands(m1).islands.length,
      faces0, faces1: m1.faceIds.length
    };
  });
  check(uvSeam.ok && uvSeam.selFaces > 0 && uvSeam.seams1 > uvSeam.seams0,
    '沿边切割把选中面的边界落成 UV 缝（岛按缝重算）', JSON.stringify(uvSeam));
  check(uvSeam.isl1 >= uvSeam.isl0,
    '切割后 UV 岛数量只增不减（缝真的阻断合并）', uvSeam.isl0 + ' → ' + uvSeam.isl1);
  check(uvSeam.faces1 === uvSeam.faces0,
    '切割只改 UV 缝标记，不改拓扑（面数不变）', uvSeam.faces0 + ' → ' + uvSeam.faces1);

  const uvSep = await page.evaluate(() => {
    const desk = window.modelDesk;
    const Mesh = window.SeedModel.Mesh;
    const undo0 = desk.getState().undo;
    const ok = desk.uvCommand('sepShells');
    const m = desk.__debug().mesh;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < m.uvs.length; i += 2) {
      if (m.uvs[i] < minU) minU = m.uvs[i];
      if (m.uvs[i] > maxU) maxU = m.uvs[i];
      if (m.uvs[i + 1] < minV) minV = m.uvs[i + 1];
      if (m.uvs[i + 1] > maxV) maxV = m.uvs[i + 1];
    }
    return {
      ok, undo: desk.getState().undo - undo0, seams: Mesh.seamCount(m),
      islands: Mesh.uvIslands(m).islands.length, faces: m.faceIds.length,
      u: [+minU.toFixed(4), +maxU.toFixed(4)], v: [+minV.toFixed(4), +maxV.toFixed(4)]
    };
  });
  check(uvSep.ok && uvSep.undo === 1 && uvSep.islands > 1,
    '分离 UV 壳：边界切开后按 2% 间隙重新排布', JSON.stringify(uvSep));
  check(uvSep.u[0] >= -1e-6 && uvSep.u[1] <= 1 + 1e-6 && uvSep.v[0] >= -1e-6 && uvSep.v[1] <= 1 + 1e-6,
    '分离后 UV 仍在 0–1 空格内', JSON.stringify({ u: uvSep.u, v: uvSep.v }));

  const uvSeamUndo = await page.evaluate(() => {
    const desk = window.modelDesk;
    const Mesh = window.SeedModel.Mesh;
    desk.undo();   /* 分离壳 */
    desk.undo();   /* 沿边切割 */
    const m = desk.__debug().mesh;
    return { seams: Mesh.seamCount(m), faces: m.faceIds.length };
  });
  check(uvSeamUndo.seams === uvSeam.seams0 && uvSeamUndo.faces === uvSeam.faces0,
    '撤销还原 UV 缝（缝标记进指纹与历史）', JSON.stringify({ seams: uvSeamUndo.seams, faces: uvSeamUndo.faces }));

  const texFile = RUN.artifact('uvtex.svg');
  fs.writeFileSync(texFile, '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
    '<rect width="32" height="32" fill="#ff2d55"/></svg>');
  redCount = await page.evaluate(() => {
    const c = document.getElementById('mdUvCanvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 130) red++;
    }
    return red;
  });
  await page.setInputFiles('#mdUvFile', texFile);
  await page.waitForTimeout(600);
  const uvImg = await page.evaluate(() => {
    const desk = window.modelDesk;
    const c = document.getElementById('mdUvCanvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 130) red++;
    }
    return {
      red, image: desk.getState().uvImage, name: desk.getState().uvImageName,
      tex: desk.getState().uvTex
    };
  });
  check(uvImg.image && /uvtex\.svg$/i.test(uvImg.name || '') && uvImg.red > redCount + 200,
    '载入图片后 0–1 范围铺上真实底图（画布像素变化）', JSON.stringify(uvImg));
  check(uvImg.tex === false, '载入图片时自动关闭棋盘格（避免底图发花）', 'tex=' + uvImg.tex);

  const uvImgClear = await page.evaluate(() => {
    window.modelDesk.uvCommand('imgClear');
    const c = document.getElementById('mdUvCanvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 130) red++;
    }
    return { image: window.modelDesk.getState().uvImage, red };
  });
  check(!uvImgClear.image && uvImgClear.red < uvImg.red,
    '清除图片底图后画布恢复（不写文档也能退出）', JSON.stringify(uvImgClear));

  /* UV 底图必须跟「视口里真正显示的那张」对齐：节点级 AI 贴图（node.surface）/
   * 组件表面 / 只挂 material.map 的老资产都不在图层栈里，MIX.hasContent 是 false。
   * 以前只看 MIX → 视口有贴图、UV 编辑器一片空白（「打开 UV 后纹理不见了」）。 */
  const uvLiveMap = await page.evaluate(async () => {
    const d = window.modelDesk.__debug();
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    g.fillStyle = '#22cc44';
    g.fillRect(0, 0, 32, 32);
    const mapImg = new Image();
    mapImg.src = cv.toDataURL('image/png');
    await mapImg.decode();
    const tex = new THREE.Texture(mapImg);
    tex.needsUpdate = true;
    d.store.applySlotTexture(0, tex);
    window.modelDesk.uvCommand('refresh');
    const c = document.getElementById('mdUvCanvas');
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let green = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 1] > 150 && px[i] < 130 && px[i + 2] < 130) green++;
    }
    const out = {
      hasContent: d.mix.hasContent(0),
      live: !!d.store.liveSlotImage(0),
      mapOn: window.modelDesk.getState().uvMapOn,
      green, label: document.getElementById('mdUvTex').textContent,
      imgReady: mapImg.naturalWidth > 0
    };
    /* 还原：别把这张色块留给后面的检查 */
    d.store.applySlotTexture(0, null, { color: '#ffffff' });
    window.modelDesk.uvCommand('refresh');
    return out;
  });
  check(uvLiveMap.imgReady && uvLiveMap.live && uvLiveMap.mapOn && uvLiveMap.green > 2000 &&
    /模型贴图/.test(uvLiveMap.label),
    'UV 底图取「视口里真正显示的那张」（材质贴图不在图层栈里也能显示）', JSON.stringify(uvLiveMap));
  check(uvLiveMap.imgReady && uvLiveMap.live && uvLiveMap.mapOn && uvLiveMap.green > 2000 &&
    /模型贴图/.test(uvLiveMap.label),
    'UV 底图取「视口里真正显示的那张」（材质贴图不在图层栈里也能显示）', JSON.stringify(uvLiveMap));




  /* 线框必须按拓扑画：平面上的 4 张四边面 = 12 条边都要出来。
   * 旧实现按相邻面法线过滤（共面内部边隐藏），这里只剩 8 条，正好把环切 / 细分线吞掉。 */
  wire = await page.evaluate(async () => {
    const M = window.SeedModel.Mesh;
    const m = M.create();
    m.positions = [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 1, 1, 0, 1, 2, 0, 1, 0, 0, 2, 1, 0, 2, 2, 0, 2];
    m.vertexIds = [0, 1, 2, 3, 4, 5, 6, 7, 8]; m.nextVertexId = 9;
    m.faceOffsets = [0, 4, 8, 12, 16];
    m.faceIndices = [0, 1, 4, 3, 1, 2, 5, 4, 3, 4, 7, 6, 4, 5, 8, 7];
    m.faceIds = [0, 1, 2, 3]; m.faceSlots = [0, 0, 0, 0]; m.nextFaceId = 4;
    M.bump(m);
    const beforeFaces = window.modelDesk.getState().faces;
    window.modelDesk.applyMesh(m, 'probe:wireframe');
    await new Promise(r => requestAnimationFrame(r));
    const d = window.modelDesk.__debug();
    const seg = d.edgeLines ? d.edgeLines.geometry.attributes.position.count / 2 : -1;
    const topo = M.ensureEdges(d.mesh).edges.length;
    window.modelDesk.undo();
    await new Promise(r => requestAnimationFrame(r));
    return { seg, topo, beforeFaces, faces: window.modelDesk.getState().faces };
  });
  check(wire.seg === wire.topo && wire.topo === 12 && wire.faces === wire.beforeFaces,
    '线框按实际拓扑画满每条边（共面内部边不再被面法线过滤）', JSON.stringify(wire));


  /* X6：环切（四边环）/ 循环边选择内核 */
  const loopCore = await page.evaluate(() => {
    const M = window.SeedModel.Mesh, Ops = window.SeedOps;
    function grid() {
      const m = M.create();
      const pos = [], ids = [], idx = [];
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 3; x++) { ids.push(y * 3 + x); pos.push(x / 2, y / 2, 0); }
      }
      const quads = [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]];
      quads.forEach(q => q.forEach(v => idx.push(v)));
      m.positions = pos; m.vertexIds = ids; m.nextVertexId = 9;
      m.faceOffsets = [0]; quads.forEach((q, i) => m.faceOffsets.push((i + 1) * 4));
      m.faceIndices = idx; m.faceIds = [0, 1, 2, 3]; m.faceSlots = [0, 0, 0, 0]; m.nextFaceId = 4;
      m.uvs = []; idx.forEach(v => { m.uvs.push((v % 3) / 2, Math.floor(v / 3) / 2); });
      M.bump(m);
      return m;
    }
    const m = grid();
    const ring = Ops.edgeRing(m, 1, 4);
    if (!ring) return { ring: null };
    const cut = Ops.loopCut(m, { aId: 1, bId: 4, count: 1, slide: 0 });
    const allQuad = cut.faceOffsets.every((o, i) => i === 0 || cut.faceOffsets[i] - cut.faceOffsets[i - 1] === 4);
    const m2 = grid();
    const cut2 = Ops.loopCut(m2, { aId: 1, bId: 4, count: 1, slide: 0.3 });
    let mid = null, midCount = 0;
    for (let i = 0; i < cut2.vertexIds.length; i++) {
      if (cut2.vertexIds[i] >= 9) {
        const x = cut2.positions[i * 3], y = cut2.positions[i * 3 + 1];
        if (Math.abs(x - 0.5) < 1e-6) { midCount++; if (!mid) mid = { x: +x.toFixed(4), y: +y.toFixed(4), id: cut2.vertexIds[i] }; }
      }
    }
    const tri = M.create();
    tri.positions = [0, 0, 0, 1, 0, 0, 0, 1, 0]; tri.vertexIds = [0, 1, 2]; tri.nextVertexId = 3;
    tri.faceOffsets = [0, 3]; tri.faceIndices = [0, 1, 2]; tri.faceIds = [0]; tri.faceSlots = [0]; tri.nextFaceId = 1;
    tri.uvs = [0, 0, 1, 0, 0, 1]; M.bump(tri);
    const triCut = Ops.loopCut(tri, { aId: 0, bId: 1, count: 1, slide: 0 });
    const edges = M.ensureEdges(m);
    let loopRec = null;
    edges.edges.forEach(r => { if (r.aId === 1 && r.bId === 4) loopRec = r; });
    const loop = loopRec ? window.SeedSelection.edgeLoop(m, loopRec.id) : [];
    return {
      ring: true,
      ringFaces: ring.faces.length, ringEdges: ring.edges.length, ringClosed: ring.closed,
      faces: cut.faceIds.length, verts: cut.vertexIds.length, allQuad,
      mid, midCount, triRefused: triCut === null, loop: loop.length,
      tool: !!window.SeedTools.lookup('tool.loopcut'),
      params: (window.SeedTools.lookup('tool.loopcut') || {}).params ? window.SeedTools.lookup('tool.loopcut').params.length : 0
    };
  });
  check(loopCore.ring && loopCore.ringFaces === 2 && loopCore.ringEdges === 3 && !loopCore.ringClosed,
    '边环遍历：选中边所在环认出 2 张四边面 / 3 条环边', JSON.stringify(loopCore));
  check(loopCore.faces === 6 && loopCore.verts === 12 && loopCore.allQuad,
    '环切：2 张四边面切成 4 张，总面数 4 → 6，新面全是四边', JSON.stringify({ faces: loopCore.faces, verts: loopCore.verts }));
  check(loopCore.mid && loopCore.midCount === 1 && Math.abs(loopCore.mid.y - 0.3235) < 0.01,
    '滑移 0.3（t=0.647）时环边只有一个共享切点，反向半边没有错开', JSON.stringify({ mid: loopCore.mid, n: loopCore.midCount }));
  check(loopCore.triRefused, '三角面 / n 边环拒绝环切（不留 T 形接点）', 'triCut=' + loopCore.triRefused);
  check(loopCore.loop === 2, '循环边选择：3×3 网格上 1-4 边得到 1-4 / 4-7 两条边', 'loop=' + loopCore.loop);
  check(loopCore.tool && loopCore.params === 2,
    '环切已注册为 live 工具（条数 / 滑移两个参数）', JSON.stringify({ tool: loopCore.tool, params: loopCore.params }));

  /* 入口盘点：工具箱行 + 命令表都得能找到同一个环切（顶部工具架已并入工具箱） */
  const loopEntry = await page.evaluate(() => {
    const host = document.getElementById('modelDeskHost');
    return {
      n: host.querySelectorAll('[data-md-op="loopcut"]').length,
      toolboxLabel: (host.querySelector('.md-op[data-md-op="loopcut"] .md-op-lb') || {}).textContent || '',
      cmd: !!window.SeedCommands.lookup('mesh.loopcut')
    };
  });
  check(loopEntry.n >= 1 && loopEntry.toolboxLabel === '环切' && loopEntry.cmd,
    '环切有工具箱行 + 命令表两个入口',
    JSON.stringify(loopEntry));

  /* 三角转四边：成对三角并成四边；UV 接缝不并；单三角不并；三个入口都能找到 */
  const t2q = await page.evaluate(() => {
    const M = window.SeedModel.Mesh, Ops = window.SeedOps;
    function square(seam) {
      const m = M.create();
      m.positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
      m.vertexIds = [0, 1, 2, 3]; m.nextVertexId = 4;
      m.faceOffsets = [0, 3, 6];
      m.faceIndices = [0, 1, 2, 0, 2, 3];
      m.faceIds = [0, 1]; m.faceSlots = [0, 0]; m.nextFaceId = 2;
      m.uvs = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
      if (seam) m.uvs[8] = 0.5;              /* 三角 2 在共享点 2 的 UV 与三角 1 不一致 */
      M.bump(m);
      return m;
    }
    const m = square(false);
    const q = Ops.trisToQuads(m);
    const seam = square(true);
    const single = M.create();
    single.positions = [0, 0, 0, 1, 0, 0, 0, 1, 0]; single.vertexIds = [0, 1, 2]; single.nextVertexId = 3;
    single.faceOffsets = [0, 3]; single.faceIndices = [0, 1, 2]; single.faceIds = [0]; single.faceSlots = [0];
    single.nextFaceId = 1; M.bump(single);
    const host = document.getElementById('modelDeskHost');
    return {
      before: m.faceIds.length, after: q ? q.faceIds.length : -1,
      corners: q ? q.faceOffsets[1] - q.faceOffsets[0] : -1,
      originalUntouched: m.faceIds.length === 2,
      seamNull: Ops.trisToQuads(seam) === null,
      singleNull: Ops.trisToQuads(single) === null,
      cmd: !!window.SeedCommands.lookup('mesh.trisToQuads'),
      entries: host.querySelectorAll('[data-md-op="tris-to-quads"]').length
    };
  });
  check(t2q.after === 1 && t2q.corners === 4 && t2q.originalUntouched,
    '三角转四边：成对三角并成 1 张四边（原网格不被原地改）', JSON.stringify(t2q));
  check(t2q.seamNull && t2q.singleNull, '三角转四边：UV 接缝 / 单张三角明确拒绝', JSON.stringify({ seam: t2q.seamNull, single: t2q.singleNull }));
  check(t2q.cmd && t2q.entries >= 1, '三角转四边有工具箱行 + 命令表入口', JSON.stringify({ cmd: t2q.cmd, entries: t2q.entries }));

  /* 统一法线朝向：绕序不一致的四面体 → 全部朝外；UV 跟着角一起翻；原网格不动 */
  const unify = await page.evaluate(() => {
    const M = window.SeedModel.Mesh, Ops = window.SeedOps;
    function tetra() {
      const m = M.create();
      m.positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
      m.vertexIds = [0, 1, 2, 3]; m.nextVertexId = 4;
      m.faceOffsets = [0, 3, 6, 9, 12];
      /* 四个面都朝外（右手绕序） */
      m.faceIndices = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2];
      m.faceIds = [0, 1, 2, 3]; m.faceSlots = [0, 0, 0, 0]; m.nextFaceId = 4;
      m.uvs = [];
      for (let f = 0; f < 4; f++) {
        for (let c = m.faceOffsets[f]; c < m.faceOffsets[f + 1]; c++) {
          const v = m.faceIndices[c] * 3;
          m.uvs.push(m.positions[v], m.positions[v + 1]);
        }
      }
      M.bump(m);
      return m;
    }
    /* 翻掉两个面，模拟 AI 生成模型常见的绕序不一致 */
    const broken = tetra();
    for (const f of [1, 3]) {
      const s = broken.faceOffsets[f], e = broken.faceOffsets[f + 1];
      const idx = broken.faceIndices.slice(s, e).reverse();
      const uv = [];
      for (let c = e - 1; c >= s; c--) uv.push(broken.uvs[c * 2], broken.uvs[c * 2 + 1]);
      broken.faceIndices.splice(s, e - s, ...idx);
      broken.uvs.splice(s * 2, (e - s) * 2, ...uv);
    }
    M.bump(broken);
    const before = broken.faceIndices.slice();
    const out = Ops.unifyWinding(broken);
    const center = [0.25, 0.25, 0.25];
    let outward = 0, uvOk = true, vol = 0;
    for (let f = 0; f < out.faceIds.length; f++) {
      const s = out.faceOffsets[f], e = out.faceOffsets[f + 1];
      const p0 = out.faceIndices[s] * 3;
      let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
      for (let k = s + 1; k < e - 1; k++) {
        const a = out.faceIndices[k] * 3, b = out.faceIndices[k + 1] * 3;
        const ax = out.positions[a] - out.positions[p0], ay = out.positions[a + 1] - out.positions[p0 + 1], az = out.positions[a + 2] - out.positions[p0 + 2];
        const bx = out.positions[b] - out.positions[p0], by = out.positions[b + 1] - out.positions[p0 + 1], bz = out.positions[b + 2] - out.positions[p0 + 2];
        nx += ay * bz - az * by; ny += az * bx - ax * bz; nz += ax * by - ay * bx;
        vol += out.positions[p0] * (ay * bz - az * by) + out.positions[p0 + 1] * (az * bx - ax * bz) + out.positions[p0 + 2] * (ax * by - ay * bx);
      }
      for (let c = s; c < e; c++) { cx += out.positions[out.faceIndices[c] * 3]; cy += out.positions[out.faceIndices[c] * 3 + 1]; cz += out.positions[out.faceIndices[c] * 3 + 2]; }
      cx /= (e - s); cy /= (e - s); cz /= (e - s);
      if (nx * (cx - center[0]) + ny * (cy - center[1]) + nz * (cz - center[2]) > 0) outward++;
    }
    for (let f = 0; f < out.faceIds.length; f++) {
      for (let c = out.faceOffsets[f]; c < out.faceOffsets[f + 1]; c++) {
        const v = out.faceIndices[c] * 3;
        if (Math.abs(out.uvs[c * 2] - out.positions[v]) > 1e-6 ||
            Math.abs(out.uvs[c * 2 + 1] - out.positions[v + 1]) > 1e-6) uvOk = false;
      }
    }
    return {
      flipped: out._flipped, faces: out.faceIds.length, outward, vol: +vol.toFixed(4), uvOk,
      untouched: broken.faceIndices.join(',') === before.join(','),
      cmd: !!window.SeedCommands.lookup('mesh.unifyNormals'),
      entries: document.querySelectorAll('#modelDeskHost [data-md-op="unify-normals"]').length
    };
  });
  check(unify.flipped > 0 && unify.outward === 4, '统一法线朝向：绕序不一致的四面体全部翻成朝外',
    JSON.stringify({ flipped: unify.flipped, outward: unify.outward + '/4', vol: unify.vol }));
  check(unify.vol > 0 && unify.uvOk && unify.untouched, '统一法线朝向：UV 跟着角一起翻，原网格不被原地改',
    JSON.stringify({ vol: unify.vol, uvOk: unify.uvOk, untouched: unify.untouched }));
  check(unify.cmd && unify.entries >= 1, '统一法线有工具箱行 + 命令表入口',
    JSON.stringify({ cmd: unify.cmd, entries: unify.entries }));

  /* 入口不能只有图标：菜单里要有能按文字找到的条目（窄窗口里图标会被裁） */
  const menuUnify = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.md-mitem[data-md-menu]'))
      .find(b => b.textContent.trim() === '修改');
    if (!btn) return { error: '没有「修改」菜单' };
    btn.click();
    const drop = document.querySelector('.md-drop:not([hidden])');
    const items = drop ? Array.from(drop.querySelectorAll('.md-mi span')).map(x => x.textContent.trim()) : [];
    return { items };
  });
  await page.keyboard.press('Escape');
  check(!menuUnify.error && menuUnify.items.some(t => t.indexOf('统一法线朝向') >= 0),
    '「修改」菜单：能用文字找到「统一法线朝向（修纯黑面）」', JSON.stringify(menuUnify.items));

  /* 平滑角：90° 硬边在 60° 下必须拆成两组法线；180° 仍是一组（旧行为不变） */
  const smooth = await page.evaluate(() => {
    const M = window.SeedModel.Mesh;
    const m = M.create();
    /* 地板 + 竖墙共享一条边，夹角 90° */
    m.positions = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0];
    m.vertexIds = [0, 1, 2, 3, 4, 5]; m.nextVertexId = 6;
    m.faceOffsets = [0, 4, 8];
    m.faceIndices = [0, 3, 2, 1, 0, 1, 4, 5];
    m.faceIds = [0, 1]; m.faceSlots = [0, 0]; m.nextFaceId = 2;
    m.uvs = [];
    for (let f = 0; f < 2; f++) {
      for (let c = m.faceOffsets[f]; c < m.faceOffsets[f + 1]; c++) {
        const v = m.faceIndices[c] * 3;
        m.uvs.push(m.positions[v], m.positions[v + 2]);
      }
    }
    M.bump(m);
    const hard = M.clone(m); hard.smoothAngle = 60;
    const soft = M.clone(m); soft.smoothAngle = 180;
    const gh = M.buildGeometry(hard, {});
    const gs = M.buildGeometry(soft, {});
    const nh = gh.getAttribute('normal'), ns = gs.getAttribute('normal');
    /* 用「渲染顶点数」判拆没拆：90° 硬边在 60° 下拆成 8 个，180° 仍焊成 6 个 */
    let minLen = Infinity;
    for (let i = 0; i < nh.count; i++) {
      minLen = Math.min(minLen, Math.sqrt(nh.getX(i) ** 2 + nh.getY(i) ** 2 + nh.getZ(i) ** 2));
    }
    const rt = M.fromJSON(M.toJSON(hard));
    return {
      hardVerts: nh.count, softVerts: ns.count,
      minLen: +minLen.toFixed(4), roundTrip: rt.smoothAngle,
      geoOk: !!(gh.getAttribute('position') && gh.getAttribute('uv'))
    };
  });
  check(smooth.hardVerts === 8 && smooth.softVerts === 6,
    '平滑角 60° 把 90° 硬边拆成两组法线，180° 保持旧的全平滑',
    JSON.stringify({ hard: smooth.hardVerts, soft: smooth.softVerts }));
  check(smooth.minLen > 0.99 && smooth.roundTrip === 60 && smooth.geoOk,
    '拆分后的法线都是单位向量，平滑角能存进文档 JSON', JSON.stringify(smooth));



  try {
    const uvwin = await page.$('#mdUvWin');
    if (uvwin) {
      const shot = await RUN.shot(uvwin, 'uv-window.png');
      if (shot) info('UV 窗口截图', shot);
    }
  } catch (e) { info('UV 截图失败', String(e && e.message)); }

  const uvClose = await page.evaluate(() => {
    const b = document.querySelector('#mdUvWin [data-uvact="close"]');
    if (b) b.click();
    return { open: window.modelDesk.getState().uvOpen, dom: !!document.getElementById('mdUvWin') };
  });
  check(!uvClose.open && !uvClose.dom, '关闭按钮移除窗口并复位 uvOpen', JSON.stringify(uvClose));  }

  if (want('11.14')) { /* 11.14 挤出专用操纵器：法线箭头（拖 = 厚度）+ 箭头根部轴心方柄（右拖放大 / 左拖缩小顶面）。
   * 断言以「参数 + 面板数字 + 历史」为准，不依赖截图。 */
  const extGiz = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug();
    const T = window.THREE, M = window.SeedModel.Mesh;
    const canvas = d.canvas, r = canvas.getBoundingClientRect();
    const send = (target, type, x, y, id) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, button: 0, pointerId: id, clientX: x, clientY: y
    }));
    const wait = ms => new Promise(res => setTimeout(res, ms));
    const proj = v => {
      const p = v.clone().project(d.camera);
      return { x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height };
    };
    /* 挑一张「法线不冲着相机」的四边形面：箭头在屏幕上要有足够长度才拖得动 */
    const pm = d.pivot.matrixWorld, m0 = d.mesh;
    let best = null;
    for (let f = 0; f < m0.faceIds.length; f++) {
      const s = m0.faceOffsets[f], e = m0.faceOffsets[f + 1], n = e - s;
      if (n !== 4) continue;
      const tn = [0, 0, 0];
      M.triNormal(m0, f, tn);
      const nv = new T.Vector3(tn[0], tn[1], tn[2]).transformDirection(pm).normalize();
      const c = { x: 0, y: 0, z: 0 };
      for (let k = s; k < e; k++) {
        const vi = m0.faceIndices[k];
        c.x += m0.positions[vi * 3]; c.y += m0.positions[vi * 3 + 1]; c.z += m0.positions[vi * 3 + 2];
      }
      c.x /= n; c.y /= n; c.z /= n;
      const cw = new T.Vector3(c.x, c.y, c.z).applyMatrix4(pm);
      const a = proj(cw), b = proj(cw.clone().addScaledVector(nv, 0.3));
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (!best || len > best.len) best = { f: f, id: m0.faceIds[f], len: len, n: nv.toArray() };
    }
    if (!best) return { best: null };
    const doc = API.getDocument();
    doc.selection = { mode: 'face', nodeIds: doc.selection.nodeIds || [], vertexIds: [], edgeIds: [], faceIds: [best.id] };
    API.reselect();
    window.SeedCommands.run('mesh.extrude', {});
    await wait(260);

    const g = API.__debug().extrudeGizmo;
    const out = { best: { id: best.id, px: +best.len.toFixed(1) }, has: !!g };
    if (!g) return out;
    out.visible = g.group.visible === true;
    out.parts = g.group.children.length;
    out.basePx = g.basePx && { x: Math.round(g.basePx.x), y: Math.round(g.basePx.y) };
    out.tipPx = g.tipPx && { x: Math.round(g.tipPx.x), y: Math.round(g.tipPx.y) };
    out.tipLen = Math.round(Math.hypot(g.tipPx.x - g.basePx.x, g.tipPx.y - g.basePx.y));
    out.transformHidden = !(d.gizmo.group && d.gizmo.group.visible);
    /* 箭头方向 = 手柄局部 +Y 经四元数旋转；必须和所选面的世界法线同向（以前是 45° 斜的） */
    const gdir = new T.Vector3(0, 1, 0).applyQuaternion(g.group.quaternion).normalize();
    const fdir = new T.Vector3(best.n[0], best.n[1], best.n[2]).normalize();
    out.align = {
      dir: gdir.toArray().map(v => +v.toFixed(3)),
      faceN: fdir.toArray().map(v => +v.toFixed(3)),
      dot: +gdir.dot(fdir).toFixed(3)
    };

    /* 悬停光标：根部 = ew-resize，杆身 = grab */
    const tip = { x: r.left + g.tipPx.x, y: r.top + g.tipPx.y };
    const base = { x: r.left + g.basePx.x, y: r.top + g.basePx.y };
    send(canvas, 'pointermove', tip.x, tip.y, 31);
    out.cursorTip = canvas.style.cursor;
    send(canvas, 'pointermove', base.x, base.y, 31);
    out.cursorRoot = canvas.style.cursor;

    /* 拖箭头 → dist 增加；面板输入框同步 */
    const ax = { x: g.tipPx.x - g.basePx.x, y: g.tipPx.y - g.basePx.y };
    const al = Math.hypot(ax.x, ax.y) || 1;
    const distBefore = +Number(window.SeedTools.current().params.dist).toFixed(3);
    send(canvas, 'pointerdown', tip.x, tip.y, 32);
    for (let i = 1; i <= 6; i++) {
      send(window, 'pointermove', tip.x + ax.x / al * 90 * i / 6, tip.y + ax.y / al * 90 * i / 6, 32);
    }
    send(window, 'pointerup', tip.x + ax.x / al * 90, tip.y + ax.y / al * 90, 32);
    await wait(140);
    const distAfter = +Number(window.SeedTools.current().params.dist).toFixed(3);
    const panel = document.getElementById('mdToolPanel');
    const thickInput = panel && panel.querySelector('input[data-tp="0"]');
    out.dist = { before: distBefore, after: distAfter };
    out.panelSync = thickInput ? +Number(thickInput.value).toFixed(3) : null;

    /* 箭头拖完后根部已经跟着厚度走了：按新的 basePx 再取根部方柄 */
    const gNow = API.__debug().extrudeGizmo;
    const base2 = { x: r.left + gNow.basePx.x, y: r.top + gNow.basePx.y };
    /* 拖根部方柄：右 = 外扩（offset > 0）、左 = 收缩（offset < 0） */
    send(canvas, 'pointerdown', base2.x, base2.y, 33);
    for (let i = 1; i <= 6; i++) send(window, 'pointermove', base2.x + 72 * i / 6, base2.y, 33);
    send(window, 'pointerup', base2.x + 72, base2.y, 33);
    await wait(120);
    const offR = +Number(window.SeedTools.current().params.offset).toFixed(3);
    /* 第二次必须仍从手柄所在位置按下（按住时移动了 72px 不代表手柄跟着走） */
    send(canvas, 'pointerdown', base2.x, base2.y, 34);
    for (let i = 1; i <= 8; i++) send(window, 'pointermove', base2.x - 144 * i / 8, base2.y, 34);
    send(window, 'pointerup', base2.x - 144, base2.y, 34);
    await wait(120);
    const offL = +Number(window.SeedTools.current().params.offset).toFixed(3);
    out.offset = { right: offR, left: offL };

    /* Enter 提交：一条历史，手柄收起，变换手柄回来 */
    const st0 = API.getState();
    API.commitTool();
    await wait(220);
    const st1 = API.getState();
    const gAfter = API.__debug().extrudeGizmo;
    out.commit = {
      live: st1.toolLive, panel: !!document.getElementById('mdToolPanel'),
      undo: st1.undo - st0.undo, faces: st1.meshHash !== st0.meshHash,
      gizmoHidden: !gAfter || gAfter.group.visible !== true,
      transformBack: !!(d.gizmo.target)
    };
    /* 预览收起后，正式实体 / 边线必须原样回来（预览期间被 mdPreviewOff 藏起来的那批） */
    let leftOff = 0;
    API.__debug().pivot.traverse(function (o) { if (o.userData && o.userData.mdPreviewOff) leftOff++; });
    out.commit.offLeft = leftOff;
    out.commit.previewGone = !API.__debug().toolPreview;

    /* 再开一次，拖箭头后取消：网格与历史必须无痕 */
    const m1 = API.__debug().mesh;
    let fid = null;
    for (let f = 0; f < m1.faceIds.length; f++) {
      if (m1.faceOffsets[f + 1] - m1.faceOffsets[f] === 4) { fid = m1.faceIds[f]; break; }
    }
    const d1 = API.getDocument();
    d1.selection = { mode: 'face', nodeIds: d1.selection.nodeIds || [], vertexIds: [], edgeIds: [], faceIds: [fid] };
    API.reselect();
    window.SeedCommands.run('mesh.extrude', {});
    await wait(220);
    const g2 = API.__debug().extrudeGizmo;
    const undoBefore = API.getState().undo, hashBefore = API.getState().meshHash;
    if (g2 && g2.basePx) {
      const t2 = { x: r.left + g2.tipPx.x, y: r.top + g2.tipPx.y };
      send(canvas, 'pointerdown', t2.x, t2.y, 35);
      send(window, 'pointermove', t2.x + 40, t2.y, 35);
      send(window, 'pointerup', t2.x + 40, t2.y, 35);
      await wait(100);
    }
    API.cancelTool();
    await wait(200);
    const st2 = API.getState();
    out.cancel = {
      live: st2.toolLive, undo: st2.undo - undoBefore, historyClean: st2.meshHash === hashBefore,
      gizmoHidden: !(API.__debug().extrudeGizmo && API.__debug().extrudeGizmo.group.visible),
      transformBack: !!(d.gizmo.target)
    };
    return out;
  });
  check(extGiz.has && extGiz.visible && extGiz.parts === 3 && extGiz.tipLen > 40,
    '挤出会话里出现专用箭头（杆 + 锥头 + 根部轴心柄，屏幕长度够拖）',
    JSON.stringify({ visible: extGiz.visible, parts: extGiz.parts, tipLen: extGiz.tipLen }));
  check(extGiz.align && extGiz.align.dot > 0.999,
    '箭头沿所选面的真实法线（不再偏成 45°）', JSON.stringify(extGiz.align));
  check(extGiz.cursorTip === 'grab' && extGiz.cursorRoot === 'ew-resize',
    '箭头 / 轴心柄悬停光标（grab / ew-resize）', JSON.stringify({ tip: extGiz.cursorTip, root: extGiz.cursorRoot }));
  check(extGiz.dist && extGiz.dist.after > extGiz.dist.before + 0.05 && extGiz.panelSync === extGiz.dist.after,
    '沿箭头轴向拖 = 厚度变大（面板数字同步）', JSON.stringify(extGiz.dist) + ' panel=' + extGiz.panelSync);
  check(extGiz.offset && extGiz.offset.right > 0.02 && extGiz.offset.left < -0.02,
    '轴心方柄右拖放大 / 左拖缩小顶面（offset 正负）', JSON.stringify(extGiz.offset));
  check(extGiz.commit && extGiz.commit.live === false && extGiz.commit.panel === false &&
    extGiz.commit.undo === 1 && extGiz.commit.faces === true && extGiz.commit.gizmoHidden === true,
    'Enter 提交：一条历史、手柄收起', JSON.stringify(extGiz.commit));
  check(extGiz.commit.offLeft === 0 && extGiz.commit.previewGone === true,
    '提交后预览退场，正式实体 / 边线恢复显示', JSON.stringify({ offLeft: extGiz.commit.offLeft, previewGone: extGiz.commit.previewGone }));
  check(extGiz.cancel && extGiz.cancel.live === false && extGiz.cancel.undo === 0 &&
    extGiz.cancel.historyClean === true && extGiz.cancel.gizmoHidden === true,
    'Esc 取消：网格与历史无痕、手柄收起', JSON.stringify(extGiz.cancel));
  check(extGiz.transformHidden === true && extGiz.commit.transformBack === true,
    '挤出会话里变换手柄让位，提交后恢复', JSON.stringify({ hidden: extGiz.transformHidden, back: extGiz.commit.transformBack }));  }

  if (want('11.15')) { /* 11.15 绘画工具箱：左上角模式切换 → 笔刷设置 → 在模型上画一笔，贴图写回文档 */
  const paintTab = await page.evaluate(() => {
    const b = document.querySelector('[data-md-editor-btn="paint"]');
    if (b) b.click();
    const s = window.modelDesk.getState();
    const box = document.getElementById('mdPaintBox');
    const tb = document.getElementById('mdToolbox');
    const cs = tb ? getComputedStyle(tb) : null;
    const right = document.querySelector('.md-right'), props = document.querySelector('.md-props');
    return {
      kind: s.tbKind, boxVisible: !!(box && !box.hidden), toolboxHidden: !!(cs && cs.display === 'none'),
      hasBrush: !!document.getElementById('mdBrushSel'), hasSize: !!document.getElementById('mdBrushSize'),
      hasMask: !!document.getElementById('mdPaintMask'),
      dir: getComputedStyle(right).flexDirection,
      propsHidden: getComputedStyle(props).display === 'none',
      /* 模式切换只在左上角：右侧栏不再有建模 / 绘画页签，只留属性开关 */
      modeTabs: document.querySelectorAll('[data-md-tbk]').length,
      hasPropsToggle: !!document.getElementById('mdPropsToggle'),
      propsToggleHidden: (() => {
        const b = document.getElementById('mdPropsToggle');
        return !b || getComputedStyle(b).display === 'none';
      })(),
      rightTitle: (document.getElementById('mdRightTitle') || {}).textContent || '',
      /* 编辑器模式：左上角开关同时也是「绘制界面」的入口 */
      editor: document.querySelector('.md-app').dataset.mdEditor,
      barShown: !document.getElementById('mdPaintBar').hidden,
      shelfGone: !document.querySelector('.md-shelf'),
      stripDisplay: getComputedStyle(document.querySelector('.md-strip')).display
    };
  });
  check(paintTab.kind === 'paint' && paintTab.boxVisible && paintTab.toolboxHidden && paintTab.hasBrush && paintTab.hasSize,
    '绘画工具箱页签切出笔刷面板，建模工具箱让位', JSON.stringify(paintTab));
  check(paintTab.dir === 'column' && paintTab.propsHidden && paintTab.hasMask &&
    paintTab.modeTabs === 0 && paintTab.hasPropsToggle && paintTab.propsToggleHidden &&
    paintTab.rightTitle === '绘画工具箱',
    '右侧只留绘画工具箱：模式切换在左上角，属性入口不进绘制模式',
    JSON.stringify({ dir: paintTab.dir, propsHidden: paintTab.propsHidden, modeTabs: paintTab.modeTabs, propsToggleHidden: paintTab.propsToggleHidden, title: paintTab.rightTitle }));
  check(paintTab.editor === 'paint' && paintTab.barShown === true &&
    paintTab.shelfGone === true && paintTab.stripDisplay === 'none',
    '绘制模式：顶部换成笔刷条，建模竖条整排收起，顶部工具架已移除',
    JSON.stringify({ editor: paintTab.editor, bar: paintTab.barShown, shelfGone: paintTab.shelfGone, strip: paintTab.stripDisplay }));

  /* 绘制模式左侧专业工具栏：清单 + 选中态与 st.paint.tool 同步。
   * 这是「参考图像编辑器」那一列的地基 —— 工具不在 = 界面退化成只有一支画笔。 */
  const paintRail = await page.evaluate(() => {
    const rail = document.getElementById('mdPaintRail');
    const rb = rail ? rail.getBoundingClientRect() : null;
    const ids = Array.from(document.querySelectorAll('#mdPaintRail [data-md-ptool]')).map(b => b.dataset.mdPtool);
    /* 工具下方必须常显「名称 + 快捷键」，而不是只靠 title 悬停 */
    const labels = Array.from(document.querySelectorAll('#mdPaintRail .md-prbtn')).map(b => {
      const box = b.querySelector('.md-prname');
      const kb = box ? box.querySelector('kbd') : null;
      const rc = box ? box.getBoundingClientRect() : null;
      return {
        name: box && box.firstChild ? String(box.firstChild.nodeValue || '').trim() : '',
        key: kb ? String(kb.textContent || '').trim() : '',
        visible: !!(rc && rc.width > 0 && rc.height > 0)
      };
    });
    const picks = [];
    for (const t of ['select', 'pencil', 'blur', 'smudge', 'picker', 'wand', 'eraser', 'brush']) {
      const b = document.querySelector('#mdPaintRail [data-md-ptool="' + t + '"]');
      if (b) b.click();
      picks.push({ t, tool: window.modelDesk.getState().paintTool, on: !!(b && b.classList.contains('on')) });
    }
    return { shown: !!(rail && !rail.hidden && rb && rb.width > 0 && rb.height > 0), ids, picks, labels };
  });
  check(paintRail.shown && paintRail.ids.length === 8 &&
    ['select', 'brush', 'pencil', 'eraser', 'blur', 'smudge', 'picker', 'wand'].every(t => paintRail.ids.indexOf(t) >= 0),
    '绘制模式：左侧工具栏含选取 / 画笔 / 铅笔 / 橡皮 / 模糊 / 涂抹 / 吸管 / 魔棒 8 个工具',
    paintRail.ids.join(','));
  check(paintRail.picks.every(x => x.t === x.tool && x.on),
    '点选左侧工具：paintTool 与选中态同步',
    paintRail.picks.map(x => x.t + '=' + x.tool + (x.on ? '✓' : '✗')).join(' '));

  /* 工具名 + 快捷键必须常显在每个按钮下方（含动作型「岛填充」） */
  const wantKeys = { '选取': 'V', '画笔': 'B', '铅笔': 'P', '橡皮': 'E', '模糊': 'R', '涂抹': 'T', '吸管': 'I', '魔棒': 'W', '岛填充': 'G' };
  const labelBad = paintRail.labels.filter(x => !x.visible || wantKeys[x.name] !== x.key);
  check(paintRail.labels.length === Object.keys(wantKeys).length && labelBad.length === 0,
    '绘制工具下方常显功能名称 + 快捷键',
    paintRail.labels.map(x => x.name + (x.key ? ' ' + x.key : '')).join(' / '));

  /* 快捷键必须真的切工具：V/B/P/E/R/T/I/W。最后按 B 回到画笔，后续用例沿用原状态。 */
  const keyWant = { V: 'select', P: 'pencil', E: 'eraser', R: 'blur', T: 'smudge', I: 'picker', W: 'wand', B: 'brush' };
  const keyPicks = [];
  for (const key of Object.keys(keyWant)) {
    await page.keyboard.press(key);
    keyPicks.push({ key, want: keyWant[key], now: await page.evaluate(() => window.modelDesk.getState().paintTool) });
  }
  check(keyPicks.every(x => x.want === x.now),
    '绘制快捷键 V/B/P/E/R/T/I/W 切换对应工具',
    keyPicks.map(x => x.key + '=' + x.now + (x.now === x.want ? '✓' : '✗')).join(' '));

  /* 零图层 = 白模：起笔不从导入贴图 / 槽底色起工作副本，而是从白底开始。
   * 这里用一张没有像素的 Texture 冒充「导入底图还在解码」：
   * 吸管此时只提示、不改颜色（更不能建白底工作副本把整片模型刷白），
   * 落笔照样从白底生成工作副本与 stroke 层。 */
  const loadingBase = await page.evaluate(async () => {
    const API = window.modelDesk, T = window.THREE;
    const raf = () => new Promise(r => requestAnimationFrame(r));
    const d0 = API.__debug(), m = d0.mesh, canvas = d0.canvas;
    if (!m || !canvas) return { skip: 'no-mesh' };
    let origTex = null;
    d0.pivot.traverse(o => {
      if (origTex || !o.userData || o.userData.mdPart !== 'solid' || !o.material) return;
      const arr = Array.isArray(o.material) ? o.material : [o.material];
      if (arr[0]) origTex = arr[0].map || null;
    });
    const fake = new T.Texture();
    fake.userData.mdTexState = 'loading';
    API.applySlotTexture(0, fake);
    await raf();

    const r = canvas.getBoundingClientRect();
    const camPos = d0.camera.getWorldPosition(new T.Vector3());
    let pickW = null, pickD = Infinity;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const w = d0.pivot.localToWorld(c);
      const dd = w.distanceTo(camPos);
      if (dd < pickD) { pickD = dd; pickW = w; }
    }
    if (!pickW) return { skip: 'no-face' };
    const sp = pickW.clone().project(d0.camera);
    const cx = r.left + (sp.x * 0.5 + 0.5) * r.width;
    const cy = r.top + (-sp.y * 0.5 + 0.5) * r.height;
    const send = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 91, clientX: x, clientY: y
    }));
    const pickTool = t => {
      const b = document.querySelector('[data-md-ptool="' + t + '"]');
      if (b) b.click();
    };

    const colorBefore = API.__debug().paintState.color;
    pickTool('picker');
    send('pointerdown', cx, cy);
    send('pointerup', cx, cy);
    const st = (document.querySelector('.md-status') || {}).textContent || '';
    const afterPick = API.__debug().paintState;

    pickTool('brush');
    send('pointerdown', cx, cy);
    send('pointermove', cx + 16, cy + 12);
    send('pointerup', cx + 16, cy + 12);
    await raf();
    const afterBrush = API.__debug().paintState;
    const ops = window.TexStack ? window.TexStack.ops(API.__debug().doc, 0).length : 0;
    /* 撤销会把工作区丢掉（paintDropTarget），所以这两个值必须在撤销前取 */
    const seed = afterBrush.canvas ? afterBrush.canvas.width + '×' + afterBrush.canvas.height : null;
    const hadTex = !!afterBrush.tex;

    API.applySlotTexture(0, origTex);   /* 还原材质上原来的贴图 */
    /* 这一笔清掉，后面的笔迹测试从空栈开始 */
    API.undo();
    await raf();
    const undoOps = window.TexStack ? window.TexStack.ops(API.__debug().doc, 0).length : 0;
    pickTool('brush');
    return { status: st, colorBefore, colorAfter: afterPick.color, seed, tex: hadTex, ops, undoOps };
  });
  check(!loadingBase.skip && loadingBase.colorAfter === loadingBase.colorBefore &&
    /解码/.test(loadingBase.status) &&
    loadingBase.seed === '2048×2048' && loadingBase.tex && loadingBase.ops === 1 &&
    loadingBase.undoOps === 0,
    '底图解码中：吸管只提示不改色；落笔仍从白底建工作副本与 stroke 层，撤销后清空',
    JSON.stringify(loadingBase));

  const paintOpts = await page.evaluate(() => {
    const sel = document.getElementById('mdBrushSel');
    sel.value = 'hard';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const size = document.getElementById('mdBrushSize');
    size.value = '60';
    size.dispatchEvent(new Event('input', { bubbles: true }));
    const col = document.getElementById('mdBrushColor');
    col.value = '#22c55e';
    col.dispatchEvent(new Event('input', { bubbles: true }));
    const s = window.modelDesk.getState();
    return { brush: s.brush, size: s.brushSize, color: s.brushColor };
  });
  check(paintOpts.brush === 'hard' && paintOpts.size === 60 && paintOpts.color === '#22c55e',
    '笔刷类型 / 大小 / 颜色设置生效', JSON.stringify(paintOpts));

  /* 笔刷预览条 / 色板：数值与状态必须和滑杆同一份，点色板要真的改到笔刷颜色 */
  const paintUi = await page.evaluate(() => {
    const meta = document.getElementById('mdPaintPrevMeta');
    const dot = document.getElementById('mdPaintPrevDot');
    const sw = document.querySelector('.md-paint-sw[data-md-swatch="#2b7cd3"]');
    if (sw) sw.click();
    const s = window.modelDesk.getState();
    return {
      meta: meta ? meta.textContent : '', dotW: dot ? dot.style.width : '',
      color: s.brushColor, swOn: document.querySelectorAll('.md-paint-sw.is-on').length,
      slotDot: !!document.getElementById('mdPaintSlotDot')
    };
  });
  check(/60 px/.test(paintUi.meta) && paintUi.dotW && paintUi.color === '#2b7cd3' &&
    paintUi.swOn === 1 && paintUi.slotDot,
    '笔刷预览条 / 色板与笔刷状态联动', JSON.stringify(paintUi));

  /* 视口光圈：固定屏幕尺寸（size × 0.5 CSS px），不随落点深度 / 朝向变化；
   * 落笔时 md-paint 把同一屏幕尺寸换算成贴图尺寸，所以再量一次落笔的实际覆盖，
   * 投影回屏幕应与光圈同量级（ratio 0.55–1.75）。 */
  const paintRing = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const tb = document.querySelector('[data-md-editor-btn="paint"]');
    if (tb) tb.click();
    const set = (id, v, ev) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event(ev, { bubbles: true })); };
    set('mdBrushColor', '#ff0000', 'input');
    set('mdBrushOpacity', '100', 'input');
    set('mdBrushSize', '120', 'input');
    const m = d.mesh, canvas = d.canvas, r = canvas.getBoundingClientRect();
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestF = -1, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestF = f; bestC = wc; }
    }
    if (!bestC) return { skip: true };
    const pc = bestC.clone().project(d.camera);
    const x = r.left + (pc.x * 0.5 + 0.5) * r.width, y = r.top + (-pc.y * 0.5 + 0.5) * r.height;
    const ring = document.querySelector('.md-gest-brush');
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, cancelable: true, button: -1, buttons: 0, pointerId: 90, clientX: x, clientY: y
    }));
    const ringR = ring ? (parseFloat(ring.style.width) || 0) / 2 : 0;
    const shown = ring ? ring.style.display : '';
    /* 光圈必须是固定屏幕尺寸：换一个落点再量一次，直径不能变。 */
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, cancelable: true, button: -1, buttons: 0, pointerId: 91,
      clientX: x + 140, clientY: y + 90
    }));
    const ringR2 = ring ? (parseFloat(ring.style.width) || 0) / 2 : 0;
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, cancelable: true, button: -1, buttons: 0, pointerId: 90, clientX: x, clientY: y
    }));

    /* 拖动中两个性能红线：
     *   - 材质不能每帧 needsUpdate（three 会重编译着色器 → 一闪一卡）；
     *   - 没有混合层时不能每帧整张重合成（2048² 拷贝 + 上传 → 卡顿），
     *     材质上应该一直挂着绘画工作副本。 */
    const solids = [];
    d.scene.traverse(o => {
      if (!o.userData || o.userData.mdPart !== 'solid' || !o.material) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach(mm => solids.push(mm));
    });
    const slotIdx = API.getState().paintSlot | 0;
    const mat = solids[slotIdx] || solids[0] || null;
    const send = (type, dx, dy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 94, clientX: x + (dx || 0), clientY: y + (dy || 0)
    }));
    send('pointerdown');
    await new Promise(res => setTimeout(res, 100));
    send('pointermove', 8, 5);
    await new Promise(res => setTimeout(res, 100));
    const v1 = mat ? mat.version : -1, map1 = mat ? mat.map : null;
    send('pointermove', 16, 10);
    await new Promise(res => setTimeout(res, 100));
    send('pointermove', 24, 15);
    await new Promise(res => setTimeout(res, 100));
    const v2 = mat ? mat.version : -1, map2 = mat ? mat.map : null;
    send('pointerup', 24, 15);
    await new Promise(res => setTimeout(res, 400));
    const undoDrag = API.undo();
    const drag = {
      vDelta: v2 - v1,
      mapKept: !!map1 && map1 === map2,
      workingCopy: !!map2 && String(map2.name || '').indexOf('md-texmix') !== 0,
      undoOk: undoDrag === true
    };

    /* UV → 世界：取落笔面的第一条边，世界长 / UV 长
     * （m.positions 是网格局部坐标，落笔覆盖会跟着对象缩放，必须换到世界再比） */
    const s = m.faceOffsets[bestF], e = m.faceOffsets[bestF + 1];
    const A = new T.Vector3(), B = new T.Vector3(), C = new T.Vector3();
    const i0 = m.faceIndices[s] * 3, i1 = m.faceIndices[s + 1] * 3, i2 = m.faceIndices[s + 2] * 3;
    A.set(m.positions[i0], m.positions[i0 + 1], m.positions[i0 + 2]).applyMatrix4(d.pivot.matrixWorld);
    B.set(m.positions[i1], m.positions[i1 + 1], m.positions[i1 + 2]).applyMatrix4(d.pivot.matrixWorld);
    C.set(m.positions[i2], m.positions[i2 + 1], m.positions[i2 + 2]).applyMatrix4(d.pivot.matrixWorld);
    const uvLen = Math.hypot(m.uvs[(s + 1) * 2] - m.uvs[s * 2], m.uvs[(s + 1) * 2 + 1] - m.uvs[s * 2 + 1]);
    const worldPerUv = uvLen > 1e-6 ? A.distanceTo(B) / uvLen : 1;
    /* 世界 → 屏幕：沿「面内、垂直于视线」的方向走「实际覆盖的世界半径」再投影。
     * 这是笔刷在曲面上的真实足迹方向，和用户看到的圈是同一个量。 */
    const nW = new T.Vector3().subVectors(B, A).cross(new T.Vector3().subVectors(C, A)).normalize();
    const P0 = bestC.clone();   /* bestC 已经是世界坐标 */
    const viewW = camPos.clone().sub(P0).normalize();
    const tangent = new T.Vector3().crossVectors(nW, viewW).normalize();
    const s0 = P0.clone().project(d.camera);

    /* 真的点一下：合成贴图上的红色斑半径 = 实际覆盖 */
    send('pointerdown');
    send('pointerup');
    await new Promise(res => setTimeout(res, 450));
    let img = null;
    d.scene.traverse(o => {
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      ms.forEach(mm => { if (mm.map && mm.map.image && mm.map.image.width) img = mm.map.image; });
    });
    let rUv = -1, texW = 0;
    if (img) {
      texW = img.width;
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, cv.width, cv.height).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 190 && data[i + 1] < 90 && data[i + 2] < 90 && data[i + 3] > 10) n++;
      }
      if (n > 0) rUv = Math.sqrt(n / Math.PI) / cv.width;
    }
    /* 清掉这一笔，别污染后面的笔画 / 撤销断言 */
    const undoOk = API.undo();
    const opsLeft = window.TexStack ? window.TexStack.ops(API.getDocument(), API.getState().paintSlot).length : -1;
    let expectedR = -1;
    if (rUv > 0) {
      const s1 = P0.clone().addScaledVector(tangent, rUv * worldPerUv).project(d.camera);
      expectedR = Math.hypot((s1.x - s0.x) * 0.5 * r.width, (s1.y - s0.y) * 0.5 * r.height);
    }
    return {
      ringR: +ringR.toFixed(2), ringR2: +ringR2.toFixed(2),
      expectedR: +expectedR.toFixed(2), rUv: +rUv.toFixed(5),
      texW, worldPerUv: +worldPerUv.toFixed(3),
      shown, undoOk, opsLeft, drag
    };
  });
  const ringRatio = paintRing.expectedR > 0 ? paintRing.ringR / paintRing.expectedR : 0;
  check(!paintRing.skip && paintRing.shown === 'block' && paintRing.ringR > 1 &&
    ringRatio > 0.55 && ringRatio < 1.75 && paintRing.undoOk === true && paintRing.opsLeft === 0,
    '视口光圈大小 = 落笔在模型上的真实覆盖',
    JSON.stringify({ ...paintRing, ratio: +ringRatio.toFixed(2) }));
  check(Math.abs(paintRing.ringR - 60) <= 0.51 && paintRing.ringR2 === paintRing.ringR,
    '光圈是固定屏幕尺寸（size 120 → 直径 120px），换落点不变',
    JSON.stringify({ ringR: paintRing.ringR, ringR2: paintRing.ringR2 }));
  check(paintRing.drag && paintRing.drag.vDelta === 0 && paintRing.drag.mapKept &&
    paintRing.drag.workingCopy && paintRing.drag.undoOk === true,
    '拖动中不重编译材质、不整张重合成（无闪烁 / 卡顿）',
    JSON.stringify(paintRing.drag));

  /* 面板分区不允许互相压住：相邻两个可见分区的矩形不能有纵向交叠 */
  const paintLayout = await page.evaluate(() => {
    const box = document.getElementById('mdPaintBox');
    const kids = Array.from(box.children)
      .filter(el => el.offsetParent !== null && el.tagName !== 'INPUT');
    const rects = kids.map(el => ({
      c: String(el.className), t: el.getBoundingClientRect().top, b: el.getBoundingClientRect().bottom
    }));
    let overlap = 0;
    for (let i = 1; i < rects.length; i++) if (rects[i].t < rects[i - 1].b - 1) overlap++;
    return { overlap, n: rects.length, rects };
  });
  check(paintLayout.overlap === 0, '绘画面板分区互不遮挡', JSON.stringify(paintLayout));

  /* 笔刷形状：3 行 3 列槽位，每个槽都有形状预览，当前槽高亮，自定义槽是空槽 */
  slots = await page.evaluate(() => {
    const grid = document.getElementById('mdBrushGrid');
    const cs = grid ? getComputedStyle(grid) : null;
    const items = Array.from(document.querySelectorAll('[data-md-brushshape]'));
    const rows = new Set(items.map(b => Math.round(b.getBoundingClientRect().top)));
    const cells = items.map(b => {
      const ic = b.querySelector('.md-brush-slot-ic');
      const s2 = ic ? getComputedStyle(ic) : null;
      const dashed = !!s2 && s2.borderTopStyle === 'dashed' && parseFloat(s2.borderTopWidth) > 0;
      const painted = !!s2 && !dashed && (
        s2.transform !== 'none' ||
        s2.clipPath !== 'none' ||
        parseFloat(s2.borderRadius) > 0 ||
        (parseFloat(s2.borderTopWidth) > 0 && s2.borderTopStyle === 'solid') ||
        s2.backgroundColor !== 'rgba(0, 0, 0, 0)'
      );
      return {
        sh: b.dataset.mdBrushshape,
        on: b.classList.contains('on'),
        empty: b.classList.contains('is-empty'),
        painted,
        label: ((b.querySelector('em') || {}).textContent || '').trim(),
        text: (b.textContent || '').trim()
      };
    });
    return {
      n: items.length,
      cols: cs ? cs.gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length : 0,
      rows: rows.size,
      rowCounts: Array.from(rows).map(t => items.filter(b => Math.round(b.getBoundingClientRect().top) === t).length),
      onShapes: cells.filter(c => c.on).map(c => c.sh),
      unpainted: cells.filter(c => !c.painted).map(c => c.sh),
      emptyCustom: cells.filter(c => c.sh === 'custom' && c.empty).map(c => c.text),
      shapes: cells.map(c => c.sh),
      labels: cells.map(c => c.label),
      badLabels: cells.filter(c => !c.label || c.label === 'undefined').map(c => c.sh),
      stateShape: window.modelDesk.getState().brushShape
    };
  });
  check(slots.n === 9 && slots.cols === 3 && slots.rows === 3,
    '笔刷形状是 3 行 3 列槽位', JSON.stringify({ n: slots.n, cols: slots.cols, rows: slots.rows, rowCounts: slots.rowCounts }));
  check(slots.onShapes.length === 1 && slots.onShapes[0] === slots.stateShape,
    '当前形状槽高亮且与状态一致', JSON.stringify({ on: slots.onShapes, state: slots.stateShape }));
  check(slots.badLabels.length === 0,
    '每个形状槽都有中文名称（没有 undefined）', JSON.stringify({ labels: slots.labels, bad: slots.badLabels }));
  check(slots.unpainted.length === 1 && slots.unpainted[0] === 'custom',
    '每个可选形状槽都有形状预览（空自定义槽除外）', JSON.stringify({ unpainted: slots.unpainted }));
  check(slots.emptyCustom.length === 1 && slots.emptyCustom[0].indexOf('+') >= 0,
    '自定义空槽显示 + 占位', JSON.stringify(slots.emptyCustom));

  /* 点击空自定义槽必须走真实的文件选择 */
  const chooserP = page.waitForEvent('filechooser', { timeout: 3000 }).catch(() => null);
  await page.click('[data-md-brushshape="custom"]');
  const chooser = await chooserP;
  check(!!chooser, '点击空自定义槽会打开笔刷图片选择', chooser ? 'filechooser' : 'no filechooser');

  /* 自定义笔尖：走真实的文件选择 → 解码 → 状态 / 预览 */
  b64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.beginPath(); g.arc(8, 8, 7, 0, Math.PI * 2); g.fill();
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.setInputFiles('#mdBrushFile',
    { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
  await page.waitForTimeout(200);
  const customBrush = await page.evaluate(() => {
    const s = window.modelDesk.getState();
    const slot = document.querySelector('[data-md-brushshape="custom"]');
    const ic = slot ? slot.querySelector('.md-brush-slot-ic') : null;
    const s2 = ic ? getComputedStyle(ic) : null;
    return {
      shape: s.brushShape, name: s.brushCustom,
      rowShown: !document.getElementById('mdBrushCustomRow').hidden,
      tmb: !document.getElementById('mdBrushTmb').hidden,
      slotOn: !!slot && slot.classList.contains('on'),
      slotEmpty: !!slot && slot.classList.contains('is-empty'),
      slotMask: !!(s2 && /url\(/.test(s2.maskImage || s2.webkitMaskImage || ''))
    };
  });
  check(customBrush.shape === 'custom' && customBrush.name === 'dot.png' &&
    customBrush.rowShown && customBrush.tmb,
    '自定义笔尖：载入图片后切到自定义形状', JSON.stringify(customBrush));
  check(customBrush.slotOn && !customBrush.slotEmpty && customBrush.slotMask,
    '自定义槽载入后显示图片预览并高亮', JSON.stringify(customBrush));

  /* 收回内置形状，后面的笔画断言仍按圆形笔尖计算 */
  await page.click('[data-md-brushshape="round"]');
  const roundBack = await page.evaluate(() => window.modelDesk.getState().brushShape);
  check(roundBack === 'round', '点圆形槽可切回内置形状', roundBack);

  const paintStroke = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const canvas = d.canvas, r = canvas.getBoundingClientRect();
    /* 探针跑到这里时对象已被前面的变换测试挪过位置，不能再拿世界原点当落笔点；
     * 取「正对相机的那张面」的面心，投影到屏幕，保证这一点真的在模型上。 */
    const m = d.mesh;
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestFace = -1, bestDot = -Infinity, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3(), n = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      n.crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      /* 法线朝相机 → 是可见面；视线方向 = 面心指回相机 */
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestFace = f; bestC = wc; }
    }
    const p = bestC.clone().project(d.camera);
    const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
    const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 77, clientX: cx, clientY: cy
    }));
    /* 先打开 UV 岛遮罩，验证落笔时上下文真的加了岛剪裁，抬笔后剪裁被释放。
     * 用绘画工具条上的按钮切：复选框不在事件宿主里，直接 dispatch 改不到状态。 */
    if (!API.getState().paintMask) document.querySelector('[data-md-pmask]').click();
    const before = (API.getDocument().materials.slotMaps || [])[0] || '';
    send('pointerdown', x, y);
    const mid = API.getState();
    for (let i = 1; i <= 5; i++) send('pointermove', x + i * 8, y + i * 5);
    /* pointermove 被合并到 rAF 里（见 paintMoveSchedule）：先让最后一次移动真正落笔，
     * 再取「抬笔前」的合成图。否则抬笔时补上的那一小段会被误判成「重复叠层」，
     * 而视口大小一变（笔迹相对屏幕的距离变了）结论就跟着变。 */
    await new Promise(res => requestAnimationFrame(res));
    /* 抬笔前后合成图必须逐像素一致：抬笔只是把工作副本采纳成正式纹理，
     * 不能再把同一批笔迹叠一遍（旧实现会回放层栈，半透明笔一抬笔就变深）。 */
    const mapCvAt = () => {
      let cv = null;
      d.scene.traverse(o => {
        if (cv || !o.material) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach(mm => { if (!cv && mm && mm.map && mm.map.image && mm.map.image.width) cv = mm.map.image; });
      });
      return cv;
    };
    const cv0 = mapCvAt();
    const img0 = cv0 ? cv0.getContext('2d').getImageData(0, 0, cv0.width, cv0.height).data : null;
    send('pointerup', x + 40, y + 25);
    await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
    await new Promise(res => setTimeout(res, 200));
    const cv1 = mapCvAt();
    let diffPx = -1, maxDiff = -1;
    if (img0 && cv1 && cv1.width === cv0.width && cv1.height === cv0.height) {
      const img1 = cv1.getContext('2d').getImageData(0, 0, cv1.width, cv1.height).data;
      diffPx = 0; maxDiff = 0;
      for (let i = 0; i < img0.length; i += 4) {
        const dd = Math.abs(img0[i] - img1[i]) + Math.abs(img0[i + 1] - img1[i + 1]) +
          Math.abs(img0[i + 2] - img1[i + 2]) + Math.abs(img0[i + 3] - img1[i + 3]);
        if (dd > 24) diffPx++;
        if (dd > maxDiff) maxDiff = dd;
      }
    }
    const end = API.getState();
    const after = (API.getDocument().materials.slotMaps || [])[0] || '';
    /* 切片三之后：一笔 = 一个 stroke 层，slotMaps 一个字都不该动 */
    const stack = window.TexStack ? window.TexStack.ops(API.getDocument(), end.paintSlot) : [];
    let inkPx = 0;
    if (stack.length) {
      const ic = stack[stack.length - 1].canvas;
      const d2 = ic.getContext('2d').getImageData(0, 0, ic.width, ic.height).data;
      for (let i = 3; i < d2.length; i += 4) if (d2[i] > 8) inkPx++;
    }
    return {
      face: bestFace, dot: Number(bestDot.toFixed(2)),
      maskOn: mid.paintMask, clipped: mid.paintClipped, clipPolys: mid.paintClipPolys,
      restored: !end.paintClipped,
      beforeLen: before.length, afterLen: after.length, before, mapSame: before === after,
      ops: stack.length, opType: stack.length ? stack[stack.length - 1].type : '', inkPx,
      commitDiff: diffPx, commitMax: maxDiff,
      slot: end.paintSlot
    };
  });
  check(paintStroke.ops === 1 && paintStroke.opType === 'stroke' && paintStroke.inkPx > 0 && paintStroke.mapSame,
    '在模型上画一笔 = 推一个 stroke 层（slotMaps 不动）',
    JSON.stringify({ ops: paintStroke.ops, type: paintStroke.opType, inkPx: paintStroke.inkPx, mapSame: paintStroke.mapSame }));
  check(paintStroke.commitDiff === 0 && paintStroke.commitMax <= 24,
    '抬笔不重复叠层：提交前后合成图像素一致',
    JSON.stringify({ diff: paintStroke.commitDiff, max: paintStroke.commitMax }));
  check(paintStroke.maskOn === true && paintStroke.clipped === true &&
    paintStroke.clipPolys >= 1 && paintStroke.restored === true,
    'UV 岛遮罩：落笔试加了岛剪裁，抬笔后释放',
    JSON.stringify({ mask: paintStroke.maskOn, clipped: paintStroke.clipped, polys: paintStroke.clipPolys, restored: paintStroke.restored }));

  /* 局部上传的 GPU 侧对齐：先传一个大脏块把中转画布撑大，再传一个小脏块。
   * 只比 2D 画布永远发现不了「翻转取样落到画布下半部分」这类错位（会表现为黑块 / 乱线），
   * 必须把纹理真正渲染出来回读。 */
  const upAlign = await page.evaluate(() => {
    const T = window.THREE, d = window.modelDesk.__debug(), renderer = d.renderer;
    const UP = window.MDPaintUpload.create({ renderer: () => renderer });
    const cv = document.createElement('canvas');
    cv.width = 64; cv.height = 64;
    const g = cv.getContext('2d');
    g.fillStyle = '#336699'; g.fillRect(0, 0, 64, 64);
    const tex = new T.CanvasTexture(cv);
    tex.generateMipmaps = false;
    tex.minFilter = T.NearestFilter;
    tex.magFilter = T.NearestFilter;
    const scene = new T.Scene();
    const cam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ map: tex }));
    quad.position.z = -0.5;
    scene.add(quad);
    const rt = new T.WebGLRenderTarget(64, 64);
    const prevEnc = renderer.outputEncoding, prevTone = renderer.toneMapping;
    renderer.outputEncoding = T.LinearEncoding;
    renderer.toneMapping = T.NoToneMapping;
    /* 靶子每帧显式绑定：即使 flush 把渲染目标弄丢也不会连带影响像素对齐的判定 */
    const draw = () => { renderer.setRenderTarget(rt); renderer.render(scene, cam); };
    draw();                                /* 让 three 建好纹理对象 */
    UP.track(tex);
    UP.flush();                            /* 首次整张上传 */
    const rtKept = renderer.getRenderTarget() === rt;
    draw();
    g.fillStyle = '#ff0000'; g.fillRect(0, 0, 48, 48);
    UP.markDirty(tex, { x: 0, y: 0, w: 48, h: 48 });
    UP.flush();                            /* 大脏块：中转画布被撑到 48×48 */
    draw();
    g.fillStyle = '#00ff00'; g.fillRect(8, 8, 6, 6);
    UP.markDirty(tex, { x: 8, y: 8, w: 6, h: 6 });
    UP.flush();                            /* 小脏块：错位就发生在这里 */
    draw();
    const px = new Uint8Array(64 * 64 * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, 64, 64, px);
    renderer.setRenderTarget(null);
    renderer.outputEncoding = prevEnc;
    renderer.toneMapping = prevTone;
    const exp = g.getImageData(0, 0, 64, 64).data;
    let bad = 0, max = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = ((63 - y) * 64 + x) * 4;   /* RT 回读是上下翻转的 */
        const j = (y * 64 + x) * 4;
        const dd = Math.max(
          Math.abs(px[i] - exp[j]), Math.abs(px[i + 1] - exp[j + 1]),
          Math.abs(px[i + 2] - exp[j + 2]), Math.abs(px[i + 3] - exp[j + 3])
        );
        if (dd > 8) bad++;
        if (dd > max) max = dd;
      }
    }
    quad.geometry.dispose();
    quad.material.dispose();
    tex.dispose();
    rt.dispose();
    return { bad, max, rtKept };
  });
  check(upAlign.bad === 0,
    '局部上传：大脏块之后的小脏块在 GPU 上仍落在正确位置',
    JSON.stringify(upAlign));
  check(upAlign.rtKept === true,
    '局部上传不改变调用方的渲染目标（RenderTarget 里接着画仍然正确）',
    JSON.stringify({ rtKept: upAlign.rtKept }));

  /* 画笔撤销：一笔 = 一条历史；撤销少这一层，重做回来，贴图始终在 */
  const paintUndo = await page.evaluate(() => {
    const API = window.modelDesk;
    const doc = API.getDocument();
    const slot = API.getState().paintSlot;
    const map0 = (doc.materials.slotMaps || [])[0] || '';
    const n0 = window.TexStack ? window.TexStack.ops(doc, slot).length : -1;
    const undoOk = API.undo();
    const nMid = window.TexStack ? window.TexStack.ops(doc, slot).length : -1;
    const mapMid = (doc.materials.slotMaps || [])[0] || '';
    const redoOk = API.redo();
    const nBack = window.TexStack ? window.TexStack.ops(doc, slot).length : -1;
    const st = API.getState(), d = API.__debug();
    return {
      undoOk, redoOk, n0, nMid, nBack,
      /* 底座没画过就是空串：判据是「没被写」，不是「非空」 */
      mapSame: map0 === mapMid && mapMid === ((doc.materials.slotMaps || [])[0] || ''),
      undoLeft: st.undo, redoLeft: st.redo,
      /* 撤销重建了视口：绘画页签下手柄不能趁机复活 */
      gizmoHidden: !(d.gizmo && d.gizmo.target)
    };
  });
  check(paintUndo.undoOk === true && paintUndo.n0 === 1 && paintUndo.nMid === 0 &&
    paintUndo.redoOk === true && paintUndo.nBack === 1 && paintUndo.mapSame === true &&
    paintUndo.gizmoHidden === true,
    '画笔笔画可撤销 / 重做（栈里少一层再回来，贴图始终在）',
    JSON.stringify({ undoOk: paintUndo.undoOk, ops: paintUndo.n0 + '→' + paintUndo.nMid + '→' + paintUndo.nBack, mapSame: paintUndo.mapSame, gizmoHidden: paintUndo.gizmoHidden }));  }

  if (want('11.24')) { /* 11.24 绘制的笔迹也是「图层」：必须出现在材质图层列表里，能单独显隐 / 删除，
   * 且隐藏层仍按 on:false 落盘（否则重开页面就丢层）。 */
  const drawnLayer = await page.evaluate(async () => {
    const API = window.modelDesk, doc = API.getDocument();
    const tab = document.querySelector('[data-md-ptab="layers"]');
    if (tab) tab.click();
    const box = document.getElementById('mdMixBox');
    /* 找正在画的这一槽：这是唯一有栈内容的槽（列表默认可能停在别的槽） */
    const sel = box && box.querySelector('.md-mix-slot');
    let slot = sel ? Number(sel.value) : 0;
    if (sel) {
      for (const opt of sel.options) {
        if (window.TexStack.ops(doc, Number(opt.value)).length) { slot = Number(opt.value); break; }
      }
      if (sel.value !== String(slot)) {
        sel.value = String(slot);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    const rows = () => Array.from(box.querySelectorAll('.md-mix-op'));
    const r0 = rows();
    const count = (box.querySelector('.md-mix-count') || {}).textContent || '';
    const name0 = r0[0] && r0[0].querySelector('.md-mix-name')
      ? r0[0].querySelector('.md-mix-name').textContent : '';
    /* 眼睛：隐藏唯一的一层 */
    const eye = r0[0] && r0[0].querySelector('.md-mix-eye');
    if (eye) eye.click();
    const ops1 = window.TexStack.ops(doc, slot);
    const hidden = ops1.length === 1 && ops1[0].on === false;
    /* 落盘口径要等像素编完（异步编码是设计如此，不是失败） */
    await window.TexStack.ensureSrc(doc, slot);
    const desc = window.TexStack.toDesc(doc, slot);
    const descOn = desc.length === 1 ? desc[0].on : null;
    const back = desc.length === 1 ? window.TexStack.fromDesc(desc[0], ops1[0].canvas) : null;
    /* 全部隐藏 = 没有可回放的像素（不能拿透明画布当贴图） */
    const editedHidden = window.TexStack.edited(doc, slot, {});
    /* 再点回来：显示 */
    const r1 = rows();
    const eye2 = r1[0] && r1[0].querySelector('.md-mix-eye');
    if (eye2) eye2.click();
    const shown = window.TexStack.ops(doc, slot).every(o => o.on !== false);
    /* 双击名字就地改名（不用 prompt：Electron 里没有实现） */
    const nmEl = rows()[0] && rows()[0].querySelector('.md-mix-name');
    let renamed = '';
    if (nmEl) {
      nmEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      nmEl.textContent = '标记笔';
      nmEl.dispatchEvent(new FocusEvent('blur'));
      renamed = (window.TexStack.ops(doc, slot)[0] || {}).label || '';
    }
    /* 删除这一层：列表与栈同步减少，撤销能恢复 */
    const r2 = rows();
    const del = r2[0] && Array.from(r2[0].querySelectorAll('button')).find(b => b.textContent === '×');
    if (del) del.click();
    const nAfterDel = window.TexStack.ops(doc, slot).length;
    const rowsAfterDel = rows().length;
    const undoOk = API.undo();
    const nRestored = window.TexStack.ops(doc, slot).length;
    return {
      rows0: r0.length, count, name0, hidden, descOn,
      restoredOn: !!(back && back.on === false), editedHidden: editedHidden === null,
      shown, renamed, nAfterDel, rowsAfterDel, undoOk, nRestored
    };
  });
  check(drawnLayer.rows0 === 1 && drawnLayer.count.indexOf('绘制') >= 0 && !!drawnLayer.name0,
    '绘制层显式出现在材质图层列表（标题层数含绘制层）',
    JSON.stringify({ rows: drawnLayer.rows0, count: drawnLayer.count, name: drawnLayer.name0 }));
  check(drawnLayer.hidden === true && drawnLayer.descOn === false && drawnLayer.restoredOn === true &&
    drawnLayer.editedHidden === true,
    '绘制层可单独显隐，隐藏层按 on:false 落盘并可还原',
    JSON.stringify({ hidden: drawnLayer.hidden, descOn: drawnLayer.descOn,
      restoredOn: drawnLayer.restoredOn, editedHidden: drawnLayer.editedHidden }));
  check(drawnLayer.renamed === '标记笔',
    '绘制层可双击就地改名（失焦提交）',
    JSON.stringify({ renamed: drawnLayer.renamed }));
  check(drawnLayer.shown === true && drawnLayer.nAfterDel === 0 && drawnLayer.rowsAfterDel === 0 &&
    drawnLayer.undoOk === true && drawnLayer.nRestored === 1,
    '绘制层可从列表删除，撤销后恢复',
    JSON.stringify({ shown: drawnLayer.shown, afterDel: drawnLayer.nAfterDel,
      rowsAfterDel: drawnLayer.rowsAfterDel, undoOk: drawnLayer.undoOk, restored: drawnLayer.nRestored }));

  /* PS 口径：笔迹画进「当前绘制层」，不再一笔一层。
   * 连续两笔 → 层数不变、像素变多；「＋ 绘制层」才新增一层并成为当前层；
   * 点回旧层再画 → 笔迹回到旧层，新层像素不再变化。 */
  const layerFlow = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug(), mix = d.mix, T = window.THREE;
    if (!mix || typeof mix.paintTarget !== 'function') return { skip: 'no-mix' };
    const box = document.getElementById('mdMixBox');
    if (!box) return { skip: 'no-box' };
    const doc = API.getDocument(), canvas = d.canvas, r = canvas.getBoundingClientRect();
    const m = d.mesh, camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const dot = n.clone().transformDirection(d.pivot.matrixWorld).dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestC = wc; }
    }
    if (!bestC) return { skip: 'no-face' };
    const pr = bestC.clone().project(d.camera);
    const cx = r.left + (pr.x * 0.5 + 0.5) * r.width, cy = r.top + (-pr.y * 0.5 + 0.5) * r.height;
    const send = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 94, clientX: x, clientY: y
    }));
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    const slot = Number((box.querySelector('.md-mix-slot') || {}).value || 0);
    const ops = () => window.TexStack.ops(doc, slot);
    const rows = () => Array.from(box.querySelectorAll('.md-mix-op'));
    const alphaPx = (op) => {
      if (!op || !op.canvas) return 0;
      const c = op.canvas;
      const dd = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < dd.length; i += 4) if (dd[i] > 8) n++;
      return n;
    };
    const paint = async () => {
      send('pointerdown', cx, cy);
      send('pointermove', cx + 14, cy + 6);
      send('pointermove', cx + 28, cy + 12);
      send('pointerup', cx + 28, cy + 12);
      await sleep(260);
    };
    const tgtA = mix.paintTarget(slot, { type: 'stroke', mode: 'normal' });
    const n0 = ops().length, r0 = rows().length;
    const pxA0 = alphaPx(tgtA);
    await paint();
    const tgtA2 = mix.paintTarget(slot, { type: 'stroke', mode: 'normal' });
    /* 合并会换一个新 op 对象（旧 canvas 留给撤销），身份本来就该变：
     * 断言「目标仍在栈里、层数不变」而不是「还是同一对象」。 */
    const stillListed = !!tgtA2 && ops().indexOf(tgtA2) >= 0;
    const pxA1 = alphaPx(tgtA2);
    const n1 = ops().length, r1 = rows().length;
    /* 「＋ 绘制层」：显式新建一层，并自动成为当前绘制层 */
    const add = box.querySelector('.md-mix-addpaint');
    if (add) add.click();
    await sleep(140);
    const tgtB = mix.paintTarget(slot, { type: 'stroke', mode: 'normal' });
    const n2 = ops().length, r2 = rows().length;
    const pxB0 = alphaPx(tgtB);
    await paint();
    const tgtB2 = mix.paintTarget(slot, { type: 'stroke', mode: 'normal' });
    const pxB1 = alphaPx(tgtB2);
    /* 点回旧层：再画一笔必须回到旧层（新层的像素不能再变） */
    const rev = ops().slice().reverse();
    const riA = rev.indexOf(tgtA2);
    const rr = rows();
    let clicked = false;
    if (riA >= 0 && rr[riA]) { rr[riA].click(); clicked = true; }
    await sleep(100);
    const rr2 = rows();
    const selBack = !!(rr2[riA] && rr2[riA].classList.contains('is-sel'));
    const pxA2 = alphaPx(mix.paintTarget(slot, { type: 'stroke', mode: 'normal' }));
    const pxB2 = alphaPx(tgtB2);
    await paint();
    const pxA3 = alphaPx(mix.paintTarget(slot, { type: 'stroke', mode: 'normal' }));
    const pxB3 = alphaPx(tgtB2);
    return {
      skip: false, slot, n0, n1, n2, r0, r1, r2,
      stillListed, pxGrew: pxA1 > pxA0,
      newSel: !!tgtB && tgtB !== tgtA2, newGrew: pxB1 > pxB0,
      clicked, selBack, oldGrew: pxA3 > pxA2, newStill: pxB3 === pxB2
    };
  });
  check(!layerFlow.skip && layerFlow.stillListed === true && layerFlow.pxGrew === true &&
    layerFlow.n1 === layerFlow.n0 && layerFlow.r1 === layerFlow.r0 &&
    layerFlow.n2 === layerFlow.n1 + 1 && layerFlow.r2 === layerFlow.r1 + 1 &&
    layerFlow.newSel === true && layerFlow.newGrew === true &&
    layerFlow.clicked === true && layerFlow.selBack === true &&
    layerFlow.oldGrew === true && layerFlow.newStill === true,
    'PS 口径：笔迹并进当前绘制层（不再一笔一层），＋绘制层新建、点行切换',
    JSON.stringify(layerFlow));

  /* 左侧工具栏的工具要真的改行为，而不只是换图标：
   * 吸管取色 / 魔棒锁岛 / 涂抹改像素并可撤销。三条都用同一个落笔点，
   * 结束后把工具复位成画笔，后续用例的栈与手势状态保持不变。 */
  const railTools = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const m = d.mesh, canvas = d.canvas, r = canvas.getBoundingClientRect();
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestC = null, bestF = 0;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3(), n = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      n.crossVectors(v1, v2).normalize().transformDirection(d.pivot.matrixWorld);
      const wc = d.pivot.localToWorld(c.clone());
      const dot = n.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestF = f; bestC = wc; }
    }
    if (!bestC) return { skip: 'no-face' };
    const pc = bestC.clone().project(d.camera);
    const x = r.left + (pc.x * 0.5 + 0.5) * r.width, y = r.top + (-pc.y * 0.5 + 0.5) * r.height;
    /* 面内方向：取落笔三角形第一条边的屏幕投影。涂抹沿线推，整笔留在同一 UV 岛内，
     * 既能看到像素变化，又不会撞接缝（跨接缝断笔由 seamInk 用例单独覆盖）。 */
    const fs = m.faceOffsets[bestF], va = m.faceIndices[fs] * 3, vb = m.faceIndices[fs + 1] * 3;
    const wa = d.pivot.localToWorld(new T.Vector3(m.positions[va], m.positions[va + 1], m.positions[va + 2])).project(d.camera);
    const wb = d.pivot.localToWorld(new T.Vector3(m.positions[vb], m.positions[vb + 1], m.positions[vb + 2])).project(d.camera);
    let ax = (wb.x - wa.x) * 0.5 * r.width, ay = -(wb.y - wa.y) * 0.5 * r.height;
    const al = Math.hypot(ax, ay) || 1; ax /= al; ay /= al;
    const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 93, clientX: cx, clientY: cy
    }));
    const sleep = ms => new Promise(res => setTimeout(res, ms));
    const tool = t => document.querySelector('#mdPaintRail [data-md-ptool="' + t + '"]').click();
    const set = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    const snap = () => {
      let img = null;
      const take = o => {
        if (img || !o.material) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach(mm => { if (!img && mm && mm.map && mm.map.image && mm.map.image.width) img = mm.map.image; });
      };
      /* 场景里可能有多个对象：必须取**当前对象**的贴图，否则测的是别人 */
      if (d.pivot) d.pivot.traverse(o => { if (!img) take(o); });
      if (!img) d.scene.traverse(o => { if (!img) take(o); });
      if (!img) return null;
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      cv.getContext('2d').drawImage(img, 0, 0);
      return { w: cv.width, h: cv.height, data: cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data };
    };
    const diff = (a, b) => {
      if (!a || !b || a.w !== b.w || a.h !== b.h) return -1;
      let n = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) +
          Math.abs(a.data[i + 2] - b.data[i + 2]) > 24) n++;
      }
      return n;
    };
    const out = {};

    /* 吸管：先把笔刷改蓝，再从已经画过的红笔迹上取色 */
    set('mdBrushColor', '#0000ff');
    tool('picker');
    send('pointerdown', x, y); send('pointerup', x, y);
    await sleep(160);
    out.picker = { before: '#0000ff', after: API.getState().brushColor };

    /* 魔棒：点一下锁岛（同时开遮罩），再点同一岛解除 */
    tool('wand');
    send('pointerdown', x, y); send('pointerup', x, y);
    await sleep(120);
    const s1 = API.getState();
    send('pointerdown', x, y); send('pointerup', x, y);
    await sleep(120);
    out.wand = { lock: s1.paintLockIsland, mask: s1.paintMask, unlock: API.getState().paintLockIsland };

    /* 涂抹：沿落笔面的边方向推出去（面内，不撞接缝）。笔迹是「中心 → 右下」，
     * 取样点自带红色像素；每一步让出一帧 —— move 是 rAF 合并的，连续 dispatch
     * 只会处理最后一段，测不出中间图章。抬笔入「涂抹」层，撤销后逐点还原。 */
    const before = snap();
    tool('smudge');
    send('pointerdown', x, y);
    for (let i = 1; i <= 5; i++) {
      await sleep(40);
      send('pointermove', x + ax * i * 4, y + ay * i * 4);
    }
    await sleep(40);
    send('pointerup', x + ax * 20, y + ay * 20);
    await sleep(460);
    const ops = window.TexStack.ops(API.getDocument(), API.getState().paintSlot);
    const top = ops.length ? ops[ops.length - 1] : null;
    out.smudge = { tool: API.getState().paintTool, label: top ? top.label : '', changed: diff(before, snap()) };
    out.smudge.undoOk = API.undo();
    await sleep(420);
    out.smudge.restored = diff(before, snap());

    /* 复位：工具回到画笔；遮罩保持原样（后面的「岛遮罩」用例依赖它仍是开的） */
    tool('brush');
    await sleep(60);
    return out;
  });
  check(!railTools.skip && railTools.picker.after !== '#0000ff' && /^#f[0-9a-f]/.test(railTools.picker.after),
    '吸管：从红笔迹上取回颜色',
    JSON.stringify(railTools.picker));
  check(railTools.wand.lock >= 0 && railTools.wand.mask === true && railTools.wand.unlock === -1,
    '魔棒：点一下锁定 UV 岛（并开遮罩），再点同一岛解除',
    JSON.stringify(railTools.wand));
  check(railTools.smudge.tool === 'smudge' && !!railTools.smudge.label &&
    railTools.smudge.changed > 0 && railTools.smudge.undoOk === true && railTools.smudge.restored === 0,
    '涂抹工具：拖动改变贴图，抬笔并入当前绘制层且可撤销还原',
    JSON.stringify(railTools.smudge));

  /* 上一条只能证明「预览画布加了 clip」。真正决定成品的是抬笔进栈的增量层：
   * 它不受裁的话，预览看着正常，一抬笔合成 / 下次重放层栈就溢出到相邻岛（就是用户看到的「遮罩失效」）。
   * 笔刷上限只有 180，岛又比笔刷大，所以这里直接把笔刷调到超过贴图尺寸：
   * 一笔盖满整张贴图，岛外必然有溢色，这条断言才有判别力。画完立刻撤销，不影响后续用例。 */
  const maskInk = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug(), ps = d.paintState;
    const canvas = d.canvas, r = canvas.getBoundingClientRect();
    const T = window.THREE, m = d.mesh;
    /* 取正对相机的那张面的中心当落笔点（与画笔用例同一套算法，避免依赖射线命中） */
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestF = -1, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize().transformDirection(d.pivot.matrixWorld);
      const wc = d.pivot.localToWorld(c.clone());
      const dot = n.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestF = f; bestC = wc; }
    }
    if (!bestC) return { skip: 'no-face' };
    const pc = bestC.clone().project(d.camera);
    const hx = (pc.x * 0.5 + 0.5) * r.width, hy = (-pc.y * 0.5 + 0.5) * r.height;
    const info = window.SeedModel.Mesh.uvIslands(m);
    const iid = info.faceIsland ? info.faceIsland[bestF] : -1;
    const faces = (iid != null && iid >= 0 && info.islands[iid]) ? info.islands[iid].faces : [];
    if (!faces.length) return { skip: 'no-island' };
    const prevSize = ps.size;
    ps.size = 2600;                       /* 半径 1300px > 半张贴图 */
    const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 88, clientX: cx, clientY: cy
    }));
    send('pointerdown', r.left + hx, r.top + hy);
    send('pointerup', r.left + hx, r.top + hy);
    const ops = window.TexStack.ops(API.getDocument(), API.getState().paintSlot);
    const ic = ops.length ? ops[ops.length - 1].canvas : null;
    let outside = -1, inkPx = 0;
    if (ic) {
      /* 独立算一遍岛多边形（与 App 无关的第二套实现），再逐像素查增量层 */
      const mk = document.createElement('canvas');
      mk.width = ic.width; mk.height = ic.height;
      const mg = mk.getContext('2d');
      mg.fillStyle = '#fff';
      faces.forEach(f => {
        const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
        if (e - s < 3) return;
        mg.beginPath();
        for (let k = s; k < e; k++) {
          const ux = m.uvs[k * 2] * mk.width, vy = (1 - m.uvs[k * 2 + 1]) * mk.height;
          if (k === s) mg.moveTo(ux, vy); else mg.lineTo(ux, vy);
        }
        mg.closePath();
        mg.fill();
      });
      const maskD = mg.getImageData(0, 0, mk.width, mk.height).data;
      const inkD = ic.getContext('2d').getImageData(0, 0, ic.width, ic.height).data;
      outside = 0;
      for (let i = 0; i < inkD.length; i += 4) {
        if (inkD[i + 3] > 8) { inkPx++; if (maskD[i] < 128) outside++; }
      }
    }
    ps.size = prevSize;
    const slot = API.getState().paintSlot;
    API.undo();                            /* 撤掉这一笔，后续用例状态不变 */
    return { outside, inkPx, islandFaces: faces.length, slot, dot: Number(bestDot.toFixed(2)) };
  });
  check(!maskInk.skip && maskInk.outside === 0 && maskInk.inkPx > 0,
    'UV 岛遮罩：抬笔进栈的增量层同样被裁，岛外没有笔迹',
    JSON.stringify(maskInk));

  /* 绕序朝内的网格（「修改 → 统一法线朝向」对开口 / 零体积模型的常见结果）：
   * 视口默认画双面，所以模型照常可见；拾取如果还按绕序剔背面，笔就只能命中远面，
   * 落点跑到背面那张 UV 岛上 —— 用户看到的就是「统一法线之后画不了了」。
   * 断言：翻面后落笔命中的必须是**沿视线最近**的那张面。 */
  const inward = await page.evaluate(async () => {
    const API = window.modelDesk, T = window.THREE, M = window.SeedModel.Mesh;
    const raf = () => new Promise(r => requestAnimationFrame(r));
    const d0 = API.__debug(), m0 = d0.mesh;
    if (!m0 || !m0.faceIds.length) return { skip: 'no-mesh' };

    const flip = M.clone(m0);
    const off = flip.faceOffsets, idx = flip.faceIndices, uvs = flip.uvs;
    const ni = [], nu = [];
    for (let f = 0; f < flip.faceIds.length; f++) {
      for (let k = off[f + 1] - 1; k >= off[f]; k--) {
        ni.push(idx[k]);
        if (uvs && uvs.length) nu.push(uvs[k * 2], uvs[k * 2 + 1]);
      }
    }
    flip.faceIndices = ni;
    if (uvs && uvs.length) flip.uvs = nu;
    M.bump(flip);
    API.applyMesh(flip, '探针：绕序翻内');
    await raf();

    const d = API.__debug(), m = d.mesh, canvas = d.canvas, r = canvas.getBoundingClientRect();
    /* 选一张「离相机最近」的面，把它的中心投到屏幕上当落笔点。
     * 不用画布正中：前面的用例可能移动过对象，正中未必压在模型上。 */
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let pickF = -1, pickD = Infinity, pickW = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const w = d.pivot.localToWorld(c);
      const dist = w.distanceTo(camPos);
      if (dist < pickD) { pickD = dist; pickF = f; pickW = w; }
    }
    if (pickF < 0) return { skip: 'no-face' };
    const sp = pickW.clone().project(d.camera);
    const cx = r.left + (sp.x * 0.5 + 0.5) * r.width;
    const cy = r.top + (-sp.y * 0.5 + 0.5) * r.height;

    /* 这条视线 → 局部射线 → 最近面（不剔背面，与视口双面口径一致） */
    const rc = new T.Raycaster();
    rc.setFromCamera(new T.Vector2(sp.x, sp.y), d.camera);
    const inv = new T.Matrix4().copy(d.pivot.matrixWorld).invert();
    const o = rc.ray.origin.clone().applyMatrix4(inv);
    const dir = rc.ray.direction.clone().transformDirection(inv);
    const A = new T.Vector3(), B = new T.Vector3(), C = new T.Vector3(), hit = new T.Vector3();
    let nearF = -1, nearT = Infinity;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      for (let k = s + 1; k < e - 1; k++) {
        const i0 = m.faceIndices[s] * 3, i1 = m.faceIndices[k] * 3, i2 = m.faceIndices[k + 1] * 3;
        A.set(m.positions[i0], m.positions[i0 + 1], m.positions[i0 + 2]);
        B.set(m.positions[i1], m.positions[i1 + 1], m.positions[i1 + 2]);
        C.set(m.positions[i2], m.positions[i2 + 1], m.positions[i2 + 2]);
        const p = new T.Ray(o.clone(), dir.clone()).intersectTriangle(A, B, C, false, hit);
        if (!p) continue;
        const t = p.distanceTo(o);
        if (t < nearT) { nearT = t; nearF = f; }
      }
    }
    const send = type => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 89, clientX: cx, clientY: cy
    }));
    send('pointerdown');
    const stroke = API.__debug().paintState.stroke || {};
    send('pointerup');
    await raf();

    const painted = Array.from(m.faceIds).indexOf(stroke.faceId);
    API.undo();                       /* 撤掉这一笔 */
    API.applyMesh(m0, '探针：还原绕序'); /* 恢复原网格，后续用例不受影响 */
    await raf();
    return { nearF, painted, backface: window.SeedViewFlags.get('backface'), ver: d.mesh.version };
  });
  check(!inward.skip && inward.nearF >= 0 && inward.painted === inward.nearF,
    '统一法线 / 绕序朝内后仍能落笔：命中最近面而不是远面',
    JSON.stringify(inward));

  /* 跨 UV 接缝断笔：3D 相邻、UV 质心相隔很远的一对面，在接缝两侧各取约 9px 的点，
   * 一次指针移动跨过去。修复前会按 UV 距离补满图章、在模型上拉出一条长线（用户反馈）；
   * 修复后断笔只点新位置 —— 变化像素约等于一个图章，不随接缝距离增长。 */
  const seamInk = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE, ps = d.paintState;
    const m = d.mesh;
    if (!m || !m.uvs || !m.uvs.length) return { skip: 'no-uv' };
    const off = m.faceOffsets, fidx = m.faceIndices, uvs = m.uvs;
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    const normalOf = f => {
      const s = off[f];
      const a0 = fidx[s] * 3, a1 = fidx[s + 1] * 3, a2 = fidx[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      return new T.Vector3().crossVectors(v1, v2).normalize().transformDirection(d.pivot.matrixWorld);
    };
    const pkey = vi => Math.round(m.positions[vi * 3] * 1e4) + ',' +
      Math.round(m.positions[vi * 3 + 1] * 1e4) + ',' + Math.round(m.positions[vi * 3 + 2] * 1e4);
    const faces = [];
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = off[f], e = off[f + 1];
      if (e - s < 3) continue;
      let cu = 0, cv = 0, n = 0;
      const c = new T.Vector3(), keys = new Set();
      for (let k = s; k < e; k++) {
        const vi = fidx[k];
        keys.add(pkey(vi));
        cu += uvs[vi * 2]; cv += uvs[vi * 2 + 1]; n++;
        c.x += m.positions[vi * 3]; c.y += m.positions[vi * 3 + 1]; c.z += m.positions[vi * 3 + 2];
      }
      c.multiplyScalar(1 / n);
      faces.push({ f, cu: cu / n, cv: cv / n, c, keys, n: normalOf(f) });
    }
    /* 面之间按「顶点位置」判相邻：很多模型（含默认立方体）为了法线 / UV 把顶点拆开了，
     * 共享顶点下标判不出来，只能比坐标。 */
    const byKey = new Map();
    faces.forEach(fc => fc.keys.forEach(k => {
      let a = byKey.get(k); if (!a) byKey.set(k, a = []); a.push(fc);
    }));
    const facing = fc => fc.n.dot(camPos.clone().sub(d.pivot.localToWorld(fc.c.clone())).normalize()) > 0.15;
    let pick = null;
    for (let i = 0; i < faces.length; i++) {
      const A = faces[i];
      if (!facing(A)) continue;
      const cnt = new Map();
      A.keys.forEach(k => (byKey.get(k) || []).forEach(B => { if (B !== A) cnt.set(B, (cnt.get(B) || 0) + 1); }));
      for (const [B, c] of cnt) {
        if (c < 2 || !facing(B)) continue;
        const duv = Math.hypot(A.cu - B.cu, A.cv - B.cv);
        if (pick && duv <= pick.duv) continue;
        const shared = [...A.keys].filter(k => B.keys.has(k));
        if (shared.length < 2) continue;
        pick = { A, B, shared, duv };
      }
    }
    if (!pick) return { skip: 'no-adjacent-visible-pair' };
    if (pick.duv < 0.08) return { skip: 'continuous-uv:' + pick.duv.toFixed(3) };
    const r = d.canvas.getBoundingClientRect();
    const toScreen = v3 => {
      const q = v3.clone().project(d.camera);
      return { x: r.left + (q.x * 0.5 + 0.5) * r.width, y: r.top + (-q.y * 0.5 + 0.5) * r.height };
    };
    const wpKey = k => { const a = k.split(',').map(Number); return d.pivot.localToWorld(new T.Vector3(a[0] / 1e4, a[1] / 1e4, a[2] / 1e4)); };
    const p0 = wpKey(pick.shared[0]), p1 = wpKey(pick.shared[1]);
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const elen = p0.distanceTo(p1);
    const A3 = d.pivot.localToWorld(pick.A.c.clone());
    const B3 = d.pivot.localToWorld(pick.B.c.clone());
    const uA = A3.clone().sub(mid).normalize();
    const probeP = mid.clone().add(uA.clone().multiplyScalar(elen * 0.2));
    const sm = toScreen(mid), spp = toScreen(probeP);
    const px3d = Math.hypot(spp.x - sm.x, spp.y - sm.y) / (elen * 0.2);
    if (!(px3d > 1e-6)) return { skip: 'degenerate' };
    const step3d = 9 / px3d;                 /* 屏幕上离接缝约 9px */
    /* 接缝两侧的点必须真的落在模型上：面在屏幕上可能很窄，固定 9px 会落到轮廓外，
     * 那样「点两下」根本没落笔，测出来的 0 变化是假失败。逐步缩小步长直到两边都能拾取。 */
    const hittable = (x, y) => {
      const ndc = new T.Vector2(((x - r.left) / r.width) * 2 - 1, -(((y - r.top) / r.height) * 2 - 1));
      const rc = new T.Raycaster();
      rc.setFromCamera(ndc, d.camera);
      return rc.intersectObject(d.pivot, true).length > 0;
    };
    let st3 = step3d, sa = null, sb = null;
    for (let k = 0; k < 6; k++) {
      sa = toScreen(mid.clone().add(uA.clone().multiplyScalar(st3)));
      sb = toScreen(mid.clone().add(B3.clone().sub(mid).normalize().multiplyScalar(st3)));
      if (hittable(sa.x, sa.y) && hittable(sb.x, sb.y)) break;
      st3 *= 0.72;
    }
    if (!hittable(sa.x, sa.y) || !hittable(sb.x, sb.y)) return { skip: 'both-sides-not-on-model' };
    const dpx = Math.hypot(sa.x - sb.x, sa.y - sb.y);
    if (dpx >= 30) return { skip: 'too-far:' + Math.round(dpx) };
    const snap = () => {
      let img = null;
      const take = o => {
        if (img || !o.material) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach(mm => { if (!img && mm && mm.map && mm.map.image && mm.map.image.width) img = mm.map.image; });
      };
      /* 场景里可能有多个对象：必须取**当前对象**的贴图，否则测的是别人 */
      if (d.pivot) d.pivot.traverse(o => { if (!img) take(o); });
      if (!img) d.scene.traverse(o => { if (!img) take(o); });
      if (!img) return null;
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      cv.getContext('2d').drawImage(img, 0, 0);
      return { w: cv.width, h: cv.height, data: cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data };
    };
    const diff = (a, b) => {
      if (!a || !b || a.w !== b.w || a.h !== b.h) return -1;
      let n = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) +
          Math.abs(a.data[i + 2] - b.data[i + 2]) > 24) n++;
      }
      return n;
    };
    const send = (type, cx, cy) => d.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 71, clientX: cx, clientY: cy
    }));
    const maskBefore = !!API.getState().paintMask;
    if (maskBefore) document.querySelector('[data-md-pmask]').click();
    const sizeBefore = ps.size;
    ps.size = 18;                              /* 小笔刷：一个图章 ≈ 250px，长线会差一个数量级 */
    document.querySelector('#mdPaintRail [data-md-ptool="brush"]').click();
    /* 前一个用例的吸管会把颜色取成接近白的贴图色，落在白底上像素差 < 阈值，
     * 看起来像「没落笔」。这里换成高对比的蓝，肉眼/像素都能确定这一笔。 */
    const colBefore = API.getState().paintColor || API.getState().brushColor;
    const setColor = v => {
      const el = document.getElementById('mdBrushColor');
      if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    setColor('#0000ff');
    send('pointerdown', sa.x, sa.y);
    await new Promise(res => requestAnimationFrame(res));
    const before = snap();
    send('pointermove', sb.x, sb.y);
    await new Promise(res => requestAnimationFrame(res));
    send('pointerup', sb.x, sb.y);
    await new Promise(res => setTimeout(res, 420));
    const changed = diff(before, snap());
    const undoOk = API.undo();
    /* 单点图章基线：同样设置下只在 sb 点一下的增量。
     * 屏幕尺寸笔刷在不同朝向的面上换算出的贴图尺寸不同，固定像素阈值不再成立；
     * 用「跨接缝增量 ÷ 单章增量」判有没有被补成横穿图集的长线。 */
    const before2 = snap();
    send('pointerdown', sb.x, sb.y);
    send('pointerup', sb.x, sb.y);
    await new Promise(res => setTimeout(res, 420));
    const single = diff(before2, snap());
    const undoOk2 = API.undo();
    ps.size = sizeBefore;
    if (colBefore) setColor(colBefore);
    if (maskBefore) {
      if (!API.getState().paintMask) document.querySelector('[data-md-pmask]').click();
    }
    return {
      dpx: Math.round(dpx), changed, single, undoOk, undoOk2,
      duv: +Math.hypot(pick.A.cu - pick.B.cu, pick.A.cv - pick.B.cv).toFixed(3)
    };
  });
  if (seamInk.skip) {
    info('跨接缝断笔', '跳过：' + seamInk.skip);
  } else {
    check(seamInk.changed > 0 && seamInk.single > 0 &&
      seamInk.changed < seamInk.single * 2.6 && seamInk.undoOk && seamInk.undoOk2,
      '跨 UV 接缝：接缝两侧各点一下，不连成横穿图集的长线',
      JSON.stringify(seamInk));
  }  }

  if (want('11.16')) { /* 11.16 架构修复：笔迹必须叠在混合层之上。
   * 走真实 UI 加一张混合层，再画一笔 —— 抬笔后材质贴图上必须仍有笔刷色像素。
   * 修复前 stroke 被合成在混合层之下，指针一抬就被不透明贴图整片盖掉。 */
  const mixB64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#8090a0'; g.fillRect(0, 0, 128, 128);
    return c.toDataURL('image/png').split(',')[1];
  });
  const fcWait = page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null);
  await page.evaluate(() => {
    const b = document.querySelector('#mdMixBox .md-mix-add') ||
      Array.from(document.querySelectorAll('.md-mix-acts button'))
        .find(x => x.textContent.indexOf('图层') >= 0);
    if (b) b.click();
  });
  const fc = await fcWait;
  if (fc) await fc.setFiles({ name: 'mix.png', mimeType: 'image/png', buffer: Buffer.from(mixB64, 'base64') });
  await page.waitForTimeout(600);
  /* 只数贴图图层行：绘制层（.md-mix-op）也在同一个列表里，不算进这条断言 */
  const mixRow = await page.evaluate(() =>
    document.querySelectorAll('.md-mix-list .md-mix-row:not(.md-mix-op)').length);

  const paintOverLayer = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const set = (id, v, ev) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event(ev, { bubbles: true })); };
    set('mdBrushColor', '#ff0000', 'input');
    set('mdBrushSize', '80', 'input');
    set('mdBrushOpacity', '100', 'input');
    const m = d.mesh, canvas = d.canvas, r = canvas.getBoundingClientRect();
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestC = wc; }
    }
    if (!bestC) return { skip: true };
    const p = bestC.clone().project(d.camera);
    const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
    const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 81, clientX: cx, clientY: cy
    }));
    send('pointerdown', x, y);
    for (let i = 1; i <= 5; i++) send('pointermove', x + i * 9, y + i * 5);
    send('pointerup', x + 45, y + 25);
    return { ok: true, slot: API.getState().paintSlot };
  });

  await page.waitForTimeout(400);
  const layerStroke = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    let best = null;
    d.scene.traverse(o => {
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      ms.forEach(m => { if (m.map && m.map.image && m.map.image.width) best = m.map.image; });
    });
    if (!best) return { img: false, red: -1 };
    const c = document.createElement('canvas'); c.width = best.width; c.height = best.height;
    const g = c.getContext('2d'); g.drawImage(best, 0, 0);
    const data = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 200 && data[i + 1] < 70 && data[i + 2] < 70 && data[i + 3] > 10) red++;
    }
    return { img: true, w: c.width, h: c.height, red };
  });
  check(mixRow === 1 && paintOverLayer.ok === true && layerStroke.red > 0,
    '有混合层时抬笔后笔迹仍在（笔迹合成在混合层之上）',
    JSON.stringify({ mixRow, paintOverLayer, layerStroke }));

  /* Shift + 拖动 = 模糊笔：同一片区域再来一遍，必须推一个 blur 遮罩层，
   * 而且合成图上的笔迹色还在（糊开 ≠ 擦掉） */
  const blurStroke = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const m = d.mesh, canvas = d.canvas, r = canvas.getBoundingClientRect();
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestC = wc; }
    }
    if (!bestC) return { skip: true };
    const p = bestC.clone().project(d.camera);
    const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
    const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 82, shiftKey: true, clientX: cx, clientY: cy
    }));
    const before = (window.TexStack ? window.TexStack.ops(API.getDocument(), API.getState().paintSlot || 0) : []).length;
    send('pointerdown', x, y);
    for (let i = 1; i <= 5; i++) send('pointermove', x + i * 9, y + i * 5);
    send('pointerup', x + 45, y + 25);
    const stack = window.TexStack ? window.TexStack.ops(API.getDocument(), API.getState().paintSlot || 0) : [];
    const last = stack[stack.length - 1];
    let maskPx = 0;
    if (last && last.canvas) {
      const dd = last.canvas.getContext('2d').getImageData(0, 0, last.canvas.width, last.canvas.height).data;
      for (let i = 3; i < dd.length; i += 4) if (dd[i] > 8) maskPx++;
    }
    return {
      before, after: stack.length,
      type: last ? last.type : '', label: last ? last.label : '',
      radius: last ? last.radius : 0, maskPx
    };
  });
  await page.waitForTimeout(400);
  const blurKeep = await page.evaluate(() => {
    const d = window.modelDesk.__debug();
    let best = null;
    d.scene.traverse(o => {
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      ms.forEach(m => { if (m.map && m.map.image && m.map.image.width) best = m.map.image; });
    });
    if (!best) return { img: false, red: -1 };
    const c = document.createElement('canvas'); c.width = best.width; c.height = best.height;
    const g = c.getContext('2d'); g.drawImage(best, 0, 0);
    const data = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 200 && data[i + 1] < 70 && data[i + 2] < 70 && data[i + 3] > 10) red++;
    }
    return { img: true, red };
  });
  check(blurStroke.type === 'blur' && blurStroke.maskPx > 0 && blurKeep.red > 0,
    'Shift + 拖动 = 模糊笔（推 blur 遮罩层且笔迹色仍在）',
    JSON.stringify({ blurStroke, blurKeep, before: blurStroke.before }));  }

  if (want('11.24#2')) { /* 11.24 性能债务：橡皮 / 模糊笔拖动时只重算笔刷脏块。
   * 这两类笔以前每帧整图重合成（图层重混 + 全图 blur），是拖动手感最差的两支工具。
   * 断言口径：拖动期间 mixStats().compose 不增长（整图重算次数），
   * 且橡皮在拖动中已经把红色笔迹擦掉（说明增量结果真的上了视口）。 */
  const livePerf = await page.evaluate(async () => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const raf = () => new Promise(r => requestAnimationFrame(r));
    const canvas = d.canvas, r = canvas.getBoundingClientRect();
    /* 落点取「最朝向相机的面」的中心投影：画布正中不一定压在模型上
     * （视口有边距、模型偏置），用面中心才能保证每一笔都真落在 UV 上。 */
    const m = d.mesh, camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestC = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestC = wc; }
    }
    if (!bestC) return { skip: true };
    const pr = bestC.clone().project(d.camera);
    const cx = r.left + (pr.x * 0.5 + 0.5) * r.width;
    const cy = r.top + (-pr.y * 0.5 + 0.5) * r.height;
    const send = (type, x, y, shift) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 93, shiftKey: !!shift, clientX: x, clientY: y
    }));
    const pick = (t) => {
      const b = document.querySelector('#mdPaintRail [data-md-ptool="' + t + '"]');
      if (b) b.click();
    };
    const mix = () => (API.mixStats() || {}).compose || 0;
    const live = () => (API.mixStats() || {}).live || 0;
    const redCount = () => {
      let best = null;
      const take = o => {
        if (best || !o.material) return;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach(mm => { if (!best && mm.map && mm.map.image && mm.map.image.width) best = mm.map.image; });
      };
      /* 只认当前对象的贴图：场景里可能还有别的对象 */
      if (d.pivot) d.pivot.traverse(o => { if (!best) take(o); });
      if (!best) d.scene.traverse(o => { if (!best) take(o); });
      if (!best) return -1;
      const c = document.createElement('canvas'); c.width = best.width; c.height = best.height;
      const g = c.getContext('2d'); g.drawImage(best, 0, 0);
      const dd = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < dd.length; i += 4) {
        if (dd[i] > 200 && dd[i + 1] < 70 && dd[i + 2] < 70 && dd[i + 3] > 10) n++;
      }
      return n;
    };
    /* 先画一笔红：给橡皮准备可擦的像素。redPre / red0 证明这一笔真的落上了。
     * 前面的吸管用例会把笔刷颜色取成贴图色，这里显式设回红，才数得到红色像素。 */
    const setColor = v => {
      const el = document.getElementById('mdBrushColor');
      if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    /* 这一笔有没有落进层栈：用像素签名比对，不依赖颜色是否「够红」
     * （红色阈值是给橡皮效果用的；#d94f4f 的 g=79 本来就够不上）。 */
    const inkSig = () => {
      let h = 0;
      window.TexStack.ops(API.getDocument(), 0).forEach(o => {
        const c = o && o.canvas;
        if (!c || !c.width) return;
        const dd = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        for (let i = 0; i < dd.length; i += 16) h = (h * 33 + dd[i] + dd[i + 1] * 7 + dd[i + 2] * 13 + dd[i + 3] * 17) | 0;
      });
      return h;
    };
    pick('brush');
    setColor('#d94f4f');
    const sigPre = inkSig();
    const redPre = redCount();
    /* 从面中心起笔：落点必须压在模型上；面中心往左 40px 可能已经出了轮廓。 */
    send('pointerdown', cx, cy);
    send('pointermove', cx + 20, cy);
    send('pointermove', cx + 40, cy);
    send('pointerup', cx + 40, cy);
    await raf(); await raf();
    await new Promise(res => setTimeout(res, 120));
    const red0 = redCount();
    const sig0 = inkSig();

    /* 橡皮：拖动期间不许有整图重算 */
    pick('eraser');
    const toolE = API.getState().paintTool;
    const slotE = d.paintState ? d.paintState.slot : -1;
    const ops0 = window.TexStack ? window.TexStack.ops(API.getDocument(), slotE < 0 ? 0 : slotE).length : -1;
    const e0 = mix(), l0 = live();
    send('pointerdown', cx, cy);
    send('pointermove', cx + 10, cy + 4);
    const inkE = d.paintState ? {
      ink: !!d.paintState.ink, erase: !!(d.paintState.stroke && d.paintState.stroke.erase),
      frame: !!d.paintState.inkFrameBox, slot: d.paintState.slot
    } : null;
    await raf();
    send('pointermove', cx + 24, cy + 6); await raf();
    send('pointermove', cx + 38, cy + 8); await raf(); await raf();
    const e1 = mix(), l1 = live();
    const redE = redCount();
    send('pointerup', cx + 38, cy + 8);
    await raf(); await raf();
    await new Promise(res => setTimeout(res, 120));
    const ops1 = window.TexStack ? window.TexStack.ops(API.getDocument(), slotE < 0 ? 0 : slotE).length : -1;

    /* 模糊笔：同样只重算脏块 */
    pick('blur');
    const b0 = mix(), lb0 = live();
    send('pointerdown', cx, cy - 4, true);
    send('pointermove', cx + 12, cy - 3, true); await raf();
    send('pointermove', cx + 24, cy - 2, true); await raf();
    send('pointermove', cx + 38, cy, true); await raf(); await raf();
    const b1 = mix(), lb1 = live();
    send('pointerup', cx + 38, cy, true);
    await raf(); await raf();
    pick('brush');
    return { skip: false, redPre, red0, redE, sigPre, sig0,
      eraserCompose: e1 - e0, blurCompose: b1 - b0,
      eraserLive: l1 - l0, blurLive: lb1 - lb0,
      toolE, slotE, ops0, ops1, inkE };
  });
  check(!livePerf.skip && livePerf.eraserCompose === 0 && livePerf.blurCompose === 0 &&
    livePerf.eraserLive > 0 && livePerf.blurLive > 0 &&
    livePerf.sig0 !== livePerf.sigPre && livePerf.redE < livePerf.red0 &&
    livePerf.inkE && livePerf.inkE.ink && livePerf.inkE.erase,
    '橡皮 / 模糊笔拖动只重算脏块（不整图重合成），增量结果直接上视口',
    JSON.stringify(livePerf));

  /* 收回混合层：后面的断言按「干净文档」继续 */
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('.md-mix-acts button'))
      .find(x => x.textContent.trim() === '清空');
    if (b) b.click();
  });
  await page.waitForTimeout(250);

  /* 平铺 / atlas UV（导入模型的 uv 常超出 0–1）：修复前笔刷落在画布外，
   * UV 岛遮罩还会把整笔裁成空 —— 表现就是「有贴图的模型上绘制无反应」。
   * 这里把 UV 乘 2 再加 0.5（0.5–2.5），验证仍能画上，画完恢复原 UV。 */
  const paintTiled = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const m = d.mesh;
    if (!m || !m.uvs || !m.uvs.length) return { skip: true };
    const orig = Array.from(m.uvs);
    for (let i = 0; i < m.uvs.length; i++) m.uvs[i] = m.uvs[i] * 2 + 0.5;
    try {
      const canvas = d.canvas, r = canvas.getBoundingClientRect();
      const camPos = d.camera.getWorldPosition(new T.Vector3());
      let bestDot = -Infinity, bestC = null;
      for (let f = 0; f < m.faceIds.length; f++) {
        const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
        if (e - s < 3) continue;
        const c = new T.Vector3();
        for (let k = s; k < e; k++) {
          const vi = m.faceIndices[k] * 3;
          c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
        }
        c.multiplyScalar(1 / (e - s));
        const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
        const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
        const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
        const n = new T.Vector3().crossVectors(v1, v2).normalize();
        const wc = d.pivot.localToWorld(c.clone());
        const wn = n.clone().transformDirection(d.pivot.matrixWorld);
        const dot = wn.dot(camPos.clone().sub(wc).normalize());
        if (dot > bestDot) { bestDot = dot; bestC = wc; }
      }
      if (!bestC) return { skip: true };
      const p = bestC.clone().project(d.camera);
      const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
      const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 78, clientX: cx, clientY: cy
      }));
      const opsOf = (s) => (window.TexStack ? window.TexStack.ops(API.getDocument(), s) : []);
      const alphaPx = (op) => {
        if (!op || !op.canvas) return 0;
        const c = op.canvas;
        const dd = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < dd.length; i += 4) if (dd[i] > 8) n++;
        return n;
      };
      const mix = API.__debug().mix;
      const slot = API.getState().paintSlot;
      const tgt0 = mix && mix.paintTarget ? mix.paintTarget(slot, { type: 'stroke', mode: 'normal' }) : null;
      const px0 = alphaPx(tgt0);
      const n0 = opsOf(slot).length;
      send('pointerdown', x, y);
      const mid = API.getState();
      /* 命中面的槽可能与上一笔不同（多槽资产）：基线必须按这一笔真正落到的槽取 */
      const paintSlot = mid.paintSlot;
      const nMid = opsOf(paintSlot).length;
      for (let i = 1; i <= 5; i++) send('pointermove', x + i * 8, y + i * 5);
      send('pointerup', x + 40, y + 25);
      const end = API.getState();
      const stack = opsOf(end.paintSlot);
      const tgt1 = mix && mix.paintTarget ? mix.paintTarget(end.paintSlot, { type: 'stroke', mode: 'normal' }) : null;
      const inkPx = alphaPx(tgt1);
      /* 并进已有绘制层时层数不变，但目标层像素必须变多；新建层时新层必须有像素 */
      const grew = tgt0 === tgt1 ? inkPx > px0 : inkPx > 0;
      return {
        n0, paintSlot, nMid, n1: stack.length, inkPx, px0, grew,
        clipped: mid.paintClipped, clipPolys: mid.paintClipPolys,
        status: (document.getElementById('mdStatus') || {}).textContent || ''
      };
    } finally {
      for (let i = 0; i < orig.length; i++) m.uvs[i] = orig[i];
    }
  });
  check(paintTiled.skip !== true && paintTiled.grew === true &&
    paintTiled.n1 >= paintTiled.nMid && paintTiled.n1 <= paintTiled.nMid + 1 &&
    paintTiled.inkPx > 0 && paintTiled.clipped === false && /已写入贴图/.test(paintTiled.status),
    '平铺 / 越界 UV 的模型仍能画上（越界时不做岛裁剪，也不落画布外）',
    JSON.stringify(paintTiled));  }

  if (want('11.16#2')) { /* 11.16 绘画材质槽：面板里能显式选槽，选中的槽优先于「落笔面自动取槽」。
   * 为了证明不是「碰巧命中同一槽」，故意把落笔点选在槽 0 的面上，再强制写槽 1。 */
  const paintSlotPick = await page.evaluate(async () => {
    const API = window.modelDesk, T = window.THREE;
    const doc = API.getDocument();
    const mats = doc.materials;
    const names0 = (mats.slotNames || []).slice();
    const colors0 = (mats.slotColors || []).slice();
    const maps0 = (mats.slotMaps || []).slice();
    const mesh = window.SeedModel.Scene.getMesh(doc);
    const slots0 = Array.from(mesh.faceSlots);
    const urls = ['#8899ff', '#ffcc66'].map(col => {
      const c = document.createElement('canvas'); c.width = 8; c.height = 8;
      const g = c.getContext('2d'); g.fillStyle = col; g.fillRect(0, 0, 8, 8);
      return c.toDataURL('image/png');
    });
    mats.slotNames = ['材质A', '材质B'];
    mats.slotColors = ['#ffffff', '#ffffff'];
    mats.slotMaps = urls;
    for (let f = 0; f < mesh.faceSlots.length; f++) mesh.faceSlots[f] = f % 2;
    window.SeedModel.Mesh.bump(mesh);
    window.SeedModel.Scene.revision(doc, 'mesh');
    API.applyMesh(mesh, 'dbg-two-slot');
    await new Promise(r => setTimeout(r, 150));

    const sel = document.getElementById('mdPaintSlotSel');
    const out = { opts: sel ? Array.from(sel.options).map(o => o.textContent) : [] };
    try {
      sel.value = '1';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      out.userSlot = API.getState().paintUserSlot;

      const d = API.__debug(), m = d.mesh;
      const canvas = d.canvas, r = canvas.getBoundingClientRect();
      const camPos = d.camera.getWorldPosition(new T.Vector3());
      let bestDot = -Infinity, bestC = null, bestFace = -1;
      for (let f = 0; f < m.faceIds.length; f++) {
        if ((m.faceSlots[f] | 0) !== 0) continue;
        const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
        if (e - s < 3) continue;
        const c = new T.Vector3();
        for (let k = s; k < e; k++) {
          const vi = m.faceIndices[k] * 3;
          c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
        }
        c.multiplyScalar(1 / (e - s));
        const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
        const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
        const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
        const n = new T.Vector3().crossVectors(v1, v2).normalize();
        const wc = d.pivot.localToWorld(c.clone());
        const wn = n.clone().transformDirection(d.pivot.matrixWorld);
        const dot = wn.dot(camPos.clone().sub(wc).normalize());
        if (dot > bestDot) { bestDot = dot; bestC = wc; bestFace = f; }
      }
      const p = bestC.clone().project(d.camera);
      const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
      const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 79, clientX: cx, clientY: cy
      }));
      const alphaPx = (op) => {
        if (!op || !op.canvas) return 0;
        const c = op.canvas;
        const dd = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < dd.length; i += 4) if (dd[i] > 8) n++;
        return n;
      };
      const mix = API.__debug().mix;
      const n0 = window.TexStack.ops(doc, 0).length;
      const n1 = window.TexStack.ops(doc, 1).length;
      const tgt0 = mix && mix.paintTarget ? mix.paintTarget(1, { type: 'stroke', mode: 'normal' }) : null;
      const px0 = alphaPx(tgt0);
      send('pointerdown', x, y);
      const mid = API.getState();
      send('pointermove', x + 12, y + 6);
      send('pointerup', x + 24, y + 12);
      const end = API.getState();
      const tgt1 = mix && mix.paintTarget ? mix.paintTarget(1, { type: 'stroke', mode: 'normal' }) : null;
      const px1 = alphaPx(tgt1);
      out.faceSlot = (m.faceSlots[bestFace] | 0);
      out.midSlot = mid.paintSlot;
      out.endSlot = end.paintSlot;
      out.delta0 = window.TexStack.ops(doc, 0).length - n0;
      out.delta1 = window.TexStack.ops(doc, 1).length - n1;
      /* 并进已有绘制层时层数不变，但槽 1 的目标层像素必须变多 */
      out.grew1 = tgt0 === tgt1 ? px1 > px0 : px1 > 0;
      out.status = (document.getElementById('mdStatus') || {}).textContent || '';
    } finally {
      /* 还原单槽，后面的隔离 / 导出用例不受影响。
       * applyMesh 可能把网格重新打包，还原必须作用在文档当前那份网格上。 */
      mats.slotNames = names0; mats.slotColors = colors0; mats.slotMaps = maps0;
      const live = window.SeedModel.Scene.getMesh(doc);
      for (let f = 0; f < live.faceSlots.length && f < slots0.length; f++) live.faceSlots[f] = slots0[f];
      window.SeedModel.Mesh.bump(live);
      window.SeedModel.Scene.revision(doc, 'mesh');
      API.applyMesh(live, 'dbg-restore');
      const sel2 = document.getElementById('mdPaintSlotSel');
      if (sel2) { sel2.value = '-1'; sel2.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    return out;
  });
  check(paintSlotPick.opts.length === 3 && /自动/.test(paintSlotPick.opts[0]) &&
    /材质B/.test(paintSlotPick.opts[2]) && paintSlotPick.userSlot === 1 &&
    paintSlotPick.faceSlot === 0 && paintSlotPick.midSlot === 1 && paintSlotPick.endSlot === 1 &&
    paintSlotPick.delta0 === 0 && paintSlotPick.delta1 <= 1 && paintSlotPick.grew1 === true &&
    /已写入贴图/.test(paintSlotPick.status),
    '绘画材质槽：选定槽后落在别的槽的面也只写这一槽',
    JSON.stringify(paintSlotPick));  }

  if (want('11.17')) { /* 11.17 多对象绘画：激活对象不是鼠标下那个时，落笔前自动切过去。
   * 导入的多材质模型常拆成多个节点，只按激活对象求交会「点哪都没反应」。 */
  const paintAutoNode = await page.evaluate(() => {
    const API = window.modelDesk, SM = window.SeedModel, T = window.THREE;
    const doc = API.getDocument();
    const aId = API.getState().activeNodeId;
    API.createPrimitive('sphere');
    const sId = API.getState().activeNodeId;
    if (!sId || sId === aId) return { skip: true };
    const nodes = SM.Scene.nodesOf(doc);
    const aNode = nodes.filter(n => n.id === aId)[0];
    const sNode = nodes.filter(n => n.id === sId)[0];
    /* 球体放原点（相机对准的位置），原对象挪远，保证落笔点不被遮挡也不出画 */
    SM.Scene.setNodeTransform(doc, sNode, [0, 0, 0]);
    SM.Scene.setNodeTransform(doc, aNode, [30, 0, 0]);
    API.selectNodeById(aId);
    API.selectNodeById(sId);
    API.selectNodeById(aId);
    const d = API.__debug();
    const pv = d.pivots[sId];
    const sm = SM.Scene.getMesh(doc, sNode);
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestDot = -Infinity, bestC = null;
    for (let f = 0; f < sm.faceIds.length; f++) {
      const s = sm.faceOffsets[f], e = sm.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = sm.faceIndices[k] * 3;
        c.x += sm.positions[vi]; c.y += sm.positions[vi + 1]; c.z += sm.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = sm.faceIndices[s] * 3, a1 = sm.faceIndices[s + 1] * 3, a2 = sm.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(sm.positions[a1] - sm.positions[a0], sm.positions[a1 + 1] - sm.positions[a0 + 1], sm.positions[a1 + 2] - sm.positions[a0 + 2]);
      const v2 = new T.Vector3(sm.positions[a2] - sm.positions[a0], sm.positions[a2 + 1] - sm.positions[a0 + 1], sm.positions[a2 + 2] - sm.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wc = pv.localToWorld(c.clone());
      const wn = n.clone().transformDirection(pv.matrixWorld);
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      if (dot > bestDot) { bestDot = dot; bestC = wc; }
    }
    const canvas = d.canvas, r = canvas.getBoundingClientRect();
    const p = bestC.clone().project(d.camera);
    const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
    const send = (type, cx, cy) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 80, clientX: cx, clientY: cy
    }));
    const alphaPx = (op) => {
      if (!op || !op.canvas) return 0;
      const c = op.canvas;
      const dd = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < dd.length; i += 4) if (dd[i] > 8) n++;
      return n;
    };
    const mix = API.__debug().mix;
    const n0 = window.TexStack.ops(doc, 0).length;
    const tgt0 = mix && mix.paintTarget ? mix.paintTarget(API.getState().paintSlot, { type: 'stroke', mode: 'normal' }) : null;
    const px0 = alphaPx(tgt0);
    const activeBefore = API.getState().activeNodeId;
    send('pointerdown', x, y);
    const mid = API.getState();
    send('pointerup', x, y);
    const end = API.getState();
    const tgt1 = mix && mix.paintTarget ? mix.paintTarget(end.paintSlot, { type: 'stroke', mode: 'normal' }) : null;
    const px1 = alphaPx(tgt1);
    return {
      skip: false, aId, sId, activeBefore,
      switched: mid.activeNodeId === sId && end.activeNodeId === sId,
      delta: window.TexStack.ops(doc, 0).length - n0,
      /* 并进当前绘制层时层数不变，但目标层像素必须变多 */
      grew: tgt0 === tgt1 ? px1 > px0 : px1 > 0,
      status: (document.getElementById('mdStatus') || {}).textContent || ''
    };
  });
  check(paintAutoNode.skip !== true && paintAutoNode.activeBefore === paintAutoNode.aId &&
    paintAutoNode.switched === true && paintAutoNode.delta <= 1 && paintAutoNode.grew === true,
    '多对象绘画：点中非激活对象时自动切过去再落笔',
    JSON.stringify(paintAutoNode));

  /* 单独显示（隔离所选）：只留当前对象，再点一次恢复；文档里的 node.visible 不受影响 */
  iso = await page.evaluate(() => {
    const API = window.modelDesk;
    /* 单对象场景看不出隔离效果：先 Ctrl+D 复制一个（也是用户走得到的路径） */
    if (API.getState().nodeCount < 2) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true }));
    }
    const before = API.getState();
    const btn = document.getElementById('mdIsolateBtn');
    /* 图标按钮应该在「着色」下拉的右边，不是跑到分隔线后面；中间允许夹一个「线框」勾选 */
    const sel = document.getElementById('mdShadeSel').getBoundingClientRect();
    const chk = document.getElementById('mdWireChk').parentElement.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const placed = br.width > 0 && br.left >= sel.right - 1 && (br.left - sel.right) < 90 &&
      chk.width > 0 && chk.left >= sel.right - 1 && chk.right <= br.left + 1;
    btn.click();
    const on = API.getState();
    const d = API.__debug();
    const visIds = Object.keys(d.pivots).filter(id => d.pivots[id].visible);
    const statusOn = (document.getElementById('mdStatus') || {}).textContent || '';
    const docVis = API.getDocument().nodes.map(n => n.visible !== false);
    btn.click();
    const off = API.getState();
    return {
      placed,
      nodeCount: before.nodeCount, beforeVisible: before.visibleObjects,
      isolateOn: on.isolate, onVisible: on.visibleObjects, visIds: visIds.length,
      active: on.activeNodeId, statusOk: statusOn.indexOf('单独显示') >= 0,
      docVis: docVis.filter(Boolean).length,
      isolateOff: off.isolate, offVisible: off.visibleObjects,
      btnOff: !btn.classList.contains('on')
    };
  });
  check(iso.nodeCount >= 2 && iso.isolateOn === true && iso.onVisible === 1 && iso.visIds === 1 &&
    iso.statusOk === true && iso.isolateOff === false && iso.offVisible === iso.beforeVisible &&
    iso.btnOff === true && iso.placed === true,
    '单独显示：图标按钮在着色右侧，只渲染当前选中对象，再点恢复（不动文档可见性）',
    JSON.stringify(iso));

  const backModel = await page.evaluate(() => {
    document.querySelector('[data-md-editor-btn="model"]').click();
    const s = window.modelDesk.getState();
    return {
      kind: s.tbKind, boxHidden: document.getElementById('mdPaintBox').hidden,
      editor: s.editor, barHidden: document.getElementById('mdPaintBar').hidden,
      railHidden: document.getElementById('mdPaintRail').hidden,
      shelfGone: !document.querySelector('.md-shelf'),
      primGroup: document.querySelectorAll('#mdToolbox [data-md-prim]').length
    };
  });
  check(backModel.kind === 'model' && backModel.boxHidden, '切回建模工具箱后绘画面板收起', JSON.stringify(backModel));
  check(backModel.editor === 'model' && backModel.barHidden === true && backModel.railHidden === true &&
    backModel.shelfGone === true && backModel.primGroup === 6,
    '切回建模模式：笔刷条与左侧绘制工具栏收起，基础体仍在工具箱里',
    JSON.stringify({ editor: backModel.editor, bar: backModel.barHidden, rail: backModel.railHidden, prim: backModel.primGroup }));

  /* 组件单独显示：面模式下选一张面，隔离后只显示这张面（替身网格），退出恢复整只对象 */
  await page.keyboard.press('F11');
  const compIso = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const canvas = d.canvas, r = canvas.getBoundingClientRect();
    const m = d.mesh;
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestFace = -1, bestDot = -Infinity, bestP = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3(), n = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      n.crossVectors(v1, v2).normalize();
      const wc = d.pivot.localToWorld(c.clone());
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      /* 取面心与第一个角点之间靠角的位置：避开正中被手柄轴挡住的区域 */
      const corner = new T.Vector3(m.positions[a0], m.positions[a0 + 1], m.positions[a0 + 2]);
      const pick = c.clone().multiplyScalar(0.45).add(corner.multiplyScalar(0.55));
      const wp = d.pivot.localToWorld(pick.clone());
      if (dot > bestDot) { bestDot = dot; bestFace = f; bestP = wp; }
    }
    const p = bestP.project(d.camera);
    const x = r.left + (p.x * 0.5 + 0.5) * r.width, y = r.top + (-p.y * 0.5 + 0.5) * r.height;
    const send = (type) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 78, clientX: x, clientY: y
    }));
    send('pointerdown'); send('pointerup');
    const picked = API.getState();
    const btn = document.getElementById('mdIsolateBtn');
    btn.click();
    const on = API.getState();
    const dOn = API.__debug(), pv = dOn.pivot;
    const group = pv.userData.mdIsoMesh;
    let visibleSolids = 0;
    pv.traverse(o => { if (o.userData.mdPart === 'solid' && o.visible) visibleSolids++; });
    const subSolid = group && group.children.find(o => o.userData.mdPart === 'solid');
    btn.click();
    const off = API.getState();
    const dOff = API.__debug();
    let origVisible = false;
    dOff.pivot.traverse(o => { if (o.userData.mdPart === 'solid' && !o.userData.mdIsolate && o.visible) origVisible = true; });
    return {
      selMode: picked.selMode, selFace: picked.selFace, dot: Number(bestDot.toFixed(2)),
      isoOn: on.isolate, isoComp: on.isoComp, isoFaces: on.isoFaces,
      hasGroup: !!group, subGroups: subSolid ? subSolid.geometry.groups.length : 0,
      visibleSolids,
      isoOff: off.isolate, isoCompOff: off.isoComp,
      groupGone: !dOff.pivot.userData.mdIsoMesh, origVisible,
      status: (document.getElementById('mdStatus') || {}).textContent || ''
    };
  });
  check(compIso.selMode === 'face' && compIso.selFace >= 1 && compIso.isoOn === true &&
    compIso.isoComp === true && compIso.isoFaces >= 1 && compIso.hasGroup === true &&
    compIso.subGroups >= 1 && compIso.visibleSolids === 1 &&
    compIso.isoOff === false && compIso.isoCompOff === false && compIso.groupGone === true &&
    compIso.origVisible === true,
    '组件单独显示：只显示选中的面，退出后恢复整只对象',
    JSON.stringify(compIso));

  /* 有 UV 的网格拖面：渲染顶点是拆过的，缓冲区必须按 mdOrig 映射回写，否则整块模型炸开 */
  const faceDrag = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug();
    const m = d.mesh;
    const before = new Float32Array(m.positions);
    let geo = null;
    d.pivot.traverse(o => {
      if (!geo && o.userData && o.userData.mdPart === 'solid' && o.geometry) geo = o.geometry;
    });
    if (!geo) return { noGeo: true };
    const arr = geo.attributes.position.array, map = geo.userData.mdOrig;
    d.gizmo.onStart({ mode: 'translate', axis: 'x' });
    d.compPivot.position.x += 0.25;
    d.compPivot.updateMatrixWorld(true);
    d.gizmo.onChange();
    let mis = 0, bad = 0, maxD = 0;
    for (let i = 0; i < m.positions.length; i += 3) {
      const dd = Math.hypot(m.positions[i] - before[i], m.positions[i + 1] - before[i + 1], m.positions[i + 2] - before[i + 2]);
      if (dd > maxD) maxD = dd;
      if (!isFinite(m.positions[i]) || !isFinite(m.positions[i + 1]) || !isFinite(m.positions[i + 2])) bad++;
    }
    const rn = arr.length / 3;
    for (let r = 0; r < rn; r++) {
      const oi = (map ? map[r] : r) * 3, ri = r * 3;
      if (Math.abs(arr[ri] - m.positions[oi]) > 1e-4 ||
        Math.abs(arr[ri + 1] - m.positions[oi + 1]) > 1e-4 ||
        Math.abs(arr[ri + 2] - m.positions[oi + 2]) > 1e-4) mis++;
    }
    d.gizmo.onEnd({ mode: 'translate', axis: 'x', changed: true });
    API.undo();
    return {
      hasMap: !!map, mapLen: map ? map.length : 0, renderVerts: rn,
      meshVerts: m.positions.length / 3, mis, bad, maxD: +maxD.toFixed(3),
      selFace: API.getState().selFace
    };
  });
  /* maxD 是网格局部位移；导入模型常被整体缩放过，所以只校验「动了、没乱、没出非数」 */
  check(faceDrag.hasMap === true && faceDrag.mis === 0 && faceDrag.bad === 0 &&
    faceDrag.maxD > 0.1 && faceDrag.selFace >= 1,
    '拖面：渲染缓冲按 UV 拆点映射回写，模型不炸开',
    JSON.stringify(faceDrag));

  /* 右侧页头两颗**单选页签**：点哪块切到哪块，另一块收起（互斥）。
   * 这里量的是「切换后整列是否只剩一块、是否铺满、按钮态是否只有一颗亮」。 */
  const propsTab = await page.evaluate(() => {
    const mb = document.querySelector('[data-md-editor-btn="model"]');
    if (mb && window.modelDesk.getState().editor !== 'model') mb.click();
    const pt = document.getElementById('mdPropsToggle'), tt = document.getElementById('mdToolboxToggle');
    const props = document.querySelector('.md-props'), tb = document.querySelector('.md-tb');
    const vis = el => getComputedStyle(el).display !== 'none';
    const H = el => Math.round(el.getBoundingClientRect().height);
    const rightH = Math.round(document.querySelector('.md-right').getBoundingClientRect().height);

    /* 点「工具箱」= 关细节 + 开工具箱 */
    if (!window.modelDesk.getState().showToolbox) tt.click();
    const dock = document.getElementById('mdPropDock');
    const out = {
      toToolbox: {
        tb: vis(tb), props: vis(props),
        tbH: H(tb), rightH,
        chips: [pt.classList.contains('on'), tt.classList.contains('on')],
        state: [window.modelDesk.getState().showProps, window.modelDesk.getState().showToolbox],
        title: document.getElementById('mdRightTitle').textContent
      }
    };
    /* 点「细节面板」= 关工具箱 + 开细节 */
    pt.click();
    const pr0 = props.getBoundingClientRect();
    const dr = dock.getBoundingClientRect();
    const params = document.getElementById('mdParams').getBoundingClientRect();
    const onBtn = dock.querySelector('.md-pdock-b.on[data-md-page]');
    out.toProps = {
      tb: vis(tb), props: vis(props),
      propsH: H(props), rightH,
      chips: [pt.classList.contains('on'), tt.classList.contains('on')],
      state: [window.modelDesk.getState().showProps, window.modelDesk.getState().showToolbox],
      title: document.getElementById('mdRightTitle').textContent,
      paramsVisible: params.height > 40,
      dockH: Math.round(dr.height),
      dockBottomGap: Math.round(pr0.bottom - dr.bottom),
      paramsAboveDock: params.bottom <= dr.top + 1
    };
    out.pages = Array.from(dock.querySelectorAll('.md-pdock-b[data-md-page]')).map(b => b.dataset.mdPage);
    out.dockWidths = Array.from(dock.querySelectorAll('.md-pdock-b[data-md-page]'))
      .filter(b => !b.hidden).map(b => Math.round(b.getBoundingClientRect().width));
    out.activePage = onBtn ? onBtn.dataset.mdPage : '';
    /* 点当前已是的那一块：不做事（页签不是开关） */
    const before = JSON.stringify([window.modelDesk.getState().showProps, window.modelDesk.getState().showToolbox]);
    pt.click();
    out.idempotent = JSON.stringify([window.modelDesk.getState().showProps, window.modelDesk.getState().showToolbox]) === before;
    /* 来回切两次，状态仍互斥 */
    tt.click(); pt.click();
    out.pingpong = [vis(tb), vis(props)];
    return out;
  });
  check(propsTab.toToolbox.tb && !propsTab.toToolbox.props &&
    propsTab.toToolbox.tbH > propsTab.toToolbox.rightH * 0.85 &&
    propsTab.toToolbox.chips[0] === false && propsTab.toToolbox.chips[1] === true &&
    propsTab.toToolbox.state[0] === false && propsTab.toToolbox.state[1] === true &&
    propsTab.toToolbox.title === '建模工具箱',
    '点「工具箱」：细节面板收起、工具箱铺满整列，只有工具箱那颗亮',
    JSON.stringify(propsTab.toToolbox));
  check(propsTab.toProps.props && !propsTab.toProps.tb &&
    propsTab.toProps.propsH > propsTab.toProps.rightH * 0.85 &&
    propsTab.toProps.chips[0] === true && propsTab.toProps.chips[1] === false &&
    propsTab.toProps.state[0] === true && propsTab.toProps.state[1] === false &&
    propsTab.toProps.title === '细节面板' && propsTab.toProps.paramsVisible,
    '点「细节面板」：工具箱收起、细节面板铺满整列，只有细节那颗亮',
    JSON.stringify(propsTab.toProps));
  check(propsTab.idempotent && propsTab.pingpong[0] === false && propsTab.pingpong[1] === true,
    '点当前已显示的那一块不做事；来回切换始终保持「恰好一块可见」',
    JSON.stringify({ idem: propsTab.idempotent, pingpong: propsTab.pingpong }));
  check(propsTab.toProps.dockH >= 50 && propsTab.toProps.dockBottomGap <= 1 &&
    propsTab.toProps.paramsAboveDock,
    '底部功能页卡槽固定在细节面板底部（内容区在其上方滚动）',
    JSON.stringify({
      h: propsTab.toProps.dockH, gap: propsTab.toProps.dockBottomGap,
      above: propsTab.toProps.paramsAboveDock
    }));
  check(propsTab.pages.join(',') === 'object,material,modifier,component,rig,weight,render' &&
    propsTab.activePage === 'object' &&
    propsTab.dockWidths.length >= 4 && propsTab.dockWidths.every(w => w >= 34),
    '卡槽含对象 / 材质 / 修改器 / 组件 / 骨架 / 权重 / 纹理生成七页（组件 / 骨架 / 权重按对象能力显隐），默认对象且可见按钮等宽可读',
    propsTab.pages.join(',') + ' · on=' + propsTab.activePage + ' · w=' + propsTab.dockWidths.join('/'));

  /* 材质页 UV 区：UV 编辑器入口 + UV 对照贴图开关（视图级，不写文档、不进历史） */
  const uvTools = await page.evaluate(() => {
    const pt = document.getElementById('mdPropsToggle');
    if (pt && !window.modelDesk.getState().showProps) pt.click();
    const mb = document.querySelector('.md-pdock-b[data-md-page="material"]');
    if (mb) mb.click();
    const openBtn = document.querySelector('#mdParams [data-md-act="uv"]');
    const checkBtn = document.querySelector('#mdParams [data-md-act="uv-check"]');
    if (!checkBtn) return { ok: false };
    const ob = openBtn.getBoundingClientRect(), cb = checkBtn.getBoundingClientRect();
    const fit = ob.width > 100 && cb.width > 100 &&
      openBtn.scrollWidth <= openBtn.clientWidth + 1 && checkBtn.scrollWidth <= checkBtn.clientWidth + 1;
    const undo0 = window.modelDesk.getState().undo;
    checkBtn.click();
    const on = window.modelDesk.getState().uvChecker;
    const onBtn = document.querySelector('#mdParams [data-md-act="uv-check"]');
    const onClass = !!(onBtn && onBtn.classList.contains('on'));
    const undo1 = window.modelDesk.getState().undo;
    const again = document.querySelector('#mdParams [data-md-act="uv-check"]');
    if (again) again.click();
    const off = window.modelDesk.getState().uvChecker;
    return { ok: true, hasOpen: !!openBtn, fit, w: [Math.round(ob.width), Math.round(cb.width)],
      sw: [openBtn.scrollWidth, openBtn.clientWidth, checkBtn.scrollWidth, checkBtn.clientWidth],
      on, onClass, off, undo: undo1 - undo0 };
  });
  check(uvTools.ok && uvTools.hasOpen && uvTools.fit && uvTools.on === true && uvTools.onClass &&
    uvTools.off === false && uvTools.undo === 0,
    '材质页 UV 区：UV 编辑器入口 + UV 对照贴图可开关（文字不截断、只改显示、不写历史）',
    JSON.stringify(uvTools));

  /* 「占位控件落实」：视口条 5 个下拉 / 大纲三页签 / 视图行 / 工具箱分组 / 命令行 */
  const uiCtrl = await page.evaluate(async () => {
    const q = (s) => document.querySelector(s);
    const popItem = (text) => Array.from(document.querySelectorAll('.md-pop .md-mi'))
      .find((b) => b.textContent.indexOf(text) >= 0);
    const state = () => window.modelDesk.getState();
    const out = {};
    try {

    /* 相机视图菜单：打开 → 有 7 项 → 点前视图 */
    q('#mdViewLabel').click();
    out.viewMenu = Array.from(document.querySelectorAll('.md-pop .md-mi span')).map((e) => e.textContent);
    popItem('前视图').click();
    out.viewFront = state().viewName;

    /* 显示开关：栅格关 → 开 */
    q('[data-md-pop="display"]').click();
    popItem('栅格').click();
    out.gridOff = window.SeedViewFlags.get('grid');
    q('[data-md-pop="display"]').click();
    popItem('栅格').click();
    out.gridOn = window.SeedViewFlags.get('grid');

    /* 照明预设：环境光（主光归零）→ 默认 */
    q('[data-md-pop="light"]').click();
    popItem('环境光').click();
    out.lightAmbient = state().lightingPreset;
    out.lightKeyOff = state().lightIntensity[1];
    q('[data-md-pop="light"]').click();
    popItem('默认').click();
    out.lightBack = state().lightingPreset;

    /* 渲染器：Reinhard + 曝光 1.25，再恢复 */
    q('[data-md-pop="render"]').click();
    out.renderItems = Array.from(document.querySelectorAll('.md-pop .md-mi span')).map((e) => e.textContent);
    popItem('Reinhard').click();
    out.tone = state().prefs.toneMapping;
    out.renderStatus = (q('#mdStatus') || {}).textContent || '';
    q('[data-md-pop="render"]').click();
    popItem('曝光 1.25').click();
    out.exposure = state().prefs.exposure;
    q('[data-md-pop="render"]').click();
    popItem('ACES Filmic').click();
    q('[data-md-pop="render"]').click();
    popItem('曝光 1.00').click();
    out.toneBack = state().prefs.toneMapping + '/' + state().prefs.exposure;

    /* 面板：隐藏 / 显示大纲 */
    q('[data-md-pop="panel"]').click();
    popItem('大纲视图').click();
    out.outlineHidden = q('.md-outline').hidden;
    q('[data-md-pop="panel"]').click();
    popItem('大纲视图').click();
    out.outlineBack = !q('.md-outline').hidden;

    /* 大纲三页签：帮助 → 全部 */
    q('[data-md-otab="help"]').click();
    out.helpNote = (q('#mdOutlineList .md-note') || {}).textContent || '';
    q('[data-md-otab="all"]').click();
    out.outlineTabBack = state().outlineTab;

    /* 大纲视图行：点 top 切顶视图，再回轴测 */
    q('[data-md-view="top"]').click();
    out.viewTop = state().viewName;
    q('[data-md-view="iso"]').click();
    out.viewIso = state().viewName;

    /* 工具架已并入工具箱：顶部横栏移除，基础体 / 贴图与 UV 两组落在建模工具箱里 */
    out.shelfGone = !q('.md-shelf');
    out.tbPrims = document.querySelectorAll('#mdToolbox [data-md-prim]').length;
    out.tbTex = Array.from(document.querySelectorAll('#mdToolbox [data-md-act]'))
      .map((b) => b.dataset.mdAct).filter((k) => ['tex', 'uv', 'projbake'].indexOf(k) >= 0);
    out.tbOps = document.querySelectorAll('#mdToolbox [data-md-op]').length;
    out.placeholderTools = document.querySelectorAll('#mdToolbox [data-md-todo]').length;
    /* 每个工具按钮都必须有真图标；缺图标会直接渲染出 "undefined" 文字 */
    out.iconless = Array.from(document.querySelectorAll('#mdToolbox .md-op'))
      .filter((b) => !b.querySelector('svg'))
      .map((b) => (b.querySelector('.md-op-lb') || {}).textContent || '?');

    /* 命令行：camera / display / tone / exposure */
    const cmd = (v) => {
      const el = q('#mdCmd');
      el.value = v;
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    cmd('camera back');
    out.cmdView = state().viewName;
    cmd('display verts off');
    out.cmdVertsOff = window.SeedViewFlags.get('verts');
    cmd('display verts on');
    cmd('tone reinhard');
    out.cmdTone = state().prefs.toneMapping;
    cmd('exposure 1.1');
    out.cmdExposure = state().prefs.exposure;
    cmd('tone aces');
    cmd('exposure 1');
    cmd('camera iso');
    out.cmdRestore = state().viewName;
    } catch (e) {
      out.error = String((e && e.stack) || e);
    }
    return out;
  });

  check(uiCtrl.error == null, '视口控件探针无脚本错误', uiCtrl.error || '');
  check((uiCtrl.viewMenu || []).length === 7 && uiCtrl.viewFront === '前视图',
    '视口「透视▾」可切 7 个相机视图', JSON.stringify({ items: (uiCtrl.viewMenu || []).length, view: uiCtrl.viewFront }));
  check(uiCtrl.gridOff === false && uiCtrl.gridOn === true,
    '视口「显示▾」栅格开关真实生效并可恢复', JSON.stringify({ off: uiCtrl.gridOff, on: uiCtrl.gridOn }));
  check(uiCtrl.lightAmbient === 'ambient' && Math.abs(uiCtrl.lightKeyOff) < 1e-6 && uiCtrl.lightBack === 'default',
    '视口「照明▾」环境光预设把主光归零，切回默认恢复', JSON.stringify(uiCtrl));
  check(uiCtrl.tone === 'reinhard' && Math.abs(uiCtrl.exposure - 1.25) < 1e-6 && uiCtrl.toneBack === 'aces/1',
    '视口「渲染器▾」色调映射与曝光可切换并恢复', JSON.stringify({ tone: uiCtrl.tone, exposure: uiCtrl.exposure, back: uiCtrl.toneBack }));
  check(uiCtrl.outlineHidden === true && uiCtrl.outlineBack === true,
    '视口「面板▾」可隐藏 / 恢复大纲', JSON.stringify({ hidden: uiCtrl.outlineHidden, back: uiCtrl.outlineBack }));
  check(uiCtrl.helpNote != null && uiCtrl.helpNote.indexOf('全部') >= 0 && uiCtrl.outlineTabBack === 'all',
    '大纲「全部 / 隐藏 / 帮助」页签可切换，帮助页给出说明', JSON.stringify({ note: uiCtrl.helpNote, tab: uiCtrl.outlineTabBack }));
  check(uiCtrl.viewTop === '顶视图' && uiCtrl.viewIso === '轴测',
    '大纲视图行可点击切换相机（top / persp）', JSON.stringify({ top: uiCtrl.viewTop, iso: uiCtrl.viewIso }));
  check(uiCtrl.shelfGone === true && uiCtrl.tbPrims === 6 && (uiCtrl.tbTex || []).length === 3 &&
    (uiCtrl.tbOps || 0) >= 20 && uiCtrl.placeholderTools === 0 &&
    (uiCtrl.iconless || []).length === 0,
    '工具架已并入工具箱：基础体 6 / 贴图与 UV 3 全在，横栏与占位图标已移除',
    JSON.stringify({ gone: uiCtrl.shelfGone, prims: uiCtrl.tbPrims, tex: uiCtrl.tbTex,
      ops: uiCtrl.tbOps, tools: uiCtrl.placeholderTools, iconless: uiCtrl.iconless }));
  check(uiCtrl.cmdView === '后视图' && uiCtrl.cmdVertsOff === false &&
    uiCtrl.cmdTone === 'reinhard' && Math.abs(uiCtrl.cmdExposure - 1.1) < 1e-6 && uiCtrl.cmdRestore === '轴测',
    '命令行 camera / display / tone / exposure 全部生效',
    JSON.stringify({ view: uiCtrl.cmdView, verts: uiCtrl.cmdVertsOff, tone: uiCtrl.cmdTone, exp: uiCtrl.cmdExposure }));  }

  if (want('12')) { /* 12. 选择：对象多选（视口 Shift/Ctrl）、对象框选、全选/反选/清除、预选、岛色、持久化 */
  await page.keyboard.press('F8');
  await page.evaluate(() => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const d = API.__debug();
    if (S.nodesOf(d.doc).length < 2) API.createPrimitive('sphere');
    const nodes = S.nodesOf(d.doc);
    /* 两个对象沿 X 分开：视口点选 / 框选都不受遮挡影响 *
     * （setNodeTransform 只改文档，切一次激活对象触发 rebuildModel 把 pivot 摆过去） */
    S.setNodeTransform(d.doc, nodes[1], [2.4, 0, 0]);
    API.selectNodeById(nodes[1].id, 'replace');
    document.querySelector('.md-tool[data-md-tool="select"]').click();
    API.selectNodeById(nodes[0].id, 'replace');
  });
  await page.keyboard.press('a');          /* 帧显全部对象，保证两个都落在视口里 */
  await page.waitForTimeout(200);
  const selSetup = await page.evaluate(() => {
    const API = window.modelDesk, S = window.SeedModel.Scene, T = window.THREE, d = API.__debug();
    const nodes = S.nodesOf(d.doc);
    const r = d.canvas.getBoundingClientRect();
    const screenOf = (id) => {
      const pv = API.__debug().pivots[id];
      pv.updateMatrixWorld(true);
      const v = new T.Vector3();
      pv.getWorldPosition(v);
      v.project(d.camera);
      return {
        x: Math.round(r.left + (v.x * 0.5 + 0.5) * r.width),
        y: Math.round(r.top + (-v.y * 0.5 + 0.5) * r.height)
      };
    };
    return {
      ids: nodes.map(n => n.id),
      a: screenOf(nodes[0].id),
      b: screenOf(nodes[1].id),
      rect: { left: r.left, top: r.top, width: r.width, height: r.height }
    };
  });
  const objSel = await page.evaluate(({ ids, a, b }) => {
    const API = window.modelDesk, canvas = API.__debug().canvas;
    const send = (type, pt, mods) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0,
      buttons: type === 'pointerup' ? 0 : 1, pointerId: 91,
      clientX: pt.x, clientY: pt.y,
      shiftKey: !!(mods && mods.shift), ctrlKey: !!(mods && mods.ctrl)
    }));
    const click = (pt, mods) => { send('pointerdown', pt, mods); send('pointerup', pt, mods); };
    /* 对象高亮：和单选同一条拓扑边线，只是换色；不透明、走深度测试（不穿透） */
    const wires = () => (API.__debug().objSelGroup || []).map(b => ({
      c: b.material.color.getHexString(), a: !!b.userData.mdActive,
      n: b.geometry.attributes.position ? b.geometry.attributes.position.count : 0,
      opaque: b.material.transparent === false,
      depth: b.material.depthTest !== false
    }));
    /* 每个对象的拓扑边数 × 2 = 线框顶点数（三角化对角线不算） */
    const expect = {};
    {
      const S2 = window.SeedModel.Scene, E = window.SeedModel.Evaluator, M = window.SeedModel.Mesh;
      const doc = API.__debug().doc;
      S2.nodesOf(doc).forEach(n => {
        const m = E.evaluate(doc, n) || S2.getMesh(doc, n);
        expect[n.id] = M.ensureEdges(m).edges.length * 2;
      });
    }
    const out = {};
    /* 点第二个对象 = 换选 */
    click(b, null);
    let s = API.getState();
    out.clickB = { ids: s.nodeIds.slice(), active: s.activeNodeId, wires: wires() };
    /* Shift 点第一个 = 加到 2 个；激活切到第一个，金色线框跟着它，另一个灰色 */
    click(a, { shift: true });
    s = API.getState();
    out.shiftA = { ids: s.nodeIds.slice(), active: s.activeNodeId, hi: s.objSelHighlight, wires: wires(), hud: document.getElementById('mdHud').textContent, expect: expect };
    /* Ctrl 再点第二个 = 切换掉（回到 1 个） */
    click(b, { ctrl: true });
    s = API.getState();
    out.ctrlB = { ids: s.nodeIds.slice(), active: s.activeNodeId, hi: s.objSelHighlight, wires: wires() };
    /* 对象模式框选：拖一个盖住两个对象的矩形 */
    const x0 = Math.max(2, Math.min(a.x, b.x) - 120), y0 = Math.max(2, Math.min(a.y, b.y) - 120);
    const x1 = Math.min(window.innerWidth - 2, Math.max(a.x, b.x) + 120);
    const y1 = Math.min(window.innerHeight - 2, Math.max(a.y, b.y) + 120);
    send('pointerdown', { x: x0, y: y0 }, null);
    send('pointermove', { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, null);
    send('pointermove', { x: x1, y: y1 }, null);
    send('pointerup', { x: x1, y: y1 }, null);
    s = API.getState();
    out.marquee = { ids: s.nodeIds.slice(), count: s.objSelCount, hi: s.objSelHighlight };
    /* 全选 / 反选 / 清除（对象模式） */
    out.all = { n: API.selectAll(), ids: API.getState().nodeIds.slice() };
    out.inv = { n: API.invertSelection(), ids: API.getState().nodeIds.slice() };
    out.clear = { ids: API.clearSelection() === 0 ? API.getState().nodeIds.slice() : null, status: API.getState().status };
    return { out, ids };
  }, { ids: selSetup.ids, a: selSetup.a, b: selSetup.b });

  o = objSel.out;
  const GOLD = 'f5a623', GRAY = '8c939c';
  check(o.clickB.ids.length === 1 && o.clickB.active === objSel.ids[1] && o.clickB.wires.length === 0,
    '视口点选对象：换选并激活（单选只用手柄，不套线）', JSON.stringify(o.clickB));
  check(o.shiftA.ids.length === 2 && o.shiftA.active === objSel.ids[0] && o.shiftA.hi === true &&
    o.shiftA.wires.length === 2 &&
    o.shiftA.wires.filter(b => b.a && b.c === GOLD).length === 1 &&
    o.shiftA.wires.filter(b => !b.a && b.c === GRAY).length === 1 &&
    /* 线框 = 每个对象的拓扑边（不是三角对角线，也不是包围盒），且不透明 + 深度测试 */
    o.shiftA.wires.every((b, i) => b.n === o.shiftA.expect[o.shiftA.ids[i]] && b.opaque && b.depth),
    '视口 Shift 多选：金 / 灰拓扑线框与单选同构（不穿透、无三角对角线）', JSON.stringify(o.shiftA));
  check(o.shiftA.hud.indexOf('选择 对象 2') >= 0, 'HUD 显示对象选择数量', o.shiftA.hud);
  check(o.ctrlB.ids.length === 1 && o.ctrlB.active === objSel.ids[0] && o.ctrlB.hi === false &&
    o.ctrlB.wires.length === 0,
    '视口 Ctrl 点选 = 取消该对象（切换），回到单选后收线框', JSON.stringify(o.ctrlB));
  check(o.marquee.count === 2 && o.marquee.hi === true,
    '对象模式框选：框住的两个对象一起选中', JSON.stringify(o.marquee));
  check(o.all.n === 2 && o.all.ids.length === 2, '对象模式全选', JSON.stringify(o.all));
  check(o.inv.n === 0 && o.inv.ids.length === 0, '对象模式反选：全选后反选 = 空选（允许 0 个）', JSON.stringify(o.inv));
  check(o.clear.ids && o.clear.ids.length === 0 && /选择已清空/.test(o.clear.status),
    '对象模式清除 = 空选（不再强行保留当前对象）', JSON.stringify(o.clear));

  /* 空选：点视口空白 / Esc 都能清到 0 个；手柄收起；空选写进文档并原样恢复 */
  const emptySel = await page.evaluate(() => {
    const API = window.modelDesk, S = window.SeedModel.Scene, d = API.__debug();
    const nodes = S.nodesOf(d.doc);
    API.applyNodeSelection(nodes.map(n => n.id), 'replace', nodes[0].id);
    const before = API.getState();
    const r = d.canvas.getBoundingClientRect();
    const blank = { x: Math.round(r.left + 8), y: Math.round(r.top + 8) };
    const send = (type) => d.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 92, clientX: blank.x, clientY: blank.y
    }));
    send('pointerdown'); send('pointerup');
    const after = API.getState();
    return {
      before: before.nodeIds.length, after: after.nodeIds.length,
      mode: after.selMode, gizmo: d.gizmo.group.visible,
      hud: document.getElementById('mdHud').textContent,
      activeKept: after.activeNodeId === before.activeNodeId,
      docIds: ((API.getDocument().selection || {}).nodeIds || []).length,
      status: after.status
    };
  });
  check(emptySel.before >= 1 && emptySel.after === 0 && emptySel.gizmo === false &&
    emptySel.activeKept === true && emptySel.docIds === 0 && /已清空选择|选择已清空/.test(emptySel.status),
    '对象空选：点空白清到 0 个、手柄收起、激活对象保留、文档同步空集', JSON.stringify(emptySel));
  const escEmpty = await page.evaluate(() => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const nodes = S.nodesOf(API.getDocument());
    API.selectNodeById(nodes[0].id, 'replace');
    return API.getState().nodeIds.length;
  });
  await page.keyboard.press('Escape');
  const escAfter = await page.evaluate(() => window.modelDesk.getState().nodeIds.length);
  check(escEmpty === 1 && escAfter === 0, 'Esc 清除对象选择（单选也能清空）', JSON.stringify({ escEmpty, escAfter }));

  /* 「选择」菜单：条目齐全，点「全选」真的走到命令上 */
  const selMenu = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.md-mitem[data-md-menu]'))
      .find(b => b.textContent.trim() === '选择');
    if (!btn) return { error: '没有「选择」菜单' };
    btn.click();
    const drop = document.querySelector('.md-drop:not([hidden])');
    const items = drop ? Array.from(drop.querySelectorAll('.md-mi')).map(x => x.textContent.trim()) : [];
    if (drop) {
      const all = Array.from(drop.querySelectorAll('.md-mi')).find(x => x.textContent.indexOf('全选') >= 0);
      if (all) all.click();
    }
    return { items, count: window.modelDesk.getState().nodeIds.length };
  });
  check(!selMenu.error && selMenu.items.some(x => x.indexOf('全选') >= 0) &&
    selMenu.items.some(x => x.indexOf('清除选择') >= 0) && selMenu.count === 2,
    '「选择」菜单：全选 / 反选 / 清除条目齐全且全选生效', JSON.stringify(selMenu));

  /* 预选幽灵：面模式下鼠标停在模型上，hoverPick 给出 face:id；移开就消失 */
  await page.keyboard.press('F11');
  await page.mouse.move(selSetup.a.x, selSetup.a.y);
  await page.waitForTimeout(150);
  const hoverOn = await page.evaluate(() => window.modelDesk.getState().hoverPick);
  await page.mouse.move(Math.round(selSetup.rect.left + 8), Math.round(selSetup.rect.top + 8));
  await page.waitForTimeout(150);
  const hoverOff = await page.evaluate(() => window.modelDesk.getState().hoverPick);
  check(/^face:/.test(hoverOn) && hoverOff === '',
    '组件预选：悬停给出 face 幽灵，移开后清空', JSON.stringify({ on: hoverOn, off: hoverOff }));

  /* UV 岛模式高亮色独立（青绿），不与面（橙）混用 */
  const faceColor = await page.evaluate(() => window.modelDesk.getState().selColor);
  await page.keyboard.press('F12');
  const islandColor = await page.evaluate(() => window.modelDesk.getState().selColor);
  await page.keyboard.press('F8');
  check(islandColor !== faceColor && islandColor === '#2dd4bf',
    'UV 岛模式使用独立高亮色', JSON.stringify({ face: faceColor, island: islandColor }));

  /* 多选持久化：选择集写进文档，保存 → 重新打开后恢复 */
  const persist = await page.evaluate(async () => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    try {
      const nodes = S.nodesOf(API.getDocument());
      if (nodes.length < 2) return { skip: true };
      API.applyNodeSelection([nodes[0].id, nodes[1].id], 'replace', nodes[0].id);
      const inDoc = ((API.getDocument().selection || {}).nodeIds || []).length;
      const store = {};
      window.openagiDesktop = {
        assetPut: async o => { store[o.id] = o.data; return { ok: true, asset: { id: o.id, name: o.name } }; },
        assetRead: async id => ({ ok: true, dataURL: store[id] }),
        assetList: async () => ({ ok: true, assets: [] }),
        assetThumb: async () => ({ ok: false }),
        assetThumbSave: async () => ({ ok: true })
      };
      const saved = await API.save();
      if (!saved || !saved.ok) return { inDoc, saved };
      const id = API.getDocument().assetId;
      await API.openAsset(id);
      const after = API.getState();
      return { inDoc, savedOk: true, reopened: after.nodeIds.length, activeRestored: after.activeNodeId === nodes[0].id };
    } catch (e) {
      return { error: String((e && e.stack) || e) };
    }
  });
  check(persist.skip !== true && persist.inDoc === 2 && persist.savedOk === true &&
    persist.reopened === 2 && persist.activeRestored === true,
    '对象多选持久化：保存后重新打开恢复选择集', JSON.stringify(persist));

  /* 空选也要能存盘恢复：不能被「激活对象」偷偷补回 1 个 */
  const emptyPersist = await page.evaluate(async () => {
    const API = window.modelDesk;
    API.applyNodeSelection([], 'replace');
    const saved = await API.save();
    const id = API.getDocument().assetId;
    await API.openAsset(id);
    const s = API.getState();
    return { savedOk: !!(saved && saved.ok), reopened: s.nodeIds.length, active: !!s.activeNodeId };
  });
  check(emptyPersist.savedOk === true && emptyPersist.reopened === 0 && emptyPersist.active === true,
    '空选持久化：保存 → 重开仍是 0 个选中（激活对象保留）', JSON.stringify(emptyPersist));

  /* 导出到电脑：四种格式都能出数据；对话框支持重名 + 多格式连续导出 */
  const exp = await page.evaluate(async () => {
    const API = window.modelDesk;
    const obj = await API.exportPayload('obj');
    const stl = await API.exportPayload('stl');
    const gltf = await API.exportPayload('gltf');
    const glb = await API.exportPayload('glb');
    const objz = await API.exportPackage('objz', '重名模型');
    const fbxz = await API.exportPackage('fbxz', '重名模型');
    /* FBX 是二进制：从 zip 里取字节，检查文件头 magic 与版本号 */
    const fbxPick = () => {
      const b64 = String((fbxz && fbxz.zip) || '').split(',')[1] || '';
      const bin = atob(b64), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const files = window.fflate.unzipSync(u8, {});
      const key = Object.keys(files).find(k => /\.fbx$/i.test(k));
      if (!key) return { key: '', head: '', ver: 0 };
      const b = files[key];
      return {
        key,
        head: new TextDecoder().decode(b.subarray(0, 23)),
        ver: new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(23, true)
      };
    };
    const fbxInfo = fbxPick();
    let gltfJson = null;
    try { gltfJson = JSON.parse(gltf.text); } catch (e) {}
    const opened = API.openExport();
    const tabs = Array.from(document.querySelectorAll('[data-md-exp-fmt]')).map(b => b.dataset.mdExpFmt);
    const nameInput = document.getElementById('mdExpName');
    const calls = [];
    window.openagiDesktop = {
      fileSave: async req => {
        calls.push({ name: req.name, ext: req.ext });
        return { ok: true, path: 'C:/tmp/' + req.name + '.' + req.ext, bytes: 1 };
      }
    };
    if (nameInput) nameInput.value = '重名模型';
    document.querySelector('[data-md-exp-fmt="obj"]').click();
    const r1 = await API.runExport();
    /* 第一次导出成功后对话框会关掉；重开再选另一种格式，文件名保持同名 */
    API.openExport();
    document.getElementById('mdExpName').value = '重名模型';
    document.querySelector('[data-md-exp-fmt="stl"]').click();
    const r2 = await API.runExport();
    API.openExport();
    document.getElementById('mdExpName').value = '重名模型';
    document.querySelector('[data-md-exp-fmt="objz"]').click();
    const r3 = await API.runExport();
    /* GLB 内部材质必须与视口「背面」开关一致（默认双面）。单面导出的 GLB 到了
     * 外部查看器会把开口 / 翻内绕序的面（面部、发片、布料）整片剔掉 ——
     * 用户报的「导出 glb 后面部看不到了」就是这条。 */
    let glbDouble = null;
    try {
      const buf = glb.buffer;
      const dv = new DataView(buf);
      const jl = dv.getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
      glbDouble = (json.materials || []).map(m => !!m.doubleSided);
    } catch (e) { glbDouble = null; }
    return {
      objHead: obj.text.split('\n')[0],
      objFaces: (obj.text.match(/^f /gm) || []).length,
      /* 文档里的立方体是 6 个四边面：OBJ 必须原样写四边形，不能从三角化几何倒推 */
      objQuads: (obj.text.match(/^f (?:\S+ ){3}\S+$/gm) || []).length,
      objNames: (obj.text.match(/^o .+$/gm) || []).length,
      objMtlNames: (objz.texts && objz.texts.mtl ? (objz.texts.mtl.match(/^newmtl /gm) || []).length : 0),
      stlOk: /^solid /.test(stl.text) && /facet normal/.test(stl.text),
      gltfOk: !!(gltfJson && gltfJson.asset && gltfJson.asset.version && (gltfJson.meshes || []).length),
      glbBytes: glb.buffer ? glb.buffer.byteLength : 0,
      objzFiles: objz.files, objzMime: objz.mime, objzSize: objz.size,
      fbxzFiles: fbxz.files, fbxzMime: fbxz.mime, fbxzSize: fbxz.size,
      fbxHead: fbxInfo.head, fbxVer: fbxInfo.ver, fbxName: fbxInfo.key,
      objMtl: (objz.texts && objz.texts.mtl) || '',
      opened, tabs, hasName: !!nameInput, calls, r1, r2, r3,
      glbDouble
    };
  });
  check(exp.objHead.indexOf('# modeldesk OBJ export') === 0 && exp.objFaces >= 6 && exp.objQuads >= 6,
    '导出 OBJ：世界坐标几何 · 四边面不被三角化（面数 = ' + exp.objFaces + ' / 四边形 ' + exp.objQuads + '）', exp.objHead);
  check(exp.objNames >= 2 && exp.objMtlNames >= 2,
    '导出 OBJ：每个对象一条 o、材质按对象 × 槽区分（分组不丢）',
    JSON.stringify({ names: exp.objNames, mats: exp.objMtlNames }));
  check(exp.stlOk === true, '导出 STL：solid / facet normal 结构正确', '');
  check(exp.gltfOk === true, '导出 GLTF：JSON 内含 asset 与 meshes（贴图内嵌）', '');
  check(exp.glbBytes > 500, '导出 GLB：二进制非空', exp.glbBytes + ' bytes');
  /* 与视口「背面」开关同口径：默认双面。单面 GLB 在外部查看器里会把开口 /
   * 翻内绕序的面（面部、发片、布料）整片剔掉 —— 用户报的「导出后脸没了」。 */
  check(Array.isArray(exp.glbDouble) && exp.glbDouble.length > 0 && exp.glbDouble.every(Boolean),
    '导出 GLB：材质 doubleSided（翻内绕序的面部不会被剔除）', JSON.stringify(exp.glbDouble));
  check(exp.objzMime === 'application/zip' && exp.objzSize > 100 &&
    exp.objzFiles.indexOf('重名模型.obj') >= 0 && exp.objzFiles.indexOf('重名模型.mtl') >= 0 &&
    /newmtl/.test(exp.objMtl || ''),
    'OBJ 压缩包：obj + mtl 两个文件', JSON.stringify(exp.objzFiles));
  check(exp.fbxzMime === 'application/zip' && exp.fbxzSize > 100 &&
    exp.fbxzFiles.indexOf('重名模型.fbx') >= 0 &&
    /^Kaydara FBX Binary/.test(exp.fbxHead || '') && exp.fbxVer === 7400,
    'FBX 压缩包：二进制 7.4 模型文件（Blender 不认 ASCII）',
    JSON.stringify({ files: exp.fbxzFiles, head: exp.fbxHead, ver: exp.fbxVer }));
  check(exp.opened === true && exp.hasName === true &&
    ['glb', 'gltf', 'obj', 'stl', 'objz', 'fbxz'].every(k => exp.tabs.indexOf(k) >= 0),
    '导出对话框：文件名输入 + 六种格式页签', JSON.stringify({ opened: exp.opened, tabs: exp.tabs }));
  check(exp.calls.length === 3 && exp.calls[0].name === '重名模型' && exp.calls[1].name === '重名模型' &&
    exp.calls[2].name === '重名模型' && exp.calls[0].ext === 'obj' && exp.calls[1].ext === 'stl' &&
    exp.calls[2].ext === 'zip' && exp.r1.ok === true && exp.r2.ok === true && exp.r3.ok === true,
    '允许重名 + 多格式：同名连续导出 OBJ / STL / OBJ 包都成功',
    JSON.stringify({ calls: exp.calls, r1: exp.r1.ok, r2: exp.r2.ok, r3: exp.r3.ok }));

  /* 节点 / 组件贴图也要进 OBJ 包：头模的脸不是材质槽内容，
   * 以前只按 slotMaps 导出，压缩包里永远只有身体和头发两张图。 */
  const nodeTexPkg = await page.evaluate(async () => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const doc = API.getDocument(), node = S.nodeOf(doc);
    const cv = document.createElement('canvas'); cv.width = 8; cv.height = 8;
    const c = cv.getContext('2d'); c.fillStyle = '#ff0000'; c.fillRect(0, 0, 8, 8);
    const prev = node.surface;
    node.surface = { map: cv.toDataURL('image/png'), color: '#ffffff' };
    const d = await API.exportPackage('objz', '节点贴图');
    node.surface = prev;
    const b64 = String(d.zip || '').split(',')[1] || '';
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const files = Object.keys(window.fflate.unzipSync(u8, {}));
    return { files, mtl: d.texts.mtl || '' };
  });
  check(nodeTexPkg.files.some(f => /^textures\/tex_\d+\.png$/.test(f)) &&
    /map_Kd textures\/tex_\d+\.png/.test(nodeTexPkg.mtl),
    'OBJ 包：节点 / 组件贴图也一起导出（不只材质槽里的身体和头发）', JSON.stringify(nodeTexPkg.files));

  /* OBJ 没有形态键字段：名字 / 权重 / 位移必须随包进 sidecar，
   * 不然用户在包里只能看到「形态键没了」。 */
  const shapePkg = await page.evaluate(async () => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const doc = API.getDocument(), mesh = S.getMesh(doc);
    const deltas = new Float32Array(mesh.positions.length);
    for (let i = 0; i < deltas.length; i += 3) deltas[i] = 0.002;
    const prev = mesh.morphs;
    mesh.morphs = [{ id: 0, name: '测试形态键', weight: 0, deltas: deltas }];
    const d = await API.exportPackage('objz', '带形态键');
    mesh.morphs = prev;
    const b64 = String(d.zip || '').split(',')[1] || '';
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const un = window.fflate.unzipSync(u8, {});
    let shapes = null;
    if (un['带形态键.shapes.json']) {
      shapes = JSON.parse(new TextDecoder().decode(un['带形态键.shapes.json']));
    }
    return { files: Object.keys(un), shapeKeys: d.shapeKeys, shapes };
  });
  check(shapePkg.shapeKeys >= 1 && !!(shapePkg.shapes && shapePkg.shapes.objects.some(o =>
    o.keys.some(k => k.name === '测试形态键' && k.deltas.length > 0))),
    'OBJ 包附带形态键 sidecar（名字 / 权重 / 位移不丢）',
    JSON.stringify({ files: shapePkg.files, objs: shapePkg.shapes && shapePkg.shapes.objects.length }));

  /* FBX 也要带节点 / 组件贴图，且材质按「对象 × 槽」建：
   * 以前 FBX 只按槽下标出材质，头模的脸会拿到身体 / 头发的图或直接没图。 */
  const fbxNodeTex = await page.evaluate(async () => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const doc = API.getDocument(), node = S.nodeOf(doc);
    const cv = document.createElement('canvas'); cv.width = 8; cv.height = 8;
    cv.getContext('2d').fillStyle = '#00ff00';
    cv.getContext('2d').fillRect(0, 0, 8, 8);
    const prev = node.surface;
    node.surface = { map: cv.toDataURL('image/png'), color: '#ffffff' };
    const d = await API.exportPackage('fbxz', 'FBX节点贴图');
    node.surface = prev;
    const b64 = String(d.zip || '').split(',')[1] || '';
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const files = window.fflate.unzipSync(u8, {});
    const key = Object.keys(files).find(k => /\.fbx$/i.test(k));
    const bytes = key ? files[key] : new Uint8Array(0);
    const txt = new TextDecoder('utf-8').decode(bytes);
    /* 二进制 FBX 里字符串属性仍是明文，可以直接找材质名 / 贴图路径 */
    let mats = 0, mapped = 0;
    try {
      const obj = new window.THREE.FBXLoader().parse(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      obj.traverse(o => {
        if (!o.isMesh) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => {
          if (!m) return;
          mats++;
          if (m.map) mapped++;
        });
      });
    } catch (e) { /* 结构断言另有 FBXLoader 用例覆盖 */ }
    return {
      files: Object.keys(files),
      tex: /textures\/tex_\d+\.png/.test(txt),
      mats, mapped
    };
  });
  check(fbxNodeTex.files.some(f => /^textures\/tex_\d+\.png$/.test(f)) && fbxNodeTex.tex &&
    fbxNodeTex.mats >= 2 && fbxNodeTex.mapped >= 1,
    'FBX 包：节点 / 组件贴图也导出，材质按对象 × 槽区分', JSON.stringify(fbxNodeTex));

  /* GLB 是唯一能直接带可编辑形态键的导出格式：给网格注入一个形态键后，
   * GLB 的 primitive.targets 必须真的出现（不是只存在文档里）。 */
  const glbMorph = await page.evaluate(async () => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const doc = API.getDocument(), mesh = S.getMesh(doc);
    const deltas = new Float32Array(mesh.positions.length);
    for (let i = 0; i < deltas.length; i += 3) deltas[i] = 0.01;
    const prev = mesh.morphs;
    mesh.morphs = [{ id: 0, name: 'glb键', weight: 0, deltas: deltas }];
    const d = await API.exportPayload('glb', 'glb形态键');
    mesh.morphs = prev;
    const buf = new Uint8Array(d.buffer), dv = new DataView(d.buffer);
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jsonLen)));
    let targets = 0;
    (json.meshes || []).forEach(mm => (mm.primitives || []).forEach(p => { targets += (p.targets || []).length; }));
    const names = (json.meshes || []).map(mm => (mm.extras && mm.extras.targetNames) || null).filter(Boolean);
    return { targets, named: names.some(a => a.indexOf('glb键') >= 0) };
  });
  check(glbMorph.targets >= 1 && glbMorph.named,
    'GLB 保留可编辑形态键（primitive.targets + targetNames）', JSON.stringify(glbMorph));

  /* FBX 形态键：BlendShape 变形器 + BlendShapeChannel + Shape 几何三层齐全；
   * Shape 的 Vertices 必须是**位移**（Blender / three 都按相对量加回基形），
   * 写成绝对坐标导入后模型会被推飞一倍。 */
  const fbxMorph = await page.evaluate(async () => {
    const API = window.modelDesk, S = window.SeedModel.Scene;
    const doc = API.getDocument(), mesh = S.getMesh(doc);
    const deltas = new Float32Array(mesh.positions.length);
    for (let i = 0; i < deltas.length; i += 3) deltas[i] = 0.05;
    const prev = mesh.morphs;
    mesh.morphs = [{ id: 0, name: 'fbx键', weight: 0.5, deltas: deltas }];
    const d = await API.exportPackage('fbxz', 'FBX形态键');
    mesh.morphs = prev;
    const b64 = String(d.zip || '').split(',')[1] || '';
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const files = window.fflate.unzipSync(u8, {});
    const key = Object.keys(files).find(k => /\.fbx$/i.test(k));
    const bytes = key ? files[key] : new Uint8Array(0);
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const txt = new TextDecoder('utf-8').decode(bytes);
    /* DeformPercent 是 float64 属性：按字节找名字，名字后紧跟类型字节 'D' 和 8 字节数值。
     * （不能用字符串下标：名字里有中文，UTF-8 多字节会让下标和字节偏移对不上。） */
    let deform = 0;
    const needle = new TextEncoder().encode('DeformPercent');
    for (let i = 0; i + needle.length <= bytes.length; i++) {
      let same = true;
      for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) { same = false; break; }
      if (same) {
        const tag = bytes[i + needle.length];
        if (tag === 0x44) deform = new DataView(ab).getFloat64(i + needle.length + 1, true);
        break;
      }
    }
    let parsed = 0, perr = '', morphName = false, morphN = 0, delta0 = null;
    try {
      const obj = new window.THREE.FBXLoader().parse(ab);
      obj.traverse(o => {
        if (!o.isMesh) return;
        parsed++;
        if (o.morphTargetDictionary && ('fbx键' in o.morphTargetDictionary)) morphName = true;
        const list = (o.geometry.morphAttributes || {}).position || [];
        morphN = Math.max(morphN, list.length);
        if (list.length && delta0 === null) delta0 = list[0].getX(0);
      });
    } catch (e) { perr = String((e && e.stack) || (e && e.message) || e).slice(0, 400); }
    return {
      blend: /BlendShape/.test(txt),
      channel: /BlendShapeChannel/.test(txt),
      deform: Math.abs(deform - 50) < 1e-3,
      named: txt.indexOf('\u0000\u0001SubDeformer') >= 0 && txt.indexOf('fbx键') >= 0,
      indexed: txt.indexOf('Indexes') >= 0 && txt.indexOf('Vertices') >= 0,
      delta: delta0 != null && Math.abs(delta0 - 0.05) < 1e-4,
      parsed, perr, morphName, morphN
    };
  });
  check(fbxMorph.blend && fbxMorph.channel && fbxMorph.deform && fbxMorph.named &&
    fbxMorph.indexed && fbxMorph.delta && fbxMorph.parsed >= 1 && !fbxMorph.perr &&
    fbxMorph.morphName && fbxMorph.morphN >= 1,
    'FBX 携带可编辑形态键（BlendShape / Channel / Shape，位移 + 当前权重）', JSON.stringify(fbxMorph));

  /* 盒式展开 + 隔离绘制：用一份全新的默认立方体测，避开前面测试挪过的对象 / 换过的网格。
   * 放在最后：newDocument() 会换掉整份文档，前面依赖「两只对象 + 已挪过的相机」的用例
   * 不能被它污染。旧实现 BoxGeometry 的面 UV 全铺 0–1（六面重叠），
   * 隔离也挡不住「画一张面 = 六张面一起上色」。 */
  await page.evaluate(() => window.modelDesk.newDocument());
  await page.waitForTimeout(500);
  await page.keyboard.press('F11');
  const boxPick = await page.evaluate(() => {
    const API = window.modelDesk, d = API.__debug(), T = window.THREE;
    const r = d.canvas.getBoundingClientRect();
    const m = d.mesh;
    const camPos = d.camera.getWorldPosition(new T.Vector3());
    let bestFace = -1, bestDot = -Infinity, bestP = null;
    for (let f = 0; f < m.faceIds.length; f++) {
      const s = m.faceOffsets[f], e = m.faceOffsets[f + 1];
      if (e - s < 3) continue;
      const c = new T.Vector3();
      for (let k = s; k < e; k++) {
        const vi = m.faceIndices[k] * 3;
        c.x += m.positions[vi]; c.y += m.positions[vi + 1]; c.z += m.positions[vi + 2];
      }
      c.multiplyScalar(1 / (e - s));
      const a0 = m.faceIndices[s] * 3, a1 = m.faceIndices[s + 1] * 3, a2 = m.faceIndices[s + 2] * 3;
      const v1 = new T.Vector3(m.positions[a1] - m.positions[a0], m.positions[a1 + 1] - m.positions[a0 + 1], m.positions[a1 + 2] - m.positions[a0 + 2]);
      const v2 = new T.Vector3(m.positions[a2] - m.positions[a0], m.positions[a2 + 1] - m.positions[a0 + 1], m.positions[a2 + 2] - m.positions[a0 + 2]);
      const n = new T.Vector3().crossVectors(v1, v2).normalize();
      const wn = n.clone().transformDirection(d.pivot.matrixWorld);
      const wc = d.pivot.localToWorld(c.clone());
      const dot = wn.dot(camPos.clone().sub(wc).normalize());
      /* 靠角取点：面心正好被变换手柄挡住，靠角处又能让大笔刷越过 UV tile 边界 */
      const pa0 = new T.Vector3(m.positions[a0], m.positions[a0 + 1], m.positions[a0 + 2]);
      const pick = pa0.clone().multiplyScalar(0.88).add(c.clone().multiplyScalar(0.12));
      if (dot > bestDot) { bestDot = dot; bestFace = f; bestP = d.pivot.localToWorld(pick.clone()); }
    }
    const pr = bestP.project(d.camera);
    const x = r.left + (pr.x * 0.5 + 0.5) * r.width, y = r.top + (-pr.y * 0.5 + 0.5) * r.height;
    const send = (type) => d.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 79, clientX: x, clientY: y
    }));
    send('pointerdown'); send('pointerup');
    const poly = [];
    for (let k = m.faceOffsets[bestFace], ke = m.faceOffsets[bestFace + 1]; k < ke; k++) {
      poly.push([m.uvs[k * 2], m.uvs[k * 2 + 1]]);
    }
    let area = 0;
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    return { x, y, selFace: API.getState().selFace, poly, area: Math.abs(area) / 2 };
  });
  check(boxPick.selFace >= 1 && boxPick.area > 0.05 && boxPick.area < 0.25,
    '基础立方体的 UV 是不重叠的盒式展开（单面 UV 只占一小块，不再六面共用 0–1）',
    JSON.stringify({ area: boxPick.area, poly: boxPick.poly }));

  await page.evaluate(() => document.querySelector('[data-md-editor-btn="paint"]').click());
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    document.getElementById('mdIsolateBtn').click();
    window.modelDesk.__debug().paintState.size = 420;
  });
  /* 画布可能带着前面绘制测试的旧笔迹：先记一份「红像素」基线，只统计这一笔新画出来的。
   * 否则旧贴图的残留会被当成「画到了隔离范围外」。 */
  await page.evaluate(() => {
    const p = window.modelDesk.__debug().paintState;
    const redMask = (canvas) => {
      const g = canvas.getContext('2d');
      const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
      const out = new Uint8Array(Math.ceil(canvas.width / 2) * Math.ceil(canvas.height / 2));
      let n = 0;
      for (let y = 0; y < canvas.height; y += 2) {
        for (let x = 0; x < canvas.width; x += 2) {
          const i = (y * canvas.width + x) * 4;
          if (px[i + 3] > 40 && px[i] > 140 && px[i] - px[i + 1] > 40 && px[i] - px[i + 2] > 40) out[n] = 1;
          n++;
        }
      }
      return out;
    };
    window.__isoPaintBase = p.canvas ? { canvas: p.canvas, mask: redMask(p.canvas) } : null;
  });
  await page.mouse.move(boxPick.x, boxPick.y);
  await page.mouse.down();
  await page.mouse.move(boxPick.x + 4, boxPick.y + 3, { steps: 2 });
  await page.waitForTimeout(80);
  const isoClipMid = await page.evaluate(() => {
    const p = window.modelDesk.__debug().paintState;
    return { clipped: !!p.clipped, clipPolys: p.clipPolys || 0 };
  });
  await page.mouse.up();
  await page.waitForTimeout(320);
  const isoPaint = await page.evaluate((arg) => {
    const API = window.modelDesk, d = API.__debug();
    const work = d.paintState.canvas;
    if (API.getState().isolate) document.getElementById('mdIsolateBtn').click();
    document.querySelector('[data-md-editor-btn="model"]').click();
    if (!work) return { noCanvas: true };
    const base = window.__isoPaintBase;
    const same = !!(base && base.canvas === work);
    delete window.__isoPaintBase;
    const g = work.getContext('2d');
    const px = g.getImageData(0, 0, work.width, work.height).data;
    const poly = arg.map(q => [q[0] * work.width, (1 - q[1]) * work.height]);
    const inPoly = (x, y) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) c = !c;
      }
      return c;
    };
    /* canvas 的 clip 是亚像素抗锯齿的：紧贴裁剪边的那一行会被算上半覆盖，
     * 像素中心落在多边形外 0.x px 属于正常，不是「画到了隐藏面」。
     * 判定时给边 1.5px 容差，只抓真正跑到范围外的像素。 */
    const edgeDist = (x, y) => {
      let best = Infinity;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const x0 = poly[j][0], y0 = poly[j][1], x1 = poly[i][0], y1 = poly[i][1];
        const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
        let t = ((x - x0) * dx + (y - y0) * dy) / L2;
        t = Math.max(0, Math.min(1, t));
        best = Math.min(best, Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)));
      }
      return best;
    };
    const inScope = (x, y) => inPoly(x, y) || edgeDist(x, y) <= 1.5;
    /* 笔刷色 #d94f4f：只认红色为主的像素；有基线时跳过旧笔迹 */
    const cols = Math.ceil(work.width / 2);
    let painted = 0, outside = 0, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (let y = 0; y < work.height; y += 2) {
      for (let x = 0; x < work.width; x += 2) {
        const i = (y * work.width + x) * 4;
        if (!(px[i + 3] > 40 && px[i] > 140 && px[i] - px[i + 1] > 40 && px[i] - px[i + 2] > 40)) continue;
        if (same && base.mask[(y >> 1) * cols + (x >> 1)]) continue;
        painted++;
        if (!inScope(x, y)) {
          outside++;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    }
    const p2 = d.paintState;
    return {
      painted, outside, base: same,
      outBounds: outside ? [minX, minY, maxX, maxY] : null,
      polyPx: poly.map(q => [Math.round(q[0]), Math.round(q[1])]),
      cfg: { mask: !!p2.mask, lock: p2.lockIsland, tool: p2.tool, brush: p2.brush, shape: p2.shape,
        size: p2.size, color: p2.color, opacity: p2.opacity, slot: p2.slot }
    };
  }, boxPick.poly);
  check(isoClipMid.clipPolys >= 1 && isoPaint.painted > 0 && isoPaint.outside === 0,
    '单独显示下的绘制：笔画被裁在定格面的 UV 范围内，不会画到被隐藏的面',
    JSON.stringify({ mid: isoClipMid, stat: isoPaint }));

  /* UV 岛整岛填充：F12 选岛 → 绘制模式点「岛填充」→ 岛内出现目标色、岛外 0。
   * 用同一个基础立方体（盒式展开，6 个互不重叠的岛），不新建文档。 */
  await page.keyboard.press('F12');
  const islandPick = await page.evaluate((pt) => {
    const d = window.modelDesk.__debug();
    const send = (type) => d.canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 81, clientX: pt.x, clientY: pt.y
    }));
    send('pointerdown'); send('pointerup');
    const API = window.modelDesk, st = API.getState(), m = d.mesh, M = window.SeedModel.Mesh;
    const ids = st.selFaceIds || [];
    const info = M.uvIslands(m);
    const idx = ids.map(id => m.faceIds.indexOf(id)).filter(i => i >= 0);
    const iid = idx.length ? info.faceIsland[idx[0]] : -1;
    const faces = iid >= 0 ? info.islands[iid].faces : [];
    const polys = faces.map(f => {
      const out = [];
      for (let k = m.faceOffsets[f], e = m.faceOffsets[f + 1]; k < e; k++) out.push([m.uvs[k * 2], m.uvs[k * 2 + 1]]);
      return out;
    });
    return { mode: st.selMode, ids: ids.length, islandFaces: faces.length, polys };
  }, boxPick);
  check(islandPick.mode === 'island' && islandPick.ids >= 1 && islandPick.islandFaces >= 1,
    'F12 点选把整块 UV 岛加入选择集', JSON.stringify({ mode: islandPick.mode, ids: islandPick.ids, faces: islandPick.islandFaces }));

  await page.evaluate(() => document.querySelector('[data-md-editor-btn="paint"]').click());
  await page.waitForTimeout(120);
  const fillUndoBefore = await page.evaluate(() => window.modelDesk.getState().undo);
  await page.evaluate(() => {
    const p = window.modelDesk.__debug().paintState;
    p.color = '#2b7cd3';
    p.opacity = 60;   /* 填充固定 100% 不透明：浓度滑杆不应影响整岛纯色 */
  });
  await page.evaluate(() => {
    const btn = document.querySelector('[data-md-pfill]');
    if (btn) btn.click();
  });
  await page.waitForTimeout(260);
  const fill = await page.evaluate((polys) => {
    const API = window.modelDesk, d = API.__debug(), work = d.paintState.canvas;
    if (!work) return { noCanvas: true };
    const g = work.getContext('2d');
    const px = g.getImageData(0, 0, work.width, work.height).data;
    const pxPolys = polys.map(poly => poly.map(q => [q[0] * work.width, (1 - q[1]) * work.height]));
    const inPoly = (poly, x, y) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) c = !c;
      }
      return c;
    };
    const edgeDist = (poly, x, y) => {
      let best = Infinity;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const x0 = poly[j][0], y0 = poly[j][1], x1 = poly[i][0], y1 = poly[i][1];
        const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
        let t = ((x - x0) * dx + (y - y0) * dy) / L2;
        t = Math.max(0, Math.min(1, t));
        best = Math.min(best, Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)));
      }
      return best;
    };
    /* 岛填充会沿岛边外铺一圈「过滤留边」（防止线性 / mipmap 采到岛外旧像素发白），
     * 半径口径与 md-paint.js 的 paintFillRing 一致：max(2, 画布宽 / 256) */
    const bleed = Math.max(2, Math.round(work.width / 256));
    const nearIsland = (x, y, pad) => pxPolys.some(poly => inPoly(poly, x, y) || edgeDist(poly, x, y) <= pad);
    let painted = 0, ring = 0, outside = 0;
    for (let y = 0; y < work.height; y += 2) {
      for (let x = 0; x < work.width; x += 2) {
        const i = (y * work.width + x) * 4;
        /* 目标色 #2b7cd3（43,124,211）：只认蓝色为主的像素，底图灰与旧红笔迹都不算 */
        if (!(px[i + 3] > 40 && px[i + 2] > 140 && px[i + 2] - px[i] > 60 && px[i + 2] - px[i + 1] > 40)) continue;
        if (nearIsland(x, y, 1.5)) painted++;
        else if (nearIsland(x, y, 1.5 + bleed)) ring++;
        else outside++;
      }
    }
    return {
      painted, ring, outside, w: work.width, h: work.height,
      cfg: { color: d.paintState.color, slot: d.paintState.slot, undo: API.getState().undo }
    };
  }, islandPick.polys);
  check(fill.painted > 50 && fill.outside === 0,
    '岛填充：目标色铺满所选 UV 岛内部，岛外只有一圈过滤留边',
    JSON.stringify(fill));
  check(fill.ring > 0,
    '岛填充沿岛边铺出过滤留边（斜视 / 缩小时不再发白）', 'ring=' + fill.ring);
  check(fill.cfg && fill.cfg.undo === fillUndoBefore + 1,
    '岛填充只产生一条历史（每个材质槽一层）', fillUndoBefore + ' → ' + (fill.cfg ? fill.cfg.undo : '?'));

  const fillUndoSig = await page.evaluate(() => {
    const ok = window.modelDesk.undo();
    return { ok: !!ok, canvas: !!window.modelDesk.__debug().paintState.canvas, undo: window.modelDesk.getState().undo };
  });
  check(fillUndoSig.ok === true && fillUndoSig.canvas === false && fillUndoSig.undo === fillUndoBefore,
    'Ctrl+Z 能撤销整岛填充（工作副本按栈作废）', JSON.stringify(fillUndoSig));

  /* 快捷键 G 与按钮同源：撤销后按 G 应重新填一岛，且不改变当前手势工具 */
  await page.keyboard.press('G');
  await page.waitForTimeout(220);
  const fillByKey = await page.evaluate(() => {
    const s = window.modelDesk.getState(), p = window.modelDesk.__debug().paintState;
    return { canvas: !!p.canvas, undo: s.undo, tool: s.paintTool };
  });
  check(fillByKey.canvas === true && fillByKey.undo === fillUndoBefore + 1 && fillByKey.tool === 'brush',
    '快捷键 G 执行岛填充，且不改变当前绘制工具', JSON.stringify(fillByKey));  }

  if (want('14')) { /* 14. 软选择：体积 vs 表面距离 / 热力图 / 按权重变换 */
  await page.evaluate(() => {
    const tb = document.querySelector('[data-md-editor-btn="model"]');
    if (tb) tb.click();
  });
  await page.waitForTimeout(150);

  const softCalc = await page.evaluate(() => {
    const d = window.modelDesk.__debug(), m = d.mesh, p = m.positions;
    const n = m.vertexIds.length;
    let bi = 0, bj = 1, best = -1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = p[i * 3] - p[j * 3], dy = p[i * 3 + 1] - p[j * 3 + 1], dz = p[i * 3 + 2] - p[j * 3 + 2];
        const q = dx * dx + dy * dy + dz * dz;
        if (q > best) { best = q; bi = i; bj = j; }
      }
    }
    const dmax = Math.sqrt(best);
    /* 半径略大于空间对角线、但小于沿表面的最短绕行：立方体对角的
     * 体积距离是 1.73，表面距离是 3 —— 正好用来区分两种口径 */
    const radius = Math.max(0.05, dmax * 1.06);
    const opts = { radius: radius, falloff: 'linear' };
    const vol = window.MDSoft.weights(m, [bi], Object.assign({ mode: 'volume' }, opts));
    const sur = window.MDSoft.weights(m, [bi], Object.assign({ mode: 'surface' }, opts));
    return {
      bi: bi, bj: bj, n: n, dmax: dmax, radius: radius,
      volW: vol.w[bj], surW: sur.w[bj],
      volD: vol.dist[bj], surD: isFinite(sur.dist[bj]) ? sur.dist[bj] : -1,
      volCount: vol.count, surCount: sur.count
    };
  });
  check(softCalc.volW > 0.01 && softCalc.surW === 0 &&
    (softCalc.surD < 0 || softCalc.surD > softCalc.radius),
    '体积 / 表面口径真实分叉：空间最近点体积命中，表面因绕路不命中', JSON.stringify(softCalc));

  const softUi = await page.evaluate((arg) => {
    const API = window.modelDesk, d = API.__debug(), m = d.mesh;
    const node = window.SeedModel.Scene.nodeOf(d.doc);
    d.doc.selection = {
      mode: 'vertex', nodeIds: [node.id],
      vertexIds: [m.vertexIds[arg.bi]], edgeIds: [], faceIds: []
    };
    API.reselect();
    const on = document.getElementById('mdSoftOn');
    if (on && !on.checked) on.click();
    const size = document.getElementById('mdSoftSize');
    if (size) { size.value = String(arg.radius); size.dispatchEvent(new Event('input', { bubbles: true })); }
    const mode = document.getElementById('mdSoftMode');
    if (mode) { mode.value = 'volume'; mode.dispatchEvent(new Event('change', { bubbles: true })); }
    const heat = document.getElementById('mdSoftHeat');
    if (heat && !heat.checked) heat.click();
    const st = API.getState();
    const layer = d.pivot && d.pivot.children.find(o => o.userData && o.userData.mdPart === 'softmap');
    let mn = 2, mx = -2;
    if (layer) {
      const a = layer.geometry.attributes.color.array;
      for (let i = 0; i < a.length; i += 3) {
        const t = a[i] - a[i + 2];
        if (t < mn) mn = t;
        if (t > mx) mx = t;
      }
    }
    return {
      selMode: st.selMode, selVerts: st.selVertex,
      soft: st.soft, layer: !!layer,
      tris: layer ? layer.geometry.attributes.position.count / 3 : 0,
      colors: { mn: mn, mx: mx }
    };
  }, softCalc);
  check(softUi.selMode === 'vertex' && softUi.selVerts === 1 && softUi.soft.on && softUi.soft.heatmap,
    '软选择开 + 热力图开，面板状态落到 state', JSON.stringify({ mode: softUi.selMode, n: softUi.selVerts, soft: softUi.soft }));
  check(softUi.layer && softUi.soft.info.count > 0 && softUi.soft.info.mode === 'volume',
    '体积模式生成热力图叠加层并报告影响顶点数', JSON.stringify({ layer: softUi.layer, info: softUi.soft.info, tris: softUi.tris }));
  check(softUi.colors.mx > 0.1 && softUi.colors.mn < -0.1,
    '热力图颜色有冷暖跨度（选中红心 + 外圈冷色）', JSON.stringify(softUi.colors));

  const heatOff = await page.evaluate(() => {
    const heat = document.getElementById('mdSoftHeat');
    if (heat && heat.checked) heat.click();
    const d = window.modelDesk.__debug(), st = window.modelDesk.getState();
    const layer = d.pivot && d.pivot.children.find(o => o.userData && o.userData.mdPart === 'softmap');
    return { heatmap: st.soft.heatmap, layer: !!layer };
  });
  check(heatOff.heatmap === false && heatOff.layer === false,
    '关掉热力图后叠加层被移除（实体外观恢复）', JSON.stringify(heatOff));

  const softDrag = await page.evaluate((arg) => {
    const API = window.modelDesk, d = API.__debug(), m = d.mesh;
    const res = window.MDSoft.weights(m, [arg.bi], {
      mode: 'volume', radius: arg.radius, falloff: API.getState().soft.falloff
    });
    let tj = -1, tw = 0;
    for (let i = 0; i < res.w.length; i++) {
      if (i !== arg.bi && res.w[i] > 0.05 && res.w[i] < 0.95) { tj = i; tw = res.w[i]; break; }
    }
    if (tj < 0) return { noTarget: true };
    const before = new Float32Array(m.positions);
    d.gizmo.onStart({ mode: 'translate', axis: 'x' });
    d.compPivot.position.x += 0.25;
    d.compPivot.updateMatrixWorld(true);
    d.gizmo.onChange();
    const ds = m.positions[arg.bi * 3] - before[arg.bi * 3];
    const dt = m.positions[tj * 3] - before[tj * 3];
    d.gizmo.onEnd({ mode: 'translate', axis: 'x', changed: true });
    const undo = API.getState().undo;
    API.undo();
    const m2 = API.__debug().mesh;
    const restored = !!m2 &&
      Math.abs(m2.positions[arg.bi * 3] - before[arg.bi * 3]) < 1e-4 &&
      Math.abs(m2.positions[tj * 3] - before[tj * 3]) < 1e-4;
    return {
      tj: tj, tw: tw, ds: ds, dt: dt, expect: 0.25 * tw,
      ratio: ds ? dt / ds : 0, undo: undo, restored: restored
    };
  }, softCalc);
  check(!softDrag.noTarget && Math.abs(softDrag.ds - 0.25) < 1e-3 &&
    Math.abs(softDrag.dt - softDrag.expect) < 0.01,
    '周围顶点按软选择权重跟随（位移 = 选中点位移 × 权重）', JSON.stringify(softDrag));
  check(softDrag.undo >= 1 && softDrag.restored,
    '软选择变换记一条历史，撤销后整体还原', JSON.stringify({ undo: softDrag.undo, restored: softDrag.restored }));  }

  if (want('12.9')) { /* 12.9 换文档（新建 / 打开别的模型）：属于上一份网格的绘画状态必须一起失效。
   * 面 id 每份文档都从同一批号开始编，旧的魔棒锁岛在新网格里往往仍「找得到」，
   * 留着就会把笔裁到一张无关的岛上 —— 用户看到的就是「换模型后画不上」。 */
  const docSwitch = await page.evaluate(async () => {
    const API = window.modelDesk;
    const d0 = API.__debug();
    d0.paintState.userSlot = 2;
    d0.paintState.lockIsland = 12345;
    d0.paintState.mask = true;
    API.newDocument();
    await new Promise(r => requestAnimationFrame(r));
    const s = API.__debug().paintState;
    return {
      userSlot: s.userSlot, lockIsland: s.lockIsland,
      tex: !!s.tex, canvas: !!s.canvas, docBound: s.doc === API.__debug().doc,
      faces: API.getState().faces
    };
  });
  check(docSwitch.userSlot === -1 && docSwitch.lockIsland === -1 && !docSwitch.tex && !docSwitch.canvas,
    '换文档后旧材质槽 / 魔棒锁岛 / 绘画工作副本一并失效',
    JSON.stringify(docSwitch));  }

  if (want('14.1')) { /* 14.1 渲染视图：属性面板与视图工坊共用同一个参数内核（js/view-settings.js）。
   * 这里不比对「长得像不像」，而是比对两边的 FIELDS 是不是同一个对象、
   * 每一项的键序与默认值是否一致，再验证预览与导出真的跑通。 */
  const rvOpen = await page.evaluate(() => {
    const btn = document.querySelector('[data-md-editor-btn="model"]');
    if (btn) btn.click();
    const tg = document.getElementById('mdPropsToggle');
    if (tg && !window.modelDesk.getState().showProps) tg.click();
    /* 渲染视图是细节面板底部卡槽的一页，先切过去 */
    const page = document.querySelector('.md-pdock-b[data-md-page="render"]');
    if (page) page.click();
    const on = document.querySelector('.md-pdock-b.on[data-md-page]');
    return {
      props: window.modelDesk.getState().showProps,
      host: !!document.getElementById('mdRvHost'),
      page: on ? on.dataset.mdPage : ''
    };
  });
  check(rvOpen.props === true && rvOpen.host && rvOpen.page === 'render',
    '细节面板「渲染视图」页出现，卡槽切页生效', JSON.stringify(rvOpen));

  const rvReg = await page.evaluate(() => {
    const a = window.MV.FIELDS, b = window.ViewSettings.FIELDS;
    const diffs = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i], y = b[i];
      if (!x || !y) { diffs.push('length'); continue; }
      if (x.k !== y.k) diffs.push(x.k + '!=' + y.k);
      if (JSON.stringify(x.def) !== JSON.stringify(y.def)) diffs.push(x.k + ':def');
    }
    return {
      same: window.MV.FIELDS === window.ViewSettings.FIELDS,
      dr: !!window.MDViewRender,
      n: b.length, diffs: diffs
    };
  });
  check(rvReg.same && rvReg.dr && rvReg.n >= 30,
    '渲染视图与视图工坊共用同一份参数表（' + rvReg.n + ' 项）', '');
  check(rvReg.diffs.length === 0, '两处参数逐项一致（键序 / 默认值）', rvReg.diffs.join(','));

  /* 共享配置可能是用户在视图工坊里存过的那一份（8787 中转会补进 localStorage），
   * 先走面板自带的「恢复默认参数」，让后面的断言与本机存档无关。 */
  await page.evaluate(() => {
    const btn = document.querySelector('#mdRvHost [data-md-rv="reset"]');
    if (btn) btn.click();
  });
  await page.waitForFunction(() => {
    const im = document.querySelector('#mdRvHost .md-rv-prev img');
    const meta = document.querySelector('#mdRvHost .md-rv-meta');
    return !!(im && im.complete && im.naturalWidth > 0 &&
      meta && meta.textContent.indexOf('4 视图') >= 0);
  }, null, { timeout: 60000 });
  const rvPrev = await page.evaluate(() => {
    const im = document.querySelector('#mdRvHost .md-rv-prev img');
    const st = window.modelDesk.renderViewState();
    return {
      w: im.naturalWidth, h: im.naturalHeight,
      png: (im.getAttribute('src') || '').indexOf('data:image/png') === 0,
      views: st.views.slice(), cam: st.cam, mode: st.mode, wire: st.wire,
      gap: st.gap, margin: st.margin, lineWidth: st.lineWidth,
      ctrls: document.querySelectorAll('#mdRvHost [data-md-rv]').length
    };
  });
  check(rvPrev.png && rvPrev.w > 100 && rvPrev.h > 100,
    '自动预览出图（' + rvPrev.w + '×' + rvPrev.h + '）', '');
  check(rvPrev.views.join() === 'front,back,left,right' && rvPrev.cam === 'ortho' &&
    rvPrev.mode === 'solid' && rvPrev.wire === true &&
    rvPrev.gap === 0 && rvPrev.margin === 1.08 && rvPrev.lineWidth === 1.4,
    '默认参数与视图工坊逐项一致（四视图 / 正交 / 纯色 / 线框 / 间距 0 / 留白 1.08 / 线宽 1.4）',
    JSON.stringify(rvPrev));
  check(rvPrev.ctrls > 20, '渲染视图面板控件齐全（' + rvPrev.ctrls + ' 个可交互点）', '');

  /* 右键复制图片：预览图（以及 Tripo 结果图）右键直接复制成 PNG 进剪贴板，
   * 便于拿去当参考图。无头里没有 Electron 桥，替换 navigator.clipboard.write
   * 收走 ClipboardItem，断言事件被 preventDefault 且剪贴板里确实是一张 PNG。 */
  const rvCopy = await page.evaluate(async () => {
    const img = document.querySelector('#mdRvHost .md-rv-prev img');
    if (!img) return { err: '没有预览图' };
    const d0 = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let got = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: async (items) => { got = items; } }
    });
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    img.dispatchEvent(ev);
    for (let i = 0; i < 40 && !got; i++) await new Promise(r => setTimeout(r, 50));
    if (d0) Object.defineProperty(navigator, 'clipboard', d0);
    else delete navigator.clipboard;
    if (!got) return { err: '剪贴板写入未被调用', prevented: ev.defaultPrevented };
    const item = got[0];
    const blob = await item.getType('image/png');
    return {
      prevented: ev.defaultPrevented,
      types: item && item.types ? item.types.join(',') : '',
      size: blob ? blob.size : 0,
      type: blob ? blob.type : ''
    };
  });
  check(rvCopy.prevented && rvCopy.types === 'image/png' && rvCopy.size > 1000 && rvCopy.type === 'image/png',
    '渲染视图预览图右键即复制为 PNG（剪贴板）', JSON.stringify(rvCopy));

  /* 三步流程：① 渲染模型结构 ② AI 生成上色 ③ 纹理生成；
   * 参数折叠段（视图组 / 画布与相机 / 显示 / 图层 / 导出）默认全部收起，主流程一眼可见。 */
  const rvFlow = await page.evaluate(() => {
    const host = document.getElementById('mdRvHost');
    const names = Array.from(host.querySelectorAll('.md-tx-name')).map(n => n.textContent.trim());
    const secs = Array.from(host.querySelectorAll('details[data-md-rv-sec]'));
    const closed = secs.filter(d => d.dataset.mdRvSec !== 'gen')
      .map(d => d.dataset.mdRvSec + ':' + (d.open ? 'open' : 'closed'));
    const gen = host.querySelector('details[data-md-rv-sec="gen"]');
    const texStep = document.querySelector('#mdParams .md-tx-step[data-md-tx-step="3"]');
    const texName = texStep && texStep.querySelector('.md-tx-name');
    const texBtn = document.querySelector('#mdParams [data-md-act="tripo-tex-go"]');
    const dockLb = document.querySelector('.md-pdock-b[data-md-page="render"] .md-pdock-lb');
    return {
      names, closed, genOpen: !!(gen && gen.open),
      step3: texName ? texName.textContent.trim() : '',
      texInStep3: !!(texStep && texBtn && texStep.contains(texBtn)),
      dock: dockLb ? dockLb.textContent.trim() : ''
    };
  });
  check(rvFlow.names.join(',') === '渲染模型结构,AI 生成上色' && rvFlow.genOpen &&
    rvFlow.closed.length === 5 && rvFlow.closed.every(x => x.endsWith(':closed')) &&
    rvFlow.step3 === '纹理生成' && rvFlow.texInStep3 && rvFlow.dock === '纹理生成',
    '纹理生成页按①渲染模型结构 → ②AI 生成上色 → ③纹理生成排列，参数折叠段默认收起',
    JSON.stringify(rvFlow));

  /* 纹理生成参考图支持 Ctrl+V 粘贴：右键复制出来的图片可直接粘到「前 / 左侧 / 右侧 / 后」。
   * 无头里用 DataTransfer 造一张 1×1 PNG 的 paste 事件，验证槽位从 0/4 变 1/4。 */
  const rvPaste = await page.evaluate(async () => {
    const tex = () => document.querySelector('#mdParams .md-tx-step[data-md-tx-step="3"]');
    if (!tex()) return { err: '没有纹理生成区块' };
    const bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const f = new File([u8], 'image.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(f);
    const before = tex().querySelectorAll('.md-tx-slot.on').length;
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    document.body.dispatchEvent(ev);
    await new Promise(r => setTimeout(r, 150));
    const subs = Array.from(tex().querySelectorAll('.md-txc-s')).map(n => n.textContent);
    const onSlot = tex().querySelector('.md-tx-slot.on');
    return {
      before,
      rows: tex().querySelectorAll('.md-tx-slot.on').length,
      prevented: ev.defaultPrevented,
      refNote: subs.find(t => t.indexOf('1/4') >= 0) || '',
      label: (onSlot && onSlot.querySelector('.md-tx-slot-lb') || {}).textContent || '',
      hasThumb: !!(onSlot && onSlot.querySelector('img')),
      hasDel: !!(onSlot && onSlot.querySelector('[data-md-act="tripo-tex-ref-del"]'))
    };
  });
  check(rvPaste.prevented && rvPaste.rows === rvPaste.before + 1 &&
    /1\/4/.test(rvPaste.refNote) && rvPaste.label.indexOf('前') === 0 &&
    rvPaste.hasThumb && rvPaste.hasDel,
    '纹理生成参考图支持 Ctrl+V 粘贴（剪贴板图片 → 前 / 左侧 / 右侧 / 后，槽位显示缩略图）', JSON.stringify(rvPaste));

  /* 渲染视图 · Tripo 生图（着色效果）：图1 自动用当前渲染视图，可改提示词 / 补参考图，
   * 比例固定 1:1，生图模型 / 数量可选。这里只验 UI 与状态，不真调 Tripo（真调用要登录账号，见 _tripo-live）。 */
  const rvGen = await page.evaluate(() => {
    const host = document.getElementById('mdRvHost');
    const sec = host.querySelector('details[data-md-rv-sec="gen"]');
    const src = sec && sec.querySelector('.md-gen-src img');
    const ta = sec && sec.querySelector('textarea[data-md-gen="prompt"]');
    const file = sec && sec.querySelector('input[type="file"][data-md-gen="file"]');
    const run = sec && sec.querySelector('[data-md-gen="run"]');
    const conn = sec && sec.querySelector('.md-gen-conn');
    const login = conn && conn.querySelector('[data-md-gen="login"]');
    const fix = sec && sec.querySelector('.md-gen-fix');
    const modelSel = sec && sec.querySelector('select[data-md-gen="model"]');
    const countSel = sec && sec.querySelector('select[data-md-gen="count"]');
    const opts = el => el ? Array.from(el.options).map(o => o.value) : null;
    const before = window.MDViewRender.genState();
    if (ta) { ta.value = '改成青铜材质的着色效果'; ta.dispatchEvent(new Event('input', { bubbles: true })); }
    if (modelSel) { modelSel.value = 'nano'; modelSel.dispatchEvent(new Event('change', { bubbles: true })); }
    if (countSel) { countSel.value = '2'; countSel.dispatchEvent(new Event('change', { bubbles: true })); }
    const after = window.MDViewRender.genState();
    /* 还原默认值，避免影响后续用例 */
    if (modelSel) { modelSel.value = ''; modelSel.dispatchEvent(new Event('change', { bubbles: true })); }
    if (countSel) { countSel.value = '1'; countSel.dispatchEvent(new Event('change', { bubbles: true })); }
    return {
      open: !!(sec && sec.open), hasSrc: !!(src && (src.getAttribute('src') || '').indexOf('data:image/png') === 0),
      textarea: !!ta, file: !!file, accept: file ? file.getAttribute('accept') : '',
      run: !!run, disabled: !!(run && run.disabled),
      conn: !!conn, login: !!login, connText: conn ? conn.textContent : '',
      fix: (fix && fix.textContent) || '',
      modelOptions: opts(modelSel), countOptions: opts(countSel),
      before: { ratio: before.ratio, count: before.count, model: before.model, busy: before.busy, refs: before.refs },
      after: { model: after.model, count: after.count },
      restored: window.MDViewRender.genState(),
      prompt: after.prompt, refs: after.refs
    };
  });
  check(rvGen.open && rvGen.hasSrc && rvGen.textarea && rvGen.file && /image\/\*/.test(rvGen.accept) &&
    rvGen.run && !rvGen.disabled && rvGen.conn && rvGen.login && /国际站/.test(rvGen.connText) &&
    /1:1/.test(rvGen.fix) && !!rvGen.modelOptions && !!rvGen.countOptions,
    '渲染视图有 Tripo 生图区：图1 = 当前渲染图，可传参考图，比例 1:1（国际站）',
    JSON.stringify(rvGen));
  check(rvGen.modelOptions && rvGen.modelOptions.join(',') === ',nano,gpt' && rvGen.countOptions.join(',') === '1,2,3,4',
    '渲染视图生图：模型与数量可选', JSON.stringify({ model: rvGen.modelOptions, count: rvGen.countOptions }));
  check(rvGen.before.ratio === '1:1' && rvGen.before.count === 1 && rvGen.before.model === '' &&
    rvGen.before.busy === false && rvGen.before.refs === 0 &&
    rvGen.prompt === '改成青铜材质的着色效果' &&
    rvGen.after.model === 'nano' && rvGen.after.count === 2 && rvGen.restored.count === 1,
    'Tripo 生图默认 1:1 / 1 张 / 页面默认模型，切换模型与数量写进状态',
    JSON.stringify({ before: rvGen.before, after: rvGen.after, restored: rvGen.restored.count, prompt: rvGen.prompt }));

  /* ② AI 生成上色 的「＋ 参考图」槽位同样支持 Ctrl+V（和 ③ 分开，不能串）：
   * 先点 ② 区域的提示词框把粘贴目标指向它，再派发图片粘贴事件。 */
  const rvGenPaste = await page.evaluate(async () => {
    const gen = () => document.querySelector('#mdParams [data-md-tx-step="2"]');
    const tex = () => document.querySelector('#mdParams [data-md-tx-step="3"]');
    if (!gen()) return { err: '没有 AI 生成上色区块' };
    const ta = gen().querySelector('textarea[data-md-gen="prompt"]');
    if (ta) ta.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    const bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([u8], 'paste-gen.png', { type: 'image/png' }));
    const beforeGen = gen().querySelectorAll('.md-gen-ref').length;
    const beforeTex = tex().querySelectorAll('.md-tx-slot.on').length;
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    (ta || document.body).dispatchEvent(ev);
    await new Promise(r => setTimeout(r, 350));
    return {
      prevented: ev.defaultPrevented,
      beforeGen, gen: gen().querySelectorAll('.md-gen-ref').length,
      beforeTex, tex: tex().querySelectorAll('.md-tx-slot.on').length
    };
  });
  check(rvGenPaste.prevented && rvGenPaste.gen === rvGenPaste.beforeGen + 1 &&
    rvGenPaste.tex === rvGenPaste.beforeTex,
    '②「＋ 参考图」槽位支持 Ctrl+V 粘贴，且不会串到 ③ 的参考图里', JSON.stringify(rvGenPaste));

  const rvAdd = await page.evaluate(() => {
    const host = document.getElementById('mdRvHost');
    host.querySelector('[data-md-rv="view"][data-v="iso"]').click();
    return { views: window.modelDesk.renderViewState().views.slice() };
  });
  check(rvAdd.views.length === 5 && rvAdd.views.indexOf('iso') >= 0,
    '勾选视图即时生效（' + rvAdd.views.join('+') + '）', '');

  /* 配置共用：两边的存档 key 是同一个，且改动会广播到另一边（同一页面内即时生效） */
  const rvSyncToMv = await page.evaluate(() => ({
    mdKey: window.MDViewRender.settings() ? window.MDViewRender.settings().key : '',
    mvKey: window.MV.SET_KEY,
    views: window.MV.state.views.slice()
  }));
  check(rvSyncToMv.mdKey === 'hf_mv_set' && rvSyncToMv.mvKey === rvSyncToMv.mdKey &&
    rvSyncToMv.views.length === 5 && rvSyncToMv.views.indexOf('iso') >= 0,
    '建模 App 改配置 → 视图工坊同步（共用同一存档 key）', JSON.stringify(rvSyncToMv));

  await page.waitForTimeout(2600);
  const rvRe = await page.evaluate(() => {
    const im = document.querySelector('#mdRvHost .md-rv-prev img');
    const meta = document.querySelector('#mdRvHost .md-rv-meta');
    return { w: im && im.naturalWidth, h: im && im.naturalHeight, meta: (meta && meta.textContent) || '' };
  });
  check(rvRe.w > 100 && rvRe.h > 100, '改视图后自动重渲（' + rvRe.w + '×' + rvRe.h + '）', rvRe.meta);

  /* 反向：视图工坊改参数 → 建模 App 的 state 与控件跟着变 */
  const rvSyncFromMv = await page.evaluate(() => {
    window.MV.state.margin = 1.25;
    window.MV.publishSet();
    const host = document.getElementById('mdRvHost');
    const input = host && host.querySelector('input[data-md-rv="range"][data-k="margin"]');
    const out = {
      margin: window.modelDesk.renderViewState().margin,
      input: input ? Number(input.value) / Number(input.dataset.scale || 1) : -1
    };
    window.MV.state.margin = 1.08;
    window.MV.publishSet();
    return out;
  });
  check(Math.abs(rvSyncFromMv.margin - 1.25) < 1e-6 && Math.abs(rvSyncFromMv.input - 1.25) < 1e-6,
    '视图工坊改配置 → 建模 App 的 state 与控件同步', JSON.stringify(rvSyncFromMv));

  /* 属性面板只有 300px 宽：任何控件越出右边界都算布局缺陷（不靠截图判断） */
  const rvFit = await page.evaluate(() => {
    const host = document.getElementById('mdRvHost');
    const box = host.getBoundingClientRect();
    let over = 0, worst = '';
    Array.from(host.querySelectorAll('*')).forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > box.right + 1.5) {
        over++;
        if (!worst) worst = (el.className && String(el.className)) || el.tagName;
      }
    });
    return { over: over, worst: worst, sw: host.scrollWidth, cw: host.clientWidth, w: Math.round(box.width) };
  });
  check(rvFit.over === 0 && rvFit.sw <= rvFit.cw + 1,
    '渲染视图在 ' + rvFit.w + 'px 窄栏内不横向溢出', rvFit.over ? rvFit.worst : '');

  /* 导出是数据级断言：不读盘、不看截图 */
  const rvExp = await page.evaluate(async () => {
    const o = await window.modelDesk.renderViewExport('color');
    return o ? { w: o.width, h: o.height, cells: o.cells.length, png: (o.png || '').indexOf('data:image/png') === 0 } : null;
  });
  check(!!rvExp && rvExp.w === 2048 && rvExp.h === 2048 && rvExp.cells === 5 && rvExp.png,
    '导出彩色：2048 正方形 / 5 格 / PNG', JSON.stringify(rvExp));

  const rvDepth = await page.evaluate(async () => {
    /* 彩色导出后的自动预览可能还在跑：busy 期间 exportPass 直接返回 null，
     * 这是有界重试（最多 4 拍），不是掩盖真实失败。 */
    for (let i = 0; i < 4; i++) {
      const o = await window.MDViewRender.exportPass('depth', true);
      if (o) return { cells: o.cells.length, png: (o.png || '').indexOf('data:image/png') === 0, retry: i };
      await new Promise(r => setTimeout(r, 200));
    }
    return null;
  });
  check(!!rvDepth && rvDepth.cells === 5 && rvDepth.png, '导出深度通道（数据级）', JSON.stringify(rvDepth));

  /* 收尾：撤掉 iso，别把状态留给后面的截图 */
  await page.evaluate(() => {
    const host = document.getElementById('mdRvHost');
    const chip = host && host.querySelector('[data-md-rv="view"][data-v="iso"]');
    if (chip && chip.classList.contains('on')) chip.click();
  });
  await page.waitForTimeout(600);  }

  if (want('12.9#2')) { /* 12.9 吸管三约：纹理色 / 跨对象不切选择 / 平涂「显示=纹理=吸管」
   * 两个盒子左右分开，贴图纯红 / 纯绿：光照后的渲染色与纹理色不会碰巧相等，
   * 这样「取到的是纹理而不是渲染」才能被断言，而不是靠肉眼。 */
  await page.evaluate(async () => {
    const THREE = window.THREE, G = window.SeedGLB, S = window.SeedModel.Scene;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    function mk(hex) {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 32;
      const x = c.getContext('2d');
      x.fillStyle = hex; x.fillRect(0, 0, 32, 32);
      return c;
    }
    const red = mk('#ff0000'), green = mk('#00ff00');
    const scene = new THREE.Scene();
    [{ c: red, n: 'PickRed' }, { c: green, n: 'PickGreen' }].forEach(function (t, i) {
      const tex = new THREE.CanvasTexture(t.c);
      tex.flipY = false;
      const mat = new THREE.MeshStandardMaterial({ name: t.n, color: 0xffffff, map: tex });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), mat);
      mesh.name = 'pickpart' + i;
      mesh.position.x = i * 1.4;
      scene.add(mesh);
    });
    const buf = await new Promise((res, rej) =>
      new THREE.GLTFExporter().parse(scene, res, rej, { binary: true }));
    const id = 'asset-picker-2obj';
    const dataURL = G.toDataURL(buf);
    if (!window.openagiDesktop) window.openagiDesktop = {};
    const prevRead = window.openagiDesktop.assetRead;
    if (typeof window.openagiDesktop.assetPut !== 'function') {
      window.openagiDesktop.assetPut = async () => ({ ok: false, error: 'probe stub' });
    }
    window.openagiDesktop.assetRead = async x => (x === id ? { ok: true, dataURL } : (prevRead ? prevRead(x) : { ok: false }));
    await window.modelDesk.openAsset(id);
    if (prevRead) window.openagiDesktop.assetRead = prevRead;
    await sleep(500);
    /* openAsset 会做一段「框住模型」的相机动画；动画没停就投影取点，点击与
     * 断言读回会落在不同帧的坐标上（表现为偶发读到背景白）。等相机静止再取点。 */
    async function settleCamera(ms) {
      const t0 = performance.now();
      let prev = null;
      while (performance.now() - t0 < ms) {
        const c = window.modelDesk.__debug().camera;
        const p = c.position.toArray().concat(c.quaternion.toArray());
        if (prev && p.every((v, i) => Math.abs(v - prev[i]) < 1e-4)) return true;
        prev = p;
        await sleep(100);
      }
      return false;
    }
    await settleCamera(2500);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    return { ok: true };
  });

  const pickerX = await page.evaluate(async () => {
    const THREE = window.THREE, S = window.SeedModel.Scene;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    function mk(hex) {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 32;
      const x = c.getContext('2d');
      x.fillStyle = hex; x.fillRect(0, 0, 32, 32);
      return c;
    }
    const green = mk('#00ff00');

    /* 绘画模式 + 吸管 */
    const eb = document.querySelector('[data-md-editor-btn="paint"]');
    if (eb) eb.click();
    const pb = document.querySelector('[data-md-ptool="picker"]');
    if (pb) pb.click();
    await sleep(80);

    const d = window.modelDesk.__debug();
    const doc = d.doc, canvas = d.canvas;
    const ids = Object.keys(d.pivots || {});
    if (ids.length < 2) return { skip: 'nodes=' + ids.length };
    const selBefore = d.pivot && d.pivot.userData.mdNode;
    const otherId = ids.find(x => x !== selBefore);
    const opv = d.pivots[otherId];
    let solid = null;
    opv.traverse(o => { if (!solid && o.userData && o.userData.mdPart === 'solid') solid = o; });
    const node = S.nodeById(doc, otherId);
    const mesh = S.getMesh(doc, node);
    if (!solid || !mesh) return { skip: 'no solid' };

    /* 相机初始可能只框住激活对象；把镜头对准「另一个对象」的包围盒中心，
     * 保证取点与断言都落在那块可见面上（不依赖快捷键是否被桌面焦点拦掉）。 */
    const bbox = new THREE.Box3().setFromObject(solid);
    const focus = bbox.getCenter(new THREE.Vector3());
    const bsize = bbox.getSize(new THREE.Vector3());
    const cam = d.camera;
    const camDist = Math.max(1.5, bsize.length() * 1.5);
    cam.position.set(focus.x + 0.4, focus.y + 0.5, focus.z + camDist);
    cam.lookAt(focus);
    cam.updateMatrixWorld(true);
    if (d.controls) { d.controls.target.copy(focus); d.controls.update(); }
    d.renderer.render(d.scene, d.camera);
    await sleep(60);

    /* 取一个朝向相机的面中心：距离最近的那张面，避开共享边 */
    const camPos = d.camera.getWorldPosition(new THREE.Vector3());
    const off = mesh.faceOffsets, pos = mesh.positions, idx = mesh.faceIndices;
    let pickFace = 0, bestD = Infinity, pickW = null;
    for (let f = 0; f < mesh.faceIds.length; f++) {
      const s = off[f], e = off[f + 1];
      if (e - s < 3) continue;
      const cx0 = (pos[idx[s] * 3] + pos[idx[s + 1] * 3] + pos[idx[s + 2] * 3]) / 3;
      const cy0 = (pos[idx[s] * 3 + 1] + pos[idx[s + 1] * 3 + 1] + pos[idx[s + 2] * 3 + 1]) / 3;
      const cz0 = (pos[idx[s] * 3 + 2] + pos[idx[s + 1] * 3 + 2] + pos[idx[s + 2] * 3 + 2]) / 3;
      const w = opv.localToWorld(new THREE.Vector3(cx0, cy0, cz0));
      const dd = w.distanceTo(camPos);
      if (dd < bestD) { bestD = dd; pickFace = f; pickW = w; }
    }
    if (!pickW) return { skip: 'no face' };
    const slot = mesh.faceSlots[pickFace] | 0;
    /* 普通导入的图只在文档里，视口按「零图层 = 白模」不挂图；这里用真实的
     * applySlotTexture 给「另一个对象」的槽挂一张纯绿图 —— 既造出可取的纹理，
     * 又走产品同一条贴图路径（不走测试专用口）。 */
    const greenTex = new THREE.CanvasTexture(green);
    greenTex.needsUpdate = true;
    window.modelDesk.__debug().store.applySlotTexture(slot, greenTex);
    function rgbAt(img) {
      if (!img) return null;
      const c = document.createElement('canvas');
      c.width = 1; c.height = 1;
      const x = c.getContext('2d');
      x.drawImage(img, (img.width || img.naturalWidth) >> 1, (img.height || img.naturalHeight) >> 1,
        1, 1, 0, 0, 1, 1);
      const p = x.getImageData(0, 0, 1, 1).data;
      return [p[0], p[1], p[2]];
    }
    const expected = rgbAt(green);

    const q = pickW.clone().project(d.camera);
    const r = canvas.getBoundingClientRect();
    const cx = r.left + (q.x * 0.5 + 0.5) * r.width;
    const cy = r.top + (-q.y * 0.5 + 0.5) * r.height;
    const send = type => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
      button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: cx, clientY: cy
    }));
    const statusEl = () => (document.querySelector('.md-status') || {}).textContent || '';
    send('pointerdown'); send('pointerup');
    await sleep(160);
    const pickedHex = window.modelDesk.getState().brushColor;
    const selAfter = window.modelDesk.__debug().pivot.userData.mdNode;
    const status = statusEl();

    /* 平涂：unlit + 不压色调，屏幕像素必须等于纹理色 */
    const shadeSel = document.getElementById('mdShadeSel');
    if (shadeSel) {
      shadeSel.value = 'flat';
      shadeSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await sleep(220);
    const d2 = window.modelDesk.__debug();
    d2.renderer.render(d2.scene, d2.camera);
    const gl = d2.renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const q2 = pickW.clone().project(d2.camera);
    const sx = Math.round((q2.x * 0.5 + 0.5) * w), sy = Math.round((-q2.y * 0.5 + 0.5) * h);
    const si = ((h - 1 - sy) * w + sx) * 4;
    const flatRGB = [px[si], px[si + 1], px[si + 2]];
    const fmArr = Array.isArray(solid.material) ? solid.material : [solid.material];
    const fm = fmArr[slot];
    const dbg = {
      flags: { material: window.SeedViewFlags.get('material'), texture: window.SeedViewFlags.get('texture') },
      shading: window.modelDesk.getState().shading,
      type: fm && fm.type,
      hasMap: !!(fm && fm.map),
      mapReady: !!(fm && fm.map && fm.map.image && (fm.map.image.width || fm.map.image.naturalWidth)),
      color: fm && fm.color && fm.color.getHexString(),
      baseMap: !!(fm && fm.userData && fm.userData.mdBaseMap),
      proj: [sx, sy, w, h], rect: [r.width, r.height]
    };
    if (shadeSel) {
      shadeSel.value = 'shaded';
      shadeSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    /* 选取工具：点同一块面，应把当前对象切到指针下那个对象，且不写历史 */
    const selBtn = document.querySelector('[data-md-ptool="select"]');
    if (selBtn) selBtn.click();
    await sleep(80);
    const undoBeforeSelect = window.modelDesk.getState().undo;
    send('pointerdown'); send('pointerup');
    await sleep(220);
    const selectedAfter = window.modelDesk.__debug().pivot.userData.mdNode;
    const selectStatus = statusEl();
    const undoAfterSelect = window.modelDesk.getState().undo;
    const brushBtn = document.querySelector('[data-md-ptool="brush"]');
    if (brushBtn) brushBtn.click();
    await sleep(60);

    const pickedRGB = [1, 3, 5].map(k => parseInt(pickedHex.substr(k, 2), 16));
    return {
      otherId, slot, expected, flatRGB, pickedHex, pickedRGB, status,
      selBefore, selAfter, dbg,
      selectedAfter, selectStatus, undoBeforeSelect, undoAfterSelect
    };
  });
  const chDiff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  check(!pickerX.skip && pickerX.selBefore === pickerX.selAfter,
    '吸管：吸取别的对象不切换当前选中的对象',
    JSON.stringify({ skip: pickerX.skip, before: pickerX.selBefore, after: pickerX.selAfter }));
  check(!pickerX.skip && pickerX.expected && pickerX.pickedRGB && chDiff(pickerX.pickedRGB, pickerX.expected) <= 2 &&
    /纹理色/.test(pickerX.status || ''),
    '吸管：取的是纹理颜色（不是光照后的渲染色）',
    JSON.stringify({ tex: pickerX.expected, picked: pickerX.pickedHex, status: pickerX.status }));
  check(!pickerX.skip && pickerX.expected && pickerX.flatRGB && chDiff(pickerX.flatRGB, pickerX.expected) <= 4,
    '平涂着色：屏幕显示色 = 纹理色 = 吸管色',
    JSON.stringify({ screen: pickerX.flatRGB, tex: pickerX.expected, picked: pickerX.pickedHex, dbg: pickerX.dbg }));
  check(!pickerX.skip && pickerX.selectedAfter === pickerX.otherId && /选取/.test(pickerX.selectStatus || ''),
    '绘制选取工具：点模型切换当前选中对象',
    JSON.stringify({ want: pickerX.otherId, got: pickerX.selectedAfter, status: pickerX.selectStatus }));
  check(!pickerX.skip && pickerX.undoBeforeSelect === pickerX.undoAfterSelect,
    '绘制选取工具：只切选择集，不写历史 / 不改贴图',
    JSON.stringify({ undo: [pickerX.undoBeforeSelect, pickerX.undoAfterSelect] }));

  /* P0：UV 编辑器适配材质图层栈
   * 造两槽网格 + 每槽一张纯色层：切槽后底图 / 可选面 / 图层面板都跟着变；
   * 单层 solo 与「眼睛」只改预览，不改配置。结束时还原槽、面归属与配置。 */
  const uvStack = await page.evaluate(async () => {
    const desk = window.modelDesk, S = window.SeedModel.Scene, M = window.SeedModel.Mesh;
    const KEY = 'openagi_model_tex_v1';
    if (!desk.getState().uvOpen) desk.openUVEditor();
    const d = desk.__debug();
    const doc = d.doc, node = S.nodeOf(doc), mesh = d.mesh;
    const saved = {
      names: doc.materials.slotNames.slice(),
      ids: (doc.materials.slotIds || []).slice(),
      colors: (doc.materials.slotColors || []).slice(),
      maps: (doc.materials.slotMaps || []).slice(),
      faceSlots: mesh.faceSlots.slice(),
      tex: localStorage.getItem(KEY)
    };
    function colorUrl(color) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 16;
      const g = cv.getContext('2d');
      g.fillStyle = color; g.fillRect(0, 0, 16, 16);
      return cv.toDataURL('image/png');
    }
    function mapColor() {
      const img = d.uv.mapImg;
      if (!img) return null;
      const cv = document.createElement('canvas');
      cv.width = cv.height = 8;
      const g = cv.getContext('2d');
      g.drawImage(img, 0, 0, 8, 8);
      const p = g.getImageData(4, 4, 1, 1).data;
      return [p[0], p[1], p[2]];
    }
    function near(c, r, g, b) {
      return !!c && Math.abs(c[0] - r) < 45 && Math.abs(c[1] - g) < 45 && Math.abs(c[2] - b) < 45;
    }
    let adds = 0;
    /* 造第二个材质槽，并按「UV 岛」整岛划过去（按面切会把一个岛劈成两槽，
     * 后面的框选断言会误判成「别的槽也能选中」）。
     * 再把每个岛重排到网格里：这份文档的 UV 可能来自老资产（六面共用 0–1），
     * 岛互相重叠时根本点不到「只属于别的槽」的位置，点选断言就没法验证。
     * 重排只在本测试内生效，结束时会还原。 */
    const savedUvs = mesh.uvs.slice();
    const idx = S.addSlot(doc, { node, name: '槽B' });
    const islands = M.uvIslands(mesh).islands;
    const groups = islands.length >= 2 ? islands.map(is => is.faces.slice())
      : mesh.faceSlots.map((_, i) => [i]);
    if (islands.length >= 2) {
      for (let j = 0; j < islands.length; j++) {
        const s = j % 2 === 0 ? 0 : idx;
        for (let k = 0; k < islands[j].faces.length; k++) mesh.faceSlots[islands[j].faces[k]] = s;
      }
    } else {
      const half = Math.floor(mesh.faceSlots.length / 2);
      for (let i = 0; i < mesh.faceSlots.length; i++) mesh.faceSlots[i] = i < half ? 0 : idx;
    }
    const cols = Math.max(1, Math.ceil(Math.sqrt(groups.length)));
    const cell = 1 / cols, pad = 0.02;
    for (let j = 0; j < groups.length; j++) {
      let u0 = 9, u1 = -9, v0 = 9, v1 = -9;
      groups[j].forEach(f => {
        for (let k = mesh.faceOffsets[f]; k < mesh.faceOffsets[f + 1]; k++) {
          u0 = Math.min(u0, mesh.uvs[k * 2]); u1 = Math.max(u1, mesh.uvs[k * 2]);
          v0 = Math.min(v0, mesh.uvs[k * 2 + 1]); v1 = Math.max(v1, mesh.uvs[k * 2 + 1]);
        }
      });
      const sc = Math.min(1e9, (cell - pad * 2) / Math.max(1e-6, u1 - u0),
        (cell - pad * 2) / Math.max(1e-6, v1 - v0));
      const du = (j % cols) * cell + pad, dv = Math.floor(j / cols) * cell + pad;
      groups[j].forEach(f => {
        for (let k = mesh.faceOffsets[f]; k < mesh.faceOffsets[f + 1]; k++) {
          mesh.uvs[k * 2] = du + (mesh.uvs[k * 2] - u0) * sc;
          mesh.uvs[k * 2 + 1] = dv + (mesh.uvs[k * 2 + 1] - v0) * sc;
        }
      });
    }
    M.bump(mesh);
    const undoMark = desk.getState().undo;
    if (await d.mix.addLayer(0, colorUrl('#dd2222'), '红层')) adds++;
    if (await d.mix.addLayer(idx, colorUrl('#22bb44'), '绿层')) adds++;
    if (await d.mix.addLayer(idx, colorUrl('#2233dd'), '蓝层')) adds++;
    await d.mix.refreshSlot(0, true);
    await d.mix.refreshSlot(idx, true);
    desk.uvCommand('refresh');
    /* 打开时可能停在别的槽上：先切回槽 0，底图断言才对着红层 */
    const slotSel0 = document.getElementById('mdUvSlot');
    if (slotSel0 && Number(slotSel0.value) !== 0) {
      slotSel0.value = '0';
      slotSel0.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const red = mapColor();
    const slotSel = document.getElementById('mdUvSlot');
    const options = Array.from(slotSel.options).map(o => Number(o.value));
    const rowsAt0 = document.querySelectorAll('#mdUvLayers .md-uvk-lrow').length;

    /* 切到槽 B：底图换色、下拉与图层行跟着换 */
    slotSel.value = String(idx);
    slotSel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const blue = mapColor();
    const stAfter = desk.getState();
    const rowsB = Array.from(document.querySelectorAll('#mdUvLayers .md-uvk-lrow')).map(e => e.getAttribute('data-uvsolo'));

    /* 全选只命中当前槽 */
    desk.uvCommand('selNone');
    desk.uvCommand('selAll');
    const sel = desk.getState();
    let curFaces = 0;
    for (let i = 0; i < mesh.faceSlots.length; i++) if ((mesh.faceSlots[i] | 0) === idx) curFaces++;

    /* 点选其它槽的岛：不能选中。
     * 找一处「拾取结果确实落在别的槽面」的 UV 点再点 —— UV 岛若互相重叠，
     * 随便取质心可能点到当前槽的面，那样测的就不是这个规则了。 */
    desk.uvCommand('selNone');
    desk.uvCommand('modeShell');
    desk.uvCommand('fit');
    const UV = window.SeedUV;
    const cvEl = document.getElementById('mdUvCanvas');
    const rect = cvEl.getBoundingClientRect();
    const view = desk.getState().uvView;
    let hitOther = null;
    for (let i = 0; i < mesh.faceSlots.length && !hitOther; i++) {
      if ((mesh.faceSlots[i] | 0) === idx) continue;
      let du = 0, dv = 0, dn = 0;
      for (let k = mesh.faceOffsets[i]; k < mesh.faceOffsets[i + 1]; k++) {
        du += mesh.uvs[k * 2]; dv += mesh.uvs[k * 2 + 1]; dn++;
      }
      du /= dn; dv /= dn;
      const hit = UV && UV.pickFace ? UV.pickFace(mesh, du, dv) : null;
      if (hit && (hit.face | 0) === i) hitOther = { u: du, v: dv };
    }
    function pointer(type, x, y) {
      cvEl.dispatchEvent(new PointerEvent(type, {
        clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        bubbles: true, pointerId: 1, isPrimary: true
      }));
    }
    let marqueeSel = -1;
    if (hitOther) {
      const hx = rect.left + (rect.width / 2 + (hitOther.u - view.cu) * view.scale);
      const hy = rect.top + (rect.height / 2 - (hitOther.v - view.cv) * view.scale);
      pointer('pointerdown', hx, hy);
      pointer('pointerup', hx, hy);
      marqueeSel = desk.getState().uvSelFaces;
    }

    /* 单层 solo：点行只看这一层，再点回合成（每次点击后行会被重建，必须重新取） */
    const rowsNow = () => document.querySelectorAll('#mdUvLayers .md-uvk-lrow');
    const cfgBefore = localStorage.getItem(KEY);
    let soloColor = null, backColor = null, eyeColor = null, cfgSame = false;
    if (rowsNow().length >= 2) {
      rowsNow()[1].click();          /* 绿层（第 2 行） */
      soloColor = mapColor();
      rowsNow()[1].click();
      backColor = mapColor();
      const eye = rowsNow()[0].querySelector('[data-uvlid]');
      if (eye) { eye.click(); eyeColor = mapColor(); }
      const eye2 = rowsNow()[0].querySelector('[data-uvlid]');
      if (eye2) eye2.click();
    }
    cfgSame = localStorage.getItem(KEY) === cfgBefore;

    /* 还原：把本测试推入的历史（层 + 选择）全部撤回，再把两槽配置显式写回空，
     * 否则合成缓存里那张 16px 贴图会跟着材质进到后面的笔刷测试 */
    while (desk.getState().undo > undoMark) desk.undo();
    const key0 = (doc.materials.slotIds && doc.materials.slotIds[0]) || (doc.materials.slotNames && doc.materials.slotNames[0]) || 'slot0';
    const keyB = (doc.materials.slotIds && doc.materials.slotIds[idx]) || (doc.materials.slotNames && doc.materials.slotNames[idx]) || ('slot' + idx);
    let storeBefore = {};
    try { storeBefore = saved.tex ? JSON.parse(saved.tex) : {}; } catch (e) { storeBefore = {}; }
    d.mix.applyPatch({ key: key0, before: storeBefore[key0] ? JSON.stringify(storeBefore[key0]) : '', after: '' }, 'before');
    d.mix.applyPatch({ key: keyB, before: '', after: '' }, 'before');
    await d.mix.refreshSlot(0, true);
    await d.mix.refreshSlot(idx, true);
    S.removeSlot(doc, idx, { node });
    mesh.faceSlots = saved.faceSlots;
    if (mesh.uvs && mesh.uvs.length === savedUvs.length) {
      for (let i = 0; i < savedUvs.length; i++) mesh.uvs[i] = savedUvs[i];
    } else {
      mesh.uvs = savedUvs;
    }
    M.bump(mesh);
    /* 槽删了但材质数组 / 平涂材质副本不会自动收缩：把测试用的 16px 贴图摘掉，
     * 别让后面「取最后一张图」的笔刷断言读到它 */
    function dropTestMaps(list) {
      (list || []).forEach(function (mm) {
        if (!mm || !mm.map || !mm.map.image) return;
        if ((mm.map.image.width || 0) !== 16) return;
        mm.map = null;
        if (mm.userData) mm.userData.mdBaseMap = null;
        mm.needsUpdate = true;
      });
    }
    d.scene.traverse(function (o) {
      if (o.material) dropTestMaps(Array.isArray(o.material) ? o.material : [o.material]);
      if (o.userData && o.userData.mdFlatMats) dropTestMaps(o.userData.mdFlatMats);
    });
    if (saved.tex == null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, saved.tex);
    desk.reselect();
    const sel2 = document.getElementById('mdUvSlot');
    if (sel2) { sel2.value = '0'; sel2.dispatchEvent(new Event('change', { bubbles: true })); }
    desk.uvCommand('refresh');

    return {
      idx, options, rowsAt0, rowsB, red, blue, curFaces, totalFaces: mesh.faceSlots.length,
      uvSlot: stAfter.uvSlot, selFaces: sel.uvSelFaces, corners: sel.uvSelCorners,
      marqueeSel, soloColor, backColor, eyeColor, cfgSame
    };
  });
  check(uvStack.options.length === 2 && uvStack.options[1] === uvStack.idx && uvStack.rowsAt0 >= 2,
    'UV 槽下拉只列当前对象用到的槽（两槽网格 = 两个选项）', JSON.stringify(uvStack.options));
  check(uvStack.uvSlot === uvStack.idx && uvStack.rowsB.length >= 3,
    '切槽后当前槽 / 图层面板同步（槽 B = 2 张图片层 + 底座）', JSON.stringify(uvStack.rowsB));
  check(uvStack.red && uvStack.red[0] > 150 && uvStack.red[1] < 100 &&
    uvStack.blue && uvStack.blue[2] > 150 && uvStack.blue[1] < 100,
    'UV 底图按当前槽取图（槽 A 红 → 槽 B 蓝）', JSON.stringify({ red: uvStack.red, blue: uvStack.blue }));
  check(uvStack.selFaces === uvStack.curFaces && uvStack.curFaces < uvStack.totalFaces,
    '全选只命中当前槽的面（其它槽不进选择集）',
    JSON.stringify({ selFaces: uvStack.selFaces, curFaces: uvStack.curFaces, total: uvStack.totalFaces }));
  check(uvStack.marqueeSel === 0, '点选其它槽的岛不会选中（选择集只收当前槽的面）', String(uvStack.marqueeSel));
  check(uvStack.soloColor && uvStack.soloColor[1] > 140 && uvStack.soloColor[2] < 130 &&
    uvStack.backColor && uvStack.backColor[2] > 140 && uvStack.backColor[1] < 130,
    '图层面板点行 = 只看该层，再点回到合成',
    JSON.stringify({ solo: uvStack.soloColor, back: uvStack.backColor }));
  check(uvStack.eyeColor && uvStack.eyeColor[1] > 140 && uvStack.eyeColor[2] < 130 && uvStack.cfgSame,
    '眼睛只改预览显隐，不写图层配置', JSON.stringify({ eye: uvStack.eyeColor, cfgSame: uvStack.cfgSame }));
  /* 收尾：关掉 UV 编辑器，别让它浮在最后那张整窗截图上 */
  await page.evaluate(() => { window.modelDesk.closeUVEditor(); });  }

  if (want('12.9#3')) { /* 12.9 对象独占槽（纹理归属根治，见 docs/提案-纹理归属-对象槽隔离.md） */
  const slotOwner = await page.evaluate(() => {
    const S = window.SeedModel.Scene, M = window.SeedModel.Mesh;
    const desk = window.modelDesk;
    const d = desk.__debug();
    const doc = desk.getDocument();
    const nodes0 = S.nodesOf(doc).slice();
    /* 激活对象的 pivot 就是 d.pivot，用它同时验证分配与写入隔离 */
    const base = S.nodeOf(doc) || nodes0[0];
    /* 用一个「当前对象确实在用」的槽造撞车，否则 0 槽可能本来就是空的 */
    const baseSlot = (S.meshSlotsOf(doc, base)[0] != null) ? S.meshSlotsOf(doc, base)[0] : 0;
    function plane(slot) {
      const g = new THREE.PlaneGeometry(0.3, 0.3);
      const m = M.fromBufferGeometry(g, { slot: slot == null ? baseSlot : slot, weld: true, groups: false });
      g.dispose();
      return m;
    }
    function usedByOthers(id) {
      const out = {};
      (S.nodesOf(doc) || []).forEach(n => {
        if (n.id === id) return;
        S.meshSlotsOf(doc, n).forEach(s => { out[s] = 1; });
      });
      return out;
    }
    /* A. 新建带槽网格：isolate 后与所有已有对象不相交，faceSlots 全部落在新槽 */
    const meshA = plane();
    const nodeA = S.addMeshNode(doc, { name: 'probe-iso', mesh: meshA, isolate: true });
    const isoSlots = S.meshSlotsOf(doc, nodeA).slice();
    const othersA = usedByOthers(nodeA.id);
    const isoOverlap = isoSlots.filter(s => othersA[s]).length;
    const isoRemapped = meshA.faceSlots.every(s => isoSlots.indexOf(s) >= 0);

    /* B. 老路径（不 isolate）先撞槽，再用 disjointSlots 迁到独占；再跑一次幂等 */
    const meshB = plane();
    const nodeB = S.addMeshNode(doc, { name: 'probe-legacy', mesh: meshB });
    const legacySlots = S.meshSlotsOf(doc, nodeB).slice();
    const legacyOverlapBefore = legacySlots.filter(s => usedByOthers(nodeB.id)[s]).length;
    const movedB = S.disjointSlots(doc, nodeB, legacySlots);
    const afterSlots = S.meshSlotsOf(doc, nodeB).slice();
    const legacyOverlapAfter = afterSlots.filter(s => usedByOthers(nodeB.id)[s]).length;
    const remappedB = meshB.faceSlots.every(s => afterSlots.indexOf(s) >= 0);
    const again = S.disjointSlots(doc, nodeB, afterSlots);
    const idempotent = JSON.stringify(again.indices) === JSON.stringify(afterSlots);

    /* C. 迁移：两个 meshRef 共用一个槽 → 拆开；再跑不变 */
    function sharedDoc() {
      const one = S.createDoc({ name: 'probe-mig', mesh: plane(0) });
      S.addMeshNode(one, { name: 'B', mesh: plane(0) });
      return one;
    }
    const md = sharedDoc();
    const migMoved = S.splitSharedSlots(md);
    const migSlots = S.nodesOf(md).map(n => S.meshSlotsOf(md, n));
    const migOverlap = (function () {
      const seen = {};
      let bad = 0;
      migSlots.forEach(list => list.forEach(s => { if (seen[s]) bad++; seen[s] = 1; }));
      return bad;
    })();
    const slotsOnce = md.materials.slotNames.length;
    const migMoved2 = S.splitSharedSlots(md);
    const slotsTwice = md.materials.slotNames.length;

    /* D. 同一导入资产（slotGroup 相同）内部共享是有意的，不拆 */
    const gd = sharedDoc();
    S.nodesOf(gd).forEach(n => { n.slotGroup = 'asset-probe'; });
    const groupMoved = S.splitSharedSlots(gd);

    /* E. 写入隔离：owner 不是本对象时一张材质都不写 */
    const slot = baseSlot;
    function mapAtPivot(pv, idx) {
      let out = null, got = false;
      if (pv && pv.traverse) pv.traverse(o => {
        if (got || !o.userData || o.userData.mdPart !== 'solid' || !o.material) return;
        const arr = Array.isArray(o.material) ? o.material : [o.material];
        if (arr[idx]) { out = arr[idx].map || null; got = true; }
      });
      return out;
    }
    const tex = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
    tex.needsUpdate = true;
    const prevMap = mapAtPivot(d.pivot, slot);
    const blockedApplied = d.store.applySlotTexture(slot, tex, { owner: '__not_this_node__' });
    const ownedApplied = d.store.applySlotTexture(slot, tex, { owner: base.id });
    d.store.applySlotTexture(slot, prevMap, { owner: base.id });
    if (tex.dispose) tex.dispose();

    /* 清理：只摘节点，槽数组留给后续测试当空槽（不影响视口） */
    S.removeNode(doc, nodeA.id);
    S.removeNode(doc, nodeB.id);

    return {
      isoOverlap, isoRemapped, legacyOverlapBefore, legacyOverlapAfter, remappedB,
      movedB: movedB.indices.length, idempotent,
      migMoved, migMoved2, slotsOnce, slotsTwice, migOverlap, groupMoved,
      blockedApplied, ownedApplied
    };
  });
  check(slotOwner.isoOverlap === 0 && slotOwner.isoRemapped,
    '添加带槽网格默认独占：新对象与已有对象槽下标不相交', JSON.stringify(slotOwner));
  check(slotOwner.legacyOverlapBefore > 0 && slotOwner.legacyOverlapAfter === 0 && slotOwner.remappedB,
    '撞槽网格经 disjointSlots 迁到独占槽且 faceSlots 跟着重映射', JSON.stringify(slotOwner));
  check(slotOwner.idempotent && slotOwner.movedB > 0,
    'disjointSlots 再跑一次不新增槽（幂等）', JSON.stringify(slotOwner));
  check(slotOwner.migMoved > 0 && slotOwner.migMoved2 === 0 &&
    slotOwner.slotsOnce === slotOwner.slotsTwice && slotOwner.migOverlap === 0,
    '老文档迁移：共享槽拆成对象独占，槽数只增不减且幂等', JSON.stringify(slotOwner));
  check(slotOwner.groupMoved === 0,
    '同一资产 slotGroup 的内部材质共享不拆（GLB 多对象一套 UV）', JSON.stringify(slotOwner));
  check(slotOwner.blockedApplied === 0 && slotOwner.ownedApplied > 0,
    'applySlotTexture 按 owner 写入：别人的槽一张材质都不写', JSON.stringify(slotOwner));  }

  if (want('12.5')) { /* 12.5 保留骨架的导入（阶段 2）：用程序化生成的蒙皮 GLB 走完整导入链，
   * 验证「骨架 / 权重 / 组节点 / SkinnedMesh」都活着，且导出后仍带着它们。
   * 不依赖 Tripo，也不读任何外部资产。 */
  rig = await page.evaluate(async () => {
    const THREE = window.THREE, S = window.SeedModel.Scene, G = window.SeedGLB;

    /* 4 顶点两三角的蒙皮片：左半绑 root，右半绑 tip */
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0, 0, 0, 1, 0, 0, 1, 1, 0,
      0, 0, 0, 1, 1, 0, 0, 1, 0
    ]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
      0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1
    ]), 2));
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0
    ]), 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array([
      1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
      1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0
    ]), 4));
    geo.setIndex([0, 1, 2, 3, 4, 5]);

    const bone0 = new THREE.Bone(); bone0.name = 'root';
    const bone1 = new THREE.Bone(); bone1.name = 'tip';
    bone1.position.set(0, 1, 0);
    bone0.add(bone1);
    const skinMesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ color: 0x88aaee }));
    skinMesh.name = 'rigbody';
    const root = new THREE.Group(); root.name = 'rigmodel';
    root.add(bone0); root.add(skinMesh);
    root.updateMatrixWorld(true);
    skinMesh.bind(new THREE.Skeleton([bone0, bone1]));

    const glb = await new Promise(function (res, rej) {
      new THREE.GLTFExporter().parse(root, res, rej, { binary: true });
    });
    const url = await new Promise(function (res) {
      const r = new FileReader();
      r.onload = function () { res(r.result); };
      r.readAsDataURL(new Blob([glb], { type: 'model/gltf-binary' }));
    });

    window.openagiDesktop = {
      assetPut: async o => ({ ok: true, asset: { id: o.id, name: o.name } }),
      assetList: async () => ({ ok: true, assets: [
        { id: 'rig-asset-1', name: '绑定测试.glb', kind: 'model', ext: 'glb', size: glb.byteLength, updated: Date.now() }
      ] }),
      assetRead: async () => ({ ok: true, dataURL: url }),
      assetThumb: async () => ({ ok: false })
    };
    await window.modelDesk.openAsset('rig-asset-1');

    const doc = window.modelDesk.getDocument();
    const meshNodes = S.nodesOf(doc);
    const groups = doc.nodes.filter(function (n) { return n.type === 'group'; });
    const skinIds = Object.keys(doc.skins || {});
    const skelIds = Object.keys(doc.skeletons || {});
    const obj = meshNodes.length ? window.modelDesk.nodeObject(meshNodes[0].id) : null;

    /* 大纲点骨架根 = 选中整棵子树的网格（整体变换的入口） */
    const gid = groups[0] ? groups[0].id : '';
    const row = gid ? document.querySelector('[data-md-node="' + gid + '"]') : null;
    if (row) row.click();
    const after = window.modelDesk.getDocument();
    const selIds = (after.selection && after.selection.nodeIds) || [];
    const selMeshes = selIds.filter(function (id) {
      const n = S.nodeById(after, id);
      return n && n.type !== 'group';
    });

    /* 导出往返：exportBytes 出的是纯 GLB，文档要像存盘那样注入 seedModel 再读回 */
    const bytes = await window.modelDesk.exportBytes();
    const withExtras = G.injectSeedModel(bytes, S.toSeedModel(doc));
    const back = S.validate(G.readSeedModel(G.fromDataURL(G.toDataURL(withExtras))));

    return {
      ok: !!doc,
      groups: groups.length,
      meshNodes: meshNodes.length,
      skinIds: skinIds.length,
      skelIds: skelIds.length,
      joints: skelIds.length ? doc.skeletons[skelIds[0]].joints.length : 0,
      isSkinned: !!(obj && obj.isSkinnedMesh),
      bones: obj && obj.skeleton ? obj.skeleton.bones.length : 0,
      hasSkinAttr: !!(obj && obj.geometry.getAttribute && obj.geometry.getAttribute('skinIndex')),
      groupRow: !!row,
      groupSelMeshes: selMeshes.length,
      rtOk: back.ok,
      rtSkins: back.doc ? Object.keys(back.doc.skins || {}).length : -1,
      rtSkeletons: back.doc ? Object.keys(back.doc.skeletons || {}).length : -1
    };
  });
  check(rig.ok && rig.groups >= 1 && rig.meshNodes >= 1 && rig.skinIds >= 1 && rig.skelIds >= 1 && rig.joints >= 2,
    '带骨骼的 GLB 导入后保留骨架 / 蒙皮 / 组节点', JSON.stringify(rig));
  check(rig.isSkinned && rig.bones >= 2 && rig.hasSkinAttr,
    '视口装配成真正的 SkinnedMesh（骨骼在场景图里、几何带权重）', JSON.stringify(rig));
  check(rig.groupRow && rig.groupSelMeshes >= 1,
    '大纲点骨架根会选中整棵子树的网格（可整体变换）', JSON.stringify(rig));
  check(rig.rtOk && rig.rtSkins === rig.skinIds && rig.rtSkeletons === rig.skelIds,
    '导出往返后骨架与蒙皮仍在（存盘不丢绑定）', JSON.stringify(rig));  }

  if (want('12.6')) { /* 12.6 骨架 / 权重编辑器（P0 / P2 / P3）：属性页要真能点到、改到文档、画到视口。
   * 上一步已经把带骨架的模型打开；这里选中它的网格节点，走真实点击。 */
  rigUi = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const S = window.SeedModel.Scene;
    const Rig = window.SeedRigEdit;
    const SS = window.SeedSkinStack;
    const API = window.modelDesk;
    const dock = id => document.querySelector('.md-pdock-b[data-md-page="' + id + '"]');
    const partCount = part => {
      let n = 0;
      API.__debug().scene.traverse(o => { if (o.userData && o.userData.mdPart === part) n++; });
      return n;
    };

    let doc = API.getDocument();
    const meshNode = (doc.nodes || []).find(n => n.type !== 'group' && n.meshRef && doc.skins && doc.skins[n.meshRef]);
    if (!meshNode) return { err: '没有蒙皮网格节点' };
    const ref = meshNode.meshRef;

    /* 选中网格本身（骨架 / 权重页按「当前对象自己是否蒙皮」显隐） */
    const row = document.querySelector('#mdOutlineList [data-md-node="' + meshNode.id + '"]') ||
      document.querySelector('[data-md-node="' + meshNode.id + '"]');
    if (row) row.click();
    await sleep(80);

    const out = {
      rigBtn: !!dock('rig') && !dock('rig').hidden,
      weightBtn: !!dock('weight') && !dock('weight').hidden,
      /* 默认「显示骨骼」：导入 / 打开带骨架的模型后，不切骨架页也应看到骨头 */
      bonesAuto: partCount('rigov') > 0
    };

    /* ---- 骨架页：关节树、加骨 / 删骨、变换输入、视口骨架线 ---- */
    if (dock('rig')) dock('rig').click();
    await sleep(120);
    doc = API.getDocument();
    const skelId = doc.skins[ref].skeleton;
    const j0 = doc.skeletons[skelId].joints.length;
    out.rigRows0 = document.querySelectorAll('.md-rig-j').length;
    out.rigOverlay = partCount('rigov');
    /* 骨骼显示形态：每个关节一颗球、每根有父级的骨一段锥（锥数 = 有父级关节数），
     * 当前关节再压一颗蓝球。直接读 3D 实例数，比数 DOM 更接近「眼里看到什么」。 */
    out.bones3d = (function () {
      let g = null;
      API.__debug().scene.traverse(function (o) {
        if (!g && o.userData && o.userData.mdPart === 'rigov') g = o;
      });
      if (!g) return null;
      /* 极简线框：关节是三个正交圆环（LineSegments），骨是开口四棱锥。
       * 两遍扫描：先认出三个部件，再算「锥底到父关节 / 锥尖到子关节」的距离 ——
       * 后者是「父子骨到底接上没有」的唯一硬指标，只数数量看不出断没断。 */
      let conesG = null, ringsG = null, hiG = null;
      let meshParts = 0, lineParts = 0;
      g.children.forEach(function (c) {
        if (c.isMesh || c.isInstancedMesh) meshParts++; else lineParts++;
        const t = c.geometry && c.geometry.type;
        if (c.isInstancedMesh && t === 'ConeGeometry') conesG = c;
        else if (c.isLine && c.userData && c.userData.mdBonePart === 'joints') ringsG = c;
        else if (c.isLine && c.userData && c.userData.mdBonePart === 'active') hiG = c;
      });

      const js = API.getDocument().skeletons[skelId].joints;
      const pts = Rig.worldPositions(API.getDocument().skeletons[skelId]);
      const ringSeg = ringsG ? (ringsG.userData.mdBoneRingSeg || 0) : 0;
      const ringCount = ringsG ? (ringsG.userData.mdBoneRingCount || 0) : 0;
      const rBall = ringsG ? (ringsG.userData.mdBoneRadius || 0) : 0;
      const ballVerts = ringsG ? ringsG.geometry.attributes.position.count : 0;
      const hiVerts = hiG ? hiG.geometry.attributes.position.count : 0;
      /* 顶点数 / (每环段数 × 环数 × 2 端点) = 关节数；不靠 InstancedMesh.count 反推 */
      const balls = ringSeg ? Math.round(ballVerts / (ringSeg * ringCount * 2)) : 0;
      const hi = hiG ? 1 : 0;
      const cones = conesG ? conesG.count : 0;

      let coneRadial = 0, coneOpen = 0, coneWire = false;
      if (conesG) {
        const pr = conesG.geometry.parameters || {};
        coneRadial = pr.radialSegments || 0;
        coneOpen = pr.openEnded === true ? 1 : 0;
        coneWire = !!(conesG.material && conesG.material.wireframe === true);
      }

      const isRootIdx = function (i) { return js[i] && (js[i].parent == null || js[i].parent < 0); };
      const bones = [];
      js.forEach(function (jt, i) {
        if (jt.parent == null || jt.parent < 0) return;
        const d = new THREE.Vector3(pts[i][0] - pts[jt.parent][0], pts[i][1] - pts[jt.parent][1], pts[i][2] - pts[jt.parent][2]);
        if (d.length() > 1e-9) bones.push({ from: jt.parent, to: i });
      });

      let dirOk = 0, dirBad = 0, gapFromMax = 0, gapToMax = 0;
      if (conesG) {
        const mid = new THREE.Matrix4(), apex = new THREE.Vector3(), base = new THREE.Vector3();
        for (let k = 0; k < conesG.count; k++) {
          conesG.getMatrixAt(k, mid);
          const b = bones[k];
          if (!b) continue;
          apex.set(0, 0.5, 0).applyMatrix4(mid);
          base.set(0, -0.5, 0).applyMatrix4(mid);
          const pFrom = new THREE.Vector3(pts[b.from][0], pts[b.from][1], pts[b.from][2]);
          const pTo = new THREE.Vector3(pts[b.to][0], pts[b.to][1], pts[b.to][2]);
          /* 接缝：锥底到父关节球心、锥尖到子关节球心，都必须短于该球半径。
           * 根关节的球是 1.3 倍，先除掉再比，统一按「基础半径」看。 */
          gapFromMax = Math.max(gapFromMax, base.distanceTo(pFrom) / (isRootIdx(b.from) ? 1.3 : 1));
          gapToMax = Math.max(gapToMax, apex.distanceTo(pTo) / (isRootIdx(b.to) ? 1.3 : 1));
          /* 方向：锥尖必须比锥底更靠近子关节，否则「谁指着谁」是反的 */
          if (apex.distanceTo(pTo) < base.distanceTo(pTo)) dirOk++; else dirBad++;
        }
      }
      return {
        cones: cones, balls: balls, hi: hi, dirOk: dirOk, dirBad: dirBad,
        coneRadial: coneRadial, coneOpen: coneOpen, coneWire: coneWire,
        ballVerts: ballVerts, ringSeg: ringSeg, ringCount: ringCount, hiVerts: hiVerts,
        meshParts: meshParts, lineParts: lineParts, parts: g.children.length,
        rBall: rBall, gapFromMax: gapFromMax, gapToMax: gapToMax,
        joints: js.length,
        parented: js.filter(function (j) { return j.parent != null && j.parent >= 0; }).length
      };
    })();
    out.rigTrsInputs = document.querySelectorAll('[data-md-rigtrs]').length;
    out.rigParent = !!document.querySelector('[data-md-rigparent]');

    const addBtn = document.querySelector('[data-md-rig="add"]');
    if (addBtn) addBtn.click();
    await sleep(140);
    doc = API.getDocument();
    out.added = doc.skeletons[skelId].joints.length - j0;
    out.rigRows1 = document.querySelectorAll('.md-rig-j').length;
    out.jointSelected = document.querySelectorAll('.md-rig-j.on').length;

    const delBtn = document.querySelector('[data-md-rig="del"]');
    if (delBtn) delBtn.click();
    await sleep(140);
    doc = API.getDocument();
    out.restored = doc.skeletons[skelId].joints.length === j0;

    /* 关节变换：setJointTransform 会重算 inverseBind（UI 数字框最终调的就是它） */
    out.trs = false;
    try {
      const before = JSON.stringify(doc.skeletons[skelId].joints[1].transform || null);
      out.trs = Rig.setJointTransform(doc, skelId, 1, { position: [0, 1.25, 0] });
      out.trsChanged = JSON.stringify(doc.skeletons[skelId].joints[1].transform || null) !== before;
      Rig.setJointTransform(doc, skelId, 1, { position: [0, 1, 0] });
    } catch (e) { out.trsErr = String(e && e.message); }

    /* ---- 权重页：骨列表、热力图、画笔、附加骨层、烘焙 ---- */
    if (dock('weight')) dock('weight').click();
    await sleep(150);
    doc = API.getDocument();
    out.weightBones = document.querySelectorAll('.md-wbone').length;
    out.wheat = partCount('wheat');
    out.paintBtn = !!document.querySelector('[data-md-wpaint]');
    out.layerAddBtns = document.querySelectorAll('[data-md-wadd]').length;

    const bones = document.querySelectorAll('.md-wbone');
    if (bones.length > 1) bones[1].click();
    await sleep(120);
    out.wboneOn = document.querySelectorAll('.md-wbone.on').length;
    out.wheatAfter = partCount('wheat');

    /* 画笔数据层：UI 的落笔最终调 applyWeightStroke（命中点带 falloff）。
     * 取最后一个顶点、涂**另一根骨**（它原本 100% 绑 tip），才有可观测变化。 */
    const live = S.getMesh(doc, { meshRef: ref, type: 'mesh' });
    const nV = live ? Math.floor((live.positions || []).length / 3) : 0;
    const vid = Math.max(0, nV - 1);
    const bakeBefore = doc.skins[ref].skinWeight;
    const rows0 = Rig.weightRows(doc, ref);
    let sum0 = 0;
    if (rows0) for (let k = 0; k < 4; k++) sum0 += rows0.weight[vid * 4 + k];
    out.paint = Rig.applyWeightStroke(doc, ref, [{ vertex: vid, falloff: 1 }], 0, 0.5, 'add');
    const rows1 = Rig.weightRows(doc, ref);
    let joint0W = 0;
    if (rows1) for (let k = 0; k < 4; k++) if (rows1.index[vid * 4 + k] === 0) joint0W += rows1.weight[vid * 4 + k];
    out.paintSum0 = Math.abs(sum0 - 1) < 1e-3;
    out.paintGain = joint0W > 0.01;

    /* 骨半径放大到 2：默认 0.25 只覆盖骨头附近，改第一根骨时其余顶点不变（测试会误判） */
    const boneInput = document.querySelector('[data-md-wbone]');
    if (boneInput) {
      boneInput.value = '2';
      boneInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const addBoneBtn = Array.from(document.querySelectorAll('[data-md-wadd]')).find(b => b.dataset.mdWadd === 'addBones');
    const sigOf = res => {
      if (!res) return '';
      let s = '';
      for (let k = 0; k < res.weight.length; k++) s += res.weight[k].toFixed(3) + ',';
      return s;
    };
    const evalBefore = sigOf(SS.evaluate(doc, ref));
    if (addBoneBtn) addBoneBtn.click();
    await sleep(160);
    doc = API.getDocument();
    const stack = doc.skinStacks && doc.skinStacks[ref];
    out.layers = stack ? stack.layers.map(l => l.kind).join(',') : '';
    out.layerRows = document.querySelectorAll('.md-wl-row').length;
    out.evalChanged = sigOf(SS.evaluate(doc, ref)) !== evalBefore;

    /* 生成并混合：用克隆网格当「人体」源，验证 transfer + addBones + mask 一次生成 */
    let fakeOk = false;
    try {
      doc.meshes['fake-body'] = JSON.parse(JSON.stringify(doc.meshes[ref]));
      doc.skins['fake-body'] = JSON.parse(JSON.stringify(doc.skins[ref]));
      doc.skins['fake-body'].meshRef = 'fake-body';
      /* 重渲染权重页，让「人体」下拉出现刚加进去的源 */
      if (dock('object')) dock('object').click();
      await sleep(60);
      if (dock('weight')) dock('weight').click();
      await sleep(120);
      const sel = document.querySelector('[data-md-wsource]');
      fakeOk = !!(sel && Array.from(sel.options).some(o => o.value === 'fake-body'));
      if (fakeOk) {
        const resetBtn = document.querySelector('[data-md-wreset]');
        if (resetBtn) { resetBtn.click(); await sleep(120); }
        const mixBtn = document.querySelector('[data-md-wattach]');
        if (mixBtn) mixBtn.click();
        await sleep(220);
      }
    } catch (e) { out.fakeErr = String(e && e.message); }
    doc = API.getDocument();
    const stack2 = doc.skinStacks && doc.skinStacks[ref];
    const kinds = stack2 ? stack2.layers.map(l => l.kind) : [];
    out.mixLayers = kinds.join(',');
    out.mixOk = fakeOk && kinds.indexOf('transfer') >= 0 && kinds.indexOf('addBones') >= 0;

    /* 烘焙：按钮点完，文档里的蒙皮权重应等于当前权重层的求值结果 */
    const bakeBtn = document.querySelector('[data-md-wbake]');
    if (bakeBtn) { bakeBtn.click(); await sleep(220); }
    doc = API.getDocument();
    out.bakedChanged = doc.skins[ref].skinWeight !== bakeBefore;
    const evalRes = SS.evaluate(doc, ref);
    const packedW = S.unpackSkinWeight(doc.skins[ref].skinWeight) || [];
    let match = 0, cmp = 0;
    if (evalRes) {
      for (let k = 0; k < Math.min(16, packedW.length); k++) {
        cmp++;
        if (Math.abs(packedW[k] - evalRes.weight[k]) < 1e-3) match++;
      }
    }
    out.bakedMatches = cmp > 0 && match === cmp;

    /* 清理：移除伪造源、丢掉权重层、回到对象页；再用「显示 → 隐藏骨骼」验证开关 */
    try {
      delete doc.meshes['fake-body'];
      delete doc.skins['fake-body'];
      if (doc.skinStacks) delete doc.skinStacks[ref];
      if (dock('object')) dock('object').click();
      await sleep(120);
    } catch (e) {}
    out.bonesStayOnObject = partCount('rigov') > 0;
    try {
      const showBtn = Array.from(document.querySelectorAll('.md-mitem')).find(b => /显示/.test(b.textContent || ''));
      if (showBtn) {
        showBtn.click();
        await sleep(60);
        const boneItem = Array.from(document.querySelectorAll('.md-mi')).find(b => /骨骼/.test(b.textContent || ''));
        if (boneItem) boneItem.click();
        await sleep(140);
      }
    } catch (e) {}
    out.overlayCleared = partCount('rigov') === 0 && partCount('wheat') === 0;
    return out;
  });
  check(!rigUi.err && rigUi.rigBtn && rigUi.weightBtn,
    '选中蒙皮网格后属性卡槽出现「骨架 / 权重」两页', JSON.stringify(rigUi));
  check(!rigUi.err && rigUi.bonesAuto,
    '导入带骨架的模型后默认显示骨骼（不切骨架页也能看到）', JSON.stringify({
      bones: rigUi.bonesAuto, overlay: rigUi.rigOverlay
    }));
  check(rigUi.rigRows0 >= 2 && rigUi.rigOverlay >= 1 && rigUi.rigTrsInputs === 9 && rigUi.rigParent,
    '骨架页渲染关节树、九宫格变换输入与视口骨架线', JSON.stringify({
      rows: rigUi.rigRows0, overlay: rigUi.rigOverlay, trs: rigUi.rigTrsInputs, parent: rigUi.rigParent
    }));
  const b3 = rigUi.bones3d || {};
  check(b3.balls === b3.joints && b3.cones === b3.parented && b3.hi === 1 &&
    b3.dirOk === b3.cones && b3.dirBad === 0,
    '骨骼形态：每关节三个圆环、父子之间一段四棱锥（锥尖指子关节）、当前关节蓝色三环',
    JSON.stringify(b3));
  /* 父子骨必须严格接上：锥底离父关节球心、锥尖离子关节球心，都要短于球半径。
   * 这是「断没断」的硬指标 —— 上一版按 0.86 × 骨长居中放，球半径小时锥尖会停在球外，
   * 屏幕上就是一段明显的缝。 */
  check(b3.rBall > 0 &&
    b3.gapFromMax > 0 && b3.gapFromMax < b3.rBall && b3.gapToMax < b3.rBall,
    '父子骨严格接上：锥底在父关节球内、锥尖在子关节球内，接缝不留空隙',
    JSON.stringify({
      rBall: +(b3.rBall || 0).toFixed(4),
      gapFrom: +(b3.gapFromMax || 0).toFixed(4),
      gapTo: +(b3.gapToMax || 0).toFixed(4),
      ok: b3.gapFromMax > 0 && b3.gapFromMax < b3.rBall && b3.gapToMax < b3.rBall
    }));
  /* 三环：每关节 3 环 × 32 段 × 2 端点 = 192 个顶点；高亮的那个关节同理。
   * 补第三环是为了消掉「两个环同时侧对镜头 → 关节退化成一条线」的视角。 */
  check(b3.ringCount === 3 && b3.ringSeg === 32 && b3.ballVerts === b3.joints * 192 &&
    b3.hiVerts === 192 && b3.coneRadial === 4 && b3.coneOpen === 1 &&
    b3.coneWire === true && b3.meshParts === 1 && b3.lineParts === 2,
    '骨骼是极简线框：关节三个正交环（3 环 × 32 段）、骨是开口四棱锥，只有锥一个 mesh',
    JSON.stringify({
      ringCount: b3.ringCount, ringSeg: b3.ringSeg, ballVerts: b3.ballVerts,
      expectVerts: b3.joints * 192, hiVerts: b3.hiVerts, coneRadial: b3.coneRadial,
      coneOpen: b3.coneOpen, coneWire: b3.coneWire,
      meshParts: b3.meshParts, lineParts: b3.lineParts
    }));
  check(rigUi.added === 1 && rigUi.rigRows1 === rigUi.rigRows0 + 1 && rigUi.jointSelected === 1 && rigUi.restored,
    '「＋ 子骨」追加关节并自动选中；「删除骨」恢复原数量', JSON.stringify({
      added: rigUi.added, rows: rigUi.rigRows1, sel: rigUi.jointSelected, restored: rigUi.restored
    }));  }

  if (want('12.6b')) { /* 12.6b 骨骼外观页（显示 → 骨骼外观…）：显隐 / 颜色 / 大小 / 不透明度
   * 全都收在一个独立浮层里，改任何一项视口立刻重画。这里走真实点击与滑杆事件，
   * 不看代码里的默认值，只认「屏幕上那个东西变了没有」。 */
  const boneCfg = await page.evaluate(async () => {
    const API = window.modelDesk;
    const THREE = window.THREE;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const ovOf = () => {
      let g = null;
      API.__debug().scene.traverse(o => { if (!g && o.userData && o.userData.mdPart === 'rigov') g = o; });
      return g;
    };
    const parts = () => {
      const g = ovOf();
      if (!g) return [];
      return g.children.map(c => ({
        wire: !!(c.material && c.material.wireframe),
        color: c.material && c.material.color ? c.material.color.getHexString() : '',
        op: (c.material && c.material.opacity != null) ? +c.material.opacity.toFixed(2) : null
      }));
    };
    const ballR = () => {
      const g = ovOf();
      if (!g) return 0;
      /* 环的顶点是绝对坐标，从几何反推不出「这一版用的半径」，
       * 所以渲染层把基础半径写进 userData，探针直接读。 */
      const b = g.children.find(c => c.userData && c.userData.mdBonePart === 'joints');
      if (!b) return 0;
      return b.userData.mdBoneRadius || 0;
    };
    const q = sel => document.querySelector(sel);
    const txt = sel => (q(sel) || {}).textContent || '';
    const out = {};

    /* ---- 入口：菜单里只剩开关 + 一个入口，13 条色板项已经收进页面 ---- */
    const menuBtn = document.querySelector('[data-md-menu="显示"]');
    menuBtn.click();
    const drop = [].slice.call(document.querySelectorAll('.md-drop'))
      .filter(d => !d.hidden && !d.classList.contains('md-pop'))[0];
    out.menu = drop ? [].slice.call(drop.querySelectorAll('.md-mi'))
      .map(b => b.textContent.trim().replace('✓', '')) : [];
    /* 「显示 / 隐藏骨骼」以「显示」开头，按「含骨骼」数，别按前缀 */
    out.boneItemsLeft = out.menu.filter(x => x.indexOf('骨骼') >= 0).length;
    const entry = drop && [].slice.call(drop.querySelectorAll('.md-mi'))
      .filter(b => b.dataset.mdcmd === 'boneAppearance')[0];
    out.hasEntry = !!entry;
    if (entry) entry.click();
    await sleep(260);

    out.opened = !!q('.md-overlay.on.bone .md-bone');
    out.head = txt('.md-overlay.on.bone .md-ov-head b');
    out.swatches = [].slice.call(document.querySelectorAll('.md-bone-sw')).map(b => ({
      t: b.textContent.trim(), on: b.classList.contains('on'), c: b.dataset.mdBoneC || ''
    }));
    out.sliderKeys = [].slice.call(document.querySelectorAll('.md-bone input[type=range]'))
      .map(i => i.dataset.mdBone);
    out.hasToggle = !!q('[data-md-bone="toggle"]');
    out.hasPrev = !!q('.md-bone-prev');
    out.hasReset = !!q('[data-md-act="bone-reset"]');
    const box = q('.md-overlay.on.bone .md-ov');
    out.noOverflowX = box ? box.scrollWidth - box.clientWidth === 0 : false;

    /* 上一段收尾把骨骼关掉了：先按页面上的开关打开，顺便验证这个开关有效 */
    out.toggleBefore = txt('[data-md-bone="toggle"]').trim();
    out.overlayBefore = !!ovOf();
    q('[data-md-bone="toggle"]').click();
    await sleep(170);
    out.overlayAfterOn = !!ovOf();
    out.toggleAfter = txt('[data-md-bone="toggle"]').trim();

    /* ---- 默认值：黑 / 标准 / 80% ---- */
    out.defaults = API.boneStyle ? API.boneStyle() : null;
    out.defaultParts = parts();
    out.defaultLabels = {
      hex: txt('[data-md-bone-v="hex"]').trim(),
      scale: txt('[data-md-bone-v="scale"]').trim(),
      opacity: txt('[data-md-bone-v="opacity"]').trim()
    };

    /* ---- 换色：黑 → 白（点色板，不是调 API） ---- */
    const white = q('.md-bone-sw[data-md-bone-c="#ffffff"]');
    if (white) white.click();
    await sleep(160);
    out.afterWhite = parts();
    out.hexLabel = txt('[data-md-bone-v="hex"]').trim();
    out.whiteOn = !!(q('.md-bone-sw[data-md-bone-c="#ffffff"]') || {}).classList &&
      q('.md-bone-sw[data-md-bone-c="#ffffff"]').classList.contains('on');

    /* ---- 大小：拖滑杆到 1.6 ---- */
    out.rBefore = ballR();
    const sScale = q('.md-bone input[data-md-bone="scale"]');
    sScale.value = '1.6';
    sScale.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(160);
    out.rAfter = ballR();
    out.scaleLabel = txt('[data-md-bone-v="scale"]').trim();

    /* ---- 不透明度：拖到 40% ---- */
    const sOp = q('.md-bone input[data-md-bone="opacity"]');
    sOp.value = '40';
    sOp.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(160);
    out.afterOp40 = parts();
    out.opLabel = txt('[data-md-bone-v="opacity"]').trim();

    /* ---- 恢复默认：颜色 / 大小 / 不透明度三样一起回默认 ---- */
    const rst = q('[data-md-act="bone-reset"]');
    if (rst) rst.click();
    await sleep(180);
    out.reset = API.boneStyle ? API.boneStyle() : null;
    out.resetParts = parts();
    out.resetLabels = {
      hex: txt('[data-md-bone-v="hex"]').trim(),
      scale: txt('[data-md-bone-v="scale"]').trim(),
      opacity: txt('[data-md-bone-v="opacity"]').trim()
    };
    out.resetSliderScale = q('.md-bone input[data-md-bone="scale"]').value;
    out.resetSliderOp = q('.md-bone input[data-md-bone="opacity"]').value;

    /* ---- 显隐：关掉整层消失，再开回来 ---- */
    q('[data-md-bone="toggle"]').click();
    await sleep(170);
    out.goneWhenOff = !ovOf();
    q('[data-md-bone="toggle"]').click();
    await sleep(170);
    out.backWhenOn = !!ovOf();
    out.toggleEnd = txt('[data-md-bone="toggle"]').trim();

    /* ---- 关闭：浮层退场，偏好保留 ---- */
    const x = q('.md-overlay.on.bone .md-ov-x');
    if (x) x.click();
    await sleep(180);
    out.closed = !q('.md-overlay.on.bone');
    out.keptAfterClose = API.boneStyle ? API.boneStyle() : null;
    return out;
  });
  check(boneCfg.hasEntry && boneCfg.boneItemsLeft === 2 &&
    (boneCfg.menu || []).some(x => x.indexOf('显示 / 隐藏骨骼') >= 0),
    '「显示」菜单只剩「显示 / 隐藏骨骼」与「骨骼外观…」，13 条色板项已收进页面',
    JSON.stringify({ items: (boneCfg.menu || []).filter(x => x.indexOf('骨骼') >= 0) }));
  check(boneCfg.opened && boneCfg.head === '骨骼外观' && boneCfg.hasToggle && boneCfg.hasPrev &&
    boneCfg.hasReset && boneCfg.swatches.length === 6 && boneCfg.sliderKeys.join(',') === 'scale,opacity' &&
    boneCfg.noOverflowX,
    '骨骼外观页打开：开关 / 6 个色板 / 大小与不透明度滑杆 / 预览 / 恢复默认齐全，无横向溢出',
    JSON.stringify({
      opened: boneCfg.opened, head: boneCfg.head, sw: (boneCfg.swatches || []).length,
      sliders: boneCfg.sliderKeys, overflow: boneCfg.noOverflowX
    }));
  const dp = boneCfg.defaultParts || [];
  check(boneCfg.defaults && boneCfg.defaults.color === '#000000' && boneCfg.defaults.scale === 1 &&
    boneCfg.defaults.opacity === 0.8 &&
    dp.length === 3 && dp[0].color === '000000' && dp[1].color === '000000' &&
    dp[0].op === 0.8 && dp[1].op === 0.8 && dp[2].op === 1 &&
    boneCfg.defaultLabels.hex === '#000000' && boneCfg.defaultLabels.opacity === '80%',
    '默认：黑色 / 标准 / 80% 不透明（高亮球满实），读数与材质一致',
    JSON.stringify({ def: boneCfg.defaults, parts: dp, labels: boneCfg.defaultLabels }));
  check(boneCfg.toggleBefore === '已隐藏' && !boneCfg.overlayBefore &&
    boneCfg.overlayAfterOn && boneCfg.toggleAfter === '显示中',
    '页面里的开关能开：从「已隐藏」切到「显示中」并真的挂上叠加层',
    JSON.stringify({
      before: boneCfg.toggleBefore, had: boneCfg.overlayBefore,
      after: boneCfg.toggleAfter, now: boneCfg.overlayAfterOn
    }));
  check((boneCfg.afterWhite || []).slice(0, 2).every(p => p.color === 'ffffff') &&
    boneCfg.hexLabel === '#ffffff' && boneCfg.whiteOn,
    '点「白」色板：锥与球立刻变白，读数与选中态同步',
    JSON.stringify({ parts: boneCfg.afterWhite, hex: boneCfg.hexLabel }));
  check(boneCfg.rAfter > boneCfg.rBefore * 1.55 && boneCfg.rAfter < boneCfg.rBefore * 1.65 &&
    boneCfg.scaleLabel.indexOf('×1.6') === 0,
    '拖大小滑杆到 1.6：关节球半径按 ×1.6 放大，读数同步',
    JSON.stringify({ before: +boneCfg.rBefore.toFixed(4), after: +boneCfg.rAfter.toFixed(4), label: boneCfg.scaleLabel }));
  const op40 = boneCfg.afterOp40 || [];
  check(op40[0] && op40[0].op === 0.4 && op40[1].op === 0.4 && op40[2].op === 0.6 &&
    boneCfg.opLabel === '40%',
    '拖不透明度到 40%：锥与球变 0.4，高亮球保持比底色实 0.2',
    JSON.stringify({ parts: op40, label: boneCfg.opLabel }));
  check(boneCfg.reset && boneCfg.reset.color === '#000000' && boneCfg.reset.scale === 1 &&
    boneCfg.reset.opacity === 0.8 &&
    (boneCfg.resetParts || [])[0].color === '000000' && (boneCfg.resetParts || [])[0].op === 0.8 &&
    boneCfg.resetLabels.hex === '#000000' && boneCfg.resetLabels.opacity === '80%' &&
    boneCfg.resetSliderScale === '1' && boneCfg.resetSliderOp === '80',
    '「恢复默认」把颜色 / 大小 / 不透明度一次性拉回黑 / 标准 / 80%，滑杆位置也跟着回位',
    JSON.stringify({
      style: boneCfg.reset, labels: boneCfg.resetLabels,
      sliders: [boneCfg.resetSliderScale, boneCfg.resetSliderOp]
    }));
  check(boneCfg.goneWhenOff && boneCfg.backWhenOn && boneCfg.toggleEnd === '显示中',
    '页面里的开关能关能开：关掉整层消失，再点回来',
    JSON.stringify({ off: boneCfg.goneWhenOff, on: boneCfg.backWhenOn, text: boneCfg.toggleEnd }));
  check(boneCfg.closed && boneCfg.keptAfterClose && boneCfg.keptAfterClose.color === '#000000' &&
    boneCfg.keptAfterClose.opacity === 0.8,
    '关闭浮层只收起页面，偏好保留（下次打开还是这一套）',
    JSON.stringify({ closed: boneCfg.closed, kept: boneCfg.keptAfterClose }));

  check(rigUi.trs && rigUi.trsChanged,
    '关节变换写回骨架（改位置后 inverseBind 重算）', JSON.stringify({ trs: rigUi.trs, changed: rigUi.trsChanged }));
  check(rigUi.weightBones >= 2 && rigUi.wheat >= 1 && rigUi.paintBtn && rigUi.layerAddBtns === 3,
    '权重页列出骨头、视口出热力图，画笔与三种层按钮齐全', JSON.stringify({
      bones: rigUi.weightBones, wheat: rigUi.wheat, paint: rigUi.paintBtn, add: rigUi.layerAddBtns
    }));
  check(rigUi.wboneOn === 1 && rigUi.wheatAfter >= 1,
    '切换骨头后热力图跟随所选关节重画', JSON.stringify({ on: rigUi.wboneOn, wheat: rigUi.wheatAfter }));
  check(rigUi.paint && rigUi.paintSum0 && rigUi.paintGain,
    '权重画笔写入后四槽归一、目标骨权重上升', JSON.stringify({
      ok: rigUi.paint, sum: rigUi.paintSum0, gain: rigUi.paintGain
    }));
  check(rigUi.layers.indexOf('addBones') >= 0 && rigUi.layerRows === rigUi.layers.split(',').length && rigUi.evalChanged,
    '「＋ 附加骨」生成权重层并即时重算（层列表同步）', JSON.stringify({
      layers: rigUi.layers, rows: rigUi.layerRows, changed: rigUi.evalChanged
    }));
  check(rigUi.mixOk,
    '「生成并混合」一次生成人体传递 + 附加骨（并按去人体比例压遮罩）', JSON.stringify({
      fake: rigUi.mixOk, layers: rigUi.mixLayers, err: rigUi.fakeErr || ''
    }));
  check(rigUi.bakedChanged && rigUi.bakedMatches,
    '「烘焙到蒙皮」把权重层求值结果写进 doc.skins（渲染 / 导出只读它）', JSON.stringify({
      changed: rigUi.bakedChanged, matches: rigUi.bakedMatches
    }));
  check(rigUi.bonesStayOnObject && rigUi.overlayCleared,
    '骨架叠加不绑属性页；「显示 → 隐藏骨骼」后叠加层收起', JSON.stringify({
      stay: rigUi.bonesStayOnObject, cleared: rigUi.overlayCleared
    }));  }

  if (want('12.7')) { /* 12.7 拖文件进场景：整窗遮罩 / 松手导入 / 扩展名过滤 / 文件菜单入口。
   * 用一个最小 OBJ 走完整链路（FBX / GLB 走同一个 Model3D.load 分支）。 */
  const dropUi = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const host = document.getElementById('modelDeskHost');
    const mask = document.getElementById('mdFileDrop');
    const statusEl = document.getElementById('mdStatus');
    if (!host || !mask) return { err: '没有宿主节点或遮罩' };
    const nodesNow = () => {
      const d = window.modelDesk.getDocument();
      return d ? window.SeedModel.Scene.nodesOf(d).length : 0;
    };
    const mkDT = files => {
      const dt = new DataTransfer();
      files.forEach(f => dt.items.add(f));
      return dt;
    };
    const ev = (type, dt) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });

    const before = nodesNow();
    /* 场景里已经有物体：导入不能再沿 X 轴错开，否则蒙皮网格会被推走而骨架留在原点 */
    const prior = window.SeedModel.Scene.nodesOf(window.modelDesk.getDocument()).map(n => n.id);
    const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    const dt = mkDT([new File([obj], 'probe-drop.obj', { type: 'model/obj' })]);

    host.dispatchEvent(ev('dragenter', dt));
    const shown = !mask.hidden;
    host.dispatchEvent(ev('dragover', dt));
    await sleep(40);
    host.dispatchEvent(ev('drop', dt));
    const hiddenOnDrop = mask.hidden;

    for (let i = 0; i < 80; i++) {
      await sleep(50);
      if (nodesNow() > before) break;
    }
    const added = nodesNow() - before;
    const statusOk = /已导入/.test(statusEl ? statusEl.textContent : '');
    /* 新节点的位置必须与源文件一致（OBJ 顶点即世界坐标，节点变换应为单位），不因已有物体而偏移 */
    const fresh = window.SeedModel.Scene.nodesOf(window.modelDesk.getDocument())
      .filter(n => prior.indexOf(n.id) < 0);
    const freshPos = fresh.length && fresh[0].transform ? fresh[0].transform.position : null;
    const noOffset = !!freshPos && freshPos.every(v => Math.abs(Number(v) || 0) < 1e-6);

    /* 不支持的扩展名：不动文档，状态行给出提示 */
    const n1 = nodesNow();
    host.dispatchEvent(ev('drop', mkDT([new File(['hello'], 'note.txt', { type: 'text/plain' })])));
    await sleep(220);
    const ignored = nodesNow() === n1;
    const rejectMsg = /只支持/.test(statusEl ? statusEl.textContent : '');

    /* 文件菜单里有「导入模型文件…」，且能唤起隐藏的 file input（菜单项要展开才在 DOM 里） */
    let menuHit = false;
    const fileBtn = Array.from(document.querySelectorAll('.md-mitem'))
      .find(b => /文件/.test(b.textContent || ''));
    if (fileBtn) {
      fileBtn.click();
      await sleep(60);
      menuHit = Array.from(document.querySelectorAll('.md-mi'))
        .some(b => /导入模型文件/.test(b.textContent || ''));
      fileBtn.click();
      await sleep(40);
    }
    const input = document.getElementById('mdImportFile');
    const inputOk = !!(input && input.type === 'file' && /fbx/i.test(input.accept) && input.multiple);

    return { shown, hiddenOnDrop, added, statusOk, noOffset, freshPos, ignored, rejectMsg, menuHit, inputOk };
  });
  check(!dropUi.err && dropUi.shown && dropUi.hiddenOnDrop,
    '拖入文件时出现整窗遮罩，松手后收起', JSON.stringify(dropUi));
  check(dropUi.added === 1 && dropUi.statusOk,
    '拖入 OBJ 后并入当前场景（对象 +1，状态行提示已导入）', JSON.stringify({
      added: dropUi.added, status: dropUi.statusOk
    }));
  check(dropUi.noOffset,
    '场景已有物体时导入仍落在原点（不做 X 偏移，骨架 / 蒙皮不会错位）', JSON.stringify({
      pos: dropUi.freshPos
    }));
  check(dropUi.ignored && dropUi.rejectMsg,
    '不支持的扩展名不污染场景，状态行给出格式提示', JSON.stringify({
      ignored: dropUi.ignored, msg: dropUi.rejectMsg
    }));
  check(dropUi.menuHit && dropUi.inputOk,
    '「文件 → 导入模型文件…」入口与隐藏 file input（FBX / 多选）存在', JSON.stringify({
      menu: dropUi.menuHit, input: dropUi.inputOk
    }));  }

  if (want('13')) { /* 13. 截图（整窗 + 视口） */
  try {
    const win = await page.$('#modelDeskWin');
    const shotWin = win ? await RUN.shot(win, 'window.png') : null;
    const stage = await page.$('#mdStage');
    const shotVp = stage ? await RUN.shot(stage, 'stage.png') : null;
    if (shotWin || shotVp) info('截图', [shotWin, shotVp].filter(Boolean).join(' , '));
  } catch (e) { info('截图失败', String(e && e.message)); }  }

  if (want('11.9#2')) { /* 11.9 共享贴图的组件（左栏）+ 独立重排并脱离原贴图
   * 放在最后：这一段会新建对象、改材质槽，避免影响前面各段的场景假设。 */
  const uvShare = await page.evaluate(async () => {
    const API = window.modelDesk;
    const d = API.__debug();
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};

    /* 第二个对象：走真实菜单（创建 → 立方体… → 创建） */
    const first = API.getDocument().nodes.filter(n => n.type === 'mesh').length;
    document.querySelector('[data-md-menu="创建"]').click();
    await sleep(200);
    const drop = [...document.querySelectorAll('.md-drop')].filter(x => !x.hidden && !x.classList.contains('md-pop'))[0];
    const boxItem = drop && [...drop.querySelectorAll('.md-mi')].find(x => x.dataset.mdcmd === 'prim:box');
    if (boxItem) boxItem.click();
    await sleep(320);
    const go = document.querySelector('[data-md-act="prim-create"]');
    if (go) go.click();
    await sleep(650);
    out.madeObj = API.getDocument().nodes.filter(n => n.type === 'mesh').length === first + 1;

    /* 两个槽挂同一张图（同一个 Texture 对象 = 同一张图），这就是「共享一张贴图」 */
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g2 = cv.getContext('2d');
    g2.fillStyle = '#dd4422'; g2.fillRect(0, 0, 16, 32);
    g2.fillStyle = '#2244dd'; g2.fillRect(16, 0, 16, 32);
    const url = cv.toDataURL('image/png');
    const img = new Image();
    img.src = url;
    await img.decode();
    const tex = new THREE.Texture(img);
    tex.needsUpdate = true;
    /* 槽号不能写死：这一段跑在前面各段之后，文档里已经有好几个对象、槽号也涨到了 2+。
     * 取「第一个对象」和「刚新建对象」各自的第一个槽，把它们指到同一张图上。 */
    const doc = API.getDocument();
    const S2 = window.SeedModel.Scene;
    const meshNodes2 = doc.nodes.filter(n => n.type === 'mesh');
    const slotOfNode = n => {
      let m = null;
      try { m = S2.getMesh(doc, { meshRef: n.meshRef, type: 'mesh' }); } catch (e) { m = null; }
      return (m && m.faceSlots && m.faceSlots.length) ? (m.faceSlots[0] | 0) : 0;
    };
    const slotA = slotOfNode(meshNodes2[0]);
    const slotB = slotOfNode(meshNodes2[meshNodes2.length - 1]);
    doc.materials = doc.materials || {};
    doc.materials.slotMaps = doc.materials.slotMaps || [];
    doc.materials.slotMaps[slotA] = url;
    doc.materials.slotMaps[slotB] = url;
    /* 只写 slotMaps，不动材质：applySlotTexture 会把贴图挂到「所有视口对象的第 N 槽」，
     * 这里的槽号来自不同对象，并不是每个 pivot 都有，硬挂会在 three 内部抛错。
     * UV 编辑器读的就是 slotMaps（清单 / 参照轮廓 / 重采样源都走它），够用。 */
    out.slots = [slotA, slotB];
    window.modelDesk.uvCommand('refresh');
    await sleep(400);

    /* 关掉再打开，顺便量「打开耗时」 */
    window.modelDesk.closeUVEditor();
    await sleep(200);
    const t0 = performance.now();
    document.querySelector('[data-md-act="uv"]').click();
    out.openMs = Math.round(performance.now() - t0);
    await sleep(750);
    out.opened = !!window.modelDesk.getState().uvOpen;

    const host = document.getElementById('mdUvComps');
    out.panelW = host ? Math.round(host.getBoundingClientRect().width) : 0;
    out.panelBorder = host ? getComputedStyle(host).borderRightWidth : '';
    out.head = host ? host.querySelector('.md-uvc-h').textContent.trim() : '';
    out.rows = host ? [...host.querySelectorAll('.md-uvc-row')].map(r => r.dataset.uvcomp + (r.classList.contains('on') ? '*' : '')) : [];

    /* 画布指纹：切换组件后画出来的 UV 必须不一样（看到的是另一个组件占的部位） */
    const sig = () => {
      const c = document.getElementById('mdUvCanvas');
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let h = 0, n = 0;
      for (let i = 0; i < px.length; i += 97) { h = (h * 31 + px[i]) % 1000000007; n++; }
      return h + ':' + n;
    };
    const sigBefore = sig();
    out.beforeActive = API.getState().activeNodeId;
    const other = host ? [...host.querySelectorAll('.md-uvc-row')].find(r => !r.classList.contains('on')) : null;
    if (other) { other.click(); await sleep(800); }
    out.afterActive = API.getState().activeNodeId;
    out.switched = out.beforeActive !== out.afterActive;
    out.rowsAfter = [...document.querySelectorAll('.md-uvc-row')].map(r => r.dataset.uvcomp + (r.classList.contains('on') ? '*' : ''));
    out.sigChanged = sig() !== sigBefore;
    out.ghost = !!API.uvState().ghost;

    /* 独立重排：选中部位 → 重排 + 重采样 + 落到独占槽 */
    const slot0 = API.uvState().slot;
    const url0 = (API.getDocument().materials.slotMaps || [])[slot0] || '';
    const uvBefore = Array.from(API.__debug().mesh.uvs.slice(0, 12));
    const win = document.getElementById('mdUvWin');
    win.querySelector('[data-uvact="selAll"]').click();
    await sleep(300);
    out.selFaces = API.getState().uvSelFaces;
    win.querySelector('[data-uvact="detachRepack"]').click();
    await sleep(1600);
    const doc2 = API.getDocument();
    const slot1 = API.uvState().slot;
    const url1 = (doc2.materials.slotMaps || [])[slot1] || '';
    out.detach = {
      slot0, slot1,
      urlChanged: url0 !== url1,
      newIsPNG: url1.indexOf('data:image/png') === 0,
      url0Len: url0.length, url1Len: url1.length,
      uvChanged: uvBefore.join(',') !== Array.from(API.__debug().mesh.uvs.slice(0, 12)).join(','),
      layers: (() => { try { return (d.mix.layersOf(slot1) || []).map(l => l.name); } catch (e) { return ['ERR']; } })(),
      toast: (document.querySelector('#mdUvWin .md-uv-toast') || {}).textContent || ''
    };
    return out;
  });
  check(uvShare.madeObj && uvShare.opened && uvShare.openMs >= 0 && uvShare.openMs < 1500,
    'UV 编辑器重新打开够快（贴图合成放到首帧之后，不在打开时同步合成大图）',
    JSON.stringify({ madeObj: uvShare.madeObj, openMs: uvShare.openMs, opened: uvShare.opened }));
  check(uvShare.panelW >= 150 && uvShare.panelBorder === '1px' &&
    /共享这张贴图的组件/.test(uvShare.head) && uvShare.rows.length === 2,
    '左栏列出「共享这张贴图的组件」：用同一张图的两个组件都在列表里',
    JSON.stringify({ w: uvShare.panelW, head: uvShare.head, rows: uvShare.rows, slots: uvShare.slots }));
  check(!!uvShare.ghost,
    '切过去之后，其它共用者在这张贴图上占的部位以淡蓝轮廓画出来（不靠「显示其它槽」开关）',
    JSON.stringify({ ghost: uvShare.ghost }));
  check(uvShare.switched && uvShare.sigChanged &&
    uvShare.rowsAfter.filter(x => x.endsWith('*')).length === 1 &&
    uvShare.rowsAfter.filter(x => x.endsWith('*'))[0].indexOf(uvShare.afterActive) === 0,
    '点列表里的组件切过去：激活对象与画布都换成它在这张贴图上占的部位',
    JSON.stringify({
      before: uvShare.beforeActive, after: uvShare.afterActive,
      rows: uvShare.rowsAfter, sigChanged: uvShare.sigChanged, ghost: uvShare.ghost
    }));
  check(uvShare.detach.urlChanged && uvShare.detach.newIsPNG && uvShare.detach.uvChanged &&
    uvShare.detach.url1Len > uvShare.detach.url0Len &&
    uvShare.detach.layers.length === 1 && uvShare.detach.layers[0] !== '测试底图' &&
    /不再引用原贴图/.test(uvShare.detach.toast),
    '独立重排：重排 UV 后按旧 UV 重采样出新贴图并落到独占槽，旧图层栈清空（不再引用原贴图）',
    JSON.stringify(uvShare.detach));  }

  if (want('11.9d')) { /* 11.9d 内容浏览器里给关卡改名：库里资产名 + 当前场景关卡名一起改 */
  const dockRen = await page.evaluate(async () => {
    const API = window.modelDesk;
    const S = window.SeedModel.Scene;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    window.__renamed = [];
    /* 这一段会换掉整个桌面端 mock，收尾必须还回去 ——
     * 后面「打开资产」「普通 GLB 导入」几段都依赖上一份 mock 里的真实 dataURL。 */
    const savedDesk = window.openagiDesktop;
    /* 可变资产表：assetRename 之后 assetList 要返回新名字，否则「刷新列表」会把名字变回去 */
    window.__assets = [
      { id: 'asset-lv-1', name: '场景_主关卡.glb', kind: 'model', ext: 'glb', level: 1,
        levelId: 'lv-1', levelName: '主关卡', nodeCount: 3, size: 512, updated: 1750000000000 },
      { id: 'asset-md-1', name: '普通模型.glb', kind: 'model', ext: 'glb', size: 256, updated: 1750000000000 }
    ];
    window.openagiDesktop = {
      assetPut: async o => ({ ok: true, asset: { id: o.id, name: o.name } }),
      assetList: async () => ({ ok: true, assets: window.__assets.map(a => Object.assign({}, a)) }),
      assetRead: async () => ({ ok: false }),
      assetThumb: async () => ({ ok: false }),
      assetRename: async (ids, name) => {
        window.__renamed.push({ ids: ids, name: name });
        window.__assets.forEach(a => { if (ids.indexOf(a.id) >= 0) a.name = name; });
        return { ok: true, renamed: ids.map(id => ({ id: id, name: name })) };
      }
    };

    /* 先在文档里造一关并认领这个资产，验证「两边一起改」 */
    const doc = API.getDocument();
    const lv = S.levelCreate(doc, '旧关卡名');
    lv.assetId = 'asset-lv-1';

    /* 换了资产表必须重新拉一次：内容浏览器是「打开时读一遍」，
     * 只切筛选的话手里还是上一段那一条旧资产。 */
    const rf = document.querySelector('[data-md-dock="refresh"]');
    if (rf) rf.click();
    await sleep(700);
    const fLevel = document.querySelector('[data-md-cbf="level"]');
    out.filterOk = !!fLevel;
    if (fLevel) fLevel.click();
    await sleep(400);

    const lvCard = document.querySelector('[data-md-cb-id="asset-lv-1"]');
    out.lvCard = !!lvCard;
    out.lvBtns = lvCard ? [...lvCard.querySelectorAll('.md-cb-btn')].map(b => b.textContent.trim()) : [];
    out.hasRename = !!(lvCard && lvCard.querySelector('[data-md-cb-rename]'));

    /* 切回「全部」，普通模型卡不该有改名按钮 */
    const fAll = document.querySelector('[data-md-cbf="all"]');
    if (fAll) fAll.click();
    await sleep(300);
    const mdCard = document.querySelector('[data-md-cb-id="asset-md-1"]');
    out.mdBtns = mdCard ? [...mdCard.querySelectorAll('.md-cb-btn')].map(b => b.textContent.trim()) : [];
    if (fLevel) fLevel.click();
    await sleep(300);

    /* 点「改名」→ 轻量输入框，初始值是去掉扩展名的基名 */
    const renBtn = document.querySelector('[data-md-cb-rename="asset-lv-1"]');
    out.renameClicked = !!renBtn;
    if (renBtn) renBtn.click();
    await sleep(240);
    const box = document.getElementById('mdAskText');
    out.askShown = !!box;
    const inp = box ? box.querySelector('.md-asktext-i') : null;
    out.askInit = inp ? inp.value : '';
    if (inp) {
      inp.value = '改名后关卡';
      box.querySelector('[data-md-ask="ok"]').click();
    }
    await sleep(900);

    out.calls = window.__renamed.slice();
    out.docLevel = (S.levelById(doc, lv.id) || {}).name || '';
    /* 重新查一次卡片：paintDock 是整块换 innerHTML，早先抓的节点已经脱离文档，
     * 读它只会读到旧名字。 */
    const lvCard2 = document.querySelector('[data-md-cb-id="asset-lv-1"]');
    out.cardName = lvCard2 ? (lvCard2.querySelector('.md-cb-meta b') || {}).textContent : '';
    const stEl = document.getElementById('mdStatus') || document.querySelector('.md-status');
    out.status = stEl ? stEl.textContent.trim() : '';

    /* 收尾：删掉造出来的那一关，别影响后面的段落 */
    try { if (S.levelDelete) S.levelDelete(doc, lv.id); } catch (e) {}
    const fAll2 = document.querySelector('[data-md-cbf="all"]');
    if (fAll2) fAll2.click();
    window.openagiDesktop = savedDesk;
    if (rf) rf.click();
    return out;
  });
  check(dockRen.lvCard && dockRen.hasRename &&
    dockRen.lvBtns.indexOf('改名') >= 0 && dockRen.lvBtns.length >= 3 &&
    dockRen.mdBtns.indexOf('改名') < 0 && dockRen.mdBtns.length === 2,
    '内容浏览器里只有关卡卡片带「改名」（后面还会补「删除」），普通模型卡片没有',
    JSON.stringify({ lv: dockRen.lvBtns, model: dockRen.mdBtns }));
  check(dockRen.askShown && dockRen.askInit === '场景_主关卡',
    '点「改名」弹出输入框，初始值是去掉 .glb 的基名（扩展名不让人手打）',
    JSON.stringify({ shown: dockRen.askShown, init: dockRen.askInit }));
  check(dockRen.calls.length === 1 && dockRen.calls[0].name === '改名后关卡.glb' &&
    dockRen.calls[0].ids.join(',') === 'asset-lv-1',
    '改名调用落到资产库：带上原扩展名，只动这一条资产',
    JSON.stringify(dockRen.calls));
  check(dockRen.docLevel === '改名后关卡' && /同步更新/.test(dockRen.status),
    '当前场景里对应的关卡同步改名，状态行说明两边都改了',
    JSON.stringify({ docLevel: dockRen.docLevel, status: dockRen.status }));
  check(dockRen.cardName === '改名后关卡.glb',
    '刷新后卡片显示新名字（不是把旧名字又读回来）', JSON.stringify({ name: dockRen.cardName }));  }
  if (want('11.9e')) { /* 11.9e 内容浏览器里删关卡：确认框 → 删库里的存档 → 解除场景里的引用 */
  const dockDel = await page.evaluate(async () => {
    const API = window.modelDesk;
    const S = window.SeedModel.Scene;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const savedDesk = window.openagiDesktop;
    window.__removed = [];
    window.__assets = [
      { id: 'asset-lv-2', name: '待删关卡.glb', kind: 'model', ext: 'glb', level: 1,
        levelId: 'lv-x', levelName: '待删关卡', nodeCount: 2, size: 400, updated: 1750000000000 },
      { id: 'asset-md-2', name: '普通模型2.glb', kind: 'model', ext: 'glb', size: 200, updated: 1750000000000 }
    ];
    window.openagiDesktop = {
      assetPut: async o => ({ ok: true, asset: { id: o.id, name: o.name } }),
      assetList: async () => ({ ok: true, assets: window.__assets.map(a => Object.assign({}, a)) }),
      assetRead: async () => ({ ok: false }),
      assetThumb: async () => ({ ok: false }),
      assetRemove: async ids => {
        window.__removed.push(ids.slice());
        window.__assets = window.__assets.filter(a => ids.indexOf(a.id) < 0);
        return { ok: true, moved: ids.map(id => ({ id: id })) };
      }
    };

    /* 造一关并认领这个资产：验证「删库里的存档」只解除关联、不删场景里的关卡 */
    const doc = API.getDocument();
    const lv = S.levelCreate(doc, '待删关卡');
    lv.assetId = 'asset-lv-2';
    const nodesBefore = doc.nodes.length;

    const rf = document.querySelector('[data-md-dock="refresh"]');
    if (rf) rf.click();
    await sleep(700);
    const fLevel = document.querySelector('[data-md-cbf="level"]');
    if (fLevel) fLevel.click();
    await sleep(400);

    const card = document.querySelector('[data-md-cb-id="asset-lv-2"]');
    out.hasCard = !!card;
    out.lvBtns = card ? [...card.querySelectorAll('.md-cb-btn')].map(b => b.textContent.trim()) : [];
    out.hasDel = !!(card && card.querySelector('[data-md-cb-del]'));

    /* 普通模型卡不该有删除（这次只做关卡，没扩成通用资产删除） */
    const fAll = document.querySelector('[data-md-cbf="all"]');
    if (fAll) fAll.click();
    await sleep(300);
    const mdCard = document.querySelector('[data-md-cb-id="asset-md-2"]');
    out.mdBtns = mdCard ? [...mdCard.querySelectorAll('.md-cb-btn')].map(b => b.textContent.trim()) : [];
    if (fLevel) fLevel.click();
    await sleep(300);

    /* 点删除 → 出确认框；先点取消，确认什么都没发生 */
    document.querySelector('[data-md-cb-del="asset-lv-2"]').click();
    await sleep(240);
    const box = document.getElementById('mdAskText');
    out.askShown = !!box;
    out.askTitle = box ? box.querySelector('.md-mtitle').textContent.trim() : '';
    out.askDetail = box ? (box.querySelector('.md-asktext-d') || {}).textContent || '' : '';
    out.askOkLabel = box ? box.querySelector('[data-md-ask="ok"]').textContent.trim() : '';
    if (box) box.querySelector('[data-md-ask="cancel"]').click();
    await sleep(300);
    out.removedAfterCancel = window.__removed.length;
    out.cardStillThere = !!document.querySelector('[data-md-cb-id="asset-lv-2"]');
    out.levelAssetIdAfterCancel = (S.levelById(doc, lv.id) || {}).assetId || '';

    /* 再点一次 → 这次确认 */
    document.querySelector('[data-md-cb-del="asset-lv-2"]').click();
    await sleep(240);
    const box2 = document.getElementById('mdAskText');
    if (box2) box2.querySelector('[data-md-ask="ok"]').click();
    await sleep(900);

    out.calls = window.__removed.slice();
    out.cardGone = !document.querySelector('[data-md-cb-id="asset-lv-2"]');
    out.levelStillThere = !!S.levelById(doc, lv.id);
    out.levelAssetIdCleared = !((S.levelById(doc, lv.id) || {}).assetId);
    out.nodesKept = doc.nodes.length === nodesBefore;
    const stEl = document.getElementById('mdStatus') || document.querySelector('.md-status');
    out.status = stEl ? stEl.textContent.trim() : '';

    /* 收尾 */
    try { if (S.levelDelete) S.levelDelete(doc, lv.id); } catch (e) {}
    window.openagiDesktop = savedDesk;
    if (fAll) fAll.click();
    if (rf) rf.click();
    return out;
  });
  check(dockDel.hasCard && dockDel.hasDel && dockDel.lvBtns.indexOf('删除') >= 0 &&
    dockDel.lvBtns.length === 4 && dockDel.mdBtns.indexOf('删除') < 0,
    '内容浏览器里只有关卡卡片带「删除」（置于 / 打开 / 改名 / 删除），普通模型没有',
    JSON.stringify({ lv: dockDel.lvBtns, model: dockDel.mdBtns }));
  check(dockDel.askShown && /删除关卡/.test(dockDel.askTitle) &&
    /回收站/.test(dockDel.askDetail) && /不受影响/.test(dockDel.askDetail) &&
    dockDel.askOkLabel === '删除',
    '点「删除」先弹确认：标题点名哪一关，说明写清进回收站、场景里不受影响',
    JSON.stringify({ t: dockDel.askTitle, d: dockDel.askDetail, ok: dockDel.askOkLabel }));
  check(dockDel.removedAfterCancel === 0 && dockDel.cardStillThere && dockDel.levelAssetIdAfterCancel === 'asset-lv-2',
    '确认框点「取消」什么都不做：资产还在、关卡的存档引用也没动',
    JSON.stringify({
      removed: dockDel.removedAfterCancel, card: dockDel.cardStillThere,
      assetId: dockDel.levelAssetIdAfterCancel
    }));
  check(dockDel.calls.length === 1 && dockDel.calls[0].join(',') === 'asset-lv-2',
    '确认后只删这一条资产（走 assetRemove，桌面端进回收站）',
    JSON.stringify(dockDel.calls));
  check(dockDel.cardGone && dockDel.levelStillThere && dockDel.levelAssetIdCleared && dockDel.nodesKept &&
    /已删除库里/.test(dockDel.status) && /解除与存档的关联/.test(dockDel.status),
    '删完：卡片消失、场景里的关卡与对象都还在，只解除与存档的关联，状态行说明清楚',
    JSON.stringify({
      gone: dockDel.cardGone, level: dockDel.levelStillThere,
      unlinked: dockDel.levelAssetIdCleared, nodes: dockDel.nodesKept, status: dockDel.status
    }));  }
  if (want('11.9f')) { /* 11.9f 内容浏览器 UI：单行头 / 计数筛选 / 排序 / 卡片布局 / 单击与双击 */
  const dockUi = await page.evaluate(async () => {
    const API = window.modelDesk;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const savedDesk = window.openagiDesktop;
    window.__reads = 0;
    const now = Date.now();
    window.__uiAssets = [
      { id: 'u1', name: '甲_头模.glb', kind: 'model', ext: 'glb', size: 900*1024, created: now - 1e6, updated: now - 1e6 },
      { id: 'u2', name: '乙_关卡.glb', kind: 'model', ext: 'glb', level: 1, levelId: 'lvA', nodeCount: 9, size: 1500*1024, created: now - 5e6, updated: now - 5e6 },
      { id: 'u3', name: '丙_头发.fbx', kind: 'model', ext: 'fbx', size: 300*1024, created: now - 9e6, updated: now - 9e6 },
      { id: 'u4', name: '丁_道具.glb', kind: 'model', ext: 'glb', size: 200*1024, created: now - 1.3e7, updated: now - 1.3e7 },
      { id: 'u5', name: '戊_第二关.glb', kind: 'model', ext: 'glb', level: 1, levelId: 'lvB', nodeCount: 3, size: 600*1024, created: now - 2e7, updated: now - 2e7 }
    ];
    window.openagiDesktop = {
      assetPut: async o => ({ ok: true, asset: { id: o.id, name: o.name } }),
      assetList: async () => ({ ok: true, assets: window.__uiAssets.map(a => Object.assign({}, a)) }),
      assetRead: async () => { window.__reads++; return { ok: false }; },
      assetThumb: async () => ({ ok: false })
    };
    const rf = document.querySelector('[data-md-dock="refresh"]');
    if (rf) rf.click();
    await sleep(900);

    const tabs = document.querySelector('.md-dock-tabs');
    const filters = document.getElementById('mdDockFilters');
    const search = document.getElementById('mdDockSearch');
    const sortBtn = document.getElementById('mdDockSort');
    const chips = [...document.querySelectorAll('[data-md-cbf]')];

    /* 1) 头部只有一行：筛选、搜索、排序、刷新全在 .md-dock-tabs 里，且同一水平线 */
    const tabsRect = tabs.getBoundingClientRect();
    const inTabs = chips.every(c => tabs.contains(c)) && tabs.contains(search) && tabs.contains(sortBtn);
    const sameRow = chips.every(c => Math.abs(c.getBoundingClientRect().top - search.getBoundingClientRect().top) < 10);
    out.head = {
      inTabs, sameRow,
      h: Math.round(tabsRect.height),
      chips: chips.map(c => c.textContent.trim()),
      hasSearch: !!search, hasSort: !!sortBtn, hasRefresh: !!rf,
      filtersInTabs: !!(filters && tabs.contains(filters)),
      filtersH: filters ? Math.round(filters.getBoundingClientRect().height) : -1
    };

    /* 2) 筛选带计数：全部 5 / 模型 3 / 关卡 2 */
    out.counts = chips.map(c => ({
      k: c.dataset.mdCbf,
      label: c.textContent.replace(/\d+$/, '').trim(),
      n: Number((c.querySelector('em') || {}).textContent)
    }));

    /* 3) 卡片布局：动作行横排、不占半张卡；缩略图 52。
     * 全量跑到这里时 dock 可能被前面的段落（UV 工作区等）连带藏起来了，
     * 直接量会得到 0×0。所以把一张卡片克隆进一个离屏容器里量 ——
     * 量的是 CSS（网格间距 / 动作行 / 缩略图尺寸），与 dock 开关状态无关。 */
    const card = document.querySelector('.md-cb-card');
    const stage = document.createElement('div');
    stage.className = 'md-app';
    stage.style.cssText = 'position:absolute;left:-9999px;top:0;width:900px;';
    stage.innerHTML = '<div class="md-dock-body"><div class="md-cb-grid">' + card.outerHTML + '</div></div>';
    document.body.appendChild(stage);
    const card2 = stage.querySelector('.md-cb-card');
    const cr = card2.getBoundingClientRect();
    const acts = card2.querySelector('.md-cb-acts');
    const ar = acts.getBoundingClientRect();
    const btns = [...acts.querySelectorAll('.md-cb-btn')].map(b => b.getBoundingClientRect());
    const thumb = card2.querySelector('.md-cb-thumb').getBoundingClientRect();
    out.card = {
      w: Math.round(cr.width), h: Math.round(cr.height),
      actsH: Math.round(ar.height), actsPct: Math.round(ar.height / cr.height * 100),
      sameLine: btns.length > 1 ? btns.every(b => Math.abs(b.top - btns[0].top) < 2) : true,
      btnN: btns.length,
      thumb: Math.round(thumb.width) + '×' + Math.round(thumb.height),
      inFlow: !!document.querySelector('.md-cb-card')
    };
    stage.remove();

    /* 4) 关卡卡：左边框加粗 + 缩略图上有关卡角标 */
    const lvCard = document.querySelector('.md-cb-level');
    out.level = {
      borderW: lvCard ? parseFloat(getComputedStyle(lvCard).borderLeftWidth) : 0,
      badge: lvCard ? ((lvCard.querySelector('.md-cb-badge') || {}).textContent || '') : '',
      plainBadge: !!card.querySelector('.md-cb-badge')
    };

    /* 5) 排序：最近 → 名称 → 大小，顺序真的变 */
    const names = () => [...document.querySelectorAll('.md-cb-meta b')].map(n => n.textContent);
    out.order = { recent: names() };
    sortBtn.click(); await sleep(220);
    out.order.name = names();
    out.order.nameLabel = sortBtn.textContent.trim();
    sortBtn.click(); await sleep(220);
    out.order.size = names();
    out.order.sizeLabel = sortBtn.textContent.trim();
    sortBtn.click(); await sleep(220);
    out.order.backLabel = sortBtn.textContent.trim();

    /* 6) 单击只选中、不发读取；双击才打开（用 assetRead 计数当哨兵） */
    const target = document.querySelectorAll('.md-cb-card')[2];
    window.__reads = 0;
    target.click();
    await sleep(260);
    out.click = {
      sel: document.querySelectorAll('.md-cb-card.sel').length,
      isTarget: target.classList.contains('sel'),
      reads: window.__reads
    };
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await sleep(500);
    out.dbl = { reads: window.__reads };

    /* 收尾：还回 mock，切回「全部」 */
    window.openagiDesktop = savedDesk;
    const allChip = document.querySelector('[data-md-cbf="all"]');
    if (allChip) allChip.click();
    return out;
  });
  check(dockUi.head && dockUi.head.inTabs && dockUi.head.sameRow &&
    dockUi.head.h <= 32 && dockUi.head.hasSearch && dockUi.head.hasSort && dockUi.head.hasRefresh &&
    dockUi.head.filtersInTabs === true,
    '内容浏览器头部收成一行：筛选 / 搜索 / 排序 / 刷新同排，不再单独占一行',
    JSON.stringify(dockUi.head));
  const cnt = dockUi.counts || [];
  check(cnt.length === 3 && cnt[0].k === 'all' && cnt[0].n === 5 &&
    cnt[1].k === 'model' && cnt[1].n === 3 && cnt[2].k === 'level' && cnt[2].n === 2,
    '三个筛选钮带计数：全部 5 / 模型 3 / 关卡 2',
    JSON.stringify(cnt));
  const cd = dockUi.card || {};
  check(cd.btnN >= 2 && cd.sameLine && cd.actsPct <= 35 && cd.thumb === '52×52' && cd.h <= 120,
    '卡片布局：缩略图 52、动作按钮同一行，动作行不超过卡片高度的 35%',
    JSON.stringify(cd));
  const lvd = dockUi.level || {};
  check(lvd.borderW >= 2 && lvd.badge === '关卡' && lvd.plainBadge === false,
    '关卡卡：左侧色条 + 缩略图角标「关卡」，普通模型卡没有角标',
    JSON.stringify(lvd));
  const od = dockUi.order || {};
  check(od.nameLabel === '名称▾' && od.sizeLabel === '大小▾' && od.backLabel === '最近▾' &&
    od.name[0] === '丙_头发.fbx' &&
    od.size[0] === '乙_关卡.glb' && od.recent[0] === '甲_头模.glb',
    '排序按钮在「最近 / 名称 / 大小」间循环，三种口径的首项都符合预期',
    JSON.stringify({ name: od.name && od.name[0], size: od.size && od.size[0], recent: od.recent && od.recent[0] }));
  check(dockUi.click && dockUi.click.sel === 1 && dockUi.click.isTarget && dockUi.click.reads === 0 &&
    dockUi.dbl && dockUi.dbl.reads === 1,
    '单击卡片只选中（不发读取请求），双击才真的去打开',
    JSON.stringify({ click: dockUi.click, dbl: dockUi.dbl }));  }


  if (want('11.9c')) { /* 11.9c 批量独立重排：左栏勾选多个共用组件，一次把每个都切出自己的贴图。
   * 这一段先把两个对象重新指到同一张新图（共享关系是前提），再走真实点击。 */
  const uvBatch = await page.evaluate(async () => {
    const API = window.modelDesk;
    const S = window.SeedModel.Scene;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    const doc = API.getDocument();
    const meshes = doc.nodes.filter(n => n.type === 'mesh');
    if (meshes.length < 2) return { err: '需要两个网格对象' };

    const mA = S.getMesh(doc, { meshRef: meshes[0].meshRef, type: 'mesh' });
    const mB = S.getMesh(doc, { meshRef: meshes[1].meshRef, type: 'mesh' });
    if (!mA || !mB) return { err: '拿不到网格' };
    const slotA0 = mA.faceSlots[0] | 0, slotB0 = mB.faceSlots[0] | 0;

    /* 一张新的共享图：两个对象的各自槽都指到它 */
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g2 = cv.getContext('2d');
    g2.fillStyle = '#22aa55'; g2.fillRect(0, 0, 32, 32);
    const shared = cv.toDataURL('image/png');
    doc.materials.slotMaps = doc.materials.slotMaps || [];
    doc.materials.slotMaps[slotA0] = shared;
    doc.materials.slotMaps[slotB0] = shared;

    /* 切到第一个对象，让左栏以它为准列共用者 */
    const row0 = document.querySelector('#mdOutlineList [data-md-node="' + meshes[0].id + '"]') ||
      document.querySelector('[data-md-node="' + meshes[0].id + '"]');
    if (row0) row0.click();
    await sleep(320);
    API.uvCommand('refresh');
    /* 重画是异步的：等两拍再读左栏，否则读到的是上一帧的列表 */
    await sleep(700);


    const host = document.getElementById('mdUvComps');
    if (!host) return { err: '左栏不存在' };
    out.rows = [...host.querySelectorAll('.md-uvc-row')].map(r => r.dataset.uvcomp);
    out.chkCount = host.querySelectorAll('.md-uvc-chk').length;
    out.chkPerRow = out.rows.length === out.chkCount;
    out.acts = [...host.querySelectorAll('.md-uvc-acts [data-uvact]')].map(b => b.dataset.uvact);

    /* 勾选前：批量按钮应当是禁用的 */
    const go = host.querySelector('[data-uvact="batchDetach"]');
    out.goDisabledBefore = !!go.disabled;

    /* 全选 → 按钮变成「批量重排（N）」且可用 */
    host.querySelector('[data-uvact="batchAll"]').click();
    await sleep(220);
    const go2 = host.querySelector('[data-uvact="batchDetach"]');
    out.goLabel = go2.textContent.trim();
    out.goDisabledAfter = !!go2.disabled;
    out.checkedCount = host.querySelectorAll('.md-uvc-chk.on').length;
    /* 全选后再读一次：勾选动作本身会重画左栏，这一拍拿到的才是最终形态 */
    out.rows = [...host.querySelectorAll('.md-uvc-row')].map(r => r.dataset.uvcomp);
    out.chkCount = host.querySelectorAll('.md-uvc-chk').length;
    out.chkPerRow = out.rows.length === out.chkCount;
    out.acts = [...host.querySelectorAll('.md-uvc-acts [data-uvact]')].map(b => b.dataset.uvact);

    /* 记录批量前的 UV 指纹，用来验证「每个都重排了」 */
    const uvSig = (m) => {
      let h = 0;
      /* 覆盖整份 uvs：只采样前几十个值，遇上「只重排了局部」会误判成没变 */
      for (let i = 0; i < m.uvs.length; i++) h = (h * 31 + Math.round(m.uvs[i] * 1e5)) % 1000000007;
      return h;
    };
    const sigA0 = uvSig(mA), sigB0 = uvSig(mB);

    go2.click();
    /* 两个组件串行处理，每个 280ms 换对象 + 重采样，给足时间 */
    await sleep(4200);

    /* 结果：各自第一个槽的图都不再是那张共享图，且都是 PNG */
    const readSlot = (m) => {
      const s = m.faceSlots[0] | 0;
      const url = (doc.materials.slotMaps || [])[s] || '';
      return { s: s, newPng: url.indexOf('data:image/png') === 0, same: url === shared, len: url.length };
    };
    out.afterA = readSlot(mA);
    out.afterB = readSlot(mB);
    out.signChangedA = uvSig(mA) !== sigA0;
    out.signChangedB = uvSig(mB) !== sigB0;
    /* 状态行要报「N / M 个组件已脱离」 */
    const stEl = document.getElementById('mdStatus') || document.querySelector('.md-status');
    out.status = stEl ? stEl.textContent.trim() : '';
    out.rowsAfter = [...document.querySelectorAll('.md-uvc-row')].map(r => r.dataset.uvcomp);
    return out;
  });
  check(!uvBatch.err && uvBatch.chkPerRow && uvBatch.chkCount === uvBatch.rows.length &&
    uvBatch.rows.length >= 2 &&
    uvBatch.acts.indexOf('batchAll') >= 0 && uvBatch.acts.indexOf('batchNone') >= 0 &&
    uvBatch.acts.indexOf('batchDetach') >= 0,
    '左栏每行带勾选框，并有全选 / 清空 / 批量重排三个入口',
    JSON.stringify({ rows: uvBatch.rows, chk: uvBatch.chkCount, acts: uvBatch.acts }));
  check(uvBatch.goDisabledBefore === true && uvBatch.goDisabledAfter === false &&
    uvBatch.checkedCount >= 2 && /批量重排（\d+）/.test(uvBatch.goLabel),
    '没勾选时批量按钮禁用；全选后可用并显示选中数量',
    JSON.stringify({
      before: uvBatch.goDisabledBefore, after: uvBatch.goDisabledAfter,
      checked: uvBatch.checkedCount, label: uvBatch.goLabel
    }));
  check(!uvBatch.err && uvBatch.afterA && !uvBatch.afterA.same && uvBatch.afterA.newPng &&
    uvBatch.afterB && !uvBatch.afterB.same && uvBatch.afterB.newPng &&
    uvBatch.afterA.len > 1000 && uvBatch.afterB.len > 1000,
    '批量重排：勾选的每个组件都各自换上新贴图，不再引用原共享图',
    JSON.stringify({
      a: uvBatch.afterA, b: uvBatch.afterB,
      uvA: uvBatch.signChangedA, uvB: uvBatch.signChangedB
    }));
  check(/批量独立重排/.test(uvBatch.status) && /\d+\s*\/\s*\d+/.test(uvBatch.status),
    '批量结束后状态行报告「N / M 个组件已脱离原贴图」', JSON.stringify({ status: uvBatch.status })); }
  if (want('11.23b')) { /* 11.23b 材质页 · UV 布局总览：材质槽下面那张深色「智能 UV」图 */
  const uvMapCard = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const API = window.modelDesk;
    /* 全量跑到这里时，前面的段落可能把右侧整列折起来了（工作区预设 / 命令）。
     * 折起来时里面所有元素的 clientWidth 都是 0 —— 先展开再量，否则量到的是
     * 「画布宽 0」，而不是「样式不对」。 */
    const rightEl = document.querySelector('.md-right');
    if (rightEl && rightEl.hidden) {
      const wm = document.querySelector('[data-md-menu="\u7a97\u53e3"]');
      if (wm) {
        wm.click();
        await sleep(160);
        const dp = [...document.querySelectorAll('.md-drop')]
          .filter(x => !x.hidden && !x.classList.contains('md-pop'))[0];
        const it = dp && [...dp.querySelectorAll('.md-mi')].find(x => x.dataset.mdcmd === 'panel:right');
        if (it) it.click();
        await sleep(380);
      }
    }
    if (!API.getState().showProps) document.getElementById('mdPropsToggle').click();
    await sleep(320);
    const mb = document.querySelector('.md-pdock-b[data-md-page="material"]');
    if (mb) mb.click();
    await sleep(620);
    const pane = document.querySelector('[data-md-page-pane="material"]');
    const secs = [...pane.querySelectorAll('.md-sec')];
    const titles = secs.map(s => (s.querySelector('.md-h2') || {}).textContent || '');
    const idxSlots = titles.indexOf('材质槽');
    const idxUvMap = titles.indexOf('UV 布局');
    const card = pane.querySelector('.md-uvmap');
    const cv = pane.querySelector('#mdUvMapCanvas');
    const pct = pane.querySelector('#mdUvMapPct');
    const bar = pane.querySelector('#mdUvMapBar');
    const meta = pane.querySelector('#mdUvMapMeta');
    const empty = pane.querySelector('#mdUvMapEmpty');
    const dl = pane.querySelector('[data-md-act="uvmap-save"]');
    const out = {
      titles, idxSlots, idxUvMap,
      adjacent: idxUvMap === idxSlots + 1,
      cardBg: card ? getComputedStyle(card).backgroundColor : '',
      canvasCss: cv ? Math.round(cv.getBoundingClientRect().width) : 0,
      canvasPx: cv ? cv.width : 0,
      hasDl: !!dl,
      hasEmptyEl: !!empty,
      emptyHidden: empty ? empty.hidden : null
    };
    if (cv && cv.width > 8) {
      const g = cv.getContext('2d');
      const d = g.getImageData(0, 0, cv.width, cv.height).data;
      let white = 0, dark = 0, bg = 0;
      for (let i = 0; i < d.length; i += 4) {
        const R = d[i], G = d[i + 1], B = d[i + 2];
        if (R > 140 && G > 140 && B > 140) white++;
        else if (R < 40 && G < 40 && B < 40) dark++;
        else bg++;
      }
      out.px = { w: cv.width, white, dark, bg, total: cv.width * cv.height };
    }
    out.pct = pct ? pct.textContent.trim() : '';
    out.barW = bar ? bar.style.width : '';
    out.meta = meta ? meta.textContent : '';
    /* 独立重算利用率：同样的像素法，换一张干净 canvas，用来验读数没瞎写 */
    let recomputed = null;
    try {
      const mesh = API.__debug().mesh;
      const N = 192;
      const c2 = document.createElement('canvas');
      c2.width = c2.height = N;
      const g2 = c2.getContext('2d');
      g2.fillStyle = '#fff';
      const off = mesh.faceOffsets, uv = mesh.uvs;
      for (let f = 0; f < off.length - 1; f++) {
        const a = off[f] | 0, b = off[f + 1] | 0;
        if (b - a < 3) continue;
        g2.beginPath();
        for (let k = a; k < b; k++) {
          const x = (uv[k * 2] || 0) * N, y = (1 - (uv[k * 2 + 1] || 0)) * N;
          if (k === a) g2.moveTo(x, y); else g2.lineTo(x, y);
        }
        g2.closePath(); g2.fill();
      }
      const dd = g2.getImageData(0, 0, N, N).data;
      let hit = 0;
      for (let i = 3; i < dd.length; i += 4) if (dd[i] > 8) hit++;
      recomputed = Math.round(hit / (N * N) * 1000) / 10;
    } catch (e) { recomputed = 'ERR:' + String(e && e.message); }
    out.recomputed = recomputed;
    /* 导出：拦下 Model3D.saveDataURL，确认真的把这张 PNG 交出去了 */
    window.__uvMapSaved = null;
    const M3 = window.Model3D;
    const orig = M3 && M3.saveDataURL;
    if (M3) {
      M3.saveDataURL = (nm, url) => {
        window.__uvMapSaved = {
          name: nm, len: (url || '').length,
          isPng: String(url).indexOf('data:image/png') === 0
        };
      };
    }
    if (dl) dl.click();
    await sleep(320);
    if (M3 && orig) M3.saveDataURL = orig;
    out.saved = window.__uvMapSaved;
    return out;
  });
  check(uvMapCard.adjacent && uvMapCard.idxSlots >= 0 && uvMapCard.idxUvMap === uvMapCard.idxSlots + 1,
    '材质页里「UV 布局」紧跟在「材质槽」之后（用户说的「材质槽下方」）',
    JSON.stringify({ titles: uvMapCard.titles }));
  /* 宽度两种口径都认：面板可见时量 CSS 宽（真的铺满），不可见时退到内部像素
   * （uvMapDraw 有 260 的兜底，说明「画过了」而不是「画布是 0」）。 */
  check(/^rgb\(3[0-9], 3[0-9], 3[0-9]\)$/.test(uvMapCard.cardBg) &&
    (uvMapCard.canvasCss > 120 || uvMapCard.canvasPx >= 120),
    'UV 卡片是深色底（浅色面板里 UV 线框几乎看不见），画布按面板宽度铺满',
    JSON.stringify({ bg: uvMapCard.cardBg, w: uvMapCard.canvasCss, px: uvMapCard.canvasPx }));
  const px = uvMapCard.px || {};
  /* 三种像素都得有：白线（岛边 + 网格）、岛内深填充、背景底。
   * 背景占比不放太高 —— UV 铺满 0-1 时只剩 2% 的内边距，立方体盒式展开就是这种。 */
  check(px.white > 200 && px.dark > px.total * 0.3 && px.bg > px.total * 0.01 &&
    uvMapCard.hasDl && uvMapCard.hasEmptyEl && uvMapCard.emptyHidden === true,
    '画布真的画出了 UV：白线 + 岛内填充 + 背景底三种像素都在，导出按钮与空态元素也齐',
    JSON.stringify({
      w: px.w, white: px.white, dark: px.dark, bg: px.bg,
      ratio: px.total ? {
        white: +(px.white / px.total * 100).toFixed(1),
        dark: +(px.dark / px.total * 100).toFixed(1),
        bg: +(px.bg / px.total * 100).toFixed(1)
      } : null
    }));
  /* 读数与独立重算对齐：比数值不比字符串 —— 一个是 toFixed(1)，一个是原始整数 */
  const pctNum = parseFloat(String(uvMapCard.pct).replace('%', ''));
  const barNum = parseFloat(String(uvMapCard.barW).replace('%', ''));
  check(/^\d+(\.\d)?%$/.test(uvMapCard.pct) &&
    Math.abs(pctNum - Number(uvMapCard.recomputed)) < 0.15 &&
    Math.abs(barNum - pctNum) < 0.15 && /^\d+ 面$/.test(uvMapCard.meta),
    '利用率读数与独立重算一致，进度条宽度跟着它走，右上角报面数',
    JSON.stringify({
      pct: uvMapCard.pct, recomputed: uvMapCard.recomputed,
      bar: uvMapCard.barW, meta: uvMapCard.meta
    }));
  check(uvMapCard.saved && uvMapCard.saved.isPng && uvMapCard.saved.len > 2000 &&
    /UV布局/.test(uvMapCard.saved.name || ''),
    '点导出按钮交出的是这张图的 PNG（文件名带 _UV布局）',
    JSON.stringify(uvMapCard.saved || {}));  }

  /* 11.23c 材质页 · UV 布局：用 AI（Tripo）给当前对象展开 UV
   * 走真实按钮，把 Tripo 那一跳换成桩：桩返回一份「UV 全压到左下角」的 GLB，
   * 于是「写回后利用率骤降」就能证明用的是返回的 UV，而不是原地没动。 */
  const uvAi = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const API = window.modelDesk;
    const THREE = window.THREE;
    const out = {};
    if (!API.getState().showProps) document.getElementById('mdPropsToggle').click();
    await sleep(300);
    const mb = document.querySelector('.md-pdock-b[data-md-page="material"]');
    if (mb) mb.click();
    await sleep(560);

    const btn = document.getElementById('mdUvAiBtn');
    const msg = document.getElementById('mdUvAiMsg');
    out.hasBtn = !!btn && !!msg;
    out.btnText = btn ? btn.textContent.trim() : '';
    out.msgHiddenWhenIdle = msg ? msg.textContent === '' : false;

    const mesh = API.__debug().mesh;
    const uvBefore = Array.from(mesh.uvs.slice(0, 6));
    const vertsBefore = mesh.positions.length / 3;
    const utilBefore = document.getElementById('mdUvMapPct').textContent.trim();

    /* 用当前网格自己的三角形造「Tripo 返回值」：拓扑一致，但**故意做三件 Tripo 会做的事** ——
     * 居中 + 缩小（K/偏移）、顶点顺序打乱（旋转起始角）、float32 往返。
     * 精确比坐标的旧实现对这三样全灭；容差 + 包围盒归一化必须照样对上。 */
    const K = 0.37, OX = 12.5, OY = -3.25, OZ = 7.75;
    const off = mesh.faceOffsets, fi = mesh.faceIndices, P = mesh.positions;
    const pos = [], uv = [];
    for (let f = 0; f < off.length - 1; f++) {
      const a0 = off[f] | 0, b0 = off[f + 1] | 0;
      for (let c = a0 + 1; c + 1 < b0; c++) {
        /* 绕序轮转：同一个三角从不同顶点起笔，容差匹配要能在 6 种对应里挑对 */
        const cs = [c, c + 1, a0];
        for (const ci of cs) {
          const vi = fi[ci];
          pos.push(P[vi * 3] * K + OX, P[vi * 3 + 1] * K + OY, P[vi * 3 + 2] * K + OZ);
          uv.push(0.02, 0.02);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
    const glb = await new Promise((res, rej) => new THREE.GLTFExporter().parse(root, res, rej, { binary: true }));
    const url = await new Promise(res => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.readAsDataURL(new Blob([glb], { type: 'model/gltf-binary' }));
    });

    const savedFn = window.wfTripoWebUv;
    /* 结果要像纹理生成那样先入库：换一份能写能读的资产 mock，
     * 记下 assetPut 的入参 —— 只断言「UV 变了」证明不了走了同一条链路。 */
    const savedDesk = window.openagiDesktop;
    window.__uvSaved = [];
    window.openagiDesktop = Object.assign({}, savedDesk || {}, {
      assetPut: async o => {
        window.__uvSaved.push({
          kind: o.kind, ext: o.ext, name: o.name, source: o.source,
          len: String(o.data || '').length
        });
        return { ok: true, asset: { id: 'uv-asset-1', name: o.name } };
      },
      assetRead: async () => ({ ok: true, dataURL: url }),
      assetList: async () => ({ ok: true, assets: [] }),
      assetThumb: async () => ({ ok: false })
    });
    const undo0 = API.getState().undo;
    window.__uvAi = [];
    window.wfTripoWebUv = async (dataUrl, opts) => {
      window.__uvAi.push({
        len: String(dataUrl).length,
        name: (opts && opts.name) || '',
        total: API.getDocument().nodes.filter(n => n.type === 'mesh').length
      });
      return { url: url, file: 'x.glb', size: glb.byteLength };
    };

    btn.click();
    for (let i = 0; i < 50; i++) {
      await sleep(180);
      if (window.__uvAi.length && !document.getElementById('mdUvAiBtn').disabled) break;
    }
    await sleep(650);

    const uvA = API.__debug().mesh.uvs;
    out.calls = window.__uvAi.slice();
    out.uvChanged = Array.from(uvA.slice(0, 6)).some((v, i) => Math.abs(v - uvBefore[i]) > 1e-6);
    out.uvAllSmall = Array.from(uvA).every(v => v <= 0.021);
    out.vertsKept = API.__debug().mesh.positions.length / 3 === vertsBefore;
    out.utilBefore = utilBefore;
    out.utilAfter = document.getElementById('mdUvMapPct').textContent.trim();
    out.msg = document.getElementById('mdUvAiMsg').textContent.trim();
    out.status = (document.getElementById('mdStatus') || {}).textContent || '';
    out.undoDelta = API.getState().undo - undo0;
    out.btnBack = btn.textContent.trim();

    /* 撤销一步：UV 应回到原样（证明写回走的是历史，不是直接改数据） */
    API.__debug() && null;
    const undoOk = await (async () => {
      try {
        const el = document.querySelector('[data-md-act="undo"]');
        if (el) el.click();
        else {
          document.querySelector('[data-md-menu="编辑"]').click();
          await sleep(120);
          const dp = [...document.querySelectorAll('.md-drop')].filter(x => !x.hidden && !x.classList.contains('md-pop'))[0];
          const it = dp && [...dp.querySelectorAll('.md-mi')].find(x => x.dataset.mdcmd === 'undo');
          if (it) it.click();
        }
        await sleep(420);
        return !Array.from(API.__debug().mesh.uvs.slice(0, 6)).every(v => v <= 0.021);
      } catch (e) { return 'ERR:' + String(e && e.message); }
    })();
    out.undoOk = undoOk;
    out.saved = window.__uvSaved.slice();
    window.wfTripoWebUv = savedFn;
    window.openagiDesktop = savedDesk;
    return out;
  });
  check(uvAi.hasBtn && /AI 生成 UV/.test(uvAi.btnText) && uvAi.msgHiddenWhenIdle,
    '材质页 UV 布局卡片里有「用 AI 生成 UV（Tripo）」按钮，空闲时不显示提示行',
    JSON.stringify({ btn: uvAi.btnText, idle: uvAi.msgHiddenWhenIdle }));
  check(uvAi.calls.length === 1 && uvAi.calls[0].len > 1000 &&
    /\.glb$/.test(uvAi.calls[0].name) && uvAi.calls[0].total >= 1,
    '点按钮只上传当前对象（导出的是单个 GLB，不是整个场景）',
    JSON.stringify(uvAi.calls));
  /* 桩把 UV 全压到 0.02 附近，所以写回后利用率必然接近 0。
   * 不比「降了多少个百分点」—— 全量跑到哪里、当前是哪个对象都不固定，
   * 拿绝对差值当门槛会误判（实测 33.7% → 0.0% 就被 -50 的阈值卡住）。 */
  check(uvAi.uvChanged && uvAi.uvAllSmall && uvAi.vertsKept &&
    parseFloat(uvAi.utilAfter) < 1 &&
    parseFloat(uvAi.utilBefore) > parseFloat(uvAi.utilAfter),
    '拓扑一致时把 Tripo 返回的 UV 写回当前网格：顶点不变、利用率随之重算',
    JSON.stringify({
      changed: uvAi.uvChanged, allSmall: uvAi.uvAllSmall, vertsKept: uvAi.vertsKept,
      util: uvAi.utilBefore + ' -> ' + uvAi.utilAfter
    }));
  check(uvAi.undoDelta === 1 && uvAi.undoOk === true &&
    /已写回当前对象/.test(uvAi.msg) && /Ctrl\+Z 可撤销/.test(uvAi.status),
    '写回记一条历史（Ctrl+Z 能退回原来的 UV）',
    JSON.stringify({ undoDelta: uvAi.undoDelta, undoOk: uvAi.undoOk, msg: uvAi.msg }));
  /* 与纹理生成同一条链路：结果先 assetPut 进模型库（source 标记来源），
   * 状态行与提示行都说清「库里也有一份」。 */
  const uvSave = (uvAi.saved || [])[0] || null;
  check(!!uvSave && uvSave.kind === 'model' && uvSave.ext === 'glb' &&
    uvSave.source === 'tripo-smart-uv' && /_UV\.glb$/.test(uvSave.name) && uvSave.len > 1000 &&
    /模型库/.test(uvAi.msg) && /模型库/.test(uvAi.status),
    '结果按纹理生成的方式入库：assetPut（kind=model / source=tripo-smart-uv / 名字带 _UV.glb），状态行提到模型库',
    JSON.stringify(uvSave || {}));

  /* 11.23d 同一个按钮，但 Tripo 把模型重新网格化了 —— 必须**不动原 UV**，
   * 改为导入新对象，并把「面数对不上」这件事念出来（否则用户永远不知道为什么）。 */
  const uvAiRemesh = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const API = window.modelDesk;
    const THREE = window.THREE;
    const out = {};
    const mb = document.querySelector('.md-pdock-b[data-md-page="material"]');
    if (mb) mb.click();
    await sleep(520);

    /* 记住「原对象」是谁：回退路径会导入新对象并切过去，
     * 之后再读 __debug().mesh 拿到的是**新对象**，比 UV 就比错了。 */
    const S = window.SeedModel.Scene;
    const doc = API.getDocument();
    const origNode = API.__debug().node || (doc.nodes || []).find(n => n.id === API.getState().activeNodeId);
    const origId = origNode && origNode.id;
    const meshOf = () => {
      try { return S.getMesh(doc, { meshRef: origNode.meshRef, type: 'mesh' }); } catch (e) { return null; }
    };
    const uvSnapshot = () => {
      const m = meshOf();
      return m ? Array.from(m.uvs).slice(0, 240).map(v => Math.round(v * 1e4)).join(',') : '';
    };
    const mesh = API.__debug().mesh;
    const uvBefore = uvSnapshot();
    const vertsBefore = mesh.positions.length / 3;
    const utilBefore = document.getElementById('mdUvMapPct').textContent.trim();
    const nodesBefore = API.getDocument().nodes.filter(n => n.type === 'mesh').length;

    /* 模拟 Tripo 重新网格化，三件事一起做：
     *   1) **换三角化方向**：我们按扇形 (0,1,2)+(0,2,3) 拆四边面，
     *      这里沿另一条对角线 (1,2,3)+(1,3,0) 拆 —— 逐三角对位必然全灭；
     *   2) 缩放到它自己的尺度（×0.63）并平移到远处；
     *   3) 不动旋转：文档里的对象常是对称体（立方体 / 球），
     *      对称体上任何旋转都「等价」，拿它测旋转分辨不出对错。
     *      旋转的正确性由 11.23f 用不对称面片云单独验（那里能比对已知角度）。 */
    const SC = 0.63, TX = 12.5, TY = -3.25, TZ = 7.75;
    const off = mesh.faceOffsets, fi = mesh.faceIndices, P = mesh.positions;
    const pos = [], uv = [];
    for (let f = 0; f < off.length - 1; f++) {
      const a0 = off[f] | 0, b0 = off[f + 1] | 0;
      const cs = [];
      for (let k = a0; k < b0; k++) cs.push(k);
      let tris2 = [];
      if (cs.length === 4) {
        tris2 = [[cs[1], cs[2], cs[3]], [cs[1], cs[3], cs[0]]];
      } else if (cs.length >= 3) {
        for (let k = 1; k + 1 < cs.length; k++) tris2.push([cs[k], cs[k + 1], cs[0]]);
      }
      for (const tri of tris2) {
        for (let j = 0; j < 3; j++) {
          const vi = fi[tri[j]];
          pos.push(P[vi * 3] * SC + TX, P[vi * 3 + 1] * SC + TY, P[vi * 3 + 2] * SC + TZ);
          /* 给梯度 UV 而不是常量：曲面转移是重心插值，常量 UV 会让结果全落在同一点，
           * 断言「UV 变了 / 落在 0-1 内」就失去意义。 */
          uv.push(0.30 + 0.05 * j, 0.40 + 0.06 * j);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
    const glb = await new Promise((res2, rej) => new THREE.GLTFExporter().parse(root, res2, rej, { binary: true }));
    const url = await new Promise(res2 => {
      const fr = new FileReader();
      fr.onload = () => res2(fr.result);
      fr.readAsDataURL(new Blob([glb], { type: 'model/gltf-binary' }));
    });

    const savedFn = window.wfTripoWebUv;
    const savedDesk = window.openagiDesktop;
    window.openagiDesktop = Object.assign({}, savedDesk || {}, {
      assetPut: async o => ({ ok: true, asset: { id: 'uv-asset-2', name: o.name } }),
      assetRead: async () => ({ ok: true, dataURL: url }),
      assetList: async () => ({ ok: true, assets: [] }),
      assetThumb: async () => ({ ok: false })
    });
    window.wfTripoWebUv = async () => ({ url: url, file: 'x.glb', size: glb.byteLength });

    const btn = document.getElementById('mdUvAiBtn');
    btn.click();
    for (let i = 0; i < 50; i++) {
      await sleep(180);
      if (!document.getElementById('mdUvAiBtn').disabled && (document.getElementById('mdUvAiMsg').textContent || '').trim()) break;
    }
    await sleep(600);

    const m2 = meshOf();
    out.origId = origId;
    out.uvSame = uvSnapshot() === uvBefore;
    out.vertsKept = !!m2 && (m2.positions.length / 3) === vertsBefore;
    out.newNodeAppeared = API.getDocument().nodes.filter(n => n.type === 'mesh').length > nodesBefore;
    out.activeSwitched = API.getState().activeNodeId !== origId;
    out.msg = document.getElementById('mdUvAiMsg').textContent.trim();
    out.status = (document.getElementById('mdStatus') || {}).textContent || '';
    out.nodesBefore = nodesBefore;
    out.nodesAfter = API.getDocument().nodes.filter(n => n.type === 'mesh').length;
    /* 转移出来的 UV 必须有限且落在 0..1：越界说明重心插值 / 最近三角挑错了 */
    let inRange = true, nonZero = false;
    if (m2 && m2.uvs) {
      for (let i = 0; i < m2.uvs.length; i++) {
        const v = m2.uvs[i];
        if (!isFinite(v) || v < -0.001 || v > 1.001) { inRange = false; break; }
        if (Math.abs(v) > 1e-6) nonZero = true;
      }
    }
    out.uvInRange = inRange;
    out.uvNonZero = nonZero;
    out.util = document.getElementById('mdUvMapPct').textContent.trim();
    window.wfTripoWebUv = savedFn;
    window.openagiDesktop = savedDesk;
    return out;
  });
  /* 这份输入的契约：UV 换成 Tripo 的结果、顶点与对象数不变、结果落在 0-1 内。
   * 走「精确对位」还是「重定位 + 曲面转移」由拓扑决定，两条都合法 ——
   * 文档里的对象常是对称体（立方体有 24 个旋转对称），换个对角线三角化后
   * 精确对位仍能在某个对称姿态下命中，所以这里不写死是哪一条。 */
  check(!uvAiRemesh.uvSame && uvAiRemesh.vertsKept && !uvAiRemesh.newNodeAppeared &&
    !uvAiRemesh.activeSwitched && uvAiRemesh.uvInRange && uvAiRemesh.uvNonZero,
    'AI 展开 UV 后：原对象 UV 被换掉、顶点与对象数不变、结果落在 0-1 内',
    JSON.stringify({
      changed: !uvAiRemesh.uvSame, verts: uvAiRemesh.vertsKept,
      newNode: uvAiRemesh.newNodeAppeared, inRange: uvAiRemesh.uvInRange,
      nonZero: uvAiRemesh.uvNonZero, util: uvAiRemesh.util,
      msg: String(uvAiRemesh.msg || '').slice(0, 120)
    }));
  /* 四边面账必须报出来：6817 面 / 12424 三角这种「差得巨大」是三角化口径差，不是数错 */
  const rmTxt = String(uvAiRemesh.msg || '') + ' | ' + String(uvAiRemesh.status || '');
  check(/四边面/.test(rmTxt) && /Tripo 返回/.test(rmTxt) && /\d+\s*面/.test(rmTxt),
    '提示行报出四边面账：原 N 面 = Q 四边面 + T 三角，Tripo 返回 K 个三角',
    JSON.stringify({ msg: String(uvAiRemesh.msg || '').slice(0, 160) }));
  /* 11.23e 按钮的「没保存」检查：Tripo 生成完不点保存，导出的是旧 UV。
   * 桩返回一份**UV 与当前网格逐角相同**的 GLB —— 正确行为是当场拦下并说明原因，
   * 而不是把旧 UV 当新结果导成新对象（那正是用户遇到的现象）。 */
  const uvAiSame = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const API = window.modelDesk;
    const THREE = window.THREE;
    const out = {};
    const mb = document.querySelector('.md-pdock-b[data-md-page="material"]');
    if (mb) mb.click();
    await sleep(500);

    const mesh = API.__debug().mesh;
    const nodesBefore = API.getDocument().nodes.filter(n => n.type === 'mesh').length;
    const undoBefore = API.getState().undo;

    /* 逐角照抄当前 UV：等价于「Tripo 把原模型原样吐回来」 */
    const off = mesh.faceOffsets, fi = mesh.faceIndices, P = mesh.positions, UV = mesh.uvs;
    const pos = [], uv = [];
    for (let f = 0; f < off.length - 1; f++) {
      const a0 = off[f] | 0, b0 = off[f + 1] | 0;
      for (let c = a0 + 1; c + 1 < b0; c++) {
        for (const ci of [a0, c, c + 1]) {
          const vi = fi[ci];
          pos.push(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2]);
          uv.push(UV[ci * 2], UV[ci * 2 + 1]);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
    const glb = await new Promise((res2, rej) => new THREE.GLTFExporter().parse(root, res2, rej, { binary: true }));
    const url = await new Promise(res2 => {
      const fr = new FileReader();
      fr.onload = () => res2(fr.result);
      fr.readAsDataURL(new Blob([glb], { type: 'model/gltf-binary' }));
    });

    const savedFn = window.wfTripoWebUv;
    const savedRetry = window.wfTripoWebUvRetry;
    const savedDesk = window.openagiDesktop;
    window.openagiDesktop = Object.assign({}, savedDesk || {}, {
      assetPut: async o => ({ ok: true, asset: { id: 'uv-asset-3', name: o.name } }),
      assetRead: async () => ({ ok: true, dataURL: url }),
      assetList: async () => ({ ok: true, assets: [] }),
      assetThumb: async () => ({ ok: false })
    });
    window.wfTripoWebUv = async () => {
      out.calls = (out.calls || 0) + 1;
      return { url: url, file: 'x.glb', size: glb.byteLength };
    };
    /* 第 2、3 次走「免费重试」：同一任务里重来，不重新上传 */
    window.wfTripoWebUvRetry = async () => {
      out.retries = (out.retries || 0) + 1;
      return { url: url, file: 'x.glb', size: glb.byteLength };
    };

    const btn = document.getElementById('mdUvAiBtn');
    btn.click();
    for (let i = 0; i < 80; i++) {
      await sleep(180);
      if (!document.getElementById('mdUvAiBtn').disabled &&
        (document.getElementById('mdUvAiMsg').textContent || '').trim()) break;
    }
    await sleep(500);

    out.msg = document.getElementById('mdUvAiMsg').textContent.trim();
    out.status = (document.getElementById('mdStatus') || {}).textContent || '';
    out.nodesBefore = nodesBefore;
    out.nodesAfter = API.getDocument().nodes.filter(n => n.type === 'mesh').length;
    out.undoDelta = API.getState().undo - undoBefore;
    window.wfTripoWebUv = savedFn;
    window.wfTripoWebUvRetry = savedRetry;
    window.openagiDesktop = savedDesk;
    return out;
  });
  const sameTxt = String(uvAiSame.msg || '') + ' | ' + String(uvAiSame.status || '');
  check(/保存/.test(sameTxt) && /旧 UV/.test(sameTxt) && uvAiSame.calls === 1 &&
    uvAiSame.retries === 2 &&
    uvAiSame.nodesAfter === uvAiSame.nodesBefore && uvAiSame.undoDelta === 0,
    'UV 与原来一致时用满 3 次机会（1 次生成 + 2 次免费重试），仍拿回旧 UV 就停下：不改对象、不导新对象',
    JSON.stringify({
      msg: uvAiSame.msg, status: String(uvAiSame.status).slice(0, 110),
      calls: uvAiSame.calls, retries: uvAiSame.retries,
      nodes: uvAiSame.nodesBefore + '->' + uvAiSame.nodesAfter, undo: uvAiSame.undoDelta
    }));
  /* 11.23f 相似变换对齐的直测：已知旋转角 + 已知缩放，看能不能反解回来。
   * 为什么不用文档里的对象测：对称体（立方体有 24 个旋转对称、球有无穷多个）上
   * 任何旋转都「等价」，对齐到等价姿态残差照样是 0，测不出旋转对不对。
   * 这里用固定种子的不对称面片云。 */
  const uvAlign = await page.evaluate(() => {
    const API = window.modelDesk;
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const tris = [];
    for (let i = 0; i < 240; i++) {
      const cx = rnd() * 2 - 1, cy = rnd() * 1.4 - 0.7, cz = rnd() * 0.9 - 0.45;
      const r = 0.06 + rnd() * 0.03;
      const p = [0, 1, 2].map(() => {
        const a = rnd() * Math.PI * 2, b = rnd() * Math.PI;
        return [
          cx + r * Math.sin(b) * Math.cos(a),
          cy + r * Math.sin(b) * Math.sin(a),
          cz + r * Math.cos(b)
        ];
      });
      tris.push({ p: p, uv: null, corners: null });
    }
    const AX = [0.3, 0.8, 0.5];
    const al = Math.sqrt(AX[0] * AX[0] + AX[1] * AX[1] + AX[2] * AX[2]);
    const a = [AX[0] / al, AX[1] / al, AX[2] / al];
    const th = 37 * Math.PI / 180, ct = Math.cos(th), st = Math.sin(th), vt = 1 - ct;
    const R = [
      [ct + a[0] * a[0] * vt, a[0] * a[1] * vt - a[2] * st, a[0] * a[2] * vt + a[1] * st],
      [a[1] * a[0] * vt + a[2] * st, ct + a[1] * a[1] * vt, a[1] * a[2] * vt - a[0] * st],
      [a[2] * a[0] * vt - a[1] * st, a[2] * a[1] * vt + a[0] * st, ct + a[2] * a[2] * vt]
    ];
    const SC = 0.63, T = [12.5, -3.25, 7.75];
    const moved = tris.map(t => ({
      p: t.p.map(q => {
        const x = q[0] * SC, y = q[1] * SC, z = q[2] * SC;
        return [
          R[0][0] * x + R[0][1] * y + R[0][2] * z + T[0],
          R[1][0] * x + R[1][1] * y + R[1][2] * z + T[1],
          R[2][0] * x + R[2][1] * y + R[2][2] * z + T[2]
        ];
      }),
      uv: null, corners: null
    }));
    const res = API.__debug().uvAiAlignForTest(moved, tris);
    return {
      ok: res.ok, why: res.why || '',
      scale: res.scale, angle: res.angleDeg, rms: res.rms, iters: res.iters
    };
  });
  /* moved→tris 是逆变换，所以尺度应为 1/0.63 ≈ 1.587，角度 37°（acos 只给幅值） */
  check(uvAlign.ok && Math.abs(uvAlign.scale - 1 / 0.63) < 0.05 &&
    Math.abs(uvAlign.angle - 37) < 2 && uvAlign.rms < 0.02,
    '相似变换对齐能反解已知变换：绕任意轴 37°、缩放 0.63、平移 —— 尺度与角度都回到真值，残差 < 2%',
    JSON.stringify({
      scale: uvAlign.scale, expectScale: +(1 / 0.63).toFixed(3),
      angle: uvAlign.angle, rms: uvAlign.rms, iters: uvAlign.iters, why: uvAlign.why
    }));

  check(errors.length === 0, '打开与操作期间无 pageerror', errors.slice(0, 3).join(' | '));

  await browser.close();
  RUN.finish(fails ? ['失败 ' + fails + ' 项'] : []);
  console.log(fails ? '\n❌ 失败 ' + fails + ' 项' : '\n✅ 全部通过');
  process.exit(fails ? 1 : 0);
})();

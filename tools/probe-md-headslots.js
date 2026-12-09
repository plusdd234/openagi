'use strict';
/* 探针：头模与别的对象共存时，皮肤 / 眼睛两组材质各归各槽，导出不夹带运行时材质
 * 用法：node tools/probe-md-headslots.js
 *
 * 守两个回归（2026-12-09 修）：
 *
 *   A. 槽位撞车。头模自带 0、1 两组（FaceSurface 不透明 / FaceEyes 透明叠层）。新文档里
 *      立方体占着 0 号槽，isolateMeshSlots 给撞车的 0 号新分配的下标正好是 1，与头模自己
 *      还没落进文档的 1 号并成一个槽：两组合成一组，整颗头按「透明、不写深度」渲染，
 *      藏在皮肤下面的特效片（螺旋眼 / 黑线 / 舌头）全部透出来；导出的 GLB 里整颗头也是
 *      一个 BLEND 材质。fitGroupMaterials 还按「组号 = 材质号」套开关，槽一挪就套错。
 *
 *   B. 导出夹带。mesh.userData.mdGaze / mdShape 存着材质对象，GLTFExporter 把 userData
 *      整个序列化进 node.extras，脸部贴图被重复内嵌 4–6 份（3–4 MB）。
 *
 * 判据全部读文档 / three 对象 / GLB 结构，不看截图：
 *   ① 头模的面分属两个不同的槽，且皮肤槽 < 眼睛槽（顺序不变）；面数与组件源的两组一致；
 *   ② 皮肤那组的材质不透明 + 写深度，眼睛那组透明 + 不写深度；
 *   ③ 立方体仍在 0 号槽，材质没被头模的开关波及；
 *   ④ 空场景（先删立方体）下行为与原来一致：两组落在 0、1；
 *   ⑤ 导出的 GLB 里头模是两个 primitive（不透明 + BLEND），贴图只有一份；
 *   ⑥ GLB 的 JSON 块里没有夹带材质（node.extras 不含 mdGaze / mdShape，JSON 块 < 1 MB）；
 *   ⑦ 运行时仍读得到 userData.mdShape / mdGaze（捏脸、视线不受影响）。
 */
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const path = require('path');
const { createRun } = require('./probe-run');

const RUN = createRun('probe-md-headslots');
const ROOT = path.resolve(__dirname, '..');

let fails = 0;
const check = (ok, name, extra) => {
  console.log((ok ? ' ✅ ' : ' ❌ ') + name + (extra ? ' · ' + extra : ''));
  if (!ok) fails++;
};

/* 页面里取证：头模 / 立方体的槽分布、渲染材质开关、导出结构 */
async function inspect(page) {
  return page.evaluate(async () => {
    const md = window.modelDesk, S = window.SeedModel.Scene;
    const d = md.getDocument();
    const head = d.nodes.find((n) => n.comp && n.comp.id === 'lumen-head');
    const cube = d.nodes.find((n) => !n.comp);
    const hist = (mesh) => {
      const h = {};
      for (const s of mesh.faceSlots) h[s] = (h[s] || 0) + 1;
      return h;
    };
    const solidOf = (id) => {
      let hit = null;
      md.__debug().pivots[id].traverse((o) => { if (!hit && o.isMesh && o.userData.mdPart === 'solid') hit = o; });
      return hit;
    };
    const flags = (o) => (Array.isArray(o.material) ? o.material : [o.material])
      .map((m) => ({ transparent: !!m.transparent, depthWrite: !!m.depthWrite }));
    const hs = solidOf(head.id);
    const src = window.MDLumenBridge.component.buildGeometry(window.MDLumenBridge.component.paramsOf('standard'));
    const out = {
      headSlots: hist(S.getMesh(d, head)),
      headGroups: hs.geometry.groups.map((g) => ({ count: g.count, mat: g.materialIndex })),
      headMats: flags(hs),
      srcGroups: src.groups.map((g) => ({ count: g.count, mat: g.materialIndex })),
      runtime: {
        shape: !!(hs.userData.mdShape && hs.userData.mdShape.uni && hs.userData.mdShape.mats),
        gaze: !!(hs.userData.mdGaze && hs.userData.mdGaze.mats),
        enumerable: Object.keys(hs.userData).filter((k) => k === 'mdShape' || k === 'mdGaze')
      }
    };
    if (src.dispose) src.dispose();
    if (cube) {
      out.cubeSlots = hist(S.getMesh(d, cube));
      out.cubeMats = flags(solidOf(cube.id));
    }
    const b = await md.exportBytes();
    const dv = new DataView(b);
    const len = dv.getUint32(12, true);
    const j = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 20, len)));
    const headMesh = (j.meshes || []).find((m) => m.primitives.some((p) => (p.targets || []).length > 0));
    out.glb = {
      bytes: b.byteLength,
      jsonBytes: len,
      images: (j.images || []).length,
      headPrims: headMesh ? headMesh.primitives.map((p) => {
        const m = j.materials[p.material] || {};
        return { blend: m.alphaMode === 'BLEND', tex: !!(m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorTexture) };
      }) : [],
      leaked: (j.nodes || []).some((n) => n.extras && (n.extras.mdGaze || n.extras.mdShape))
    };
    return out;
  });
}

async function addHead(page) {
  await page.evaluate(async () => {
    const md = window.modelDesk;
    md.openComponent();
    await new Promise((r) => setTimeout(r, 2500));
    md.addComponent();
    for (let i = 0; i < 120; i++) {
      if (md.getDocument().nodes.some((n) => n.comp)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    md.closeOverlay();
  });
  await page.waitForTimeout(1000);
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href + '?nostore=1', { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} window.openDeskApp('modeldesk'); });
  await page.waitForFunction(() => !!(window.modelDesk && window.modelDesk.getDocument && window.modelDesk.getDocument()), null, { timeout: 45000 });
  await page.waitForTimeout(800);

  /* ---------- 立方体 + 头模（默认流程，出问题的那条路） ---------- */
  await addHead(page);
  const a = await inspect(page);
  const slots = Object.keys(a.headSlots).map(Number).sort((x, y) => x - y);
  const skinTris = a.srcGroups[0].count / 3, eyeTris = a.srcGroups[1].count / 3;
  check(slots.length === 2, '① 头模的面分属两个槽（没有并成一组）', JSON.stringify(a.headSlots));
  check(a.headGroups.length === 2 && a.headGroups[0].count === a.srcGroups[0].count &&
    a.headGroups[1].count === a.srcGroups[1].count && a.headGroups[0].mat < a.headGroups[1].mat,
    '①b 渲染几何两组的三角数与组件源一致（皮肤 ' + skinTris + ' / 眼睛 ' + eyeTris + '），皮肤槽在前',
    JSON.stringify(a.headGroups));
  const skinMat = a.headGroups.length === 2 ? a.headMats[a.headGroups[0].mat] : null;
  const eyeMat = a.headGroups.length === 2 ? a.headMats[a.headGroups[1].mat] : null;
  check(!!skinMat && !skinMat.transparent && skinMat.depthWrite, '② 皮肤材质不透明 + 写深度', JSON.stringify(skinMat));
  check(!!eyeMat && eyeMat.transparent && !eyeMat.depthWrite, '②b 眼睛材质透明 + 不写深度', JSON.stringify(eyeMat));
  check(JSON.stringify(a.cubeSlots) === '{"0":6}' && a.cubeMats[0] && !a.cubeMats[0].transparent && a.cubeMats[0].depthWrite,
    '③ 立方体仍在 0 号槽，材质不受头模波及', JSON.stringify(a.cubeSlots));
  check(a.glb.headPrims.length === 2 && !a.glb.headPrims[0].blend && a.glb.headPrims[1].blend && a.glb.images === 1,
    '⑤ 导出：头模两个 primitive（不透明 + BLEND），贴图一份', JSON.stringify(a.glb.headPrims) + ' · images ' + a.glb.images);
  check(!a.glb.leaked && a.glb.jsonBytes < 1024 * 1024,
    '⑥ 导出的 JSON 块没有夹带运行时材质', 'JSON ' + Math.round(a.glb.jsonBytes / 1024) + ' KB · 文件 ' + Math.round(a.glb.bytes / 1024) + ' KB');
  check(a.runtime.shape && a.runtime.gaze && a.runtime.enumerable.length === 0,
    '⑦ 运行时仍读得到 mdShape / mdGaze（不可枚举，不进序列化）', JSON.stringify(a.runtime));

  /* ---------- 空场景 + 头模（原本就正确的那条路，不能被改坏） ---------- */
  await page.evaluate(() => {
    const md = window.modelDesk;
    md.newDocument();
    md.selectNodeById(md.getDocument().nodes[0].id);
    const b = document.createElement('button');
    b.hidden = true;
    b.setAttribute('data-mdcmd', 'del');
    document.getElementById('modelDeskHost').appendChild(b);
    b.click();
    b.remove();
  });
  await page.waitForTimeout(400);
  const empty = await page.evaluate(() => window.modelDesk.getDocument().nodes.length);
  await addHead(page);
  const e = await inspect(page);
  check(empty === 0 && JSON.stringify(Object.keys(e.headSlots)) === '["0","1"]' &&
    e.headMats[0] && !e.headMats[0].transparent && e.headMats[1] && e.headMats[1].transparent,
    '④ 空场景下两组仍落在 0、1（与修复前一致）', JSON.stringify(e.headSlots));
  check(e.glb.headPrims.length === 2 && !e.glb.leaked, '④b 空场景导出同样是两个 primitive、无夹带');

  await browser.close();
  console.log('\n' + (fails ? '❌ ' + fails + ' 条失败' : '✅ 全部通过') + ' · ' + RUN.dir);
  RUN.finish(fails ? ['fail'] : []);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('PROBE FAIL', e); process.exit(1); });

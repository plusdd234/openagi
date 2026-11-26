'use strict';
/* 探针：建模 App 的「关卡系统」（对标 Unreal World / Level）
 * 用法：node tools/probe-md-levels.js
 *
 * 判据（全部数据级，不看截图）：
 *  ① Scene API：建/重命名/移入移出/归属查询/显隐联动 node.visible/删关回主关卡。
 *     任何操作都不丢节点与网格数据。
 *  ② 持久化：toSeedModel 带 levels；老文档（无 levels）normalize 后 = []；
 *     GLB 保存（injectSeedModel）→ readSeedModel → validate 往返后 levels 逐字段一致。
 *  ③ 单关导出：exportBytes({levelId}) 只含该关对象；全文档导出不受影响。
 *  ④ 锁定：lockedNodeIds 正确；锁定关卡对象在 applyNodeSelection 总闸被拒（不可选中）。
 *  ⑤ UI：大纲「关卡」页签渲染出关卡行与操作按钮。
 */
const { pathToFileURL } = require('url');
const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { createRun } = require('./probe-run');

const RUN = createRun('probe-md-levels');
const ROOT = path.resolve(__dirname, '..');

let fails = 0;
const step = (m) => { try { fs.appendFileSync(path.join(ROOT, '.workbuddy', 'runs', 'levels-steps.log'), m + '\n'); } catch (e) {} };
const check = (ok, name, extra) => {
  console.log((ok ? ' ✅ ' : ' ❌ ') + name + (extra ? ' · ' + extra : ''));
  if (!ok) fails++;
};

(async () => {
  const errors = [];
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => errors.push('PAGEERR ' + (e && e.message)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text()); });

  await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href + '?nostore=1', { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} window.openDeskApp('modeldesk'); });
  await page.waitForFunction(() => !!(window.modelDesk && window.modelDesk.getDocument && window.modelDesk.getDocument()), null, { timeout: 45000 });
  await page.waitForTimeout(600);

  step('T1 begin');
  /* ---------- ① Scene API ---------- */
  const api = await page.evaluate(() => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    const out = {};
    /* 场景基线：默认对象（立方体）+ 一个新球 */
    out.nodeCount0 = doc.nodes.length;
    const ids = doc.nodes.map((n) => n.id);

    /* 老文档语义：无 levels 字段 = 全部在主关卡 */
    out.oldDocLevels = (doc.levels || []).length;
    out.mainIds = S.levelNodeIds(doc, 'main').length;

    const lvA = S.levelCreate(doc, '场景A');
    const lvB = S.levelCreate(doc, '场景B');
    out.created = [lvA.name, lvB.name];
    out.lvAId = lvA.id;
    out.lvBId = lvB.id;
    /* 两个关卡的 id 必须不同（同毫秒连建时 Date.now 相同，序号必须模块级递增） */
    out.idsUnique = lvA.id !== lvB.id;
    /* 重名自动顺延 */
    const lvB2 = S.levelCreate(doc, '场景B');
    out.dupName = lvB2.name;

    S.levelAssign(doc, lvA.id, [ids[0]]);
    S.levelAssign(doc, lvB.id, ids.slice(1));
    out.nodeLv0 = S.nodeLevelId(doc, ids[0]);
    out.nodeLv1 = ids[1] ? S.nodeLevelId(doc, ids[1]) : null;
    /* 再移入 A = 自动从 B 摘除（一个节点只归一关） */
    if (ids[1]) {
      S.levelAssign(doc, lvA.id, [ids[1]]);
      out.nodeLv1After = S.nodeLevelId(doc, ids[1]);
      out.lvBCount = S.levelById(doc, lvB.id).nodes.length;
    }
    out.lvANodes = S.levelNodeIds(doc, lvA.id).length;
    out.mainAfter = S.levelNodeIds(doc, 'main').length;
    /* 显隐联动 */
    S.levelSetVisible(doc, lvA.id, false);
    out.node0Visible = doc.nodes[0].visible === false;
    S.levelSetVisible(doc, lvA.id, true);
    out.node0Restored = doc.nodes[0].visible !== false;
    /* 锁定清单 */
    lvA.locked = true;
    out.lockedIds = S.lockedNodeIds(doc).indexOf(ids[0]) >= 0;
    lvA.locked = false;
    /* 删关回主关卡（不丢节点） */
    const cnt0 = doc.nodes.length;
    const back = S.levelDelete(doc, lvA.id);
    out.deleteBack = back;
    out.nodeCountAfterDelete = doc.nodes.length;
    out.countKept = cnt0 === doc.nodes.length;
    out.node0MainAfter = S.nodeLevelId(doc, ids[0]);
    S.levelDelete(doc, lvB.id);
    S.levelDelete(doc, lvB2.id);
    out.levelsCleared = S.levelsOf(doc).length === 0;
    return out;
  });

  check(api.nodeCount0 >= 1, '①a 场景基线有对象（' + api.nodeCount0 + ' 个）');
  check(api.oldDocLevels === 0 && api.mainIds === api.nodeCount0,
    '①b 老文档语义：无 levels = 全部在主关卡');
  check(api.created[0] === '场景A' && api.created[1] === '场景B' && /^场景B/.test(api.dupName),
    '①c 建 / 重名顺延（' + api.dupName + '）');
  check(api.idsUnique === true, '①c2 同毫秒连建的两关 id 不撞车');
  check(api.nodeLv0 === api.lvAId && (api.nodeLv1 === null || api.nodeLv1 === api.lvBId),
    '①d 移入后归属正确（node0=场景A / 其余=场景B）');
  check(api.lvANodes === api.nodeCount0, '①e 再移入自动摘除旧关（A 有 ' + api.lvANodes + ' 个）');
  check(api.node0Visible === true && api.node0Restored === true,
    '①f 关卡显隐批量联动 node.visible，恢复无损');
  check(api.lockedIds === true, '①g lockedNodeIds 返回锁定关卡的对象');
  check(api.countKept === true && api.deleteBack >= 1 && api.node0MainAfter === 'main',
    '①h 删关：' + api.deleteBack + ' 个对象回主关卡，节点数不变（' + api.nodeCountAfterDelete + '）');
  check(api.levelsCleared === true, '①i 关卡清空后 levels=[]');

  step('T2 begin');
  /* ---------- ② 持久化 round-trip ---------- */
  const rt = await page.evaluate(async () => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    /* 加个头模组件（带 comp.params）验证复杂数据也走 round-trip */
    const lv1 = S.levelCreate(doc, '角色');
    const lv2 = S.levelCreate(doc, '道具');
    const ids = doc.nodes.map((n) => n.id);
    S.levelAssign(doc, lv1.id, [ids[0]]);
    S.levelAssign(doc, lv2.id, ids.slice(1));
    lv2.locked = true;
    S.levelSetVisible(doc, lv2.id, false);
    /* 走保存同款管线：toSeedModel → injectSeedModel → readSeedModel → validate */
    const docJson = S.toSeedModel(doc);
    const b = await window.modelDesk.exportBytes();
    const withExtras = SeedGLB.injectSeedModel(b, docJson);
    const dataURL = SeedGLB.toDataURL(withExtras);
    const raw = SeedGLB.readSeedModel(SeedGLB.fromDataURL(dataURL));
    const v = S.validate(raw);
    const out = { ok: v.ok, err: v.errors };
    if (v.ok) {
      const d2 = v.doc;
      out.levels = (d2.levels || []).map((lv) => ({
        name: lv.name, n: lv.nodes.length, visible: lv.visible, locked: lv.locked
      }));
      /* 悬空引用清理：加一个节点入关、删掉它，关卡清单跟着缩 */
      S.addMeshNode(d2, { name: '临时对象', mesh: SeedModel.Mesh.fromBufferGeometry(new THREE.BoxGeometry(0.2, 0.2, 0.2), { slot: 0 }) });
      const tmpId = d2.nodes[d2.nodes.length - 1].id;
      S.levelAssign(d2, lv2.id, [tmpId]);
      out.beforeRemove = S.levelById(d2, lv2.id).nodes.length;
      S.removeNode(d2, tmpId);
      out.afterRemove = S.levelById(d2, lv2.id).nodes.length;
    }
    /* 老文档（无 levels）读入 = [] */
    const oldRaw = JSON.parse(JSON.stringify(docJson));
    delete oldRaw.levels;
    const vOld = S.validate(oldRaw);
    out.oldLevels = vOld.ok ? (vOld.doc.levels || []).length : -1;
    return out;
  });
  check(rt.ok === true, '②a GLB round-trip 后 validate 通过', Array.isArray(rt.err) ? rt.err[0] : '');
  check(Array.isArray(rt.levels) && rt.levels.length === 2 &&
    rt.levels[0].name === '角色' && rt.levels[0].visible === true && rt.levels[1].locked === true && rt.levels[1].visible === false,
    '②b levels 逐字段往返一致（' + JSON.stringify(rt.levels) + '）');
  check(rt.afterRemove === 0 && rt.beforeRemove === 1,
    '②c 删节点后关卡悬空引用被清（' + rt.beforeRemove + ' → ' + rt.afterRemove + '）');
  check(rt.oldLevels === 0, '②d 老文档（无 levels）读入 = []');

  step('T3 begin');
  /* ---------- ③ 单关导出 ---------- */
  const lvExp = await page.evaluate(async () => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    const ids = doc.nodes.map((n) => n.id);
    /* 场景至少两个对象：立方体留在主关，第二个对象进「导出关」——
     * 过滤生效的判据是「导出的 GLB 少了对象」，单对象场景测不出过滤。 */
    const mesh2 = SeedModel.Mesh.fromBufferGeometry(new THREE.BoxGeometry(0.3, 0.4, 0.5), { slot: 0 });
    S.addMeshNode(doc, { name: '第二对象', mesh: mesh2 });
    window.modelDesk.reselect();
    const ids2 = doc.nodes.map((n) => n.id);
    const lv = S.levelCreate(doc, '导出关');
    S.levelAssign(doc, lv.id, [ids2[1]]);
    const prodAll = await window.modelDesk.exportLevelBytes(null);
    const prodLv = await window.modelDesk.exportLevelBytes(lv.id);
    const loader = new THREE.GLTFLoader();
    const gAll = await loader.parseAsync(prodAll.buffer, '');
    const gLv = await loader.parseAsync(prodLv.buffer, '');
    function meshesOf(g) {
      const out = [];
      g.scene.traverse((o) => { if (o.isMesh) out.push(o.name); });
      return out.length;
    }
    const raw = prodLv.docJson;
    const vLv = S.validate(raw);
    return {
      allMeshes: meshesOf(gAll),
      lvMeshes: meshesOf(gLv),
      seedName: raw.name || '',
      seedNodeCount: vLv.ok ? vLv.doc.nodes.length : -1,
      seedLvCount: vLv.ok ? S.levelsOf(vLv.doc).length : -1,
      seedLvName: vLv.ok && S.levelsOf(vLv.doc)[0] ? S.levelsOf(vLv.doc)[0].name : ''
    };
  });
  check(lvExp.lvMeshes >= 1 && lvExp.lvMeshes < lvExp.allMeshes,
    '③a 单关导出只含该关对象（' + lvExp.lvMeshes + ' < 全文档 ' + lvExp.allMeshes + '）');
  check(/_导出关$/.test(lvExp.seedName), '③b 单关 GLB 的文档名带关卡名（' + lvExp.seedName + '）');
  check(lvExp.seedNodeCount === 1 && lvExp.seedLvCount === 1 && lvExp.seedLvName === '导出关',
    '③c 单关 seedModel 只带该关节点与该关 levels（' + lvExp.seedNodeCount + ' 节点 / levels=' + lvExp.seedLvName + '）');

  step('T3.5 begin');
  /* ---------- ③.5 保存关卡到资产库 + 内容浏览器筛 / 置于 ---------- */
  const savedLv = await page.evaluate(async () => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    const lv = S.levelsOf(doc).filter((x) => x.name === '导出关')[0];
    const puts = [];
    const listing = [];
    const waitFor = async (fn, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 2000)) {
        if (fn()) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      return false;
    };
    /* 模拟桌面资产桥：入库内容记下来，列表里同时放一个普通模型和一个关卡 */
    window.openagiDesktop = {
      assetPut: async (o) => {
        puts.push(o);
        listing.length = 0;
        listing.push({
          id: o.id, kind: o.kind, ext: o.ext, name: o.name,
          updated: Date.now(), size: 900,
          level: o.meta.level, levelName: o.meta.levelName, nodeCount: o.meta.nodeCount
        });
        return { ok: true, asset: { id: o.id, kind: o.kind, ext: o.ext, name: o.name } };
      },
      assetList: async () => ({
        assets: [{ id: 'model-x', kind: 'model', ext: 'glb', name: '普通模型.glb', updated: 1, size: 500 }].concat(listing)
      }),
      assetRead: async () => ({ ok: true, dataURL: puts[0] ? puts[0].data : '' })
    };
    const first = await window.modelDesk.saveLevel(lv.id);
    const assetId = lv.assetId;
    const again = await window.modelDesk.saveLevel(lv.id);
    /* 打开内容浏览器（保存关卡会自动展开到「关卡」筛，先切回「全部」再数） */
    document.querySelector('[data-md-dock="refresh"]').click();
    document.querySelector('[data-md-cbf="all"]').click();
    await waitFor(() => document.querySelectorAll('#mdDockBody .md-cb-card').length >= 2);
    const cardsAll = document.querySelectorAll('#mdDockBody .md-cb-card').length;
    const levelCard = document.querySelector('#mdDockBody .md-cb-card.md-cb-level');
    const levelBadge = levelCard ? levelCard.querySelector('.md-cb-kind') : null;
    /* 类型筛选：关卡 / 模型 / 全部 */
    document.querySelector('[data-md-cbf="level"]').click();
    await new Promise((r) => setTimeout(r, 40));
    const cardsLevel = document.querySelectorAll('#mdDockBody .md-cb-card').length;
    document.querySelector('[data-md-cbf="model"]').click();
    await new Promise((r) => setTimeout(r, 40));
    const cardsModel = document.querySelectorAll('#mdDockBody .md-cb-card').length;
    /* 名称搜索（先切回「全部」，否则模型筛会挡住关卡资产） */
    document.querySelector('[data-md-cbf="all"]').click();
    const si = document.getElementById('mdDockSearch');
    si.value = '导出关';
    si.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 40));
    const cardsSearch = document.querySelectorAll('#mdDockBody .md-cb-card').length;
    si.value = '';
    si.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-md-cbf="level"]').click();
    await new Promise((r) => setTimeout(r, 40));
    /* 置于关卡：应追加 1 个对象，并归入「导出关 2」（同名自动加序号） */
    const beforeNodes = doc.nodes.length;
    const beforeLevels = S.levelsOf(doc).length;
    const placeBtn = document.querySelector('#mdDockBody [data-md-cb-place]');
    if (placeBtn) placeBtn.click();
    await waitFor(() => doc.nodes.length === beforeNodes + 1, 4000);
    const afterNodes = doc.nodes.length;
    const afterLevels = S.levelsOf(doc).length;
    const placedLv = S.levelsOf(doc).filter((x) => /^导出关 2$/.test(x.name))[0];
    const placedLvNodes = placedLv ? placedLv.nodes.length : -1;
    const placedNodeLevel = afterNodes > beforeNodes
      ? S.nodeLevelId(doc, doc.nodes[doc.nodes.length - 1].id) : '';
    /* 处置完撤销，后面的测试用干净的文档 */
    window.modelDesk.undo();
    await new Promise((r) => setTimeout(r, 60));
    const undoneNodes = doc.nodes.length;
    const undoneLevels = S.levelsOf(doc).length;
    /* 保存内容本身的校验：extras 里关卡只含 1 个对象，assetId 与关卡上记的一致 */
    let inGlb = null;
    try {
      const raw = SeedGLB.readSeedModel(SeedGLB.fromDataURL(puts[0].data));
      inGlb = {
        nodes: (raw.nodes || []).length,
        levels: (raw.levels || []).length,
        assetId: raw.levels && raw.levels[0] ? raw.levels[0].assetId : '',
        name: raw.name || ''
      };
    } catch (e) { inGlb = { err: String(e && e.message || e) }; }
    return {
      firstOk: !!first.ok, againOk: !!again.ok,
      sameId: puts[0] && puts[1] && puts[0].id === puts[1].id,
      assetIdKept: assetId && lv.assetId === assetId,
      put: puts[0] ? {
        kind: puts[0].kind, ext: puts[0].ext, name: puts[0].name,
        source: puts[0].source, meta: puts[0].meta
      } : null,
      inGlb, cardsAll,
      hasLevelCard: !!levelCard,
      badge: levelBadge ? levelBadge.textContent : '',
      cardsLevel, cardsModel, cardsSearch,
      added: afterNodes - beforeNodes,
      levelsBefore: beforeLevels, levelsAfter: afterLevels,
      placedLvNodes, placedNodeLevel,
      undoneNodes, undoneLevels, beforeNodes
    };
  });
  check(savedLv.firstOk && savedLv.againOk && savedLv.sameId && savedLv.assetIdKept,
    '③.5a 保存关卡进资产库：重复保存覆盖同一份（id 不变）', JSON.stringify({
      id: savedLv.put && savedLv.put.name, same: savedLv.sameId, kept: savedLv.assetIdKept
    }));
  check(savedLv.put && savedLv.put.kind === 'model' && savedLv.put.ext === 'glb' &&
    /_导出关\.glb$/.test(savedLv.put.name || '') &&
    savedLv.put.source === 'modeldesk-level' &&
    savedLv.put.meta && savedLv.put.meta.level === 1 &&
    savedLv.put.meta.levelName === '导出关' && savedLv.put.meta.nodeCount === 1,
    '③.5b 关卡资产打标 level / levelName / sceneId / nodeCount', JSON.stringify(savedLv.put && savedLv.put.meta));
  check(savedLv.inGlb && !savedLv.inGlb.err && savedLv.inGlb.nodes === 1 &&
    savedLv.inGlb.levels === 1 && !!savedLv.inGlb.assetId,
    '③.5c 关卡 GLB 的 extras 只含该关对象，并带回关卡 assetId', JSON.stringify(savedLv.inGlb));
  check(savedLv.cardsAll === 2 && savedLv.hasLevelCard && /关卡/.test(savedLv.badge),
    '③.5d 内容浏览器混列模型与关卡，关卡卡片带「关卡」徽标', JSON.stringify({
      all: savedLv.cardsAll, badge: savedLv.badge
    }));
  check(savedLv.cardsLevel === 1 && savedLv.cardsModel === 1 && savedLv.cardsSearch === 1,
    '③.5e 内容浏览器按类型 / 名称筛选正确', JSON.stringify({
      level: savedLv.cardsLevel, model: savedLv.cardsModel, search: savedLv.cardsSearch
    }));
  check(savedLv.added === 1 && savedLv.levelsAfter === savedLv.levelsBefore + 1 &&
    savedLv.placedLvNodes === 1 && !!savedLv.placedNodeLevel,
    '③.5f 置入关卡：对象追加并归入新关卡（同名自动编号）', JSON.stringify({
      added: savedLv.added, levels: savedLv.levelsBefore + '→' + savedLv.levelsAfter,
      lvNodes: savedLv.placedLvNodes
    }));
  check(savedLv.undoneNodes === savedLv.beforeNodes && savedLv.undoneLevels === savedLv.levelsBefore,
    '③.5g 置入关卡整条可撤销（对象与关卡一起回退）', JSON.stringify({
      nodes: savedLv.undoneNodes, levels: savedLv.undoneLevels
    }));

  step('T3.6 begin');
  /* ---------- ③.6 文件菜单 → 保存关卡 ---------- */
  const menuSave = await page.evaluate(async () => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    const lv = S.levelsOf(doc).filter((x) => x.name === '导出关')[0];
    /* 关卡面板选中这一关 = 设为目标关 */
    document.querySelector('[data-md-otab="levels"]').click();
    await new Promise((r) => setTimeout(r, 60));
    const pick = document.querySelector('[data-md-lv="pick"][data-md-lvid="' + lv.id + '"]');
    if (pick) pick.click();
    await new Promise((r) => setTimeout(r, 60));
    /* 记录菜单触发的入库内容 */
    window.__menuPuts = [];
    window.openagiDesktop.assetPut = async (o) => {
      window.__menuPuts.push(o);
      return { ok: true, asset: { id: o.id, kind: o.kind, ext: o.ext, name: o.name } };
    };
    /* 文件 → 保存关卡 */
    const fileBtn = Array.from(document.querySelectorAll('.md-mitem[data-md-menu]'))
      .find((b) => b.textContent.trim() === '文件');
    fileBtn.click();
    const drop = document.querySelector('.md-drop:not([hidden])');
    const labels = drop ? Array.from(drop.querySelectorAll('.md-mi span')).map((x) => x.textContent.trim()) : [];
    const span = drop ? Array.from(drop.querySelectorAll('.md-mi span'))
      .find((x) => x.textContent.trim() === '保存关卡') : null;
    const item = span ? span.closest('.md-mi') : null;
    if (item) item.click(); else document.body.click();
    const t0 = Date.now();
    while (Date.now() - t0 < 3000 && !window.__menuPuts.length) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const put = window.__menuPuts[0] || null;
    return {
      labels, hasItem: !!item,
      order: labels.indexOf('保存 GLB') >= 0 && labels.indexOf('保存 GLB') < labels.indexOf('保存关卡') &&
        labels.indexOf('保存关卡') < labels.indexOf('导出到电脑…'),
      put: put ? { name: put.name, level: put.meta && put.meta.level, levelName: put.meta && put.meta.levelName } : null,
      status: window.modelDesk.getState().status
    };
  });
  check(menuSave.hasItem && menuSave.order,
    '文件菜单：保存关卡排在保存 GLB 与导出到电脑之间', JSON.stringify(menuSave.labels));
  check(!!menuSave.put && menuSave.put.level === 1 && menuSave.put.levelName === '导出关' &&
    /_导出关\.glb$/.test(menuSave.put.name || '') && /已保存关卡/.test(menuSave.status || ''),
    '文件 → 保存关卡：把目标关写入资产库', JSON.stringify({
      put: menuSave.put, status: menuSave.status
    }));

  step('T3.7 begin');
  /* ---------- ③.7 主关卡（整个场景）另存为关卡资产 ---------- */
  const sceneLevel = await page.evaluate(async () => {
    const waitFor = async (fn, ms) => {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 2500)) {
        if (fn()) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      return false;
    };
    const doc = window.modelDesk.getDocument();
    const puts = [];
    const ids = [];
    window.openagiDesktop.assetPut = async (o) => {
      ids.push(o.id);
      if (!puts.length) puts.push(o);
      return { ok: true, asset: { id: o.id, kind: o.kind, ext: o.ext, name: o.name } };
    };
    /* 列表里同时有一个普通模型、一个子关卡、以及这次另存的场景关卡 */
    window.openagiDesktop.assetList = async () => ({
      assets: [
        { id: 'model-x', kind: 'model', ext: 'glb', name: '普通模型.glb', updated: 1, size: 500 },
        { id: 'lv-1', kind: 'model', ext: 'glb', name: '场景_导出关.glb', level: 1, levelName: '导出关', nodeCount: 1, updated: 2, size: 600 },
        { id: 'scene-lvl', kind: 'model', ext: 'glb', name: '场景_关卡.glb', level: 1, levelName: '场景', nodeCount: 3, updated: 3, size: 900 }
      ]
    });
    const first = await window.modelDesk.save({ asLevel: true });
    const second = await window.modelDesk.save({ asLevel: true });
    await waitFor(() => document.querySelectorAll('#mdDockBody .md-cb-card.md-cb-level').length >= 2, 3000);
    const put = puts[0] || null;
    const levelCards = document.querySelectorAll('#mdDockBody .md-cb-card.md-cb-level').length;
    const filterOn = document.querySelector('[data-md-cbf="level"]').classList.contains('on');
    return {
      ok: !!first.ok && !!second.ok,
      stableId: ids.length === 2 && ids[0] === ids[1],
      put: put ? {
        id: put.id, name: put.name, source: put.source,
        level: put.meta && put.meta.level, levelName: put.meta && put.meta.levelName,
        sceneId: put.meta && put.meta.sceneId, nodeCount: put.meta && put.meta.nodeCount
      } : null,
      docName: doc.name,
      nodes: window.SeedModel.Scene.nodesOf(doc).length,
      levelAssetId: doc.levelAssetId || '',
      levelCards, filterOn,
      status: window.modelDesk.getState().status
    };
  });
  check(sceneLevel.ok && sceneLevel.put && sceneLevel.put.level === 1 &&
    sceneLevel.put.levelName === sceneLevel.docName &&
    /_关卡\.glb$/.test(sceneLevel.put.name || '') &&
    sceneLevel.put.nodeCount === sceneLevel.nodes &&
    sceneLevel.stableId && sceneLevel.levelAssetId === sceneLevel.put.id,
    '③.7a 主关卡另存为关卡资产：整场景 / 打 level 标 / 重复保存覆盖同一份', JSON.stringify(sceneLevel.put));
  check(sceneLevel.filterOn && sceneLevel.levelCards >= 2 && /已保存关卡/.test(sceneLevel.status || ''),
    '③.7b 保存后自动展开内容浏览器并切到「关卡」筛，新关卡立即可见', JSON.stringify({
      filter: sceneLevel.filterOn, cards: sceneLevel.levelCards, status: sceneLevel.status
    }));

  step('T4 begin');
  /* ---------- ④ 锁定过滤（选择总闸） ---------- */
  const lock = await page.evaluate(async () => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    const md = window.modelDesk;
    const ids = doc.nodes.map((n) => n.id);
    const lv = S.levelCreate(doc, '锁定关');
    S.levelAssign(doc, lv.id, [ids[0]]);
    lv.locked = true;
    /* 走真实选择入口（视口 / 大纲 / 全选都过它） */
    md.reselect();
    const r1 = md.selectNodeById(ids[0], 'replace');
    const st1 = (window.modelDesk.__debug().doc.selection || {});
    const sel1 = JSON.stringify(st1);
    /* 解锁后可选中 */
    lv.locked = false;
    md.selectNodeById(ids[0], 'replace');
    const sel2 = JSON.stringify(window.modelDesk.__debug().doc.selection || {});
    S.levelDelete(doc, lv.id);
    return { r1, sel1, sel2, changed: sel1 !== sel2 };
  });
  check(lock.changed === true, '④a 锁定关卡对象选择被总闸拒绝，解锁后可选中');

  step('T5 begin');
  /* ---------- ⑤ UI 渲染 ---------- */
  const ui = await page.evaluate(async () => {
    const S = SeedModel.Scene;
    const doc = window.modelDesk.getDocument();
    const lv = S.levelCreate(doc, '界面关');
    S.levelAssign(doc, lv.id, [doc.nodes[0].id]);
    document.querySelectorAll('[data-md-otab]').forEach((b) => {
      if (b.dataset.mdOtab === 'levels') b.click();
    });
    await new Promise((res) => setTimeout(res, 120));
    const list = document.querySelector('#mdOutlineList');
    const html = list ? list.innerHTML : '';
    return {
      hasRow: html.indexOf('界面关') >= 0,
      hasBtns: html.indexOf('data-md-lv="vis"') >= 0 && html.indexOf('data-md-lv="lock"') >= 0 &&
        html.indexOf('data-md-lv="delete"') >= 0 && html.indexOf('data-md-lv="export"') >= 0 &&
        html.indexOf('data-md-lv="save"') >= 0,
      hasCreate: html.indexOf('data-md-lv="create"') >= 0,
      hasMain: html.indexOf('主关卡') >= 0,
      /* 内容浏览器的类型筛选与搜索入口 */
      hasFilters: !!document.querySelector('[data-md-cbf="level"]') && !!document.getElementById('mdDockSearch')
    };
  });
  check(ui.hasRow && ui.hasBtns && ui.hasCreate && ui.hasMain, '⑤ 关卡页签渲染完整（行 / 操作钮 / 新建 / 主关行）');

  step('T6 done');
  check(errors.length === 0, '⑥ 页面零报错', errors.length ? errors[0].slice(0, 160) : '干净');
  await browser.close();
  RUN.finish(fails ? ['fail'] : []);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('PROBE FAIL', e); process.exit(1); });

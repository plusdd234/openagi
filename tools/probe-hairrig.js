/* 探针：发束绑定（hairrig）
 * 用法：node tools/probe-hairrig.js
 *
 * 覆盖：
 *   1) App 能打开，空态正确（拖放区在、生成/清空/导出按钮禁用）
 *   2) 合成发束 GLB → 分阶段手动执行（确认位置 / 头发点云化 / 生成骨链 / 生成网格）后校验发束数、顶点数、骨链、骨骼、权重归一化
 *   3) 权重热图开关真的换材质，关掉能换回来
 *   4) 演示姿态会真的转动骨链，停止后归零
 *   5) 导出的 GLB 带 1 个 skin / 全量 joints，网格上有 JOINTS_0 / WEIGHTS_0
 *   6) 模型库里最新那份头发资产存在时，追加一次真实资产绑定
 *   7) 头模对齐与发根约束：stub 流明头可见、头宽合理、链根吸附、脸宽联动，关闭后复原
 *   8) 头发位置：上下移动 / 缩放实时生效，确认位置后烘进几何且画面不跳
 *   9) 坐标轴：默认挂头发、移动 / 旋转 / 缩放可切换；头皮范围点云可见、可开关
 *  10) 流程门禁：导入后只开放第 1 步、不自动绑定；头发点云在第 2 步显式生成、成网格后自动收起；发梢在第 3 步独立识别并高亮显示；骨链在第 4 步画折线预览、给出覆盖率并对未覆盖卡片标红、成网格后交给骨骼显示；骨链清理在第 5 步按测地扩散步数剔除无效链；权重拓扑清理在第 7 步按网格边归并权重区、只留最近连续片；八步完成前导出不可用
 *  11) 发梢多阶段过滤：锥形（双尺度方向一致）/ 多跳距离场极值 / 短茎 / 碎片 / 接缝各阶段统计齐全
 *  12) 头壳范围可视化与内外判定；返回上一步按 8→1 逐级回退
 *
 * 夹具在页面内用 three 生成（真实 GLB 字节），再走 App 的 file input 导入，
 * 不直接调内核，确保测的是用户实际会走的路径。
 */
'use strict';
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');

const { createRun, ROOT } = require('./probe-run');

const run = createRun('probe-hairrig');
const FIXTURE = run.artifact('hair-fixture.glb');
const REAL_HAIR = path.join(ROOT, 'assets', 'models', 'mwxxrv7j-026a79b3-lvl.glb');

const CARDS = 12;
const SEGS = 8;
const VERTS = CARDS * (SEGS + 1) * 2;

let pass = 0, fail = 0;
const check = (name, ok, info) => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (info ? '  → ' + info : '')); }
};

function readGlbJson(buf) {
  if (buf.readUInt32LE(0) !== 0x46546C67) throw new Error('不是 GLB（magic 不对）');
  const total = buf.readUInt32LE(8);
  let off = 12, json = null;
  while (off + 8 <= total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    if (type === 0x4E4F534A) json = JSON.parse(buf.slice(off + 8, off + 8 + len).toString('utf8'));
    off += 8 + len;
  }
  if (!json) throw new Error('GLB 里没有 JSON 块');
  return json;
}

(async () => {
  const errors = [];
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', e => errors.push(String((e && (e.stack || e.message)) || e)));

  try {
    await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href + '?nostore=1', { waitUntil: 'load' });
    /* 默认关闭扩散：探针不能触发真实 HairDeck 推理（需要 Python 环境与权重） */
    await page.evaluate(() => { window.__HAIRRIG_DIFFUSION = false; });
    await page.waitForTimeout(600);
    await page.evaluate(() => window.openDeskApp('hairrig'));
    await page.waitForTimeout(900);
    /* 默认不加载 18MB 流明头模；头模用例单独用 stub 验证 */
    await page.uncheck('#hrHead');

    const BOOT = () => page.evaluate(() => {
      const body = document.querySelector('#hairrigWin .os-win-body');
      return {
        body: !!body,
        ready: !!(body && body.dataset.ready === '1'),
        drop: !!(body && body.querySelector('#hrDrop')),
        emptyShown: !!(body && body.querySelector('#hrEmpty') && body.querySelector('#hrEmpty').style.display !== 'none'),
        runDisabled: !!(body && body.querySelector('#hrRun') && body.querySelector('#hrRun').disabled),
        glbDisabled: !!(body && body.querySelector('#hrGlb') && body.querySelector('#hrGlb').disabled),
        debug: !!(body && typeof body.__hrDebug === 'function')
      };
    });
    const boot = await BOOT();
    check('App 窗口打开、mount 完成', boot.body && boot.ready, JSON.stringify(boot));
    check('空态：拖放区可见、生成/导出按钮禁用', boot.drop && boot.emptyShown && boot.runDisabled && boot.glbDisabled, JSON.stringify(boot));
    check('调试入口已挂到窗口 body', boot.debug);

    /* 每一步各带一张参数卡（参数不堆在页面底部） */
    const ui = await page.evaluate(() => {
      const body = document.querySelector('#hairrigWin .os-win-body');
      const cards = Array.from(body.querySelectorAll('.hr-stepcard'));
      return {
        cards: cards.length,
        params: cards.map(c => {
          const p = c.querySelector('.hr-params');
          return !!p && p.querySelectorAll('.hr-row, .hr-check').length > 0;
        }),
        ids: ['hrCloudMax', 'hrTipR', 'hrMinSegs', 'hrCleanEps', 'hrBlendIter', 'hrBlendStr', 'hrMaxInf']
          .map(id => !!body.querySelector('#' + id))
      };
    });
    check('界面：八步各一张参数卡，本步参数独立可见',
      ui.cards === 8 && ui.params.every(Boolean) && ui.ids.every(Boolean),
      JSON.stringify(ui));

    /* ---------- 合成夹具 ---------- */
    const fixtureB64 = await page.evaluate(({ cards, segs }) => new Promise((resolve, reject) => {
      const THREE = window.THREE;
      if (!THREE || !THREE.GLTFExporter) { reject(new Error('缺少 three / GLTFExporter')); return; }
      const root = new THREE.Group();
      for (let i = 0; i < cards; i++) {
        const pos = [], idx = [];
        const baseX = (i % 4) * 0.03 - 0.045;
        const baseZ = Math.floor(i / 4) * 0.03 - 0.03;
        for (let s = 0; s <= segs; s++) {
          const t = s / segs;
          const y = 1 - t * 0.28;
          const x = baseX + Math.sin(t * 2.2) * 0.02;
          const z = baseZ + t * t * 0.02;
          const wx = 0.006 * (1 - t * 0.35);
          pos.push(x - wx, y, z, x + wx, y, z);
          if (s < segs) {
            const a = s * 2;
            idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x8a6a4a, side: THREE.DoubleSide })));
      }
      new THREE.GLTFExporter().parse(root, buf => {
        const u8 = new Uint8Array(buf);
        let s = '', CH = 8192;
        for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
        resolve(btoa(s));
      }, reject, { binary: true });
    }), { cards: CARDS, segs: SEGS });
    fs.writeFileSync(FIXTURE, Buffer.from(fixtureB64, 'base64'));
    check('页面内生成合成发束 GLB', fs.statSync(FIXTURE).size > 1000, fs.statSync(FIXTURE).size + ' B');

    /* ---------- 导入：先停在分阶段流程第 1 步 ---------- */
    await page.setInputFiles('#hairrigWin #hrFile', FIXTURE);
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const btn = document.querySelector('#hrDoPlace');
      return !!(b && b.__hrDebug && btn && !btn.disabled);
    }, null, { timeout: 60000 });
    const staged0 = await page.evaluate(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b.__hrDebug();
      return {
        flow: d.flow,
        rig: b.dataset.rig === '1',
        glbDisabled: document.querySelector('#hrGlb').disabled,
        enabled: ['hrDoPlace', 'hrDoCloud', 'hrDoTips', 'hrDoChains', 'hrDoPrune', 'hrDoMesh', 'hrDoClean'].map(id => !document.querySelector('#' + id).disabled),
        tags: ['hrS1t', 'hrS2t', 'hrS3t', 'hrS4t', 'hrS5t'].map(id => document.querySelector('#' + id).textContent)
      };
    });
    check('流程：导入后只开放第 1 步，不自动绑定',
      !staged0.flow.place && !staged0.flow.chains && !staged0.rig &&
      staged0.enabled.join(',') === 'true,false,false,false,false,false,false',
      JSON.stringify(staged0));
    check('流程：第 8 步完成前导出禁用', staged0.glbDisabled === true);

    /* 手动逐步执行：确认位置 → 头发点云 → 发梢识别 → 生成骨链 → 生成网格 */
    await page.click('#hrDoPlace');
    await page.waitForFunction(() => document.querySelector('#hairrigWin .os-win-body').__hrDebug().flow.place);
    await page.click('#hrDoCloud');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return d.flow.cloud && d.cloudPoints > 0;
    });
    await page.click('#hrDoTips');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return d.flow.tips && d.tipsCount > 0;
    }, null, { timeout: 30000 });
    const tipView = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        count: d.tipsCount, vis: d.tipsVisible, chains: d.chainsCount,
        mesh: d.flow.mesh, tag: document.querySelector('#hrS3t').textContent,
        stat: document.querySelector('#hrStatus').textContent, stats: d.tipStats
      };
    });
    check('发梢识别：第 3 步独立识别出发梢并高亮显示',
      tipView.count > 0 && tipView.vis === true && tipView.chains === 0 && tipView.mesh === false &&
      /^识别 \d+$/.test(tipView.tag) && /第 3 步完成/.test(tipView.stat),
      JSON.stringify(tipView));
    check('发梢多阶段过滤：锥形 / 极值 / 短茎 / 碎片 / 接缝各阶段统计齐全，夹具每张卡都留一个梢',
      !!tipView.stats &&
      ['rejected', 'rejectedWide', 'rejectedSeam', 'rejectedShort', 'rejectedIso', 'rejectedNotMax', 'rejectedBlunt']
        .every(k => typeof tipView.stats[k] === 'number') &&
      tipView.count === CARDS,
      JSON.stringify({ count: tipView.count, stats: tipView.stats }));
    await page.click('#hrDoChains');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return d.flow.chains && d.chainsCount > 0;
    }, null, { timeout: 30000 });
    const cv = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { vis: d.chainVisible, chains: d.chainsCount, mesh: d.flow.mesh,
        cov: d.coverage, rescue: d.rescueVisible,
        fix: d.chainFix, airLen: d.chainAir ? d.chainAir.length : -1,
        floating: d.floatingChains, out: d.chainOut };
    });
    check('骨链：第 4 步把链画成折线预览（不改网格）',
      cv.vis === true && cv.chains > 0 && cv.mesh === false, JSON.stringify(cv));
    check('穿出检测：体素闭合后夹具骨链无关节穿出模型',
      !!cv.out && cv.out.chainsOut === 0 && cv.out.jointsOut === 0 && cv.out.voxels > 0,
      JSON.stringify(cv.out));
    check('覆盖率：夹具所有卡片都被链覆盖，未覆盖时不画红点',
      !!cv.cov && cv.cov.cards === CARDS && cv.cov.uncoveredCards === 0 && cv.rescue === false,
      JSON.stringify(cv));
    check('表面投影：夹具骨链本就贴面，无悬空链、无拉回',
      !!cv.fix && cv.fix.trimmed === 0 && cv.fix.dropped === 0 &&
      cv.airLen === cv.chains && cv.floating === 0,
      JSON.stringify({ fix: cv.fix, airLen: cv.airLen, floating: cv.floating }));
    /* 第 5 步：骨链清理 —— 夹具每根发丝都是独立长条，2 段内不会扩散，应全部保留 */
    await page.click('#hrDoPrune');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return d.flow.prune && !!d.prune && d.chainsCount > 0;
    }, null, { timeout: 30000 });
    await page.waitForTimeout(100);
    const pr = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        prune: d.prune, chains: d.chainsCount, raw: d.chainsRawCount,
        mesh: d.flow.mesh,
        tag: document.querySelector('#hrS5t').textContent,
        stat: document.querySelector('#hrStatus').textContent
      };
    });
    check('骨链清理：按测地扩散步数给出每条链的有效约束段，2 段内的链默认剔除',
      !!pr.prune && pr.prune.before === CARDS && pr.prune.after === CARDS &&
      pr.prune.removed === 0 && pr.prune.minSegs === 2 &&
      pr.chains === CARDS && pr.raw === CARDS && pr.mesh === false &&
      Array.isArray(pr.prune.perChain) && pr.prune.perChain.length === CARDS &&
      pr.prune.perChain.every(c => c.kept === true && c.segs >= 2),
      JSON.stringify({ prune: pr.prune, chains: pr.chains }));
    check('骨链清理：状态栏说明保留 / 剔除条数，卡片标记保留数',
      /第 5 步完成/.test(pr.stat) && /保留 12/.test(pr.stat) && pr.tag === '保留 ' + CARDS,
      JSON.stringify({ stat: pr.stat, tag: pr.tag }));
    await page.click('#hrDoMesh');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.dataset.rig === '1' && b.__hrDebug().flow.mesh && b.__hrDebug().ready);
    }, null, { timeout: 60000 });
    /* 第 6 步（未混合）的关节连续性：此时每个顶点只跨同一条链的相邻段 */
    const preBlend = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { skinMix: d.skinMix };
    });
    /* 第 7 步：权重拓扑清理 —— 夹具每根链独占一张发片，不应有跨拓扑权重区 */
    await page.click('#hrDoClean');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return !!(d.flow.clean && d.clean);
    }, null, { timeout: 60000 });
    await page.waitForTimeout(100);
    const cl = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        clean: d.clean, flow: d.flow, glb: document.querySelector('#hrGlb').disabled,
        tag: document.querySelector('#hrS7t').textContent,
        stat: document.querySelector('#hrStatus').textContent
      };
    });
    check('权重拓扑清理：每根骨只保留一片连续权重区，夹具无跨拓扑污染',
      !!cl.clean && cl.clean.bones > 0 && cl.clean.polluted === 0 &&
      cl.clean.removedVertices === 0 && cl.clean.rebound === 0 && cl.clean.renormalized === 0 &&
      cl.tag === '干净' && /第 7 步完成/.test(cl.stat),
      JSON.stringify(cl));
    check('权重拓扑清理：完成后才允许混合，导出仍等第 8 步',
      cl.flow.clean === true && cl.flow.wb === false && cl.glb === true,
      JSON.stringify({ flow: cl.flow, glb: cl.glb }));
    await page.click('#hrDoBlend');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.__hrDebug().flow.wb);
    }, null, { timeout: 60000 });
    await page.waitForTimeout(200);
    const staged1 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { flow: d.flow, source: d.chainSource, cloud: d.cloudPoints, cloudVisible: d.cloudVisible,
        chainVisible: d.chainVisible, tipsVisible: d.tipsVisible, tips: d.tipsCount, geo: d.geoChain,
        blend: d.blend, spread: d.chainSpread, clean: d.clean,
        tags: ['hrS1t', 'hrS2t', 'hrS3t', 'hrS4t', 'hrS5t', 'hrS6t', 'hrS7t', 'hrS8t'].map(id => document.querySelector('#' + id).textContent) };
    });
    check('几何链默认走「发梢 + 测地反推」', staged1.geo === 'geodesic', String(staged1.geo));
    check('流程：八步手动执行后全部完成',
      staged1.flow.place && staged1.flow.cloud && staged1.flow.tips && staged1.flow.chains &&
      staged1.flow.prune && staged1.flow.mesh && staged1.flow.clean && staged1.flow.wb &&
      staged1.source === 'geometric' && staged1.tags[0] === '完成' && staged1.tags[1] === '已点云' &&
      /^识别 \d+$/.test(staged1.tags[2]) && staged1.tags[3] === '几何链' &&
      staged1.tags[4] === '保留 ' + CARDS && staged1.tags[5] === '完成' &&
      staged1.tags[6] === '干净' && staged1.tags[7] === '完成',
      JSON.stringify(staged1));
    check('点云化：采到发束点云，生成网格后自动收起',
      staged1.cloud > 0 && staged1.cloudVisible === false, JSON.stringify({ points: staged1.cloud, vis: staged1.cloudVisible }));
    check('发梢：生成网格后高亮点自动收起（发梢数仍保留）',
      staged1.tips > 0 && staged1.tipsVisible === false, JSON.stringify({ tips: staged1.tips, vis: staged1.tipsVisible }));
    check('骨链：生成网格后折线预览收起（交给骨骼显示）', staged1.chainVisible === false);
    check('权重按表面拓扑绑定：每个发片只用一条链，不跨空间刷权重',
      !!staged1.spread && staged1.spread.worst <= 1 &&
      staged1.spread.perMesh.every(n => n <= 1),
      JSON.stringify(staged1.spread));

    const d1 = await page.evaluate(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const dbg = b.__hrDebug();
      return {
        stats: dbg.stats, chains: dbg.chainBones,
        skinMix: dbg.skinMix, spring: dbg.springProbe(), skin: dbg.skinProbe(), blend: dbg.blend,
        emptyShown: document.querySelector('#hrEmpty').style.display !== 'none',
        glbDisabled: document.querySelector('#hrGlb').disabled,
        exportedJSON: dbg.exportJSON()
      };
    });
    const st = d1.stats || {};
    check('发束识别：12 个连通块全部成为发束',
      st.components === CARDS && st.cards === CARDS, JSON.stringify({ components: st.components, cards: st.cards }));
    check('第 6 步不重建网格：沿用源网格蒙皮（顶点数不变、无发片网格）',
      !st.cardMesh && st.skinMode === 'source' &&
      st.meshes === CARDS && st.vertices === VERTS,
      JSON.stringify({ meshes: st.meshes, vertices: st.vertices, skinMode: st.skinMode, cardMesh: st.cardMesh }));
    check('骨链与骨骼已生成（链数 ≥ 2，骨骼 = 1 + 各链分段）',
      st.chains >= 2 && st.bones > st.chains && d1.chains === st.chains,
      JSON.stringify({ chains: st.chains, bones: st.bones }));
    check('权重全部归一化（和 = 1）',
      st.weightSum[0] > 0.999 && st.weightSum[1] < 1.001,
      JSON.stringify(st.weightSum));
    check('单顶点影响数 ≤ 4', st.maxInfluences <= 4, String(st.maxInfluences));
    check('关节混合连续（第 6 步：同顶点只跨相邻段）',
      !!preBlend.skinMix && preBlend.skinMix.blended > 0 && preBlend.skinMix.bad === 0, JSON.stringify(preBlend.skinMix));
    check('弹簧让发梢真的动，复位后回到静止',
      !!d1.spring && d1.spring.maxTip > 0.002 && d1.spring.moved && d1.spring.restClean,
      JSON.stringify(d1.spring));
    check('绝大多数顶点随链摆动', st.chainVertices > st.vertices * 0.5, st.chainVertices + ' / ' + st.vertices);
    check('演示姿态蒙皮不炸面（网格对角线放大 < 1.5×）',
      !!d1.skin && d1.skin.grow < 1.5, JSON.stringify(d1.skin));
    check('第 8 步权重混合：整个网格都写进已知骨骼（覆盖率 100%、≤ 4 影响）',
      !!d1.blend && d1.blend.coverage > 0.999 && d1.blend.maxInfluences <= 4 &&
      d1.blend.vertices === VERTS, JSON.stringify(d1.blend));
    check('绑定距离都在阈值内（≤ 0.4 W）',
      !!st.bindDist && st.bindDist.max < 0.4 * 0.14,
      JSON.stringify(st.bindDist));
    check('导入后空态收起、导出可用', !d1.emptyShown && !d1.glbDisabled);
    check('权重 JSON 带骨链与蒙皮数据',
      !!d1.exportedJSON && d1.exportedJSON.kind === 'hair-rig' &&
      d1.exportedJSON.chains.length === st.chains &&
      d1.exportedJSON.meshes.length === st.meshes && d1.exportedJSON.meshes[0].bonesPerVertex === 4);

    /* ---------- 骨骼层级 + 单骨权重 ---------- */
    const bp0 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      const rows = Array.from(document.querySelectorAll('#hrBoneList .hr-bonerow'));
      return {
        visible: d.bonePanelVisible, rows: d.boneRows, bones: d.stats.bones,
        hasHead: rows.some(r => /Head_Hair/.test(r.getAttribute('data-name'))),
        sel: d.selBone
      };
    });
    check('生成骨骼后右侧出现骨骼层级（行数 = 骨骼数，含 Head_Hair 头骨）',
      bp0.visible && bp0.rows === bp0.bones && bp0.hasHead && !bp0.sel, JSON.stringify(bp0));
    await page.click('#hrBoneList .hr-bonerow:last-child');
    const bp1 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { sel: d.selBone, heat: d.boneHeat, mat: d.heatMaterial, on: document.querySelectorAll('#hrBoneList .hr-bonerow.on').length };
    });
    check('选中骨骼 → 高亮该行并按这根的权重重着色网格',
      !!bp1.sel && bp1.on === 1 && !!bp1.heat && bp1.heat.affected > 0 && bp1.mat === true,
      JSON.stringify(bp1));
    await page.click('#hrBoneClear');
    const bp2 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { sel: d.selBone, heat: d.boneHeat, mat: d.heatMaterial };
    });
    check('取消选中 → 清掉骨骼着色、恢复原材质', !bp2.sel && !bp2.heat && bp2.mat === false,
      JSON.stringify(bp2));

    /* ---------- 返回上一步 ---------- */
    const u0 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { flow: d.flow, glb: document.querySelector('#hrGlb').disabled, undo: d.undoDisabled };
    });
    check('返回上一步：全部完成后可用（导出此时可用）',
      u0.flow.wb === true && u0.undo === false && u0.glb === false, JSON.stringify(u0));
    await page.click('#hrUndo');
    const u1 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        flow: d.flow, blend: d.blend, skinMix: d.skinMix,
        glb: document.querySelector('#hrGlb').disabled,
        tag8: document.querySelector('#hrS8t').textContent,
        stat: document.querySelector('#hrStatus').textContent
      };
    });
    check('返回上一步：撤销权重混合 → 回到第 7 步（第 8 步待混合、导出禁用、权重还原）',
      u1.flow.clean === true && u1.flow.wb === false && !u1.blend &&
      u1.glb === true && u1.tag8 === '待混合' &&
      !!u1.skinMix && u1.skinMix.bad === 0,
      JSON.stringify(u1));
    await page.click('#hrUndo');
    const u2 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        flow: d.flow, clean: d.clean,
        tag7: document.querySelector('#hrS7t').textContent,
        stat: document.querySelector('#hrStatus').textContent
      };
    });
    check('返回上一步：撤销权重清理 → 回到第 6 步（权重还原到清理前）',
      u2.flow.mesh === true && u2.flow.clean === false && u2.flow.wb === false &&
      !u2.clean && u2.tag7 === '待清理' && /拓扑清理已撤销/.test(u2.stat),
      JSON.stringify(u2));
    await page.click('#hrUndo');
    const u3 = await page.evaluate(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b.__hrDebug();
      return {
        flow: d.flow, ready: d.ready, dataset: b.dataset.rig || '',
        bonePanel: d.bonePanelVisible, chainVisible: d.chainVisible, chains: d.chainsCount,
        tag6: document.querySelector('#hrS6t').textContent,
        glb: document.querySelector('#hrGlb').disabled
      };
    });
    check('返回上一步：撤销骨骼 → 回到第 5 步（骨骼 / 层级移除、骨链预览恢复、清理结果保留）',
      u3.flow.chains === true && u3.flow.prune === true && u3.flow.mesh === false &&
      u3.chains === CARDS && u3.ready === false && u3.dataset !== '1' &&
      u3.bonePanel === false && u3.chainVisible === true &&
      u3.tag6 === '待生成' && u3.glb === true,
      JSON.stringify(u3));
    await page.click('#hrUndo');
    const u4 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        flow: d.flow, chains: d.chainsCount, raw: d.chainsRawCount,
        chainVisible: d.chainVisible,
        tag5: document.querySelector('#hrS5t').textContent,
        stat: document.querySelector('#hrStatus').textContent
      };
    });
    check('返回上一步：撤销骨链清理 → 回到第 4 步（恢复全部候选链）',
      u4.flow.chains === true && u4.flow.prune === false && u4.chains === CARDS &&
      u4.raw === CARDS && u4.chainVisible === true && u4.tag5 === '待清理' &&
      /骨链清理已撤销/.test(u4.stat),
      JSON.stringify(u4));
    /* 重做第 5、6、7、8 步，后面的用例继续用这份 rig */
    await page.click('#hrDoPrune');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return !!(d.flow.prune && d.prune);
    }, null, { timeout: 30000 });
    await page.click('#hrDoMesh');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.dataset.rig === '1' && b.__hrDebug().flow.mesh);
    }, null, { timeout: 60000 });
    await page.click('#hrDoClean');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return !!(d.flow.clean && d.clean);
    }, null, { timeout: 60000 });
    await page.click('#hrDoBlend');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.__hrDebug().flow.wb);
    }, null, { timeout: 60000 });

    /* ---------- 坐标轴（移动 / 旋转 / 缩放） ---------- */
    const gz0 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { has: d.gizmo, target: d.gizmoTarget, mode: d.gizmoMode };
    });
    check('坐标轴：导入后挂在头发上，默认移动模式',
      gz0.has === true && gz0.target === true && gz0.mode === 'translate', JSON.stringify(gz0));
    const modes = [];
    for (const m of ['rotate', 'scale', 'translate']) {
      await page.click(m === 'rotate' ? '#hrGizmoRotate' : (m === 'scale' ? '#hrGizmoScale' : '#hrGizmoMove'));
      modes.push(await page.evaluate(() =>
        document.querySelector('#hairrigWin .os-win-body').__hrDebug().gizmoMode));
    }
    check('坐标轴：旋转 / 缩放 / 移动可切换', modes.join(',') === 'rotate,scale,translate', modes.join(','));

    /* ---------- 热图 ---------- */
    const heatOn = await page.evaluate(() => {
      const c = document.querySelector('#hrHeat');
      c.checked = true;
      c.dispatchEvent(new Event('change'));
      return document.querySelector('#hairrigWin .os-win-body').__hrDebug().heatMaterial;
    });
    check('打开权重热图 → 网格换成逐顶点颜色材质', heatOn);
    const heatOff = await page.evaluate(() => {
      const c = document.querySelector('#hrHeat');
      c.checked = false;
      c.dispatchEvent(new Event('change'));
      return document.querySelector('#hairrigWin .os-win-body').__hrDebug().heatMaterial;
    });
    check('关闭热图 → 恢复原材质', !heatOff);

    /* ---------- 演示姿态 ---------- */
    await page.click('#hrPose');
    await page.waitForTimeout(400);
    const posed = await page.evaluate(() => document.querySelector('#hairrigWin .os-win-body').__hrDebug().poseMoved);
    check('演示姿态让骨链真的转动', posed);
    await page.click('#hrPose');
    await page.waitForTimeout(120);
    const rest = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { pose: d.pose, moved: d.poseMoved };
    });
    check('停止演示后骨链回到静止', !rest.pose && !rest.moved, JSON.stringify(rest));

    /* ---------- 导出 GLB ---------- */
    const glbB64 = await page.evaluate(async () => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const buf = await b.__hrDebug().exportGLB();
      const u8 = new Uint8Array(buf);
      let s = '', CH = 8192;
      for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return btoa(s);
    });
    const glbPath = run.artifact('hair-rigged.glb');
    fs.writeFileSync(glbPath, Buffer.from(glbB64, 'base64'));
    const gj = readGlbJson(fs.readFileSync(glbPath));
    const skin = gj.skins && gj.skins[0];
    const prim = gj.meshes && gj.meshes[0] && gj.meshes[0].primitives && gj.meshes[0].primitives[0];
    check('导出 GLB 带 1 个 skin，joints 全量', !!skin && skin.joints.length === st.bones,
      skin ? skin.joints.length + ' / ' + st.bones : 'no skin');
    check('导出网格带 JOINTS_0 / WEIGHTS_0',
      !!(prim && prim.attributes && prim.attributes.JOINTS_0 != null && prim.attributes.WEIGHTS_0 != null),
      prim ? Object.keys(prim.attributes).join(',') : 'no primitive');
    check('导出 GLB 每个网格都带蒙皮属性',
      gj.meshes.every(m => m.primitives.every(p => p.attributes.JOINTS_0 != null)),
      gj.meshes.length + ' meshes');

    await run.shot(page, 'step-01-rigged.png');

    /* ---------- 几何链算法开关 ---------- */
    await page.selectOption('#hrGeoChain', 'mean');
    await page.waitForFunction(() => {
      const t = document.querySelector('#hrS4t');
      return !!t && t.textContent !== '几何链';
    }, null, { timeout: 10000 });
    await page.click('#hrDoChains');
    await page.waitForFunction(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return d.flow.chains && d.chainsCount > 0 && d.geoChain === 'mean';
    }, null, { timeout: 30000 });
    check('几何链算法开关：切到簇均值后仍能生成链', true);
    await page.selectOption('#hrGeoChain', 'geodesic');

    /* ---------- 资产库导入 ---------- */
    const webHint = await page.evaluate(() => {
      document.querySelector('#hrLib').click();
      return document.querySelector('#hrStatus').textContent;
    });
    check('浏览器环境点资产库：如实提示需要桌面版', /资产库需要桌面版/.test(webHint), webHint);

    await page.evaluate(b64 => {
      window.assetBridge = {
        available: () => true,
        list: async () => [{ id: 'fake-hair', kind: 'model', ext: 'glb', name: '库里的头发.glb', size: 12000, updated: Date.now() }],
        thumb: async () => '',
        read: async () => 'data:model/gltf-binary;base64,' + b64
      };
    }, fixtureB64);
    await page.click('#hrLib');
    await page.waitForTimeout(200);
    const libPanel = await page.evaluate(() => {
      const m = document.querySelector('#hrLibModal');
      const rows = document.querySelectorAll('#hrLibList .hr-lib-row');
      return {
        open: !m.hidden,
        rows: rows.length,
        name: rows[0] ? rows[0].querySelector('b').textContent : '',
        count: document.querySelector('#hrLibCount').textContent
      };
    });
    check('资产库面板列出模型库里的 glb', libPanel.open && libPanel.rows === 1 && libPanel.name === '库里的头发.glb',
      JSON.stringify(libPanel));

    await page.click('#hrLibList .hr-lib-row');
    await page.waitForFunction(() => {
      const tag = document.querySelector('#hairrigWin #hrFileTag');
      const btn = document.querySelector('#hrDoPlace');
      return !!(tag && tag.textContent.indexOf('库里的头发') >= 0 && btn && !btn.disabled);
    }, null, { timeout: 30000 });
    await page.waitForFunction(() => {
      const btn = document.querySelector('#hrRun');
      return !!(btn && !btn.disabled);
    }, null, { timeout: 30000 });
    await page.click('#hrRun');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.dataset.rig === '1' && b.__hrDebug && b.__hrDebug().flow.wb);
    }, null, { timeout: 60000 });
    const fromLib = await page.evaluate(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b.__hrDebug();
      return {
        file: d.fileName, cards: d.stats.cards, chains: d.stats.chains,
        closed: document.querySelector('#hrLibModal').hidden
      };
    });
    check('从资产库读取后重新绑定成功', fromLib.cards === CARDS && fromLib.chains >= 2 && /库里的头发/.test(fromLib.file),
      JSON.stringify(fromLib));
    check('选中资产后选择面板自动关闭', fromLib.closed);

    /* ---------- 关闭再打开：mount 必须幂等 ---------- */
    await page.evaluate(() => window.deskCloseWin(document.getElementById('hairrigWin')));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.openDeskApp('hairrig'));
    await page.waitForTimeout(700);
    const resumed = await page.evaluate(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b.__hrDebug();
      return { ready: d.ready, chains: d.stats ? d.stats.chains : -1 };
    });
    check('关闭再打开后绑定结果保留（mount 幂等）',
      resumed.ready && resumed.chains === st.chains, JSON.stringify(resumed));

    /* ---------- 头模：stub 流明头，验证对齐与发根约束 ---------- */
    await page.evaluate(() => {
      window.MDLumenBridge = {
        load: function () { return Promise.resolve({}); },
        geometry: function () { return new THREE.SphereGeometry(0.09, 24, 16); }
      };
    });
    await page.check('#hrHead');
    /* 分阶段：显示头模不会自动绑定；头皮点云随手开，跑完整流程后验证链根吸附 */
    await page.click('#hrRun');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b && b.__hrDebug ? b.__hrDebug() : null;
      return !!(d && d.head && d.stats && d.stats.scalpSnap > 0);
    }, null, { timeout: 30000 });
    const hr = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { head: d.head, width: d.headWidth, snap: d.scalpSnap, chains: d.stats.chains, faceW: document.querySelector('#hrW').value };
    });
    check('头模：流明头加载并可见', hr.head === true, JSON.stringify(hr));
    check('头模：按发宽缩放（0.05–0.15 m）', hr.width > 0.05 && hr.width < 0.15, String(hr.width));
    check('头模：发根吸附生效（只吸阈值内的链根）', hr.snap >= 2 && hr.snap <= hr.chains, JSON.stringify({ snap: hr.snap, chains: hr.chains }));
    check('头模：脸宽滑杆按头宽 ×0.87 同步', Math.abs(parseFloat(hr.faceW) - Math.max(10, Math.min(20, Math.round(hr.width * 87)))) <= 0.5, hr.faceW);

    /* 头壳 / 头皮范围可视化：半透明壳 + 吸附点云，可开关 */
    const sc0 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { points: d.scalpPoints, vis: d.scalpVisible, shell: d.headShellVisible, cut: d.tipsHeadCut };
    });
    check('头皮范围：按吸附点云显示', sc0.vis === true && sc0.points > 50, JSON.stringify(sc0));
    check('头壳范围：头模上叠出半透明壳，夹具发梢没有一个落在头壳内',
      sc0.shell === true && sc0.cut === 0, JSON.stringify(sc0));
    /* 头壳判定的正确性：头心判内、头外 30 cm 判外（第 3 步剔除就靠它） */
    const hs = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      const box = d.headShellBox;
      if (!box) return { inside: null, outside: null };
      const c = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
      return { inside: d.headShellTest(c), outside: d.headShellTest([c[0], box.min[1] - 0.3, c[2]]) };
    });
    check('头壳判定：头心判内、头外判外', hs.inside === true && hs.outside === false, JSON.stringify(hs));
    await page.uncheck('#hrScalp');
    const scOff = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { scalp: d.scalpVisible, shell: d.headShellVisible };
    });
    await page.check('#hrScalp');
    const scOn = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { scalp: d.scalpVisible, shell: d.headShellVisible };
    });
    check('头皮 / 头壳范围：可关闭 / 再打开',
      scOff.scalp === false && scOff.shell === false && scOn.scalp === true && scOn.shell === true,
      JSON.stringify({ off: scOff, on: scOn }));

    /* 还原：脸宽回 14，关掉头模，后续用例保持原阈值 */
    await page.evaluate(() => {
      const el = document.querySelector('#hrW');
      el.value = '14';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.uncheck('#hrHead');
    await page.click('#hrRun');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b && b.__hrDebug ? b.__hrDebug() : null;
      return !!(d && d.head === false && d.flow.wb && d.stats && d.stats.scalpSnap === 0);
    }, null, { timeout: 60000 });

    /* ---------- 扩散链（stub 引擎桥，不触发真实推理） ---------- */
    /* 有发梢时链数必须等于发梢数，stub 也按卡片数返回同样多的链 */
    const stubChains = Array.from({ length: CARDS }, (_, i) => {
      const bx = (i % 4) * 0.03 - 0.045;
      const bz = Math.floor(i / 4) * 0.03 - 0.03;
      /* 贴着夹具卡片中线走，保证落在发片实体带内、不会被推/截 */
      const joints = [0, 0.5, 1].map(t => [
        bx + Math.sin(t * 2.2) * 0.02, 1 - t * 0.28, bz + t * t * 0.02
      ]);
      return { joints: joints, stiffness: 0.5 };
    });
    await page.evaluate((chains) => {
      const orig = window.fetch;
      window.__hrFetchReq = null;
      window.fetch = function (url, opt) {
        const u = String(url);
        if (u.indexOf('/hair/status') >= 0) {
          return Promise.resolve(new Response(JSON.stringify({ ready: true }), { status: 200 }));
        }
        if (u.indexOf('/hair/chain') >= 0) {
          window.__hrFetchReq = JSON.parse((opt && opt.body) || '{}');
          return Promise.resolve(new Response(JSON.stringify({ chains: chains, engine: { name: 'stub', steps: 50 } }), { status: 200 }));
        }
        return orig.apply(this, arguments);
      };
      window.__HAIRRIG_DIFFUSION = true;
    }, stubChains);
    await page.click('#hrRun');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.__hrDebug && b.__hrDebug().stats && b.__hrDebug().stats.chainSource === 'diffusion' && b.__hrDebug().flow.wb);
    }, null, { timeout: 60000 }).catch(async (e) => {
      console.log('  · 扩散等待失败：' + await page.evaluate(() => {
        const b = document.querySelector('#hairrigWin .os-win-body');
        const d = b && b.__hrDebug ? b.__hrDebug() : null;
        return JSON.stringify({
          status: (document.querySelector('#hrStatus') || {}).textContent,
          runDisabled: (document.querySelector('#hrRun') || {}).disabled,
          checked: (document.querySelector('#hrDiff') || {}).checked,
          diff: window.__HAIRRIG_DIFFUSION,
          chainSource: d && d.stats ? d.stats.chainSource : null,
          diffError: d && d.diffError,
          req: window.__hrFetchReq ? { cards: window.__hrFetchReq.cards.length } : null
        });
      }));
      throw e;
    });
    const diff = await page.evaluate(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b.__hrDebug();
      return {
        stats: d.stats, engine: d.engineInfo, req: window.__hrFetchReq,
        status: document.querySelector('#hrStatus').textContent
      };
    });
    check('扩散链：链来源标记为 diffusion', !!diff.stats && diff.stats.chainSource === 'diffusion', JSON.stringify(diff.stats && diff.stats.chainSource));
    check('扩散链：用上外部链（链数 = 发梢数，每条 2 段骨）',
      diff.stats.chains === CARDS && diff.stats.bones === 1 + CARDS * 2,
      JSON.stringify({ chains: diff.stats.chains, bones: diff.stats.bones }));
    check('扩散链：请求里带卡片与脸宽参数',
      !!diff.req && diff.req.cards.length === CARDS && diff.req.faceWidth > 0,
      JSON.stringify({ cards: diff.req && diff.req.cards.length, faceWidth: diff.req && diff.req.faceWidth }));
    check('扩散链：状态栏显示扩散链', /扩散链/.test(diff.status), diff.status);
    check('扩散链：权重仍然归一化',
      !!diff.stats.weightSum && diff.stats.weightSum[0] > 0.999 && diff.stats.weightSum[1] < 1.001,
      JSON.stringify(diff.stats.weightSum));

    /* 还原：后续用例（真实资产）仍走几何链 */
    await page.evaluate(() => { window.__HAIRRIG_DIFFUSION = false; });
    await page.click('#hrRun');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      return !!(b && b.__hrDebug && b.__hrDebug().stats && b.__hrDebug().stats.chainSource === 'geometric');
    }, null, { timeout: 30000 });

    /* ---------- 头发位置：移动 / 缩放 ---------- */
    const posBox0 = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return { enabled: d.posEnabled, box: d.hairWorldBox };
    });
    check('头发位置：导入后滑杆可用', posBox0.enabled === true && !!posBox0.box,
      JSON.stringify({ enabled: posBox0.enabled }));

    const sizeOf = b => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const w0 = sizeOf(posBox0.box)[0];

    await page.evaluate(() => {
      const el = document.querySelector('#hrPosY');
      el.value = '30';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const movedBox = await page.evaluate(() =>
      document.querySelector('#hairrigWin .os-win-body').__hrDebug().hairWorldBox);
    check('头发位置：上移 30 mm，尺寸不变',
      Math.abs((movedBox.min[1] - posBox0.box.min[1]) - 0.03) < 0.004 &&
      Math.abs(sizeOf(movedBox)[0] - w0) < 0.002,
      JSON.stringify({ dy: +(movedBox.min[1] - posBox0.box.min[1]).toFixed(4), w0, w1: sizeOf(movedBox)[0] }));

    await page.evaluate(() => {
      const el = document.querySelector('#hrPosScale');
      el.value = '120';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const scaledBox = await page.evaluate(() =>
      document.querySelector('#hairrigWin .os-win-body').__hrDebug().hairWorldBox);
    const wScaled = sizeOf(scaledBox)[0];
    check('头发位置：缩放 120% 实时生效', Math.abs(wScaled / w0 - 1.2) < 0.03,
      JSON.stringify({ ratio: +(wScaled / w0).toFixed(3) }));

    /* 生成绑定：位置烘进几何 → 画面不跳，滑杆归零 */
    await page.click('#hrRun');
    await page.waitForFunction(() => {
      const b = document.querySelector('#hairrigWin .os-win-body');
      const d = b && b.__hrDebug ? b.__hrDebug() : null;
      const run = document.querySelector('#hrRun');
      return !!(d && d.ready && run && !run.disabled &&
        Math.abs(d.hairOffset.x) < 1e-6 && Math.abs(d.hairOffset.y) < 1e-6 &&
        Math.abs(d.hairOffset.z) < 1e-6 && Math.abs(d.hairScale - 1) < 1e-6);
    }, null, { timeout: 30000 });
    await page.waitForTimeout(200);
    const appliedPos = await page.evaluate(() => {
      const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
      return {
        box: d.hairWorldBox, group: d.hairGroupPos, offset: d.hairOffset, scale: d.hairScale,
        posY: document.querySelector('#hrPosY').value,
        posScale: document.querySelector('#hrPosScale').value
      };
    });
    const near = (a, b, tol) => Math.abs(a - b) < tol;
    const appliedOk = ['0', '1', '2'].every(i =>
      near(appliedPos.box.min[i], scaledBox.min[i], 0.004) &&
      near(appliedPos.box.max[i], scaledBox.max[i], 0.004));
    check('头发位置：生成绑定后画面不跳（位置已烘进几何）', appliedOk, JSON.stringify({ before: scaledBox, after: appliedPos.box }));
    check('头发位置：烘焙后枢轴回到头发中心、滑杆复位',
      near(appliedPos.offset.x, 0, 1e-6) && near(appliedPos.offset.y, 0, 1e-6) &&
      near(appliedPos.offset.z, 0, 1e-6) && near(appliedPos.scale, 1, 1e-6) &&
      appliedPos.posY === '0' && appliedPos.posScale === '100',
      JSON.stringify({ offset: appliedPos.offset, scale: appliedPos.scale, y: appliedPos.posY, s: appliedPos.posScale }));


    /* ---------- 真实资产（存在才跑） ---------- */
    if (fs.existsSync(REAL_HAIR)) {
      await page.setInputFiles('#hairrigWin #hrFile', REAL_HAIR);
      await page.waitForFunction(() => {
        const btn = document.querySelector('#hrDoPlace');
        return !!(btn && !btn.disabled);
      }, null, { timeout: 120000 });
      /* 换头发会重新适配头模；适配 / 上一步收尾期间点击会被忽略，等空闲后再点，避免竞态 */
      const realStart = Date.now();
      let realDone = false;
      while (Date.now() - realStart < 180000) {
        const st = await page.evaluate(() => {
          const b = document.querySelector('#hairrigWin .os-win-body');
          const d = b && b.__hrDebug ? b.__hrDebug() : {};
          const run = document.querySelector('#hrRun');
          return {
            idle: !d.busy && !!(run && !run.disabled) && d.sourcesCount > 0,
            done: !!(b && b.dataset.rig === '1' && d.ready && d.stats && d.stats.vertices > 1000 && d.stats.components !== 12)
          };
        });
        if (st.done) { realDone = true; break; }
        if (st.idle) await page.click('#hrRun');
        await page.waitForTimeout(300);
      }
      if (!realDone) {
        const diag = await page.evaluate(() => {
          const b = document.querySelector('#hairrigWin .os-win-body');
          const d = b && b.__hrDebug ? b.__hrDebug() : {};
          return {
            status: document.querySelector('#hrStatus').textContent,
            flow: d.flow, busy: d.busy, sources: d.sourcesCount,
            stats: d.stats && { vertices: d.stats.vertices, components: d.stats.components }
          };
        });
        throw new Error('真实资产绑定超时：' + JSON.stringify(diag));
      }
      const realRaw = await page.evaluate(() => {
        const d = document.querySelector('#hairrigWin .os-win-body').__hrDebug();
        return { stats: d.stats, prune: d.prune };
      });
      const real = realRaw.stats;
      const realPack = await page.evaluate(() => document.querySelector('#hairrigWin .os-win-body').__hrDebug().cardsJSON().stats);
      const realSkin = await page.evaluate(() => document.querySelector('#hairrigWin .os-win-body').__hrDebug().skinProbe());
      check('真实头发资产：识别出多条发束', real.cards > 40, JSON.stringify({ components: real.components, cards: real.cards }));
      check('真实头发资产：截面环 / 开放发片都能出卡片', !!real.cardStatus && real.cardStatus.ok > 0, JSON.stringify(real.cardStatus));
      check('真实头发资产：卡片带完整宽厚，可送扩散', realPack.usable > 40, JSON.stringify(realPack));
      check('真实头发资产：三角面统计有效', isFinite(real.triangles) && real.triangles > real.vertices / 2, String(real.triangles));
      check('真实头发资产：生成骨链且权重归一',
        real.chains > 0 && real.weightSum[0] > 0.999 && real.weightSum[1] < 1.001,
        JSON.stringify({ chains: real.chains, bones: real.bones, weightSum: real.weightSum }));
      check('真实头发资产：绑定距离中位数 < 5 cm',
        !!real.bindDist && real.bindDist.median < 0.05, JSON.stringify(real.bindDist));
      check('真实头发资产：演示姿态不炸面（对角线放大 < 1.5×）',
        !!realSkin && realSkin.grow < 1.5, JSON.stringify(realSkin));
      await run.shot(page, 'step-02-real.png');
      console.log('  · 真实资产统计：' + JSON.stringify({
        vertices: real.vertices, triangles: real.triangles, components: real.components,
        cards: real.cards, cardsOk: real.cardStatus && real.cardStatus.ok,
        chains: real.chains, bones: real.bones, ms: real.ms,
        prune: realRaw.prune && {
          before: realRaw.prune.before, after: realRaw.prune.after,
          removed: realRaw.prune.removed, spread: realRaw.prune.spread,
          medianSegs: realRaw.prune.medianSegs, sample: realRaw.prune.removedSample
        }
      }));
    } else {
      console.log('  - 跳过真实资产用例：' + path.relative(ROOT, REAL_HAIR) + ' 不存在');
    }
  } catch (e) {
    errors.push(String((e && (e.stack || e.message)) || e));
    console.log('  ✗ 运行异常：' + (e && e.message || e));
  } finally {
    await browser.close().catch(() => {});
  }

  const ok = run.finish(errors, { pass, fail });
  console.log('\n' + (fail === 0 && errors.length === 0 ? '✅' : '❌') +
    ' probe-hairrig：' + pass + ' 通过 / ' + fail + ' 失败' +
    (errors.length ? ' / ' + errors.length + ' 页面异常' : ''));
  if (errors.length) errors.forEach(e => console.log('   ! ' + e.split('\n')[0]));
  console.log('产物目录：' + run.dir);
  process.exit(fail === 0 && errors.length === 0 ? 0 : 1);
})();

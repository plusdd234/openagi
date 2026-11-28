/* 权重栈（阶段 P1）纯逻辑测试：不启浏览器，直接校验 seed-skin-stack。
 * 用法：node tools/seed-skin-stack.js
 * 覆盖：ensure / base 求值 / 最近表面传递 / 附加骨距离衰减 / 遮罩去干扰 /
 *       4 骨归一化 / bake 写回 / 快照与校验兼容 / 删节点回收。
 */
const assert = require('assert');
globalThis.MDMaterialSlots = {
  usedSlots: function () { return []; },
  uniq: function (list) {
    var seen = Object.create(null);
    return (list || []).filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; });
  },
};
require('../js/seed-mesh-core.js');
require('../js/seed-model-scene.js');
require('../js/seed-skin-stack.js');
const S = globalThis.SeedModel.Scene;
const SS = globalThis.SeedSkinStack;

let failed = 0;
function ok(name, fn) {
  try { fn(); console.log(' ✅ ' + name); }
  catch (e) { failed++; console.log(' ❌ ' + name + ' · ' + (e && e.message)); }
}

function makeMesh(verts, faces) {
  const mesh = globalThis.SeedModel.Mesh.create();
  verts.forEach(function (v) {
    mesh.positions.push(v[0], v[1], v[2]);
    mesh.vertexIds.push(mesh.nextVertexId++);
  });
  faces.forEach(function (f) {
    f.forEach(function (vi) { mesh.faceIndices.push(vi); });
    mesh.faceOffsets.push(mesh.faceIndices.length);
    mesh.faceIds.push(mesh.nextFaceId++);
    mesh.faceSlots.push(0);
  });
  return globalThis.SeedModel.Mesh.toJSON(mesh);
}

function weightRows(rows) {
  const index = [], weight = [];
  rows.forEach(function (r) {
    const slots = r.slice(0, 4);
    for (let i = 0; i < 4; i++) {
      index.push(slots[i] ? slots[i][0] : 0);
      weight.push(slots[i] ? slots[i][1] : 0);
    }
  });
  return { skinIndex: index, skinWeight: weight };
}

/* 人体：z=0 平面上的一个四边形，左半绑骨 0、右半绑骨 1。
 * 衣服：略微离面（z=0.1）的三个点，初始全绑骨 0，用传递覆盖。 */
const bodyMesh = makeMesh(
  [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
  [[0, 1, 2, 3]]
);
const clothMesh = makeMesh(
  [[0, 0, 0.1], [2, 0, 0.1], [1, 1, 0.1]],
  [[0, 1, 2]]
);

const bodyW = weightRows([
  [[0, 1]],
  [[1, 1]],
  [[1, 1]],
  [[0, 1]]
]);
const clothW = weightRows([
  [[0, 1]],
  [[0, 1]],
  [[0, 1]]
]);

function makeRaw() {
  return {
    schemaVersion: S.SCHEMA_VERSION,
    assetId: 'test-skin-stack',
    name: '权重栈测试',
    meshes: { body: bodyMesh, cloth: clothMesh },
    nodes: [
      { id: 'body', name: '人体', meshRef: 'body' },
      { id: 'cloth', name: '衣服', meshRef: 'cloth' }
    ],
    skeletons: {
      skel: {
        id: 'skel', name: '测试骨架', nodeId: '',
        joints: [
          { name: 'root', parent: -1, transform: { position: [0, 0, 0] } },
          { name: 'mid', parent: 0, transform: { position: [1, 0, 0] } },
          { name: 'tip', parent: 1, transform: { position: [0, 1, 0] } }
        ]
      }
    },
    skins: {
      body: { skeleton: 'skel', skinIndex: bodyW.skinIndex, skinWeight: bodyW.skinWeight },
      cloth: { skeleton: 'skel', skinIndex: clothW.skinIndex, skinWeight: clothW.skinWeight }
    }
  };
}

function makeDoc() {
  const v = S.validate(makeRaw());
  assert(v.ok, '文档校验失败：' + JSON.stringify(v.errors));
  return v.doc;
}

function weightAt(res, v) {
  const out = Object.create(null);
  for (let k = 0; k < 4; k++) {
    const w = res.weight[v * 4 + k];
    if (w > 1e-6) out[res.index[v * 4 + k]] = (out[res.index[v * 4 + k]] || 0) + w;
  }
  return out;
}

/* 1. ensure 自动生成 base 层，且等于当前蒙皮 */
ok('ensure 用当前蒙皮生成 base 层', () => {
  const d = makeDoc();
  const stack = SS.ensure(d, 'cloth');
  assert(stack, 'ensure 返回 null');
  assert.strictEqual(stack.layers.length, 1);
  assert.strictEqual(stack.layers[0].kind, 'base');
  assert.strictEqual(stack.layers[0].skinIndex, d.skins.cloth.skinIndex);
});

/* 2. base 求值 = 原蒙皮（4 骨归一化后） */
ok('base 层求值还原原蒙皮', () => {
  const d = makeDoc();
  const res = SS.evaluate(d, 'cloth');
  assert.strictEqual(res.count, 3);
  for (let v = 0; v < 3; v++) {
    const w = weightAt(res, v);
    assert(Math.abs((w[0] || 0) - 1) < 1e-6, '顶点 ' + v + ' 应 100% 绑骨 0，实际 ' + JSON.stringify(w));
  }
});

/* 3. 最近表面传递：左/右顶点各取人体对应一侧，中间顶点 0.5/0.5 */
ok('transfer 按最近表面 + 重心插值传权重', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  const layer = SS.addLayer(d, 'cloth', {
    kind: 'transfer', from: 'body', mode: 'replace', opacity: 1
  });
  assert(layer, 'transfer 层未加入');
  const res = SS.evaluate(d, 'cloth');
  const w0 = weightAt(res, 0), w1 = weightAt(res, 1), w2 = weightAt(res, 2);
  assert(Math.abs((w0[0] || 0) - 1) < 1e-6, '左下应绑骨 0，实际 ' + JSON.stringify(w0));
  assert(Math.abs((w1[1] || 0) - 1) < 1e-6, '右下应绑骨 1，实际 ' + JSON.stringify(w1));
  assert(Math.abs((w2[0] || 0) - 0.5) < 1e-6, '中间骨 0 应为 0.5，实际 ' + JSON.stringify(w2));
  assert(Math.abs((w2[1] || 0) - 0.5) < 1e-6, '中间骨 1 应为 0.5，实际 ' + JSON.stringify(w2));
});

/* 4. 附加骨：按到骨段的距离衰减，权重占比与衰减函数一致 */
ok('addBones 按骨段距离衰减', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  /* 骨 2（tip）静止位置 [1,1,0]，衣服中间顶点在 [1,1,0.1]，距离 0.1。
   * radius 0.5 → t=0.8，smooth = t²(3-2t) = 0.896 */
  const layer = SS.addLayer(d, 'cloth', {
    kind: 'addBones', mode: 'add', opacity: 1,
    bones: [{ joint: 2, radius: 0.5, falloff: 'smooth' }]
  });
  assert(layer && layer.bones.length === 1, 'addBones 层未加入');
  const seg = SS.boneSegment(d, 'skel', 2);
  assert(seg, '骨段缺失');
  assert.deepStrictEqual(seg.head, [1, 1, 0]);
  const res = SS.evaluate(d, 'cloth');
  const w2 = weightAt(res, 2);
  /* base 全是骨 0（权重 1），附加骨贡献 0.896 */
  assert(Math.abs((w2[2] || 0) - 0.896 / 1.896) < 1e-3, '骨 2 占比不对：' + JSON.stringify(w2));
  assert(Math.abs(Object.keys(w2).reduce(function (s, k) { return s + w2[k]; }, 0) - 1) < 1e-6, '未归一化');
});

/* 5. 遮罩：只压低指定骨骼，不碰别的骨 */
ok('mask 按区域压低指定骨骼的权重', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  SS.addLayer(d, 'cloth', { kind: 'transfer', from: 'body', mode: 'replace', opacity: 1 });
  /* 衣服中间顶点 [1,1,0.1] 附近压掉骨 0 */
  const mk = SS.addLayer(d, 'cloth', {
    kind: 'mask', opacity: 1, bones: [0],
    region: { type: 'sphere', center: [1, 1, 0], radius: 0.5 }
  });
  assert(mk, 'mask 层未加入');
  const res = SS.evaluate(d, 'cloth');
  const w2 = weightAt(res, 2);
  assert((w2[0] || 0) < 0.2, '骨 0 未被压低：' + JSON.stringify(w2));
  assert((w2[1] || 0) > 0.8, '骨 1 不该被压低：' + JSON.stringify(w2));
  /* 远端顶点不受影响 */
  const w0 = weightAt(res, 0);
  assert(Math.abs((w0[0] || 0) - 1) < 1e-6, '区域外的顶点不应变化：' + JSON.stringify(w0));
});

/* 6. 超过 4 骨的影响被截断并归一化 */
ok('求值结果最多 4 骨且归一化', () => {
  const d = makeDoc();
  /* base 每顶点 4 骨（0/1/2/3 各 0.25），再叠一根附加骨 4 → 5 个影响，必须截到 4 */
  const rows = [];
  for (let v = 0; v < 3; v++) rows.push([0, 1, 2, 3]);
  d.skins.cloth.skinIndex = S.packSkinIndex([].concat.apply([], rows));
  d.skins.cloth.skinWeight = S.packSkinWeight([].concat.apply([], rows.map(function () {
    return [0.25, 0.25, 0.25, 0.25];
  })));
  const skel = d.skeletons.skel;
  while (skel.joints.length < 5) {
    skel.joints.push({
      name: 'j' + skel.joints.length, parent: 0,
      transform: { position: [0, 0, 0] }, inverseBind: []
    });
  }
  SS.ensure(d, 'cloth');
  SS.addLayer(d, 'cloth', {
    kind: 'addBones', mode: 'add', opacity: 1,
    bones: [{ joint: 4, radius: 10, falloff: 'linear' }]
  });
  const res = SS.evaluate(d, 'cloth');
  for (let v = 0; v < 3; v++) {
    const w = weightAt(res, v);
    assert(Object.keys(w).length <= 4, '超过 4 骨：' + JSON.stringify(w));
    const sum = Object.keys(w).reduce(function (s, k) { return s + w[k]; }, 0);
    assert(Math.abs(sum - 1) < 1e-6, '未归一化：' + sum);
  }
});

/* 7. bake 写回 doc.skins 并推进 revision.skin */
ok('bake 写回烘焙结果', () => {
  const d = makeDoc();
  const before = d.skins.cloth.skinIndex;
  SS.ensure(d, 'cloth');
  SS.addLayer(d, 'cloth', { kind: 'transfer', from: 'body', mode: 'replace', opacity: 1 });
  const rev = d.revision.skin || 0;
  SS.bake(d, 'cloth');
  assert.notStrictEqual(d.skins.cloth.skinIndex, before, '蒙皮未被改写');
  assert.strictEqual(d.revision.skin, rev + 1);
  const res = SS.evaluate(d, 'cloth');
  /* 烘焙后 base 仍是旧权重（ensure 不会再生成），但求值依旧先 base 再 transfer，结果稳定 */
  assert(Math.abs((weightAt(res, 1)[1] || 0) - 1) < 1e-6);
});

/* 8. 快照 / 校验兼容：skinStacks 跟着文档走 */
ok('skinStacks 通过校验与快照往返', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  SS.addLayer(d, 'cloth', { kind: 'transfer', from: 'body', opacity: 1 });
  const snap = S.snapshot(d);
  assert(snap.skinStacks && snap.skinStacks.cloth, '快照没带权重栈');
  const v = S.validate(Object.assign({}, makeRaw(), { skinStacks: snap.skinStacks }));
  assert(v.ok, '校验失败：' + JSON.stringify(v.errors));
  assert(v.doc.skinStacks.cloth, '校验后权重栈丢失');
  assert.strictEqual(v.doc.skinStacks.cloth.layers.length, 2);
  S.applySnapshot(d, snap);
  assert(d.skinStacks.cloth, '回滚后权重栈丢失');
});

/* 9. 删节点回收权重栈 */
ok('删除网格节点回收对应权重栈', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  assert(d.skinStacks.cloth, '前置条件：应有权重栈');
  assert(S.removeNode(d, 'cloth'), '删节点失败');
  assert(!d.skinStacks.cloth, '权重栈未回收');
});

/* 10. 坏层被跳过，不影响正常层 */
ok('非法层被跳过，正常层仍生效', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  SS.addLayer(d, 'cloth', { kind: 'nope' });
  SS.addLayer(d, 'cloth', { kind: 'transfer' });       /* 缺 from */
  SS.addLayer(d, 'cloth', { kind: 'addBones', bones: [] });
  SS.addLayer(d, 'cloth', { kind: 'mask' });           /* 缺 region */
  assert.strictEqual(d.skinStacks.cloth.layers.length, 1, '坏层没被丢弃');
  const res = SS.evaluate(d, 'cloth');
  assert(Math.abs((weightAt(res, 0)[0] || 0) - 1) < 1e-6);
});

if (failed) {
  console.log('\n失败 ' + failed + ' 项');
  process.exit(1);
}
console.log('\n全部通过');

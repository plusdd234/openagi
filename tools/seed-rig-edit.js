/* 骨架编辑 / 权重画笔纯逻辑测试：不启浏览器，直接校验 seed-rig-edit。
 * 用法：node tools/seed-rig-edit.js
 * 覆盖：矩阵往返 / 增删改关节 / 换父级保持世界位置 / 蒙皮重映射 /
 *       权重读写 / 画笔加减 / 平滑。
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
require('../js/seed-rig-edit.js');
const S = globalThis.SeedModel.Scene;
const SS = globalThis.SeedSkinStack;
const RE = globalThis.SeedRigEdit;

let failed = 0;
function ok(name, fn) {
  try { fn(); console.log(' ✅ ' + name); }
  catch (e) { failed++; console.log(' ❌ ' + name + ' · ' + (e && e.message)); }
}
function near(a, b, eps) {
  return Math.abs(a - b) <= (eps == null ? 1e-5 : eps);
}
function nearArr(a, b, eps) {
  assert.strictEqual(a.length, b.length, '长度不一致');
  for (let i = 0; i < a.length; i++) assert(near(a[i], b[i], eps), '下标 ' + i + '：' + a[i] + ' ≠ ' + b[i]);
}
function matNear(a, b, eps) { nearArr(a, b, eps == null ? 1e-5 : eps); }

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

/* 每行 [骨, 权重] 的简写，补满 4 槽 */
function flat(rows) {
  const index = [], weight = [];
  rows.forEach(function (r) {
    for (let k = 0; k < 4; k++) {
      index.push(r[k] ? r[k][0] : 0);
      weight.push(r[k] ? r[k][1] : 0);
    }
  });
  return { index: index, weight: weight };
}

const bodyMesh = makeMesh(
  [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]],
  [[0, 1, 2, 3]]
);
const clothMesh = makeMesh(
  [[0, 0, 0.1], [2, 0, 0.1], [2, 2, 0.1], [0, 2, 0.1]],
  [[0, 1, 2, 3]]
);

const baseJoints = [
  { name: 'root', parent: -1, transform: { position: [0, 0, 0] } },
  { name: 'mid', parent: 0, transform: { position: [1, 0, 0] } },
  { name: 'tip', parent: 1, transform: { position: [0, 1, 0] } }
];

/* 人体权重：覆盖 3 根骨，且 v3 只绑 mid（删 mid 后整顶点会变全零） */
const bodyW = flat([
  [[0, 0.4], [1, 0.3], [2, 0.3]],
  [[0, 0.5], [1, 0.25], [2, 0.25]],
  [[2, 0.5], [1, 0.5]],
  [[1, 1]]
]);
const clothSimple = flat([[[0, 1]], [[0, 1]], [[0, 1]], [[0, 1]]]);
const clothSpread = flat([[[0, 1]], [[1, 1]], [[2, 1]], [[0, 1]]]);

function makeRaw(opts) {
  opts = opts || {};
  return {
    schemaVersion: S.SCHEMA_VERSION,
    assetId: 'test-rig-edit',
    name: '骨架编辑测试',
    meshes: { body: bodyMesh, cloth: clothMesh },
    nodes: [
      { id: 'body', name: '人体', meshRef: 'body' },
      { id: 'cloth', name: '衣服', meshRef: 'cloth' }
    ],
    skeletons: {
      skel: {
        id: 'skel', name: '测试骨架', nodeId: '',
        joints: opts.joints || baseJoints
      }
    },
    skins: {
      body: {
        skeleton: 'skel',
        skinIndex: opts.bodyIndex || bodyW.index,
        skinWeight: opts.bodyWeight || bodyW.weight
      },
      cloth: {
        skeleton: 'skel',
        skinIndex: opts.clothIndex || clothSimple.index,
        skinWeight: opts.clothWeight || clothSimple.weight
      }
    }
  };
}

function makeDoc(opts) {
  const v = S.validate(makeRaw(opts));
  assert(v.ok, '文档校验失败：' + JSON.stringify(v.errors));
  return v.doc;
}

function slotWeight(rows, vertex, bone) {
  let total = 0;
  for (let k = 0; k < 4; k++) {
    if (rows.index[vertex * 4 + k] === bone) total += rows.weight[vertex * 4 + k];
  }
  return total;
}
function slotSum(rows, vertex) {
  let total = 0;
  for (let k = 0; k < 4; k++) total += rows.weight[vertex * 4 + k];
  return total;
}

/* 1. composeTRS / decompose 往返 */
ok('composeTRS / decompose 往返（位置 / 旋转 / 缩放）', () => {
  const input = {
    position: [1, -2, 3],
    rotation: [0.2, 0.3, -0.1, 0.9],
    scale: [2, 3, 4]
  };
  const m = RE.composeTRS(input);
  assert.strictEqual(m.length, 16);
  const back = RE.decompose(m);
  nearArr(back.position, [1, -2, 3]);
  nearArr(back.scale, [2, 3, 4]);
  /* composeTRS 内部会归一化四元数，比较时先把输入也归一化，只看方向 */
  const qn = Math.hypot(0.2, 0.3, -0.1, 0.9);
  const qi = [0.2 / qn, 0.3 / qn, -0.1 / qn, 0.9 / qn];
  const qBack = RE.decompose(RE.composeTRS({ rotation: qi })).rotation;
  const dot = Math.abs(qBack[0] * qi[0] + qBack[1] * qi[1] + qBack[2] * qi[2] + qBack[3] * qi[3]);
  assert(near(dot, 1, 1e-6), '四元数点积 ' + dot);
  /* 负缩放：分解要把镜像符号留在某个轴上，重组后必须还原原矩阵 */
  const neg = RE.composeTRS({ position: [0.5, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [-1, 2, 1] });
  const negBack = RE.decompose(neg);
  assert(negBack.scale[0] < 0, '负缩放符号丢了');
  matNear(RE.composeTRS(negBack), neg);
});

ok('multiply / invert：world * inverseBind ≈ 单位阵', () => {
  const m = RE.composeTRS({ position: [1, 2, 3], rotation: [0.1, 0.2, 0.3, 0.9], scale: [2, 2, 2] });
  const inv = RE.invert(m);
  assert(inv, '可逆矩阵返回 null');
  matNear(RE.multiply(m, inv), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.strictEqual(RE.invert([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), null);
});

/* 2. addJoint */
ok('addJoint 追加到末尾并重算 inverseBind', () => {
  const d = makeDoc();
  const rev = d.revision.skin || 0;
  const at = RE.addJoint(d, 'skel', { parent: 2, position: [0, 0, 1], name: 'new' });
  assert.strictEqual(at, 3);
  assert.strictEqual(d.skeletons.skel.joints.length, 4);
  assert.strictEqual(d.skeletons.skel.joints[3].name, 'new');
  assert.strictEqual(d.skeletons.skel.joints[3].parent, 2);
  assert.deepStrictEqual(RE.worldPositions(d.skeletons.skel)[3], [1, 1, 1]);
  const w = RE.worldMatrices(d.skeletons.skel)[3];
  matNear(RE.multiply(w, d.skeletons.skel.joints[3].inverseBind),
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.strictEqual(d.revision.skin, rev + 1);

  const bad = RE.addJoint(d, 'skel', { parent: 99 });
  assert.strictEqual(bad, 4, '非法 parent 仍应追加');
  assert.strictEqual(d.skeletons.skel.joints[4].parent, -1);
  assert.strictEqual(d.skeletons.skel.joints[4].name, 'joint 4');
  assert.strictEqual(RE.addJoint(d, 'ghost', {}), -1);
});

/* 3. setJointTransform */
ok('setJointTransform 后子关节世界位置跟着变', () => {
  const d = makeDoc();
  const rev = d.revision.skin || 0;
  assert.strictEqual(RE.setJointTransform(d, 'skel', 1, { position: [2, 0, 0] }), true);
  assert.deepStrictEqual(RE.worldPositions(d.skeletons.skel)[2], [2, 1, 0]);
  const tip = d.skeletons.skel.joints[2];
  matNear(RE.multiply(RE.worldMatrices(d.skeletons.skel)[2], tip.inverseBind),
    [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.strictEqual(d.revision.skin, rev + 1);
  assert.strictEqual(RE.setJointTransform(d, 'skel', 9, { position: [0, 0, 0] }), false);
});

/* 4. setJointParent */
ok('setJointParent 保持世界位置且拒绝成环 / 自指', () => {
  const d = makeDoc();
  assert.strictEqual(RE.setJointParent(d, 'skel', 0, 1), false, '父级是自己的后代');
  assert.strictEqual(RE.setJointParent(d, 'skel', 1, 2), false, '父级是自己的后代');
  assert.strictEqual(RE.setJointParent(d, 'skel', 1, 1), false, '自指');
  assert.strictEqual(RE.setJointParent(d, 'skel', 1, 9), false, '越界');
  const rev = d.revision.skin || 0;
  assert.strictEqual(RE.setJointParent(d, 'skel', 2, -1), true);
  assert.strictEqual(d.skeletons.skel.joints[2].parent, -1);
  assert.deepStrictEqual(RE.worldPositions(d.skeletons.skel)[2], [1, 1, 0]);
  nearArr(d.skeletons.skel.joints[2].transform.position, [1, 1, 0]);
  assert.strictEqual(d.revision.skin, rev + 1);
});

/* 5. removeJoint */
ok('removeJoint 保留子关节世界位置并重映射 skinIndex', () => {
  const d = makeDoc();
  const rev = d.revision.skin || 0;
  const beforeTip = RE.worldPositions(d.skeletons.skel)[2].slice();
  assert.strictEqual(RE.removeJoint(d, 'skel', 1), true);
  const joints = d.skeletons.skel.joints;
  assert.strictEqual(joints.length, 2);
  assert.strictEqual(joints[1].name, 'tip');
  assert.strictEqual(joints[1].parent, 0);
  nearArr(RE.worldPositions(d.skeletons.skel)[1], beforeTip);

  const idx = S.unpackSkinIndex(d.skins.body.skinIndex);
  const wgt = S.unpackSkinWeight(d.skins.body.skinWeight);
  /* v0：骨 1 的槽清零，骨 2 左移成 1 */
  assert.deepStrictEqual(idx.slice(0, 4), [0, 0, 1, 0]);
  nearArr(wgt.slice(0, 4), [0.4, 0, 0.3, 0]);
  /* v3 只绑被删骨 → 全零顶点回退骨 0 / 权重 1 */
  assert.deepStrictEqual(idx.slice(12, 16), [0, 0, 0, 0]);
  nearArr(wgt.slice(12, 16), [1, 0, 0, 0]);
  assert.strictEqual(d.revision.skin, rev + 1);
  assert.strictEqual(RE.removeJoint(d, 'skel', 9), false);
});

ok('removeJoint 允许删到 0 根：蒙皮写 0/0 而非回退骨 0', () => {
  const d = makeDoc({ joints: [{ name: 'root', parent: -1 }] });
  assert.strictEqual(RE.removeJoint(d, 'skel', 0), true);
  assert.strictEqual(d.skeletons.skel.joints.length, 0);
  const idx = S.unpackSkinIndex(d.skins.cloth.skinIndex);
  const wgt = S.unpackSkinWeight(d.skins.cloth.skinWeight);
  assert.strictEqual(idx.length, 16);
  assert(idx.every(v => v === 0), 'skinIndex 应全 0');
  assert(wgt.every(v => v === 0), 'skinWeight 应全 0');
  const bodyIdx = S.unpackSkinIndex(d.skins.body.skinIndex);
  assert(bodyIdx.every(v => v === 0), '人体蒙皮也应全 0');
});

ok('remapSkinIndex 纯函数：大于减一 / 等于清零 / 全零回退', () => {
  const r = RE.remapSkinIndex(
    [0, 1, 2, 3],
    [0.25, 0.25, 0.25, 0.25],
    1
  );
  assert.deepStrictEqual(r.index, [0, 0, 1, 2]);
  nearArr(r.weight, [0.25, 0, 0.25, 0.25]);
  const zero = RE.remapSkinIndex([1, 0, 0, 0], [1, 0, 0, 0], 1);
  assert.deepStrictEqual(zero.index, [0, 0, 0, 0]);
  nearArr(zero.weight, [1, 0, 0, 0]);
});

/* 6. weightRows / writeWeightRows */
ok('weightRows / writeWeightRows 往返（无权重栈时写 doc.skins）', () => {
  const d = makeDoc();
  const rows = RE.weightRows(d, 'cloth');
  assert(rows.index instanceof Int32Array);
  assert(rows.weight instanceof Float32Array);
  assert.strictEqual(rows.index.length, 16);
  nearArr(Array.from(rows.weight.slice(0, 4)), [1, 0, 0, 0]);
  rows.index[1] = 1;
  rows.weight[0] = 0.7;
  rows.weight[1] = 0.3;
  const rev = d.revision.skin || 0;
  assert.strictEqual(RE.writeWeightRows(d, 'cloth', rows.index, rows.weight), true);
  const back = RE.weightRows(d, 'cloth');
  assert.deepStrictEqual(Array.from(back.index.slice(0, 4)), [0, 1, 0, 0]);
  nearArr(Array.from(back.weight.slice(0, 4)), [0.7, 0.3, 0, 0], 1e-6);
  assert.strictEqual(d.revision.skin, rev + 1);
  assert.strictEqual(RE.writeWeightRows(d, 'ghost', rows.index, rows.weight), false);
});

ok('weightRows 优先读权重栈 base 层', () => {
  const d = makeDoc();
  SS.ensure(d, 'cloth');
  const baseIndex = d.skinStacks.cloth.layers[0].skinIndex;
  d.skins.cloth.skinIndex = S.packSkinIndex(new Array(16).fill(2));
  d.skins.cloth.skinWeight = S.packSkinWeight(new Array(16).fill(0.25));
  const rows = RE.weightRows(d, 'cloth');
  assert.strictEqual(rows.index[0], 0, '读到的不是 base 层');
  RE.writeWeightRows(d, 'cloth', rows.index, rows.weight);
  assert.strictEqual(d.skinStacks.cloth.layers[0].skinIndex, baseIndex, '写回没落到 base 层');
  assert.strictEqual(d.skins.cloth.skinIndex, S.packSkinIndex(new Array(16).fill(2)), '不该改 doc.skins');
});

/* 7. applyWeightStroke */
ok('applyWeightStroke add 后目标骨升高且每顶点总和为 1', () => {
  const d = makeDoc();
  const hits = [0, 1, 2, 3].map(v => ({ vertex: v, falloff: 1 }));
  assert.strictEqual(RE.applyWeightStroke(d, 'cloth', hits, 1, 0.5, 'add'), true);
  let rows = RE.weightRows(d, 'cloth');
  for (let v = 0; v < 4; v++) {
    near(slotSum(rows, v), 1, 1e-6);
    near(slotWeight(rows, v, 1), 0.5, 1e-6);
    near(slotWeight(rows, v, 0), 0.5, 1e-6);
  }
  /* subtract 把刚加的全扣回去 */
  assert.strictEqual(RE.applyWeightStroke(d, 'cloth', hits, 1, 0.5, 'subtract'), true);
  rows = RE.weightRows(d, 'cloth');
  for (let v = 0; v < 4; v++) {
    near(slotSum(rows, v), 1, 1e-6);
    near(slotWeight(rows, v, 1), 0, 1e-6);
    near(slotWeight(rows, v, 0), 1, 1e-6);
  }
});

ok('applyWeightStroke 4 槽已满时替换最小权重槽', () => {
  const four = flat([[[0, 0.25], [1, 0.25], [2, 0.25], [3, 0.25]],
  [[0, 0.25], [1, 0.25], [2, 0.25], [3, 0.25]],
  [[0, 0.25], [1, 0.25], [2, 0.25], [3, 0.25]],
  [[0, 0.25], [1, 0.25], [2, 0.25], [3, 0.25]]]);
  const d = makeDoc({ clothIndex: four.index, clothWeight: four.weight });
  assert.strictEqual(RE.applyWeightStroke(d, 'cloth', [{ vertex: 0, falloff: 1 }], 5, 0.5, 'add'), true);
  const rows = RE.weightRows(d, 'cloth');
  near(slotWeight(rows, 0, 5), 0.5 / 0.875, 1e-5);
  near(slotSum(rows, 0), 1, 1e-6);
  assert.strictEqual(rows.index.length, 16, '槽数不能超过 4');
});

/* 8. smoothWeights */
ok('smoothWeights 让目标顶点向邻居均值靠拢且总和为 1', () => {
  const d = makeDoc({ clothIndex: clothSpread.index, clothWeight: clothSpread.weight });
  const before = RE.weightRows(d, 'cloth');
  near(slotWeight(before, 0, 1), 0, 1e-6);
  assert.strictEqual(RE.smoothWeights(d, 'cloth', [0], 1, 1), true);
  const after = RE.weightRows(d, 'cloth');
  /* v0 的邻居是 v1(骨 1 = 1)、v2(0)、v3(0)，均值 1/3 */
  near(slotWeight(after, 0, 1), 1 / 3, 1e-5);
  near(slotWeight(after, 0, 0), 2 / 3, 1e-5);
  near(slotSum(after, 0), 1, 1e-6);
  /* 未指定的顶点不动 */
  near(slotWeight(after, 1, 1), 1, 1e-6);
  assert.strictEqual(RE.smoothWeights(d, 'ghost', [0], 1, 1), false);
});

if (failed) {
  console.log('\n失败 ' + failed + ' 项');
  process.exit(1);
}
console.log('\n全部通过');

/* 场景图（v2.4）纯逻辑测试：不启浏览器，直接校验 seed-model-scene 的数据层。
 * 用法：node tools/seed-scene-graph.js
 * 覆盖：parent 归一化 / 成环断开 / 子集查询 / 世界变换 / 有效可见性 / 删除上提。
 */
const assert = require('assert');
/* 数据层只依赖槽位归属的「读取」；测试不需要真网格，给一个空实现 */
globalThis.MDMaterialSlots = {
  usedSlots: function () { return []; },
  uniq: function (list) {
    var seen = Object.create(null);
    return (list || []).filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; });
  },
};
require('../js/seed-mesh-core.js');
require('../js/seed-model-scene.js');
const S = globalThis.SeedModel.Scene;

let failed = 0;
function ok(name, fn) {
  try { fn(); console.log(' ✅ ' + name); }
  catch (e) { failed++; console.log(' ❌ ' + name + ' · ' + (e && e.message)); }
}

function docWith(nodes) {
  const mesh = globalThis.SeedModel.Mesh.toJSON(globalThis.SeedModel.Mesh.create());
  const d = S.validate({
    meshes: { main: mesh },
    nodes: nodes.map(function (n) { return Object.assign({ mesh: 'main' }, n); }),
  });
  assert(d.ok, '文档校验失败：' + JSON.stringify(d.errors));
  return d.doc;
}

/* 1. 非法 parent 降级为根；正常 parent 保留 */
ok('不存在的 parent 被清成根', () => {
  const d = docWith([
    { id: 'a', name: 'A', parent: 'ghost' },
    { id: 'b', name: 'B', parent: 'a' }
  ]);
  assert.strictEqual(S.nodeById(d, 'a').parent, null);
  assert.strictEqual(S.nodeById(d, 'b').parent, 'a');
});

ok('自指 parent 被清成根', () => {
  const d = docWith([{ id: 'a', name: 'A', parent: 'a' }]);
  assert.strictEqual(S.nodeById(d, 'a').parent, null);
});

ok('互相成环不会留下环', () => {
  const d = docWith([
    { id: 'a', name: 'A', parent: 'b' },
    { id: 'b', name: 'B', parent: 'a' }
  ]);
  const pa = S.nodeById(d, 'a').parent;
  const pb = S.nodeById(d, 'b').parent;
  assert(!(pa === 'b' && pb === 'a'), '仍然是 a↔b 环');
});

/* 2. 查询 */
ok('childrenOf / subtreeIds / orderedNodes', () => {
  const d = docWith([
    { id: 'root', name: 'R' },
    { id: 'c1', name: 'C1', parent: 'root' },
    { id: 'c2', name: 'C2', parent: 'root' },
    { id: 'g1', name: 'G1', parent: 'c1' }
  ]);
  assert.deepStrictEqual(S.childrenOf(d, 'root').map(n => n.id), ['c1', 'c2']);
  assert.deepStrictEqual(S.subtreeIds(d, 'root'), ['root', 'c1', 'g1', 'c2']);
  assert.deepStrictEqual(S.orderedNodes(d).map(n => n.id), ['root', 'c1', 'g1', 'c2']);
});

/* 3. setParent 拒绝非法操作 */
ok('setParent 拒绝自指 / 不存在的父级 / 成环', () => {
  const d = docWith([
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B', parent: 'a' },
    { id: 'c', name: 'C', parent: 'b' }
  ]);
  assert.strictEqual(S.setParent(d, 'a', 'a'), false);
  assert.strictEqual(S.setParent(d, 'a', 'ghost'), false);
  assert.strictEqual(S.setParent(d, 'a', 'c'), false, 'a 变成 c 的子级会成环');
  assert.strictEqual(S.setParent(d, 'c', 'a'), true);
  assert.strictEqual(S.nodeById(d, 'c').parent, 'a');
  assert.strictEqual(S.setParent(d, 'c', null), true);
  assert.strictEqual(S.nodeById(d, 'c').parent, null);
});

/* 4. 世界变换 = 祖先链 ∘ 局部变换 */
ok('世界变换：平移累加', () => {
  const d = docWith([
    { id: 'p', name: 'P', transform: { position: [10, 0, 0] } },
    { id: 'c', name: 'C', parent: 'p', transform: { position: [0, 5, 0] } }
  ]);
  const w = S.worldTransformOf(d, 'c');
  assert.deepStrictEqual(w.position.map(v => Math.round(v)), [10, 5, 0]);
});

ok('世界变换：父级 90° 旋转', () => {
  const s = Math.SQRT1_2;
  const d = docWith([
    { id: 'p', name: 'P', transform: { rotation: [0, 0, s, s] } },
    { id: 'c', name: 'C', parent: 'p', transform: { position: [1, 0, 0] } }
  ]);
  const w = S.worldTransformOf(d, 'c');
  assert(Math.abs(w.position[0]) < 1e-6, 'x=' + w.position[0]);
  assert(Math.abs(w.position[1] - 1) < 1e-6, 'y=' + w.position[1]);
});

ok('世界变换：父级缩放作用于子级位移', () => {
  const d = docWith([
    { id: 'p', name: 'P', transform: { scale: [2, 2, 2] } },
    { id: 'c', name: 'C', parent: 'p', transform: { position: [1, 0, 0] } }
  ]);
  assert.deepStrictEqual(S.worldTransformOf(d, 'c').position, [2, 0, 0]);
});

/* 5. 可见性继承 */
ok('父级隐藏 → 子级不可见', () => {
  const d = docWith([
    { id: 'p', name: 'P', visible: false },
    { id: 'c', name: 'C', parent: 'p' }
  ]);
  assert.strictEqual(S.visibleOf(d, 'p'), false);
  assert.strictEqual(S.visibleOf(d, 'c'), false);
  S.nodeById(d, 'p').visible = true;
  assert.strictEqual(S.visibleOf(d, 'c'), true);
});

/* 6. 删除父节点：子级上提到原父级的位置，不悬空 */
ok('删除父节点后子级上提', () => {
  const d = docWith([
    { id: 'g', name: 'G' },
    { id: 'p', name: 'P', parent: 'g' },
    { id: 'c', name: 'C', parent: 'p' }
  ]);
  S.removeNode(d, 'p');
  assert.strictEqual(S.nodeById(d, 'c').parent, 'g');
});

/* 7. 快照往返保留 parent */
ok('撤销快照保留父子关系', () => {
  const d = docWith([
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B', parent: 'a' }
  ]);
  const snap = S.snapshot(d);
  S.setParent(d, 'b', null);
  S.applySnapshot(d, snap);
  assert.strictEqual(S.nodeById(d, 'b').parent, 'a');
});

/* 8. 骨架 / 蒙皮资源（阶段 2） */
const emptyMesh = globalThis.SeedModel.Mesh.toJSON(globalThis.SeedModel.Mesh.create());

function rigDoc(extra) {
  const raw = Object.assign({
    meshes: { main: emptyMesh },
    nodes: [{ id: 'body', name: 'BODY', mesh: 'main' }, { id: 'rig', name: '骨架', type: 'group' }],
    skeletons: { s1: { id: 's1', nodeId: 'rig', joints: [{ name: 'root', parent: -1 }] } },
    skins: { main: { skeleton: 's1' } }
  }, extra || {});
  const d = S.validate(raw);
  assert(d.ok, '文档校验失败：' + JSON.stringify(d.errors));
  return d.doc;
}

ok('权重打包 / 解包（Int32 / Float32）', () => {
  const idx = [0, 1, 2, 3, 7, 0, 0, 0];
  const wgt = [0.5, 0.25, 0.25, 0, 1, 0, 0, 0];
  assert.deepStrictEqual(S.unpackSkinIndex(S.packSkinIndex(idx)), idx);
  assert.deepStrictEqual(S.unpackSkinWeight(S.packSkinWeight(wgt)), wgt);
});

ok('组节点：type / getMesh / 大纲层级', () => {
  const d = rigDoc();
  const g = S.nodeById(d, 'rig');
  assert.strictEqual(g.type, 'group');
  assert.strictEqual(S.getMesh(d, g), null);
  assert.deepStrictEqual(S.orderedNodes(d).map(n => n.id), ['body', 'rig']);
  assert.strictEqual(S.childrenOf(d, 'rig').length, 0);
});

ok('骨架成环被断开', () => {
  const d = rigDoc({
    skeletons: { s1: { id: 's1', joints: [{ parent: 2 }, { parent: 0 }, { parent: 1 }] } }
  });
  const joints = d.skeletons.s1.joints;
  joints.forEach(function (j, i) {
    let cur = j.parent, guard = 0;
    while (cur >= 0 && guard++ <= joints.length) {
      assert.notStrictEqual(cur, i, '关节 ' + i + ' 仍在环里');
      cur = joints[cur] ? joints[cur].parent : -1;
    }
  });
});

ok('蒙皮引用不存在的骨架 / 网格会被丢弃', () => {
  const d1 = rigDoc({ skins: { main: { skeleton: 'ghost' } } });
  assert.strictEqual(d1.skins.main, undefined);
  const d2 = rigDoc({ skins: { ghost: { skeleton: 's1' } } });
  assert.strictEqual(d2.skins.ghost, undefined);
});

ok('快照往返保留骨架与蒙皮', () => {
  const d = rigDoc({
    skins: { main: { skeleton: 's1', skinIndex: S.packSkinIndex([0, 0, 0, 0]), skinWeight: S.packSkinWeight([1, 0, 0, 0]) } }
  });
  const snap = S.snapshot(d);
  delete d.skins.main;
  S.applySnapshot(d, snap);
  assert(d.skins.main, '蒙皮没有恢复');
  assert.strictEqual(d.skins.main.skeleton, 's1');
});

ok('删除骨架根节点会一并回收骨架与蒙皮', () => {
  const d = rigDoc({
    skins: { main: { skeleton: 's1', skinIndex: S.packSkinIndex([0, 0, 0, 0]), skinWeight: S.packSkinWeight([1, 0, 0, 0]) } }
  });
  S.removeNode(d, 'rig');
  assert.deepStrictEqual(Object.keys(d.skeletons), []);
  assert.strictEqual(d.skins.main, undefined);
});


console.log(failed ? '\n❌ 失败 ' + failed + ' 项' : '\n✅ 全部通过');
process.exit(failed ? 1 : 0);

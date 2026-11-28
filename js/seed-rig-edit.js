/* 骨架编辑 + 权重画笔（数据层）
 *
 * 只做「改数据」：改骨架关节、重算绑定矩阵、改权重。渲染 / 撤销 / UI 由调用方负责。
 * 不依赖 THREE / DOM，可在 Node 里直接测；也不需要场景图编辑器已打开。
 *
 * 坐标口径：模型根空间、静止姿态；矩阵列主序，与 THREE.Matrix4.fromArray/toArray 一致。
 *
 * 对外（window.SeedRigEdit）：
 *   矩阵：composeTRS / multiply / invert / decompose / worldMatrices / worldPositions
 *   骨骼：jointChildren / recomputeInverseBinds / addJoint / removeJoint /
 *         setJointParent / setJointTransform / renameJoint / remapSkinIndex
 *   权重：weightRows / writeWeightRows / applyWeightStroke / smoothWeights
 *
 * 依赖 Scene 的打包 / 解包与活网格缓存；Scene 缺失时所有函数安全返回 null/false，
 * 不抛错 —— 这个文件也会被纯逻辑测试直接 require。
 */
(function (global) {
  'use strict';

  var RE = global.SeedRigEdit = global.SeedRigEdit || {};
  var S = global.SeedModel && global.SeedModel.Scene;
  var MAX_INFLUENCES = 4;
  var EPS = 1e-6;
  var IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  /* 加载顺序不保证：第一次用到时再取一次，避免脚本先于 seed-model-scene 执行 */
  function scene() {
    if (!S && global.SeedModel && global.SeedModel.Scene) S = global.SeedModel.Scene;
    return S || null;
  }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function quatNorm(q) {
    var len = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if (!(len > 1e-8)) return [0, 0, 0, 1];
    return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
  }

  /* 局部 TRS 的归一化：文档里允许缺字段，缺就补默认值；四元数必须归一化，
   * 否则 decompose / compose 往返会累积缩放误差。 */
  function trsOf(t) {
    var o = isObj(t) ? t : {};
    var p = Array.isArray(o.position) ? o.position : [];
    var r = Array.isArray(o.rotation) ? o.rotation : [];
    var s = Array.isArray(o.scale) ? o.scale : [];
    return {
      position: [num(p[0], 0), num(p[1], 0), num(p[2], 0)],
      rotation: quatNorm([num(r[0], 0), num(r[1], 0), num(r[2], 0), num(r[3], 1)]),
      scale: [num(s[0], 1) || 1, num(s[1], 1) || 1, num(s[2], 1) || 1]
    };
  }

  function bumpSkinRevision(doc) {
    if (!doc) return;
    doc.revision = isObj(doc.revision) ? doc.revision : {};
    doc.revision.skin = Math.max(0, Math.round(num(doc.revision.skin, 0))) + 1;
  }

  /* ---------------- 矩阵（列主序，与 THREE.Matrix4.elements 一致） ---------------- */

  /* T * R * S：先缩放、再旋转、最后平移 */
  function composeTRS(t) {
    var q = trsOf(t);
    var p = q.position, r = q.rotation, s = q.scale;
    var x = r[0], y = r[1], z = r[2], w = r[3];
    var xx = x * x, yy = y * y, zz = z * z;
    var xy = x * y, xz = x * z, yz = y * z;
    var wx = w * x, wy = w * y, wz = w * z;
    return [
      (1 - 2 * (yy + zz)) * s[0], 2 * (xy + wz) * s[0], 2 * (xz - wy) * s[0], 0,
      2 * (xy - wz) * s[1], (1 - 2 * (xx + zz)) * s[1], 2 * (yz + wx) * s[1], 0,
      2 * (xz + wy) * s[2], 2 * (yz - wx) * s[2], (1 - 2 * (xx + yy)) * s[2], 0,
      p[0], p[1], p[2], 1
    ];
  }

  /* a * b：b 作为局部变换叠加在 a 之后 */
  function multiply(a, b) {
    var out = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  /* 4x4 通用求逆（余子式展开）。奇异 / 非有限时返回 null，
   * 让调用方决定降级（骨骼绑定退回单位阵，而不是把 NaN 写进文档）。 */
  function invert(m) {
    if (!m || m.length !== 16) return null;
    var a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
    var a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
    var a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
    var a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    var b00 = a00 * a11 - a01 * a10;
    var b01 = a00 * a12 - a02 * a10;
    var b02 = a00 * a13 - a03 * a10;
    var b03 = a01 * a12 - a02 * a11;
    var b04 = a01 * a13 - a03 * a11;
    var b05 = a02 * a13 - a03 * a12;
    var b06 = a20 * a31 - a21 * a30;
    var b07 = a20 * a32 - a22 * a30;
    var b08 = a20 * a33 - a23 * a30;
    var b09 = a21 * a32 - a22 * a31;
    var b10 = a21 * a33 - a23 * a31;
    var b11 = a22 * a33 - a23 * a32;
    var det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!isFinite(det) || Math.abs(det) < 1e-12) return null;
    var d = 1 / det;
    return [
      (a11 * b11 - a12 * b10 + a13 * b09) * d,
      (a02 * b10 - a01 * b11 - a03 * b09) * d,
      (a31 * b05 - a32 * b04 + a33 * b03) * d,
      (a22 * b04 - a21 * b05 - a23 * b03) * d,
      (a12 * b08 - a10 * b11 - a13 * b07) * d,
      (a00 * b11 - a02 * b08 + a03 * b07) * d,
      (a32 * b02 - a30 * b05 - a33 * b01) * d,
      (a20 * b05 - a22 * b02 + a23 * b01) * d,
      (a10 * b10 - a11 * b08 + a13 * b06) * d,
      (a01 * b08 - a00 * b10 - a03 * b06) * d,
      (a30 * b04 - a31 * b02 + a33 * b00) * d,
      (a21 * b02 - a20 * b04 - a23 * b00) * d,
      (a11 * b07 - a10 * b09 - a12 * b06) * d,
      (a00 * b09 - a01 * b07 + a02 * b06) * d,
      (a31 * b01 - a30 * b03 - a32 * b00) * d,
      (a20 * b03 - a21 * b01 + a22 * b00) * d
    ];
  }

  function det3(m) {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[4] * (m[1] * m[10] - m[2] * m[9]) +
      m[8] * (m[1] * m[6] - m[2] * m[5]);
  }
  function len3(x, y, z) { return Math.sqrt(x * x + y * y + z * z); }

  /* 列向量取长度得到缩放；行列式为负说明有镜像，把 x 缩放取负后
   * 剩下的旋转矩阵才是正交的，四元数才不会被当成「翻转 180°」。 */
  function decompose(m) {
    if (!m || m.length !== 16) return null;
    var sx = len3(m[0], m[1], m[2]);
    var sy = len3(m[4], m[5], m[6]);
    var sz = len3(m[8], m[9], m[10]);
    if (det3(m) < 0) sx = -sx;
    var zero = 1e-9;
    var r00 = Math.abs(sx) > zero ? m[0] / sx : 1;
    var r10 = Math.abs(sx) > zero ? m[1] / sx : 0;
    var r20 = Math.abs(sx) > zero ? m[2] / sx : 0;
    var r01 = Math.abs(sy) > zero ? m[4] / sy : 0;
    var r11 = Math.abs(sy) > zero ? m[5] / sy : 1;
    var r21 = Math.abs(sy) > zero ? m[6] / sy : 0;
    var r02 = Math.abs(sz) > zero ? m[8] / sz : 0;
    var r12 = Math.abs(sz) > zero ? m[9] / sz : 0;
    var r22 = Math.abs(sz) > zero ? m[10] / sz : 1;
    var trace = r00 + r11 + r22;
    var x, y, z, w, s;
    if (trace > 0) {
      s = Math.sqrt(trace + 1) * 2;
      w = 0.25 * s;
      x = (r21 - r12) / s;
      y = (r02 - r20) / s;
      z = (r10 - r01) / s;
    } else if (r00 > r11 && r00 > r22) {
      s = Math.sqrt(1 + r00 - r11 - r22) * 2;
      x = 0.25 * s;
      y = (r01 + r10) / s;
      z = (r02 + r20) / s;
      w = (r21 - r12) / s;
    } else if (r11 > r22) {
      s = Math.sqrt(1 + r11 - r00 - r22) * 2;
      y = 0.25 * s;
      x = (r01 + r10) / s;
      z = (r12 + r21) / s;
      w = (r02 - r20) / s;
    } else {
      s = Math.sqrt(1 + r22 - r00 - r11) * 2;
      z = 0.25 * s;
      x = (r02 + r20) / s;
      y = (r12 + r21) / s;
      w = (r10 - r01) / s;
    }
    return {
      position: [m[12], m[13], m[14]],
      rotation: quatNorm([x, y, z, w]),
      scale: [sx, sy, sz]
    };
  }

  /* parent 非法（越界 / 自指）按根处理；同时用状态位挡住成环，
   * 坏数据也只会退化成「该关节当根」，不会把页面卡死。 */
  function worldMatrices(skel) {
    var joints = (skel && skel.joints) || [];
    var n = joints.length;
    var out = new Array(n);
    var state = new Array(n);
    function resolve(i) {
      if (state[i] === 2) return out[i];
      var joint = joints[i] || {};
      var local = composeTRS(joint.transform);
      if (state[i] === 1) return local;
      state[i] = 1;
      var p = Math.round(num(joint.parent, -1));
      var pm = (p >= 0 && p < n && p !== i) ? resolve(p) : null;
      out[i] = pm ? multiply(pm, local) : local;
      state[i] = 2;
      return out[i];
    }
    for (var i = 0; i < n; i++) resolve(i);
    return out;
  }

  function worldPositions(skel) {
    var worlds = worldMatrices(skel);
    return worlds.map(function (m) { return [m[12], m[13], m[14]]; });
  }

  /* ---------------- 骨骼编辑 ---------------- */

  function skeletonOf(doc, skeletonId) {
    var skel = doc && doc.skeletons ? doc.skeletons[skeletonId] : null;
    return skel && Array.isArray(skel.joints) ? skel : null;
  }

  function jointChildren(skel, i) {
    var joints = (skel && skel.joints) || [];
    var out = [];
    for (var k = 0; k < joints.length; k++) {
      if (k !== i && Math.round(num(joints[k] && joints[k].parent, -1)) === i) out.push(k);
    }
    return out;
  }

  function recomputeInverseBinds(skel) {
    if (!skel || !Array.isArray(skel.joints)) return skel;
    var worlds = worldMatrices(skel);
    for (var i = 0; i < skel.joints.length; i++) {
      var inv = invert(worlds[i]);
      skel.joints[i].inverseBind = inv || IDENTITY.slice();
    }
    return skel;
  }

  function addJoint(doc, skeletonId, opts) {
    var skel = skeletonOf(doc, skeletonId);
    if (!skel) return -1;
    opts = isObj(opts) ? opts : {};
    var count = skel.joints.length;
    var parent = Math.round(num(opts.parent, -1));
    if (parent < 0 || parent >= count) parent = -1;
    var joint = {
      name: opts.name == null || opts.name === '' ? 'joint ' + count : String(opts.name),
      parent: parent,
      transform: trsOf({
        position: opts.position,
        rotation: opts.rotation,
        scale: opts.scale
      }),
      /* inverseBind 是「静止世界矩阵的逆」，必须由当前 TRS 推导；
       * 外部传入的值只作为初值，随后统一重算，避免与 transform 不一致。 */
      inverseBind: Array.isArray(opts.inverseBind) && opts.inverseBind.length === 16
        ? opts.inverseBind.slice()
        : IDENTITY.slice()
    };
    skel.joints.push(joint);
    recomputeInverseBinds(skel);
    bumpSkinRevision(doc);
    return count;
  }

  /* 删关节时把它的子关节上提一级，并保持世界变换：
   * newLocal = invert(parentWorld) * childWorld。这样删中段骨不会让模型「跳一下」。 */
  function removeJoint(doc, skeletonId, index, opts) {
    var skel = skeletonOf(doc, skeletonId);
    if (!skel) return false;
    var joints = skel.joints;
    var i = Math.round(num(index, -1));
    if (i < 0 || i >= joints.length) return false;
    opts = isObj(opts) ? opts : {};
    var reparent = opts.reparent !== false;

    var worlds = worldMatrices(skel);
    var parent = Math.round(num(joints[i] && joints[i].parent, -1));
    if (parent < 0 || parent >= joints.length || parent === i) parent = -1;
    var newParent = reparent ? parent : -1;

    var children = jointChildren(skel, i);
    var baseWorld = newParent >= 0 ? worlds[newParent] : IDENTITY;
    var invBase = invert(baseWorld) || IDENTITY.slice();
    children.forEach(function (c) {
      var local = multiply(invBase, worlds[c]);
      var trs = decompose(local);
      if (trs) joints[c].transform = trs;
      joints[c].parent = newParent;
    });

    joints.splice(i, 1);

    /* 下标左移：比被删关节大的 parent 全部 -1 */
    for (var k = 0; k < joints.length; k++) {
      var p = Math.round(num(joints[k].parent, -1));
      if (p < 0) { joints[k].parent = -1; continue; }
      if (p === i) joints[k].parent = -1;
      else if (p > i) joints[k].parent = p - 1;
      else joints[k].parent = p;
    }

    var sceneApi = scene();
    var changed = false;
    var hasJoints = joints.length > 0;
    if (sceneApi && sceneApi.packSkinIndex && sceneApi.packSkinWeight) {
      Object.keys(doc.skins || {}).forEach(function (meshRef) {
        var skin = doc.skins[meshRef];
        if (!skin || skin.skeleton !== skeletonId) return;
        var idx = sceneApi.unpackSkinIndex(skin.skinIndex) || [];
        var wgt = sceneApi.unpackSkinWeight(skin.skinWeight) || [];
        if (!hasJoints) {
          /* 已经删到 0 根：文档允许保留蒙皮，但骨 0 也不存在了。
           * 这里不能回退成「骨 0 / 权重 1」，否则引用的是空气；
           * 统一写 0/0，渲染层按无骨骼处理（比重映射出一个非法下标安全）。 */
          idx = idx.map(function () { return 0; });
          wgt = wgt.map(function () { return 0; });
        } else {
          var mapped = remapSkinIndex(idx, wgt, i);
          idx = mapped.index;
          wgt = mapped.weight;
        }
        skin.skinIndex = sceneApi.packSkinIndex(idx);
        skin.skinWeight = sceneApi.packSkinWeight(wgt);
        changed = true;
      });
    }

    recomputeInverseBinds(skel);
    if (changed) bumpSkinRevision(doc);
    return true;
  }

  /* 换父级同样保持世界变换；拒绝自指 / 越界 / 把父级挂到自己的后代上（成环）。 */
  function setJointParent(doc, skeletonId, index, parent) {
    var skel = skeletonOf(doc, skeletonId);
    if (!skel) return false;
    var joints = skel.joints;
    var i = Math.round(num(index, -1));
    if (i < 0 || i >= joints.length) return false;
    var p = Math.round(num(parent, -1));
    if (p < -1 || p >= joints.length) return false;
    if (p === i) return false;
    var cur = p, guard = 0;
    while (cur >= 0 && guard++ <= joints.length) {
      if (cur === i) return false;
      cur = Math.round(num(joints[cur] && joints[cur].parent, -1));
    }

    var worlds = worldMatrices(skel);
    var parentWorld = p >= 0 ? worlds[p] : IDENTITY;
    var local = multiply(invert(parentWorld) || IDENTITY.slice(), worlds[i]);
    var trs = decompose(local);
    if (trs) joints[i].transform = trs;
    joints[i].parent = p;
    recomputeInverseBinds(skel);
    bumpSkinRevision(doc);
    return true;
  }

  function setJointTransform(doc, skeletonId, index, trs) {
    var skel = skeletonOf(doc, skeletonId);
    if (!skel || !isObj(trs)) return false;
    var i = Math.round(num(index, -1));
    if (i < 0 || i >= skel.joints.length) return false;
    var cur = skel.joints[i].transform || {};
    var merged = {
      position: Array.isArray(cur.position) ? cur.position : [0, 0, 0],
      rotation: Array.isArray(cur.rotation) ? cur.rotation : [0, 0, 0, 1],
      scale: Array.isArray(cur.scale) ? cur.scale : [1, 1, 1]
    };
    ['position', 'rotation', 'scale'].forEach(function (key) {
      if (Array.isArray(trs[key])) merged[key] = trs[key];
    });
    skel.joints[i].transform = trsOf(merged);
    recomputeInverseBinds(skel);
    bumpSkinRevision(doc);
    return true;
  }

  function renameJoint(doc, skeletonId, index, name) {
    var skel = skeletonOf(doc, skeletonId);
    if (!skel) return false;
    var i = Math.round(num(index, -1));
    if (i < 0 || i >= skel.joints.length) return false;
    skel.joints[i].name = String(name == null ? '' : name);
    return true;
  }

  /* 纯函数：把一份扁平槽数据里对 removeIndex 的引用抹掉。
   * 被删槽清零；更大的下标左移一位。权重不做重新归一化（保持「被删骨的那部分
   * 影响直接消失」的语义），只有整顶点全零时回退骨 0 / 权重 1。 */
  function remapSkinIndex(indexArr, weightArr, removeIndex) {
    var srcI = indexArr || [];
    var srcW = weightArr || [];
    var n = Math.max(srcI.length, srcW.length);
    var outI = new Array(n);
    var outW = new Array(n);
    var r = Math.round(num(removeIndex, -1));
    var verts = Math.floor(n / 4);
    for (var v = 0; v < verts; v++) {
      var total = 0;
      for (var k = 0; k < 4; k++) {
        var s = v * 4 + k;
        var bone = Math.round(num(srcI[s], 0));
        var w = Math.max(0, num(srcW[s], 0));
        if (r >= 0 && bone === r) {
          bone = 0;
          w = 0;
        } else if (r >= 0 && bone > r) {
          bone -= 1;
        }
        outI[s] = bone;
        outW[s] = w;
        total += w;
      }
      if (total <= EPS) {
        outI[v * 4] = 0;
        outW[v * 4] = 1;
        for (var k2 = 1; k2 < 4; k2++) { outI[v * 4 + k2] = 0; outW[v * 4 + k2] = 0; }
      }
    }
    /* 尾部不足 4 个槽的脏数据原样保留，避免长度莫名变化 */
    for (var t = verts * 4; t < n; t++) {
      outI[t] = Math.round(num(srcI[t], 0));
      outW[t] = Math.max(0, num(srcW[t], 0));
    }
    return { index: outI, weight: outW };
  }

  /* ---------------- 权重读写 ---------------- */

  function baseLayerOf(doc, meshRef) {
    var stack = doc && doc.skinStacks && doc.skinStacks[meshRef];
    if (!stack || !Array.isArray(stack.layers)) return null;
    for (var i = 0; i < stack.layers.length; i++) {
      var layer = stack.layers[i];
      if (layer && layer.kind === 'base') return layer;
    }
    return null;
  }

  function toList(a) {
    if (Array.isArray(a)) return a;
    if (a && typeof a.length === 'number') {
      var out = new Array(a.length);
      for (var i = 0; i < a.length; i++) out[i] = a[i];
      return out;
    }
    return [];
  }

  /* 优先读权重栈的 base 层：画笔改的是「原始权重」，不是某次求值结果。 */
  function weightRows(doc, meshRef) {
    if (!doc || !meshRef) return null;
    var sceneApi = scene();
    if (!sceneApi || !sceneApi.unpackSkinIndex || !sceneApi.unpackSkinWeight) return null;
    var source = baseLayerOf(doc, meshRef) || (doc.skins && doc.skins[meshRef]);
    if (!source) return null;
    var index = sceneApi.unpackSkinIndex(source.skinIndex) || [];
    var weight = sceneApi.unpackSkinWeight(source.skinWeight) || [];
    return { index: new Int32Array(index), weight: new Float32Array(weight) };
  }

  function writeWeightRows(doc, meshRef, indexArr, weightArr) {
    if (!doc || !meshRef) return false;
    var sceneApi = scene();
    if (!sceneApi || !sceneApi.packSkinIndex || !sceneApi.packSkinWeight) return false;
    var target = baseLayerOf(doc, meshRef) || (doc.skins && doc.skins[meshRef]);
    if (!target) return false;
    target.skinIndex = sceneApi.packSkinIndex(toList(indexArr));
    target.skinWeight = sceneApi.packSkinWeight(toList(weightArr));
    bumpSkinRevision(doc);
    return true;
  }

  function hasSkeletonJoints(doc, meshRef) {
    var skin = doc && doc.skins && doc.skins[meshRef];
    var skel = skin && doc.skeletons ? doc.skeletons[skin.skeleton] : null;
    return !!(skel && Array.isArray(skel.joints) && skel.joints.length);
  }

  /* 在某顶点的 4 个槽里找到目标骨的槽；没有就占空槽，再没有就替换最小权重的槽
   * （这是 4 骨上限下的标准做法：宁可丢掉影响最弱的那根，也不新增第 5 个槽）。 */
  function ensureSlot(bones, weights, base, joint) {
    for (var k = 0; k < 4; k++) {
      if (bones[base + k] === joint) return k;
    }
    for (var e = 0; e < 4; e++) {
      if (!(weights[base + e] > EPS)) {
        bones[base + e] = joint;
        weights[base + e] = 0;
        return e;
      }
    }
    var min = 0;
    for (var m = 1; m < 4; m++) {
      if (weights[base + m] < weights[base + min]) min = m;
    }
    bones[base + min] = joint;
    weights[base + min] = 0;
    return min;
  }

  /* 权重全零时的兜底：有骨架就挂骨 0，否则全 0（文档里连骨 0 都不存在）。 */
  function fallbackVertex(bones, weights, base, bonesExist) {
    for (var k = 0; k < 4; k++) { bones[base + k] = 0; weights[base + k] = 0; }
    if (bonesExist) weights[base] = 1;
  }

  function strokeVertex(bones, weights, vertex, joint, delta, subtract, bonesExist) {
    var base = vertex * 4;
    var slot = -1;
    for (var k = 0; k < 4; k++) {
      if (bones[base + k] === joint) { slot = k; break; }
    }
    if (subtract) {
      /* 目标骨本来就不在这 4 个槽里 = 权重为 0，扣无可扣；
       * 不能为了「扣」而抢掉别的骨的槽，否则越抠越乱。 */
      if (slot < 0) return;
      var t = weights[base + slot] - delta;
      if (t < 0) t = 0;
      weights[base + slot] = t;
      var other = 0;
      for (var o = 0; o < 4; o++) {
        if (o === slot) continue;
        var ow = weights[base + o];
        if (ow < 0) { ow = 0; weights[base + o] = 0; }
        other += ow;
      }
      if (other > EPS) {
        /* 其余骨按原比例放大，把扣掉的份额补满，总和恒为 1 */
        var scale = (1 - t) / other;
        for (var p = 0; p < 4; p++) {
          if (p !== slot) weights[base + p] *= scale;
        }
      } else if (t > EPS) {
        /* 只剩这一根骨：它是唯一影响，必须占满 100% */
        weights[base + slot] = 1;
      } else {
        fallbackVertex(bones, weights, base, bonesExist);
      }
      return;
    }

    slot = ensureSlot(bones, weights, base, joint);
    var next = weights[base + slot] + delta;
    if (next > 1) next = 1;
    weights[base + slot] = next;
    /* 其它骨按 (1-delta) 等比压缩；再整体归一化，保证总和严格为 1
     * （先加后缩会让总和略大于 1，必须补这一步）。 */
    var total = next;
    var keep = 1 - delta;
    for (var q = 0; q < 4; q++) {
      if (q === slot) continue;
      var w = weights[base + q] * keep;
      if (w < 0) w = 0;
      weights[base + q] = w;
      total += w;
    }
    if (total > EPS) {
      for (var z = 0; z < 4; z++) weights[base + z] /= total;
    }
  }

  function applyWeightStroke(doc, meshRef, hits, joint, amount, mode) {
    if (!doc || !meshRef) return false;
    var jointIndex = Math.round(num(joint, -1));
    if (jointIndex < 0) return false;
    var rows = weightRows(doc, meshRef);
    if (!rows) return false;
    var amount01 = clamp01(num(amount, 0));
    var subtract = mode === 'subtract';
    var bonesExist = hasSkeletonJoints(doc, meshRef);
    var bones = rows.index;
    var weights = rows.weight;
    var count = Math.floor(Math.min(bones.length, weights.length) / 4);
    var dirty = false;
    (Array.isArray(hits) ? hits : []).forEach(function (hit) {
      if (!isObj(hit)) return;
      var vertex = Math.round(num(hit.vertex, -1));
      if (vertex < 0 || vertex >= count) return;
      var delta = amount01 * clamp01(num(hit.falloff, 0));
      if (delta <= EPS) return;
      strokeVertex(bones, weights, vertex, jointIndex, delta, subtract, bonesExist);
      dirty = true;
    });
    return dirty ? writeWeightRows(doc, meshRef, bones, weights) : true;
  }

  /* 按面建立 1 环邻接（顶点数组下标）。同一个面里任意两点互为邻居，
   * 四边形 / n-gon 也按这个口径处理，和 DCC 的「面邻接」一致。 */
  function vertexAdjacency(mesh, count) {
    var lists = new Array(count);
    for (var i = 0; i < count; i++) lists[i] = [];
    var offsets = mesh.faceOffsets || [];
    var indices = mesh.faceIndices || [];
    for (var f = 0; f + 1 < offsets.length; f++) {
      var s = offsets[f], e = offsets[f + 1];
      for (var a = s; a < e; a++) {
        var va = indices[a];
        if (!(va >= 0 && va < count)) continue;
        for (var b = s; b < e; b++) {
          if (a === b) continue;
          var vb = indices[b];
          if (vb >= 0 && vb < count) lists[va].push(vb);
        }
      }
    }
    var stamp = new Int32Array(count);
    var mark = 0;
    var out = new Array(count);
    for (var v = 0; v < count; v++) {
      mark++;
      var uniq = [];
      var src = lists[v];
      for (var k = 0; k < src.length; k++) {
        var n = src[k];
        if (n === v || stamp[n] === mark) continue;
        stamp[n] = mark;
        uniq.push(n);
      }
      out[v] = uniq;
    }
    return out;
  }

  function jointWeightAt(bones, weights, vertex, joint) {
    var total = 0;
    for (var k = 0; k < 4; k++) {
      var s = vertex * 4 + k;
      if (bones[s] === joint) total += Math.max(0, weights[s]);
    }
    return total;
  }

  /* 先把目标骨的权重量设成混合值，再把其它骨按原比例伸缩到 1-blended。
   * 目标骨已是 0 且混合后仍为 0 时不动，避免给这个顶点凭空加一根骨。 */
  function setJointWeight(bones, weights, vertex, joint, blended, bonesExist) {
    var target = clamp01(blended);
    var base = vertex * 4;
    var slot = -1;
    for (var k = 0; k < 4; k++) {
      if (bones[base + k] === joint) { slot = k; break; }
    }
    if (slot < 0) {
      if (!(target > EPS)) return;
      slot = ensureSlot(bones, weights, base, joint);
    }
    weights[base + slot] = target;
    var other = 0;
    for (var o = 0; o < 4; o++) {
      if (o === slot) continue;
      var w = weights[base + o];
      if (w < 0) { w = 0; weights[base + o] = 0; }
      other += w;
    }
    if (other > EPS) {
      var scale = (1 - target) / other;
      for (var p = 0; p < 4; p++) {
        if (p !== slot) weights[base + p] *= scale;
      }
    } else if (target > EPS) {
      weights[base + slot] = 1;
    } else {
      fallbackVertex(bones, weights, base, bonesExist);
    }
  }

  function smoothWeights(doc, meshRef, vertices, joint, amount) {
    if (!doc || !meshRef) return false;
    var sceneApi = scene();
    if (!sceneApi || !sceneApi.getMesh) return false;
    var jointIndex = Math.round(num(joint, -1));
    if (jointIndex < 0) return false;
    var rows = weightRows(doc, meshRef);
    if (!rows) return false;
    var mesh = sceneApi.getMesh(doc, { meshRef: meshRef, type: 'mesh' });
    if (!mesh || !Array.isArray(mesh.positions)) return false;
    var count = Math.floor(mesh.positions.length / 3);
    var adj = vertexAdjacency(mesh, count);
    var ratio = clamp01(num(amount, 1));
    var bonesExist = hasSkeletonJoints(doc, meshRef);
    var bones = rows.index;
    var weights = rows.weight;
    var vcount = Math.min(count, Math.floor(Math.min(bones.length, weights.length) / 4));
    /* 邻居均值一律用落笔前的快照：否则同一次平滑里，
     * 先处理的顶点会污染后处理顶点看到的邻居权重，结果依赖传入顺序。 */
    var before = new Float32Array(weights);
    var touched = false;
    (Array.isArray(vertices) ? vertices : []).forEach(function (raw) {
      var vertex = Math.round(num(raw, -1));
      if (vertex < 0 || vertex >= vcount) return;
      var neighbors = adj[vertex];
      if (!neighbors || !neighbors.length) return;
      var cur = jointWeightAt(bones, before, vertex, jointIndex);
      var sum = 0;
      for (var n = 0; n < neighbors.length; n++) {
        sum += jointWeightAt(bones, before, neighbors[n], jointIndex);
      }
      var mean = sum / neighbors.length;
      setJointWeight(bones, weights, vertex, jointIndex, cur + (mean - cur) * ratio, bonesExist);
      touched = true;
    });
    return touched ? writeWeightRows(doc, meshRef, bones, weights) : true;
  }

  RE.MAX_INFLUENCES = MAX_INFLUENCES;
  RE.composeTRS = composeTRS;
  RE.multiply = multiply;
  RE.invert = invert;
  RE.decompose = decompose;
  RE.worldMatrices = worldMatrices;
  RE.worldPositions = worldPositions;
  RE.jointChildren = jointChildren;
  RE.recomputeInverseBinds = recomputeInverseBinds;
  RE.addJoint = addJoint;
  RE.removeJoint = removeJoint;
  RE.setJointParent = setJointParent;
  RE.setJointTransform = setJointTransform;
  RE.renameJoint = renameJoint;
  RE.remapSkinIndex = remapSkinIndex;
  RE.weightRows = weightRows;
  RE.writeWeightRows = writeWeightRows;
  RE.applyWeightStroke = applyWeightStroke;
  RE.smoothWeights = smoothWeights;
})(typeof window !== 'undefined' ? window : globalThis);

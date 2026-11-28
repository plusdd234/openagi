/* 蒙皮权重栈（阶段 P1：数据层 + 求值器）
 *
 * 一个网格的权重不再只有一份「烘焙结果」，而是若干层叠加出来的：
 *   base      导入 / Tripo 返回的原始权重（保留，不覆盖）
 *   transfer  从人体表面按最近三角形 + 重心插值传过来的权重
 *   addBones  附加骨（长袍 / 飘带）按骨段距离衰减贡献的权重
 *   mask      按区域压低 / 扣除指定骨骼的影响（去人体干扰）
 * 求值结果写回 doc.skins[meshRef]（渲染 / 导出只认它）；层本身保留，随时可回退。
 *
 * 纯数据 + 纯计算：不依赖 THREE / DOM，可直接在 Node 里测。
 *
 * 文档结构：
 *   doc.skinStacks[meshRef] = {
 *     version: 1,
 *     layers: [
 *       { id, name, kind:'base',     enabled, opacity, mode:'replace'|'add',
 *         skinIndex, skinWeight },
 *       { id, name, kind:'transfer', enabled, opacity, mode, from, mask },
 *       { id, name, kind:'addBones', enabled, opacity, bones:[{ joint, radius, falloff, power }], mask },
 *       { id, name, kind:'mask',     enabled, opacity, bones:[骨骼下标], region, invert }
 *     ]
 *   }
 *
 * 坐标口径：网格顶点、骨架关节、区域中心都在**模型根空间**（与导入时烘到根空间一致）。
 * 所有距离都在静止姿态下计算，不读当前动画姿势。
 *
 * 对外（window.SeedSkinStack）：
 *   ensure / normalizeStack / evaluate / bake
 *   addLayer / removeLayer / updateLayer / setLayerEnabled
 *   transferWeights / boneSegment / trianglesOf
 */
(function (global) {
  'use strict';

  var SS = global.SeedSkinStack = global.SeedSkinStack || {};
  var MAX_INFLUENCES = 4;
  var EPS = 1e-6;

  function M() { return global.SeedModel || {}; }
  function Scene() { return M().Scene || {}; }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function str(v, d) { var s = String(v == null ? '' : v); return s || d; }
  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /* ---------------- 矩阵 / 向量（列主序，与 THREE.Matrix4.elements 一致） ---------------- */

  function compose(p, q, s) {
    p = p || [0, 0, 0]; q = q || [0, 0, 0, 1]; s = s || [1, 1, 1];
    var x = num(q[0], 0), y = num(q[1], 0), z = num(q[2], 0), w = num(q[3], 1);
    var sx = num(s[0], 1) || 1, sy = num(s[1], 1) || 1, sz = num(s[2], 1) || 1;
    var xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z;
    var wx = w * x, wy = w * y, wz = w * z;
    return [
      (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
      2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
      2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
      num(p[0], 0), num(p[1], 0), num(p[2], 0), 1
    ];
  }

  function mul(a, b) {
    var out = new Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }

  function translationOf(m) { return [m[12], m[13], m[14]]; }

  /* 关节静止世界矩阵 + 骨段（头 = 关节原点；尾 = 子关节原点的平均，没有子关节就是点） */
  function jointSegments(skel) {
    var joints = (skel && skel.joints) || [];
    var worlds = new Array(joints.length);
    var heads = new Array(joints.length);
    var i;
    for (i = 0; i < joints.length; i++) {
      var j = joints[i] || {};
      var t = j.transform || {};
      var local = compose(t.position, t.rotation, t.scale);
      var p = Math.round(num(j.parent, -1));
      worlds[i] = (p >= 0 && worlds[p]) ? mul(worlds[p], local) : local;
      heads[i] = translationOf(worlds[i]);
    }
    var sums = new Array(joints.length);
    var counts = new Array(joints.length);
    for (i = 0; i < joints.length; i++) {
      var par = Math.round(num(joints[i] && joints[i].parent, -1));
      if (par >= 0 && par < joints.length) {
        if (!sums[par]) { sums[par] = [0, 0, 0]; counts[par] = 0; }
        sums[par][0] += heads[i][0]; sums[par][1] += heads[i][1]; sums[par][2] += heads[i][2];
        counts[par]++;
      }
    }
    var segs = new Array(joints.length);
    for (i = 0; i < joints.length; i++) {
      var tail = heads[i];
      if (counts[i]) {
        tail = [sums[i][0] / counts[i], sums[i][1] / counts[i], sums[i][2] / counts[i]];
        /* 子关节和头几乎重合时退化成一个点，避免 0/0 */
        if (dist2(heads[i], tail) < 1e-12) tail = heads[i];
      }
      segs[i] = { head: heads[i], tail: tail };
    }
    return segs;
  }

  function dist2(a, b) {
    var dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return dx * dx + dy * dy + dz * dz;
  }

  function distPointSegment2(p, a, b) {
    var abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    var apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
    var denom = abx * abx + aby * aby + abz * abz;
    var t = denom > 1e-12 ? (apx * abx + apy * aby + apz * abz) / denom : 0;
    t = clamp(t, 0, 1);
    var qx = a[0] + abx * t, qy = a[1] + aby * t, qz = a[2] + abz * t;
    var dx = p[0] - qx, dy = p[1] - qy, dz = p[2] - qz;
    return dx * dx + dy * dy + dz * dz;
  }

  /* ---------------- 网格三角化 ---------------- */

  /* doc.meshes 里是打包后的 JSON（positions 是 base64），不能直接算距离。
   * 统一走 Scene.getMesh 拿「活网格」（带缓存）；没有 Scene 时接受已经是数组的裸网格。 */
  function meshOf(doc, ref) {
    if (!doc || !ref) return null;
    var S = Scene();
    if (S.getMesh) {
      var live = S.getMesh(doc, { meshRef: ref, type: 'mesh' });
      if (live) return live;
    }
    var raw = doc.meshes && doc.meshes[ref];
    return (raw && Array.isArray(raw.positions)) ? raw : null;
  }

  function trianglesOf(mesh) {
    if (!mesh || !Array.isArray(mesh.positions) || !Array.isArray(mesh.faceIndices)) return [];
    var pos = mesh.positions;
    var offsets = mesh.faceOffsets || [];
    var indices = mesh.faceIndices;
    var tris = [];
    for (var f = 0; f + 1 < offsets.length; f++) {
      var o = offsets[f], end = offsets[f + 1];
      if (end - o < 3) continue;
      var v0 = indices[o];
      for (var k = o + 1; k + 1 < end; k++) {
        var v1 = indices[k], v2 = indices[k + 1];
        var a = [pos[v0 * 3], pos[v0 * 3 + 1], pos[v0 * 3 + 2]];
        var b = [pos[v1 * 3], pos[v1 * 3 + 1], pos[v1 * 3 + 2]];
        var c = [pos[v2 * 3], pos[v2 * 3 + 1], pos[v2 * 3 + 2]];
        /* 退化三角形对最近点没有意义，直接跳过 */
        if (dist2(a, b) < 1e-14 || dist2(b, c) < 1e-14 || dist2(a, c) < 1e-14) continue;
        tris.push({ a: a, b: b, c: c, ia: v0, ib: v1, ic: v2 });
      }
    }
    return tris;
  }

  /* 点到三角形最近点 + 重心坐标（Ericson, Real-Time Collision Detection） */
  function closestOnTriangle(p, a, b, c) {
    var abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    var acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    var apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
    var d1 = abx * apx + aby * apy + abz * apz;
    var d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return { point: a, u: 1, v: 0, w: 0 };
    var bpx = p[0] - b[0], bpy = p[1] - b[1], bpz = p[2] - b[2];
    var d3 = abx * bpx + aby * bpy + abz * bpz;
    var d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return { point: b, u: 0, v: 1, w: 0 };
    var vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      var v1 = d1 / (d1 - d3);
      return { point: [a[0] + abx * v1, a[1] + aby * v1, a[2] + abz * v1], u: 1 - v1, v: v1, w: 0 };
    }
    var cpx = p[0] - c[0], cpy = p[1] - c[1], cpz = p[2] - c[2];
    var d5 = abx * cpx + aby * cpy + abz * cpz;
    var d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return { point: c, u: 0, v: 0, w: 1 };
    var vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      var w1 = d2 / (d2 - d6);
      return { point: [a[0] + acx * w1, a[1] + acy * w1, a[2] + acz * w1], u: 1 - w1, v: 0, w: w1 };
    }
    var va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      var w2 = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      return {
        point: [b[0] + (c[0] - b[0]) * w2, b[1] + (c[1] - b[1]) * w2, b[2] + (c[2] - b[2]) * w2],
        u: 0, v: 1 - w2, w: w2
      };
    }
    var denom = 1 / (va + vb + vc);
    var vv = vb * denom, ww = vc * denom;
    return {
      point: [a[0] + abx * vv + acx * ww, a[1] + aby * vv + acy * ww, a[2] + abz * vv + acz * ww],
      u: 1 - vv - ww, v: vv, w: ww
    };
  }

  /* 三角形均匀网格：按三角形 AABB 放进格子，查询时由近到远扩圈 */
  function buildTriGrid(tris) {
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    tris.forEach(function (t) {
      [t.a, t.b, t.c].forEach(function (v) {
        for (var i = 0; i < 3; i++) {
          if (v[i] < min[i]) min[i] = v[i];
          if (v[i] > max[i]) max[i] = v[i];
        }
      });
    });
    if (!isFinite(min[0])) { min = [0, 0, 0]; max = [0, 0, 0]; }
    var diag = Math.sqrt(dist2(min, max));
    var cell = diag > 1e-6 ? diag / 32 : 1;
    var map = Object.create(null);
    function key(ix, iy, iz) { return ix + ',' + iy + ',' + iz; }
    tris.forEach(function (t, ti) {
      var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      [t.a, t.b, t.c].forEach(function (v) {
        for (var i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], v[i]); hi[i] = Math.max(hi[i], v[i]); }
      });
      var x0 = Math.floor((lo[0] - min[0]) / cell), x1 = Math.floor((hi[0] - min[0]) / cell);
      var y0 = Math.floor((lo[1] - min[1]) / cell), y1 = Math.floor((hi[1] - min[1]) / cell);
      var z0 = Math.floor((lo[2] - min[2]) / cell), z1 = Math.floor((hi[2] - min[2]) / cell);
      /* 一个三角形横跨太多格子时只放中心格，查询会退化为暴力兜底 */
      if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) {
        var cx = Math.floor(((lo[0] + hi[0]) / 2 - min[0]) / cell);
        var cy = Math.floor(((lo[1] + hi[1]) / 2 - min[1]) / cell);
        var cz = Math.floor(((lo[2] + hi[2]) / 2 - min[2]) / cell);
        (map[key(cx, cy, cz)] || (map[key(cx, cy, cz)] = [])).push(ti);
        return;
      }
      for (var x = x0; x <= x1; x++) {
        for (var y = y0; y <= y1; y++) {
          for (var z = z0; z <= z1; z++) {
            var k = key(x, y, z);
            (map[k] || (map[k] = [])).push(ti);
          }
        }
      }
    });
    return { tris: tris, cell: cell, min: min, map: map, marks: new Int32Array(tris.length), stamp: 0 };
  }

  function nearestSurface(p, grid) {
    if (!grid || !grid.tris.length) return null;
    var stamp = ++grid.stamp;
    var best = null;
    var cell = grid.cell;
    var cx = Math.floor((p[0] - grid.min[0]) / cell);
    var cy = Math.floor((p[1] - grid.min[1]) / cell);
    var cz = Math.floor((p[2] - grid.min[2]) / cell);
    var maxRing = 6;
    for (var r = 0; r <= maxRing; r++) {
      for (var dx = -r; dx <= r; dx++) {
        for (var dy = -r; dy <= r; dy++) {
          for (var dz = -r; dz <= r; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
            var list = grid.map[(cx + dx) + ',' + (cy + dy) + ',' + (cz + dz)];
            if (!list) continue;
            for (var k = 0; k < list.length; k++) {
              var ti = list[k];
              if (grid.marks[ti] === stamp) continue;
              grid.marks[ti] = stamp;
              var t = grid.tris[ti];
              var hit = closestOnTriangle(p, t.a, t.b, t.c);
              var d2 = dist2(p, hit.point);
              if (!best || d2 < best.d2) {
                best = { d2: d2, tri: t, u: hit.u, v: hit.v, w: hit.w, point: hit.point };
              }
            }
          }
        }
      }
      if (best && best.d2 <= (r * cell) * (r * cell)) break;
    }
    if (!best) {
      /* 兜底：扩圈没找到（超大三角形 / 空网格），退化为全量扫描 */
      for (var i = 0; i < grid.tris.length; i++) {
        var tri = grid.tris[i];
        var h = closestOnTriangle(p, tri.a, tri.b, tri.c);
        var dd = dist2(p, h.point);
        if (!best || dd < best.d2) best = { d2: dd, tri: tri, u: h.u, v: h.v, w: h.w, point: h.point };
      }
    }
    return best;
  }

  /* ---------------- 权重读写 ---------------- */

  function decodeSkin(skin) {
    var S = Scene();
    var idx = S.unpackSkinIndex ? S.unpackSkinIndex(skin && skin.skinIndex) : [];
    var wgt = S.unpackSkinWeight ? S.unpackSkinWeight(skin && skin.skinWeight) : [];
    return { index: idx, weight: wgt };
  }

  function skinSlots(skin, count) {
    var raw = decodeSkin(skin);
    var index = new Array(count * 4);
    var weight = new Array(count * 4);
    for (var i = 0; i < count * 4; i++) {
      index[i] = Math.max(0, Math.round(num(raw.index[i], 0)));
      weight[i] = Math.max(0, num(raw.weight[i], 0));
    }
    return { index: index, weight: weight };
  }

  /* 把一份逐顶点权重按 opacity 混进累加器 */
  function accumulate(acc, count, index, weight, mode, opacity, factors) {
    for (var v = 0; v < count; v++) {
      var a = opacity * (factors ? factors[v] : 1);
      if (a <= EPS) continue;
      var cur = acc[v];
      if (mode === 'add') {
        for (var k = 0; k < 4; k++) {
          var b = index[v * 4 + k];
          var w = weight[v * 4 + k] * a;
          if (w > EPS) cur[b] = (cur[b] || 0) + w;
        }
      } else {
        /* replace：旧权重整体按 (1-a) 保留，新权重按 a 并入 */
        var keep = 1 - a;
        Object.keys(cur).forEach(function (b) { cur[b] *= keep; });
        for (var k2 = 0; k2 < 4; k2++) {
          var b2 = index[v * 4 + k2];
          var w2 = weight[v * 4 + k2] * a;
          if (w2 > EPS) cur[b2] = (cur[b2] || 0) + w2;
        }
      }
    }
  }

  /* ---------------- 区域遮罩 ---------------- */

  function regionFactorAt(region, p) {
    if (!region || !region.type) return 1;
    if (region.type === 'sphere') {
      var c = region.center || [0, 0, 0];
      var radius = num(region.radius, 0.25);
      if (!(radius > 0)) return 0;
      var d = Math.sqrt(dist2(p, c));
      var inner = clamp01(num(region.inner, 0));
      if (d <= radius * inner) return 1;
      if (d >= radius) return 0;
      var t = 1 - (d - radius * inner) / Math.max(1e-9, radius * (1 - inner));
      return t * t * (3 - 2 * t);
    }
    if (region.type === 'box') {
      var lo = region.min || [-0.5, -0.5, -0.5];
      var hi = region.max || [0.5, 0.5, 0.5];
      return (p[0] >= lo[0] && p[0] <= hi[0] &&
        p[1] >= lo[1] && p[1] <= hi[1] &&
        p[2] >= lo[2] && p[2] <= hi[2]) ? 1 : 0;
    }
    return 0;
  }

  function regionFactors(mesh, region) {
    if (!region || !region.type) return null;
    var count = Math.floor((mesh.positions || []).length / 3);
    var out = new Float32Array(count);
    if (region.type === 'verts' || region.type === 'faces') {
      var set = Object.create(null);
      if (region.type === 'verts') {
        (region.vertices || []).forEach(function (v) { set[Math.round(num(v, -1))] = 1; });
      } else {
        var offsets = mesh.faceOffsets || [];
        var indices = mesh.faceIndices || [];
        (region.faces || []).forEach(function (f) {
          f = Math.round(num(f, -1));
          if (f < 0 || f + 1 >= offsets.length) return;
          for (var k = offsets[f]; k < offsets[f + 1]; k++) set[indices[k]] = 1;
        });
      }
      for (var v = 0; v < count; v++) out[v] = set[v] ? 1 : 0;
      return out;
    }
    for (var i = 0; i < count; i++) {
      out[i] = regionFactorAt(region, [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
    }
    return out;
  }

  /* ---------------- 层定义 ---------------- */

  function layerBase(skin, opacity) {
    return {
      id: 'base', name: '基础权重', kind: 'base', enabled: true,
      opacity: opacity == null ? 1 : clamp01(opacity), mode: 'replace',
      skinIndex: skin.skinIndex, skinWeight: skin.skinWeight
    };
  }

  function normalizeRegion(raw) {
    if (!isObj(raw) || !raw.type) return null;
    var type = String(raw.type);
    if (type === 'sphere') {
      return {
        type: 'sphere',
        center: Array.isArray(raw.center) ? raw.center.slice(0, 3).map(function (v) { return num(v, 0); }) : [0, 0, 0],
        radius: Math.max(1e-4, num(raw.radius, 0.25)),
        inner: clamp01(num(raw.inner, 0))
      };
    }
    if (type === 'box') {
      return {
        type: 'box',
        min: Array.isArray(raw.min) ? raw.min.slice(0, 3).map(function (v) { return num(v, 0); }) : [-0.5, -0.5, -0.5],
        max: Array.isArray(raw.max) ? raw.max.slice(0, 3).map(function (v) { return num(v, 0); }) : [0.5, 0.5, 0.5]
      };
    }
    if (type === 'verts') {
      return { type: 'verts', vertices: Array.isArray(raw.vertices) ? raw.vertices.map(function (v) { return Math.round(num(v, -1)); }).filter(function (v) { return v >= 0; }) : [] };
    }
    if (type === 'faces') {
      return { type: 'faces', faces: Array.isArray(raw.faces) ? raw.faces.map(function (v) { return Math.round(num(v, -1)); }).filter(function (v) { return v >= 0; }) : [] };
    }
    return null;
  }

  function normalizeBoneSpecs(list, jointCount) {
    if (!Array.isArray(list)) return [];
    return list.map(function (b) {
      var o = isObj(b) ? b : { joint: b };
      var joint = Math.round(num(o.joint, -1));
      if (joint < 0 || joint >= jointCount) return null;
      return {
        joint: joint,
        radius: Math.max(1e-4, num(o.radius, 0.2)),
        falloff: ['linear', 'smooth', 'power'].indexOf(o.falloff) >= 0 ? o.falloff : 'smooth',
        power: Math.max(0.1, num(o.power, 2))
      };
    }).filter(Boolean);
  }

  function falloffWeight(t, spec) {
    t = clamp01(t);
    if (spec.falloff === 'linear') return t;
    if (spec.falloff === 'power') return Math.pow(t, spec.power);
    return t * t * (3 - 2 * t);
  }

  function normalizeLayer(raw, ctx) {
    if (!isObj(raw)) return null;
    var kind = ['base', 'transfer', 'addBones', 'mask'].indexOf(raw.kind) >= 0 ? raw.kind : '';
    if (!kind) return null;
    var layer = {
      id: str(raw.id, kind + '-' + Math.random().toString(36).slice(2, 7)),
      name: str(raw.name, { base: '基础权重', transfer: '传递权重', addBones: '附加骨', mask: '遮罩' }[kind]),
      kind: kind,
      enabled: raw.enabled !== false,
      opacity: clamp01(num(raw.opacity, 1)),
      mode: raw.mode === 'add' ? 'add' : 'replace'
    };
    if (kind === 'base') {
      var S = Scene();
      layer.skinIndex = Array.isArray(raw.skinIndex)
        ? (S.packSkinIndex ? S.packSkinIndex(raw.skinIndex) : '')
        : str(raw.skinIndex, '');
      layer.skinWeight = Array.isArray(raw.skinWeight)
        ? (S.packSkinWeight ? S.packSkinWeight(raw.skinWeight) : '')
        : str(raw.skinWeight, '');
      if (!layer.skinIndex || !layer.skinWeight) return null;
    } else if (kind === 'transfer') {
      layer.from = str(raw.from, '');
      if (!layer.from) return null;
      layer.mask = normalizeRegion(raw.mask);
    } else if (kind === 'addBones') {
      layer.bones = normalizeBoneSpecs(raw.bones, ctx.jointCount);
      if (!layer.bones.length) return null;
      layer.mask = normalizeRegion(raw.mask);
    } else if (kind === 'mask') {
      layer.bones = Array.isArray(raw.bones)
        ? raw.bones.map(function (b) { return Math.round(num(b, -1)); }).filter(function (b) { return b >= 0 && b < ctx.jointCount; })
        : [];
      layer.region = normalizeRegion(raw.region);
      if (!layer.region) return null;
      layer.invert = !!raw.invert;
    }
    return layer;
  }

  function stackContext(doc, meshRef) {
    var skin = doc && doc.skins && doc.skins[meshRef];
    var skel = skin && doc.skeletons ? doc.skeletons[skin.skeleton] : null;
    return { meshRef: meshRef, jointCount: skel && skel.joints ? skel.joints.length : 0 };
  }

  /* ---------------- 对外：栈管理 ---------------- */

  function normalizeStack(raw, ctx) {
    var out = { version: 1, layers: [] };
    if (!isObj(raw)) return out;
    out.version = Math.max(1, Math.round(num(raw.version, 1)));
    (Array.isArray(raw.layers) ? raw.layers : []).forEach(function (layer) {
      var one = normalizeLayer(layer, ctx);
      if (one) out.layers.push(one);
    });
    return out;
  }

  function ensure(doc, meshRef) {
    if (!doc || !meshRef) return null;
    var skin = doc.skins && doc.skins[meshRef];
    if (!skin) return null;
    doc.skinStacks = isObj(doc.skinStacks) ? doc.skinStacks : Object.create(null);
    var stack = doc.skinStacks[meshRef];
    if (!stack || !Array.isArray(stack.layers) || !stack.layers.length) {
      stack = {
        version: 1,
        layers: [layerBase(skin, 1)]
      };
      doc.skinStacks[meshRef] = stack;
    }
    return stack;
  }

  function addLayer(doc, meshRef, layer) {
    var stack = ensure(doc, meshRef);
    if (!stack) return null;
    var one = normalizeLayer(layer, stackContext(doc, meshRef));
    if (!one) return null;
    stack.layers.push(one);
    stack.version = Math.max(1, Math.round(num(stack.version, 1))) + 1;
    return one;
  }

  function removeLayer(doc, meshRef, layerId) {
    var stack = doc && doc.skinStacks && doc.skinStacks[meshRef];
    if (!stack || !Array.isArray(stack.layers)) return false;
    var before = stack.layers.length;
    stack.layers = stack.layers.filter(function (l) { return l.id !== layerId; });
    if (stack.layers.length === before) return false;
    stack.version++;
    return true;
  }

  function updateLayer(doc, meshRef, layerId, patch) {
    var stack = doc && doc.skinStacks && doc.skinStacks[meshRef];
    if (!stack || !Array.isArray(stack.layers)) return null;
    var found = null;
    stack.layers = stack.layers.map(function (l) {
      if (l.id !== layerId) return l;
      var merged = {};
      Object.keys(l).forEach(function (k) { merged[k] = l[k]; });
      if (isObj(patch)) Object.keys(patch).forEach(function (k) { merged[k] = patch[k]; });
      merged.id = l.id;
      found = normalizeLayer(merged, stackContext(doc, meshRef)) || l;
      return found;
    });
    if (found) stack.version++;
    return found;
  }

  function setLayerEnabled(doc, meshRef, layerId, enabled) {
    return updateLayer(doc, meshRef, layerId, { enabled: !!enabled });
  }

  /* ---------------- 求值 ---------------- */

  function transferLayerWeights(doc, mesh, layer, count) {
    /* from 必须真的有网格：getMesh 找不到时会回退到第一个网格，会把别的对象体重传过来 */
    if (!(doc.meshes && doc.meshes[layer.from])) return null;
    var srcMesh = meshOf(doc, layer.from);
    var srcSkin = doc.skins && doc.skins[layer.from];
    if (!srcMesh || !srcSkin) return null;
    var tris = trianglesOf(srcMesh);
    if (!tris.length) return null;
    var grid = buildTriGrid(tris);
    var srcCount = Math.floor(srcMesh.positions.length / 3);
    var src = skinSlots(srcSkin, srcCount);
    var index = new Array(count * 4);
    var weight = new Array(count * 4);
    for (var v = 0; v < count; v++) {
      var p = [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];
      var hit = nearestSurface(p, grid);
      if (!hit) { index[v * 4] = 0; weight[v * 4] = 1; continue; }
      var t = hit.tri;
      var bary = [hit.u, hit.v, hit.w];
      var ids = [t.ia, t.ib, t.ic];
      /* 三个源顶点的权重按重心插值；同一骨骼的贡献先合并 */
      var acc = Object.create(null);
      for (var k = 0; k < 3; k++) {
        var b = bary[k];
        if (b <= EPS) continue;
        var sv = ids[k];
        for (var s = 0; s < 4; s++) {
          var bone = src.index[sv * 4 + s];
          var w = src.weight[sv * 4 + s] * b;
          if (w > EPS) acc[bone] = (acc[bone] || 0) + w;
        }
      }
      var entries = Object.keys(acc).map(function (bone) { return [Number(bone), acc[bone]]; })
        .sort(function (a, b2) { return b2[1] - a[1]; }).slice(0, 4);
      var sum = entries.reduce(function (s2, e) { return s2 + e[1]; }, 0);
      if (!(sum > EPS)) { index[v * 4] = 0; weight[v * 4] = 1; continue; }
      for (var e2 = 0; e2 < entries.length; e2++) {
        index[v * 4 + e2] = entries[e2][0];
        weight[v * 4 + e2] = entries[e2][1] / sum;
      }
    }
    return { index: index, weight: weight };
  }

  function evaluate(doc, meshRef) {
    var mesh = meshOf(doc, meshRef);
    var skin = doc && doc.skins && doc.skins[meshRef];
    if (!mesh || !skin) return null;
    var count = Math.floor((mesh.positions || []).length / 3);
    if (!count) return { count: 0, index: [], weight: [] };
    var stack = ensure(doc, meshRef);
    var acc = new Array(count);
    for (var i = 0; i < count; i++) acc[i] = Object.create(null);

    var skel = doc.skeletons && doc.skeletons[skin.skeleton];
    var segs = skel ? jointSegments(skel) : [];

    (stack.layers || []).forEach(function (layer) {
      if (layer.enabled === false) return;
      var opacity = clamp01(num(layer.opacity, 1));
      if (opacity <= EPS) return;
      var factors = layer.mask ? regionFactors(mesh, layer.mask) : null;
      if (layer.kind === 'base') {
        var base = skinSlots({ skinIndex: layer.skinIndex, skinWeight: layer.skinWeight }, count);
        accumulate(acc, count, base.index, base.weight, layer.mode, opacity, factors);
        return;
      }
      if (layer.kind === 'transfer') {
        var tr = transferLayerWeights(doc, mesh, layer, count);
        if (tr) accumulate(acc, count, tr.index, tr.weight, layer.mode, opacity, factors);
        return;
      }
      if (layer.kind === 'addBones') {
        for (var v = 0; v < count; v++) {
          var a = opacity * (factors ? factors[v] : 1);
          if (a <= EPS) continue;
          var p = [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];
          var cur = acc[v];
          for (var b = 0; b < layer.bones.length; b++) {
            var spec = layer.bones[b];
            var seg = segs[spec.joint];
            if (!seg) continue;
            var d = Math.sqrt(distPointSegment2(p, seg.head, seg.tail));
            var t = 1 - d / spec.radius;
            if (t <= 0) continue;
            var w = falloffWeight(t, spec) * a;
            if (w > EPS) cur[spec.joint] = (cur[spec.joint] || 0) + w;
          }
        }
        return;
      }
      if (layer.kind === 'mask') {
        var targets = layer.bones && layer.bones.length ? layer.bones : null;
        var f = layer.region ? regionFactors(mesh, layer.region) : null;
        if (!f) return;
        for (var v2 = 0; v2 < count; v2++) {
          var k = 1 - opacity * (layer.invert ? 1 - f[v2] : f[v2]);
          if (k < 0) k = 0;
          if (k >= 1 - EPS) continue;
          var cur2 = acc[v2];
          Object.keys(cur2).forEach(function (bone) {
            if (targets && targets.indexOf(Number(bone)) < 0) return;
            cur2[bone] *= k;
            if (cur2[bone] <= EPS) delete cur2[bone];
          });
        }
      }
    });

    return finalize(acc, count);
  }

  function finalize(acc, count) {
    var index = new Array(count * 4);
    var weight = new Array(count * 4);
    for (var v = 0; v < count; v++) {
      var entries = [];
      var cur = acc[v];
      Object.keys(cur).forEach(function (bone) {
        var w = cur[bone];
        if (w > EPS) entries.push([Number(bone), w]);
      });
      entries.sort(function (a, b) { return b[1] - a[1]; });
      entries = entries.slice(0, MAX_INFLUENCES);
      var sum = 0;
      for (var i = 0; i < entries.length; i++) sum += entries[i][1];
      if (!(sum > EPS)) {
        /* 没有任何影响时退回骨骼 0，避免渲染成 NaN */
        index[v * 4] = 0; weight[v * 4] = 1;
        continue;
      }
      for (var k = 0; k < MAX_INFLUENCES; k++) {
        var e = entries[k];
        index[v * 4 + k] = e ? e[0] : 0;
        weight[v * 4 + k] = e ? e[1] / sum : 0;
      }
    }
    return { count: count, index: index, weight: weight };
  }

  function bake(doc, meshRef) {
    var res = evaluate(doc, meshRef);
    var skin = doc && doc.skins && doc.skins[meshRef];
    if (!res || !skin) return null;
    var S = Scene();
    skin.skinIndex = S.packSkinIndex ? S.packSkinIndex(res.index) : skin.skinIndex;
    skin.skinWeight = S.packSkinWeight ? S.packSkinWeight(res.weight) : skin.skinWeight;
    doc.revision = doc.revision || {};
    doc.revision.skin = Math.max(0, Math.round(num(doc.revision.skin, 0))) + 1;
    return skin;
  }

  /* 最近表面传递（供 UI / 操作符直接调用）：返回逐顶点权重，不写文档 */
  function transferWeights(doc, dstMeshRef, srcMeshRef, opts) {
    if (!(doc && doc.meshes && doc.meshes[dstMeshRef])) return null;
    var mesh = meshOf(doc, dstMeshRef);
    if (!mesh) return null;
    var count = Math.floor((mesh.positions || []).length / 3);
    return transferLayerWeights(doc, mesh, { from: srcMeshRef }, count);
  }

  function boneSegment(doc, skeletonId, joint) {
    var skel = doc && doc.skeletons && doc.skeletons[skeletonId];
    if (!skel) return null;
    var segs = jointSegments(skel);
    return segs[joint] || null;
  }

  SS.MAX_INFLUENCES = MAX_INFLUENCES;
  SS.ensure = ensure;
  SS.normalizeStack = normalizeStack;
  SS.addLayer = addLayer;
  SS.removeLayer = removeLayer;
  SS.updateLayer = updateLayer;
  SS.setLayerEnabled = setLayerEnabled;
  SS.evaluate = evaluate;
  SS.bake = bake;
  SS.transferWeights = transferWeights;
  SS.boneSegment = boneSegment;
  SS.jointSegments = jointSegments;
  SS.trianglesOf = trianglesOf;
  SS.closestOnTriangle = closestOnTriangle;
})(typeof window !== 'undefined' ? window : globalThis);

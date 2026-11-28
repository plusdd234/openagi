/* 发束绑定内核：头发网格 → 截面环卡片 → 共享骨链 → 蒙皮权重 → 弹簧动画。
 *
 * 只依赖全局 THREE。移植 HairDeck 的确定性管线（Apache-2.0）：
 *   cards/topology.py 端环分类 + 逐圈走截面环，环质心 = 控制点（闭合管/开放发片）
 *   cards/frames.py   切线、Bishop 平行传输、每点宽厚、根宽方向
 *   spring/sim.py     蒙皮规则 + UniVRM verlet（drag / stiffness / gravity / 长度约束）
 * 骨链仍由发束中线 k-means 拟合：官方链来自扩散模型，没有确定性版本。
 *   1) 根 = 距 (0, p95 最高点, 0) 更近的一端
 *   2) 控制点重采样 16 点后 k-means 得共享链，关节数随发长自适应（≤ 20）
 *   3) 蒙皮：下 60% 中线匹配最近链；弧长 ramp；关节 alpha 混合相邻段
 *
 * 入口：window.HairRig.build(sources, options) / createSpring(rig)
 *   sources: [{ name, geometry, material }]，geometry 必须已是世界坐标
 *   options: { chainCount, jointSpacing, faceWidth, assignFactor, rampFactor, maxInfluences }
 */
(function () {
  'use strict';

  var DEFAULTS = {
    chainCount: 0,        // 0 = 自动（发束数 / 5）
    jointSpacing: 0.03,   // 每个关节的目标间距（米）
    faceWidth: 0.14,      // 脸宽（米），所有距离阈值的基准
    assignFactor: 0.4,    // 发束绑链的最大平均距离 = assignFactor * faceWidth
    rampFactor: 0.05,     // 根部过渡弧长 = rampFactor * faceWidth
    maxInfluences: 4,
    surfaceSnap: 0.02,    // 链关节离网格超过这个距离（米）就吸附回表面
    geoChain: 'geodesic', // 几何链算法：geodesic = 发梢 + 测地反推；mean = 卡片线簇均值
    tipRadius: 0,         // 发梢去重半径（米），0 = 按脸宽自动
    rebuildCards: true    // 兼容项：true 时按卡片重铺发片网格；App 第 4 / 5 步都传 false（沿用源网格，只转骨骼 / 权重）
  };

  function dist3(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  function resample(P, m) {
    var s = [0], i;
    for (i = 1; i < P.length; i++) s.push(s[i - 1] + dist3(P[i - 1], P[i]));
    var total = s[s.length - 1];
    if (total < 1e-9) {
      var same = [];
      for (i = 0; i < m; i++) same.push(P[0].slice());
      return same;
    }
    var out = [];
    for (var k = 0; k < m; k++) {
      var t = total * k / (m - 1);
      var j = 1;
      while (j < s.length - 1 && s[j] < t) j++;
      var f = (t - s[j - 1]) / Math.max(s[j] - s[j - 1], 1e-12);
      out.push([
        P[j - 1][0] + (P[j][0] - P[j - 1][0]) * f,
        P[j - 1][1] + (P[j][1] - P[j - 1][1]) * f,
        P[j - 1][2] + (P[j][2] - P[j - 1][2]) * f
      ]);
    }
    return out;
  }

  function nearestOnPolyline(P, q) {
    var best = { dist: Infinity, seg: 0, u: 0, s: 0 };
    var acc = 0;
    for (var i = 0; i < P.length - 1; i++) {
      var a = P[i], b = P[i + 1];
      var abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
      var l2 = abx * abx + aby * aby + abz * abz;
      var aqx = q[0] - a[0], aqy = q[1] - a[1], aqz = q[2] - a[2];
      var u = l2 > 1e-12 ? (aqx * abx + aqy * aby + aqz * abz) / l2 : 0;
      u = Math.max(0, Math.min(1, u));
      var cx = a[0] + abx * u, cy = a[1] + aby * u, cz = a[2] + abz * u;
      var d = Math.hypot(cx - q[0], cy - q[1], cz - q[2]);
      var len = Math.sqrt(l2);
      if (d < best.dist) best = { dist: d, seg: i, u: u, s: acc + len * u };
      acc += len;
    }
    return best;
  }

  function heapPush(h, item) {
    h.push(item);
    var i = h.length - 1;
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (h[p][0] <= h[i][0]) break;
      var t = h[p]; h[p] = h[i]; h[i] = t; i = p;
    }
  }

  function heapPop(h) {
    var top = h[0], last = h.pop();
    if (h.length) {
      h[0] = last;
      var i = 0;
      for (;;) {
        var l = i * 2 + 1, r = l + 1, m = i;
        if (l < h.length && h[l][0] < h[m][0]) m = l;
        if (r < h.length && h[r][0] < h[m][0]) m = r;
        if (m === i) break;
        var t = h[m]; h[m] = h[i]; h[i] = t; i = m;
      }
    }
    return top;
  }

  function shortestPath(adj, start, n) {
    var d = new Float64Array(n).fill(Infinity);
    var prev = new Int32Array(n).fill(-1);
    var h = [];
    d[start] = 0;
    heapPush(h, [0, start]);
    while (h.length) {
      var it = heapPop(h), du = it[0], u = it[1];
      if (du > d[u]) continue;
      var list = adj[u];
      for (var i = 0; i < list.length; i++) {
        var v = list[i][0], w = list[i][1];
        if (du + w < d[v] - 1e-12) {
          d[v] = du + w;
          prev[v] = u;
          heapPush(h, [d[v], v]);
        }
      }
    }
    return { d: d, prev: prev };
  }

  function meshArrays(geo) {
    var attr = geo.attributes.position;
    var nv = attr.count;
    var pos = attr.array;
    var idx;
    if (geo.index) idx = geo.index.array;
    else {
      idx = new Uint32Array(nv);
      for (var i = 0; i < nv; i++) idx[i] = i;
    }
    return { pos: pos, nv: nv, idx: idx, tri: idx.length / 3 };
  }

  function componentsOf(pos, nv, idx) {
    var uf = new Int32Array(nv);
    var i;
    for (i = 0; i < nv; i++) uf[i] = i;
    function find(x) { while (uf[x] !== x) { uf[x] = uf[uf[x]]; x = uf[x]; } return x; }
    function uni(a, b) { a = find(a); b = find(b); if (a !== b) uf[b] = a; }
    for (i = 0; i < idx.length; i += 3) {
      uni(idx[i], idx[i + 1]);
      uni(idx[i + 1], idx[i + 2]);
    }
    var map = new Map();
    for (i = 0; i < nv; i++) {
      var r = find(i);
      if (!map.has(r)) map.set(r, { verts: [], faces: [] });
      map.get(r).verts.push(i);
    }
    for (i = 0; i < idx.length; i += 3) map.get(find(idx[i])).faces.push([idx[i], idx[i + 1], idx[i + 2]]);
    return map;
  }

  /* 测地中线：老路径，作为截面环失败时的兜底。 */
  function geodesicCenterline(pos, verts, faces) {
    var local = new Map();
    verts.forEach(function (g, i) { local.set(g, i); });
    var n = verts.length;
    var adj = [];
    var i;
    for (i = 0; i < n; i++) adj.push([]);
    var p3 = function (g) { return [pos[g * 3], pos[g * 3 + 1], pos[g * 3 + 2]]; };
    for (i = 0; i < faces.length; i++) {
      var f = faces[i];
      var pairs = [[f[0], f[1]], [f[1], f[2]], [f[2], f[0]]];
      for (var k = 0; k < 3; k++) {
        var a = local.get(pairs[k][0]), b = local.get(pairs[k][1]);
        var w = dist3(p3(pairs[k][0]), p3(pairs[k][1]));
        adj[a].push([b, w]); adj[b].push([a, w]);
      }
    }
    var root = 0, maxY = -Infinity;
    for (i = 0; i < n; i++) {
      var y = pos[verts[i] * 3 + 1];
      if (y > maxY) { maxY = y; root = i; }
    }
    var sp = shortestPath(adj, root, n);
    var tip = 0;
    for (i = 1; i < n; i++) if (sp.d[i] > sp.d[tip]) tip = i;
    if (!isFinite(sp.d[tip]) || sp.d[tip] < 1e-6) return null;
    var pathIdx = [];
    for (var v = tip; v !== -1; v = sp.prev[v]) {
      pathIdx.push(v);
      if (v === root) break;
    }
    pathIdx.reverse();
    var P = pathIdx.map(function (i2) { return p3(verts[i2]); });

    for (var it = 0; it < 3; it++) {
      var BINS = 12;
      var acc = [];
      for (i = 0; i < BINS; i++) acc.push({ n: 0, x: 0, y: 0, z: 0 });
      var total = 0;
      for (i = 1; i < P.length; i++) total += dist3(P[i - 1], P[i]);
      for (i = 0; i < n; i++) {
        var q = p3(verts[i]);
        var hit = nearestOnPolyline(P, q);
        var bi = Math.min(BINS - 1, Math.floor(hit.s / Math.max(total, 1e-9) * BINS));
        var A = acc[bi];
        A.n++; A.x += q[0]; A.y += q[1]; A.z += q[2];
      }
      var Q = [];
      for (i = 0; i < BINS; i++) {
        if (acc[i].n) Q.push([acc[i].x / acc[i].n, acc[i].y / acc[i].n, acc[i].z / acc[i].n]);
      }
      if (Q.length >= 3) P = Q;
    }
    var line = resample(P, 8);
    return { line: line, rootPt: line[0], len: dist3(line[0], line[7]) };
  }

  /* ================= 截面环 / 卡片拓扑（移植 HairDeck cards/topology.py） ================= */

  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function len3(a) { return Math.hypot(a[0], a[1], a[2]); }
  function unit3(a) {
    var n = len3(a);
    return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0];
  }

  function faceCounts(n, lfaces) {
    var fc = new Int32Array(n);
    for (var i = 0; i < lfaces.length; i++) {
      fc[lfaces[i][0]]++; fc[lfaces[i][1]]++; fc[lfaces[i][2]]++;
    }
    return fc;
  }

  /* 共享面的顶点邻居，去重并按 id 升序（对应 trimesh.vertex_neighbors 的集合顺序）。 */
  function faceNeighbours(n, lfaces) {
    var sets = [];
    for (var i = 0; i < n; i++) sets.push(new Set());
    for (i = 0; i < lfaces.length; i++) {
      var f = lfaces[i];
      sets[f[0]].add(f[1]); sets[f[0]].add(f[2]);
      sets[f[1]].add(f[0]); sets[f[1]].add(f[2]);
      sets[f[2]].add(f[0]); sets[f[2]].add(f[1]);
    }
    var out = [];
    for (i = 0; i < n; i++) {
      out.push(Array.from(sets[i]).sort(function (a, b) { return a - b; }));
    }
    return out;
  }

  function varOf(pos, group) {
    if (!group.length) return NaN;
    var m = [0, 0, 0], i;
    for (i = 0; i < group.length; i++) {
      m[0] += pos[group[i]][0]; m[1] += pos[group[i]][1]; m[2] += pos[group[i]][2];
    }
    m[0] /= group.length; m[1] /= group.length; m[2] /= group.length;
    var s = 0;
    for (i = 0; i < group.length; i++) {
      var d = sub3(pos[group[i]], m);
      s += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    }
    return s / group.length;
  }

  /* 两点 k-means：用“最远点”初始化，确定且与 sklearn 的两簇结果一致。 */
  function kmeansSplit(pos, cand) {
    var c0 = pos[cand[0]].slice(), c1 = c0.slice(), far = -1, fd = -1;
    for (var i = 0; i < cand.length; i++) {
      var df = len3(sub3(pos[cand[i]], c0));
      if (df > fd) { fd = df; far = i; }
    }
    if (far >= 0) c1 = pos[cand[far]].slice();
    var lab = new Int32Array(cand.length);
    for (var it = 0; it < 30; it++) {
      var changed = false, s0 = [0, 0, 0], s1 = [0, 0, 0], n0 = 0, n1 = 0;
      for (i = 0; i < cand.length; i++) {
        var q = pos[cand[i]];
        var l = len3(sub3(q, c0)) <= len3(sub3(q, c1)) ? 0 : 1;
        if (l !== lab[i]) { lab[i] = l; changed = true; }
        if (l === 0) { s0[0] += q[0]; s0[1] += q[1]; s0[2] += q[2]; n0++; }
        else { s1[0] += q[0]; s1[1] += q[1]; s1[2] += q[2]; n1++; }
      }
      if (!changed) break;
      if (n0) { c0 = [s0[0] / n0, s0[1] / n0, s0[2] / n0]; }
      if (n1) { c1 = [s1[0] / n1, s1[1] / n1, s1[2] / n1]; }
    }
    var g0 = [], g1 = [];
    for (i = 0; i < cand.length; i++) (lab[i] === 0 ? g0 : g1).push(cand[i]);
    return [g0, g1];
  }

  function growPair(pos, grp, others, n) {
    var taken = new Set(grp.concat(others));
    var pool = [];
    for (var v = 0; v < n; v++) if (!taken.has(v)) pool.push(v);
    var out = grp.slice();
    for (var step = 0; step < 2 && pool.length; step++) {
      var best = -1, br = -1, bd = Infinity;
      for (var r = 0; r < out.length; r++) {
        for (var c = 0; c < pool.length; c++) {
          var d = len3(sub3(pos[out[r]], pos[pool[c]]));
          if (d < bd) { bd = d; br = c; }
        }
      }
      if (!(bd < 1e-4)) break;
      out.push(pool[br]); pool.splice(br, 1);
    }
    return out;
  }

  function tightFour(pos, grp) {
    var best = [Infinity, 0, 0];
    for (var i = 0; i < grp.length; i++) {
      for (var j = i + 1; j < grp.length; j++) {
        var d = len3(sub3(pos[grp[i]], pos[grp[j]]));
        if (d < best[0]) best = [d, i, j];
      }
    }
    var seed = grp[best[1]];
    var rest = grp.filter(function (v) { return v !== seed; });
    rest.sort(function (a, b) { return len3(sub3(pos[a], pos[seed])) - len3(sub3(pos[b], pos[seed])); });
    return [seed].concat(rest.slice(0, 3));
  }

  /* 内部顶点最常见的面数：闭合管是 6，开放式发片是 4。 */
  function interiorCount(fc) {
    var cnt = {}, best = 6, bv = -1;
    for (var i = 0; i < fc.length; i++) {
      var v = fc[i], c = (cnt[v] || 0) + 1;
      cnt[v] = c;
      if (c > bv) { bv = c; best = v; }
    }
    return best;
  }

  function endGroups(pos, n, lfaces, nb, fc, interior) {
    var cand = [];
    for (var i = 0; i < n; i++) if (fc[i] !== interior) cand.push(i);
    if (!cand.length) return null;
    var isCand = new Uint8Array(n);
    cand.forEach(function (v) { isCand[v] = 1; });
    var seen = new Uint8Array(n);
    var order = [cand[0]], queue = [cand[0]];
    seen[cand[0]] = 1;
    while (queue.length) {
      var u = queue.shift();
      var list = nb[u];
      for (i = 0; i < list.length; i++) {
        var w = list[i];
        if (isCand[w] && !seen[w]) { seen[w] = 1; order.push(w); queue.push(w); }
      }
    }
    var g1 = order, g2 = cand.filter(function (v) { return !seen[v]; });
    if (g1.length === 1) {
      var sp = kmeansSplit(pos, cand);
      g1 = sp[0]; g2 = sp[1];
    }
    var sizes = [g1.length, g2.length].sort(function (a, b) { return a - b; });
    if (sizes[0] === 2 && sizes[1] === 4) {
      if (g1.length === 2) g1 = growPair(pos, g1, g2, n);
      else g2 = growPair(pos, g2, g1, n);
    }
    if (!g2.length) {
      var key = g1.map(function (v) { return fc[v]; }).sort(function (a, b) { return a - b; }).join(',');
      if (key === '4,4,4,5,5,5,5,5,5') g1 = tightFour(pos, g1);
    }
    return [g1, g2];
  }

  var END_TABLE = {
    '3,3,3': ['triangle', -1],
    '4,4,4': ['triangle', -1],
    '3,5,5,5': ['triangle', 3],
    '3,3,6': ['square', -1],
    '5,5,6': ['square', -1],
    '3,3,3,3': ['square', -1],
    '3,3,6,6': ['square', -1],
    '3,4,4,4': ['square', -1],
    '4,4,5,5': ['square', -1],
    '4,5,5,5,5': ['square', 4]
  };

  function endType(fc, group) {
    if (!group.length) return null;
    var vals = group.map(function (v) { return fc[v]; }).sort(function (a, b) { return a - b; });
    var hit = END_TABLE[vals.join(',')];
    if (!hit) {
      /* 非 VRoid 的开放发片：端环可能只有 2 个顶点，面数组合不在表里。 */
      if (group.length > 6) return null;
      return { shape: group.length <= 3 ? 'triangle' : 'square', top: -1, rest: group.slice() };
    }
    if (hit[1] < 0) return { shape: hit[0], top: -1, rest: group.slice() };
    var top = -1;
    for (var i = 0; i < group.length; i++) if (fc[group[i]] === hit[1]) { top = group[i]; break; }
    return {
      shape: hit[0], top: top,
      rest: group.filter(function (v) { return v !== top; })
    };
  }

  function triangleOk(r) {
    if (r.length !== 3) return true;
    var s = [len3(sub3(r[1], r[0])), len3(sub3(r[2], r[1])), len3(sub3(r[0], r[2]))];
    if (Math.max(s[0], s[1], s[2]) < 1e-6) return true;
    var tol = 0.1 * (s[0] + s[1] + s[2]) / 3;
    return Math.abs(s[0] - s[1]) < tol || Math.abs(s[1] - s[2]) < tol || Math.abs(s[0] - s[2]) < tol;
  }

  /* 沿截面环走：从一端环出发，逐圈取未访问邻居，返回每圈质心（控制点）。 */
  function crossSections(pos, n, nb, fc, g1, g2) {
    var start = (varOf(pos, g1) < varOf(pos, g2)) ? g2 : g1;
    var et = endType(fc, start);
    if (!et) return { fail: 'endType' };
    var reached = new Uint8Array(n), count = 0;
    var rings = [], cents = [];
    if (et.top >= 0) {
      reached[et.top] = 1; count++;
      rings.push([pos[et.top].slice()]);
      cents.push(pos[et.top].slice());
    }
    var ring = new Set(et.rest), guard = 0;
    while (count < n) {
      if (!ring.size || guard++ > n + 8) return { fail: 'unreachable' };
      var arr = Array.from(ring);
      arr.forEach(function (v) { reached[v] = 1; count++; });
      var nxt = new Set();
      for (var i = 0; i < arr.length; i++) {
        var list = nb[arr[i]];
        for (var j = 0; j < list.length; j++) {
          var u = list[j];
          if (!reached[u] && !nxt.has(u)) nxt.add(u);
        }
      }
      var pts = arr.map(function (v) { return pos[v].slice(); });
      var c = [0, 0, 0];
      pts.forEach(function (p) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; });
      c = [c[0] / pts.length, c[1] / pts.length, c[2] / pts.length];
      rings.push(pts); cents.push(c);
      ring = nxt;
    }
    if (rings.length < 3) return { fail: 'rings' + rings.length };
    for (var k = 0; k < rings.length; k++) {
      var sz = rings[k].length;
      if (sz === 1 || sz === 2 || sz === 4) continue;
      if (sz === 3) { if (!triangleOk(rings[k])) return { fail: 'triangle' }; continue; }
      return { fail: 'size' + sz };
    }
    return { shape: et.shape, cents: cents, rings: rings };
  }

  /* 开放发片（Tripo 等）：闭合管拓扑不成立时，沿测地中线切 16 个截面。
   * 顶点按弧长归到最近截面，截面内主方向 = 宽方向，垂直方向残余 = 厚度。
   * 发片是单层三角面，厚度通常接近 0，这里给一个 1 mm 下限避免退化。 */
  function sheetCard(pos, line) {
    var M = 16, i, j;
    var ctrl = resample(line, M);
    var T = tangents(ctrl);
    var seg = [0];
    for (i = 1; i < ctrl.length; i++) seg.push(seg[i - 1] + dist3(ctrl[i - 1], ctrl[i]));
    var total = seg[seg.length - 1];
    if (!(total > 1e-9)) return null;
    var bins = [];
    for (i = 0; i < M; i++) bins.push([]);
    for (var v = 0; v < pos.length; v++) {
      var hit = nearestOnPolyline(ctrl, pos[v]);
      var bi = Math.min(M - 1, Math.max(0, Math.round(hit.s / total * (M - 1))));
      bins[bi].push(pos[v]);
    }
    var widths = [], dirs = [], rings = [];
    for (i = 0; i < M; i++) {
      var c = ctrl[i], t = T[i];
      var e1 = perp3(cross3(t, [0, 1, 0]), t);
      if (len3(e1) < 0.5) e1 = perp3([1, 0, 0], t);
      var e2 = unit3(cross3(t, e1));
      var pts = bins[i], offs = [];
      var sxx = 0, sxy = 0, syy = 0, n = pts.length;
      for (j = 0; j < n; j++) {
        var d = sub3(pts[j], c);
        var x = dot3(d, e1), y = dot3(d, e2);
        offs.push([x, y]);
        sxx += x * x; sxy += x * y; syy += y * y;
      }
      var w = 0, th = 0, dir = e1;
      if (n >= 2) {
        sxx /= n; sxy /= n; syy /= n;
        var ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        var u = [Math.cos(ang), Math.sin(ang)], u2 = [-u[1], u[0]];
        var wmin = Infinity, wmax = -Infinity, tmin = Infinity, tmax = -Infinity;
        for (j = 0; j < n; j++) {
          var a = offs[j][0] * u[0] + offs[j][1] * u[1];
          var b = offs[j][0] * u2[0] + offs[j][1] * u2[1];
          wmin = Math.min(wmin, a); wmax = Math.max(wmax, a);
          tmin = Math.min(tmin, b); tmax = Math.max(tmax, b);
        }
        w = wmax - wmin;
        th = Math.max(tmax - tmin, 0.001);
        dir = unit3([
          e1[0] * u[0] + e2[0] * u[1],
          e1[1] * u[0] + e2[1] * u[1],
          e1[2] * u[0] + e2[2] * u[1]
        ]);
      }
      widths.push([Math.max(w, 0.001), th]);
      dirs.push(dir);
      rings.push(n ? pts.map(function (p) { return p.slice(); }) : [c.slice()]);
    }
    /* 空截面从相邻截面补宽厚，避免全 0 送进 VAE */
    for (i = 1; i < M; i++) if (widths[i][0] <= 0.001) { widths[i] = widths[i - 1].slice(); dirs[i] = dirs[i - 1].slice(); }
    for (i = M - 2; i >= 0; i--) if (widths[i][0] <= 0.001) { widths[i] = widths[i + 1].slice(); dirs[i] = dirs[i + 1].slice(); }
    return { ctrl: ctrl, rings: rings, widths: widths, dirs: dirs, shape: 'sheet' };
  }

  /* ================= 卡片框架（移植 HairDeck cards/frames.py） ================= */

  var STENCIL = [-1 / 12, 2 / 3, 0, -2 / 3, 1 / 12];

  function tangents(p) {
    var n = p.length, i;
    if (n < 5) {
      var t = unit3(sub3(p[n - 1], p[0])), out0 = [];
      for (i = 0; i < n; i++) out0.push(t.slice());
      return out0;
    }
    var out = [];
    for (i = 0; i < n; i++) {
      var lo = Math.min(Math.max(i - 2, 0), n - 5);
      var t2 = [0, 0, 0];
      for (var k = 0; k < 5; k++) {
        var w = STENCIL[k], q = p[lo + k];
        t2[0] += w * q[0]; t2[1] += w * q[1]; t2[2] += w * q[2];
      }
      out.push(unit3(t2));
    }
    return out;
  }

  function perp3(v, t) {
    var d = dot3(v, t);
    return unit3([v[0] - d * t[0], v[1] - d * t[1], v[2] - d * t[2]]);
  }

  function bishop(n0, T) {
    var out = [perp3(n0, T[0])];
    for (var i = 1; i < T.length; i++) {
      var a = T[i - 1], b = T[i];
      var ax = cross3(a, b), s = len3(ax), c = Math.max(-1, Math.min(1, dot3(a, b)));
      var nn = out[out.length - 1].slice();
      if (s > 1e-9) {
        var k = [ax[0] / s, ax[1] / s, ax[2] / s];
        var kn = cross3(k, nn), kd = dot3(k, nn);
        nn = [
          nn[0] * c + kn[0] * s + k[0] * kd * (1 - c),
          nn[1] * c + kn[1] * s + k[1] * kd * (1 - c),
          nn[2] * c + kn[2] * s + k[2] * kd * (1 - c)
        ];
      }
      out.push(perp3(nn, b));
    }
    return out;
  }

  function trueDirWt(r) {
    if (r.length === 2) {
      var d0 = sub3(r[1], r[0]);
      return { dir: unit3(d0), width: len3(d0), thick: 0 };
    }
    if (r.length === 4) {
      var bi = 0, bj = 1, bd = -1, i, j;
      for (i = 0; i < 4; i++) for (j = i + 1; j < 4; j++) {
        var dd = len3(sub3(r[i], r[j]));
        if (dd > bd) { bd = dd; bi = i; bj = j; }
      }
      var rest = [0, 1, 2, 3].filter(function (m) { return m !== bi && m !== bj; });
      var d1 = sub3(r[bj], r[bi]), d2 = sub3(r[rest[1]], r[rest[0]]);
      var l1 = len3(d1), l2 = len3(d2);
      var a = l1 >= l2 ? d1 : d2, b = l1 >= l2 ? d2 : d1;
      return { dir: unit3(a), width: len3(a), thick: len3(b) };
    }
    if (r.length === 3) {
      var sides = [[sub3(r[1], r[0]), r[2]], [sub3(r[2], r[1]), r[0]], [sub3(r[0], r[2]), r[1]]];
      var pick = sides[0], pl = len3(sides[0][0]);
      for (i = 1; i < 3; i++) {
        var l = len3(sides[i][0]);
        if (l > pl) { pick = sides[i]; pl = l; }
      }
      var base = pick[0], apex = pick[1];
      var foot = len3(cross3(base, sub3(apex, r[0]))) / Math.max(pl, 1e-12);
      return { dir: unit3(base), width: pl, thick: foot };
    }
    return null;
  }

  function ringExtent(ring, c, nn, bb) {
    if (ring.length < 2) return [0, 0];
    var pnMin = Infinity, pnMax = -Infinity, pbMin = Infinity, pbMax = -Infinity;
    for (var i = 0; i < ring.length; i++) {
      var q = sub3(ring[i], c);
      var pn = dot3(q, nn), pb = dot3(q, bb);
      pnMin = Math.min(pnMin, pn); pnMax = Math.max(pnMax, pn);
      pbMin = Math.min(pbMin, pb); pbMax = Math.max(pbMax, pb);
    }
    return [pnMax - pnMin, pbMax - pbMin];
  }

  /* 单张发片 → 控制点 + 每点宽厚 + 根宽方向；失败时返回 null 交给测地兜底。 */
  function extractCard(pos, verts, faces) {
    var local = new Map();
    verts.forEach(function (g, i) { local.set(g, i); });
    var n = verts.length;
    var lfaces = faces.map(function (f) {
      return [local.get(f[0]), local.get(f[1]), local.get(f[2])];
    });
    var fc = faceCounts(n, lfaces);
    var nb = faceNeighbours(n, lfaces);
    var groups = endGroups(pos, n, lfaces, nb, fc, interiorCount(fc));
    if (!groups) return { fail: 'groups' };
    var sec = crossSections(pos, n, nb, fc, groups[0], groups[1]);
    if (sec.fail) return sec;
    return { ctrl: sec.cents, rings: sec.rings, shape: sec.shape };
  }

  /* 扩散模型输出的链：清洗、补弹簧参数，保持模型给的关节数与刚度。 */
  function normalizeChains(list, opt) {
    var out = [];
    list.forEach(function (src) {
      var J = src && src.joints;
      if (!J || J.length < 2) return;
      var clean = [];
      for (var j = 0; j < J.length; j++) {
        var p = [Number(J[j][0]), Number(J[j][1]), Number(J[j][2])];
        if (!isFinite(p[0]) || !isFinite(p[1]) || !isFinite(p[2])) continue;
        if (!clean.length || dist3(clean[clean.length - 1], p) > 1e-6) clean.push(p);
      }
      if (clean.length < 2) return;
      var len = 0;
      for (var i = 1; i < clean.length; i++) len += dist3(clean[i - 1], clean[i]);
      /* 逐链测地结果（traceGeoPath 回溯出的中线点列）要原样带到第 5 步，
         第 5 步不再重建网格，权重就按这条测地中线的弧长来分。 */
      var geoLine = null;
      if (src.line && src.line.length >= 2) {
        geoLine = src.line.map(function (p) {
          return [Number(p[0]), Number(p[1]), Number(p[2])];
        });
      }
      out.push({
        id: out.length,
        line: geoLine || resample(clean, Math.min(16, Math.max(2, clean.length))),
        joints: clean,
        len: len,
        stiffness: clamp(src.stiffness == null ? 0.5 : Number(src.stiffness), 0.05, 2),
        drag: clamp(src.drag == null ? 0.45 : Number(src.drag), 0, 0.95),
        grav: src.grav || [0, -0.55, 0],
        cardCount: 0,
        /* 发梢链要从第 4 步一路带到第 5 步，别在规范化时丢掉端点信息 */
        tip: src.tip, tipV: src.tipV, geo: src.geo
      });
    });
    if (!out.length) throw new Error('扩散链为空');
    return out;
  }

  /* 给扩散引擎的卡片载荷：控制点 5 列（xyz + 宽 + 厚）+ 根宽方向 + 形状。 */
  function extractCards(sources) {
    var ex = extractAll(sources);
    var list = [];
    ex.cards.forEach(function (c) {
      if (!c.widths || c.widths.length !== c.ctrl.length) return;
      var seq = c.ctrl.map(function (p, i) {
        var wt = c.widths[i];
        return [p[0], p[1], p[2], Math.max(wt[0], 0), Math.max(wt[1], 0)];
      });
      list.push({ seq: seq, nrm: c.rootDir.slice(), shape: c.shape === 'triangle' ? 1 : 0 });
    });
    return {
      cards: list,
      stats: { cards: ex.cards.length, usable: list.length, components: ex.componentCount }
    };
  }

  /* 发束点云：按三角形面积均匀撒点，不是直接拿模型顶点。
   * 顶点密度跟着建模细分走（细节处密、大片处疏），直接取顶点会明显不均；
   * 这里按面积分配采样数、重心坐标取点，点在发束表面上近似均匀。坐标与源几何一致。 */
  function sampleCloud(sources, opt) {
    var max = (opt && opt.maxPoints) || 6000;
    var meshes = [];
    var total = 0;
    sources.forEach(function (src) {
      var a = meshArrays(src.geometry);
      var nTri = a.tri;
      if (!nTri) return;
      var cum = new Float64Array(nTri);
      var acc = 0;
      for (var t = 0; t < nTri; t++) {
        var i0 = a.idx[t * 3] * 3, i1 = a.idx[t * 3 + 1] * 3, i2 = a.idx[t * 3 + 2] * 3;
        var ux = a.pos[i1] - a.pos[i0], uy = a.pos[i1 + 1] - a.pos[i0 + 1], uz = a.pos[i1 + 2] - a.pos[i0 + 2];
        var vx = a.pos[i2] - a.pos[i0], vy = a.pos[i2 + 1] - a.pos[i0 + 1], vz = a.pos[i2 + 2] - a.pos[i0 + 2];
        var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        acc += Math.sqrt(nx * nx + ny * ny + nz * nz) * 0.5;
        cum[t] = acc;
      }
      if (!(acc > 0)) return;
      meshes.push({ a: a, cum: cum, area: acc, nTri: nTri });
      total += acc;
    });
    var pts = [];
    var triCount = 0;
    if (!(total > 0)) return { points: pts, triangles: 0, meshes: 0, area: 0 };
    var seqB = 0.7548776662466927, seqC = 0.5698402909980532;
    meshes.forEach(function (m) {
      triCount += m.nTri;
      var n = Math.max(1, Math.round(max * m.area / total));
      for (var k = 0; k < n; k++) {
        /* 分层：每个区间取中点，保证各三角形拿到的样本数与其面积成比例 */
        var target = (k + 0.5) / n * m.area;
        var lo = 0, hi = m.nTri - 1;
        while (lo < hi) {
          var mid = (lo + hi) >> 1;
          if (m.cum[mid] < target) lo = mid + 1; else hi = mid;
        }
        var t = lo;
        var su = Math.sqrt(((k + 1) * seqB) % 1);
        var r2 = ((k + 1) * seqC) % 1;
        var b0 = 1 - su, b1 = su * (1 - r2), b2 = su * r2;
        var j0 = m.a.idx[t * 3] * 3, j1 = m.a.idx[t * 3 + 1] * 3, j2 = m.a.idx[t * 3 + 2] * 3;
        pts.push([
          m.a.pos[j0] * b0 + m.a.pos[j1] * b1 + m.a.pos[j2] * b2,
          m.a.pos[j0 + 1] * b0 + m.a.pos[j1 + 1] * b1 + m.a.pos[j2 + 1] * b2,
          m.a.pos[j0 + 2] * b0 + m.a.pos[j1 + 2] * b1 + m.a.pos[j2 + 2] * b2
        ]);
      }
    });
    return { points: pts, triangles: triCount, meshes: meshes.length, area: total };
  }

  /* 覆盖率体检：给定链，统计还有哪些卡片没被覆盖（尾部平均距离 > 阈值），
   * 并返回这些卡片的顶点位置，供 App 标红。 */
  function coverage(sources, chains, options) {
    var opt = normalizeOptions(options || {});
    if (!chains || !chains.length) return { cards: 0, covered: 0, uncoveredCards: 0, points: [] };
    var ex = extractAll(sources);
    var ASSIGN = opt.assignFactor * opt.faceWidth;
    var pts = [], uncovered = 0, covered = 0;
    ex.cards.forEach(function (c) {
      if (!c.line || c.line.length < 2) return;
      var L = resample(c.line, 16);
      var lo = L.slice(Math.floor(L.length * 0.4));
      var bd = Infinity;
      chains.forEach(function (ch) {
        var total = 0;
        for (var q = 0; q < lo.length; q++) total += nearestOnPolyline(ch.joints, lo[q]).dist;
        var md = total / lo.length;
        if (md < bd) bd = md;
      });
      if (bd <= ASSIGN) { covered++; return; }
      uncovered++;
      var step = Math.max(1, Math.ceil(c.verts.length / 12));
      for (var v = 0; v < c.verts.length; v += step) {
        var m = ex.meshes[c.mesh], g = c.verts[v];
        pts.push(m.pos[g * 3], m.pos[g * 3 + 1], m.pos[g * 3 + 2]);
      }
    });
    return { cards: ex.cards.length, covered: covered, uncoveredCards: uncovered, points: pts };
  }

  /* ---------- 表面投影（把悬空的链关节拉回网格） ---------- */

  /* 点到三角形的最近点（Ericson 的重心裁剪），返回 [x, y, z, 距离] */
  function pointTriDist(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
    var abx = bx - ax, aby = by - ay, abz = bz - az;
    var acx = cx - ax, acy = cy - ay, acz = cz - az;
    var apx = px - ax, apy = py - ay, apz = pz - az;
    var d1 = abx * apx + aby * apy + abz * apz;
    var d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return [ax, ay, az, Math.hypot(apx, apy, apz)];
    var bpx = px - bx, bpy = py - by, bpz = pz - bz;
    var d3 = abx * bpx + aby * bpy + abz * bpz;
    var d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return [bx, by, bz, Math.hypot(bpx, bpy, bpz)];
    var vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      var v1 = d1 / (d1 - d3);
      var q1x = ax + abx * v1, q1y = ay + aby * v1, q1z = az + abz * v1;
      return [q1x, q1y, q1z, Math.hypot(px - q1x, py - q1y, pz - q1z)];
    }
    var cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    var d5 = abx * cpx + aby * cpy + abz * cpz;
    var d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return [cx, cy, cz, Math.hypot(cpx, cpy, cpz)];
    var vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      var w1 = d2 / (d2 - d6);
      var q2x = ax + acx * w1, q2y = ay + acy * w1, q2z = az + acz * w1;
      return [q2x, q2y, q2z, Math.hypot(px - q2x, py - q2y, pz - q2z)];
    }
    var va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      var w2 = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      var q3x = bx + (cx - bx) * w2, q3y = by + (cy - by) * w2, q3z = bz + (cz - bz) * w2;
      return [q3x, q3y, q3z, Math.hypot(px - q3x, py - q3y, pz - q3z)];
    }
    var den = 1 / (va + vb + vc);
    var vv = vb * den, ww = vc * den;
    var q4x = ax + abx * vv + acx * ww;
    var q4y = ay + aby * vv + acy * ww;
    var q4z = az + abz * vv + acz * ww;
    return [q4x, q4y, q4z, Math.hypot(px - q4x, py - q4y, pz - q4z)];
  }

  /* ---------- 测地距离场（发梢反推中线用） ---------- */

  /* 把多个网格合成一张无向顶点图（三角形边），CSR 邻接 */
  function buildMeshGraph(meshList) {
    var pos = [], edges = [], nv = 0;
    meshList.forEach(function (m) {
      if (!m || !m.pos || !m.idx || !m.tri) return;
      var base = nv;
      for (var i = 0; i < m.nv * 3; i++) pos.push(m.pos[i]);
      for (var t = 0; t < m.tri; t++) {
        var a = m.idx[t * 3] + base, b = m.idx[t * 3 + 1] + base, c = m.idx[t * 3 + 2] + base;
        edges.push(a, b, b, a, a, c, c, a, b, c, c, b);
      }
      nv += m.nv;
    });
    if (!nv) return null;
    var E = edges.length;
    var deg = new Int32Array(nv + 1);
    for (var e = 0; e < E; e += 2) deg[edges[e]]++;
    var off = new Int32Array(nv + 1);
    for (var v = 0; v < nv; v++) off[v + 1] = off[v] + deg[v];
    var adj = new Int32Array(E);
    var cur = off.slice(0, nv);
    for (e = 0; e < E; e += 2) adj[cur[edges[e]]++] = edges[e + 1];
    return { pos: Float32Array.from(pos), nv: nv, off: off, adj: adj };
  }

  /* 多源 Dijkstra：返回每个顶点到最近发根顶点的测地距离 */
  function geoField(graph, seeds) {
    var nv = graph.nv, pos = graph.pos, off = graph.off, adj = graph.adj;
    var dist = new Float64Array(nv).fill(Infinity);
    var hd = [], hv = [];
    function hpush(d, v) {
      hd.push(d); hv.push(v);
      var i = hd.length - 1;
      while (i > 0) {
        var p = (i - 1) >> 1;
        if (hd[p] <= hd[i]) break;
        var td = hd[p]; hd[p] = hd[i]; hd[i] = td;
        var tv = hv[p]; hv[p] = hv[i]; hv[i] = tv;
        i = p;
      }
    }
    function hpop() {
      var d0 = hd[0], v0 = hv[0];
      var ld = hd.pop(), lv = hv.pop();
      if (hd.length) {
        hd[0] = ld; hv[0] = lv;
        var i = 0;
        for (;;) {
          var l = i * 2 + 1, r = l + 1, s = i;
          if (l < hd.length && hd[l] < hd[s]) s = l;
          if (r < hd.length && hd[r] < hd[s]) s = r;
          if (s === i) break;
          var td2 = hd[s]; hd[s] = hd[i]; hd[i] = td2;
          var tv2 = hv[s]; hv[s] = hv[i]; hv[i] = tv2;
          i = s;
        }
      }
      return { d: d0, v: v0 };
    }
    seeds.forEach(function (s) {
      if (s >= 0 && s < nv && dist[s] > 0) { dist[s] = 0; hpush(0, s); }
    });
    while (hd.length) {
      var top = hpop();
      if (top.d > dist[top.v]) continue;
      var u = top.v;
      var ux = pos[u * 3], uy = pos[u * 3 + 1], uz = pos[u * 3 + 2];
      for (var k = off[u]; k < off[u + 1]; k++) {
        var w = adj[k];
        var dx = pos[w * 3] - ux, dy = pos[w * 3 + 1] - uy, dz = pos[w * 3 + 2] - uz;
        var nd2 = top.d + Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (nd2 < dist[w]) { dist[w] = nd2; hpush(nd2, w); }
      }
    }
    return { dist: dist };
  }

  /* 顶点网格：按空间格子查最近顶点（给发梢/发根找图上节点） */
  function vertexGrid(graph, cell) {
    cell = cell || 0.03;
    var nv = graph.nv, pos = graph.pos;
    var grid = new Map();
    var key = function (x, y, z) { return x + '|' + y + '|' + z; };
    for (var v = 0; v < nv; v++) {
      var k = key(Math.floor(pos[v * 3] / cell), Math.floor(pos[v * 3 + 1] / cell), Math.floor(pos[v * 3 + 2] / cell));
      var arr = grid.get(k);
      if (arr) arr.push(v); else grid.set(k, [v]);
    }
    function nearest(px, py, pz) {
      var cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
      for (var r = 0; r < 8; r++) {
        var best = -1, bd = Infinity;
        for (var x = cx - r; x <= cx + r; x++) {
          for (var y = cy - r; y <= cy + r; y++) {
            for (var z = cz - r; z <= cz + r; z++) {
              if (r > 0 && Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) !== r) continue;
              var a2 = grid.get(key(x, y, z));
              if (!a2) continue;
              for (var i = 0; i < a2.length; i++) {
                var q = a2[i];
                var dx = pos[q * 3] - px, dy = pos[q * 3 + 1] - py, dz = pos[q * 3 + 2] - pz;
                var d = dx * dx + dy * dy + dz * dz;
                if (d < bd) { bd = d; best = q; }
              }
            }
          }
        }
        if (best >= 0) return best;
      }
      return -1;
    }
    /* 半径内的所有顶点（破面 / 接缝检测用） */
    function near(px, py, pz, r) {
      var out = [];
      var rad = Math.max(0, Math.ceil(r / cell));
      var cx = Math.floor(px / cell), cy = Math.floor(py / cell), cz = Math.floor(pz / cell);
      var r2 = r * r;
      for (var x = cx - rad; x <= cx + rad; x++) {
        for (var y = cy - rad; y <= cy + rad; y++) {
          for (var z = cz - rad; z <= cz + rad; z++) {
            var a2 = grid.get(key(x, y, z));
            if (!a2) continue;
            for (var i = 0; i < a2.length; i++) {
              var q = a2[i];
              var dx = pos[q * 3] - px, dy = pos[q * 3 + 1] - py, dz = pos[q * 3 + 2] - pz;
              if (dx * dx + dy * dy + dz * dz <= r2) out.push(q);
            }
          }
        }
      }
      return out;
    }
    return { nearest: nearest, near: near };
  }

  /* ---------- 发梢识别（第 3 步独立环节） ----------
   * 发梢 = 网格测地距离场里离发根最远、且不比任何邻居更近的顶点（局部极大）。
   * 壳类资产的中线会缩进空腔、卡片末点不在表面上，只有卡片末点必漏梢，所以两者都取。 */

  function dedupeTips(tips, radius) {
    var seeds = [];
    tips.forEach(function (t) {
      for (var i = 0; i < seeds.length; i++) {
        if (dist3(t.p, seeds[i].p) < radius) {
          if (t.d > seeds[i].d) seeds[i] = t;
          return;
        }
      }
      seeds.push(t);
    });
    return seeds;
  }

  /* 末端校验：真发梢局部只朝一侧长；发丝中段四周都有邻居，破面 / 接缝的断头则
   * 在空间上贴着另一片面、沿表面却走不到 —— 两类都不是真发梢。
   * 返回 '' 表示像发梢，否则返回剔除原因：'wide' 中段、'seam' 破面 / 接缝。 */
  function tipConeReason(graph, vg, v, opt) {
    var pos = graph.pos, off = graph.off, adj = graph.adj;
    var HOP = 4, CAP = 800;
    var vx = pos[v * 3], vy = pos[v * 3 + 1], vz = pos[v * 3 + 2];
    var seen = new Set([v]);
    var q = [v], qd = [0], qi = 0;
    var sx = 0, sy = 0, sz = 0, n = 0;
    while (qi < q.length && seen.size < CAP) {
      var u = q[qi], du = qd[qi];
      qi++;
      if (du >= HOP) continue;
      for (var k = off[u]; k < off[u + 1]; k++) {
        var w = adj[k];
        if (seen.has(w)) continue;
        var dx = pos[w * 3] - vx, dy = pos[w * 3 + 1] - vy, dz = pos[w * 3 + 2] - vz;
        var el = Math.hypot(dx, dy, dz);
        if (!(el > 1e-9)) { seen.add(w); continue; }
        seen.add(w);
        q.push(w); qd.push(du + 1);
        sx += dx / el; sy += dy / el; sz += dz / el; n++;
      }
    }
    if (n < 3) return '';                 // 碎块太小，不判定
    var ml = Math.hypot(sx, sy, sz);
    if (!(ml > 1e-9)) return 'wide';      // 方向互相抵消 → 四周都有面
    var mx = sx / ml, my = sy / ml, mz = sz / ml;
    var back = false;
    seen.forEach(function (w) {
      if (w === v || back) return;
      var dx = pos[w * 3] - vx, dy = pos[w * 3 + 1] - vy, dz = pos[w * 3 + 2] - vz;
      var l = Math.hypot(dx, dy, dz);
      if (!(l > 1e-9)) return;
      if ((dx * mx + dy * my + dz * mz) / l < -0.25) back = true;
    });
    if (back) return 'wide';              // 有反向邻居 → 发丝中段
    var nearR = Math.max(0.006, opt.faceWidth * 0.045);
    var ring = vg.near(vx, vy, vz, nearR);
    for (var i = 0; i < ring.length; i++) {
      var w2 = ring[i];
      if (seen.has(w2)) continue;
      var ox = pos[w2 * 3] - vx, oy = pos[w2 * 3 + 1] - vy, oz = pos[w2 * 3 + 2] - vz;
      var ol = Math.hypot(ox, oy, oz);
      if (!(ol > 1.5e-3)) continue;   // 重合的双层几何（法线朝外的复制片），不算断口
      /* 只在「发丝延续方向」上找断口：旁边挨着别的发丝不算，重合复制片也不算 */
      if ((ox * mx + oy * my + oz * mz) / ol > 0.35) return 'seam';
    }
    return '';
  }

  /* ---- 发梢多阶段过滤的三个公共件 ----
   * 依据「发梢是锥尖」：锥尖的测地邻域只朝一个方向张开、且是更大邻域里的距离场极值。 */

  /* 连通块大小（并查集）：碎片上的距离场极值不是发梢 */
  function componentSizes(graph) {
    var nv = graph.nv, i;
    var parent = new Int32Array(nv);
    for (i = 0; i < nv; i++) parent[i] = i;
    function find(x) {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    }
    for (var v = 0; v < nv; v++) {
      for (var k = graph.off[v]; k < graph.off[v + 1]; k++) {
        var u = graph.adj[k];
        if (u <= v) continue;
        var a = find(u), b = find(v);
        if (a !== b) parent[a] = b;
      }
    }
    var count = new Int32Array(nv), size = new Int32Array(nv);
    for (i = 0; i < nv; i++) count[find(i)]++;
    for (i = 0; i < nv; i++) size[i] = count[find(i)];
    return size;
  }

  /* 测地球内邻居相对 v 的方向一致性：
   * 锥尖所有邻居在同一侧 → resultant 接近 1 且没有反向邻居；
   * 发丝中段两侧都有邻居 → resultant 被抵消或出现反向。 */
  function coneScore(graph, v, hops, cap) {
    var px = graph.pos, off = graph.off, adj = graph.adj;
    var vx = px[v * 3], vy = px[v * 3 + 1], vz = px[v * 3 + 2];
    var seen = new Uint8Array(graph.nv);
    seen[v] = 1;
    var q = [v], qd = [0], head = 0;
    var sx = 0, sy = 0, sz = 0, n = 0;
    var lim = cap || 1500;
    while (head < q.length && q.length < lim) {
      var u = q[head], du = qd[head];
      head++;
      if (du >= hops) continue;
      for (var k = off[u]; k < off[u + 1]; k++) {
        var w = adj[k];
        if (seen[w]) continue;
        seen[w] = 1;
        var dx = px[w * 3] - vx, dy = px[w * 3 + 1] - vy, dz = px[w * 3 + 2] - vz;
        var el = Math.hypot(dx, dy, dz);
        q.push(w); qd.push(du + 1);
        if (el > 1e-9) { sx += dx / el; sy += dy / el; sz += dz / el; n++; }
      }
    }
    if (n < 3) return { n: n, resultant: 1, back: false };
    var rl = Math.hypot(sx, sy, sz) / n;
    var mx = sx / n, my = sy / n, mz = sz / n;
    var ml = Math.hypot(mx, my, mz);
    var back = false;
    if (ml > 1e-6) {
      mx /= ml; my /= ml; mz /= ml;
      for (var i = 1; i < q.length; i++) {
        var w2 = q[i];
        var dx2 = px[w2 * 3] - vx, dy2 = px[w2 * 3 + 1] - vy, dz2 = px[w2 * 3 + 2] - vz;
        var l2 = Math.hypot(dx2, dy2, dz2);
        if (l2 < 1e-9) continue;
        if ((dx2 * mx + dy2 * my + dz2 * mz) / l2 < -0.2) { back = true; break; }
      }
    }
    return { n: n, resultant: rl, back: back };
  }

  /* 多跳邻域内是否仍是距离场极大值：拦住"中段 1 环小凸起"被当成梢 */
  function ridgeMax(graph, field, v, hops, tol) {
    var d = field.dist[v];
    var seen = new Uint8Array(graph.nv);
    seen[v] = 1;
    var q = [v], qd = [0], head = 0;
    while (head < q.length) {
      var u = q[head], du = qd[head];
      head++;
      if (du >= hops) continue;
      for (var k = graph.off[u]; k < graph.off[u + 1]; k++) {
        var w = graph.adj[k];
        if (seen[w]) continue;
        seen[w] = 1;
        if (field.dist[w] > d + tol) return false;
        q.push(w); qd.push(du + 1);
      }
    }
    return true;
  }

  /* 返回 { seeds, candidates, rejected, rejectedWide, rejectedSeam, fail }；
   * seeds 每项 { v, p, d, len }（v 是网格顶点下标）。 */
  function findTipSeeds(graph, field, vg, cards, opt) {
    var fieldTips = [], cardTips = [];
    var maxD = 0;
    for (var vi = 0; vi < graph.nv; vi++) {
      var dv0 = field.dist[vi];
      if (isFinite(dv0) && dv0 > maxD) maxD = dv0;
    }
    if (!(maxD > 0)) return { seeds: [], candidates: 0, rejected: 0, fail: 'no-field' };
    var minD = Math.max(0.02, maxD * 0.2);
    for (var vi2 = 0; vi2 < graph.nv; vi2++) {
      var dv = field.dist[vi2];
      if (!isFinite(dv) || dv < minD) continue;
      var isMax = true;
      for (var ke = graph.off[vi2]; ke < graph.off[vi2 + 1]; ke++) {
        if (field.dist[graph.adj[ke]] > dv + 1e-9) { isMax = false; break; }
      }
      if (isMax) {
        fieldTips.push({ v: vi2, p: [graph.pos[vi2 * 3], graph.pos[vi2 * 3 + 1], graph.pos[vi2 * 3 + 2]], d: dv, len: dv });
      }
    }
    /* 卡片末点并进来当兜底，保证"每张卡都有对应的梢"；位置落到最近顶点 */
    cards.forEach(function (c) {
      var p = c.line[c.line.length - 1];
      var v = vg.nearest(p[0], p[1], p[2]);
      if (v < 0 || !isFinite(field.dist[v])) return;
      cardTips.push({
        v: v, p: [graph.pos[v * 3], graph.pos[v * 3 + 1], graph.pos[v * 3 + 2]],
        d: field.dist[v], len: c.len || 0
      });
    });
    if (!fieldTips.length && !cardTips.length) return { seeds: [], candidates: 0, rejected: 0, fail: 'no-tips' };
    var candidates = fieldTips.length + cardTips.length;

    /* 多阶段过滤（按锥形发梢的几何前提逐条筛）：
     *   degenerate 退化 → iso 碎片 → short 短茎 → down 无回溯方向
     *   → notmax 非多跳极值（中段 1 环小凸起）→ wide/seam 方向发散 / 卡片接缝
     *   → blunt 双尺度锥形（邻居不在一侧 / 有反向邻居）
     * 每阶段单独计数，状态栏能说清是哪类假梢被拦住。 */
    var compSize = componentSizes(graph);
    var fw = opt.faceWidth || DEFAULTS.faceWidth;
    var MIN_COMP = 12;                                // 碎片顶点数上限
    var minLen = Math.max(0.012, fw * 0.09);          // 太短的"梢"其实是根侧毛刺
    var tolMax = Math.max(0.002, fw * 0.012);         // 距离场极值的并列容差
    var HOP_MAX = 6;                                  // 多跳极值检查半径
    var rejected = 0, rejectedWide = 0, rejectedSeam = 0;
    var rejectedShort = 0, rejectedIso = 0, rejectedNotMax = 0, rejectedBlunt = 0;
    function keep(t, isField) {
      var dv = field.dist[t.v];
      /* 退化梢：没有更近的邻居就回推不出链，也就不是真正的发梢——
         留在这里会造成「识别出梢但链串不到」的假象，直接排除。 */
      if (!(dv > 1e-5)) { rejected++; return false; }
      if (compSize[t.v] < MIN_COMP) { rejectedIso++; rejected++; return false; }
      if (dv < minLen && !((t.len || 0) >= minLen)) { rejectedShort++; rejected++; return false; }
      var down = false;
      for (var e = graph.off[t.v]; e < graph.off[t.v + 1]; e++) {
        if (field.dist[graph.adj[e]] < dv - 1e-6) { down = true; break; }
      }
      if (!down) { rejected++; return false; }
      /* 卡片末点不要求它是距离场全局极值（末点可能在卡片侧缘），只对网格极值做多跳检查 */
      if (isField && !ridgeMax(graph, field, t.v, HOP_MAX, tolMax)) {
        rejectedNotMax++; rejected++; return false;
      }
      var why = tipConeReason(graph, vg, t.v, opt);
      if (why === 'wide') { rejectedWide++; rejected++; return false; }
      if (why === 'seam') { rejectedSeam++; rejected++; return false; }
      /* 锥形：小尺度与中尺度都要求邻居集中在同一侧，且没有反向邻居 */
      var c1 = coneScore(graph, t.v, 3);
      if (c1.n >= 4 && (c1.resultant < 0.5 || c1.back)) { rejectedBlunt++; rejected++; return false; }
      var c2 = coneScore(graph, t.v, 9);
      if (c2.n >= 4 && (c2.resultant < 0.4 || c2.back)) { rejectedBlunt++; rejected++; return false; }
      return true;
    }
    /* 卡片末点是每张卡自己的末端，优先保留，不参与 600 上限 */
    var tips = cardTips.filter(function (t) { return keep(t, false); });
    /* 网格极值可能成百上千（噪声网格 / 弯曲中段），按离根距离取前 600 后逐个做末端校验 */
    fieldTips.sort(function (a, b) { return b.d - a.d; });
    if (fieldTips.length > 600) fieldTips = fieldTips.slice(0, 600);
    fieldTips.forEach(function (t) { if (keep(t, true)) tips.push(t); });
    var stat = {
      candidates: candidates, rejected: rejected,
      rejectedWide: rejectedWide, rejectedSeam: rejectedSeam,
      rejectedShort: rejectedShort, rejectedIso: rejectedIso,
      rejectedNotMax: rejectedNotMax, rejectedBlunt: rejectedBlunt
    };
    if (!tips.length) return Object.assign(stat, { seeds: [], fail: 'no-tips' });
    var radius = opt.tipRadius > 0 ? opt.tipRadius : Math.max(0.008, opt.faceWidth * 0.06);
    var seeds = dedupeTips(tips, radius);
    while (seeds.length > 128) {
      radius *= 1.25;
      seeds = dedupeTips(tips, radius);
    }
    return Object.assign(stat, { seeds: seeds, fail: '' });
  }

  /* 从发梢沿测地衰减方向（距离场下降）回溯到发根，返回贴表面的中线点列。
   * 这是「发梢 → 链」的唯一路径生成器；补梢兜底也复用它。 */
  function traceGeoPath(graph, field, v) {
    var path = [], cur = v, guard = 0;
    while (guard++ < 6000) {
      path.push(cur);
      if (field.dist[cur] < 1e-5) break;
      var k0 = graph.off[cur], k1 = graph.off[cur + 1];
      var next = -1, nd = field.dist[cur];
      for (var k = k0; k < k1; k++) {
        var w = graph.adj[k];
        if (field.dist[w] < nd) { nd = field.dist[w]; next = w; }
      }
      if (next < 0) break;
      cur = next;
    }
    if (path.length < 2) return null;
    var pts = [];
    for (var i = path.length - 1; i >= 0; i--) {
      pts.push([graph.pos[path[i] * 3], graph.pos[path[i] * 3 + 1], graph.pos[path[i] * 3 + 2]]);
    }
    /* 轻平滑去掉顶点级阶梯抖动（两端不动），后续还有表面吸附兜底 */
    for (var pass = 0; pass < 2; pass++) {
      for (var j = 1; j < pts.length - 1; j++) {
        for (var c = 0; c < 3; c++) {
          pts[j][c] = pts[j][c] * 0.6 + (pts[j - 1][c] + pts[j + 1][c]) * 0.2;
        }
      }
    }
    return pts;
  }

  /* 发梢串链体检：每个发梢到最近一条链的距离 ≤ tol 就算被串住。
   * 返回未串住的发梢坐标，供 App 提示 / 补链。 */
  function tipCoverage(chains, tips, tol) {
    var list = chains || [];
    var threaded = 0, missed = [];
    (tips || []).forEach(function (t) {
      var p = (t && t.p) || t;
      if (!p) return;
      var bd = Infinity;
      for (var i = 0; i < list.length; i++) {
        var j = list[i].joints;
        if (!j || j.length < 2) continue;
        var d = nearestOnPolyline(j, p).dist;
        if (d < bd) bd = d;
      }
      if (bd <= (tol || 0.01)) threaded++;
      else missed.push([p[0], p[1], p[2]]);
    });
    return { total: (tips || []).length, threaded: threaded, missed: missed, tol: tol || 0.01 };
  }

  /* 第 3 步入口：只做发梢识别，不建链；返回点坐标给 App 可视化，同时可供骨链复用。 */
  function detectTips(sources, options) {
    var opt = normalizeOptions(options);
    var ex = extractAll(sources);
    var base = { candidates: 0, seeds: 0, cards: ex.cards.length, faceWidth: opt.faceWidth };
    var graph = buildMeshGraph(ex.meshes);
    if (!graph || graph.nv < 32) return { tips: [], stats: Object.assign(base, { fail: 'no-graph' }) };
    var vg = vertexGrid(graph, Math.max(0.02, opt.faceWidth * 0.2));
    var roots = [];
    ex.cards.forEach(function (c) {
      var p = c.rootPt || c.line[0];
      var v = vg.nearest(p[0], p[1], p[2]);
      if (v >= 0) roots.push(v);
    });
    if (!roots.length) return { tips: [], stats: Object.assign(base, { fail: 'no-roots' }) };
    var field = geoField(graph, roots);
    var found = findTipSeeds(graph, field, vg, ex.cards, opt);
    var tips = found.seeds.map(function (s) {
      return { p: s.p.slice(), v: s.v, d: s.d, len: s.len };
    });
    return {
      tips: tips,
      stats: Object.assign(base, {
        fail: found.fail || '', candidates: found.candidates, seeds: tips.length,
        rejected: found.rejected || 0, rejectedWide: found.rejectedWide || 0, rejectedSeam: found.rejectedSeam || 0,
        rejectedShort: found.rejectedShort || 0, rejectedIso: found.rejectedIso || 0,
        rejectedNotMax: found.rejectedNotMax || 0, rejectedBlunt: found.rejectedBlunt || 0
      })
    };
  }

  /* ---------------- 骨链扩散步数分析 / 清理 ----------------
   * 从发梢顶点沿网格边做测地推进，按「关节间距」把距离切成一条条距离带，量每个带
   * 上前沿的空间范围（包围盒对角线）。发丝段的前沿是一个窄环 / 窄条（宽度≈发丝
   * 直径），一旦进入发帽 / 头壳，测地前沿会摊成片状，前沿范围成倍扩大。
   *   扩宽发生在第 k 段 → 发梢到扩宽点之间有 k 段有效的头发约束；
   *   默认剔除「有效段 < minSegs（2）」的链 —— 这种梢其实贴着发壳，没有可绑的头发。 */
  function tipVertexOfChunk(ch, graph, vg, anchor, tips, tipTol) {
    var J = ch.joints || [];
    if (J.length < 2) return -1;
    var nv = graph.nv;
    var a = J[0], b = J[J.length - 1];
    if (tips && tips.length) {
      var bestP = null, bd = Infinity;
      tips.forEach(function (t) {
        var p = (t && t.p) || t;
        if (!p || p.length < 3) return;
        var d = Math.min(dist3(p, a), dist3(p, b));
        if (d < bd) { bd = d; bestP = p; }
      });
      if (bestP && bd <= (tipTol || 0.035)) {
        var vt = vg.nearest(bestP[0], bestP[1], bestP[2]);
        if (vt >= 0) return vt;
      }
    }
    if (ch.tip && ch.tip.length === 3) {
      var ve = vg.nearest(ch.tip[0], ch.tip[1], ch.tip[2]);
      if (ve >= 0) return ve;
    }
    if (typeof ch.tipV === 'number' && ch.tipV >= 0 && ch.tipV < nv) return ch.tipV;
    /* 没有发梢标记：发根靠近头顶锚点，另一端才是发梢 */
    var far = dist3(a, anchor) > dist3(b, anchor) ? a : b;
    return vg.nearest(far[0], far[1], far[2]);
  }

  /* 只分析不删：每条链给出扩散步数（spreadAt，-1 = 没检测到扩宽）与有效段数 segs。 */
  function analyzeChains(sources, chains, options) {
    var opt = normalizeOptions(options || {});
    var band = Math.max(0.005, opt.jointSpacing || DEFAULTS.jointSpacing);
    var minSegs = Math.max(1, Math.round(opt.minSegs == null ? 2 : opt.minSegs));
    var factor = opt.spreadFactor > 1 ? Number(opt.spreadFactor) : 2;
    var MAX_BANDS = 64;
    var out = { band: band, minSegs: minSegs, spreadFactor: factor, chains: [], fail: '', kept: 0, removed: 0, medianSegs: 0 };
    var list = chains || [];
    if (!list.length) { out.fail = 'no-chains'; return out; }
    if (!sources || !sources.length) { out.fail = 'no-mesh'; return out; }
    var ex;
    try { ex = extractAll(sources); } catch (e) { out.fail = 'extract: ' + ((e && e.message) || e); return out; }
    var graph = buildMeshGraph(ex.meshes);
    if (!graph || graph.nv < 32) { out.fail = 'no-graph'; return out; }
    var vg = vertexGrid(graph, Math.max(0.02, opt.faceWidth * 0.2));
    var pos = graph.pos, nv = graph.nv;
    /* 发根锚点：全网格高度的 95 分位（与 extractAll 选根同口径），离它远的一端是发梢 */
    var ys = [];
    var stepY = Math.max(1, Math.floor(nv / 4000));
    for (var iy = 0; iy < nv; iy += stepY) ys.push(pos[iy * 3 + 1]);
    ys.sort(function (x, y) { return x - y; });
    var anchor = [0, ys.length ? ys[Math.floor(ys.length * 0.95)] : 0, 0];
    var tips = (opt.tips && opt.tips.length) ? opt.tips : null;
    var tipTol = Math.max(0.02, opt.faceWidth * 0.25);

    list.forEach(function (ch, ci) {
      var J = ch.joints || [];
      var info = {
        id: ci, joints: J.length, chainSegs: Math.max(0, J.length - 1),
        tipV: -1, tip: null, spreadAt: -1, spreadDist: 0, spreadPoint: null,
        segs: 0, kept: false, reason: ''
      };
      out.chains.push(info);
      if (J.length < 2) { info.reason = '关节不足'; return; }

      var tv = tipVertexOfChunk(ch, graph, vg, anchor, tips, tipTol);
      if (tv < 0) { info.reason = '找不到发梢顶点'; return; }
      info.tipV = tv;
      info.tip = [pos[tv * 3], pos[tv * 3 + 1], pos[tv * 3 + 2]];

      var field = geoField(graph, [tv]);
      var maxD = 0;
      for (var i = 0; i < nv; i++) if (field.dist[i] < Infinity && field.dist[i] > maxD) maxD = field.dist[i];
      if (!(maxD > 0)) { info.reason = '测地场为空'; return; }
      var K = Math.min(MAX_BANDS, Math.floor(maxD / band) + 1);
      var lo = new Float64Array(K * 3), hi = new Float64Array(K * 3);
      var w = new Float64Array(K), cnt = new Int32Array(K);
      for (i = 0; i < K * 3; i++) { lo[i] = Infinity; hi[i] = -Infinity; }
      for (i = 0; i < nv; i++) {
        var d = field.dist[i];
        if (!(d < Infinity)) continue;
        var k = Math.floor(d / band);
        if (k < 0 || k >= K) continue;
        cnt[k]++;
        var b3 = k * 3;
        for (var c = 0; c < 3; c++) {
          var val = pos[i * 3 + c];
          if (val < lo[b3 + c]) lo[b3 + c] = val;
          if (val > hi[b3 + c]) hi[b3 + c] = val;
        }
      }
      for (var k2 = 0; k2 < K; k2++) {
        if (!cnt[k2]) continue;
        var dx = hi[k2 * 3] - lo[k2 * 3];
        var dy = hi[k2 * 3 + 1] - lo[k2 * 3 + 1];
        var dz = hi[k2 * 3 + 2] - lo[k2 * 3 + 2];
        w[k2] = Math.sqrt(dx * dx + dy * dy + dz * dz);
      }
      /* 前沿范围：窄环 / 窄条一直贴着发丝直径；摊成片状时越过 2.2 个段宽并继续成倍扩大 */
      var floorW = band * 2.2;
      var spreadK = -1;
      for (var k3 = 1; k3 < K; k3++) {
        if (!(w[k3] > 0)) continue;
        if (w[k3] >= Math.max(floorW, w[k3 - 1] * factor)) { spreadK = k3; break; }
      }
      info.spreadAt = spreadK;
      var lenSegs = Math.max(1, Math.round((ch.len || 0) / band));
      var diffSegs = spreadK >= 0 ? spreadK : lenSegs;
      info.spreadDist = spreadK >= 0 ? spreadK * band : maxD;
      info.segs = Math.min(diffSegs, info.chainSegs);
      info.wMax = 0;
      for (var k4 = 0; k4 < K; k4++) if (w[k4] > info.wMax) info.wMax = w[k4];
      info.kept = info.segs >= minSegs;
      if (!info.kept) info.reason = spreadK >= 0 ? ('扩散于 ' + spreadK + ' 段') : ('只有 ' + info.segs + ' 段');

      /* 扩宽点：从发梢端沿链量 spreadDist 弧长 */
      var tipAtEnd = dist3(J[J.length - 1], info.tip) <= dist3(J[0], info.tip);
      var from = tipAtEnd ? J.length - 1 : 0;
      var to = tipAtEnd ? 0 : J.length - 1;
      var dirStep = tipAtEnd ? -1 : 1;
      var walked = 0;
      var pt = J[from].slice();
      for (var j = from; j !== to; j += dirStep) {
        var seg = dist3(J[j], J[j + dirStep]);
        if (seg < 1e-9) continue;
        if (walked + seg >= info.spreadDist) {
          var f = (info.spreadDist - walked) / seg;
          pt = [
            J[j][0] + (J[j + dirStep][0] - J[j][0]) * f,
            J[j][1] + (J[j + dirStep][1] - J[j][1]) * f,
            J[j][2] + (J[j + dirStep][2] - J[j][2]) * f
          ];
          break;
        }
        walked += seg;
        pt = J[j + dirStep].slice();
      }
      info.spreadPoint = pt;
    });

    out.chains.forEach(function (r) { if (r.kept) out.kept++; });
    out.removed = out.chains.length - out.kept;
    var segsList = out.chains.filter(function (r) { return r.segs > 0; })
      .map(function (r) { return r.segs; }).sort(function (x, y) { return x - y; });
    out.medianSegs = segsList.length ? segsList[Math.floor(segsList.length / 2)] : 0;
    return out;
  }

  /* 按扩散分析剔除无效链：返回 { chains, stats }，链对象原样保留。 */
  function pruneChains(sources, chains, options) {
    var list = chains || [];
    var a = analyzeChains(sources, list, options);
    if (a.fail) {
      return {
        chains: list.slice(),
        stats: {
          fail: a.fail, band: a.band, minSegs: a.minSegs, spreadFactor: a.spreadFactor,
          before: list.length, after: list.length, removed: 0, spread: 0,
          medianSegs: 0, perChain: [], removedIds: [], removed: []
        }
      };
    }
    var kept = [], gone = [];
    a.chains.forEach(function (r) {
      if (r.kept && list[r.id]) kept.push(list[r.id]);
      else gone.push(r);
    });
    return {
      chains: kept,
      stats: {
        fail: '', band: a.band, minSegs: a.minSegs, spreadFactor: a.spreadFactor,
        before: list.length, after: kept.length, removed: gone.length,
        spread: a.chains.filter(function (r) { return r.spreadAt >= 0; }).length,
        medianSegs: a.medianSegs,
        removedIds: gone.map(function (r) { return r.id; }),
        removedSample: gone.slice(0, 8).map(function (r) {
          return { id: r.id, segs: r.segs, spreadAt: r.spreadAt, reason: r.reason, tip: r.tip };
        }),
        perChain: a.chains.map(function (r) {
          return {
            id: r.id, segs: r.segs, spreadAt: r.spreadAt, chainSegs: r.chainSegs,
            kept: r.kept, spreadPoint: r.spreadPoint
          };
        })
      }
    };
  }

  /* 均匀网格加速的「最近表面点」查询：只扫关节附近的格子，链多了也不会卡。
   * list 既可以是 extractAll 的网格项（pos/idx），也可以是 THREE 网格（geometry）。 */
  function surfaceProbe(list, cell) {
    cell = cell || 0.03;
    var tris = [];
    list.forEach(function (it) {
      var a = (it.pos && it.idx) ? { pos: it.pos, idx: it.idx, tri: it.tri }
        : meshArrays(it.geometry || (it.src && it.src.geometry));
      for (var t = 0; t < a.tri; t++) {
        var i0 = a.idx[t * 3] * 3, i1 = a.idx[t * 3 + 1] * 3, i2 = a.idx[t * 3 + 2] * 3;
        tris.push(a.pos[i0], a.pos[i0 + 1], a.pos[i0 + 2],
          a.pos[i1], a.pos[i1 + 1], a.pos[i1 + 2],
          a.pos[i2], a.pos[i2 + 1], a.pos[i2 + 2]);
      }
    });
    var nTri = tris.length / 9;
    var grid = new Map();
    var key = function (x, y, z) { return x + '|' + y + '|' + z; };
    for (var t2 = 0; t2 < nTri; t2++) {
      var o = t2 * 9;
      var x0 = Math.floor(Math.min(tris[o], tris[o + 3], tris[o + 6]) / cell);
      var x1 = Math.floor(Math.max(tris[o], tris[o + 3], tris[o + 6]) / cell);
      var y0 = Math.floor(Math.min(tris[o + 1], tris[o + 4], tris[o + 7]) / cell);
      var y1 = Math.floor(Math.max(tris[o + 1], tris[o + 4], tris[o + 7]) / cell);
      var z0 = Math.floor(Math.min(tris[o + 2], tris[o + 5], tris[o + 8]) / cell);
      var z1 = Math.floor(Math.max(tris[o + 2], tris[o + 5], tris[o + 8]) / cell);
      for (var x = x0; x <= x1; x++) {
        for (var y = y0; y <= y1; y++) {
          for (var z = z0; z <= z1; z++) {
            var k = key(x, y, z), arr = grid.get(k);
            if (arr) arr.push(t2); else grid.set(k, [t2]);
          }
        }
      }
    }
    function nearest(px, py, pz, maxR) {
      var cx0 = Math.floor(px / cell), cy0 = Math.floor(py / cell), cz0 = Math.floor(pz / cell);
      var ringMax = Math.max(1, Math.ceil((maxR || 0.1) / cell));
      var best = null, bd = maxR || Infinity;
      for (var r = 0; r <= ringMax; r++) {
        for (var x = cx0 - r; x <= cx0 + r; x++) {
          for (var y = cy0 - r; y <= cy0 + r; y++) {
            for (var z = cz0 - r; z <= cz0 + r; z++) {
              if (r > 0 && Math.max(Math.abs(x - cx0), Math.abs(y - cy0), Math.abs(z - cz0)) !== r) continue;
              var arr = grid.get(key(x, y, z));
              if (!arr) continue;
              for (var i = 0; i < arr.length; i++) {
                var o2 = arr[i] * 9;
                var q = pointTriDist(px, py, pz,
                  tris[o2], tris[o2 + 1], tris[o2 + 2],
                  tris[o2 + 3], tris[o2 + 4], tris[o2 + 5],
                  tris[o2 + 6], tris[o2 + 7], tris[o2 + 8]);
                if (q[3] < bd) { bd = q[3]; best = q; }
              }
            }
          }
        }
        /* 环外任何三角形都比 r*cell 远，已经更近就不用再扩 */
        if (best && bd <= r * cell) break;
      }
      return best ? { point: [best[0], best[1], best[2]], dist: best[3] } : null;
    }
    return { nearest: nearest, triangles: nTri };
  }

  /* ---------- 体素闭合：壳类头发模型的内外判定 ----------
   * 头发常常是一张张 0 厚度的壳 / 发片，单看表面无法定义「内 / 外」。把表面按 band
   * 撑成实体体素带后，闭合壳会被刷出真正的内部空腔：关节落在实体带或空腔里就算
   * 在模型内部，远离表面、又不在空腔里才算穿出。 */
  function voxelSolid(list, cell, band) {
    cell = cell || 0.004;
    band = band || cell;
    var tris = [];
    list.forEach(function (it) {
      var a = (it.pos && it.idx) ? { pos: it.pos, idx: it.idx, tri: it.tri }
        : meshArrays(it.geometry || (it.src && it.src.geometry));
      for (var t = 0; t < a.tri; t++) {
        var i0 = a.idx[t * 3] * 3, i1 = a.idx[t * 3 + 1] * 3, i2 = a.idx[t * 3 + 2] * 3;
        tris.push(a.pos[i0], a.pos[i0 + 1], a.pos[i0 + 2],
          a.pos[i1], a.pos[i1 + 1], a.pos[i1 + 2],
          a.pos[i2], a.pos[i2 + 1], a.pos[i2 + 2]);
      }
    });
    if (!tris.length) return null;
    var minX = Infinity, minY = Infinity, minZ = Infinity;
    var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (var i = 0; i < tris.length; i += 3) {
      if (tris[i] < minX) minX = tris[i];
      if (tris[i] > maxX) maxX = tris[i];
      if (tris[i + 1] < minY) minY = tris[i + 1];
      if (tris[i + 1] > maxY) maxY = tris[i + 1];
      if (tris[i + 2] < minZ) minZ = tris[i + 2];
      if (tris[i + 2] > maxZ) maxZ = tris[i + 2];
    }
    var PAD = 2;
    var ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    /* 体素预算：模型跨度大时自适应放大 cell，避免一次分配几十 MB。
       放大上限 12 mm，仍小于穿出判定阈值（约 14 mm），不影响结论。 */
    var BUDGET = 4e6, LIMIT = 0.012;
    var nx, ny, nz;
    for (;;) {
      nx = Math.ceil(ex / cell) + PAD * 2 + 1;
      ny = Math.ceil(ey / cell) + PAD * 2 + 1;
      nz = Math.ceil(ez / cell) + PAD * 2 + 1;
      if (nx * ny * nz <= BUDGET || cell >= LIMIT) break;
      cell = Math.min(LIMIT, cell * 1.12);
    }
    band = Math.max(band, cell);
    var ox = minX - PAD * cell, oy = minY - PAD * cell, oz = minZ - PAD * cell;
    var occ = new Uint8Array(nx * ny * nz);
    var nTri = tris.length / 9;
    for (var t2 = 0; t2 < nTri; t2++) {
      var o = t2 * 9;
      var ax = Math.min(tris[o], tris[o + 3], tris[o + 6]) - band;
      var bx = Math.max(tris[o], tris[o + 3], tris[o + 6]) + band;
      var ay = Math.min(tris[o + 1], tris[o + 4], tris[o + 7]) - band;
      var by = Math.max(tris[o + 1], tris[o + 4], tris[o + 7]) + band;
      var az = Math.min(tris[o + 2], tris[o + 5], tris[o + 8]) - band;
      var bz = Math.max(tris[o + 2], tris[o + 5], tris[o + 8]) + band;
      var x0 = Math.max(0, Math.floor((ax - ox) / cell));
      var x1 = Math.min(nx - 1, Math.floor((bx - ox) / cell));
      var y0 = Math.max(0, Math.floor((ay - oy) / cell));
      var y1 = Math.min(ny - 1, Math.floor((by - oy) / cell));
      var z0 = Math.max(0, Math.floor((az - oz) / cell));
      var z1 = Math.min(nz - 1, Math.floor((bz - oz) / cell));
      for (var x = x0; x <= x1; x++) {
        var px = ox + (x + 0.5) * cell;
        for (var y = y0; y <= y1; y++) {
          var py = oy + (y + 0.5) * cell;
          for (var z = z0; z <= z1; z++) {
            var k = (z * ny + y) * nx + x;
            if (occ[k]) continue;
            var pz = oz + (z + 0.5) * cell;
            var q = pointTriDist(px, py, pz,
              tris[o], tris[o + 1], tris[o + 2],
              tris[o + 3], tris[o + 4], tris[o + 5],
              tris[o + 6], tris[o + 7], tris[o + 8]);
            if (q[3] <= band) occ[k] = 1;
          }
        }
      }
    }
    /* 从网格边界往里灌「外部空气」；灌不到的空格就是被闭合壳包住的内部 */
    var ext = new Uint8Array(nx * ny * nz);
    var queue = new Int32Array(nx * ny * nz);
    var qn = 0;
    function seed(x, y, z) {
      var k = (z * ny + y) * nx + x;
      if (!occ[k] && !ext[k]) { ext[k] = 1; queue[qn++] = k; }
    }
    for (var yy = 0; yy < ny; yy++) {
      for (var zz = 0; zz < nz; zz++) { seed(0, yy, zz); seed(nx - 1, yy, zz); }
    }
    for (var xx = 0; xx < nx; xx++) {
      for (var zz2 = 0; zz2 < nz; zz2++) { seed(xx, 0, zz2); seed(xx, ny - 1, zz2); }
    }
    for (var xx2 = 0; xx2 < nx; xx2++) {
      for (var yy2 = 0; yy2 < ny; yy2++) { seed(xx2, yy2, 0); seed(xx2, yy2, nz - 1); }
    }
    for (var qi = 0; qi < qn; qi++) {
      var kk = queue[qi];
      var cx = kk % nx, cy = ((kk / nx) | 0) % ny, cz = (kk / (nx * ny)) | 0;
      if (cx > 0) seed(cx - 1, cy, cz);
      if (cx < nx - 1) seed(cx + 1, cy, cz);
      if (cy > 0) seed(cx, cy - 1, cz);
      if (cy < ny - 1) seed(cx, cy + 1, cz);
      if (cz > 0) seed(cx, cy, cz - 1);
      if (cz < nz - 1) seed(cx, cy, cz + 1);
    }
    return {
      cell: cell, ox: ox, oy: oy, oz: oz, nx: nx, ny: ny, nz: nz,
      extent: [ex, ey, ez], occ: occ, ext: ext, voxels: nx * ny * nz
    };
  }

  /* 1 = 实体带 / 闭合空腔内部；0 = 外部空气；-1 = 超出体素范围 */
  function solidState(solid, px, py, pz) {
    var x = Math.floor((px - solid.ox) / solid.cell);
    var y = Math.floor((py - solid.oy) / solid.cell);
    var z = Math.floor((pz - solid.oz) / solid.cell);
    if (x < 0 || y < 0 || z < 0 || x >= solid.nx || y >= solid.ny || z >= solid.nz) return -1;
    var k = (z * solid.ny + y) * solid.nx + x;
    if (solid.occ[k]) return 1;
    return solid.ext[k] ? 0 : 1;
  }

  /* 离给定点最近的「实体体素」中心：把跑到发管外面的关节推回去用。 */
  function nearestInsideVoxel(solid, px, py, pz, maxShell) {
    if (!solid) return null;
    var cx = Math.floor((px - solid.ox) / solid.cell);
    var cy = Math.floor((py - solid.oy) / solid.cell);
    var cz = Math.floor((pz - solid.oz) / solid.cell);
    var R = maxShell || 8;
    for (var r = 1; r <= R; r++) {
      var best = null, bd = Infinity;
      for (var dz = -r; dz <= r; dz++) {
        for (var dy = -r; dy <= r; dy++) {
          for (var dx = -r; dx <= r; dx++) {
            /* 只看当前这一层壳，越近越好 */
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
            var x = cx + dx, y = cy + dy, z = cz + dz;
            if (x < 0 || y < 0 || z < 0 || x >= solid.nx || y >= solid.ny || z >= solid.nz) continue;
            if (!solid.occ[(z * solid.ny + y) * solid.nx + x]) continue;
            var wx = solid.ox + (x + 0.5) * solid.cell;
            var wy = solid.oy + (y + 0.5) * solid.cell;
            var wz = solid.oz + (z + 0.5) * solid.cell;
            var d = (wx - px) * (wx - px) + (wy - py) * (wy - py) + (wz - pz) * (wz - pz);
            if (d < bd) { bd = d; best = [wx, wy, wz]; }
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /* 链是否穿出模型：闭合壳用体素内外判定，发片壳再用「离表面多远」兜底。
   * 返回穿出关节坐标，App 画成红点；阈值默认约 1.4 cm（脸宽 ×0.1）。 */
  function checkChainsOutside(list, chains, opt) {
    opt = normalizeOptions(opt);
    var cell = Math.max(0.0025, opt.voxelCell || 0.004);
    var tol = Math.max(0.012, opt.faceWidth * 0.1);
    var solid = voxelSolid(list, cell, cell);
    var probe = surfaceProbe(list, Math.max(0.01, opt.faceWidth * 0.2));
    var points = [], chainsOut = 0, jointsOut = 0, maxOut = 0;
    chains.forEach(function (ch) {
      var J = ch.joints || [];
      var hit = 0;
      for (var j = 0; j < J.length; j++) {
        var st = solid ? solidState(solid, J[j][0], J[j][1], J[j][2]) : 0;
        if (st === 1) continue;
        var q = probe.nearest(J[j][0], J[j][1], J[j][2], tol * 1.2);
        if (q && q.dist <= tol) continue;
        if ((q ? q.dist : Infinity) > maxOut) maxOut = q ? q.dist : 0;
        points.push(J[j].slice());
        jointsOut++;
        hit++;
      }
      if (hit) chainsOut++;
    });
    return {
      points: points,
      stats: {
        chainsOut: chainsOut, jointsOut: jointsOut, maxOut: maxOut,
        tol: tol, cell: solid ? solid.cell : cell,
        dims: solid ? [solid.nx, solid.ny, solid.nz] : null,
        extent: solid ? solid.extent : null,
        voxels: solid ? solid.voxels : 0
      }
    };
  }

  /* 链留在发管内部：体素实体带内的关节原样保留（沿测地路径），
   * 跑到发管外面的关节推回最近的实体体素；实在推不回去再退化为吸表面 / 截断。 */
  function snapChainsToSurface(list, chains, opt) {
    var probe = surfaceProbe(list, Math.max(0.01, opt.faceWidth * 0.2));
    var SNAP = Math.max(0.004, opt.surfaceSnap || 0.02);
    var CUT = SNAP * 2.5;
    var solid = voxelSolid(list, Math.max(0.003, opt.faceWidth * 0.03), Math.max(0.003, opt.faceWidth * 0.03));
    var trimmed = 0, dropped = 0, pushed = 0, air = [];
    var out = [];
    chains.forEach(function (ch) {
      var J = ch.joints || [];
      var isTipChain = !!(ch.tip || ch.geo);
      var keep = [], maxAir = 0;
      for (var j = 0; j < J.length; j++) {
        var px = J[j][0], py = J[j][1], pz = J[j][2];
        var st = solid ? solidState(solid, px, py, pz) : 1;
        if (st === 1) { keep.push(J[j]); continue; }
        /* 出管：先推回最近实体体素（保证不穿模、也不脱离发管） */
        var inside = nearestInsideVoxel(solid, px, py, pz, 8);
        if (inside) {
          var dd = Math.hypot(inside[0] - px, inside[1] - py, inside[2] - pz);
          if (dd > maxAir) maxAir = dd;
          keep.push(inside);
          pushed++;
          continue;
        }
        /* 兜底：附近根本没有实体（空腔），退化为吸到最近表面；再不行保留原点，
           不再 break —— 截断会把发梢一起丢掉，造成「链数 < 发梢数」。 */
        var q = probe.nearest(px, py, pz, CUT);
        if (!q) { keep.push(J[j]); continue; }
        if (q.dist > maxAir) maxAir = q.dist;
        keep.push(q.dist > SNAP ? q.point : J[j]);
        if (q.dist > SNAP) trimmed++;
      }
      if (keep.length < 2) {
        /* 发梢链绝不丢弃：至少保留原链两端，保证一梢一链 */
        if (isTipChain && J.length >= 2) {
          keep = [J[0].slice(), J[J.length - 1].slice()];
        } else {
          dropped++;
          return;
        }
      }
      /* 段级检查：两个关节都在管内，直段中点仍可能切出凹壳（细发片尤其明显），
         中点在管外就补一个推回管内的关节，保证整条链不穿模。 */
      if (solid) {
        var dense = [];
        for (var k2 = 0; k2 < keep.length; k2++) {
          dense.push(keep[k2]);
          if (k2 === keep.length - 1) break;
          var a2 = keep[k2], b2 = keep[k2 + 1];
          var mx = (a2[0] + b2[0]) / 2, my = (a2[1] + b2[1]) / 2, mz = (a2[2] + b2[2]) / 2;
          if (solidState(solid, mx, my, mz) !== 1) {
            var mi = nearestInsideVoxel(solid, mx, my, mz, 8);
            if (mi) { dense.push(mi); pushed++; }
          }
        }
        keep = dense;
      }
      var len = 0;
      for (var i = 1; i < keep.length; i++) len += dist3(keep[i - 1], keep[i]);
      out.push({
        id: out.length, line: resample(keep, 16), joints: keep, len: len,
        stiffness: ch.stiffness, drag: ch.drag, grav: ch.grav,
        cardCount: 0, air: maxAir,
        /* 发梢信息要跟着链一起带过吸附，否则末梢兜底会认不出这条链串的是哪个梢 */
        tip: ch.tip, tipV: ch.tipV, geo: ch.geo
      });
      air.push(maxAir);
    });
    return { chains: out, stats: { trimmed: trimmed, dropped: dropped, pushed: pushed, air: air } };
  }

  function normalizeOptions(options) {
    var opt = {};
    Object.keys(DEFAULTS).forEach(function (k) { opt[k] = DEFAULTS[k]; });
    if (options) Object.keys(options).forEach(function (k) { if (options[k] != null) opt[k] = options[k]; });
    return opt;
  }

  /* 网格 → 卡片（截面环 + 根朝向 + Bishop 宽厚），几何链和扩散链共用。 */
  function extractAll(sources) {
    var t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());

    var meshes = [], cards = [], smallComps = [], componentCount = 0;
    sources.forEach(function (src, mi) {
      var a = meshArrays(src.geometry);
      var comps = componentsOf(a.pos, a.nv, a.idx);
      componentCount += comps.size;
      comps.forEach(function (c) {
        if (c.verts.length < 12 || c.faces.length < 8) {
          smallComps.push({ mesh: mi, verts: c.verts });
          return;
        }
        /* 截面环要求顶点按局部索引访问，先抽一份局部坐标 */
        var plocal = new Array(c.verts.length);
        for (var vi = 0; vi < c.verts.length; vi++) {
          var g = c.verts[vi];
          plocal[vi] = [a.pos[g * 3], a.pos[g * 3 + 1], a.pos[g * 3 + 2]];
        }
        var ext = extractCard(plocal, c.verts, c.faces);
        if (!ext.fail) {
          cards.push({ mesh: mi, verts: c.verts, ctrl: ext.ctrl, rings: ext.rings, shape: ext.shape, status: 'ok' });
          return;
        }
        var line = geodesicCenterline(a.pos, c.verts, c.faces);
        if (!line) { smallComps.push({ mesh: mi, verts: c.verts }); return; }
        var sheet = sheetCard(plocal, line.line);
        if (sheet) {
          cards.push({
            mesh: mi, verts: c.verts, ctrl: sheet.ctrl, rings: sheet.rings, shape: 'sheet',
            status: ext.fail, preWidths: sheet.widths, preDirs: sheet.dirs
          });
          return;
        }
        cards.push({ mesh: mi, verts: c.verts, ctrl: line.line, rings: null, shape: '?', status: ext.fail });
      });
      meshes.push({ src: src, pos: a.pos, nv: a.nv, idx: a.idx, tri: a.tri });
    });

    if (!cards.length) throw new Error('没有识别到可绑定的发束（连通块都太小）');

    /* ---------- 根朝向 + 卡片框架 ----------
     * HairDeck 的规则：根 = 距 (0, 95 分位最高点, 0) 更近的一端。 */
    var NPT = 16;
    var maxYs = cards.map(function (c) {
      var m = -Infinity;
      for (var i = 0; i < c.ctrl.length; i++) m = Math.max(m, c.ctrl[i][1]);
      return m;
    }).sort(function (a, b) { return a - b; });
    var p95 = maxYs[Math.min(maxYs.length - 1, Math.floor(maxYs.length * 0.95))];
    var anchor = [0, p95, 0];

    cards.forEach(function (c) {
      if (dist3(c.ctrl[0], anchor) > dist3(c.ctrl[c.ctrl.length - 1], anchor)) {
        c.ctrl.reverse();
        if (c.rings) c.rings.reverse();
        if (c.preWidths) c.preWidths.reverse();
        if (c.preDirs) c.preDirs.reverse();
      }
      c.line = resample(c.ctrl, NPT);
      c.rootPt = c.line[0];
      c.len = 0;
      for (var i = 1; i < c.line.length; i++) c.len += dist3(c.line[i - 1], c.line[i]);
      c.rootDir = [1, 0, 0];
      c.width0 = 0;
      c.widths = [];
      /* 开放发片的宽厚已在截面分箱里算好，直接沿用 */
      if (c.preWidths && c.preWidths.length === c.ctrl.length) {
        c.widths = c.preWidths;
        c.rootDir = (c.preDirs && c.preDirs[0]) || [1, 0, 0];
        c.width0 = c.widths[0][0];
        return;
      }
      if (!c.rings || c.rings.length !== c.ctrl.length) return;
      var T = tangents(c.ctrl);
      var k0 = -1;
      for (i = 0; i < c.rings.length; i++) if (c.rings[i].length >= 3) { k0 = i; break; }
      var n0 = k0 >= 0 && trueDirWt(c.rings[k0]) ? trueDirWt(c.rings[k0]).dir
        : perp3(cross3(T[0], [0, 1, 0]), T[0]);
      var N = bishop(n0, T);
      c.widths = c.ctrl.map(function (p, i2) {
        return ringExtent(c.rings[i2], p, N[i2], cross3(N[i2], T[i2]));
      });
      c.rootDir = N[0];
      c.width0 = c.widths[0][0];
    });

    return { meshes: meshes, cards: cards, smallComps: smallComps, componentCount: componentCount, t0: t0 };
  }

  /* 发根约束：把每条链的根关节吸到头皮表面最近点，再往头壳内压一小段，
   * 让链根真正「注入头壳」并接在发根上（头骨由 rigFrom 里的 Head_Hair 统一带动）。
   * 主体只做整体平移（不拉伸、不改长度），位移上限由 scalp.radius 控制；
   * 头皮点云由 App 从头模上半部采样得到，坐标与骨架同一世界系。 */
  function constrainRoots(chains, scalp) {
    if (!scalp || !scalp.points || !scalp.points.length) return 0;
    var radius = scalp.radius > 0 ? scalp.radius : 0.025;
    var pts = scalp.points;
    /* 头皮点云质心 ≈ 头内一点，用它当「往头里推」的方向 */
    var ctr = [0, 0, 0];
    for (var ci = 0; ci < pts.length; ci++) {
      ctr[0] += pts[ci][0]; ctr[1] += pts[ci][1]; ctr[2] += pts[ci][2];
    }
    ctr[0] /= pts.length; ctr[1] /= pts.length; ctr[2] /= pts.length;
    var inject = Math.min(0.02, radius * 0.5);
    var moved = 0;
    chains.forEach(function (ch) {
      var j = ch.joints;
      if (!j || !j.length) return;
      var r = j[0], best = -1, bd = Infinity;
      for (var i = 0; i < pts.length; i++) {
        var q = pts[i];
        var dx0 = q[0] - r[0], dy0 = q[1] - r[1], dz0 = q[2] - r[2];
        var d = dx0 * dx0 + dy0 * dy0 + dz0 * dz0;
        if (d < bd) { bd = d; best = i; }
      }
      if (best < 0) return;
      bd = Math.sqrt(bd);
      if (bd > radius || bd < 1e-6) return;
      var qq = pts[best];
      var dx = qq[0] - r[0], dy = qq[1] - r[1], dz = qq[2] - r[2];
      j.forEach(function (p) { p[0] += dx; p[1] += dy; p[2] += dz; });
      if (ch.line) ch.line.forEach(function (p) { p[0] += dx; p[1] += dy; p[2] += dz; });
      if (ch.rootPt) { ch.rootPt[0] += dx; ch.rootPt[1] += dy; ch.rootPt[2] += dz; }
      /* 根关节再往头内压 inject：骨头长进头壳，不是浮在头皮上 */
      var ivx = ctr[0] - qq[0], ivy = ctr[1] - qq[1], ivz = ctr[2] - qq[2];
      var il = Math.sqrt(ivx * ivx + ivy * ivy + ivz * ivz);
      if (il > 1e-6 && inject > 1e-6) {
        ivx /= il; ivy /= il; ivz /= il;
        j[0][0] += ivx * inject; j[0][1] += ivy * inject; j[0][2] += ivz * inject;
        if (ch.line && ch.line.length) {
          ch.line[0][0] += ivx * inject; ch.line[0][1] += ivy * inject; ch.line[0][2] += ivz * inject;
        }
        ch.rootIn = inject;
      }
      moved++;
    });
    return moved;
  }

  /* 卡片 + 链 → 带骨骼的根节点。externalChains 为空时用 k-means 几何拟合。 */
  function rigFrom(ex, opt, externalChains) {
    var srcMeshes = ex.meshes;
    var meshes = srcMeshes, cards = ex.cards, smallComps = ex.smallComps;
    var componentCount = ex.componentCount, t0 = ex.t0;
    var useExternal = !!(externalChains && externalChains.length);

    /* ---------- 骨链 ---------- */
    var chains = [];
    var assign = new Int32Array(cards.length).fill(-1);
    var lineLen = cards.map(function (c) {
      var tot = 0;
      for (var i = 1; i < c.line.length; i++) tot += dist3(c.line[i - 1], c.line[i]);
      return tot;
    });
    /* B：簇的代表线取簇内最长的那张卡（均值线会被短卡通缩，走不到发梢） */
    function lineOf(group) {
      var pick = group[0];
      for (var gi = 1; gi < group.length; gi++) if (lineLen[group[gi]] > lineLen[pick]) pick = group[gi];
      return cards[pick].line;
    }
    function makeChain(line, id) {
      var len = 0;
      for (var i = 1; i < line.length; i++) len += dist3(line[i - 1], line[i]);
      /* 关节数按发长自适应，上限 32：长鬓角 / 飞发也能分多段摆 */
      var joints = Math.max(2, Math.min(32, Math.round(len / Math.max(opt.jointSpacing, 0.005)) + 1));
      return {
        id: id, line: line, joints: resample(line, joints), len: len,
        stiffness: 1.1, drag: 0.45, grav: [0, -0.55, 0], cardCount: 0
      };
    }
    /* ---------- 几何链：簇均值（旧） ---------- */
    function meanChains() {
    var out = [];
    var NPT = cards[0].line.length;
    var K = opt.chainCount > 0 ? Math.round(opt.chainCount) : Math.max(8, Math.min(48, Math.round(cards.length / 5)));
    K = Math.max(2, Math.min(64, Math.min(K, cards.length)));
    var feat = function (c) { return c.line.reduce(function (a, p) { return a.concat(p); }, []); };
    var cent = [feat(cards[0]).slice()];
    while (cent.length < K) {
      var best = null, bd = -1;
      for (var ci = 0; ci < cards.length; ci++) {
        var f = feat(cards[ci]), md = Infinity;
        for (var ce = 0; ce < cent.length; ce++) {
          var s = 0;
          for (var d = 0; d < f.length; d++) { var df = f[d] - cent[ce][d]; s += df * df; }
          if (s < md) md = s;
        }
        if (md > bd) { bd = md; best = f; }
      }
      if (!best) break;
      cent.push(best.slice());
    }

    for (var iter = 0; iter < 25; iter++) {
      for (var i = 0; i < cards.length; i++) {
        var fi = feat(cards[i]), bi = 0, bdist = Infinity;
        for (var k = 0; k < cent.length; k++) {
          var sk = 0;
          for (var d2 = 0; d2 < fi.length; d2++) { var dd = fi[d2] - cent[k][d2]; sk += dd * dd; }
          if (sk < bdist) { bdist = sk; bi = k; }
        }
        assign[i] = bi;
      }
      var F = NPT * 3;
      var sum = [];
      for (k = 0; k < cent.length; k++) sum.push({ n: 0, v: new Array(F).fill(0) });
      for (i = 0; i < cards.length; i++) {
        var acc = sum[assign[i]], fc = feat(cards[i]);
        acc.n++;
        for (d2 = 0; d2 < F; d2++) acc.v[d2] += fc[d2];
      }
      for (k = 0; k < cent.length; k++) {
        if (!sum[k].n) continue;
        for (d2 = 0; d2 < F; d2++) cent[k][d2] = sum[k].v[d2] / sum[k].n;
      }
    }

    var groups = [];
    for (k = 0; k < cent.length; k++) groups.push([]);
    for (var i2 = 0; i2 < cards.length; i2++) groups[assign[i2]].push(i2);
    groups.forEach(function (g) {
      if (g.length) out.push(makeChain(lineOf(g), out.length));
    });
    return out;
    }

    /* ---------- 几何链：测地反推（发根当源 → 从发梢沿测地梯度回溯） ---------- */
    var geoSeedCount = 0, geoTipCount = 0, geoRejectCount = 0, geoFail = '';
    var geoTips = [];

    function geodesicChains() {
      if (!cards.length) { geoFail = 'no-cards'; return null; }
      var graph = buildMeshGraph(meshes);
      if (!graph || graph.nv < 32) { geoFail = 'no-graph'; return null; }
      var vg = vertexGrid(graph, Math.max(0.02, opt.faceWidth * 0.2));
      var roots = [];
      cards.forEach(function (c) {
        var p = c.rootPt || c.line[0];
        var v = vg.nearest(p[0], p[1], p[2]);
        if (v >= 0) roots.push(v);
      });
      if (!roots.length) { geoFail = 'no-roots'; return null; }
      var field = geoField(graph, roots);
      /* 第 3 步的发梢识别结果优先复用，保证「可视化出来的点就是链用的种子」；
         没传（或下标过期）时重新识别一次。 */
      var seeds = null;
      if (opt.tipSeeds && opt.tipSeeds.length) {
        var passed = [];
        opt.tipSeeds.forEach(function (s) {
          if (!s) return;
          /* 顶点下标过期时按坐标重新落到图上，不因为「下标对不上」丢掉发梢 */
          var v = s.v;
          if (typeof v !== 'number' || v < 0 || v >= graph.nv) {
            v = (s.p && s.p.length === 3) ? vg.nearest(s.p[0], s.p[1], s.p[2]) : -1;
          }
          if (v < 0) return;
          passed.push({ v: v, p: s.p, d: s.d || 0, len: s.len || 0 });
        });
        if (passed.length) { seeds = passed; geoTipCount = passed.length; }
      }
      if (!seeds) {
        var found = findTipSeeds(graph, field, vg, cards, opt);
        if (found.fail) { geoFail = found.fail; return null; }
        seeds = found.seeds;
        geoTipCount = found.candidates;
        geoRejectCount = found.rejected || 0;
      }
      geoSeedCount = seeds.length;
      geoTips = seeds.map(function (s) { return { v: s.v, p: s.p.slice() }; });
      /* 最近发根位置：发梢回溯失败时用它补一条两点链 */
      var rootPts = [];
      roots.forEach(function (rv) {
        rootPts.push([graph.pos[rv * 3], graph.pos[rv * 3 + 1], graph.pos[rv * 3 + 2]]);
      });
      var out = [];
      seeds.forEach(function (s) {
        var pts = traceGeoPath(graph, field, s.v);
        if (!pts) {
          /* 退化梢 / 与发根不连通：不再静默丢弃（那会让链数 < 发梢数），
             用「最近发根 → 发梢」两点链兜底，保证一梢一链；后续吸附会把关节推回发管内。 */
          var tp = (s.p && s.p.length === 3) ? s.p.slice()
            : [graph.pos[s.v * 3], graph.pos[s.v * 3 + 1], graph.pos[s.v * 3 + 2]];
          var rp = null, rd = Infinity;
          for (var ri = 0; ri < rootPts.length; ri++) {
            var dr = dist3(rootPts[ri], tp);
            if (dr < rd) { rd = dr; rp = rootPts[ri]; }
          }
          pts = rp ? [rp.slice(), tp] : [tp.slice(), tp.slice()];
        }
        /* 从发梢反推的链天然以发梢为终点：哪怕只剩两点也要留下，保证发梢在链上 */
        var ch = makeChain(pts, out.length);
        ch.tip = pts[pts.length - 1].slice();
        ch.tipV = s.v;
        ch.geo = true;
        out.push(ch);
      });
      return out.length ? out : (geoFail = 'no-chains', null);
    }

    var geoUsed = false, geoFallback = false;
    if (externalChains && externalChains.length) {
      chains = normalizeChains(externalChains, opt);
    } else {
      var made = null;
      if (opt.geoChain !== 'mean') {
        try { made = geodesicChains(); } catch (eGeo) { made = null; geoFail = 'throw: ' + ((eGeo && (eGeo.message || eGeo)) || 'unknown'); }
      }
      if (made && made.length) {
        geoUsed = true;
      } else {
        geoFallback = opt.geoChain !== 'mean';
        made = meanChains();
      }
      chains = made || [];
    }

    /* 发根约束：链根吸附头皮（有头模时） */
    var scalpSnap = constrainRoots(chains, opt.scalp);

    /* ---------- 覆盖率（A）：超阈值的卡片补链，保证每根发丝都有骨 ---------- */
    var ASSIGN = opt.assignFactor * opt.faceWidth;
    var tails = cards.map(function (c) {
      var L = resample(c.line, 16);
      return L.slice(Math.floor(L.length * 0.4));
    });
    function chainDist(cardIdx, chainIdx) {
      var lo = tails[cardIdx], tj = chains[chainIdx].joints, total = 0;
      for (var q = 0; q < lo.length; q++) total += nearestOnPolyline(tj, lo[q]).dist;
      return total / lo.length;
    }
    function nearestOf(cardIdx) {
      var best = -1, bd = Infinity;
      for (var ci = 0; ci < chains.length; ci++) {
        var md = chainDist(cardIdx, ci);
        if (md < bd) { bd = md; best = ci; }
      }
      return { id: best, dist: bd };
    }
    var far = [];
    for (var i0 = 0; i0 < cards.length; i0++) {
      if (nearestOf(i0).dist > ASSIGN) far.push(i0);
    }
    var rescued = new Uint8Array(cards.length);
    /* 有发梢时严格一梢一链：不再按卡片补链，否则链数会多出补链、破坏 1:1。
       发梢链够不到的卡片仍会绑到最近的发梢链上（下面 bindDists 照常赋值）。 */
    if (far.length && !geoTips.length && !(opt.tipSeeds && opt.tipSeeds.length)) {
      /* 按发根位置把超阈值的卡片分组，每组补一条链（组内最长卡作代表线） */
      var farGroups = [];
      far.forEach(function (ci5) {
        var bestG = -1, bd = ASSIGN, root = cards[ci5].rootPt;
        for (var gi = 0; gi < farGroups.length; gi++) {
          var d = dist3(root, cards[farGroups[gi][0]].rootPt);
          if (d < bd) { bd = d; bestG = gi; }
        }
        if (bestG < 0) farGroups.push([ci5]); else farGroups[bestG].push(ci5);
      });
      farGroups.forEach(function (g) {
        if (chains.length < 96) chains.push(makeChain(lineOf(g), chains.length));
        g.forEach(function (ci6) { rescued[ci6] = 1; });
      });
    }

    /* 1：把悬空关节拉回网格表面，走进空腔的段直接截断（发壳类资产的最常见问题） */
    var snapped = snapChainsToSurface(ex.meshes, chains, opt);
    chains = snapped.chains;
    var chainFix = snapped.stats;
    if (!chains.length) throw new Error('骨链全部悬空在空腔里（网格表面投影后为空）');

    /* ---------- 发束绑链 ---------- */
    var bindDists = [];
    cards.forEach(function (c, i) {
      var near = nearestOf(i);
      assign[i] = near.id;
      if (near.id >= 0) { chains[near.id].cardCount++; bindDists.push(near.dist); }
    });

    /* 丢掉没挂到发束的链，并重排索引 */
    var remap = new Int32Array(chains.length).fill(-1);
    var used = [];
    chains.forEach(function (c, i) {
      /* 测地链即使没分到卡片也要留：它串着一个真实发梢，是骨链的端点。
         只丢掉既没挂发束、也不是测地链的冗余链。 */
      if (c.cardCount > 0 || c.geo || c.tip) { remap[i] = used.length; c.id = used.length; used.push(c); }
    });
    chains = used;
    for (var ai = 0; ai < assign.length; ai++) assign[ai] = assign[ai] >= 0 ? remap[assign[ai]] : -1;
    if (!chains.length) throw new Error('骨链没有覆盖任何发束，请调大绑定阈值');

    /* 从发梢反推的链天然把发梢放在终点；这里只做体检，不再补链。 */
    var TIP_TOL = Math.max(0.008, opt.faceWidth * 0.05);
    var tipCov = geoTips.length ? tipCoverage(chains, geoTips, TIP_TOL) : null;

    /* ---------- 骨骼布局 ---------- */
    var pivot = [0, 0, 0];
    cards.forEach(function (c) { pivot[0] += c.rootPt[0]; pivot[1] += c.rootPt[1]; pivot[2] += c.rootPt[2]; });
    pivot = [pivot[0] / cards.length, pivot[1] / cards.length, pivot[2] / cards.length];

    var boneWorld = [pivot.slice()];
    var chainFirstBone = [];
    chains.forEach(function (ch) {
      chainFirstBone.push(boneWorld.length);
      for (var s = 1; s < ch.joints.length; s++) boneWorld.push(ch.joints[s - 1].slice());
    });

    /* ---------- 蒙皮权重 ---------- */
    /* 单个顶点对骨链的权重（头骨 + 相邻两段，按离根弧长 ramp） */
    function weightList(q, chainIdx) {
      var ch = chains[chainIdx];
      var hit = nearestOnPolyline(ch.joints, q);
      var ratio = Math.max(0, Math.min(1, hit.s / Math.max(opt.rampFactor * opt.faceWidth, 1e-6)));
      var nseg = ch.joints.length - 1;
      var seg2 = hit.seg, alpha = 1;
      if (hit.u < 0.5 && hit.seg > 0) { seg2 = hit.seg - 1; alpha = 0.5 + hit.u; }
      else if (hit.u > 0.5 && hit.seg < nseg - 1) { seg2 = hit.seg + 1; alpha = 1.5 - hit.u; }
      var base = chainFirstBone[chainIdx];
      var j0 = base + hit.seg, j1 = base + seg2;
      var list = [];
      if (1 - ratio > 1e-4) list.push([0, 1 - ratio]);
      if (ratio * alpha > 1e-4) list.push([j0, ratio * alpha]);
      if (ratio * (1 - alpha) > 1e-4 && j1 !== j0) list.push([j1, ratio * (1 - alpha)]);
      if (!list.length) list.push([0, 1]);
      list.sort(function (a, b) { return b[1] - a[1]; });
      var use = list.slice(0, opt.maxInfluences);
      var totalW = 0;
      for (var s = 0; s < use.length; s++) totalW += use[s][1];
      return use.map(function (u) { return [u[0], u[1] / Math.max(totalW, 1e-9)]; });
    }

    /* 点到一个折线的最短距离（只算距离、不建对象，逐顶点跑得快） */
    function polyDist(P, q) {
      var best = Infinity;
      for (var i = 0; i < P.length - 1; i++) {
        var a = P[i], b = P[i + 1];
        var abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
        var l2 = abx * abx + aby * aby + abz * abz;
        var u = l2 > 1e-12 ? ((q[0] - a[0]) * abx + (q[1] - a[1]) * aby + (q[2] - a[2]) * abz) / l2 : 0;
        u = u < 0 ? 0 : (u > 1 ? 1 : u);
        var cx = a[0] + abx * u - q[0], cy = a[1] + aby * u - q[1], cz = a[2] + abz * u - q[2];
        var d2 = cx * cx + cy * cy + cz * cz;
        if (d2 < best) best = d2;
      }
      return Math.sqrt(best);
    }

    /* 逐顶点软权重：只在这个顶点所属发片分到的那条链上取权重，
     * 再按「到链的距离」在链骨与头骨之间过渡。
     * 旧做法按卡片整块塞给一条链，大卡片 / 远离链的顶点会在演示姿态里被甩出去（炸面）；
     * 改成逐顶点后，离链越远越交给头骨，近链处才随链摆动。
     * dist 传入卡片内部的表面测地距离（不传则退回欧氏距离）。 */
    var SOFT_R = ASSIGN;
    function softVertexWeights(q, chainIdx, dist) {
      if (!(chainIdx >= 0) || chainIdx >= chains.length) return [[0, 1]];
      var bd = (dist == null || !isFinite(dist)) ? polyDist(chains[chainIdx].joints, q) : dist;
      var near = bd < SOFT_R ? Math.max(0, 1 - bd / SOFT_R) : 0;
      if (near <= 1e-4) return [[0, 1]];
      var list = weightList(q, chainIdx).map(function (u) { return [u[0], u[1] * near]; });
      if (near < 1 - 1e-4) list.push([0, 1 - near]);
      /* 合并同一根骨（头骨可能同时来自 ramp 与距离过渡），再取影响最大的前 N 根 */
      var acc = new Map();
      for (var i2 = 0; i2 < list.length; i2++) {
        if (list[i2][1] <= 1e-6) continue;
        acc.set(list[i2][0], (acc.get(list[i2][0]) || 0) + list[i2][1]);
      }
      list = Array.from(acc.entries()).map(function (e) { return [e[0], e[1]]; });
      list.sort(function (a, b) { return b[1] - a[1]; });
      list = list.slice(0, opt.maxInfluences || 4);
      var tot = 0;
      for (var s = 0; s < list.length; s++) tot += list[s][1];
      for (s = 0; s < list.length; s++) list[s][1] /= Math.max(tot, 1e-9);
      return list;
    }

    /* ---------- 第 4 步：按卡片重建发片网格（HairDeck 口径） ----------
     * 每条卡片按自己的控制点重铺：每环 4 个顶点（±宽/2·n、±厚/up·b），宽厚逐控制点
     * 取自卡片本身，根 / 梢封盖，UV 横跨宽度、纵沿弧长；权重走同一套 ramp。 */
    function buildCardMeshes() {
      var srcMat = null;
      for (var m0 = 0; m0 < meshes.length; m0++) {
        if (meshes[m0].src && meshes[m0].src.material) { srcMat = meshes[m0].src.material; break; }
      }
      var mat = new THREE.MeshStandardMaterial({
        color: (srcMat && srcMat.color) ? srcMat.color.getHex() : 0x6b4f3a,
        roughness: 0.72, metalness: 0.02, side: THREE.DoubleSide
      });
      mat.name = 'HairCardMat';

      var outMeshes = [], outSkin = [], ringCount = 0;
      cards.forEach(function (c, ci) {
        if (assign[ci] < 0) return;
        var P = c.ctrl || [];
        if (P.length < 2) return;
        var W = c.widths || [];
        if (W.length !== P.length) {
          /* 只有骨架线、没有宽厚的卡片：按 2 cm 宽、12% 厚的扁条兜底 */
          W = P.map(function () {
            var w0 = c.width0 || 0.02;
            return [w0, Math.max(0.001, w0 * 0.12)];
          });
        }
        var T = tangents(P);
        var n0 = c.rootDir ? perp3(c.rootDir, T[0]) : perp3(cross3(T[0], [0, 1, 0]), T[0]);
        if (!isFinite(n0[0]) || len3(n0) < 1e-6) n0 = perp3([1, 0, 0], T[0]);
        var N = bishop(n0, T);
        var tri = c.shape === 'triangle';
        var up = tri ? 3 : 2, down = tri ? 6 : 2;

        var n = P.length, nv = n * 4;
        ringCount += n;
        var pos = new Float32Array(nv * 3);
        var uv = new Float32Array(nv * 2);
        var arc = [0];
        for (var i1 = 1; i1 < n; i1++) arc.push(arc[i1 - 1] + dist3(P[i1 - 1], P[i1]));
        var arcLen = Math.max(arc[n - 1], 1e-9);
        var uu = [0, 0.5, 1, 0.5];
        for (var i = 0; i < n; i++) {
          var w = Math.max(0, W[i][0]), th = Math.max(0, W[i][1]);
          var nn = N[i], bb = cross3(nn, T[i]);
          var corners = [
            [P[i][0] + w / 2 * nn[0], P[i][1] + w / 2 * nn[1], P[i][2] + w / 2 * nn[2]],
            [P[i][0] + th / up * bb[0], P[i][1] + th / up * bb[1], P[i][2] + th / up * bb[2]],
            [P[i][0] - w / 2 * nn[0], P[i][1] - w / 2 * nn[1], P[i][2] - w / 2 * nn[2]],
            [P[i][0] - th / down * bb[0], P[i][1] - th / down * bb[1], P[i][2] - th / down * bb[2]]
          ];
          for (var k = 0; k < 4; k++) {
            var g = i * 4 + k;
            pos[g * 3] = corners[k][0];
            pos[g * 3 + 1] = corners[k][1];
            pos[g * 3 + 2] = corners[k][2];
            uv[g * 2] = uu[k];
            uv[g * 2 + 1] = arc[i] / arcLen;
          }
        }
        /* 面顺序与 HairDeck 的 ring_faces 一致：根盖、每段 8 个侧面 + 一圈盖 */
        var idx = [0, 2, 1, 0, 3, 2];
        for (var r = 1; r < n; r++) {
          var cur = 4 * r, prev = 4 * r - 4;
          for (var k2 = 0; k2 < 4; k2++) idx.push(cur + k2, prev + k2, cur + (k2 + 1) % 4);
          var rev = [0, 3, 2, 1];
          for (var k3 = 0; k3 < 4; k3++) {
            var kk = rev[k3];
            idx.push(prev + (kk + 1) % 4, cur + (kk + 1) % 4, prev + kk);
          }
          idx.push(cur, cur + 1, cur + 2, cur, cur + 2, cur + 3);
        }
        var geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geo.setIndex(idx);
        geo.computeVertexNormals();

        var j = new Uint16Array(nv * 4), wts = new Float32Array(nv * 4);
        for (var v = 0; v < nv; v++) {
          var use = weightList([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], assign[ci]);
          for (var s2 = 0; s2 < 4; s2++) {
            if (s2 < use.length) { j[v * 4 + s2] = use[s2][0]; wts[v * 4 + s2] = use[s2][1]; }
            else { j[v * 4 + s2] = 0; wts[v * 4 + s2] = 0; }
          }
        }
        outMeshes.push({
          pos: pos, nv: nv, tri: idx.length / 3, geo: geo, material: mat,
          name: 'HairCard_' + ci
        });
        outSkin.push({ joints: j, weights: wts });
      });
      /* A：细小碎块（飞散的细丝）不丢弃 —— 保留原网格，挂到最近的链上跟着摆 */
      var keptComps = 0;
      smallComps.forEach(function (sc) {
        var sm = meshes[sc.mesh];
        if (!sm || !sm.src || !sm.src.geometry) return;
        var nv2 = sm.nv;
        var jj = new Uint16Array(nv2 * 4), ww = new Float32Array(nv2 * 4);
        for (var v = 0; v < nv2; v++) { jj[v * 4] = 0; ww[v * 4] = 1; }
        var cx = 0, cy = 0, cz = 0;
        sc.verts.forEach(function (g) { cx += sm.pos[g * 3]; cy += sm.pos[g * 3 + 1]; cz += sm.pos[g * 3 + 2]; });
        var cq = [cx / sc.verts.length, cy / sc.verts.length, cz / sc.verts.length];
        var bestC = 0, bdC = Infinity;
        chains.forEach(function (ch, ci7) {
          var d = nearestOnPolyline(ch.joints, cq).dist;
          if (d < bdC) { bdC = d; bestC = ci7; }
        });
        sc.verts.forEach(function (g) {
          var use2 = weightList([sm.pos[g * 3], sm.pos[g * 3 + 1], sm.pos[g * 3 + 2]], bestC);
          for (var s3 = 0; s3 < 4; s3++) {
            if (s3 < use2.length) { jj[g * 4 + s3] = use2[s3][0]; ww[g * 4 + s3] = use2[s3][1]; }
            else { jj[g * 4 + s3] = 0; ww[g * 4 + s3] = 0; }
          }
        });
        var geo2 = sm.src.geometry.clone();
        geo2.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(jj, 4));
        geo2.setAttribute('skinWeight', new THREE.Float32BufferAttribute(ww, 4));
        outMeshes.push({
          src: sm.src, nv: nv2, tri: sm.tri, geo: geo2, material: sm.src.material,
          name: (sm.src.name || 'HairWisp') + '_wisp'
        });
        outSkin.push({ joints: jj, weights: ww });
        keptComps++;
      });
      return {
        meshes: outMeshes, skin: outSkin,
        info: { rebuilt: true, mode: 'card', cards: outMeshes.length - keptComps, rings: ringCount, comps: keptComps }
      };
    }

    var rebuild = opt.rebuildCards !== false;
    var cardInfo = null;
    var skin;
    if (rebuild) {
      var cm = buildCardMeshes();
      meshes = cm.meshes;
      skin = cm.skin;
      cardInfo = cm.info;
    } else {
      skin = meshes.map(function (m) {
        var j = new Uint16Array(m.nv * 4);
        var w = new Float32Array(m.nv * 4);
        for (var v = 0; v < m.nv; v++) { j[v * 4] = 0; w[v * 4] = 1; }
        return { joints: j, weights: w };
      });
    }

    var boundCards = 0;
    cards.forEach(function (c, i) { if (assign[i] >= 0) boundCards++; });

    /* ---------- 逐顶点权重（卡片级拓扑 + 卡片内表面测地） ----------
     * 每个发片（连通块）只允许用它自己分到的那条链：先按卡片归属拿到链，
     * 再在该卡片的网格边上做 Dijkstra，得到「沿表面」到链的距离。
     * 这样隔着空间挨得近、但表面并不相连的另一撮头发不会被同一条链刷上权重。 */
    var adjCache = {};
    function meshAdj(mi) {
      if (adjCache[mi]) return adjCache[mi];
      var m = meshes[mi], nv = m.nv, idx = m.idx, adj = new Array(nv);
      function link(a, b) {
        (adj[a] || (adj[a] = [])).push(b);
        (adj[b] || (adj[b] = [])).push(a);
      }
      for (var t = 0; t + 2 < idx.length; t += 3) {
        link(idx[t], idx[t + 1]); link(idx[t + 1], idx[t + 2]); link(idx[t + 2], idx[t]);
      }
      adjCache[mi] = adj;
      return adj;
    }

    /* 卡片内到链的表面测地距离：源点 = 链关节最近的卡片顶点，边权取实际边长 */
    function cardGeoDist(mi, verts, chainIdx) {
      var m = meshes[mi], adj = meshAdj(mi);
      var dist = new Float32Array(m.nv);
      dist.fill(Infinity);
      var heap = [];
      var jp = chains[chainIdx].joints;
      for (var j = 0; j < jp.length; j++) {
        var p = jp[j], best = -1, bd = Infinity;
        for (var k = 0; k < verts.length; k++) {
          var v = verts[k];
          var dx = m.pos[v * 3] - p[0], dy = m.pos[v * 3 + 1] - p[1], dz = m.pos[v * 3 + 2] - p[2];
          var d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bd) { bd = d2; best = v; }
        }
        if (best < 0) continue;
        bd = Math.sqrt(bd);
        if (bd < dist[best]) { dist[best] = bd; heapPush(heap, [bd, best]); }
      }
      while (heap.length) {
        var it = heapPop(heap), du = it[0], u = it[1];
        if (du > dist[u]) continue;
        var nb = adj[u];
        if (!nb) continue;
        for (var q = 0; q < nb.length; q++) {
          var w = nb[q];
          var ex2 = m.pos[w * 3] - m.pos[u * 3];
          var ey2 = m.pos[w * 3 + 1] - m.pos[u * 3 + 1];
          var ez2 = m.pos[w * 3 + 2] - m.pos[u * 3 + 2];
          var nd = du + Math.sqrt(ex2 * ex2 + ey2 * ey2 + ez2 * ez2);
          if (nd < dist[w] - 1e-6) { dist[w] = nd; heapPush(heap, [nd, w]); }
        }
      }
      return dist;
    }

    function writeVertex(j, w, v, use) {
      for (var s = 0; s < 4; s++) {
        if (s < use.length) { j[v * 4 + s] = use[s][0]; w[v * 4 + s] = use[s][1]; }
        else { j[v * 4 + s] = 0; w[v * 4 + s] = 0; }
      }
    }

    var inherited = 0;
    if (!rebuild) {
      cards.forEach(function (c, ci) {
        var mi = c.mesh, chainIdx = assign[ci];
        var m = meshes[mi];
        var j = skin[mi].joints, w = skin[mi].weights;
        var gd = chainIdx >= 0 ? cardGeoDist(mi, c.verts, chainIdx) : null;
        for (var k = 0; k < c.verts.length; k++) {
          var v = c.verts[k];
          var use = softVertexWeights(
            [m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]],
            chainIdx, gd ? gd[v] : null
          );
          writeVertex(j, w, v, use);
        }
      });
      smallComps.forEach(function (sc) { inherited += sc.verts.length; });
    }

    /* ---------- 构建 THREE 对象 ---------- */
    var boneData = [];
    var headBone = new THREE.Bone();
    headBone.name = 'Head_Hair';
    headBone.position.set(pivot[0], pivot[1], pivot[2]);
    boneData.push({ name: headBone.name, parent: null, pos: pivot.slice() });
    var chainBones = [];
    chains.forEach(function (ch) {
      /* 每条链都挂在头骨上；不重置会让后一条链挂到前一条链的发梢 */
      var parent = headBone, parentW = pivot;
      var list = [];
      for (var s = 0; s < ch.joints.length - 1; s++) {
        var b = new THREE.Bone();
        b.name = 'HairChain' + ch.id + '_' + s;
        b.position.set(ch.joints[s][0] - parentW[0], ch.joints[s][1] - parentW[1], ch.joints[s][2] - parentW[2]);
        parent.add(b);
        boneData.push({ name: b.name, parent: parent.name, pos: ch.joints[s].slice() });
        b.userData.hairChain = ch.id;
        b.userData.hairSeg = s;
        list.push(b);
        parent = b; parentW = ch.joints[s];
      }
      chainBones.push(list);
    });
    boneData[0].parent = null;
    headBone.userData.hairHead = true;

    var root = new THREE.Group();
    root.name = 'HairRig';
    root.add(headBone);
    var skinnedMeshes = [];
    meshes.forEach(function (m, mi) {
      var geo = m.geo ? m.geo : m.src.geometry.clone();
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skin[mi].joints, 4));
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skin[mi].weights, 4));
      var mesh = new THREE.SkinnedMesh(geo, m.material || m.src.material);
      mesh.name = m.name || (m.src && m.src.name) || ('Hair_' + mi);
      mesh.frustumCulled = false;
      root.add(mesh);
      skinnedMeshes.push(mesh);
    });
    root.updateMatrixWorld(true);
    var skeleton = new THREE.Skeleton([headBone].concat(chainBones.reduce(function (a, b) { return a.concat(b); }, [])));
    skinnedMeshes.forEach(function (m) { m.bind(skeleton, new THREE.Matrix4()); });
    root.updateMatrixWorld(true);

    /* ---------- 统计 ---------- */
    var wsumMin = Infinity, wsumMax = -Infinity, maxInf = 0, chainVerts = 0;
    skin.forEach(function (sk, mi) {
      for (var v = 0; v < meshes[mi].nv; v++) {
        var s = 0, n = 0;
        for (var k2 = 0; k2 < 4; k2++) {
          var w = sk.weights[v * 4 + k2];
          s += w;
          if (w > 1e-4) n++;
        }
        wsumMin = Math.min(wsumMin, s); wsumMax = Math.max(wsumMax, s);
        maxInf = Math.max(maxInf, n);
        if (sk.joints[v * 4] !== 0) chainVerts++;
      }
    });

    var stats = {
      meshes: meshes.length,
      vertices: meshes.reduce(function (a, m) { return a + m.nv; }, 0),
      triangles: meshes.reduce(function (a, m) { return a + m.tri; }, 0),
      components: componentCount,
      cards: cards.length,
      cardStatus: cards.reduce(function (a, c) { a[c.status] = (a[c.status] || 0) + 1; return a; }, {}),
      boundCards: boundCards,
      smallComponents: smallComps.length,
      inheritedVerts: inherited,
      chains: chains.length,
      bones: 1 + chainBones.reduce(function (a, b) { return a + b.length; }, 0),
      chainVertices: chainVerts,
      maxInfluences: maxInf,
      weightSum: [wsumMin, wsumMax],
      bindDist: bindDists.length ? {
        min: Math.min.apply(null, bindDists),
        median: bindDists.slice().sort(function (a, b) { return a - b; })[bindDists.length >> 1],
        max: Math.max.apply(null, bindDists)
      } : null,
      chainSource: useExternal ? 'diffusion' : 'geometric',
      geoChain: geoUsed ? 'geodesic' : 'mean',
      geoFallback: geoFallback,
      tipCandidates: geoTipCount,
      tipRejected: geoRejectCount,
      tipSeeds: geoSeedCount,
      tipsTotal: tipCov ? tipCov.total : 0,
      tipsThreaded: tipCov ? tipCov.threaded : 0,
      tipsMissed: tipCov ? tipCov.missed.length : 0,
      tipTol: TIP_TOL,
      geoFail: geoFail,
      chainFix: chainFix,
      floatingChains: chainFix.air.filter(function (d) { return d > (opt.surfaceSnap || 0.02); }).length,
      repairedJoints: chainFix.trimmed,
      droppedChains: chainFix.dropped,
      chainAir: chainFix.air,
      rescuedCards: rescued.reduce(function (a, v) { return a + v; }, 0),
      rescued: (function () {
        /* 原本没被链覆盖、靠补链救回来的卡片顶点位置（App 标红用） */
        var pts = [];
        cards.forEach(function (c, i) {
          if (!rescued[i]) return;
          var step = Math.max(1, Math.ceil(c.verts.length / 12));
          for (var v = 0; v < c.verts.length; v += step) {
            var m = srcMeshes[c.mesh];
            if (!m || !m.pos) continue;
            var g = c.verts[v];
            pts.push(m.pos[g * 3], m.pos[g * 3 + 1], m.pos[g * 3 + 2]);
          }
        });
        return pts;
      })(),
      cardMesh: cardInfo,
      skinMode: rebuild ? 'card' : 'source',
      scalpSnap: scalpSnap,
      rootInjected: chains.filter(function (c) { return c.rootIn; }).length,
      insidePushed: chainFix.pushed,
      options: (function () {
        var o = {};
        for (var k in opt) if (k !== 'scalp') o[k] = opt[k];
        o.scalp = opt.scalp ? (opt.scalp.points || []).length : 0;
        return o;
      })(),
      ms: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
    };

    return {
      root: root,
      skeleton: skeleton,
      meshes: skinnedMeshes,
      skin: skin,
      chains: chains,
      chainBones: chainBones,
      headBone: headBone,
      bones: boneData,
      pivot: pivot,
      stats: stats
    };
  }

  function build(sources, options) {
    return rigFrom(extractAll(sources), normalizeOptions(options), null);
  }

  /* 用扩散模型给出的链建骨骼；链为空时退回几何拟合。 */
  function buildWithChains(sources, chains, options) {
    return rigFrom(extractAll(sources), normalizeOptions(options), chains);
  }

  /* ================= UniVRM verlet 弹簧（移植 HairDeck spring/sim.py） =================
   * 每根链维护关节的世界位置 cur / prev；每帧先让整头刚性变换，再按 verlet 更新。
   * 输出直接写回骨链的局部四元数，长度约束由骨骼层级本身保证。 */
  function createSpring(rig) {
    var headV = new THREE.Vector3();
    var tmp = new THREE.Vector3();
    var zeroQ = new THREE.Quaternion();

    function initStates() {
      rig.chains.forEach(function (ch) {
        var J = ch.joints, D = [], L = [];
        for (var i = 1; i < J.length; i++) {
          var dx = J[i][0] - J[i - 1][0];
          var dy = J[i][1] - J[i - 1][1];
          var dz = J[i][2] - J[i - 1][2];
          var l = Math.hypot(dx, dy, dz);
          L.push(l);
          D.push(l > 1e-9 ? [dx / l, dy / l, dz / l] : [0, 1, 0]);
        }
        ch.restDir = D;
        ch.segLen = L;
        ch.cur = J.slice(1).map(function (p) { return p.slice(); });
        ch.prev = J.slice(1).map(function (p) { return p.slice(); });
      });
    }

    function reset() {
      initStates();
      rig.headBone.quaternion.copy(zeroQ);
      rig.headBone.position.set(rig.pivot[0], rig.pivot[1], rig.pivot[2]);
      rig.chainBones.forEach(function (list) {
        list.forEach(function (b) { b.quaternion.copy(zeroQ); });
      });
      rig.root.updateMatrixWorld(true);
    }

    function step(dt, qHead, T) {
      if (!(dt > 0)) return;
      rig.headBone.quaternion.copy(qHead);
      rig.headBone.position.set(rig.pivot[0] + T[0], rig.pivot[1] + T[1], rig.pivot[2] + T[2]);

      rig.chains.forEach(function (ch, ci) {
        var D = ch.restDir, L = ch.segLen, cur = ch.cur, prev = ch.prev;
        var stiff = ch.stiffness, drag = ch.drag, grav = ch.grav || [0, 0, 0];
        var bones = rig.chainBones[ci];

        /* 链根：随头刚性运动 */
        var vx = ch.joints[0][0] - rig.pivot[0];
        var vy = ch.joints[0][1] - rig.pivot[1];
        var vz = ch.joints[0][2] - rig.pivot[2];
        tmp.set(vx, vy, vz).applyQuaternion(qHead);
        var hx = rig.pivot[0] + tmp.x + T[0];
        var hy = rig.pivot[1] + tmp.y + T[1];
        var hz = rig.pivot[2] + tmp.z + T[2];

        var Wp = qHead.clone();
        for (var k = 0; k < L.length; k++) {
          var d = D[k];
          headV.set(d[0], d[1], d[2]).applyQuaternion(qHead);
          var nx = cur[k][0] + (cur[k][0] - prev[k][0]) * (1 - drag) + headV.x * stiff * dt + grav[0] * dt;
          var ny = cur[k][1] + (cur[k][1] - prev[k][1]) * (1 - drag) + headV.y * stiff * dt + grav[1] * dt;
          var nz = cur[k][2] + (cur[k][2] - prev[k][2]) * (1 - drag) + headV.z * stiff * dt + grav[2] * dt;
          var ax = nx - hx, ay = ny - hy, az = nz - hz;
          var n = Math.hypot(ax, ay, az);
          if (n > 1e-12) { ax /= n; ay /= n; az /= n; }
          else { ax = headV.x; ay = headV.y; az = headV.z; }
          nx = hx + ax * L[k]; ny = hy + ay * L[k]; nz = hz + az * L[k];

          prev[k] = cur[k];
          cur[k] = [nx, ny, nz];

          var qDiff = new THREE.Quaternion().setFromUnitVectors(
            headV.clone(), new THREE.Vector3(ax, ay, az));
          var Wk = qDiff.clone().multiply(Wp);
          bones[k].quaternion.copy(Wp.clone().invert().multiply(Wk));
          Wp = Wk;
          hx = nx; hy = ny; hz = nz;
        }
      });
    }

    reset();
    return { reset: reset, step: step };
  }

  function disposeRig(rig) {
    if (!rig || !rig.root) return;
    var mats = [];
    rig.root.traverse(function (o) {
      if (!o.isSkinnedMesh) return;
      if (o.geometry) o.geometry.dispose();
      var mat = (o.userData && o.userData.hrOrigMat) || o.material;
      if (mat && mat.name === 'HairCardMat' && mats.indexOf(mat) < 0) mats.push(mat);
    });
    mats.forEach(function (m) { m.dispose(); });
    if (rig.root.parent) rig.root.parent.remove(rig.root);
  }

  function b64(u8) {
    var s = '', CH = 8192;
    for (var i = 0; i < u8.length; i += CH) {
      s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CH, u8.length)));
    }
    return btoa(s);
  }

  function toJSON(rig, extra) {
    var out = {
      app: 'openagi',
      kind: 'hair-rig',
      version: 1,
      createdAt: new Date().toISOString(),
      pivot: rig.pivot,
      stats: rig.stats,
      bones: rig.bones.map(function (b) { return { name: b.name, parent: b.parent, position: b.pos }; }),
      chains: rig.chains.map(function (c, i) {
        return {
          id: c.id,
          name: 'HairChain' + c.id,
          parent: 'Head_Hair',
          joints: c.joints,
          stiffness: c.stiffness,
          drag: c.drag,
          cards: c.cardCount,
          boneStart: rig.chainBones[i] && rig.chainBones[i][0] ? rig.chainBones[i][0].name : null
        };
      }),
      meshes: rig.meshes.map(function (m, mi) {
        return {
          name: m.name,
          vertexCount: m.geometry.attributes.position.count,
          bonesPerVertex: 4,
          skinIndex: b64(new Uint8Array(rig.skin[mi].joints.buffer)),
          skinWeight: b64(new Uint8Array(rig.skin[mi].weights.buffer))
        };
      })
    };
    if (extra) out.extra = extra;
    return out;
  }

  /* ---------------- 权重拓扑清理 ----------------
   * 骨架权重是逐发片测地写入的：发片共享根顶点、后写的发片覆盖先写的、
   * 或同一张发片被拆成几块时，同一根骨的权重可能落在互不相连的几片上（跨拓扑）。
   * 这里按网格三角边把每根骨的支持顶点归并成若干「权重区」：
   *   - 只有一片 → 保持不动
   *   - 多片 → 只保留「顶点到该骨线段的平均距离」最小的一片，
   *     其余片上的该骨权重清零，再逐顶点重新归一化。
   * 清零后某顶点一个权重都不剩时，按最近的骨线段补 1，保证整张网格仍有归属；
   * 下一步的表面测地混合会把它和周围权重平滑起来。 */
  function cleanWeights(rig, opt) {
    opt = opt || {};
    var eps = opt.weightEps > 0 ? opt.weightEps : 0.02;
    var stats = {
      bones: 0, islands: 0, polluted: 0, removedVertices: 0,
      renormalized: 0, rebound: 0, vertices: 0, eps: eps
    };
    if (!rig || !rig.skin || !rig.meshes || !rig.meshes.length) return stats;

    /* 骨索引 → 线段端点：与 rigFrom 里 boneData 的 push 顺序一致（头骨，然后逐链逐段） */
    var segs = [[rig.bones[0].pos, rig.bones[0].pos]];
    (rig.chains || []).forEach(function (ch) {
      var J = ch.joints || [];
      for (var s = 0; s < J.length - 1; s++) segs.push([J[s], J[s + 1]]);
    });
    function segD2(p, a, b) {
      var abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
      var l2 = abx * abx + aby * aby + abz * abz;
      var t = l2 > 1e-12 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / l2 : 0;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      var dx = p[0] - (a[0] + abx * t);
      var dy = p[1] - (a[1] + aby * t);
      var dz = p[2] - (a[2] + abz * t);
      return dx * dx + dy * dy + dz * dz;
    }

    var infos = [];
    rig.meshes.forEach(function (mesh, mi) {
      var geo = mesh.geometry;
      var sk = rig.skin[mi];
      if (!geo || !sk || !sk.joints || !sk.weights) return;
      var nv = geo.attributes.position.count;
      var idx = geo.index ? geo.index.array : null;
      var tri = idx ? idx.length / 3 : Math.floor(nv / 3);
      var adj = new Array(nv);
      function link(a, b) { (adj[a] || (adj[a] = [])).push(b); (adj[b] || (adj[b] = [])).push(a); }
      for (var t = 0; t < tri; t++) {
        var a = idx ? idx[t * 3] : t * 3;
        var b = idx ? idx[t * 3 + 1] : t * 3 + 1;
        var c = idx ? idx[t * 3 + 2] : t * 3 + 2;
        link(a, b); link(b, c); link(c, a);
      }
      infos.push({
        mi: mi, geo: geo, sk: sk, nv: nv, adj: adj,
        pos: geo.attributes.position.array
      });
    });

    /* 每根骨的支持顶点 → 按三角边归并成权重区；跨网格（跨发片）也算不同区 */
    /* 每根骨在「每个网格内」按三角边归并成权重区：同一张连通发片上只能有一片。
     * 不同网格 / 发片本身互不相连（头骨在每片发根各有一片是正常的），各自保留一片不算跨拓扑。 */
    var boneSet = new Set();
    infos.forEach(function (info) {
      var sk = info.sk, nv = info.nv;
      var supports = new Map();
      for (var v = 0; v < nv; v++) {
        for (var s = 0; s < 4; s++) {
          if (sk.weights[v * 4 + s] <= eps) continue;
          var j = sk.joints[v * 4 + s];
          var list = supports.get(j);
          if (!list) supports.set(j, list = []);
          list.push(v);
        }
      }
      supports.forEach(function (verts, j) {
        boneSet.add(j);
        var set = new Set(verts);
        var seen = new Set();
        var islands = [];
        var seg = segs[j] || segs[0];
        for (var i = 0; i < verts.length; i++) {
          var v0 = verts[i];
          if (seen.has(v0)) continue;
          var queue = [v0], comp = [], d2sum = 0;
          seen.add(v0);
          while (queue.length) {
            var v = queue.pop();
            comp.push(v);
            var p = [info.pos[v * 3], info.pos[v * 3 + 1], info.pos[v * 3 + 2]];
            d2sum += segD2(p, seg[0], seg[1]);
            var nb = info.adj[v] || [];
            for (var q = 0; q < nb.length; q++) {
              var u = nb[q];
              if (set.has(u) && !seen.has(u)) { seen.add(u); queue.push(u); }
            }
          }
          islands.push({ verts: comp, avgD2: d2sum / Math.max(1, comp.length) });
        }
        stats.islands += islands.length;
        if (islands.length < 2) return;
        /* 同一片发片上散成多区：只留离该骨线段平均距离最近的一区，其余清零 */
        var keep = 0;
        for (var k1 = 1; k1 < islands.length; k1++) {
          if (islands[k1].avgD2 < islands[keep].avgD2) keep = k1;
        }
        for (var k2 = 0; k2 < islands.length; k2++) {
          if (k2 === keep) continue;
          var isl = islands[k2];
          for (var k3 = 0; k3 < isl.verts.length; k3++) {
            var vv = isl.verts[k3];
            for (var s2 = 0; s2 < 4; s2++) {
              if (sk.joints[vv * 4 + s2] === j && sk.weights[vv * 4 + s2] > 0) {
                sk.weights[vv * 4 + s2] = 0;
                stats.removedVertices++;
              }
            }
          }
          stats.polluted++;
        }
      });
    });
    stats.bones = boneSet.size;

    /* 归一化；被清空的顶点补到最近的骨线段 */
    infos.forEach(function (info) {
      var sk = info.sk, nv = info.nv, pos = info.pos;
      var j4 = sk.joints, w4 = sk.weights;
      for (var v = 0; v < nv; v++) {
        var sum = 0, s;
        for (s = 0; s < 4; s++) {
          var w = w4[v * 4 + s];
          if (w <= 1e-6) { w4[v * 4 + s] = 0; continue; }
          sum += w;
        }
        if (sum > 1e-6) {
          if (Math.abs(sum - 1) > 1e-4) {
            for (s = 0; s < 4; s++) w4[v * 4 + s] /= sum;
            stats.renormalized++;
          }
        } else {
          var p = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
          var best = 0, bd = Infinity;
          for (var b = 0; b < segs.length; b++) {
            var d2 = segD2(p, segs[b][0], segs[b][1]);
            if (d2 < bd) { bd = d2; best = b; }
          }
          j4[v * 4] = best; w4[v * 4] = 1;
          for (s = 1; s < 4; s++) { j4[v * 4 + s] = 0; w4[v * 4 + s] = 0; }
          stats.rebound++;
        }
        stats.vertices++;
      }
      if (info.geo.attributes.skinIndex) info.geo.attributes.skinIndex.needsUpdate = true;
      if (info.geo.attributes.skinWeight) info.geo.attributes.skinWeight.needsUpdate = true;
    });
    return stats;
  }

  /* 第 8 步：权重混合（表面测地扩散）
   * 第 6 步按「到链的欧氏距离」写权重，第 7 步清掉了跨拓扑的散片；
   * 链与链之间、远离链的顶点仍可能突变。这里沿网格边（边相邻 = 表面距离）做若干轮拉普拉斯扩散，
   * 把已知骨骼（头骨 + 各链分段骨）的权重沿表面摊开并归一化，保证每个顶点都落在已知骨骼上、接缝被抹平。
   * 返回 { iterations, vertices, weighted, coverage, changed, maxInfluences }。 */
  function blendWeights(rig, opt) {
    opt = opt || {};
    var iters = Math.max(1, Math.round(opt.blendIterations || 8));
    var lambda = Math.min(0.95, Math.max(0.05, opt.blendStrength == null ? 0.55 : opt.blendStrength));
    var maxInf = opt.maxInfluences || 4;
    var totalVerts = 0, weighted = 0, changed = 0, maxInfUsed = 0;
    rig.meshes.forEach(function (mesh, mi) {
      var geo = mesh.geometry;
      var nv = geo.attributes.position.count;
      var sk = rig.skin[mi];
      if (!sk || !sk.joints || !sk.weights) return;
      var j0 = sk.joints, w0 = sk.weights;
      /* 表面邻接：每个三角面连三条边 */
      var adj = new Array(nv);
      var idx = geo.index ? geo.index.array : null;
      var tri = idx ? idx.length / 3 : Math.floor(nv / 3);
      function link(a, b) {
        (adj[a] || (adj[a] = [])).push(b);
        (adj[b] || (adj[b] = [])).push(a);
      }
      for (var t = 0; t < tri; t++) {
        var a = idx ? idx[t * 3] : t * 3;
        var b = idx ? idx[t * 3 + 1] : t * 3 + 1;
        var c = idx ? idx[t * 3 + 2] : t * 3 + 2;
        link(a, b); link(b, c); link(c, a);
      }
      var cj = new Uint16Array(j0), cw = new Float32Array(w0);
      var nj = new Uint16Array(nv * 4), nw = new Float32Array(nv * 4);
      function collect(v, map, scale) {
        for (var s = 0; s < 4; s++) {
          var w = cw[v * 4 + s];
          if (w <= 1e-6) continue;
          var jv = cj[v * 4 + s];
          map.set(jv, (map.get(jv) || 0) + w * scale);
        }
      }
      for (var it = 0; it < iters; it++) {
        for (var v = 0; v < nv; v++) {
          var map = new Map();
          collect(v, map, 1 - lambda);
          var nb = adj[v];
          if (nb && nb.length) {
            var f = lambda / nb.length;
            for (var q = 0; q < nb.length; q++) collect(nb[q], map, f);
          }
          var list = [];
          map.forEach(function (wv, jv) { if (wv > 1e-6) list.push([jv, wv]); });
          list.sort(function (p, r) { return r[1] - p[1]; });
          list = list.slice(0, maxInf);
          var tot = 0;
          for (var s2 = 0; s2 < list.length; s2++) tot += list[s2][1];
          for (var k = 0; k < 4; k++) {
            if (k < list.length && tot > 1e-9) {
              nj[v * 4 + k] = list[k][0];
              nw[v * 4 + k] = list[k][1] / tot;
            } else { nj[v * 4 + k] = 0; nw[v * 4 + k] = 0; }
          }
        }
        var tj = cj; cj = nj; nj = tj;
        var tw = cw; cw = nw; nw = tw;
      }
      for (var v2 = 0; v2 < nv; v2++) {
        var diff = false;
        for (var s3 = 0; s3 < 4; s3++) {
          var ni = v2 * 4 + s3;
          if (j0[ni] !== cj[ni] || Math.abs(w0[ni] - cw[ni]) > 1e-4) diff = true;
          j0[ni] = cj[ni];
          w0[ni] = cw[ni];
        }
        if (diff) changed++;
        var nz = 0, chainW = 0;
        for (var s4 = 0; s4 < 4; s4++) {
          var ww = cw[v2 * 4 + s4];
          if (ww > 1e-3) {
            nz++;
            if (cj[v2 * 4 + s4] !== 0) chainW += ww;
          }
        }
        if (chainW > 1e-3) weighted++;
        totalVerts++;
        if (nz > maxInfUsed) maxInfUsed = nz;
      }
      if (geo.attributes.skinIndex) geo.attributes.skinIndex.needsUpdate = true;
      if (geo.attributes.skinWeight) geo.attributes.skinWeight.needsUpdate = true;
    });
    return {
      iterations: iters,
      strength: lambda,
      vertices: totalVerts,
      weighted: weighted,
      coverage: totalVerts ? weighted / totalVerts : 0,
      changed: changed,
      maxInfluences: maxInfUsed
    };
  }

  window.HairRig = {
    version: 2,
    defaults: DEFAULTS,
    build: build,
    buildWithChains: buildWithChains,
    extractCards: extractCards,
    detectTips: detectTips,
    sampleCloud: sampleCloud,
    coverage: coverage,
    tipCoverage: tipCoverage,
    analyzeChains: analyzeChains,
    pruneChains: pruneChains,
    snapChains: snapChainsToSurface,
    checkChainsOutside: checkChainsOutside,
    createSpring: createSpring,
    cleanWeights: cleanWeights,
    blendWeights: blendWeights,
    dispose: disposeRig,
    toJSON: toJSON
  };
})();

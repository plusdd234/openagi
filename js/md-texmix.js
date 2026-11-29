/* 建模 App · 绘画工具箱里的「纹理混合」
 *
 * 把模型库（js/m3d-slots.js）的那套图层混合搬进建模 App，但**不复制状态**：
 * 配置真源仍是 localStorage 的 `openagi_model_tex_v1`，按「资产 id + 材质槽名」索引，
 * 图层/遮罩图片仍由资产库保管（配置只记 id）。这样在模型库里配好的混合，
 * 建模 App 打开同一资产看到的是同一张合成图；反之亦然。
 *
 * 运行时只做两件事：把 id 解码成 Image，把「基础图 + 图层」按 js/tex-blend.js
 * 烘成一张 canvas 贴图挂到材质上。合成结果就是 mat.map，导出 GLB 时自然带上，
 * 不需要在着色器里混（着色器混出来的只有视口好看，导出是空的）。
 *
 * 基础图的口径（优先级从高到低）：
 *   ① 绘画工作区 canvas（正在画这一槽时，笔迹必须立刻参与混合）
 *   ② 烘焙贴图（模型库 v3 配置里的 baked；它替掉了模型自带贴图）
 *   ③ doc.materials.slotMaps[槽]（导入时从 GLB 抽出来的基础色）
 *   ④ 白底（模型没有贴图时，和模型库的合成口径一致）
 *
 * 历史：配置本身很小（只存 id/参数），所以撤销走 `entry.mix` 快照，
 * 不复制图也不重建网格。
 *
 * 对外（window.MDTexMix）：create(ctx) → { init, refresh, renderUi, schedule,
 *   baseImageFor, texFor, applyPatch, rekey, selectSlot, onPaintSlot }
 */
(function (global) {
  'use strict';

  var TEX_KEY = 'openagi_model_tex_v1';
  var MAX_SIDE = 2048;      /* 合成画布长边上限：和模型库同一口径 */
  var LIMIT = 8;            /* 单槽最多几层：滑杆再多也调不动 */
  var TB = global.TexBlend;

  /* v4 的 ops 像素是外置在资产库 / IndexedDB 里的 blob 存根，配置本身在 localStorage。
   * blob-store 启动时只按「工作流 / 蓝图」收集要读回的 id，不认识这份配置 ——
   * 不注册的话，重启后笔迹层一层都解不出来，用户看到的就是「画好的贴图没了」。
   * 脚本顺序上 blob-store 可能晚于本文件，所以注册要能重试。 */
  var blobRootOn = false;
  function ensureBlobRoot() {
    if (blobRootOn) return true;
    if (typeof global.blobRegisterRoot !== 'function') return false;
    blobRootOn = global.blobRegisterRoot(function () {
      try { return JSON.parse(global.localStorage.getItem(TEX_KEY) || '{}'); }
      catch (e) { return null; }
    });
    return blobRootOn;
  }
  /* 本文件的 MIX 是在别的脚本解析时创建的（早于 blob-store），create() 里那次注册
   * 必然落空。DOM 就绪后再注册一次：之后无论谁触发 GC / 启动读回，根都已就位。 */
  if (global.addEventListener) {
    global.addEventListener('DOMContentLoaded', ensureBlobRoot);
    global.addEventListener('load', ensureBlobRoot);
  }

  /* 层归一化放在 create() 外面：它只依赖 TexBlend，是能直接测的纯函数。
   * 「模型库写进层里的字段必须原样带回」这条兼容规则挂在这里，
   * 探针可以直接断言，不必为了测它去开一整个建模 App。
   * 跟 M3DSlots.mergeSlotRec 是同一套约定：两边共用一份配置，未知字段不许洗掉。 */
  function normLayer(r) {
    if (!r) return null;
    var o = {
      id: String(r.id || ''), name: String(r.name || ''),
      flipY: r.flipY !== false,
      visible: r.visible !== false,
      opacity: TB.clampNum(r.opacity != null ? r.opacity : 1, 0, 1),
      blend: r.blend || 'normal'
    };
    /* src 只用于「本会话内有效」的临时图（没有资产库时） */
    if (r.src) o.src = String(r.src);
    if (r.kind === 'color') o.kind = 'color';
    if (Array.isArray(r.islands) && r.islands.length) o.islands = r.islands.map(Number);
    if (r.mask && (r.mask.id || r.mask.src)) {
      o.mask = {
        id: String(r.mask.id || ''), name: String(r.mask.name || ''),
        flipY: r.mask.flipY !== false, invert: !!r.mask.invert
      };
      if (r.mask.src) o.mask.src = String(r.mask.src);
    }
    return o;
  }
  function encLayer(l, persist) {
    if (!l) return null;
    /* 没有资产 id 的层在网页版里落不住盘：写了只会让人以为配过、下次又没了 */
    if (persist && !l.id) return null;
    var o = {
      id: String(l.id || ''), name: String(l.name || ''), flipY: l.flipY !== false,
      visible: l.visible !== false,
      opacity: TB.clampNum(l.opacity, 0, 1), blend: l.blend || 'normal'
    };
    if (!persist && l.src) o.src = String(l.src);
    if (l.kind === 'color') o.kind = 'color';
    if (Array.isArray(l.islands) && l.islands.length) o.islands = l.islands.map(Number);
    if (l.mask && (l.mask.id || l.mask.src)) {
      var m = {
        id: String(l.mask.id || ''), name: String(l.mask.name || ''),
        flipY: l.mask.flipY !== false, invert: !!l.mask.invert
      };
      if (!persist && l.mask.src) m.src = String(l.mask.src);
      if (persist && !m.id) m = null;
      if (m) o.mask = m;
    }
    return o;
  }

  function create(ctx) {
    ensureBlobRoot();
    var st = ctx.st, THREE = ctx.THREE;
    var setStatus = ctx.setStatus, updateChrome = ctx.updateChrome;
    var sharedTexture = ctx.sharedTexture;
    var applySlotTexture = ctx.applySlotTexture;
    var liveSlotImage = ctx.liveSlotImage;
    var paintCanvasFor = ctx.paintCanvasFor;
    var paintTexFor = ctx.paintTexFor;
    var paintInkFor = ctx.paintInkFor;
    /* 与画笔共用的脏块上传通道：合成图也只在笔迹范围内重传 */
    var UP = ctx.upload || null;
    var totalBytes = ctx.totalBytes, syncBytes = ctx.syncBytes;
    var HISTORY_BUDGET = ctx.historyBudget;

    /* doc → { 槽名: 配置 }：本会话的完整配置（含「不能落盘」的临时层）。
     * 读的时候先看这里，保证同一会话里加了又撤、撤了又加不会丢层。 */
    var sessionCfg = new WeakMap();
    /* doc → { 槽下标: true }：这一槽的 v4 ops 已经灌进 TexStack。
     * 用来区分「栈是空的」和「栈还没读过」，否则一次写盘就会把用户的笔迹删光。 */
    var opsReady = new WeakMap();
    function opsReadyOf(doc) {
      var m = opsReady.get(doc);
      if (!m) { m = Object.create(null); opsReady.set(doc, m); }
      return m;
    }
    /* doc → { slots: { 槽下标: rec } }：运行时解码 / 合成缓存 */
    var imgCache = Object.create(null);
    var uiReady = false;
    var curSlot = 0;
    /* 槽切换的订阅者：UV 编辑器要跟着换底图与图层列表，但不复制这份状态 */
    var slotListeners = [];
    var dragFrom = -1;
    var box = null;
    var listEl = null;
    var slotSel = null;
    var fileInput = null;

    /* ---------------- 配置读写（真源 = localStorage） ---------------- */
    function docOf() { return st.doc; }

    function slotCount(doc) {
      var names = (doc && doc.materials && doc.materials.slotNames) || [];
      return Math.max(1, names.length);
    }
    /* 纹理配置按「材质稳定 id」落库：改名 / 删槽 / 追加资产之后仍是同一份配置，
     * 不同模型里同名的槽也不会再共享一条记录。老数据按槽名存过，读的时候做一次兜底。 */
    function slotKeyOf(doc, slot) {
      var ids = (doc && doc.materials && doc.materials.slotIds) || [];
      if (ids[slot]) return String(ids[slot]);
      var names = (doc && doc.materials && doc.materials.slotNames) || [];
      return names[slot] ? String(names[slot]) : ('slot' + slot);
    }
    function slotIndexOf(doc, key) {
      var ids = (doc && doc.materials && doc.materials.slotIds) || [];
      for (var j = 0; j < ids.length; j++) if (String(ids[j]) === key) return j;
      var names = (doc && doc.materials && doc.materials.slotNames) || [];
      for (var i = 0; i < names.length; i++) if (String(names[i]) === key) return i;
      var m = /^slot(\d+)$/.exec(key || '');
      return m ? Number(m[1]) : -1;
    }
    /* 混合面板只列「当前对象自己的槽」：场景里并排摆着几个模型时，
     * 下拉里不该出现别人模型的材质；没有归属信息时退回全量。 */
    function listSlots(doc) {
      var n = slotCount(doc);
      var out = [];
      try {
        var S = global.SeedModel && global.SeedModel.Scene;
        if (S && S.slotsOf) out = S.slotsOf(doc, S.nodeOf(doc));
      } catch (e) { out = []; }
      if (!out.length) { for (var i = 0; i < n; i++) out.push(i); }
      return out;
    }

    /* 槽是否属于这个对象：对象独占槽之后，别人的槽即使还有残留配置，
     * 也不能挂到本对象上（否则旧文档迁移漏一条就又串图）。 */
    function ownsSlot(doc, slot, nodeId) {
      if (!nodeId) return true;
      try {
        var S = global.SeedModel && global.SeedModel.Scene;
        if (!S || !S.nodeById) return true;
        var node = S.nodeById(doc || docOf(), String(nodeId));
        if (!node) return true;
        var own = S.meshSlotsOf(doc || docOf(), node) || [];
        return own.indexOf(Number(slot)) >= 0;
      } catch (e) { return true; }
    }
    function activeOwnerId(doc) {
      try {
        var S = global.SeedModel && global.SeedModel.Scene;
        var n = S && S.nodeOf ? S.nodeOf(doc || docOf()) : null;
        return n ? n.id : '';
      } catch (e) { return ''; }
    }
    /* 槽的合法归属节点：导入资产里一个素材可能被多个对象共用（允许），
     * 其余情况迁移后只有一个。写材质时只碰这些对象，避免串图。 */
    function slotOwnerIds(doc, slot) {
      try {
        var S = global.SeedModel && global.SeedModel.Scene;
        if (!S || !S.nodesOf) return [];
        var out = [];
        (S.nodesOf(doc) || []).forEach(function (n) {
          var own = S.meshSlotsOf(doc, n) || [];
          if (own.indexOf(Number(slot)) >= 0) out.push(String(n.id));
        });
        return out;
      } catch (e) { return []; }
    }
    /* 所有「把合成图挂到材质上」的写都从这里过：默认只写这个槽的归属对象，
     * 不传 owner/owners 的调用方（导出 / 旧探针）保持全对象写的老行为。 */
    function applySlot(slot, tex, opts) {
      opts = opts || {};
      if (!Array.isArray(opts.owners) && opts.owner == null) {
        var ids = slotOwnerIds(docOf(), slot);
        if (ids.length) opts.owners = ids;
        else opts.owner = activeOwnerId();
      }
      return applySlotTexture(slot, tex, opts);
    }

    function readStore() {
      try {
        var j = JSON.parse(global.localStorage.getItem(TEX_KEY) || '{}');
        return (j && typeof j === 'object') ? j : {};
      } catch (e) { return {}; }
    }
    function writeStore(all) {
      try { global.localStorage.setItem(TEX_KEY, JSON.stringify(all)); } catch (e) {}
    }

    /* normLayer / encLayer 已提到 IIFE 顶层（纯函数，供探针直接测） */
    /* v1 = 单贴图；v2 = 图层栈；v3 = 多一张 baked（烘焙后的基础贴图）；
     * v4 = 再多一个 ops（编辑层栈：投射落位 / 笔迹的增量图）。
     * 旧配置必须能读，别为了省事只认新格式。 */
    function normCfg(raw) {
      var ops = (raw && Array.isArray(raw.ops)) ? raw.ops : [];
      if (!raw) return { v: 2, layers: [], baked: null, ops: ops };
      if (Array.isArray(raw.layers)) {
        var baked = null;
        if (raw.baked && (raw.baked.id || raw.baked.src)) {
          baked = {
            id: String(raw.baked.id || ''), name: String(raw.baked.name || ''),
            flipY: raw.baked.flipY !== false
          };
          /* 网页版没有资产库时烘焙图只能带 data URL，留在本次会话 */
          if (raw.baked.src) baked.src = String(raw.baked.src);
        }
        return { v: raw.v || 2, layers: raw.layers.map(normLayer).filter(Boolean), baked: baked, ops: ops };
      }
      if (raw.id || raw.name) return { v: 2, layers: [normLayer(raw)].filter(Boolean), baked: null, ops: ops };
      return { v: 2, layers: [], baked: null, ops: ops };
    }
    function encCfg(cfg, persist, opsDesc) {
      var ls = (cfg.layers || []).map(function (l) { return encLayer(l, persist); }).filter(Boolean);
      var b0 = cfg.baked;
      var baked = (b0 && (b0.id || (!persist && b0.src))) ? {
        id: String(b0.id || ''), name: String(b0.name || ''),
        flipY: b0.flipY !== false
      } : null;
      if (baked && !persist && b0.src) baked.src = String(b0.src);
      var ops = (opsDesc && opsDesc.length) ? opsDesc : null;
      if (!ls.length && !baked && !ops) return null;
      var out = { v: ops ? 4 : (baked ? 3 : 2), layers: ls, baked: baked };
      if (ops) out.ops = ops;
      return out;
    }

    /* 编辑层栈 → 配置里的 ops。返回 null 表示「这一槽的栈还没被本会话碰过」，
     * 写盘时要沿用旧记录里的 ops，不能当成空数组把用户的笔迹删掉。 */
    function collectOpsDesc(doc, slot) {
      if (!global.TexStack) return null;
      var rdy = opsReadyOf(doc);
      if (rdy[slot]) return global.TexStack.toDesc(doc, slot);
      if (global.TexStack.has(doc, slot)) return global.TexStack.toDesc(doc, slot);
      return null;
    }

    /* 大块像素落盘前先外置（blob-store：localStorage 只留 'blob:<id>' 存根）。
     * 外置不可用时原样内联 —— 宁可占，不丢。 */
    function packOps(opsDesc, persist) {
      if (!persist || !opsDesc) return opsDesc;
      var out = [];
      for (var i = 0; i < opsDesc.length; i++) {
        var d = opsDesc[i], o = {};
        for (var k in d) if (Object.prototype.hasOwnProperty.call(d, k)) o[k] = d[k];
        if (o.src && typeof blobPack === 'function') o.src = blobPack(o.src);
        out.push(o);
      }
      return out;
    }

    function cfgSig(cfg) {
      /* 只覆盖「需要重新解码贴图」的部分：图层 / 烘焙图 / 版本。
       * 不能 JSON.stringify(cfg)：ops 里是整张 PNG 的 data URL，同步路径上会卡死。
       * 也**不能**把 ops 算进签名：抬一次笔 ops 就变一次，签名跟着变会让每一笔之后
       * 都重跑 ensureSlot —— rec.layers 被换成新对象，下一帧 sameCompose 立刻失配，
       * 于是下一笔的第一帧又整图重算（橡皮 / 模糊拖动开头的顿感即来源于此）。
       * ops 由 TexStack 自己维护，外部改写走 rehydrate()，不靠这个签名。 */
      return JSON.stringify({ v: cfg.v, layers: cfg.layers, baked: cfg.baked });
    }

    function memOf(doc) {
      var m = sessionCfg.get(doc);
      if (!m) { m = Object.create(null); sessionCfg.set(doc, m); }
      return m;
    }
    function readCfg(doc, slot) {
      if (!doc) return { v: 2, layers: [], baked: null, ops: [] };
      var k = slotKeyOf(doc, slot);
      var mem = sessionCfg.get(doc);
      if (mem && mem[k]) return normCfg(mem[k]);
      var assetKey = doc.materials && doc.materials.textureConfigKey;
      if (!assetKey) return { v: 2, layers: [], baked: null, ops: [] };
      var all = readStore();
      var bag = all[assetKey];
      if (bag && bag[k]) return normCfg(bag[k]);
      return { v: 2, layers: [], baked: null, ops: [] };
    }
    /* 写配置：本会话快照一定更新；能落盘的（有资产 id 的层）同步写 localStorage。
     * 不落盘的层只留在 sessionCfg 里，和模型库「网页版本次会话有效」的语义一致。
     * ops（编辑层栈）只从 TexStack 取 —— 配置是它的镜像，不能反过来当真源。 */
    function writeCfg(doc, slot, cfg) {
      if (!doc) return;
      var k = slotKeyOf(doc, slot);
      var mem = memOf(doc);
      var full = encCfg(cfg, false, collectOpsDesc(doc, slot));
      if (full) mem[k] = full; else delete mem[k];
      var assetKey = doc.materials && doc.materials.textureConfigKey;
      if (!assetKey) return;
      var all = readStore();
      var m = (all[assetKey] && typeof all[assetKey] === 'object') ? all[assetKey] : {};
      var prev = (m[k] && typeof m[k] === 'object') ? m[k] : null;
      /* 栈还没被本会话碰过：沿用旧记录里的 ops，别用「空」覆盖掉用户的笔迹 */
      var desc = collectOpsDesc(doc, slot);
      if (desc === null) desc = (prev && Array.isArray(prev.ops)) ? prev.ops : null;
      var p = encCfg(cfg, true, packOps(desc, true));
      /* 兜底：ops 内联进 localStorage 会撑爆 5MB 配额（外置不可用的浏览器）。
       * 撞线就只落图层，ops 退回「本次会话有效」—— 宁少存，不要写坏整条记录。 */
      if (p) {
        var sz = 0;
        try { sz = JSON.stringify(p).length; } catch (e) { sz = 0; }
        if (sz > 1200 * 1024 && p.ops) {
          delete p.ops;
          p.v = p.baked ? 3 : 2;
          if (!p.layers || !p.layers.length) p = (p.baked ? p : null);
        }
      }
      if (p) m[k] = p; else delete m[k];
      if (Object.keys(m).length) all[assetKey] = m; else delete all[assetKey];
      writeStore(all);
    }
    /* 老资产把纹理配置按「槽名」存在同一个资产 key 下；
     * 现在改按材质稳定 id 存，打开时一次性搬过去，之后读写都不再猜名字，
     * 避免两个模型里有同名槽时读到同一条配置（跨模型串贴图的根因）。 */
    function migrateLegacy(doc) {
      if (!doc || !doc.materials) return 0;
      var assetKey = doc.materials.textureConfigKey;
      var names = doc.materials.slotNames || [];
      var ids = doc.materials.slotIds || [];
      if (!assetKey || !names.length) return 0;
      var all = readStore();
      var bag = all[assetKey];
      if (!bag || typeof bag !== 'object') return 0;
      var mem = sessionCfg.get(doc), moved = 0, dropped = 0;
      for (var i = 0; i < names.length; i++) {
        var id = ids[i], nm = names[i];
        if (!id || !nm || id === nm) continue;
        if (!bag[id] && bag[nm]) { bag[id] = bag[nm]; moved++; }
        if (mem && !mem[id] && mem[nm]) mem[id] = mem[nm];
        /* 双键收口：id 键已经有了，名字键就是历史上那份「旧图」。
         * 两个模块现在都先读 id，但把旧键留在库里，别的入口迟早再把它翻出来
         * （这正是「建模 App 里画好了、模型库看到旧图」的根因）。删掉才能收口。 */
        if (bag[id] && bag[nm]) { delete bag[nm]; dropped++; }
        if (mem && mem[id] && mem[nm]) delete mem[nm];
      }
      if (moved || dropped) writeStore(all);
      return moved + dropped;
    }
    /* 追加资产时把源材质的整份纹理配置搬到目标槽上：
     * 源 key 下可能还是「槽名」旧键，所以候选键由调用方按 id → 名字依次给。 */
    function adoptSlot(doc, destSlot, srcAssetKey, srcKeys) {
      if (!doc || !srcAssetKey) return false;
      var all = readStore();
      var bag = all[srcAssetKey];
      if (!bag) return false;
      var raw = null;
      (srcKeys || []).some(function (key) {
        if (key && bag[key]) { raw = bag[key]; return true; }
        return false;
      });
      if (!raw) return false;
      var k = slotKeyOf(doc, destSlot);
      memOf(doc)[k] = normCfg(raw);
      var assetKey = doc.materials && doc.materials.textureConfigKey;
      if (!assetKey) return true;
      var m = (all[assetKey] && typeof all[assetKey] === 'object') ? all[assetKey] : {};
      m[k] = raw;
      all[assetKey] = m;
      writeStore(all);
      return true;
    }
    /* 把一条槽的完整配置复制到新槽（对象独占槽迁移用）。
     * 新槽此前没有会话状态：连 ops（编辑层栈）一起复制，下一次 ensureSlot 会灌回 TexStack，
     * 迁移后视觉与迁移前一致；之后两边各自独立。 */
    function copySlot(doc, from, to) {
      if (!doc || from === to) return false;
      var cfg = readCfg(doc, from);
      var ops = (cfg && Array.isArray(cfg.ops)) ? cfg.ops : null;
      if (!(cfg && (cfg.baked || (cfg.layers && cfg.layers.length) || (ops && ops.length)))) return false;
      var k = slotKeyOf(doc, to);
      var mem = memOf(doc);
      var memCfg = encCfg(cfg, false, (ops && ops.length) ? ops : null);
      if (memCfg) mem[k] = memCfg; else delete mem[k];
      var assetKey = doc.materials && doc.materials.textureConfigKey;
      if (assetKey) {
        var all = readStore();
        var m = (all[assetKey] && typeof all[assetKey] === 'object') ? all[assetKey] : {};
        var p = encCfg(cfg, true, packOps((ops && ops.length) ? ops : null, true));
        if (p) m[k] = p; else delete m[k];
        if (Object.keys(m).length) all[assetKey] = m; else delete all[assetKey];
        writeStore(all);
      }
      /* 目标槽的编辑层栈还没灌过：清掉 ready 标记，让 refreshSlot 从配置补水 */
      var rdy = opsReadyOf(doc);
      delete rdy[to];
      return true;
    }

    function snapCfg(slot) {
      /* 快照**不含 ops**：混合配置的撤销只该管图层与烘焙图，
       * 笔迹 / 投射层有它们自己的 tex 历史条目。顺带也是性能问题 ——
       * ops 里是整张 PNG，混进快照等于每拖一次滑杆编码一遍所有笔迹。 */
      var cfg = readCfg(docOf(), slot);
      return JSON.stringify({ v: cfg.v, layers: cfg.layers, baked: cfg.baked });
    }

    /* ---------------- 图片解码 ---------------- */
    function loadImg(src) {
      return new Promise(function (res, rej) {
        var img = new Image();
        img.onload = function () { res(img); };
        img.onerror = function () { rej(new Error('贴图解码失败')); };
        img.src = src;
      });
    }
    /* 同一条 data URL / 同一张资产只解码一次：切换页签、拖滑杆都会反复要图 */
    function imgOnce(key, fn) {
      if (!imgCache[key]) {
        imgCache[key] = fn().catch(function () { return null; });
      }
      return imgCache[key];
    }
    function assetImg(id) {
      return imgOnce('a:' + id, async function () {
        var d = global.openagiDesktop;
        if (!(d && typeof d.assetRead === 'function')) throw new Error('网页版没有资产库');
        var r = await d.assetRead(id);
        if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
        return await loadImg(r.dataURL);
      });
    }
    function urlImg(url) {
      return imgOnce('u:' + url, function () { return loadImg(url); });
    }
    function layerImg(l) {
      if (l.id) return assetImg(l.id);
      if (l.src) return urlImg(l.src);
      return Promise.resolve(null);
    }
    function maskImg(m) {
      if (m.id) return assetImg(m.id);
      if (m.src) return urlImg(m.src);
      return Promise.resolve(null);
    }
    async function putImageAsset(dataURL, name) {
      var d = global.openagiDesktop;
      if (!(d && typeof d.assetPut === 'function')) return '';
      try {
        var res = await d.assetPut({
          kind: 'image', name: name || '纹理混合贴图',
          data: dataURL, source: '建模App-纹理混合'
        });
        var a = res && res.ok && res.asset;
        return (a && a.id) ? String(a.id) : '';
      } catch (e) { return ''; }
    }

    /* ---------------- 运行时缓存 ---------------- */
    var docCache = new WeakMap();
    function cacheOf(doc) {
      var c = docCache.get(doc);
      if (!c) { c = { slots: Object.create(null) }; docCache.set(doc, c); }
      return c;
    }
    function recOf(doc, slot) {
      var c = cacheOf(doc);
      var k = String(slot);
      var r = c.slots[k];
      if (!r) {
        r = c.slots[k] = {
          token: 0, ready: false, sig: '', layers: [], baked: null,
          baseUrl: '', baseImg: null, canvas: null, tex: null, texValid: false, raf: 0
        };
      }
      return r;
    }

    /* 可见的绘制层（TexStack ops 里 on !== false 的那些）。
     * 图层列表的眼睛只切这个开关：层还在栈里，只是不参与合成。
     * 判断「这一槽有没有东西可画」时一律用它，别用 has() —— has() 把
     * 隐藏层也算在内，会让「全部隐藏」的槽仍然去合成一张透明贴图。 */
    function visibleOps(doc, slot) {
      if (!global.TexStack) return [];
      var list = global.TexStack.ops(doc, slot) || [], out = [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].on !== false) out.push(list[i]);
      }
      return out;
    }

    /* 把配置里的 id 全部解码成运行时层。中途配置又变了（token++）就放弃这次结果，
     * 否则「先点的低清层」会覆盖后点的高清层。 */
    async function ensureSlot(slot, force) {
      var doc = docOf();
      if (!doc) return null;
      var cfg = readCfg(doc, slot);
      var rec = recOf(doc, slot);
      var sig = cfgSig(cfg);
      var baseUrl = ((doc.materials && doc.materials.slotMaps) || [])[slot] || '';
      if (!force && rec.ready && rec.sig === sig && rec.baseUrl === baseUrl) return rec;
      var my = ++rec.token;

      var oldById = Object.create(null);
      (rec.layers || []).forEach(function (l) { if (l.id && l.img && !oldById[l.id]) oldById[l.id] = l; });

      var layers = await Promise.all(cfg.layers.map(async function (l) {
        var old = l.id ? oldById[l.id] : null;
        var img = (old && old.img) ? old.img : await layerImg(l);
        var mask = null;
        if (l.mask) {
          var om = (old && old.mask && old.mask.id && old.mask.id === l.mask.id) ? old.mask : null;
          var mi = (om && om.img) ? om.img : await maskImg(l.mask);
          if (mi) {
            mask = {
              id: l.mask.id, name: l.mask.name, flipY: l.mask.flipY !== false,
              invert: !!l.mask.invert, img: mi
            };
          }
        }
        return {
          id: l.id, name: l.name, flipY: l.flipY !== false,
          visible: l.visible !== false,
          opacity: TB.clampNum(l.opacity, 0, 1), blend: l.blend || 'normal',
          img: img, mask: mask,
          kind: l.kind || '', islands: l.islands || []
        };
      }));

      var baked = null;
      if (cfg.baked && (cfg.baked.id || cfg.baked.src)) {
        var bKey = cfg.baked.id || cfg.baked.src;
        var ob = (rec.baked && (rec.baked.id || rec.baked.src) === bKey) ? rec.baked : null;
        var bi = (ob && ob.img) ? ob.img
          : (cfg.baked.id ? await assetImg(cfg.baked.id) : await urlImg(cfg.baked.src));
        if (bi) {
          baked = {
            id: cfg.baked.id, name: cfg.baked.name, flipY: cfg.baked.flipY !== false,
            src: cfg.baked.src, img: bi
          };
        }
      }

      var baseImg = rec.baseImg;
      if (baseUrl && (!rec.baseImg || rec.baseUrl !== baseUrl)) {
        baseImg = await urlImg(baseUrl);
      }

      if (my !== rec.token) return null;
      rec.layers = layers;
      rec.baked = baked;
      rec.baseImg = baseImg;
      rec.baseUrl = baseUrl;
      rec.sig = sig;
      rec.ready = true;
      /* v4 的 ops：灌进 TexStack（编辑层栈的唯一真源）。
       * 只在「这一槽还没灌过、栈也空着」时做 —— 用户在当前会话里已经推过层，
       * 说明栈比配置新，不能拿配置反向覆盖。 */
      await hydrateOps(doc, slot, cfg, rec);
      return rec;
    }

    async function hydrateOps(doc, slot, cfg, rec) {
      var rdy = opsReadyOf(doc);
      if (rdy[slot] === 1 || rdy[slot] === 2) return;   /* 已完成 / 正在灌 */
      if (!global.TexStack) { rdy[slot] = 1; return; }
      if (global.TexStack.has(doc, slot)) { rdy[slot] = 1; return; }
      var list0 = (cfg && cfg.ops) || [];
      if (!list0.length) { rdy[slot] = 1; return; }
      rdy[slot] = 2;
      ensureBlobRoot();
      /* 存根（'blob:<id>'）要靠 blob-store 的内存缓存才能同步还原，先等它载完 */
      if (typeof blobEnsure === 'function') { try { await blobEnsure(); } catch (e) {} }
      var list = [];
      for (var i = 0; i < list0.length; i++) {
        var d = list0[i];
        if (!d || !d.src) continue;
        /* 启动收集根可能没覆盖到这条（配置是后来写的 / 根注册得晚）：
         * 单条再去资产库要一次，别因为一个存根放弃整槽笔迹。 */
        var src = (typeof blobResolveAsync === 'function')
          ? await blobResolveAsync(d.src)
          : ((typeof blobResolve === 'function') ? blobResolve(d.src) : d.src);
        if (!src || (typeof blobIsStub === 'function' && blobIsStub(src))) continue;
        try {
          var im = await urlImg(src);
          var op = global.TexStack.fromDesc(d, im);
          if (op) list.push(op);
        } catch (e) { /* 单层解码失败不该毁掉整槽 */ }
      }
      if (!list.length) {
        /* 一层都没解出来（图丢了 / 存根还在但库读不到）：**不置 ready**。
         * 置了的话下一次写配置就会把 ops 当空数组删掉 —— 数据是救不回来的，
         * 至少要让它们留在配置里，等资产库恢复后还能再试。 */
        rdy[slot] = 0;
        return;
      }
      rdy[slot] = 1;
      global.TexStack.setOps(doc, slot, list);
      /* 灌进来的层要让合成重跑一次 */
      rec.sig = '';
    }

    /* ---------------- 合成 ---------------- */
    /* 绘画工作副本的底座是不是「底座 + 图层」的合成图。
     * 是的话工作副本里已经含图层像素：隐藏 / 删除图层后不能再把它当最终像素，
     * 否则颜色退不掉（真实症状：关掉头发那一层，视口里头发仍有颜色）。
     * 命中时一律回退到「底座 + 已提交笔迹」重新合成。 */
    function paintSeedComposed(slot) {
      return !!(ctx.paintSeedComposed && ctx.paintSeedComposed(slot));
    }

    function effectiveLayers(rec) {
      var out = [];
      var ls = rec.layers || [];
      for (var i = 0; i < ls.length; i++) {
        if (ls[i] && ls[i].img && ls[i].visible !== false &&
            TB.clampNum(ls[i].opacity, 0, 1) > 0) out.push(ls[i]);
      }
      return out;
    }

    function dropTex(rec) {
      rec.texValid = false;
      if (rec.tex) {
        if (UP) UP.untrack(rec.tex);
        try { rec.tex.dispose(); } catch (e) {}
        rec.tex = null;
      }
    }

    /* box 非空 = 只有这块像素变了（笔迹增量），按块上传；
     * 换画布 / 换纹理时整张重传。 */
    function ensureTex(rec, canvas, box) {
      if (rec.tex && rec.tex.image === canvas) {
        if (UP && box) UP.markDirty(rec.tex, box);
        else rec.tex.needsUpdate = true;
        return rec.tex;
      }
      dropTex(rec);
      var tex = new THREE.CanvasTexture(canvas);
      if ('encoding' in tex && THREE.sRGBEncoding != null) tex.encoding = THREE.sRGBEncoding;
      tex.anisotropy = 4;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.flipY = true;       /* 和 sharedTexture（TextureLoader 默认）保持一致 */
      tex.name = 'md-texmix-' + (rec.slotName || '');
      /* 标记成共享：重建材质时会 dispose 旧材质，不能把这张合成图一起销毁 */
      tex.userData.mdShared = true;
      rec.tex = tex;
      rec.texValid = true;
      if (UP) UP.track(tex); else tex.needsUpdate = true;
      return tex;
    }

    /* 没有混合层 / 烘焙图 / 笔迹时的视口口径：白模（白底 + 无贴图）。
     * 槽的可见内容只来自图层栈，导入时抽出的 slotMaps 不是编辑结果，
     * 不再作为「基础贴图」回挂。组件 / 节点自带表面（mdOwnSurface）跳过，
     * 否则流明头模的脸会被刷成白壳。 */
    function applyBase(slot) {
      var rec = recOf(docOf(), slot);
      dropTex(rec);
      /* 合成缓存作废：留着上一张合成图，保存时会把已经删掉的图层又烘回 GLB。 */
      rec.canvas = null;
      rec.composeState = null;
      rec.baseImg = null;
      rec.baseUrl = '';
      applySlot(slot, null, { skipOwnSurface: true, color: '#ffffff' });
    }

    /* 编辑层栈的合成结果。kinds 限定只回放某一类层：
     *   - 投射（project）属于「底座」，在混合层之下；
     *   - 笔迹（stroke）必须叠在混合层之上 —— 否则不透明贴图会把刚画的像素盖掉
     *     （2026-11-16：抬笔后笔迹消失就是这个顺序问题）。
     * 缓存键带上「底座的来源 + 地址 + 尺寸」—— 换图 / 撤销画笔之后底座变了，
     * 继续用旧合成图会把上一次的像素留在视口里。 */
    function editsFor(slot, doc, rec, kinds) {
      if (!global.TexStack || !visibleOps(doc, slot).length) return null;
      /* 编辑层栈的底座同样只认烘焙图：导入贴图不进图层口径。 */
      var base = (rec && rec.baked && rec.baked.img) || null;
      var key = base ? 'baked' : 'white';
      return global.TexStack.edited(doc, slot, { base: base, baseKey: key, kinds: kinds });
    }

    /* 这一槽里有没有橡皮笔迹：有就得走「透明笔迹层」合成，不能直接往合成图上打洞 */
    function strokesHasErase(doc, slot) {
      if (!global.TexStack) return false;
      var list = global.TexStack.ops(doc, slot) || [];
      for (var i = 0; i < list.length; i++) {
        var o = list[i];
        if (o && o.type === 'stroke' && o.mode === 'erase') return true;
      }
      return false;
    }

    /* 这一槽里有没有模糊笔迹：有就不能再用「工作副本当底座」的快路径，
     * 否则 blur 层回放时没有底座可糊（而且层会被跳过） */
    function opsHaveBlur(doc, slot) {
      if (!global.TexStack) return false;
      var list = global.TexStack.ops(doc, slot) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].on !== false && list[i].type === 'blur') return true;
      }
      return false;
    }

    /* 合成结果的状态快照：尺寸 / 底座对象 / 混合层对象与不透明度 / 已提交笔迹 rev。
     * 全都没变时，这一帧只需要把新增的笔迹补上去 —— 有混合层也不必从底座重画整张。 */
    function composeStateOf(sz, baseImg, eff, rev) {
      return {
        w: sz.w, h: sz.h, base: baseImg || null, rev: rev | 0,
        layers: (eff || []).slice(), opacs: (eff || []).map(function (l) { return l.opacity; })
      };
    }
    function sameCompose(s, sz, baseImg, eff, rev) {
      if (!s || s.w !== sz.w || s.h !== sz.h || s.base !== (baseImg || null) || s.rev !== (rev | 0)) return false;
      if (s.layers.length !== (eff || []).length) return false;
      for (var i = 0; i < s.layers.length; i++) {
        if (s.layers[i] !== eff[i] || s.opacs[i] !== eff[i].opacity) return false;
      }
      return true;
    }
    /* 画布坐标的脏块 → 目标画布坐标（两边尺寸可能不同，例如笔迹 2048、合成 1024） */
    function scaleBox(b, sw, sh, dw, dh) {
      if (!b || !sw || !sh || !dw || !dh) return null;
      var x0 = Math.max(0, Math.floor(b.x * dw / sw));
      var y0 = Math.max(0, Math.floor(b.y * dh / sh));
      var x1 = Math.min(dw, Math.ceil((b.x + b.w) * dw / sw));
      var y1 = Math.min(dh, Math.ceil((b.y + b.h) * dh / sh));
      if (!(x1 > x0 && y1 > y0)) return null;
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    /* 把「底座 + 混合层 + 笔迹」写成一张画布并挂到材质上。
     * 顺序是固定的：底座 → 混合层（TB.compose）→ 已提交的笔迹 / 模糊层 → 正在画的这一笔。
     * 笔迹必须在混合层之上；放到下面就会被不透明贴图整片盖住。 */
    /* 整图重算次数：性能基准用它判断「拖动时是否还在整张合成」。
     * 增量合成不计入 —— 它的成本是笔刷包围盒，与整图不是一个量级。 */
    var composeN = 0;
    var bakeN = 0;      /* 保存时自动烘焙的次数（探针 / 基准用） */
    var liveN = 0;      /* 只重算笔刷脏块的增量合成次数（性能基准对照 composeN） */

    /* 底座 + 混合层的缓存（不含任何笔迹）。
     * TB.compose 会把所有图层按混合模式重混一遍，2048² 下每帧一次就是拖动卡顿的主因；
     * 擦除 / 模糊笔每帧只需要从这张缓存里抠出脏块重贴，图层与底座都不用再动。 */
    function underlayFor(rec, sz, baseImg, eff) {
      eff = eff || [];
      var same = !!rec.underCv && rec.underCv.width === sz.w && rec.underCv.height === sz.h &&
        rec.underBase === (baseImg || null) &&
        !!rec.underLayers && rec.underLayers.length === eff.length;
      if (same) {
        for (var i = 0; i < eff.length; i++) {
          if (rec.underLayers[i] !== eff[i] || rec.underOpacs[i] !== eff[i].opacity) {
            same = false;
            break;
          }
        }
      }
      if (!same) {
        if (!rec.underCv) rec.underCv = document.createElement('canvas');
        rec.underCv = TB.compose({
          w: sz.w, h: sz.h, baseImg: baseImg, layers: eff,
          canvas: rec.underCv, baseFlipY: true, baseColor: '#ffffff'
        });
        rec.underBase = baseImg || null;
        rec.underLayers = eff.slice();
        rec.underOpacs = eff.map(function (l) { return l.opacity; });
      }
      return rec.underCv;
    }

    function committedBlurOps(doc, slot) {
      if (!global.TexStack) return [];
      var list = global.TexStack.ops(doc, slot) || [], out = [];
      for (var i = 0; i < list.length; i++) {
        var o = list[i];
        if (o && o.on !== false && o.type === 'blur') out.push(o);
      }
      return out;
    }

    /* 擦除 / 模糊笔的增量合成：只重算笔刷脏块。
     * 顺序与整图重算保持一致：
     *   底座 + 混合层（缓存） → 笔迹层（含这一笔） → 已提交的模糊层 → 这一笔的模糊
     * 橡皮必须打在单独的笔迹层上（直接 destination-out 合成图会把底座擦出透明洞），
     * 这也是原来整图重算的做法，只是这里把「整张」换成了脏块。 */
    function composeLiveBox(doc, slot, rec, inkBox, ink, hasStrokes) {
      var cv = rec.canvas;
      if (!cv || !rec.underCv || !cv.width) return null;
      var bx = scaleBox(inkBox, ink.canvas.width, ink.canvas.height, cv.width, cv.height);
      if (!bx || !(bx.w > 0 && bx.h > 0)) return null;
      var g = cv.getContext('2d');
      g.save();
      g.beginPath();
      g.rect(bx.x, bx.y, bx.w, bx.h);
      g.clip();
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      g.clearRect(bx.x, bx.y, bx.w, bx.h);
      g.drawImage(rec.underCv, bx.x, bx.y, bx.w, bx.h, bx.x, bx.y, bx.w, bx.h);

      if (hasStrokes || ink.type === 'stroke') {
        var lc = rec.inkCv;
        if (!lc) lc = rec.inkCv = document.createElement('canvas');
        if (lc.width !== cv.width) lc.width = cv.width;
        if (lc.height !== cv.height) lc.height = cv.height;
        var l2 = lc.getContext('2d');
        l2.save();
        l2.beginPath();
        l2.rect(bx.x, bx.y, bx.w, bx.h);
        l2.clip();
        l2.globalAlpha = 1;
        l2.globalCompositeOperation = 'source-over';
        l2.clearRect(bx.x, bx.y, bx.w, bx.h);
        if (hasStrokes) global.TexStack.overlay(lc, doc, slot, ['stroke']);
        if (ink.type === 'stroke') {
          /* 正在画的这一笔整笔重贴一次：脏块之外没有新像素，脏块之内要的是
           * 「提交层 + 这一笔」的完整结果，只贴增量会让半透明笔叠加两次。 */
          l2.globalCompositeOperation = ink.mode === 'erase' ? 'destination-out' : 'source-over';
          l2.drawImage(ink.canvas, 0, 0, lc.width, lc.height);
          l2.globalCompositeOperation = 'source-over';
        }
        l2.restore();
        g.drawImage(lc, bx.x, bx.y, bx.w, bx.h, bx.x, bx.y, bx.w, bx.h);
      }
      g.restore();

      /* 模糊层在笔迹之后作用在合成结果上（与整图重算同序），只写回脏块 */
      if (hasStrokes) {
        var blurs = committedBlurOps(doc, slot);
        for (var bi = 0; bi < blurs.length; bi++) {
          global.TexStack.blurMasked(cv, blurs[bi].canvas, blurs[bi].radius || 0, bx);
        }
      }
      if (ink.type === 'blur') global.TexStack.blurMasked(cv, ink.canvas, ink.radius || 0, bx);
      return bx;
    }

    function composeOnto(doc, slot, rec, baseImg, eff, ink) {
      var sz = TB.mixSize({ baseImg: baseImg, layers: eff || [] }, MAX_SIDE);
      /* 只有笔迹、没有底座/混合层时，尺寸要跟笔迹画布一致（工作副本 2048），
       * 不能落到 mixSize 的 1024 默认值 —— 否则笔迹被缩小后再贴回 UV。 */
      if (!sz || ((!baseImg || !baseImg.width) && !(eff && eff.length))) {
        var ops = (global.TexStack && global.TexStack.ops(doc, slot)) || [];
        for (var i = 0; i < ops.length; i++) {
          var c0 = ops[i] && ops[i].canvas;
          if (c0 && c0.width) { sz = { w: c0.width, h: c0.height }; break; }
        }
      }
      if (!rec.canvas) rec.canvas = document.createElement('canvas');
      var hasStrokes = !!(global.TexStack && global.TexStack.has(doc, slot));
      var hasInk = !!(ink && ink.canvas && ink.canvas.width);
      var blurInk = !!(hasInk && ink.type === 'blur');
      var strokeInk = hasInk && !blurInk;
      /* 橡皮（erase）必须在**单独的透明笔迹层**上打洞，再整层盖回去 ——
       * 直接 destination-out 到合成图上会把底座一起擦出透明洞（视口变黑）。
       * 模糊层（blur）相反：它必须对「已经合成好的结果」做，所以永远直接作用在 cv 上。 */
      var erase = (strokeInk && ink.mode === 'erase') || strokesHasErase(doc, slot);
      var rev = hasStrokes ? global.TexStack.rev(doc, slot) : 0;
      var inkBox = (ink && ink.box) || null;

      /* 增量合成：底座 / 混合层 / 已提交笔迹都没变，只有这一笔在长。
       * 只把 ink 的脏块盖到上一帧的结果上 —— 与整图重算逐像素一致，
       * 因为这块以外 rec.canvas 的内容本来就没有变。 */
      if (inkBox && strokeInk && !erase && rec.canvas.width === sz.w && rec.canvas.height === sz.h &&
          sameCompose(rec.composeState, sz, baseImg, eff, rev)) {
        var cvI = rec.canvas;
        var bx = scaleBox(inkBox, ink.canvas.width, ink.canvas.height, cvI.width, cvI.height);
        if (bx) {
          liveN++;
          var gi = cvI.getContext('2d');
          var kx = ink.canvas.width / cvI.width, ky = ink.canvas.height / cvI.height;
          gi.globalAlpha = 1;
          gi.globalCompositeOperation = 'source-over';
          gi.drawImage(ink.canvas, bx.x * kx, bx.y * ky, bx.w * kx, bx.h * ky,
            bx.x, bx.y, bx.w, bx.h);
          rec.slotName = slotKeyOf(doc, slot);
          applySlot(slot, ensureTex(rec, cvI, bx));
          return;
        }
      }

      /* 擦除 / 模糊笔：只重算笔刷脏块。
       * 这两种笔都不能像普通笔那样直接往上一帧的结果上盖 ——
       * 橡皮要从笔迹层里抠洞，模糊要重新糊「底座 + 笔迹」，所以脏块内的像素
       * 必须按完整顺序重建；块外没有变化，保持上一帧即可。
       * 之前的实现是每帧整图重算（2048² 的图层混合 + 全图 filter），这就是卡顿来源。 */
      if (inkBox && (erase || blurInk) && rec.canvas.width === sz.w && rec.canvas.height === sz.h &&
          sameCompose(rec.composeState, sz, baseImg, eff, rev)) {
        var bxB = composeLiveBox(doc, slot, rec, inkBox, ink, hasStrokes);
        if (bxB) {
          liveN++;
          rec.slotName = slotKeyOf(doc, slot);
          applySlot(slot, ensureTex(rec, rec.canvas, bxB));
          return;
        }
      }

      /* 整图重算：底座 + 混合层用缓存（underlayFor），只补一次笔迹 / 模糊层。
       * 不带正在画的这一笔时，这一趟只在「状态变了」时发生，不在拖动中发生。 */
      var under = underlayFor(rec, sz, baseImg, eff);
      var cv = rec.canvas;
      if (cv.width !== sz.w) cv.width = sz.w;
      if (cv.height !== sz.h) cv.height = sz.h;
      var gc = cv.getContext('2d');
      gc.setTransform(1, 0, 0, 1, 0, 0);
      gc.globalAlpha = 1;
      gc.globalCompositeOperation = 'source-over';
      gc.clearRect(0, 0, cv.width, cv.height);
      gc.drawImage(under, 0, 0, cv.width, cv.height);
      composeN++;
      if (hasStrokes || hasInk) {
        if (erase) {
          var lc = rec.inkCv;
          if (!lc) lc = rec.inkCv = document.createElement('canvas');
          if (lc.width !== cv.width) lc.width = cv.width;
          if (lc.height !== cv.height) lc.height = cv.height;
          var l2 = lc.getContext('2d');
          l2.setTransform(1, 0, 0, 1, 0, 0);
          l2.globalAlpha = 1;
          l2.globalCompositeOperation = 'source-over';
          l2.clearRect(0, 0, lc.width, lc.height);
          if (hasStrokes) global.TexStack.overlay(lc, doc, slot, ['stroke']);
          if (strokeInk) {
            l2.globalCompositeOperation = ink.mode === 'erase' ? 'destination-out' : 'source-over';
            l2.drawImage(ink.canvas, 0, 0, lc.width, lc.height);
            l2.globalCompositeOperation = 'source-over';
          }
          var c3 = cv.getContext('2d');
          c3.globalAlpha = 1;
          c3.globalCompositeOperation = 'source-over';
          c3.drawImage(lc, 0, 0);
          /* 模糊层排在笔迹之后（只在「橡皮 + 模糊」混用时顺序才会略偏） */
          if (hasStrokes) global.TexStack.overlay(cv, doc, slot, ['blur']);
        } else {
          if (hasStrokes) global.TexStack.overlay(cv, doc, slot, ['stroke', 'blur']);
          if (strokeInk) {
            var c2 = cv.getContext('2d');
            c2.globalAlpha = 1;
            c2.globalCompositeOperation = 'source-over';
            c2.drawImage(ink.canvas, 0, 0, cv.width, cv.height);
          }
        }
        if (blurInk) global.TexStack.blurMasked(cv, ink.canvas, ink.radius || 0);
      }
      rec.slotName = slotKeyOf(doc, slot);
      /* 整图重算完成后的快照：下一帧若只有 ink 增长，就走上面的增量分支 */
      rec.composeState = composeStateOf(sz, baseImg, eff, rev);
      var tex = ensureTex(rec, cv, null);
      applySlot(slot, tex);
    }

    /* 合成用的底座：只有「投射层」（用户内容）和烘焙图（调用方另算）。
     * 导入时抽出的 slotMaps / 材质实图不再垫在下面 —— 它们不是图层，
     * 垫进来会让「零图层」也显示贴图颜色。 */
    function baseFor(slot, doc, rec) {
      var proj = editsFor(slot, doc, rec, ['project']);
      if (proj) return proj;
      return null;
    }

    /* 工作副本直接当合成图：**不能再回放层栈**。
     * 工作副本里已经是「底座 ⊕ 全部已提交层 ⊕ 这一笔」的像素，再叠一次同样的
     * 笔迹会让半透明笔变深（抬笔瞬间颜色变重，层越多越明显）。
     * 上传量按「新增的那一层」回算：同一张工作副本、层栈只追加了一笔时，
     * 变化的只有这一笔的 bbox，不需要把 2048² 整张再传一遍。 */
    function adoptPaintCanvas(doc, slot, rec, src, liveInk) {
      var rev = (global.TexStack && global.TexStack.has(doc, slot)) ? global.TexStack.rev(doc, slot) : 0;
      /* 同一张工作副本 + 同一版层栈 + 没有正在画的这一笔：视口里已经是它，不拷贝也不上传 */
      if (!liveInk && rec.canvas && rec.pcRef === src && rec.pcRev === rev) {
        if (rec.tex) applySlot(slot, rec.tex);
        else applySlot(slot, ensureTex(rec, rec.canvas, null));
        return;
      }
      var cv = rec.canvas;
      if (!cv) cv = rec.canvas = document.createElement('canvas');
      var box = null;
      if (!liveInk && rec.pcRef === src && cv.width === src.width && cv.height === src.height &&
          rev === (rec.pcRev | 0) + 1 && global.TexStack) {
        var ops = global.TexStack.ops(doc, slot);
        var last = ops[ops.length - 1];
        /* 只有「追加一笔笔迹」能用 bbox 增量：投射层进的是底座，不在工作副本里 */
        if (last && last.type === 'stroke' && last.bbox) {
          box = scaleBox(last.bbox, src.width, src.height, cv.width, cv.height);
        }
      }
      if (cv.width !== src.width) cv.width = src.width;
      if (cv.height !== src.height) cv.height = src.height;
      var g = cv.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      /* 先清再画：只处理 bbox，其余像素保持上次采纳的结果。
       * 不能用 'copy'：它对源矩形之外的整张画布也会生效（实测会把画面清空）；
       * 也不能只画不清：橡皮留下的透明像素会盖不掉旧笔迹。 */
      if (box) {
        g.clearRect(box.x, box.y, box.w, box.h);
        g.drawImage(src, box.x, box.y, box.w, box.h, box.x, box.y, box.w, box.h);
      } else {
        g.clearRect(0, 0, cv.width, cv.height);
        g.drawImage(src, 0, 0);
      }
      rec.pcRef = src;
      rec.pcRev = rev;
      /* 合成图的来源不再是「底座 + 层栈」的组合：下次改层必须整图重算，
       * 不能走 composeOnto 的增量分支（那块像素的来源已经对不上了） */
      rec.composeState = null;
      composeN++;
      rec.slotName = slotKeyOf(doc, slot);
      applySlot(slot, ensureTex(rec, cv, box));
    }

    function composeAndApply(slot) {
      var doc = docOf();
      if (!doc) return;
      var rec = recOf(doc, slot);
      var pc = paintCanvasFor ? paintCanvasFor(slot) : null;
      var eff = effectiveLayers(rec);
      var hasOps = visibleOps(doc, slot).length > 0;
      var ink = paintInkFor ? paintInkFor(slot) : null;
      var blur = !!(ink && ink.type === 'blur') || opsHaveBlur(doc, slot);
      /* 边画边看：没有混合层时，材质上直接挂绘画工作副本就够了 ——
       * 笔尖每落一次只改那张画布，纹理自己 needsUpdate；每帧再整张重合成
       * （2048² 拷贝 + 新纹理上传）会把拖动手感拖垮。抬笔后 ink 归 null，
       * 再走下面的正常合成。模糊笔也一样：工作副本里已经做了局部模糊。 */
      var ptex = paintTexFor ? paintTexFor(slot) : null;
      var seedComposed = paintSeedComposed(slot);
      if (!eff.length && ptex && ink && !seedComposed) { applySlot(slot, ptex); return; }
      /* 没有混合层时，绘画工作副本就是最终像素（底座 ⊕ 已提交层 ⊕ 这一笔）。
       * 抬笔后 ink 归 null，这里把它当成成品直接采纳 —— 回放层栈会把同一批笔迹
       * 再叠一遍（橡皮还会多擦一次），所以走 adoptPaintCanvas 而不是 composeOnto。
       * 模糊例外：blur 层要作用在「底座 + 混合层」的结果上，工作副本里没有
       * 混合层，不能拿它当底座，否则糊出来的是底座颜色。 */
      if (!eff.length && pc && !blur && !seedComposed) { adoptPaintCanvas(doc, slot, rec, pc, !!ink); return; }
      var baked = (rec.baked && rec.baked.img) || null;
      if (!eff.length && !baked && !hasOps && !ink) { applyBase(slot); return; }
      /* 底座只取「投射」层：笔迹由 composeOnto 叠在混合层之上 */
      var baseImg = baked || baseFor(slot, doc, rec);
      composeOnto(doc, slot, rec, baseImg, eff, ink);
    }

    /* 编辑层栈落盘：栈的 rev 变了就写一次配置（v4）。
     * 触发点是「合成之后」而不是「推层那一刻」—— 推层在绘画 / 投射两条同步路径上，
     * 那里 toDataURL 会把落笔手感拖垮；这里已经在 rAF 里，一次编码换一次持久化。 */
    function persistOps(doc, slot) {
      if (!global.TexStack) return;
      var assetKey = doc.materials && doc.materials.textureConfigKey;
      if (!assetKey) return;      /* 还没保存过：没有 key 可以挂，落盘是无处可写 */
      var rec = recOf(doc, slot);
      var rv = global.TexStack.rev(doc, slot);
      if (rec.opsRev === rv) return;
      /* 新笔迹的像素还在异步编码（OffscreenCanvas → data URL）。
       * 这时候写配置会拿到「没有 src」的层，等于把这一笔从存档里删掉：
       * 等编完再写，期间不占用主线程。 */
      if (global.TexStack.pendingSrc(doc, slot) > 0) {
        if (!rec.opsEnc) {
          rec.opsEnc = true;
          global.TexStack.ensureSrc(doc, slot).then(function () {
            rec.opsEnc = false;
            if (st.doc === doc) persistOps(doc, slot);
          }).catch(function () { rec.opsEnc = false; });
        }
        return;
      }
      rec.opsRev = rv;
      writeCfg(doc, slot, readCfg(doc, slot));
      /* 图层列表里新增 / 删除绘制层后要跟着变；列表没显示时跳过，
       * 切回「图层」页签时 setPaintTab 会再画一次。 */
      if (uiReady && box && box.offsetHeight > 0) renderUi();
    }

    function pump(slot) {
      var doc = docOf();
      if (!doc) return;
      var rec = recOf(doc, slot);
      var sig = cfgSig(readCfg(doc, slot));
      var baseUrl = ((doc.materials && doc.materials.slotMaps) || [])[slot] || '';
      /* 基础贴图也可能变（撤销画笔 / 换图）：变了就得重新解码，
       * 不能拿旧的 rec.baseImg 继续合成。 */
      if (rec.ready && rec.sig === sig && rec.baseUrl === baseUrl) {
        composeAndApply(slot);
        persistOps(doc, slot);
        return;
      }
      ensureSlot(slot, false).then(function (r) {
        if (!r || st.doc !== doc) return;
        composeAndApply(slot);
        persistOps(doc, slot);
        if (uiReady) renderUi();
      }).catch(function () {});
    }

    /* 拖滑杆 / 画笔每帧都会来：合并到一帧一次，留最后一次的值就够 */
    function schedule(slot) {
      var doc = docOf();
      if (!doc) return;
      slot = Math.max(0, Math.min(slotCount(doc) - 1, Number(slot) || 0));
      var rec = recOf(doc, slot);
      if (rec.raf) return;
      rec.raf = requestAnimationFrame(function () {
        rec.raf = 0;
        pump(slot);
      });
    }

    /* 单槽刷新。返回 Promise 的语义：调用方（基准 / 探针）要等「层解码 + 合成完成」
     * 再测性能，不能假设贴图解码是同步的。 */
    function refreshSlot(slot, force) {
      var doc = docOf();
      if (!doc) return Promise.resolve(0);
      var cfg = readCfg(doc, slot);
      var rec = recOf(doc, slot);
      /* 编辑层栈也算「有东西要合成」：没有混合层时它是唯一让视口更新的路径。
       * 全部被眼睛关掉的绘制层不算。 */
      var hasEdits = visibleOps(doc, slot).length > 0;
      var idle = !(cfg.layers.length || cfg.baked || hasEdits);
      if (idle) {
        /* 零图层口径：白模。不要等 rec.texValid —— 打开一个带导入贴图的模型，
         * 视口也必须直接是白底，而不是先显示资产贴图再等第一次操作。 */
        applyBase(slot);
        /* 签名口径必须和 ensureSlot 一致：这里曾经用 JSON.stringify(cfg)，
         * 格式不同 → 下一次 pump 必然失配，白模槽每次落笔都白跑一趟解码。 */
        rec.ready = true; rec.sig = cfgSig(cfg);
        return Promise.resolve(0);
      }
      return ensureSlot(slot, force).then(function (r) {
        if (!r || st.doc !== doc) return 0;
        composeAndApply(slot);
        if (uiReady) renderUi();
        return 1;
      }).catch(function (e) {
        setStatus('材质图层：' + ((e && e.message) || e), true);
        return 0;
      });
    }

    function refresh() {
      var doc = docOf();
      if (!doc) { if (uiReady) renderUi(); return; }
      var n = slotCount(doc);
      if (curSlot >= n) curSlot = n - 1;
      for (var i = 0; i < n; i++) refreshSlot(i, false);
      if (uiReady) renderUi();
    }

    /* 合成纹理：材质重建时 makeMaterials 先问这里，避免「重建后混合没了」 */
    function texFor(slot, nodeId) {
      var doc = docOf();
      if (!doc) return null;
      if (!ownsSlot(doc, slot, nodeId)) return null;
      var rec = recOf(doc, slot);
      return (rec && rec.texValid && rec.tex) ? rec.tex : null;
    }
    /* 这一槽有没有「用户可见内容」：可见混合层 / 烘焙图 / 笔迹。
     * 视口白模与导出都按它判断 —— 没有内容就导出白底，不再回落到导入贴图。 */
    function hasContent(slot, nodeId) {
      var doc = docOf();
      if (!doc) return false;
      if (!ownsSlot(doc, slot, nodeId)) return false;
      var cfg = readCfg(doc, slot);
      if (cfg.baked) return true;
      if (visibleOps(doc, slot).length) return true;
      var ls = cfg.layers || [];
      for (var i = 0; i < ls.length; i++) {
        var l = ls[i];
        if (!l || l.visible === false) continue;
        if (l.opacity != null && !(Number(l.opacity) > 0)) continue;
        return true;
      }
      return false;
    }
    /* 绘画工作区的底图：只有「烘焙图」是用户内容。
     * 导入贴图（slotMaps）不再是底座 —— 否则零图层时起笔会把整张贴图带出来，
     * 与「零图层 = 白模」的口径相反。 */
    function baseImageFor(slot) {
      var doc = docOf();
      if (!doc) return null;
      var rec = recOf(doc, slot);
      return (rec.baked && rec.baked.img) || null;
    }

    /* 上一轮「固化为底图」留下的底图（没有就是 null）。
     * 保存 / 导出时用它作为合成底座，不再叠加导入贴图。 */
    function bakedImageFor(slot) {
      var doc = docOf();
      if (!doc) return null;
      var rec = recOf(doc, slot);
      return (rec.baked && rec.baked.img) || null;
    }

    /* ---------------- 历史补丁 ---------------- */
    function pushMixHistory(slot, before, after, label) {
      if (!before || !after || before === after) return false;
      var entry = {
        mix: { key: slotKeyOf(docOf(), slot), before: before, after: after },
        label: label || '纹理混合',
        bytes: (before.length + after.length) * 2
      };
      st.history.undo.push(entry);
      st.history.redo = [];
      while (st.history.undo.length > 1 && totalBytes() > HISTORY_BUDGET) st.history.undo.shift();
      syncBytes();
      updateChrome();
      return true;
    }

    /* 撤销 / 重做混配置：按槽名回写配置，再从配置重新解码合成 */
    function applyPatch(patch, side) {
      var doc = docOf();
      if (!doc || !patch) return;
      var key = String(patch.key || '');
      var slot = slotIndexOf(doc, key);
      if (slot < 0) return;
      var json = patch[side] || '';
      var cfg;
      try { cfg = json ? normCfg(JSON.parse(json)) : { v: 2, layers: [], baked: null }; }
      catch (e) { return; }
      writeCfg(doc, slot, cfg);
      refreshSlot(slot, true);
      curSlot = slot;
      if (uiReady) renderUi();
    }

    /* 保存时补上资产 id：把本会话攒下的配置迁到正式 key，不然关掉页面就丢 */
    function rekey(doc, newKey) {
      if (!doc || !newKey) return;
      var mem = sessionCfg.get(doc);
      if (!mem) return;
      var all = readStore();
      var m = (all[newKey] && typeof all[newKey] === 'object') ? all[newKey] : {};
      Object.keys(mem).forEach(function (k) {
        var n0 = normCfg(mem[k]);
        var p = encCfg(n0, true, packOps((n0.ops && n0.ops.length) ? n0.ops : null, true));
        if (p) m[k] = p; else delete m[k];
      });
      if (Object.keys(m).length) all[newKey] = m; else delete all[newKey];
      writeStore(all);
    }

    /* ---------------- 工具箱 UI ---------------- */
    function mkBtn(text, title, fn, cls) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      if (title) b.title = title;
      b.className = 'md-mix-mini' + (cls ? ' ' + cls : '');
      b.onclick = fn;
      return b;
    }

    function thumbOfLayer(l, size) {
      if (!l || !l.img || !l.img.width) return null;
      var cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      var c2 = cv.getContext('2d');
      c2.fillStyle = '#0a0b0e';
      c2.fillRect(0, 0, size, size);
      var sc = Math.max(size / l.img.width, size / l.img.height);
      var w = l.img.width * sc, h = l.img.height * sc;
      c2.drawImage(l.img, (size - w) / 2, (size - h) / 2, w, h);
      return cv;
    }

    function rebuildSlot(slot, before, label) {
      var after = snapCfg(slot);
      if (before) pushMixHistory(slot, before, after, label);
      refreshSlot(slot, true);
      schedule(slot);
    }

    /* opts.flipY === false 表示这张图按 glTF 原生朝向（v=0 在图片顶部）存，
     * 合成时会先翻一次再叠；建模 App 拉回 Tripo 贴图走的就是这条。
     * opts.mask = 遮罩图 dataURL：一并入资产库并挂到这一层（白=显示、黑/透明=隐藏），
     * 落盘时只存遮罩 id，重开仍能还原。 */
    function addLayerAsset(slot, dataURL, name, opts) {
      var doc = docOf();
      if (!doc) return Promise.resolve(false);
      var cfg = readCfg(doc, slot);
      if (cfg.layers.length >= LIMIT) { setStatus('材质图层：一个材质槽最多 ' + LIMIT + ' 层', true); return Promise.resolve(false); }
      var before = snapCfg(slot);
      var maskUrl = (opts && typeof opts.mask === 'string') ? opts.mask : '';
      var maskName = (opts && opts.maskName) || ((name || '贴图') + ' 遮罩');
      return putImageAsset(dataURL, name).then(function (id) {
        var maskP = maskUrl ? putImageAsset(maskUrl, maskName) : Promise.resolve('');
        return maskP.then(function (mid) {
          var layer = {
            id: id, name: name || '贴图', flipY: !(opts && opts.flipY === false),
            visible: true, opacity: 1, blend: 'normal',
            src: id ? '' : dataURL
          };
          /* 遮罩和手绘遮罩同一套约定（画布 y=0 在上，flipY:true） */
          if (maskUrl) {
            layer.mask = { id: mid || '', name: maskName, flipY: true, invert: false };
            if (!mid) layer.mask.src = maskUrl;
          }
          cfg.layers.push(layer);
          writeCfg(doc, slot, cfg);
          rebuildSlot(slot, before, '添加混合层');
          if (uiReady) renderUi();
          setStatus('材质图层：已叠加「' + (name || '贴图') + '」' + (maskUrl ? '（带遮罩）' : '') +
            (id ? '' : '（网页版：本次会话内有效）'));
          return true;
        });
      });
    }

    function setMaskAsset(slot, idx, dataURL, name) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      var before = snapCfg(slot);
      return putImageAsset(dataURL, name || '遮罩').then(function (id) {
        l.mask = {
          id: id, name: name || '遮罩', flipY: true, invert: false,
          src: id ? '' : dataURL
        };
        writeCfg(doc, slot, cfg);
        rebuildSlot(slot, before, '设置遮罩');
        if (uiReady) renderUi();
        setStatus('材质图层：遮罩已设置（白色显示、黑色隐藏）');
      });
    }

    function readFileAsDataURL(file) {
      return new Promise(function (res) {
        var rd = new FileReader();
        rd.onload = function () { res(String(rd.result || '')); };
        rd.onerror = function () { res(''); };
        rd.readAsDataURL(file);
      });
    }

    function pickFiles(multi, cb) {
      if (!fileInput) {
        fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/png,image/jpeg,image/webp';
        fileInput.style.display = 'none';
        document.body.appendChild(fileInput);
      }
      fileInput.multiple = !!multi;
      fileInput.value = '';
      fileInput.onchange = function () {
        var files = Array.prototype.slice.call(fileInput.files || []);
        if (!files.length) return;
        if (!multi) files = files.slice(0, 1);
        Promise.all(files.map(readFileAsDataURL)).then(function (urls) {
          var chain = Promise.resolve();
          urls.forEach(function (url, i) {
            if (!url) return;
            chain = chain.then(function () { return cb(url, files[i].name); });
          });
          return chain;
        }).catch(function (e) {
          setStatus('材质图层：' + ((e && e.message) || e), true);
        });
        fileInput.value = '';
      };
      fileInput.click();
    }

    /* ---------------- 资产库选图 / 烘焙 / 手绘遮罩 ----------------
     * 这三件事都只在建模 App 里做，但写回的还是同一份配置：
     * 图库选图 = 直接记资产 id（不重复上传）；烘焙 = 把合成图存成新资产并写 baked；
     * 手绘遮罩 = 画一张黑白图，存资产后写进层的 mask。 */
    function escHtml(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }

    function addLayerFromAsset(slot, a) {
      var doc = docOf();
      if (!doc || !a || !a.id) return;
      var cfg = readCfg(doc, slot);
      if (cfg.layers.length >= LIMIT) { setStatus('材质图层：一个材质槽最多 ' + LIMIT + ' 层', true); return; }
      var before = snapCfg(slot);
      cfg.layers.push({
        id: String(a.id), name: a.name || '贴图', flipY: true, visible: true, opacity: 1, blend: 'normal'
      });
      writeCfg(doc, slot, cfg);
      rebuildSlot(slot, before, '添加混合层');
      if (uiReady) renderUi();
      setStatus('材质图层：已叠加「' + (a.name || '贴图') + '」');
    }

    function setMaskFromAsset(slot, idx, a) {
      var doc = docOf();
      if (!doc || !a || !a.id) return;
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      var before = snapCfg(slot);
      l.mask = { id: String(a.id), name: a.name || '遮罩', flipY: true, invert: false };
      writeCfg(doc, slot, cfg);
      rebuildSlot(slot, before, '设置遮罩');
      if (uiReady) renderUi();
      setStatus('材质图层：遮罩已设置（白色显示、黑色隐藏）');
    }

    var gallery = null;
    function closeGallery() {
      if (gallery && gallery.parentNode) gallery.parentNode.removeChild(gallery);
      gallery = null;
    }
    /* mode = 'layer' | 'mask'；mask 还要带层下标 */
    function openGallery(mode, slot, idx) {
      var d = global.openagiDesktop;
      if (!(d && typeof d.assetList === 'function')) {
        pickFiles(false, function (url, name) {
          if (mode === 'mask') return setMaskAsset(slot, idx, url, name);
          return addLayerAsset(slot, url, name);
        });
        return;
      }
      closeGallery();
      var back = document.createElement('div');
      back.className = 'md-mix-gback';
      var pop = document.createElement('div');
      pop.className = 'md-mix-gpop';
      var head = document.createElement('div');
      head.className = 'md-mix-ghead';
      var tt = document.createElement('span');
      tt.textContent = mode === 'mask' ? '从资产库选遮罩' : '从资产库选贴图';
      head.appendChild(tt);
      head.appendChild(mkBtn('×', '关闭', closeGallery, 'is-del'));
      pop.appendChild(head);

      var grid = document.createElement('div');
      grid.className = 'md-mix-ggrid';
      grid.innerHTML = '<div class="md-mix-empty"><span>读取中…</span></div>';
      pop.appendChild(grid);

      var foot = document.createElement('div');
      foot.className = 'md-mix-gfoot';
      foot.appendChild(mkBtn('＋ 上传本地图片', '上传后同时存入资产库', function () {
        pickFiles(false, function (url, name) {
          closeGallery();
          if (mode === 'mask') return setMaskAsset(slot, idx, url, name);
          return addLayerAsset(slot, url, name);
        });
      }));
      pop.appendChild(foot);
      back.appendChild(pop);
      document.body.appendChild(back);
      gallery = back;
      back.onclick = function (e) { if (e.target === back) closeGallery(); };

      Promise.resolve(d.assetList()).then(function (l) {
        if (gallery !== back) return;
        var list = (l && l.assets) ? l.assets.filter(function (a) { return a.kind === 'image'; }) : [];
        list.sort(function (a, b) { return (b.updated || 0) - (a.updated || 0); });
        grid.innerHTML = '';
        if (!list.length) {
          grid.innerHTML = '<div class="md-mix-empty"><span>资产库里还没有图片</span>' +
            '<em>点下方「上传本地图片」也会自动存进资产库。</em></div>';
          return;
        }
        list.slice(0, 60).forEach(function (a) {
          var cell = document.createElement('button');
          cell.type = 'button';
          cell.className = 'md-mix-gcell';
          var th = document.createElement('i');
          th.className = 'md-mix-gthumb';
          th.textContent = '图';
          cell.appendChild(th);
          var nm = document.createElement('span');
          nm.textContent = a.name || a.id;
          nm.title = nm.textContent;
          cell.appendChild(nm);
          cell.onclick = function () {
            closeGallery();
            if (mode === 'mask') setMaskFromAsset(slot, idx, a);
            else addLayerFromAsset(slot, a);
          };
          grid.appendChild(cell);
          if (typeof d.assetThumb === 'function') {
            Promise.resolve(d.assetThumb(a.id)).then(function (t) {
              if (!t || !t.ok || !t.dataURL || !th.isConnected) return;
              var im = new Image();
              im.alt = '';
              im.src = t.dataURL;
              th.textContent = '';
              th.appendChild(im);
            }).catch(function () {});
          }
        });
      }).catch(function (e) {
        if (gallery !== back) return;
        grid.innerHTML = '<div class="md-mix-empty"><span>读取资产库失败</span><em>' +
          escHtml((e && e.message) || e) + '</em></div>';
      });
    }

    /* 烘焙 = 合并图层：把「底座 + 可见混合层」合成成一张贴图，作为列表里的
     * 一个「合并贴图」层 —— **不是清空图层**。清空后视口只剩白底 / 旧底座，
     * 用户看到的就是「点一下烘焙，图层全没了」。
     * 口径：
     *   - 底座与视口一致（烘焙图优先，其次投射层），不含导入贴图；
     *   - 笔迹 / 模糊层（TexStack ops）不并进来：它们仍叠在贴图之上，
     *     并进合并图会让半透明笔变深、橡皮多擦一次；
     *   - 隐藏 / 不透明度为 0 的层不画进合并图，但原样留在列表里，不悄悄删数据
     *     （这一轮没解码出图的层同样保留）。 */
    function bakeSlot(slot) {
      var doc = docOf();
      if (!doc) return;
      var rec = recOf(doc, slot);
      var cfg = readCfg(doc, slot);
      var eff = effectiveLayers(rec);
      if (!eff.length) {
        setStatus('材质图层：没有可合并的可见图层（隐藏层不参与合并）', true);
        return;
      }
      var baseImg = (rec.baked && rec.baked.img) || baseFor(slot, doc, rec) || null;
      var sz = TB.mixSize({ baseImg: baseImg, layers: eff }, MAX_SIDE);
      var cv = TB.compose({
        w: sz.w, h: sz.h, baseImg: baseImg, layers: eff,
        /* 同 composeOnto：产物按建模 App 的 v-up 约定（flipY=true）当贴图 */
        baseFlipY: true,
        baseColor: '#ffffff'
      });
      var url = cv.toDataURL('image/png');
      var name = (slotKeyOf(doc, slot) || '槽') + ' 合并贴图';
      var before = snapCfg(slot);
      /* 没进合并图的层原样留在列表里：隐藏 / 不透明度 0 的层，以及这一轮没解码出
       * 图片的层（解码失败不能当成「用户删了它」，否则一次合并就把数据洗掉）。
       * rec.layers 与 cfg.layers 一一对应（ensureSlot 按下标建）。 */
      var keep = cfg.layers.filter(function (l, i) {
        var rl = rec.layers && rec.layers[i];
        if (!rl || !rl.img) return true;
        var on = rl.visible !== false && TB.clampNum(rl.opacity, 0, 1) > 0;
        return !on;
      });
      setStatus('材质图层：正在合并 ' + eff.length + ' 层 · ' + sz.w + '×' + sz.h + '…');
      return putImageAsset(url, name).then(function (id) {
        var cfg2 = readCfg(doc, slot);
        /* 合并结果是不透明的（底座按白底补齐）：不再带透明度 / 混合模式，
         * 否则「合并后颜色变淡」看起来和失败没区别。 */
        var merged = {
          id: id, name: name, flipY: true,
          visible: true, opacity: 1, blend: 'normal'
        };
        if (!id) merged.src = url;
        cfg2.layers = [merged].concat(keep);
        writeCfg(doc, slot, cfg2);
        rebuildSlot(slot, before, '合并图层');
        if (uiReady) renderUi();
        setStatus('材质图层：已合并为「' + name + '」' +
          (keep.length ? '（保留 ' + keep.length + ' 个未合并层）' : '') +
          (id ? '（已存入资产库）' : '（本次会话内有效）'));
      }).catch(function (e) {
        setStatus('材质图层：合并失败 · ' + ((e && e.message) || e), true);
      });
    }

    var maskDlg = null;
    function closeMaskDlg() {
      if (maskDlg && maskDlg.parentNode) maskDlg.parentNode.removeChild(maskDlg);
      maskDlg = null;
    }
    /* 手绘遮罩：一张 2D 黑白画布，白 = 显示、黑 = 隐藏。用贴图本身做半透明底图，
     * 方便对着纹理位置涂；保存后仍走 setMaskAsset，和上传的遮罩完全同一条链路。 */
    function openMaskPainter(slot, idx) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      var rec = recOf(doc, slot);
      var rl = (rec.layers && rec.layers[idx]) || null;
      var srcImg = rl && rl.img;
      if (!srcImg) { setStatus('材质图层：贴图还没解码完，稍后再画遮罩', true); return; }
      closeMaskDlg();

      var W = Math.min(1024, srcImg.width || 512);
      var H = Math.max(1, Math.round(W * (srcImg.height || W) / (srcImg.width || W)));
      var cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      var c2 = cv.getContext('2d');
      c2.fillStyle = '#fff';
      c2.fillRect(0, 0, W, H);
      var oldMask = rl.mask && rl.mask.img;
      if (oldMask) c2.drawImage(oldMask, 0, 0, W, H);

      var tool = 'draw', size = 28, drawing = false, last = null;
      function pt(e) {
        var r = cv.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(W, (e.clientX - r.left) * W / Math.max(1, r.width))),
          y: Math.max(0, Math.min(H, (e.clientY - r.top) * H / Math.max(1, r.height)))
        };
      }
      function dab(p) {
        c2.globalCompositeOperation = 'source-over';
        c2.fillStyle = tool === 'erase' ? '#000' : '#fff';
        c2.beginPath();
        c2.arc(p.x, p.y, size / 2, 0, Math.PI * 2);
        c2.fill();
      }
      function stroke(a, b) {
        var d = Math.hypot(b.x - a.x, b.y - a.y);
        var n = Math.max(1, Math.ceil(d / Math.max(1, size * 0.34)));
        for (var i = 1; i <= n; i++) {
          dab({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n });
        }
      }
      cv.addEventListener('pointerdown', function (e) {
        if (e.button === 2) tool = 'erase';
        drawing = true;
        try { cv.setPointerCapture(e.pointerId); } catch (err) {}
        last = pt(e);
        dab(last);
      });
      cv.addEventListener('pointermove', function (e) {
        if (!drawing) return;
        var p = pt(e);
        stroke(last || p, p);
        last = p;
      });
      function up() { drawing = false; last = null; }
      cv.addEventListener('pointerup', up);
      cv.addEventListener('pointercancel', up);
      cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });

      var back = document.createElement('div');
      back.className = 'md-mix-gback';
      var pop = document.createElement('div');
      pop.className = 'md-mix-gpop md-mix-maskpop';
      var head = document.createElement('div');
      head.className = 'md-mix-ghead';
      var tt = document.createElement('span');
      tt.textContent = '手绘遮罩 · ' + (l.name || ('图层 ' + (idx + 1)));
      head.appendChild(tt);
      head.appendChild(mkBtn('×', '关闭', closeMaskDlg, 'is-del'));
      pop.appendChild(head);

      var bar = document.createElement('div');
      bar.className = 'md-mix-maskbar';
      var bDraw = mkBtn('画笔', '涂白 = 显示这一层', function () {
        tool = 'draw';
        bDraw.classList.add('is-on'); bErase.classList.remove('is-on');
      }, 'is-on');
      var bErase = mkBtn('擦除', '涂黑 = 隐藏这一层（右键临时擦除）', function () {
        tool = 'erase';
        bErase.classList.add('is-on'); bDraw.classList.remove('is-on');
      });
      bar.appendChild(bDraw); bar.appendChild(bErase);
      var rng = document.createElement('input');
      rng.type = 'range'; rng.min = '4'; rng.max = '120'; rng.step = '1'; rng.value = String(size);
      var val = document.createElement('b');
      val.textContent = size + ' px';
      rng.oninput = function () { size = Number(rng.value) || 28; val.textContent = size + ' px'; };
      bar.appendChild(rng); bar.appendChild(val);
      bar.appendChild(mkBtn('反相', '黑白对调', function () {
        var im = c2.getImageData(0, 0, W, H);
        var d0 = im.data;
        for (var i = 0; i < d0.length; i += 4) {
          d0[i] = 255 - d0[i]; d0[i + 1] = 255 - d0[i + 1]; d0[i + 2] = 255 - d0[i + 2];
        }
        c2.putImageData(im, 0, 0);
      }));
      bar.appendChild(mkBtn('全白', '恢复为全部显示', function () {
        c2.fillStyle = '#fff'; c2.fillRect(0, 0, W, H);
      }));
      pop.appendChild(bar);

      var stage = document.createElement('div');
      stage.className = 'md-mix-maskstage';
      var ucv = document.createElement('canvas');
      ucv.width = W; ucv.height = H;
      ucv.className = 'md-mix-maskunder';
      ucv.getContext('2d').drawImage(srcImg, 0, 0, W, H);
      cv.className = 'md-mix-maskdraw';
      /* 画布半透明：白色的地方仍能看到底图位置，方便对着纹理涂 */
      cv.style.opacity = '0.62';
      stage.appendChild(ucv);
      stage.appendChild(cv);
      var tag = document.createElement('span');
      tag.className = 'md-mix-masktag';
      tag.textContent = '白 = 显示，黑 = 隐藏';
      stage.appendChild(tag);
      pop.appendChild(stage);

      var foot = document.createElement('div');
      foot.className = 'md-mix-gfoot';
      foot.appendChild(mkBtn('保存为遮罩', '写回这一层并存入资产库', function () {
        var url = cv.toDataURL('image/png');
        closeMaskDlg();
        setMaskAsset(slot, idx, url, (l.name || '图层') + ' 手绘遮罩');
      }, 'md-mix-add'));
      foot.appendChild(mkBtn('取消', '不保存', closeMaskDlg));
      pop.appendChild(foot);

      back.appendChild(pop);
      document.body.appendChild(back);
      maskDlg = back;
      back.onclick = function (e) { if (e.target === back) closeMaskDlg(); };
    }

    /* ---------------- 在模型表面画遮罩（对齐模型库的绘制方式） ----------------
     * 独立一张透明画布：白色不透明 = 显示该层，透明 = 隐藏。
     * 射线与画笔共用 ctx.paintRayHit（同槽、同面、同 UV 口径），
     * 落笔立刻把这张画布当成层的 mask.url 参与合成，松手不用等入库。 */
    var maskPaint = null;
    var maskBar = null;
    /* 异步入库回来时，可能已经又开了一次绘制：用 key + epoch 认领结果 */
    var maskEpoch = 0;
    var maskEpochByKey = Object.create(null);

    function stopMaskPaint(commit) {
      var mp = maskPaint;
      if (!mp) return;
      st.canvas.removeEventListener('pointerdown', mp.onDown, true);
      st.canvas.removeEventListener('pointermove', mp.onMove, true);
      window.removeEventListener('pointerup', mp.onUp);
      window.removeEventListener('pointercancel', mp.onUp);
      if (ctx.setMaskPaintMode) ctx.setMaskPaintMode(false);
      if (maskBar && maskBar.parentNode) maskBar.parentNode.removeChild(maskBar);
      maskBar = null;
      maskPaint = null;
      if (box) box.classList.remove('is-masking');

      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, mp.slot);
      var l = cfg.layers[mp.idx];
      if (!commit) {
        if (l) {
          if (mp.prev) l.mask = mp.prev;
          else delete l.mask;
        }
        writeCfg(doc, mp.slot, cfg);
        schedule(mp.slot);
        if (uiReady) renderUi();
        setStatus('材质图层：已取消，遮罩回到绘制前');
        return;
      }
      var name = (mp.layerName || '图层') + ' 手绘遮罩';
      var url = mp.cv.toDataURL('image/png');
      setStatus('材质图层：遮罩绘制完成，正在保存…');
      putImageAsset(url, name).then(function (id) {
        var doc2 = docOf();
        if (!doc2) return;
        if (maskEpochByKey[mp.slot + ':' + mp.idx] !== mp.epoch) return;
        var cfg2 = readCfg(doc2, mp.slot);
        var l2 = cfg2.layers[mp.idx];
        if (!l2) return;
        l2.mask = {
          id: id || '', name: name, flipY: l2.flipY !== false,
          invert: false, painted: true
        };
        if (!id) l2.mask.src = url;
        writeCfg(doc2, mp.slot, cfg2);
        rebuildSlot(mp.slot, mp.before, '手绘遮罩');
        if (uiReady) renderUi();
        setStatus('材质图层：手绘遮罩已保存' + (id ? '（已存入资产库）' : '（本次会话内有效）'));
      }).catch(function (e) {
        setStatus('材质图层：遮罩保存失败 · ' + ((e && e.message) || e), true);
      });
    }

    function startMaskPaint(slot, idx) {
      if (maskPaint) stopMaskPaint(true);
      var doc = docOf();
      if (!doc) return;
      if (!ctx.paintRayHit) { setStatus('材质图层：视口还没准备好', true); return; }
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      var rec = recOf(doc, slot);
      var rl = (rec.layers && rec.layers[idx]) || null;
      if (!rl || !rl.img) { setStatus('材质图层：贴图还在解码，稍后再画', true); return; }
      closeGallery();
      closeMaskDlg();

      var iw = rl.img.naturalWidth || rl.img.width || 512;
      var ih = rl.img.naturalHeight || rl.img.height || iw;
      var W = Math.min(MAX_SIDE, Math.max(256, iw));
      var H = Math.max(1, Math.round(W * ih / iw));
      var cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      var c2 = cv.getContext('2d');
      var prev = l.mask || null;
      if (rl.mask && rl.mask.img) {
        try { c2.drawImage(rl.mask.img, 0, 0, W, H); } catch (e) {}
      }
      var before = snapCfg(slot);
      var live = {
        id: (prev && prev.id) || '',
        src: (prev && prev.src) || '',
        name: (prev && prev.name) || '手绘遮罩',
        flipY: l.flipY !== false,
        invert: prev ? !!prev.invert : false,
        painted: true, img: cv, __direct: true
      };
      l.mask = live;
      if (rl) rl.mask = live;

      var mp = {
        slot: slot, idx: idx, cv: cv, c2: c2, W: W, H: H,
        flip: l.flipY !== false,
        prev: prev, layerName: l.name || ('图层 ' + (idx + 1)),
        before: before, mode: 'paint', down: false, lastOk: false,
        size: Math.max(8, Math.round(Math.min(W, H) * 0.07)),
        epoch: ++maskEpoch
      };
      maskEpochByKey[slot + ':' + idx] = mp.epoch;

      function hitPx(e) {
        var r = st.canvas.getBoundingClientRect();
        var hit = ctx.paintRayHit(e.clientX - r.left, e.clientY - r.top);
        if (!hit || (hit.slot != null && hit.slot !== slot)) return null;
        var u = hit.u - Math.floor(hit.u);
        var v = hit.v - Math.floor(hit.v);
        return { x: u * W, y: (mp.flip ? (1 - v) : v) * H };
      }
      function dab(p) {
        var r2 = mp.size;
        var g = c2.createRadialGradient(p.x, p.y, 0, p.x, p.y, r2);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(0.6, 'rgba(255,255,255,1)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        c2.globalCompositeOperation = mp.mode === 'erase' ? 'destination-out' : 'source-over';
        c2.fillStyle = g;
        c2.beginPath();
        c2.arc(p.x, p.y, r2, 0, Math.PI * 2);
        c2.fill();
        c2.globalCompositeOperation = 'source-over';
        /* 遮罩缓存按尺寸/反相/翻转做 key，不主动失效会一直用第一笔的旧图 */
        delete live.__mc;
      }
      function stroke(a, b) {
        var d = Math.hypot(b.x - a.x, b.y - a.y);
        var n = Math.max(1, Math.ceil(d / Math.max(1, mp.size * 0.3)));
        for (var i = 1; i <= n; i++) {
          dab({ x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n });
        }
      }
      mp.onDown = function (e) {
        if (!maskPaint || e.button !== 0 || e.target !== st.canvas) return;
        e.preventDefault();
        e.stopPropagation();
        mp.down = true;
        mp.lastOk = false;
        try { st.canvas.setPointerCapture(e.pointerId); } catch (err) {}
        var px = hitPx(e);
        if (!px) { setStatus('材质图层：要点在模型表面才能画', true); return; }
        dab(px);
        mp.lastX = px.x; mp.lastY = px.y; mp.lastOk = true;
        schedule(slot);
      };
      mp.onMove = function (e) {
        if (!maskPaint || !mp.down) return;
        e.stopPropagation();
        var px = hitPx(e);
        if (!px) { mp.lastOk = false; return; }
        if (mp.lastOk) stroke({ x: mp.lastX, y: mp.lastY }, px);
        else dab(px);
        mp.lastX = px.x; mp.lastY = px.y; mp.lastOk = true;
        schedule(slot);
      };
      mp.onUp = function () { mp.down = false; mp.lastOk = false; };

      st.canvas.addEventListener('pointerdown', mp.onDown, true);
      st.canvas.addEventListener('pointermove', mp.onMove, true);
      window.addEventListener('pointerup', mp.onUp);
      window.addEventListener('pointercancel', mp.onUp);
      if (ctx.setMaskPaintMode) ctx.setMaskPaintMode(true);
      maskPaint = mp;
      /* 绘制期间锁住混合面板：换槽 / 加层会让当前这张遮罩失去落点 */
      if (box) box.classList.add('is-masking');

      var bar = document.createElement('div');
      bar.className = 'md-maskbar';
      var tt = document.createElement('span');
      tt.className = 'md-maskbar-t';
      tt.textContent = '遮罩绘制 · ' + (mp.layerName || '图层');
      bar.appendChild(tt);
      var bPaint = mkBtn('绘制', '涂白 = 显示这一层', function () {
        mp.mode = 'paint';
        bPaint.classList.add('is-on'); bErase.classList.remove('is-on');
      }, 'is-on');
      var bErase = mkBtn('擦除', '涂掉 = 隐藏这一层', function () {
        mp.mode = 'erase';
        bErase.classList.add('is-on'); bPaint.classList.remove('is-on');
      });
      bar.appendChild(bPaint);
      bar.appendChild(bErase);
      var rng = document.createElement('input');
      rng.type = 'range'; rng.min = '4'; rng.max = String(Math.max(24, Math.min(W, H) / 3));
      rng.step = '1'; rng.value = String(mp.size);
      var val = document.createElement('b');
      val.textContent = mp.size + ' px';
      rng.oninput = function () {
        mp.size = Number(rng.value) || 8;
        val.textContent = mp.size + ' px';
      };
      bar.appendChild(rng);
      bar.appendChild(val);
      bar.appendChild(mkBtn('全显', '遮罩清空 = 整层都显示', function () {
        c2.clearRect(0, 0, W, H);
        delete live.__mc;
        schedule(slot);
        setStatus('材质图层：遮罩已清空（整层显示）');
      }));
      bar.appendChild(mkBtn('取消', '放弃这次绘制', function () { stopMaskPaint(false); }));
      bar.appendChild(mkBtn('完成', '保存并写回这一层', function () { stopMaskPaint(true); }, 'md-mix-add'));
      document.body.appendChild(bar);
      maskBar = bar;
      schedule(slot);
      setStatus('材质图层：在模型表面涂遮罩，白色显示、擦掉隐藏');
    }


    function renderRow(slot, cfg, idx, total) {
      var rec = recOf(docOf(), slot);
      var l = cfg.layers[idx];
      var rl = (rec.layers && rec.layers[idx]) || null;
      var row = document.createElement('div');
      row.className = 'md-mix-row' + (l.visible === false ? ' is-off' : '');

      var line1 = document.createElement('div');
      line1.className = 'md-mix-line';
      /* 拖动排序：只有标题行可拖，滑杆 / 下拉仍按原生交互 */
      line1.draggable = true;
      line1.title = '拖动这一行调整图层顺序';
      line1.ondragstart = function (e) {
        dragFrom = idx;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(idx));
        }
        row.classList.add('is-drag');
      };
      line1.ondragend = function () { row.classList.remove('is-drag'); };
      var grip = document.createElement('span');
      grip.className = 'md-mix-grip';
      grip.textContent = '⠿';
      grip.title = '拖动排序';
      line1.appendChild(grip);
      /* 眼睛 = 整层显隐（和图像工坊的图层行同一套语义）：
       * 不改不透明度，关掉就是「暂时不参与合成」，随时可以再打开。 */
      var eye = mkBtn(l.visible === false ? '○' : '◉',
        l.visible === false ? '显示这一层' : '隐藏这一层',
        function () { toggleLayerVisible(slot, idx); }, 'md-mix-eye');
      line1.appendChild(eye);
      var thBox = document.createElement('div');
      thBox.className = 'md-mix-thumb';
      var th = thumbOfLayer(rl || l, 34);
      if (th) thBox.appendChild(th);
      line1.appendChild(thBox);

      var nm = document.createElement('div');
      nm.className = 'md-mix-name';
      nm.textContent = l.name || ('图层 ' + (idx + 1));
      nm.title = nm.textContent + '（双击改名）';
      nm.ondblclick = function () { renameLayer(slot, idx); };
      line1.appendChild(nm);

      /* 列表倒序显示：视觉上「上移」= 数组往后挪一位 */
      if (idx < total - 1) {
        line1.appendChild(mkBtn('↑', '上移一层', function () { moveLayer(slot, idx, idx + 1); }));
      }
      if (idx > 0) {
        line1.appendChild(mkBtn('↓', '下移一层', function () { moveLayer(slot, idx, idx - 1); }));
      }
      line1.appendChild(mkBtn('⧉', '复制这一层', function () { duplicateLayer(slot, idx); }));
      line1.appendChild(mkBtn('×', '删除这一层', function () { removeLayer(slot, idx, l.name); }, 'is-del'));
      row.appendChild(line1);
      row.ondragover = function (e) {
        if (dragFrom < 0 || dragFrom === idx) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        row.classList.add('is-drop');
      };
      row.ondragleave = function () { row.classList.remove('is-drop'); };
      row.ondrop = function (e) {
        e.preventDefault();
        row.classList.remove('is-drop');
        var from = dragFrom;
        dragFrom = -1;
        if (from < 0 || from === idx) return;
        moveLayer(slot, from, idx);
      };

      var line2 = document.createElement('div');
      line2.className = 'md-mix-line';
      var sel = document.createElement('select');
      sel.className = 'md-mix-blend';
      TB.BLEND_MODES.forEach(function (m) {
        var o = document.createElement('option');
        o.value = m.key; o.textContent = m.label;
        sel.appendChild(o);
      });
      sel.value = l.blend || 'normal';
      var before = '';
      sel.onchange = function () {
        if (!before) before = snapCfg(slot);
        l.blend = sel.value;
        if (rl) rl.blend = sel.value;
        writeCfg(docOf(), slot, cfg);
        schedule(slot);
        pushMixHistory(slot, before, snapCfg(slot), '混合模式');
        before = '';
      };
      line2.appendChild(sel);

      var rng = document.createElement('input');
      rng.type = 'range'; rng.min = '0'; rng.max = '100'; rng.step = '1';
      rng.value = String(Math.round(TB.clampNum(l.opacity, 0, 1) * 100));
      var val = document.createElement('b');
      val.textContent = rng.value + '%';
      rng.oninput = function () {
        if (!before) before = snapCfg(slot);
        l.opacity = Number(rng.value) / 100;
        if (rl) rl.opacity = l.opacity;
        val.textContent = rng.value + '%';
        schedule(slot);
      };
      rng.onchange = function () {
        writeCfg(docOf(), slot, cfg);
        pushMixHistory(slot, before, snapCfg(slot), '混合比例');
        before = '';
        if (uiReady) renderUi();
      };
      line2.appendChild(rng); line2.appendChild(val);
      row.appendChild(line2);

      var line3 = document.createElement('div');
      line3.className = 'md-mix-line';
      if (l.mask && (l.mask.id || l.mask.src)) {
        var mtag = document.createElement('span');
        mtag.className = 'md-mix-mask';
        mtag.textContent = '遮罩 ' + (l.mask.name || '');
        mtag.title = mtag.textContent;
        line3.appendChild(mtag);
        var invB = document.createElement('button');
        invB.type = 'button';
        invB.className = 'md-mix-mini' + (l.mask.invert ? ' is-on' : '');
        invB.textContent = '反相';
        invB.onclick = function () {
          var b0 = snapCfg(slot);
          l.mask.invert = !l.mask.invert;
          if (rl && rl.mask) { rl.mask.invert = l.mask.invert; if (rl.mask.__mc) rl.mask.__mc = null; }
          writeCfg(docOf(), slot, cfg);
          schedule(slot);
          pushMixHistory(slot, b0, snapCfg(slot), '遮罩反相');
          if (uiReady) renderUi();
        };
        line3.appendChild(invB);
        line3.appendChild(mkBtn('手绘', '用画笔涂抹遮罩：白显示、黑隐藏', function () {
          openMaskPainter(slot, idx);
        }));
        line3.appendChild(mkBtn('模型画', '直接在 3D 模型表面涂遮罩', function () {
          startMaskPaint(slot, idx);
        }));
        line3.appendChild(mkBtn('换', '换一张遮罩', function () {
          pickFiles(false, function (url, name) { return setMaskAsset(slot, idx, url, name); });
        }));
        line3.appendChild(mkBtn('图库', '从资产库挑一张遮罩', function () {
          openGallery('mask', slot, idx);
        }));
        line3.appendChild(mkBtn('去遮罩', '删除这一层的遮罩', function () {
          var b0 = snapCfg(slot);
          l.mask = null;
          if (rl) rl.mask = null;
          writeCfg(docOf(), slot, cfg);
          schedule(slot);
          pushMixHistory(slot, b0, snapCfg(slot), '去掉遮罩');
          if (uiReady) renderUi();
        }));
      } else {
        line3.appendChild(mkBtn('＋ 遮罩', '白色显示 / 黑色隐藏', function () {
          pickFiles(false, function (url, name) { return setMaskAsset(slot, idx, url, name); });
        }));
        line3.appendChild(mkBtn('手绘', '直接画一张黑白遮罩', function () {
          openMaskPainter(slot, idx);
        }));
        line3.appendChild(mkBtn('模型画', '直接在 3D 模型表面涂遮罩', function () {
          startMaskPaint(slot, idx);
        }));
        line3.appendChild(mkBtn('图库', '从资产库挑一张遮罩', function () {
          openGallery('mask', slot, idx);
        }));
      }
      row.appendChild(line3);
      return row;
    }

    /* 图层显隐：和图像工坊一样只切一个字段，不碰不透明度 ——
     * 用户关掉再打开时参数原样还在。 */
    function toggleLayerVisible(slot, idx) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      var rec = recOf(doc, slot);
      var before = snapCfg(slot);
      l.visible = l.visible === false;
      if (rec.layers && rec.layers[idx]) rec.layers[idx].visible = l.visible;
      writeCfg(doc, slot, cfg);
      rebuildSlot(slot, before, l.visible ? '显示图层' : '隐藏图层');
      if (uiReady) renderUi();
      setStatus('材质图层：已' + (l.visible ? '显示' : '隐藏') + '「' + (l.name || ('图层 ' + (idx + 1))) + '」');
    }

    function renameLayer(slot, idx) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      var name = global.prompt ? global.prompt('图层名称', l.name || ('图层 ' + (idx + 1))) : '';
      name = String(name == null ? '' : name).trim();
      if (!name || name === l.name) return;
      var before = snapCfg(slot);
      l.name = name.slice(0, 60);
      var rec = recOf(doc, slot);
      if (rec.layers && rec.layers[idx]) rec.layers[idx].name = l.name;
      writeCfg(doc, slot, cfg);
      pushMixHistory(slot, before, snapCfg(slot), '重命名图层');
      if (uiReady) renderUi();
      setStatus('材质图层：图层已改名为「' + l.name + '」');
    }

    function duplicateLayer(slot, idx) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var l = cfg.layers[idx];
      if (!l) return;
      if (cfg.layers.length >= LIMIT) { setStatus('材质图层：一个材质槽最多 ' + LIMIT + ' 层', true); return; }
      var before = snapCfg(slot);
      var copy = JSON.parse(JSON.stringify(l));
      copy.name = (l.name || ('图层 ' + (idx + 1))) + ' 副本';
      if (copy.mask) delete copy.__mc;
      cfg.layers.splice(idx + 1, 0, copy);
      writeCfg(doc, slot, cfg);
      rebuildSlot(slot, before, '复制图层');
      if (uiReady) renderUi();
      setStatus('材质图层：已复制「' + (l.name || '图层') + '」');
    }

    /* 图层在数组里「后者在上」：from → to 直接搬运，不交换。
     * 上移/下移是相邻移动，拖拽排序可能跨多格，所以按 splice 实现。 */
    function moveLayer(slot, from, to) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var rec = recOf(doc, slot);
      var n = cfg.layers.length;
      if (!(from >= 0 && from < n) || !(to >= 0 && to < n) || from === to) return;
      var before = snapCfg(slot);
      var l = cfg.layers.splice(from, 1)[0];
      cfg.layers.splice(to, 0, l);
      if (rec.layers && rec.layers.length === n) {
        var r = rec.layers.splice(from, 1)[0];
        rec.layers.splice(to, 0, r);
      }
      writeCfg(doc, slot, cfg);
      schedule(slot);
      pushMixHistory(slot, before, snapCfg(slot), '调整图层顺序');
      if (uiReady) renderUi();
    }
    function removeLayer(slot, idx, name) {
      var doc = docOf();
      if (!doc) return;
      var cfg = readCfg(doc, slot);
      var rec = recOf(doc, slot);
      var before = snapCfg(slot);
      cfg.layers.splice(idx, 1);
      if (rec.layers) rec.layers.splice(idx, 1);
      writeCfg(doc, slot, cfg);
      schedule(slot);
      pushMixHistory(slot, before, snapCfg(slot), '删除混合层');
      if (uiReady) renderUi();
      setStatus('材质图层：已删除「' + (name || '图层') + '」');
    }

    /* ---------------- 绘制层（TexStack ops）管理 ----------------
     * 笔迹 / 投射 / 模糊层也是用户内容，但以前只活在编辑层栈里，
     * 图层列表上看不到、关不掉、删不掉。这里把它们按「层」暴露出来：
     * 眼睛 = 是否参与合成（层仍留在栈里），双击改名，↑/↓ 调顺序，× 删除。
     * 合成顺序：投射层属于底座（在混合层之下），笔迹 / 模糊叠在混合层之上，
     * 所以列表里笔迹显示在最上、投射显示在混合层与底层之间。 */
    function opClassOf(op) { return (op && op.type === 'project') ? 'project' : 'ink'; }
    function opTypeName(op) {
      if (!op) return '笔迹';
      if (op.type === 'project') return '投射';
      if (op.type === 'blur') return '模糊';
      return op.mode === 'erase' ? '橡皮' : '笔迹';
    }
    function opName(op, idx) {
      if (op && op.label) return op.label;
      return opTypeName(op) + ' ' + (idx + 1);
    }
    /* 历史里存栈 diff：浅拷贝一层字段，op 的 canvas / src 继续共享。
     * 不能直接把活对象塞进历史 —— 后面再改 on / op 会连历史一起改掉。 */
    function cloneOps(list) {
      return (list || []).map(function (o) { return Object.assign({}, o); });
    }
    function opsOf(slot) {
      return (global.TexStack && global.TexStack.ops(docOf(), slot).slice()) || [];
    }
    /* 同一类层里找相邻的那一个：投射与笔迹是两轮合成，跨类换序没有视觉意义。 */
    function neighborOp(list, idx, dir) {
      var cls = opClassOf(list[idx]);
      for (var j = idx + dir; j >= 0 && j < list.length; j += dir) {
        if (opClassOf(list[j]) === cls) return j;
      }
      return -1;
    }

    /* ---------------- 当前绘制层（PS 口径） ----------------
     * 以前每一笔都是一层：画十笔 = 十层，列表无限膨胀，也没法「在选中的层上改」。
     * 现在笔迹画进**当前绘制层**：第一次落笔自动建一层，之后并进同一张 canvas；
     * 点列表里的笔迹行可以换层，「＋ 绘制层」显式新建一层。
     * 只按对象引用记（不记下标）：删层 / 调序 / 撤销后引用自然失效，
     * 渲染时回落到最上面的笔迹层，不会把笔迹写进别的层。
     * 只允许普通笔迹层当目标：投射层属于底座，橡皮 / 模糊层按遮罩语义工作，
     * 把彩色像素并进去会改变它们的含义。 */
    var paintSel = { slot: null, op: null };

    function paintableOp(op) {
      return !!op && op.on !== false && (op.type || 'stroke') === 'stroke' && op.mode !== 'erase';
    }
    function selPaintOp(slot) {
      var op = paintSel.op;
      if (!op || paintSel.slot !== slot) return null;
      return opsOf(slot).indexOf(op) >= 0 ? op : null;
    }
    function selectPaintOp(slot, op) {
      paintSel.slot = slot;
      paintSel.op = op || null;
      if (uiReady) renderUi();
      if (!op) { setStatus('材质图层：已取消绘制层选择'); return; }
      setStatus('材质图层：当前绘制层「' + opName(op, opsOf(slot).indexOf(op)) +
        '」——之后的笔迹都画进这一层');
    }
    /* md-paint 抬笔时问它：这一笔并进哪一层？null = 新建一层。
     *   普通笔迹 → 选中的笔迹层，没选就用最上面一层笔迹
     *   橡皮 / 模糊 → 各自最上面同参数的效果层（连续擦 / 连续糊不会再一层一笔） */
    function paintTarget(slot, meta) {
      var list = opsOf(slot), i, it;
      if (!meta) return null;
      if (meta.type === 'blur') {
        for (i = list.length - 1; i >= 0; i--) {
          it = list[i];
          if (it && it.on !== false && it.type === 'blur' &&
              Math.round(it.radius || 1) === Math.round(meta.radius || 1)) return it;
        }
        return null;
      }
      if (meta.mode === 'erase') {
        for (i = list.length - 1; i >= 0; i--) {
          it = list[i];
          if (it && it.on !== false && it.type === 'stroke' && it.mode === 'erase') return it;
        }
        return null;
      }
      var sel = selPaintOp(slot);
      if (sel) return sel;
      for (i = list.length - 1; i >= 0; i--) if (paintableOp(list[i])) return list[i];
      return null;
    }
    /* 新入栈的层如果是可绘制笔迹层，自动成为当前绘制层（抬笔即选中） */
    function notePaintPushed(slot) {
      var list = opsOf(slot);
      var op = list[list.length - 1];
      if (!paintableOp(op)) return;
      paintSel.slot = slot;
      paintSel.op = op;
      if (uiReady) renderUi();
    }
    /* 合并会换一个新 op 对象（旧 canvas 留给撤销），当前绘制层要跟着指向新对象 */
    function notePaintMerged(slot, from, to) {
      if (paintSel.slot === slot && paintSel.op === from) paintSel.op = to;
      if (uiReady) renderUi();
    }
    /* 「＋ 绘制层」：建一张空层（canvas 为空，落笔时才分配）。
     * 空层不进 toDesc（没有像素），重开页面不会留下一个永远空着的层。 */
    function addPaintLayer(slot) {
      var doc = docOf();
      if (!doc) return;
      var list = opsOf(slot);
      var before = cloneOps(list);
      var n = 0;
      for (var i = 0; i < list.length; i++) {
        if (list[i] && (list[i].type || 'stroke') === 'stroke' && list[i].mode !== 'erase') n++;
      }
      var op = {
        type: 'stroke', mode: 'normal', op: 1, label: '绘制层 ' + (n + 1),
        canvas: null, w: 0, h: 0, bbox: null
      };
      global.TexStack.push(doc, slot, op);
      paintSel.slot = slot;
      paintSel.op = op;
      commitOps(slot, '新建绘制层', before,
        '材质图层：已新建「' + op.label + '」，之后的笔迹会画进这一层');
    }

    /* 和画笔历史同构：tex 补丁 = 两个 ops 数组，撤销时整体换回。
     * bytes 按增量图面积估（与 md-paint.paintPushHistory 同一口径）。 */
    function pushOpsHistory(slot, before, after, label) {
      var est = 0;
      for (var i = 0; i < after.length; i++) {
        var c = after[i] && after[i].canvas;
        if (c && c.width) est += Math.round(c.width * c.height * 4 / 16);
      }
      st.history.undo.push({
        tex: { slot: slot, before: before, after: after },
        label: label || '绘制层', bytes: est
      });
      st.history.redo = [];
      while (st.history.undo.length > 1 && totalBytes() > HISTORY_BUDGET) st.history.undo.shift();
      syncBytes();
      updateChrome();
    }

    function commitOps(slot, label, before, msg) {
      var doc = docOf();
      /* 栈已经改完（setOps 已 bump rev）：下一帧重合成并落盘 */
      schedule(slot);
      persistOps(doc, slot);
      pushOpsHistory(slot, before, cloneOps(opsOf(slot)), label);
      if (uiReady) renderUi();
      if (msg) setStatus(msg);
    }

    function toggleOpVisible(slot, idx) {
      var doc = docOf();
      var list = opsOf(slot);
      var op = list[idx];
      if (!doc || !op) return;
      var before = cloneOps(list);
      op.on = op.on === false;
      /* 藏起来的层不能当绘制目标：否则笔迹会写进看不见的地方 */
      if (op.on === false && paintSel.op === op) paintSel.op = null;
      global.TexStack.setOps(doc, slot, list);
      commitOps(slot, op.on === false ? '隐藏绘制层' : '显示绘制层', before,
        '材质图层：已' + (op.on === false ? '隐藏' : '显示') + '「' + opName(op, idx) + '」');
    }

    /* 改名：不用 window.prompt —— Electron 里没有实现，会直接抛错。
     * 双击名字就地变成可编辑文本，Enter / 失焦提交，Esc 取消。 */
    function setOpLabel(slot, idx, name) {
      var doc = docOf();
      var list = opsOf(slot);
      var op = list[idx];
      if (!doc || !op) return;
      var before = cloneOps(list);
      op.label = name;
      global.TexStack.setOps(doc, slot, list);
      commitOps(slot, '重命名绘制层', before,
        '材质图层：图层已改名为「' + op.label + '」');
    }

    function moveOp(slot, from, to) {
      var doc = docOf();
      var list = opsOf(slot);
      if (!doc || !list[from] || !list[to] || from === to) return;
      var before = cloneOps(list);
      var it = list.splice(from, 1)[0];
      list.splice(to, 0, it);
      global.TexStack.setOps(doc, slot, list);
      commitOps(slot, '调整绘制层顺序', before,
        '材质图层：已调整「' + opName(it, to) + '」的顺序');
    }

    function removeOp(slot, idx) {
      var doc = docOf();
      var list = opsOf(slot);
      var op = list[idx];
      if (!doc || !op) return;
      var before = cloneOps(list);
      var name = opName(op, idx);
      list.splice(idx, 1);
      global.TexStack.setOps(doc, slot, list);
      commitOps(slot, '删除绘制层', before, '材质图层：已删除绘制层「' + name + '」');
    }

    /* 绘制层缩略图：透明底的增量图铺在深色底上才能看清。
     * 层像素入栈后不再变，缓存一张小图，切页签 / 拖动滑杆时不重复缩放 2048²。 */
    function opThumb(op, size) {
      if (!op || !op.canvas || !op.canvas.width) return null;
      var k = 't' + size;
      if (op.__thumb && op.__thumb.k === k) return op.__thumb.cv;
      var cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      var c2 = cv.getContext('2d');
      c2.fillStyle = '#20242b';
      c2.fillRect(0, 0, size, size);
      var sc = Math.max(size / op.canvas.width, size / op.canvas.height);
      var w = op.canvas.width * sc, h = op.canvas.height * sc;
      c2.drawImage(op.canvas, (size - w) / 2, (size - h) / 2, w, h);
      op.__thumb = { k: k, cv: cv };
      return cv;
    }

    function renderOpRow(slot, idx) {
      var list = opsOf(slot);
      var op = list[idx];
      var paintable = paintableOp(op);
      var row = document.createElement('div');
      row.className = 'md-mix-row md-mix-op' + (op && op.on === false ? ' is-off' : '') +
        (paintable && selPaintOp(slot) === op ? ' is-sel' : '');
      if (!op) return row;
      if (paintable) {
        row.title = '点击设为当前绘制层；之后的笔迹都画进这一层';
        row.onclick = function (ev) {
          var t = ev && ev.target;
          if (t && t.isContentEditable) return;
          if (t && t.closest && t.closest('button')) return;
          selectPaintOp(slot, op);
        };
      }

      var line1 = document.createElement('div');
      line1.className = 'md-mix-line';
      line1.appendChild(mkBtn(op.on === false ? '○' : '◉',
        op.on === false ? '显示这一层' : '隐藏这一层',
        function () { toggleOpVisible(slot, idx); }, 'md-mix-eye'));
      var thBox = document.createElement('div');
      thBox.className = 'md-mix-thumb';
      var th = opThumb(op, 38);
      if (th) thBox.appendChild(th);
      line1.appendChild(thBox);

      var nm = document.createElement('div');
      nm.className = 'md-mix-name';
      nm.textContent = opName(op, idx);
      nm.title = nm.textContent + '（双击改名）';
      nm.ondblclick = function () {
        if (nm.contentEditable === 'true') return;
        nm.contentEditable = 'true';
        nm.focus();
        var rg = document.createRange();
        rg.selectNodeContents(nm);
        var sel = global.getSelection();
        if (sel) { sel.removeAllRanges(); sel.addRange(rg); }
      };
      nm.onkeydown = function (e) {
        if (nm.contentEditable !== 'true') return;
        if (e.key === 'Enter') { e.preventDefault(); nm.blur(); }
        else if (e.key === 'Escape') {
          nm.textContent = opName(op, idx);
          nm.blur();
        }
      };
      nm.onblur = function () {
        if (nm.contentEditable !== 'true') return;
        nm.contentEditable = 'false';
        var name = String(nm.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (!name || name === opName(op, idx)) {
          nm.textContent = opName(op, idx);
          return;
        }
        setOpLabel(slot, idx, name);
      };
      line1.appendChild(nm);

      /* 列表倒序显示：屏幕上的「上移」= 数组里往后挪一位 */
      var up = neighborOp(list, idx, 1);
      var down = neighborOp(list, idx, -1);
      if (up >= 0) line1.appendChild(mkBtn('↑', '上移一层', function () { moveOp(slot, idx, up); }));
      if (down >= 0) line1.appendChild(mkBtn('↓', '下移一层', function () { moveOp(slot, idx, down); }));
      line1.appendChild(mkBtn('×', '删除这一层', function () { removeOp(slot, idx); }, 'is-del'));
      row.appendChild(line1);

      var line2 = document.createElement('div');
      line2.className = 'md-mix-line';
      var tag = document.createElement('span');
      tag.className = 'md-mix-mask';
      tag.textContent = opTypeName(op) + (opClassOf(op) === 'project' ? ' · 底座（混合层之下）' : ' · 合成在最上层') +
        (paintable && selPaintOp(slot) === op ? ' · 当前绘制层' : '');
      tag.title = tag.textContent;
      line2.appendChild(tag);
      row.appendChild(line2);
      return row;
    }

    function shortName(s, n) {
      s = String(s == null ? '' : s);
      return s.length > n ? s.slice(0, n - 1) + '…' : s;
    }

    function renderUi() {
      if (!box) return;
      var doc = docOf();
      var wrap = document.createElement('div');
      var head = document.createElement('div');
      head.className = 'md-mix-head';
      var accent = document.createElement('i');
      head.appendChild(accent);
      var t = document.createElement('span');
      t.textContent = '材质图层';
      head.appendChild(t);

      if (!doc) {
        var empty0 = document.createElement('div');
        empty0.className = 'md-mix-empty';
        empty0.innerHTML = '<b>＋</b><span>先打开一个模型</span>' +
          '<em>新建或导入模型后，就能按材质槽叠加混合贴图。</em>';
        wrap.appendChild(empty0);
        box.innerHTML = ''; box.appendChild(wrap);
        return;
      }

      var slots = listSlots(doc);
      var n = slotCount(doc);
      var names = doc.materials.slotNames || [];
      var slot = slots.indexOf(curSlot) >= 0 ? curSlot : slots[0];
      if (slot == null) slot = Math.min(curSlot, n - 1);
      if (slot !== curSlot) {
        curSlot = slot;
        notifySlotChange(curSlot);
      }
      var cfg = readCfg(doc, slot);
      /* 绘制层（笔迹 / 投射 / 模糊）也算「层」：用户画完必须能在列表里找到它 */
      var opList = (global.TexStack && global.TexStack.ops(doc, slot)) || [];
      var count = document.createElement('em');
      count.className = 'md-mix-count';
      count.textContent = cfg.layers.length + ' 层' +
        (opList.length ? ' + ' + opList.length + ' 绘制' : '');
      head.appendChild(count);
      wrap.appendChild(head);

      /* 插槽单独一行：英文材质名很长，挤在标题旁边会把箭头盖住 */
      var slotRow = document.createElement('div');
      slotRow.className = 'md-mix-slotrow';
      var slotLab = document.createElement('span');
      slotLab.textContent = '插槽';
      slotRow.appendChild(slotLab);
      slotSel = document.createElement('select');
      slotSel.className = 'md-mix-slot';
      for (var si = 0; si < slots.length; si++) {
        var i = slots[si];
        var o = document.createElement('option');
        o.value = String(i);
        o.textContent = shortName(names[i] || ('插槽 ' + (i + 1)), 22);
        o.title = names[i] || ('插槽 ' + (i + 1));
        slotSel.appendChild(o);
      }
      slotSel.value = String(slot);
      slotSel.onchange = function () {
        var next = Number(slotSel.value) || 0;
        if (next === curSlot) return;
        curSlot = next;
        notifySlotChange(curSlot);
        renderUi();
      };
      slotRow.appendChild(slotSel);
      wrap.appendChild(slotRow);

      listEl = document.createElement('div');
      listEl.className = 'md-mix-list';
      if (!cfg.layers.length && !opList.length) {
        var zero = document.createElement('div');
        zero.className = 'md-mix-empty';
        zero.innerHTML = '<b>＋</b><span>这个材质槽还没有图层</span>' +
          '<em>点下方「＋ 图层」叠加贴图；每层可调显隐、顺序、混合模式、不透明度与遮罩。' +
          '在视口里画的笔迹会进「当前绘制层」（首次落笔自动建一层，不会一笔一层），可以单独显隐 / 删除。' +
          '没有图层时为白模；保存到资产库保留图层与遮罩，导出到电脑时按槽合成一张贴图。</em>';
        listEl.appendChild(zero);
      }
      /* 笔迹 / 模糊层合成在贴图图层之上：列表里放最上（数组倒序） */
      for (var oi = opList.length - 1; oi >= 0; oi--) {
        if (opClassOf(opList[oi]) === 'ink') listEl.appendChild(renderOpRow(slot, oi));
      }
      for (var li = cfg.layers.length - 1; li >= 0; li--) {
        listEl.appendChild(renderRow(slot, cfg, li, cfg.layers.length));
      }
      /* 投射层属于底座：显示在混合层之下、底层之上 */
      for (var pi = opList.length - 1; pi >= 0; pi--) {
        if (opClassOf(opList[pi]) === 'project') listEl.appendChild(renderOpRow(slot, pi));
      }
      wrap.appendChild(listEl);

      /* 底层：烘焙贴图（用户内容）或白底。导入的模型自带贴图不进图层口径，
       * 零图层时视口就是白模，所以这里不再显示「模型自带贴图」。 */
      var baseRow = document.createElement('div');
      baseRow.className = 'md-mix-base';
      var bchip = document.createElement('span');
      bchip.className = 'md-mix-chip';
      var hasBaked = !!(cfg.baked && (cfg.baked.id || cfg.baked.src));
      bchip.textContent = '底层 · ' + (hasBaked ? '烘焙贴图' : '白底') + '（只读）';
      baseRow.appendChild(bchip);
      wrap.appendChild(baseRow);

      var acts = document.createElement('div');
      acts.className = 'md-mix-acts';
      var addPaint = mkBtn('＋ 绘制层', '新建一个空绘制层；笔迹只画进当前绘制层', function () {
        addPaintLayer(slot);
      });
      addPaint.classList.add('md-mix-addpaint');
      acts.appendChild(addPaint);
      var addBtn = mkBtn('＋ 图层', '叠加一张贴图作为新图层（图片会存入资产库）', function () {
        pickFiles(true, function (url, name) { return addLayerAsset(slot, url, name); });
      });
      addBtn.classList.add('md-mix-add');
      acts.appendChild(addBtn);
      acts.appendChild(mkBtn('图库', '从资产库选一张贴图（直接引用，不重复上传）', function () {
        openGallery('layer', slot);
      }));
      acts.appendChild(mkBtn('烘焙', '把可见混合层合并成一张「合并贴图」（笔迹层保留）', function () {
        bakeSlot(slot);
      }));
      acts.appendChild(mkBtn('清空', '清空这一槽的所有混合层', function () {
        var before = snapCfg(slot);
        var cfg2 = readCfg(doc, slot);
        cfg2.layers = [];
        writeCfg(doc, slot, cfg2);
        rebuildSlot(slot, before, '清空纹理混合');
        if (uiReady) renderUi();
        setStatus('材质图层：已清空，回到基础贴图');
      }));
      wrap.appendChild(acts);

      var hint = document.createElement('div');
      hint.className = 'md-mix-hint';
      hint.textContent = '眼睛切显隐，双击图层名改名，拖动标题行排序；笔迹只画进「当前绘制层」，' +
        '点笔迹行切换、点「＋ 绘制层」新建（不会一笔一层）；' +
        '保存时自动把「底座 + 图层 + 笔迹」烘焙成该槽贴图。';
      wrap.appendChild(hint);

      if (doc.materials.textureConfigMissing) {
        var warn = document.createElement('div');
        warn.className = 'md-mix-hint is-warn';
        warn.textContent = '这份资产是复制的：原混合配置不可用，按空配置处理。';
        wrap.appendChild(warn);
      }

      box.innerHTML = '';
      box.appendChild(wrap);
    }

    function init() {
      box = document.getElementById('mdMixBox');
      if (!box || uiReady) return;
      uiReady = true;
      renderUi();
    }

    function selectSlot(slot) {
      var doc = docOf();
      if (!doc) return;
      var slots = listSlots(doc);
      slot = Math.round(Number(slot) || 0);
      if (slots.indexOf(slot) < 0) slot = slots[0] != null ? slots[0] : 0;
      if (slot === curSlot) return;
      curSlot = slot;
      if (uiReady) renderUi();
      notifySlotChange(curSlot);
    }

    function notifySlotChange(slot) {
      for (var i = 0; i < slotListeners.length; i++) {
        try { slotListeners[i](slot); } catch (e) { /* 订阅者互不影响 */ }
      }
    }
    /* UV 编辑器用：订阅当前槽变化（材质页 / 绘画工具箱切槽时同步刷新）。
     * 返回取消订阅函数。 */
    function onSlotChange(fn) {
      if (typeof fn !== 'function') return function () {};
      if (slotListeners.indexOf(fn) < 0) slotListeners.push(fn);
      return function () {
        var i = slotListeners.indexOf(fn);
        if (i >= 0) slotListeners.splice(i, 1);
      };
    }
    function currentSlot() { return curSlot; }

    /* 只读的层描述：顺序与材质页列表一致（笔迹在最上、底座在最后）。
     * img 只在运行时给 UV 预览用，不落盘。 */
    function layersOf(slot) {
      var doc = docOf();
      if (!doc) return [];
      slot = Math.round(Number(slot) || 0);
      var cfg = readCfg(doc, slot);
      var rec = recOf(doc, slot);
      var ops = (global.TexStack && global.TexStack.ops(doc, slot)) || [];
      var out = [], i;
      for (i = ops.length - 1; i >= 0; i--) {
        if (opClassOf(ops[i]) !== 'ink') continue;
        out.push(opRowDesc(ops[i], i, 'op'));
      }
      for (i = cfg.layers.length - 1; i >= 0; i--) {
        var l = cfg.layers[i], rl = rec.layers && rec.layers[i];
        out.push({
          kind: 'layer', id: 'layer:' + i,
          name: l.name || ('贴图 ' + (i + 1)),
          visible: l.visible !== false,
          opacity: TB.clampNum(l.opacity != null ? l.opacity : 1, 0, 1),
          blend: l.blend || 'normal',
          hasMask: !!(l.mask && (l.mask.id || l.mask.src)),
          img: (rl && rl.img) || null,
          maskImg: (rl && rl.mask && rl.mask.img) || null
        });
      }
      for (i = ops.length - 1; i >= 0; i--) {
        if (opClassOf(ops[i]) !== 'project') continue;
        out.push(opRowDesc(ops[i], i, 'project'));
      }
      out.push({
        kind: 'baked', id: 'base',
        name: (cfg.baked && (cfg.baked.id || cfg.baked.src)) ? (cfg.baked.name || '烘焙贴图') : '白底',
        visible: true, opacity: 1, hasMask: false,
        img: (rec.baked && rec.baked.img) || null,
        readOnly: true
      });
      return out;
    }
    function opRowDesc(op, idx, kind) {
      return {
        kind: kind, id: 'op:' + idx, name: opName(op, idx),
        visible: op.on !== false,
        opacity: TB.clampNum(op.op != null ? op.op : 1, 0, 1),
        hasMask: false,
        img: op.canvas || null
      };
    }

    /* UV 底图的预览合成：
     *   sel = 'all' | 'baked' | 'layer:<i>' | 'op:<i>'
     *   opts.hidden = { <row id>: true } 只在 'all' 下生效（图层面板的「眼睛」只预览）
     * 不做破坏性写操作，也不进历史。 */
    function previewCanvas(slot, sel, opts) {
      var doc = docOf();
      if (!doc) return null;
      slot = Math.round(Number(slot) || 0);
      sel = sel == null ? 'all' : String(sel);
      var hidden = (opts && opts.hidden) || null;
      var anyHidden = false, kk;
      if (hidden) {
        for (kk in hidden) {
          if (Object.prototype.hasOwnProperty.call(hidden, kk) && hidden[kk]) { anyHidden = true; break; }
        }
      }
      if (sel === 'all' && !anyHidden) return composedCanvas(slot);
      var cfg = readCfg(doc, slot);
      var rec = recOf(doc, slot);
      var ops = (global.TexStack && global.TexStack.ops(doc, slot)) || [];
      var baseImg = null, layers = [], i;
      function skipped(id) { return !!(hidden && hidden[id]); }
      if (sel === 'baked' || sel === 'base') {
        baseImg = (rec.baked && rec.baked.img) || null;
      } else if (/^layer:/.test(sel)) {
        i = Number(sel.slice(6));
        var l = cfg.layers[i], rl = rec.layers && rec.layers[i];
        if (l && rl && rl.img) layers.push(layerMix(l, rl));
      } else if (/^op:/.test(sel)) {
        i = Number(sel.slice(3));
        var op = ops[i];
        if (op && op.canvas) {
          if (opClassOf(op) === 'project') baseImg = op.canvas;
          else layers.push({ img: op.canvas, flipY: true, opacity: TB.clampNum(op.op != null ? op.op : 1, 0, 1), blend: 'normal' });
        }
      } else {
        /* 合成视图 + 预览显隐：按层描述重拼一遍，不碰文档配置 */
        var desc = layersOf(slot);
        for (i = desc.length - 1; i >= 0; i--) {
          var row = desc[i];
          if (row.kind === 'baked') {
            if (!skipped(row.id)) baseImg = row.img;
          } else if (row.kind === 'project') {
            if (!row.visible || skipped(row.id)) continue;
            if (row.img) layers.push({ img: row.img, flipY: true, opacity: row.opacity, blend: 'normal' });
          } else if (row.kind === 'op') {
            if (!row.visible || skipped(row.id)) continue;
            if (row.img) layers.push({ img: row.img, flipY: true, opacity: row.opacity, blend: 'normal' });
          } else if (row.kind === 'layer') {
            if (!row.visible || skipped(row.id) || !row.img) continue;
            var src = cfg.layers[Number(row.id.slice(6))];
            var rr = rec.layers && rec.layers[Number(row.id.slice(6))];
            if (src && rr) layers.push(layerMix(src, rr));
          }
        }
      }
      if (!baseImg && !layers.length) return null;
      var sz = TB.mixSize({ baseImg: baseImg, layers: layers }, MAX_SIDE);
      return TB.compose({ w: sz.w, h: sz.h, baseImg: baseImg, layers: layers, baseFlipY: true, baseColor: '#ffffff' });
    }
    function layerMix(l, rl) {
      return {
        img: rl.img, flipY: l.flipY !== false,
        opacity: TB.clampNum(l.opacity != null ? l.opacity : 1, 0, 1),
        blend: l.blend || 'normal',
        mask: rl.mask || null
      };
    }

    /* 重新从配置里灌一次编辑层栈（丢掉当前栈）。
     * 用途：换文档 / 外部把配置改了 / 探针模拟「刷新页面」。
     * 正常打开页面时由 ensureSlot 自动调一次，这里是显式入口。 */
    function rehydrate(slot) {
      var doc = docOf();
      if (!doc) return Promise.resolve(0);
      slot = Math.max(0, Math.min(slotCount(doc) - 1, Number(slot) || 0));
      var rdy = opsReadyOf(doc);
      delete rdy[slot];
      var rec = recOf(doc, slot);
      return hydrateOps(doc, slot, readCfg(doc, slot), rec).then(function () {
        refreshSlot(slot, true);
        return global.TexStack ? global.TexStack.ops(doc, slot).length : 0;
      });
    }

    /* ---------------- 保存时自动烘焙 ----------------
     * GLB 只带一张 baseColorTexture，带不了图层结构。保存 / 导出前把每个
     * 「有图层（含隐藏层）或笔迹」的槽重新合成一遍，prepareExportMaps 直接取
     * 这张 canvas 当贴图 —— 这样存进 GLB 的就是图层叠加后的最终视觉，
     * 不需要用户再手动点「烘焙」。
     *
     * 不做破坏性固化：层栈与配置原样留在文档 / localStorage，
     * 重开时仍按「底座 + 图层」重新合成；extras 里的 slotMaps 仍是底座，
     * 不会出现「合成图再叠一遍」的双份。 */
    async function bakeForSave() {
      var doc = docOf();
      if (!doc) return 0;
      var n = slotCount(doc), done = 0;
      for (var i = 0; i < n; i++) {
        var cfg = readCfg(doc, i);
        var has = cfg.layers.length || cfg.baked ||
          (global.TexStack && global.TexStack.has(doc, i));
        if (!has) continue;
        try {
          await ensureSlot(i, false);
          composeAndApply(i);
          done++;
        } catch (e) { /* 单槽失败不阻断整次保存 */ }
      }
      if (done) bakeN++;
      return done;
    }

    /* 清空这一槽的图层栈 / 烘焙图 / 编辑层栈。
     * 用途只有一个：「独立重排并脱离原贴图」把新图写成底座之后，旧图层必须撤场 ——
     * 否则新底座上面还压着旧贴图那一层，视觉与导出都会把它再叠一遍，等于没脱离。
     * 返回是否真的清掉了东西（调用方据此提示用户）。 */
    function clearLayers(slot) {
      var doc = docOf();
      if (!doc) return false;
      var prev = readCfg(doc, slot);
      writeCfg(doc, slot, { v: 2, layers: [], baked: null });
      if (global.TexStack && global.TexStack.clear) {
        try { global.TexStack.clear(doc, slot); } catch (e) {}
      }
      try { composeAndApply(slot); } catch (e) {}
      return !!(prev.layers.length || prev.baked);
    }

    /* 导出用：这一槽「底座 + 图层 + 笔迹」的最终画布。
     * 没有图层 / 笔迹 / 烘焙图时返回 null，让调用方回落到材质上的基础贴图。 */
    function composedCanvas(slot) {
      var doc = docOf();
      if (!doc) return null;
      var cfg = readCfg(doc, slot);
      var has = cfg.layers.length || cfg.baked ||
        (global.TexStack && global.TexStack.has(doc, slot));
      if (!has) return null;
      var rec = recOf(doc, slot);
      return (rec.canvas && rec.canvas.width) ? rec.canvas : null;
    }

    return {
      init: init, refresh: refresh, renderUi: renderUi, schedule: schedule,
      /* 同步重合成：撤销「投射层 / 固化」之后要立刻看到结果，不能等异步解码。
       * 层没变、只变底座或编辑层栈时用这条。 */
      composeNow: composeAndApply,
      rehydrate: rehydrate,
      /* 单槽刷新（投射改了编辑层栈之后调它）：会重新解码层再合成 */
      refreshSlot: refreshSlot,
      baseImageFor: baseImageFor, bakedImageFor: bakedImageFor, texFor: texFor, applyPatch: applyPatch,
      /* 有没有用户可见内容（可见层 / 烘焙 / 笔迹）：白模与导出共用这一口径 */
      hasContent: hasContent,
      /* 导出时判断「这一槽的底座还有没有别的来源」：有混合层就不能把 slotMaps 清成空，
       * 否则重开时 GLB 里的合成图会被当成底座、混合层再叠一遍。 */
      hasLayers: function (slot) { return readCfg(docOf(), slot).layers.length > 0; },
      /* 清空整栈（底座不动）：独立重排脱离原贴图时用 */
      clearLayers: clearLayers,
      /* 这一槽是否有「图层 / 烘焙图」需要保存时自动合成。
       * 导出前 glbTexSwap 会跳过这些槽：底座保持原样，避免笔迹被叠两次。 */
      needsBake: function (slot) {
        var c = readCfg(docOf(), slot);
        return !!(c.layers.length || c.baked);
      },
      rekey: rekey, selectSlot: selectSlot, adoptSlot: adoptSlot, copySlot: copySlot, listSlots: listSlots,
      /* UV 编辑器：当前槽 / 只读层描述 / 单层或合成预览 / 槽切换订阅 */
      currentSlot: currentSlot, layersOf: layersOf, previewCanvas: previewCanvas, onSlotChange: onSlotChange,
      /* 当前绘制层：md-paint 落笔时问「并进哪一层」，抬笔后由建模 App 通知新层已入栈。
       * addPaintLayer 供面板「＋ 绘制层」直接调用。 */
      paintTarget: paintTarget, notePaintPushed: notePaintPushed, notePaintMerged: notePaintMerged,
      selectPaintOp: selectPaintOp, addPaintLayer: addPaintLayer,
      /* 建模 App 生成贴图后直接叠到某一材质槽（opts.flipY === false 表示 glTF 原生朝向）。
       * 与工具箱「添加贴图」同一条链路：入资产库 → 写层 → 重合成 → 视口更新。 */
      addLayer: addLayerAsset,
      migrateLegacy: migrateLegacy,
      /* 保存 / 导出：先把所有槽合成到最新，再让导出贴图直接取这张 canvas */
      bakeForSave: bakeForSave, composedCanvas: composedCanvas,
      /* 性能基准：整图重算次数（增量合成不计，见 live） */
      stats: function () { return { compose: composeN, bake: bakeN, live: liveN }; }
    };
  }

  /* 纯函数挂出来供探针直接测：模型库写进层里的 kind / islands，
   * 建模 App 一次读写绝不能把它们洗掉（跟 M3DSlots.mergeSlotRec 同款约定）。 */
  global.MDTexMix = {
    create: create,
    normLayer: normLayer, encLayer: encLayer
  };
})(window);

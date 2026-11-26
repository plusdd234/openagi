/* js/md-workbench.js —— 建模工作台外壳内核
 *
 * 目的：把「面板 / 布局 / 命令」从 model-desk.js 的 DOM 字符串里抽出来，
 * 让后续并入复杂功能（UV、材质、动画、渲染…）时只需要注册，不用再改外壳。
 *
 * 职责只有四件事：
 *   1. 面板注册表：id / 标题 / 元素 / 方向 / 尺寸范围 / 显隐读写口；
 *   2. 分割条：拖动改尺寸、双击复位、键盘微调，尺寸写 localStorage；
 *   3. 命令注册表：菜单 / 快捷键 / 命令面板共用同一份定义（单一真源）；
 *   4. 命令面板：Ctrl+Shift+P 搜索执行，最近使用优先。
 *
 * 边界：
 *   - 不碰 model-desk 的文档 / 网格 / 选择状态，显隐与尺寸通过注册时传进来的
 *     visible / setVisible 读写口完成；
 *   - 所有 DOM 挂在 .md-app 上，选择器统一 .md-wb-* / .md-pal-*，不污染别的 App。
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var DEF_KEY = 'openagi_modeldesk_layout_v1';

  function clamp(v, a, b) {
    v = Number(v);
    if (!isFinite(v)) v = a;
    return Math.max(a, Math.min(b, v));
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ?nostore=1：只禁写、不禁读，与 model-desk 的偏好保存口径一致。
   * STORE_SYNC_OFF 是 js/config.js 的顶层 const，只存在于全局词法作用域，
   * 不是 window 属性，所以必须用裸标识符 + typeof 判存在。 */
  function storeOff() {
    try { return typeof STORE_SYNC_OFF !== 'undefined' && !!STORE_SYNC_OFF; }
    catch (e) { return false; }
  }

  function create(opts) {
    opts = opts || {};
    var root = opts.root || doc.querySelector('.md-app');
    var key = opts.storageKey || DEF_KEY;
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : function () {};
    var onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};
    var beforeOpen = typeof opts.beforeOpen === 'function' ? opts.beforeOpen : function () {};

    var panels = Object.create(null);
    var order = [];
    var cmds = Object.create(null);
    var cmdOrder = [];
    /* saved0：首次读到的存档快照。面板是逐个注册的，注册过程中触发的保存
     * 不能把「还没注册到的面板」的存档冲掉，否则隐藏一个大纲就会丢右侧尺寸。 */
    var saved0 = load();
    var state = saved0;

    var palette = null, palInput = null, palList = null, palCount = null;
    var palItems = [], palIdx = 0, palOpen = false, lastFocus = null;

    /* ---------------- 布局持久化 ---------------- */
    function load() {
      try { return JSON.parse(global.localStorage.getItem(key) || '{}') || {}; }
      catch (e) { return {}; }
    }

    function save() {
      if (storeOff()) return;
      var out = { v: 1, panels: {}, recent: (state.recent || []).slice(0, 8) };
      /* 保留尚未注册的面板（启动阶段逐个注册时，后注册的尺寸不能被前面的保存冲掉） */
      if (saved0 && saved0.panels) {
        Object.keys(saved0.panels).forEach(function (id) {
          if (!panels[id]) out.panels[id] = saved0.panels[id];
        });
      }
      order.forEach(function (id) {
        var p = panels[id];
        out.panels[id] = { size: Math.round(p.size), visible: visibleOf(p) };
      });
      state = out;
      try { global.localStorage.setItem(key, JSON.stringify(out)); } catch (e) {}
    }

    /* ---------------- 面板 ---------------- */
    function visibleOf(p) {
      if (typeof p.visible === 'function') return !!p.visible();
      return !!(p.el && !p.el.hidden);
    }

    function limitOf(p) {
      var w = root ? root.clientWidth : 0;
      /* 窗口还没量出宽度（隐藏 / 刚创建）时用静态范围，避免把存档尺寸压成最小值 */
      if (!w) return { min: p.min, max: p.max };
      var max = Math.min(p.max, Math.max(p.min, w - (p.reserve || 420)));
      return { min: p.min, max: Math.max(p.min, max) };
    }

    function applySize(p) {
      if (!p.el || p.resizable === false) return;
      var lim = limitOf(p);
      p.size = clamp(p.size, lim.min, lim.max);
      var vis = visibleOf(p);
      var px = (!vis && p.collapsedSize != null) ? p.collapsedSize : p.size;
      p.el.style.flexBasis = Math.round(px) + 'px';
    }

    function syncButtons() {
      if (!root) return;
      var bs = root.querySelectorAll('[data-md-panel]');
      Array.prototype.forEach.call(bs, function (b) {
        var p = panels[b.dataset.mdPanel];
        if (!p) return;
        var vis = visibleOf(p);
        b.classList.toggle('on', vis);
        b.setAttribute('aria-pressed', vis ? 'true' : 'false');
        b.title = (vis ? '隐藏' : '显示') + (p.title || '');
      });
    }

    function syncGutters() {
      order.forEach(function (id) {
        var p = panels[id];
        var vis = visibleOf(p);
        p.gutters.forEach(function (g) {
          if (p.axis === 'y') {
            /* 底部面板收起时保留分割条（拖动仍可展开），但标成不可拖 */
            g.hidden = false;
            g.classList.toggle('off', !vis);
            g.setAttribute('aria-disabled', vis ? 'false' : 'true');
          } else {
            g.hidden = !vis;
          }
        });
      });
      syncButtons();
    }

    function apply(id) {
      var p = panels[id];
      if (!p) return;
      applySize(p);
      syncGutters();
    }

    function registerPanel(spec) {
      if (!spec || !spec.id || !root) return null;
      var el = typeof spec.el === 'string' ? doc.querySelector(spec.el) : spec.el;
      if (!el) return null;
      var saved = state.panels && state.panels[spec.id];
      var defSize = spec.size != null ? Number(spec.size) : (spec.axis === 'y' ? 180 : 220);
      var p = {
        id: spec.id,
        title: spec.title || spec.id,
        el: el,
        axis: spec.axis === 'y' ? 'y' : 'x',
        side: spec.side === 'end' ? 'end' : 'start',
        resizable: spec.resizable !== false,
        size: defSize,
        def: defSize,
        min: spec.min != null ? Number(spec.min) : 140,
        max: spec.max != null ? Number(spec.max) : 560,
        collapsedSize: spec.collapsedSize == null ? null : Number(spec.collapsedSize),
        reserve: spec.reserve != null ? Number(spec.reserve) : 420,
        defVisible: spec.defVisible !== false,
        visible: spec.visible || null,
        setVisible: spec.setVisible || null,
        gutters: []
      };
      if (saved && saved.size != null) p.size = clamp(saved.size, p.min, p.max);
      if (!panels[p.id]) order.push(p.id);
      panels[p.id] = p;
      /* 恢复上次显隐：只在能读写、且确实不同的时候写 */
      if (saved && saved.visible != null && visibleOf(p) !== !!saved.visible && p.setVisible) {
        p.setVisible(!!saved.visible);
      }
      apply(p.id);
      return p;
    }

    function setSize(id, px, quiet) {
      var p = panels[id];
      if (!p || p.resizable === false) return 0;
      var lim = limitOf(p);
      var before = p.size;
      p.size = clamp(px, lim.min, lim.max);
      applySize(p);
      if (!quiet) save();
      if (before !== p.size) onChange(p);
      return p.size;
    }

    function setVisible(id, v) {
      var p = panels[id];
      if (!p || !p.setVisible) return false;
      p.setVisible(!!v);
      apply(id);
      save();
      onChange(p);
      return true;
    }

    function togglePanel(id, force) {
      var p = panels[id];
      if (!p) return false;
      return setVisible(id, force == null ? !visibleOf(p) : !!force);
    }

    /* 外观变化（别的入口直接改 hidden / class）后由外壳调用，把尺寸与持久化对齐 */
    function note(id) {
      var p = panels[id];
      if (!p) return;
      applySize(p);
      syncGutters();
      save();
    }

    /* ---------------- 分割条 ---------------- */
    function bindGutter(p, g) {
      var drag = null;
      g.addEventListener('pointerdown', function (e) {
        if (e.button !== 0 || !visibleOf(p)) return;
        drag = { x: e.clientX, y: e.clientY, size: p.size };
        g.classList.add('drag');
        try { g.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
      });
      g.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var d = p.axis === 'y' ? (drag.y - e.clientY) : (e.clientX - drag.x);
        if (p.side === 'end') d = -d;
        setSize(p.id, drag.size + d, true);
      });
      function end(e) {
        if (!drag) return;
        drag = null;
        g.classList.remove('drag');
        try { if (g.hasPointerCapture && g.hasPointerCapture(e.pointerId)) g.releasePointerCapture(e.pointerId); } catch (err) {}
        save();
        onChange(p);
      }
      g.addEventListener('pointerup', end);
      g.addEventListener('pointercancel', end);
      g.addEventListener('dblclick', function () {
        setSize(p.id, p.def);
        onChange(p);
      });
      g.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          togglePanel(p.id);
          return;
        }
        var step = e.shiftKey ? 24 : 8, d = 0;
        if (p.axis === 'y') {
          d = e.key === 'ArrowUp' ? step : (e.key === 'ArrowDown' ? -step : 0);
        } else if (e.key === 'ArrowRight') {
          d = p.side === 'end' ? -step : step;
        } else if (e.key === 'ArrowLeft') {
          d = p.side === 'end' ? step : -step;
        }
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        setSize(p.id, p.size + d);
        onChange(p);
      });
    }

    function addSplitter(panelId, where) {
      var p = panels[panelId];
      if (!p || !p.el || p.resizable === false || !root) return null;
      where = where || {};
      var g = doc.createElement('div');
      g.className = 'md-wb-gutter' + (p.axis === 'y' ? ' md-wb-gutter-y' : '');
      g.dataset.mdGutter = p.id;
      g.tabIndex = 0;
      g.setAttribute('role', 'separator');
      g.setAttribute('aria-label', (p.title || p.id) + '尺寸');
      g.title = '拖动调整' + (p.title || '') + '大小（双击复位，方向键微调）';
      if (where.after && where.after.parentNode) {
        where.after.parentNode.insertBefore(g, where.after.nextSibling);
      } else if (where.before && where.before.parentNode) {
        where.before.parentNode.insertBefore(g, where.before);
      } else if (p.el.parentNode) {
        p.el.parentNode.insertBefore(g, p.el);
      }
      p.gutters.push(g);
      bindGutter(p, g);
      syncGutters();
      return g;
    }

    /* ---------------- 命令 ---------------- */
    function registerCommand(spec) {
      if (!spec || !spec.id) return null;
      if (cmds[spec.id]) return cmds[spec.id];
      var c = {
        id: spec.id,
        label: spec.label || spec.id,
        group: spec.group || '通用',
        shortcut: spec.shortcut || '',
        keywords: spec.keywords || [],
        when: spec.when || null,
        run: typeof spec.run === 'function' ? spec.run : function () {},
        order: cmdOrder.length,
        hidden: !!spec.hidden
      };
      cmds[c.id] = c;
      cmdOrder.push(c.id);
      return c;
    }

    function allCommands() {
      var out = [];
      cmdOrder.forEach(function (id) { if (!cmds[id].hidden) out.push(cmds[id]); });
      return out;
    }

    function pushRecent(id) {
      var r = (state.recent || []).filter(function (x) { return x !== id; });
      r.unshift(id);
      state.recent = r.slice(0, 8);
      save();
    }

    function runCommand(id) {
      var c = cmds[id];
      if (!c) return { ok: false, reason: 'no-such-command' };
      if (c.when && !c.when()) return { ok: false, reason: 'not-available' };
      c.run();
      pushRecent(id);
      return { ok: true };
    }

    /* ---------------- 命令面板 ---------------- */
    function ensurePalette() {
      if (palette || !root) return palette;
      palette = doc.createElement('div');
      palette.className = 'md-palette';
      palette.id = 'mdPalette';
      palette.hidden = true;
      palette.innerHTML = [
        '<div class="md-pal-mask" data-md-pal="mask"></div>',
        '<div class="md-pal-box" role="dialog" aria-modal="true" aria-label="命令面板">',
        '  <div class="md-pal-top">',
        '    <span class="md-pal-ico" aria-hidden="true">⌘</span>',
        '    <input id="mdPalInput" class="md-pal-input" type="text" autocomplete="off" spellcheck="false"',
        '      placeholder="搜索命令：新建 / 挤出 / UV / 面板 / 着色…">',
        '    <span class="md-pal-count" id="mdPalCount"></span>',
        '  </div>',
        '  <div class="md-pal-list" id="mdPalList" role="listbox" aria-label="命令列表"></div>',
        '  <div class="md-pal-foot"><span>↑↓ 选择</span><span>Enter 执行</span><span>Esc 关闭</span>' +
        '<span class="md-pal-foot-r">Ctrl+Shift+P 随时打开</span></div>',
        '</div>'
      ].join('');
      root.appendChild(palette);
      palInput = palette.querySelector('#mdPalInput');
      palList = palette.querySelector('#mdPalList');
      palCount = palette.querySelector('#mdPalCount');

      palette.addEventListener('click', function (e) {
        var t = e.target;
        if (t && t.closest && t.closest('[data-md-pal="mask"]')) { closePalette(); return; }
        var row = t && t.closest ? t.closest('[data-md-pal-row]') : null;
        if (!row) return;
        palIdx = Number(row.dataset.mdPalRow) || 0;
        runPal();
      });
      palInput.addEventListener('input', function () { palIdx = 0; renderPalette(); });
      palInput.addEventListener('keydown', function (e) {
        if (e.isComposing) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (palItems.length) { palIdx = (palIdx + 1) % palItems.length; renderPalette(); }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (palItems.length) { palIdx = (palIdx - 1 + palItems.length) % palItems.length; renderPalette(); }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          runPal();
        } else if (e.key === 'Escape' || e.key === 'Esc') {
          e.preventDefault();
          e.stopPropagation();
          closePalette();
        }
      });
      return palette;
    }

    function scoreCmd(c, q) {
      if (!q) {
        var ri = (state.recent || []).indexOf(c.id);
        return (ri >= 0 ? 100 - ri : 0);
      }
      var hay = (c.label + ' ' + c.group + ' ' + c.keywords.join(' ')).toLowerCase();
      var i = hay.indexOf(q);
      if (i >= 0) return 1000 - i;
      /* 子序列匹配：输入「uv编」也能命中「UV 编辑器」 */
      var j = 0;
      for (var k = 0; k < hay.length && j < q.length; k++) if (hay[k] === q[j]) j++;
      return j === q.length ? 200 - (hay.length - q.length) : -1;
    }

    function renderPalette() {
      if (!palette || !palInput) return;
      var q = String(palInput.value || '').trim().toLowerCase();
      var rows = allCommands().map(function (c) { return { c: c, s: scoreCmd(c, q) }; })
        .filter(function (x) { return x.s >= 0; })
        .sort(function (a, b) { return b.s - a.s || a.c.order - b.c.order; })
        .slice(0, 60);
      palItems = rows.map(function (x) { return x.c; });
      if (palIdx >= palItems.length) palIdx = Math.max(0, palItems.length - 1);
      var html = '';
      palItems.forEach(function (c, i) {
        var off = !!(c.when && !c.when());
        html += '<button type="button" class="md-pal-row' + (i === palIdx ? ' on' : '') + (off ? ' off' : '') +
          '" data-md-pal-row="' + i + '" role="option" aria-selected="' + (i === palIdx) + '">' +
          '<span class="md-pal-g">' + esc(c.group) + '</span>' +
          '<span class="md-pal-l">' + esc(c.label) + '</span>' +
          (c.shortcut ? '<kbd>' + esc(c.shortcut) + '</kbd>' : '') +
          '</button>';
      });
      if (!palItems.length) html = '<div class="md-pal-empty">没有匹配的命令</div>';
      palList.innerHTML = html;
      if (palCount) palCount.textContent = palItems.length + ' 项';
      var on = palList.querySelector('.md-pal-row.on');
      if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
    }

    function runPal() {
      var c = palItems[palIdx];
      if (!c) return;
      closePalette();
      var r = runCommand(c.id);
      if (!r.ok) onStatus('命令不可用：' + c.label, true);
    }

    function openPalette(prefill) {
      if (!ensurePalette()) return;
      beforeOpen();
      lastFocus = doc.activeElement;
      palette.hidden = false;
      palOpen = true;
      palIdx = 0;
      palInput.value = prefill == null ? '' : String(prefill);
      renderPalette();
      try { palInput.focus(); palInput.select(); } catch (e) {}
    }

    function closePalette() {
      if (!palette || palette.hidden) return;
      palette.hidden = true;
      palOpen = false;
      var lf = lastFocus;
      lastFocus = null;
      if (lf && lf.focus && lf !== doc.body) { try { lf.focus(); } catch (e) {} }
    }

    /* ---------------- 布局复位 / 摘要 ---------------- */
    function resetLayout() {
      state = { recent: (state.recent || []).slice(0, 8) };
      order.forEach(function (id) {
        var p = panels[id];
        p.size = p.def;
        if (p.setVisible) p.setVisible(p.defVisible);
        apply(p.id);
      });
      save();
      onChange(null);
    }

    function sync() {
      order.forEach(function (id) { apply(id); });
    }

    function describe() {
      var out = { panels: {}, commands: cmdOrder.length, recent: (state.recent || []).slice(), paletteOpen: palOpen };
      order.forEach(function (id) {
        var p = panels[id];
        out.panels[id] = {
          size: Math.round(p.size),
          visible: visibleOf(p),
          resizable: p.resizable !== false,
          min: p.min,
          max: p.max
        };
      });
      return out;
    }

    return {
      registerPanel: registerPanel,
      addSplitter: addSplitter,
      registerCommand: registerCommand,
      commands: allCommands,
      runCommand: runCommand,
      setSize: setSize,
      setVisible: setVisible,
      togglePanel: togglePanel,
      note: note,
      sync: sync,
      resetLayout: resetLayout,
      describe: describe,
      openPalette: openPalette,
      closePalette: closePalette,
      paletteOpen: function () { return palOpen; }
    };
  }

  global.MDWorkbench = { create: create };
})(window);

/* ============================================================
 * 多视图 App · 基础层（mv-core）
 *
 * 常量与纯函数已经搬到 js/view-settings.js（与建模 App 共享的唯一真源）。
 * 这里只保留 MV 命名空间、存档 key 和几个到处都是的 DOM 小工具，
 * 其余全部从 ViewSettings 取别名，保证两个 App 的参数完全一致。
 * ============================================================ */
(function () {
  'use strict';

  var VS = window.ViewSettings;
  if (!VS) throw new Error('mv-core.js 必须在 view-settings.js 之后加载');
  var MV = window.MV = window.MV || {};

  /* 存档 key 由参数内核统一给出：视图工坊与建模 App「渲染视图」共用这一份配置 */
  MV.SET_KEY = VS.SET_KEY;

  MV.VIEW_ORDER = VS.VIEW_ORDER;
  MV.PRESETS = VS.PRESETS;
  MV.MODES = VS.MODES;
  MV.CAMS = VS.CAMS;
  MV.EX_SIZES = VS.EX_SIZES;
  MV.EX_GAPS = VS.EX_GAPS;
  MV.COLS = VS.COLS;

  MV.isHex = VS.isHex;
  MV.cloneDef = VS.cloneDef;
  MV.autoCols = VS.autoCols;
  MV.viewName = VS.viewName;
  MV.countLabel = VS.countLabel;
  MV.exportLayout = VS.exportLayout;
  MV.cellTxt = VS.cellTxt;
  MV.depthThreshOf = VS.depthThreshOf;
  MV.fmtPct = VS.fmtPct;
  MV.fmtN = VS.fmtN;
  MV.fmtMB = VS.fmtMB;
  MV.friendly = VS.friendly;
  MV.fieldValid = VS.fieldValid;

  /* ---------- DOM 小工具（本 App 自己用，不进共享内核） ---------- */

  MV.$ = function (id) { return document.getElementById(id); };

  MV.cls = function (el, name, on) { if (el) el.classList[on ? 'add' : 'remove'](name); };

  MV.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
})();

/* ============================================================
 * 多视图 App · 参数与状态（mv-state）
 *
 * 参数表 FIELDS、默认值、存档读写、renderOpts 的真源都在 js/view-settings.js
 * （与建模 App 属性面板的「渲染视图」共用同一套配置）。本文件只保留：
 *   - 本 App 的界面状态（模型列表、当前模型、预览结果、选中的图层…）
 *   - 把 MV.state 接到共享内核上的几个兼容函数（loadSet / saveSet / renderOpts）
 * ============================================================ */
(function () {
  'use strict';

  var MV = window.MV;
  if (!MV) throw new Error('mv-state.js 必须在 mv-core.js / mv-layers.js 之后加载');
  var VS = window.ViewSettings;
  if (!VS) throw new Error('mv-state.js 必须在 view-settings.js 之后加载');

  /* 纯界面状态（selected / openLayer / busy / error）不进存档；
   * 渲染参数全部来自参数表，state 里不再手抄一遍默认值。 */
  var state = MV.state = {
    open: false,
    models: [],
    cur: null,            // { id, name, src }
    uv: null,             // 上一次描边的结果 { edges, hasUV, drawn }
    out: null,            // viewGrid 结果
    pick: -1,
    selLayer: '',         // 图层面板里选中的那一层（只影响参数区，不进存档）
    openLayer: '',        // 属性面板展开的是哪一层（同上，纯界面状态）
    rightTab: 'layers',   // 右栏当前页签：layers / export / proj（纯界面状态）
    proj: null,           // 投射纹理结果
    projSrc: null,        // 上一次导入的生图
    projProg: null,       // 投射进度
    busy: '',
    error: '',
    loaded: false
  };

  var FIELDS = MV.FIELDS = VS.FIELDS;

  /* 渲染参数全部来自参数表：state 里不再手抄默认值 */
  FIELDS.forEach(function (f) { state[f.k] = VS.cloneDef(f.def); });

  function loadSet() { return VS.merged(MV.SET_KEY); }
  /* 本 App 作为广播发起方的标识：收到自己那一次就不回灌 */
  var SRC = { mv: true };
  function saveSet() { return VS.saveFrom(state, MV.SET_KEY, SRC); }
  function publishSet() { return VS.publish(MV.SET_KEY, VS.collect(state), SRC); }
  function applySet(d) { return VS.applyTo(state, d); }
  function resetSet() { VS.resetTo(state); VS.saveFrom(state, MV.SET_KEY, SRC); }
  function renderOpts(pass, layout, forExport) { return VS.renderOptsFor(state, pass, layout, forExport); }

  MV.loadSet = loadSet;
  MV.saveSet = saveSet;
  MV.publishSet = publishSet;
  MV.applySet = applySet;
  MV.resetSet = resetSet;
  MV.renderOpts = renderOpts;

  /* 建模 App 属性面板改了配置：内存广播到这里 → 灌进 state、回填控件、重渲。
   * 窗口没打开时只更新 state，下次 open() 会按共享配置重新画。 */
  if (VS.watch) {
    VS.watch(MV.SET_KEY, function (d, src) {
      if (src === SRC) return;
      VS.applyTo(state, d);
      if (!state.open) return;
      /* 参数可能在任意页签上显示：先重画依赖参数的列表 / 图层 / 导出预览，
       * 再把常驻控件的值回填（它们不会因为重画而更新）。 */
      if (typeof MV.paint === 'function') MV.paint();
      if (typeof MV.syncInputs === 'function') MV.syncInputs();
      if (state.cur) MV.render();
    });
  }
})();

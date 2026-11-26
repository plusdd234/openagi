/* ============================================================
 * 多视图 App · 图层定义（mv-layers）
 *
 * 图层名字、固定位、默认顺序、不透明度归一都已在 js/view-settings.js。
 * 这里只做别名，保证「视图工坊」与「建模 App · 渲染视图」用同一张图层表。
 * ============================================================ */
(function () {
  'use strict';

  var VS = window.ViewSettings;
  if (!VS) throw new Error('mv-layers.js 必须在 view-settings.js 之后加载');
  var MV = window.MV;
  if (!MV) throw new Error('mv-layers.js 必须在 mv-core.js 之后加载');

  MV.LAYER_META = VS.LAYER_META;
  MV.LAYER_ORDER_DEF = VS.LAYER_ORDER_DEF;
  MV.LAYER_ORDER_OLD = VS.LAYER_ORDER_OLD;
  MV.LAYER_ORDER_OLD2 = VS.LAYER_ORDER_OLD2;
  MV.defaultOpacity = VS.defaultOpacity;
  MV.normalizeOpacity = VS.normalizeOpacity;
  MV.normalizeLayerOrder = VS.normalizeLayerOrder;
})();

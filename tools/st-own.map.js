/*
 * st-own.map —— 建模 App 共享状态 `st` 的**域归属表**（唯一真源）
 *
 * 为什么需要这张表：
 *   `st` 是单 IIFE 里那块共享状态，现在 **98 个一级键**，没有任何所有权标注。
 *   谁用到谁往上塞 —— 于是出现了 32 个「某功能的私有临时状态」摊在一级
 *   （extrudeGizmo / extrudeDrag / extrudeHover 三件套、hbOpen / hbHover /
 *   hbZones / hbPanel 四件套、dockToken / dockLoading / dockErr 三件套…），
 *   还有 8 个键**定义块里根本没有**，是运行时第一处赋值挂上去的
 *   （toolSession / previewHost / toolsBooted…），读的时候 `undefined` 也照跑。
 *
 * 这张表不改变任何运行行为。它的作用是让两种事故**当场变红**：
 *   ① 有人往 `st` 塞一个没登记的键 → `tools/st-own.js` 报「未登记」
 *   ② 有人改了定义块（加键/删键）却没改这张表 → 报「与定义块不一致」
 *
 * 域（domain）就是以后切子对象的边界。别按字母切、别按行数切，
 * 按「这些键总是在一起被读写」切 —— 比如 quadMax / quadDown / quadClick
 * 三个永远只服务于四视图交互，它们就该一起走。
 *
 * `dyn: true` 的含义：**定义块里没有这个键**，它在运行期第一次赋值时才出现。
 * 守卫会双向核对（见 tools/st-own.js ③），所以 `dyn` 不是给人看的注释，是判据。
 *
 * 用法：node tools/st-own.js          （守卫，违规退出码 1）
 *       node tools/st-own.js --list   （按域打印现状）
 */
module.exports = {
  /* 域 → { title, keys }。顺序不代表优先级，只是阅读顺序。
   * 每个域以后的归宿：要么变成模块私有 state，要么变成 `st.<域>` 子对象。 */
  domains: {
    viewport: {
      title: '视口与渲染（宿主 DOM / 渲染器 / 相机 / 主循环）',
      keys: ['host', 'stage', 'canvas', 'overlay', 'statusEl', 'hudEl', 'renderer', 'scene',
        'camera', 'controls', 'running', 'raf', 'resizeObs', 'lights', 'edgeLines', 'vertPoints', 'navAlt',
        /* 按需渲染的两个判据 + 视口条上的灯光预设（真光源在 lights 里，这里只是选中的名字） */
        'holdUntil', 'frameSig', 'lightingPreset']
    },
    doc: {
      title: '文档与当前对象（多对象 v2.1 的指针，不是真源）',
      keys: ['doc', 'node', 'mesh', 'pivot', 'selected', 'nodeIds', 'history',
        'editBefore', 'txBefore', 'pivots', 'autoName']
    },
    selection: {
      title: '选择与拾取态（S1）',
      keys: ['selMode', 'sel', 'selGroup', 'pickDown', 'noPick', 'isolate',
        /* 对象选择的 12 棱包围盒高亮 + 组件预选幽灵（挂 scene，跨 pivot） */
        'objSelGroup', 'hoverPick', 'hoverAt']
    },
    transform: {
      title: '变换与操纵器（模式 / 吸附 / 组件变换中间量）',
      keys: ['mode', 'space', 'snap', 'gizmo', 'compPivot', 'compIdx', 'compDrag', 'edgeRecs']
    },
    faceCtrl: {
      title: '捏脸控制器（流明同款：脸上操控点 / 增益 / 线圈高亮）',
      keys: ['ctrlLayer', 'ctrlSig', 'ctrlHi']
    },
    quad: {
      title: '四视图（V7）：每格一个控制器，只有激活那个 enable',
      keys: ['quad', 'quadCams', 'quadCtl', 'quadActive', 'quadMax', 'quadDown', 'quadClick', 'viewName']
    },
    view: {
      title: '显示与着色（平涂 / UV 岛着色 / 网格 / 大纲搜索）',
      keys: ['shading', 'showGrid', 'gridHelper', 'outlineQuery']
    },
    panels: {
      title: '面板 / 菜单 / 全局小状态（页签、浮层、忙锁、状态条计时器）',
      keys: ['propPage', 'tbKind', 'showProps', 'showToolbox', 'menu', 'toolPanel', 'texOpen', 'prefs', 'uiReady', 'busy', 'statusTimer',
        /* 编辑器模式（建模/绘制）+ 视口条下拉 + 面板显隐 + 浮动菜单 */
        'editor', 'paintTab', 'outlineTab', 'shelfTab', 'panels', 'pop', 'popItems', 'popAnchor', 'expFmt',
        /* 关卡面板的「移入目标」：第一次点 ☑ 才赋值（dyn） */
        'levelsTargetId']
    },
    dock: {
      title: '内容浏览器（底部 dock）：token 用来作废旧请求',
      keys: ['dock', 'dockBody', 'dockOpen', 'dockLoading', 'dockAssets', 'dockErr', 'dockThumbs', 'dockToken']
    },
    tools: {
      title: '工具会话（M6a）+ 各工具的私有拖拽态 + 软选择 + 热盒',
      keys: ['tool', 'gest', 'soft', 'softDrag', 'softInfo', 'hbOpen', 'hbHover', 'hbZones',
        'hbPanel', 'pointer', 'uv'],
      /* ⚠ 这个域仍是增长热点：10 个键里 6 个是「某个功能的私有瞬时态」。
       * 每加一个工具就往这里长 3 个键。
       * 已迁出两个（都因为「有主了」就不再需要 st）：
       *   · `toolSession`（2026-11-13）：SeedTools 会话状态的镜像，双写必然不同步。
       *     查当前会话用 `SeedTools.current()` / `isLive(id)`。
       *   · `extrudeGizmo / extrudeDrag / extrudeHover`（2026-11-13）：
       *     搬进 IIFE 内的模块私有变量 `EXGZ`。理由见 model-desk.js 里那段注释 ——
       *     gizmo 组要跨会话复用（不能塞 SeedTools 的 ctx，那玩意每次 begin 都是新对象），
       *     而三个键和文档 / 选择 / 四视图毫无关系，放 st 一级等于没有主人。 */
      hot: true
    },
    cube: {
      title: 'ViewCube（只剩 cube 对象本身；拖拽/悬停/单击计时已搬进 md-viewcube 闭包）',
      /* 2026-11-13：cubeDrag / cubeHover / cubeClickTimer 三个键**全部只在 md-viewcube.js**
       * 里出现 —— 模块自己就有闭包，改 `var` 即可，连 st 都不该碰。
       * 留在这里的判据：`cube` 被外壳（__debug）和模块同时读，才算真共享。 */
      keys: ['cube']
    },
    paint: { title: '绘画工作区（笔刷参数 + 工作副本 canvas）', keys: ['paint'] },
    /* 两个「生成器面板」：prim 只放参数（形状/尺寸/段数），真正的几何在生成时才算；
     * comp 同理 —— 只存用户上次的选择，参数本身归组件源（js/md-lumen-bridge.js）。
     * compLive = 组件的**运行时状态**（眨眼相位…），按节点 id 存、不存盘、不进历史。
     * 它和 comp.params 是两回事：混在一起存盘会把当前相位写进文档。 */
    prim: { title: '基础体 / 组件面板（M5 + 生成器）', keys: ['prim', 'comp', 'compLive'] },
    preview: {
      title: '工具预览替身（M6a 把真网格藏起来、临时画一份预览）',
      keys: ['previewHost', 'previewMesh', 'previewHiddenObjs']
    },
    iso: { title: '隔离显示（只影响视口，不写 node.visible）', keys: ['isoComp', 'isoFaceCount'] },
    misc: {
      title: '杂项（进了组件模式后回到物体模式用）+ P0 状态分区访问器',
      /* st.view / st.edit / st.panel 是 partitionState() 建出来的三张分区表，
       * 每个字段仍是定义块里那个键（getter/setter 指回原处），这里登记是为了让
       * 「未登记的 st 键被读写」不误报。 */
      keys: ['lastCompMode', 'toolsBooted', 'view', 'edit', 'panel']
    }
  },

  /* 定义块里没有、运行期才挂上去的键。守卫会核对：
   * 这里的键**必须**真的不在 `var st = {` 里；不在这里的键**必须**在定义块里。 */
  dynamic: ['previewHost', 'previewMesh', 'previewHiddenObjs',
    'toolsBooted', 'isoComp', 'isoFaceCount', 'lastCompMode',
    /* 导出格式页签：第一次点开导出面板时才赋值（默认值由 EXPORT_FORMATS[st.expFmt] 兜着） */
    'expFmt',
    /* 下拉菜单的锚点按钮：openPop() 时才第一次赋值 */
    'popAnchor',
    /* 关卡面板的「移入目标」：第一次点 ☑ 才赋值 */
    'levelsTargetId',
    /* P0 状态分区 st.view / st.edit / st.panel：定义块里没有，由 partitionState() 建；
     * 三者是同一批字段的**访问器**（defineProperty 指回原键），不是新状态。 */
    'view', 'edit', 'panel'],

  /* 建模 App 读 `st` 的文件。已抽出去的 7 个部件也是通过 ctx.st 读写同一份状态，
   * 所以它们必须一起扫 —— 只扫外壳会漏掉一半的写入方。 */
  files: ['js/model-desk.js', 'js/md-paint.js', 'js/md-isolate.js', 'js/md-history.js',
    'js/md-viewcube.js', 'js/md-objops.js', 'js/md-uv-editor.js', 'js/md-proj-bake.js',
    'js/md-texmix.js'],
  stateFile: 'js/model-desk.js'
};

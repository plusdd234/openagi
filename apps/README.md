# apps/ —— 一个目录就是一个 App

> 总规范见根目录 [`AGENTS.md`](../AGENTS.md)：App 开发、测试、文件管理、并行协作以那里为准。
> 本文件只补充 App 目录层面的细则。

**给并行开发的 AI 看的三句话**：只写你自己的 `apps/<id>/` 目录；不要碰 `index.html`、`js/`、`css/`；
写完跑 `node tools/app-scan.js`，再跑 `node tools/app-registry.js` 确认没踩坑。

---

## 加一个 App 的完整流程

```bash
cp -r apps/hello apps/<你的id>     # 1. 复制模板（Windows: xcopy /E /I apps\hello apps\<id>）
# 2. 改 app.js 里的 id / name / title / icon / mount，改 app.css
node tools/app-scan.js             # 3. 生成清单
node tools/app-registry.js         # 4. 体检（36 条，含「切回后用户输入还在」）
```

第 3 步是必须的：`apps/manifest.js` 是**生成物**，把所有 `apps/*/app.js` 内联进去。
不跑它，你写的 App 不会出现在桌面上。

---

## 两个 AI 同时干活：一个 AI 一个 worktree

上面那套解决了「**文件**不重叠」，但两个人改同一个 `apps/<id>/` 时改的仍是**同一份文件**。
要真并行，就得各写各的工作区（`tools/wt.js`，2026-11-13 落地）：

```bash
# 在主仓：给这个 App 开一块独立工作区（分支 app/<id>，目录在仓库**外面**）
node tools/wt.js new search

# 它会打印一张「任务卡」，整段贴给那个 AI —— 那张卡自带边界说明，不用你再解释

node tools/wt.js list            # 谁在干什么、改了哪些文件、有没有越界
node tools/wt.js status search   # 只看一个
node tools/wt.js merge search    # 合回主仓（自动重算 manifest + 跑守卫，失败整体回滚）
node tools/wt.js rm search       # 拆掉工作区
```

**合并时的三道闸**，全自动：

1. **越界拦截** —— 分支只许改 `apps/<id>/` 和 `apps/manifest.js`。
   动了 `js/` `index.html` `css/` 一律拒绝（确实要合加 `--allow-shared`，并逐条人工过目）。
   这是「文件不重叠」那套机制的运行时兜底：光有目录约定，AI 不会自己遵守。
2. **manifest 冲突自动解** —— 每个分支都重算过 `apps/manifest.js`，合并必然撞。
   它是生成物，所以冲突只做「挑一边 → 按磁盘上的 apps/ 重新生成」，不让人手工解。
3. **门禁** —— `app-scan --check` + `ns-guard` + `css-links`，纯 node 秒级。
   任何一条红就 `git merge --abort`，主仓回到合并前，不会留下半吊子状态。

几条**已经踩过**的坑（脚本里都处理了，但你要知道为什么）：

- **worktree 放在仓库外面**（默认 `<仓库上级目录>/openagi-wt/<id>`）。
  放里面会让 `grep -r`、文件树、打包白名单全看见两份代码。
- **`node_modules` 用 junction 共享**，不重复 `npm install`（electron 一个就 200MB+）。
  ⚠ 拆工作区前脚本会**先摘掉链接**：直接删目录时 rmdir 会顺着链接把主仓的
  `node_modules` 一起端掉 —— 这是整个流程里唯一有破坏性的地方。
- **`vendor/` 被 `.gitignore` 挡着**，worktree 从提交里长出来 → 天然没有
  `three.min.js` / 三个 loader / fflate / 模型商店的羊驼头。不补就是满屏
  `ERR_FILE_NOT_FOUND`（图标丢、模型加载器 undefined）。脚本建的时候会补「主仓有、这边缺」的。
- **别在主仓和 worktree 里同时 `npm run dev`**：Electron 有单实例锁，后起的会静默退出。

---

### 示例

```js
(function () {
  registerApp({
    id: 'myapp',                       // 唯一，等于目录名；是标签和注册表的键
    name: '我的应用',                   // 桌面图标下的字
    title: '我的应用',                  // 窗口标题
    sub: '一句话说明',
    icon: '<svg viewBox="0 0 24 24">…</svg>',   // 24×24，描边色用 currentColor
    css: ['apps/myapp/app.css'],        // 可选，打开时才注入
    mount: function (body) {            // 在这里画界面
      if (body.dataset.ready === '1') return;   // ← 必须幂等，见下
      body.innerHTML = '…';
      body.dataset.ready = '1';
    }
  });
})();
```

---

## 六条禁令（都是「能跑但会坏」的那种）

1. **整个 `app.js` 包在 `(function(){ … })();` 里。**
   不包的话你的顶层函数会落到和 1175 个名字同一个 window 作用域上。两个 App 各写一个
   `openViewer()` 时，git 合并**零冲突**，运行时后者静默覆盖前者 —— 不报错、不警告。
   这就是并行开发里唯一版本控制不会告诉你的错误。`node tools/ns-guard.js` 能查出来。

2. **`mount()` 必须幂等。**
   `openDeskApp` 每次翻到你都会调 `open()` → `mount()`，不是只调第一次。
   每次都重建 `innerHTML` 会把用户的输入、滚动位置、展开状态全冲掉。
   判据用 `body.dataset.ready`，画过一次就只刷新数据。

3. **不要写 `#<winId> { width / height }`。**
   App 页铺满靠的是 `.dapp-host .os-win { position:absolute; inset:0; width:auto }`，
   而 id 选择器的特异性高于它 —— 你一写尺寸，窗口就缩成一个小卡片浮在左上角。
   尺寸交给外层，内容用 flex 自适应。

4. **不要再加一层大 padding。**
   `.dapp-host .os-win-body` 已经有 `16px 18px 18px`，这里再来一遍就是双重留白。

5. **不要覆盖 `.os-win` / `.os-win-body` / `.desk-app` 这类公共类。**
   你的 CSS 只在这个 App 打开时注入，但注入之后就是全局生效的，会波及别的 App。
   选择器统一用 `.myapp-*` 前缀或 `#myappWin`。

6. **不许碰 `window.openagiDesktop`，不许读 localStorage 里的 `llmKey`。**
   那是桌面桥（88 个方法：fs 读写、命令执行、引擎控制）。现在所有 App 都是自己写的所以能接受，
   一旦有第三方代码进来就是漏洞。要调模型用 `llmConn()`，要存东西用 `blob-store`。

---

## 为什么是「内联」而不是 `<script src>`

`file://` 下 `fetch('app.html')` 会直接 `Failed to fetch`（opaque origin，实测过），
所以窗口 DOM 只能写在 JS 里；`document.write` 插脚本又容易被浏览器干预机制挡、且依赖解析时机。
内联是 `file://` 和 `app://` 下都确定可行的唯一形式。

代价是 `manifest.js` 里行号会偏移 —— 所以每块前面都写了 `/* ---- apps/<id>/app.js ---- */`，
报错时按注释找回去。

---

## 窗口 DOM 很长怎么办：`body.js`

`registerApp` 的 `body` 是个字符串，几百行 DOM 塞在 `app.js` 里会读不下去。
把它单独放 `apps/<id>/body.js`，里面只做一件事：

```js
window.MV_BODY = `<div class="mv-wrap"> … </div>`;
```

然后 `app.js` 里写 `body: window.MV_BODY`。`app-scan` 会**自动把它排在 `app.js` 之前**内联进清单，
不用改 `index.html`。

好处不止是整齐：这个字符串是**全站唯一一份**。多视图以前在 `index.html` 和 `multiview.html` 里各存一份
同样的 204 行 DOM，靠测试比对 30 个 id 来「保证一致」—— 那只能保证当下一致，改一处漏一处就散架。
现在 `multiview.html` 也 `insertAdjacentHTML('beforeend', window.MV_BODY)`，两处引用同一个变量。

⚠ `body.js` 不是一个 App，不要给它写 `registerApp`；`app-scan` 只扫 `app.js`。

---

## 相关文件

| 文件 | 作用 |
| --- | --- |
| `js/app-registry.js` | `registerApp()`：造窗口、按需注入 css/scripts、写进三张表 |
| `apps/manifest.js` | **生成物**，别手改 |
| `tools/app-scan.js` | 扫描 `apps/*/app.js` 生成清单；`--check` 只校验不写盘 |
| `tools/app-registry.js` | 体检 36 条：注册 / 打开 / 幂等 / 关闭 / 防护 / 清单一致 |
| `tools/apps-all.js` | 逐个打开全部 App：宿主真有内容、骨架撤除、铺满、标签高亮、零报错 |
| `tools/desk-tabs.js` | 顶栏切换条：返回桌面后标签仍在、切标签不重跑 `open()` |
| `tools/ns-guard.js` | 跨文件重名、重复 id、未接线脚本（并行开发必跑） |
| `tools/wt.js` | 一个 AI 一个 worktree：`new / list / status / merge / rm` |

---

## 迁移状态：全部 App 都在 `apps/` 里了（2026-11-12）

老写法是「`index.html` 里一段 `.os-win` 块 + `desk-shell.js` 里三张表各加一行」，
两处都是**所有 App 共用的同一段文本**，两路 AI 同时加 App 必冲突。现在：

| App id | 目录 | 备注 |
| --- | --- | --- |
| `chat` | `apps/chat/` | 输入条 `#deskAiWrap` 跟着窗口归属搬进 `#chatWin` |
| `store` | `apps/store/` | |
| `comfy` | `apps/comfy/` | |
| `gallery` | `apps/gallery/` | 同时注册 `modelLib`，两者共用 `#libWin` |
| `imglab` | `apps/imglab/` | 壳在 App 目录，编辑器在 `js/ps-*.js`；位图 / 矢量 / 3D 绘制三工作区（F2 / F3 / F4）。3D 仍是 PS 界面：工具箱、选项栏、图层面板与文档标签都保留，只把中间画布换成 three.js 视口；`js/ps-3d.js` 支持「生成遮罩」（UV 空间单图）与「添加遮罩」（按当前视角正交投影，每个可见 UV 岛生成一个带蒙版的图层，收进图层组，可到位图模式逐层绘制）。「文件 → AI 绘制 SVG…」由语言模型直接产出矢量 SVG 并保存（对外 `psLab.aiDraw / saveSvg / aiSvg`）。右侧「历史记录 / 色板 / 助手」标签里的「助手」是图像处理助手：对话调用 `draw_svg`（生成 SVG）、`save_svg`（保存）、`paint_svg`（分图层 / 分组 / 分步骤画进画布，每步单独入历史，Ctrl+Z 逐步撤回）、`place_svg`（单图层放入画布）四个工具，模型回复走「一轮一个 JSON」协议；图层名优先取 SVG 元素的 `data-name / aria-label / <title> / id / class` 并翻成中文（eye-left → 左眼、tentacle-1 → 触手 1），`path1 / layer2` 这类机器 id 退回形状兜底；助手面板底部显示 token 消耗（提示 / 输出、对话 / 绘制次数，接口未返回 usage 时标注估算）；模型不可用（断网 / CORS / 未配置）时整轮降级到本地模板绘制（鱼 / 企鹅 / 猫 / 风景 / 树 / 花 / 房子 / 星空 / 抽象）并自动分步绘制到画布，只提示一次原因、不再连环报错；编排调用 `max_tokens` 600，`paint_svg` 成功后不再多问一轮，用户说「画到画布 / 分图层 / 分步骤」时 draw 完直接绘制；对外 `psLab.assistant.ask / open / localDraw / paint / script / usage / state` |
| `modeldesk` | `apps/modeldesk/` | 属性面板「纹理生成」页按三步流程排：① 渲染模型结构（多视图预览，视图组 / 画布 / 显示 / 图层 / 导出等参数折叠段默认收起）→ ② AI 生成上色（Tripo 生图）→ ③ 纹理生成（导出当前对象或本地模型 → 助手 `/tex` 上传 Tripo「纹理生成」→ 抓回贴图）。**① 预览与 ③ 上传的目标对象以「选中的对象」为准**（单选即刚点的那一个；多选时退回激活对象），进入页面时若激活对象与单选不一致会先对齐，①②③ 标题都写明当前对象名，避免「选衣服却渲染头发」。③ 默认**保留原 UV**（先校验 GLB 有 `TEXCOORD_n`）；拉回的贴图作为最上层**纹理图层**叠加到当前对象所用材质槽（MIX `addLayer` + `flipY:false` 的 glTF 原生朝向），并**按当前对象自动生成 UV 覆盖遮罩**挂到该层（对象 UV 面片铺成白色 / 透明底，白=显示、透明=隐藏；UV 越界时自动跳过遮罩），贴图只落在该对象自己的 UV 岛上；合成后视口模型立即更新，材质页里还能隐藏 / 调不透明度 / 烘焙。生成等待期间，只在**本次生成的那个对象**表面注入**世界空间滚动条带**（`onBeforeCompile` 注入，按对象 id 限定作用域，场景里其它模型不受影响；busy 结束原样还原，不进文档 / 历史）；取消保留时按 Tripo 重排 UV 拉回带贴图 GLB 并作为新对象导入。参考图支持多视图（最多 4 张，按 前 / 左侧 / 右侧 / 后 各写一个槽位；助手 `findTexRefSlots` 按槽位文字+面积/坐标识别，只填部分时从「前」开始；参考图除文件选择外还支持 **Ctrl+V 直接粘贴**剪贴板图片，只在纹理生成页可见时接管，**② 的「＋ 参考图」与 ③ 的多视图槽位都支持**（按最后一次点击的区域判定；没有点击记录时默认 ③）；① 的预览图与 ② 的结果图**右键即复制为 PNG 到剪贴板**（Electron 走 `openagiDesktop.copyImage`，浏览器走 `ClipboardItem`），复制后可直接粘到 ② / ③ 当参考图。「绘画工具箱 > 图层」同时列出**绘画产生的笔迹 / 投射 / 模糊层**（TexStack ops）：笔迹 / 模糊排在贴图图层之上、投射层排在混合层与底层之间（与合成顺序一致），标题层数含绘制层；每层可单独显隐（`on:false` 也按 v4 `ops` 落盘，全部隐藏时回到白模 / 底座，重开页面不丢层）、双击改名、↑/↓ 调序、× 删除，显隐与删除都进撤销历史。遮罩生成走「整张并集一次 fill + 同色细描边」，相邻面共享边不留缝，贴图上不会出现白色线框。绘制按 **PS 口径的「当前绘制层」**：笔迹并进当前选中的笔迹层，不再一笔一层；点列表里的笔迹行即可切换目标层（高亮红框 + 「· 当前绘制层」标注），「＋ 绘制层」显式新建空层；橡皮 / 模糊按同参数并入最上方的同类层，不会连续擦 / 糊出一堆层。合并时生成一张新 canvas（旧层对象留给撤销），空层不落盘，隐藏当前层会自动取消选择、回落到最上面的普通笔迹层。**橡皮 / 模糊笔拖动只做脏块增量合成**：`rec.underCv` 缓存「底座 + 混合层」，每帧只按笔刷包围盒重建该块笔迹层并叠加（模糊同样只重算外扩后的包围盒，`blurMasked(cv,mask,r,box)`），整图重算只在图层 / 可见性 / 显隐等状态变化时发生；`TB.compose` 的临时画布改为复用，`cfg` 变更签名不再把 `ops` 算进去（否则每抬一次笔都会重解码图层、让下一笔第一帧整图重算）。`mixStats()` 的 `compose` 是整图重算次数、`live` 是脏块增量次数，探针直接断言拖动期间 `compose` 不增长且擦除像素确实减少。**OBJ 包导出**按「对象 × 材质槽」收集导出根上实际挂着的贴图（节点 AI 贴图 / 组件表面如头模的脸也会进包，不再只拷材质槽里的身体和头发），每个对象写一条 `o`、每个材质分组写 `g` + `usemtl`，面直接取文档网格的原始多边形（四边面不被三角化）；OBJ 没有形态键字段，形态键（名字 / 权重 / 相对位移 base64）另存为 `<文件名>.shapes.json`，需要可编辑形态键请导出 GLB / FBX。**FBX 包导出**共用同一份材质清单（节点 AI 贴图 / 组件表面同样进包），每个对象一个 `Model`、材质按对象 × 槽命名并各自连回所属对象，不再按槽下标全局合并；文件为**二进制 FBX 7.4**（Blender 4/5 明确拒绝 ASCII FBX，导入后场景是空的 —— 用户报的「FBX 导入其他建模软件后没看到模型」就是这条），对象名用 `<名字>\x00\x01<类名>` 的 Maya / Blender 约定（Blender 导入器按这个分隔符硬切类名），`UnitScaleFactor = 100`（本 App 以米为单位，导入后 1 单位 = 1 米，不会缩成 1.7 厘米看不见）；形态键写成 FBX 的 `BlendShape` / `BlendShapeChannel` / `Shape`，Shape 顶点为**相对位移**（Blender / three 都把 morph 当相对量加回基形）并带当前权重。**Maya 兼容性**（实测逐项定位，缺一项导入就是 0 对象、0.02 秒结束）：① `Edges` 边表必须写（每条唯一边指向 `PolygonVertexIndex` 的下标，奇数条边时 SDK 不建网格）；② `FBXHeaderExtension` 必须有 `SceneInfo`；③ `GlobalSettings` 的 `Version` 必须是**子节点**（写成属性会整包被拒），并带 `AmbientColor` / `DefaultCamera` / `TimeMode` / `TimeSpanStart` / `TimeSpanStop` / `CustomFrameRate` / `OriginalUpAxis` / `OriginalUnitScaleFactor`；④ 顶层 `FileId`（16 字节）+ `CreationTime` 必填，且值必须用已知可用的一组（Blender 的 `FileId` 常量与 `"1970-01-01 10:00:00:000"`）——换成随机 FileId 或当前时间，Maya 同样拒收整包；⑤ `Objects` / `Connections` 与 Blender 同构即可，`Definitions` 缺 `PropertyTemplate`、`Documents` 自定义 id 都不影响；几何补齐 FBX SDK 看得懂的标准写法 —— `Edges` 边表（每条唯一边一个下标，指向 `PolygonVertexIndex` 的位置）、法线 / UV 用 `IndexToDirect` 并带 `NormalsIndex` / `UVIndex`（FBX SDK 文档要求法线这样写，Autodesk / Blender 的导出件都是如此；写成 `Direct` 时 Maya 只建出空 transform）、超过 128 字节的数组按 zlib 压缩（编码 1，真实文件里的常态）、材质 `ShadingModel` 写 `Phong`）。**岛填充**（绘制工具箱整岛纯色填充）：路径填充后沿岛边再铺一圈同色过滤留边（半径按贴图尺寸，2048→8px），只铺在本槽其它岛未覆盖的空白处，解决浅色底上填完仍残留发白边、零星脏点的问题；入路径前把每个多边形统一成正绕向，避免 nonzero 规则下镜像 / 重叠岛互相抵消导致整岛缺角。绘制 / UV 工具箱与材质页提供**重排 UV（铺满）**：在「原排布整体等比铺满」和「货架重新装箱」两种候选里按岛能放大的倍率择优（本来就紧凑的 atlas 不会被改差），装箱留缝 0.2%。材质图层的**烘焙 = 合并图层**：把「底座（烘焙图 / 投射层 / 白底）+ 可见混合层」合成成一张不透明的「合并贴图」，作为一个图层留在列表里（不再清空图层 —— 清空后视口只剩白底，用户看到的是「图层凭空消失」）；笔迹 / 模糊层不并进来，仍叠在合并层之上，避免半透明笔双叠；隐藏 / 不透明度 0 的层不参与合并但原样保留，合成效果与烘焙前逐像素一致。UV 编辑器的底图跟「视口里真正显示的那张」对齐：优先取材质上挂着的图（节点级 AI 贴图 / 组件表面 / 只挂 `material.map` 的老资产都不在图层栈里），没有再退到 MIX 合成画布 —— 以前只看图层栈，视口有贴图、打开 UV 编辑器却一片空白（「打开 UV 后纹理不见了」）；「纹理 → 刷新画布」会重新取一次底图。**UV 编辑器适配材质图层栈（P0）**：工具栏有**材质槽下拉**（只列当前网格 `faceSlots` 真正用到的槽，不出现别人模型的材质）和「其它槽」灰显开关；底图按当前槽取图（槽 A 红 / 槽 B 蓝各看各的）；点选 / 边 / 壳 / 框选 / 全选 / 反选 / 壳扩展都只命中当前槽的面，其它槽只画成灰色参考、不可拾取；工具箱第一组是**只读图层面板**（按合成顺序列出当前槽的层与遮罩标记），点「眼睛」只改预览显隐、点行 = 只看这一层、再点回合成，都不写图层配置、不进历史；所有预览合成由 MIX `previewCanvas` 负责，UV 侧不复制状态。**纹理归属 = 对象独占槽**（根治「AI 贴图后头模贴图错乱」）：材质槽仍是文档级下标，但分配时保证一个槽只属于一个 `meshRef`（同一 GLB / 资产导入的多个对象按 `slotGroup` 有意共享一套槽；同一 `meshRef` 的实例也共享）；添加组件 / 新建基础体 / 复制 / 分离 / 拆 UV 岛 / 结合 / 布尔都在写入前调用 `SeedModel.Scene.disjointSlots`（复制 name/color/map 与 MIX 配置后重映射 `faceSlots`），GLB / 资产导入打 `slotGroup`。打开老文档时 `validate` 跑幂等 `splitSharedSlots` 把历史撞槽拆开（视觉不变，再跑不新增槽）。写入侧再加一道保险：`applySlotTexture` 支持 `opts.owner / opts.owners`，MIX 合成只写该槽的归属对象；`MIX.hasContent / texFor` 传 nodeId，槽不在该对象 `meshSlots` 里直接返回空（不给别人的层挂到本对象）。探针 `probe-modeldesk.js` 的「对象独占槽」断言组覆盖：新对象不相交、撞槽迁移与幂等、老文档迁移幂等、`slotGroup` 共享不拆、owner 写入隔离。**流明头模色彩调整（`lumen-head` 组件，面板第一段）**： **肤色**（色板，白 = 原色）、**瞳孔颜色**（色板，默认 = 贴图原色）、**眉毛粗细**（0–100，50 = 原样）。三项都走组件 GLSL 的 uniform 实时生效（不重绘贴图、不写回资产）：肤色只染「去饱和 + 中高亮度」的皮肤像素（纯白眼白 / 牙齿 / 高光不动）；瞳孔在眼球中心的紧椭圆内保亮度换色（不能用眼区椭圆 —— 那会连眼影一起染）；眉毛用 UV 八方向形态学，加粗（0.008）与变细（0.0045）用两个半径，并以 3D 眉带（t 0.36–0.50 / |x| 0.015–0.085 / z>0.03）门控。参数进 `node.comp.params` 的 `skinColor / irisColor / browThick`，老文档缺键自动回填、渲染不变；GLSL 单独成 `LOOKS_FRAG / LOOKS_MAIN`，不改三块与流明逐字节一致的捏脸常量。**场景图层级（v2.4，已落实阶段 1）**：节点支持 `parent`，只存局部变换、世界变换由祖先链现算；加载 / 校验时清洗自指、缺失父级与成环。大纲按 `orderedNodes` 深度优先渲染并按层级缩进；视口 pivot 挂到父级 pivot（`visibleOf` 让父级隐藏时整棵子树隐藏）；导出时若父级被关卡 / 可见性 / 所选过滤掉，把被排除祖先的变换烘进子级 pivot，位置不变且不把父对象塞进文件。`SeedModel.Scene` 新增 `childrenOf / ancestorIds / subtreeIds / orderedNodes / worldTransformOf / visibleOf / setParent / normalizeParents`；纯逻辑测试 `tools/seed-scene-graph.js`。**资源层与骨架导入（v2.5，已落实阶段 2）**：文档新增可选 `skeletons / skins / lineage` 三张资源表 —— 骨架存关节局部 TRS 与逆绑定矩阵，蒙皮按 `meshRef` 存逐顶点 `skinIndex / skinWeight`（base64 打包的 Int32 / Float32，避免 JSON 数组膨胀），绑定来源记 `kind / taskId / sourceIds`；老文档没有这些键就当作无骨架。导入带蒙皮的 GLB（`importPlainModel` 的 `keepRig` 分支）：几何烘到模型根空间、`weld:false` 保住顶点序，骨骼建 `group` 节点当骨架根、网格节点挂其下，权重与骨架写进文档，不再按「网格名 + 材质槽」打平。视口对这类网格直接装配 `THREE.SkinnedMesh`（`bindMatrix = 单位阵` + `attached`），骨架根整体平移 / 旋转时骨骼与网格一起走、静止姿态仍是恒等蒙皮；大纲把 `group` 显示为「组」，导出选中组会连带整棵子树。蒙皮网格禁用顶点 / 边 / 面编辑（改顶点序会让权重错位），材质 / 纹理 / UV / 整体变换仍可用；「置于资产库」会把骨架、权重与骨架根组一起搬进当前文档。撤销快照包含三张资源表，失败回滚不会留下半截绑定。**权重栈（P1，已落实数据层）**：`doc.skinStacks[meshRef]` 用 `base / transfer / addBones / mask` 四类层描述权重来源，求值后烘焙回 `doc.skins` —— 渲染 / 导出只认烘焙结果。`base` 保留导入原始权重；`transfer` 按静止姿态下到人体网格最近三角形 + 重心插值传权重；`addBones` 让附加骨（长袍 / 飘带）按顶点到骨段的距离与 `linear / smooth / power` 衰减贡献权重；`mask` 按 `sphere / box / verts / faces` 区域压低指定骨骼（`invert` 反向），用于混合阶段去掉人体干扰。求值每个顶点取前 4 根骨并归一化，`bake()` 写回并推进 `revision.skin`；`skinStacks` 进快照 / 校验，删节点或网格未引用时一并回收。内核在 `js/seed-skin-stack.js`，纯逻辑测试 `tools/seed-skin-stack.js`。**骨架 / 权重编辑器（P0 / P2 / P3，已落实）**：属性卡槽在「组件」与「纹理生成」之间新增**骨架**、**权重**两页，只在当前对象自己是蒙皮网格时出现。骨架页：关节树（按父链缩进）、＋ 子骨 / 删除骨、名称、位置 / 旋转（度）/ 缩放九宫格、父级下拉；数据层在 `js/seed-rig-edit.js`（`addJoint / removeJoint / setJointParent / setJointTransform / renameJoint / recomputeInverseBinds / worldPositions`），删骨时子骨上提保持世界位置、`skinIndex` 全量重映射，改完静止姿态重算 `inverseBind`；视口叠加金色骨线 + 关节圆点 + 蓝色高亮当前关节，挂在模型根 pivot 上。权重页：骨头列表、画笔（加 / 减 / 平滑、半径、强度、热力图、开始 / 结束画笔）、权重层列表（启用 / 层强度 / 删除）、烘焙 / 压平 / 重置；热力图是单骨权重的顶点色点云（蓝 → 黄 → 红），有权重栈时读 `SeedSkinStack.evaluate` 结果；画笔落笔前把渲染顶点投到屏幕缓存，拖拽期间只做屏幕距离比较并 16ms 节流，左键涂抹、Alt + 左键仍是转视角，写入走 `SeedRigEdit.applyWeightStroke / smoothWeights`（四槽归一，满 4 槽替换最小槽）。**附加骨绑定**：权重页「生成并混合」= 一次事务生成三层并烘焙 —— `transfer`（从「人体」网格按最近三角形 + 重心插值传权重）、`addBones`（用当前选中关节做附加骨，按骨段距离衰减）、`mask`（按「去人体」比例压低其它骨），三层仍可单独停用 / 调强度 / 删除；「烘焙到蒙皮」把求值结果写回 `doc.skins`，「压平」写回基础层并清空其它层，「重置」丢弃整栈。权重栈是配方、`doc.skins` 是烘焙结果，渲染 / 导出只读后者；删网格或骨架时权重栈一并回收。探针 `tools/probe-modeldesk.js` 的 12.6 节覆盖骨架页 DOM / 加删骨 / 关节变换、权重页骨头与热力图、画笔写入、附加骨层即时重算、生成并混合、烘焙结果等于求值结果与离开页面叠加层收起。后续「选中子树 → Tripo 骨骼绑定 → 带骨架拉回」的分阶段方案见 `docs/场景图与骨骼绑定-落实方案.md`。**本地文件导入（拖放）**：整个建模窗口接收文件拖放（`dragover / drop` 挂在 `#modelDeskHost`），拖入时盖一层虚线遮罩；松手后按扩展名过滤 `GLB / GLTF / OBJ / FBX`，逐个 `importPlainModel(..., { keepRig: true })` 解析成建模文档，再走与「置于资产」相同的 `appendSourceDoc`（材质并入 + `faceSlots` 重映射 + 骨架 / 蒙皮复制 + 一条历史），没有当前场景时直接采纳为当前文档；不支持的类型不动场景，只在状态行提示。`文件 → 导入模型文件…` 提供同一条路径的隐藏 file input（多选），FBX 与 GLB 共用 `Model3D.load` 的格式嗅探分支。**骨架可见性**：视口骨架叠加默认开启（`st.showBones`，可在「显示 → 显示 / 隐藏骨骼」关闭），导入或打开带骨架的模型后不用先切到骨架页就能看到骨头；权重热力图仍只在权重页出现。FBX 导出的骨链常带同名包装层（`Hips → Hips → … → Global`），`buildSkeletonRecord` 会逐层上溯：先认同集合里的骨，再认同名于集合内某根骨的祖先（跳过同名包装层），把逻辑父子还原出来，避免整套骨架退化成 267 个根。**导入不做位置错开**：`appendSourceDoc` 一律沿用源文件里的局部变换（连「置于资产」也一样），不再按当前场景已有对象数量沿 X 轴平移。骨架 / 蒙皮的关节坐标在模型根空间，网格一旦平移而骨架组仍留在原点，导入后骨骼就会和模型错位；探针断言「场景已有物体时导入仍落在原点」。**大纲视图改版**：顶部搜索 + 类别筛选 chips（全部 / 网格 / 组件 / 组 / 视图，各带计数），列头对齐「名称 / 类型 / 面数」；行内提供可见性眼睛与父节点折叠箭头，底部固定选择条（全选 / 清空 / 导出所选 / 存场景）。**改名修复**：双击名称、F2、右键「重命名…」统一走行内输入框，不再调用 `window.prompt`（Electron 没有 prompt，旧实现右键改名静默失败）；关卡改名改用 App 内轻量输入框 `askText`。**占位控件清理**：未接入的曲线 / 曲面 / 动画 / FX / 动力学页签、重新拓扑与渲染设置图标、顶栏整行（新建 / 打开 / 保存 / 撤销 / 重做 / 四视图 / 材质槽）已移除：文档动作走「文件」「编辑」菜单与快捷键，四视图改为左侧竖条底部的图标开关，材质槽在工具箱与绘制工具条上都有入口；「世界 / 吸附」两颗常驻按钮也不再占顶栏，坐标系与吸附统一走「修改」菜单与命令面板。**工具架并入工具箱**：顶部横栏整条移除（给视口让出高度），6 个基础体与「材质槽 / UV 编辑器 / 投射烘焙」三个贴图入口改为建模工具箱的分组行按钮，绘制模式在笔刷条上保留这三个贴图入口；面板显隐、工作区预设、命令表与持久化里的「工具架」项同步删除。 |
| `tripostudio` | `apps/tripostudio/` | Tripo 工坊：复用工作流 `tripoImg` / `tripoModel` 节点（`wfTripoWebImage` / `wfTripoWebModel`），专业三栏编辑器 —— 生图、单图 / 多视图生模型、生成并应用纹理、URL 拉回 / 本地导入结果；DOM 在 `body.js`，2D / 3D 视口在 `viewport.js`（按需注入）；桌面版支持**内嵌 Tripo 网页**（`partition=persist:tripo-embed` 的 `<webview>`，登录与生成都由 `plugins/tripo` 经 `embed-cdp.js` 驱动，外部 Edge 保留为兜底），浏览器环境自动退回外部登录；切 App 时窗口节点会被搬进 / 搬出 `#deskAppHost`，所以 webview 挂在 `#deskAppCanvas` 下的固定坞 `.tps-embed-dock` 里（跟着窗口换父节点会被 Electron 重建、页面重载），坞按 `.tps-embed-host` 的位置铺上去，窗口不在 App 页时移到屏幕外并保持整屏视口；**四个生成工作台共用同一个 guest，调用前由桥接层按 URL 自动切换**：生图 `/workspace/generate-image`、生模型 `/workspace/generate`、智能 UV `/workspace/smart-uv`、纹理 `/workspace/texture`，不在目标页就先 `goto` 并等该页自己的就绪标志（生图 = 提示词框 + 生成按钮 + URL 必须是生图页；生模型 = 图片上传 + 生成按钮），URL 判定不再用 `/workspace/generate` 前缀匹配（否则生图页会被当成生模型页），`/status` 回报当前 `kind`；四个 POST 接口在 `await` 前就占住忙锁，避免两个请求同时进场操作同一页面；探针 `tools/probe-tripostudio.js` 顶替节点函数与 `/status`，用 data URL 资源跑通全链路 |
| `hairrig` | `apps/hairrig/` | 发束绑定：导入头发网格 → 移植 HairDeck 确定性管线（`cards/topology.py` 端环分类 + 逐圈走截面环取质心为控制点，闭合管走截面环；开放发片（Tripo 等单层 sheet）按测地中线弧长分箱切 16 个截面估宽厚；`cards/frames.py` 的 Bishop 框架给每点宽厚与根宽方向；`spring/sim.py` 的蒙皮规则与 UniVRM verlet 弹簧），骨链优先由 HairDeck 链扩散模型生成（`ckpt/chain_model` + `ckpt/card_vae`，HTTP `POST /hair/chain` 打到本地引擎桥，桥起一次性 Python 进程；卡片先换到 HairDeck 头坐标系 `p_head = k·p + b`，k = 规范脸宽 W ÷ App 脸宽，b 由根部均值对齐训练集根均值），引擎未安装 / 未启动 / 请求失败时回退中线 k-means 几何链，几何链关节数随发长自适应、上限 20；有发梢时骨链必须与发梢一一对应（链数 = 发梢数），扩散模型输出的链数对不上就弃用、回到逐梢几何链；头模默认加载流明头（`js/md-lumen-bridge.js`），按头发包围盒缩放（头宽 = 发宽 / 1.08）、发顶下移 12 mm、绕 Y 转 180° 朝 +Z，再把头皮上半部顶点作为发根约束交给内核（链根吸附最近头皮点，2.5 cm 上限、只平移不改长度；脸宽滑杆首次按头宽 ×0.87 同步，手调后不再覆盖；头模只在换头发后适配一次，之后手动摆位不会再被拽走）；侧栏「流程」把绑定拆成手动八步（每一步一张参数卡，参数只影响本步及下游：1 位置 / 头模与头壳显示，2 点云密度，3 去重半径与发梢显示，4 扩散链 / 几何链算法 / 自动链数 / 关节间距，5 最少有效段，6 脸宽 / 绑定阈值 / 根部过渡，7 权重阈值，8 混合轮数 / 强度 / 影响上限）：1 确认位置（把平移 / 旋转 / 缩放烘进几何）→ 2 头发点云化（按三角形面积均匀撒点、重心坐标取点，不直接取模型顶点；勾「显示发束点云」可预览，生成网格后自动收起）→ 3 发梢识别（测地距离场局部极大 + 卡片末点兜底，去重后的发梢在视口里标成高亮红点；勾「显示发梢」可开关，生成网格后自动收起；第 4 步的测地链直接复用这批种子，保证看到的点就是链用的点；识别后按「锥形发梢」做多阶段过滤：碎片连通块 → 短茎 → 无回溯方向 → 多跳邻域非距离场极值 → 方向发散 / 卡片接缝 → 双尺度锥形（3 跳与 9 跳都要求邻居集中在同一侧且无反向邻居），各阶段剔除数写进状态栏；头模开着时先把头发套上头模，落在**头壳**内的候选梢直接剔除——头壳用半透明蓝色壳 + 头皮点云可视化，内外判定用 6 条轴向射线做闭壳奇偶投票，头模底部开口时也要求 ≥4 个方向一致）→ 4 生成骨链（只出链，链直接画成青色折线预览，不改网格；几何链默认「发梢 + 测地反推」：发根顶点当多源做 Dijkstra 距离场，发梢取网格上的**测地局部极大**（离根最远、且不比任何邻居更近的顶点，壳类资产的中线缩在空腔里，只认卡片末点必漏梢），再并上卡片中线末点兜底；每个候选还要过**末端校验**——邻域里出现反向邻居（发丝中段四周都有面）或沿发丝延续方向 6 mm 内有沿表面走不到的断口（破面 / 接缝），都判为「不是梢」剔除，状态栏会显示剔除了多少个中段 / 接缝候选；候选按离根距离取前 600，按约 0.84 cm（脸宽 ×0.06）去重、种子数超过 128 时自动加大半径（贴根、没有更近邻居、回推不出链的退化候选在识别阶段就剔除，所以留下的发梢天然是链的端点），然后从每个发梢沿测地梯度回溯到根，得到贴表面的中线；侧栏「几何链」可切回「卡片簇均值」，反推失败会自动回退并在状态栏标注；每簇代表线取簇内最长卡，链能走到发梢；**有发梢时严格一梢一链**（候选中下标过期 / 与发根不连通的发梢不再丢弃，用「最近发根 → 发梢」两点链兜底；也不按卡片补链，补链只在簇均值 / 扩散链模式生效，否则链数会多出补链、破坏 1:1），簇均值模式下超出绑定阈值的卡片自动补链、仍未覆盖的卡片在视口里标红；链关节优先留在发管内部——用约 4 mm 体素把发片撑成实体带，关节在带内就原样保留，跑到发管外的关节推回最近实体体素（保证沿测地衰减方向走且不穿模），推不回去才退化为吸回表面（保留原点、不再截断，发梢链绝不丢弃），链按偏离距离着色：青=贴面、红=被推回；随后把头发表面按约 4–12 mm 体素撑成闭合实体带、从网格边界灌外部空气，用「实体带 / 闭合空腔 = 内，外部空气 = 外」判定每个关节是否穿出模型——真穿出的关节在视口标红点、状态栏显示穿出条数与关节数，体素总量超预算时自动放大 cell 但不越过判定阈值）→ 5 骨链清理（从每条链的发梢顶点沿网格边做测地推进，按关节间距把距离切成一条条距离带，量每个带上前沿的空间范围：发丝段的前沿是一个窄环 / 窄条，进入发帽 / 头壳后测地前沿摊成片状、范围成倍扩大；扩宽前的段数就是这条发梢的有效约束段，默认剔除不足 2 段就扩散的链——这种梢其实贴着发壳、没有可绑的头发，阈值可在「最少有效段」调；状态栏显示保留 / 剔除条数、检出扩散条数与清理后的卡片覆盖率）→ 6 生成骨骼（不再重建发片网格：第 4 步的链与逐链测地中线原样带到这一步，直接在导入的源网格上把链转成骨骼、按测地中线的弧长 ramp 写逐顶点权重（每个发片连通块只用自己的那条链，并在卡片内部沿网格边做 Dijkstra 得到**表面测地距离**，按该距离在链骨 ↔ 头骨之间平滑过渡，关节处 alpha 混合相邻段、≤ 4 影响；不再按欧氏最近链跨空间刷权重，也不按卡片整块硬绑，避免大卡片 / 远离链的顶点在演示姿态里被甩飞炸面），链根吸附头皮后再往头壳内压一小段，注入头壳并接到 `Head_Hair` 头骨，由头骨统一带动；生成骨骼后右侧出现 `Head_Hair → 链 → 段` 的骨骼层级树，点选某根骨会按该骨的 `skin.joints / skin.weights` 给网格逐顶点上色（越红权重越高），面板底部给出影响顶点数与平均 / 最大权重，× 取消选中恢复原材质）→ 7 权重拓扑清理（按网格三角边把每根骨的支持顶点归并成「权重区」，只有一片就保持不动；散成多片时只保留「顶点到该骨线段平均距离」最小的一片，其余片上的该骨权重清零、再逐顶点重新归一化，被清空的顶点按最近骨线段补 1，避免同一根骨的权重跨到不相连的发片上；权重阈值默认 2%，状态栏显示跨拓扑骨数 / 剔除顶点数）→ 8 权重混合（沿网格三角边——即表面距离——做 8 轮拉普拉斯测地扩散，每轮把顶点权重与其邻接顶点的均值按 0.55 混合后再合并同骨 / 取前 4 / 归一化，让所有已知骨骼（链骨 + `Head_Hair`）的权重摊满整个网格，保证每个顶点都在已知骨骼的权重里而不留空权重；状态栏显示覆盖率、改写顶点数与影响上限）；头皮点云不再占流程一步，改由头模开关驱动（启用即采样，只用于发根吸附与范围预览）；任一上游参数变化会把下游标回待执行，第 8 步（权重混合）完成前导出禁用，也可「一键全流程」；「返回上一步」按 8→1 逐级回退（第 8 步用混合前的权重快照精确还原，第 7 步用拓扑清理前的权重快照还原、回到第 6 步，第 6 步移除骨骼 / 蒙皮并恢复骨链预览，第 5 步恢复清理前的全部候选链，第 1 步只退回待确认，已烘进几何的位置不可逆）；「头发位置」提供上下 / 左右 / 前后平移与 30–200% 缩放，预览只改挂头发组的变换；视图左上角可切换移动 / 旋转 / 缩放坐标轴直接拖头发（复用 js/model-transform-gizmo.js），勾「显示头壳 / 头皮范围」把半透明头壳与链根实际可吸附的头皮点云画出来；权重按弧长 ramp、关节处 alpha 混合相邻段（≤ 4 影响）；导出带骨骼 GLB / 权重 JSON；网格可拖入文件，也可**从模型库导入**（`window.assetBridge` 列 `kind=model` 且 `glb/gltf` 的资产，`read` 拿 dataURL 后转 ArrayBuffer 交给 GLTFLoader，浏览器环境如实提示需要桌面版）；内核在 `hair-rig.js`（`window.HairRig.build / buildWithChains / detectTips / analyzeChains / pruneChains / checkChainsOutside / createSpring / cleanWeights / blendWeights / toJSON`），扩散侧是 `tools/hairdeck-chain.py` + `vendor/hairdeck-venv`（CPU torch，权重与 venv 在 `.gitignore` 的 `vendor/` 下，可用 `HAIRDECK_PYTHON` 覆盖解释器；首次启用按 HF `hyz317/HairDeck` 的 `ckpt/chain_model`、`ckpt/card_vae`（model / stats / latent_stats_head）、`data`（head_frame_train / token_stats_head / spring/chain_stats_head）共 7 个文件放到 `vendor/hairdeck-root/`，`GET /hair/status` 的 `missing` 会逐个列出缺口），不依赖 CUDA / bpy；右侧视口可看骨骼、权重热图与演示姿态（转头 / 点头 / 跳跃 / 侧摆四种头部动作驱动弹簧）；探针 `tools/probe-hairrig.js` 用页面内生成的合成发束 GLB 断言全链路（含八步参数卡与各步参数独立可见、第 3 步多阶段锥形过滤、第 5 步骨链清理（测地扩散步数 → 有效约束段，夹具长条全部保留）、第 6 步关节混合连续性与发片内单链绑定（不跨空间刷权重）、第 7 步权重拓扑清理（每根骨只留一片连续权重区，夹具无跨拓扑污染）、第 8 步全网格权重覆盖率与 ≤4 影响、头壳可视化与内外判定 / 发梢剔除、返回上一步逐级回退、弹簧发梢位移与复位、GLB 结构、资产库导入），并在模型库最新头发资产存在时追加真实资产用例；扩散链用例用 stub 引擎桥断言链来源、外部链骨骼与请求参数，探针默认 `window.__HAIRRIG_DIFFUSION = false`，不会触发真实推理 |
| `player` | `apps/player/` | |
| `studio` | `apps/studio/` | 时间线剪辑；菜单栏 / 选择·剃刀工具 / 循环与逐帧 / 动态轨道 / 关键帧 / 四种精细剪辑 / 标记 / 片段右键菜单（含分离音频、文字转语音）/ `.hfstudio` 导入导出；素材可读视频库与图库（图库经 `window.assetBridge`，项目只存 `assetId`）；图库删除前会检查剪辑台项目引用 |
| `models` | `apps/models/` | `open()` 里先 `deskMountApp` 再渲染控制台，顺序不能反 |
| `multiview` | `apps/multiview/` | DOM 在 `body.js`，独立页共用 |
| `code` | `apps/code/` | |
| `card` | `apps/card/` | |
| `featlab` | `apps/featlab/` | 特征提取台：框选 + 边界精确微调（四边 ±1/5/10px、外扩 / 内缩、1:1、锁比例、方向键与 Alt+方向键）、AI 定位 / 复核 / 命名、3×3 图集、**逐格标注**（区域行下直接写那一句，整段标注由这些句子自动拼出）、右键把区域小图 / 整张源图 / 图集复制进剪贴板（`ClipboardItem` 写 `image/png`，失败降级下载并如实提示）、填表式提示词（中文自然语言 / 英文关键词 / 双语，含负面词）。右栏是 提取 / 图集 / 提示词 / 标注 四页，DOM 在 `body.js`，探针 `tools/probe-featlab.js` |
| `hello` | `apps/hello/` | 模板，留着当参照 |

`js/desk-shell.js` 里的 `DESK_APPS` / `DESK_APP_META` 现在是**空数组 / 空对象**，
而且必须保持为空 —— 它们由 `registerApp` 写入。手写一条进去就是「一个 App 两个真源」。

图标顺序**不靠中央表**：每个 App 自己声明 `order`（间隔 10 的整数），`registerApp` 之后做一次稳定排序。
加新 App 时挑个空档插进去就行，不用改别人的文件。


# Open AGI · 建模 / 捏脸 MCP 服务

- **状态**：已实现（v0.1.2）
- **日期**：2026-12-09
- **适用范围**：`plugins/mcp/`。不改应用的任何源码，不参与打包。

让支持 MCP 的 AI 助手（Claude 桌面端等）直接操作**正在运行**的 The seed 桌面应用：
加基础体、摆位置、跑网格算子、按规格建模、捏脸、换表情、截图、导出。
不需要任何模型 API Key —— 助手自己就是「大脑」，这里只提供「手」。

## 原理

```
AI 助手 ──MCP(stdio)──> server.js ──调试端口 127.0.0.1:9223──> The seed 主窗口
                                                              └ 注入 page-agent.js
```

桌面应用启动时会在回环地址上开一个调试端口（`electron/main.js` 的 `OPENAGI_TRIPO_CDP_PORT`，默认 9223）。
`server.js` 连上主窗口页面，把 `page-agent.js` 注入进去，之后每个工具调用都转成一次页面内的函数调用。

页面侧只走应用自己公开的入口：`window.modelDesk`、`SeedCommands`、`SeedTools`、`Modeler`，
以及界面事件委托认的 `data-md-*` 属性（和 `tools/` 下的探针用的是同一套口子）。
所以每个动作都会落进应用自己的撤销历史，`Ctrl+Z` 能撤。

## 接入

要求：Node 18 及以上（零依赖，不用 `npm install`）。

1. 先把应用开起来：在仓库根目录 `npm start`。
2. 自检能否连上：

   ```bash
   node plugins/mcp/server.js --check
   ```

3. 在 MCP 客户端里登记这个服务。以 Claude 桌面端为例：设置 → Developer → Edit Config，
   在 `claude_desktop_config.json` 的 `mcpServers` 里加一项（路径换成你本机的绝对路径），然后完全退出并重开 Claude：

   ```json
   {
     "mcpServers": {
       "openagi": {
         "command": "node",
         "args": ["/绝对路径/Open AGI/plugins/mcp/server.js"]
       }
     }
   }
   ```

   如果客户端找不到 `node`，把 `command` 换成 `which node` 打印出来的绝对路径。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `OPENAGI_CDP_PORT` | `9223` | 调试端口，要和应用的 `OPENAGI_TRIPO_CDP_PORT` 一致 |
| `OPENAGI_MCP_EXPORT_DIR` | `<仓库>/out/mcp-exports` | `export_model` 的默认输出目录（`out/` 已被 git 忽略） |
| `OPENAGI_MCP_ALLOW_EVAL` | 关 | 设为 `1` 才开放 `run_js`（在应用页面里执行任意脚本） |

## 工具

| 工具 | 作用 |
|---|---|
| `app_status` | 是否连上应用、建模 App 是否打开、场景概况 |
| `scene_get` | 所有对象的 id / 名称 / 位置 / 旋转 / 缩放 / 面数，选择集，可撤销步数 |
| `scene_new` | 新建文档（会丢弃当前未保存的场景） |
| `scene_add_primitive` | 加基础体：box / sphere / cylinder / cone / torus / plane，可带尺寸与摆放 |
| `scene_transform` | 设置对象的绝对位置（米）/ 旋转（度）/ 缩放 |
| `scene_select` · `scene_rename` · `scene_duplicate` · `scene_delete` | 选择 / 改名 / 复制 / 删除对象 |
| `history` | 撤销 / 重做 |
| `mesh_select` | 按下标选面或顶点，或回到对象模式 |
| `mesh_commands` · `mesh_run` | 列出并执行网格算子（挤出、内插、倒角、细分、平滑、三角转四边…），交互式算子用 `params` 直接给数值 |
| `spec_help` · `build_from_spec` | 按参数化规格 JSON 建模（基础体 + 旋转体 + 放样 + 管，支持镜像 / 阵列 / 身高约束），可用 `position` 整体摆放 |
| `import_model` | 导入本机的 GLB / GLTF / OBJ / FBX（≤64 MB）来改 |
| `face_add_head` | 加一个可捏脸的头模（流明参考脸） |
| `face_get` | 读脸型参数、表情权重、外观，附可用项目录 |
| `face_set_shape` | 捏脸：20 个脸型参数（0–100，50 = 不改）与 8 套预设 |
| `face_set_expression` | 表情预设，或逐个设置 112 个形态键的权重 |
| `face_set_look` | 肤色、瞳色、眉毛粗细、眨眼、视线、左右对称 |
| `view_screenshot` | 截取视口画面返回给助手（默认隐藏手柄和操控点，截完恢复） |
| `export_model` | 导出 glb / gltf / obj / stl / objz / fbxz 到本机磁盘 |

一次对话的典型顺序：`app_status` → `face_add_head` → `face_get`（看有哪些参数）→
`face_set_shape` / `face_set_expression` → `view_screenshot`（确认效果）→ `export_model`。

## 测试

```bash
node plugins/mcp/tests/e2e.js                 # 自己起无头浏览器加载 index.html
node plugins/mcp/tests/e2e.js --port=9223     # 直接测正在运行的桌面应用（会新建文档！）
```

走真实的 MCP 协议（stdio）和真实页面，42 项断言全部读数值与文件内容，不看截图。
`MCP_TEST_CHANNEL=chrome` 可换浏览器通道（默认 `msedge`，与仓库其它探针一致）。
产物只进系统临时目录。

## 安全说明

- 只连 `127.0.0.1`。调试端口本身没有鉴权：它开着时，本机任何程序都能控制应用。
  这是应用现有的行为（为 Tripo 内嵌页开的），本服务只是使用它；不需要时用 `OPENAGI_TRIPO_CDP_PORT=0` 关掉。
- `import_model` 只读取调用方给出的那一个模型文件；`export_model` 默认不覆盖已有文件。
- `run_js` 默认关闭。

## 已知限制

- 只覆盖建模 App。工作流画布、UV 编辑器、贴图绘制、骨骼与权重还没有对应工具。
- 网格选择只支持按下标选面 / 顶点，没有「按位置 / 朝向选」这类语义选择。
- 应用窗口最小化时 `view_screenshot` 可能拿不到画面。
- 页面侧依赖应用的 `data-md-*` 事件约定；应用改了这些属性名时，`tests/e2e.js` 会先报出来。
- 头模参考脸为 CC BY-NC 4.0，仅限非商用。

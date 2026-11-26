# FBX 导出与 Maya 兼容性

- **状态**：已生效（代码已改，Maya 实测通过）
- **日期**：2026-11-25
- **适用范围**：`js/model-desk.js` 的 FBX 导出（`exportFBXBinary` / `buildExportData` 的 `fbxz` 分支）；  
  以及「建模 App → 导出 FBX 包」在 Maya、Blender 等 DCC 里的导入行为
- **相关文档**：[apps/README.md](../apps/README.md) 的 `modeldesk` 条目、根目录 [AGENTS.md](../AGENTS.md)

---

## 1. 现象

建模 App 导出的 `.fbx`（包在 zip 里）导入 Maya 时：

- 「文件 → 导入…」**0.02 秒结束**，不弹任何对话框内容
- 大纲视图里只有几个**空的 transform**（名字被 Maya 转义成 `FBXASC...`），视口只有栅格，**没有任何网格**
- 同一份文件 Blender 5.2 能正常导入（5 网格 / 22595 顶点），所以不是几何数据丢了

Maya 每次导入都会追加 `C:\Users\<用户>\Documents\maya\FBX\Logs\<sdk>\maya2024imp.log`。  
这个日志**只有文件路径历史，没有错误详情**，判断「到底有没有真的导入」只能看它的 mtime 和长度。

## 2. 结论：Maya（FBX SDK）的五条硬性要求

逐条实测得出。每一条缺失的表现都一样——**整包被丢弃、不建任何对象**，所以只能单变量 A/B 定位。

| # | 要求                                                            | 我们的写法                                                                                                                                                                                             |
| - | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | **二进制 FBX 7.4**                                               | ASCII FBX 会被 Blender 4/5 直接拒绝（`ASCII FBX files are not supported`）                                                                                                                                |
| 2 | 每条网格必须有 **`Edges`**，且**成对**写、按顶点对去重                           | 每两个值指向 `PolygonVertexIndex` 里的两个角；数组长度为奇数时 SDK 校验边表失败，整包丢弃                                                                                                                                        |
| 3 | **`FBXHeaderExtension/SceneInfo`** 必须存在                       | `GlobalInfo\0\1SceneInfo` + `Type` / `Version` / `MetaData` / `Properties70`                                                                                                                      |
| 4 | **`GlobalSettings`** 的 `Version` 必须是**子节点**                   | 写成属性节点（`Version` 作为 `P`）会让整包被拒；另需 `TimeMode` / `TimeSpanStart` / `TimeSpanStop` / `CustomFrameRate` / `AmbientColor`（**double**）/ `DefaultCamera` / `OriginalUpAxis*` / `OriginalUnitScaleFactor` |
| 5 | 顶层 **`FileId`**（16 字节）+ **`CreationTime`** 必填，且值必须是「已知可用」的那一组 | `FileId` 用 Blender 导出器的固定 16 字节；`CreationTime` 用 `1970-01-01 10:00:00:000`。**换成随机 FileId 或当前时间，Maya 同样拒收整包**（字节结构完全一样也不行）                                                                         |

**不要求**（都实测过，替换成我们的写法后仍可导入）：

- `Definitions/ObjectType/PropertyTemplate`
- 自定义 `Documents/Document` 的 id 与 `RootNode` 写法
- `Takes` 内容（我们的 `Takes` 与 Blender **逐字节相同**）
- 顶层 `Creator`（可写可不写）
- `Objects` / `Connections` 的分组顺序（对象之间可以交错，不必按类型聚在一起）

`UnitScaleFactor = 100` 也**不是**问题（本 App 以米为单位，FBX 基准单位是厘米，所以写 100，导入后 1 单位 = 1 米）。

## 3. 编码层规则（与 Blender `encode_bin.py` 对齐）

写盘细节全部照 Blender 的规则实现，重编码同一份内容可以做到**逐字节相同**：

- 文件头 27 字节：`Kaydara FBX Binary  \0\x1a\0` + `uint32 7400`
- 节点记录 13 字节：`EndOffset(4) + NumProperties(4) + PropertyListLen(4) + NameLen(1)`
- **有子节点**的节点末尾补 13 字节空哨兵；**有属性的叶子**不补（读者用 `offset == EndOffset` 判叶子）
- 数组属性：`类型字节 + 元素数(4) + 编码(4) + 数据字节数(4) + 数据`；编码 `0` 原样、`1` = zlib；**超过 128 字节一律 zlib（level 1）**
- 文件尾：`FOOT_MAGIC(16) + 4 个 0 + 补齐到 16 字节 + 版本(4) + 120 个 0 + 结束 magic`；总长 `% 16 == 12`
- 对象名：`<名字>\0\x01<类名>`（Maya / Blender / 3ds Max 通行的约定，Blender 导入器按 `\x00\x01` 硬切类名）
- `P` 节点的数值类型写 `Number`（写成 `Integer` 会被 Blender 的导入断言拦住）
- 形态键：`BlendShape` → `BlendShapeChannel`（`DeformPercent` / `FullWeights`）→ `Shape`；  
  `Shape.Vertices` 是**相对基形的位移**，`Indexes` 指向基形顶点

## 4. 排查方法（可复用）

这次最耗时的不是改代码，而是定位。有效的手段只有三种：

1. **造一个「已知可用」的参照**：用 Blender 把**同一份模型**导出成 FBX，它能导入。  
   差异一定在「容器」而不是「内容」。
2. **逐节点对拍**：按「路径 + 属性类型 + 值」把两个文件摊平后比对，专门看**只在参照里存在**的节点。  
   注意比对脚本不要归一化节点名，否则名字差异会被吃掉。
3. **单变量 A/B，优先加法**：  
   从「能导入的文件」出发，每次只换进一块我们的内容（`FBXHeaderExtension` / `GlobalSettings` /  
   `Definitions` / `Documents` / `FileId` / `Objects`+`Connections` 各一次）。  
   减法测试会被「多个问题叠加」误导——本次就同时存在 Edges 和文件头两类问题。
4. **不要靠截图判断**（AGENTS.md 4.1）。判断「Maya 到底导入了没有」看 `maya2024imp.log` 的  
   mtime/长度；判断「文件里有没有几何」看探针与 Blender 无头导入。

本机限制：Maya 2024 的 `mayapy` / `mayabatch` 在本环境起不来（`0xC0000142` DLL 初始化失败），  
Maya 侧只能靠人工导入验证；FBX Python SDK 也未随 Maya 安装。

## 5. 验收路径

自动（提交前）：

```bash
node tools/test-headless.js modeldesk        # 静态守卫 + 探针，PASS 5/5
node tools/probe-modeldesk.js                # FBX 头 / 材质贴图 / 形态键
node tools/probe-md-texmix.js                # 纹理混合与导出
```

探针里对 FBX 的断言都直接解 zip 读字节，不看截图：

- 文件头必须是 `Kaydara FBX Binary` 且版本 `7400`
- 压缩包里要有 `textures/tex_*.png`，且 `.fbx` 里能搜到该相对路径
- `DeformPercent` 按**字节**定位（中文名多字节会让字符串下标错位）
- 用 `THREE.FBXLoader` 反解，校验顶点数 / 材质数 / morph 位移

人工（最终判据）：

1. 建模 App → 导出 → 选 **FBX（二进制 + PNG 贴图）**
2. 解压 zip，得到 `<名字>.fbx` 和 `textures/`
3. Maya：**文件 → 导入…**（不要拖拽，Maya 视口对 FBX 拖拽经常无响应）
4. 预期：大纲出现 5 个 mesh（`流明头模` + 4 个 `tripo_*`），头模带可编辑 BlendShape；  
   视口能选中、能显示贴图

## 6. 尚未做（计划，不属于本次范围）

- **基础体法线是平滑的**：`SeedModel.Mesh.fromBufferGeometry(..., { weld: true })` 把 24 个角合成 8 个顶点后重算顶点法线，  
  立方体因此发灰（球面渐变）。真实模型不受影响。要硬边需要给「平面对象」单独写面法线，属于内核改动。
- **FBX 仍按三角形导出**：四边面在 OBJ 里已还原，FBX 尚未搬这套逻辑。
- **`Definitions` 未写 `PropertyTemplate`**：不影响导入，暂不补。
- **`FileId` / `CreationTime` 用固定值**：暂时照抄 Blender 的一组已知可用值，  
  没有查明 SDK 到底按什么规则校验（字节结构一致但值不同就被拒）；  
  如果将来换 SDK 版本后失效，优先重测这一条。

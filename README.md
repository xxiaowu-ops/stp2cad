# STP → 2D CAD 工程图生成器 / STP → 2D Engineering Drawing Generator

上传 STP / STEP 三维模型，自动解析 B-rep 几何并生成符合机械加工标准的 **2D 工程图**（第一角三视图 + 完整尺寸标注），支持在线预览与导出。**零第三方依赖**，仅用 Node.js 内置模块实现。

Upload STP/STEP 3D models and auto-generate machining-standard **2D engineering drawings** (first-angle three-view layout with full dimensioning). Preview and export online. **Zero third-party dependencies** — pure Node.js built-ins.

---

## 运行方法 / How to run

需要 Node.js ≥ 18（推荐 v22）。无需 `npm install`（没有任何依赖）。

```bash
cd stp2cad
node server/index.js
```

然后在浏览器打开 / then open in your browser:

```
http://localhost:3000
```

把 `.stp` / `.step` 文件拖进上传区（一次最多 20 个），点击生成即可预览，并可逐个或批量导出。

---

## 功能 / Features

- **在线上传**：拖拽或选择，一次最多 20 个 STP 文件。
- **真实前后端**：前端（原生 JS）将 STP 文本发送到后端（Node 内置 `http`），后端解析几何并生成图纸返回。
- **自研 STEP 解析器**：直接读取 ISO-10303-21（AP203/AP214）B-rep 数据 —— 顶点、边、面、圆柱面、孔，无需 OpenCASCADE。
- **符合中国国标（GB/T）的工程图**：
  - **图纸幅面 GB/T 14689**：A3 横放（420×297mm），留装订边 a=25mm、其余 c=5mm，粗实线绘制图框。
  - **图线 GB/T 4457.4**：粗:细线宽 = 2:1（粗实线 0.7mm / 细线 0.35mm）。粗实线（可见轮廓）、细虚线（不可见/内孔）、细点画线（中心线）、细实线（尺寸）。
  - **尺寸注法 GB/T 4458.4**：尺寸界线自轮廓留 1.2mm 间隙、超出尺寸线 2mm；实心箭头；尺寸数字注于尺寸线上方。自动标注总长、各段长度链、直径（⌀）、内孔、六方对边、**圆角半径（R）**。整圆标 ⌀、开口圆弧(圆角)标 R，尺寸线由圆心引出、箭头指向圆弧。
  - **标题栏 GB/T 10609.1**：标准 180×56mm，含图样名称 / 图样代号 / 材料 / 比例 / 制图 / 审核 / 单位名称 / 总长。
  - **投影法 GB/T 14692**：第一角投影三视图（主视图 / 左视图 / 俯视图），标题栏内绘第一角识别符号（圆锥台：梯形大端在左 + 右侧同心圆）。
  - **比例 GB/T 14690**：自动选择标准比例（如 5:1 / 2:1 / 1:1 / 1:2 …）。
  - 注：屏幕预览保留中心线红、尺寸蓝的分层着色便于阅读；线型与线宽严格按国标。
- **在线导出**：
  - **SVG** —— 矢量，可直接在 CAD 中打开/编辑。
  - **DXF** —— AutoCAD R12，分层（OUTLINE/HIDDEN/CENTER/DIM/TEXT），1:1 mm，可直接进 CAD/CAM 加工。
  - **PNG** —— 浏览器端栅格化，便于查看/插入文档。
  - **PDF** —— 浏览器端生成 A3 单页，便于打印。
  - **批量 ZIP** —— 一次导出全部图纸。

---

## 关于精度（重要说明）/ On accuracy (please read)

本工具**直接解析 STEP B-rep 几何**，因此对于「回转体 + 棱柱 + 平面 + 孔 + 六方」这一类零件（即示例 `杆子.stp` 所属类别），所有关键尺寸都是从模型精确坐标计算得到的，**准确无误**：总长、各段长度、各直径、内孔直径、六方对边等。

This tool parses STEP B-rep geometry **directly**, so for turned/prismatic parts with planes, cylinders, holes and hex features (the class the sample `杆子.stp` belongs to), every key dimension is computed from exact model coordinates and is **accurate**: overall length, segment lengths, diameters, bore diameter, hex across-flats, etc.

对于非常复杂的自由曲面零件，自动标注可能无法覆盖全部特征，建议生成后人工复核或在 CAD 中补充。矢量格式（SVG/DXF）便于这类后期编辑。

For very complex freeform parts, auto-dimensioning may not cover every feature — review or top up dimensions in CAD afterward. The vector formats (SVG/DXF) make that easy.

---

## 示例结果（杆子.stp）/ Sample result

- 单位：mm，包围盒 9.6 × 8.0 × 45.0
- 直径：⌀5.8 / ⌀9.6 / ⌀8.0，内孔 ⌀3.9
- 六方：对边 6.8、对边 6.93
- 长度链：10 · 1 · 6 · 3 · 15 · 10，总长 45
- 自动比例 5:1

---

## 项目结构 / Project layout

```
stp2cad/
├── server/
│   ├── index.js      # HTTP 服务（路由、渲染、导出、静态文件）
│   └── zip.js        # 零依赖 ZIP 打包（批量导出）
├── engine/
│   ├── stepParser.js # ISO-10303-21 STEP 解析器（B-rep → 几何）
│   ├── drawing.js    # 三视图投影 + 自动尺寸 + SVG 渲染
│   └── dxf.js        # DXF (AutoCAD R12) 导出
├── public/
│   ├── index.html    # 前端界面
│   └── app.js        # 前端逻辑（上传 / 预览 / 导出）
├── package.json
└── README.md
```

---

## API（供集成参考）/ API reference

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/render` | Body `{files:[{name,content}]}`（content 为 STP 文本，≤20 个）→ 返回各图纸 `{id,name,ok,scale,meta,svg}` |
| `GET`  | `/api/export/:id?format=svg\|dxf` | 下载单个图纸 |
| `GET`  | `/api/export-all?format=svg\|dxf&ids=a,b,c` | 批量 ZIP 下载 |
| `GET`  | `/api/health` | 健康检查 |

> 注：PNG / PDF 在浏览器端由前端生成（用 Canvas），因此通过网页导出即可，无需服务端额外接口。

---

## 设计说明 / Notes

- STP 文件是纯 ASCII 文本，前端把它作为 JSON 文本发送，避免了 multipart 上传与第三方解析库。
- `localhost` 回环正常工作；服务全部在内存中处理，不写持久化数据库（作业存放在内存 Map 中）。

---

## 工艺与编程（CAM）/ Process & CNC programming

每张图纸卡片上的 **⚙ 工艺·编程** 按钮可打开 CAM 面板，包含三页：

**① 工艺 · 材料 · 公差** — 依据解析出的回转/棱柱特征，给出建议的材料、毛坯、工艺路线（下料→车 OP10→调头车 OP20→四轴铣六方→去毛刺→检验）、公差（ISO 2768-m + 按直径/角色启发式定级，配合面建议 H7/h7 等）、表面粗糙度与估重。可切换材料（45#钢/304/303/6061/H62/POM）即时重算。

**② 编程 · 仿真** — 自动生成 G 代码，机台可选 **车铣复合·新代（默认）/ 车床·新代 / 铣床·三菱（备用）**：
- **车铣复合 = 新代 Syntec（默认）**：单一程序把车削与六方铣合并在各自装夹内——OP10 车 z0 段 + 钻孔 + **C 轴分度 + 轴向动力刀铣六方①**，OP20 调头车余下外圆 + **铣六方②**。X 全程直径值，避免中途切换半径模式。机台专属代码（动力刀正反转 M 代码/转速 S 地址、C 轴启用与退出、动力刀刀补、X 直径/半径模式）以 `<CONFIRM>` 醒目标出，请按机台手册替换确认。
- **车床 = 新代 Syntec（仅车）**：只出两次装夹的车削程序（端面/阶梯粗车/精车轮廓/中心钻孔啄式排屑）。
- **铣床 = 三菱 Mitsubishi（备用）**：Meldas/M70–M800，四轴 A 分度铣六方，供单独铣床备用。
- **风控自检**：对刀路做“快速移动碰撞不变量”检查——G0 不得穿过毛坯（按已切除材料的剩余轮廓判定），下刀必须空切；通过/未通过以徽标显示，未通过列出需复核项。
- **本地刀路动画**：用与出码相同的中性刀路数据驱动 Canvas 动画（车削显示剩余料轮廓 + 刀具扫掠；铣削显示截面六方成形），点击 ▶ 本地预播一次。
- 可下载 `.nc` 或复制。

**③ PDF 预览 · 导出** — 在浏览器端把「图纸 + 工艺单」渲染为多页位图 PDF，内嵌 `<iframe>` **在线预览**并可下载。

### CAM API
| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/process/:id?material=&stock=` | 工艺/材料/公差 JSON |
| `GET` | `/api/cam/:id?machine=millturn\|lathe\|mill&material=&stock=&clearance=` | G 代码 + 中性刀路(供动画) + 安全检查 |
| `GET` | `/api/gcode/:id?machine=millturn\|lathe\|mill&...` | 下载 `.nc` |

### ⚠ 安全声明（务必阅读）
本工具生成的是**保守的加工程序草案**。**没有任何软件能保证绝对不撞刀**——真实 CAM 同样依赖操作者验证。上机前**必须**：核对各刀号刀补、工件零点 G54、毛坯尺寸与夹持；并先**空运行 + 单段**（必要时机床仿真）试跑确认无干涉后，再切削。本程序不替代上述验证。

## 本地版 vs 服务器版
**同一套零依赖 Node 程序即同时是“本地版”和“服务器可部署版”**——本地直接 `node server/index.js` 打开 `localhost:3000` 即用；部署到服务器同样一条命令监听端口即可。零外部依赖 = 没有依赖会失效，性能与稳定性最佳，因此推荐这一种，不另做分叉版本。

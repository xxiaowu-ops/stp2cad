# stp2cad · SolidWorks 加载项（GB 国标一键出图）

对**当前打开的零件**一键生成：A3 横放 · **第一角投影三视图** · **GB 出图标准** · 自动插入模型尺寸 → 同时导出 **DXF + PDF**（与零件同目录同名）。

> **目标版本：SOLIDWORKS 2025**（已按 2025 官方 API 文档逐项核对，见下表）。
>
> ⚠️ **未在本机编译**：开发机未装 SolidWorks（缺互操作 DLL）且无 .NET SDK。源码的 API 名称与参数个数已对照官方文档验证，但**最终编译/运行仍需你在装有 SW 的机器上实测**，有报错发我。

## 0. 已对照 SOLIDWORKS 2025 官方 API 文档核实

| 代码中调用 | 2025 文档核实结果 |
|---|---|
| `swDetailingStandard_e.swDetailingStandardGB` | ✅ 枚举成员存在（GB 中国国标） |
| `IDrawingDoc.Create1stAngleViews2(modelPath)` | ✅ 存在（第一角标准三视图） |
| `IDrawingDoc.InsertModelAnnotations3(...)` | ✅ 存在，签名 `(Option, Types, AllViews, DuplicateDims, HiddenFeatureDims, UsePlacementInSketch)` —— **6 参与代码一致** |
| `ISwAddin` / `SetAddinCallbackInfo2` | ✅ 加载项标准接口 |

---

## 1. 前置条件

| 项 | 要求 |
|---|---|
| SolidWorks | 已安装（建议 2020+）。互操作 DLL 随安装提供 |
| 开发环境 | Visual Studio 2022（含 .NET 桌面开发）**或** .NET SDK（`dotnet build`） |
| .NET | .NET Framework **4.8**（SolidWorks 加载项为 COM，必须 Framework，非 .NET Core） |
| 权限 | 注册加载项需**管理员**（写 HKLM 注册表） |

## 2. 编译

1. 确认互操作 DLL 路径。默认取 `C:\Program Files\SOLIDWORKS Corp\SOLIDWORKS`，如不同请改 `Stp2CadSwAddin.csproj` 里的 `<SwDir>`，或命令行传参：

```powershell
dotnet build swaddin\Stp2CadSwAddin.csproj -c Release -p:SwDir="D:\SOLIDWORKS Corp\SOLIDWORKS"
```

> 找不到 DLL 时，在 SolidWorks 安装目录搜 `SolidWorks.Interop.sldworks.dll`（部分版本在 `\api\redist\` 下）。

2. 产物：`swaddin\bin\Release\net48\Stp2CadSwAddin.dll`

## 3. 注册（管理员 PowerShell）

```powershell
$regasm = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\RegAsm.exe"
& $regasm /codebase "E:\新建文件夹\stp2cad\swaddin\bin\Release\net48\Stp2CadSwAddin.dll"
```

- 成功会写入 `HKLM\SOFTWARE\SolidWorks\AddIns\{6B2F1B4E-...}`（启动加载）与 `HKCU\Software\SolidWorks\AddInsStartup\{...}`。
- **卸载**：`& $regasm /codebase /unregister "…\Stp2CadSwAddin.dll"`
- 必须用 **Framework64** 的 RegAsm（SolidWorks 是 64 位）。

## 4. 在 SolidWorks 中启用与使用

1. 启动 SolidWorks → **工具 → 插件（Add-Ins）** → 勾选 **「stp2cad · GB 一键出图」**（两列都勾=每次启动都加载）。
2. 打开一个**已保存**的零件 `.SLDPRT`。
3. 点工具栏/菜单里的 **「一键出 GB 图」** 按钮。
4. 完成后弹窗列出生成的三个文件（`.SLDDRW` / `.dxf` / `.pdf`），与零件同目录。

> 按钮仅在当前文档是**零件**时可用（`EnableGbDrawing` 控制），打开工程图/装配体时自动置灰。

## 5. 建议：把默认工程图模板设为 GB

加载项用 **系统默认工程图模板** 建图。请在 **工具→选项→系统选项→文件位置→工程图模板** 指到你的 GB 模板（带国标图框/标题栏），出图效果最好。未设置会报错提示。

## 6. 排错表（首次编译/运行大概率遇到的）

| 现象 | 原因 / 处理 |
|---|---|
| 编译报找不到 `SolidWorks.Interop.*` | `<SwDir>` 路径不对 → 搜到 DLL 后改 csproj 或用 `-p:SwDir=` 传参 |
| 编译报 `swDetailingStandardGB` 不存在 | 2025 已核实存在；若你用**更老版本**枚举名可能不同 → 改为你版本的名字，或整行删掉（用 GB 模板同样带标准） |
| 编译报 `Create1stAngleViews2` 不存在 | 2025 已核实存在；更老版本可能只有 `Create1stAngleViews`（无尾数）→ 去掉 `2` |
| RegAsm 报“未能加载文件” | 用了 32 位 RegAsm → 改用 `Framework64` 下的 |
| SolidWorks 插件列表里看不到 | 未用管理员注册 / 平台不是 x64 / DLL 被移动（`/codebase` 记录的是绝对路径，移动后需重注册） |
| 运行报“找不到默认工程图模板” | 按第 5 节设置模板路径 |
| 运行报“零件尚未保存” | 新建零件需先保存到磁盘（出工程图要文件路径） |

## 7. 与 Node 版 stp2cad 的关系

| | Node 版（本仓库主体） | 本加载项 |
|---|---|---|
| 输入 | `.stp/.step` 文件（自研 B-rep 解析） | SolidWorks 里**打开的零件**（用 SW 自身几何，更准） |
| 适用 | 手上**只有 STP、没有 SolidWorks** 的场景 | 已有 SolidWorks，要**省掉手工套国标**的场景 |
| 标注 | 自研 GB/T 标注引擎 | 交给 SW 模型尺寸 + GB 标准 |

两者互补，不互相替代。

## 8. 已知边界（与主项目一致）

- 自动标注为**模型尺寸**，复杂零件仍需人工补：**剖视图 A-A、螺纹规格（M8-6H▽13）、形位公差**。
- 加载项不做几何解析，因此没有 STP 解析器那类精度问题；但标注取舍仍是工程判断，出图后请复核。

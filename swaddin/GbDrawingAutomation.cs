using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

namespace Stp2CadSwAddin
{
    /// <summary>
    /// 核心：把当前零件一键做成 GB 国标第一角三视图工程图，并导出 DXF / PDF。
    /// 几何投影全部交给 SolidWorks 自己的 API（比外部解析 STEP 精确），本类只负责
    /// 「标准 + 视图布置 + 标注 + 导出」这条自动化链路。
    /// </summary>
    internal static class GbDrawingAutomation
    {
        // A3 横放（米）——SolidWorks API 用 SI 单位
        private const double A3Width = 0.420;
        private const double A3Height = 0.297;

        public static string Run(ISldWorks swApp)
        {
            if (swApp == null) throw new ArgumentNullException(nameof(swApp));

            // ---- 1) 取当前零件并校验（缺值即抛，不兜底） ----
            IModelDoc2 part = (IModelDoc2)swApp.ActiveDoc;
            if (part == null) throw new Exception("没有打开的文档，请先打开一个零件。");
            if (part.GetType() != (int)swDocumentTypes_e.swDocPART)
                throw new Exception("当前文档不是零件（.SLDPRT）。请切换到零件后再运行。");

            string partPath = part.GetPathName();
            if (string.IsNullOrWhiteSpace(partPath))
                throw new Exception("零件尚未保存到磁盘。请先保存零件（出工程图需要文件路径）。");

            // 确保磁盘上是最新几何
            int se = 0, sw = 0;
            part.Extension.SaveAs(partPath, (int)swSaveAsVersion_e.swSaveAsCurrentVersion,
                (int)swSaveAsOptions_e.swSaveAsOptions_Silent, null, ref se, ref sw);

            string dir = Path.GetDirectoryName(partPath);
            string baseName = Path.GetFileNameWithoutExtension(partPath);

            // ---- 2) 新建工程图（用系统默认工程图模板；建议在 SW 里把默认模板设为 GB A3） ----
            string tpl = swApp.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplateDrawing);
            if (string.IsNullOrWhiteSpace(tpl) || !File.Exists(tpl))
                throw new Exception("找不到默认工程图模板。请在 工具→选项→文件位置→工程图模板 里设置（建议用 GB 模板）。");

            IModelDoc2 drawModel = (IModelDoc2)swApp.NewDocument(tpl, (int)swDwgPaperSizes_e.swDwgPaperA3size, A3Width, A3Height);
            if (drawModel == null) throw new Exception("新建工程图失败（模板不可用？）");
            IDrawingDoc draw = (IDrawingDoc)drawModel;

            // ---- 3) 图纸属性：A3 + 第一角投影（GB 用第一角） ----
            ISheet sheet = (ISheet)draw.GetCurrentSheet();
            if (sheet != null)
            {
                // SetProperties2(纸张尺寸, 模板标识, 比例分子, 比例分母, 第一角=true, 宽, 高)
                sheet.SetProperties2((int)swDwgPaperSizes_e.swDwgPaperA3size,
                    (int)swDwgTemplates_e.swDwgTemplateNone, 1, 1, true, A3Width, A3Height);
            }

            // ---- 4) 出图标准设为 GB（版本敏感：个别版本枚举名不同，编译报错时见 README 说明） ----
            drawModel.Extension.SetUserPreferenceInteger(
                (int)swUserPreferenceIntegerValue_e.swDetailingDimensionStandard,
                (int)swUserPreferenceOption_e.swDetailingNoOptionSpecified,
                (int)swDetailingStandard_e.swDetailingStandardGB);

            // ---- 5) 插入第一角标准三视图（主视图 / 左视图 / 俯视图，由 SW 自己投影） ----
            bool ok = draw.Create1stAngleViews2(partPath);
            if (!ok) throw new Exception("插入第一角三视图失败（零件路径不可读？）");

            // ---- 6) 自动插入模型尺寸（等价于「插入→模型项目」） ----
            draw.InsertModelAnnotations3(
                (int)swImportModelItemsSource_e.swImportModelItemsFromEntireModel,
                (int)swInsertAnnotation_e.swInsertDimensionsMarkedForDrawing,
                true,    // 所有视图
                false,   // 不要重复尺寸
                false,   // 不含隐藏特征尺寸
                true);   // 沿用草图中的尺寸摆放

            drawModel.ViewZoomtofit2();
            drawModel.EditRebuild3();

            // ---- 7) 保存工程图 + 导出 DXF / PDF（按扩展名自动选格式） ----
            string drwPath = Path.Combine(dir, baseName + ".SLDDRW");
            string dxfPath = Path.Combine(dir, baseName + ".dxf");
            string pdfPath = Path.Combine(dir, baseName + ".pdf");

            SaveAsOrThrow(drawModel, drwPath, "工程图");
            SaveAsOrThrow(drawModel, dxfPath, "DXF");
            SaveAsOrThrow(drawModel, pdfPath, "PDF");

            var sb = new StringBuilder();
            sb.AppendLine("✅ GB 国标一键出图完成");
            sb.AppendLine();
            sb.AppendLine("零件：" + Path.GetFileName(partPath));
            sb.AppendLine("图幅：A3 横放 · 第一角投影 · GB 标准");
            sb.AppendLine();
            sb.AppendLine("已生成：");
            sb.AppendLine("  " + drwPath);
            sb.AppendLine("  " + dxfPath);
            sb.AppendLine("  " + pdfPath);
            sb.AppendLine();
            sb.AppendLine("提示：自动标注为模型尺寸，复杂零件请人工复核补充（剖视/螺纹规格等）。");

            Marshal.ReleaseComObject(sheet);
            return sb.ToString();
        }

        private static void SaveAsOrThrow(IModelDoc2 doc, string path, string what)
        {
            int errors = 0, warnings = 0;
            bool ok = doc.Extension.SaveAs(path,
                (int)swSaveAsVersion_e.swSaveAsCurrentVersion,
                (int)swSaveAsOptions_e.swSaveAsOptions_Silent,
                null, ref errors, ref warnings);
            if (!ok) throw new Exception($"导出{what}失败：{path}（errors={errors}, warnings={warnings}）");
        }
    }
}

using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using SolidWorks.Interop.swpublished;

namespace Stp2CadSwAddin
{
    /// <summary>
    /// stp2cad · SolidWorks 加载项：对当前零件一键生成 GB 国标第一角三视图并导出 DXF/PDF。
    /// 注册：regasm /codebase Stp2CadSwAddin.dll（管理员）
    /// </summary>
    [ComVisible(true)]
    [Guid(AddinGuid)]
    [ClassInterface(ClassInterfaceType.None)]
    public class SwAddin : ISwAddin
    {
        public const string AddinGuid = "6B2F1B4E-4C9A-4E52-9B7C-2C1E8A5D3F71";
        private const string AddinTitle = "stp2cad · GB 一键出图";
        private const string AddinDescription = "根据当前零件一键生成符合 GB/T 的第一角三视图，并导出 DXF / PDF";

        private const int CmdGroupId = 9021;   // 本加载项内唯一
        private const int CmdIdRun = 0;

        private ISldWorks _swApp;
        private int _cookie;

        // ---------------- COM 注册（写 SolidWorks 加载项注册表项） ----------------
        [ComRegisterFunction]
        public static void RegisterFunction(Type t)
        {
            try
            {
                string keyPath = @"SOFTWARE\SolidWorks\AddIns\{" + AddinGuid + "}";
                using (RegistryKey key = Registry.LocalMachine.CreateSubKey(keyPath))
                {
                    if (key == null) throw new Exception("无法写入 HKLM 注册表（请用管理员运行 regasm）");
                    key.SetValue(null, 1, RegistryValueKind.DWord);   // 1 = 启动时加载
                    key.SetValue("Title", AddinTitle);
                    key.SetValue("Description", AddinDescription);
                }
                string startupPath = @"Software\SolidWorks\AddInsStartup\{" + AddinGuid + "}";
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(startupPath))
                {
                    if (key != null) key.SetValue(null, 1, RegistryValueKind.DWord);
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("注册失败：" + ex.Message, AddinTitle);
                throw;   // 配置缺失即抛，不静默兜底
            }
        }

        [ComUnregisterFunction]
        public static void UnregisterFunction(Type t)
        {
            try
            {
                Registry.LocalMachine.DeleteSubKeyTree(@"SOFTWARE\SolidWorks\AddIns\{" + AddinGuid + "}", false);
                Registry.CurrentUser.DeleteSubKeyTree(@"Software\SolidWorks\AddInsStartup\{" + AddinGuid + "}", false);
            }
            catch (Exception ex)
            {
                MessageBox.Show("反注册失败：" + ex.Message, AddinTitle);
            }
        }

        // ---------------- ISwAddin ----------------
        public bool ConnectToSW(object ThisSW, int Cookie)
        {
            _swApp = (ISldWorks)ThisSW;
            _cookie = Cookie;
            // 让 SolidWorks 能回调本类的公共方法
            _swApp.SetAddinCallbackInfo2(0, this, _cookie);
            AddCommandManager();
            return true;
        }

        public bool DisconnectFromSW()
        {
            ICommandManager cmdMgr = _swApp.GetCommandManager(_cookie);
            cmdMgr.RemoveCommandGroup2(CmdGroupId, true);
            Marshal.ReleaseComObject(cmdMgr);
            Marshal.ReleaseComObject(_swApp);
            _swApp = null;
            GC.Collect();
            GC.WaitForPendingFinalizers();
            return true;
        }

        // ---------------- 工具栏 / 菜单 ----------------
        private void AddCommandManager()
        {
            ICommandManager cmdMgr = _swApp.GetCommandManager(_cookie);
            int errors = 0;
            // registryID = -1 表示不使用已保存的注册信息
            ICommandGroup grp = cmdMgr.CreateCommandGroup2(
                CmdGroupId, AddinTitle, AddinDescription, "", -1, true, ref errors);
            if (grp == null) throw new Exception("创建命令组失败，errors=" + errors);

            grp.AddCommandItem2(
                "一键出 GB 图",                       // 按钮名
                -1,                                   // 菜单位置（-1 末尾）
                "生成 GB 国标第一角三视图并导出 DXF/PDF", // 提示
                "一键出 GB 图",                        // tooltip
                0,                                    // 图标索引
                "RunGbDrawing",                       // 点击回调（本类公共方法）
                "EnableGbDrawing",                    // 启用状态回调
                CmdIdRun,
                (int)(swCommandItemType_e.swMenuItem | swCommandItemType_e.swToolbarItem));

            grp.HasToolbar = true;
            grp.HasMenu = true;
            grp.Activate();
            Marshal.ReleaseComObject(cmdMgr);
        }

        // ---------------- 回调（必须 public，供 SolidWorks 反射调用） ----------------

        /// <summary>按钮启用状态：仅当前文档为零件时可用（0=禁用, 1=启用）。</summary>
        public int EnableGbDrawing()
        {
            IModelDoc2 doc = (IModelDoc2)_swApp.ActiveDoc;
            if (doc == null) return 0;
            return doc.GetType() == (int)swDocumentTypes_e.swDocPART ? 1 : 0;
        }

        /// <summary>一键出图主入口。</summary>
        public void RunGbDrawing()
        {
            try
            {
                string report = GbDrawingAutomation.Run(_swApp);
                _swApp.SendMsgToUser2(report, (int)swMessageBoxIcon_e.swMbInformation, (int)swMessageBoxBtn_e.swMbOk);
            }
            catch (Exception ex)
            {
                // 失败即暴露，不静默兜底
                _swApp.SendMsgToUser2("出图失败：" + ex.Message, (int)swMessageBoxIcon_e.swMbStop, (int)swMessageBoxBtn_e.swMbOk);
            }
        }
    }
}

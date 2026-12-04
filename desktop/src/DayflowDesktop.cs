using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;
using Dayflow.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Timer = System.Windows.Forms.Timer;

namespace Dayflow.Desktop
{
    internal static class Program
    {
        private const string MutexName = @"Local\DayflowDesktop.SingleInstance";
        private const string ActivateName = @"Local\DayflowDesktop.Activate";
        private static Mutex _mutex;
        private static EventWaitHandle _activateEvent;

        internal static MainForm CurrentForm;

        [STAThread]
        private static void Main()
        {
            bool created;
            _mutex = new Mutex(true, MutexName, out created);
            if (!created)
            {
                SignalExistingInstance();
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e)
            {
                Log.Write("UI exception: " + e.Exception);
                MessageBox.Show("界面遇到一个问题，已记录日志。\n\n" + e.Exception.Message,
                    "时序 Dayflow", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e)
            {
                Log.Write("Fatal exception: " + e.ExceptionObject);
            };

            _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateName);
            Thread activationThread = new Thread(ActivationLoop);
            activationThread.IsBackground = true;
            activationThread.Start();

            CurrentForm = new MainForm();
            Application.Run(CurrentForm);
            GC.KeepAlive(_mutex);
        }

        private static void SignalExistingInstance()
        {
            for (int i = 0; i < 10; i++)
            {
                try
                {
                    using (EventWaitHandle handle = EventWaitHandle.OpenExisting(ActivateName))
                    {
                        handle.Set();
                        return;
                    }
                }
                catch (WaitHandleCannotBeOpenedException)
                {
                    Thread.Sleep(120);
                }
            }
        }

        private static void ActivationLoop()
        {
            while (true)
            {
                _activateEvent.WaitOne();
                MainForm form = CurrentForm;
                if (form == null || form.IsDisposed) continue;
                try
                {
                    form.BeginInvoke(new MethodInvoker(delegate
                    {
                        if (form.WindowState == FormWindowState.Minimized)
                            form.WindowState = FormWindowState.Normal;
                        form.Show();
                        form.Activate();
                        form.BringToFront();
                    }));
                }
                catch (InvalidOperationException)
                {
                    // The window is closing.
                }
            }
        }
    }

    internal static class AppPaths
    {
        internal static readonly string BaseDir = AppDomain.CurrentDomain.BaseDirectory;
        internal static readonly string AppDir = Path.Combine(BaseDir, "app");
        internal static readonly string PythonDir = Path.Combine(BaseDir, "runtime", "python");
        internal static readonly string DataRoot = ResolveDataRoot();
        internal static readonly string DataDir = Path.Combine(DataRoot, "data");
        internal static readonly string LogDir = Path.Combine(DataRoot, "logs");
        internal static readonly string WebViewDir = Path.Combine(DataRoot, "WebView2");
        internal static readonly string ServerDb = Path.Combine(DataDir, "dayflow-sync.db");
        internal static readonly string ServerLog = Path.Combine(LogDir, "server.log");
        internal static readonly string AppLog = Path.Combine(LogDir, "desktop.log");
        internal static readonly string WindowStateFile = Path.Combine(DataRoot, "window.txt");

        internal static string ExportDir()
        {
            if (!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DAYFLOW_DATA_DIR")))
                return Path.Combine(DataRoot, "exports");
            string downloads = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            return Path.Combine(downloads, "Dayflow");
        }

        private static string ResolveDataRoot()
        {
            string custom = Environment.GetEnvironmentVariable("DAYFLOW_DATA_DIR");
            if (!String.IsNullOrEmpty(custom))
            {
                try { return Path.GetFullPath(custom); }
                catch { }
            }
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Dayflow");
        }

        internal static void Ensure()
        {
            Directory.CreateDirectory(DataRoot);
            Directory.CreateDirectory(DataDir);
            Directory.CreateDirectory(LogDir);
            Directory.CreateDirectory(WebViewDir);
        }
    }

    internal static class Log
    {
        private static readonly object Sync = new object();

        internal static void Write(string message)
        {
            try
            {
                AppPaths.Ensure();
                lock (Sync)
                {
                    File.AppendAllText(AppPaths.AppLog,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "  " + message + Environment.NewLine,
                        Encoding.UTF8);
                }
            }
            catch
            {
                // Logging must never stop the app.
            }
        }
    }

    internal sealed class ServerHost : IDisposable
    {
        private const int PreferredPort = 8787;
        private Process _process;
        private SafeJobHandle _job;
        private readonly object _logSync = new object();

        internal int Port { get; private set; }
        internal string BaseUrl { get { return "http://127.0.0.1:" + Port; } }
        internal static ServerHost EnsureStarted(bool allowLan, Action<string> progress, CancellationToken cancellation)
        {
            ServerHost host = new ServerHost();
            try
            {
                host.Start(allowLan, progress, cancellation);
                return host;
            }
            catch
            {
                host.Stop(false);
                throw;
            }
        }

        private void Start(bool allowLan, Action<string> progress, CancellationToken cancellation)
        {
            cancellation.ThrowIfCancellationRequested();
            if (PortInUse(PreferredPort))
                throw new InvalidOperationException("端口 8787 已被占用。关闭在该端口运行的服务后重试。");

            string python = Path.Combine(AppPaths.PythonDir, "python.exe");
            string script = Path.Combine(AppPaths.AppDir, "sync-server", "server.py");
            if (!File.Exists(python))
                throw new FileNotFoundException("找不到内置 Python 运行时。请重新安装 Dayflow。", python);
            if (!File.Exists(script))
                throw new FileNotFoundException("找不到同步服务脚本。请重新安装 Dayflow。", script);

            progress("正在启动本机同步服务…");
            PrepareServerLog();

            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = python;
            info.Arguments = Quote(script) + " --host " + (allowLan ? "0.0.0.0" : "127.0.0.1") + " --port " + PreferredPort +
                             " --db " + Quote(AppPaths.ServerDb) +
                             " --parent-pid " + Process.GetCurrentProcess().Id + " --shutdown-on-stdin";
            info.WorkingDirectory = AppPaths.AppDir;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            info.EnvironmentVariables["PYTHONUTF8"] = "1";
            info.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";

            _process = new Process();
            _process.StartInfo = info;
            _process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (!String.IsNullOrEmpty(e.Data)) AppendServerLog(e.Data);
            };
            _process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (!String.IsNullOrEmpty(e.Data)) AppendServerLog("[stderr] " + e.Data);
            };

            _process.Start();
            AssignToJob(_process);
            _process.BeginOutputReadLine();
            _process.BeginErrorReadLine();
            Port = PreferredPort;

            Stopwatch elapsed = Stopwatch.StartNew();
            while (elapsed.ElapsedMilliseconds < 15000)
            {
                cancellation.ThrowIfCancellationRequested();
                if (_process.HasExited)
                    throw new InvalidOperationException(
                        "同步服务启动失败（退出码 " + _process.ExitCode + "）。\n\n" + TailServerLog());
                if (Probe(Port))
                {
                    cancellation.ThrowIfCancellationRequested();
                    progress("本机同步服务已启动 · 端口 " + Port);
                    return;
                }
                Thread.Sleep(120);
            }
            throw new TimeoutException("同步服务启动超时。\n\n" + TailServerLog());
        }

        private static bool Probe(int port)
        {
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
                request.Proxy = null;
                request.Timeout = 700;
                request.ReadWriteTimeout = 700;
                request.KeepAlive = false;
                request.AllowAutoRedirect = false;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    string text = reader.ReadToEnd();
                    return text.IndexOf("dayflow-sync", StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool PortInUse(int port)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(IPAddress.Loopback, port);
                listener.Start();
                return false;
            }
            catch (SocketException)
            {
                return true;
            }
            finally
            {
                if (listener != null) listener.Stop();
            }
        }

        private void PrepareServerLog()
        {
            try
            {
                AppPaths.Ensure();
                if (File.Exists(AppPaths.ServerLog) && new FileInfo(AppPaths.ServerLog).Length > 1024 * 1024)
                {
                    string old = AppPaths.ServerLog + ".old";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(AppPaths.ServerLog, old);
                }
                File.AppendAllText(AppPaths.ServerLog,
                    Environment.NewLine + "===== " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " =====" + Environment.NewLine,
                    Encoding.UTF8);
            }
            catch
            {
            }
        }

        private void AppendServerLog(string line)
        {
            try
            {
                lock (_logSync)
                {
                    File.AppendAllText(AppPaths.ServerLog, line + Environment.NewLine, Encoding.UTF8);
                }
            }
            catch
            {
            }
        }

        private static string TailServerLog()
        {
            try
            {
                if (!File.Exists(AppPaths.ServerLog)) return "未生成服务日志。";
                string[] lines = File.ReadAllLines(AppPaths.ServerLog, Encoding.UTF8);
                int start = Math.Max(0, lines.Length - 18);
                return String.Join(Environment.NewLine, lines, start, lines.Length - start);
            }
            catch
            {
                return "无法读取服务日志。";
            }
        }

        private static string Quote(string value)
        {
            return "\"" + (value ?? String.Empty).Replace("\"", "\\\"") + "\"";
        }

        private void AssignToJob(Process process)
        {
            SafeJobHandle job = NativeMethods.CreateJobObject(IntPtr.Zero, null);
            if (job == null || job.IsInvalid)
            {
                if (job != null) job.Dispose();
                Log.Write("Could not create the server job.");
                return;
            }
            try
            {
                NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits =
                    new NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                limits.BasicLimitInformation.LimitFlags = NativeMethods.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                int length = Marshal.SizeOf(typeof(NativeMethods.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                IntPtr pointer = Marshal.AllocHGlobal(length);
                try
                {
                    Marshal.StructureToPtr(limits, pointer, false);
                    if (!NativeMethods.SetInformationJobObject(job, 9, pointer, (uint)length) ||
                        !NativeMethods.AssignProcessToJobObject(job, process.Handle))
                    {
                        Log.Write("Could not attach the sync server to the Windows job.");
                        return;
                    }
                    _job = job;
                }
                finally { Marshal.FreeHGlobal(pointer); }
            }
            finally
            {
                if (_job != job) job.Dispose();
            }
        }

        private void Stop(bool graceful)
        {
            Process process = _process;
            SafeJobHandle job = _job;
            _process = null;
            _job = null;
            try
            {
                if (process == null || process.HasExited) return;
                if (graceful)
                {
                    try
                    {
                        process.StandardInput.WriteLine("shutdown");
                        process.StandardInput.Flush();
                        if (process.WaitForExit(2500)) return;
                    }
                    catch (Exception error) { Log.Write("Graceful server shutdown: " + error.Message); }
                }
                if (!process.HasExited)
                {
                    process.Kill();
                    process.WaitForExit(3000);
                }
            }
            catch (Exception error) { Log.Write("Stopping server failed: " + error.Message); }
            finally
            {
                if (job != null) job.Dispose();
                if (process != null) process.Dispose();
            }
        }

        public void Dispose()
        {
            Stop(true);
        }
    }

    internal sealed class SafeJobHandle : SafeHandleZeroOrMinusOneIsInvalid
    {
        private SafeJobHandle() : base(true) { }
        protected override bool ReleaseHandle() { return NativeMethods.CloseHandle(handle); }
    }

    internal static class NativeMethods
    {
        internal const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [StructLayout(LayoutKind.Sequential)]
        internal struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        internal static extern SafeJobHandle CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool SetInformationJobObject(SafeJobHandle job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool AssignProcessToJobObject(SafeJobHandle job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        internal static extern bool CloseHandle(IntPtr handle);

        [DllImport("dwmapi.dll")]
        internal static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

        [DllImport("user32.dll")]
        internal static extern uint GetDpiForWindow(IntPtr window);

        internal static void ApplyDarkTitleBar(IntPtr window)
        {
            int enabled = 1;
            DwmSetWindowAttribute(window, 20, ref enabled, sizeof(int));
            DwmSetWindowAttribute(window, 19, ref enabled, sizeof(int));
            int caption = 0x00141617;
            DwmSetWindowAttribute(window, 35, ref caption, sizeof(int));
        }
    }

    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public sealed class DesktopBridge
    {
        private readonly MainForm _owner;

        internal DesktopBridge(MainForm owner)
        {
            _owner = owner;
        }

        public string SaveFile(string filename, string mime, string base64)
        {
            if (!IsExportName(filename)) return "保存失败：仅支持有效文件名的 JSON 或 ICS 文件";
            byte[] data = DecodeExport(base64);
            if (data == null) return "保存失败：文件无效或超过 10 MB";
            try
            {
                string folder = AppPaths.ExportDir();
                Directory.CreateDirectory(folder);
                string target = null;
                for (int attempt = 0; attempt < 4; attempt++)
                {
                    string candidate = MainForm.UniqueExportPath(folder, filename);
                    FileStream file;
                    try { file = new FileStream(candidate, FileMode.CreateNew, FileAccess.Write, FileShare.None); }
                    catch (IOException) { if (File.Exists(candidate)) continue; throw; }
                    try
                    {
                        using (file) file.Write(data, 0, data.Length);
                    }
                    catch
                    {
                        try { File.Delete(candidate); } catch (IOException) { }
                        throw;
                    }
                    target = candidate;
                    break;
                }
                if (target == null) return "保存失败：无法生成唯一的文件名";
                Log.Write("Bridge saved export: " + target + " (" + data.Length + " bytes)");
                if (_owner != null) _owner.NotifyExported(target);
                return "已保存到 " + Path.GetFileName(target);
            }
            catch (Exception error)
            {
                Log.Write("Bridge save failed: " + error);
                return "保存失败，请检查导出目录权限";
            }
        }

        internal static bool IsExportName(string value)
        {
            if (String.IsNullOrEmpty(value) || value.Length > 120 || value[0] == '.' || value.Trim() != value ||
                value.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                return false;
            foreach (char character in value) if (Char.IsControl(character)) return false;
            string extension = Path.GetExtension(value);
            if (!extension.Equals(".json", StringComparison.OrdinalIgnoreCase) &&
                !extension.Equals(".ics", StringComparison.OrdinalIgnoreCase))
                return false;
            string stem = value.Split('.')[0].TrimEnd().ToUpperInvariant();
            return Array.IndexOf(new[] { "CON", "PRN", "AUX", "NUL" }, stem) < 0 &&
                !(stem.Length == 4 && (stem.StartsWith("LPT") || stem.StartsWith("COM")) && "123456789¹²³".IndexOf(stem[3]) >= 0);
        }

        internal static byte[] DecodeExport(string encoded)
        {
            const int maxBytes = 10 * 1024 * 1024;
            if (String.IsNullOrEmpty(encoded) || encoded.Length % 4 != 0 ||
                encoded.Length > ((maxBytes + 2) / 3) * 4) return null;
            int padding = encoded.EndsWith("==", StringComparison.Ordinal) ? 2 :
                (encoded.EndsWith("=", StringComparison.Ordinal) ? 1 : 0);
            int length = encoded.Length / 4 * 3 - padding;
            if (length > maxBytes) return null;
            try
            {
                byte[] decoded = Convert.FromBase64String(encoded);
                return decoded.Length == length ? decoded : null;
            }
            catch (FormatException) { return null; }
        }
    }

    internal sealed class MainForm : DayflowForm
    {
        internal const string DesktopDownloadScript = @"
(function () {
  if (window.__dayflowDesktopDownload) return;
  window.__dayflowDesktopDownload = true;
  var blobs = new Map();
  var origCreate = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    var url = origCreate.call(URL, obj);
    try { if (obj instanceof Blob) blobs.set(url, obj); } catch (e) {}
    return url;
  };
  var origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = function (url) {
    blobs.delete(String(url));
    return origRevoke.call(URL, url);
  };
  var origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    var anchor = this;
    var url = anchor.href;
    var blob = anchor.download && blobs.get(url);
    if (!blob || !window.chrome || !chrome.webview || !chrome.webview.hostObjects) {
      return origClick.call(anchor);
    }
    var notify = function (message) {
      if (typeof window.dayflowToast === 'function') window.dayflowToast(message);
    };
    if (blob.size > 10 * 1024 * 1024) {
      notify('保存失败：文件超过 10 MB');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var text = String(reader.result || '');
      var base64 = text.substring(text.indexOf(',') + 1);
      chrome.webview.hostObjects.DayflowDesktop.SaveFile(anchor.download, blob.type || '', base64)
        .then(function (message) { notify(message || '已保存到导出目录'); })
        .catch(function () { notify('保存失败，请重试'); });
    };
    reader.onerror = function () { notify('保存失败，请重试'); };
    reader.readAsDataURL(blob);
  };
})();";
        private WebView2 _webView;
        private Panel _overlay;
        private Label _overlayStatus;
        private Label _overlayError;
        private Button _retryButton;
        private MenuStrip _menu;
        private StatusStrip _status;
        private ToolStripStatusLabel _serverLabel;
        private ToolStripStatusLabel _dataLabel;
        private ServerHost _server;
        private CoreWebView2Environment _environment;
        private bool _initializing;
        private bool _allowLan;
        private bool _changingNetwork;
        private bool _resetWebView;
        private bool _downloadBridgeRegistered;
        private bool _restoreMaximized;
        private bool _closing;
        private ToolStripMenuItem _lanItem;
        private CoreWebView2 _configuredCore;
        private CoreWebView2 _scriptCore;
        private readonly CancellationTokenSource _shutdown = new CancellationTokenSource();
        private bool _ready;
        private bool _restoredBounds;
        private bool _fullScreen;
        private FormBorderStyle _oldBorder;
        private FormWindowState _oldState;
        private Rectangle _restoreBounds;
        private Timer _syncPulse;

        internal MainForm()
        {
            AppPaths.Ensure();
            Log.Write("Desktop starting, version " + global::ProductVersion.Desktop);

            Text = "时序 Dayflow";
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.None;
            Size = new Size(1360, 900);
            BackColor = Color.FromArgb(23, 22, 20);
            ForeColor = Color.FromArgb(238, 234, 226);
            Font = NewFont("Microsoft YaHei UI", 9f);
            LoadAppIcon();
            KeyPreview = true;

            BuildWebView();
            BuildMenu();
            BuildStatus();
            BuildOverlay();
            LoadWindowState();

            Shown += delegate
            {
                if (_restoreMaximized) WindowState = FormWindowState.Maximized;
                InitializeAsync();
            };
            FormClosing += OnFormClosing;
            Activated += delegate { PulseSync(); };
            HandleCreated += delegate
            {
                NativeMethods.ApplyDarkTitleBar(Handle);
                float scale = NativeMethods.GetDpiForWindow(Handle) / 96f;
                Rectangle area = Screen.FromControl(this).WorkingArea;
                SetMinimumSize(scale, area);
                if (!_restoredBounds)
                {
                    Size = new Size(Math.Min(area.Width, (int)(1360 * scale)), Math.Min(area.Height, (int)(900 * scale)));
                    CenterToScreen();
                }
            };
            DpiChanged += delegate(object sender, DpiChangedEventArgs e)
            {
                SetMinimumSize(e.DeviceDpiNew / 96f, Screen.FromRectangle(e.SuggestedRectangle).WorkingArea);
            };
            KeyDown += OnKeyDown;
        }

        private void SetMinimumSize(float scale, Rectangle workingArea)
        {
            MinimumSize = new Size(Math.Min(workingArea.Width, (int)(960 * scale)),
                Math.Min(workingArea.Height, (int)(660 * scale)));
        }

        private void BuildMenu()
        {
            _menu = new MenuStrip();
            _menu.Dock = DockStyle.Top;
            _menu.GripStyle = ToolStripGripStyle.Hidden;
            _menu.BackColor = Color.FromArgb(27, 26, 24);
            _menu.ForeColor = Color.FromArgb(238, 234, 226);
            _menu.Padding = new Padding(8, 2, 8, 2);
            _menu.RenderMode = ToolStripRenderMode.Professional;
            _menu.Renderer = new DayflowMenuRenderer();

            ToolStripMenuItem file = new ToolStripMenuItem("文件(&F)");
            file.DropDownItems.Add(MenuItem("在浏览器中打开", delegate { OpenInBrowser(); }));
            file.DropDownItems.Add(MenuItem("打开数据目录", delegate { OpenFolder(AppPaths.DataRoot); }));
            file.DropDownItems.Add(MenuItem("打开导出目录", delegate { OpenFolder(AppPaths.ExportDir()); }));
            file.DropDownItems.Add(new ToolStripSeparator());
            file.DropDownItems.Add(MenuItem("退出", delegate { Close(); }));

            ToolStripMenuItem device = new ToolStripMenuItem("设备(&D)");
            device.DropDownItems.Add(MenuItem("手机连接…", delegate { ShowPhoneDialog(); }));
            _lanItem = new ToolStripMenuItem("允许局域网手机连接（监听 0.0.0.0）");
            _lanItem.Enabled = false;
            _lanItem.Click += delegate { ToggleLanAsync(); };
            device.DropDownItems.Add(_lanItem);
            device.DropDownItems.Add(MenuItem("复制本机同步地址", delegate { CopyText("http://127.0.0.1:8787"); }));

            ToolStripMenuItem view = new ToolStripMenuItem("视图(&V)");
            view.DropDownItems.Add(MenuItem("重新加载", delegate { ReloadApp(); }));
            view.DropDownItems.Add(new ToolStripSeparator());
            view.DropDownItems.Add(MenuItem("放大", delegate { ChangeZoom(0.1); }));
            view.DropDownItems.Add(MenuItem("缩小", delegate { ChangeZoom(-0.1); }));
            view.DropDownItems.Add(MenuItem("实际大小", delegate { SetZoom(1.0); }));
            view.DropDownItems.Add(new ToolStripSeparator());
            view.DropDownItems.Add(MenuItem("全屏", delegate { ToggleFullScreen(); }));

            ToolStripMenuItem help = new ToolStripMenuItem("帮助(&H)");
            help.DropDownItems.Add(MenuItem("查看日志", delegate { OpenFolder(AppPaths.LogDir); }));
            help.DropDownItems.Add(MenuItem("关于时序 Dayflow", delegate { ShowAbout(); }));

            _menu.Items.Add(file);
            _menu.Items.Add(device);
            _menu.Items.Add(view);
            _menu.Items.Add(help);
            MainMenuStrip = _menu;
            Controls.Add(_menu);
        }

        private static ToolStripMenuItem MenuItem(string text, EventHandler handler)
        {
            ToolStripMenuItem item = new ToolStripMenuItem(text);
            item.Click += handler;
            return item;
        }

        private void BuildStatus()
        {
            _status = new StatusStrip();
            _status.Dock = DockStyle.Bottom;
            _status.SizingGrip = false;
            _status.BackColor = Color.FromArgb(27, 26, 24);
            _status.ForeColor = Color.FromArgb(184, 178, 168);
            _status.Renderer = new DayflowStatusRenderer();
            _serverLabel = new ToolStripStatusLabel("同步服务 · 正在启动…");
            _serverLabel.Spring = false;
            _serverLabel.IsLink = true;
            _serverLabel.LinkColor = Color.FromArgb(216, 143, 112);
            _serverLabel.Click += delegate { ShowPhoneDialog(); };
            ToolStripStatusLabel spring = new ToolStripStatusLabel();
            spring.Spring = true;
            _dataLabel = new ToolStripStatusLabel("数据只保存在本机");
            _dataLabel.IsLink = true;
            _dataLabel.LinkColor = Color.FromArgb(160, 154, 145);
            _dataLabel.Click += delegate
            {
                string target = _dataLabel.Tag as string;
                OpenFolder(String.IsNullOrEmpty(target) ? AppPaths.DataRoot : target);
            };
            _status.Items.Add(_serverLabel);
            _status.Items.Add(spring);
            _status.Items.Add(_dataLabel);
            Controls.Add(_status);
        }

        private void BuildWebView()
        {
            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.DefaultBackgroundColor = Color.FromArgb(23, 22, 20);
            _webView.Visible = false;
            Controls.Add(_webView);
        }

        private void BuildOverlay()
        {
            _overlay = new Panel();
            _overlay.Dock = DockStyle.Fill;
            _overlay.BackColor = Color.FromArgb(23, 22, 20);

            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.ColumnCount = 1;
            layout.RowCount = 8;
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 50f));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 50f));

            Label brand = new Label();
            brand.Text = "时序";
            brand.AutoSize = true;
            brand.Anchor = AnchorStyles.None;
            brand.Font = NewFont("Microsoft YaHei UI", 38f, FontStyle.Bold);
            brand.ForeColor = Color.FromArgb(239, 234, 224);
            brand.Margin = new Padding(0, 0, 0, 0);

            Label latin = new Label();
            latin.Text = "D A Y F L O W";
            latin.AutoSize = true;
            latin.Anchor = AnchorStyles.None;
            latin.Font = NewFont("Microsoft YaHei UI", 9f);
            latin.ForeColor = Color.FromArgb(196, 111, 78);
            latin.Margin = new Padding(0, 0, 0, 26);

            Label tagline = new Label();
            tagline.Text = "桌面版 · 触屏与鼠标都能直接安排";
            tagline.AutoSize = true;
            tagline.Anchor = AnchorStyles.None;
            tagline.Font = NewFont("Microsoft YaHei UI", 10f);
            tagline.ForeColor = Color.FromArgb(160, 154, 145);
            tagline.Margin = new Padding(0, 0, 0, 20);

            _overlayStatus = new Label();
            _overlayStatus.Text = "正在准备本地同步服务…";
            _overlayStatus.AutoSize = true;
            _overlayStatus.Anchor = AnchorStyles.None;
            _overlayStatus.Font = NewFont("Microsoft YaHei UI", 9f);
            _overlayStatus.ForeColor = Color.FromArgb(196, 111, 78);
            _overlayStatus.Margin = new Padding(0, 0, 0, 8);

            _overlayError = new Label();
            _overlayError.AutoSize = true;
            _overlayError.MaximumSize = new Size(640, 0);
            _overlayError.Anchor = AnchorStyles.None;
            _overlayError.TextAlign = ContentAlignment.MiddleCenter;
            _overlayError.Font = NewFont("Microsoft YaHei UI", 9f);
            _overlayError.ForeColor = Color.FromArgb(240, 170, 150);
            _overlayError.Visible = false;
            _overlayError.Margin = new Padding(0, 6, 0, 12);

            _retryButton = new Button();
            _retryButton.Text = "重试";
            _retryButton.AutoSize = true;
            _retryButton.Anchor = AnchorStyles.None;
            _retryButton.FlatStyle = FlatStyle.Flat;
            _retryButton.FlatAppearance.BorderColor = Color.FromArgb(196, 111, 78);
            _retryButton.BackColor = Color.FromArgb(33, 31, 28);
            _retryButton.ForeColor = Color.FromArgb(239, 234, 224);
            _retryButton.Padding = new Padding(22, 7, 22, 7);
            _retryButton.Visible = false;
            _retryButton.Click += delegate { InitializeAsync(); };
            _retryButton.Margin = new Padding(0, 0, 0, 10);

            layout.Controls.Add(brand, 0, 1);
            layout.Controls.Add(latin, 0, 2);
            layout.Controls.Add(tagline, 0, 3);
            layout.Controls.Add(_overlayStatus, 0, 4);
            layout.Controls.Add(_overlayError, 0, 5);
            layout.Controls.Add(_retryButton, 0, 6);
            _overlay.Controls.Add(layout);
            Controls.Add(_overlay);
            _overlay.BringToFront();
        }

        private async void InitializeAsync()
        {
            if (_initializing || _changingNetwork || _closing) return;
            _initializing = true;
            _lanItem.Enabled = false;
            _ready = false;
            _overlay.Visible = true;
            _overlay.BringToFront();
            _webView.Visible = false;
            _overlayError.Visible = false;
            _retryButton.Visible = false;
            _overlayStatus.Text = "正在准备本地同步服务…";

            try
            {
                if (_server != null)
                {
                    _server.Dispose();
                    _server = null;
                }

                string dataFolder = AppPaths.WebViewDir;
                string version = CoreWebView2Environment.GetAvailableBrowserVersionString();
                Log.Write("WebView2 runtime: " + version);

                Action<string> progress = delegate(string text)
                {
                    if (IsDisposed) return;
                    try
                    {
                        BeginInvoke(new MethodInvoker(delegate
                        {
                            _overlayStatus.Text = text;
                            _serverLabel.Text = text;
                        }));
                    }
                    catch { }
                };

                CancellationToken cancellation = _shutdown.Token;
                bool allowLan = _allowLan;
                ServerHost started = await Task.Run(() => ServerHost.EnsureStarted(allowLan, progress, cancellation));
                if (_closing) { started.Dispose(); return; }
                _server = started;
                UpdateServerStatus();

                _overlayStatus.Text = "正在加载界面…";
                if (_resetWebView)
                {
                    Controls.Remove(_webView);
                    _webView.Dispose();
                    BuildWebView();
                    _resetWebView = false;
                }
                if (_environment == null)
                    _environment = await CoreWebView2Environment.CreateAsync(null, dataFolder);
                if (_closing) return;
                await _webView.EnsureCoreWebView2Async(_environment);
                if (_closing) return;
                CoreWebView2 core = _webView.CoreWebView2;
                ConfigureWebView();
                if (_downloadBridgeRegistered && _scriptCore != core)
                {
                    await core.AddScriptToExecuteOnDocumentCreatedAsync(DesktopDownloadScript);
                    _scriptCore = core;
                }
                if (_closing) return;
                _webView.CoreWebView2.Navigate(_server.BaseUrl + "/");
            }
            catch (Exception error)
            {
                if (_closing) return;
                if (_server != null) { _server.Dispose(); _server = null; }
                Log.Write("Initialization failed: " + error);
                _overlayStatus.Text = "启动失败";
                _overlayError.Text = FriendlyError(error);
                _overlayError.Visible = true;
                _retryButton.Visible = true;
                _serverLabel.Text = "同步服务 · 未启动";
            }
            finally
            {
                _initializing = false;
                if (!_closing) _lanItem.Enabled = _server != null;
            }
        }

        private static string FriendlyError(Exception error)
        {
            if (error is FileNotFoundException) return error.Message;
            if (error is InvalidOperationException || error is TimeoutException) return error.Message;
            if (error.Message.IndexOf("WebView2", StringComparison.OrdinalIgnoreCase) >= 0 ||
                error.Message.IndexOf("browser", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return "未找到 Microsoft Edge WebView2 运行时。\n请安装 WebView2 Runtime 后重试。\n\n" + error.Message;
            }
            return error.Message + "\n\n详细信息已写入：\n" + AppPaths.AppLog;
        }

        internal static bool DevToolsEnabled
        {
            get { return Environment.GetEnvironmentVariable("DAYFLOW_DEVTOOLS") == "1"; }
        }

        private void ConfigureWebView()
        {
            CoreWebView2 core = _webView.CoreWebView2;
            if (_configuredCore == core) return;
            _configuredCore = core;
            _downloadBridgeRegistered = false;
            core.Settings.AreDevToolsEnabled = DevToolsEnabled;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsSwipeNavigationEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            try
            {
                core.AddHostObjectToScript("DayflowDesktop", new DesktopBridge(this));
                _downloadBridgeRegistered = true;
            }
            catch (Exception error)
            {
                Log.Write("Host object setup failed: " + error);
            }
            Log.Write("Configuring WebView2 events");

            core.NavigationCompleted += OnNavigationCompleted;
            core.NavigationStarting += OnNavigationStarting;
            core.FrameNavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
            {
                if (!IsLocalUri(e.Uri)) e.Cancel = true;
            };
            core.DownloadStarting += OnDownloadStarting;
            core.NewWindowRequested += OnNewWindowRequested;
            core.ProcessFailed += OnProcessFailed;
            core.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e)
            {
                e.State = CoreWebView2PermissionState.Deny;
            };
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (!e.IsSuccess)
            {
                Log.Write("Navigation failed: " + e.WebErrorStatus);
                if (!_ready)
                {
                    _overlayStatus.Text = "界面加载失败";
                    _overlayError.Text = "无法加载本地界面（" + e.WebErrorStatus + "）。";
                    _overlayError.Visible = true;
                    _retryButton.Visible = true;
                }
                return;
            }

            _ready = true;
            _webView.Visible = true;
            _overlay.Visible = false;
            _webView.BringToFront();
            InjectDesktopStyles();
            if (_syncPulse == null)
            {
                _syncPulse = new Timer();
                _syncPulse.Interval = 30000;
                _syncPulse.Tick += delegate { PulseSync(); };
                _syncPulse.Start();
            }
            Log.Write("UI loaded: " + _webView.Source);
        }

        private async void InjectDesktopStyles()
        {
            try
            {
                const string script =
                    "(function(){if(document.getElementById('dayflow-desktop-style'))return;" +
                    "var s=document.createElement('style');s.id='dayflow-desktop-style';" +
                    "s.textContent='#installBtn{display:none!important}';" +
                    "document.head.appendChild(s);document.documentElement.classList.add('desktop-app');})();";
                await _webView.CoreWebView2.ExecuteScriptAsync(script);
            }
            catch (Exception error)
            {
                Log.Write("Inject styles failed: " + error.Message);
            }
        }

        private async void PulseSync()
        {
            if (!_ready || _webView == null || _webView.CoreWebView2 == null) return;
            try
            {
                await _webView.CoreWebView2.ExecuteScriptAsync("window.dayflowSyncPulse?.();");
            }
            catch
            {
            }
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (!IsLocalUri(e.Uri))
            {
                e.Cancel = true;
                OpenExternal(e.Uri);
            }
        }

        internal bool IsLocalUri(string uri)
        {
            Uri parsed;
            if (String.Equals(uri, "about:blank", StringComparison.Ordinal)) return true;
            return _server != null && Uri.TryCreate(uri, UriKind.Absolute, out parsed) &&
                parsed.Scheme == "http" && String.IsNullOrEmpty(parsed.UserInfo) &&
                parsed.Port == _server.Port && (parsed.Host == "127.0.0.1" || parsed.Host == "localhost");
        }

        internal static bool IsExternalUri(Uri uri)
        {
            if (uri == null || !uri.IsAbsoluteUri || !uri.IsWellFormedOriginalString()) return false;
            if (uri.Scheme == "mailto" || uri.Scheme == "tel") return true;
            return (uri.Scheme == "http" || uri.Scheme == "https") &&
                !String.IsNullOrEmpty(uri.Host) && String.IsNullOrEmpty(uri.UserInfo);
        }

        internal static void OpenExternal(string uri)
        {
            try
            {
                Uri parsed;
                if (Uri.TryCreate(uri, UriKind.Absolute, out parsed) && IsExternalUri(parsed))
                    using (Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true })) { }
            }
            catch (Exception error) { Log.Write("Open external failed: " + error.Message); }
        }

        internal void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            Log.Write("DownloadStarting enter: " + e.ResultFilePath);
            try
            {
                string suggested = e.ResultFilePath;
                string fileName = String.IsNullOrEmpty(suggested) ? "dayflow-export" : Path.GetFileName(suggested);
                if (!DesktopBridge.IsExportName(fileName)) return;
                string exportDir = AppPaths.ExportDir();
                Directory.CreateDirectory(exportDir);
                string target = UniqueExportPath(exportDir, fileName);

                e.ResultFilePath = target;
                e.Handled = true;
                _dataLabel.Text = "已导出 " + Path.GetFileName(target);

                CoreWebView2DownloadOperation operation = e.DownloadOperation;
                if (operation != null)
                {
                    operation.StateChanged += delegate
                    {
                        Log.Write("Download " + operation.State + ": " + operation.BytesReceived + "/" +
                                  operation.TotalBytesToReceive + " -> " + operation.ResultFilePath);
                        if (operation.State == CoreWebView2DownloadState.Completed)
                        {
                            try
                            {
                                BeginInvoke(new MethodInvoker(delegate
                                {
                                    _dataLabel.Text = "已保存 " + Path.GetFileName(target) + " · 点此打开目录";
                                    _dataLabel.Tag = exportDir;
                                }));
                            }
                            catch { }
                        }
                    };
                }
            }
            catch (Exception error)
            {
                Log.Write("Download setup failed: " + error);
                e.Handled = false;
            }
        }

        internal static string UniqueExportPath(string folder, string fileName)
        {
            if (!DesktopBridge.IsExportName(fileName)) throw new ArgumentException("Invalid export file name.");
            string safeName = fileName;
            string candidate = Path.Combine(folder, safeName);
            if (!File.Exists(candidate)) return candidate;
            string stem = Path.GetFileNameWithoutExtension(safeName);
            string extension = Path.GetExtension(safeName);
            for (int i = 2; i < 1000; i++)
            {
                candidate = Path.Combine(folder, stem + "-" + i + extension);
                if (!File.Exists(candidate)) return candidate;
            }
            return Path.Combine(folder, stem + "-" + Guid.NewGuid().ToString("N") + extension);
        }

        private async void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            if (!IsLocalUri(e.Uri))
            {
                e.Handled = true;
                OpenExternal(e.Uri);
                return;
            }

            CoreWebView2Deferral deferral = e.GetDeferral();
            PopupForm popup = null;
            try
            {
                uint requestedWidth = 1240;
                uint requestedHeight = 840;
                bool isPip = e.Uri == "about:blank";
                if (e.WindowFeatures != null)
                {
                    if (e.WindowFeatures.Width > 0) requestedWidth = e.WindowFeatures.Width;
                    if (e.WindowFeatures.Height > 0) requestedHeight = e.WindowFeatures.Height;
                    if (!isPip && requestedWidth <= 500 && requestedHeight <= 800) isPip = true;
                }
                if (isPip)
                {
                    requestedWidth = 356;
                    requestedHeight = 580;
                }

                popup = new PopupForm(_environment, (int)requestedWidth, (int)requestedHeight, isPip, this);
                popup.Show(this);
                await popup.EnsureReadyAsync();
                e.NewWindow = popup.WebView.CoreWebView2;
                e.Handled = true;
            }
            catch (Exception error)
            {
                Log.Write("Popup failed: " + error);
                if (popup != null) popup.Close();
                e.Handled = true;
            }
            finally
            {
                deferral.Complete();
            }
        }

        private void OnProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            Log.Write("WebView2 process failed: " + e.ProcessFailedKind);
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
            {
                _ready = false;
                _resetWebView = true;
                _webView.Visible = false;
                _overlayStatus.Text = "界面进程已退出";
                _overlayError.Text = "界面需要重新启动。点击“重试”重新加载。";
                _overlayError.Visible = true;
                _retryButton.Visible = true;
                _overlay.Visible = true;
                _overlay.BringToFront();
            }
        }

        private void UpdateServerStatus()
        {
            _lanItem.Checked = _allowLan && _server != null;
            _serverLabel.Text = _server == null ? "同步服务 · 未启动"
                : (_allowLan ? "同步服务 · 局域网已开放" : "同步服务 · 仅本机 127.0.0.1:8787");
            _serverLabel.ToolTipText = "点击查看手机连接方式";
        }

        private async void ToggleLanAsync()
        {
            if (_server == null || _initializing || _changingNetwork || _closing) return;
            bool enable = !_allowLan;
            if (enable && MessageBox.Show(this,
                "启用后，Dayflow 将在所有 IPv4 网络接口提供明文 HTTP。网络中的其他设备可访问登录接口，账号和同步内容可能被网络旁观者读取。仅在可信局域网使用。\n\n现在启用？",
                "允许局域网手机连接", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2)
                != DialogResult.Yes) return;

            _changingNetwork = true;
            _lanItem.Enabled = false;
            _serverLabel.Text = "同步服务 · 正在切换监听地址…";
            CancellationToken cancellation = _shutdown.Token;
            ServerHost previous = _server;
            Exception switchError = null;
            try
            {
                try
                {
                    ServerHost next = await Task.Run(() =>
                    {
                        previous.Dispose();
                        return ServerHost.EnsureStarted(enable, delegate { }, cancellation);
                    });
                    if (_closing) { next.Dispose(); return; }
                    _server = next;
                    _allowLan = enable;
                    PulseSync();
                }
                catch (Exception error) { switchError = error; }

                if (switchError != null && !_closing)
                {
                    _server = null;
                    _allowLan = false;
                    try
                    {
                        ServerHost fallback = await Task.Run(() => ServerHost.EnsureStarted(false, delegate { }, cancellation));
                        if (_closing) { fallback.Dispose(); return; }
                        _server = fallback;
                    }
                    catch (Exception restartError) { Log.Write("Failed to restore loopback server: " + restartError); }
                    if (!_closing) MessageBox.Show(this, "切换监听地址失败。\n\n" + switchError.Message, Text,
                        MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            finally
            {
                _changingNetwork = false;
                if (!_closing)
                {
                    UpdateServerStatus();
                    _lanItem.Enabled = _server != null;
                    if (_server == null) InitializeAsync();
                }
            }
        }

        private void ShowPhoneDialog()
        {
            if (_server == null) return;
            using (PhoneDialog dialog = new PhoneDialog(_server.Port, _allowLan))
            {
                dialog.ShowDialog(this);
            }
        }

        private void OpenInBrowser()
        {
            if (_server == null) return;
            try { Process.Start(new ProcessStartInfo(_server.BaseUrl + "/") { UseShellExecute = true }); }
            catch (Exception error) { Log.Write("Open browser failed: " + error.Message); }
        }

        private static void OpenFolder(string path)
        {
            try
            {
                Directory.CreateDirectory(path);
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + path + "\"") { UseShellExecute = true });
            }
            catch (Exception error)
            {
                Log.Write("Open folder failed: " + error.Message);
            }
        }

        private static void CopyText(string text)
        {
            try { Clipboard.SetText(text); } catch { }
        }

        private void ReloadApp()
        {
            if (_webView.CoreWebView2 != null) _webView.CoreWebView2.Reload();
        }

        private void ChangeZoom(double delta)
        {
            if (_webView.CoreWebView2 == null) return;
            double value = _webView.ZoomFactor + delta;
            if (value < 0.6) value = 0.6;
            if (value > 2.0) value = 2.0;
            _webView.ZoomFactor = value;
        }

        private void SetZoom(double value)
        {
            _webView.ZoomFactor = value;
        }

        private void ToggleFullScreen()
        {
            if (!_fullScreen)
            {
                _oldBorder = FormBorderStyle;
                _oldState = WindowState;
                _restoreBounds = _oldState == FormWindowState.Normal ? Bounds : RestoreBounds;
                Rectangle screen = Screen.FromControl(this).Bounds;
                _fullScreen = true;
                _menu.Visible = false;
                _status.Visible = false;
                WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.None;
                Bounds = screen;
            }
            else
            {
                WindowState = FormWindowState.Normal;
                FormBorderStyle = _oldBorder;
                Bounds = _restoreBounds;
                _menu.Visible = true;
                _status.Visible = true;
                WindowState = _oldState;
                _fullScreen = false;
            }
        }

        private void OnKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.F11)
            {
                ToggleFullScreen();
                e.Handled = true;
            }
            else if (e.KeyCode == Keys.Escape && _fullScreen)
            {
                ToggleFullScreen();
                e.Handled = true;
            }
            else if (e.Control && e.KeyCode == Keys.R)
            {
                ReloadApp();
                e.Handled = true;
            }
            else if (e.Control && (e.KeyCode == Keys.Oemplus || e.KeyCode == Keys.Add))
            {
                ChangeZoom(0.1);
                e.Handled = true;
            }
            else if (e.Control && (e.KeyCode == Keys.OemMinus || e.KeyCode == Keys.Subtract))
            {
                ChangeZoom(-0.1);
                e.Handled = true;
            }
            else if (e.Control && e.KeyCode == Keys.D0)
            {
                SetZoom(1.0);
                e.Handled = true;
            }
        }

        internal void NotifyExported(string path)
        {
            if (IsDisposed) return;
            try
            {
                BeginInvoke(new MethodInvoker(delegate
                {
                    _dataLabel.Text = "已保存 " + Path.GetFileName(path) + " · 点此打开目录";
                    _dataLabel.Tag = Path.GetDirectoryName(path);
                }));
            }
            catch { }
        }

        private void ShowAbout()
        {
            MessageBox.Show(
                "时序 Dayflow · Windows 桌面版\n版本 " + global::ProductVersion.App + "\n\n" +
                "触屏与鼠标日程规划，账户与手机双向同步。\n" +
                "数据默认保存在本机，可完全离线使用。\n\n" +
                "MIT License · 2026 Dayflow contributors\n" +
                "界面：WebView2  ·  同步服务：Python 标准库 + SQLite",
                "关于时序 Dayflow",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information);
        }

        private void LoadWindowState()
        {
            try
            {
                if (!File.Exists(AppPaths.WindowStateFile)) return;
                Dictionary<string, string> map = new Dictionary<string, string>();
                foreach (string line in File.ReadAllLines(AppPaths.WindowStateFile))
                {
                    int index = line.IndexOf('=');
                    if (index <= 0) continue;
                    map[line.Substring(0, index)] = line.Substring(index + 1);
                }
                int x, y, w, h;
                if (IntValue(map, "x", out x) && IntValue(map, "y", out y) &&
                    IntValue(map, "w", out w) && IntValue(map, "h", out h) &&
                    w > 0 && h > 0 && w < 20000 && h < 20000)
                {
                    Rectangle bounds = new Rectangle(x, y, w, h);
                    foreach (Screen screen in Screen.AllScreens)
                    {
                        if (screen.WorkingArea.IntersectsWith(bounds))
                        {
                            StartPosition = FormStartPosition.Manual;
                            Bounds = bounds;
                            _restoredBounds = true;
                            break;
                        }
                    }
                }
                string maximized;
                _restoreMaximized = _restoredBounds && map.TryGetValue("max", out maximized) && maximized == "1";
            }
            catch (Exception error)
            {
                Log.Write("Load window state failed: " + error.Message);
            }
        }

        private static bool IntValue(Dictionary<string, string> map, string key, out int value)
        {
            value = 0;
            string text;
            return map.TryGetValue(key, out text) && Int32.TryParse(text, out value);
        }

        private void SaveWindowState()
        {
            try
            {
                Rectangle bounds = _fullScreen ? _restoreBounds :
                    (WindowState == FormWindowState.Normal ? Bounds : RestoreBounds);
                StringBuilder text = new StringBuilder();
                text.AppendLine("x=" + bounds.X);
                text.AppendLine("y=" + bounds.Y);
                text.AppendLine("w=" + bounds.Width);
                text.AppendLine("h=" + bounds.Height);
                text.AppendLine("max=" + ((_fullScreen ? _oldState : WindowState) == FormWindowState.Maximized ? "1" : "0"));
                File.WriteAllText(AppPaths.WindowStateFile, text.ToString(), Encoding.UTF8);
            }
            catch (Exception error)
            {
                Log.Write("Save window state failed: " + error.Message);
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            _closing = true;
            _shutdown.Cancel();
            if (_syncPulse != null)
            {
                _syncPulse.Stop();
                _syncPulse.Dispose();
                _syncPulse = null;
            }
            SaveWindowState();
            if (_server != null && !_changingNetwork) _server.Dispose();
            _server = null;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _shutdown.Dispose();
            base.Dispose(disposing);
        }
    }

    internal sealed class PopupForm : DayflowForm
    {
        internal WebView2 WebView;
        private readonly CoreWebView2Environment _environment;
        private readonly int _cssWidth;
        private readonly int _cssHeight;
        private readonly bool _pip;
        private readonly MainForm _owner;
        private bool _ready;

        internal PopupForm(CoreWebView2Environment environment, int cssWidth, int cssHeight, bool pip, MainForm owner)
        {
            _environment = environment;
            _cssWidth = cssWidth;
            _cssHeight = cssHeight;
            _pip = pip;
            _owner = owner;
            Text = pip ? "时序 · 今日" : "时序 Dayflow · 独立窗口";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(cssWidth, cssHeight);
            MinimumSize = new Size(pip ? 280 : 800, pip ? 360 : 560);
            BackColor = Color.FromArgb(23, 22, 20);
            TopMost = pip;
            ShowInTaskbar = !pip;
            FormBorderStyle = FormBorderStyle.Sizable;
            LoadAppIcon();
            WebView = new WebView2();
            WebView.Dock = DockStyle.Fill;
            WebView.DefaultBackgroundColor = Color.FromArgb(23, 22, 20);
            Controls.Add(WebView);
            HandleCreated += delegate
            {
                NativeMethods.ApplyDarkTitleBar(Handle);
                uint dpi = NativeMethods.GetDpiForWindow(Handle);
                float scale = dpi / 96f;
                Size = new Size((int)(_cssWidth * scale), (int)(_cssHeight * scale));
                MinimumSize = new Size((int)((pip ? 280 : 800) * scale), (int)((pip ? 360 : 560) * scale));
                if (pip)
                {
                    Rectangle area = Screen.FromControl(this).WorkingArea;
                    Location = new Point(area.Right - Width - 22, area.Bottom - Height - 22);
                }
                else
                {
                    CenterToScreen();
                }
            };
            Shown += delegate
            {
                NativeMethods.ApplyDarkTitleBar(Handle);
                Invalidate();
            };
            FormClosed += delegate
            {
                try { WebView.Dispose(); } catch { }
            };
        }

        internal async Task EnsureReadyAsync()
        {
            if (_ready) return;
            await WebView.EnsureCoreWebView2Async(_environment);
            CoreWebView2 core = WebView.CoreWebView2;
            core.Settings.AreDevToolsEnabled = MainForm.DevToolsEnabled;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsSwipeNavigationEnabled = false;
            try
            {
                core.AddHostObjectToScript("DayflowDesktop", new DesktopBridge(_owner));
                await core.AddScriptToExecuteOnDocumentCreatedAsync(MainForm.DesktopDownloadScript);
            }
            catch (Exception error)
            {
                Log.Write("Popup host object setup failed: " + error);
            }
            core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
            {
                if (!_owner.IsLocalUri(e.Uri))
                {
                    e.Cancel = true;
                    MainForm.OpenExternal(e.Uri);
                }
            };
            core.FrameNavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
            {
                if (!_owner.IsLocalUri(e.Uri)) e.Cancel = true;
            };
            core.DownloadStarting += _owner.OnDownloadStarting;
            core.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e)
            {
                e.State = CoreWebView2PermissionState.Deny;
            };
            core.DocumentTitleChanged += delegate
            {
                if (!String.IsNullOrEmpty(core.DocumentTitle)) Text = core.DocumentTitle;
            };
            core.NavigationCompleted += delegate
            {
                try
                {
                    WebView.CoreWebView2.ExecuteScriptAsync(
                        "(function(){document.documentElement.classList.add('desktop-app');})();");
                }
                catch { }
            };
            core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                MainForm.OpenExternal(e.Uri);
            };
            // The NewWindowRequested handler assigns this CoreWebView2 to the
            // request, and WebView2 navigates it to the requested URI.
            _ready = true;
        }
    }

    internal sealed class DayflowMenuRenderer : ToolStripProfessionalRenderer
    {
        internal DayflowMenuRenderer() : base(new DayflowColorTable()) { }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = e.Item.Selected ? Color.White : Color.FromArgb(232, 228, 220);
            base.OnRenderItemText(e);
        }
    }

    internal sealed class DayflowStatusRenderer : ToolStripProfessionalRenderer
    {
        internal DayflowStatusRenderer() : base(new DayflowColorTable()) { }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = Color.FromArgb(184, 178, 168);
            base.OnRenderItemText(e);
        }
    }

    internal sealed class DayflowColorTable : ProfessionalColorTable
    {
        private static readonly Color Background = Color.FromArgb(27, 26, 24);
        private static readonly Color Hover = Color.FromArgb(55, 50, 45);
        private static readonly Color Border = Color.FromArgb(62, 57, 51);

        public override Color MenuStripGradientBegin { get { return Background; } }
        public override Color MenuStripGradientEnd { get { return Background; } }
        public override Color MenuItemSelected { get { return Hover; } }
        public override Color MenuItemSelectedGradientBegin { get { return Hover; } }
        public override Color MenuItemSelectedGradientEnd { get { return Hover; } }
        public override Color MenuItemBorder { get { return Hover; } }
        public override Color MenuBorder { get { return Border; } }
        public override Color ToolStripDropDownBackground { get { return Background; } }
        public override Color ImageMarginGradientBegin { get { return Background; } }
        public override Color ImageMarginGradientMiddle { get { return Background; } }
        public override Color ImageMarginGradientEnd { get { return Background; } }
        public override Color SeparatorDark { get { return Border; } }
        public override Color SeparatorLight { get { return Border; } }
        public override Color StatusStripGradientBegin { get { return Background; } }
        public override Color StatusStripGradientEnd { get { return Background; } }
    }

    internal sealed class PhoneDialog : DayflowForm
    {
        private readonly int _port;

        internal PhoneDialog(int port, bool allowLan)
        {
            _port = port;
            Text = "手机连接时序 Dayflow";
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            BackColor = Color.FromArgb(23, 22, 20);
            ForeColor = Color.FromArgb(238, 234, 226);
            Font = NewFont("Microsoft YaHei UI", 9f);
            Size = new Size(620, 500);
            LoadAppIcon();
            HandleCreated += delegate { NativeMethods.ApplyDarkTitleBar(Handle); };

            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.Padding = new Padding(26, 22, 26, 18);
            layout.ColumnCount = 1;
            layout.RowCount = 9;
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            Label title = new Label();
            title.Text = "手机与电脑同步";
            title.AutoSize = true;
            title.Font = NewFont("Microsoft YaHei UI", 20f, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(239, 234, 224);
            title.Margin = new Padding(0, 0, 0, 4);

            Label intro = new Label();
            intro.Text = "在手机版「同步」中填写下面的地址，登录同一个账户即可。";
            intro.AutoSize = true;
            intro.ForeColor = Color.FromArgb(176, 169, 158);
            intro.Margin = new Padding(0, 0, 0, 16);

            Label wifiLabel = new Label();
            wifiLabel.Text = "同一 Wi-Fi";
            wifiLabel.AutoSize = true;
            wifiLabel.Font = NewFont("Microsoft YaHei UI", 10f, FontStyle.Bold);
            wifiLabel.ForeColor = Color.FromArgb(216, 143, 112);
            wifiLabel.Margin = new Padding(0, 0, 0, 6);

            List<string> addresses = allowLan ? LanAddresses() : new List<string>();
            FlowLayoutPanel addressList = new FlowLayoutPanel();
            addressList.FlowDirection = FlowDirection.TopDown;
            addressList.AutoSize = true;
            addressList.WrapContents = false;
            addressList.Margin = new Padding(0, 0, 0, 10);
            if (addresses.Count == 0)
            {
                Label none = new Label();
                none.Text = allowLan ? "未检测到局域网地址。" : "在「设备」中开启局域网手机连接后显示地址。";
                none.AutoSize = true;
                none.ForeColor = Color.FromArgb(220, 160, 145);
                addressList.Controls.Add(none);
            }
            else
            {
                foreach (string address in addresses)
                {
                    string url = "http://" + address + ":" + _port;
                    addressList.Controls.Add(AddressRow(url));
                }
            }

            Label usbLabel = new Label();
            usbLabel.Text = "USB 调试（无需同一 Wi-Fi）";
            usbLabel.AutoSize = true;
            usbLabel.Font = NewFont("Microsoft YaHei UI", 10f, FontStyle.Bold);
            usbLabel.ForeColor = Color.FromArgb(216, 143, 112);
            usbLabel.Margin = new Padding(0, 6, 0, 6);

            Label usbText = new Label();
            usbText.AutoSize = true;
            usbText.ForeColor = Color.FromArgb(176, 169, 158);
            usbText.Margin = new Padding(0, 0, 0, 6);
            usbText.Text = "1. 手机开启 USB 调试并连接电脑\n" +
                           "2. 在电脑执行：adb reverse tcp:" + _port + " tcp:" + _port + "\n" +
                           "3. 手机端服务器填：http://127.0.0.1:" + _port;

            Label note = new Label();
            note.AutoSize = true;
            note.MaximumSize = new Size(550, 0);
            note.ForeColor = Color.FromArgb(150, 145, 136);
            note.Text = "首次启动时 Windows 防火墙可能询问网络访问，请允许专用网络。\n" +
                        "数据保存在这台电脑上；公网使用请为同步服务配置 HTTPS。";

            Button close = new Button();
            close.Text = "关闭";
            close.AutoSize = true;
            close.Anchor = AnchorStyles.Right;
            close.FlatStyle = FlatStyle.Flat;
            close.FlatAppearance.BorderColor = Color.FromArgb(74, 68, 61);
            close.BackColor = Color.FromArgb(33, 31, 28);
            close.ForeColor = Color.FromArgb(238, 234, 226);
            close.Padding = new Padding(22, 6, 22, 6);
            close.Click += delegate { Close(); };

            layout.Controls.Add(title, 0, 0);
            layout.Controls.Add(intro, 0, 1);
            layout.Controls.Add(wifiLabel, 0, 2);
            layout.Controls.Add(addressList, 0, 3);
            layout.Controls.Add(usbLabel, 0, 4);
            layout.Controls.Add(usbText, 0, 5);
            layout.Controls.Add(note, 0, 6);
            layout.Controls.Add(close, 0, 8);
            Controls.Add(layout);
        }

        private Control AddressRow(string url)
        {
            Panel row = new Panel();
            row.Width = 548;
            row.Height = 38;
            row.Margin = new Padding(0, 0, 0, 4);

            TextBox box = new TextBox();
            box.Text = url;
            box.ReadOnly = true;
            box.BorderStyle = BorderStyle.FixedSingle;
            box.BackColor = Color.FromArgb(34, 32, 29);
            box.ForeColor = Color.FromArgb(238, 234, 226);
            box.Font = NewFont("Consolas", 10f);
            box.Location = new Point(0, 7);
            box.Width = 420;

            Button copy = new Button();
            copy.Text = "复制";
            copy.FlatStyle = FlatStyle.Flat;
            copy.FlatAppearance.BorderColor = Color.FromArgb(74, 68, 61);
            copy.BackColor = Color.FromArgb(33, 31, 28);
            copy.ForeColor = Color.FromArgb(238, 234, 226);
            copy.Location = new Point(432, 4);
            copy.Width = 70;
            copy.Height = 30;
            copy.Click += delegate
            {
                try { Clipboard.SetText(url); copy.Text = "已复制"; }
                catch { }
            };

            row.Controls.Add(box);
            row.Controls.Add(copy);
            return row;
        }

        private static List<string> LanAddresses()
        {
            List<string> result = new List<string>();
            HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                foreach (IPAddress address in Dns.GetHostAddresses(Dns.GetHostName()))
                {
                    if (address.AddressFamily != AddressFamily.InterNetwork) continue;
                    string text = address.ToString();
                    if (text.StartsWith("127.") || text.StartsWith("169.254.")) continue;
                    if (seen.Add(text)) result.Add(text);
                }
            }
            catch { }
            try
            {
                using (Socket socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp))
                {
                    socket.Connect("8.8.8.8", 80);
                    string text = ((IPEndPoint)socket.LocalEndPoint).Address.ToString();
                    if (!text.StartsWith("127.") && seen.Add(text)) result.Insert(0, text);
                }
            }
            catch { }
            result.Sort(delegate(string a, string b)
            {
                return Score(b).CompareTo(Score(a));
            });
            return result;
        }

        private static int Score(string address)
        {
            if (address.StartsWith("192.168.")) return 3;
            if (address.StartsWith("10.")) return 2;
            if (address.StartsWith("172.")) return 1;
            return 0;
        }
    }
}

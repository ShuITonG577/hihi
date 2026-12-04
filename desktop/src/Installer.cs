using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Dayflow.Windows;
using Microsoft.Win32;
#if !UNINSTALLER
using System.IO.Compression;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
#endif

namespace Dayflow.Setup
{
    internal static class Program
    {
        internal const string Name = "时序 Dayflow";
        internal const string AppMutex = @"Local\DayflowDesktop.SingleInstance";
        internal const string MaintenanceMutex = @"Local\DayflowDesktop.Maintenance";
        internal const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Dayflow";

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (Mutex mutex = new Mutex(false, MaintenanceMutex))
            {
                if (!TryAcquire(mutex))
                {
                    MessageBox.Show("已有一个 Dayflow 安装或卸载程序正在运行。", Name);
                    return;
                }
                try
                {
#if UNINSTALLER
                    Uninstaller.Run();
#else
                    using (InstallForm form = new InstallForm()) Application.Run(form);
#endif
                }
                finally { mutex.ReleaseMutex(); }
            }
        }

        internal static bool TryAcquire(Mutex mutex)
        {
            try { return mutex.WaitOne(0); }
            catch (AbandonedMutexException) { return true; }
        }

        internal static bool IsAppRunning()
        {
            using (Mutex mutex = new Mutex(false, AppMutex))
            {
                if (!TryAcquire(mutex)) return true;
                mutex.ReleaseMutex();
                return false;
            }
        }

        internal static IEnumerable<string> ShortcutPaths()
        {
            yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Name + ".lnk");
            yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Name + ".lnk");
        }

        internal static dynamic Shortcut(string path)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("无法访问 Windows 快捷方式服务。");
            dynamic shell = Activator.CreateInstance(shellType);
            return shell.CreateShortcut(path);
        }
    }

#if !UNINSTALLER
    internal static class Installer
    {
        internal static string SelectInstallDir(string path)
        {
            string directory = InstallFiles.SafeDirectory(path);
            if (HasUnownedContents(directory))
            {
                directory = InstallFiles.SafeDirectory(Path.Combine(directory, "Dayflow"));
                if (HasUnownedContents(directory)) throw new IOException("目录包含其他文件。请选择空目录。");
            }
            return directory;
        }

        private static bool HasUnownedContents(string directory)
        {
            return Directory.Exists(directory) && Directory.EnumerateFileSystemEntries(directory).Any()
                && InstallFiles.ReadManifest(directory) == null;
        }

        internal static void Install(string directory, Action<string, int> progress)
        {
            using (Mutex mutex = new Mutex(false, Program.AppMutex))
            {
                if (!Program.TryAcquire(mutex)) throw new IOException("请先关闭运行中的 Dayflow。");
                try { InstallCore(directory, progress); }
                finally { mutex.ReleaseMutex(); }
            }
        }

        private static void InstallCore(string directory, Action<string, int> progress)
        {
            directory = InstallFiles.SafeDirectory(directory);
            if (HasUnownedContents(directory)) throw new IOException("目录已被其他文件占用。");
            InstallManifest previous = InstallFiles.ReadManifest(directory);
            string stage = Path.Combine(Path.GetDirectoryName(directory), ".dayflow-setup-" + Guid.NewGuid().ToString("N"));
            InstallFiles.CheckNoReparsePoints(stage);
            Directory.CreateDirectory(stage);
            bool retainBackup = false;
            try
            {
                progress("正在解压安装文件…", 20);
                ExtractPackage(stage);
                InstallManifest package = InstallFiles.ReadManifest(stage);
                if (package == null) throw new IOException("安装包缺少文件清单。");
                foreach (string member in package.files)
                    if (!File.Exists(InstallFiles.FilePath(stage, member))) throw new IOException("安装包文件不完整。");

                package.instance = Guid.NewGuid().ToString("N");
                File.WriteAllText(InstallFiles.FilePath(stage, InstallFiles.Marker),
                    new JavaScriptSerializer().Serialize(package), new UTF8Encoding(false));
                progress("正在更新应用文件…", 55);
                if (previous == null)
                {
                    if (Directory.Exists(directory)) Directory.Delete(directory, false);
                    Directory.Move(stage, directory);
                }
                else
                {
                    ApplyUpgrade(directory, stage, previous, package, ref retainBackup);
                }
            }
            finally
            {
                if (!retainBackup && Directory.Exists(stage))
                {
                    InstallFiles.CheckNoReparsePoints(stage);
                    // Only remove this invocation's staging directory after checking its contents.
                    if (!Directory.EnumerateFileSystemEntries(stage).Any()) Directory.Delete(stage, false);
                    else RemoveStage(stage);
                }
            }
        }

        private static void RemoveStage(string directory)
        {
            InstallFiles.CheckNoReparsePoints(directory);
            foreach (string path in Directory.EnumerateFileSystemEntries(directory))
            {
                InstallFiles.CheckNoReparsePoints(path);
                if (Directory.Exists(path)) RemoveStage(path);
                else File.Delete(path);
            }
            Directory.Delete(directory, false);
        }

        private static void ExtractPackage(string stage)
        {
            HashSet<string> names = new HashSet<string>(InstallFiles.Comparer);
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("DayflowPayload.zip"))
            {
                if (payload == null) throw new IOException("安装包缺少应用文件。");
                using (ZipArchive archive = new ZipArchive(payload, ZipArchiveMode.Read))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (String.IsNullOrEmpty(entry.Name)) continue;
                        string member = entry.FullName.Replace('\\', '/');
                        string destination = InstallFiles.FilePath(stage, member);
                        if (!names.Add(member)) throw new IOException("安装包文件名重复。");
                        Directory.CreateDirectory(Path.GetDirectoryName(destination));
                        entry.ExtractToFile(destination, false);
                    }
                }
            }
            InstallManifest manifest = InstallFiles.ReadManifest(stage);
            if (manifest == null || !names.SetEquals(manifest.files.Concat(new[] { InstallFiles.Marker })))
                throw new IOException("安装包文件与清单不一致。");
        }

        internal static void ApplyUpgrade(string directory, string stage, InstallManifest previous,
            InstallManifest package, ref bool retainBackup)
        {
            HashSet<string> owned = new HashSet<string>(previous.files, InstallFiles.Comparer);
            foreach (string member in package.files)
            {
                string target = InstallFiles.FilePath(directory, member);
                if (File.Exists(target) && !owned.Contains(member))
                    throw new IOException("安装文件与现有文件重名：" + target);
            }

            string backup = Path.Combine(stage, "rollback");
            Directory.CreateDirectory(backup);
            List<string> backedUp = new List<string>();
            List<string> copied = new List<string>();
            try
            {
                foreach (string member in previous.files.Concat(new[] { InstallFiles.Marker }))
                {
                    string source = InstallFiles.FilePath(directory, member);
                    if (!File.Exists(source)) continue;
                    MovePackageFile(source, backup, member);
                    backedUp.Add(member);
                }
                foreach (string member in package.files.Concat(new[] { InstallFiles.Marker }))
                {
                    MovePackageFile(InstallFiles.FilePath(stage, member), directory, member);
                    copied.Add(member);
                }
            }
            catch
            {
                try
                {
                    foreach (string member in copied) File.Delete(InstallFiles.FilePath(directory, member));
                    foreach (string member in backedUp)
                        MovePackageFile(InstallFiles.FilePath(backup, member), directory, member);
                    InstallFiles.RemoveEmptyParents(directory, copied);
                }
                catch (Exception rollback)
                {
                    retainBackup = true;
                    throw new IOException("升级回退未完成。原安装文件位置：" + backup, rollback);
                }
                throw;
            }
            InstallFiles.RemoveEmptyParents(directory, previous.files.Except(package.files, InstallFiles.Comparer));
        }

        private static void MovePackageFile(string source, string directory, string member)
        {
            string target = InstallFiles.FilePath(directory, member);
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            File.Move(source, target);
        }

        internal static void Register(string directory, bool desktopShortcut)
        {
            string app = Path.Combine(directory, "Dayflow.exe");
            int index = 0;
            foreach (string linkPath in Program.ShortcutPaths())
            {
                if (index++ > 0 && !desktopShortcut) continue;
                Directory.CreateDirectory(Path.GetDirectoryName(linkPath));
                InstallFiles.CheckNoReparsePoints(linkPath);
                dynamic shortcut = Program.Shortcut(linkPath);
                if (File.Exists(linkPath) && !InstallFiles.Comparer.Equals((string)shortcut.TargetPath, app)) continue;
                shortcut.TargetPath = app;
                shortcut.WorkingDirectory = directory;
                shortcut.IconLocation = app + ",0";
                shortcut.Description = Program.Name;
                shortcut.Save();
            }
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(Program.UninstallKey))
            {
                key.SetValue("DisplayName", Program.Name);
                key.SetValue("DisplayVersion", ProductVersion.App);
                key.SetValue("Publisher", "Dayflow contributors");
                key.SetValue("InstallLocation", directory);
                key.SetValue("DisplayIcon", app);
                key.SetValue("UninstallString", "\"" + Path.Combine(directory, InstallFiles.Uninstaller) + "\"");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }
    }
#endif

#if UNINSTALLER
    internal static class Uninstaller
    {
        internal static void Run()
        {
            using (Mutex mutex = new Mutex(false, Program.AppMutex))
            {
                if (!Program.TryAcquire(mutex))
                {
                    MessageBox.Show("请先关闭运行中的 Dayflow。", Program.Name);
                    return;
                }
                try { Uninstall(); }
                catch (Exception error)
                {
                    MessageBox.Show("卸载未完成，可重试。\n\n" + error.Message,
                        Program.Name, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                finally { mutex.ReleaseMutex(); }
            }
        }

        private static void Uninstall()
        {
            string directory = InstallFiles.SafeDirectory(AppDomain.CurrentDomain.BaseDirectory);
            string self = InstallFiles.FilePath(directory, InstallFiles.Uninstaller);
            if (!InstallFiles.Comparer.Equals(self, Application.ExecutablePath))
                throw new IOException("请从 Dayflow 安装目录运行 Uninstall.exe。");
            InstallManifest manifest = InstallFiles.ReadManifest(directory);
            if (manifest == null) throw new IOException("找不到 Dayflow 安装清单。");
            if (MessageBox.Show("卸载时序 Dayflow？本机日程、登录状态和同步数据库将保留。",
                    Program.Name, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                return;

            RemovePackageFiles(directory, manifest);
            RemoveIntegration(directory);
            MessageBox.Show("时序 Dayflow 已卸载。", Program.Name, MessageBoxButtons.OK, MessageBoxIcon.Information);
            ScheduleSelfDelete(directory, self);
        }

        internal static void RemovePackageFiles(string directory, InstallManifest manifest)
        {
            foreach (string member in manifest.files)
            {
                if (InstallFiles.Comparer.Equals(member, InstallFiles.Uninstaller)) continue;
                string path = InstallFiles.FilePath(directory, member);
                try { File.Delete(path); }
                catch (DirectoryNotFoundException) { /* A prior uninstall already removed this directory. */ }
            }
            InstallFiles.RemoveEmptyParents(directory, manifest.files);
        }

        private static void RemoveIntegration(string directory)
        {
            string app = Path.Combine(directory, "Dayflow.exe");
            foreach (string path in Program.ShortcutPaths())
            {
                if (!File.Exists(path)) continue;
                InstallFiles.CheckNoReparsePoints(path);
                dynamic shortcut = Program.Shortcut(path);
                if (InstallFiles.Comparer.Equals((string)shortcut.TargetPath, app)) File.Delete(path);
            }
            bool ownsEntry;
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(Program.UninstallKey))
            {
                ownsEntry = key != null && InstallFiles.Comparer.Equals(key.GetValue("InstallLocation") as string, directory);
            }
            if (ownsEntry) Registry.CurrentUser.DeleteSubKey(Program.UninstallKey, false);
        }

        private static void ScheduleSelfDelete(string directory, string self)
        {
            string marker = InstallFiles.FilePath(directory, InstallFiles.Marker);
            string hash;
            using (SHA256 sha = SHA256.Create())
            using (FileStream stream = File.OpenRead(marker))
                hash = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");

            const string script = @"
$mutex = New-Object System.Threading.Mutex($false, 'Local\DayflowDesktop.Maintenance')
$owned = $false
try {
    try { $owned = $mutex.WaitOne(20000) }
    catch [System.Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) { return }
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try {
            $dir = $env:DAYFLOW_UNINSTALL_DIR
            for ($part = [IO.DirectoryInfo]::new($dir); $null -ne $part; $part = $part.Parent) {
                if ($part.Exists -and ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
            }
            foreach ($file in $env:DAYFLOW_UNINSTALL_EXE, $env:DAYFLOW_UNINSTALL_MARKER) {
                if ((Test-Path -LiteralPath $file) -and
                    ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
            }
            if ((Get-FileHash -Algorithm SHA256 -LiteralPath $env:DAYFLOW_UNINSTALL_MARKER -ErrorAction Stop).Hash -ne
                $env:DAYFLOW_UNINSTALL_HASH) { return }
            [IO.File]::Delete($env:DAYFLOW_UNINSTALL_EXE)
            [IO.File]::Delete($env:DAYFLOW_UNINSTALL_MARKER)
            if ([IO.Directory]::GetFileSystemEntries($dir).Length -eq 0) { [IO.Directory]::Delete($dir, $false) }
            return
        } catch { Start-Sleep -Milliseconds 300 }
    }
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}";
            string powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            ProcessStartInfo start = new ProcessStartInfo(powershell,
                "-NoLogo -NoProfile -NonInteractive -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(script)))
            {
                WorkingDirectory = Environment.SystemDirectory,
                UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden
            };
            start.EnvironmentVariables["DAYFLOW_UNINSTALL_DIR"] = directory;
            start.EnvironmentVariables["DAYFLOW_UNINSTALL_EXE"] = self;
            start.EnvironmentVariables["DAYFLOW_UNINSTALL_MARKER"] = marker;
            start.EnvironmentVariables["DAYFLOW_UNINSTALL_HASH"] = hash;
            using (Process.Start(start)) { }
        }
    }
#endif
}

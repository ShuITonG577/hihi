using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

namespace Dayflow.Setup
{
    internal sealed class InstallManifest
    {
        public string product { get; set; }
        public int schema { get; set; }
        public string instance { get; set; }
        public string[] files { get; set; }
    }

    internal static class InstallFiles
    {
        internal const string Marker = ".dayflow-install.json";
        internal const string Uninstaller = "Uninstall.exe";
        internal static readonly StringComparer Comparer = StringComparer.OrdinalIgnoreCase;
        private static readonly HashSet<string> RootFiles = new HashSet<string>(Comparer)
        {
            "Dayflow.exe", Uninstaller, "README.txt", "Microsoft.Web.WebView2.Core.dll",
            "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll", Marker
        };
        private static readonly string[] Required =
        {
            "Dayflow.exe", Uninstaller, "app/index.html", "app/sync-server/server.py", "runtime/python/python.exe"
        };

        internal static string SafeDirectory(string value)
        {
            if (String.IsNullOrEmpty(value) || value.Length < 3 || value[1] != ':' ||
                (value[2] != '\\' && value[2] != '/'))
                throw new IOException("请选择本地磁盘中的 Dayflow 子目录。");
            string path = Path.GetFullPath(value).TrimEnd('\\');
            if (path.Length <= 2 || path.IndexOf(':', 2) >= 0)
                throw new IOException("盘符根目录不能用于安装。");
            foreach (string segment in value.Substring(3).TrimEnd('\\', '/').Split('\\', '/')) CheckSegment(segment);
            CheckNoReparsePoints(path);
            path = ExpandShortPath(path);
            foreach (Environment.SpecialFolder folder in new[]
            {
                Environment.SpecialFolder.Windows, Environment.SpecialFolder.System,
                Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86,
                Environment.SpecialFolder.CommonApplicationData
            })
            {
                string system = Environment.GetFolderPath(folder);
                if (!String.IsNullOrEmpty(system) && IsAtOrBelow(path, system))
                    throw new IOException("请选择系统目录之外的安装位置。");
            }
            string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (Comparer.Equals(path, profile) || Comparer.Equals(path, appData) ||
                IsAtOrBelow(path, Path.Combine(appData, "Dayflow")))
                throw new IOException("请选择独立的应用目录，个人数据目录不能用于安装。");
            CheckNoReparsePoints(path);
            if (File.Exists(path)) throw new IOException("安装路径已经是一个文件。");
            return path;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetLongPathName(string path, StringBuilder output, uint size);

        private static string ExpandShortPath(string path)
        {
            for (string parent = path; !String.IsNullOrEmpty(parent); parent = Path.GetDirectoryName(parent))
            {
                if (!Directory.Exists(parent) && !File.Exists(parent)) continue;
                StringBuilder output = new StringBuilder(32768);
                uint length = GetLongPathName(parent, output, (uint)output.Capacity);
                if (length == 0 || length >= output.Capacity)
                    throw new IOException("无法验证安装路径：" + parent);
                string resolved = output.ToString().TrimEnd('\\');
                return resolved + path.Substring(parent.TrimEnd('\\').Length);
            }
            throw new IOException("找不到安装位置所在的磁盘。");
        }

        private static bool IsAtOrBelow(string path, string parent)
        {
            parent = parent.TrimEnd('\\');
            return Comparer.Equals(path, parent) || path.StartsWith(parent + "\\", StringComparison.OrdinalIgnoreCase);
        }

        internal static void CheckNoReparsePoints(string path)
        {
            for (string part = path; !String.IsNullOrEmpty(part); part = Path.GetDirectoryName(part))
            {
                FileAttributes attributes;
                try { attributes = File.GetAttributes(part); }
                catch (FileNotFoundException) { continue; }
                catch (DirectoryNotFoundException) { continue; }
                if ((attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("安装路径包含链接或目录联接：" + part);
            }
        }

        private static void CheckSegment(string name)
        {
            if (String.IsNullOrEmpty(name) || name == "." || name == ".." ||
                name.EndsWith(".") || name.EndsWith(" ") || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new IOException("安装路径包含无效的文件名。");
            string stem = name.Split('.')[0].ToUpperInvariant();
            if (stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL" ||
                (stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT")) && "123456789¹²³".Contains(stem[3])))
                throw new IOException("安装路径包含 Windows 保留名称。");
        }

        internal static string FilePath(string directory, string member)
        {
            if (String.IsNullOrEmpty(member) || member.Length > 240 || member.IndexOf('\\') >= 0)
                throw new IOException("安装清单包含无效路径。");
            string[] parts = member.Split('/');
            foreach (string part in parts) CheckSegment(part);
            if ((parts.Length == 1 && !RootFiles.Contains(member)) ||
                (parts.Length > 1 && !Comparer.Equals(parts[0], "app") && !Comparer.Equals(parts[0], "runtime")))
                throw new IOException("安装清单包含应用目录之外的文件。");
            string path = Path.Combine(directory, member.Replace('/', '\\'));
            CheckNoReparsePoints(path);
            if (Directory.Exists(path)) throw new IOException("安装文件位置已被目录占用：" + path);
            return path;
        }

        internal static InstallManifest ReadManifest(string directory)
        {
            string path = FilePath(directory, Marker);
            if (!File.Exists(path)) return null;
            if (new FileInfo(path).Length > 256 * 1024) throw new IOException("Dayflow 安装清单过大。");
            InstallManifest manifest = new JavaScriptSerializer().Deserialize<InstallManifest>(File.ReadAllText(path, Encoding.UTF8));
            Guid instance;
            if (manifest == null || manifest.product != "Dayflow" || manifest.schema != 1 ||
                !Guid.TryParseExact(manifest.instance, "N", out instance) ||
                manifest.files == null || manifest.files.Length > 4096)
                throw new IOException("无法识别 Dayflow 安装清单。");
            HashSet<string> names = new HashSet<string>(Comparer);
            foreach (string member in manifest.files)
            {
                FilePath(directory, member);
                if (Comparer.Equals(member, Marker) || !names.Add(member))
                    throw new IOException("Dayflow 安装清单包含重复或保留路径。");
            }
            if (!Required.All(names.Contains)) throw new IOException("Dayflow 安装清单不完整。");
            return manifest;
        }

        internal static void RemoveEmptyParents(string directory, IEnumerable<string> members)
        {
            HashSet<string> folders = new HashSet<string>(Comparer);
            foreach (string member in members)
            {
                string parent = Path.GetDirectoryName(FilePath(directory, member));
                while (!Comparer.Equals(directory, parent))
                {
                    folders.Add(parent);
                    parent = Path.GetDirectoryName(parent);
                }
            }
            foreach (string folder in folders.OrderByDescending(path => path.Length))
            {
                CheckNoReparsePoints(folder);
                if (Directory.Exists(folder) && !Directory.EnumerateFileSystemEntries(folder).Any())
                    Directory.Delete(folder, false);
            }
        }
    }
}

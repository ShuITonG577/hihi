using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Reflection;
using System.Threading;

internal static class WindowsChecks
{
    private static readonly BindingFlags Static = BindingFlags.Static | BindingFlags.NonPublic;
    private static readonly BindingFlags Instance = BindingFlags.Instance | BindingFlags.NonPublic;

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    private static object Call(Assembly assembly, string type, string method, params object[] args)
    {
        return assembly.GetType(type, true).GetMethod(method, Static).Invoke(null, args);
    }

    private static void Reject(Action work)
    {
        try { work(); }
        catch (TargetInvocationException error)
        {
            if (error.InnerException is IOException) return;
            throw;
        }
        throw new InvalidOperationException("Expected unsafe or failed filesystem operation to be rejected");
    }

    private static void WaitFor(Func<bool> check, string message)
    {
        Stopwatch elapsed = Stopwatch.StartNew();
        do
        {
            if (check()) return;
            Thread.Sleep(100);
        } while (elapsed.ElapsedMilliseconds < 8000);
        throw new InvalidOperationException(message);
    }

    private static bool ListeningOn(IPAddress address)
    {
        return IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()
            .Any(endpoint => endpoint.Port == 8787 && endpoint.Address.Equals(address));
    }

    private static void CheckServer(Assembly desktop, bool lan)
    {
        using ((IDisposable)Call(desktop, "Dayflow.Desktop.ServerHost", "EnsureStarted",
                lan, (Action<string>)delegate { }, CancellationToken.None))
        using (WebClient request = new WebClient { Proxy = null })
        {
            string body = request.DownloadString("http://127.0.0.1:8787/api/health");
            Check(body.Contains("\"service\":\"dayflow-sync\""), "Expected the packaged Python health API");
            Check(ListeningOn(lan ? IPAddress.Any : IPAddress.Loopback), "Server socket bound to the wrong address");
            if (!lan) Check(!ListeningOn(IPAddress.Any), "Loopback mode exposed an all-interface listener");
        }
        WaitFor(() => !ListeningOn(IPAddress.Any) && !ListeningOn(IPAddress.Loopback), "Server survived disposal");
    }

    private static void CheckInstaller(string root, Assembly setup, Assembly uninstall)
    {
        string parent = Path.Combine(root, "other-user-files");
        Directory.CreateDirectory(parent);
        string sentinel = Path.Combine(parent, "OtherApp.exe");
        File.WriteAllText(sentinel, "sentinel");

        Reject(() => Call(setup, "Dayflow.Setup.InstallFiles", "SafeDirectory", Path.GetPathRoot(root)));
        Reject(() => Call(setup, "Dayflow.Setup.InstallFiles", "SafeDirectory", Environment.GetFolderPath(Environment.SpecialFolder.Windows)));
        Reject(() => Call(setup, "Dayflow.Setup.InstallFiles", "FilePath", root, "app/../OtherApp.exe"));
        string target = (string)Call(setup, "Dayflow.Setup.Installer", "SelectInstallDir", parent);
        Check(target == Path.Combine(parent, "Dayflow"), "Setup should use a subdirectory for an occupied folder");
        using (Mutex abandoned = new Mutex(false, @"Local\DayflowDesktop.SingleInstance"))
        {
            Thread owner = new Thread(() => abandoned.WaitOne());
            owner.Start();
            owner.Join();
            Check(!(bool)Call(setup, "Dayflow.Setup.Program", "IsAppRunning"), "Abandoned mutex blocked installer");
        }

        Action<string, int> progress = delegate { };
        Call(setup, "Dayflow.Setup.Installer", "Install", target, progress);
        string marker = Path.Combine(target, ".dayflow-install.json");
        string before = File.ReadAllText(marker);
        string customRoot = Path.Combine(target, "Personal.dll");
        string customApp = Path.Combine(target, "app", "notes.txt");
        string customRuntime = Path.Combine(target, "runtime", "notes.txt");
        foreach (string name in new[] { customRoot, customApp, customRuntime }) File.WriteAllText(name, "sentinel");

        using (new FileStream(Path.Combine(target, "runtime", "python", "python.exe"), FileMode.Open,
                FileAccess.Read, FileShare.None))
            Reject(() => Call(setup, "Dayflow.Setup.Installer", "Install", target, progress));
        Check(File.ReadAllText(marker) == before, "Failed upgrade should preserve its installation marker");
        Check(File.Exists(Path.Combine(target, "Dayflow.exe")), "Failed upgrade removed existing application");

        Call(setup, "Dayflow.Setup.Installer", "Install", target, progress);
        Check(File.ReadAllText(marker) != before, "Successful upgrade did not write a new marker");
        var manifest = Call(uninstall, "Dayflow.Setup.InstallFiles", "ReadManifest", target);
        Call(uninstall, "Dayflow.Setup.Uninstaller", "RemovePackageFiles", target, manifest);
        Check(!File.Exists(Path.Combine(target, "Dayflow.exe")), "Uninstaller did not remove a listed file");
        Check(File.Exists(Path.Combine(target, "Uninstall.exe")) && File.Exists(marker), "Uninstaller removed its executable or record early");

        string self = Path.Combine(target, "Uninstall.exe");
        using (new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read))
        {
            Call(uninstall, "Dayflow.Setup.Uninstaller", "ScheduleSelfDelete", target, self);
            Thread.Sleep(700);
            Check(File.Exists(self) && File.Exists(marker), "Deferred removal raced the active executable");
        }
        WaitFor(() => !File.Exists(self) && !File.Exists(marker), "Deferred self-deletion did not retry after unlocking");
        foreach (string name in new[] { sentinel, customRoot, customApp, customRuntime })
            Check(File.ReadAllText(name) == "sentinel", "Upgrade or removal changed an unlisted file");
        Check(Directory.Exists(target), "Uninstaller removed a nonempty directory");
        Console.WriteLine("PASS setup selection, staged install, busy-file rollback, manifest upgrade/uninstall and deferred self-delete");
    }

    private static void CheckDesktopBridge(Assembly desktop)
    {
        string bridgeName = "Dayflow.Desktop.DesktopBridge";
        string mainName = "Dayflow.Desktop.MainForm";
        foreach (string name in new[] { "备份.json", "备份.ICS" })
            Check((bool)Call(desktop, bridgeName, "IsExportName", name), "Valid export name rejected");
        foreach (string name in new[] { "../a.json", ".hidden.ics", "file.exe", "COM1.data.json", "x\0.json", @"sub\a.json" })
            Check(!(bool)Call(desktop, bridgeName, "IsExportName", name), "Invalid export name accepted");
        string boundary = Convert.ToBase64String(new byte[10 * 1024 * 1024]);
        string above = Convert.ToBase64String(new byte[10 * 1024 * 1024 + 1]);
        Check(((byte[])Call(desktop, bridgeName, "DecodeExport", boundary)).Length == 10 * 1024 * 1024, "10 MiB boundary rejected");
        Check(Call(desktop, bridgeName, "DecodeExport", above) == null, "Export size limit was not enforced");
        Check(Call(desktop, bridgeName, "DecodeExport", "----") == null, "Invalid base64 accepted");
        foreach (string uri in new[] { "https://example.invalid/", "http://example.invalid/", "mailto:demo@example.invalid", "tel:+15550100000" })
            Check((bool)Call(desktop, mainName, "IsExternalUri", new Uri(uri)), "Allowed protocol was rejected");
        foreach (string uri in new[] { "file:///C:/Windows", "about:blank", "data:text/plain,example", "https://user@example.invalid/" })
            Check(!(bool)Call(desktop, mainName, "IsExternalUri", new Uri(uri)), "Unapproved URI was accepted");

        Type bridge = desktop.GetType(bridgeName, true);
        object instance = Activator.CreateInstance(bridge, Instance, null, new object[] { null }, null);
        MethodInfo save = bridge.GetMethod("SaveFile");
        string payload = Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("{}"));
        string first = (string)save.Invoke(instance, new object[] { "native.json", "application/json", payload });
        string second = (string)save.Invoke(instance, new object[] { "native.json", "application/json", payload });
        Check(first != second, "Duplicate export overwrote a file");
        string exports = Path.Combine(Environment.GetEnvironmentVariable("DAYFLOW_DATA_DIR"), "exports");
        Check(Directory.GetFiles(exports, "*.json").Length == 2, "Bridge did not write two export files");
        Console.WriteLine("PASS Windows external URI, export filename/size policies and actual bridge exports");
    }

    public static int Main(string[] args)
    {
        try
        {
            string unpacked = AppDomain.CurrentDomain.BaseDirectory;
            string root = args[0], setupPath = args[1];
            Assembly desktop = Assembly.LoadFrom(Path.Combine(unpacked, "Dayflow.exe"));
            Assembly uninstall = Assembly.LoadFrom(Path.Combine(unpacked, "Uninstall.exe"));
            Assembly setup = Assembly.LoadFrom(setupPath);
            Check(setup.GetManifestResourceNames().Contains("DayflowPayload.zip"), "Setup payload missing");
            Check(!uninstall.GetManifestResourceNames().Contains("DayflowPayload.zip"), "Uninstall binary contained Setup payload");
            CheckInstaller(root, setup, uninstall);
            CheckDesktopBridge(desktop);
            CheckServer(desktop, false);
            CheckServer(desktop, true);
            CheckServer(desktop, false);
            Console.WriteLine("PASS shipped Python runtime, loopback default, explicit LAN binding and graceful shutdown");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error);
            return 1;
        }
    }
}

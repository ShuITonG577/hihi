# 时序 Dayflow · Windows 桌面版

支持 Windows 10/11 x64，使用 .NET Framework 4.8 和 Microsoft Edge WebView2 Runtime。桌面包与 [网页源码](../index.html) 使用同一套日程界面，自带 Python 标准库和 SQLite 同步服务器。

## 安装或便携运行

- 从 [GitHub Releases](https://github.com/ShuITonG577/hihi/releases) 获取对应版本的 `Dayflow-Setup-<版本>.exe` 或 `Dayflow-<版本>-win-x64.zip`。
- 安装程序按当前 Windows 用户安装，默认位置为 `%LOCALAPPDATA%\Programs\Dayflow`。可选桌面快捷方式。含其他文件的目录会尝试使用其下的 `Dayflow` 子目录，子目录同样被占用时会提示改选。
- 便携包解压后运行 `Dayflow.exe`。便携包内也提供 `Uninstall.exe` 和安装文件清单。
- 卸载通过「已安装的应用」或运行包内 `Uninstall.exe`。程序只按安装清单移除文件，并保留本机数据和未列出的文件。旧版安装目录若没有清单，建议选择新的安装目录，两个版本可使用同一份用户数据。

## 设备连接与文件

本地服务与网页地址为 `http://127.0.0.1:8787/`。启动时如果端口已被占用，释放端口后再点「重试」。在「设备」菜单勾选「允许局域网手机连接（监听 0.0.0.0）」可在本次运行开放 Wi-Fi 同步，关掉开关即可恢复本机监听。明文连接适用于可信局域网。USB 调试转发仍可使用本机监听，具体命令见 [Android 版](../mobile/README.md)。

「文件」菜单可打开数据和导出目录。默认数据库、WebView2 用户资料和日志保存在 `%LOCALAPPDATA%\Dayflow`，导出目录在用户的下载目录下。JSON 和 ICS 原生导出的单文件上限为 10 MiB。开发者工具可在启动前通过 `DAYFLOW_DEVTOOLS=1` 启用。

## 构建和校验

从仓库根目录运行。

```powershell
powershell -ExecutionPolicy Bypass -File desktop/build-desktop.ps1 -NoRootCopy
```

脚本使用 Windows 自带 C# 编译器和 .NET Framework 4.8。首次运行下载固定版本的 WebView2 NuGet 和 Python x64 embeddable，按脚本内的 SHA-256 校验后解包。`-SkipDownload` 只从已经下载的 ZIP/NuGet 缓存构建，仍会校验原始下载文件。

生成目录为 `desktop/dist`，构建脚本自动创建。安装包、便携包和 `SHA256SUMS.txt` 可一起分发。在该目录可执行 `sha256sum -c SHA256SUMS.txt`。版本来自 [version.json](../version.json)。正式发布可为两个 EXE 配置 Windows 代码签名。

仅使用 Windows 自带工具时，可在生成目录运行 `Get-FileHash -Algorithm SHA256 -Path Dayflow-Setup-*.exe, Dayflow-*-win-x64.zip`，再与清单中的同名条目核对。

[返回项目首页](../README.md) · [MIT 许可证](../LICENSE)

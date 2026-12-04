# 时序 Dayflow · Android

支持 Android 10（API 29）及以上，使用 Android System WebView，在 `https://appassets.local/www/index.html` 加载同包网页。APK 的下载入口为 [GitHub Releases](https://github.com/ShuITonG577/hihi/releases)。

日、周、议程和全年视图支持离线使用。长按约 520 毫秒打开日程操作，双指捏合缩放时间表。JSON 和 ICS 导出到「下载/Dayflow」，单文件上限为 10 MiB。系统返回优先关闭菜单或弹窗，再退出应用。

## 同步

在「同步」中填写电脑上的 [Dayflow 同步服务器](../sync-server/README.md)。同一可信 Wi-Fi 内可填写 `http://192.168.1.10:8787` 这类地址，电脑端需显式开启局域网监听。明文 HTTP 走应用的局域网同步接口，接口只接受本机与 RFC 1918 私有 IPv4；公网服务请使用 HTTPS。APK 关闭 Android 自动备份。

USB 调试时，电脑处于默认本机监听即可使用转发。

```powershell
adb reverse tcp:8787 tcp:8787
```

随后将手机端服务器地址设为 `http://127.0.0.1:8787`。

## 从源码构建与签名

准备 JDK 17+、Android SDK Platform 34 与 Build Tools 34.0.0。设置 `JAVA_HOME`、`ANDROID_HOME`，或显式传入 `-JdkPath`、`-AndroidSdk`。

```powershell
powershell -ExecutionPolicy Bypass -File mobile/build-apk.ps1
```

脚本直接调用 aapt2、javac、D8、zipalign 和 apksigner，自动验签，输出 `mobile/apk/Dayflow-<版本>.apk` 和标准 SHA-256 清单。版本和 Android 版本号读取 [version.json](../version.json)。

开发构建按需在 `mobile/.build/signing` 生成本机开发密钥。同一密钥签名的版本可以覆盖安装。正式构建传入 `-KeystorePath` 和 `-KeyAlias`，用 `DAYFLOW_KEYSTORE_PASSWORD`、`DAYFLOW_KEY_PASSWORD` 传递密码。不同签名的 APK 无法直接覆盖安装，换签名之前先导出日程或确认账号同步完成。

## 可选本机课程表

[虚构课表样例](schedule_cells.example.json) 展示了单元格格式。以下命令使用虚构内容演示。

```powershell
python mobile/gen-schedule-seed.py --input mobile/schedule_cells.example.json --week1 2026-08-31
powershell -ExecutionPolicy Bypass -File mobile/build-apk.ps1 -IncludeScheduleSeed
```

真实单元格可保存到 `mobile/schedule_cells.json`，生成的脚本保存为 `mobile/schedule-seed.js`。这两个文件由 Git 忽略。公开构建使用默认命令，只有传入 `-IncludeScheduleSeed` 才会把本机课表打进 APK。

[返回项目首页](../README.md) · [MIT 许可证](../LICENSE)

# 时序 Dayflow

> 一款为触屏和桌面共同设计的开源日程规划工具。拖动即可安排，数据留在自己手里。

**Dayflow（时序）** 是一个本地优先的单页日程应用：没有前端框架、没有前端构建步骤、默认不需要账号。你可以在浏览器、PWA、Windows 桌面窗口或 Android 应用中创建日程，用拖动调整时间和时长；需要多设备时，再连接**自己托管**的同步服务器。

源码中的 Web 前端与 Android 版本为 **1.7.0**，Windows 原生外壳版本为 **1.0.0**。项目以 [MIT](LICENSE) 许可开源。

![时序 Dayflow 桌面版](docs/preview-desktop-native.png)

<p align="center">
  <img src="docs/preview-real-copy-menu-1.7.0.png" alt="Android 长按日程复制/剪切菜单" width="300">
  &nbsp;&nbsp;
  <img src="docs/preview-year-1.6.0.png" alt="全年观察图" width="520">
</p>

## 目录

- [功能](#功能)
- [快速开始](#快速开始)
- [安装与下载](#安装与下载)
- [使用方式](#使用方式)
- [账户与同步](#账户与同步)
- [数据与隐私](#数据与隐私)
- [从源码构建](#从源码构建)
- [项目结构](#项目结构)
- [技术栈](#技术栈)
- [已知限制](#已知限制)
- [参与贡献](#参与贡献)
- [License](#license)

## 功能

### 安排时间

- **日 / 周 / 议程 / 全年**四种视图，随窗口大小自动适配；窄屏会自动切换为适合触摸的布局，Android 课程表构建默认进入议程视图。
- 点击空白时间新建日程，拖动日程改时间，拖动上 / 下边缘改时长；移动和调整时长均以 **1 分钟**为最小单位。
- 时间经过每 5 分钟刻度时有轻微磁性停顿，整十刻度反馈更明显，可继续拖动，不会“锁死”。
- 同一时段有多个日程时自动并排，避免互相遮挡。
- 支持标题、日期、开始 / 结束时间、颜色、备注和常用时长。
- **撤回上一步**：新建、编辑、删除、移动、调整时长、导入或清空后，可点顶部撤回按钮或按 `Ctrl+Z` 恢复；本次打开期间最多保留 30 步。

### 复制、剪切与农历

- **长按日程约 0.5 秒**弹出菜单，可复制或剪切；再长按目标空白时间粘贴到该日期与时刻，保留标题、颜色、备注和原时长。
- 所有日期展示位置同时显示农历，使用 1900-2100 年数据表，支持闰月；超出范围显示“农历—”而不是猜测。
- 全年视图标注二十四节气、纪念日、打卡和日程，点击日期查看当天详情。
- 纪念日支持公历 / 农历、闰月、起始年份、提前 0 / 1 / 3 / 7 天提醒，以及颜色和备注。
- 支持在全年视图中对任意日期打卡。

### 运行与数据

- **本地优先**：日程保存在浏览器 `localStorage`，刷新或重启后仍在；打开应用不需要网络。
- **离线可用**：Service Worker 缓存应用外壳，首次成功打开后断网仍可进入；需要 `localhost` 或 HTTPS。
- **PWA 与窗口化**：可安装为独立应用窗口；Chrome / Edge 116+ 支持把今日安排放入置顶的 Document Picture-in-Picture 浮窗。
- **可选的自托管同步**：邮箱 / 密码账户，手机与电脑共用日程；自动同步，版本冲突时让你选择保留哪一边。
- **数据可导出**：JSON 备份和 `.ics` 日历文件；桌面与 Android 版保存到系统下载目录。
- **明暗主题**：可手动切换或跟随系统；键盘可操作，并支持 `prefers-reduced-motion`。
- **零第三方前端依赖**：不加载 CDN、远程字体、统计脚本或广告。

## 快速开始

下面是在干净环境中从源码运行**网页版**的最短路径。无需安装 Node.js，也无需执行 `npm install`。

### 环境要求

- **Python 3.10+**（仅使用标准库和 SQLite，不需要 `pip install`）
- 较新的 **Chrome / Edge**（推荐），或其他支持现代 JavaScript 的浏览器
- Git 可选；也可以在 GitHub 仓库页选择 **Code → Download ZIP**

Windows 安装 Python 时，请勾选 **Add python.exe to PATH**。如果系统中只有 `py` 启动器，将下文的 `python` 换成 `py -3` 即可。

### 启动完整网页版（含可选账户同步）

1. 获取源码并进入项目目录。目录名以实际解压结果为准，下文以 `dayflow` 为例：

   ```bash
   cd dayflow
   ```

2. 启动同步服务器，同时托管网页版：

   ```bash
   python sync-server/server.py --host 127.0.0.1 --port 8787
   ```

   Windows 下如果 `python` 不可用：

   ```powershell
   py -3 sync-server/server.py --host 127.0.0.1 --port 8787
   ```

3. 浏览器打开：

   ```text
   http://127.0.0.1:8787/
   ```

4. 应用可直接使用。账户是可选的：不需要同步时，不注册、不登录即可。

首次打开网页版会写入示例日程，方便体验。可在 **设置 → 清空全部日程** 后从空白开始。

### 只运行静态网页（不启用账户同步）

如果只需要本地日程，不想启动同步 API，可以在项目根目录用任意静态服务器托管：

```bash
python -m http.server 8787 --bind 127.0.0.1
```

然后打开 `http://127.0.0.1:8787/`。这种方式没有登录与同步接口；不要与上一个服务器同时占用 8787 端口。

> 直接双击 `index.html` 也能查看界面，但 `file://` 下 PWA 安装、Service Worker 和账户同步不可用。需要这些能力时，请使用本地 HTTP 服务或 HTTPS 部署。

### 安装为 PWA

在 Chrome / Edge 中打开本地服务地址，使用地址栏的安装按钮，或进入 **设置 → 安装为独立应用**。安装与离线缓存要求页面运行在 `http://localhost`、`http://127.0.0.1` 或 HTTPS 下。

## 安装与下载

仓库以源码为主；生成到 `mobile/apk/`、`desktop/dist/` 和 `desktop/.build/` 的 APK、安装包与构建缓存已在 `.gitignore` 中排除。预构建产物请从 GitHub Releases 获取：

> **【待补充：GitHub Releases 地址】**
>
> 创建 Release 后，请把 Android APK、Windows 安装包和便携 ZIP 上传到该页面，并在此处替换为实际链接。

### Android

- 系统要求：**Android 10（API 29）及以上**
- 当前版本：**1.7.0（versionCode 8）**
- 安装：下载 APK 后，在文件管理器中打开并按系统提示允许“安装未知应用”；也可以在 APK 所在目录执行：

  ```bash
  adb install -r Dayflow-1.7.0.apk
  ```

- 卸载应用会删除应用私有目录中的本地日程。升级安装通常保留数据，但操作前仍建议导出 JSON 备份。
- 当前 APK 使用项目开发签名，适合侧载和测试；上架应用商店前请换用自己的正式密钥重新构建。

### Windows

- 系统要求：**Windows 10 / 11 x64**
- 当前原生外壳版本：**1.0.0**；构建时会打包当前 **1.7.0** Web 前端
- 运行依赖：Microsoft Edge WebView2 Runtime（Windows 10 / 11 通常已自带）
- 安装版和便携版均为开发构建，未做代码签名；SmartScreen 可能提示“未知发布者”。确认来源后选择“更多信息 → 仍要运行”，或自行签名后再分发。
- 桌面版内置 Python 同步服务，启动后自动在 `127.0.0.1:8787` 提供服务，不需要用户另装 Python。

### Web / PWA

无需安装。按[快速开始](#快速开始)启动本地服务，或部署到任意支持 HTTPS 的静态托管服务。账户同步需要同时部署 `sync-server`。

## 使用方式

| 操作 | 鼠标 / 键盘 | 触屏 |
| --- | --- | --- |
| 新建日程 | 点击空白时间；或拖动空白区域框选时长 | 点按空白时间 |
| 移动日程 | 按住日程拖动 | 按住日程拖动 |
| 调整时长 | 拖动日程上 / 下边缘 | 拖动日程上 / 下边缘 |
| 复制 / 剪切 | 长按日程 → 复制或剪切 → 长按空白时间粘贴 | 同左 |
| 表格缩放 | `Ctrl` + 滚轮 / 底部按钮（60%-240%） | 双指捏合 / 底部按钮 |
| 撤回 | 顶部撤回按钮 / `Ctrl+Z` | 顶部撤回按钮 / 提示条“撤销” |
| 打开或编辑 | 单击日程 | 点按日程 |
| 切换日期 | 顶部箭头 / 迷你月历 / 日期标题 | 同左 |

快捷键：

- `N` 新建日程
- `Ctrl+Z` 撤回
- `T` 回到今天
- `D` / `W` / `A` 切换日 / 周 / 议程视图
- `←` / `→` 浏览前一段或后一段
- `Esc` 关闭当前弹窗或菜单

### 长按复制 / 剪切

1. 长按某个日程约 0.5 秒，弹出“复制日程 / 剪切日程”。
2. 选择复制后，原日程保留；长按目标空白时间，选择“粘贴到这里”，按目标位置创建副本。
3. 选择剪切后，原日程显示虚线并变淡；长按目标空白时间，选择“剪切到这里”，原日程移动到新位置，总数不变。
4. 粘贴后可以用顶部撤回按钮或提示条“撤销”恢复。复制出的副本可连续粘贴；剪切粘贴一次后剪贴板清空。

## 账户与同步

同步服务器是一个 Python 标准库 + SQLite 的单文件服务，不需要第三方包。每个账户保存一份完整的日程快照，用递增的 `revision` 判断版本。

### 在电脑上启动

```bash
cd dayflow
python sync-server/server.py --host 0.0.0.0 --port 8787
```

启动日志会打印本机地址、局域网地址和数据库路径。浏览器打开 `http://127.0.0.1:8787/`，在 **同步** 面板注册账户。

### 手机连接

**同一 Wi-Fi：**

1. 手机与电脑连接到同一局域网。
2. 手机端打开 **同步**，服务器地址填 `http://电脑局域网IP:8787`。
3. 注册或登录同一个账户。
4. 如果 Windows 防火墙询问，请允许专用网络访问，或手动放行 TCP 8787。

**USB 调试（无需同一 Wi-Fi）：**

```bash
adb reverse tcp:8787 tcp:8787
```

手机端服务器地址填 `http://127.0.0.1:8787`。

### 同步行为与边界

- 修改日程后标记为待上传，应用打开、回到前台或定时检查时同步。
- 如果云端版本已变化而本机没有新改动，自动拉取；两端都改过且版本不一致时，弹出冲突选择，不会静默覆盖。
- 同步范围目前只有**日程**；纪念日和打卡只保存在本机，不参与账户同步。
- 默认使用 HTTP，适合可信局域网。公网部署必须在前面加 HTTPS 反向代理。
- 服务器没有内置邮件验证、密码找回、第三方登录或 TLS；公开服务前请自行补齐。

更完整的接口、数据库和部署说明见 [sync-server/README.md](sync-server/README.md)。

## 数据与隐私

### 数据保存在哪里

| 环境 | 位置 |
| --- | --- |
| 浏览器 / PWA | 当前站点的 `localStorage` |
| Android | 应用私有目录中的 WebView 本地存储 |
| Windows 桌面版 | `%LOCALAPPDATA%\Dayflow\WebView2` |
| 手工启动的同步服务器 | `sync-server/data/dayflow-sync.db` |
| Windows 桌面版内置同步服务 | `%LOCALAPPDATA%\Dayflow\data\dayflow-sync.db` |

常用存储键：

- `dayflow.events.v1`：日程
- `dayflow.anniversaries.v1`：纪念日
- `dayflow.checkins.v1`：打卡
- `dayflow.settings.v1`：设置
- `dayflow.sync.v1`：同步服务器、账户令牌和版本信息

### 隐私说明

- 不登录同步时，应用不发起业务网络请求；前端不包含统计 SDK、广告、远程字体或第三方 CDN。
- 登录同步后，日程只发送到你填写的服务器。密码在服务端以 PBKDF2-HMAC-SHA256 加盐哈希保存，会话令牌只保存哈希。
- 导出文件可以被其他应用读取，请自行注意存放位置。
- 清除浏览器站点数据、清除应用数据或卸载 Android 应用都会删除本地日程。
- **JSON 备份当前只包含日程，不包含纪念日、打卡和设置**；导入 JSON 会替换当前全部日程。`.ics` 只导出日程。请同时保留原浏览器数据或数据库备份。

## 从源码构建

### Android APK

需要：

- Windows PowerShell
- **JDK 17**（`javac`、`jar`、`keytool`）
- **Android SDK Platform 34**（`platforms/android-34/android.jar`）
- **Android Build Tools 34.0.0**（`aapt2`、`d8`、`zipalign`、`apksigner`）

在项目根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\mobile\build-apk.ps1 `
  -JdkPath "C:\path\to\jdk-17" `
  -AndroidSdk "C:\path\to\android-sdk"
```

产物为 `mobile/apk/Dayflow-1.7.0.apk`。脚本会：

1. 同步根目录的 `index.html` 和 `assets/` 到 Android 工程；
2. 如果存在 `mobile/schedule-seed.js`，把它注入 APK；
3. 使用 SDK 自带工具直接打包、对齐并签名，不依赖 Gradle。

使用自定义签名时，把签名参数追加到同一条命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\mobile\build-apk.ps1 `
  -JdkPath "C:\path\to\jdk-17" `
  -AndroidSdk "C:\path\to\android-sdk" `
  -KeystorePath "C:\path\to\release.jks" `
  -KeystorePass "你的密钥库密码" `
  -KeyAlias "你的别名" `
  -KeyPass "你的密钥密码"
```

> 仓库中的 `mobile/signing/dayflow-dev.jks` 只是开发签名，默认口令写在构建脚本里，**不要用于应用商店或正式分发**。公开仓库前建议不要把生产密钥提交到版本库。

### Windows 桌面版

需要：

- Windows 10 / 11 x64
- PowerShell 5.1+
- .NET Framework 4.8（使用系统自带的 `csc.exe`）
- 首次构建可联网，以下载 WebView2 SDK `1.0.3351.48` 和 Python `3.12.10` embeddable

在项目根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\build-desktop.ps1
```

产物：

```text
desktop/dist/
├── Dayflow-1.0.0-win-x64.zip
├── Dayflow-Setup-1.0.0.exe
└── SHA256SUMS.txt
```

脚本默认也会把安装包和便携 ZIP 复制到项目根目录；加 `-NoRootCopy` 可关闭。首次下载的依赖缓存在 `desktop/.build/cache/`。

### Android 课程表种子

当前 Android 构建会加载 `mobile/schedule-seed.js`，其中是按 `mobile/schedule_cells.json` 生成的**电信2602**课程数据：

- 学期：2026-2027-1
- 第 1 周周一：2026-08-31
- 11 门课、25 个课程块、164 次课

这不是使用应用的必要条件。若想要一个不带内置课程表的通用版本：

- 构建前移走或删除 `mobile/schedule-seed.js`，脚本就不会注入课程数据，网页版的示例日程逻辑会生效；或
- 修改 `mobile/schedule_cells.json` 后重新生成：

  ```bash
  python mobile/gen-schedule-seed.py
  ```

节次时间与学期起始日定义在 `mobile/gen-schedule-seed.py` 的 `PERIOD_TIMES` 和 `SEMESTER_START` 中。

## 项目结构

```text
dayflow/
├── index.html                 # 单页应用入口
├── assets/
│   ├── app.css                # 设计系统、布局、触屏交互
│   ├── app.js                 # 状态、渲染、拖拽、导入导出、同步、浮窗
│   ├── lunar.js               # 农历、闰月、二十四节气
│   └── icon*.png / icon.svg   # 应用图标
├── sync-server/
│   ├── server.py              # Python 标准库同步服务器
│   ├── 启动同步服务.cmd
│   └── README.md
├── mobile/
│   ├── android/               # Manifest、MainActivity、资源
│   ├── apk/                   # 构建产物（不提交）
│   ├── gen-schedule-seed.py
│   ├── schedule-seed.js
│   ├── schedule_cells.json
│   ├── build-apk.ps1
│   └── README.md
├── desktop/
│   ├── src/                   # WinForms + WebView2 外壳
│   ├── dist/                  # 构建产物（不提交）
│   ├── build-desktop.ps1
│   └── README.md
├── docs/                      # 截图与文档图片
├── manifest.webmanifest       # PWA 清单
├── sw.js                      # 离线缓存
├── 启动时序.cmd               # Windows 快速启动
├── README.md
└── LICENSE
```

`mobile/android/assets/www/`、`desktop/.build/`、`desktop/dist/` 和 `mobile/apk/*.apk` 都是生成目录或构建产物，不进入版本库。

## 技术栈

- **前端**：原生 HTML、CSS、JavaScript；无前端框架、无打包器、无运行时依赖。
- **农历**：`assets/lunar.js`，内置 1900-2100 数据表和节气计算，按公历日期换算。
- **同步服务**：Python 3 标准库 `http.server` + SQLite，单文件部署。
- **Android**：Java + 系统 WebView 外壳，通过 Android SDK 命令行工具直接构建。
- **Windows**：WinForms + WebView2，使用系统 C# 编译器构建，内置 Python 运行时。

设计约束：不引入外部 CDN；所有用户输入进入 `innerHTML` 前必须转义；时间计算使用本地时区，避免跨时区后日期漂移。

## 已知限制

- 暂无重复日程、跨天 / 全天日程、多日历分类和 PDF 导出。
- **纪念日提醒仅在应用运行期间有效**。应用完全退出后不会发送系统通知；Android 后台提醒所需的通知权限、AlarmManager / WorkManager、精确闹钟权限和开机广播尚未实现。
- 账户同步只同步日程；纪念日和打卡不参与同步，也不会随 JSON 备份导出。
- 同步是整库快照模型，不是逐字段合并，不适合多人实时协作。
- 没有内置 TLS、邮箱验证、密码找回或第三方登录；公网使用请配置 HTTPS 反向代理并自行加固。
- Windows 安装包未做代码签名；Android 使用开发签名，尚未上架应用商店。
- 暂未提供 iOS 原生安装包；iOS 用户可尝试将网页版添加到主屏幕，但未做完整真机验证。
- 界面目前只有简体中文，尚未接入国际化。
- 触屏手势、双指缩放和长按菜单已在 Android WebView 真机验证；不同浏览器的桌面浮窗能力存在差异。

## 参与贡献

欢迎提交 Issue 和 Pull Request。提交前请：

1. 按[快速开始](#快速开始)启动网页版，确认改动可以正常加载；
2. 不引入外部 CDN 或新的前端运行时依赖；
3. 涉及用户输入渲染时进行 HTML 转义；
4. 在说明中写清测试环境、复现步骤和受影响平台。

## 路线图

以下方向尚未排期，欢迎讨论：

- [ ] 重复日程（每周 / 自定义）
- [ ] 跨天与全天日程
- [ ] 多日历 / 分类管理
- [ ] 导出 PDF 周计划
- [ ] 可选的端到端加密同步
- [ ] Android 后台纪念日通知

## License

[MIT](LICENSE) © 2026 Dayflow contributors

界面与图标由项目自身绘制；除项目依赖和构建工具外，不包含第三方素材。

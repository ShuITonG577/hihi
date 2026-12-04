# 时序 Dayflow

时序 Dayflow 是本地优先的日程规划工具。网页端只用 HTML、CSS 和 JavaScript，可直接双击打开，也能通过本地服务在浏览器中使用。账户和同步按需开启。

![桌面周视图](docs/preview-desktop.png)
![全年视图与选中日期详情](docs/preview-year.png)
![移动端单日视图](docs/preview-mobile.png)

## 开始使用

- **离线网页** — 双击 [index.html](index.html)。日程、纪念日和打卡保存在当前浏览器。浏览器对本地文件的存储策略可能不同，切换设备或运行方式前可先导出 JSON。
- **本地网页** — 在仓库根目录执行下面的命令，打开 [本机 Dayflow](http://127.0.0.1:8787/)。Python 3.10+ 即可启动。Windows 也可以运行 [启动时序.cmd](启动时序.cmd)。
- **Windows 与 Android** — 在 [GitHub Releases](https://github.com/ShuITonG577/hihi/releases) 查看已发布的安装包。源码构建参见 [Windows 桌面版](desktop/README.md) 和 [Android 版](mobile/README.md)。

```powershell
python sync-server/server.py
```

## 日程和日历

- 用顶部标签切换日、周、议程和全年。聚焦标签后可用左右方向键、Home 或 End 切换。全局快捷键为 D、W、A、Y，N 新建，T 回到今天，Ctrl+Z 撤回。
- 点空白时段或「新建」安排日程。拖动卡片移动日程，拖动上下边缘调整时长。表格支持 60%–240% 缩放。拖拽精度为 1 分钟，经过每 5 分钟和每 10 分钟的刻度时有轻微停顿和设备支持时的振动反馈。
- 长按日程 **约 520 毫秒**可复制或剪切，再长按空白时段粘贴。
- 全年视图可查看农历、二十四节气、纪念日、打卡及当日日程。纪念日支持公历或农历、起始年份、备注与提前提醒。打卡可添加简短备注。提醒在应用打开时检查。
- 设置中可导出或导入日程 JSON，也可导出 iCalendar。ICS 使用设备当前时区解释日程，并输出带 `Z` 的 UTC 时间。浏览器支持时可开启今日浮窗或独立窗口。

## 同步与数据

同步服务器默认监听 `127.0.0.1:8787`。Windows 桌面版可从「设备」显式开放局域网连接。公开访问应使用 HTTPS；独立服务部署见 [同步服务器](sync-server/README.md)。

账户同步与 JSON 导出覆盖日程。纪念日、打卡及设置保存在当前客户端。日程同步按整份快照管理版本，同步冲突可从首页的「处理同步冲突」重新打开。

网页端无第三方运行时依赖、CDN 或前端构建。Android 用 Android SDK 工具直接构建，Windows 使用 .NET Framework 4.8、WinForms 和 WebView2。

## 开发验收

在仓库根目录使用 Node.js 24 和 Python 3.10+ 运行以下检查，无需安装测试依赖。

```powershell
node --test tests/js/*.test.cjs
python -m unittest discover -s tests/python -v
python tools/verify.py
```

GitHub Actions 在分支推送及 PR 时运行同一组检查。`tools/verify.py` 核对文档相对链接、网页资源路径、版本与源码清单。调整版本时，先修改 `version.json`，再运行 `python tools/verify.py --write-version` 更新浏览器使用的版本脚本。

[版本来源](version.json) · [MIT 许可证](LICENSE)

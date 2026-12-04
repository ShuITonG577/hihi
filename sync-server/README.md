# 时序 Dayflow · 同步服务器

本服务使用 Python 3.10+ 标准库和 SQLite，托管 [网页端](../index.html)，并为每个账户保存一份日程快照。将 Git 源码保存在自有电脑即可运行。

## 监听地址

```powershell
python sync-server/server.py
```

默认地址是 `http://127.0.0.1:8787/`。默认数据库为 `sync-server/data/dayflow-sync.db`。可用 `--db` 指定路径，也可用 `--port` 改端口。本机浏览器默认从当前页面 origin 同步。

只有手机确实需要通过可信局域网连接时才开放网络接口。

```powershell
python sync-server/server.py --host 0.0.0.0 --port 8787
```

公网可把服务留在回环地址，由同机反向代理提供 HTTPS。传入 `--trust-proxy` 后，服务只接受来自回环地址的代理头。反向代理应覆盖 `X-Forwarded-For` 和 `X-Forwarded-Proto`，并保留外部 `Host`。这些字段分别用于计算登录限流和 HTTPS 同源判断。

默认允许服务同源和 `https://appassets.local` 的浏览器请求。使用独立网页部署时可指定额外的 origin，多个 origin 用逗号分隔并包含协议及必要的端口。例如 `--cors-origins https://calendar.example.org`。直接打开本地 HTML 可离线使用，需要同步时从 HTTP 或 HTTPS 地址加载网页。

## API 行为

- 注册与登录按来源 IP 限流，登录同时按邮箱限流。密码使用 PBKDF2-HMAC-SHA256，数据库只保存会话令牌的哈希。
- 拉取和推送都通过 `Authorization: Bearer <token>` 提供会话令牌。`GET /api/sync` 返回 `revision` 和 `data.events`。`PUT /api/sync` 提交 `baseRevision` 和 `data.events`。版本不匹配时返回 409 和服务器当前快照，客户端可选择保留哪一份。
- 请求正文最大 2 MiB，每次最多 5,000 条日程，超限返回 413。无效字段、日期和有不同内容的重复 ID 会被拒绝，完全相同的重复条目合并。发送 JSON 正文时须提供 `Content-Length`，缺失或使用分块传输时返回 411。
- SQLite 使用 WAL。用 Ctrl+C 关闭独立服务，等待退出后即可复制数据库做离线备份。

[返回项目首页](../README.md) · [Android 连接说明](../mobile/README.md) · [MIT 许可证](../LICENSE)

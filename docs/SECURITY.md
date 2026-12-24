# 安全说明

> 一句话：**mobile-viewer 是给“可信私人网络 + 单人使用”设计的工具，不是面向公网的安全图库服务。** 它没有登录、没有授权分级、也没有自带 HTTPS。

这份文档说明它的保护边界、已知风险和更安全的部署方式。安全状况以当前源码为准；没有经过第三方安全审计。

## 1. 它能保护什么、不能保护什么

| 项目 | 现状 |
| --- | --- |
| 访问控制 | **无认证**。能连到 `http://<主机>:8787` 的任何客户端都拥有同等权限（浏览、下载、上传导入、把文件移入回收站） |
| 传输加密 | **无**。HTTP 明文；Android 壳 `usesCleartextTraffic="true"` 是有意为之，方便局域网使用 |
| 默认监听 | `HOST=0.0.0.0`，即所有网卡可达（局域网 / Tailscale 私网内可访问） |
| 数据位置 | 全部在本机；服务端不发起任何外部网络请求，前端不加载任何 CDN 资源，没有遥测 |
| 凭据 | 服务端不保存任何账号、密码、Token；`server.js` 没有读环境变量以外的秘密 |
| 文件范围 | 媒体操作通过 `resolveSafe()` 限定在 `MOBILE_ROOT` 内；静态资源限定在 `public/` 内 |
| 删除 | 不是永久删除：rename 到 `<data>/trash/` 并写 `trash-index.jsonl` |
| Android 壳 | 只保存服务器 URL 到应用私有 `SharedPreferences`；`allowBackup="false"` |

## 2. 输入与路径校验

- **`resolveSafe(rel)`**（`server.js`）：把客户端给的相对路径统一斜杠、`path.resolve(ROOT, ...)` 后，要求结果等于 `ROOT` 或以 `ROOT + path.sep` 开头，否则抛 403。所有 `/api/file`、`/api/download`、`/api/thumb`、`/api/item`、`/api/delete-batch`、`/api/list`、`/api/filemeta` 都走这个函数。
- **静态文件**（`serveStatic`）：同理要求落在 `PUBLIC_DIR` 边界内（等于或带分隔符前缀），不满足返回 403。
- **上传文件名**：`basename` 后过滤 `\ / : * ? " < > |` 与 CR/LF，截断到 180 字符；目标目录固定在 `picture/手机导入` 或 `video/手机导入`；重名自动递增 `_1`、`_2`，不会覆盖已有文件。
- **批量删除**：请求体上限 4MB，最多 2000 条路径，逐项 try/catch 并回报结果。

自动化测试覆盖了 `./`、`/..`、`../` 混合写法等的 403 拒绝（见 `tests/server.test.mjs`），但这只是基础回归，不等于穷尽所有绕过方式。

### ⚠️ 符号链接 / 目录联接

路径校验是**字面路径**层面，`fs.stat` 会跟随符号链接。**不要在 `MOBILE_ROOT` 里放置指向图库外部的符号链接 (Linux/macOS symlink) 或目录联接 (Windows junction)** —— 否则 `/api/file` 可能顺着链接读到 `MOBILE_ROOT` 之外的文件。请只放普通文件/目录，或者确保链接目标也是可以公开的媒体。

## 3. 已知风险清单

1. **未授权访问（设计使然）**：同一 Wi-Fi 下的任何设备、Tailscale 网络内被授权的任意设备都能看你的全部图库。不要在咖啡店公共 Wi-Fi 上直接开服务；确保家庭 Wi-Fi 可信，Tailscale 使用最小范围的 ACL。
2. **没有 CSRF / Origin 校验**：服务端不检查 `Origin`/`Referer`，没有 CSRF token。`POST /api/import` 与 `POST /api/delete-batch` 对 `text/plain` 之类的简单跨站请求也会处理（不依赖 CORS 预检）。这意味着如果你在同一浏览器访问了恶意网页，而该网页能寻址到你的服务地址（`192.168.x.x` / `100.x` 或通过 DNS rebinding），它理论上可以诱导浏览器向图库发请求。**不要把服务暴露给不受信任网络；高要求场景在反向代理层加认证并限制来源。** 后续可考虑：校验 `Host`/`Origin`、要求自定义请求头/CSRF token、可选登录。
3. **磁盘填满 / 大量写入**：`POST /api/import` 无认证、无配额、无大小限制，body 直接流式写盘。只在可信网络开放；一旦被不可信客户端访问，磁盘可能被写满。可用 OS/磁盘配额或反向代理 `client_max_body_size` 缓解（注意 Android 导入大视频需要足够大的上限）。
4. **明文传输**：局域网/Tailscale 内 HTTP 明文可被同网段嗅探（Wi-Fi 抓包、受侵终端）。隐私敏感时请使用 VPN 加密（Tailscale/WireGuard 已提供网络层加密），或在前面加 HTTPS 反向代理。**不要将 8787 直接映射到公网或启路由器端口转发。**
5. **未做的防护**：无限速/防暴力（因为没有密码）、无审计日志（可选 `DEBUG` 仅打印方法、路径、耗时到 stdout）、无安全响应头（CSP/X-Frame-Options 等未显式设置）、无病毒扫描（下载/预览的文件就是原文件）、无加密存储。请自行用操作系统账号权限和磁盘加密保护电脑。
6. **内容渲染**：文本/代码预览使用 `pre.textContent`（不会把文本当 HTML 执行）；文件名输出经过 `escapeHtml` 或 `textContent`。PDF 通过 iframe 交给浏览器内置查看器，其它类型提示下载。不要直接把来源不明的 `.html` 放在媒体目录里当页面打开。
7. **Android 壳**：
   - 使用 HTTP 明文（`usesCleartextTraffic`）；
   - `WebView.setWebContentsDebuggingEnabled(true)` 保留（调试友好；需要可在 `MainActivity.java` 改为 `false` 重编）；
   - `allowBackup="false"`；读取媒体权限用于相册导入；上传完成后删除手机端文件会弹系统确认框（Android 11+ `MediaStore.createDeleteRequest`）；
   - 服务器地址存 `SharedPreferences`，不是秘密；丢失手机且未锁屏者可以打开这个 App 浏览你当时的服务（等价于手机上的任何已登录 App，请用系统锁屏保护）。
8. **回收站与备份**：删除只是移动，`data/trash` 中的内容仍是明文、仍占空间；不会自动过期。备份/快照请同时考虑 `MOBILE_ROOT` 与 `data/` 的你想保留的内容。

## 4. 更安全的部署建议（按推荐顺序）

- **只在 Tailscale 私有网络用**：电脑和手机登录同一 tailnet；利用 Tailscale ACL 限制只有你的设备可以访问 8787。Android 壳也直接填 `100.x.y.z` 地址。这是项目原本的使用方式。
- **家庭局域网 + 防火墙**：把 8787 限制为仅自己的手机 MAC/IP 可访问（Windows 防火墙入站规则可限定远程地址）；不要在公共 Wi-Fi 使用。
- **需要公网访问**：不要开放 8787 本身。用 Caddy/Nginx 放在前面：
  - 强制 HTTPS（可信证书）；
  - 加认证（Basic Auth、Authelia/Authentik、OIDC 等任选）；
  - 限制请求体大小、限速、隐藏 Server 头；
  - 只允许受信 IP / 经由私有网络（Tailscale Serve/Funnel + 认证）。
  然后把 Android 壳地址改为 HTTPS 域名（`-ServerUrl` 重新构建或错误页填入）。
- **只本机**：`$env:HOST='127.0.0.1'; node server.js`，仅配合 SSH 端口转发或反向代理使用。
- **低调处理账号**：不要把安装了服务的设备借给不可信的人；不要再把媒体根用符号链接指向主目录/系统盘根目录。
- **版本更新**：保持 Node.js 与 Android 系统安全更新；不使用来源不明的前端改动；修改 `server.js` 后跑测试。

## 5. 事件响应清单

如果你怀疑服务曾被暴露或滥用：

1. 立即停止 `node` 服务进程，撤销端口转发/路由器映射；恢复为仅私有网络可达。
2. 检查 `<项目>/data/trash-index.jsonl` 是否有多余的删除记录（可手工移回恢复）；检查 `MOBILE_ROOT` 下是否有陌生的「手机导入」文件、异常文件名。
3. 检查电脑是否被安装了其他东西（本服务本身没有命令执行接口，没有依赖，也不写可执行文件）；如有异常，按系统安全事件处理。
4. 本服务没有内置账号/口令泄漏风险；你需要在被暴露的范围内评估的是**图库内容本身**的隐私，以及同一台电脑上的其它敏感文件（尤其确认没有符号链接越界）。
5. 修复暴露路径后（更强网络隔离、认证代理）再重新启动。

## 6. 安全测试与报告

- 已有回归测试覆盖：越界路径拒绝、缺参、未知 API、批量删除大小/JSON 错误处理、上传文件名净化、`/api/stats` 不泄漏额外信息（只返回配置的媒体根、端口与 uptime）。
- 自动化测试**不是**渗透测试；前端 XSS、CSRF、DNS rebinding、符号链接、竞态条件等并未被全面审计。
- 发现漏洞请通过 GitHub 仓库的 Issue 私下联系维护者（不要在公开 Issue 附上真实照片、家庭 IP 或磁盘路径）；修复前请勿公开利用细节。

---

*返回 [README](../README.md)。*

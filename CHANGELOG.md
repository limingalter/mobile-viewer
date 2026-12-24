# Changelog

本项目的重要变更记录。版本号遵循语义化版本。

## 1.0.0 — 2026-12-24

首个公开版本。基于作者在局域网 / Tailscale 私有网络中自用、经历多轮真机修 bug 的实现整理。

### 功能（自用阶段完成）

- **零依赖 Node 服务端**：`server.js` 提供图片/视频/文档浏览、缩略图回退、Range 视频流、附件下载、月份索引、上传导入、回收站式删除。
- **单页 Web 前端**：图片网格按天分组、视频页、文件目录页；图片/视频多选批量下载/删除；PDF/文本预览；暗色主题；PWA manifest。
- **Android WebView 壳**：全屏沉浸、系统返回、错误页内联修改服务器 URL、`DownloadManager` 下载、`MediaStore` 相册分页查询与批量导入（保留 `DATE_TAKEN`，上传后系统确认删除手机端文件）、MediaStore 缩略图拦截、文件选择器。
- **守护**：`supervisor.js` 崩溃重启；`watchdog.ps1` 端口轮询；`start-hidden.vbs` 无窗口启动。
- **Python 辅助**：`fix_times.py` 从文件名/EXIF 还原 mtime 与 `undated.json`；`make_thumbs.py` 预生成 480px 缩略图；图标生成脚本。

### 公开发布整理

- **去除所有个人内容与路径**：
  - 默认媒体根从写死的盘符路径改为 `~/mobile`，支持 `MOBILE_ROOT` / `MOBILE_DATA_DIR` 环境变量；
  - `fix_times.py` / `make_thumbs.py` / `make_icon.py` / `android/make_icons.py` 全部改为从环境变量或脚本相对路径推导；
  - 启动脚本、watchdog、构建脚本移除个人目录、node.exe 绝对路径及与本项目无关的其它服务守护项。
- **Android 壳去敏与重建**：
  - `DEFAULT_URL` 从个人 Tailscale 地址改为占位 `http://127.0.0.1:8787/`（首次启动进入可改地址的错误页）；错误页文案改为通用说法；`versionName` 1.0.0；
  - `android/build.ps1` 重写：SDK/JDK 由参数或 `ANDROID_HOME`/`JAVA_HOME` 解析；不再硬编码任何个人路径；移除原硬编码 release keystore 路径与密码；首次构建自动生成本地随机密钥（保存在被 gitignore 的 `android/build/`）；支持 `-ServerUrl` 编译期写入默认地址；
  - 重新编译并签名 APK（40.8 KB，`com.fishpool.mobilegallery` v1.0.0，minSdk 26 / targetSdk 35），通过 `apksigner verify`。
- **新增安装与启动体验**：新增 `install.ps1`（检查 Node、创建 `picture/video/document`、持久化 `MOBILE_ROOT`、可选 `-AutoStart`）；重写 `start.bat` / `start-hidden.vbs` / `watchdog.ps1` / `watchdog.vbs` 使其无个人路径且可移植。
- **小修复 / 加固**：
  - `/api/stats` 的 `port` 改为实际监听端口（此前在 `PORT=0` 时返回 0）；启动日志打印实际绑定端口；
  - 静态文件目录边界检查改为 `abs === PUBLIC_DIR || abs.startsWith(PUBLIC_DIR + path.sep)`，避免同前缀目录误匹配；
  - 启动日志与代码注释去除个人机器表述。
- **测试**：新增 13 项端到端 HTTP 回归测试 `tests/server.test.mjs`（`node --test`，临时目录随机端口，无真实照片）。
- **文档**：全新 `README.md`（快速开始 / 配置 / API / Android 构建 / 签名 / 安全警告 / 限制）、`docs/SECURITY.md`、`CHANGELOG.md`、MIT `LICENSE`、`.gitignore`、`package.json`、`requirements.txt`。
- **仓库清理**：不包含 `data/` 下的真实照片、视频、缩略图、回收站或日志；不包含旧 APK 的 `.idsig`、构建中间产物与签名密钥；不包含任何截图/演示图库（因真实截图含隐私内容）。

### 已知遗留

- 仅 Windows 脚本做了开箱封装；Node 服务跨平台可手动运行。
- 无认证/无 TLS 的单人可信网络模型；正式公网部署需自加认证代理。
- Python 辅助脚本与 Android 壳 UI 未做自动化测试；APK 重编后未上真机安装验证（原版在作者手机上运行良好，本次只改默认 URL/文案/版本号并重签名）。

# 手机图库 · mobile-viewer

> 把电脑上的照片、视频和文档，变成手机上随手可逛的私有图库。
>
> A self-hosted, zero-dependency gallery for your phone — Node.js HTTP server + a single-page web app + a tiny Android WebView shell.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Node](https://img.shields.io/badge/Node-%E2%89%A520-339933?logo=node.js&logoColor=white)
![Android](https://img.shields.io/badge/Android-8.0%2B%20(minSdk%2026)-3DDC84?logo=android&logoColor=white)

> 起因很私人：手机空间总是不够，照片散落在电脑里，云相册要么收费要么不放心。于是写了一套**跑在自己电脑上的图库**：不依赖任何 npm 包或前端构建工具，用手机浏览器或一个 40KB 的 Android 壳就能逛电脑上的整个媒体库，还能把手机相册里的照片批量导入电脑并保留拍摄时间。

---

## 目录

- [功能特性](#功能特性)
- [系统架构](#系统架构)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [配置](#配置)
- [API 一览](#api-一览)
- [数据目录与回收站](#数据目录与回收站)
- [Android 壳与重新构建](#android-壳与重新构建)
- [安全模型（务必先读）](#安全模型务必先读)
- [辅助脚本（Python，可选）](#辅助脚本python可选)
- [开发与测试](#开发与测试)
- [已知限制](#已知限制)
- [License](#license)

---

## 功能特性

| 能力 | 说明 |
| --- | --- |
| 🖼 **相册式图片网格** | 图片按时间倒序铺成连续网格、按天分组；点击全屏查看，左右滑动切换，支持浏览器/壳内长按菜单 |
| 🎬 **视频浏览** | 按时间倒序排列；`/api/file` 支持 HTTP Range，可拖动进度条播放 |
| 📁 **文件页** | 保持电脑上的目录结构逐层浏览；图片/视频/PDF/文本/代码可预览，其它类型提示下载 |
| 🔎 **月份快速跳转** | 顶部日历按钮按 `年-月` 索引快速定位；索引由服务端实时遍历生成，不是写死的 |
| 📅 **时间排序与无时间兜底** | 媒体按 `mtime` 倒序；无法还原时间的文件可写入 `undated.json`，自动排到列表最后（`fix_times.py` 负责生成） |
| ⬇️ **下载到手机** | 浏览器下载；Android 壳走系统 `DownloadManager` 保存到“下载”目录 |
| 🗑 **回收站式删除** | 删除只是把文件移动到项目的 `data/trash/` 并记入 `trash-index.jsonl`；可手动恢复，不是永久删除 |
| ✅ **长按多选** | 图片/视频长按进入多选模式：批量下载、批量删除（`/api/delete-batch`，一次最多 2000 条）；文件页支持单文件下载/删除 |
| 📲 **从手机相册批量导入** | 仅在 Android 壳中可用：直接读系统 MediaStore 缩略图、多选上传，上传时带上 `DATE_TAKEN` 作为电脑端 `mtime`；上传后可通过系统确认框删除手机端文件 |
| 🚀 **零依赖服务端** | `server.js` 只使用 Node 内置模块；没有 npm 依赖、没有前端打包步骤、没有数据库 |
| ⚡ **缩略图缓存** | `/api/thumb` 有缓存返回缓存，没有则回退原图；`make_thumbs.py` 可离线批量预生成 480px JPEG 缓存 |
| 🛡 **路径穿越防护** | 所有文件接口都经 `resolveSafe()` 限制在 `MOBILE_ROOT` 内；越界请求返回 403 |
| 🔁 **自愈与守护** | `supervisor.js` 在服务崩溃时延迟重启；`watchdog.ps1` 可选地轮询端口，进程整体消失时重新拉起 |
| 📱 **PWA / 主屏幕** | 自带 `manifest.webmanifest` 与 192/512 图标，手机浏览器“添加到主屏幕”后可独立窗口打开 |

> **关于“手机端 App”**：它不是一个重型原生应用，而是一个约 40KB 的 Android WebView 壳（`com.fishpool.mobilegallery`），打开电脑上的这份网页。因此功能核心是 Web 端 + Node 服务；壳额外提供全屏沉浸、下载管理器、返回键、可修改的服务器地址，以及原生相册导入桥（`AndroidBridge`）。

## 系统架构

```text
┌────────────────────────────── 手机 ───────────────────────────────┐
│  Android WebView 壳 (android/)         或   手机浏览器 / PWA        │
│  ├─ 图片 / 视频 / 文件 三个 Tab                                    │
│  ├─ JS Bridge: setServerUrl / queryMedia / importByMediaIds        │
│  └─ https://mgthumb.local/* 被壳拦截 → MediaStore.loadThumbnail     │
└────────────────────────────────┬──────────────────────────────────┘
                                 │ HTTP :8787  (同一局域网，或 Tailscale 私有网络)
                                 ▼
┌────────────────────────── 电脑 · Node.js ≥ 20 ─────────────────────┐
│ server.js                                                          │
│  ├─ 静态资源   public/index.html · manifest · icon-192/512          │
│  ├─ 读取 API   /api/list /api/media /api/months /api/file /api/thumb│
│  ├─ 写入 API   POST /api/import · DELETE /api/item · /api/delete-batch│
│  └─ 运行时状态 data/undated.json   (mtime 倒序 & 无时间置后)         │
│                       │                            │               │
│                       ▼                            ▼               │
│      MOBILE_ROOT/  (你的原始媒体)            <repo>/data/           │
│      ├─ picture/   ← 手机导入落 here          ├─ thumbs/ 缩略图缓存  │
│      ├─ video/                                ├─ trash/  回收站      │
│      └─ document/                             └─ trash-index.jsonl  │
└────────────────────────────────────────────────────────────────────┘
```

设计取舍：

- **服务端零第三方依赖**：只需要 Node 内置的 `http` / `fs` / `path` / `crypto` / `os`。部署就是拷贝目录，没有 `npm install`。
- **原始媒体不改名、不重编码**：媒体目录保持你原本的组织方式；只有“删除”会移动文件（移到回收站）。缩略图与状态都在 `data/`。
- **Web 优先**：同一套 UI 既可以在手机浏览器用，也可以被 Android 壳加载；不用维护两套界面。
- **原生只做 Web 做不到的事**：系统相册访问（MediaStore）、缩略图、下载通知、全屏/返回键、保存服务器地址。

## 目录结构

```text
mobile-viewer/
├─ server.js                 # 零依赖 Node HTTP 服务（端口 8787）
├─ supervisor.js             # 子进程守护：server.js 退出后自动拉起
├─ start.bat                 # Windows 前台启动
├─ start-hidden.vbs          # Windows 后台静默启动（wscript，无控制台）
├─ install.ps1               # 一键初始化：检查 Node、建目录、持久化 MOBILE_ROOT、可选开机自启
├─ watchdog.ps1 / watchdog.vbs  # 可选：端口轮询自愈（独立常驻）
├─ public/
│  ├─ index.html             # 单页前端（内联 CSS/JS，无外部依赖）
│  ├─ manifest.webmanifest   # PWA 清单
│  ├─ icon-192.png / icon-512.png
├─ android/
│  ├─ AndroidManifest.xml    # package com.fishpool.mobilegallery, minSdk 26, targetSdk 35
│  ├─ src/com/fishpool/mobilegallery/MainActivity.java
│  ├─ res/mipmap-*/ic_launcher.png
│  ├─ build.ps1              # 无 Gradle 构建：aapt2 → javac → d8 → zipalign → apksigner
│  ├─ make_icons.py          # 从 public/icon-512.png 生成各密度图标
│  └─ mobile-gallery.apk     # 已构建的去敏版本（v1.0.0，约 41KB）
├─ tests/server.test.mjs     # 13 项端到端 HTTP 回归测试（node:test）
├─ fix_times.py              # 可选：从文件名/EXIF 还原媒体 mtime（默认 dry-run）
├─ make_thumbs.py            # 可选：预生成缩略图缓存（Pillow + pillow-heif）
├─ make_icon.py              # 可选：重新生成 public 下的两张图标
├─ requirements.txt          # 仅 Python 辅助脚本需要
├─ docs/SECURITY.md          # 安全模型、威胁边界与加固建议
├─ CHANGELOG.md
└─ LICENSE (MIT)
```

## 快速开始

### 环境要求

- **Node.js 20 或更新**（开发与测试使用 Node v24.15，Windows 11）。服务端不需要任何 npm 依赖。
- 手机和电脑在**同一个局域网**，或都加入同一个私有网络（例如 [Tailscale](https://tailscale.com/)）。
- 可选：Python 3.10+ 与 `Pillow`、`pillow-heif`（仅用于时间修复 / 缩略图预处理）。
- 可选：JDK 17 + Android SDK Platform 35 + Build-Tools（仅在你要自己重编 Android 壳时需要）。

### 1. 获取并初始化

```powershell
git clone https://github.com/limingalter/mobile-viewer.git
cd mobile-viewer
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

也可以直接双击或在 PowerShell 里运行 `.\install.ps1`（若执行策略允许）。安装脚本会：

1. 检查 Node.js 是否存在且 ≥ 20；
2. 创建媒体目录 `<Root>\picture`、`<Root>\video`、`<Root>\document`（`Root` 默认 `%USERPROFILE%\mobile`）；
3. 把所选媒体根写入当前用户的 `MOBILE_ROOT` 环境变量（只改当前用户，不需要管理员）；
4. 若加 `-AutoStart`，在当前用户的“启动”文件夹创建 `Mobile Gallery Service.lnk`，登录后静默启动 `start-hidden.vbs`。

```powershell
.\install.ps1 -Root "D:\Media\Gallery" -AutoStart   # 自定义媒体根 + 开机自启
```

> 非 Windows：不需要跑安装脚本，手动创建目录即可：
> `mkdir -p ~/mobile/{picture,video,document}`，然后 `MOBILE_ROOT="$HOME/mobile" node server.js`（`start*.bat/vbs`、`watchdog.ps1`、`install.ps1` 仅面向 Windows；服务端本身跨平台）。

### 2. 放入媒体

把文件放进默认的 `%USERPROFILE%\mobile`（或你 `-Root` 指定的目录）：

```text
<MOBILE_ROOT>/
├─ picture/    照片、截图、插画…
├─ video/      视频…
└─ document/   文档、文本、PDF…
```

支持嵌套子目录；以 `.` 开头的隐藏文件/目录会被服务端忽略。

> 想继续用原来的目录也可以：安装时 `-Root "原来放媒体的目录"`，或临时启动：
> `$env:MOBILE_ROOT='原来放媒体的目录'; node server.js`。不会复制、移动或重命名你的文件。

### 3. 启动服务

```powershell
.\start.bat                 # 前台：有日志窗口，关闭窗口即停止
# 或
node server.js              # 等价

wscript .\start-hidden.vbs  # 后台静默：无窗口拉起 supervisor.js
```

看到类似日志就成功了：

```text
mobile-viewer listening on http://0.0.0.0:8787
root: C:\Users\you\mobile
thumbs: ...\data\thumbs
trash: ...\data\trash
```

- **崩溃自愈**：`start.bat` / `start-hidden.vbs` 启动的是 `supervisor.js`，`server.js` 意外退出后会以 1~5 秒退避自动拉起。
- **整进程守护（可选）**：若连 `supervisor.js` 也被结束（例如误杀 node 进程），可再运行 `wscript .\watchdog.vbs`。它每 30 秒检查一次监听端口和 `supervisor.js` 进程，缺了就拉起；日志在 `data\watchdog.log`。`install.ps1 -AutoStart` 目前只创建 `start-hidden.vbs` 的快捷方式，不会自动装 watchdog。
- **停止后台服务**：任务管理器 → 结束运行 `supervisor.js` / `server.js` 的 `node.exe` 进程（或 `Get-Process node | Where-Object Path ... ` 精确处理）。

### 4. 手机访问

先查电脑地址（二选一）：

```powershell
ipconfig                     # 看“IPv4 地址”，例如 192.168.1.23
tailscale ip -4              # 装了 Tailscale，看 100.x.y.z 地址
```

**方式 A：浏览器 / 主屏幕 PWA**

打开 `http://<电脑IP>:8787/`。Chrome 菜单 →「添加到主屏幕」，之后可以像 App 一样全屏打开。不需要装 APK。

**方式 B：Android 壳（推荐，功能最全）**

仓库自带构建好的 `android/mobile-gallery.apk`：

```powershell
adb install -r .\android\mobile-gallery.apk
# 或者把 APK 发到手机，允许“安装未知应用”后点击安装
```

首次打开会尝试占位地址 `http://127.0.0.1:8787/`，立即进入 **“连不上电脑端服务”** 错误页：在输入框里填上你的地址（如 `http://100.64.0.10:8787/`），点「保存并重试」。地址保存在 App 本地 `SharedPreferences`，之后启动直接使用。要更换地址时，暂时停掉电脑端服务再开 App，就会再次出现错误页可修改；或在系统设置里清除这个应用的数据。

> 首次启动若系统提示授予相册读取权限，是为了“从手机相册导入”功能（Android 13+：`READ_MEDIA_IMAGES` / `READ_MEDIA_VIDEO`；旧版：`READ_EXTERNAL_STORAGE`）。不授权不影响浏览电脑端图库。

### 5. 让排序更准、列表更快（可选，Python）

```powershell
pip install -r requirements.txt

python make_thumbs.py          # 预生成 data/thumbs 缩略图缓存；已存在跳过
python fix_times.py            # 只统计（dry-run），不改任何文件
python fix_times.py --apply    # 根据文件名/EXIF 写回 mtime，并生成 data/undated.json
```

- `fix_times.py` 会按顺序尝试：文件名里的完整日期时间 → `IMG_/VID_/PXL_` 紧凑日期 → 14 位 `YYYYMMDD_HHMMSS` → 13 位毫秒时间戳 → 图片 EXIF `DateTimeOriginal/DateTime`。解析不出的保持原 mtime，并列入 `undated.json` 在列表末尾单独排序。
- ⚠️ `--apply` 会修改你的原始媒体文件的修改时间，请先备份或先在样本目录试；默认 dry-run 不会写文件。
- 这些脚本只处理 `MOBILE_ROOT` 下的 `picture` 与 `video`（缩略图只处理 `picture`）；文档不会动。
- 手机端导入时已带拍摄时间，一般无需再跑；新增文件首次打开未缓存缩略图时会回退加载原图。

## 配置

服务端**没有配置文件**，全部通过环境变量控制：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MOBILE_ROOT` | `~/mobile` | 媒体根目录（含 `picture/`、`video/`、`document/`） |
| `MOBILE_DATA_DIR` | `<项目>/data` | 运行时数据目录：`thumbs` / `trash` / `undated.json` / 日志 |
| `PORT` | `8787` | 监听端口（`PORT=0` 由系统分配随机端口，测试用） |
| `HOST` | `0.0.0.0` | 监听地址；只想本机访问可设 `127.0.0.1` |
| `DEBUG` | 未设置 | 任意非空值会为每个请求打印一行 `方法 路径 耗时` |

- Windows 下 `install.ps1 -Root ...` 已经把 `MOBILE_ROOT` 写到**用户级**持久环境变量，重新打开终端 / 新登录会话生效。
- 临时覆盖：`$env:MOBILE_ROOT = 'D:\Media\Gallery'; $env:PORT = '9090'; node server.js`
- bash：`MOBILE_ROOT="$HOME/mobile" PORT=8787 node server.js`
- 想撤销安装脚本的环境变量：`[Environment]::SetEnvironmentVariable('MOBILE_ROOT', $null, 'User')`，并删除“启动”文件夹里的 `Mobile Gallery Service.lnk`。

## API 一览

所有接口都在 `/api/` 下，返回 JSON（文件流除外）。`path` 一律是**相对 `MOBILE_ROOT` 的 URL 风格路径**（如 `/picture/2026/photo.jpg`），不是本机绝对路径。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/stats` | `{ root, port, uptime }`，服务运行信息 |
| GET | `/api/list?path=/` | 列目录：`{ path, parent, entries:[{path,name,dir,size,mtime,ext}] }`；隐藏 `.` 开头的项 |
| GET | `/api/media?type=image\|video&offset=0&limit=120` | 扁平媒体列表，按 `mtime` 倒序；`limit` 上限 500；图片项带 `thumb` URL |
| GET | `/api/months?type=image\|video` | 月份索引：`{ months:[{ym,offset,count}], total, undatedFrom }` |
| GET | `/api/thumb?path=/picture/x.jpg` | 缩略图（`data/thumbs/<md5(relPath)>.jpg`）；不存在时回退原图 |
| GET / HEAD | `/api/file?path=/video/x.mp4` | 原文件流；视频支持 `Range` 分段（206 / 416） |
| GET | `/api/download?path=/document/x.pdf` | 原文件流 + `Content-Disposition: attachment; filename*=UTF-8''…` |
| GET | `/api/filemeta?path=…` | `{ path, size, mtime, ext }` |
| POST | `/api/import?name=<文件名>&mtime=<毫秒>&type=image\|video` | 请求体为原始文件字节流；保存到 `picture/手机导入/` 或 `video/手机导入/`；重名自动 `_1`、`_2`；`mtime` 会写回文件 |
| DELETE | `/api/item?path=/picture/x.jpg` | 把单个文件移入回收站，返回 `{ ok, moved, origin, size }` |
| POST | `/api/delete-batch` | body `{"paths":["/picture/a.jpg", ...]}`（≤2000 条）；逐项返回 `{ok, path, moved}` 或错误 |

示例：

```powershell
curl "http://127.0.0.1:8787/api/media?type=image&offset=0&limit=5"
curl -r 0-1048575 "http://127.0.0.1:8787/api/file?path=/video/demo.mp4" -o part.bin
```

错误响应统一为 `{ "error": "..." }`；缺少 `path` → 400，越出媒体根 → 403，不存在 → 404。

## 数据目录与回收站

```text
<项目>/data/                      # 可用 MOBILE_DATA_DIR 覆盖；整个目录默认不进版本库
├─ thumbs/<md5(relPath)>.jpg      # 缩略图缓存：key 只看相对路径，不含 mtime
├─ trash/<时间戳>__<原文件名>      # 删除的文件本体
├─ trash-index.jsonl              # 每行一条：{ trash, origin, at }
├─ undated.json                   # fix_times.py 写入：无可靠时间的相对路径数组
└─ (service-*.log / watchdog.log 等运行日志；服务端自身不写这些文件，由启动重定向/脚本写入)
```

- **回收站可恢复**：`data/trash-index.jsonl` 记录了每次删除的 `origin`（原绝对路径）与 `trash`（回收站内绝对路径）。停掉服务后，把 `trash` 文件移回 `origin` 即可恢复（目录不存在先创建）。没有内置恢复 API/UI，恢复是手工操作。
- **缩略图失效**：缩略图只按相对路径做 key，所以调整文件 mtime 不会让它失效；同名文件被替换成不同内容时如果希望刷新缩略图，删掉对应 `data/thumbs/<md5>.jpg` 或整个 `data/thumbs/` 后再跑 `make_thumbs.py`。
- **清空数据**：停服务后删除 `<项目>/data/` 即可（回收站里的文件也会随之丢失，请先确认）；媒体根 `MOBILE_ROOT` 是另一处，独立管理。

## Android 壳与重新构建

### 壳做了什么

`android/src/.../MainActivity.java`（纯 Java，约 650 行）主要能力：

- 创建全屏 `WebView`、打开已保存的服务器地址（默认占位 `http://127.0.0.1:8787/`）；
- 加载失败时用内联 HTML 错误页让用户**直接改地址**并保存（`AndroidBridge.setServerUrl`）；
- 返回键映射网页后退；同一源链接留在 WebView，外部链接交给系统浏览器；
- 下载交给系统 `DownloadManager`，下载完成有通知；
- 文件选择器回调（`onShowFileChooser`）；
- **系统相册批量导入**：`AndroidBridge.queryMedia(type, offset, limit)` 查询 MediaStore（按拍摄时间倒序返回分页 JSON），`importByMediaIds(type, idsJson)` 逐个 `HttpURLConnection` POST 到 `/api/import`；上传后通过 `MediaStore.createDeleteRequest()` 弹系统确认框删除手机端文件；`pickAndImport` 另外提供 SAF 文件选择器导入旧入口；
- Android 15 edge-to-edge：计算状态栏/导航栏高度给 WebView 留白。

包信息：`com.fishpool.mobilegallery` · `versionCode=1` · `versionName=1.0.0` · `minSdkVersion=26`（Android 8.0）· `targetSdkVersion=35` · APK 约 40.8KB。

### 重新构建（无需 Gradle）

需要：**JDK 17**、**Android SDK Platform 35**（`android.jar`）、**Android SDK Build-Tools 35.x**（提供 `aapt2`、`d8`、`zipalign`、`apksigner`）。构建流水线：

```text
aapt2 compile res → aapt2 link (AndroidManifest + android.jar) → javac
→ d8 (min-api 26) → 把 classes.dex 塞进 base.apk → zipalign → apksigner sign → verify
```

```powershell
# 通过环境变量指定 SDK / JDK（也支持 -SdkDir / -JdkDir 参数）
$env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-17'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
.\android\build.ps1

# 或显式传路径
.\android\build.ps1 -SdkDir 'D:\android\sdk' -JdkDir 'D:\android\jdk'

# 可选：把默认服务器地址直接编进本次构建（不传则保留占位 127.0.0.1 错误页方案）
.\android\build.ps1 -ServerUrl 'http://100.64.0.10:8787/'
```

- 产物覆盖 `android/mobile-gallery.apk`。脚本内部会做 `apksigner verify --print-certs` 和 `aapt2 dump badging` 自检。
- 已验证环境：Temurin JDK 17.0.21.1 + Android SDK Platform 35 + Build-Tools 35.0.0，Windows PowerShell 5.1。
- `-ServerUrl` 只影响当次构建：脚本把源码复制到 `android/build/out/src/` 后改写 `DEFAULT_URL`，不改动仓库里的 Java 源文件。
- `android/make_icons.py`：换了 `public/icon-512.png` 后用它重新生成 `res/mipmap-*/ic_launcher.png`（需要 Pillow）。

### 签名说明（重要）

- 仓库**不包含**任何私钥。`build.ps1` 第一次运行时会在 `android/build/` 下生成：
  - `mobile-gallery.keystore`（PKCS12，RSA 2048，随机 24 字节密码，10,000 天有效期）
  - `keystore.properties`（别名、store/key 密码；**明文，仅本地保留**）
- 这两个文件被 `.gitignore` 忽略（`android/build/` 与 `*.keystore`），**千万不要提交或打包公开**。公开仓库里的预编译 APK 是用打包者本地那套未公开的密钥签名的；你自己重新构建会得到不同签名的包，若要覆盖安装预编译 APK，请先卸载旧版或保留同一 `android/build/` 签名材料。
- 要发布自己的长期版本：妥善保管 `android/build/` 里这两个文件；或用 `-KeystorePath <你的.jks> -StorePassword <密码> `（可选 `-KeyAlias`）使用你自己的正式 release key。证书 Subject 为 `CN=Mobile Gallery, OU=Mobile, O=Mobile Gallery, C=CN`，不含任何个人信息。

## 安全模型（务必先读）

**这是一个给私有网络用、没有登录鉴权的个人工具。** 详细威胁分析与加固建议见 [`docs/SECURITY.md`](docs/SECURITY.md)，这里列出最重要的几点：

1. **没有认证 / 没有 HTTPS**：任何能访问 `http://<电脑>:8787` 的人都能浏览、下载、导入、移动你的文件到回收站。默认监听 `0.0.0.0`，所有能路由到的设备（局域网、Tailscale 网内）都可见。
2. **只应在可信局域网或私有 overlay 网络（如 Tailscale）使用**；**不要把 8787 端口映射到公网**。需要公网访问请在前面加一层带认证的 HTTPS 反向代理（Caddy/Nginx + Basic Auth/OIDC 等），并设置防火墙来源限制。Android 壳的 `usesCleartextTraffic="true"` 是为局域网 HTTP 有意开启的。
3. **路径穿越防护**：所有文件/缩略图/删除/导入操作都通过 `resolveSafe()` 把解析后的绝对路径限制在 `MOBILE_ROOT` 内；`..` 越界返回 403。静态文件也限制在 `public/`。相关用例在 `tests/server.test.mjs` 中（`missing and out-of-root paths are rejected`）。
4. **上传接口按设计不做鉴权和大小限制**：`POST /api/import` 的 body 直接流式写盘（移动端导入用）。一旦暴露给不可信客户端，就是磁盘填满/文件覆盖风险——再次说明只能在可信网络用。导入文件名会被净化为 basename 并过滤 `\ / : * ? " < > |` 与控制字符，重名自动加 `_1` 后缀。
5. **不出网**：服务端不发起任何外部请求、不加载 CDN（前端内联全部 CSS/JS），没有遥测。所有数据留在你的电脑上。
6. **删除不是销毁**：`moveToTrash()` 是 rename 到 `data/trash`；误删可从 `trash-index.jsonl` 找回。回收站不会自动清理。
7. **调试开关**：当前 APK 里 `WebView.setWebContentsDebuggingEnabled(true)` 保留着（方便调试，可通过 `chrome://inspect` 检查 WebView）；对安全要求高的场景建议改成 `false` 后重编。
8. **预览内容按原类型返回**：文本/代码通过 `pre` 展示（做了 HTML 转义），PDF 用浏览器内置 iframe 查看；不要在该源下打开不可信的恶意 HTML（XSS 同源风险由浏览器沙箱兜底，但不是硬隔离）。

## 辅助脚本（Python，可选）

| 脚本 | 作用 | 依赖 |
| --- | --- | --- |
| `fix_times.py` | 递归扫描 `<ROOT>/picture` 与 `video`；从文件名/EXIF 推断真实拍摄时间；默认 dry-run 统计，`--apply` 写回 mtime 并更新 `data/undated.json` | Pillow（当前仅接入 Pillow 的 EXIF；HEIC 时间可由文件名推断） |
| `make_thumbs.py` | 扫描 `<ROOT>/picture`，用 Pillow 生成最长边 480px、质量 82 的 JPEG 缩略图到 `data/thumbs/<md5>.jpg`；并行 8 进程，已存在跳过；HEIC 通过 `pillow_heif.register_heif_opener()` | Pillow + pillow-heif |
| `make_icon.py` | 重画深色底、相框/山/太阳图案的 `public/icon-192.png`、`icon-512.png` | Pillow |
| `android/make_icons.py` | 从 `public/icon-512.png` 生成 Android mipmap 图标 | Pillow |

- 三个根路径：`MOBILE_ROOT` 默认 `~/mobile`，`MOBILE_DATA_DIR` 默认 `<项目>/data`，脚本位置相对自身推导。
- `fix_times.py` 的“无时间”判断：文件名/EXIF 都认不出时保留原 mtime，但仍记录到 `undated.json` 使其在服务端排序时置后。
- 缩略图命名与服务端严格一致：`md5(relPath)` 的十六进制 + `.jpg`，`relPath` 是 `/` 开头、`/` 分隔的 URL 路径，不含 mtime。

## 开发与测试

```powershell
node --test tests/server.test.mjs     # 13 项端到端 HTTP 测试，约 0.4s
# 或
npm test
```

需要 Node.js 20+（开发机为 v24.15），测试使用内置 `node:test` 与 `fetch`，无需 `npm install`。

测试在系统临时目录中启动真实的 `server.js` 子进程（随机端口 `PORT=0`）并覆盖：

- 静态页面 / manifest 返回，manifest 不含个人路径；
- `/api/stats` 返回实际端口；`/api/list` 浏览与隐藏文件过滤；
- `/api/media` 时间倒序、分页、缩略图 URL；`/api/months` 月份统计；`undated.json` 将条目排到末尾；
- `/api/thumb` 无缓存时回退原图；
- `/api/file` 全量/字节范围（中间段、后缀段、非法 416）、`/api/download` 附件头；
- 缺参 400、路径穿越 403（4 种写法）、未知 API 404；
- `/api/import` 文件名净化、写入 `手机导入`、mtime 保留、重名递增、视频路径；
- `/api/item` 删除至回收站与 `trash-index.jsonl` 记录可恢复；`/api/delete-batch` 逐项结果与错误处理；
- 全流程结束后服务仍存活。

**没有自动化的部分**：本仓库的测试不启动浏览器或 Android 模拟器，因此触摸手势、长按多选菜单、PDF 内嵌显示、WebView `DownloadManager`、MediaStore 导入的 UI 交互需要真机手测；Android 构建脚本经过实际编译/签名/校验，但**没有在 CI 里安装到实体手机**。仓库也不包含任何真实照片作为测试数据（隐私原因）。

改动 `server.js` 时建议同时跑 `node --check server.js` 与上述测试；改 Android 侧时重跑 `android\build.ps1` 看编译与 `apksigner verify` 输出。

## 已知限制

- **单人、可信网络**：无用户系统、无权限分级、无操作审计；不要多用户或暴露到公网。
- **Windows 专属脚本**：`install.ps1` / `start*.vbs` / `watchdog.ps1` / `android/build.ps1` 只适用于 Windows；Node 服务本身跨平台，Linux/macOS 可手动 `node server.js`（PWA 浏览器也可用，但没有 Android 壳的相册导入能力）。
- **单媒体根**：固定识别 `picture/`（图片）、`video/`（视频）、`document/`（文档）三个子目录；其它目录或根目录直接放的文件不会出现在图片/视频页（`/api/list` 可看到，但 media 扫描只针对这两个子目录）。
- **缩略图仅覆盖图片**；视频没有缩略图，回退原文件加载（浏览器处理）。
- **排序依赖 mtime**：从存储拷贝丢失时间时需自行 `fix_times.py`；EXIF 视频元数据不解析（仅文件名时间戳）。
- **回收站无自动过期/一键恢复 UI**；需手工移回。
- **watchdog 需手动安装**：`install.ps1 -AutoStart` 创建的是 `start-hidden.vbs` 启动项；若需要 watchdog 请自己把 `watchdog.vbs` 加入启动项/计划任务（它自身有单实例检查）。
- **Android 壳极简**：没有应用内设置页（改地址靠错误页）、没有离线缓存/预取、没有后台下载队列管理界面（交给系统 DownloadManager）；`README` 中说的“批量下载”是逐项触发系统下载。
- **前端无外部依赖也不打包**：直接编辑 `public/index.html`，刷新即可；浏览器缓存可能让你看到旧版本（HTML 为 `no-cache`，静态图标缓存 1h）。
- **未在真机上验证 v1.0.0 的去敏构建**：原作者手机上先前运行的是同一份 Java 源码 + 旧默认地址的构建；本次仅改动默认地址占位符、错误页文案与 versionName 并重编签名，编译与签名验证通过，真机安装请自行确认。

## License

[MIT](LICENSE) © 2026 mobile-viewer contributors

图标、界面与代码均为本项目原创/由本项目脚本生成；不包含任何第三方图片素材或真实用户照片。

# Postern

一个使用 **Electron + TypeScript + React** 构建的跨平台 SSH 客户端。界面依据 `design/` 中的 Postern 页面与 Classical 设计系统实现：浅灰纸面、金棕色细线、Cormorant Garamond / Lora 字体、编号式会话标签，以及 IBM Plex Mono 终端。

工作区与凭据默认只保存在本机，可导出为本机加密备份，也可以手动上传到你自己的 WebDAV 目录。无需注册账号，应用不会自动上传数据、自动同步或后台访问网络。

## 启动

需要 Node.js 22.12+ 或 24 LTS 和 npm。

```bash
npm install
npm run dev
```

`npm run dev` 启动 Electron 桌面客户端和渲染进程热更新。已安装依赖后可直接运行。

```bash
npm run dev:web     # 浏览器界面预览，默认 http://127.0.0.1:5173
npm run build       # TypeScript 检查并生成 out/
npm run preview     # 启动已构建的桌面应用
```

浏览器预览支持主机编辑、搜索、收藏、命令片段和偏好设置。SSH、身份保存、文件传输、端口转发和加密备份依赖 Electron 主进程，浏览器会明确提示这一点。浏览器仅保存非凭据的预览数据。

## 已实现

- **页面导航**：带文字的导航链接、当前页高亮、前进 / 后退与轻量过渡，支持页面地址直接访问。切换页面保留主机筛选、页面滚动、文件目录和设置草稿，已打开的终端连接持续运行。恢复备份后重置旧页面状态。
- **主机管理**：添加、编辑、删除、复制、收藏、搜索、分组筛选，主机备注与按 PowerShell / POSIX 规则安全转义、带选项终止标记的 SSH 命令复制。侧栏主机支持右键连接、编辑、复制、收藏、复制地址 / SSH 命令和删除；空白处右键可添加主机。支持 Shift+F10、菜单键、方向键和 Esc 操作。
- **跳板机与登录命令**：每台主机可指定另一台主机作为跳板机，支持多级链路与循环检测；跳板机和目标主机都会独立核对指纹。可配置登录后发送一次的启动命令，以及可选的 SSH Agent 转发。
- **终端**：真实 SSH2 交互式 PTY、xterm.js、标签切换 / 拖动排序 / 右键菜单 / 中键关闭、左右分屏并独立聚焦、终端搜索、按住 Ctrl / ⌘ 点击链接、尺寸同步、UTF-8、断线反馈与手动重连。终端支持纸面 / 墨色主题、五种等宽字体、字号、行高、光标样式和回滚缓冲区；可选择选中即复制、多行粘贴确认、右键菜单 / 直接粘贴、响铃提示。
- **会话日志**：可从终端工具栏手动记录完整的终端输出到本机文件，再次点击停止。日志为明文，开始记录前会明确提示其中可能包含敏感信息。
- **身份与认证**：生成 Ed25519、RSA（3072 / 4096 / 8192）或 ECDSA（P-256 / P-384 / P-521）密钥，导入 OpenSSH / RSA 等 SSH2 支持的私钥，支持私钥口令、保存密码、系统 SSH agent，以及仅本次使用的登录密码。支持键盘交互式认证（密码、一次性验证码等多步提示）。新主机选择身份时会采用其默认用户名，手动指定过用户名的主机不会被覆盖；身份可以复用，仍被引用的身份不能直接删除。
- **主机验证**：首次连接展示 SHA-256 指纹，用户确认后固定保存；后续指纹变化直接阻止连接。可在偏好设置中查看和移除已信任的服务器。
- **OpenSSH 导入**：读取 `~/.ssh/config` 中的主机、端口、用户名、HostName、IdentityFile 备注与 ProxyJump，并可在偏好设置中导入 `known_hosts` 指纹。无法表达的通配主机、Match、Include 和 ProxyCommand 会以警告列出，不会静默猜测。导入只读取你选择的文件，不会自动读取私钥。
- **SFTP**：登录后默认进入远程主目录（不可用时回退到根目录），浏览、进入目录、切换路径、新建文件夹、重命名、批量选择、递归删除、多文件上传与下载。文件表显示权限、大小、修改时间与符号链接标记；上传和下载显示逐个文件的进度并可取消。上传以排他模式创建文件，已有同名文件会报错；下载先写本机临时文件，完成后才替换目标。批次下载遇到同名文件会先确认。切换会话后，旧传输完成不会覆盖当前目录。
- **端口转发**：本地转发、远程转发和动态 SOCKS5 代理。通过活动 SSH 会话转发流量；本地监听仅绑定 `127.0.0.1`，断开会话自动清理监听器、远端监听和连接。
- **命令片段**：增删改、搜索、复制和插入当前终端。单行命令不附加 Enter；按实际插入内容判断多行，包括开头换行或末尾空白行，确认前不会发送任何终端输入。
- **加密备份**：导出 `.postern` 文件或手动上传到自有 WebDAV 目录，再从任一来源恢复。包含主机、分组、收藏、私钥、密码、命令、已信任指纹与偏好设置。恢复前核对口令和数据结构，再显示替换确认，并保留本机恢复副本。
- **命令面板**：`Ctrl/⌘ + Shift + P` 搜索主机、页面与操作；标题栏也有入口。
- **签名更新通道**：构建时可配置 HTTPS 更新目录与固定 Ed25519 公钥；偏好设置中手动检查更新、查看版本说明、下载更新包并校验清单签名、文件大小与 SHA-256。不会后台检查、自动安装或静默替换；未配置更新地址的构建只显示版本信息。
- **应用体验**：原生应用菜单与平台化快捷键（Windows / Linux 上避免抢占终端的 Ctrl+C、Ctrl+W、Ctrl+N 等按键）、窗口大小与位置记忆、单实例锁、本地错误日志、渲染进程错误边界、崩溃提示与界面重载。动效遵循系统“减少动态效果”。
- **跨平台打包**：Windows NSIS 安装包 / 便携版、macOS DMG / ZIP、Linux AppImage / DEB；附三平台 GitHub Actions 工作流与 GitLab CI/CD。

首次打开是空工作区，不预置主机、身份或命令。添加自己的主机后即可连接。升级时仅清理精确匹配且未修改的旧版示例命令片段；**所有旧版主机都会保留**，只移除过时的示例标记，避免把真实服务器误判为演示数据。读取浏览器缓存和恢复旧备份时应用相同规则。

## 第一次真实连接

1. 在左侧“身份管理”中生成 / 导入 SSH 私钥，或保存登录密码；也可以直接选择“连接时输入密码”。
2. 添加主机，填写地址、端口、用户名，选择身份。需要时可在“跳板与启动”中选择跳板机或填写启动命令。
3. 点击“连接主机”，通过管理员或其他可信渠道核对首次连接指纹，再确认信任。
4. 如果服务器要求键盘交互式验证（例如一次性验证码），Postern 会显示服务器给出的提示并等待输入。
5. 在标签页中使用终端；文件和端口转发页面通过顶部会话选择器关联活动连接。使用终端工具栏的分屏按钮可把另一个已打开会话并排显示。

## 本地与云端备份

本机备份：进入“加密备份” → “导出加密备份”，设置至少 12 个字符的口令，选择保存位置。将 `.postern` 文件复制到另一台设备，在 Postern 中选择“从备份恢复”，输入原口令。

WebDAV 备份：在“加密备份” → “云端备份”中配置你自己的 HTTPS WebDAV 目录、账号与应用密码。目录需已存在并允许读取、写入和 PROPFIND。只有点击“立即备份”或“云端恢复”时才会访问网络；不会自动同步。

备份使用 **scrypt（N=32768, r=8, p=1）+ AES-256-GCM**，每次生成独立随机盐和 nonce，并验证认证标签。口令不写入备份或配置。导出先写同目录临时文件，成功后才原子替换目标；云端上传前同样先完成本机加密。私钥与密码先由源设备系统密钥库解锁，再以备份口令加密；恢复后使用目标设备的系统密钥库重新保护，因此备份可以跨操作系统迁移。没有找回口令的后门。

恢复会替换工作区，并关闭当前连接。原配置文件保留为 `workspace.json.before-restore-<timestamp>`，包含原设备加密后的凭据，只适用于原设备的系统密钥库。

## 更新通道与平台签名

**签名更新**：发布端用 Ed25519 私有密钥签名 `latest.json` 的精确字节，应用只信任构建时固定的公钥。构建应用时设置：
```bash
POSTERN_UPDATE_URL=https://updates.example.com/postern/ \
POSTERN_UPDATE_PUBLIC_KEY=<32 字节 Ed25519 公钥的 base64> \
npm run dist:mac
```
发布端可使用 `npm run update:key` 生成密钥，再用 `POSTERN_UPDATE_PRIVATE_KEY=<pem> npm run update:manifest -- --version 1.0.1 --file darwin-arm64=release/Postern-1.0.1-arm64.dmg ...` 生成签名清单与 `.sig`。把清单、签名和更新包放在同一 HTTPS 目录。应用只在用户点击“检查更新”时访问该目录；下载后校验签名、声明大小和 SHA-256，并显示本地文件位置，不自动安装。私有密钥和发布地址不随源码或安装包分发。

**macOS 签名与公证**：`npm run dist:mac:notarized` 要求 `CSC_LINK` / `CSC_KEY_PASSWORD`（Developer ID Application）和 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`，构建后提交 DMG 公证、staple 并执行 `spctl` 校验。`npm run test:mac-signing` 用一次性自签证书验证 hardened runtime、权限文件和签名版回归；自签证书不会被 Gatekeeper 信任，不能作为生产分发。

**Linux 验证**：交叉构建 Linux arm64 包后运行 `npm run test:linux -- release/linux-arm64-unpacked/postern`。容器内使用 Xvfb 与 gnome-keyring Secret Service，执行完整 Electron 回归；AppImage 用 `APPIMAGE_EXTRACT_AND_RUN=1` 运行，DEB 用 `dpkg -i` 安装后运行。该验证覆盖 arm64 容器，不等同于在真实桌面发行版和 x64 机器上的安装体验。

## 本机存储与进程边界

- 工作区写入 Electron 的 `app.getPath('userData')/workspace.json`。主机地址、用户名、备注和命令片段等元数据可读；**密码、私钥及私钥口令**使用 Electron `safeStorage` 异步 API 加密存储。
- 系统密钥库不可用时，仍可使用无需保存凭据的主机信息和临时密码；保存私钥、密码、WebDAV 密码或恢复包含凭据的备份会失败，不降级为明文。
- Electron 启用 `contextIsolation`、沙箱和 CSP，关闭 `nodeIntegration`；渲染进程只通过固定的 preload API 调用功能。
- 主进程校验 IPC 的发送窗口、主框架和来源，并用 Zod 验证输入。文件选择由系统对话框完成。
- 私钥不随工作区状态返回渲染进程。导入私钥时，用户选择的文本会短暂进入导入表单；保存后仅主进程持有凭据。
- 会话日志和本地错误日志保存在 `userData` 下，权限仅当前用户可读写；会话日志为明文终端输出，可能包含敏感信息。错误日志不记录密码或私钥。
- OpenSSH 配置、`known_hosts` 和私钥导入只读取用户在系统对话框中选择的文件。
- WebDAV 仅使用 HTTPS（本机调试允许回环 HTTP），使用 Basic 认证；应用不会后台同步，也不会自动上传。建议使用服务提供的应用专用密码。
- Web 页面导航、新窗口和非必要权限请求被阻止；渲染进程崩溃或刷新时会清理 SSH 会话、传输和会话日志。
- 应用使用单实例锁，避免多个进程同时写同一工作区。

Windows 使用系统 DPAPI，macOS 使用 Keychain，Linux 需要可用的系统密钥库。系统加密的威胁边界取决于平台，并不保护已经被完全控制的当前用户会话。[Electron safeStorage 文档](https://www.electronjs.org/docs/latest/api/safe-storage)

## 验证与打包

```bash
npm run typecheck
npm test
npm run test:e2e
npm run build:linux                # 交叉构建 AppImage / DEB（按当前架构）
npm run test:linux                 # 需要先构建 Linux 包并安装 Docker
npm run test:mac-signing           # 用临时自签证书验证 hardened runtime 与 DMG 签名
npm run test:windows-signing       # 用临时自签证书验证 PE Authenticode 签名
npm run pack
npm run test:packaged -- <Postern 可执行文件路径>
npm run dist:win
# 在对应平台执行：
npm run dist:mac
npm run dist:mac:notarized         # 需要 Developer ID 与 Apple 公证凭据
npm run dist:linux
```

- 单元、组件与集成测试启动临时本机 SSH 服务器，验证真实 PTY、输入输出、指纹固定、认证失败、键盘交互式认证、跳板链、SFTP、三类端口转发、WebDAV、备份加密与数据校验；故障注入覆盖断线、写入 / 重命名失败、旧会话事件、同步异常、并发状态、跨会话刷新、迁移保留和浏览器存储恢复。
- `test:e2e` 先构建，再用 Playwright 启动真实 Electron，在独立 `artifacts/` 数据目录中依次运行：
  - `smoke.mjs`：首次启动、导航、身份、系统加密持久化、真实本机 SSH、命令片段、设置、备份与重启。
  - `motion.mjs`：弹窗、侧栏、分组、列表、菜单、通知与“减少动态效果”的动效回归。
  - `features.mjs`：跳板机、键盘交互式认证、终端分屏、SFTP 目录操作、本地 / 远程 / SOCKS5 隧道、会话日志、OpenSSH 与 `known_hosts` 导入、WebDAV 云端备份与恢复、签名更新下载、命令面板和窗口状态。
- `npm run test:features` 可单独运行进阶流程。系统文件与确认对话框在测试进程中被替换，测试不访问你的主机或个人配置。
- `npm run test:linux` 用 Debian 容器、Xvfb 和会话 Secret Service 运行 `release/linux-arm64-unpacked/postern`；Linux AppImage / DEB 也可分别用 `APPIMAGE_EXTRACT_AND_RUN=1` 或 `dpkg -i` 在容器中启动。无法访问 Docker Hub 时可设置 `POSTERN_NODE_IMAGE` 指向可用的 Node 24 镜像。
- `npm run test:mac-signing` 使用临时自签证书实际执行 `codesign --options runtime`、DMG 签名和完整打包回归；生产签名与公证使用 `npm run dist:mac:notarized`，凭据只从环境变量读取。
- `npm run test:windows-signing` 在 Debian 容器中用 osslsigncode 为 Windows 解包版和便携版执行自签 Authenticode 签名与验签；只验证 PE 签名流程，不建立 Windows 信任链，也不代替原生 Windows 运行。无法访问 Docker Hub 时可设置 `POSTERN_DEBIAN_IMAGE` 指向可用的 Debian bookworm 镜像。
- `npm run pack` 后可运行 `npm run test:packaged -- <Postern 可执行文件路径>`，对发布包依次重跑许可校验、基础流程、动效和进阶功能。
- `npm run build` 会从实际安装的版本生成第三方许可到 `.cache/postern-licenses/`，打包时复制到 `resources/licenses/`；缺少必要许可会使构建失败。React、xterm、图标和字体直接打包进渲染资源，主进程仅保留 `ssh2` 与 `zod` 运行时依赖。
- `node scripts/inspect.mjs` 可输出主要页面截图到 `artifacts/`。
- 安装包输出到 `release/`。源码包含应用图标和 MIT `LICENSE`；开发时可用 `scripts/generate-icons.ps1` 重新生成 Windows 图标。

2026-11-22 在 macOS（arm64）完成 TypeScript、23 个测试文件的 117 项单元 / 集成 / 组件测试（1 项仅 Windows 的 PowerShell 实测跳过）、依赖审计（0）、真实 Electron 基础 / 动效 / 进阶流程与 WebDAV 恢复验证；打包后的 `.app`、DMG 内应用与临时证书签名的 hardened runtime 应用均重跑回归通过，`app.asar` 为 8.26 MiB，并生成 DMG / ZIP。Linux arm64 目录包、AppImage 与 DEB 已在本机交叉构建，并在 Debian 容器（Xvfb + Secret Service）中通过全量回归和 DEB 安装冒烟；Windows x64 解包版与便携版也已交叉构建，并完成本地自签 Authenticode 签名/验签演示，但尚未在原生 Windows 上执行。当前 macOS 制品仍为 ad-hoc 签名、未公证；Windows 历史回归结果保留在 `docs/RELEASE-VERIFICATION.md`。仓库不包含生产签名证书、公证凭据或生产更新密钥。

## GitLab CI/CD

仓库根的 `.gitlab-ci.yml` 提供完整的 GitLab CI/CD：

- **合并请求**：类型检查、117+ 单元/集成/组件测试、依赖审计、Linux Docker 桌面端到端测试。
- **默认分支**：同一套验证与 Linux 桌面回归，并运行 macOS/Windows 原生单元测试与构建；macOS/Windows GUI 回归为手动任务。
- **版本 Tag（`vX.Y.Z`）**：校验 Tag 与 `package.json` 一致，构建三平台安装包；macOS/Windows 在受保护凭据存在时签名/公证；Linux/macOS/Windows 验证、Linux e2e、版本检查与三平台打包通过后创建 GitLab Release。
- **可选更新发布**：手动 `update:manifest` 任务使用 Ed25519 私钥生成签名 `latest.json`，供上传到生产更新目录。

运行器标签、受保护变量（签名证书、Apple 公证、更新密钥）、镜像覆盖和发布流程详见 [`docs/GITLAB-CI.md`](docs/GITLAB-CI.md)。未配置签名凭据时仍会生成未签名/自签演示产物，不会伪造生产信任链。

## Windows 签名

生产环境可通过受保护的秘密存储向 electron-builder 提供 `CSC_LINK`（PFX 文件路径）和 `CSC_KEY_PASSWORD`，再运行 `npm run dist:win`。不要把证书、私钥或口令提交到仓库或写入日志。

签名后运行以下命令；只有 Windows 信任链中的有效签名才能通过：

```powershell
pwsh -NoProfile -File scripts/verify-windows-signature.ps1 -Path release/Postern-1.0.0-setup-x64.exe
```

开发验证可使用隔离的短期自签证书和 `-CertificatePath <证书.pem>` 参数验证加密链；`npm run test:windows-signing` 提供基于 osslsigncode 的本地 PE 签名/验签演示。自签证书不受 Windows 信任，相关制品只能用于流程测试，不能作为正式发布包。

## 目录

```text
.gitlab-ci.yml             GitLab CI/CD 流水线
design/                    原始页面与设计系统，保持原样
electron/
  main.ts                  窗口、菜单、IPC、文件对话框及生命周期
  preload.ts               类型明确的隔离桥接 API
  ssh.ts                   SSH / PTY / 跳板链 / SFTP / 转发
  socks.ts                 本地 SOCKS5 代理
  keys.ts                  身份密钥生成
  store.ts                 串行原子保存、系统凭据加密、恢复
  crypto.ts                可移植备份加密与认证
  cloud.ts                 HTTPS WebDAV 传输
  file-transfer.ts         原子本机写入与远端传输
  download-paths.ts        下载文件名净化与目标目录约束
  transfers.ts             传输进度与取消
  session-log.ts           会话终端日志
  window-state.ts          窗口大小与位置恢复
  log.ts                   本地错误日志与轮转
  update.ts                签名更新清单、校验与下载
src/shared/                数据模型、Zod 校验、OpenSSH 导入、更新清单与 API 契约
src/renderer/
  components/              主机表单、终端、命令面板、工作区等组件
  pages/                   身份、备份、文件、隧道、命令和设置
  styles.css               设计 token 与响应式样式
build/entitlements.mac.plist  macOS hardened runtime 权限
tests/                     加密、数据模型、解析器、更新通道与真实 SSH 集成测试
scripts/                   Electron 回归、Linux 容器、macOS/Windows 签名、更新发布与截图
scripts/ci/                GitLab 分平台构建、测试与发布辅助脚本
build/                     桌面应用图标与 macOS 权限
```

## 后续边界

当前版本不包含账号体系、自动同步、S3、SSH 证书身份、静默自动安装更新或多窗口。WebDAV 为手动备份 / 恢复，不做冲突合并。更新通道已实现签名校验与手动下载，但生产更新地址、公钥与私有密钥必须由发布方提供，未随仓库或当前制品配置。macOS 的 Developer ID 签名与公证、Windows 生产签名与当前 1.0.0 原生复验，以及真实 Linux 桌面/x64 安装体验仍需对应证书与设备。

主要实现依据：[Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security/)、[SSH2 API](https://github.com/mscdex/ssh2)、[xterm.js 文档](https://xtermjs.org/docs/)、[electron-vite](https://electron-vite.org/guide/)。

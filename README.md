# Postern

一个使用 **Electron + TypeScript + React** 构建的跨平台 SSH 客户端。界面依据 `design/` 中的 Postern 页面与 Classical 设计系统实现：浅灰纸面、金棕色细线、Cormorant Garamond / Lora 字体、编号式会话标签，以及 IBM Plex Mono 终端。

根据当前产品范围，**当前提供本地加密备份**。无需注册账号，应用不会自动上传数据。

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

浏览器预览支持主机编辑、搜索、收藏、命令片段和偏好设置。SSH、身份保存、文件传输和加密备份依赖 Electron 主进程，浏览器会明确提示这一点。浏览器仅保存非凭据的预览数据。

## 已实现

- **页面导航**：带文字的导航链接、当前页高亮、前进 / 后退（Alt + ← / →）与轻量过渡，支持页面地址直接访问。切换页面保留主机筛选、页面滚动、文件目录和设置草稿，已打开的终端连接持续运行。恢复备份后重置旧页面状态。

- **交互动效**：按钮与焦点反馈、弹窗和菜单进出、侧栏与分组展开、列表增删排序、通知与连接等待状态采用统一的 100–220 ms 动画；关闭浮层时归还键盘焦点，支持系统“减少动态效果”，设置变化无需重启。`npm run test:motion` 可独立运行桌面动效回归。
- **主机管理**：添加、编辑、删除、收藏、搜索、分组筛选，主机备注与 SSH 命令复制。侧栏主机支持右键连接、编辑、收藏、复制地址 / SSH 命令和删除；空白处右键可添加主机。支持 Shift+F10、菜单键、方向键和 Esc 操作。
- **多会话终端**：真实 SSH2 交互式 PTY、xterm.js、标签切换及拖动排序、终端搜索、尺寸同步、UTF-8、断线反馈与手动重连。
- **身份管理**：生成 Ed25519 密钥，导入 OpenSSH / RSA 等 SSH2 支持的私钥，支持私钥口令、保存密码、系统 SSH agent，以及仅本次使用的登录密码。主机可以复用身份；仍被引用的身份不能直接删除。
- **主机验证**：首次连接展示 SHA-256 指纹，用户确认后固定保存；后续指纹变化直接阻止连接。
- **SFTP**：浏览目录、进入目录、切换路径、上传与下载。上传以排他模式创建文件，已有同名文件会报错，不会直接覆盖。
- **本地端口转发**：通过活动 SSH 会话访问远端服务，仅监听 `127.0.0.1`，本地端口范围为 1024–65535；断开会话自动清理监听器和连接。
- **命令片段**：增删改、搜索、复制和插入当前终端。单行命令不附加 Enter；多行命令插入前显示内容并确认。
- **本地加密备份**：导出 `.postern`，从文件恢复；包含主机、分组、收藏、私钥、密码、命令、已信任指纹与偏好设置。恢复前核对口令和数据结构，再显示替换确认，并保留本机恢复副本。
- **偏好设置**：Paper / Ink 终端主题、字号、光标、心跳间隔、关闭会话确认。
- **跨平台打包配置**：Windows NSIS、macOS DMG / ZIP、Linux AppImage / DEB；附三平台 GitHub Actions 构建工作流。

首次打开是空工作区，不预置主机、身份或命令。添加自己的主机后即可连接。升级时会清理旧版内置示例；已转换为真实主机的条目和已修改的命令会保留。读取浏览器缓存和恢复旧备份时应用相同规则。

## 第一次真实连接

1. 在左侧“身份管理”中生成 / 导入 SSH 私钥，或保存登录密码；也可以直接选择“连接时输入密码”。
2. 添加主机，填写地址、端口、用户名，选择身份。服务器需已允许相应的密码认证或已安装公钥。
3. 点击“连接主机”，通过管理员或其他可信渠道核对首次连接指纹，再确认信任。
4. 在标签页中使用终端；文件和端口转发页面通过顶部会话选择器关联活动连接。

## 本地备份与迁移

进入“加密备份” → “导出加密备份”，设置至少 12 个字符的口令，选择保存位置。将 `.postern` 文件复制到另一台设备，在 Postern 中选择“从备份恢复”，输入原口令。

备份使用 **scrypt（N=32768, r=8, p=1）+ AES-256-GCM**，每次生成独立随机盐和 nonce，并验证认证标签。口令不写入备份或配置。私钥与密码先由源设备系统密钥库解锁，再以备份口令加密；恢复后使用目标设备的系统密钥库重新保护，因此备份可以跨操作系统迁移。没有找回口令的后门。

恢复会替换工作区，并关闭当前连接。原配置文件保留为 `workspace.json.before-restore-<timestamp>`，包含原设备加密后的凭据，只适用于原设备的系统密钥库。

## 本机存储与进程边界

- 工作区写入 Electron 的 `app.getPath('userData')/workspace.json`。主机地址、用户名、备注和命令片段等元数据可读；**密码、私钥及私钥口令**使用 Electron `safeStorage` 异步 API 加密存储。
- 系统密钥库不可用时，仍可使用无需保存凭据的主机信息和临时密码；保存私钥、密码或恢复包含凭据的备份会失败，不降级为明文。
- Electron 启用 `contextIsolation`、沙箱和 CSP，关闭 `nodeIntegration`；渲染进程只通过固定的 preload API 调用功能。
- 主进程校验 IPC 的发送窗口、主框架和来源，并用 Zod 验证输入。文件选择由系统对话框完成。
- 私钥不随工作区状态返回渲染进程。导入私钥时，用户选择的文本会短暂进入导入表单；保存后仅主进程持有凭据。
- Web 页面导航、新窗口和非必要权限请求被阻止；渲染进程崩溃或刷新时会清理 SSH 会话。
- 应用使用单实例锁，避免多个进程同时写同一工作区。

Windows 使用系统 DPAPI，macOS 使用 Keychain，Linux 需要可用的系统密钥库。系统加密的威胁边界取决于平台，并不保护已经被完全控制的当前用户会话。[Electron safeStorage 文档](https://www.electronjs.org/docs/latest/api/safe-storage)

## 验证与打包

```bash
npm run typecheck
npm test
npm run test:e2e
npm run pack
npm run dist:win
# 在对应平台执行：
npm run dist:mac
npm run dist:linux
```

- 单元与集成测试启动临时本机 SSH 服务器，验证真实 PTY、输入输出、指纹固定、认证失败、SFTP、TCP 转发、备份加密与数据校验。
- `test:e2e` 先构建，再用 Playwright 启动真实 Electron，在独立 `artifacts/smoke-*` 数据目录中验证 UI、身份生成、系统加密持久化、真实本机 SSH、命令片段、设置、加密备份和应用重启。系统文件与确认对话框在该测试进程中被替换，测试不访问你的主机或个人配置。
- `node scripts/inspect.mjs` 可输出主要页面截图到 `artifacts/`。
- 安装包输出到 `release/`。源码包含应用图标；开发时可在 Windows 上用 `scripts/generate-icons.ps1` 重新生成。
- 当前机器可验证 Windows；macOS 和 Linux 的签名、系统密钥库及安装体验需要在对应系统验证。工作流不发布制品，不包含生产签名证书或自动更新。

## 目录

```text
design/                    原始页面与设计系统，保持原样
electron/
  main.ts                  窗口、IPC、文件对话框及生命周期
  preload.ts               类型明确的隔离桥接 API
  ssh.ts                   SSH / PTY / SFTP / 本地端口转发
  store.ts                 串行原子保存、系统凭据加密、恢复
  crypto.ts                可移植备份加密与认证
  cloud.ts                 预留的 WebDAV 适配器，首版 UI 不启用
src/shared/                数据模型、Zod 校验和 API 契约
src/renderer/
  components/              主机表单、终端、工作区等组件
  pages/                   身份、备份、文件、隧道、命令和设置
  styles.css               设计 token 与响应式样式
tests/                     加密、数据模型与真实 SSH 集成测试
scripts/                   Electron 完整流程与截图验证
build/                     桌面应用图标
```

## 后续边界

当前版本的云端页面仅说明后续接入，未开放账号或上传操作。`electron/cloud.ts` 保留了 HTTPS WebDAV 的传输适配器与加密备份对接点，未来接入时仍需产品配置、服务端兼容性验证和冲突策略。自动同步、S3、跳板机、远程/动态转发、SSH 证书身份、终端分屏和自动更新均未实现。

主要实现依据：[Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security/)、[SSH2 API](https://github.com/mscdex/ssh2)、[xterm.js 文档](https://xtermjs.org/docs/)、[electron-vite](https://electron-vite.org/guide/)。

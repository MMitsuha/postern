# Postern 发布验证记录

验证日期：2026-11-22  
版本：1.0.0

本记录区分三类结果：本机真实执行、Linux 容器内真实执行、其他平台交叉构建。交叉构建不等于原生安装或运行验收。

## 结论摘要

- TypeScript 严格检查通过；**23 个测试文件，117 项通过、1 项跳过、0 失败**；npm 全依赖与生产依赖审计均为 **0**。
- macOS arm64：开发构建、打包 `.app`、DMG 内 `.app` 与临时证书签名的 hardened runtime `.app` 均通过完整 Electron 回归；`app.asar` 为 **8,661,442 字节（8.26 MiB）**。
- Linux arm64：目录包、AppImage、DEB 均实际启动并通过回归；DEB 通过 `dpkg -i` 安装后执行测试；使用 Xvfb 与 gnome-keyring Secret Service。
- Windows x64：解包版与便携版已交叉构建；原生 Windows 运行、安装器和签名仍待 Windows 环境。NSIS 安装包在本机 Wine + arm64 模拟环境下无法生成。
- 更新通道已实现 Ed25519 签名清单、SHA-256/大小校验、显式下载与取消；开发构建端到端验证通过。仓库不包含生产更新地址、公钥或私有密钥。
- macOS 生产 Developer ID 签名与 Apple 公证、Windows 生产签名、干净机器安装验收仍属于外部凭据/设备条件。

## macOS（arm64，本机执行）

环境：macOS 26.4（Darwin 25.4.0），arm64，Node.js 24.14.1，npm 11.11.0。

### 通过项

- `npm run typecheck`：严格 TypeScript 检查通过。
- `npm test`：23 个测试文件，**117 项通过、1 项跳过、0 失败**。跳过项是只在 Windows 上执行的 PowerShell 子进程参数实测。
- `npm audit --audit-level=moderate`：**0** 个已知漏洞；`npm audit --omit=dev` 同样为 **0**。
- `npm run test:e2e`：构建后依次运行 `smoke.mjs`、`motion.mjs`、`features.mjs`，全部通过。
  - `features` 覆盖跳板机、键盘交互式认证（MFA）、终端分屏、终端控制键不被应用快捷键抢占、SFTP 新建 / 上传 / 重命名 / 递归删除、本地 / 远程 / SOCKS5 隧道、会话日志、OpenSSH 配置与 `known_hosts` 导入、WebDAV 云端备份与恢复、签名更新下载、命令面板、原生菜单快捷键、窗口状态恢复。
  - 测试使用隔离的 `artifacts/` 数据目录、真实回环 SSH / SFTP / TCP echo / WebDAV 服务；测试进程替换系统文件与确认对话框，不读写用户的主机或个人配置。
- 终端控制键验证：`Ctrl+W` / `Ctrl+C` 在终端聚焦时未被应用级快捷键截获。
- 平台快捷键：macOS 使用 `Cmd`；Windows / Linux 的应用级快捷键使用 `Ctrl+Shift` 组合，避免抢占 readline 的 `Ctrl+C`、`Ctrl+W`、`Ctrl+N`、`Ctrl+K` 等按键。
- `npm run pack`：成功。`resources/licenses/` 包含 9 个生产依赖的汇总许可和 19 个打包第三方包的许可文本。
- `npm run test:packaged -- release/mac-arm64/Postern.app/Contents/MacOS/Postern`：许可校验、`smoke`、`motion`、`features` 全部通过，共 **38 项 PASS**。
- 生成 **DMG / ZIP**：DMG 挂载后包含 `Postern.app` 和 `Applications` 链接，CRC 校验通过；DMG 内应用重跑发布包回归通过（**38 项 PASS**）。
- Keychain：真实 Electron 流程验证 `safeStorage` 加密保存凭据，`workspace.json` 中不含明文密码或私钥；重启后凭据仍可解锁。
- WebDAV：使用本地回环 HTTP WebDAV 服务验证 PROPFIND、PUT、GET、错误映射、加密信封与恢复；生产路径强制 HTTPS（回环地址除外）。没有连接或验证第三方 WebDAV 服务。
- 运行期间没有未捕获的渲染进程异常。

### 签名版 macOS 回归

`npm run test:mac-signing` 使用一次性自签证书实际执行以下流程：

- 构建 `release/test-signed/mac-arm64/Postern.app`，用 `codesign --force --deep --options runtime` 和 `build/entitlements.mac.plist` 签名。
- `codesign --verify --deep --strict` 通过；`codesign -dv` 显示 `flags=0x10000(runtime)`、证书 `Postern Local Test`。
- 权限文件包含 `allow-jit`、`allow-unsigned-executable-memory` 与 `disable-library-validation`。
- 使用同一临时身份对最终 DMG 的副本 `release/test-signed/Postern-1.0.0-arm64-signed-test.dmg` 签名，`codesign --verify` 通过。
- 使用临时默认钥匙串（不触碰登录钥匙串中已有的 Postern 条目）运行完整发布包回归，**38 项 PASS**。
- `spctl --assess` 按预期拒绝该自签证书；临时钥匙串和证书在结束时删除。

生产签名/公证入口为 `npm run dist:mac:notarized`，要求 `CSC_LINK` / `CSC_KEY_PASSWORD` 和 `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`，构建后提交 DMG 公证、staple 并执行 `spctl` 校验。本次没有这些凭据，因此**没有执行生产签名或公证**。

### 更新通道

- `tests/update.test.ts` 共 11 项测试，覆盖版本比较、HTTPS/回环约束、Ed25519 清单验签、篡改拒绝、平台包选择、大小与 SHA-256 校验、下载取消、临时文件清理，以及发布工具生成的清单可被应用验证。
- 开发构建使用本地回环 HTTP 更新目录完成端到端：检查更新、显示 1.0.1、下载、校验并写入文件。
- 最终发布包未配置更新地址/公钥，因此设置页显示“未配置更新通道”，打包回归按预期跳过更新下载；这不影响离线使用，但生产发布必须在构建时提供 `POSTERN_UPDATE_URL` 与 `POSTERN_UPDATE_PUBLIC_KEY`。
- 应用不会后台检查或自动安装；下载后由用户确认文件位置。

### 制品摘要（macOS）

```text
Postern.app/Contents/Resources/app.asar
3c81ec1cebbe6278a15514ff45d7c5dba56ee00df7033536b3e59810bb50c0ad  (8,661,442 bytes)

Postern-1.0.0-arm64.dmg
4788150beb4c407c5b379987bff140cfae59b719030644d5583e68ee6b157685  (122,560,907 bytes)

Postern-1.0.0-arm64-mac.zip
390ba03ff4f57124bd2354bd96335c8aead38cb6a98468bbcf18434e22112991  (119,131,725 bytes)
```

### 未完成的生产验收

1. **macOS Developer ID 签名与公证**：当前分发制品为 ad-hoc / linker-signed；自签证书验证了签名与 hardened runtime 流程，但 Gatekeeper 不信任。生产需要有效 Developer ID 与 Apple 公证凭据。
2. **干净 Mac 上的安装 / 卸载体验**：已验证 DMG 挂载和包内应用执行，未在全新系统上完成“拖入 Applications → 首次启动 → 卸载”的人工验收。
3. **生产更新通道**：签名更新机制已验证，但生产 HTTPS 目录、固定公钥和离线私有密钥未配置到发布制品。

## Linux（arm64，容器内真实执行）

Linux 包在 macOS 上用 electron-builder 交叉构建，随后在 Debian 12 arm64 容器中执行：

- 容器提供 Xvfb、GTK/Electron 运行库、D-Bus 与会话 gnome-keyring Secret Service；应用以非 root 用户运行。
- 目录包 `release/linux-arm64-unpacked/postern`：`npm run test:linux` 全量回归 **38 项 PASS**。
- AppImage：`APPIMAGE_EXTRACT_AND_RUN=1` 启动，`smoke` / `motion` / `features` 共 **37 项应用级 PASS**（许可校验单独在目录包上验证）。
- DEB：`dpkg -i release/postern_1.0.0_arm64.deb` 安装后从 `/opt/Postern/postern` 运行同一套回归，**37 项应用级 PASS**。
- Secret Service：通过 `--password-store=gnome-libsecret` 与临时 gnome-keyring 会话验证凭据保存、重启解锁与加密工作区。
- 更新通道在打包 Linux 构建中未配置，按预期跳过。

制品：

```text
Postern-1.0.0-arm64.AppImage
459cabd2bcfafccf97ac782e19169bd1cbc945f35c1c2679310bde06318fa507  (128,979,798 bytes)

postern_1.0.0_arm64.deb
b5d048d0c7724b581b753b60b9de4a2d46b542c21bea7b32f0716fdaf08d0d53  (98,024,772 bytes)
```

限制：验证对象是 arm64 容器，不是真实桌面发行版；x64 未测试；AppImage 使用解包运行而非 FUSE 挂载；桌面菜单、图标缓存、包管理器升级和真实 GNOME/KDE 会话未验收。

## Windows（x64，交叉构建；未原生执行）

在 Wine 构建容器中：

- `release/win-unpacked/Postern.exe`：PE32+ x86-64，Windows 解包版构建成功；`app.asar` 为 8,661,694 字节。
- `release/Postern-1.0.0-portable-x64.exe`：NSIS 便携版构建成功，111,348,957 字节（约 106 MiB）。
- NSIS 安装包构建在生成卸载器阶段需要执行 Wine；该容器运行在 arm64 Docker 的 x86-64 模拟下，Wine 触发内存映射断言失败，因此**未生成 `Postern-1.0.0-setup-x64.exe`**。安装包配置、Windows CI 构建与打包后回归流程保留在仓库中。
- `npm run test:windows-signing` 在 Debian 容器里用 osslsigncode 对 `Postern.exe` 与便携版执行临时自签 Authenticode 签名，并使用同一证书验签通过；产物位于 `release/test-signed/windows/Postern.exe` 与 `release/test-signed/windows/Postern-1.0.0-portable-x64.exe`。
- 没有在上述 Windows 制品上执行原生运行、安装、DPI、系统凭据库或 Windows 信任链验证；这些交叉构建制品（包括自签演示产物）不作为生产发布。

制品：

```text
Postern-1.0.0-portable-x64.exe
53119c3eb81d87fa21fd27dfc7874107685722c46c7b9a5d6064e78225421cb9  (111,348,957 bytes)

win-unpacked/resources/app.asar
9250f7e53dc91b6c6e3c339611b3e3c081584167638485e0c282c36eebbed8ad  (8,661,694 bytes)
```

历史 Windows 原生记录（较早提交，**不代表 1.0.0 当前代码**）：

- 55/55 单元、集成和 React 组件测试通过；npm 全依赖审计 0；真实 Electron 流程与动效通过；打包后可执行文件重复通过回归；`app.asar` 为 8.09 MiB。
- 使用两天有效的隔离自签证书通过 electron-builder 的 `CSC_LINK` / `CSC_KEY_PASSWORD` 流程生成测试签名安装包；`scripts/verify-windows-signature.ps1` 确认签名与证书链有效。自签证书不受 Windows 信任，测试私钥与 PFX 已删除。

Windows CI 工作流会在推送时执行单元测试、桌面端到端测试、依赖审计、三平台构建、NSIS/便携版构建和 Windows 打包后回归；本次没有向远端推送，因此没有声称运行过远端 CI。

## 生产前置条件

- Apple Developer ID Application 证书；使用 `npm run dist:mac:notarized` 完成公证、staple 和 Gatekeeper 校验；在干净 Mac 上复验安装、卸载和 Keychain 访问。
- Windows 代码签名证书；在原生 Windows 上构建 NSIS 安装包、执行安装/卸载和当前 1.0.0 打包后回归。
- 真实 Linux x64/arm64 桌面环境验证 AppImage FUSE 运行、DEB 安装、桌面菜单与系统密钥库。
- 配置生产更新 HTTPS 目录、固定 Ed25519 公钥与离线私有密钥，并重复验证签名更新流程。
- 自动同步、S3、SSH 证书身份与静默自动安装更新仍未实现；WebDAV 为手动备份 / 恢复，不做后台同步或冲突合并。

## 关键验证命令

```bash
npm run typecheck
npm test
npm run test:e2e
npm run test:linux
npm run test:mac-signing
npm run test:windows-signing
npm run pack
node scripts/test-packaged.mjs release/mac-arm64/Postern.app/Contents/MacOS/Postern
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg zip --publish never
# 挂载 DMG 后，对挂载卷中的 Postern.app 重跑：
node scripts/test-packaged.mjs "<挂载点>/Postern.app/Contents/MacOS/Postern"
```

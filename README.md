<p align="center">
  <img src="build/icon.png" alt="Postern 应用图标" width="112" height="112">
</p>

<h1 align="center">Postern</h1>

<p align="center">适用于 macOS、Windows 和 Linux 的 SSH 工作区</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="LICENSE">MIT 许可证</a>
</p>

## 功能

- **SSH 终端**支持多标签、分屏、搜索和会话日志，可通过跳板机、SSH Agent 或交互式认证连接。
- **主机与身份**支持分组、收藏、命令片段、OpenSSH 配置和 `known_hosts` 导入。首次连接时核对服务器指纹。
- **SFTP 与隧道**可管理远程文件、跟踪传输进度，并配置本地、远程和 SOCKS5 端口转发。
- **加密备份**可导出 `.postern` 文件，也可手动备份到自己的 HTTPS WebDAV 目录。保存在本机的凭据由系统密钥库保护。

## 快速开始

项目发布后，可在 **Releases** 页面选择适合系统和架构的安装包。

| 系统 | 安装包 |
| --- | --- |
| macOS | DMG、ZIP |
| Windows | NSIS 安装包、便携版 |
| Linux | AppImage、DEB |

从源码启动需要 Node.js 22.12+ 或 24 LTS，以及 npm。

```bash
npm ci
npm run dev
```

首次连接时，添加主机并填写地址、端口和用户名，再选择已保存的 SSH 身份或在连接时输入密码。通过可信渠道核对首次显示的 SHA-256 指纹后再确认信任。打开连接后，从侧栏进入 SFTP 或端口转发页面。

## 开发与打包

```bash
npm run dev:web     # 浏览器界面预览
npm test            # 单元、组件与集成测试
npm run test:e2e    # Electron 端到端测试
npm run pack        # 生成当前平台的解包应用
```

浏览器预览可试用界面。SSH、SFTP、端口转发和加密备份需要桌面应用。分别用 `npm run dist:mac`、`npm run dist:win` 或 `npm run dist:linux` 生成安装包，输出至 `release/`。

安装 ImageMagick 后运行 `node scripts/generate-icons.mjs`，可从 `src/renderer/postern.svg` 重新生成 PNG、ICO 和 ICNS 图标。

[界面设计](DESIGN.md) · [GitLab CI/CD 与签名更新](docs/GITLAB-CI.md) · [发布验证记录](docs/RELEASE-VERIFICATION.md)

## 许可证

Postern 采用 MIT 许可证。应用资源中的 `licenses/` 目录随附项目及第三方依赖的许可声明。[查看许可证全文](LICENSE)

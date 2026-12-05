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
- **内置字体**可在「偏好设置」中独立选择。界面可使用 Noto Sans SC 显示简体中文，终端可使用 JetBrains Mono、Fira Code 或 Source Code Pro。标记为「内置」的字体随程序安装，可离线使用。
- **主机与身份**支持分组、收藏、命令片段、OpenSSH 配置和 `known_hosts` 导入。首次连接时核对服务器指纹。
- **SFTP 与隧道**可管理远程文件、跟踪传输进度，并配置本地、远程和 SOCKS5 端口转发。
- **加密备份**可导出 `.postern` 文件，也可手动备份到自己的 HTTPS WebDAV 目录。保存在本机的凭据由系统密钥库保护。
- **配置同步**支持登录自托管服务器，同步私钥、密码、信任指纹及工作区配置，并自动合并多设备改动。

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

## 自托管配置同步

同步服务使用 Node.js 24 和 SQLite。从项目根目录运行以下命令启动服务。

```sh
npm ci
npm run sync:build
npm run sync:serve
```

服务默认监听 `127.0.0.1:8787`。本机可填写 `http://127.0.0.1:8787`。跨设备使用建议配置带有效证书的 HTTPS 反向代理。若要在局域网直接使用 HTTP，将 `MYSSH_SYNC_HOST` 设为服务器的局域网 IP，客户端填写 `http://服务器IP:8787`。**HTTP 会明文传输账号密码、登录令牌及同步的 SSH 私钥等数据，传输内容也可能被篡改。**

`MYSSH_SYNC_PORT` 设置监听端口，`MYSSH_SYNC_DIR` 指定数据目录，默认是服务账号主目录下的 `.myssh-sync`。桌面端可自行注册，任何能访问服务的人都可以创建账号。管理员也可在相同数据目录执行 `npm run sync:user -- alice` 创建账号。单独部署时，可将构建产物 `.cache/sync-server/sync.mjs` 复制到装有 Node.js 24 的服务器，运行 `node sync.mjs serve`。

**使用 Docker Compose**　在项目根目录启动服务。

```sh
docker compose up --build --detach --wait sync
```

Compose 默认将端口发布到宿主机的 `127.0.0.1:8787`。可在 `.env` 中用 `MYSSH_SYNC_HOST` 指定宿主机绑定的 IP，用 `MYSSH_SYNC_HOST_PORT` 更换发布端口。SQLite 数据库和 `server.key` 共用命名卷 `postern-sync_sync-data`，重建容器会复用该卷。备份时先执行 `docker compose stop sync`，备份整个卷后用 `docker compose start sync` 恢复服务。`docker compose down -v` 会删除数据卷。自动部署配置见 [GitLab CI/CD](docs/GITLAB-CI.md#同步服务自动部署)。

**客户端操作**　在“偏好设置 → 配置同步”填写服务器地址。已有账号可直接登录。首次使用时点击“注册新账号”，输入用户名和至少 12 个字符的密码，点击“注册并登录”。使用 HTTP 地址时，设置页会持续显示明文传输警告。登录后会立即合并本机与服务器的配置。此后每次保存都会自动上传，同账号的其他在线设备会实时收到更改，包括删除。离线时可以继续编辑，重新联网或重启应用后会自动补齐。设置页显示上次同步时间和版本，也可以点击“立即同步”手动重试。

同步内容包括主机、身份及关联、私钥和私钥口令、保存的密码、主机信任指纹、命令片段、终端与会话偏好，以及已保存的 WebDAV 账号配置。SSH agent 身份会同步其配置，签名仍由设备上的 agent 完成。实时通知需要新版同步服务器。连接旧版服务器时，本地保存仍会触发上传，客户端每 15 秒检查一次远端更改。

**合并规则**　首次加入时合并两边新增的记录。以后服务器利用设备上次同步的版本进行三方合并。主机、命令片段和偏好可逐字段合并。同一字段发生并发修改时，保留服务器已接受的值。身份与凭据作为一条记录处理，WebDAV 地址与凭据也一起处理。删除记录与编辑同一记录冲突时保留删除结果，主机对已删除身份的引用会清空。若同一主机地址和端口出现不同指纹，标记为需要重新验证，下次连接时需核对指纹。同步完成后设置页显示冲突类别。

**凭据与备份**　服务端需要读取同步内容才能合并，请部署在你信任的机器上。配置版本使用 AES-256-GCM 加密后写入 SQLite，同步账号的登录密码使用带独立盐的 scrypt 哈希保存。持有数据库和 `server.key` 的管理员可以解密历史版本，包括当时保存的凭据。服务保留修订历史供离线设备合并，备份时先停止服务，再复制整个数据目录并妥善保管。客户端继续用系统密钥库保护 SSH 凭据和持久化登录令牌，令牌有效期为 30 天。

## 开发与打包

```bash
npm run dev:web     # 浏览器界面预览
npm test            # 单元、组件与集成测试
npm run test:e2e    # Electron 端到端测试
npm run test:sync:e2e # 双设备完整同步测试
npm run pack        # 生成当前平台的解包应用
```

浏览器预览可试用界面。SSH、SFTP、端口转发和加密备份需要桌面应用。分别用 `npm run dist:mac`、`npm run dist:win` 或 `npm run dist:linux` 生成安装包，输出至 `release/`。

安装 ImageMagick 后运行 `node scripts/generate-icons.mjs`，可从 `src/renderer/postern.svg` 重新生成 PNG、ICO 和 ICNS 图标。

[界面设计](DESIGN.md) · [GitLab CI/CD 与签名更新](docs/GITLAB-CI.md) · [发布验证记录](docs/RELEASE-VERIFICATION.md)

## 许可证

Postern 采用 MIT 许可证。应用资源中的 `licenses/` 目录随附项目及第三方依赖的许可声明。[查看许可证全文](LICENSE)

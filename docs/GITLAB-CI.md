# Postern GitLab CI/CD

[流水线入口](../.gitlab-ci.yml) 定义阶段、变量、默认 Runner 和触发策略。任务按职责拆分到 [.gitlab/ci](../.gitlab/ci/)。

| 文件 | 职责 |
| --- | --- |
| [common.yml](../.gitlab/ci/common.yml) | 平台、缓存、原生任务及版本标签规则 |
| [desktop.yml](../.gitlab/ci/desktop.yml) | 桌面验证、依赖审计、端到端回归、三平台打包 |
| [mobile.yml](../.gitlab/ci/mobile.yml) | Flutter 依赖锁定、分析和测试 |
| [sync.yml](../.gitlab/ci/sync.yml) | 服务端审计、镜像构建、生产部署 |
| [release.yml](../.gitlab/ci/release.yml) | 版本一致性、签名更新清单、GitLab Release |

## 流水线结构

| 场景 | 运行内容 |
| --- | --- |
| 分支与标签 | `verify` 安装依赖、执行单元测试和桌面及同步服务构建。独立的 `audit` 用根锁文件审计全部及生产依赖，阈值为 moderate |
| 合并请求、默认分支及版本标签 | `linux:e2e` 取得 `verify` 的构建输出，在 Xvfb、D-Bus 和 gnome-keyring 中以非 root 用户验证打包应用 |
| 移动端和相关代码变更、版本标签 | `mobile:test` 运行 Flutter 分析与测试，包括本地 SSH 和同步服务回环测试 |
| 同步服务相关变更、CI 配置变更或版本标签 | `sync:audit` 对 server/package-lock.json 执行独立审计 |
| 受保护默认分支的同步服务变更推送 | `sync:image` 验证镜像并推送。通过前面各阶段后，`sync:deploy` 串行更新生产环境 |
| 默认分支及版本标签开启原生 CI | `macos:test`、`windows:test` 在原生平台验证并构建，两个原生 GUI 回归任务可手动运行 |
| 版本标签 `vX.Y.Z` | `version:check` 校验版本。Linux 打包 AppImage、DEB；原生 CI 还会打包 DMG、ZIP、NSIS、Portable 并发布 GitLab Release |

已有关联合并请求时，仅跳过重复的分支 push 流水线，保留手动和定时入口。标签、合并请求和手动运行均不会触发生产部署。

各平台验证任务通过 JUnit 上报结果，把 `out/`、许可文件和同步服务构建产物保留 2 天。Linux 回归和各平台打包下载本平台构建结果。每个作业仍用锁文件安装本平台的依赖，避免跨 Runner 复用原生模块。手动原生 GUI 回归独立构建，不依赖可能已过期的制品。打包阶段等待所有必需测试通过，Release 只引用永久打包制品，签名清单只下载三个打包作业的产物。

## 运行器要求

| 标签 | 执行器 | 要求 |
| --- | --- | --- |
| `docker, arm64` | Docker | Node 24、Linux 桌面及发布任务。Linux GUI 测试需要容器内 root 安装系统依赖，镜像作业需要 Docker daemon、BuildKit 和支持 `--wait` 的 Compose 插件 |
| `docker, amd64` | Docker | 移动端检查。固定 Linux x64 Flutter 3.50.3，首次运行须下载 SDK 并核对 SHA-256，需为解包和缓存预留磁盘空间 |
| `deploy, arm64` | Shell | 固定生产主机，能访问 Registry，具备 Docker、Compose、tar、sha256sum 及持久备份目录 |
| `macos` | Shell | macOS 13+、Xcode Command Line Tools、Keychain 和可用签名环境，手动 GUI 回归需要已登录桌面 |
| `windows` | Shell | Windows 10/11、PowerShell 7 和可用的 NSIS 下载源，手动 GUI 回归需要已登录桌面 |

各平台用 `npm run ci:install` 校验 Node.js 头文件并执行 `npm ci`。缓存按平台、Node 版本和锁文件隔离。移动端只安装测试所需的 Node 运行时依赖，单独缓存 SDK 压缩包和 Pub 依赖。发布安装包仍受项目的制品大小和保留策略限制。

## CI/CD 变量

在 **Settings → CI/CD → Variables** 中配置。证书/口令建议设为 **Protected** 且仅在受保护 Tag 或受保护分支可用；口令设为 **Masked**。证书和更新私钥建议使用 **File** 类型，避免把多行内容写入普通变量。

### 可选镜像与网络

| 变量 | 默认 | 用途 |
| --- | --- | --- |
| `POSTERN_NODE_VERSION` | `24.23.0` | Linux 镜像使用的 Node.js 版本。原生作业从 `nodejs.org` 下载相同版本，校验 SHA-256 后加入作业的 `PATH` |
| `NODE_IMAGE` | `node:${POSTERN_NODE_VERSION}-bookworm` | Linux Docker 任务镜像。Docker Hub 不可用时可指定镜像仓库地址 |
| `SYNC_NODE_IMAGE` | `docker.m.daocloud.io/library/node:${POSTERN_NODE_VERSION}-bookworm-slim` | `server/Dockerfile` 的基础镜像。`registry-1.docker.io` 直连当前超时，默认经 DaoCloud 镜像拉取；直连恢复后改回 `node:${POSTERN_NODE_VERSION}-bookworm-slim`。可用同名 GitLab 项目变量覆盖 |
| `POSTERN_NATIVE_CI` | 未设置 | 两个原生 Runner 就绪后设为 `true`，启用原生测试、三平台打包与发布 |
| `RELEASE_CLI_IMAGE` | `registry.gitlab.com/gitlab-org/cli:latest` | GitLab 原生 release 任务使用的 glab 镜像。若设过旧版 release-cli 覆盖值，请一并更新 |
| `POSTERN_MOBILE_CI` | 未设置 | 按路径触发 Flutter 分析和测试，设为 `false` 可关闭 |
| `FLUTTER_STORAGE_BASE_URL` | `https://storage.flutter-io.cn` | Flutter SDK 与引擎下载源，固定版本及摘要在 scripts/ci/mobile-test.sh |
| `ELECTRON_MIRROR` | npmmirror | Electron 二进制下载镜像 |
| `ELECTRON_BUILDER_BINARIES_MIRROR` | npmmirror | electron-builder 工具镜像 |
| `NPM_CONFIG_REGISTRY` | npm 默认 | npm 私有镜像或代理 |

### macOS 签名与公证

| 变量 | 类型 | 说明 |
| --- | --- | --- |
| `MAC_CSC_LINK` | File / Protected | Developer ID Application 的 `.p12` 文件路径 |
| `MAC_CSC_KEY_PASSWORD` | Masked / Protected | `.p12` 口令 |
| `APPLE_ID` | Protected | Apple 账号 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Masked / Protected | Apple 专用密码 |
| `APPLE_TEAM_ID` | Protected | Team ID |

存在 `MAC_CSC_LINK` 时使用它签名；存在全部 Apple 凭据时，`macos-package.sh` 会公证并 staple DMG，然后执行 `spctl` 校验。没有证书时只生成未签名/自动签名产物，Release 仍会创建但不具备生产信任链。

### Windows Authenticode

| 变量 | 类型 | 说明 |
| --- | --- | --- |
| `WIN_CSC_LINK` | File / Protected | PFX 文件路径 |
| `WIN_CSC_KEY_PASSWORD` | Masked / Protected | PFX 口令 |

凭据存在时 electron-builder 为 Setup/Portable/主程序签名；不存在时跳过签名。

### 签名更新通道

| 变量 | 类型 | 说明 |
| --- | --- | --- |
| `POSTERN_UPDATE_URL` | Protected | 更新目录的 HTTPS 地址；构建时写入应用，更新清单也以它为基准 |
| `POSTERN_UPDATE_PUBLIC_KEY` | Protected | 32 字节 Ed25519 公钥的 base64；构建时固定进应用 |
| `POSTERN_UPDATE_PRIVATE_KEY` | File / Protected | 仅在 `update:manifest` 手动任务中使用；不要配置到普通构建 |
| `POSTERN_LINUX_TARGET` | 可选 | 默认 `linux-arm64`（Linux 作业固定在 ARM64 Runner）；x64 Runner 改为 `linux-x64` |
| `POSTERN_MACOS_TARGET` | 可选 | 默认 `darwin-arm64`；Intel runner 改为 `darwin-x64` |
| `POSTERN_WINDOWS_TARGET` | 可选 | 默认 `win32-x64` |

首次设置时，在可信的离线环境运行 `npm run update:key`，将输出的公钥配置为 `POSTERN_UPDATE_PUBLIC_KEY`。脚本会创建缺少的目录，以独占方式生成 `.cache/update-private.pem`；路径已存在时拒绝覆盖。请妥善保管原私钥，不要把唯一副本留在缓存中，也不要重新生成密钥来签发已有客户端的更新。

配置 URL 与公钥后，`linux:package`、`macos:package`、`windows:package` 构建出的应用会在设置页显示已配置的更新通道。发布 Tag 上可手动运行 `update:manifest`，从三平台归一化资产生成 `latest.json` 与 `.sig`。将该文件和对应安装包上传到 `POSTERN_UPDATE_URL` 指向的目录后，用户即可手动检查、验签和下载更新。更新不会静默安装。

## 同步服务自动部署

启用项目的 Container Registry 并保护默认分支。镜像及部署作业用 GitLab 自带的临时 Registry 凭据登录。只有受保护默认分支 push 命中服务代码、共享模块、镜像输入、Compose 或同步部署脚本时才生成这两个作业。单改流水线 YAML 会执行审计，不触发生产变更。

`sync:image` 等待 `verify`、`audit` 和 `sync:audit` 全部成功后，按 server/package-lock.json 构建服务器并通过容器重建测试，才推送 `$CI_REGISTRY_IMAGE/sync:$CI_COMMIT_SHA`。生产部署遵循阶段顺序，因此镜像推送后如桌面回归或启用的移动端测试失败，生产主机仍保持原版本。保留服务器的 WebSocket 反代配置，/v2/live 需要 Upgrade 和 Authorization 请求头。

`sync:deploy` 串行拉取该提交的镜像，使用固定的 Compose 项目 `postern-sync` 更新服务。首次部署使用 `postern-sync_sync-data` 卷。若容器已被删除但卷仍存在，脚本会停止，避免把已有数据当作空白安装。请先确认原镜像和卷的配对关系，或按下文恢复。

服务默认发布在生产宿主机的 `127.0.0.1:8787`。可在 GitLab 项目 CI/CD 变量中用 `MYSSH_SYNC_HOST` 和 `MYSSH_SYNC_HOST_PORT` 指定发布的 IP 和端口，HTTPS 反向代理应指向该地址。首次部署后，在生产 Compose 项目中运行 `docker compose exec sync node /app/sync.mjs create-admin operator` 创建管理员，再在服务根地址登录 Web 控制台。默认允许网页和桌面端注册，管理员可在「账号管理」关闭公开注册。直接使用 HTTP 时，客户端会提示凭据和同步内容以明文传输。

### 升级备份与回退

升级会短暂停服。脚本停止现有容器、检查卷没有其他运行中的容器使用，再只读备份整个卷（含 `server.key`、`sync.sqlite` 和 WAL 等文件），记录原镜像名、镜像 ID 与 SHA-256 校验清单。备份失败不会启动新版；若打包或校验失败，脚本会尝试重启原先在运行的容器。新版启动会自动迁移数据库，**健康检查失败后停服，不自动换回旧镜像**。

作业日志中的 `Pre-upgrade backup` 是生产 Shell Runner 用户的本地目录，默认为 `$HOME/.local/state/postern-sync/backups/<UTC时间>.<随机串>`。可用 `POSTERN_SYNC_BACKUP_DIR` 指定工作区外的持久目录。备份包含解密密钥，必须限制访问并加密保管，不能作为 CI 制品上传。每次升级预留至少一个完整卷的备份空间，恢复另需一个新卷；脚本不自动清理，请按保留策略另行归档，保留对应的镜像。

回退时先暂停部署和外部写入，确认要恢复的时间点。用生产 Runner 账号在仓库根目录执行以下命令，并沿用生产环境的端口、地址和 Cookie 设置（脚本不读取 `.env`）：

```sh
backup=/path/to/pre-upgrade-backup
sh scripts/ci/deploy-sync.sh --restore "$backup"
```

恢复会验证归档和本机镜像 ID；若本机已无该镜像，请先从可信 Registry 拉取备份中 `image` 对应的原镜像，不能用其他镜像替换。脚本把数据解包到新的 `postern-sync_sync-data-restore-*` 卷，使用匹配的镜像启动并等待健康检查。原卷保留，备份之后的写入不会自动合并；核对账号、同步版本和注册策略后再恢复流量。后续部署自动从容器识别新卷。手工重建容器时须设置恢复日志中的 `POSTERN_SYNC_VOLUME_SUFFIX` 与匹配的 `POSTERN_SYNC_IMAGE`，避免重新挂载旧卷。

## 发布流程

默认在 `vX.Y.Z` 标签流水线中生成 Linux AppImage、DEB 和校验和，可从 `linux:package` 的 artifacts 下载。启用 `POSTERN_NATIVE_CI=true` 后，按以下流程创建三平台 GitLab Release。

1. 更新 `package.json` 版本并提交，例如 `npm version 1.0.1 --no-git-tag-version`（或手动修改后 `npm install --package-lock-only`）。
2. 推送默认分支并等待 `verify`、`linux:e2e` 以及 macOS/Windows 原生测试通过。
3. 创建与版本一致的 Tag：`git tag v1.0.1`。
4. 推送 Tag：`git push origin v1.0.1`。
5. 受保护 Tag 流水线执行版本一致性检查、三平台打包、GitLab Release。
6. 如需更新分发，在 Tag 流水线手动运行 `update:manifest`，下载 `release/update/latest.json` 与 `.sig`，和安装包一起上传到更新目录。

GitLab Release 的资产链接指向对应 package 任务的持久化 artifacts：

- `assets/Postern-macos.dmg` / `.zip`
- `assets/Postern-windows-setup.exe` / `Postern-windows-portable.exe`
- `assets/Postern-linux.AppImage` / `Postern-linux.deb`
- 三平台 `SHA256SUMS-*.txt`

package 任务的 artifacts 设置为 `expire_in: never`，避免 Release 链接失效；仍受 GitLab 项目级 artifacts 保留策略约束。

## 安全注意事项

- 保护 `v*` Tag 和默认分支；签名、公证和更新私钥变量设为 Protected，确保 MR/分叉流水线拿不到秘密。`macos:test` / `windows:test` 只在默认分支和 Tag 上运行，避免 MR 代码在 shell 运行器上执行；macOS/Windows 运行器可以标记为 Protected。
- 不要把 `.p12`、PFX 口令、Apple 专用密码或 Ed25519 私钥写入仓库、脚本、日志或 Release 描述。
- macOS 公证和 Windows 代码签名只应在可信运行器上执行；建议使用专用/受保护运行器。
- `release` 任务不下载大体积产物，只使用 GitLab artifacts 链接；CI/CD 访问仍受项目可见性与 GitLab 权限控制。
- `macos:e2e` 和 `windows:e2e` 是手动作业，因为它们需要真实 GUI 会话；不要把它们设为发布门禁，除非运行器已具备对应桌面环境。

## 本地验证

未推送的本地 include 还不在 GitLab 分支上。以下命令先展开本地片段，再交由当前项目的 GitLab CI Lint 解析继承关系和作业条件。模拟使用远端 main 的提交差异，不会启动真实流水线。

```bash
mkdir -p .cache
node scripts/ci/expand-config.mjs > .cache/gitlab-check.yml
glab ci lint --dry-run --ref main --include-jobs .cache/gitlab-check.yml
```

本地回归命令如下。打包应用的扩展回归需提前运行 `npm run sync:build`，并在 `scripts/test-packaged.mjs` 可执行文件参数之后追加 `--extended`。


```bash
npm run typecheck
npm test
npm run test:e2e
npm run test:terminal
npm run test:workspace
npm run test:sync:e2e
npm run test:integrations
npm run test:linux -- release/linux-arm64-unpacked/postern
npm run test:mac-signing
npm run test:windows-signing
npm run pack
npm run test:packaged -- <可执行文件路径>
```

流水线中的 `scripts/ci/` 脚本与这些本地命令共享同一套构建、测试与归一化逻辑。

## 排障

- **Jobs 一直 pending**：检查对应标签的 Runner 是否在线、是否允许运行未标记/受保护项目。
- **Docker Hub 拉取失败**：把 `NODE_IMAGE` 改为可用的 Node 24 镜像；Release 任务同理修改 `RELEASE_CLI_IMAGE`。同步镜像构建的基础镜像由 `SYNC_NODE_IMAGE` 控制（默认经 DaoCloud 镜像，因为 `registry-1.docker.io` 直连超时）；镜像也不可用时把它指向其他可达的 registry，或先把基础镜像推送到项目 Registry。
- **Electron 下载失败**：检查 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR`，或预置运行器缓存。
- **package artifact 上传失败/过大**：提高 GitLab 项目 artifacts 上限（≥ 300 MB/任务），或改用对象存储；Release 链接依赖这些 artifacts。
- **Linux e2e 凭据失败**：确认 `scripts/ci/setup-linux-e2e.sh` 的 `apt-get` 步骤成功安装了 `gnome-keyring`、`libsecret`、`dbus-x11`，且没有移除脚本中的 `--password-store=gnome-libsecret`。
- **macOS 公证失败**：确认 `MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` 均可在该 Tag 上访问；先用本地 `npm run dist:mac:notarized` 验证证书。
- **Windows 签名失败**：确认 PFX 包含代码签名用途的私钥，`WIN_CSC_KEY_PASSWORD` 正确，并在受保护 Tag/分支上运行。

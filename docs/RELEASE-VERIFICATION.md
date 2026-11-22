# Postern 发布验证记录

验证日期：2026-11-22  
分支：`feat/commercial-hardening`  
本机：Windows 11 x64，Node.js 24，PowerShell 7.6

## 已验证

- TypeScript 严格检查通过。
- **55/55** 单元、集成和 React 组件测试通过。
- npm 全依赖审计：**0 个已知漏洞**。
- 真实 Electron 完整流程与动效测试通过：本机 SSH、PTY、SFTP、端口转发、身份加密、备份恢复、应用重启、导航和键盘行为。
- 打包后的 Windows 可执行文件重复通过同一套测试。
- PowerShell 与 POSIX 的真实参数边界测试通过：复制命令只产生一个目标参数，`-oProxyCommand` 不会成为注入的 SSH 选项。
- 故障测试覆盖本机部分写入、重命名失败、远端断线、同会话目录导航、跨会话传输和旧客户端事件。
- Linux x64 目录包构建成功，验证 ELF 文件头、`app.asar` 和第三方许可资源。
- `app.asar` 为 **8.09 MiB**；19 个第三方包的汇总许可由实际源码依赖图和生产 lockfile 自动生成，发布包中的 9 个生产依赖全部通过比对。

## Windows 签名链验证

`release/test-signed/Postern-0.1.0-x64.exe` 使用两天有效的隔离自签证书，通过 electron-builder 的正常 `CSC_LINK` / `CSC_KEY_PASSWORD` 签名流程生成。

- `scripts/verify-windows-signature.ps1` 确认安装包和主程序的 Authenticode 签名及加密证书链有效。
- 不提供 `-CertificatePath` 时，Windows 默认信任检查按预期拒绝自签证书（`UnknownError`）。这证明文件已签名，但不伪造生产信任。
- 测试私钥和 PFX 已删除；没有修改系统信任库。
- `release/test-signed/` 仅用于流程验证，**不是可公开发布的生产签名制品**。

测试签名安装包 SHA-256：

```text
47504d4b3d366f8beed14a7df02126ce3feb5d98dfaedde0d3a9eb7f1211ec2d
```

未签名开发安装包 SHA-256：

```text
02507e49395e383b0e8a0605df3c4a84b5f49b1a38ed981749d14353b0b1f36f
```

## 需要外部环境才能完成的生产验收

以下事项无法在当前 Windows 工作区中诚实地标记为完成：

1. **生产代码签名信任**：需要有效的生产代码签名证书及口令。`README.md` 已记录标准 `CSC_LINK` / `CSC_KEY_PASSWORD` 构建入口和 Windows 信任验证命令。
2. **macOS 原生构建与 Keychain 验证**：electron-builder 明确拒绝在非 macOS 主机上构建 macOS 目标；本机没有 macOS runner。
3. **Linux 原生执行、Secret Service 与安装验证**：WSL 未安装，本机 Docker 后端未运行，配置的远程 Docker 主机不可达。AppImage 工具链也要求 Linux/macOS 主机。当前只验证了 Linux 目录包及二进制结构，没有声称执行过 Linux 应用。
4. **安装器原生安装/卸载体验**：本机验证的是打包后应用，不等于在三个操作系统分别完成安装、卸载和升级验证。

仓库没有远端，因此没有声称运行过 GitHub Actions 的 macOS/Linux 作业。提供上述环境后，应执行现有 `.github/workflows/build.yml` 和三平台完整回归，再签发正式生产制品。

2026-11-22，用户明确选择保持当前本机验证状态，暂不提供生产证书、安装 WSL 或配置 macOS/Linux runner。本文因此是当前验收边界，而不是生产签名及三平台原生验收的完成声明。

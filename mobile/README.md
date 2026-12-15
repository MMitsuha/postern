# Postern 移动端

iOS 与 Android 共享一个 Flutter 客户端，直接建立 SSH 连接，不需要桌面应用或中转服务。

## 连接

主机页支持添加、编辑、移除、搜索和收藏。点主机登录，或使用快速连接临时输入地址、端口、用户名。支持本次密码或选择 OpenSSH / PEM 私钥文件，可填写私钥口令。使用私钥时选择可信的本机文件，不要将其放入项目目录。

首次连接请通过可信渠道核对 SHA-256 指纹。主机资料和已信任指纹保存在设备安全存储中；应用不将登录密码、私钥或终端历史写入主机库。快速连接不增加主机记录，但会记住确认后的指纹。若指纹变化会阻止连接；经管理员核实后，可在相同地址和端口的已保存主机菜单中移除旧指纹。

终端支持触屏键盘、Esc、Tab、Ctrl+C、方向键、确认粘贴和断线重连。返回主机页会关闭会话；重新连接并不恢复已终止的远端进程。

## 从桌面迁移

从 Postern 桌面版导出加密的 `.postern` 文件。在手机主机页点文件按钮，选择文件并输入备份口令。确认导入后新增主机资料（名称、地址、端口、用户名、分组、收藏）。已有的相同登录地址不覆盖，依赖跳板机的条目跳过；不迁移密码、私钥、指纹、启动命令或隧道规则。备份仍包含敏感数据，传输后请妥善保存。

本版本没有双向同步、跳板链、SFTP 或端口转发，桌面客户端的功能不受影响。

## 开发与验证

使用稳定版 Flutter（Dart 3.14.3 或兼容版本）。从仓库根目录运行 `npm ci` 安装本机 SSH 测试服务使用的 ssh2。以下命令在 mobile 目录运行：

```sh
flutter pub get
flutter analyze
flutter test
```

- iOS：安装 Xcode 和相应平台运行时。用 `flutter build ios --simulator --debug` 构建模拟器应用。真机或发布需在 Xcode 中打开 `ios/Runner.xcworkspace`，选择自己的开发团队并配置签名。
- Android：安装 Android Studio、Android SDK、命令行工具和兼容的 JDK，确认 `flutter doctor` 可识别 SDK。运行 `flutter build apk --debug` 构建调试包。正式发布需单独配置签名。
- 两端应用标识为 `io.postern.mobile`。更换仓库中的 `build/icon.png` 后运行 `dart run flutter_launcher_icons` 更新启动图标。

测试通过 Node.js 在回环地址创建临时 SSH 服务器，验证指纹匹配与变化、密码登录及交互式 PTY。备份测试使用与桌面端相同的 Node.js 加密格式。

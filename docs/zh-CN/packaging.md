# 构建星港安装包

需要 Node 24、Git 和 tar。先运行 `npm ci --ignore-scripts`。然后执行 `npm run package -- --platform <平台> --version 0.4.0`，平台可选 `win-x64`、`darwin-arm64`、`darwin-x64` 或 `linux-x64`。省略 `--version` 时使用 package.json 中的版本。

安装器只包含核心。官方插件、美术、预览图和目录的签发及国内镜像部署见[工坊发行指南](workshop-release.md)。构建普通安装器不需要签名私钥或下载完整美术库。公开源码测试需先运行 `npm run workshop:test-art` 还原已签名的美术测试素材。

产物及 SHA-256 写到 `output/release/dist/`。离线构建需提前把官方 Node 包放在 `output/release/downloads/node/`，sharp 平台包放在 `downloads/npm/`。构建时会核对 Node 的固定 SHA-256 和 sharp 在 npm 锁文件中的摘要。安装包含 Node 及 sharp 原生包的许可文本。Claude Agent SDK 由用户首次使用时安装。

- Windows x64 需要 .NET Framework C# 编译器和 Inno Setup 6.7.3。可用 `STARPORT_ISCC` 指定编译器。将 [6.7.3 简体中文翻译](https://raw.githubusercontent.com/jrsoftware/issrc/is-6_7_3/Files/Languages/Unofficial/ChineseSimplified.isl) 缓存到 `output/release/downloads/innosetup/ChineseSimplified.isl`。加 `--payload-only` 可生成便携 ZIP。安装器当前未签名。
- macOS 需要 Xcode 命令行工具编译 Swift 宿主，并生成临时签名 ZIP。在 Windows 可交叉构建两种架构的载荷。Developer ID 签名和公证需要发布者的 Apple 开发者账号。
- Linux x64 可在 Windows 构建，脚本会检查 tar 中启动器和 Node 的可执行权限。

演练时用 `HARNESS_HUB_DATA` 和 `HARNESS_HUB_PORT` 隔离数据和端口，并用 `--no-open` 启动。GitHub Actions 的 **Release packages** 工作流可手动触发 macOS 和 Linux 构建与升级验证。若数据结构变更，请先递增 `scripts/package-release.mjs` 中的 schema。安装包会在打开数据库前为旧数据创建备份。

[English](../packaging.md) · [用户安装说明](install.md)

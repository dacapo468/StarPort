# 星港

简体中文 · [English](README.md)

星港是用于模型对话、项目工作和多伙伴协作的本地工作台。按需安装并登录模型工具，各工具继续使用自己的账号和权限。

## 安装

安装 Node.js 24 或更新版本，克隆本仓库或下载并解压源码。在项目根目录依次运行 `npm ci` 和 `npm run launch`。Windows 也可双击 `Start StarPort.cmd`。

安装包发布后，可在 [Releases](https://github.com/dacapo468/StarPort/releases) 下载 **Windows x64** 安装器，安装后从开始菜单打开。包内预装 Node、npm 和工作台依赖，首次使用 Claude 相关功能时联网安装 Claude Agent SDK。**macOS arm64/x64 和 Linux x64** 为预览，待实机验收安装和升级。macOS 载荷需原生构建。详见[安装说明](docs/zh-CN/install.md)。 下载包未签名，打开前请核对随附的 SHA-256。

## 工作台

- 首启可选晴空、蔚蓝、星港、深空，之后在「设置 → 通用」切换。
- 左栏进入对话和项目。打开项目可查看对话，并进入文件夹与工具、项目记忆、知识库和工作流。
- 从「伙伴」或对话右栏管理档位。每位伙伴可设多档，每档选择工具、模型和工具支持的思考强度。对话和协作席位可各自选档。
- 到「工作流」选协作架构并为席位分配伙伴。一轮委派和最终结果收在同一张协作卡。在「设置 → 记忆」管理共同记忆。
- 点顶栏主题封面进入「小星球」。主界面聊过的伙伴会出现在这里，可以走近互动、查看羁绊。
- 从左栏打开「手机连接」，启用连接后扫描配对码。Android 可用 APK，兼容浏览器在网络和浏览器条件允许时可用 PWA。手机须通过可达网络或自建私网直接连接电脑，星港没有公共中继。

## 社区插件

想自己写插件，或导入别人做的插件？可以从[插件指南](docs/zh-CN/plugins.md)开始。欢迎在 [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-插件分享) 展示作品，给你的插件仓库加上 [`starport-plugin`](https://github.com/topics/starport-plugin) 话题标签，方便大家找到。插件以本机账号权限运行，启用前请先检查代码。

## 接入工具

在「设置 → 连接与数据」可检测工具或指定程序路径。只有当前配置实际调用过才会显示对应的连接状态。列表以 [src/providers.mjs](src/providers.mjs) 为准。

| 实测状态 | 工具 |
| --- | --- |
| 先前本地走查取得真实回复 | Codex、Claude Code |
| 已接入，本候选版未逐家复跑真实账号 | Antigravity、DeepSeek Harness、Ollama、Grok Build、Kimi Code、Qwen Code、CodeBuddy Code、Qoder CLI、Qoder CLI CN、MiniMax Code、OpenCode、GitHub Copilot CLI、ZCode |

Codex「请求批准」写入限工作区，默认不联网。「帮我批准」默认联网，写入仍限工作区，额外权限交给 Codex 自动审核。「完全访问权限」取消这些沙盒限制。其他工具使用各自支持的权限档位。

## 数据、升级和恢复

安装版数据路径为 Windows 的 `%LOCALAPPDATA%/StarPort`、macOS 的 `~/Library/Application Support/StarPort` 或 Linux 的 `${XDG_DATA_HOME:-~/.local/share}/starport`。源码版默认使用 `.data`，可用 `HARNESS_HUB_DATA` 指定位置。等任务结束后覆盖安装即可升级，迁移数据格式前会自动备份。[安装说明](docs/zh-CN/install.md)列出恢复、导入旧资料和卸载步骤。

请在 [GitHub Issues](https://github.com/dacapo468/StarPort/issues) 反馈问题，附版本、操作系统、复现步骤与已脱敏的日志。代码采用 [MIT](LICENSE)。伙伴角色美术仅限非商业使用，适用 [CC BY-NC-SA 4.0 或相应上游条款](public/world/CHARACTER-ART-LICENSE.md)。详见[第三方声明](THIRD_PARTY_NOTICES.md)。

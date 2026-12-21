<div align="center">

<img src="public/mobile/icon-192.png" alt="星港 StarPort" width="84" />

# 星港 · StarPort

**各家 AI，住进了同一屋檐下。**

开源的桌面 AI 工作台，对话数据保存在本机。将各家 AI 命令行工具接入同一处，让伙伴共享上下文、跨厂商协作，还能在「小星球」里相聚。

简体中文 · [English](README.md)

[下载安装包](https://github.com/dacapo468/StarPort/releases) · [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-%E6%8F%92%E4%BB%B6%E5%88%86%E4%BA%AB) · [插件指南](docs/zh-CN/plugins.md) · [安装说明](docs/zh-CN/install.md)

<br />

<img src="docs/screenshots/workbench-collab-zh.png" alt="星港工作台 — 跨厂商协作演示" width="100%" />

*Gemini、ChatGPT、DeepSeek 与 Claude 在同一个本地工作台里分工协作、共享上下文。*

</div>

---

## 为什么做星港

今天这家模型是 SOTA，明天那家又登顶——客户端换来换去，对话历史、个人偏好和项目上下文却迁不动；遇到复杂任务，也常常被迫在各家模型里做单选题。

星港把你的对话记录、共同记忆和项目上下文**留在自己电脑上**（本地 SQLite），接入你已经在用的各家 AI CLI 工具（在各自条款允许的范围内沿用已有账号和套餐），既支持随时无缝切换厂商，也能让不同厂商的模型按席位协同配合。

---

## 核心特性

### 无缝切换厂商，记录留在本地
- **同一对话随时换模型**：在 Codex、Claude Code、Antigravity（Gemini）、DeepSeek Harness、Ollama 等 15 款内置工具间无缝衔接，换厂商不必从头交代背景。
- **导入已有对话**：支持从 Codex、Claude Code、Antigravity、DeepSeek、Kimi Code、Qwen Code、OpenCode、GitHub Copilot CLI 导入本机历史对话，零成本迁移。
- **多档位自由配置**：每位伙伴可配置多个档位（工具、模型、思考强度），普通对话与协作席位各自独立选档。

### 跨厂商协作架构
各家模型各有所长。你可以按席位自由排兵布阵，整轮委派、过程与验收收在同一张可折叠卡片里；也支持自定义架构和 JSON 导入导出。内置 5 套协作架构：

| 架构 | 引擎 | 协作方式 |
| --- | --- | --- |
| **艾尔文和里维** | 编排 | 单大脑 + 单兵组合：规划与验收席拆解目标并把关，执行席精准落地。 |
| **军师点头再动手** | 编排 | 总指挥按需并行委派调研、核心执行与副脑（事前方案审计 + 事后漏洞排查）。 |
| **伙伴们！出动！** | 蜂群 | 协调员派发多个并行行动席，在自动隔离的工作区里施工并通过留言板 `@` 对表，经独立验收通过后安全写回。 |
| **让我们好好聊聊** | 会诊 | 多个观点席独立作答，默认再做一轮匿名互评，最后由主持人归纳共识与关键分歧。 |
| **你们互相检查一下** | 复核 | 独立盲审复核方专找推导、代码或文稿中的跳步、反例与错误，不通过时可打回修订。 |

### 本地共同记忆与工作台效率
- **人工审核的共同记忆**：全局记忆与按工作目录自动归属的项目记忆保存在本地 SQLite（FTS5 检索）；AI 提出的记忆一律停留在**候选**状态，经你确认后才会生效。支持独立维护个人偏好与项目要求，详见 [共同记忆设计](docs/shared-memory.md)。
- **无需云账号的跨设备同步**：可选通过你自己的网盘或文件同步目录在多台电脑间同步个人记忆空间，星港不托管任何账号或服务器，详见 [个人记忆同步](docs/memory-sync.md)。
- **提示词管理与快捷输入**：保存常用提示词模板，在输入框中一键插入复用。
- **内置桌面工具**：晴空、蔚蓝、星港、深空四套主题，支持 PDF 预览与音乐播放。
- **自由主题**：在对话中试穿，或到主题工作室编辑。用 `/theme` 加描述或参考图，即可在对话中创作主题。
- **提示词增强与离线语音**：确认增强结果后再发送。离线语音插件可从工坊离线安装，首次听写须下载运行库和模型，也可[准备原始压缩包](docs/zh-CN/voice-input.md)。
- **TeX 链接**：装上 LaTeX 编辑器后，点击 `.tex` 链接可在星港打开并定位行号，也可用系统默认程序打开。

### 小星球 · 你和 AI 伙伴们的家
主界面聊过的伙伴会住进「小星球」——在这里有日常互动、小游戏、羁绊成长与动态回忆，书桌上的小闹钟还能与工作台专注钟双端联动。世界本身也是开放的，可以通过插件和伙伴们一起不断添上新物件与新玩法。

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/little-planet-day.jpg" alt="小星球 — 白天客厅与伙伴们" /></td>
    <td width="50%"><img src="docs/screenshots/little-planet-night.jpg" alt="小星球 — 月夜海窗与沙发" /></td>
  </tr>
</table>

### 创意工坊
- 基于 Cordis（`ctx.effect`）构建，支持热重载、加载失败自动回退旧版，停用后自动撤销注册不留残留。
- 左栏的**插件**页管理已安装的插件，可开关、卸载或导入本地 `.mjs`。点**去创意工坊寻找插件**直接浏览插件。左栏的**创意工坊**展示所有类型的内容，支持搜索和筛选。
- 安装包自带本版默认立绘原图和小星球场景。断网也能浏览全部 35 张缩略图、安装 6 个官方可选插件。另有 25 张可选立绘，下载后可随时切换。
- **电脑操作（Windows x64）** 从工坊首次安装后即启用。进入本机对话，点 **＋ → 电脑操作**，连接 Edge 或 Chrome 的一个标签页，或者下载 MaaFramework（约 85 MB）并授权一扇桌面窗口。支持的目标可在完全遮挡或[保持最小化](docs/zh-CN/plugins.md#用-maaframework-操作窗口)时点击、输入、滚动、选区和按键。读取字段、修改已有文字和临时还原分别授权。点**紧急停止**可中止并撤权。窗口内容可能传给模型服务商或留在客户端历史里。也可[单独使用 MCP 和 Skill](apps/background-agent/README.md)。
  - **自定义 ACP** 选择你信任的 CLI，在 **＋ → 电脑操作** 中点 **检测自定义 ACP**。星港会新建临时会话核对 ACP v1、当前模型和权限，不发送模型消息。选用默认或允许编辑模式，CLI 需能确认当前模式可写。更换 CLI、模型或权限后，请重新检测并授权。
  - 星港接收模型提出的单步操作，在本机逐次确认查看和操作。CLI 无需配置电脑操作 MCP。未确认识图能力时只发送控件列表。若 CLI 支持图片输入，可点 **检测识图能力（调用模型 1 次）**，用随机数字测试图验证当前模型。通过后可批准截图、坐标点击、按位置滚动和拖拽。检测不读取桌面。
  - 支持 Codex、Claude Code、Gemini（agy）、混元（CodeBuddy）、Qoder CN 和 Grok 的部分版本与模式。授权前请核对窗口、模型和审批方式。询问模式下，点击、写入、滚动和拖拽需在本机逐次批准。自动批准模式下，伙伴可直接操作。更换伙伴、模型或权限后需重新授权。
- 阅读 [插件指南](docs/zh-CN/plugins.md) 开始开发，欢迎到 [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-%E6%8F%92%E4%BB%B6%E5%88%86%E4%BA%AB) 展示作品，并给插件仓库加上 [`starport-plugin`](https://github.com/topics/starport-plugin) 话题标签。
- 代码插件以本机账号完整权限运行，没有沙箱隔离。安装或更新社区代码插件前须确认该版本。本地导入的单文件插件默认停用，启用前请检查代码。

### 手机伴侣与开发中功能
- **手机直连**：提供 Android 伴侣 APK 及响应式 PWA，通过局域网或自建私网直连电脑端工作台（星港无公共中继服务器）。
- **开发中 / 预览**：自建服务器**群聊**（[群聊与手机文档](docs/zh-CN/collaboration.md)）与隔离**考场**模式目前仍处于开发/实验阶段。

---

## 下载与安装

### 方式一：下载安装包（推荐）

前往 [**GitHub Releases**](https://github.com/dacapo468/StarPort/releases) 下载对应平台版本（桌面包已内置 Node 运行时与核心依赖）：

| 平台 | 安装包 | 当前状态与说明 |
| --- | --- | --- |
| **Windows x64** | `setup.exe` | 正式版 · 未签名，运行前请核对随附 SHA-256 |
| **Linux x64** | `.tar.gz` | 预览版 · 解压后运行 `./install.sh` 安装、升级或卸载 |
| **macOS Apple 芯片 / Intel** | `.zip` | 预览版 · 临时签名、未公证，打开前请核对 SHA-256 |
| **Android** | `.apk` | 手机伴侣 · 局域网或自建私网直连电脑 |

首次使用 Claude 对话或导入历史时会从 npm 自动安装固定版本的 Claude Agent SDK。完整的 SmartScreen / macOS 隐私放行、升级与数据恢复步骤请见 [安装说明](docs/zh-CN/install.md)。

### 方式二：源码启动

需要 **Node.js 24 或更新版本**：

```bash
git clone https://github.com/dacapo468/StarPort.git
cd StarPort
npm ci
npm run launch
```

Windows 也可以直接双击 `Start StarPort.cmd` 启动。

---

## 接入工具

在 **设置 → AI接入** 可自动检测本机已安装的工具或手动指定程序路径。各工具沿用其自身的本机登录与权限体系；调用云端模型时，所需上下文会发送给对应服务商。完整列表以 [src/providers.mjs](src/providers.mjs) 为准。

| 实测状态 | 工具 |
| --- | --- |
| **先前本地走查取得真实回复** | Codex、Claude Code |
| **已内置适配** *（本版未逐家复跑真实账号）* | Antigravity、DeepSeek Harness、Ollama、Grok Build、Kimi Code、Qwen Code、CodeBuddy Code、Qoder CLI、Qoder CLI CN、MiniMax Code、OpenCode、GitHub Copilot CLI、ZCode |
| **ACP 生态扩展** | 支持从公开 [ACP 注册表](https://agentclientprotocol.com) 一键添加或手动接入自定义 ACP CLI（**＋ 添加其他 CLI…**） |

> **Codex 权限说明**：「请求批准」将写入限制在工作区内且默认不联网；「帮我批准」默认联网、写入仍限工作区，额外权限交由 Codex 自动审核；「完全访问权限」取消这些沙盒限制。其他工具使用各自支持的原生权限档位。

---

## 数据、升级与恢复

| 平台 | 默认数据目录 |
| --- | --- |
| **Windows**（安装版） | `%LOCALAPPDATA%\StarPort` |
| **macOS**（安装版） | `~/Library/Application Support/StarPort` |
| **Linux**（安装版） | `${XDG_DATA_HOME:-~/.local/share}/starport` |
| **源码版** | 仓库根目录下的 `.data` |

可通过环境变量 `HARNESS_HUB_DATA` 自定义数据路径。升级时请等待进行中的任务结束后直接覆盖安装；数据结构迁移前会自动备份。恢复备份、导入旧源码数据及卸载步骤详见 [安装说明](docs/zh-CN/install.md)。

---

## 开源协议与致谢

- **代码协议**：[MIT](LICENSE)
- **伙伴角色美术**：非商业同人改编，适用 [CC BY-NC-SA 4.0 或相应上游条款](public/world/CHARACTER-ART-LICENSE.md)
- **第三方声明**：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- **问题反馈与贡献**：请在 [GitHub Issues](https://github.com/dacapo468/StarPort/issues) 提交版本、操作系统、复现步骤与脱敏日志，或查看 [CONTRIBUTING.md](CONTRIBUTING.md)

<div align="center">

*一起，把这里建成家。*

</div>

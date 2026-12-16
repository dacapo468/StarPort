# 工具设置

[English](../provider-preferences.md)

## 导入对话

在侧栏打开「导入对话」，选择来源，预览后勾选对话并指定目标项目。导入会创建独立副本，重复导入同一来源的同一会话会跳过。历史中的工具调用不会重新执行。

- Codex、Claude Code、Antigravity、DeepSeek 沿用原有的历史读取方式。
- Kimi Code、Qwen Code、GitHub Copilot CLI、Grok Build、CodeBuddy Code 和两版 Qoder 从本机日志复制可见文字。单份日志超过 32 MiB 或格式不兼容时可能不会列出。
- Ollama 桌面版（Windows 和 macOS）、OpenCode 和 ZCode CLI 读取本机数据库快照。数据库及配套文件合计上限为 512 MiB。
- MiniMax Code 优先读本机记录，必要时启动 CLI。已添加的自定义 ACP 工具需支持 [会话列表](https://agentclientprotocol.com/protocol/v1/session-list) 和 [历史回放](https://agentclientprotocol.com/protocol/v1/session-setup#loading-sessions)。点「读取列表」后再预览或导入。仅对信任的 CLI 使用此功能。

## 查询剩余用量

在伙伴或档位设置中点击「查询剩余用量」。星港短暂缓存成功结果，点击刷新可重新查询。缺少厂商返回值时不估算余额。

| 渠道 | 数据来源与条件 |
|---|---|
| Codex、Claude Code、Antigravity、DeepSeek | 原工具提供的限额、积分或余额 |
| [Qoder](https://docs.qoder.com/cli/sdk/cost-usage)、[Qoder CN](https://docs.qoder.cn/cli/sdk/cost-usage)、[GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing) | 官方 SDK 使用星港中配置的 CLI。先在对应工具登录，老版本可能需升级 |
| [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code/membership.html) | 需运行支持额度接口的本机 `kimi web`。启动星港时显式提供本机服务令牌 `STARPORT_KIMI_USAGE_TOKEN`。默认端口 58627，可用 `STARPORT_KIMI_USAGE_PORT` 指定。仅连接 127.0.0.1。接口不可用时在原工具输入 `/usage` |
| [MiniMax Code](https://github.com/MiniMax-AI/cli) | 单独安装并登录官方 `mmx`，确认 PATH 可找到它。显示该登录账号的编程套餐，账号可能与 mcode 不同 |
| [ZCode](https://docs.z.ai/devpack/extension/usage-query-plugin) | 仅查智谱个人 GLM Coding Plan。启动星港时设置中国区 `STARPORT_GLM_CODING_PLAN_CN_API_KEY` 或国际区 `STARPORT_GLM_CODING_PLAN_GLOBAL_API_KEY`，二选一。显示该密钥所属套餐 |
| Ollama | 仅显示加载中的模型和本机运行状态 |
| Grok Build、Qwen Code、CodeBuddy Code、OpenCode、自定义 ACP | 暂无星港内的账户额度查询。请在原工具或对应服务商的控制台查看 |

令牌和密钥请仅在启动环境中配置，不要粘贴到对话中或写入项目文件。

## 对话默认设置

每个对话分别记住各工具的模型、思考强度和权限。切换工具、刷新页面或重启星港后，这些设置仍会保留。单独更改权限不会重置已选模型或思考强度。

新对话默认沿用各工具最近选择或使用的权限。默认权限保存在星港的本地数据库中，重启后保留；登录同一厂商账号不会将它们同步到另一台电脑。已有对话继续使用自己的设置。其他对话的模型、思考强度、目标和工作树设置不会带入新对话。

发送第一条消息前，切换多个工具分别做出的选择，会在创建对话时一起保存。导入对话和内部伙伴任务不会更新个人默认权限。原工具仍会检查所选权限模式是否可用，星港不会静默替换为其他模式。

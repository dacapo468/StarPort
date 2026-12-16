# Tool settings

[简体中文](zh-CN/provider-preferences.md)

## Import conversations

Open **Import conversations** in the sidebar. Choose a source, preview the messages, select conversations and pick a destination project. Starport creates independent copies, skips duplicates from the same source and never executes historical tool calls.

- Codex, Claude Code, Antigravity and DeepSeek retain their existing import methods.
- Kimi Code, Qwen Code, GitHub Copilot CLI, Grok Build, CodeBuddy Code and both Qoder editions copy visible text from local logs. Incompatible logs and files larger than 32 MiB may be omitted.
- Ollama Desktop on Windows and macOS, OpenCode and ZCode CLI use local database snapshots. The database and sidecar files together must fit within 512 MiB.
- MiniMax Code prefers local records and can start its CLI when needed. Registered custom ACP tools require [session listing](https://agentclientprotocol.com/protocol/v1/session-list) and [session replay](https://agentclientprotocol.com/protocol/v1/session-setup#loading-sessions). Select **Load conversations** before previewing or importing. Only use trusted CLIs.

## Check remaining usage

Choose **Check remaining usage** in companion or gear settings. Refresh to bypass the short cache. Starport leaves missing values unknown.

| Tool | Requirements and scope |
|---|---|
| Codex, Claude Code, Antigravity, DeepSeek | Limits, credits or balance from the original tool |
| [Qoder](https://docs.qoder.com/cli/sdk/cost-usage), [Qoder CN](https://docs.qoder.cn/cli/sdk/cost-usage), [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing) | Official SDKs use the configured CLI. Sign in there first. Older versions may need an update |
| [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code/membership.html) | Run a compatible local `kimi web` server. Set `STARPORT_KIMI_USAGE_TOKEN` to its local service token before starting Starport. The port defaults to 58627 and can be set with `STARPORT_KIMI_USAGE_PORT`. Only 127.0.0.1 is used. If unsupported, enter `/usage` in Kimi Code |
| [MiniMax Code](https://github.com/MiniMax-AI/cli) | Install the official `mmx` on PATH and sign in. The coding plan belongs to the mmx account, which can differ from the mcode account |
| [ZCode](https://docs.z.ai/devpack/extension/usage-query-plugin) | Personal GLM Coding Plan only. Set exactly one of `STARPORT_GLM_CODING_PLAN_CN_API_KEY` for China or `STARPORT_GLM_CODING_PLAN_GLOBAL_API_KEY` for international accounts. The quota belongs to that key |
| Ollama | Loaded models and local runtime status only |
| Grok Build, Qwen Code, CodeBuddy Code, OpenCode, custom ACP | Check the tool or provider dashboard directly |

Keep tokens and keys in the launch environment. Keep them out of chats and project files.

## Conversation defaults

Each conversation remembers its settings separately for each tool, including model, reasoning effort and permissions. Switching tools, reloading the page or restarting Starport preserves those settings. Changing permissions does not reset the saved model or effort.

New conversations inherit each tool's most recently selected or used permissions. These defaults are stored in Starport's local database and survive restarts; signing in to a model provider does not synchronize them to another computer. Existing conversations keep their own choices. Models, effort, goals and worktrees are not copied from a different conversation.

Choices made for several tools before sending the first message are saved together when the conversation is created. Imported conversations and internal companion tasks do not update personal permission defaults. The underlying tool still checks whether the requested permission mode is available; Starport never silently substitutes a different mode.

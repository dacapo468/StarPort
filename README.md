# StarPort

English · [简体中文](README.zh-CN.md)

StarPort is a local workspace for model tools, project conversations and multi-companion collaboration. Install and sign in to the tools you use with your own accounts.

## Install

Install Node.js 24 or later, then clone this repository or extract the source ZIP. In the project root, run `npm ci` followed by `npm run launch`. On Windows you can also double-click `Start StarPort.cmd`.

When available, download the **Windows x64** setup from [Releases](https://github.com/dacapo468/StarPort/releases) and open StarPort from the Start menu. Setup includes Node, npm and workspace dependencies. The first Claude operation downloads Claude Agent SDK. **macOS arm64/x64 and Linux x64** are previews pending installation and upgrade checks. The macOS payload needs a native build. [Installation guide](docs/install.md) Verify the published SHA-256 before opening unsigned packages.

## Workbench

- First launch offers Clear Sky, Azure, Starport and Deep Space. Change it later in **Settings → General**.
- The left sidebar opens conversations and projects. A project has conversations, folders and tools, memory, a knowledge base and workflows.
- Use **Companions** or the conversation's right sidebar to set gears. A companion can have several gears. Each gear specifies a tool, a model and the reasoning effort the tool supports. Conversations and collaboration seats can select their own gear.
- Open **Workflows** to choose a collaboration template and assign companions. Each run puts delegations and the result in one card. Open **Settings → Memory** for shared memory.
- Click the theme cover in the top bar to open **Little Planet**. Companions you've talked to appear there for lightweight interactions and bond progress.
- Open **Mobile connection** in the sidebar and scan the pairing code after enabling access. Android uses the companion APK. Compatible browsers can use the PWA where the network and browser permit it. Both need a direct route to your computer over a reachable network or private network you configure. StarPort has no public relay.

## Community plugins

Follow the [plugin guide](docs/plugins.md) to build or import a plugin. Share yours in [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-插件分享) on GitHub Discussions and add the [`starport-plugin`](https://github.com/topics/starport-plugin) topic to your plugin repository. Plugins run with your local account’s permissions. Review the code before enabling one.

## Tool connections

**Settings → Connections & data** discovers installed tools and lets you set their executable paths. Connection status reflects a real call on the selected setup. The adapter list comes from [src/providers.mjs](src/providers.mjs).

| Verification | Tools |
| --- | --- |
| Real replies in earlier local checks | Codex, Claude Code |
| Available adapters, fresh signed-in check pending for this candidate | Antigravity, DeepSeek Harness, Ollama, Grok Build, Kimi Code, Qwen Code, CodeBuddy Code, Qoder CLI, Qoder CLI CN, MiniMax Code, OpenCode, GitHub Copilot CLI, ZCode |

Codex **Ask for approval** restricts writes to the workspace and starts with network access off. **Help me approve** enables network access by default, retains the workspace write boundary and sends escalations to Codex auto-review. **Full access** removes those sandbox limits. Other tools expose their own permission modes.

## Data and recovery

Installed builds store data in `%LOCALAPPDATA%/StarPort` on Windows, `~/Library/Application Support/StarPort` on macOS or `${XDG_DATA_HOME:-~/.local/share}/starport` on Linux. Source builds default to `.data`. `HARNESS_HUB_DATA` overrides the location. Install upgrades after current tasks finish. StarPort backs up persistent data before a schema migration. The [installation guide](docs/install.md) covers backup recovery, old source data import and uninstall.

Report problems at [GitHub Issues](https://github.com/dacapo468/StarPort/issues) with your version, OS, steps and redacted log excerpts. Code is [MIT](LICENSE). Companion character art is noncommercial under [CC BY-NC-SA and the applicable upstream terms](public/world/CHARACTER-ART-LICENSE.md). See [third-party notices](THIRD_PARTY_NOTICES.md).

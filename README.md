<div align="center">

<img src="public/mobile/icon-192.png" alt="StarPort" width="84" />

# StarPort

**All your AI, under one roof.**

An open-source, local-first desktop workspace where AI companions from different coding CLIs share context, work together, and come home to Little Planet.

English · [简体中文](README.zh-CN.md)

[Download Releases](https://github.com/dacapo468/StarPort/releases) · [Plugin Showcase](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-%E6%8F%92%E4%BB%B6%E5%88%86%E4%BA%AB) · [Plugin Guide](docs/plugins.md) · [Install Guide](docs/install.md)

<br />

<img src="docs/screenshots/workbench-collab-en.png" alt="StarPort Workbench — Multi-vendor collaboration" width="100%" />

*Gemini, ChatGPT, DeepSeek, and Claude collaborating in one local workspace with shared context.*

</div>

---

## Why StarPort

SOTA changes every month. Jumping between separate CLI tools traps your chat history, personal preferences, and project context in silos — and forces you to pick a single model per task.

StarPort keeps your conversations, shared memory, and workflows **local on your machine** (SQLite), connects to the AI CLIs you already use with your own accounts and plans (where each provider's terms allow), and lets different models collaborate side by side.

---

## Key Features

### Switch Providers Mid-Thread, Keep Everything Local
- **Seamless switching**: Continue the exact same conversation across Codex, Claude Code, Antigravity (Gemini), DeepSeek Harness, Ollama, and 10+ other CLIs without re-explaining your project.
- **Bring your existing history**: Import conversations directly from Codex, Claude Code, Antigravity, DeepSeek, Kimi Code, Qwen Code, OpenCode, or GitHub Copilot CLI.
- **Per-companion presets**: Configure multiple presets (tool, model, reasoning effort) per companion and pick them independently for each chat or collaboration seat.

### Cross-Vendor Collaboration Architectures
Different models shine at different jobs. Assign any companion and preset to any seat, inspect every step in one collapsible card, or build and import/export your own JSON templates. Five architectures ship out of the box:

| Architecture | Engine | How it works |
| --- | --- | --- |
| **Erwin & Levi** | Orchestrate | A lead plans, delegates, and verifies while a dedicated worker executes. |
| **Scout, aim, fire!** | Orchestrate | A commander orchestrates optional Research, Builder, and Second-Brain Audit seats. |
| **All hands! Let's roll!** | Swarm | A coordinator dispatches parallel Action Seats in isolated workspaces with `@mentions` on a shared board and an Independent Verifier before merge. |
| **Let's talk it through** | Council | Multiple panelists draft independently and peer-review anonymously by default, then a host synthesizes consensus and dissents. |
| **Let's check it out** | Review | Independent blind reviewers check code, proofs, or drafts for gaps and counterexamples, returning work for revision if needed. |

### Local Shared Memory & Workspace Ergonomics
- **Shared memory with human review**: Global and per-folder project memories live locally in SQLite (FTS5). Model proposals stay as **candidates** until you approve them; explicit personal preferences and project requirements are managed separately. See [Shared memory](docs/shared-memory.md).
- **Account-free device sync**: Opt in to sync your personal memory space across computers using your own synced folder — no StarPort account or hosted server required. See [Personal memory sync](docs/memory-sync.md).
- **Prompt snippets & quick input**: Save reusable named prompts and insert them into the composer in one click.
- **Built-in desktop tools**: Four themes (**Clear Sky**, **Azure**, **Starport**, **Deep Space**), PDF preview and a music player.
- **Custom themes**: Try a theme in your chat or edit it in Theme Studio. Type `/theme` with a description or attach a reference image to create a theme in chat.
- **Prompt enhancement and dictation**: Review a suggested rewrite before sending. Install Offline Dictation from Workshop, then download its runtime and model once or [supply the original archives offline](docs/voice-input.md).
- **TeX links**: Install the LaTeX editor plugin to open `.tex` links in Starport at the referenced line. The system default app can still open them.

### Little Planet — A Home for Your Companions
Companions you talk with move into **Little Planet** — a shared virtual space with daily interactions, mini-games, growing bond levels, animated memories, and a live desk clock synced with the workbench Focus Timer. The world is open to extend through plugins so you and your companions can keep adding new objects and interactions together.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/little-planet-day.jpg" alt="Little Planet — Daytime living room" /></td>
    <td width="50%"><img src="docs/screenshots/little-planet-night.jpg" alt="Little Planet — Moonlit ocean window" /></td>
  </tr>
</table>

### Workshop
- Built on Cordis (`ctx.effect`) for hot-reload, failure fallback, and clean uninstall.
- Open **Plugins** in the sidebar to toggle or uninstall installed plugins and import local `.mjs` files. **Browse plugins in Workshop** takes you straight to the plugin category. Open **Workshop** in the sidebar to search and filter all types of content.
- Setup includes this release’s original default portraits and Little Planet scenes. Browse all 35 thumbnails and install six optional official plugins offline. Download any of the 25 optional portraits from Workshop to use it.
- **Computer Use (Windows x64)** runs in one authorized window or Edge or Chrome tab. Open **+ → Computer Use** in a local chat. Connect a browser tab or download MaaFramework (about 85 MB) for desktop apps. Supported windows can stay covered or [minimized](docs/plugins.md#computer-use-with-maaframework) while the agent clicks, types, scrolls, selects ranges and uses supported keys. You can grant text access, editing and temporary restore separately. **Emergency stop** revokes access. Window contents can reach your provider and client history. See the [standalone MCP service and skill](apps/background-agent/README.md).
  - **Custom ACP** Select a CLI you trust and choose **+ → Computer Use → Check custom ACP**. Starport opens a temporary session to verify ACP v1, the active model and a writable mode such as Default or Accept Edits. This check sends no model prompt. Check again and authorize the window after changing the CLI, model or permissions.
  - The model proposes one action at a time. You approve each inspection and action locally. No desktop MCP configuration is needed. Until vision support is confirmed, the CLI receives only window controls. For a CLI that accepts images, **Test vision (one model request)** sends a picture of random digits without reading the desktop. Passing the test enables screenshots, coordinate clicks, scrolling by position and dragging with your approval.
  - Available with supported versions and modes of Codex, Claude Code, Gemini (agy), Hunyuan (CodeBuddy), Qoder CN and Grok. Check the window, model and approval policy before granting access. Ask mode prompts locally for each click, write, scroll and drag. Auto-approval allows direct actions. Changing companions, models or permissions requires a new grant.
- Start with the [Plugin Guide](docs/plugins.md), share yours in [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-%E6%8F%92%E4%BB%B6%E5%88%86%E4%BA%AB), and tag your repo with [`starport-plugin`](https://github.com/topics/starport-plugin).
- Code plugins run with your local account's full privileges, without a sandbox. Confirm the exact version before installing or updating community code. Local `.mjs` imports stay disabled until you review and enable them.

### Mobile Companion & Features in Development
- **Mobile direct connect**: Pair the Android companion APK or a compatible mobile browser PWA directly to your computer over LAN or your own private network (StarPort has no public relay).
- **In development**: Self-hosted **Group chat** ([docs/collaboration.md](docs/collaboration.md)) and isolated **Exam mode** are currently experimental / under active development.

---

## Download & Quick Start

### Option 1: Prebuilt Packages (Recommended)

Download from [**GitHub Releases**](https://github.com/dacapo468/StarPort/releases) (bundles Node runtime and core dependencies):

| Platform | Package | Status & Notes |
| --- | --- | --- |
| **Windows x64** | `setup.exe` | Ready · Unsigned installer — verify SHA-256 before running |
| **Linux x64** | `.tar.gz` | Preview · Install/upgrade/uninstall via `./install.sh` |
| **macOS Apple Silicon / Intel** | `.zip` | Preview · Ad-hoc signed, not notarized — verify SHA-256 |
| **Android** | `.apk` | Mobile companion · Direct LAN / private-network connection |

The first Claude conversation or history import downloads the pinned Claude Agent SDK from npm. Full setup, SmartScreen / Gatekeeper notes, and upgrade/recovery steps are in the [Installation Guide](docs/install.md).

### Option 2: Run from Source

Requires **Node.js 24 or later**:

```bash
git clone https://github.com/dacapo468/StarPort.git
cd StarPort
npm ci
npm run launch
```

On Windows, you can also double-click `Start StarPort.cmd`.

---

## Supported AI Tools

Open **Settings → AI access** to detect installed CLIs or set executable paths. Each tool uses its own local login and permission model; when calling cloud models, the context needed for that request is sent to the selected provider. Full adapter definitions live in [src/providers.mjs](src/providers.mjs).

| Status | Tools |
| --- | --- |
| **Verified with real replies in local checks** | Codex, Claude Code |
| **Built-in adapters** *(fresh signed-in check pending per release)* | Antigravity, DeepSeek Harness, Ollama, Grok Build, Kimi Code, Qwen Code, CodeBuddy Code, Qoder CLI, Qoder CLI CN, MiniMax Code, OpenCode, GitHub Copilot CLI, ZCode |
| **Extensible via ACP** | One-click additions from the [ACP Agent Registry](https://agentclientprotocol.com) or custom ACP CLIs (**+ Add other CLI…**) |

> **Codex permission modes**: **Ask for approval** restricts writes to the workspace with network access off by default. **Help me approve** enables network access by default, keeps the workspace write boundary, and routes escalations to Codex auto-review. **Full access** removes those sandbox limits. Other tools expose their own native permission modes.

---

## Data, Upgrades & Recovery

| Platform | User Data Directory |
| --- | --- |
| **Windows** (installed) | `%LOCALAPPDATA%\StarPort` |
| **macOS** (installed) | `~/Library/Application Support/StarPort` |
| **Linux** (installed) | `${XDG_DATA_HOME:-~/.local/share}/starport` |
| **Source checkout** | `.data` inside the repository |

Set `HARNESS_HUB_DATA` to override the data directory. Wait for active tasks to finish before upgrading in place; StarPort automatically backs up persistent data before schema migrations. See [Installation Guide](docs/install.md) for backup restore, importing older source data, and uninstall steps.

---

## License & Credits

- **Code**: [MIT License](LICENSE).
- **Companion character art**: Non-commercial fan adaptation under [CC BY-NC-SA 4.0 or applicable upstream terms](public/world/CHARACTER-ART-LICENSE.md).
- **Third-party notices**: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Feedback & contributions**: Open a [GitHub Issue](https://github.com/dacapo468/StarPort/issues) (with version, OS, repro steps, and redacted logs) or see [CONTRIBUTING.md](CONTRIBUTING.md).

<div align="center">

*A home we build together.*

</div>

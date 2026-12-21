# Workshop and plugins

English · [简体中文](zh-CN/plugins.md)

## Browse, install, and update

Open **Workshop** in the sidebar to browse all categories. To see just plugins, choose **Plugins → Browse plugins in Workshop**. Combine search with source and type filters. The source filter offers **Official**, **Community**, **Installed**, and **Updates available**. Types include plugins, collaboration workflows, companion packs, player packs, portraits, and Small Planet art. Select an item's name to see its details, version, and **Discussion** link. Choose **Install**, **Download**, or **Update** on the item.

StarPort includes signed plugin archives. Select **Install** to add Citation Check, Focus Timer, Microsoft Edge and Video Captions, LaTeX Editor, Computer Use, or Offline dictation. The workbench, Little Planet, saved prompts, and music player remain core features. **Computer Use** is enabled when first installed from Workshop. Download the driver and authorize a window before using it. If you switch off the plugin, reinstalling it preserves that choice.

After installing **LaTeX Editor**, select the TeX icon in the chat toolbar. This also works in a new chat. If the chat has no working folder, choose one and then select your main `.tex` file. Canceling folder selection keeps your draft without creating a conversation.

When the online catalog is unavailable, you can browse a cached catalog or the one included with the app. Online downloads use GitHub by default and require no account. If a separate mirror is configured, **Auto** reuses a working source and falls back to the other source on failure. Choose **Refresh catalog** to check for new listings.

### Dictation

Click the microphone in the composer to install offline dictation and the recognition model. Smart cleanup runs locally by default once setup finishes. Choose the dictation mode and cleanup model under **Settings → General → Dictation settings**. The Windows desktop app also supports a global shortcut. See [dictation settings, privacy and offline setup](voice-input.md).

### Computer Use with MaaFramework

On Windows x64, enable **Computer Use** and select **+ → Computer Use → Download driver** in a local chat. StarPort fetches the runtime separately from the [official MaaFramework 6.0.0 release](https://github.com/MaaXYZ/MaaFramework/releases/tag/v6.0.0) (about 85 MB) and verifies the archive and DLL hashes. The old Cua driver stays on disk and is no longer started. Review the companion, model and permissions before selecting a window. **Emergency stop** interrupts work and revokes access. It cannot undo messages already sent.

- **Covered or minimized windows** can stay in that state. The default minimized path uses controls and layout coordinates without requesting a screenshot. A separate compatibility option allows a desktop window to be briefly restored with zero opacity and then minimized again. The app can receive restore and resize events. Elevated apps, games, per-pixel layered windows and custom-drawn views may be unsupported.
- **Edge and Chrome** use the extension directory shown in the panel. Load it as an unpacked extension and enter the local pairing code on the page to authorize. Switching tabs disconnects by default. An opt-in at pairing lets you switch to another tab while the original page stays connected. The browser can remain minimized. The page uses its existing session and may receive focus and visibility events. Pair again after a reload, navigation, freeze, close or disconnection. The browser path works without the desktop runtime.
- **Windows controls** support a subset of Win32, WinForms, WPF and Qt. Use the available actions to click, toggle, select list items, adjust sliders or press a listed key. Scroll 1 to 10 steps at a time. Positive steps move up or right, negative steps move down or left. Drag within a supported native control for 100 to 1,200 ms. Inspect after each action. Apps can ignore messages. StarPort never retries with the physical mouse.
- **Office** supports selecting Word text and Excel ranges by visible points. Excel also supports visible A1 references. Text entry uses Office interfaces for eligible short documents and single plain-text cells. It does not evaluate formulas. Replacing a Word body affects the entire eligible body.
- **Text access** defaults to filling empty targets. Reading a few plain fields and visible Office text requires a separate grant. Editing existing text requires its own grant and an exact match with the original value. Input and result are each limited to 1,800 UTF-16 units. A basic grant can still expose screenshots and control labels. Avoid sensitive windows and review your client's history policy.

A [standalone MCP server and optional skill](../apps/background-agent/README.md) can also run independently of StarPort.

To use a trusted compatible build, set `STARPORT_MAA_DIR` before launching StarPort. Use an absolute path to the directory containing `MaaFramework.dll`, `MaaWin32ControlUnit.dll` and their dependencies (Windows x64, compatible 6.x ABI). Custom builds run native code and do not need to match the official hashes. Driver cleanup leaves that directory intact. The model provider may receive window contents. See [third-party notices](../THIRD_PARTY_NOTICES.md).

### Operating a window with DeepSeek Harness

On Windows x64, install and enable **Computer Use** in StarPort. Choose a DeepSeek provider and model, then select **+ → Computer Use** in a local chat and authorize one window. StarPort loads the tools into the DSH process for that turn. No separate DSH installation step or configuration change is needed.

StarPort checks the installed program's capabilities again after DSH updates. If it cannot verify the main agent, model, or permissions, computer use pauses and ordinary chat stays available. Read-only mode disables computer use. The default workspace-write mode asks before each modifying action. Full access executes these actions directly. Both respect the selected window and text permissions.

Image-capable models can receive window screenshots. Controls-only mode sends control information without a screenshot. **Emergency stop** stops the operation and revokes access. After revocation, StarPort continues from the redacted chat history. DSH may retain screenshots and tool arguments in its own history.

### Trust and permissions

- StarPort verifies the catalog signature, the official package entry signature, and the download's SHA-256 checksum. It also checks the package manifest and its files. A failed check blocks installation.
- Only manually reviewed community code plugins appear in Workshop. Each installation or update displays **This plugin runs with the full permissions of your local account** and asks you to confirm the current version and checksum. A changed listing requires fresh confirmation. Code runs in the StarPort server process. It can access files, conversations, and credentials available to the local account, make network requests, or start processes. Review and signing cannot limit code permissions. StarPort currently has no plugin code sandbox.
- Data packs import only the data allowed for their type. See [Data pack formats](#data-pack-formats) for the boundaries of collaboration workflows, companion packs, player packs, and portraits.

### Toggles, uninstalling, and on-demand downloads

Use **Plugins** in the sidebar or **Settings → Plugins** to toggle installed plugins and import local ones. Disabling a plugin stops it and keeps its installed files. Choose **Uninstall** here or in Workshop details to remove a package while keeping local settings and user data. Uninstalling a collaboration workflow or companion pack deactivates its contents and keeps existing references and edits for reinstallation. If an update fails, StarPort attempts to keep the previous version.

When upgrading in place from Windows releases 0.3.0 through 0.3.5, setup verifies and copies existing official plugins and artwork locally. It preserves toggles, activations and current portraits. Missing or changed required code or images stop setup before replacement. Back up any custom files, repair the installation using its original release, then upgrade again. Selecting the data removal option during uninstall deletes local settings and installed packages.

To reuse verified files, set the source to **Auto** and use the [separate offline download directory](install.md#windows-x64). Refresh checks online catalogs for updates before falling back to the local directory.

This release includes the original transparent PNGs for its ten default portraits and thumbnails for all 35 portraits. Open an alternate portrait for a temporary high-resolution preview, then choose **Download & set**. In companion settings, the selected portrait downloads when you save. Choose **Remove local files** to free space. Removing the active portrait restores this release’s default. Mobile and remote clients can view thumbnails and downloaded portraits. Little Planet includes scene and character art. Companions move in after their first successful conversation.

## Package and submit a listing

Work from a StarPort source checkout that includes the Workshop packer. Use Node.js 24 or newer with the project dependencies installed. Put the following `workshop-package.json` and the `reply-style.mjs` from [Write a plugin](#write-a-plugin) in `reply-style/`. This is a local example.

```json
{
  "id": "reply-style",
  "version": "1.0.0",
  "type": "plugin",
  "engine": ">=0.4.0 <0.6.0",
  "entry": "reply-style.mjs",
  "capabilities": [],
  "dependencies": {},
  "files": ["reply-style.mjs"]
}
```

```sh
npm run workshop:pack -- ./reply-style ./reply-style-1.0.0.zip
```

Use 1–41 lowercase letters, digits, and hyphens for `id`, starting with a letter or digit. Avoid core and official package IDs. Use a semantic `version` and a compatible StarPort version range for `engine`. List each relative file path, including the entry and the assets it uses. A code entry must be an `.mjs` module that exports a `name` matching the package ID and an `apply(ctx)` function. The packer writes the ZIP with `starport.json` and prints listing fields, including the byte count and the ZIP and manifest SHA-256 checksums. The output ZIP must be a new file. Bump the package version when changing its files.

1. Create a GitHub Release in your own repository and attach the ZIP as a release asset. Provide reviewable source, the StarPort version you tested, and a description of any files the code reads or writes, services it contacts, and data it sends.
2. Start with the JSON printed by the packer. Add `title`, `titleEn`, `description`, `descriptionEn`, `author`, `license`, `url`, and `discussion`. Use plain text for titles, descriptions, and credits. Use the versioned ZIP release download URL and a public GitHub Discussions topic or category URL.
3. Open a pull request to the Workshop index repository [dacapo468/StarPort-Workshop](https://github.com/dacapo468/StarPort-Workshop) with only the `community/<id>.json` metadata file. The maintainers handle validation, review, and signing. Official portraits and Little Planet art are distributed separately through [dacapo468/StarPort-Art](https://github.com/dacapo468/StarPort-Art), with the original license and credits preserved in each pack.

### Data pack formats

You can submit the following four kinds of community data pack. Data packs carry no executable code and grant no tool permissions. Share only public text and images. Before publishing, remove local paths, accounts, credentials, conversation history, private memories, and personal information or metadata in images.

| Type | Allowed content |
| --- | --- |
| Collaboration workflow `workflow` | A JSON template in the `starport-collaboration` format with seats, prompts, links, and execution policy. Seats can suggest only read-only access. Users choose companions and gears locally. |
| Companion pack `companion` | A `starport-workshop-companions` v1 JSON entry with names, personas, roles, and optional avatars and portraits. StarPort assigns local IDs, and users choose model gears. |
| Player pack `player` | A `starport-workshop-player` v1 JSON entry with an appearance name and idle and seated images, plus an optional avatar. It adds a Little Planet player appearance. |
| Portrait `portrait` | One static PNG or WebP with optional license and credit text. Set `target.companion` to the intended companion, such as `default_chatgpt`. Community entries cannot set official defaults or official file names. |

For the first three types, put the entry JSON and necessary static PNG or WebP images at the ZIP root. Reference each image from the entry. Set `capabilities: []` and `dependencies: {}` and omit `target`. Little Planet scene artwork (`world`) is official only.

## Import a single `.mjs` plugin

On the computer running StarPort, open **Settings → Plugins → Manage plugins** and choose **Import plugin**. Select a UTF-8 `.mjs` file up to 1 MiB and confirm the import. StarPort saves the module in `user-plugins` under its data directory and leaves it disabled. Enable the plugin in the list and confirm code execution the first time. Use **Open plugin folder** to find the installed file.

Import copies only the selected module. Supply any dependencies or static assets it needs separately. The plugin folder belongs to the [StarPort data directory](install.md), outside the application files. You can also place an `.mjs` file there manually and reload to discover it.

**Enable only code you trust and have reviewed, including its imports.** A plugin runs in the StarPort server process with the local account's permissions. It can read or change accessible files, conversations and credentials, make network requests, and start processes. It can send local data elsewhere. Browser modules served by plugins run in the StarPort page and can access its data and APIs. Plugin API restrictions limit registrations only. StarPort provides no sandbox for plugin code.

### Write a plugin

Save this file as `reply-style.mjs`. After import and activation, a new conversation turn that uses StarPort's prompt extensions will include the reply style guidance.

```js
export const name = 'reply-style';
export const meta = {
  title: 'Reply style',
  description: 'Adds a short writing preference to conversation prompts.'
};
export const inject = ['prompts'];

export function apply(ctx) {
  ctx.effect(() => ctx.prompts.add(({ desk }) =>
    desk ? '' : '\n\nUse short paragraphs and define uncommon abbreviations.\n'
  ));
}
```

The file stem is the plugin ID and must match `^[a-z0-9][a-z0-9-]{0,40}$`. Export `apply(ctx)` and declare the services you use in `inject`. You can omit `name` or set it to the ID. Use optional `meta.title` and `meta.description` for the plugin list. `meta.optional` and `meta.defaultEnabled` apply only to official plugins.

| Service | Use |
| --- | --- |
| `ctx.prompts.add(fn)` | Add text to a turn. The callback receives `{ chat, resumed, desk }` and can return a string or a promise of a string. Return `''` to skip the turn. |
| `ctx.routes.add(path, handler)` | Register a Hub-authenticated endpoint under `/api/user-plugins/<id>/`. The handler receives `(method, read, request)`. Use `await read()` for a JSON request body and return `{ status, data }` for JSON or `{ status, body, headers }` for other content. |
| `ctx.ui.register({ id, title, slots, staticDir })` | Register UI under your own ID. Use an absolute `staticDir` for assets and entries such as `{ slot: 'chat-toolbar', entry: '/plugins/reply-style/toolbar.js' }`. |
| `ctx.pluginDataDir(name)` | Get or create a persistent directory under `plugins` in StarPort's data directory. Use the plugin ID as the name. |
| `ctx.broadcast(event, data)` | Send an event to connected clients. |
| `ctx.ai.listTargets()` and `ctx.ai.runOnce(options)` | Discover available tools and companion gears or run a one-off prompt with a selected `provider` or `companionId` and optional `gearId`. The result includes `text`. |

The available slots are `chat-toolbar`, `latex-toolbar`, `world-toolbar`, `composer-menu`, and `before-send`. A browser entry exports `mount(container, api)`. Return a cleanup function or use `api.onDispose(fn)`. In a composer slot use `api.registerMenuItem` or `api.registerBeforeSend` as appropriate. Use `api.onServerEvent(fn)` to subscribe to server events.

Register routes, UI, and prompt callbacks with `ctx.effect(() => registration())` so StarPort calls the returned cleanup function when the plugin stops. Use the same pattern for your own timers, listeners, and resources.

### Reload and uninstall

Edit the installed `.mjs` file and choose **Reload plugins** under **Settings → Plugins → Manage plugins**. Reloading an enabled plugin executes its updated code. Edit and reload only files you trust. Check the plugin list for errors and the browser developer console for UI errors. The server reloads the entry module in place and attempts to keep the previous version running if the new version fails. Restart StarPort after changing modules imported by the entry file because Node caches them.

Disable a plugin to stop it while keeping its code available. Uninstall it to remove its module while retaining its data directory. You can reimport a saved copy with the same ID and enable it again. Disabling or uninstalling a plugin runs registered cleanup and leaves any other changes already made by its code in place.

### Share a single-file plugin

Add the [`starport-plugin`](https://github.com/topics/starport-plugin) topic to your plugin’s GitHub repository. Then post in [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-插件分享) on GitHub Discussions. Tell people what the plugin does and include the following details.

- Link to the source and the release you tested. Specify the StarPort version and operating system you used.
- Name the `.mjs` file to import and explain how to install any dependencies or assets.
- Describe the files the plugin reads or writes, the services it contacts and any data it sends.

Anyone can share a plugin. A post or topic tag does not imply a StarPort review. Check the code and its dependencies before enabling it.

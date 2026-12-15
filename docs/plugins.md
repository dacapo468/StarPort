# User plugins

English · [简体中文](zh-CN/plugins.md)

On the computer running StarPort, open **Settings → Plugins** and choose **Import plugin**. Select a UTF-8 `.mjs` file up to 1 MiB and confirm the import. StarPort saves the module in `user-plugins` under its data directory and leaves it disabled. Enable the plugin in the list and confirm code execution the first time. Use **Open plugin folder** to find the installed file.

Import copies only the selected module. Supply any dependencies or static assets it needs separately. The plugin folder belongs to the [StarPort data directory](install.md), outside the application files. You can also place an `.mjs` file there manually and reload to discover it.

**Enable only code you trust and have reviewed, including its imports.** A plugin runs in the StarPort server process with the local account's permissions. It can read or change accessible files, conversations and credentials, make network requests, and start processes. It can send local data elsewhere. Browser modules served by plugins run in the StarPort page and can access its data and APIs. Plugin API restrictions limit registrations only. StarPort provides no sandbox for plugin code.

## Write a plugin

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

## Reload and uninstall

Edit the installed `.mjs` file and reload through **Settings → Plugins**. Reloading an enabled plugin executes its updated code. Edit and reload only files you trust. Check the plugin list for errors and the browser developer console for UI errors. The server reloads the entry module in place and attempts to keep the previous version running if the new version fails. Restart StarPort after changing modules imported by the entry file because Node caches them.

Disable a plugin to stop it while keeping its code available. Uninstall it to remove its module while retaining its data directory. You can reimport a saved copy with the same ID and enable it again. Disabling or uninstalling a plugin runs registered cleanup and leaves any other changes already made by its code in place.

## Share a plugin

Add the [`starport-plugin`](https://github.com/topics/starport-plugin) topic to your plugin’s GitHub repository. Then post in [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-插件分享) on GitHub Discussions. Tell people what the plugin does and include the following details.

- Link to the source and the release you tested. Specify the StarPort version and operating system you used.
- Name the `.mjs` file to import and explain how to install any dependencies or assets.
- Describe the files the plugin reads or writes, the services it contacts and any data it sends.

Anyone can share a plugin. A post or topic tag does not imply a StarPort review. Check the code and its dependencies before enabling it.

# 用户插件

[English](../plugins.md) · 简体中文

在运行星港的电脑上，打开**设置 → 插件**，选择**导入插件**。选择不超过 1 MiB 的 UTF-8 `.mjs` 文件，并确认导入。星港会将模块保存到数据目录下的 `user-plugins`，导入后默认停用。在列表里启用插件时，首次需要确认执行代码。使用**打开插件文件夹**可找到安装后的文件。

导入只复制选中的模块文件。插件所需的依赖或静态资源需要另外提供。插件文件夹位于[星港数据目录](install.md)，与应用文件分开。也可以手动将 `.mjs` 文件放入该文件夹，再重新加载以发现插件。

**只启用你信任并已审阅的代码，包括它导入的模块。** 插件在星港服务进程中以本机账号的权限运行，可读取或修改该账号可访问的文件、对话和凭据，发起网络请求或启动进程，也可将本机数据发送到其他位置。插件提供的浏览器模块在星港页面内运行，可访问页面数据和 API。插件 API 的限制只约束注册操作。星港没有为插件代码提供沙箱。

## 编写插件

将以下代码保存为 `reply-style.mjs`。导入并启用后，使用星港提示词扩展的新对话回合会加入这条回复风格说明。

```js
export const name = 'reply-style';
export const meta = {
  title: '回复风格',
  description: '在对话提示词中加入简短的写作偏好。'
};
export const inject = ['prompts'];

export function apply(ctx) {
  ctx.effect(() => ctx.prompts.add(({ desk }) =>
    desk ? '' : '\n\n请使用简短的段落，并解释不常见的缩写。\n'
  ));
}
```

文件名去掉扩展名后就是插件 ID，必须匹配 `^[a-z0-9][a-z0-9-]{0,40}$`。导出 `apply(ctx)`，在 `inject` 中声明所用的服务。`name` 可省略，填写时须与 ID 相同。可选的 `meta.title` 和 `meta.description` 显示在插件列表。`meta.optional` 和 `meta.defaultEnabled` 仅适用于官方插件。

| 服务 | 用法 |
| --- | --- |
| `ctx.prompts.add(fn)` | 为对话回合补充文本。回调收到 `{ chat, resumed, desk }`，可返回字符串或解析为字符串的 Promise。返回 `''` 跳过该回合。 |
| `ctx.routes.add(path, handler)` | 在 `/api/user-plugins/<id>/` 下注册使用星港鉴权的接口。处理函数收到 `(method, read, request)`，用 `await read()` 读取 JSON 请求体，返回 `{ status, data }` 生成 JSON 响应，或返回 `{ status, body, headers }` 发送其他内容。 |
| `ctx.ui.register({ id, title, slots, staticDir })` | 为自身 ID 注册界面。静态资源目录 `staticDir` 须用绝对路径，入口可写成 `{ slot: 'chat-toolbar', entry: '/plugins/reply-style/toolbar.js' }`。 |
| `ctx.pluginDataDir(name)` | 获取或创建星港数据目录下 `plugins` 内的持久化目录。用插件 ID 作为目录名。 |
| `ctx.broadcast(event, data)` | 向已连接的客户端发送事件。 |
| `ctx.ai.listTargets()` 和 `ctx.ai.runOnce(options)` | 查询可用工具和伙伴档位，或通过 `provider` 选择工具运行一次提示词，也可用 `companionId` 和可选的 `gearId`。结果包含 `text`。 |

可用插槽有 `chat-toolbar`、`latex-toolbar`、`world-toolbar`、`composer-menu` 和 `before-send`。浏览器入口导出 `mount(container, api)`，可返回清理函数或使用 `api.onDispose(fn)`。在输入区插槽中可按需使用 `api.registerMenuItem` 或 `api.registerBeforeSend`。通过 `api.onServerEvent(fn)` 可订阅服务端事件。

用 `ctx.effect(() => registration())` 注册路由、界面和提示词回调。插件停止时，星港会调用注册操作返回的清理函数。插件自己的定时器、监听器和其他资源也可用同样的方式清理。

## 重新加载和卸载

编辑安装后的 `.mjs` 文件，然后在**设置 → 插件**中重新加载。重新加载已启用的插件会执行更新后的代码。请只编辑并重新加载自己信任的文件。在插件列表查看加载错误，在浏览器开发者工具的控制台查看界面错误。服务会就地重新加载入口模块，新版本加载失败时会尝试保留之前运行的版本。Node 会缓存入口导入的模块，修改这些模块后需要重启星港。

停用插件会停止运行并保留代码。卸载插件会移除模块文件并保留插件数据目录。可重新导入同一 ID 的备份文件并启用。停用和卸载会调用已注册的清理函数，代码已造成的其他改动会保留。

## 分享插件

给你的 GitHub 插件仓库加上 [`starport-plugin`](https://github.com/topics/starport-plugin) 话题标签，方便大家找到。欢迎到 [Plugin Showcase · 插件分享](https://github.com/dacapo468/StarPort/discussions/categories/plugin-showcase-插件分享) 发帖，介绍插件能做什么。建议附上以下信息。

- 源码和测试过的版本链接，以及测试时使用的星港版本和操作系统。
- 要导入的 `.mjs` 文件名，以及额外依赖或资源的安装方法。
- 插件会读写哪些文件、连接哪些服务、发送哪些数据。

任何人都可以分享插件。帖子和话题标签不代表星港已审核代码。启用前请检查插件及其依赖。

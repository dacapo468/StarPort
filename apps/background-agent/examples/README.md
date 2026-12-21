# Windows 后台操作示例

`Local-Agent` 从终端接收中文任务，调用本机 Ollama 模型。`Desktop-Practice` 提供可独立打分的 WinForms 窗口和一个只操作这扇练习窗的模型客户端。二者使用同级的 `BackgroundAgent`，默认面板逐次确认。示例不打进单独导出的服务源码。

## 从星港仓库导出

自行开发 Electron 应用时，还可以选择 [Electron 最小化控件示例](Electron-OptIn/README.md)。它需要应用主动接入并由用户开启。普通窗口和网页无需安装它。

在仓库根目录执行以下命令。目标必须是一个新目录。导出命令不会安装依赖、配置模型或运行示例。

```powershell
node apps/background-agent/examples/assemble.mjs .\BackgroundKit
Set-Location .\BackgroundKit\BackgroundAgent
npm ci --ignore-scripts --omit=dev
Set-Location ..
node --test .\Local-Agent\Actions.test.mjs .\Desktop-Practice\LocalAgent.test.mjs
```

使用 Node.js 24.2 或以上版本。在 Windows x64 上可用 `node .\Local-Agent\Task.mjs` 输入指令，或用 `node .\Desktop-Practice\LocalAgent.mjs` 跑本机模型练习。若仅用控件，可改用 `node .\Local-Agent\Task.mjs --controls-only` 或便携版的 `Local-Agent\Controls.cmd`，不会取图或使用坐标。模型客户端需要本机 Ollama 已安装 `qwen3.5:4b`，不会自动下载。手动练习窗 `Desktop-Practice\Start.cmd` 无需模型。

便携版的模型启动脚本要求同级 `BackgroundAgent\runtime\node.exe`。从源码运行时请用上面的 Node 命令。若已有同版本的完整便携包，可以直接使用包内的 `BackgroundAgent` 目录，保留示例与服务并排的结构。

[本机指令说明](Local-Agent/README.md) · [桌面练习说明](Desktop-Practice/README.md) · [MCP 接入说明](../README.md)

# 让自己开发的 Electron 窗口在最小化后继续提供控件

这是 Windows 端的可选接入示例。适用于你维护的 Electron 应用，且用户明确点击了启用按钮。普通第三方软件不会加载这两个文件。请保留原来的沙箱和页面隔离设置。

## 接入

把 `live.cjs` 和 `preload.cjs` 放入你的应用。以下代码在 Electron 主进程的 `app.whenReady()` 后运行，`index.html` 必须是随应用交付的可信本地文件。示例使用一个固定标题的独立窗口。已有预加载脚本时，将 `preload.cjs` 的内容一起打包到原脚本。不要向网页暴露 IPC 或开关函数。

```js
const { BrowserWindow, Menu, dialog } = require('electron')
const path = require('node:path')
const { enable } = require('./live.cjs')

async function openWorkWindow() {
  const file = path.join(__dirname, 'index.html')
  const win = new BrowserWindow({
    title: '工作表',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      webSecurity: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.on('page-title-updated', event => event.preventDefault())
  await win.loadFile(file)
  let stop
  win.setMenu(Menu.buildFromTemplate([
    { label: '后台控件', submenu: [
      { label: '启用 5 分钟（最小化时刷新左上角 1 像素）', click() {
          stop?.()
          try {
            stop = enable(win, { file })
          } catch {
            void dialog.showMessageBox(win, { message: '当前窗口无法启用，请核对页面和安全设置。' })
          }
        } },
      { label: '停止刷新', click() { stop?.() } }
    ] }
  ]))
  return win
}
```

1. 窗口正常显示时，由用户点击启用。标题前方会出现 `[WBA Live 8位编号]`。每次开启都会生成新的编号。
2. 在后台操作面板中核对标题并授权该窗口。让 Agent 先调用一次 `computer_inspect`，看到预期控件后再最小化。授权之前和之后都可以遮住窗口。
3. 只使用最新控件提供的动作。没有收到确认时先检查结果，避免重复写入。遇到 `minimized_stale` 请停手，由用户在正常大小下重新查看。若仅有窗口标题而没有页面控件，这个应用或版本暂不适用。
4. 用户可随时在面板急停，也可用应用菜单关闭刷新。默认五分钟后自动停用，`ttlMs` 可设为 5000 到 900000 的整数。页面导航、创建子框架、标题变化或关闭窗口均会结束本次刷新。重新启用后请重新授权。

## 运行范围

只对单个本地页面启用。保留 `wba-live-v1` 作为预加载脚本的无障碍标记 ID，不要复用于控件。此标记包含会话编号和时间，页面可读，作用是检查控件树有没有更新。它不授予任何权限。服务仍会核对窗口、进程、文档、用户授权、控件和待写文字。请只授权你信任的应用，避免并行编辑同一个字段。

应用每约 175 毫秒更新一次标记。仅当启用的窗口最小化时，应用请求刷新网页左上角 1×1 CSS 像素，返回图像在应用内直接丢弃。此举可能增加渲染用量。MCP 服务不接收该图像，控件模式仍只返回控件。若应用不能进行任何像素采集，请勿启用此示例。示例不会调整后台限速、开启调试端口或改变系统无障碍设置。

在 Windows x64 的 Electron 44.7.0 测试窗验证。取决于 Electron 版本能否读取窗口的安全选项、是否暴露 UI Automation 控件，以及首轮布局是否就绪。应用已自行启用无障碍支持时也测过直接从最小化开始。特殊绘制内容、其他框架及现有第三方程序需分别验证。

用 `node --test Live.test.mjs` 运行示例的模拟测试。正式接入后请在自己的应用校验文字、滚动、停止和导航，并检查是否发生焦点变化。

# QuietUse

[English](README.md) · [验证方法](docs/validation.md) · [中文完整手册](apps/background-agent/README.md) · [许可说明](THIRD_PARTY.md)

在一个标签页打字，让助手在另一个标签页填表、滚动或画图。支持 Windows x64 的 Edge 和 Chrome。目标窗口可以被遮挡或保持最小化。独立版通过本机 stdio MCP 使用，不需要安装星港。

**Beta 版**。先用普通测试网页试用。网站仍可能弹出窗口，敏感页面、登录凭据和支付流程请留给本人处理。

## 第一次试用

1. 将 `*-win-x64.zip` 完整解压到固定位置，双击 **Start.cmd**。源码用户先安装 [Node.js 24](https://nodejs.org/en/download/)，运行 `npm ci --ignore-scripts`，再运行 `npm run guide`。
2. 打开 `edge://extensions` 或 `chrome://extensions`。开启「开发人员模式」，点「加载已解压的扩展」，选择向导给出的 `src\computer-use\browser` 目录。可将「QuietUse」固定到工具栏。[Edge 说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading) · [Chrome 说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)
3. 在向导启动本机练习。将本机面板的两分钟配对码粘贴到**练习页**的扩展里，勾选切换标签后仍允许操作，连接当前页。回到面板核对地址，点击「仅允许这六步」。
4. 在练习页点击「打开前台练习页」，开始后边打字边移动鼠标。绿色线条对应后台页实际收到的轨迹。只有拖动期间前台同时收到输入和鼠标活动、并且未失焦，才会显示并行成功。

练习只运行固定的本地任务，不调用模型。手动点复制会写入系统剪贴板。助手的私有复制粘贴只传纯文本，独立于系统剪贴板。配对码不要发给助手。显示「未确认并行操作」时，先核对前台活动和失焦次数。想单独测最小化，可用 `start-demo.cmd`。

如果 Edge 启动时的开发人员模式提示打断了配对，请先阅读提示，再看面板有没有显示目标站点。已连接就继续授权，未连接才回到原标签页重新打开扩展。网页还在加载时请等主要内容出现再配对。

### 再试两种真实控件

- [邮件草稿和采购表](docs/validation.md#local-examples)使用真实 Quill 和 Tabulator 控件。单独安装示例依赖即可在本机复测。草稿没有发送功能，表格不连接业务系统。
- 可选的 `ollama-demo.cmd` 用已安装的 `qwen3.5:4b` 模型选择练习动作。只读取本机练习页控件，不传截图。模型选错或未完成时会停下，程序不会代做。

## 让助手操作你的页面

在向导的「接入 MCP 客户端」页选择 JSON 或 Codex TOML，将生成的条目合并到客户端，开启新会话。工具不会自动改动客户端设置。**精简表单**只查看、填空和单击。**仅控件**适合文字和结构化操作。坐标、截图和绘图请用**常规配置**。**本机识字**可向文字客户端返回识别结果。

面板点「连接 Edge / Chrome」，只配对要操作的那一页。默认逐次确认，按需开启读取和修改已有文字。窗口调整、关标签、关单页窗口需要在扩展里分别勾选。需要最小化截图时，在授权后从扩展开启「后台画面」，等图标显示 LIVE。

首次可用下面的指令

> 只用 quiet-use 检查我授权的测试页，在空白标题框填写「季度草稿」，核对后停止。不要提交或切到前台。

如果目标页被人重新选中、未确认操作结果或出现弹窗，请让助手停止。客户端或模型服务商可能保留截图和文字。关闭授权面板即可结束该连接，紧急停止无法撤回已发出的操作。

[权限与隐私](SECURITY.md) · [构建与测试](CONTRIBUTING.md) · [工具调用说明](skills/quiet-use/SKILL.md)

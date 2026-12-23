# QuietUse

[简体中文](README.zh-CN.md) · [Test procedure](docs/validation.md) · [Permissions and privacy](SECURITY.md) · [Build from source](CONTRIBUTING.md)

Keep typing in one tab while an agent works in another. Pair an **Edge or Chrome tab on Windows x64**, approve it locally and use your existing stdio MCP client. The browser may be covered or minimized. The first exercise needs neither an AI account nor a desktop driver.

**Beta** · Works on supported pages. Websites can still display dialogs or open new windows. Try the local exercise before using a real site. Avoid sensitive tabs.

## Try it with two tabs

1. Extract the entire `*-win-x64.zip` to a permanent folder. Double-click **Start.cmd**. For a source checkout, install [Node.js 24](https://nodejs.org/en/download/) and run `npm ci --ignore-scripts`, then `npm run guide`.
2. In [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading) or [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world), open `edge://extensions` or `chrome://extensions`. Enable Developer mode, choose **Load unpacked**, and select the folder ending in `src\computer-use\browser` shown by the guide. Pin **QuietUse**. No browser restart is needed for a fresh installation.
3. Start the local exercise. Copy the two-minute code from the Windows panel into the extension **on the exercise page**. Choose **Keep working here when I switch tabs** and pair. Check the address on the panel and select **Allow six steps**. Do not paste the code into chat.
4. Open the typing tab from the exercise. Click **Start practice**, type and move the pointer while the green line moves. The page counts simultaneous activity and lost focus. The agent releases the drag and disconnects after the six checks.

The trial uses a fixed, in-process MCP client. It cannot send arbitrary instructions. A successful trace demonstrates activity on this setup. For a separate minimized-window test use `start-demo.cmd`. See [how to interpret the results](docs/validation.md).

For a more realistic task, try the [local draft and spreadsheet examples](docs/validation.md#local-examples). They require separate test dependencies and have no delivery or backend service.

Optional model trial · `ollama-demo.cmd` uses a local, already installed `qwen3.5:4b` model to choose the practice actions from controls. The client excludes screenshots and checks progress against the practice page. If the model stops early, no script fills in the remaining steps.

## Connect your agent

Select the configuration tab in the guide. Choose **JSON** for clients with an `mcpServers` section or **TOML** for Codex. Merge the one server entry into your client, then start a new session. Paths are generated on this machine. Moving the folder requires a new config and reloading the extension.

| Mode | Launcher | Typical job |
| --- | --- | --- |
| Forms | `show-forms.cmd` | Inspect, fill empty controls and single-click. A click can submit a form. |
| Controls only | `show-controls.cmd` | Read structured controls, work with text and use supported controls without images. |
| Standard | `show-config.cmd` | Inspect controls or images, use coordinates and draw paths. |
| Local OCR | `show-ocr.cmd` | Recognize text on the device and send the result to a text client after consent. |

`show-codex.cmd` prints the standard TOML entry. You can also point a stdio client directly at `runtime\node.exe` and pass the absolute path to `apps\background-agent\main.mjs` as one argument. The launchers print configuration and leave your settings untouched. An optional [agent skill](skills/quiet-use/SKILL.md) explains how to use the tools.

On the **Windows panel**, select **EN** before granting access. Choose **Pair Edge / Chrome**, use the extension on the target tab and confirm **Authorize selection**. Approval is per action by default. Grant reading, editing existing text, switching tabs, navigation, frames, resizing or closing only when needed. **Stop now** revokes access. The guide and popup also have English controls. Some tool results and the optional desktop examples use Chinese.

Example for a non-sensitive test page

> Use only quiet-use. Inspect the paired page, put “Quarterly draft” in its blank Title field, and verify the result. Leave it as a draft. Stop if the page or target changes.

## What to expect

- Tab actions include clicks, hover, single keys, scrolling, text edits, private plain-text copy and paste, zoom and paths up to 10 seconds. A fresh observation is required after acting.
- For screenshots when hidden, enable **Live view** from the paired tab after authorization. Wait for **LIVE**. The browser shows a debugging notice. Image and text results can reach your model provider.
- Zoom is per tab. Window permissions affect the whole window. Closing a window requires separate consent and a single remaining paired tab. Stop on an unexpected prompt.
- There is optional Windows application support through MaaFramework and native helpers. Availability depends on each app. Browser mode is the primary beta. The [Chinese reference](apps/background-agent/README.md) describes Windows-specific limitations and permissions.
- Restricted browser pages, cross-origin frames, password fields, system prompts, clipboard images, file transfers and arbitrary shortcuts are outside the supported workflow. Some pages stop animating when hidden.

## If something stalls

| Symptom | Next step |
| --- | --- |
| No guide | Keep its terminal open. Copy the printed localhost URL into Edge or Chrome. Windows x64 and Windows PowerShell are required. |
| Pairing unavailable | Wait for page load. Reopen on the selected web page. Check the address and request a fresh code if needed. A managed browser may prohibit unpacked extensions. |
| The popup closed | Edge may show a Developer mode warning on startup. Review it and check the local panel. Reopen the extension on the intended tab only if still disconnected. Never disable browser safeguards. |
| The target is in use | Switch to another tab if allowed, or cover or minimize the window. Stop if the user returns. |
| The view changed | Inspect again after the page settles. Never repeat an unverified click, paste, submission or close. |
| Grant expired | Refresh the list after 25 seconds. Check the target again before confirming. Authorizations last up to 15 minutes. |
| No current image | Check LIVE. Use controls if available, or stop. Do not fall back to desktop-wide input. |

To remove the tool, stop the panel, remove the MCP entry and extension, then delete the extracted distribution. Optional desktop runtime files have a separate lifecycle. See [third-party information](THIRD_PARTY.md).

[MIT](LICENSE) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

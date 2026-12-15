# 安装星港

选择对应操作系统和架构的安装包。包内已附 Node 和核心依赖。首次打开工作台、查看本地历史和设置均可离线完成。

## Windows x64

以普通用户运行安装包。默认装到 `%LOCALAPPDATA%\Programs\StarPort`，从开始菜单打开。可选建桌面快捷方式和安装后启动。将新版覆盖到同一目录即可升级。安装器提示星港忙时，等待对话和工作流结束后重试。可在 Windows 设置里卸载，默认保留数据。

未签名下载可能触发 SmartScreen。核对下载来源和发布的 SHA-256 后，可在系统允许时点「更多信息 → 仍要运行」。原生窗口使用 WebView2 Evergreen。WebView2 无法启动时，星港会提示并用 Edge 或默认浏览器打开。

## macOS

下载 Apple 芯片或 Intel 对应的 ZIP，将解压后的 **StarPort.app** 拖进「应用程序」。升级时先等任务结束，退出窗口，再原地替换 app。卸载前先用下方命令停止后台服务，再删除 app。

此包使用临时签名，尚未公证。核验来源与 SHA-256 后先尝试打开。macOS 15 及更高版本可在「系统设置 → 隐私与安全性」点「仍要打开」。[Apple 支持](https://support.apple.com/en-us/102445)

## Linux x64

解压 tar.gz，用普通用户运行 `./install.sh`。从应用菜单打开星港，也可运行 `~/.local/bin/starport`。重跑新版安装脚本即可升级。若提示有任务，等任务结束再重试。运行 `~/.local/opt/starport/uninstall.sh` 卸载，添加 `--purge` 才会清除数据。星港优先使用 Chromium 系浏览器的应用窗口，找不到时通过 `xdg-open` 打开默认浏览器。

## 数据和恢复

| 平台 | 数据目录 |
|---|---|
| Windows | `%LOCALAPPDATA%\StarPort` |
| macOS | `~/Library/Application Support/StarPort` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/starport` |

`HARNESS_HUB_DATA` 优先。启动、安装升级和维护时请使用相同的覆盖设置。桌面默认端口为 3210，下一端口供手机使用。默认端口冲突时会自动选一个空闲端口对并记住，可用 `HARNESS_HUB_PORT` 指定。启动失败可查看数据目录内的 `server.log`。

从源代码 ZIP 导入前应先关闭旧星港，导入目标必须为空。把下列命令中的 `import-data` 换为 `restore-data` 并传入备份目录，可恢复迁移前的备份。星港会停止空闲服务，并把恢复前的数据另存到旁边。

- Windows 在安装目录的 PowerShell 中运行 `& .\runtime\node.exe .\scripts\package-control.mjs import-data 'C:\旧版\.data'`。
- macOS 在 app 的 `Contents/Resources/app` 目录运行 `./runtime/node scripts/package-control.mjs import-data '/旧版/.data'`。用 `stop` 可停止后台服务。
- Linux 运行 `~/.local/bin/starport import-data /旧版/.data`。

依赖本地 CLI 的伙伴需要自行安装并登录相应工具。首次启动 Claude 对话或导入 Claude 历史会从 npm 安装固定版本的 Claude Agent SDK。若失败，请检查网络或 npm 源后重新尝试，工作台仍可使用。TeX 编译和其他可选项目工具需要相应的外部程序。[English](../install.md)

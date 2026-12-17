# 安装星港

选择对应操作系统和架构的安装包。包内已附 Node 和核心依赖。首次打开工作台、查看本地历史和设置均可离线完成。

## Windows x64

以普通用户运行安装包。安装器在系统浅色模式下使用「晴空」，深色模式下使用「深空」。默认装到 `%LOCALAPPDATA%\Programs\StarPort`，自动加入开始菜单。首次安装默认勾选「创建桌面快捷方式」和「安装后启动星港」。升级沿用原目录，已删除的桌面快捷方式需重新勾选才会创建。

在原生窗口欢迎页点「固定到任务栏」，再由 Windows 确认。若系统不支持直接请求，在开始菜单搜索 StarPort，右键选择「固定到任务栏」。若升级后旧版固定图标与运行窗口分开显示，取消固定旧图标，再从开始菜单重新固定星港。

安装器提示星港忙时，等待对话和工作流结束后重试。可在 Windows 设置里卸载，默认保留数据。

未签名下载可能触发 SmartScreen。核对下载来源和发布的 SHA-256 后，可在系统允许时点「更多信息 → 仍要运行」。原生窗口使用 WebView2 Evergreen。WebView2 无法启动时，星港会提示并用 Edge 或默认浏览器打开。

## macOS

下载 Apple 芯片或 Intel 对应的 ZIP，将解压后的 **StarPort.app** 拖进「应用程序」。升级时先等任务结束，退出窗口，再原地替换 app。卸载前先用下方命令停止后台服务，再删除 app。

需要桌面入口时，选择「Starport → 创建桌面替身」。要保留程序坞图标，按住 Control 点按图标，选择「选项 → 在程序坞中保留」。

此包使用临时签名，尚未公证。核验来源与 SHA-256 后先尝试打开。macOS 15 及更高版本可在「系统设置 → 隐私与安全性」点「仍要打开」。[Apple 支持](https://support.apple.com/en-us/102445)

## Linux x64

解压 tar.gz，用普通用户运行 `./install.sh`。从应用菜单打开星港，也可运行 `~/.local/bin/starport`。重跑新版安装脚本即可升级。若提示有任务，等任务结束再重试。运行 `~/.local/opt/starport/uninstall.sh` 卸载，添加 `--purge` 才会清除数据。星港优先使用 Chromium 系浏览器的应用窗口，找不到时通过 `xdg-open` 打开默认浏览器。

首次安装时若有可用桌面目录，按回车默认创建桌面快捷方式。用 `./install.sh --no-desktop-shortcut` 跳过，之后可用 `./install.sh --desktop-shortcut` 补建。图标是否显示取决于桌面环境。GNOME 可从应用列表右键将星港加入收藏，KDE Plasma 可从启动器右键固定到任务管理器。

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

## 接通第一位伙伴

还没有接通工具时，打开「新对话」，选择与你的账号或密钥对应的伙伴。伙伴也可以经由其他能运行其模型的工具接入，例如 GitHub Copilot、Qoder CN 或 Ollama。星港会优先选你已接通的工具，点伙伴名字下方的工具名即可切换。没有对应伙伴的工具，可点「使用其他工具」。以后可以在「设置 → AI接入」继续接入其他工具。

1. 星港会查找本机已有的工具。未找到时，点击官网链接，按厂商说明安装。切回星港后会重新检测。如果装了多份，可以指定要使用的程序路径。
2. 在原工具中登录或配置密钥。使用 Ollama 时，先启动服务并下载模型。
3. 点击「选择模型」，选好模型并保存第一个档位。使用 DeepSeek Harness 时，按自己的登录方式选择账号或 API 渠道。旧档位如果缺少模型或渠道，发送前请在原档位里补选。
4. 手动发送一条消息来验证连接。收到回复才说明这次调用成功。试聊会保存，并可能产生费用。

首次启动 Claude 对话或导入 Claude 历史会从 npm 安装固定版本的 Claude Agent SDK。若失败，请检查网络或 npm 源后重新尝试，工作台仍可使用。TeX 编译和其他可选项目工具需要相应的外部程序。[English](../install.md)

## 更换伙伴立绘

点击右栏立绘，用缩略图或方向键左右切换预览。点击「设为立绘」即可保存。也可以在「角色设置」里选图或上传自己的图片，点「保存伙伴」后生效。每位伙伴有独立的立绘库，换图不会改动头像或小星球形象。点击立绘下的作者名可打开原作。

默认立绘随版本更新。手动选定一张图后，星港会保留你的选择。点「恢复默认」可重新跟随版本。在旧版中，自动使用和手动选中同一张原装经典图的记录完全相同。升级后若想固定经典图，重新选一次「经典立绘」即可。

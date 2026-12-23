# 安装星港

选择对应操作系统和架构的安装包。包内已附 Node 和核心依赖。首次打开工作台、查看本地历史和设置均可离线完成。

0.5.0 用一个安装包即可完成安装。首次打开即可离线使用 10 张默认立绘原图和小星球场景，并浏览全部 35 张缩略图。另有 25 张可选立绘。首次查看高清预览时，星港会联网获取该立绘包并临时缓存预览图。点击**下载并设为立绘**后即可离线使用。伙伴在首次成功对话后入住小星球。左栏的**插件**用于管理已安装的插件，打开[创意工坊](plugins.md)可以搜索并离线安装本版的 6 个官方可选插件。

在主题工作室试穿或编辑自由主题，也可以在对话中用 `/theme` 加描述或参考图来创作。提示词增强会先给出可比较的结果，由你决定是否采用。安装 LaTeX 编辑器后，点击 `.tex` 链接会在星港内打开并定位到引用行。

六个可选插件包含离线语音输入。首次听写还需要运行库和模型，完全离线时可[提前准备两个原始压缩包](voice-input.md)，再点击「安装语音识别」。

## Android 8 及以上版本

从[正式发布页](https://github.com/dacapo468/StarPort/releases/latest)下载 Android 通用 APK。使用旧版的用户可直接覆盖安装。手机端连接电脑上的星港，配对步骤见[手机伴侣说明](../../apps/mobile/README.md)。使用语音输入时，请允许麦克风访问，并在电脑上先完成语音设置。

## Windows x64

直接运行安装器即可。若另有工坊离线目录，可将 `StarPort-Workshop` 放在安装器旁边，目录下应直接包含 `catalog.json`、`packages` 和 `previews`。使用「自动」下载源时，星港会复用其中校验通过的文件。移走目录不影响内置和已安装的内容。

以普通用户运行安装包。安装器在系统浅色模式下使用「晴空」，深色模式下使用「深空」。默认装到 `%LOCALAPPDATA%\Programs\StarPort`，自动加入开始菜单。首次安装默认勾选「创建桌面快捷方式」和「安装后启动星港」。升级沿用原目录，已删除的桌面快捷方式需重新勾选才会创建。

在原生窗口欢迎页点「固定到任务栏」，再由 Windows 确认。若系统不支持直接请求，在开始菜单搜索 StarPort，右键选择「固定到任务栏」。若升级后旧版固定图标与运行窗口分开显示，取消固定旧图标，再从开始菜单重新固定星港。

安装器提示星港忙时，等待对话和工作流结束后重试。可在 Windows 设置里卸载，默认保留数据。

未签名下载可能触发 SmartScreen。核对下载来源和发布的 SHA-256 后，可在系统允许时点「更多信息 → 仍要运行」。原生窗口使用 WebView2 Evergreen。WebView2 无法启动时，星港会提示并用 Edge 或默认浏览器打开。

## macOS

下载 Apple 芯片或 Intel 对应的 ZIP。首次安装时，将解压后的 **StarPort.app** 拖进「应用程序」。升级时先等任务结束并退出窗口。卸载前先用下方命令停止后台服务，再删除 app。

从 0.3.x 升级时，请保留原应用，先核验新版来源和 SHA-256，再在终端运行以下命令，将旧版插件和美术复制到数据目录。示例假定原应用装在「应用程序」，新版解压到「下载」。请按实际位置修改两个路径。**只在命令成功后替换旧应用**。如果验证失败，保留原应用与数据，修复旧包后重试。后续工坊版本之间的升级直接替换应用即可。

```sh
old="/Applications/StarPort.app/Contents/Resources/app"
new="$HOME/Downloads/StarPort.app/Contents/Resources/app"
"$old/runtime/node" "$old/scripts/package-control.mjs" stop &&
  "$new/runtime/node" "$new/scripts/workshop-migrate.mjs" prepare "$old" "$new/src/workshop/legacy.json"
```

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

点击右栏立绘，用缩略图或方向键左右切换预览。默认立绘已预装，其他立绘可联网查看高清临时预览。点击「下载并设为立绘」或「设为立绘」即可换图。已下载的可选立绘可以通过「移除本地文件」释放空间。想用自己的图片，点「上传立绘图片…」，选好后立即生效；也可以在「角色设置」里选图或上传，点「保存伙伴」后生效。自己上传的立绘和头像可以点图片角上的「×」删除，正在使用的会换回默认。每位伙伴有独立的立绘库，换图不会改动头像或小星球形象。点击立绘下的作者名可打开原作。

各版本可以指定不同的默认立绘。升级会保留已安装的正片和手动选择。如果旧版选中的非默认立绘还没下载原图，星港会保留选择，暂时显示本版内置的高清默认立绘。点「恢复默认」可以清除已保存的选择。

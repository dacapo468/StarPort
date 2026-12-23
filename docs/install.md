# Install StarPort

Use the package for your operating system and architecture. The Node runtime and core dependencies are included. On a clean install the workbench, local history and settings can open offline.

StarPort 0.5.1 uses a single installer. The 10 original default portraits, all 35 thumbnails and Little Planet scenes are available offline from first launch. Opening a large preview of one of the 25 optional portraits fetches its package and caches a preview. Download and apply the portrait to keep it available offline. Companions move into Little Planet after their first successful conversation. Open **Plugins** in the sidebar to manage installed plugins, or [Workshop](plugins.md) to install the five optional official plugins offline.

Open Theme Studio to try or edit custom themes. Enter `/theme` with a description or an image in a chat to create one. The composer also lets you preview enhanced prompts before sending. With the LaTeX editor installed, `.tex` links open in Starport at the referenced line.

Offline Dictation is one of the five optional plugins. Its first use needs a separate runtime and model download. For a fully offline setup, [prepare the two original archives](voice-input.md#offline-files-and-disk-space) before choosing **Install speech recognition**.

## Android 8 or later

Download the universal APK from the [latest release](https://github.com/dacapo468/StarPort/releases/latest). Install it over an existing copy to update. Follow the [mobile companion guide](../apps/mobile/README.md) to pair with StarPort on your computer. For dictation, set up voice input on the computer and allow microphone access on the phone.

## Windows x64

Run the installer on its own. If you have an extra offline Workshop directory, you can place `StarPort-Workshop` beside the installer before setup. It should contain `catalog.json`, `packages` and `previews`. **Auto** reuses verified files from that location. Moving the directory does not affect built-in content or previously installed packages.

Run the installer as your own user. Setup uses Clear Sky in Windows light mode and Deep Space in dark mode. The default folder is `%LOCALAPPDATA%\Programs\StarPort`. Setup adds StarPort to Start. Creating a desktop shortcut and launching StarPort are checked by default on first installation. An upgrade keeps your installation folder and leaves a deleted desktop shortcut off unless you select it again.

To pin StarPort, use **Pin to taskbar** on the native welcome screen and confirm in Windows. If unavailable, search for StarPort in Start, right-click it and choose **Pin to taskbar**. If an older pin appears separately from the running app after an upgrade, unpin the old icon and pin StarPort again from Start.

Run a newer installer over the same directory to upgrade. Wait for conversations and workflows to finish before trying again if Setup reports that StarPort is busy. Uninstall from Windows Settings. Choose the option to delete user data only when you intend to remove your history, projects and settings.

Unsigned downloads may trigger SmartScreen. Verify the published SHA-256 and the download source before choosing **More info → Run anyway**, if allowed by your Windows policy. The native window uses WebView2 Evergreen. When WebView2 cannot start, StarPort displays a message and opens Edge or the default browser.

## macOS

Extract the ZIP for Apple silicon or Intel. On a new installation drag **StarPort.app** to Applications or your own Applications folder. Before upgrading, wait for tasks to complete and quit StarPort. To uninstall, stop the service from Terminal and remove the app bundle.

When upgrading from 0.3.x, keep the old app in place. Verify the new download and checksum, then use Terminal to copy the old plugins and artwork into your data directory. Adjust the paths if your current and new apps are elsewhere. **Replace the installed app only after both commands succeed.** If verification fails, keep your old application and data, repair the old installation and retry. Subsequent upgrades between Workshop releases can replace the app directly.

```sh
old="/Applications/StarPort.app/Contents/Resources/app"
new="$HOME/Downloads/StarPort.app/Contents/Resources/app"
"$old/runtime/node" "$old/scripts/package-control.mjs" stop &&
  "$new/runtime/node" "$new/scripts/workshop-migrate.mjs" prepare "$old" "$new/src/workshop/legacy.json"
```

Choose **Starport → Create Desktop Alias** for a Finder shortcut. To keep the app in the Dock, Control-click its Dock icon and select **Options → Keep in Dock**.

The ad-hoc signed build is not notarized. After trying to open a verified download, use **System Settings → Privacy & Security → Open Anyway**. This is the route on macOS 15 and later. [Apple Support](https://support.apple.com/en-us/102445)

## Linux x64

Extract the tarball and run `./install.sh` as your own user. Open StarPort from the application menu or run `~/.local/bin/starport`. Re-run the new archive’s installer to upgrade. If it reports active conversations or workflows, wait for them to finish and retry. Run `~/.local/opt/starport/uninstall.sh` to uninstall, or pass `--purge` to remove user data as well. The package uses a Chromium-family browser when available and falls back to the default browser via `xdg-open`.

On a first install with a desktop directory, press Enter to accept the desktop shortcut. Use `./install.sh --no-desktop-shortcut` to opt out or `./install.sh --desktop-shortcut` to add it later. Desktop environments control whether icons appear. In GNOME, right-click StarPort in Applications and add it to Favorites. In KDE Plasma, choose **Pin to Task Manager**.

## Data, startup and recovery

| System | User data |
|---|---|
| Windows | `%LOCALAPPDATA%\StarPort` |
| macOS | `~/Library/Application Support/StarPort` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/starport` |

`HARNESS_HUB_DATA` overrides these locations. Use the same environment override for startup, upgrades, and maintenance. The launcher remembers its local port pair. With no override it starts at 3210 and reserves the following port for mobile access. Set `HARNESS_HUB_PORT` to select a different free pair. A startup error points to `server.log` in the data folder.

To import data from an older source ZIP, stop the old StarPort first, then pass the old `.data` path to the command below. Import requires an empty destination. To restore a schema backup, pass its folder to `restore-data`. StarPort stops an idle service first and saves the previous user-data directory alongside the restored directory.

- Windows from its installation directory in PowerShell: `& .\runtime\node.exe .\scripts\package-control.mjs import-data 'C:\path\to\old\.data'`
- macOS from the app’s `Contents/Resources/app` directory: `./runtime/node scripts/package-control.mjs import-data '/path/to/old/.data'`. Use `stop` to stop the background service.
- Linux: `~/.local/bin/starport import-data /path/to/old/.data`.

## Connect your first companion

When no tools are connected, open a new chat and pick a companion that works with your account or API key. A companion can also connect through another tool that runs its models, such as GitHub Copilot, Qoder CN or Ollama. StarPort selects a tool you have already connected. Click the tool name under the companion to switch. For tools without a companion, choose **Use other tools**. To add more tools later, open **Settings → AI access**.

1. StarPort looks for the tool on your computer. If it is missing, follow the link to the official installation guide. Return to StarPort to check again. If you have several installations, choose the executable you want to use.
2. Sign in or configure a key in the original tool. For Ollama, start the service and download a model.
3. Choose a model and save your first preset. For DeepSeek Harness, choose the account or API entry that matches your setup. If an older preset is missing a model or service, edit it before sending a message.
4. Send a message to verify the connection. A reply confirms that the call succeeded. The chat is saved and usage may be billed.

The first Claude conversation or history import downloads the pinned Claude Agent SDK from the npm registry. If setup fails, check the connection or configured npm registry and retry. The rest of StarPort remains available. TeX compilation and optional project tools require the tools associated with those features. [安装说明](zh-CN/install.md)

## Change a companion’s portrait

Click the portrait in the right sidebar. Use the thumbnails or the left and right arrow keys to browse. Default portraits are included. With an internet connection, you can open a temporary high-resolution preview of an alternate portrait. Choose **Download & set** or **Set portrait** to change the active portrait. Choose **Remove local files** to free space used by an optional portrait. Choose **Upload portrait…** to use your own picture right away, or choose or upload one in **Character settings** and click **Save companion**. To delete a portrait or avatar you uploaded, click the × in its corner; anything using it goes back to the default. Each companion has a separate gallery. Avatars and Little Planet characters stay the same. Click an artist’s name below a portrait to view the source.

Default portraits can change with each release. Upgrades preserve installed portraits and your saved choices. If an alternate portrait you chose in an older release has no downloaded original, StarPort keeps that choice and temporarily displays the current release’s included high-resolution default. Choose **Restore default** to clear the saved choice.

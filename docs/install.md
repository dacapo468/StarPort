# Install StarPort

Use the package for your operating system and architecture. The Node runtime and core dependencies are included. On a clean install the workbench, local history and settings can open offline.

## Windows x64

Run the installer as your own user. The default install directory is `%LOCALAPPDATA%\Programs\StarPort`. Open StarPort from Start. A desktop shortcut and launch after installation are available in Setup.

Run a newer installer over the same directory to upgrade. Wait for conversations and workflows to finish before trying again if Setup reports that StarPort is busy. Uninstall from Windows Settings. Choose the option to delete user data only when you intend to remove your history, projects and settings.

Unsigned downloads may trigger SmartScreen. Verify the published SHA-256 and the download source before choosing **More info → Run anyway**, if allowed by your Windows policy. The native window uses WebView2 Evergreen. When WebView2 cannot start, StarPort displays a message and opens Edge or the default browser.

## macOS

Extract the ZIP for Apple silicon or Intel and drag **StarPort.app** to Applications or your own Applications folder. On upgrade, wait for tasks to complete, quit StarPort, then replace the app at the same path. Launch again to load the new release. To uninstall, stop the service from Terminal and remove the app bundle.

The ad-hoc signed build is not notarized. After trying to open a verified download, use **System Settings → Privacy & Security → Open Anyway**. This is the route on macOS 15 and later. [Apple Support](https://support.apple.com/en-us/102445)

## Linux x64

Extract the tarball and run `./install.sh` as your own user. Open StarPort from the application menu or run `~/.local/bin/starport`. Re-run the new archive’s installer to upgrade. If it reports active conversations or workflows, wait for them to finish and retry. Run `~/.local/opt/starport/uninstall.sh` to uninstall, or pass `--purge` to remove user data as well. The package uses a Chromium-family browser when available and falls back to the default browser via `xdg-open`.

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

Providers that use a local CLI need that CLI and its own login. The first Claude conversation or history import downloads the pinned Claude Agent SDK from the npm registry. If setup fails, check the connection or configured npm registry and retry. The rest of StarPort remains available. TeX compilation and optional project tools require the tools associated with those features. [安装说明](zh-CN/install.md)

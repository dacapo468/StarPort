# Build StarPort release packages

Use Node 24, Git, and tar. From a source checkout run `npm ci --ignore-scripts`, then use one of these commands.

```sh
npm run package -- --platform win-x64 --version 0.4.0
npm run package -- --platform darwin-arm64 --version 0.4.0
npm run package -- --platform darwin-x64 --version 0.4.0
npm run package -- --platform linux-x64 --version 0.4.0
```

Release packages contain only the core. Building the installer does not require signing keys or a full art library. Run `npm run workshop:test-art` before running the legacy artwork tests on a public checkout. See the [Workshop release guide (Chinese)](zh-CN/workshop-release.md) for publishing packages, signed indexes and mirrors.

Omit `--version` to use the version in package.json. Packages and SHA-256 files go to `output/release/dist`. The builder uses the pinned official Node distribution, verifies its SHA-256, and verifies target sharp packages against the npm lockfile. Cache Node archives under `output/release/downloads/node` and sharp archives under `downloads/npm` to build offline. The package includes the Node license and sharp’s native licensing notices. Claude Agent SDK installs separately into user data on its first use.

- **Windows x64** needs Windows x64, the .NET Framework C# compiler, and Inno Setup 6.7.3. Set `STARPORT_ISCC` to the compiler path if necessary. Cache the [6.7.3 Simplified Chinese translation](https://raw.githubusercontent.com/jrsoftware/issrc/is-6_7_3/Files/Languages/Unofficial/ChineseSimplified.isl) as `output/release/downloads/innosetup/ChineseSimplified.isl`. Add `--payload-only` to build a portable ZIP. Release installers are unsigned.
- **macOS** needs Xcode Command Line Tools for Swift, icons, and ad-hoc signing. On Windows the same command builds an architecture-specific payload tarball. Build the signed app ZIP on macOS. Developer ID signing and notarization require the publisher’s Apple developer credentials.
- **Linux x64** can be built on Windows. The builder verifies executable mode on the launchers and embedded Node in the tarball.

For port and data isolation in verification, set `HARNESS_HUB_PORT` and `HARNESS_HUB_DATA` before starting the packaged launcher and use `--no-open`. For the GitHub Actions run that builds both versions and verifies upgrades on hosted macOS and Linux runners, select **Release packages** and run it manually. Before changing the persisted schema, increment the schema in `scripts/package-release.mjs`. A packaged server snapshots the old state before opening the database.

[中文打包说明](zh-CN/packaging.md) · [用户安装说明](install.md)

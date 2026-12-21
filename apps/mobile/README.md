# 星港手机版

手机和平板可直连电脑上的星港工作台，使用原有对话查看历史、发任务、审批和回答提问。任务沿用所选对话的 Agent 和权限。

## 连接和管理电脑

受项目经费所限，星港目前不提供公共中继服务。如果你的网络/地区可以稳定使用 Tailscale，可以按教程连接手机和电脑。如果连接不稳定，可尝试自建中继或使用第三方隧道，并在「高级网络设置」中填写公网 HTTPS 地址。

### 配对

1. 在电脑左下角打开 **手机连接**。在第 1 步 **开启电脑远程通道**，按提示安装或登录 Tailscale。首次出现授权页时，点 **Enable Funnel**，然后回到星港确认显示 **已开启 · Tailscale**。使用自备连接时，在 **高级网络设置** 中填写 HTTPS 地址，再开启远程连接。
2. 在第 2 步，Android 和鸿蒙用户可选择 **打开安装包文件夹** 或 **直接下载安装包 (APK)**，把 `StarPort-Mobile.apk` 传到手机并安装。iPhone 和 iPad 可直接使用下一步的系统相机和 Safari 方式。
3. 在第 3 步，用星港 App 扫码。也可以在 **手动配对** 填写电脑地址和 8 位配对码。iPhone 和 iPad 可用系统相机扫码，在 Safari 中配对，并通过 **分享 → 添加到主屏幕** 创建入口。单个配对码只能使用一次。

配对后，可用移动数据或另一处 Wi-Fi 测试连接。请让电脑保持开机、联网，并运行星港和你所使用的隧道。Funnel 地址可以从公网访问，打开工作台仍需完成设备配对。

### 管理电脑和设备

- 每台电脑分别配对。在工作台顶栏打开 **我的电脑** 即可切换，列表最多保存 24 台。已经配对的 App 可在连接时同步新的电脑地址。Safari 按网址保存凭据，首次换到新地址时需在该地址配对。
- 在电脑的 **手机连接** 中撤销设备可立即终止其访问。在手机端移除电脑会删除手机本地凭据。重新访问时需重新配对。
- 在第 1 步点 **关闭远程通道** 可停用 Funnel。电脑名称、监听端口和自定义公网 HTTPS 地址位于 **高级网络设置**。

## Android 与鸿蒙

Android 8.0（API 26）及以上使用同一个 APK。客户端采用 Java 和 ZXing Core，支持相机扫码、从相册识别二维码和手动配对，无 Google Play Services、Firebase 或设备架构专用原生库。

- **Android、鸿蒙 4**：把 APK 传到设备，从系统文件管理器打开并按提示安装。
- **鸿蒙 NEXT**：从卓易通支持的安装入口导入同一 APK。安装和相机可用性取决于设备及卓易通版本，无法扫码时可尝试相册或手动配对。

### 便携构建

将 JDK 17、Gradle 8.13 和 Android 命令行 SDK 放在工作区的 `workspace/tools/`。SDK 需要 Platform 36 与 Build Tools 36.0.0。目录结构如下。

```text
workspace/
  harness-hub/
  tools/
    jdk17/
    android-sdk/
      cmdline-tools/
      platforms/android-36/
      build-tools/36.0.0/
      platform-tools/
    gradle/
    gradle-cache/
```

在 `workspace/harness-hub` 运行以下命令。

```sh
node scripts/build-android.mjs both --test
```

脚本默认使用上述目录，也接受 `JAVA_HOME`、`ANDROID_HOME`（或 `ANDROID_SDK_ROOT`）、`GRADLE_HOME` 和 `GRADLE_USER_HOME`。首次构建需访问 Google Maven 和 Maven Central。依赖缓存齐备后可加 `--offline`。可把 `both` 改为 `debug`、`release` 或 `test`。

- `apps/mobile/dist/StarPort-Mobile.apk` 可以直接传到手机安装。构建 `debug` 或 `both` 会更新此文件，并保留同一份已签名的 `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`。调试包名为 `app.starport.mobile.debug`。
- `apps/mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk` 需用自己的 keystore 签名后才能安装。构建前可设置 `STARPORT_ANDROID_KEYSTORE`、`STARPORT_ANDROID_STORE_PASSWORD`、`STARPORT_ANDROID_KEY_ALIAS` 和 `STARPORT_ANDROID_KEY_PASSWORD`，再运行 `node scripts/build-android.mjs release` 生成签名包。正式包名为 `app.starport.mobile`，升级需继续使用同一包名和签名。

## iPhone 与 iPad

- **Safari 网页或主屏幕 Web App**。用系统相机扫配对码，或在 Safari 打开电脑「手机连接」显示的配对链接。配对后可从网页顶栏进入多机列表，也可通过当前电脑地址的 `/mobile/hub` 打开列表。在 Safari 的分享菜单选择 **添加到主屏幕**。手动配对时，在 `/mobile/hub` 填写可达的电脑地址和 8 位配对码。
- **原生应用**。在 macOS 的 Xcode 打开 [Starport.xcodeproj](ios/Starport.xcodeproj)，选择 Starport scheme。最低支持 iOS/iPadOS 16。真机运行需设置自己的 Developer Team 和签名，并按使用需要允许相机、本地网络和麦克风权限。[GitHub Actions iOS build](../../.github/workflows/ios.yml) 可生成未签名的模拟器构建。

## 隔离验收

```sh
node scripts/run-tests.mjs tests/qr.test.mjs tests/mobile-direct.test.mjs tests/i18n.test.mjs tests/collab-ui.test.mjs
node --test tests/mobile-native-integration.mjs
```

第二条命令使用便携 JDK、Android SDK 和 Android 单测已缓存的 `org.json`，启动随机端口和临时数据目录，通过实际 Android Java 协议代码验证发现、配对、新地址持久化、会话 Cookie 与撤销。

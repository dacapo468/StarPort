import AppKit
import Darwin
import WebKit

struct Configuration: Decodable, Sendable {
    var root: String
    var node: String
    var port: Int
    let python: String
    let proxyAudit: String?
    let environment: [String: String]
    let packaged: Bool?
}

enum DesktopAlias {
    static let name = "Starport"

    static func create(for app: URL, in desktop: URL) throws {
        let bookmark = try app.bookmarkData(options: .suitableForBookmarkFile)
        let files = FileManager.default
        let staging = desktop.appendingPathComponent(".starport-\(UUID().uuidString)", isDirectory: true)
        try files.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: staging) }

        let stagedAlias = staging.appendingPathComponent(name, isDirectory: false)
        let alias = desktop.appendingPathComponent(name, isDirectory: false)
        try URL.writeBookmarkData(bookmark, to: stagedAlias)
        // Bookmark writing can overwrite a file. Publish the completed alias exclusively.
        guard renamex_np(stagedAlias.path, alias.path, UInt32(RENAME_EXCL)) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }
}

final class StarPortBridge: NSObject, WKScriptMessageHandler {
    private weak var owner: StarPortApplication?
    init(owner: StarPortApplication) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let owner = owner, let config = owner.configuration,
              message.frameInfo.isMainFrame else { return }
        let source = message.frameInfo.securityOrigin
        // Only the local personal workbench may ask the app to open a remote window.
        guard source.protocol == "http", ["127.0.0.1", "localhost"].contains(source.host), source.port == config.port,
              let body = message.body as? [String: String], body["action"] == "openGroup",
              let value = body["url"], let url = owner.groupURL(value) else {
            if source.protocol == "http" && source.port == config.port {
                owner.showError("Invalid group server address", "Enter an HTTPS group server address. Local services can use a loopback address.")
            }
            return
        }
        var destination = url
        if let code = body["launchCode"] {
            guard code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
                  var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
            parts.fragment = "connect=" + code
            if let room = body["roomId"] {
                guard room.range(of: "^[a-f0-9-]{36}$", options: .regularExpression) != nil else { return }
                parts.fragment! += "&room=" + room
            }
            guard let launchURL = parts.url else { return }
            destination = launchURL
        }
        owner.openWindow(url: destination, groupOrigin: url)
    }
}

final class StarPortWindow: NSWindowController, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    let webView: WKWebView
    let groupOrigin: URL?
    private let hostApplication: StarPortApplication
    private var titleObservation: NSKeyValueObservation?

    init(owner: StarPortApplication, number: Int, configuration: WKWebViewConfiguration = WKWebViewConfiguration(), groupOrigin: URL? = nil) {
        self.hostApplication = owner
        self.groupOrigin = groupOrigin
        configuration.websiteDataStore = .default()
        // Each view owns its bridge; popup configurations must not share handlers.
        configuration.userContentController = WKUserContentController()
        configuration.userContentController.add(StarPortBridge(owner: owner), name: "starportDesktop")
        webView = WKWebView(frame: .zero, configuration: configuration)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "\(groupOrigin == nil ? "Starport" : "Starport Groups") · Window \(number)"
        window.minSize = NSSize(width: 760, height: 520)
        window.contentView = webView
        window.isReleasedWhenClosed = false
        window.setFrameAutosaveName("StarPortWindow")
        super.init(window: window)
        window.delegate = self
        if groupOrigin != nil {
            titleObservation = webView.observe(\.title, options: [.new]) { [weak self] view, _ in
                if let title = view.title, !title.isEmpty { self?.window?.title = title }
            }
        }
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        window.center()
        if number > 1 { window.setFrameOrigin(NSPoint(x: window.frame.origin.x + CGFloat((number - 1) % 5) * 24,
                                                    y: window.frame.origin.y - CGFloat((number - 1) % 5) * 24)) }
    }

    required init?(coder: NSCoder) { fatalError("Unavailable") }
    func windowDidBecomeKey(_ notification: Notification) { hostApplication.didActivate(self) }
    func windowWillClose(_ notification: Notification) { hostApplication.remove(self) }
    func webViewDidClose(_ webView: WKWebView) { window?.close() }
    private func isInternal(_ url: URL) -> Bool {
        if hostApplication.isLocal(url) { return true }
        if groupOrigin != nil, hostApplication.isAccountCenter(url) { return true }
        guard let group = groupOrigin, url.user == nil, url.password == nil else { return false }
        let port: (URL) -> Int = { $0.port ?? ($0.scheme == "https" ? 443 : 80) }
        return url.scheme == group.scheme && url.host?.lowercased() == group.host?.lowercased() && port(url) == port(group)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if isInternal(url) {
            // Export links become downloads in the current window, not empty popup windows.
            if url.path.hasPrefix("/api/") { webView.load(navigationAction.request); return nil }
            return hostApplication.openWindow(configuration: configuration, url: url, groupOrigin: groupOrigin).webView
        }
        if ["https", "http", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if navigationAction.shouldPerformDownload { decisionHandler(.download); return }
        if isInternal(url) || ["about", "blob", "data"].contains(url.scheme ?? "") {
            decisionHandler(.allow)
        } else {
            if ["http", "https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let attachment = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().contains("attachment") == true
        decisionHandler(attachment || !navigationResponse.canShowMIMEType ? .download : .allow)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard let window = window else { completionHandler(nil); return }
        let panel = NSSavePanel(); panel.nameFieldStringValue = suggestedFilename; panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled { hostApplication.showError("Download failed", error.localizedDescription, window: window) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let window = window else { completionHandler(nil); return }
        let panel = NSOpenPanel(); panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories; panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert(); alert.messageText = "Starport"; alert.informativeText = message; alert.addButton(withTitle: "OK")
        present(alert) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert(); alert.messageText = "Starport"; alert.informativeText = message
        alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        present(alert) { result in completionHandler(result == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert(); alert.messageText = "Starport"; alert.informativeText = prompt
        let field = NSTextField(string: defaultText ?? ""); field.frame = NSRect(x: 0, y: 0, width: 300, height: 24)
        alert.accessoryView = field; alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        present(alert) { result in completionHandler(result == .alertFirstButtonReturn ? field.stringValue : nil) }
    }
    private func present(_ alert: NSAlert, completion: @escaping (NSApplication.ModalResponse) -> Void) {
        if let window = window { alert.beginSheetModal(for: window, completionHandler: completion) }
        else { completion(alert.runModal()) }
    }
}

final class StarPortApplication: NSObject, NSApplicationDelegate {
    var configuration: Configuration!
    private var windows: [StarPortWindow] = []
    private weak var lastActiveWindow: StarPortWindow?
    private var nextNumber = 0
    private let startup = DispatchQueue(label: "starport.desktop.startup")
    private let usesChinese = Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") == true

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            guard let file = Bundle.main.url(forResource: "starport-config", withExtension: "json") else { throw CocoaError(.fileNoSuchFile) }
            configuration = try JSONDecoder().decode(Configuration.self, from: Data(contentsOf: file))
            if configuration.packaged == true, let resources = Bundle.main.resourceURL {
                configuration.root = resources.appendingPathComponent(configuration.root).path
                configuration.node = resources.appendingPathComponent(configuration.node).path
            }
            buildMenus()
            openWindow()
        } catch { showError("Cannot read Starport configuration", "Reinstall the Starport macOS app."); NSApp.terminate(nil) }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard configuration != nil else { return true }
        if windows.isEmpty { openWindow() }
        else if let window = (lastActiveWindow ?? windows.last)?.window {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        }
        return false
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func didActivate(_ controller: StarPortWindow) { lastActiveWindow = controller }
    func remove(_ controller: StarPortWindow) {
        windows.removeAll { $0 === controller }
        if lastActiveWindow === controller { lastActiveWindow = windows.last }
    }
    func isLocal(_ url: URL) -> Bool {
        ["127.0.0.1", "localhost", "::1", "[::1]"].contains(url.host ?? "") && ["http", "https"].contains(url.scheme ?? "")
    }
    func groupURL(_ value: String) -> URL? {
        if let local = URLComponents(string: value), let config = configuration,
           local.scheme == "http", ["127.0.0.1", "localhost"].contains(local.host ?? ""),
           local.port == config.port, local.user == nil, local.password == nil,
           local.query == nil, local.fragment == nil,
           local.path.range(of: "^/group-windows/[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil { return local.url }
        guard let parts = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/", parts.port == nil || (1...65535).contains(parts.port!),
              scheme == "https" || (scheme == "http" && ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host)) else { return nil }
        var normalized = parts; normalized.scheme = scheme; normalized.host = host; normalized.path = "/"
        return normalized.url
    }
    func isAccountCenter(_ url: URL) -> Bool {
        guard let config = configuration, url.user == nil, url.password == nil else { return false }
        var value = config.environment["STARPORT_ACCOUNT_URL"]
        if value == nil, let data = try? Data(contentsOf: URL(fileURLWithPath: config.root).appendingPathComponent("config/account-center.json")),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: String] { value = object["url"] }
        guard let value = value, let account = URL(string: value),
              url.scheme == account.scheme, url.host?.lowercased() == account.host?.lowercased(),
              (url.port ?? (url.scheme == "https" ? 443 : 80)) == (account.port ?? (account.scheme == "https" ? 443 : 80)) else { return false }
        return url.path == "/account" || url.path.hasPrefix("/account/")
    }

    @discardableResult func openWindow(configuration webConfiguration: WKWebViewConfiguration = WKWebViewConfiguration(), url: URL? = nil, groupOrigin: URL? = nil) -> StarPortWindow {
        nextNumber += 1
        let controller = StarPortWindow(owner: self, number: nextNumber, configuration: webConfiguration, groupOrigin: groupOrigin)
        windows.append(controller); controller.showWindow(nil); NSApp.activate(ignoringOtherApps: true)
        if let url = url { controller.webView.load(URLRequest(url: url)); return controller }
        controller.webView.loadHTMLString("<html lang='en'><meta charset='utf-8'><body style='font:16px system-ui;background:#0d1725;color:#e3edf5;display:grid;place-items:center;height:90vh'>Opening Starport…</body></html>", baseURL: nil)
        let config = configuration!
        startup.async {
            do {
                if let audit = config.proxyAudit {
                    _ = try Self.run(config, config.python, [audit], failure: "The configured network startup check failed. Check your local proxy and firewall configuration.")
                }
                let output = try Self.run(config, config.node, [config.root + "/scripts/launch.mjs", "--no-open"],
                    failure: "Could not start the local Starport service. Check server.log in the Starport data folder.",
                    capture: config.packaged == true)
                let address = output.split(whereSeparator: \.isNewline).last.flatMap { URL(string: String($0)) }
                DispatchQueue.main.async {
                    if let port = address?.port, address?.host == "127.0.0.1" { self.configuration.port = port }
                    if self.windows.contains(where: { $0 === controller }) {
                        controller.webView.load(URLRequest(url: URL(string: "http://127.0.0.1:\(self.configuration.port)/")!))
                    }
                }
            } catch {
                DispatchQueue.main.async { self.showError("Cannot open Starport", error.localizedDescription, window: controller.window) }
            }
        }
        return controller
    }

    nonisolated private static func run(_ config: Configuration, _ executable: String, _ arguments: [String], failure: String, capture: Bool = false) throws -> String {
        let process = Process(); process.executableURL = URL(fileURLWithPath: executable); process.arguments = arguments
        process.currentDirectoryURL = URL(fileURLWithPath: config.root)
        var environment = ProcessInfo.processInfo.environment
        config.environment.forEach { environment[$0.key] = $0.value }
        environment["PATH"] = URL(fileURLWithPath: config.node).deletingLastPathComponent().path + ":" + NSHomeDirectory() + "/.local/bin:" + (environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
        process.environment = environment
        // Startup only needs the exit status. Avoid keeping a pipe open across
        // detached server processes; their own output goes to server.log.
        process.standardInput = FileHandle.nullDevice
        let output = Pipe()
        if capture { process.standardOutput = output } else { process.standardOutput = FileHandle.nullDevice }
        process.standardError = FileHandle.nullDevice
        let completion = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in completion.signal() }
        try process.run()
        guard completion.wait(timeout: .now() + 60) == .success else {
            if process.isRunning { process.terminate() }
            throw NSError(domain: "StarPort", code: 1, userInfo: [NSLocalizedDescriptionKey: failure + "\nStartup timed out. Please try again."])
        }
        if process.terminationStatus != 0 { throw NSError(domain: "StarPort", code: Int(process.terminationStatus), userInfo: [NSLocalizedDescriptionKey: failure]) }
        return capture ? String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self) : ""
    }
    func showError(_ title: String, _ message: String, window: NSWindow? = nil) {
        let alert = NSAlert(); alert.messageText = title; alert.informativeText = message; alert.addButton(withTitle: "OK")
        if let window = window { alert.beginSheetModal(for: window) } else { alert.runModal() }
    }
    private func activeView() -> WKWebView? { windows.first { $0.window === NSApp.keyWindow }?.webView }
    @objc private func newWindow() {
        guard configuration != nil else { return }
        if let origin = windows.first(where: { $0.window === NSApp.keyWindow })?.groupOrigin {
            if origin.path.hasPrefix("/group-windows/") {
                activeView()?.evaluateJavaScript("globalThis.StarportGroupDesktop?.newWindow()", completionHandler: nil)
            } else { openWindow(url: origin, groupOrigin: origin) }
        } else { openWindow() }
    }
    @objc private func reloadPage() { activeView()?.reload() }
    @objc private func goBack() { activeView()?.goBack() }
    @objc private func goForward() { activeView()?.goForward() }
    @objc private func zoomIn() { if let view = activeView() { view.pageZoom = min(2, view.pageZoom + 0.1) } }
    @objc private func zoomOut() { if let view = activeView() { view.pageZoom = max(0.6, view.pageZoom - 0.1) } }
    @objc private func resetZoom() { activeView()?.pageZoom = 1 }

    private func localized(_ chinese: String, _ english: String) -> String { usesChinese ? chinese : english }

    private func showShortcutMessage(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: localized("好", "OK"))
        if let window = NSApp.keyWindow { alert.beginSheetModal(for: window) }
        else { alert.runModal() }
    }

    private func shortcutTarget() -> URL? {
        let bundle = Bundle.main.bundleURL.resolvingSymlinksInPath()
        let volume = try? bundle.resourceValues(forKeys: [.volumeIsReadOnlyKey])
        let translocated = bundle.path.hasPrefix("/private/var/folders/") && bundle.pathComponents.contains("AppTranslocation")
        if translocated || volume?.volumeIsReadOnly == true {
            showShortcutMessage(localized("请先安装星港", "Install Starport first"),
                                localized("将星港拖到「应用程序」文件夹，退出当前副本，再从「应用程序」打开星港。",
                                          "Drag Starport to Applications, quit this copy, then open Starport from Applications."))
            return nil
        }
        return bundle
    }

    @objc private func createDesktopAlias() {
        guard let bundle = shortcutTarget() else { return }
        do {
            let desktop = try FileManager.default.url(for: .desktopDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
            try DesktopAlias.create(for: bundle, in: desktop)
            showShortcutMessage(localized("已创建桌面替身", "Desktop alias created"),
                                localized("双击桌面上的「\(DesktopAlias.name)」即可打开星港。",
                                          "Double-click \(DesktopAlias.name) on your desktop to open Starport."))
        } catch let error as POSIXError where error.code == .EEXIST {
            showShortcutMessage(localized("桌面上已有同名项目", "An item with that name already exists"),
                                localized("桌面上已有名为「\(DesktopAlias.name)」的项目，原项目已保留。",
                                          "The existing item named \(DesktopAlias.name) on your desktop was kept."))
        } catch {
            showShortcutMessage(localized("无法创建桌面替身", "Couldn’t create desktop alias"),
                                localized("如果 macOS 拒绝了访问，请在「系统设置 → 隐私与安全性 → 文件与文件夹」中允许星港访问桌面。",
                                          "If macOS denied access, allow Starport to access the Desktop in System Settings → Privacy & Security → Files and Folders.")
                                + "\n\n" + error.localizedDescription)
        }
    }

    @objc private func showKeepInDockInstructions() {
        guard shortcutTarget() != nil else { return }
        showShortcutMessage(localized("在程序坞中保留星港", "Keep Starport in the Dock"),
                            localized("按住 Control 点按程序坞中的星港图标，然后选择「选项 → 在程序坞中保留」。",
                                      "Control-click the Starport icon in the Dock, then choose Options → Keep in Dock."))
    }

    private func buildMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu { let item = NSMenuItem(title: title, action: nil, keyEquivalent: ""); let submenu = NSMenu(title: title); item.submenu = submenu; bar.addItem(item); return submenu }
        func add(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String, target: AnyObject? = nil) { let item = NSMenuItem(title: title, action: action, keyEquivalent: key); item.target = target; menu.addItem(item) }
        let app = menu("Starport")
        add(app, "About Starport", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), "", target: NSApp)
        if configuration.packaged == true {
            app.addItem(.separator())
            add(app, localized("创建桌面替身", "Create Desktop Alias"), #selector(createDesktopAlias), "", target: self)
            add(app, localized("如何在程序坞中保留…", "How to Keep in Dock…"), #selector(showKeepInDockInstructions), "", target: self)
        }
        app.addItem(.separator()); add(app, "Hide Starport", #selector(NSApplication.hide(_:)), "h", target: NSApp)
        app.addItem(.separator()); add(app, "Quit Starport", #selector(NSApplication.terminate(_:)), "q", target: NSApp)
        let file = menu("File")
        add(file, "New Window", #selector(newWindow), "n", target: self)
        add(file, "Close Window", #selector(NSWindow.performClose(_:)), "w")
        let edit = menu("Edit")
        for (title, action, key) in [("Undo", "undo:", "z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] { add(edit, title, NSSelectorFromString(action), key) }
        let view = menu("View"); add(view, "Reload Page", #selector(reloadPage), "r", target: self)
        add(view, "Back", #selector(goBack), "[", target: self); add(view, "Forward", #selector(goForward), "]", target: self)
        add(view, "Zoom In", #selector(zoomIn), "+", target: self); add(view, "Zoom Out", #selector(zoomOut), "-", target: self); add(view, "Actual Size", #selector(resetZoom), "0", target: self)
        let window = menu("Window"); NSApp.windowsMenu = window
        add(window, "Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(window, "Bring All to Front", #selector(NSApplication.arrangeInFront(_:)), "", target: NSApp)
        NSApp.mainMenu = bar
    }
}

let app = NSApplication.shared
let delegate = StarPortApplication()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()

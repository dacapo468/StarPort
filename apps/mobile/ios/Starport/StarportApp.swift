import AVFoundation
import Security
import SwiftUI
import UIKit
import WebKit

@main
struct StarportApp: App {
    var body: some Scene { WindowGroup { ComputersView().preferredColorScheme(.dark) } }
}

private enum L10n {
    static let isChinese: Bool = {
        guard let preferred = (Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first)?.lowercased() else { return false }
        return preferred == "zh" || preferred.hasPrefix("zh-") || preferred.hasPrefix("zh_")
    }()
    static func text(_ en: String, _ zh: String) -> String { isChinese ? zh : en }
}

private enum MobileFailure: LocalizedError {
    case invalid(String)
    case response(String, String)

    var errorDescription: String? {
        switch self {
        case .invalid(let message), .response(let message, _): return message
        }
    }

    var authCode: String? {
        guard case .response(_, let code) = self,
              ["DEVICE_AUTH_REQUIRED", "DEVICE_REVOKED"].contains(code) else { return nil }
        return code
    }
}

private enum Address {
    static func origin(_ value: String, plain: Bool = false) throws -> String {
        guard let url = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = url.host?.lowercased(), !host.isEmpty, let scheme = url.scheme?.lowercased(),
              url.user == nil, url.password == nil, (url.port == nil || (1...65535).contains(url.port!)),
              !plain || ((url.path.isEmpty || url.path == "/") && url.query == nil && url.fragment == nil),
              scheme == "https" || (scheme == "http" && route(host) < 2) else {
            throw MobileFailure.invalid(L10n.text("Enter a valid computer address. Public addresses require HTTPS.", "请输入有效的电脑地址。公网地址需要 HTTPS。"))
        }
        var result = URLComponents()
        result.scheme = scheme
        result.host = host
        let defaultPort = scheme == "https" ? 443 : 80
        if url.port != defaultPort { result.port = url.port }
        guard let origin = result.string else { throw MobileFailure.invalid(L10n.text("Invalid computer address", "电脑地址无效")) }
        return origin
    }

    private static func route(_ host: String) -> Int {
        if host.hasSuffix(".ts.net") { return 1 }
        if host == "127.0.0.1" || host == "localhost" || host.hasSuffix(".local") { return 0 }
        let fields = host.split(separator: ".", omittingEmptySubsequences: false)
        let ip = fields.compactMap { UInt8($0) }
        guard fields.count == 4, ip.count == 4, zip(fields, ip).allSatisfy({ String($0.0) == String($0.1) }) else { return 2 }
        if ip[0] == 100 && (64...127).contains(ip[1]) { return 1 }
        if ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) || (ip[0] == 172 && (16...31).contains(ip[1])) { return 0 }
        return 2
    }

    static func normalizeManualOrigin(_ value: String) throws -> String {
        let input = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if input.contains("://") { return try origin(input, plain: true) }
        let candidate = URLComponents(string: "https://" + input)
        let host = candidate?.host?.lowercased() ?? ""
        let privatePort = candidate?.port.map { $0 > 0 && ![443, 8443, 10000].contains($0) } ?? false
        let useHTTP = route(host) < 2 && (!host.hasSuffix(".ts.net") || privatePort)
        return try origin((useHTTP ? "http://" : "https://") + input, plain: true)
    }

    static func priority(_ origin: String) -> Int {
        guard let url = URLComponents(string: origin), url.scheme == "http" else { return 2 }
        return route(url.host ?? "")
    }

    static func label(_ origin: String) -> String {
        switch priority(origin) {
        case 0: return L10n.text("Local network", "局域网")
        case 1: return L10n.text("Private Tailscale", "Tailscale 内网")
        default: return URLComponents(string: origin)?.host?.hasSuffix(".ts.net") == true ? L10n.text("Direct internet", "外网直连") : "HTTPS"
        }
    }

    static func candidates(_ origins: [String]) -> [String] {
        var seen = Set<String>()
        return origins.prefix(6).compactMap { try? origin($0, plain: true) }.filter { seen.insert($0).inserted }
    }
}

private struct PairLink: Decodable {
    let v: Int
    let id: String
    let s: String
    let u: [String]

    static func parse(_ value: String) throws -> (id: String, secret: String, addresses: [String]) {
        let input = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard input.utf8.count <= 8192, let url = URLComponents(string: input), url.path == "/mobile/pair",
              url.query == nil, let fragment = url.percentEncodedFragment, fragment.hasPrefix("d=") else {
            throw MobileFailure.invalid(L10n.text("This is not a Starport pairing link", "这不是星港配对链接"))
        }
        let encoded = String(fragment.dropFirst(2))
        guard encoded.range(of: "^[A-Za-z0-9_-]{1,4096}$", options: .regularExpression) != nil,
              let bytes = Data(base64Encoded: encoded.replacingOccurrences(of: "-", with: "+")
                .replacingOccurrences(of: "_", with: "/") + String(repeating: "=", count: (4 - encoded.count % 4) % 4)),
              let data = try? JSONDecoder().decode(PairLink.self, from: bytes), data.v == 1,
              data.id.range(of: "^[A-Za-z0-9-]{1,64}$", options: .regularExpression) != nil,
              data.s.range(of: "^[A-Za-z0-9_-]{32}$", options: .regularExpression) != nil else {
            throw MobileFailure.invalid(L10n.text("Invalid pairing data", "配对数据无效"))
        }
        let origins = Address.candidates(data.u)
        guard origins.contains(try Address.origin(input)) else { throw MobileFailure.invalid(L10n.text("Invalid pairing address", "配对地址无效")) }
        return (data.id, data.s, origins)
    }
}

private struct Computer: Codable, Identifiable {
    let id: String
    let name: String
    var alias: String
    let addresses: [String]
    var active: String
    let deviceID: String
    var lastUsed: Date
    var label: String { alias.isEmpty ? name : alias }
}

private enum Credentials {
    private static func query(_ id: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.starport.mobile.direct",
         kSecAttrAccount as String: id]
    }

    static func load(_ id: String) -> String? {
        var query = query(id)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ value: String, for id: String) throws {
        let search = query(id)
        let data = Data(value.utf8)
        let update = SecItemUpdate(search as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        if update == errSecItemNotFound {
            var item = search
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { return }
        }
        throw MobileFailure.invalid(L10n.text("Could not save device credentials to Keychain", "未能将设备凭据写入钥匙串"))
    }

    static func remove(_ id: String) { SecItemDelete(query(id) as CFDictionary) }
}

private struct MobileReply: Decodable {
    let app: String?
    let computerId: String
    let computerName: String
    let deviceId: String?
    let deviceToken: String?
    let urls: [String]?
    let activeTasks: Int?
    let awaitingApproval: Int?
    let asking: Int?
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private enum MobileAPI {
    struct Endpoint {
        let origin: String
        let status: MobileReply
    }
    private enum Attempt {
        case endpoint(Endpoint), denied(MobileFailure), unavailable, grace, deadline
    }

    private static let localSession = makeSession(requestTimeout: 2.5, resourceTimeout: 4.3)
    private static let httpsSession = makeSession(requestTimeout: 8, resourceTimeout: 10)

    private static func makeSession(requestTimeout: TimeInterval, resourceTimeout: TimeInterval) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = requestTimeout
        configuration.timeoutIntervalForResource = resourceTimeout
        return URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }

    static func request(_ origin: String, _ route: String, method: String = "GET", token: String? = nil,
                        payload: [String: String]? = nil) async throws -> (MobileReply, HTTPCookie?) {
        guard let url = URL(string: try Address.origin(origin, plain: true) + "/api/mobile/" + route) else {
            throw MobileFailure.invalid(L10n.text("Invalid computer address", "电脑地址无效"))
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue(token, forHTTPHeaderField: "X-Starport-Device") }
        if let payload {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(payload)
        }
        let (data, response) = try await (url.scheme == "https" ? httpsSession : localSession).data(for: request)
        guard let http = response as? HTTPURLResponse, data.count <= 65536 else {
            throw MobileFailure.invalid(L10n.text("Invalid response from computer", "电脑响应无效"))
        }
        guard (200..<300).contains(http.statusCode) else {
            let reason = (try? JSONDecoder().decode([String:String].self, from: data)) ?? [:]
            let code = reason["code"] ?? ""
            let fallback = reason["error"] ?? L10n.text("Connection failed (\(http.statusCode))", "连接失败 (\(http.statusCode))")
            let message: String
            if !L10n.isChinese {
                switch code {
                case "PAIR_INVALID": message = "Incorrect pairing code."
                case "PAIR_EXPIRED": message = "This pairing code has expired or was already used. Refresh it on your computer."
                case "PAIR_LOCKED": message = "Too many attempts. Refresh the pairing code on your computer."
                case "PAIR_RATE_LIMIT": message = "Too many attempts. Wait a minute, then try again."
                case "DEVICE_REVOKED": message = "Access revoked for this device."
                case "DEVICE_AUTH_REQUIRED": message = "Pairing required."
                default:
                    switch fallback {
                    case "手机连接已关闭": message = "Mobile connection is turned off."
                    case "配对数据无效": message = "Invalid pairing data."
                    case "手机连接已断开": message = "Mobile connection was disconnected."
                    case "请求需要设备令牌": message = "Device authorization required."
                    case "此操作仅限电脑端": message = "This action is only available on your computer."
                    default: message = fallback
                    }
                }
            } else {
                message = fallback
            }
            throw MobileFailure.response(message, code)
        }
        let cookie = http.value(forHTTPHeaderField: "Set-Cookie").flatMap { raw in
            HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie":raw], for: url).first { $0.name == "starport_device" }
        }
        return (try JSONDecoder().decode(MobileReply.self, from: data), cookie)
    }

    static func find(_ addresses: [String], id: String?, token: String?) async throws -> Endpoint {
        let answer = await withTaskGroup(of: Attempt.self) { group -> (Endpoint?, MobileFailure?) in
            for origin in Address.candidates(addresses) {
                group.addTask {
                    do {
                        let (ping, _) = try await request(origin, "ping")
                        guard ping.app == "starport-mobile", id == nil || ping.computerId == id else { return .unavailable }
                        guard let token else { return .endpoint(Endpoint(origin: origin, status: ping)) }
                        let (stat, _) = try await request(origin, "status-probe", token: token)
                        return stat.computerId == ping.computerId ? .endpoint(Endpoint(origin: origin, status: stat)) : .unavailable
                    } catch let error as MobileFailure {
                        return error.authCode == nil ? .unavailable : .denied(error)
                    } catch { return .unavailable }
                }
            }
            var best: Endpoint?
            var denied: MobileFailure?
            defer { group.cancelAll() }
            var remaining = Address.candidates(addresses).count
            group.addTask { try? await Task.sleep(nanoseconds: 10_000_000_000); return .deadline }
            while remaining > 0, let attempt = await group.next() {
                switch attempt {
                case .endpoint(let endpoint):
                    if Address.priority(endpoint.origin) == 0 { return (endpoint, nil) }
                    if best == nil {
                        group.addTask { try? await Task.sleep(nanoseconds: 350_000_000); return .grace }
                    }
                    if best == nil || Address.priority(endpoint.origin) < Address.priority(best!.origin) { best = endpoint }
                case .denied(let error):
                    if denied == nil || error.authCode == "DEVICE_REVOKED" { denied = error }
                case .unavailable: break
                case .grace, .deadline: return (best, denied)
                }
                remaining -= 1
            }
            return (best, denied)
        }
        if let best = answer.0 { return best }
        if let denied = answer.1 { throw denied }
        throw MobileFailure.invalid(L10n.text("Could not connect to this computer. Open Mobile connection on your computer and make sure remote access is on. If the connection is unstable, enter a public HTTPS address under Advanced network settings on your computer.", "暂时无法连接这台电脑。请在电脑上打开「手机连接」，确认远程通道已开启。若线路不稳定，可在电脑的「高级网络设置」中填写可用的公网 HTTPS 地址。"))
    }
}

private struct Workspace: Identifiable {
    let id = UUID()
    let computer: Computer
    let token: String
    let cookie: HTTPCookie
}

@MainActor
private final class Computers: ObservableObject {
    @Published var computers: [Computer] = []
    @Published var workspace: Workspace?
    @Published var busy = false
    @Published var error: String?
    @Published var authCode: String?
    @Published var states: [String: String] = [:]
    private let defaults = UserDefaults.standard
    private var last: String?
    private var refreshing = false

    init() {
        last = defaults.string(forKey: "direct.selected")
        if let data = defaults.data(forKey: "direct.computers"),
           let values = try? JSONDecoder().decode([Computer].self, from: data) { computers = values }
        order()
    }

    private func order() {
        let selected = last
        computers.sort { first,second in
            if first.id == selected { return second.id != selected }
            if second.id == selected { return false }
            return first.lastUsed > second.lastUsed
        }
    }

    private func save() {
        order()
        if let data = try? JSONEncoder().encode(computers) { defaults.set(data, forKey: "direct.computers") }
        defaults.set(last, forKey: "direct.selected")
    }

    func rename(_ computer: Computer, as alias: String) {
        guard let index = computers.firstIndex(where: { $0.id == computer.id }) else { return }
        computers[index].alias = String(alias.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        save()
    }

    func remove(_ computer: Computer) {
        computers.removeAll { $0.id == computer.id }
        if last == computer.id { last = nil }
        if workspace?.computer.id == computer.id { workspace = nil }
        Credentials.remove(computer.id)
        save()
    }

    func refresh() async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        let inputs = computers.map { ($0, Credentials.load($0.id)) }
        await withTaskGroup(of: (String,String).self) { group in
            for (computer,token) in inputs {
                group.addTask {
                    guard let token else { return (computer.id, L10n.text("Pairing required", "需要重新配对")) }
                    do {
                        let result = try await MobileAPI.find(computer.addresses, id: computer.id, token: token)
                        let state = result.status
                        let active = state.activeTasks ?? 0
                        let approvals = state.awaitingApproval ?? 0
                        let asking = state.asking ?? 0
                        let label = L10n.text(
                            "Online · \(Address.label(result.origin)) · \(active) running · \(approvals) \(approvals == 1 ? "approval" : "approvals") · \(asking) \(asking == 1 ? "question" : "questions")",
                            "在线 · \(Address.label(result.origin)) · \(active) 个任务 · \(approvals) 项待批准 · \(asking) 个提问"
                        )
                        return (computer.id,label)
                    } catch let error as MobileFailure {
                        return (computer.id,error.authCode == nil ? L10n.text("Offline", "离线") : L10n.text("Pairing required", "需要重新配对"))
                    } catch { return (computer.id,L10n.text("Offline", "离线")) }
                }
            }
            for await (id,label) in group { states[id] = label }
        }
    }

    func connect(_ computer: Computer) async {
        guard !busy else { return }
        guard let token = Credentials.load(computer.id) else { revoked("DEVICE_AUTH_REQUIRED"); return }
        busy = true
        defer { busy = false }
        do {
            let endpoint = try await MobileAPI.find(computer.addresses, id: computer.id, token: token)
            try await start(computer, at: endpoint.origin, token: token)
        } catch { handle(error) }
    }

    func pair(link: String, address: String = "", code: String = "") async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let endpoints: [String]
            let expectedID: String?
            let credential: [String: String]
            if !link.isEmpty {
                let input = try PairLink.parse(link)
                endpoints = input.addresses
                expectedID = input.id
                credential = ["secret": input.secret]
            } else {
                let sanitized = code.replacingOccurrences(of: "-", with: "")
                guard sanitized.range(of: "^[A-Za-z0-9]{8}$", options: .regularExpression) != nil else {
                    throw MobileFailure.invalid(L10n.text("Enter the 8-character pairing code", "请输入 8 位配对码"))
                }
                endpoints = [try Address.normalizeManualOrigin(address)]
                expectedID = nil
                credential = ["code": sanitized]
            }
            let endpoint = try await MobileAPI.find(endpoints, id: expectedID, token: nil)
            let existing = computers.first { $0.id == endpoint.status.computerId }
            guard existing != nil || computers.count < 24 else {
                throw MobileFailure.invalid(L10n.text("Remove a computer first", "请先移除一台电脑"))
            }
            let platform = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
            let input = credential.merging(["deviceName":UIDevice.current.model,"platform":platform]) { keep,_ in keep }
            let (reply, _) = try await MobileAPI.request(endpoint.origin, "pair", method: "POST", payload: input)
            guard reply.computerId == endpoint.status.computerId, let id = reply.deviceId, let token = reply.deviceToken,
                  token.range(of: "^sp_dev_[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
                throw MobileFailure.invalid(L10n.text("Computer response is missing device credentials", "电脑响应缺少设备凭据"))
            }
            let updated = Computer(id: reply.computerId, name: reply.computerName, alias: existing?.alias ?? "",
                addresses: Address.candidates([endpoint.origin]+endpoints+(reply.urls ?? [])),
                active: endpoint.origin, deviceID: id, lastUsed: Date())
            try Credentials.save(token, for: updated.id)
            upsert(updated)
            try await start(updated, at: endpoint.origin, token: token)
        } catch { handle(error) }
    }

    func revoked(_ code: String) {
        workspace = nil
        authCode = code
    }

    private func handle(_ error: Error) {
        if let code = (error as? MobileFailure)?.authCode { revoked(code) }
        else { self.error = error.localizedDescription }
    }

    private func upsert(_ value: Computer) {
        computers.removeAll { $0.id == value.id }
        computers.append(value)
        last = value.id
        save()
    }

    private func start(_ computer: Computer, at origin: String, token: String) async throws {
        let (reply,cookie) = try await MobileAPI.request(origin, "session", method: "POST", token: token, payload: [:])
        guard let cookie, cookie.value == token, reply.computerId == computer.id, reply.deviceId == computer.deviceID else {
            throw MobileFailure.invalid(L10n.text("Could not start device session", "未能建立设备会话"))
        }
        var used = computer
        used.active = origin
        used.lastUsed = Date()
        upsert(used)
        workspace = Workspace(computer: used, token: token, cookie: cookie)
    }
}

private struct ComputersView: View {
    @StateObject private var model = Computers()
    @State private var scan = false
    @State private var manual = false
    @State private var link = ""
    @State private var address = ""
    @State private var code = ""
    @State private var rename: Computer?
    @State private var alias = ""
    @State private var showingComputers = false
    private let navy = Color(red: 10/255, green: 19/255, blue: 33/255)
    private let accent = Color(red: 161/255, green: 223/255, blue: 248/255)

    var body: some View {
        ZStack {
            if let workspace = model.workspace {
                Workbench(workspace: workspace, computers: {
                    showingComputers = true
                    Task { await model.refresh() }
                }, auth: { model.revoked($0) }, failed: { message in
                    model.workspace = nil
                    model.error = message
                }).id(workspace.id)
                    .allowsHitTesting(!showingComputers)
                    .accessibilityHidden(showingComputers)
            }
            if model.workspace == nil || showingComputers {
                list.frame(maxWidth: 720)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(navy)
            }
        }
        .onChange(of: model.workspace?.id) { _ in showingComputers = false }
        .background(navy)
        .tint(accent)
        .overlay { if model.busy { ProgressView(L10n.text("Connecting…", "正在连接…")).padding(22).background(.regularMaterial).cornerRadius(14) } }
        .task {
            while !Task.isCancelled {
                await model.refresh()
                try? await Task.sleep(nanoseconds: 20_000_000_000)
            }
        }
        .sheet(isPresented: $scan) {
            VStack(spacing: 15) {
                HStack {
                    Text(L10n.text("Scan to add computer", "扫码添加电脑")).font(.headline)
                    Spacer()
                    Button(L10n.text("Close", "关闭")) { scan = false }
                }.padding(.horizontal)
                CameraScanner(result: { value in
                    scan = false
                    Task { await model.pair(link: value) }
                }, failure: { text in
                    scan = false
                    model.error = text
                })
                Button(L10n.text("Manual pairing", "手动配对")) {
                    scan = false
                    DispatchQueue.main.asyncAfter(deadline: .now()+0.35) { manual = true }
                }.padding()
            }.padding(.top)
        }
        .sheet(isPresented: $manual) {
            NavigationStack {
                Form {
                    TextField(L10n.text("Paste pairing link", "粘贴配对链接"), text: $link).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField(L10n.text("Computer address, e.g., https://xxx.ts.net or 192.168.1.10:3211", "电脑地址，如 https://xxx.ts.net 或 192.168.1.10:3211"), text: $address).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField(L10n.text("8-character pairing code", "8 位配对码"), text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled()
                }
                .navigationTitle(L10n.text("Manual pairing", "手动配对"))
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L10n.text("Cancel", "取消")) { manual = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L10n.text("Pair", "配对")) {
                            let current = (link.trimmingCharacters(in: .whitespacesAndNewlines),
                                           address.trimmingCharacters(in: .whitespacesAndNewlines),
                                           code.trimmingCharacters(in: .whitespacesAndNewlines))
                            manual = false
                            link = ""; address = ""; code = ""
                            Task { await model.pair(link: current.0, address: current.1, code: current.2) }
                        }
                    }
                }
            }
        }
        .alert(L10n.text("Rename computer", "重命名电脑"), isPresented: Binding(get: { rename != nil }, set: { if !$0 { rename = nil } })) {
            TextField(L10n.text("Display name", "显示名称"), text: $alias)
            Button(L10n.text("Cancel", "取消"), role: .cancel) { rename = nil }
            Button(L10n.text("Save", "保存")) { if let rename { model.rename(rename, as: alias) }; rename = nil }
        }
        .alert(model.authCode == "DEVICE_REVOKED" ? L10n.text("Access revoked for this device", "此设备的访问已撤销") : L10n.text("Pairing required", "需要重新配对"),
               isPresented: Binding(get: { model.authCode != nil }, set: { if !$0 { model.authCode = nil } })) {
            Button(L10n.text("Switch computers", "切换电脑"), role: .cancel) { model.authCode = nil }
            Button(L10n.text("Scan again", "重新扫码")) { model.authCode = nil; scan = true }
        } message: { Text(L10n.text("Open Mobile connection on your computer, refresh the QR code, and pair again.", "在电脑上打开「手机连接」，刷新二维码后重新配对。")) }
        .alert(L10n.text("Connection notice", "连接提示"), isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            Button(L10n.text("OK", "好"), role: .cancel) { model.error = nil }
        } message: { Text(model.error ?? "") }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Starport").font(.subheadline).foregroundStyle(accent)
            HStack {
                Text(L10n.text("My computers", "我的电脑")).font(.largeTitle.bold())
                Spacer()
                if model.workspace != nil {
                    Button(L10n.text("Back to workspace", "返回工作台")) { showingComputers = false }.buttonStyle(.bordered)
                }
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if model.computers.isEmpty { Text(L10n.text("Open Mobile connection on your computer, then scan the QR code or enter the pairing code.", "在电脑上打开「手机连接」，扫码或输入配对码。")).foregroundStyle(.secondary) }
                    ForEach(model.computers) { computer in
                        HStack {
                            Button {
                                if model.workspace?.computer.id == computer.id {
                                    showingComputers = false
                                } else {
                                    Task { await model.connect(computer) }
                                }
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(computer.label).font(.headline).foregroundStyle(.primary)
                                    Text(model.states[computer.id] ?? L10n.text("Checking · ", "正在检测 · ")+Address.label(computer.active))
                                        .font(.caption).foregroundStyle(.secondary)
                                }.frame(maxWidth: .infinity,alignment: .leading)
                            }.buttonStyle(.plain)
                            Menu {
                                Button(L10n.text("Rename", "重命名")) { alias = computer.alias; rename = computer }
                                Button(L10n.text("Refresh", "刷新")) { Task { await model.refresh() } }
                                Button(L10n.text("Remove", "移除"), role: .destructive) { model.remove(computer) }
                            } label: { Image(systemName: "ellipsis.circle").frame(width: 44,height: 44) }
                                .accessibilityLabel(Text(L10n.text("Manage \(computer.label)", "管理 \(computer.label)")))
                        }.padding(12).background(Color(red: 17/255, green: 30/255, blue: 51/255))
                            .cornerRadius(12)
                    }
                }
            }
            HStack {
                Button(L10n.text("Scan to add computer", "扫码添加电脑")) { scan = true }.buttonStyle(.borderedProminent)
                Button(L10n.text("Manual pairing", "手动配对")) { manual = true }.buttonStyle(.bordered)
            }.disabled(model.busy)
        }.padding(18)
    }
}

private struct Workbench: UIViewRepresentable {
    let workspace: Workspace
    let computers: () -> Void
    let auth: (String) -> Void
    let failed: (String) -> Void

    func makeCoordinator() -> Bridge { Bridge(view: self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "starportMobileHost")
        let script = """
        window.StarportMobileHost = {
          openComputers: () => webkit.messageHandlers.starportMobileHost.postMessage('computers'),
          onAuthRequired: code => webkit.messageHandlers.starportMobileHost.postMessage(code)
        };
        """
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.userContentController = controller
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.scrollView.contentInsetAdjustmentBehavior = .never
        guard let url = URL(string: workspace.computer.active+"/") else { return web }
        web.configuration.websiteDataStore.httpCookieStore.setCookie(workspace.cookie) { [weak web] in
            var request = URLRequest(url: url)
            request.setValue(workspace.token, forHTTPHeaderField: "X-Starport-Device")
            web?.load(request)
        }
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) { context.coordinator.view = self }

    static func dismantleUIView(_ view: WKWebView, coordinator: Bridge) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "starportMobileHost")
        view.stopLoading()
    }

    final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        var view: Workbench
        private var exportFiles = [ObjectIdentifier: URL]()
        private weak var exportWebView: WKWebView?
        init(view: Workbench) { self.view = view }
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            guard type == .microphone, frame.isMainFrame, origin.protocol == "https",
                  allows(webView.url), allows(frame.request.url), webView.url?.path == "/",
                  origin.host == webView.url?.host, (origin.port == 0 ? 443 : origin.port) == (webView.url?.port ?? 443)
            else { decisionHandler(.deny); return }
            decisionHandler(.prompt)
        }
        private func allows(_ url: URL?) -> Bool {
            guard let url, let origin = try? Address.origin(url.absoluteString) else { return false }
            return origin == view.workspace.computer.active
        }

        private func allowsNavigation(_ url: URL?) -> Bool {
            guard let url else { return false }
            let address = url.absoluteString
            return allows(url) || address == "about:blank" || url.scheme?.lowercased() == "data"
                || address.hasPrefix("blob:" + view.workspace.computer.active + "/")
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, allows(message.frameInfo.request.url), let action = message.body as? String else { return }
            if action == "computers" { view.computers() }
            else if ["DEVICE_REVOKED", "DEVICE_AUTH_REQUIRED"].contains(action) { view.auth(action) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if isExport(action.request.url), action.shouldPerformDownload { decisionHandler(.download); return }
            if allowsNavigation(action.request.url) { decisionHandler(.allow); return }
            if action.navigationType == .linkActivated, action.targetFrame?.isMainFrame != false { external(action.request.url) }
            decisionHandler(.cancel)
        }

        private func isExport(_ url: URL?) -> Bool {
            allows(url) && url?.path.range(of: #"^/api/chat-export-download/[A-Za-z0-9_-]{32}$"#, options: .regularExpression) != nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            let response = navigationResponse.response as? HTTPURLResponse
            let attachment = response?.value(forHTTPHeaderField: "Content-Disposition")?.hasPrefix("attachment;") == true
            decisionHandler(isExport(response?.url) && response?.statusCode == 200 && attachment ? .download : .allow)
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            if isExport(navigationAction.request.url) {
                exportWebView = webView
                download.delegate = self
            }
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            if isExport(navigationResponse.response.url) {
                exportWebView = webView
                download.delegate = self
            }
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                      completionHandler: @escaping (URL?) -> Void) {
            guard isExport(response.url), (response as? HTTPURLResponse)?.statusCode == 200 else {
                completionHandler(nil)
                return
            }
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                let name = URL(fileURLWithPath: suggestedFilename).lastPathComponent
                let file = directory.appendingPathComponent(["", ".", ".."].contains(name) ? "conversation" : name)
                exportFiles[ObjectIdentifier(download)] = file
                completionHandler(file)
            } catch {
                completionHandler(nil)
            }
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let file = exportFiles.removeValue(forKey: ObjectIdentifier(download)) else { return }
            guard let webView = exportWebView, let presenter = presenter(for: webView) else {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                return
            }
            let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = presenter.view
            share.popoverPresentationController?.sourceRect = presenter.view.bounds
            share.completionWithItemsHandler = { _, _, _, _ in
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
            presenter.present(share, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let file = exportFiles.removeValue(forKey: ObjectIdentifier(download)) {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
            guard let webView = exportWebView, let presenter = presenter(for: webView) else { return }
            let alert = UIAlertController(title: L10n.text("Could not save download", "无法保存下载"), message: L10n.text("Try exporting again.", "请重新导出后再试。"), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: L10n.text("OK", "好"), style: .default))
            presenter.present(alert, animated: true)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if allowsNavigation(action.request.url) { webView.load(action.request) }
            else if action.navigationType == .linkActivated { external(action.request.url) }
            return nil
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(); return }
            let dialog = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            dialog.addAction(UIAlertAction(title: L10n.text("OK", "好"), style: .default) { _ in completionHandler() })
            presenter.present(dialog, animated: true)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(false); return }
            let dialog = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            dialog.addAction(UIAlertAction(title: L10n.text("Cancel", "取消"), style: .cancel) { _ in completionHandler(false) })
            dialog.addAction(UIAlertAction(title: L10n.text("OK", "确定"), style: .default) { _ in completionHandler(true) })
            presenter.present(dialog, animated: true)
        }

        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (String?) -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(nil); return }
            let dialog = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            dialog.addTextField { $0.text = defaultText }
            dialog.addAction(UIAlertAction(title: L10n.text("Cancel", "取消"), style: .cancel) { _ in completionHandler(nil) })
            dialog.addAction(UIAlertAction(title: L10n.text("OK", "确定"), style: .default) { [weak dialog] _ in
                completionHandler(dialog?.textFields?.first?.text)
            })
            presenter.present(dialog, animated: true)
        }

        private func presenter(for webView: WKWebView) -> UIViewController? {
            guard var controller = webView.window?.rootViewController else { return nil }
            while let presented = controller.presentedViewController { controller = presented }
            guard !controller.isBeingDismissed, !(controller is UIAlertController) else { return nil }
            return controller
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { view.failed(error.localizedDescription) }
        }

        private func external(_ url: URL?) {
            if let url, let scheme = url.scheme?.lowercased(), ["http","https"].contains(scheme) { UIApplication.shared.open(url) }
        }
    }
}

private struct CameraScanner: UIViewControllerRepresentable {
    let result: (String) -> Void
    let failure: (String) -> Void

    func makeUIViewController(context: Context) -> CameraView {
        let view = CameraView()
        view.result = result
        view.failure = failure
        return view
    }

    func updateUIViewController(_ uiViewController: CameraView, context: Context) {}
}

private final class CameraView: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var result: ((String) -> Void)?
    var failure: ((String) -> Void)?
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "starport.camera")
    private var preview: AVCaptureVideoPreviewLayer?
    private var closed = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: prepare()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted { self?.prepare() } else { self?.failure?(L10n.text("Camera access denied. Use manual pairing instead.", "未获相机授权。可以使用手动配对。")) }
                }
            }
        default: failure?(L10n.text("Camera access denied. Use manual pairing instead.", "未获相机授权。可以使用手动配对。"))
        }
    }

    private func prepare() {
        guard !closed else { return }
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        preview = layer
        queue.async { [weak self] in
            guard let self else { return }
            let capture = self.session
            guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
                  capture.canAddInput(input) else {
                DispatchQueue.main.async { [weak self] in self?.failure?(L10n.text("No camera available. Use manual pairing instead.", "找不到可用的相机。可以使用手动配对。")) }
                return
            }
            capture.beginConfiguration()
            capture.addInput(input)
            let output = AVCaptureMetadataOutput()
            guard capture.canAddOutput(output) else {
                capture.commitConfiguration()
                DispatchQueue.main.async { [weak self] in self?.failure?(L10n.text("Camera cannot scan QR codes right now.", "相机暂时无法扫码。")) }
                return
            }
            capture.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            guard output.availableMetadataObjectTypes.contains(.qr) else {
                capture.commitConfiguration()
                DispatchQueue.main.async { [weak self] in self?.failure?(L10n.text("Camera cannot scan QR codes right now.", "相机暂时无法扫码。")) }
                return
            }
            output.metadataObjectTypes = [.qr]
            capture.commitConfiguration()
            capture.startRunning()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
        guard let interface = view.window?.windowScene?.interfaceOrientation,
              let connection = preview?.connection, connection.isVideoOrientationSupported,
              let orientation = AVCaptureVideoOrientation(rawValue: interface.rawValue) else { return }
        connection.videoOrientation = orientation
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        closed = true
        let capture = session
        queue.async { if capture.isRunning { capture.stopRunning() } }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                        from connection: AVCaptureConnection) {
        guard !closed else { return }
        for case let code as AVMetadataMachineReadableCodeObject in objects {
            if let text = code.stringValue, (try? PairLink.parse(text)) != nil {
                closed = true
                result?(text)
                break
            }
        }
    }
}

#if DIRECT_BUILD
import AppKit
import Security
import SwiftUI
import WebKit

#if STRIPE_SANDBOX
enum SandboxRun {
    static let storage = "com.mcode.phoneasmonitor.stripesandbox." + (UserDefaults.standard.string(forKey: "TestRun") ?? "first")
    static let licenseURL = URL(string: "http://127.0.0.1:18651/api/license")!
}
#endif

private struct SavedLicense: Codable {
    var code: String
    var confirmedUntil: Date?

    static func fresh() throws -> Self {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw SetupError("Could not generate a recovery code. Try again.")
        }
        return Self(code: bytes.map { String(format: "%02x", $0) }.joined())
    }

#if STRIPE_SANDBOX
    private static let service = SandboxRun.storage
#else
    private static let service = "com.mcode.phoneasmonitor.direct"
#endif
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: "lifetime"
    ]

    static func read() throws -> Self {
        var q = query
        q[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        if status == errSecItemNotFound {
            let record = try fresh()
            try record.save()
            return record
        }
        guard status == errSecSuccess, let data = result as? Data else {
            throw SetupError("Unlock your Mac keychain and try again.")
        }
        return try JSONDecoder().decode(Self.self, from: data)
    }

    func save() throws {
        let data = try JSONEncoder().encode(self)
        let update = [kSecValueData as String: data]
        let status = SecItemUpdate(Self.query as CFDictionary, update as CFDictionary)
        if status == errSecSuccess { return }
        if status == errSecItemNotFound {
            var item = Self.query
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            item[kSecValueData as String] = data
            if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { return }
        }
        throw SetupError("Could not save your license in the Mac keychain.")
    }
}

@MainActor final class DirectUnlock: ObservableObject {
    static let displayPrice = "€6.99"
    @Published private(set) var unlocked = false
    @Published private(set) var busy = false
    @Published private(set) var message = ""
    @Published var checkout: URL?
    var onRevocation: (() -> Void)?
    private var saved: SavedLicense?
    private var monitor: Task<Void, Never>?
    private var awaitingPayment = false
    private var lastCheck = Date.distantPast

    func start() {
        guard monitor == nil else { return }
        do {
            saved = try SavedLicense.read()
            unlocked = (saved?.confirmedUntil ?? .distantPast) > Date()
        } catch { message = error.localizedDescription }
        monitor = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshAfterActivation()
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }
    deinit { monitor?.cancel() }

    func refreshAfterActivation() async {
        let interval: TimeInterval = awaitingPayment ? 5 : 900
        if Date().timeIntervalSince(lastCheck) >= interval { await check() }
    }

    static func normalizedRecoveryCode(_ input: String) -> String? {
        let code = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard code.utf8.count == 64, code.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
        return code
    }

    @discardableResult
    func check(openCheckout: Bool = false, recovery: String? = nil) async -> String? {
        guard !busy else { return "A license check is in progress. Try again in a moment." }
        busy = true
        lastCheck = Date()
        defer { busy = false }
        do {
            var current = try saved ?? SavedLicense.read()
            if let recovery {
                guard let cleaned = Self.normalizedRecoveryCode(recovery) else {
                    throw SetupError("Enter the 64-character recovery code saved after your purchase.")
                }
                current = SavedLicense(code: cleaned)
            }
#if STRIPE_SANDBOX
            var request = URLRequest(url: SandboxRun.licenseURL)
#else
            var request = URLRequest(url: URL(string: "https://phone-as-monitor-mcode.web.app/api/license")!)
#endif
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.timeoutInterval = 12
            request.httpBody = try JSONEncoder().encode(["license": current.code])
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode
#if STRIPE_SANDBOX
            if status == 503 { throw SetupError("The test payment service is connecting. Try again in a moment.") }
#endif
            if status == 404 {
                throw SetupError("Website purchases are not open yet. Check back here soon.")
            }
            guard status == 200 else { throw SetupError("The license service is unavailable. Try again.") }
            struct Reply: Decodable { let active: Bool; let checkout: URL? }
            let reply = try JSONDecoder().decode(Reply.self, from: data)
            if recovery != nil && !reply.active { throw SetupError("No active purchase was found for that recovery code.") }
            current.confirmedUntil = reply.active ? Date().addingTimeInterval(7 * 86400) : nil
            try current.save()
            saved = current
            setAccess(reply.active)
            if reply.active {
                awaitingPayment = false
                checkout = nil
                message = ""
            } else if openCheckout {
                guard let url = reply.checkout, url.scheme == "https", url.host == "buy.stripe.com" else {
                    throw SetupError("Checkout is currently unavailable. Please try again.")
                }
#if STRIPE_SANDBOX
                guard url.path.hasPrefix("/test_") else { throw SetupError("A Stripe sandbox checkout is required.") }
#endif
                awaitingPayment = true
                message = "After payment, return here to check your purchase."
                checkout = url
            } else {
                message = awaitingPayment ? "Waiting for Stripe to confirm payment…" : ""
            }
            return nil
        } catch {
            if (saved?.confirmedUntil ?? .distantPast) <= Date() { setAccess(false) }
            let detail: String
#if STRIPE_SANDBOX
            if error is URLError {
                detail = "The local test service is offline. Open Start Sandbox.command, then choose Check purchase."
            } else { detail = error.localizedDescription }
#else
            detail = error.localizedDescription
#endif
            if recovery == nil { message = detail }
            return detail
        }
    }

    private func setAccess(_ value: Bool) {
        if unlocked && !value { onRevocation?() }
        unlocked = value
    }

    func copyRecoveryCode() {
        guard unlocked, let saved else { return }
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(saved.code, forType: .string)
        message = "Recovery code copied. Save it in your password manager."
    }
}

private struct PaymentPage: NSViewRepresentable {
    let url: URL
    final class Navigation: NSObject, WKUIDelegate {
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if navigationAction.targetFrame == nil, let url = navigationAction.request.url, url.scheme == "https" {
                NSWorkspace.shared.open(url)
            }
            return nil
        }
    }
    func makeCoordinator() -> Navigation { Navigation() }
    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.uiDelegate = context.coordinator
        view.load(URLRequest(url: url))
        return view
    }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

// A menu bar app can present its sheet while another app owns the key window.
private struct CheckoutWindowAnchor: NSViewRepresentable {
    let view: NSView
    func makeNSView(context: Context) -> NSView { view }
    func updateNSView(_ nsView: NSView, context: Context) {}
}

private struct CheckoutSheet: View {
    let url: URL
    let anchor: NSView
    let done: () -> Void
    private var screenSize: CGSize {
        (anchor.window?.screen ?? NSScreen.main)?.visibleFrame.size ?? CGSize(width: 1024, height: 768)
    }
    @State private var updatedSize: CGSize?

    private func fitToWindow() {
        guard let window = anchor.window, let screen = window.screen else { return }
        let visible = screen.visibleFrame
        // An open sheet stays attached below the title bar when the parent moves.
        updatedSize = CGSize(width: visible.width, height: min(visible.height, window.frame.maxY - visible.minY))
    }

    var body: some View {
        // Leave space for the parent title bar and the sheet's window margins.
        let available = updatedSize ?? screenSize
        let height = min(960, max(1, available.height - 48))
        let width = min(640, max(1, available.width - 32), max(440, floor(height * 0.8)))
        VStack(spacing: 0) {
            HStack {
                Text("Secure checkout with Stripe").font(.headline)
                Spacer()
                Link("Open in browser", destination: url)
                Button("Done", action: done)
            }.padding(.horizontal, 16).padding(.vertical, 8)
            Divider()
            PaymentPage(url: url)
        }
        .frame(width: width, height: height)
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didMoveNotification, object: anchor.window)) { _ in
            fitToWindow()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didChangeScreenNotification, object: anchor.window)) { _ in
            fitToWindow()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            fitToWindow()
        }
    }
}

private struct RestoreLicenseSheet: View {
    @ObservedObject var unlock: DirectUnlock
    @Environment(\.dismiss) private var dismiss
    @FocusState private var fieldFocused: Bool
    @State private var code = ""
    @State private var error: String?
    @State private var restoring = false

    private var canRestore: Bool {
        DirectUnlock.normalizedRecoveryCode(code) != nil && !unlock.busy && !restoring
    }

    private func restore() {
        guard canRestore else { return }
        restoring = true
        Task {
            error = await unlock.check(recovery: code)
            restoring = false
            if error == nil { dismiss() } else { fieldFocused = true }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Restore your license").font(.title2.bold()).accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: 6) {
                Text("Paste your 64-character recovery code.").foregroundStyle(.secondary)
                SecureField("Recovery code", text: $code)
                    .textFieldStyle(.roundedBorder)
                    .controlSize(.large)
                    .focused($fieldFocused)
                    .disabled(restoring)
                    .onSubmit(restore)
                    .onChange(of: code) { _ in error = nil }
                if let error {
                    Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                } else if !code.isEmpty && DirectUnlock.normalizedRecoveryCode(code) == nil {
                    Text("The code contains 64 characters, using 0–9 and A–F.")
                        .foregroundStyle(.secondary).font(.callout)
                }
            }
            Link("Lost your code? Contact support", destination: URL(string: "mailto:hello@mcode.hr?subject=Lost%20license%20recovery%20code")!)
                .help("Include the email used at checkout and your receipt number or approximate purchase date.")
            HStack {
                if restoring { ProgressView().controlSize(.small).accessibilityLabel("Restoring license") }
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction).disabled(restoring)
                Button("Restore license", action: restore).keyboardShortcut(.defaultAction).disabled(!canRestore)
            }
        }
        .padding(24)
        .frame(width: 420, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .onAppear { fieldFocused = true }
        .interactiveDismissDisabled(restoring)
    }
}

struct DirectControlRoom: View {
    @ObservedObject var unlock: DirectUnlock
    @ObservedObject var session: Session
    @ObservedObject var guide: SetupGuide
    @State private var recovering = false
    @State private var checkoutAnchor = NSView()
    var body: some View {
        VStack(alignment: .leading) {
            if unlock.unlocked {
                ControlRoom(session: session, guide: guide)
                Divider()
                HStack {
                    Label("Lifetime access active", systemImage: "checkmark.circle.fill")
                    Spacer()
                    Button("Copy license recovery code") { unlock.copyRecoveryCode() }
                }.padding(.horizontal)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 64, height: 64)
                        Text("Use your phone as a second monitor.").font(.largeTitle.bold())
                        Text("One payment unlocks the extended display and touch controls. Save your recovery code to use your purchase again.")
#if STRIPE_SANDBOX
                        Text("Stripe sandbox · Use test card 4242 4242 4242 4242, any future expiry and any three-digit CVC.")
                            .font(.callout).textSelection(.enabled)
#endif
                        Button("Unlock for life · \(DirectUnlock.displayPrice)") { Task { await unlock.check(openCheckout: true) } }.buttonStyle(.borderedProminent)
                        Button("Check purchase") { Task { await unlock.check() } }
                        Button("Restore with a recovery code…") { recovering = true }
                            .buttonStyle(.link)
                            .sheet(isPresented: $recovering) { RestoreLicenseSheet(unlock: unlock) }
                        if unlock.busy { ProgressView("Checking your license…").controlSize(.small) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(28)
                }
                .disabled(unlock.busy && !recovering)
            }
            if !unlock.message.isEmpty { Text(unlock.message).font(.callout).padding(.horizontal) }
        }.padding(.bottom, 10)
        .background(CheckoutWindowAnchor(view: checkoutAnchor).frame(width: 0, height: 0))
        .sheet(isPresented: Binding(get: { unlock.checkout != nil }, set: { if !$0 { unlock.checkout = nil } })) {
            if let url = unlock.checkout {
                CheckoutSheet(url: url, anchor: checkoutAnchor) {
                    unlock.checkout = nil
                    Task { await unlock.check() }
                }
            }
        }
    }
}
#endif

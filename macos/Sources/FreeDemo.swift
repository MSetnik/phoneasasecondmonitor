#if STORE_BUILD || DIRECT_BUILD
import Security
import SwiftUI

enum DemoStartRecord {
    static func loadOrCreate(_ now: Date, service: String) throws -> Date {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "first-launch"
        ]
        var read = query
        read[kSecReturnData as String] = true
        func readStart() throws -> Date? {
            var result: CFTypeRef?
            let status = SecItemCopyMatching(read as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = result as? Data else {
                throw SetupError("Unlock your Mac keychain to check your free demo.")
            }
            return try JSONDecoder().decode(Date.self, from: data)
        }
        if let existing = try readStart() { return existing }
        var item = query
        item[kSecAttrLabel as String] = "Phone as a Second Monitor – Free Demo"
        item[kSecValueData as String] = try JSONEncoder().encode(now)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecSuccess { return now }
        if status == errSecDuplicateItem, let existing = try readStart() { return existing }
        throw SetupError("Unlock your Mac keychain and try the free demo again.")
    }
}

@MainActor final class FreeDemo: ObservableObject {
    static let duration: TimeInterval = 20 * 60
    @Published private(set) var secondsLeft = 0
    @Published private(set) var storageError = false
    @Published var showingPurchase = false
    private let now: () -> Date
    private let uptime: () -> TimeInterval
    private let loadStart: (Date) throws -> Date
    private var startDate: Date?
    private var uptimeLimit: TimeInterval = 0
    private var timer: Timer?
    var onExpiry: (() -> Void)?

    init(now: @escaping () -> Date = Date.init,
         uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         loadStart: @escaping (Date) throws -> Date = {
#if STRIPE_SANDBOX
             try DemoStartRecord.loadOrCreate($0, service: SandboxRun.storage + ".free-demo")
#else
             try DemoStartRecord.loadOrCreate($0, service: (Bundle.main.bundleIdentifier ?? appDisplayName) + ".free-demo")
#endif
         }) {
        self.now = now
        self.uptime = uptime
        self.loadStart = loadStart
    }
    deinit { timer?.invalidate() }

    // Both the permission checks and UI read the same expiration, even between timer ticks.
    var remaining: Int {
        guard let startDate else { return 0 }
        let elapsed = now().timeIntervalSince(startDate)
        guard elapsed >= 0 else { return 0 }
        return Int(ceil(max(0, min(Self.duration - elapsed, uptimeLimit - uptime()))))
    }

    func start() {
        if startDate == nil {
            let date = now()
            do {
                let start = try loadStart(date)
                startDate = start
                uptimeLimit = uptime() + min(Self.duration, max(0, Self.duration - date.timeIntervalSince(start)))
                storageError = false
            } catch {
                storageError = true
                return
            }
        }
        refresh()
        guard secondsLeft > 0, timer == nil else { return }
        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func refresh() {
        let seconds = remaining
        let ended = secondsLeft > 0 && seconds == 0
        if secondsLeft != seconds { secondsLeft = seconds }
        if seconds == 0 {
            timer?.invalidate()
            timer = nil
            // Once expired, a later clock adjustment in this process cannot reopen the demo.
            uptimeLimit = min(uptimeLimit, uptime())
        }
        if ended { onExpiry?() }
    }

    var clockText: String { String(format: "%02d:%02d", secondsLeft / 60, secondsLeft % 60) }
}

#if STORE_BUILD
typealias EditionUnlock = LifetimeUnlock
#else
typealias EditionUnlock = DirectUnlock
#endif

struct LicensedControls: View {
    @ObservedObject var unlock: EditionUnlock
    @ObservedObject var demo: FreeDemo
    @ObservedObject var session: Session
    @ObservedObject var guide: SetupGuide

    private var terms: String {
#if STORE_BUILD
        let price = unlock.product.map { " · " + $0.displayPrice } ?? ""
#else
        let price = " · " + DirectUnlock.displayPrice
#endif
        return "Sharing stops after 20 minutes from first launch. Lifetime unlock" + price + ". No automatic charge."
    }

    var body: some View {
        let trying = !unlock.unlocked && demo.secondsLeft > 0
        VStack(spacing: 0) {
            if trying {
                HStack {
                    if demo.showingPurchase || !guide.showsScreenRequest {
                        Button(demo.showingPurchase ? "Back to demo" : "Purchase or restore…") { demo.showingPurchase.toggle() }
                            .buttonStyle(.link)
                    }
                    Spacer()
                    Label("Free demo · " + demo.clockText, systemImage: "timer")
                        .font(.callout.monospacedDigit().weight(.semibold))
                }.padding(.horizontal, 20).padding(.vertical, 8)
                Divider()
            }
            if trying && !demo.showingPurchase {
                ControlRoom(session: session, guide: guide)
                Divider()
                Text(terms)
                    .font(.caption).foregroundStyle(.secondary).padding(10)
            } else {
                if !unlock.unlocked && !trying {
                    HStack {
                        if demo.storageError {
                            Text("Unlock your Mac keychain to check demo access.")
                            Button("Try again") { demo.start() }
                        } else {
                            Label("Your 20-minute demo has ended.", systemImage: "timer")
                        }
                        Spacer()
                    }.font(.callout).padding(.horizontal, 20).padding(.vertical, 8)
                    Divider()
                }
#if STORE_BUILD
                StoreControlRoom(unlock: unlock, session: session, guide: guide)
#else
                DirectControlRoom(unlock: unlock, session: session, guide: guide)
#endif
            }
        }.onChange(of: unlock.unlocked) { bought in if bought { demo.showingPurchase = false } }
    }
}
#endif

#if STORE_BUILD
import StoreKit
import SwiftUI

@MainActor final class LifetimeUnlock: ObservableObject {
    static let productID = "com.mcode.phoneasmonitor.lifetime"
    @Published private(set) var unlocked = false
    @Published private(set) var checking = true
    @Published private(set) var busy = false
    @Published private(set) var product: Product?
    @Published private(set) var message = ""
    var onRevocation: (() -> Void)?
    private var observer: Task<Void, Never>?
    private var entitlementRead = 0

    func start() {
        guard observer == nil else { return }
        observer = Task { [weak self] in
            for await result in StoreKit.Transaction.updates {
                guard let self else { return }
                await self.receive(result)
            }
        }
        Task { await refreshAccess(); if !unlocked { await loadProduct() } }
    }

    deinit { observer?.cancel() }

    private func refreshAccess() async {
        entitlementRead += 1
        let read = entitlementRead
        var active = false
        for await entry in StoreKit.Transaction.currentEntitlements {
            if case .verified(let transaction) = entry, transaction.productID == Self.productID,
               transaction.revocationDate == nil { active = true }
        }
        guard read == entitlementRead else { return }
        setAccess(active)
        checking = false
    }

    func refreshAfterActivation() async {
        guard !checking, !busy else { return }
        await refreshAccess()
    }

    private func setAccess(_ value: Bool) {
        let stopSharing = unlocked && !value
        unlocked = value
        if stopSharing { onRevocation?() }
    }

    private func receive(_ result: VerificationResult<StoreKit.Transaction>) async {
        switch result {
        case .verified(let transaction) where transaction.productID == Self.productID:
            entitlementRead += 1
            setAccess(transaction.revocationDate == nil)
            checking = false
            message = transaction.revocationDate == nil ? "" : "Your lifetime unlock is no longer active."
            await transaction.finish()
        case .unverified(let transaction, _) where transaction.productID == Self.productID:
            message = "Apple could not verify the purchase. Try Restore Purchases."
        default: break
        }
    }

    func loadProduct() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            product = try await Product.products(for: [Self.productID]).first { $0.id == Self.productID && $0.type == .nonConsumable }
            message = product == nil ? "The unlock is currently unavailable. Try again." : ""
        } catch { message = "The price could not be loaded. Check your connection and try again." }
    }

    func buy() async {
        guard let product, !busy, !unlocked else { return }
        busy = true
        message = ""
        defer { busy = false }
        do {
            let result: Product.PurchaseResult
            if #available(macOS 15.2, *), let window = NSApp.keyWindow ?? NSApp.mainWindow {
                result = try await product.purchase(confirmIn: window)
            } else {
                result = try await product.purchase()
            }
            switch result {
            case .success(let result): await receive(result)
            case .pending: message = "Your purchase is awaiting Apple’s approval. Your display will unlock once it is approved."
            case .userCancelled: break
            @unknown default: message = "Use Restore Purchases to check your purchase."
            }
        } catch { message = "Your purchase did not finish. Try again or select Restore Purchases." }
    }

    func restore() async {
        guard !busy else { return }
        busy = true
        message = ""
        defer { busy = false }
        do {
            try await AppStore.sync()
            await refreshAccess()
            if !unlocked { message = "No active purchase was found. Check that you are using the Apple Account you bought it with." }
        } catch { message = "Could not restore purchases. Check your Apple Account and connection, then try again." }
    }
}

struct StoreControlRoom: View {
    @ObservedObject var unlock: LifetimeUnlock
    @ObservedObject var session: Session
    @ObservedObject var guide: SetupGuide

    var body: some View {
        if unlock.unlocked {
            ControlRoom(session: session, guide: guide)
        } else if unlock.checking {
            ProgressView("Checking your purchase…").frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Image(nsImage: NSApplication.shared.applicationIconImage).resizable().frame(width: 72, height: 72)
                    Text("Use your phone as a second monitor.").font(.largeTitle.bold())
                    Text("Drag a Mac window onto your phone over Wi-Fi to keep notes or reference material in view.")
                    Text("One payment unlocks the second display and touch controls for this Apple Account.")
                    if let product = unlock.product {
                        Button("Unlock for life · " + product.displayPrice) { Task { await unlock.buy() } }.buttonStyle(.borderedProminent)
                    } else if !unlock.busy {
                        Button("Load price") { Task { await unlock.loadProduct() } }.buttonStyle(.borderedProminent)
                    }
                    Button("Restore Purchases") { Task { await unlock.restore() } }
                    if unlock.busy { ProgressView("Connecting to the App Store…").controlSize(.small) }
                    if !unlock.message.isEmpty { Text(unlock.message).font(.callout).textSelection(.enabled) }
                }.disabled(unlock.busy).frame(maxWidth: .infinity, alignment: .leading).padding(28)
            }
        }
    }
}
#endif

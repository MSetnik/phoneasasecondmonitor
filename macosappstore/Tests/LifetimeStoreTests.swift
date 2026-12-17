import AppKit
import Security
import StoreKitTest
import SwiftUI
import XCTest
@testable import PhoneAsMonitor

private final class TestFrameSource: DisplayCapturing {
    let touchBounds: CGRect? = CGRect(x: 0, y: 0, width: 800, height: 600)
    let refreshRate = 60
    var onFrame: ((Data) -> Void)?
    var onFailure: ((String) -> Void)?
    func start(size: DisplayLayout, fps: Int) async throws {
        let image = NSImage(size: NSSize(width: 8, height: 8), flipped: false) { bounds in
            NSColor.systemBlue.setFill()
            bounds.fill()
            return true
        }
        if let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
           let data = bitmap.representation(using: .jpeg, properties: [:]) { onFrame?(data) }
    }
    func resize(to size: DisplayLayout) async throws {}
    func stop() {}
    func setVideo(_ peer: VideoPeer?) {}
    func currentVideoFrame() -> CapturedVideoFrame? { nil }
}

@MainActor final class LifetimeStoreTests: XCTestCase {
    func eventually(_ stage: String, _ condition: @escaping () -> Bool) async throws {
        for _ in 0..<150 {
            if condition() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw NSError(domain: "LifetimeStoreTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out during \(stage)"])
    }

    func testScreenRequestWaitsForContinueAndRespectsDenial() throws {
        let preferences = try XCTUnwrap(UserDefaults(suiteName: "test.setup." + UUID().uuidString))
        var granted = false
        var requests = 0
        let guide = SetupGuide(preferences: preferences, checkScreen: { granted }, requestScreen: {
            requests += 1
            return false
        })
        let session = Session(makeCapture: { TestFrameSource() }, preferences: preferences)
        defer { session.stop() }
        guide.begin()
        XCTAssertTrue(guide.showsScreenRequest)
        record(ControlRoom(session: session, guide: guide), name: "mac-screen-request")
        XCTAssertEqual(requests, 0)

        guide.askForScreen()
        XCTAssertEqual(requests, 1)
        XCTAssertFalse(guide.showsScreenRequest)
        XCTAssertFalse(guide.screenAllowed)
        guide.connect(session)
        XCTAssertEqual(session.phase, .off)
        XCTAssertEqual(guide.step, .permissions)
        record(ControlRoom(session: session, guide: guide), name: "mac-screen-unavailable")

        guide.begin()
        guide.askForScreen()
        XCTAssertEqual(requests, 1)
        granted = true
        guide.refresh()
        XCTAssertTrue(guide.screenAllowed)
        XCTAssertFalse(guide.showsScreenRequest)
        XCTAssertEqual(session.phase, .off)
        XCTAssertEqual(requests, 1)
    }

    func testDemoDeadlineAcrossRelaunchAndConnectedSession() async throws {
        let firstLaunch = Date(timeIntervalSinceReferenceDate: 1_000_000)
        var wall = firstLaunch
        var uptime: TimeInterval = 400
        func launch() -> FreeDemo {
            let demo = FreeDemo(now: { wall }, uptime: { uptime }, loadStart: { _ in firstLaunch })
            demo.start()
            return demo
        }
        let first = launch()
        XCTAssertEqual(first.clockText, "20:00")
        wall.addTimeInterval(660)
        uptime += 660
        let reopened = launch()
        XCTAssertEqual(reopened.clockText, "09:00")
        let prefs = UserDefaults(suiteName: "test.demo." + UUID().uuidString)!
        let session = Session(makeCapture: { TestFrameSource() }, preferences: prefs,
                              permitsSharing: { reopened.remaining > 0 }, demoSeconds: { reopened.remaining })
        var expirations = 0
        reopened.onExpiry = { expirations += 1; session.stop() }
        session.start(on: "127.0.0.1")
        defer { session.stop() }
        try await eventually("trial pairing") { session.phase == .pairing }
        var request = URLRequest(url: URL(string: session.address + "/pair")!)
        request.httpMethod = "POST"
        request.setValue(session.code, forHTTPHeaderField: "X-Pair-Code")
        let (token, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.value(forHTTPHeaderField: "X-Demo-Remaining"), "540")
        session.accept()
        try await eventually("trial first frame") { session.phase == .firstFrame }
        request = URLRequest(url: URL(string: session.address + "/frame")!)
        request.setValue("Bearer " + String(decoding: token, as: UTF8.self), forHTTPHeaderField: "Authorization")
        let (_, frame) = try await URLSession.shared.data(for: request)
        request.setValue((frame as? HTTPURLResponse)?.value(forHTTPHeaderField: "X-Frame"), forHTTPHeaderField: "X-Drawn")
        _ = try await URLSession.shared.data(for: request)
        try await eventually("trial connected") { session.phase == .live }
        wall.addTimeInterval(539)
        uptime += 539
        reopened.refresh()
        XCTAssertEqual(reopened.clockText, "00:01")
        // Wall time advances during sleep even if uptime does not.
        wall.addTimeInterval(1)
        XCTAssertEqual(reopened.remaining, 0)
        reopened.refresh()
        reopened.refresh()
        XCTAssertEqual(session.phase, .off)
        XCTAssertEqual(expirations, 1)
        session.start(on: "127.0.0.1")
        XCTAssertEqual(session.phase, .off)
        XCTAssertEqual(launch().remaining, 0)
    }

    func testDemoRemembersFirstLaunchInKeychain() throws {
        let service = "test.phoneasmonitor.demo." + UUID().uuidString
        defer {
            SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service,
                           kSecAttrAccount: "first-launch"] as CFDictionary)
        }
        let original = Date()
        XCTAssertEqual(try DemoStartRecord.loadOrCreate(original, service: service), original)
        XCTAssertEqual(try DemoStartRecord.loadOrCreate(original.addingTimeInterval(86400), service: service), original)
    }

    func testPurchaseRelaunchAndRefund() async throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "Lifetime", withExtension: "storekit"))
        let store = try SKTestSession(contentsOf: url)
        store.disableDialogs = true
        store.storefront = "DEU"
        store.clearTransactions()
        defer { store.clearTransactions() }
        let unlock = LifetimeUnlock()
        let sharing = Session(makeCapture: { TestFrameSource() }, permitsSharing: { unlock.unlocked })
        sharing.start(on: "127.0.0.1")
        XCTAssertEqual(sharing.phase, .off)
        let preferences = try XCTUnwrap(UserDefaults(suiteName: "test.phoneasmonitor.setup"))
        let guide = SetupGuide(preferences: preferences, checkScreen: { true }, requestScreen: {
            XCTFail("Existing access should not trigger another screen recording request")
            return false
        })
        guide.refresh()
        XCTAssertFalse(guide.showsScreenRequest)
        unlock.start()
        try await eventually("initial entitlement read") { !unlock.checking && !unlock.busy }
        if unlock.product == nil { await unlock.loadProduct() }
        let product = try XCTUnwrap(unlock.product, unlock.message)
        XCTAssertFalse(unlock.unlocked)
        XCTAssertEqual(product.price, Decimal(string: "14.99"))
        XCTAssertEqual(product.priceFormatStyle.currencyCode, "EUR")
        var clock = Date()
        let demoStart = clock
        let demo = FreeDemo(now: { clock }, loadStart: { _ in demoStart })
        demo.start()
        record(LicensedControls(unlock: unlock, demo: demo, session: sharing, guide: guide), name: "active-free-demo")
        clock.addTimeInterval(FreeDemo.duration)
        demo.refresh()
        record(LicensedControls(unlock: unlock, demo: demo, session: sharing, guide: guide), name: "iap-unlock")
        let purchaseWindow = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 530, height: 470), styleMask: [.titled], backing: .buffered, defer: false)
        purchaseWindow.title = "Local StoreKit Test"
        purchaseWindow.contentView = NSHostingView(rootView: StoreControlRoom(unlock: unlock, session: sharing, guide: guide))
        purchaseWindow.isReleasedWhenClosed = false
        purchaseWindow.makeKeyAndOrderFront(nil)
        defer { purchaseWindow.orderOut(nil) }
        await unlock.buy()
        XCTAssertEqual(unlock.message, "")
        try await eventually("purchase delivery") { unlock.unlocked }
        let reopened = LifetimeUnlock()
        reopened.start()
        try await eventually("relaunch") { !reopened.checking }
        XCTAssertTrue(reopened.unlocked)
        await reopened.restore()
        XCTAssertTrue(reopened.unlocked)
        XCTAssertEqual(reopened.message, "")
        record(ControlRoom(session: sharing, guide: guide), name: "mac-setup")
        sharing.start(on: "127.0.0.1")
        defer { sharing.stop() }
        try await eventually("local pairing") { sharing.phase == .pairing }
        record(ConnectionControls(session: sharing, guide: guide).padding(28), name: "mac-pairing")
        func request(_ path: String, method: String = "GET", headers: [String: String]) async throws -> (Data, HTTPURLResponse) {
            var request = URLRequest(url: try XCTUnwrap(URL(string: sharing.address + path)))
            request.httpMethod = method
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
            let (data, response) = try await URLSession.shared.data(for: request)
            return (data, try XCTUnwrap(response as? HTTPURLResponse))
        }
        let (token, pairing) = try await request("/pair", method: "POST", headers: ["X-Pair-Code": sharing.code])
        XCTAssertEqual(pairing.statusCode, 200)
        sharing.accept()
        try await eventually("first frame") { sharing.phase == .firstFrame }
        var headers = ["Authorization": "Bearer " + String(decoding: token, as: UTF8.self)]
        let (jpeg, firstFrame) = try await request("/frame", headers: headers)
        XCTAssertNotNil(NSImage(data: jpeg))
        headers["X-Drawn"] = try XCTUnwrap(firstFrame.value(forHTTPHeaderField: "X-Frame"))
        _ = try await request("/frame", headers: headers)
        try await eventually("connected display") { sharing.phase == .live }
        record(ConnectionControls(session: sharing, guide: guide).padding(28), name: "mac-connected")
        var stopped = false
        reopened.onRevocation = { stopped = true; sharing.stop() }
        let purchase = try XCTUnwrap(store.allTransactions().first)
        try store.refundTransaction(identifier: purchase.identifier)
        try await eventually("refund delivery") { !reopened.unlocked && !unlock.unlocked }
        XCTAssertTrue(stopped)
        XCTAssertEqual(sharing.phase, .off)
    }

    private func record<V: View>(_ view: V, name: String) {
        let panel = NSHostingView(rootView: view.frame(width: 620, height: 480, alignment: .topLeading).background(Color(nsColor: .windowBackgroundColor)).environment(\.colorScheme, .light))
        panel.appearance = NSAppearance(named: .aqua)
        panel.frame = NSRect(x: 0, y: 0, width: 620, height: 480)
        let window = NSWindow(contentRect: panel.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "Phone as a Second Monitor"
        window.contentView = panel
        window.appearance = panel.appearance
        guard let frame = panel.superview else { return XCTFail("Missing window frame") }
        frame.layoutSubtreeIfNeeded()
        frame.displayIfNeeded()
        guard let bitmap = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { return XCTFail("Missing bitmap") }
        frame.cacheDisplay(in: frame.bounds, to: bitmap)
        let size = NSSize(width: 1280, height: 800)
        let image = NSImage(size: size, flipped: false) { bounds in
            NSColor(srgbRed: 0.91, green: 0.92, blue: 0.90, alpha: 1).setFill()
            bounds.fill()
            let scale = min(1.55, (bounds.height - 78) / frame.bounds.height)
            let width = frame.bounds.width * scale, height = frame.bounds.height * scale
            bitmap.draw(in: CGRect(x: (size.width - width) / 2, y: (size.height - height) / 2, width: width, height: height))
            return true
        }
        guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { return XCTFail("Unable to encode screenshot") }
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

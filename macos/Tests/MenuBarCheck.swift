import AppKit

private final class GuideDisplay: DisplayCapturing {
    let touchBounds: CGRect? = CGRect(x: 0, y: 0, width: 800, height: 600)
    let refreshRate = 60
    var onFrame: ((Data) -> Void)?
    var onFailure: ((String) -> Void)?
    func start(size: DisplayLayout, fps: Int) async throws { onFrame?(Data([0xff, 0xd8, 0xff, 0xd9])) }
    func resize(to layout: DisplayLayout) async throws {}
    func stop() {}
    func setVideo(_ peer: VideoPeer?) {}
    func currentVideoFrame() -> CapturedVideoFrame? { nil }
}

@main struct MenuBarCheck {
    @MainActor static func main() {
        let app = NSApplication.shared
        let suite = "test.galaxydisplay.menubar." + UUID().uuidString
        let preferences = UserDefaults(suiteName: suite)!
        var screen = false, screenRequests = 0, posting = false, touchRequests = 0
        func newGuide() -> SetupGuide {
            SetupGuide(preferences: preferences, checkScreen: { screen },
                       requestScreen: { screenRequests += 1; return screen })
        }
        let returning = CommandLine.arguments.contains("--returning")
        if returning { newGuide().finish() }
        let guide = newGuide()
        let touch = TouchInput(permitted: { posting }, requestPermission: { touchRequests += 1; return false },
                               systemAllowsPosting: { posting }, post: { _ in })
        let session = Session(makeCapture: { GuideDisplay() }, touch: touch, preferences: preferences)
        let controller = MenuBarController(session: session, guide: guide)
        app.delegate = controller

        func check(_ condition: Bool, _ message: String) throws {
            if !condition { throw SetupError(message) }
        }
        func waitFor(_ condition: () -> Bool) async throws {
            for _ in 0..<150 {
                if condition() { return }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            throw SetupError("Timed out waiting for the expected UI or session state")
        }
        func choose(_ title: String) throws {
            let menu = controller.makeStatusMenu()
            guard let item = menu.item(withTitle: title), let action = item.action,
                  app.sendAction(action, to: item.target, from: item) else { throw SetupError(title) }
        }
        func confirmPortChange(_ confirm: Bool) throws {
            let response = Timer(timeInterval: 0.1, repeats: false) { _ in
                app.stopModal(withCode: confirm ? .alertSecondButtonReturn : .alertFirstButtonReturn)
            }
            RunLoop.main.add(response, forMode: .modalPanel)
            defer { response.invalidate() }
            try choose("Change port…")
        }
        func request(_ path: String, method: String = "GET", headers: [String:String] = [:]) async throws -> (Data, HTTPURLResponse) {
            var req = URLRequest(url: URL(string: session.address + path)!)
            req.httpMethod = method
            for (name, value) in headers { req.setValue(value, forHTTPHeaderField: name) }
            let (data, response) = try await URLSession.shared.data(for: req)
            return (data, response as! HTTPURLResponse)
        }
        func test() async throws {
            try check(app.activationPolicy() == .accessory, "Dock icon is active")
            let bars = [NSRect(x: 0, y: 860, width: 1440, height: 40),
                        NSRect(x: -960, y: 723, width: 960, height: 22)]
            let icon = NSRect(x: 1100, y: 864, width: 30, height: 28)
            func anchor(_ click: NSPoint?, rtl: Bool = false) -> NSPoint? {
                MenuBarController.menuAnchor(button: icon, click: click, bars: bars, rightToLeft: rtl)
            }
            try check(anchor(NSPoint(x: 1110, y: 883)) == NSPoint(x: 1100, y: 860),
                      "Status menu is not directly below its icon")
            try check(anchor(NSPoint(x: -210, y: 740)) == NSPoint(x: -210, y: 723),
                      "Click on the second display opened the menu on the first display")
            try check(anchor(nil, rtl: true) == NSPoint(x: 1130, y: 860),
                      "Keyboard activation lost the trailing edge in a right-to-left interface")
            let visible = { app.windows.first { $0.title == "Galaxy Display" && $0.isVisible } }
            if returning {
                try check(guide.step == nil && visible() == nil && session.phase == .off, "Returning launch opened the guide or a connection")
                try choose("Setup guide…")
            }
            try await waitFor { visible() != nil }
            let window = visible()!
            try check(guide.step == .permissions && !guide.screenAllowed && screenRequests == 0, "Unexpected first launch permission prompt")
            guide.askForScreen()
            guide.connect(session)
            try check(guide.requestedScreen && !guide.screenAllowed && guide.step == .permissions && session.phase == .off,
                      "Denied screen permission was treated as granted")
            screen = true
            guide.refresh()
            guide.askForScreen()
            try check(guide.screenAllowed && screenRequests == 1, "Existing permission was requested again")
            session.start(on: "127.0.0.1")
            try await waitFor { session.phase == .pairing }
            let menu = controller.makeStatusMenu()
            try check(menu.item(withTitle: "Change port…")?.action != nil, "Missing manual port rotation")
            guide.connect(session)
            try check(guide.step == .connect, "Missing pairing step")
            window.close()
            try check(!window.isVisible && !controller.applicationShouldTerminateAfterLastWindowClosed(app), "Window close quit the app")
            let (data, response) = try await request("/pair", method: "POST", headers:["X-Pair-Code":session.code])
            try check(response.statusCode == 200 && session.phase == .approval && window.isVisible, "Background pairing did not ask for approval")
            let auth = ["Authorization": "Bearer " + String(decoding: data, as: UTF8.self)]
            session.accept()
            try await waitFor { session.phase == .firstFrame }
            try check(guide.step == .connect, "Guide declared success before the first frame")
            let (_, first) = try await request("/frame", headers: auth)
            guard let frame = first.value(forHTTPHeaderField: "X-Frame") else { throw SetupError("Missing test frame") }
            var drawn = auth
            drawn["X-Drawn"] = frame
            _ = try await request("/frame", headers: drawn)
            try check(session.phase == .live && guide.step == .learn && !session.touchEnabled && touchRequests == 0,
                      "Live view or optional control state is wrong")
            session.setTouch(true)
            try await waitFor { touchRequests == 1 }
            try check(session.touchState == .waitingForPermission && !session.touchEnabled, "Missing optional permission was bypassed")
            posting = true
            session.refreshTouchPermission()
            try await waitFor { session.touchEnabled }
            guide.finish()
            window.close()
            let (_, background) = try await request("/frame", headers: drawn)
            try check(background.statusCode == 204 && session.phase == .live && session.touchEnabled, "Closing the window interrupted sharing")
            try choose("Open controls…")
            try check(window.isVisible && newGuide().step == nil, "Control window or saved completion is missing")
            try choose("Setup guide…")
            try check(guide.step == .permissions && session.phase == .live, "Replaying the guide interrupted sharing")
            guide.connect(session)
            try check(guide.step == .learn && session.touchEnabled, "Guide reset an existing live connection")
            let oldAddress = session.address
            try confirmPortChange(false)
            try check(session.phase == .live && session.address == oldAddress && session.touchEnabled,
                      "Cancelling port rotation interrupted a live display")
            try choose("Disconnect")
            let (_, revoked) = try await request("/frame", headers: auth)
            try check(revoked.statusCode == 403 && !session.touchEnabled, "Menu disconnect left an active grant")
            try check(touchRequests == 1, "Unexpected second permission prompt")
            try confirmPortChange(true)
            try await waitFor { session.phase == .pairing && session.address != oldAddress }
            try check(guide.step == .connect, "The guide hid the QR code after port rotation")
            let (_, page) = try await request("/")
            try check(page.statusCode == 200, "New menu-selected port did not serve the viewer")
        }

        let observer = NotificationCenter.default.addObserver(forName: NSApplication.didFinishLaunchingNotification, object: app, queue: .main) { _ in
            Task { @MainActor in
                do {
                    try await test()
                    UserDefaults.standard.removePersistentDomain(forName: suite)
                    print(returning ? "Passed returning background launch and replay" : "Passed first launch, permission recovery, pairing, live background controls and disconnect")
                    fflush(stdout)
                    app.terminate(nil)
                } catch {
                    UserDefaults.standard.removePersistentDomain(forName: suite)
                    print(error.localizedDescription)
                    exit(1)
                }
            }
        }
        withExtendedLifetime((controller, observer)) { app.run() }
    }
}

import AppKit

private final class StillDisplay: DisplayCapturing {
    var touchBounds: CGRect? { CGRect(x: -1280, y: 80, width: 1280, height: 720) }
    let refreshRate = 60
    var onFrame: ((Data) -> Void)?
    var onFailure: ((String) -> Void)?
    func start(size: DisplayLayout, fps: Int) async throws { onFrame?(Data([0xff, 0xd8, 0xff, 0xd9])) }
    func resize(to layout: DisplayLayout) async throws {}
    func stop() {}
    func setVideo(_ peer: VideoPeer?) {}
    func currentVideoFrame() -> CapturedVideoFrame? { nil }
}

// Exercises the real listener on loopback, including rejection and token revocation.
// No display capture permission is needed for this test.
@main struct PairingCheck {
    @MainActor static func main() async throws {
        var permit = false
        var systemPermit = false
        var prompts = 0
        var shortcutWindow = false
        var events = [CGEvent]()
        var desktopActions = [TouchCommand.Action]()
        let touch = TouchInput(permitted: { permit }, requestPermission: { prompts += 1; return false },
                               systemAllowsPosting: { systemPermit }, acceptsShortcuts: { _ in shortcutWindow },
                               desktopAction: { action, bounds in desktopActions.append(action); return bounds == StillDisplay().touchBounds },
                               post: { events.append($0) })
        var editable = true, inserted = ""
        let keyboard = KeyboardInput(trusted: { true }, passwordFocus: { _ in nil }) { _ in
            guard editable else { return nil }
            return { remove, text, _, _ in
                guard editable else { return false }
                let prior = inserted as NSString
                inserted = prior.substring(to: prior.length - remove) + text
                return true
            }
        }
        let suite = "test.galaxydisplay.port." + UUID().uuidString
        var selected = true, operations = 0
        let secure = KeyboardInput(trusted: { true }, passwordFocus: { _ in
            { _, _ in guard selected else { return false }; operations += 1; return true }
        }, focus: { _ in nil })
        let bounds = StillDisplay().touchBounds!
        let begin = Data(#"{"action":"begin"}"#.utf8)
        precondition(secure.handle(begin, in: bounds).status == 412)
        let secureLease = secure.handle(begin, in: bounds, encrypted: true)
        precondition(secureLease.status == 201)
        let secret = String(decoding: secureLease.data, as: UTF8.self)
        func privateEdit(_ step: Int, encrypted: Bool) -> Int {
            let body = Data(#"{"action":"passwordInsert","lease":"\#(secret)","step":\#(step),"text":"test"}"#.utf8)
            return secure.handle(body, in: bounds, encrypted: encrypted).status
        }
        precondition(privateEdit(1, encrypted: false) == 403 && operations == 0)
        precondition(privateEdit(1, encrypted: true) == 204 && operations == 1)
        precondition(privateEdit(1, encrypted: true) == 409 && operations == 1)
        selected = false
        precondition(privateEdit(2, encrypted: true) == 409 && operations == 1)
        selected = true
        precondition(privateEdit(2, encrypted: true) == 409 && operations == 1)
        let preferences = UserDefaults(suiteName: suite)!
        defer { preferences.removePersistentDomain(forName: suite) }
        let session = Session(makeCapture: { StillDisplay() }, touch: touch, keyboard: keyboard, preferences: preferences)
        session.start(on: "127.0.0.1")
        defer { session.stop() }
        for _ in 0..<100 {
            if session.phase == .pairing { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        guard session.phase == .pairing else { throw SetupError("Listener setup failed: " + session.notice) }
        func request(_ path: String, _ method: String, _ headers: [String: String], _ body: String? = nil) async throws -> (Data, HTTPURLResponse) {
            var request = URLRequest(url: URL(string: session.address + path)!)
            request.httpMethod = method
            request.httpBody = body.map { Data($0.utf8) }
            request.timeoutInterval = 3
            for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
            let (data, response) = try await URLSession.shared.data(for: request)
            return (data, response as! HTTPURLResponse)
        }
        func send(_ path: String, _ method: String, _ headers: [String: String] = [:]) async throws -> (Int, String) {
            let (data, response) = try await request(path, method, headers)
            return (response.statusCode, String(decoding: data, as: UTF8.self))
        }
        func check(_ condition: Bool, _ text: String) throws { if !condition { throw SetupError(text) } }
        func waitForState(_ state: TouchState) async throws {
            for _ in 0..<100 {
                if session.touchState == state { return }
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            throw SetupError("Unexpected touch state: " + String(describing: session.touchState))
        }
        let (status, page) = try await send("/", "GET")
        try check(status == 200 && page.contains("Phone as a Second Monitor"), "Viewer missing")
        let (manifestData, manifestResponse) = try await request("/display.webmanifest", "GET", [:])
        let manifest = try JSONSerialization.jsonObject(with: manifestData) as? [String:Any]
        try check(manifestResponse.mimeType == "application/manifest+json" && manifest?["start_url"] as? String == "/" &&
                  manifest?["display"] as? String == "standalone", "Invalid Home Screen launch configuration")
        let (icon, imageResponse) = try await request("/display-icon.png", "GET", [:])
        try check(imageResponse.mimeType == "image/png" && icon.starts(with: [137,80,78,71]), "Home Screen icon missing")
        try check(try await send("/frame", "GET").0 == 403, "Unpaired viewer could fetch a frame")
        try check(try await send("/video-offer", "POST").0 == 403, "Unpaired viewer could start a peer")
        try check(try await send("/pair", "POST", ["X-Pair-Code": "invalid"]).0 == 403, "Invalid code accepted")
        let code = session.code
        let pair = ["X-Pair-Code": code, "X-Viewport": "904x756"]
        try check(try await send("/pair", "POST", pair.merging(["Origin": "http://elsewhere.invalid"]) { _, rhs in rhs }).0 == 403, "Foreign origin accepted")
        let (accepted, token) = try await send("/pair", "POST", pair)
        try check(accepted == 200 && !token.isEmpty && session.phase == .approval, "Approval step missing")
        try check(session.requestedLayout.desktop == DisplaySize(width: 1280, height: 1070), "Open Fold geometry was ignored")
        let authorization = ["Authorization": "Bearer " + token]
        try check(try await send("/video-offer", "POST", authorization).0 == 409, "Peer opened before approval")
        try check(try await send("/frame", "GET", authorization).0 == 202, "Frames accessible before host approval")
        let rotated = ["Authorization": "Bearer " + token, "X-Viewport": "756x904"]
        _ = try await send("/frame", "GET", rotated)
        try check(session.requestedLayout.desktop == DisplaySize(width: 1070, height: 1280), "Rotation was ignored")
        _ = try await send("/frame", "GET", ["X-Viewport": "1280x720"])
        _ = try await send("/frame", "GET", ["Authorization": "Bearer " + token, "X-Viewport": "0x999999999"])
        try check(session.requestedLayout.desktop == DisplaySize(width: 1070, height: 1280), "Invalid size replaced negotiated geometry")
        try check(DisplayLayout.fitting("344x882", fps: 60)?.desktop == DisplaySize(width: 498, height: 1276), "Cover screen rounding regression")
        let comfortable = ["Authorization": "Bearer " + token, "X-Viewport": "960x540@2", "X-Desktop-Points": "960"]
        _ = try await send("/frame", "GET", comfortable)
        try check(session.requestedLayout == DisplayLayout(desktop: DisplaySize(width: 960, height: 540),
                  stream: DisplaySize(width: 1920, height: 1080)), "Comfortable lost its 2x capture")
        let widePortrait = DisplayLayout.fitting("384x960@3", fps: 60, desktopPoints: "800")
        try check(widePortrait == DisplayLayout(desktop: DisplaySize(width: 384, height: 960),
                  stream: DisplaySize(width: 768, height: 1920)), "Prefer the phone's native aspect ratio")
        for (viewport, compatible) in [("384x960@3", DisplaySize(width: 540, height: 1350)),
                                       ("960x432@3", DisplaySize(width: 1200, height: 540)),
                                       ("960x192@3", DisplaySize(width: 2700, height: 540))] {
            let layout = DisplayLayout.fitting(viewport, fps: 120, desktopPoints: "960")!
            let modes = Array(layout.captureModes.prefix(4))
            try check(modes.map(\.desktop) == [layout.desktop, compatible, layout.desktop, compatible],
                      "Every fallback must keep the phone aspect in " + viewport)
            try check(layout.captureModes.count == 6 && layout.captureModes.last?.hiDPI == false,
                      "Keep a usable surface on systems that reject every matching mode")
            try check(modes.map(\.stream) == [layout.stream, layout.stream, layout.desktop, layout.desktop] &&
                      modes.map(\.hiDPI) == [true, true, false, false], "Capture size must respect the negotiated budget")
        }
        let fast = DisplayLayout.fitting("960x432@1", fps: 60, desktopPoints: "960")!
        try check(fast.captureModes.count == 3 && fast.captureModes.prefix(2).allSatisfy { !$0.hiDPI && $0.stream == fast.desktop },
                  "Low-bandwidth fallback must keep the phone's aspect and capture size")
        let openFold = DisplayLayout.fitting("904x756@2", fps: 60, desktopPoints: "800")
        try check(openFold == DisplayLayout(desktop: DisplaySize(width: 800, height: 670),
                  stream: DisplaySize(width: 1600, height: 1340)), "Extra large must preserve real Retina pixels")
        try check(DisplayLayout.fitting("960x540@2", fps: 60, desktopPoints: "999999") ==
                  DisplayLayout.fitting("960x540@2", fps: 60), "Unknown size must use the legacy layout")
        try check(try await send("/pair", "POST", pair).0 == 409, "Second viewer accepted")
        session.resetPairing("Connection declined.")
        try check(try await send("/frame", "GET", authorization).0 == 403, "Denied viewer retained access")
        try check(try await send("/video-status", "GET", authorization).0 == 403, "Denied viewer retained video access")
        let viewerKey = String(repeating: "ab", count: 32)
        let (again, nextToken) = try await send("/pair", "POST", ["X-Pair-Code": session.code, "X-Viewer-Key": viewerKey])
        try check(again == 200 && token != nextToken, "Session token was reused")
        try check(session.requestedLayout == .standard, "Legacy viewer lost its default resolution")
        let newAuthorization = ["Authorization": "Bearer " + nextToken]
        let tap = #"{"action":"tap","x":0,"y":1,"sequence":1}"#
        func gesture(_ body: String, _ grant: String) async throws -> Int {
            var headers = newAuthorization
            headers["X-Touch-Grant"] = grant
            return try await request("/touch", "POST", headers, body).1.statusCode
        }
        try check(try await gesture(tap, "") == 403, "Touch accepted before approval")
        session.accept()
        for _ in 0..<60 {
            if try await send("/frame", "GET", newAuthorization).0 == 200 { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        var ack = newAuthorization
        ack["X-Drawn"] = "1"
        let initial = try await request("/frame", "GET", ack).1
        try check(session.phase == .live && initial.value(forHTTPHeaderField: "X-Touch-Grant") == nil, "Touch enabled by default")
        try check(try await request("/keyboard", "POST", newAuthorization, #"{"action":"begin"}"#).1.statusCode == 403, "Keyboard available in view-only mode")
        let capabilities = try await send("/capabilities", "GET", newAuthorization)
        try check(capabilities.1.contains("macos") && capabilities.1.contains("dock") && !capabilities.1.contains("taskView"), "Invalid host actions")
        session.setTouch(true)
        try await Task.sleep(nanoseconds: 25_000_000)
        try check(session.touchState == .waitingForPermission && prompts == 1, "Permission request was discarded or repeated")
        try check(try await gesture(tap, "") == 403, "Input accepted while waiting")
        systemPermit = true
        session.refreshTouchPermission()
        try await waitForState(.needsRelaunch)
        try check(try await gesture(tap, "") == 403, "Input accepted before process permission was ready")
        session.setTouch(false)
        permit = true
        session.refreshTouchPermission()
        try check(session.touchState == .off, "Cancelled intent was restored")
        session.setTouch(true)
        try await waitForState(.enabled)
        permit = false
        systemPermit = false
        session.refreshTouchPermission()
        try await waitForState(.off)
        session.setTouch(true)
        try await Task.sleep(nanoseconds: 25_000_000)
        systemPermit = true
        permit = true
        session.refreshTouchPermission()
        try await waitForState(.enabled)
        func currentGrant() async throws -> String {
            guard let grant = try await request("/frame", "GET", ack).1.value(forHTTPHeaderField: "X-Touch-Grant") else { throw SetupError("Missing touch grant") }
            return grant
        }
        let grant = try await currentGrant()
        let keys = newAuthorization.merging(["X-Touch-Grant":grant]) { _, new in new }
        let openKeys = #"{"action":"begin"}"#
        editable = false
        try check(try await request("/keyboard", "POST", keys, openKeys).1.statusCode == 409, "Keyboard opened on a noneditable target")
        editable = true
        let (leaseData, opened) = try await request("/keyboard", "POST", keys, openKeys)
        let lease = String(decoding: leaseData, as: UTF8.self)
        try check(opened.statusCode == 200 && !lease.isEmpty, "Editable target was rejected")
        func edit(_ step: Int, _ remove: Int, _ text: String) async throws -> Int {
            let payload: [String:Any] = ["action":"edit", "lease":lease, "step":step, "remove":remove, "text":text]
            let data = try JSONSerialization.data(withJSONObject: payload)
            return try await request("/keyboard", "POST", keys, String(decoding: data, as: UTF8.self)).1.statusCode
        }
        try check(try await edit(1, 0, "čaj😀") == 204, "Unicode input rejected")
        try check(try await edit(1, 0, "čaj😀") == 409 && inserted == "čaj😀", "Repeated input was inserted")
        try check(try await edit(2, 2, " 🥛") == 204 && inserted == "čaj 🥛", "IME replacement failed")
        editable = false
        try check(try await edit(3, 0, "x") == 409 && inserted == "čaj 🥛", "Input followed changed focus")
        editable = true
        try check(try await edit(3, 0, "x") == 409, "Old field lease survived focus change")
        try check(try await gesture(tap, "wrong") == 403, "Wrong grant accepted")
        try check(try await gesture(#"{"action":"tap","x":-1,"y":1,"sequence":1}"#, grant) == 400, "Out-of-bounds tap accepted")
        try check(events.isEmpty, "Unapproved event posted")
        try check(try await gesture(tap, grant) == 204, "Tap failed")
        try check(events.map(\.type) == [.mouseMoved, .leftMouseDown, .leftMouseUp] &&
                  events.allSatisfy { $0.location == CGPoint(x: -1280, y: 799) }, "Incorrect monitor coordinates")
        try check(try await gesture(tap, grant) == 400, "Repeated input accepted")
        let scroll = #"{"action":"scroll","x":1,"y":0,"dx":0,"dy":-0.25,"sequence":2}"#
        try check(try await gesture(scroll, grant) == 204 && events.last?.type == .scrollWheel &&
                  events.last?.getIntegerValueField(.scrollWheelEventPointDeltaAxis1) == -180, "Incorrect scroll")
        let down = #"{"action":"down","x":0.5,"y":0.5,"sequence":3}"#
        try check(try await gesture(down, grant) == 204 && events.last?.type == .leftMouseDown, "Drag failed")
        session.setTouch(false)
        try check(events.last?.type == .leftMouseUp, "Revocation left the mouse pressed")
        session.setTouch(true)
        try await waitForState(.enabled)
        let nextGrant = try await currentGrant()
        try check(nextGrant != grant, "Touch grant was reused")
        try check(try await gesture(tap, grant) == 403, "Revoked grant accepted")
        try check(try await gesture(down, nextGrant) == 204, "Second drag failed")
        let shortcut = #"{"action":"keyboardShortcut","shortcut":"copy","x":0.5,"y":0.5,"sequence":4}"#
        try check(try await gesture(shortcut, nextGrant) == 409, "Shortcut accepted outside the shared display")
        shortcutWindow = true
        try check(try await gesture(shortcut, nextGrant) == 204 && events.suffix(2).map(\.type) == [.keyDown,.keyUp] &&
                  events.last?.flags == .maskCommand && events.last?.getIntegerValueField(.keyboardEventKeycode) == 8, "Command-C failed")
        try check(try await gesture(shortcut, nextGrant) == 400, "Duplicate shortcut accepted")
        try check(try await gesture(shortcut.replacingOccurrences(of: "copy", with: "anything"), nextGrant) == 400, "Unknown shortcut accepted")
        let right = #"{"action":"rightClick","x":0.5,"y":0.5,"sequence":5}"#
        try check(try await gesture(right, nextGrant) == 204 && events.suffix(2).map(\.type) == [.rightMouseDown,.rightMouseUp], "Right click failed")
        for (i, action) in ["dock","missionControl"].enumerated() {
            let body = #"{"action":"\#(action)","x":0.5,"y":0.5,"sequence":\#(6 + i)}"#
            let count = events.count
            try check(try await gesture(body, nextGrant) == 204 && desktopActions.last?.rawValue == action &&
                      events.count == count, "Desktop action missed the captured display")
        }
        try check(try await gesture(#"{"action":"start","x":0,"y":0,"sequence":7}"#, nextGrant) == 400, "Windows action accepted by Mac")
        let beforePoint = events.count
        try check(try await gesture(#"{"action":"point","x":0,"y":1,"sequence":8}"#, nextGrant) == 204 &&
                  events.count == beforePoint + 1 && events.last?.type == .mouseMoved &&
                  events.last?.location == CGPoint(x: -1280, y: 799), "First contact should only position the cursor")
        try check(try await gesture(#"{"action":"down","x":0.5,"y":0.5,"sequence":9}"#, nextGrant) == 204, "Drag before disconnect failed")
        try check(try await send("/leave", "POST", newAuthorization).0 == 204, "Disconnect failed")
        try check(events.last?.type == .leftMouseUp && !session.touchEnabled, "Disconnect left the mouse pressed")
        try check(try await gesture(tap, nextGrant) == 403, "Touch accepted after disconnect")
        try check(try await send("/frame", "GET", newAuthorization).0 == 403, "Disconnected viewer retained access")
        let savedAddress = session.address
        session.stop()
        session.start(on: "127.0.0.1")
        for _ in 0..<100 {
            if session.phase == .pairing { break }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        try check(session.phase == .pairing && session.address == savedAddress, "Home Screen address changed after restart")
        try check(try await send("/frame", "GET", newAuthorization).0 == 403, "Restart reused old authorisation")
        func reconnect(_ key: String?) async throws -> [String:String] {
            var headers = ["X-Pair-Code": session.code]
            headers["X-Viewer-Key"] = key
            let (status, fresh) = try await send("/pair", "POST", headers)
            try check(status == 200 && session.phase == .approval && !session.touchEnabled, "Returning device skipped approval")
            return ["Authorization": "Bearer " + fresh]
        }
        for other in [String(repeating: "cd", count: 32), "malformed", nil] {
            _ = try await reconnect(other)
            try check(!session.preferredTouch, "Unknown browser at the same IP inherited touch")
            session.resetPairing()
        }
        let returning = try await reconnect(viewerKey)
        try check(session.preferredTouch, "Saved preference lost after restart")
        session.accept()
        for _ in 0..<60 {
            if try await send("/frame", "GET", returning).0 == 200 { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        let drawn = returning.merging(["X-Drawn":"1"]) { _, new in new }
        _ = try await request("/frame", "GET", drawn)
        try await waitForState(.enabled)
        let freshGrant = try await request("/frame", "GET", drawn).1.value(forHTTPHeaderField: "X-Touch-Grant")
        try check(freshGrant != nil && freshGrant != nextGrant, "A remembered device must get a fresh touch grant")
        session.setTouch(false)
        session.resetPairing()
        _ = try await reconnect(viewerKey)
        try check(!session.preferredTouch, "Explicit touch revocation was lost")
        session.preferredTouch = true
        session.resetPairing()
        _ = try await reconnect(viewerKey)
        try check(!session.preferredTouch, "A declined request changed the preference")
        session.resetPairing()
        // A bookmark must survive a conflict until the user explicitly rotates.
        let second = Session(preferences: preferences)
        second.start(on: "127.0.0.1")
        defer { second.stop() }
        for _ in 0..<100 {
            if second.portInUse { break }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        try check(second.phase == .off && second.portInUse && Int(second.savedPort) == URL(string: savedAddress)?.port,
                  "A conflict silently replaced the saved port")
        second.rotatePort(on: "127.0.0.1")
        for _ in 0..<100 {
            if second.phase == .pairing { break }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        let rotatedAddress = second.address
        try check(second.phase == .pairing && rotatedAddress != savedAddress && !second.portInUse, "Manual conflict recovery failed")
        second.stop()
        second.start(on: "127.0.0.1")
        for _ in 0..<100 {
            if second.phase == .pairing { break }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        try check(second.address == rotatedAddress, "Rotated port did not persist")
        let (_, oldToken) = try await send("/pair", "POST", ["X-Pair-Code": session.code])
        session.rotatePort()
        for _ in 0..<100 {
            if session.address != savedAddress { break }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        try check(session.phase == .pairing && session.address != savedAddress, "Could not rotate an active listener")
        try check(try await send("/frame", "GET", ["Authorization": "Bearer " + oldToken]).0 == 403, "Rotating retained the previous token")
        print("Passed: pairing, touch, keyboard, shortcuts, manifest, stable Home Screen address and port conflict recovery")
    }
}

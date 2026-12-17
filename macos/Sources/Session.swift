import SwiftUI
import CryptoKit

enum Phase { case off, opening, pairing, approval, preparing, firstFrame, live, failed }
enum TouchState { case off, waitingForPermission, needsRelaunch, enabled }

@MainActor final class Session: ObservableObject {
    @Published private(set) var phase: Phase = .off
    @Published private(set) var address = ""
    @Published private(set) var code = ""
    @Published private(set) var peer = ""
    @Published private(set) var notice = ""
    @Published private(set) var touchState: TouchState = .off
    var touchEnabled: Bool { touchState == .enabled }
    private let touch: TouchInput
    private let preferences: UserDefaults
    private let keyboard: KeyboardInput
    @Published var preferredTouch = false
    private var viewerID: String?
    private var touchGrant = ""
    private var touchPermissionTask: Task<Void, Never>?
    @Published private(set) var displayLayout = DisplayLayout.standard
    var streamSize: DisplaySize { capture?.streamSize ?? displayLayout.stream }
    private(set) var requestedLayout = DisplayLayout.standard
    private var server: LocalServer?
    private var pendingServer: LocalServer?
    @Published private(set) var portInUse = false
    var savedPort: UInt16 { UInt16(exactly: preferences.integer(forKey: "ViewerPort")) ?? 0 }
    var canRotatePort: Bool { savedPort != 0 && pendingServer == nil }
    private let permitsSharing: () -> Bool
    private let demoSeconds: () -> Int?
    private let makeCapture: () -> DisplayCapturing
    private var capture: DisplayCapturing?
    private var separateCursor = false
    private var cursorTimer: DispatchSourceTimer?
    private var cursorSample: CursorSample { CursorSample(captureTask == nil ? capture?.cursorPoint : nil) }
    private var latencyRun: (id: String, tag: Int, next: Int, last: TimeInterval)?
    private var motionTestTimer: DispatchSourceTimer?
    private func endLatencyTest() {
        guard latencyRun != nil else { return }
        motionTestTimer?.cancel()
        motionTestTimer = nil
        capture?.hideLatencyMarker()
        latencyRun = nil
    }
    private var requestedFPS = 60
    private var video: VideoPeer?
    private var videoID = ""
    private var offer: String?
    private var videoTask: Task<Void, Never>?
    private var videoError = false
    private var answerPending = false
    private var videoScript = Data()
    private var controlsScript = Data()
    private var menuScript = Data()
    private var appIcon = Data()
    private var manifest = Data()
    private var awakeMovie = Data()
    private var captureTask: Task<Void, Never>?
    private var timer: Timer?
    private var token = ""
    private var lastSeen = 0.0
    private var stageStart = 0.0
    private var failures = [TimeInterval]()
    private var latest: Data?
    private var sequence: UInt64 = 0
    private var sent: UInt64 = 0
    private var page = Data()
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    init(makeCapture: @escaping () -> DisplayCapturing = { DisplayCapture() }, touch: TouchInput = TouchInput(), keyboard: KeyboardInput = KeyboardInput(), preferences: UserDefaults = .standard, permitsSharing: @escaping () -> Bool = { true }, demoSeconds: @escaping () -> Int? = { nil }) {
        self.demoSeconds = demoSeconds
        self.permitsSharing = permitsSharing
        self.preferences = preferences
        self.makeCapture = makeCapture
        self.touch = touch
        self.keyboard = keyboard
    }

    func start(on ip: String? = lanAddress()) {
        start(on: ip, rotating: false)
    }

    func rotatePort(on ip: String? = nil) {
        guard permitsSharing(), canRotatePort else { return }
        if server != nil, let activeIP = URL(string: address)?.host {
            do { try listen(on: activeIP, rotating: true) }
            catch { notice = "Could not change the port. " + error.localizedDescription }
        } else {
            start(on: ip ?? lanAddress(), rotating: true)
        }
    }

    private func start(on ip: String?, rotating: Bool) {
        stop()
        guard permitsSharing() else { return }
        guard let ip else {
            notice = "Connect your Mac and phone to the same local network and try again."
            return
        }
        do {
            guard let file = Bundle.main.url(forResource: "viewer", withExtension: "html") else { throw SetupError("The phone viewer is missing.") }
            page = try Data(contentsOf: file)
            appIcon = try Data(contentsOf: file.deletingLastPathComponent().appendingPathComponent("display-icon.png"))
            manifest = try Data(contentsOf: file.deletingLastPathComponent().appendingPathComponent("display.webmanifest"))
            guard let script = Bundle.main.url(forResource: "video", withExtension: "js") else { throw SetupError("Video support is missing.") }
            videoScript = try Data(contentsOf: script)
            menuScript = try Data(contentsOf: file.deletingLastPathComponent().appendingPathComponent("menu.js"))
            controlsScript = try Data(contentsOf: file.deletingLastPathComponent().appendingPathComponent("controls.js"))
            awakeMovie = try Data(contentsOf: file.deletingLastPathComponent().appendingPathComponent("awake.mp4"))
            phase = .opening
            try listen(on: ip, rotating: rotating)
            timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                Task { @MainActor in self?.checkTimeout() }
            }
        } catch {
            stop()
            notice = error.localizedDescription
        }
    }

    private func listen(on ip: String, rotating: Bool, retries: Int = 3) throws {
        var port = savedPort
        if rotating {
            port = UInt16.random(in: 49152...65535)
            if port == savedPort { port = port == .max ? port - 1 : port + 1 }
        }
        let host = try LocalServer(address: ip, port: port)
        pendingServer = host
        host.onReady = { [weak self, weak host] actualPort in
            guard let self, let host, self.pendingServer === host else { return }
            self.pendingServer = nil
            self.server?.stop()
            self.server = host
            self.portInUse = false
            self.preferences.set(Int(actualPort), forKey: "ViewerPort")
            self.address = "http://\(ip):\(actualPort)"
            self.resetPairing(rotating ? "Port changed. Scan the new QR code and update the saved address on your phone." : "")
        }
        host.onFailure = { [weak self, weak host] error in
            guard let self, let host, self.pendingServer === host || self.server === host else { return }
            if self.pendingServer === host {
                self.pendingServer = nil
                host.stop()
                if case .posix(.EADDRINUSE) = error {
                    if rotating && retries > 0 {
                        do { try self.listen(on: ip, rotating: true, retries: retries - 1); return }
                        catch { /* Report the bind failure below. */ }
                    }
                    if !rotating {
                        self.stop()
                        self.portInUse = true
                        self.notice = "Port \(port) is in use. Free it and try again, or choose another port."
                        return
                    }
                }
                if self.server != nil {
                    self.notice = "Could not change the port. " + error.localizedDescription
                    return
                }
            }
            self.stop()
            self.notice = "Local connection unavailable. Check Wi-Fi and local network permission. " + error.localizedDescription
        }
        host.route = { [weak self, weak host] request in
            guard let self, let host, self.server === host else { return .text("Connection closed.", 503) }
            var reply = self.handle(request)
            if reply.status / 100 == 2, ["/pair", "/frame", "/video-status", "/capabilities"].contains(request.path) {
                reply.demoSeconds = self.demoSeconds()
            }
            if self.separateCursor, request.path == "/frame", request.peer == self.peer,
               reply.status == 200 || reply.status == 204 {
                reply.cursor = self.cursorSample.packet(at: self.now)
            }
            return reply
        }
        host.start()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        pendingServer?.stop()
        pendingServer = nil
        portInUse = false
        server?.stop()
        server = nil
        resetPairing()
        address = ""
        phase = .off
    }

    func resetPairing(_ reason: String = "") {
        releaseCapture()
        requestedLayout = .standard
        displayLayout = .standard
        token = ""
        peer = ""
        viewerID = nil
        preferredTouch = false
        code = String(Int.random(in: 10_000_000...99_999_999))
        phase = .pairing
        notice = reason
    }

    private func releaseCapture() {
        stopTouch()
        stopVideo()
        captureTask?.cancel()
        captureTask = nil
        capture?.stop()
        capture = nil
        latest = nil
        sequence = 0
        sent = 0
    }

    private func rememberTouch(_ enabled: Bool) {
        preferredTouch = enabled
        guard let viewerID else { return }
        var allowed = Set(preferences.stringArray(forKey: "TouchEnabledViewers") ?? [])
        if enabled {
            guard allowed.insert(viewerID).inserted else { return }
        } else {
            guard allowed.remove(viewerID) != nil else { return }
        }
        preferences.set(Array(allowed), forKey: "TouchEnabledViewers")
    }

    private func stopTouch() {
        touchPermissionTask?.cancel()
        touchPermissionTask = nil
        touch.reset()
        keyboard.close()
        touchGrant = ""
        touchState = .off
    }

    func setTouch(_ enabled: Bool) {
        guard phase == .live else { return }
        rememberTouch(enabled)
        if enabled { startTouch(requestIfMissing: true) }
        else { stopTouch() }
    }

    private func startTouch(requestIfMissing: Bool) {
        guard phase == .live, touchState == .off else { return }
        touchState = .waitingForPermission
        refreshTouchPermission(requestIfMissing: requestIfMissing)
    }

    func refreshTouchPermission(requestIfMissing: Bool = false) {
        guard phase == .live, touchState != .off, touchPermissionTask == nil else { return }
        touchPermissionTask = Task {
            let systemAllows = await touch.systemAllowsPosting()
            guard !Task.isCancelled else { return }
            touchPermissionTask = nil
            if !systemAllows {
                if touchEnabled { stopTouch(); return }
                touchState = .waitingForPermission
                if requestIfMissing { _ = touch.requestPermission() }
                return
            }
            guard touch.permitted() else {
                if touchEnabled { stopTouch(); return }
                touchState = .needsRelaunch
                return
            }
            if !touchEnabled {
                touchGrant = UUID().uuidString
                touchState = .enabled
            }
        }
    }

    private func fail(_ reason: String) {
        releaseCapture()
        notice = reason
        phase = .failed
        stageStart = now
    }

    func accept() {
        guard permitsSharing(), phase == .approval else { return }
        rememberTouch(preferredTouch)
        phase = .preparing
        stageStart = now
        let size = requestedLayout
        let source = makeCapture()
        separateCursor = separateCursor && source.enableSeparateCursor()
        capture = source
        source.onFrame = { [weak self, weak source] jpeg in
            DispatchQueue.main.async {
                guard let self, let source, self.capture === source else { return }
                self.latest = jpeg
                self.sequence += 1
            }
        }
        source.onFailure = { [weak self, weak source] reason in
            DispatchQueue.main.async {
                guard let self, let source, self.capture === source else { return }
                self.fail(reason)
            }
        }
        captureTask = Task {
            do {
                try await source.start(size: size, fps: requestedFPS)
                guard capture === source else { return }
                displayLayout = size
                phase = .firstFrame
                stageStart = now
                captureTask = nil
                resizeIfNeeded()
            } catch {
                guard capture === source else { return }
                fail(error.localizedDescription)
            }
        }
    }

    private func resizeIfNeeded() {
        guard phase == .firstFrame || phase == .live, captureTask == nil,
              let source = capture, requestedLayout != displayLayout else { return }
        let size = requestedLayout
        endLatencyTest()
        touch.displayWillResize()
        keyboard.close()
        captureTask = Task {
            do {
                try await source.resize(to: size)
                guard capture === source else { return }
                displayLayout = size
                captureTask = nil
                // A fold or rotation can arrive while macOS is applying the last mode.
                resizeIfNeeded()
            } catch {
                guard capture === source else { return }
                fail(error.localizedDescription)
            }
        }
    }

    private func checkTimeout() {
        if let run = latencyRun, now - run.last > 5 { endLatencyTest() }
        touch.expireDrag()
        refreshTouchPermission()
        switch phase {
        case .approval where now - stageStart > 90:
            resetPairing("The request expired. Scan a new code.")
        case .preparing where now - stageStart > 90, .firstFrame where now - stageStart > 20:
            fail("The first frame did not arrive. Check screen recording permission and try again.")
        case .failed where now - stageStart > 90:
            resetPairing(notice)
        case .approval, .preparing, .firstFrame, .live:
            if now - lastSeen > 30 { resetPairing("Your device disconnected. Scan the code again.") }
        default: break
        }
    }

    private func startCursorUpdates(_ capture: DisplayCapturing, peer: VideoPeer) {
        let timer = DispatchSource.makeTimerSource(queue: .main)
        let idleInterval = DispatchTimeInterval.microseconds(8_333)
        var fastUntil = 0.0
        var fastPolling = false
        let publish: @MainActor () -> Void = { [weak self, weak peer] in
            guard let self, let peer, self.video === peer else { return }
            let time = self.now
            if peer.sendCursor(self.cursorSample, at: time) { fastUntil = time + 0.12 }
            let moving = time < fastUntil
            if moving != fastPolling {
                fastPolling = moving
                // During motion, sample between coalesced AppKit events. When still,
                // keep a slower check for warps and recovery of the final position.
                let interval = moving ? .milliseconds(2) : idleInterval
                self.cursorTimer?.schedule(deadline: .now() + interval, repeating: interval, leeway: .microseconds(250))
            }
        }
        cursorTimer = timer
        timer.schedule(deadline: .now(), repeating: idleInterval, leeway: .microseconds(500))
        timer.setEventHandler(handler: publish)
        capture.setCursorMoveHandler(publish)
        timer.resume()
    }

    private func animateLatencyMarker(on capture: DisplayCapturing, id: String, tag: Int, started: TimeInterval) {
        let timer = DispatchSource.makeTimerSource(queue: .main)
        let interval = DispatchTimeInterval.nanoseconds(1_000_000_000 / 60)
        timer.schedule(deadline: .now() + interval, repeating: interval, leeway: .milliseconds(1))
        var previous = 0
        timer.setEventHandler { [weak self, weak capture] in
            guard let self, let capture, self.latencyRun?.id == id else { return }
            let frame = min(180, Int((self.now - started) * 60))
            guard frame > previous else { return }
            previous = frame
            guard capture.showLatencyMarker(LatencyMarker(step: 25, tag: tag, motionFrame: frame)) else {
                self.endLatencyTest()
                return
            }
            if frame == 180 { self.motionTestTimer?.cancel(); self.motionTestTimer = nil }
        }
        motionTestTimer = timer
        timer.resume()
    }

    private func stopVideo() {
        endLatencyTest()
        capture?.setCursorMoveHandler(nil)
        cursorTimer?.cancel()
        cursorTimer = nil
        videoTask?.cancel()
        videoTask = nil
        if let video {
            video.stopFrames()
            video.onInput = nil
            touch.cancelDrag()
            keyboard.close()
            capture?.setVideo(nil)
            video.connection.close()
        }
        video = nil
        offer = nil
        videoID = ""
        videoError = false
        answerPending = false
    }

    private func videoRequest(_ r: Request) -> Reply {
        guard phase == .firstFrame || phase == .live, let capture else { return .text("Video is not ready yet.", 409) }
        lastSeen = now
        if r.path == "/video-offer", r.method == "POST" {
            stopVideo()
            do {
                let rate = max(60, min(requestedFPS, capture.refreshRate))
                let peer = try VideoPeer(fps: rate, separateCursor: separateCursor)
                video = peer
                peer.onInput = { [weak self, weak peer] kind, token, grant, body in
                    guard let self, let peer, self.video === peer, self.token == token else { return .text("Connection ended.", 403) }
                    return self.handleInput(kind, body: body, grant: grant, encrypted: true)
                }
                videoID = UUID().uuidString
                videoTask = Task {
                    do {
                        let description = try await peer.makeOffer()
                        if video === peer { offer = description }
                    } catch { if video === peer { videoError = true } }
                }
                let description = ["id": videoID, "cursor": separateCursor ? "separate" : "native", "fps": String(peer.fps),
                                   "width": String(streamSize.width), "height": String(streamSize.height)]
                return Reply(type: "application/json", data: try JSONEncoder().encode(description))
            } catch { return .text("Video unavailable.", 503) }
        }
        guard let peer = video, r.headers["x-video-id"] == videoID else { return .text("Video connection ended.", 409) }
        if r.path == "/video-stop", r.method == "POST" {
            stopVideo()
            return Reply(status: 204)
        }
        guard !videoError else { return .text("Video connection unavailable.", 503) }
        switch (r.method, r.path) {
        case ("GET", "/video-offer"):
            if let offer { return .text(offer) }
            return Reply(status: 202)
        case ("POST", "/video-answer"):
            guard offer != nil, !answerPending, let answer = String(data: r.body, encoding: .utf8), answer.hasPrefix("v=0") else {
                return .text("Invalid browser response.", 400)
            }
            answerPending = true
            videoTask = Task { [self, capture, peer] in
                do {
                    try await peer.acceptAnswer(answer)
                    guard video === peer else { return }
                    capture.setVideo(peer)
                    if separateCursor { startCursorUpdates(capture, peer: peer) }
                    peer.startFrames { [weak capture] in capture?.currentVideoFrame() }
                } catch { if video === peer { videoError = true } }
            }
            return Reply(status: 204)
#if !STORE_BUILD && !DIRECT_BUILD
        case ("GET", "/video-clock"):
            return .text(String(now * 1000))
        case ("POST", "/video-latency-start"):
            guard captureTask == nil else { return .text("Wait for the display to finish resizing.", 409) }
            endLatencyTest()
            let id = UUID().uuidString, tag = Int.random(in: 0...255)
            latencyRun = (id, tag, 0, now)
            return .text("\(id) \(tag) \(peer.fps)")
        case ("POST", "/video-latency-step"):
            let fields = String(decoding: r.body, as: UTF8.self).split(separator: " ")
            guard let run = latencyRun, fields.count == 2, fields[0] == run.id,
                  let step = Int(fields[1]), step == run.next, (0...25).contains(step),
                  step == 0 || now - run.last >= 0.18 else { return .text("Start a new latency test.", 409) }
            let moved = now
            let marker = LatencyMarker(step: step, tag: run.tag, motionFrame: step == 25 ? 0 : nil)
            guard capture.showLatencyMarker(marker) else {
                endLatencyTest()
                return .text("The test display is unavailable.", 409)
            }
            latencyRun = (run.id, run.tag, step + 1, moved)
            if step == 25 { animateLatencyMarker(on: capture, id: run.id, tag: run.tag, started: moved) }
            return .text(String(moved * 1000))
        case ("POST", "/video-latency-end"):
            if String(decoding: r.body, as: UTF8.self) == latencyRun?.id { endLatencyTest() }
            return Reply(status: 204)
#endif
        case ("GET", "/video-cursor") where separateCursor:
            return .text(cursorSample.packet(at: now))
        case ("GET", "/video-status"):
            if peer.connection.connectionState == .failed || peer.connection.connectionState == .closed {
                return .text("Video connection interrupted.", 503)
            }
            updateViewport(r)
            if let raw = r.headers["x-video-detail"], let level = Int(raw) { peer.setDetailLevel(level) }
            peer.updateSentFPS()
            let moving = capture.currentVideoFrame().map { now - $0.changedAt < 1.2 } ?? false
            return .text("\(peer.fps),\(peer.sentFPS),\(moving ? 1 : 0),\(peer.fps)")
        default: return .text("Unknown request.", 404)
        }
    }

    private func updateViewport(_ r: Request) {
        if let size = DisplayLayout.fitting(r.headers["x-viewport"], fps: requestedFPS, desktopPoints: r.headers["x-desktop-points"], quality: r.headers["x-picture-quality"]), size != requestedLayout {
            requestedLayout = size
            resizeIfNeeded()
        }
    }

    private func handleInput(_ kind: InputKind, body: Data, grant: String?, encrypted: Bool) -> Reply {
        guard permitsSharing(), phase == .live, touchEnabled, grant == touchGrant,
              touch.permitted() else { return .text("Touch control has not been approved.", 403) }
        guard captureTask == nil, let bounds = capture?.touchBounds else {
            touch.cancelDrag()
            return .text("Resizing the display.", 409)
        }
        if kind == .keyboard { return keyboard.handle(body, in: bounds, encrypted: encrypted) }
        guard let input = try? JSONDecoder().decode(TouchCommand.self, from: body) else { return .text("Invalid gesture.", 400) }
        if input.action == .keyboardShortcut && !touch.acceptsShortcuts(bounds) {
            return .text("To use a shortcut, first tap a window on the second display.", 409)
        }
        guard touch.apply(input, in: bounds) else {
            if input.action == .dock { return .text("Your Mac could not show the Dock on the second display.", 409) }
            if input.action == .missionControl { return .text("Your Mac could not open Mission Control.", 409) }
            return .text("Invalid gesture.", 400)
        }
        return Reply(status: 204)
    }

    private func handle(_ r: Request) -> Reply {
        let expectedHost = String(address.dropFirst("http://".count))
        guard r.headers["host"] == expectedHost,
              r.headers["origin"].map({ $0 == address }) ?? true else { return .text("Unknown address.", 403) }
        if r.method == "GET", r.path == "/" { return Reply(type: "text/html; charset=utf-8", data: page) }
        if r.method == "GET", r.path == "/display.webmanifest" { return Reply(type: "application/manifest+json", data: manifest) }
        if r.method == "GET", r.path == "/display-icon.png" { return Reply(type: "image/png", data: appIcon) }
        if r.method == "GET", r.path == "/video.js" { return Reply(type: "text/javascript; charset=utf-8", data: videoScript) }
        if r.method == "GET", r.path == "/menu.js" { return Reply(type: "text/javascript; charset=utf-8", data: menuScript) }
        if r.method == "GET", r.path == "/controls.js" { return Reply(type: "text/javascript; charset=utf-8", data: controlsScript) }
        if r.method == "GET", r.path == "/awake.mp4" { return Reply(type: "video/mp4", data: awakeMovie) }
        guard permitsSharing() else {
            return .text("Your demo has ended. Open the app on your Mac to unlock the display.", 402)
        }
        if r.method == "POST", r.path == "/pair" {
            guard phase == .pairing else { return .text("Your Mac already has an active connection. Start a new pairing session on your Mac.", 409) }
            failures.removeAll { now - $0 > 60 }
            guard failures.count < 8 else { return .text("Too many attempts. Wait a minute and try again.", 429) }
            guard r.headers["x-pair-code"] == code else {
                failures.append(now)
                return .text("The code does not match. Enter the current code from your Mac.", 403)
            }
            viewerID = nil
            if let key = r.headers["x-viewer-key"], key.utf8.count == 64,
               key.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) {
                viewerID = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
            }
            preferredTouch = viewerID.map { (preferences.stringArray(forKey: "TouchEnabledViewers") ?? []).contains($0) } ?? false
            token = UUID().uuidString
            separateCursor = r.headers["x-pointer-mode"] == "separate"
            let hz = Int(r.headers["x-refresh-hz"] ?? "") ?? 60
            requestedFPS = hz >= 105 ? 120 : (hz >= 75 ? 90 : 60)
            requestedLayout = DisplayLayout.fitting(r.headers["x-viewport"], fps: requestedFPS, desktopPoints: r.headers["x-desktop-points"], quality: r.headers["x-picture-quality"]) ?? .standard
            peer = r.peer
            notice = ""
            phase = .approval
            stageStart = now
            lastSeen = now
            return .text(token)
        }
        guard !token.isEmpty, r.headers["authorization"] == "Bearer " + token else {
            return .text("Connection ended. Scan a new code or enter it from your Mac.", 403)
        }
        if r.method == "POST", r.path == "/leave" {
            resetPairing("The device ended the connection.")
            return Reply(status: 204)
        }
        if r.method == "GET", r.path == "/capabilities" {
            return Reply(type: "application/json", data: Data(#"{"platform":"macos","actions":["point","keyboard","keyboardShortcuts","rightClick","dock","missionControl"]}"#.utf8))
        }
        if r.method == "POST", r.path == "/touch" || r.path == "/keyboard" {
            guard peer == r.peer else { return .text("This connection belongs to another device.", 403) }
            return handleInput(r.path == "/keyboard" ? .keyboard : .touch, body: r.body, grant: r.headers["x-touch-grant"], encrypted: false)
        }
        if r.path.hasPrefix("/video-") {
            guard r.peer == peer else { return .text("This connection belongs to another device.", 403) }
            var response = videoRequest(r)
            if r.path == "/video-status", response.status == 200, touchEnabled, peer == r.peer { response.touchGrant = touchGrant }
            return response
        }
        guard r.method == "GET", r.path == "/frame" else { return .text("Unknown request.", 404) }
        lastSeen = now
        if r.headers["x-use-jpeg"] == "1", video != nil { stopVideo() }
        updateViewport(r)
        switch phase {
        case .approval: return .text("Approve the connection in the Mac app.", 202)
        case .preparing: return .text("Your Mac is preparing the second display. Check for a screen recording permission prompt.", 202)
        case .failed: return .text(notice, 503)
        case .firstFrame, .live:
            guard let latest else { return .text("Waiting for the first frame from your Mac…", 202) }
            let drawn = UInt64(r.headers["x-drawn"] ?? "") ?? 0
            if drawn > 0, drawn <= sent, phase == .firstFrame {
                phase = .live
                if preferredTouch { startTouch(requestIfMissing: false) }
            }
            let grant = touchEnabled && peer == r.peer ? touchGrant : nil
            if drawn == sequence { return Reply(status: 204, touchGrant: grant) }
            sent = sequence
            return Reply(type: "image/jpeg", data: latest, frame: sequence, touchGrant: grant)
        default: return .text("Reconnect your device.", 403)
        }
    }
}

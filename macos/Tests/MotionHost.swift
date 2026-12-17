import CoreImage
import Foundation

// End-to-end transport fixture. Only generated frames are visible to the encoder.
final class MotionCapture: DisplayCapturing {
    @MainActor var cursorPoint: CGPoint?
    @MainActor private var cursorMoved: (@MainActor () -> Void)?
    @MainActor func setCursorMoveHandler(_ handler: (@MainActor () -> Void)?) { cursorMoved = handler }
    @MainActor func moveCursor(to point: CGPoint?, notify: Bool = true) {
        cursorPoint = point
        if notify { cursorMoved?() }
    }
    @MainActor func enableSeparateCursor() -> Bool { true }
    let idleProbe: Bool
    init(idleProbe: Bool = false) { self.idleProbe = idleProbe }
    var touchBounds: CGRect? { CGRect(x: 0, y: 0, width: 1280, height: 720) }
    var refreshRate = 60
    var onFrame: ((Data) -> Void)?
    var onFailure: ((String) -> Void)?
    private var peer: VideoPeer?
    private let queue = DispatchQueue(label: "test.motion", qos: .userInteractive)
    private var timer: DispatchSourceTimer?
    private var images = [(CVPixelBuffer, Data)]()
    private var markerPixels: CVPixelBuffer?
    @MainActor private let markerContext = CIContext()
    private var index = 0
    private var latestFrame: CapturedVideoFrame?

    @MainActor func start(size: DisplayLayout, fps: Int) async throws {
        refreshRate = fps
        try await resize(to: size)
        if idleProbe { onFrame?(images[0].1); return }
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / fps))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let frame = self.images[self.index % self.images.count]
            if self.peer != nil { self.latestFrame = CapturedVideoFrame(pixels: self.markerPixels ?? frame.0) }
            else if self.index % 4 == 0 { self.onFrame?(frame.1) }
            self.index += 1
        }
        self.timer = timer
        timer.resume()
    }
    @MainActor func resize(to layout: DisplayLayout) async throws {
        let size = layout.stream
        let context = CIContext()
        let bounds = CGRect(x: 0, y: 0, width: size.width, height: size.height)
        var next = [(CVPixelBuffer, Data)]()
        for k in 0..<(idleProbe ? 2 : 12) {
            var pixel: CVPixelBuffer?
            let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
            guard CVPixelBufferCreate(nil, size.width, size.height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, options, &pixel) == 0, let pixel else { throw SetupError("Test buffer") }
            let pattern = idleProbe ? CIImage(color: k == 0 ? .black : .white) :
                CIFilter(name: "CICheckerboardGenerator", parameters: ["inputWidth": 36, "inputCenter": CIVector(x: 0, y: CGFloat(k * 6))])!.outputImage!
            let checker = pattern.cropped(to: bounds)
            let color = CGColorSpace(name: CGColorSpace.sRGB)!
            context.render(checker, to: pixel, bounds: bounds, colorSpace: color)
            guard let jpg = context.jpegRepresentation(of: checker, colorSpace: color) else { throw SetupError("Test JPEG") }
            next.append((pixel, jpg))
        }
        queue.sync { images = next; markerPixels = nil; latestFrame = CapturedVideoFrame(pixels: next[0].0) }
    }
    @MainActor func stop() { timer?.cancel(); timer = nil; queue.sync { peer = nil } }
    func setVideo(_ value: VideoPeer?) {
        queue.sync { peer = value }
    }
    func currentVideoFrame() -> CapturedVideoFrame? { queue.sync { latestFrame } }
    @MainActor func showLatencyMarker(_ marker: LatencyMarker) -> Bool {
        let base = queue.sync { images[index % images.count].0 }
        let width = CVPixelBufferGetWidth(base), height = CVPixelBufferGetHeight(base)
        var buffer: CVPixelBuffer?
        let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
        guard CVPixelBufferCreate(nil, width, height, CVPixelBufferGetPixelFormatType(base), options, &buffer) == 0, let buffer else { return false }
        let bounds = CGRect(x: 0, y: 0, width: width, height: height), rect = marker.rect(in: bounds)
        var image = CIImage(cvPixelBuffer: base)
        for col in 0..<20 {
            let x = rect.minX + rect.width * CGFloat(col) / 20
            let stripe = CGRect(x: x, y: rect.minY, width: rect.width / 20, height: rect.height)
            let color: CIColor = marker.isLight(col) ? .white : .black
            image = CIImage(color: color).cropped(to: stripe).composited(over: image)
        }
        markerContext.render(image, to: buffer, bounds: bounds, colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
        queue.sync { markerPixels = buffer; latestFrame = CapturedVideoFrame(pixels: buffer) }
        return true
    }
    @MainActor func hideLatencyMarker() {
        queue.sync {
            guard markerPixels != nil else { return }
            markerPixels = nil
            latestFrame = CapturedVideoFrame(pixels: images[index % images.count].0)
        }
    }
    func changeTestPixel() {
        queue.sync {
            guard idleProbe, peer != nil else { return }
            index = 1 - index
            print("PIXEL \(index) \(Date().timeIntervalSince1970 * 1000)"); fflush(stdout)
            latestFrame = CapturedVideoFrame(pixels: images[index].0)
        }
    }
}

@main struct MotionHost {
    @MainActor static func main() async throws {
        // Input stays in memory, including when a device explicitly tests over the LAN.
        let capture = MotionCapture(idleProbe: CommandLine.arguments.contains("--idle-probe"))
        let touch = TouchInput(permitted: { true }, requestPermission: { false }, systemAllowsPosting: { true }, acceptsShortcuts: { _ in false },
                               desktopAction: { _, _ in false }, post: { event in
            if let bounds = capture.touchBounds, [.mouseMoved, .leftMouseDragged, .leftMouseUp].contains(event.type) {
                capture.moveCursor(to: CGPoint(x: event.location.x / bounds.width, y: event.location.y / bounds.height))
            }
            if capture.idleProbe && (event.type == .leftMouseUp || event.type == .scrollWheel) { capture.changeTestPixel() }
        })
        var sample = ""
        let keyboard = KeyboardInput(trusted: { true }, passwordFocus: { _ in
            { key, _ in
                switch key {
                case .insert(let text): sample += text
                case .delete: if !sample.isEmpty { sample.removeLast() }
                case .enter:
                    if sample != "Ča🔒7" { return false }
                    sample = ""
                    print("PASSWORD_CHECK_OK"); fflush(stdout)
                }
                return true
            }
        }, focus: { _ in nil })
        let suite = "test.galaxydisplay.motion." + UUID().uuidString
        let preferences = UserDefaults(suiteName: suite)!
        defer { preferences.removePersistentDomain(forName: suite) }
        let session = Session(makeCapture: { capture }, touch: touch, keyboard: keyboard, preferences: preferences)
        if capture.idleProbe {
            // A command simulates a changed screen when a physical cursor returns. No system input is posted.
            let applyCommand: @MainActor @Sendable (String) -> Void = { line in
                let fields = line.split(separator: " ")
                if fields.first == "cursor" || fields.first == "warp" {
                    let movedAt = Date().timeIntervalSince1970 * 1000
                    if fields.count == 3, let x = Double(fields[1]), let y = Double(fields[2]) {
                        capture.moveCursor(to: CGPoint(x: x, y: y), notify: fields.first == "cursor")
                    } else { capture.moveCursor(to: nil) }
                    print("CURSOR \(movedAt)"); fflush(stdout)
                } else { capture.changeTestPixel() }
            }
            DispatchQueue.global().async {
                while let line = readLine() { DispatchQueue.main.async { applyCommand(line) } }
            }
        }
        session.start(on: CommandLine.arguments.contains("--device-lan") ? lanAddress() : "127.0.0.1")
        defer { session.stop() }
        for _ in 0..<80 {
            if session.phase == .pairing { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        guard session.phase == .pairing else { throw SetupError(session.notice) }
        print("VIEWER " + session.address + "/#" + session.code)
        fflush(stdout)
        for _ in 0..<(capture.idleProbe ? 1500 : 900) {
            if session.phase == .approval { session.accept() }
            if session.phase == .live && session.touchState == .off { session.setTouch(true) }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }
}

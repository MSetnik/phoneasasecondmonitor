import AppKit
import ScreenCaptureKit
import CoreImage
import CoreMedia

let appDisplayName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Galaxy Display"

struct SetupError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct DisplaySize: Equatable {
    let width: Int
    let height: Int

    static let standard = DisplaySize(width: 1280, height: 720)
}

struct DisplayLayout: Equatable {
    let desktop: DisplaySize
    let stream: DisplaySize
    let hiDPI: Bool
    static let standard = DisplayLayout(desktop: .standard, stream: .standard)

    init(desktop: DisplaySize, stream: DisplaySize, hiDPI: Bool? = nil) {
        self.desktop = desktop
        self.stream = stream
        self.hiDPI = hiDPI ?? (stream != desktop)
    }

    var captureModes: [DisplayLayout] {
        var desktops = [desktop]
        let long = max(desktop.width, desktop.height)
        let short = min(desktop.width, desktop.height)
        if long == 960 && short < 540 {
            // WindowServer can reject short Retina modes. Grow both axes together
            // so the menu bar, Dock and all four desktop corners still fit.
            let compatibleLong = Int((540.0 * Double(long) / Double(short) / 2).rounded()) * 2
            desktops.append(desktop.width > desktop.height
                ? DisplaySize(width: compatibleLong, height: 540)
                : DisplaySize(width: 540, height: compatibleLong))
        }
        var modes = desktops.map { DisplayLayout(desktop: $0, stream: stream, hiDPI: hiDPI) }
        if hiDPI {
            modes += desktops.map { DisplayLayout(desktop: $0, stream: desktop, hiDPI: false) }
        }
        if desktops.count > 1 {
            // Keep the whole desktop available on hosts which reject every
            // matching mode. The phone maps the complete frame to its surface.
            let landscape = desktop.width > desktop.height
            let safe = landscape ? DisplaySize(width: 960, height: 540) : DisplaySize(width: 540, height: 960)
            if hiDPI {
                let edge = max(stream.width, stream.height)
                let short = Int((Double(edge) * 9 / 16 / 2).rounded()) * 2
                let pixels = landscape ? DisplaySize(width: edge, height: short) : DisplaySize(width: short, height: edge)
                modes.append(DisplayLayout(desktop: safe, stream: pixels, hiDPI: true))
            }
            modes.append(DisplayLayout(desktop: safe, stream: safe))
        }
        return modes
    }

    static func fitting(_ viewport: String?, fps: Int, desktopPoints: String? = nil, quality: String? = nil) -> DisplayLayout? {
        guard let viewport else { return nil }
        let fields = viewport.split(separator: "@", omittingEmptySubsequences: false)
        guard (1...2).contains(fields.count) else { return nil }
        let density = fields.count == 2 ? Double(fields[1]) : 1
        guard let density, density.isFinite, (0.25...16).contains(density) else { return nil }
        let sides = fields[0].split(separator: "x", omittingEmptySubsequences: false)
        guard sides.count == 2, let w = Int(sides[0]), let h = Int(sides[1]),
              (1...32768).contains(w), (1...32768).contains(h),
              max(w, h) <= 5 * min(w, h) else { return nil }
        let ratio = Double(min(w, h)) / Double(max(w, h))
        let long: Int, short: Int
        let readable = desktopPoints == "960" || desktopPoints == "800"
        if readable {
            let extraLarge = desktopPoints == "800" && ratio >= 0.75
            long = extraLarge ? 800 : 960
            short = Int((Double(long) * ratio / 2).rounded()) * 2
        } else {
            // Preserve the geometry of existing viewers and the More space preset.
            short = Int(640 * ratio) * 2
            long = Int((Double(short) / (2 * ratio)).rounded()) * 2
        }
        func oriented(_ long: Int, _ short: Int) -> DisplaySize {
            w >= h ? DisplaySize(width: long, height: short) : DisplaySize(width: short, height: long)
        }
        let desktop = oriented(long, short)
        let captureRatio = readable ? Double(short) / Double(long) : ratio
        let shortLimit: Int
        switch quality {
        case "fast": shortLimit = 900
        case "sharp": shortLimit = 1080
        case "sharp1440": shortLimit = 1440
        default: shortLimit = 1920 // Earlier viewers only supplied their density.
        }
        let longLimit = quality == "sharp1440" ? 2560 : (quality == "fast" ? 1600 : 1920)
        let limit = min(longLimit, Int(Double(shortLimit) / captureRatio / 2) * 2)
        if limit < long {
            let other = Int((Double(limit) * captureRatio / 2).rounded()) * 2
            return DisplayLayout(desktop: desktop, stream: oriented(limit, other), hiDPI: false)
        }
        var edge = min(limit, long * 2, Int(Double(max(w, h)) * density) / 2 * 2)
        // Keep level 5.1's macroblock budget at the negotiated refresh rate, including padding.
        while density > 1 && edge > long {
            let other = min(short * 2, Int((Double(edge) * captureRatio / 2).rounded()) * 2)
            if ((edge + 15) / 16) * ((other + 15) / 16) * fps <= 983_040 {
                return DisplayLayout(desktop: desktop, stream: oriented(edge, other))
            }
            edge = (edge - 1) / 16 * 16
        }
        return DisplayLayout(desktop: desktop, stream: desktop)
    }
}

// Coordinates are relative only to the shared desktop. Negative values hide the pointer.
struct CursorSample: Equatable {
    let x: Int
    let y: Int
    init(_ point: CGPoint?) {
        x = point.map { Int(($0.x * 65535).rounded()) } ?? -1
        y = point.map { Int(($0.y * 65535).rounded()) } ?? -1
    }
    func packet(at time: TimeInterval) -> String {
        "\(Int64(time * 1_000_000)),\(x),\(y)"
    }
}

// A sequence number is visible in the actual captured window, even if frames are skipped.
struct LatencyMarker {
    let step: Int
    let tag: Int
    var motionFrame: Int? = nil
    var word: Int {
        if let motionFrame { return (0xB << 16) | (tag << 8) | motionFrame }
        return (0xA << 16) | (tag << 8) | (step << 3) | 5
    }
    func rect(in bounds: CGRect) -> CGRect {
        if let motionFrame {
            // The centre row intersects the barcode throughout the vertical drag.
            let height = bounds.height * 0.18
            let offset = sin(Double(motionFrame) * .pi / 48) * bounds.height * 0.075
            return CGRect(x: bounds.minX + bounds.width * 0.12, y: bounds.midY - height / 2 + offset,
                          width: bounds.width * 0.36, height: height)
        }
        let height = min(32, bounds.height * 0.07)
        let left = step.isMultiple(of: 2) ? 0.12 : 0.52
        return CGRect(x: bounds.minX + bounds.width * left, y: bounds.midY - height / 2,
                      width: bounds.width * 0.36, height: height)
    }
    func isLight(_ column: Int) -> Bool { (word >> (19 - column)) & 1 == 1 }
}

@MainActor private final class LatencyMarkerView: NSView {
    var marker: LatencyMarker?
    override var isOpaque: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        guard let marker else { return }
        for i in 0..<20 {
            NSColor(white: marker.isLight(i) ? 0.84 : 0.16, alpha: 1).setFill()
            let left = (bounds.width * CGFloat(i) / 20).rounded()
            let right = (bounds.width * CGFloat(i + 1) / 20).rounded()
            NSRect(x: left, y: 0, width: right-left, height: bounds.height).fill()
        }
    }
}

struct CapturedVideoFrame {
    let pixels: CVPixelBuffer
    let changedAt = ProcessInfo.processInfo.systemUptime
}

protocol DisplayCapturing: AnyObject {
    @MainActor func enableSeparateCursor() -> Bool
    @MainActor func showLatencyMarker(_ marker: LatencyMarker) -> Bool
    @MainActor func hideLatencyMarker()
    @MainActor func setCursorMoveHandler(_ handler: (@MainActor () -> Void)?)
    @MainActor var cursorPoint: CGPoint? { get }
    @MainActor var touchBounds: CGRect? { get }
    @MainActor var streamSize: DisplaySize? { get }
    var onFrame: ((Data) -> Void)? { get set }
    var onFailure: ((String) -> Void)? { get set }
    var refreshRate: Int { get }
    @MainActor func start(size: DisplayLayout, fps: Int) async throws
    @MainActor func resize(to size: DisplayLayout) async throws
    @MainActor func stop()
    func setVideo(_ peer: VideoPeer?)
    func currentVideoFrame() -> CapturedVideoFrame?
}

extension DisplayCapturing {
    @MainActor func showLatencyMarker(_ marker: LatencyMarker) -> Bool { false }
    @MainActor func hideLatencyMarker() {}
    @MainActor func enableSeparateCursor() -> Bool { false }
    @MainActor func setCursorMoveHandler(_ handler: (@MainActor () -> Void)?) {}
    @MainActor var cursorPoint: CGPoint? { nil }
    var streamSize: DisplaySize? { nil }
}

final class DisplayCapture: NSObject, SCStreamOutput, SCStreamDelegate, DisplayCapturing {
    private var monitor: NSObject?
    private var stream: SCStream?
    @MainActor private var activeSharing: NSObjectProtocol?
    @MainActor private(set) var streamSize: DisplaySize?
    @MainActor private var markerPanel: NSPanel?
    @MainActor func showLatencyMarker(_ marker: LatencyMarker) -> Bool {
        guard touchBounds != nil, let screen = NSScreen.screens.first(where: {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
        }) else { hideLatencyMarker(); return false }
        let rect = marker.rect(in: screen.frame)
        let panel: NSPanel
        if let markerPanel { panel = markerPanel }
        else {
            panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
            panel.isReleasedWhenClosed = false
            panel.hidesOnDeactivate = false
            panel.ignoresMouseEvents = true
            panel.hasShadow = false
            panel.level = .floating
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
            panel.contentView = LatencyMarkerView(frame: NSRect(origin: .zero, size: rect.size))
            markerPanel = panel
        }
        guard let view = panel.contentView as? LatencyMarkerView else { return false }
        view.marker = marker
        panel.setFrame(rect, display: false, animate: false)
        view.needsDisplay = true
        if !panel.isVisible { panel.orderFrontRegardless() }
        panel.displayIfNeeded()
        return true
    }

    @MainActor func hideLatencyMarker() {
        markerPanel?.close()
        markerPanel = nil
    }
    private var separateCursor = false
    @MainActor func enableSeparateCursor() -> Bool {
        separateCursor = true
        return true
    }
    @MainActor private var cursorEventMonitors: [Any] = []
    @MainActor func setCursorMoveHandler(_ handler: (@MainActor () -> Void)?) {
        cursorEventMonitors.forEach(NSEvent.removeMonitor)
        cursorEventMonitors.removeAll()
        guard let handler else { return }
        let movement: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
        // AppKit delivers these callbacks on the main thread. Use only the
        // notification; cursorPoint reads the latest position on our virtual display.
        if let monitor = NSEvent.addLocalMonitorForEvents(matching: movement, handler: { event in
            handler()
            return event
        }) { cursorEventMonitors.append(monitor) }
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: movement, handler: { _ in handler() }) {
            cursorEventMonitors.append(monitor)
        }
    }
    @MainActor var cursorPoint: CGPoint? {
        guard let bounds = touchBounds, !bounds.isEmpty,
              let point = CGEvent(source: nil)?.location, bounds.contains(point) else { return nil }
        return CGPoint(x: (point.x - bounds.minX) / bounds.width, y: (point.y - bounds.minY) / bounds.height)
    }
    private var stopped = false
    private let queue = DispatchQueue(label: "GalaxyDisplay.frames", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let color = CGColorSpace(name: CGColorSpace.sRGB)!
    private var displayID: CGDirectDisplayID = 0
    @MainActor var touchBounds: CGRect? {
        guard monitor != nil, !stopped, displayID != 0, CGDisplayIsActive(displayID) != 0,
              CGDisplayIsInMirrorSet(displayID) == 0 else { return nil }
        return CGDisplayBounds(displayID)
    }
    // Access these two values on the sample queue, including during a mode switch.
    private var outputSize = DisplaySize.standard
    private var changingMode = false
    private(set) var refreshRate = 60
    private var video: VideoPeer?
    private var latestFrame: CapturedVideoFrame?
    private var lastOutput = 0.0
    private var jpegFlushScheduled = false
    var onFrame: ((Data) -> Void)?
    var onFailure: ((String) -> Void)?

    @MainActor func start(size: DisplayLayout, fps: Int = 60) async throws {
        try Task.checkCancellation()
        // Only the setup guide requests access. It can change between setup and pairing.
        guard CGPreflightScreenCaptureAccess() else {
            throw SetupError("Display sharing requires screen recording access. You can review access in System Settings → Privacy & Security.")
        }
        var modes = size.captureModes[...]
        while let layout = modes.first {
            for rate in fps > 60 ? [fps, 60] : [fps] {
                monitor = GDCreateMonitor(UInt32(layout.desktop.width), UInt32(layout.desktop.height), UInt32(rate), layout.hiDPI, 1, &displayID)
                if monitor != nil {
                    refreshRate = rate
                    break
                }
            }
            if monitor != nil { break }
            modes = modes.dropFirst()
        }
        guard monitor != nil else {
            throw SetupError("macOS could not create the virtual display.")
        }
        let (filter, pixels) = try await displayFilter(modes, applyFirstMode: false)
        streamSize = pixels
        if let mode = CGDisplayCopyDisplayMode(displayID), mode.refreshRate > 0 {
            refreshRate = max(1, min(refreshRate, Int(mode.refreshRate.rounded())))
        }
        queue.sync { outputSize = pixels }
        let capture = SCStream(filter: filter, configuration: configuration(pixels), delegate: self)
        stream = capture
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try await capture.startCapture()
        if Task.isCancelled || stopped {
            try? await capture.stopCapture()
            throw CancellationError()
        }
        activeSharing = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep,
                                                              reason: "Sharing the virtual display")
    }

    @MainActor func resize(to size: DisplayLayout) async throws {
        try Task.checkCancellation()
        guard monitor != nil, let stream else { throw CancellationError() }
        queue.sync {
            changingMode = true
            outputSize = size.stream
            latestFrame = nil
        }
        defer { queue.sync { changingMode = false } }
        let (filter, pixels) = try await displayFilter(size.captureModes[...], applyFirstMode: true)
        try await stream.updateContentFilter(filter)
        try Task.checkCancellation()
        try await stream.updateConfiguration(configuration(pixels))
        queue.sync { outputSize = pixels }
        streamSize = pixels
    }

    @MainActor private func displayFilter(_ modes: ArraySlice<DisplayLayout>, applyFirstMode: Bool) async throws -> (SCContentFilter, DisplaySize) {
        for (index, layout) in modes.enumerated() {
            let width = UInt32(layout.desktop.width), height = UInt32(layout.desktop.height)
            try Task.checkCancellation()
            if applyFirstMode || index > 0 {
                guard let monitor else { throw CancellationError() }
                guard GDResizeMonitor(monitor, width, height, UInt32(refreshRate), layout.hiDPI) else { continue }
            }
            // Give the larger Retina backing time to settle before switching to 1x.
            let expandedRetina = layout.hiDPI && layout.desktop != modes.first?.desktop
            let attempts = expandedRetina || index == modes.count - 1 ? 25 : 8
            for attempt in 0..<attempts {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                try Task.checkCancellation()
                if let target = content.displays.first(where: { $0.displayID == displayID }) {
                    if GDSelectMonitorMode(displayID, width, height, layout.hiDPI) {
                        return (SCContentFilter(display: target, excludingWindows: []), layout.stream)
                    }
                    // WindowServer may select another logical size with the
                    // correct proportions. Use the settled frame before changing aspect.
                    if !layout.hiDPI, attempt >= 3, CGDisplayIsActive(displayID) != 0, CGDisplayIsInMirrorSet(displayID) == 0,
                       let mode = CGDisplayCopyDisplayMode(displayID), mode.pixelWidth >= layout.stream.width,
                       mode.pixelHeight >= layout.stream.height,
                       abs(Double(mode.width) / Double(mode.height) * Double(height) / Double(width) - 1) < 0.003 {
                        return (SCContentFilter(display: target, excludingWindows: []), layout.stream)
                    }
                }
                try await Task.sleep(nanoseconds: 120_000_000)
            }
        }
        throw SetupError("Your Mac could not apply that resolution. In System Settings → Displays, check that \(appDisplayName) is set to extend your desktop.")
    }

    private func configuration(_ size: DisplaySize) -> SCStreamConfiguration {
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        // Desktop and output share the phone's aspect, up to even-pixel rounding.
        if #available(macOS 14.0, *) { config.preservesAspectRatio = false }
        config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(refreshRate))
        config.queueDepth = 3
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.showsCursor = !separateCursor
        config.capturesAudio = false
        return config
    }

    @MainActor func stop() {
        hideLatencyMarker()
        setCursorMoveHandler(nil)
        stopped = true
        if let activeSharing { ProcessInfo.processInfo.endActivity(activeSharing); self.activeSharing = nil }
        queue.sync { video = nil; latestFrame = nil }
        let previous = stream
        stream = nil
        monitor = nil
        if let previous { Task { try? await previous.stopCapture() } }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async { self.latestFrame = nil }
        onFailure?("Sharing stopped. " + error.localizedDescription)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int else { return }
        if status == SCFrameStatus.idle.rawValue { return }
        if changingMode && status != SCFrameStatus.complete.rawValue { return }
        guard CGDisplayIsInMirrorSet(displayID) == 0, CGDisplayIsActive(displayID) != 0 else {
            if changingMode { return }
            latestFrame = nil
            onFailure?("\(appDisplayName) is no longer a separate display. Reconnect your phone.")
            return
        }
        if status == SCFrameStatus.blank.rawValue || status == SCFrameStatus.suspended.rawValue {
            latestFrame = nil
            onFailure?("macOS paused the picture. Unlock your Mac and reconnect your device.")
            return
        }
        guard status == SCFrameStatus.complete.rawValue, let buffer = sample.imageBuffer,
              CVPixelBufferGetWidth(buffer) == outputSize.width, CVPixelBufferGetHeight(buffer) == outputSize.height else { return }
        latestFrame = CapturedVideoFrame(pixels: buffer)
        guard video == nil else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let remaining = 1.0 / 30 - (now - lastOutput)
        if remaining > 0 {
            if !jpegFlushScheduled {
                jpegFlushScheduled = true
                queue.asyncAfter(deadline: .now() + remaining) { [weak self] in
                    guard let self, self.jpegFlushScheduled else { return }
                    self.jpegFlushScheduled = false
                    guard self.video == nil, let pixels = self.latestFrame?.pixels else { return }
                    self.sendJPEG(pixels)
                    self.lastOutput = ProcessInfo.processInfo.systemUptime
                }
            }
            return
        }
        jpegFlushScheduled = false
        sendJPEG(buffer)
        lastOutput = now
    }

    func setVideo(_ peer: VideoPeer?) {
        queue.sync {
            video = peer
            if peer == nil, let frame = latestFrame, !changingMode,
               CGDisplayIsActive(displayID) != 0, CGDisplayIsInMirrorSet(displayID) == 0 {
                sendJPEG(frame.pixels)
            }
        }
    }

    func currentVideoFrame() -> CapturedVideoFrame? {
        queue.sync {
            guard video != nil, !changingMode, CGDisplayIsActive(displayID) != 0,
                  CGDisplayIsInMirrorSet(displayID) == 0 else { return nil }
            return latestFrame
        }
    }

    private func sendJPEG(_ buffer: CVPixelBuffer) {
        autoreleasepool {
            let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
            if let jpeg = context.jpegRepresentation(of: CIImage(cvPixelBuffer: buffer), colorSpace: color, options: [quality: 0.78]) {
                onFrame?(jpeg)
            }
        }
    }
}

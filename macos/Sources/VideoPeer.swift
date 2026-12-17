import CoreVideo
import WebRTC

private func displayCodecs(_ codecs: [RTCVideoCodecInfo]) -> [RTCVideoCodecInfo] {
    // WebRTC intersects both local factories when building the SDP offer.
    // DisplayLayout bounds pixel throughput to the level offered here.
    let h264 = RTCVideoCodecInfo(name: "H264", parameters: ["profile-level-id": "42e033",
        "packetization-mode": "1", "level-asymmetry-allowed": "1"])
    return [h264] + codecs.filter { $0.name == "VP8" }
}
private final class MotionEncoderFactory: RTCDefaultVideoEncoderFactory {
    override func supportedCodecs() -> [RTCVideoCodecInfo] { displayCodecs(super.supportedCodecs()) }
}
private final class MotionDecoderFactory: RTCDefaultVideoDecoderFactory {
    override func supportedCodecs() -> [RTCVideoCodecInfo] { displayCodecs(super.supportedCodecs()) }
}

enum InputKind: String, Decodable { case keyboard, touch }

// One send-only video track. Signalling travels through the existing paired LAN session.
final class VideoPeer: NSObject, RTCDataChannelDelegate {
    private static let factory: RTCPeerConnectionFactory = {
        // M158 exposes the sender's playout-delay extension through field trials.
        // Ask compatible LAN receivers to present decoded desktop frames immediately.
        RTCInitFieldTrialDictionary(["WebRTC-ForceSendPlayoutDelay": "min_ms:0,max_ms:0"])
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory: MotionEncoderFactory(),
                                        decoderFactory: MotionDecoderFactory())
    }()
    let connection: RTCPeerConnection
    private let source: RTCVideoSource
    private let capturer: RTCVideoCapturer
    private let sender: RTCRtpSender
    @MainActor private var detailLevel = 0
    let fps: Int
    private let encodeQueue = DispatchQueue(label: "GalaxyDisplay.video", qos: .userInteractive)
    private var frameTimer: DispatchSourceTimer?
    private var inputSize: DisplaySize?
    private var lastStatsAt = 0.0
    private var lastSent: (time: Double, frames: Int)?
    private let cursorChannel: RTCDataChannel?
    @MainActor private var lastCursor: CursorSample?
    @MainActor private var lastCursorSent = 0.0
    @MainActor private var repeatFinalPosition = false
    private let inputChannel: RTCDataChannel?
    @MainActor var onInput: ((InputKind, String, String, Data) -> Reply)?
    @MainActor private(set) var sentFPS = -1
    private let constraints: RTCMediaConstraints

    init(fps: Int, separateCursor: Bool) throws {
        self.fps = fps
        let factory = Self.factory
        constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.iceServers = []
        config.tcpCandidatePolicy = .disabled
        guard let connection = factory.peerConnection(with: config, constraints: constraints, delegate: nil) else {
            throw SetupError("Video connection unavailable.")
        }
        self.connection = connection
        inputChannel = connection.dataChannel(forLabel: "keyboard", configuration: RTCDataChannelConfiguration())
        if separateCursor {
            let cursorOptions = RTCDataChannelConfiguration()
            cursorOptions.isOrdered = false
            cursorOptions.maxRetransmits = 0
            cursorChannel = connection.dataChannel(forLabel: "cursor", configuration: cursorOptions)
        } else { cursorChannel = nil }
        // A real-time motion source keeps the encoder responsive during continuous scrolling.
        source = factory.videoSource()
        capturer = RTCVideoCapturer(delegate: source)
        let track = factory.videoTrack(with: source, trackId: "display")
        let options = RTCRtpTransceiverInit()
        options.direction = .sendOnly
        options.streamIds = ["galaxy-display"]
        let encoding = RTCRtpEncodingParameters()
        encoding.isActive = true
        encoding.bitratePriority = 1
        encoding.maxFramerate = NSNumber(value: fps)
        encoding.maxBitrateBps = NSNumber(value: Self.bitrate(for: fps, level: 0))
        options.sendEncodings = [encoding]
        guard let media = connection.addTransceiver(with: track, init: options) else {
            throw SetupError("Your Mac could not open the video channel.")
        }
        sender = media.sender
        let params = sender.parameters
        params.degradationPreference = NSNumber(value: RTCDegradationPreference.maintainFramerate.rawValue)
        sender.parameters = params
        _ = connection.setBweMinBitrateBps(nil, currentBitrateBps: 3_000_000, maxBitrateBps: encoding.maxBitrateBps)
        super.init()
        inputChannel?.delegate = self
    }

    private static func bitrate(for fps: Int, level: Int) -> Int {
        switch level {
        case 1: return fps > 60 ? 6_000_000 : 4_000_000
        case 2: return fps > 60 ? 3_000_000 : 2_000_000
        default: return fps > 60 ? 18_000_000 : 12_000_000
        }
    }

    // Adapt the transmitted image only. Desktop geometry and gesture coordinates stay stable.
    @MainActor func setDetailLevel(_ level: Int) {
        guard (0...2).contains(level), level != detailLevel else { return }
        let params = sender.parameters
        guard let encoding = params.encodings.first else { return }
        encoding.scaleResolutionDownBy = NSNumber(value: [1.0, 1.5, 2.0][level])
        encoding.maxBitrateBps = NSNumber(value: Self.bitrate(for: fps, level: level))
        sender.parameters = params
        detailLevel = level
    }

    // Repeat the current state occasionally so loss of a final move or hide repairs itself.
    @MainActor func sendCursor(_ sample: @autoclosure () -> CursorSample, at time: TimeInterval) -> Bool {
        guard let cursorChannel, cursorChannel.readyState == .open, cursorChannel.bufferedAmount == 0 else { return false }
        let current = sample()
        let moved = current != lastCursor
        guard moved || time - lastCursorSent >= (repeatFinalPosition ? 0.008 : 0.15) else { return false }
        let packet = RTCDataBuffer(data: Data(current.packet(at: time).utf8), isBinary: false)
        guard cursorChannel.sendData(packet) else { return false }
        repeatFinalPosition = moved
        lastCursor = current
        lastCursorSent = time
        return moved
    }

    func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {}

    func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        struct Message: Decodable { let kind: InputKind?; let id: Int; let token: String; let grant: String; let body: String }
        guard dataChannel === inputChannel, !buffer.isBinary, buffer.data.count <= 65536,
              let message = try? JSONDecoder().decode(Message.self, from: buffer.data) else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, dataChannel.readyState == .open else { return }
            let reply = self.onInput?(message.kind ?? .keyboard, message.token, message.grant, Data(message.body.utf8)) ?? .text("Connection ended.", 403)
            let result: [String: Any] = ["id": message.id, "status": reply.status, "responseText": String(decoding: reply.data, as: UTF8.self)]
            if let bytes = try? JSONSerialization.data(withJSONObject: result) {
                _ = dataChannel.sendData(RTCDataBuffer(data: bytes, isBinary: false))
            }
        }
    }

    func makeOffer() async throws -> String {
        let offer = try await connection.offer(for: constraints)
        try await connection.setLocalDescription(offer)
        // Exchange a single SDP with gathered LAN candidates. No external STUN service.
        for _ in 0..<60 {
            try Task.checkCancellation()
            if connection.iceGatheringState == .complete { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        guard let sdp = connection.localDescription?.sdp, sdp.contains("a=candidate:") else {
            throw SetupError("Your Mac could not find a network address for video.")
        }
        return sdp
    }

    func acceptAnswer(_ answer: String) async throws {
        try await connection.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: answer))
    }

    @MainActor func updateSentFPS() {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastStatsAt >= 0.9 else { return }
        lastStatsAt = now
        Task { @MainActor in
            let report = await connection.statistics()
            guard let stream = report.statistics.values.first(where: { $0.type == "outbound-rtp" }),
                  let frames = stream.values["framesSent"] as? NSNumber else { return }
            let time = report.timestamp_us / 1_000_000
            if let old = lastSent, time > old.time {
                sentFPS = Int((Double(frames.intValue - old.frames) / (time - old.time)).rounded())
            }
            lastSent = (time, frames.intValue)
        }
    }

    // Sample the newest complete picture once per slot. A late timer skips expired
    // slots so a slow encoder never has to drain a queue of old frames.
    func startFrames(read: @escaping () -> CapturedVideoFrame?) {
        encodeQueue.sync {
            guard frameTimer == nil else { return }
            let period = UInt64(1_000_000_000 / fps)
            let origin = DispatchTime.now()
            var nextSlot: UInt64 = 0
            let timer = DispatchSource.makeTimerSource(flags: .strict, queue: encodeQueue)
            timer.schedule(deadline: origin, repeating: .nanoseconds(Int(period)), leeway: .microseconds(300))
            timer.setEventHandler { [weak self] in
                guard let self, let count = self.frameTimer?.data, count > 0 else { return }
                nextSlot += UInt64(count)
                guard let frame = read() else { return }
                let timestamp = origin.uptimeNanoseconds + (nextSlot - 1) * period
                autoreleasepool { self.encode(frame.pixels, timestamp: Int64(timestamp)) }
            }
            frameTimer = timer
            timer.resume()
        }
    }

    func stopFrames() {
        encodeQueue.sync { frameTimer?.cancel(); frameTimer = nil }
    }

    private func encode(_ pixels: CVPixelBuffer, timestamp: Int64) {
        let size = DisplaySize(width: CVPixelBufferGetWidth(pixels), height: CVPixelBufferGetHeight(pixels))
        if size != inputSize {
            source.adaptOutputFormat(toWidth: Int32(size.width), height: Int32(size.height), fps: Int32(fps))
            inputSize = size
        }
        let frame = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: pixels), rotation: ._0, timeStampNs: timestamp)
        source.capturer(capturer, didCapture: frame)
    }
}

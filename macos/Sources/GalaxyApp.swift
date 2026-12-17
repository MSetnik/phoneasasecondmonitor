import SwiftUI
import CoreImage.CIFilterBuiltins

private func qrImage(_ link: String) -> NSImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(link.utf8)
    guard let output = filter.outputImage else { return nil }
    let scaled = output.transformed(by: CGAffineTransform(scaleX: 6, y: 6))
    guard let image = CIContext().createCGImage(scaled, from: scaled.extent) else { return nil }
    return NSImage(cgImage: image, size: .zero)
}

struct ConnectionControls: View {
    @ObservedObject var session: Session
    @ObservedObject var guide: SetupGuide

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch session.phase {
            case .off:
                Text("Connect a second display").font(.largeTitle.bold())
                Text("Connect your phone and Mac to the same trusted Wi-Fi network. Your desktop opens in the phone’s browser.")
                Button(guide.screenAllowed ? "Start pairing" : "Set up screen recording") {
                    if guide.screenAllowed { session.start() } else { guide.begin() }
                }.buttonStyle(.borderedProminent)
                if session.portInUse {
                    Button("Change port") { session.rotatePort() }
                } else if #available(macOS 15, *), !session.notice.isEmpty {
                    Button("Open local network settings") { PrivacyPane.network.open() }
                }
            case .opening:
                ProgressView("Opening a local connection…").controlSize(.small)
                if #available(macOS 15, *) {
                    Text("Local network access lets your phone connect to this Mac over Wi-Fi. You can review access in System Settings.")
                    Button("Open Local Network") { PrivacyPane.network.open() }
                }
                Button("Cancel") { session.stop() }
            case .pairing:
                Text("Connect your phone").font(.largeTitle.bold())
                Text("Scan the QR code with your camera, tap Connect device in your browser, then approve the request on your Mac.")
                HStack(alignment: .center, spacing: 20) {
                    if let image = qrImage(session.address + "/#" + session.code) {
                        Image(nsImage: image).interpolation(.none).resizable().frame(width: 116, height: 116)
                            .padding(10).background(.white).accessibilityLabel("Pairing QR code")
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Connect manually").font(.headline)
                        Text(session.address).textSelection(.enabled).font(.system(.callout, design: .monospaced))
                        Text(session.code).textSelection(.enabled).font(.title2.monospacedDigit())
                    }
                }
                if #available(macOS 15, *) {
                    Text("Your phone uses the local network to connect to this Mac.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Button("Stop pairing") { session.stop() }
            case .approval:
                Text("Allow this connection?").font(.largeTitle.bold())
                Text("The device at " + session.peer + " wants to connect to your second display.")
                Toggle("Allow touch control", isOn: $session.preferredTouch)
                Text("Your choice is remembered for this browser.").font(.callout).foregroundStyle(.secondary)
                HStack {
                    Button("Allow connection") { session.accept() }.buttonStyle(.borderedProminent)
                    Button("Decline") { session.resetPairing("Connection declined.") }
                }
            case .preparing, .firstFrame:
                Text("Preparing your second display").font(.largeTitle.bold())
                ProgressView(session.phase == .preparing ? "Opening the virtual monitor…" : "Waiting for your phone to display the first frame…").controlSize(.small)
                Button("Stop") { session.resetPairing() }
            case .live:
                Label("Second display connected", systemImage: "checkmark.circle.fill").font(.title.bold())
                Text(verbatim: "\(session.streamSize.width) × \(session.streamSize.height)").font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                Text("Drag a window past the edge of your desktop. To change the display position, open System Settings → Displays → Arrange.")
                TouchControls(session: session)
                Button("Disconnect") { session.resetPairing("Connection ended.") }
            case .failed:
                Text("Sharing stopped").font(.title.bold())
                Text(session.notice).textSelection(.enabled)
                if !guide.screenAllowed { Button("Check screen recording permission") { guide.begin() } }
                Button("Reconnect") { session.resetPairing() }.buttonStyle(.borderedProminent)
            }
            if !session.notice.isEmpty && session.phase != .failed {
                Text(session.notice).font(.callout).textSelection(.enabled)
            }
        }
    }
}

struct ControlRoom: View {
    @ObservedObject var session: Session
    @ObservedObject var guide: SetupGuide

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let step = guide.step { SetupPages(session: session, guide: guide, step: step) }
                    else { ConnectionControls(session: session, guide: guide) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(26)
            }
            if guide.step == .learn {
                Divider()
                HStack {
                    Spacer()
                    Button("Finish setup") { guide.finish() }.buttonStyle(.borderedProminent)
                }
                .padding(.horizontal, 26).padding(.vertical, 12)
            }
        }
        .onAppear { guide.refresh() }
    }
}

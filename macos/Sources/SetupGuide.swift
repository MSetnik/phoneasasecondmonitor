import SwiftUI

@MainActor final class SetupGuide: ObservableObject {
    enum Step: Int { case permissions = 1, connect, learn }

    @Published private(set) var step: Step?
    @Published private(set) var screenAllowed = false
    @Published private(set) var requestedScreen = false
    var showsScreenRequest: Bool { step == .permissions && !screenAllowed && !requestedScreen }
    private let preferences: UserDefaults
    private let checkScreen: () -> Bool
    private let requestScreen: () -> Bool
    private let completionKey = "DismissedSetupGuide"

    init(preferences: UserDefaults = .standard,
         checkScreen: @escaping () -> Bool = CGPreflightScreenCaptureAccess,
         requestScreen: @escaping () -> Bool = CGRequestScreenCaptureAccess) {
        self.preferences = preferences
        self.checkScreen = checkScreen
        self.requestScreen = requestScreen
        step = preferences.bool(forKey: completionKey) ? nil : .permissions
    }

    func refresh() { screenAllowed = checkScreen() }

    func askForScreen() {
        refresh()
        guard showsScreenRequest else { return }
        requestedScreen = true
        let granted = requestScreen()
        screenAllowed = granted || checkScreen()
    }

    func begin() {
        refresh()
        step = .permissions
    }

    func connect(_ session: Session) {
        refresh()
        guard screenAllowed else { step = .permissions; return }
        step = session.phase == .live ? .learn : .connect
        if session.phase == .off { session.start() }
    }

    func sessionChanged(to phase: Phase) {
        guard step != nil else { return }
        if phase == .approval { step = .connect }
        if phase == .live && step == .connect { step = .learn }
    }

    func showNewAddress() {
        guard step != nil else { return }
        refresh()
        step = screenAllowed ? .connect : .permissions
    }

    func finish() {
        preferences.set(true, forKey: completionKey)
        step = nil
    }
}

enum PrivacyPane: String {
    case screen = "Privacy_ScreenCapture"
    case accessibility = "Privacy_Accessibility"
    case network = "Privacy_LocalNetwork"

    func open() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?" + rawValue),
           NSWorkspace.shared.open(url) { return }
        NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/System Settings.app"))
    }
}

struct TouchControls: View {
    @ObservedObject var session: Session

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch session.touchState {
            case .off, .enabled:
                Toggle("Allow touch control", isOn: Binding(get: { session.touchEnabled }, set: { session.setTouch($0) }))
                Text("Click, scroll and type from this device. Your Mac remembers this choice for this browser.")
                    .font(.callout).foregroundStyle(.secondary)
            case .waitingForPermission, .needsRelaunch:
                Label("Accessibility for touch control", systemImage: "hand.tap")
                    .font(.headline)
                if session.touchState == .needsRelaunch {
                    Text("Permission granted. Choose Quit from the menu bar, reopen \(appDisplayName), then reconnect your phone.")
                } else {
                    Text("In System Settings → Privacy & Security → Accessibility, enable \(appDisplayName). Use the + button to add the app if needed.")
                    HStack {
                        Button("Open Accessibility") { PrivacyPane.accessibility.open() }
                        Button("Show app in Finder") { NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL]) }
                    }
                }
                Button("Continue with display only") { session.setTouch(false) }
            }
        }
    }
}

struct SetupPages: View {
    @ObservedObject var session: Session
    @ObservedObject var guide: SetupGuide
    let step: SetupGuide.Step

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text("Step \(step.rawValue) of 3").font(.subheadline.weight(.semibold))
                Spacer()
                if step != .learn && !guide.showsScreenRequest {
                    Button("Skip setup") { guide.finish() }.buttonStyle(.link)
                }
            }
            ProgressView(value: Double(step.rawValue), total: 3)
                .accessibilityLabel("Setup").accessibilityValue("Step \(step.rawValue) of 3")
            switch step {
            case .permissions:
                Label("Prepare your Mac", systemImage: "display.2").font(.largeTitle.bold())
                Text("Connect your Mac and phone to the same trusted Wi-Fi network. Your second display opens in the phone’s browser.")
                GroupBox {
                    VStack(alignment: .leading, spacing: 10) {
                        Label(guide.screenAllowed ? "Screen recording allowed" : "Screen recording permission",
                              systemImage: guide.screenAllowed ? "checkmark.circle.fill" : "macwindow")
                            .font(.headline)
                        Text("The app uses screen recording to show the extra Mac display on your phone. It doesn’t capture audio.")
                        if !guide.screenAllowed {
                            if guide.requestedScreen {
                                Text("Display sharing is unavailable without access. You can review your choice in System Settings → Privacy & Security. Changes may require reopening the app.")
                                    .font(.callout)
                                Button("Open System Settings") { PrivacyPane.screen.open() }
                                HStack {
                                    Button("Check again") { guide.refresh() }
                                    Button("Show app in Finder") { NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL]) }
                                }
                            } else {
                                Text("Continue to review the screen recording request in macOS.")
                                    .font(.callout)
                                Button("Continue") { guide.askForScreen() }.buttonStyle(.borderedProminent)
                            }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(6)
                }
                Text("You can enable touch after connecting. To resume setup later, click the two-display icon in the menu bar.")
                    .font(.callout).foregroundStyle(.secondary)
                if guide.screenAllowed {
                    Button(session.phase == .off ? "Start pairing" : "Continue") { guide.connect(session) }
                        .buttonStyle(.borderedProminent)
                }
            case .connect:
                ConnectionControls(session: session, guide: guide)
                if session.phase == .pairing {
                    DisclosureGroup("Full screen on iPhone") {
                        Text("Open the Mac address in Safari. Choose Share → Add to Home Screen, launch the saved icon and enter the current code.")
                            .font(.callout).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
                    }
                }
                if session.phase == .pairing || session.phase == .off {
                    DisclosureGroup("Can’t open the page on your phone?") {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Check that both devices use the same network and that the network allows devices to connect to each other.")
                            if #available(macOS 15, *) {
                                Text("You can review local network access in System Settings → Privacy & Security → Local Network.")
                                Button("Open Local Network") { PrivacyPane.network.open() }
                            }
                        }.font(.callout).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
                    }
                }
                Button("Back to permissions") { guide.begin() }.buttonStyle(.link)
            case .learn:
                Label("Use your second display", systemImage: "display.2").font(.largeTitle.bold())
                if session.phase == .live {
                    Label("Your phone is showing your Mac desktop.", systemImage: "checkmark.circle.fill")
                }
                lesson("macwindow", "Move a window", "Drag a window past the edge of your Mac display. To change the position of the second screen, open System Settings → Displays → Arrange.")
                lesson("hand.tap", "Use touch controls", "Tap to click or swipe to scroll. Touch and hold, then release to right-click. To move a window, hold its title bar and drag.")
                lesson("chevron.left", "Open quick controls", "Tap the arrow on the right edge of your phone for the keyboard, Dock or Mission Control.")
                if session.phase == .live {
                    GroupBox { TouchControls(session: session).frame(maxWidth: .infinity, alignment: .leading).padding(5) }
                } else {
                    Text("Connection ended. Reconnect your device to try touch control.")
                    Button("Reconnect device") { guide.connect(session) }
                }
                Label("You can close this window. The connection stays active and controls remain available from the two-display icon in the menu bar.", systemImage: "menubar.rectangle")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
    }

    private func lesson(_ icon: String, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon).frame(width: 24).foregroundStyle(.secondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) { Text(title).font(.headline); Text(detail).font(.callout) }
        }
    }
}

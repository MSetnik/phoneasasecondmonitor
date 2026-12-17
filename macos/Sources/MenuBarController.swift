import SwiftUI
import Combine
#if WEBSITE_UPDATES
import Sparkle
#endif

private extension Phase {
    var menuStatus: String {
        switch self {
        case .off: return "No active connection"
        case .opening: return "Opening a local connection…"
        case .pairing: return "Waiting for a device"
        case .approval: return "Connection request"
        case .preparing, .firstFrame: return "Preparing your second display…"
        case .live: return "Second display connected"
        case .failed: return "Sharing stopped"
        }
    }
}

@MainActor final class MenuBarController: NSObject, NSApplicationDelegate {
#if STORE_BUILD || DIRECT_BUILD
    private let unlock = EditionUnlock()
    private let demo = FreeDemo()
    private var countdownObserver: AnyCancellable?
    override init() {
        let unlock = self.unlock
        let demo = self.demo
        let session = Session(permitsSharing: { unlock.unlocked || demo.remaining > 0 },
                              demoSeconds: { unlock.unlocked ? nil : demo.remaining })
        self.session = session
        self.guide = SetupGuide()
        super.init()
        unlock.onRevocation = { [weak self] in
            if demo.remaining == 0 {
                self?.session.stop()
                self?.showControls()
            }
        }
        demo.onExpiry = { [weak self] in
            guard let self, !self.unlock.unlocked else { return }
            self.session.stop()
            self.showControls()
        }
    }
#endif
#if WEBSITE_UPDATES
    private lazy var updates = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: self)
    private var resumeUpdate: (() -> Void)?
    private var availableVersion: String?
    private var sharing: Bool {
        switch session.phase {
        case .approval, .preparing, .firstFrame, .live: return true
        default: return false
        }
    }
#endif
    private let session: Session
    private let guide: SetupGuide
    private var statusItem: NSStatusItem?
    private var window: NSWindow?
    private var phaseObserver: AnyCancellable?

#if !STORE_BUILD && !DIRECT_BUILD
    init(session: Session, guide: SetupGuide) {
        self.session = session
        self.guide = guide
    }
#endif

    func applicationDidFinishLaunching(_ notification: Notification) {
#if STORE_BUILD || DIRECT_BUILD
        demo.start()
        unlock.start()
#endif
        // Supply the standard keyboard actions while the accessory's window is key.
        let main = NSMenu()
        let applicationMenu = NSMenu()
        main.addItem(withTitle: appDisplayName, action: nil, keyEquivalent: "").submenu = applicationMenu
        add("Quit", #selector(quit), to: applicationMenu, key: "q")
        let file = NSMenu(title: "Window")
        main.addItem(withTitle: file.title, action: nil, keyEquivalent: "").submenu = file
        file.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = NSMenu(title: "Edit")
        main.addItem(withTitle: edit.title, action: nil, keyEquivalent: "").submenu = edit
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        NSApp.mainMenu = main

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.target = self
        item.button?.action = #selector(openStatusMenu(_:))
        item.button?.sendAction(on: [.leftMouseDown, .rightMouseDown])
        statusItem = item
#if WEBSITE_UPDATES
        updates.startUpdater()
#endif
        phaseObserver = session.$phase.removeDuplicates().sink { [weak self] phase in
            guard let self else { return }
            self.refreshStatusIcon(for: phase)
            self.guide.sessionChanged(to: phase)
            if phase == .approval { self.showControls() }
            if phase == .failed { self.guide.refresh() }
#if WEBSITE_UPDATES
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.sharing, let resume = self.resumeUpdate else { return }
                self.resumeUpdate = nil
                resume()
            }
#endif
        }
#if STORE_BUILD || DIRECT_BUILD
        countdownObserver = demo.$secondsLeft.combineLatest(unlock.$unlocked).sink { [weak self] seconds, paid in
            guard let item = self?.statusItem else { return }
            let counting = !paid && seconds > 0
            item.length = counting ? NSStatusItem.variableLength : NSStatusItem.squareLength
            item.button?.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
            item.button?.title = counting ? String(format: " %02d:%02d", seconds / 60, seconds % 60) : ""
            item.button?.imagePosition = counting ? .imageLeading : .imageOnly
        }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(refreshDemo), name: NSWorkspace.didWakeNotification, object: nil)
        if guide.step != nil || (!unlock.unlocked && demo.secondsLeft == 0) { showControls() }
#else
        if guide.step != nil { showControls() }
#endif
    }

    private func refreshStatusIcon(for phase: Phase) {
        var symbol = phase == .approval ? "person.badge.plus" : "display.2"
        var label = appDisplayName + " · " + phase.menuStatus
#if WEBSITE_UPDATES
        if let availableVersion {
            symbol = "arrow.down.circle"
            label += " · Update available: " + availableVersion
        }
#endif
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
            ?? NSImage(systemSymbolName: "rectangle.on.rectangle", accessibilityDescription: label)
        image?.isTemplate = true
        statusItem?.button?.image = image
        statusItem?.button?.toolTip = label
        statusItem?.button?.setAccessibilityLabel(label)
    }

    @objc private func openStatusMenu(_ button: NSStatusBarButton) {
        let menu = makeStatusMenu()
        let frame = button.window?.convertToScreen(button.convert(button.bounds, to: nil)) ?? .zero
        let bars = NSScreen.screens.map { screen in
            let height = max(NSStatusBar.system.thickness, screen.safeAreaInsets.top,
                             screen.frame.maxY - screen.visibleFrame.maxY)
            return NSRect(x: screen.frame.minX, y: screen.frame.maxY - height,
                          width: screen.frame.width, height: height)
        }
        let event = NSApp.currentEvent?.type
        let click = event == .keyDown || event == .keyUp ? nil : NSEvent.mouseLocation
        let rtl = NSApp.userInterfaceLayoutDirection == .rightToLeft
        button.highlight(true)
        defer { button.highlight(false) }
        if let point = Self.menuAnchor(button: frame, click: click, bars: bars, rightToLeft: rtl) {
            menu.popUp(positioning: nil, at: point, in: nil)
        } else {
            let edge = NSPoint(x: rtl ? button.bounds.maxX : button.bounds.minX,
                               y: button.isFlipped ? button.bounds.maxY : button.bounds.minY)
            menu.popUp(positioning: nil, at: edge, in: button)
        }
    }

    static func menuAnchor(button: NSRect, click: NSPoint?, bars: [NSRect], rightToLeft: Bool) -> NSPoint? {
        let leadingX = rightToLeft ? button.maxX : button.minX
        // macOS can report the button's window on a different display from the clicked copy.
        if let click, let bar = bars.first(where: { NSMouseInRect(click, $0, false) }) {
            let x = NSMouseInRect(click, button, false) ? leadingX : click.x
            return NSPoint(x: x, y: bar.minY)
        }
        guard let bar = bars.first(where: { $0.intersects(button) }) else { return nil }
        return NSPoint(x: leadingX, y: bar.minY)
    }

    func makeStatusMenu() -> NSMenu {
        let menu = NSMenu()
        menu.addItem(withTitle: session.phase.menuStatus, action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        add(guide.step != nil ? "Continue setup…" : "Open controls…", #selector(showControls), to: menu)
        if guide.step == nil { add("Setup guide…", #selector(showGuide), to: menu) }
        if session.phase == .live { add("Disconnect", #selector(endSession), to: menu) }
        if session.canRotatePort { add("Change port…", #selector(changePort), to: menu) }
#if STORE_BUILD || DIRECT_BUILD
        // Restore stays available even when Continue is the only action in setup.
        if !unlock.unlocked && demo.remaining > 0 {
            add("Purchase or restore…", #selector(showPurchase), to: menu)
        }
#endif
#if WEBSITE_UPDATES
        menu.addItem(.separator())
        let updateTitle = availableVersion.map { "Update to " + $0 + "…" } ?? "Check for Updates…"
        add(updateTitle, #selector(checkForUpdates), to: menu)
#endif
#if STRIPE_SANDBOX
        menu.addItem(.separator())
        add("Start a new test run…", #selector(newTestRun), to: menu)
#endif
        menu.addItem(.separator())
        add("Quit", #selector(quit), to: menu, key: "q")
        return menu
    }

    private func add(_ title: String, _ selector: Selector, to menu: NSMenu, key: String = "") {
        menu.addItem(withTitle: title, action: selector, keyEquivalent: key).target = self
    }

    @objc func showControls() {
        guide.refresh()
        if window == nil {
            let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 530, height: 512),
                                 styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            panel.title = appDisplayName
            panel.isReleasedWhenClosed = false
            panel.contentMinSize = NSSize(width: 440, height: 320)
#if STORE_BUILD || DIRECT_BUILD
            let controls = NSHostingView(rootView: LicensedControls(unlock: unlock, demo: demo, session: session, guide: guide))
#if DIRECT_BUILD
            // Keep this resizable AppKit window at its chosen size when the license UI changes.
            controls.sizingOptions = []
#endif
            panel.contentView = controls
#else
            panel.contentView = NSHostingView(rootView: ControlRoom(session: session, guide: guide))
#endif
            panel.center()
            window = panel
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.deminiaturize(nil)
        window?.makeKeyAndOrderFront(nil)
    }

    @objc func showGuide() { guide.begin(); showControls() }
#if STRIPE_SANDBOX
    @objc private func newTestRun() {
        let alert = NSAlert()
        alert.messageText = "Start a new test run?"
        alert.informativeText = "This reopens onboarding with a fresh 20-minute demo and ends the current display session. Copy your recovery code first if you want to test restoring this purchase. macOS keeps the permissions you granted."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Start new run")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        session.stop()
        UserDefaults.standard.set(UUID().uuidString, forKey: "TestRun")
        UserDefaults.standard.removeObject(forKey: "DismissedSetupGuide")
        UserDefaults.standard.synchronize()
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error { NSAlert(error: error).runModal() }
                else { NSApp.terminate(nil) }
            }
        }
    }
#endif
    @objc private func changePort() {
        let alert = NSAlert()
        alert.messageText = "Change port \(session.savedPort)?"
        alert.informativeText = "Your Mac will create a new address and QR code. This disconnects any active device. Update the saved address on your phone."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Change port")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertSecondButtonReturn {
            session.rotatePort()
            guide.showNewAddress()
            showControls()
        }
    }
    @objc private func endSession() { session.resetPairing("Connection ended.") }
    @objc private func quit() { NSApp.terminate(nil) }

#if STORE_BUILD || DIRECT_BUILD
    @objc private func showPurchase() {
        demo.showingPurchase = true
        showControls()
    }

    @objc private func refreshDemo() { demo.start() }
#endif

    func applicationDidBecomeActive(_ notification: Notification) {
#if STORE_BUILD || DIRECT_BUILD
        refreshDemo()
        Task { await unlock.refreshAfterActivation() }
#endif
        if window?.isVisible == true { guide.refresh(); session.refreshTouchPermission() }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showControls()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationWillTerminate(_ notification: Notification) {
        phaseObserver?.cancel()
        session.stop()
        if let statusItem { NSStatusBar.system.removeStatusItem(statusItem) }
    }
}

#if WEBSITE_UPDATES
extension MenuBarController: SPUUpdaterDelegate, SPUStandardUserDriverDelegate {
    @objc private func checkForUpdates() {
        updates.checkForUpdates(nil)
    }

    var supportsGentleScheduledUpdateReminders: Bool { true }

    func standardUserDriverWillHandleShowingUpdate(_ handleShowingUpdate: Bool, forUpdate update: SUAppcastItem, state: SPUUserUpdateState) {
        availableVersion = update.displayVersionString
        refreshStatusIcon(for: session.phase)
    }

    func standardUserDriverWillFinishUpdateSession() {
        availableVersion = nil
        refreshStatusIcon(for: session.phase)
    }

    func updater(_ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem, untilInvokingBlock installHandler: @escaping () -> Void) -> Bool {
        guard sharing else { return false }
        resumeUpdate = installHandler
        let alert = NSAlert()
        alert.messageText = "Update ready"
        alert.informativeText = "Your update will install after you disconnect the display."
        alert.addButton(withTitle: "OK")
        alert.runModal()
        return true
    }
}
#endif

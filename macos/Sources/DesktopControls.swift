import AppKit

// Coordinates arriving from the viewer use Quartz's top-left origin.
final class DesktopControls: NSObject {
    private var panel: NSPanel?
    private var reveal: DispatchWorkItem?

    func dismiss() {
        reveal?.cancel()
        reveal = nil
        panel?.orderOut(nil)
        panel = nil
    }

    func touched(at point: CGPoint) {
        reveal?.cancel()
        guard let panel else { return }
        let location = NSPoint(x: point.x, y: CGDisplayBounds(CGMainDisplayID()).height - point.y)
        if !panel.frame.contains(location) { dismiss() }
    }

    func perform(_ action: TouchCommand.Action, in bounds: CGRect, separateSpaces: Bool = NSScreen.screensHaveSeparateSpaces) -> Bool {
        dismiss()
        if action == .missionControl {
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.exposelauncher") else { return false }
            let point = CGPoint(x: bounds.midX, y: bounds.midY)
            CGWarpMouseCursorPosition(point)
            return NSWorkspace.shared.open(app)
        }
        guard action == .dock else { return false }
        if !separateSpaces && bounds != CGDisplayBounds(CGMainDisplayID()) {
            return showApplications(in: bounds)
        }
        let edge = CFPreferencesCopyAppValue("orientation" as CFString, "com.apple.dock" as CFString) as? String
        let point: CGPoint
        let delta: CGVector
        switch edge {
        case "left": point = CGPoint(x: bounds.minX, y: bounds.midY); delta = CGVector(dx: -8, dy: 0)
        case "right": point = CGPoint(x: bounds.maxX - 1, y: bounds.midY); delta = CGVector(dx: 8, dy: 0)
        default: point = CGPoint(x: bounds.midX, y: bounds.maxY - 1); delta = CGVector(dx: 0, dy: 8)
        }
        CGWarpMouseCursorPosition(CGPoint(x: point.x - delta.dx, y: point.y - delta.dy))
        guard CGWarpMouseCursorPosition(point) == .success else { return showApplications(in: bounds) }
        func pushEdge() {
            let event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)
            event?.setDoubleValueField(.mouseEventDeltaX, value: delta.dx)
            event?.setDoubleValueField(.mouseEventDeltaY, value: delta.dy)
            event?.post(tap: .cghidEventTap)
        }
        pushEdge()
        // A second display can require continued pressure at its outer edge.
        // Respect subsequent pointer movement and give the system Dock time to appear.
        let check = DispatchWorkItem { [weak self] in
            guard let self, let cursor = CGEvent(source: nil)?.location,
                  hypot(cursor.x - point.x, cursor.y - point.y) < 12 else { return }
            if !Self.dockVisible(in: bounds) { _ = self.showApplications(in: bounds) }
        }
        reveal = check
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
            if !check.isCancelled, let cursor = CGEvent(source: nil)?.location,
               hypot(cursor.x - point.x, cursor.y - point.y) < 12 { pushEdge() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9, execute: check)
        return true
    }

    private static func dockVisible(in bounds: CGRect) -> Bool {
        let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.contains { window in
            guard window[kCGWindowOwnerName as String] as? String == "Dock",
                  window[kCGWindowLayer as String] as? Int32 == CGWindowLevelForKey(.dockWindow),
                  let values = window[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: values) else { return false }
            let visible = bounds.intersection(frame)
            return visible.width > 12 && visible.height > 12
        }
    }

    private func showApplications(in bounds: CGRect) -> Bool {
        let workspace = NSWorkspace.shared
        let tiles = CFPreferencesCopyAppValue("persistent-apps" as CFString, "com.apple.dock" as CFString) as? [[String: Any]] ?? []
        let pinned = tiles.compactMap { tile -> URL? in
            guard let data = tile["tile-data"] as? [String: Any],
                  let file = data["file-data"] as? [String: Any],
                  let path = file["_CFURLString"] as? String else { return nil }
            return URL(string: path)
        }
        let running = workspace.runningApplications.filter { $0.activationPolicy == .regular }.compactMap(\.bundleURL)
        var known = Set<URL>()
        let apps = ([workspace.urlForApplication(withBundleIdentifier: "com.apple.finder")].compactMap { $0 } + pinned + running).filter {
            $0.isFileURL && $0.pathExtension.lowercased() == "app" && FileManager.default.fileExists(atPath: $0.path)
                && known.insert($0.standardizedFileURL.resolvingSymlinksInPath()).inserted
        }
        guard !apps.isEmpty else { return false }
        let step: CGFloat = 58
        let columns = min(apps.count, max(1, Int((bounds.width - 32) / step)))
        let rows = (apps.count + columns - 1) / columns
        let width = CGFloat(columns) * step + 12
        let contentHeight = CGFloat(rows) * step + 12
        let height = min(contentHeight, bounds.height * 0.55)
        let bottom = CGDisplayBounds(CGMainDisplayID()).height - bounds.maxY
        let rect = NSRect(x: bounds.midX - width / 2, y: bottom + 8, width: width, height: height)
        let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "Apps on the second display"
        panel.level = .popUpMenu
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        let background = NSVisualEffectView(frame: NSRect(origin: .zero, size: rect.size))
        background.material = .hudWindow
        background.state = .active
        background.wantsLayer = true
        background.layer?.cornerRadius = 14
        background.layer?.masksToBounds = true
        let scroll = NSScrollView(frame: background.bounds)
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = contentHeight > height
        scroll.scrollerStyle = .overlay
        let icons = NSView(frame: NSRect(x: 0, y: 0, width: width, height: contentHeight))
        for (index, url) in apps.enumerated() {
            let name = FileManager.default.displayName(atPath: url.path)
            let button = NSButton(image: workspace.icon(forFile: url.path), target: self, action: #selector(launch(_:)))
            button.frame = NSRect(x: 6 + CGFloat(index % columns) * step, y: contentHeight - 6 - CGFloat(index / columns + 1) * step,
                                  width: step, height: step).insetBy(dx: 3, dy: 3)
            button.isBordered = false
            button.imageScaling = .scaleProportionallyUpOrDown
            button.toolTip = name
            button.setAccessibilityLabel(name)
            (button.cell as? NSButtonCell)?.representedObject = url
            icons.addSubview(button)
        }
        scroll.documentView = icons
        icons.scroll(NSPoint(x: 0, y: contentHeight - height))
        background.addSubview(scroll)
        panel.contentView = background
        self.panel = panel
        panel.orderFrontRegardless()
        panel.setFrameOrigin(rect.origin)
        return panel.isVisible
    }

    @objc private func launch(_ sender: NSButton) {
        guard let url = (sender.cell as? NSButtonCell)?.representedObject as? URL else { return }
        dismiss()
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
    }
}

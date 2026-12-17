import AppKit
import CoreGraphics
import IOKit.hidsystem
import Carbon

struct TouchCommand: Decodable {
    enum Action: String, Decodable { case point, tap, rightClick, keyboardShortcut, dock, missionControl, scroll, down, move, up, cancel }
    enum Shortcut: String, Decodable { case copy, paste, cut, selectAll, undo, redo, find, save, escape, tab, backTab }
    let shortcut: Shortcut?
    let action: Action
    let x: Double
    let y: Double
    let dx: Double?
    let dy: Double?
    let sequence: Int64
}

// Called on the main thread. Positions are relative to the currently captured monitor.
final class TouchInput {
    let permitted: () -> Bool
    let requestPermission: () -> Bool
    let systemAllowsPosting: () async -> Bool
    let acceptsShortcuts: (CGRect) -> Bool
    private let desktop = DesktopControls()
    private let desktopAction: ((TouchCommand.Action, CGRect) -> Bool)?
    private let post: (CGEvent) -> Void
    private var dragPoint: CGPoint?
    private var dragTime = 0.0
    private var lastTap: (point: CGPoint, time: Double)?
    private var lastSequence: Int64 = 0

    init(permitted: @escaping () -> Bool = CGPreflightPostEventAccess,
         requestPermission: @escaping () -> Bool = CGRequestPostEventAccess,
         systemAllowsPosting: @escaping () async -> Bool = {
             await Task.detached(priority: .utility) {
                 IOHIDCheckAccess(kIOHIDRequestTypePostEvent) == kIOHIDAccessTypeGranted
             }.value
         },
         acceptsShortcuts: @escaping (CGRect) -> Bool = TouchInput.hasActiveWindow,
         desktopAction: ((TouchCommand.Action, CGRect) -> Bool)? = nil,
         post: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }) {
        self.permitted = permitted
        self.requestPermission = requestPermission
        self.systemAllowsPosting = systemAllowsPosting
        self.acceptsShortcuts = acceptsShortcuts
        self.desktopAction = desktopAction
        self.post = post
    }

    // App keyboard shortcuts belong to the foreground window on the shared display.
    private static func hasActiveWindow(in display: CGRect) -> Bool {
        guard let app = NSWorkspace.shared.frontmostApplication,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] else { return false }
        for window in windows where window[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier &&
            window[kCGWindowLayer as String] as? Int == 0 {
            guard let values = window[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: values), !bounds.isEmpty else { continue }
            return bounds.intersects(display)
        }
        return app.bundleIdentifier == "com.apple.finder" && CGEvent(source: nil).map { display.contains($0.location) } == true
    }

    private func shortcut(_ shortcut: TouchCommand.Shortcut) -> Bool {
        let key: Int
        var flags: CGEventFlags = .maskCommand
        switch shortcut {
        case .copy: key = kVK_ANSI_C
        case .paste: key = kVK_ANSI_V
        case .cut: key = kVK_ANSI_X
        case .selectAll: key = kVK_ANSI_A
        case .undo: key = kVK_ANSI_Z
        case .redo: key = kVK_ANSI_Z; flags.insert(.maskShift)
        case .find: key = kVK_ANSI_F
        case .save: key = kVK_ANSI_S
        case .escape: key = kVK_Escape; flags = []
        case .tab: key = kVK_Tab; flags = []
        case .backTab: key = kVK_Tab; flags = .maskShift
        }
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: false) else { return false }
        down.flags = flags
        up.flags = flags
        post(down)
        post(up)
        return true
    }

    private func mouse(_ type: CGEventType, at point: CGPoint, count: Int64 = 1, button: CGMouseButton = .left) {
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { return }
        event.setIntegerValueField(.mouseEventClickState, value: count)
        post(event)
    }

    func cancelDrag() {
        if let point = dragPoint { mouse(.leftMouseUp, at: point); dragPoint = nil }
    }

    func reset() { cancelDrag(); desktop.dismiss(); lastTap = nil; lastSequence = 0 }

    func displayWillResize() { cancelDrag(); desktop.dismiss() }

    func expireDrag() {
        if ProcessInfo.processInfo.systemUptime - dragTime > 3 { cancelDrag() }
    }

    func apply(_ command: TouchCommand, in bounds: CGRect) -> Bool {
        guard (0...1).contains(command.x), (0...1).contains(command.y),
              abs(command.dx ?? 0) <= 2, abs(command.dy ?? 0) <= 2,
              command.sequence > lastSequence, bounds.width >= 1, bounds.height >= 1 else { return false }
        lastSequence = command.sequence
        let point = CGPoint(x: bounds.minX + command.x * (bounds.width - 1),
                            y: bounds.minY + command.y * (bounds.height - 1))
        let now = ProcessInfo.processInfo.systemUptime
        if [.tap, .rightClick, .down, .scroll].contains(command.action) { desktop.touched(at: point) }
        switch command.action {
        case .point:
            guard dragPoint == nil else { return false }
            mouse(.mouseMoved, at: point)
        case .keyboardShortcut:
            guard let key = command.shortcut else { return false }
            cancelDrag()
            lastTap = nil
            return shortcut(key)
        case .rightClick:
            cancelDrag()
            lastTap = nil
            mouse(.mouseMoved, at: point)
            mouse(.rightMouseDown, at: point, button: .right)
            mouse(.rightMouseUp, at: point, button: .right)
        case .dock, .missionControl:
            cancelDrag()
            lastTap = nil
            return desktopAction?(command.action, bounds) ?? desktop.perform(command.action, in: bounds)
        case .tap:
            cancelDrag()
            let twice = lastTap.map { now - $0.time <= NSEvent.doubleClickInterval && hypot($0.point.x - point.x, $0.point.y - point.y) < 6 } ?? false
            mouse(.mouseMoved, at: point)
            mouse(.leftMouseDown, at: point, count: twice ? 2 : 1)
            mouse(.leftMouseUp, at: point, count: twice ? 2 : 1)
            lastTap = twice ? nil : (point, now)
        case .down:
            cancelDrag()
            lastTap = nil
            mouse(.mouseMoved, at: point)
            mouse(.leftMouseDown, at: point)
            dragPoint = point
            dragTime = now
        case .move:
            guard dragPoint != nil else { return false }
            mouse(.leftMouseDragged, at: point)
            dragPoint = point
            dragTime = now
        case .up:
            if dragPoint != nil { mouse(.leftMouseUp, at: point); dragPoint = nil }
        case .cancel:
            cancelDrag()
        case .scroll:
            guard let dx = command.dx, let dy = command.dy else { return false }
            cancelDrag()
            lastTap = nil
            mouse(.mouseMoved, at: point)
            if let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                                   wheel1: Int32((dy * bounds.height).rounded()),
                                   wheel2: Int32((dx * bounds.width).rounded()), wheel3: 0) {
                wheel.location = point
                post(wheel)
            }
        }
        return true
    }
}

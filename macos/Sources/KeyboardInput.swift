import AppKit
import ApplicationServices
import Carbon

// Keep a keyboard attached to one editable element for the lifetime of its lease.
final class KeyboardInput {
    typealias Writer = (Int, String, Bool, CGRect) -> Bool
    enum PasswordKey { case insert(String), delete, enter }
    typealias PasswordWriter = (PasswordKey, CGRect) -> Bool
    typealias DeliverKey = (CGEvent, pid_t) -> Void
    private let focus: (CGRect) -> Writer?
    private let passwordFocus: (CGRect) -> PasswordWriter?
    private let trusted: () -> Bool
    private var prompted = false
    private var writer: Writer?
    private var passwordWriter: PasswordWriter?
    private var lease = ""
    private var lastStep = 0
    private var typedUnits = 0

    init(trusted: @escaping () -> Bool = AXIsProcessTrusted,
         passwordFocus: @escaping (CGRect) -> PasswordWriter? = { KeyboardInput.focusedPasswordWriter(in: $0) },
         focus: @escaping (CGRect) -> Writer? = KeyboardInput.focusedWriter) {
        self.trusted = trusted
        self.passwordFocus = passwordFocus
        self.focus = focus
    }

    func close() { writer = nil; passwordWriter = nil; lease = ""; lastStep = 0; typedUnits = 0 }

    private struct Command: Decodable {
        enum Action: String, Decodable { case begin, edit, backspace, end, passwordInsert, passwordDelete, passwordEnter }
        let action: Action
        let lease: String?
        let step: Int?
        let remove: Int?
        let text: String?
    }

    func handle(_ body: Data, in bounds: CGRect, encrypted: Bool = false) -> Reply {
        guard let cmd = try? JSONDecoder().decode(Command.self, from: body) else { return .text("Invalid input.", 400) }
        if cmd.action == .begin {
            close()
            guard trusted() else {
                if !prompted {
                    prompted = true
                    let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                    _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
                }
                return .text("To type on your Mac, enable \(appDisplayName) in Privacy & Security → Accessibility, then reopen the keyboard.", 409)
            }
            if let target = passwordFocus(bounds) {
                guard encrypted else { return .text("To enter a password, wait for the secure video connection and reopen the keyboard, or type on your Mac.", 412) }
                passwordWriter = target
                lease = UUID().uuidString
                return .text(lease, 201)
            }
            guard let target = focus(bounds) else {
                return .text("Keyboard shortcuts are ready. To type text, tap an editable field on the second display.", 409)
            }
            writer = target
            lease = UUID().uuidString
            return .text(lease)
        }
        guard !lease.isEmpty, cmd.lease == lease else { return .text("Select the text field again.", 409) }
        if passwordWriter != nil && !encrypted { return .text("Password entry requires a secure channel.", 403) }
        if cmd.action == .end { close(); return Reply(status: 204) }
        guard cmd.step == lastStep + 1 else { return .text("Reopen the keyboard.", 409) }
        if let passwordWriter {
            let key: PasswordKey
            switch cmd.action {
            case .passwordInsert:
                guard let text = cmd.text, !text.isEmpty, text.utf8.count <= 16384,
                      !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else {
                    return .text("Unsupported character.", 400)
                }
                key = .insert(text)
            case .passwordDelete: key = .delete
            case .passwordEnter: key = .enter
            default: return .text("Select the password field again.", 409)
            }
            guard passwordWriter(key, bounds) else {
                close()
                return .text("The selection changed. Tap the password field again.", 409)
            }
            lastStep += 1
            if cmd.action == .passwordEnter { close() }
            return Reply(status: 204)
        }
        guard let writer, cmd.action == .edit || cmd.action == .backspace else { return .text("Select the text field again.", 409) }
        let remove = cmd.remove ?? 0, text = cmd.text ?? ""
        guard (0...typedUnits).contains(remove), text.utf8.count <= 16384,
              text.unicodeScalars.allSatisfy({ $0 == "\n" || $0 == "\t" || ($0.value >= 32 && !(127...159).contains($0.value)) }),
              cmd.action != .backspace || (remove == 0 && text.isEmpty && typedUnits == 0) else {
            return .text("Invalid input.", 400)
        }
        guard writer(remove, text, cmd.action == .backspace, bounds) else {
            close()
            return .text("The text selection changed. Tap the field to continue typing.", 409)
        }
        lastStep += 1
        typedUnits += text.utf16.count - remove
        return Reply(status: 204)
    }

    private static func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
        return value
    }

    private static func unpack<T>(_ element: AXUIElement, _ key: String, _ type: AXValueType, _ result: inout T) -> Bool {
        guard let v = attribute(element, key), CFGetTypeID(v) == AXValueGetTypeID() else { return false }
        return withUnsafeMutablePointer(to: &result) { AXValueGetValue(v as! AXValue, type, $0) }
    }

    private static func writable(_ element: AXUIElement, _ key: String) -> Bool {
        var result = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, key as CFString, &result) == .success && result.boolValue
    }

    static func focusedPasswordWriter(in bounds: CGRect, deliver: @escaping DeliverKey = { $0.postToPid($1) }) -> PasswordWriter? {
        guard let owner = NSWorkspace.shared.frontmostApplication, owner.activationPolicy == .regular else { return nil }
        let pid = owner.processIdentifier
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        func field(in bounds: CGRect) -> AXUIElement? {
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let value = attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
            let field = value as! AXUIElement
            AXUIElementSetMessagingTimeout(field, 0.25)
            guard attribute(field, kAXRoleAttribute) as? String == kAXTextFieldRole,
                  attribute(field, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole,
                  attribute(field, kAXEnabledAttribute) as? Bool != false else { return nil }
            var origin = CGPoint.zero, size = CGSize.zero
            guard unpack(field, kAXPositionAttribute, .cgPoint, &origin), unpack(field, kAXSizeAttribute, .cgSize, &size),
                  CGRect(origin: origin, size: size).intersects(bounds) else { return nil }
            return field
        }
        guard let selected = field(in: bounds) else { return nil }
        return { key, bounds in
            guard let current = field(in: bounds), CFEqual(current, selected) else { return false }
            switch key {
            case .insert(let text): postText(text, to: pid, deliver: deliver)
            case .delete: postKey(CGKeyCode(kVK_Delete), to: pid, deliver: deliver)
            case .enter: postKey(CGKeyCode(kVK_Return), to: pid, deliver: deliver)
            }
            return true
        }
    }

    private static func focusedWriter(in bounds: CGRect) -> Writer? {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        func field(in bounds: CGRect) -> AXUIElement? {
            guard !IsSecureEventInputEnabled(), NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let value = attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
            let el = value as! AXUIElement
            AXUIElementSetMessagingTimeout(el, 0.25)
            guard let role = attribute(el, kAXRoleAttribute) as? String,
                  [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role),
                  attribute(el, kAXSubroleAttribute) as? String != kAXSecureTextFieldSubrole,
                  attribute(el, kAXEnabledAttribute) as? Bool != false,
                  writable(el, kAXValueAttribute) || writable(el, kAXSelectedTextAttribute) else { return nil }
            var origin = CGPoint.zero, size = CGSize.zero
            guard unpack(el, kAXPositionAttribute, .cgPoint, &origin), unpack(el, kAXSizeAttribute, .cgSize, &size),
                  CGRect(origin: origin, size: size).intersects(bounds) else { return nil }
            return el
        }
        guard let target = field(in: bounds) else { return nil }
        var selection = CFRange()
        guard unpack(target, kAXSelectedTextRangeAttribute, .cfRange, &selection) else { return nil }
        // CG events are delivered asynchronously. Before replacing a typed suffix,
        // verify that the application has applied earlier keystrokes at the expected caret.
        var expectedEnd: Int? = nil
        return { remove, text, backspace, currentBounds in
            guard let current = field(in: currentBounds), CFEqual(current, target),
                  unpack(target, kAXSelectedTextRangeAttribute, .cfRange, &selection) else { return false }
            if remove > 0 {
                guard selection.length == 0, selection.location == expectedEnd, selection.location >= remove else { return false }
                selection.location -= remove
                selection.length = remove
                guard let range = AXValueCreate(.cfRange, &selection),
                      AXUIElementSetAttributeValue(target, kAXSelectedTextRangeAttribute as CFString, range) == .success else { return false }
            }
            if backspace || (text.isEmpty && remove > 0) {
                postKey(CGKeyCode(kVK_Delete), to: pid)
            } else {
                postText(text, to: pid)
            }
            let base = remove > 0 || expectedEnd == nil ? selection.location : expectedEnd!
            expectedEnd = backspace ? nil : base + text.utf16.count
            return true
        }
    }

    private static func postText(_ text: String, to pid: pid_t, deliver: DeliverKey = { $0.postToPid($1) }) {
        // Core Graphics carries UTF-16. Keep surrogate pairs together.
        var chunk = [UniChar]()
        for scalar in text.unicodeScalars {
            let units = Array(String(scalar).utf16)
            if chunk.count + units.count > 20 { postKey(0, to: pid, units: chunk, deliver: deliver); chunk.removeAll(keepingCapacity: true) }
            chunk.append(contentsOf: units)
        }
        if !chunk.isEmpty { postKey(0, to: pid, units: chunk, deliver: deliver) }
    }

    private static func postKey(_ key: CGKeyCode, to pid: pid_t, units: [UniChar] = [], deliver: DeliverKey = { $0.postToPid($1) }) {
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down) else { continue }
            event.flags = []
            if !units.isEmpty { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
            deliver(event, pid)
        }
    }
}

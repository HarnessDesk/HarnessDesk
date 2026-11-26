import AppKit
import ApplicationServices
import MacCancellation
import MacControlCore

func HDMacCancellationFlag() -> Bool { HDMacCancelled() != 0 }
func waitInput(_ milliseconds: Int) throws {
    var remaining = milliseconds
    while remaining > 0 {
        try checkDesktopAvailable()
        let slice = min(remaining, 10)
        Thread.sleep(forTimeInterval: Double(slice) / 1000); remaining -= slice
    }
    try checkCancelled()
}

final class NativeInput {
    private let lock = NSLock()
    private var heldMouse: (CGMouseButton, CGPoint, pid_t)?
    private var heldKey: (CGKeyCode, pid_t)?
    func release() {
        lock.lock(); defer { lock.unlock() }
        if let (button, point, pid) = heldMouse {
            CGEvent(mouseEventSource: nil, mouseType: button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp, mouseCursorPosition: point, mouseButton: button)?.postToPid(pid)
        }
        if let (code, pid) = heldKey { CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)?.postToPid(pid) }
        heldMouse = nil; heldKey = nil
    }
    func verifyTarget(_ app: NSRunningApplication) throws {
        try checkDesktopAvailable()
        guard !app.isTerminated, NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else { throw ControlFailure("focus", "The app lost focus. Computer input stopped; open the app again before continuing.") }
    }
    @discardableResult func verifyPoint(_ point: CGPoint, app: NSRunningApplication) throws -> AXUIElement {
        try verifyTarget(app)
        return try elementAtPoint(point, app: app, systemWide: true)
    }
    func mouse(_ point: CGPoint, app: NSRunningApplication, button: CGMouseButton, down: Bool, dragged: Bool = false, count: Int = 1, flags: CGEventFlags = []) throws {
        try verifyTarget(app)
        lock.lock(); defer { lock.unlock() }
        let type: CGEventType = dragged ? .leftMouseDragged : button == .left ? (down ? .leftMouseDown : .leftMouseUp) : button == .right ? (down ? .rightMouseDown : .rightMouseUp) : (down ? .otherMouseDown : .otherMouseUp)
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { throw ControlFailure("input", "The mouse event could not be created.") }
        event.flags = flags; event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
        if down { heldMouse = (button, point, app.processIdentifier) }
        event.postToPid(app.processIdentifier)
        if !down && !dragged { heldMouse = nil }
    }
    func click(_ point: CGPoint, app: NSRunningApplication, button: CGMouseButton, count: Int, flags: CGEventFlags, authorizeTarget: ((AXUIElement) throws -> Void)? = nil) throws {
        defer { release() }
        try clickSequence(count: count, inspect: {
            let target = try self.verifyPoint(point, app: app)
            try authorizeTarget?(target)
        }, deliver: { index in
            try mouse(point, app: app, button: button, down: true, count: index, flags: flags)
            try waitInput(20)
            try mouse(point, app: app, button: button, down: false, count: index, flags: flags)
            if index < count { try waitInput(50) }
        })
    }
    func focusedElement(_ app: NSRunningApplication) throws -> AXUIElement {
        try verifyTarget(app)
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, Float(NativeLimits.accessibilityTimeout))
        guard let value = attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { throw ControlFailure("focus", "The app has no focused accessibility element. Click a text field first.") }
        let focused = unsafeBitCast(value, to: AXUIElement.self)
        guard try isSecure(focused) == false else { throw ControlFailure("secure", "Computer use cannot type or press keys in a password or protected field.") }
        return focused
    }
    func key(_ code: CGKeyCode, app: NSRunningApplication, flags: CGEventFlags, text: [UniChar]? = nil) throws {
        _ = try focusedElement(app)
        defer { release() }
        for down in [true, false] {
            try verifyTarget(app)
            lock.lock()
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { lock.unlock(); throw ControlFailure("input", "The keyboard event could not be created.") }
            event.flags = flags
            if let text { text.withUnsafeBufferPointer { if let base = $0.baseAddress { event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: base) } } }
            if down { heldKey = (code, app.processIdentifier) }
            event.postToPid(app.processIdentifier)
            if !down { heldKey = nil }
            lock.unlock()
        }
    }
    func type(_ text: String, app: NSRunningApplication) throws {
        let units = Array(text.utf16)
        var offset = 0
        while offset < units.count {
            var end = min(offset + 64, units.count)
            if end < units.count && (0xD800...0xDBFF).contains(units[end - 1]) { end -= 1 }
            try key(0, app: app, flags: [], text: Array(units[offset..<end]))
            offset = end; try waitInput(10)
        }
    }
    func scroll(_ point: CGPoint, dx: Double, dy: Double, app: NSRunningApplication) throws {
        try verifyPoint(point, app: app)
        guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(-dy), wheel2: Int32(-dx), wheel3: 0) else { throw ControlFailure("input", "The scroll event could not be created.") }
        event.location = point; event.postToPid(app.processIdentifier)
    }
    func drag(from: CGPoint, to: CGPoint, duration: Int, app: NSRunningApplication) throws {
        try verifyPoint(from, app: app); try verifyPoint(to, app: app)
        defer { release() }
        try mouse(from, app: app, button: .left, down: true)
        let steps = max(2, duration / 10)
        for step in 1...steps {
            try waitInput(duration / steps)
            let ratio = Double(step) / Double(steps)
            let p = CGPoint(x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio)
            try mouse(p, app: app, button: .left, down: true, dragged: true)
        }
        try mouse(to, app: app, button: .left, down: false)
    }
    func recoverLeftMouseUp() throws {
        try checkDesktopAvailable()
        try requireAccessibility()
        guard let current = CGEvent(source: nil)?.location else { throw ControlFailure("input", "The current pointer position is unavailable for input recovery.") }
        let recovery = recoveryMouseUp(at: Point(x: current.x, y: current.y))
        guard let event = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: CGPoint(x: recovery.point.x, y: recovery.point.y), mouseButton: .left) else { throw ControlFailure("input", "The interrupted drag could not release its mouse button.") }
        // No down event, cursor movement or app activation. The host sends this
        // operation only after the previous helper died with a drag in flight.
        event.post(tap: .cghidEventTap)
    }
}
func modifiers(_ args: [String: Any]) -> CGEventFlags {
    var flags: CGEventFlags = []
    for name in args["modifiers"] as? [String] ?? [] {
        switch name { case "command": flags.insert(.maskCommand); case "shift": flags.insert(.maskShift); case "option": flags.insert(.maskAlternate); case "control": flags.insert(.maskControl); default: break }
    }
    return flags
}
func keyCode(_ name: String) throws -> CGKeyCode {
    let codes: [String: CGKeyCode] = ["return":36,"enter":36,"tab":48,"space":49,"delete":51,"backspace":51,"escape":53,"esc":53,"left":123,"right":124,"down":125,"up":126,"home":115,"end":119,"pageup":116,"pagedown":121,"forwarddelete":117,"a":0,"b":11,"c":8,"d":2,"e":14,"f":3,"g":5,"h":4,"i":34,"j":38,"k":40,"l":37,"m":46,"n":45,"o":31,"p":35,"q":12,"r":15,"s":1,"t":17,"u":32,"v":9,"w":13,"x":7,"y":16,"z":6,"0":29,"1":18,"2":19,"3":20,"4":21,"5":23,"6":22,"7":26,"8":28,"9":25,"f1":122,"f2":120,"f3":99,"f4":118,"f5":96,"f6":97,"f7":98,"f8":100,"f9":101,"f10":109,"f11":103,"f12":111]
    let normalized = name.lowercased().replacingOccurrences(of: "arrow", with: "")
    guard let code = codes[normalized] else { throw ControlFailure("key", "Choose a named navigation key, function key, letter or digit. Use computer_type for text.") }
    return code
}

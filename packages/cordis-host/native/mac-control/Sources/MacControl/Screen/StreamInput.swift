import AppKit
import ApplicationServices
import MacControlCore

/// The person's input from the phone as CGEvents posted to the streamed app's
/// process, at points mapped onto the window frame last captured. Unlike the
/// agent's input it may type into protected fields: AutoFill, a password or a
/// one-time code from the phone is the point. Text is never logged.
final class StreamInput: @unchecked Sendable {
    private let lock = NSLock()
    private var held: (button: PointerButton, point: CGPoint, pid: pid_t)?

    /// Releases a held button (thread-safe; the signal watchdog calls it).
    func release() {
        lock.lock(); defer { lock.unlock() }
        if let held {
            let type: CGEventType = held.button == .left ? .leftMouseUp : .rightMouseUp
            CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: held.point, mouseButton: held.button == .left ? .left : .right)?.postToPid(held.pid)
        }
        held = nil
    }

    func deliver(_ events: [ScreenInputEvent], frame: ScreenRect, pid: pid_t, cancelled: () -> Bool) async throws {
        for event in events {
            if cancelled() { return }
            switch event {
            case .pointer(let phase, let x, let y, let button):
                let point = try cgPoint(x, y, frame)
                pointer(phase, at: point, button: button, pid: pid)
            case .click(let x, let y, let button, let count):
                let point = try cgPoint(x, y, frame)
                for index in 1...count {
                    mouse(button, down: true, at: point, clicks: index, pid: pid)
                    try await pause(15)
                    mouse(button, down: false, at: point, clicks: index, pid: pid)
                    if index < count { try await pause(40) }
                }
            case .scroll(let x, let y, let dx, let dy):
                let point = try cgPoint(x, y, frame)
                let wheel = ScreenFit.wheel(dx: dx, dy: dy)
                guard let scroll = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: wheel.vertical, wheel2: wheel.horizontal, wheel3: 0) else { throw inputFailure() }
                scroll.location = point
                scroll.postToPid(pid)
            case .text(let text):
                for chunk in textChunks(text) {
                    if cancelled() { return }
                    try key(0, flags: [], unicode: chunk, pid: pid)
                    try await pause(4)
                }
            case .key(let name, let modifiers):
                guard let pressed = screenKey(name) else { throw ControlFailure(ScreenCode.badInput, "Unsupported key.") }
                var flags: CGEventFlags = []
                for modifier in modifiers {
                    switch modifier {
                    case .command: flags.insert(.maskCommand)
                    case .option: flags.insert(.maskAlternate)
                    case .control: flags.insert(.maskControl)
                    case .shift: flags.insert(.maskShift)
                    }
                }
                try key(CGKeyCode(pressed.code), flags: flags, unicode: pressed.character.map { Array($0.utf16) }, pid: pid)
            }
            try await pause(1)
        }
    }

    private func cgPoint(_ x: Double, _ y: Double, _ frame: ScreenRect) throws -> CGPoint {
        let point = try ScreenFit.point(x: x, y: y, on: frame)
        return CGPoint(x: point.x, y: point.y)
    }
    private func pause(_ milliseconds: UInt64) async throws {
        try await Task.sleep(nanoseconds: milliseconds * 1_000_000)
    }
    private func inputFailure() -> ControlFailure { ControlFailure(ScreenCode.failed, "The input event could not be created.") }

    private func pointer(_ phase: PointerPhase, at point: CGPoint, button: PointerButton, pid: pid_t) {
        switch phase {
        case .down:
            mouse(button, down: true, at: point, clicks: 1, pid: pid)
        case .up:
            mouse(button, down: false, at: point, clicks: 1, pid: pid)
        case .move:
            lock.lock(); defer { lock.unlock() }
            let type: CGEventType
            if let held, held.pid == pid { type = held.button == .left ? .leftMouseDragged : .rightMouseDragged; self.held = (held.button, point, pid) }
            else { type = .mouseMoved }
            CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button == .left ? .left : .right)?.postToPid(pid)
        }
    }
    private func mouse(_ button: PointerButton, down: Bool, at point: CGPoint, clicks: Int, pid: pid_t) {
        lock.lock(); defer { lock.unlock() }
        let type: CGEventType = button == .left ? (down ? .leftMouseDown : .leftMouseUp) : (down ? .rightMouseDown : .rightMouseUp)
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button == .left ? .left : .right) else { return }
        event.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
        event.postToPid(pid)
        held = down ? (button, point, pid) : nil
    }
    private func key(_ code: CGKeyCode, flags: CGEventFlags, unicode: [UniChar]?, pid: pid_t) throws {
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { throw inputFailure() }
            event.flags = flags
            if let unicode { unicode.withUnsafeBufferPointer { if let base = $0.baseAddress { event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: base) } } }
            event.postToPid(pid)
        }
    }
}

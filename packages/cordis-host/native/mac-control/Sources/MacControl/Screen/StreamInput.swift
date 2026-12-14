import AppKit
import ApplicationServices
import MacControlCore

/// The person's input from the phone, at points mapped onto the window frame
/// last captured.
///
/// Pointer events are real system input: the pointer goes to the point and the
/// press, the drag and the wheel are posted where every app reads its mouse. A
/// mouse event posted to one process is dropped by the apps it was tried on,
/// so a tap did nothing while the picture went on (docs/decisions.md). Before
/// anything starts at a point the desk confirms that the streamed app is what
/// is in front there.
///
/// Keys and text still go to the streamed app's process alone. They arrive
/// that way, they cannot reach another app, and a shortcut the system or the
/// desk owns (Esc to stop, the app switcher, Spotlight) is never the phone's
/// to press. Unlike the agent's input they may type into protected fields:
/// AutoFill, a password or a one-time code from the phone is the point. Text
/// is never logged.
final class StreamInput: @unchecked Sendable {
    private let lock = NSLock()
    private var driver = PointerDriver()
    private var pointer: CGPoint?
    private var watch = DeskPointerWatch()
    /// The session's state, so a modifier or a button held at the desk's own keyboard and mouse is not read into
    /// the phone's events.
    private let source = CGEventSource(stateID: .combinedSessionState)

    init() {
        driver.seriesGap = NSEvent.doubleClickInterval
        // By default the system holds back the desk's own mouse and keyboard for a quarter of a second after each
        // posted event, so a stream of the phone's moves would leave the person at the desk with a dead mouse.
        // The phone's events never hold the hardware's back.
        source?.localEventsSuppressionInterval = 0
        source?.setLocalEventsFilterDuringSuppressionState([.permitLocalMouseEvents, .permitLocalKeyboardEvents, .permitSystemDefinedEvents], state: .eventSuppressionStateSuppressionInterval)
        source?.setLocalEventsFilterDuringSuppressionState([.permitLocalMouseEvents, .permitLocalKeyboardEvents, .permitSystemDefinedEvents], state: .eventSuppressionStateRemoteMouseDrag)
    }

    private static var pointerNow: ScreenPoint? { CGEvent(source: nil).map { ScreenPoint(x: $0.location.x, y: $0.location.y) } }
    private static var now: Double { ProcessInfo.processInfo.systemUptime }

    /// Releases a held button (thread-safe; the signal watchdog calls it).
    func release() {
        lock.lock(); defer { lock.unlock() }
        for action in driver.release() { post(action) }
    }

    /// Lets go of one button where the pointer is, for a session whose helper died holding it for the phone. No
    /// press, no move, no activation, and no other button: a drag the person has going is not the phone's to end.
    func recover(_ button: PointerButton) {
        guard let point = Self.pointerNow else { return }
        lock.lock(); defer { lock.unlock() }
        post(.release(button, at: point, clicks: 1))
    }

    /// At the end of the session: the pointer goes back to where it was before the phone first moved it, unless
    /// the person has moved it since. Thread-safe; the signal watchdog calls it.
    // Sample during the stream, so a move that ended a minute ago does not
    // start a new quiet period on the person's next tap.
    func samplePointer() {
        guard let pointer = Self.pointerNow else { return }
        locked { watch.observe(pointer: pointer, now: Self.now) }
    }

    func restorePointer() {
        lock.lock(); defer { lock.unlock() }
        guard let pointer = Self.pointerNow, let home = watch.restore(pointer: pointer, now: Self.now) else { return }
        CGWarpMouseCursorPosition(CGPoint(x: home.x, y: home.y))
    }

    /// `clear` confirms the streamed app is in front at a point before anything starts there, raising it for a
    /// press if it can, and refuses with `covered` when it is not; `front` does the same for the keyboard, and
    /// `unlocked` refuses once the screen has locked. A pointer event while the person at the desk has the mouse
    /// is refused with `inUse`. A refusal lets go of a held button first.
    func deliver(_ events: [ScreenInputEvent], frame: ScreenRect, pid: pid_t,
                 clear: @MainActor (ScreenPoint, PointerStart) async throws -> Void, front: @MainActor () async throws -> Void,
                 unlocked: () throws -> Void, cancelled: () -> Bool) async throws {
        do {
            for event in events {
                if cancelled() { return }
                switch event {
                case .pointer(_, let x, let y, _), .click(let x, let y, _, _), .scroll(let x, let y, _, _):
                    let mapped = try ScreenFit.point(x: x, y: y, on: frame)
                    let point = ScreenPoint(x: mapped.x, y: mapped.y)
                    try unlocked()
                    // The person at the desk wins the pointer: the phone waits until their mouse is still.
                    if let pointer = Self.pointerNow, locked({ watch.personHasIt(pointer: pointer, now: Self.now) }) {
                        throw ControlFailure(ScreenCode.inUse, "Someone is using the mouse at this computer.")
                    }
                    if let start = locked({ driver.start(of: event) }) { try await clear(point, start) }
                    let actions = locked { driver.actions(for: event, at: point, now: Self.now) }
                    for action in actions {
                        if case .wait(let milliseconds) = action { try await pause(UInt64(milliseconds)) } else { locked { post(action) } }
                    }
                case .text(let text):
                    try unlocked()
                    try await front()
                    for chunk in screenTypingChunks(text) {
                        if cancelled() { return }
                        let value = String(decoding: chunk, as: UTF16.self)
                        let code = value == "+" ? 24 : (screenKey(value)?.code ?? 0)
                        try key(CGKeyCode(code), flags: value == "+" ? .maskShift : [], unicode: chunk, pid: pid)
                        try await pause(4)
                    }
                case .key(let name, let modifiers):
                    guard let pressed = screenKey(name) else { throw ControlFailure(ScreenCode.badInput, "Unsupported key.") }
                    try unlocked()
                    try await front()
                    var flags: CGEventFlags = []
                    for modifier in modifiers {
                        switch modifier {
                        case .command: flags.insert(.maskCommand)
                        case .option: flags.insert(.maskAlternate)
                        case .control: flags.insert(.maskControl)
                        case .shift: flags.insert(.maskShift)
                        }
                    }
                    let character = pressed.code == 36 && flags.isEmpty ? "\r" : pressed.character
                    try key(CGKeyCode(pressed.code), flags: flags, unicode: character.map { Array($0.utf16) }, pid: pid)
                }
                try await pause(1)
            }
        } catch {
            release()
            throw error
        }
    }

    private func locked<T>(_ body: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return body() }
    private func pause(_ milliseconds: UInt64) async throws {
        try await Task.sleep(nanoseconds: milliseconds * 1_000_000)
    }
    private func inputFailure() -> ControlFailure { ControlFailure(ScreenCode.failed, "The input event could not be created.") }

    /// One step of system input, posted where the hardware's own events enter. Called with the lock held.
    private func post(_ action: PointerAction) {
        switch action {
        case .move(let point):
            // A move posted where the hardware's enter takes the pointer with it. The pointer is not warped: a
            // warp holds the desk's own mouse back for a quarter of a second each time.
            mouse(.mouseMoved, at: point, button: .left, clicks: 0)
        case .press(let button, let point, let clicks):
            mouse(button == .left ? .leftMouseDown : .rightMouseDown, at: point, button: button, clicks: clicks)
        case .release(let button, let point, let clicks):
            mouse(button == .left ? .leftMouseUp : .rightMouseUp, at: point, button: button, clicks: clicks)
        case .drag(let button, let point):
            mouse(button == .left ? .leftMouseDragged : .rightMouseDragged, at: point, button: button, clicks: 1)
        case .scroll(let point, let vertical, let horizontal):
            guard let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: vertical, wheel2: horizontal, wheel3: 0) else { return }
            event.location = CGPoint(x: point.x, y: point.y)
            event.flags = []
            event.post(tap: .cghidEventTap)
            watch.phonePut(point, now: Self.now)
        case .wait:
            break
        }
    }
    private func mouse(_ type: CGEventType, at point: ScreenPoint, button: PointerButton, clicks: Int) {
        let location = CGPoint(x: point.x, y: point.y)
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location, mouseButton: button == .left ? .left : .right) else { return }
        if clicks > 0 { event.setIntegerValueField(.mouseEventClickState, value: Int64(clicks)) }
        // Apps that track a drag or a hover by travel read these.
        if let pointer, type == .mouseMoved || type == .leftMouseDragged || type == .rightMouseDragged {
            event.setIntegerValueField(.mouseEventDeltaX, value: Int64((location.x - pointer.x).rounded()))
            event.setIntegerValueField(.mouseEventDeltaY, value: Int64((location.y - pointer.y).rounded()))
        }
        // Pointer events carry no modifiers, whatever is held at the desk's keyboard.
        event.flags = []
        event.post(tap: .cghidEventTap)
        pointer = location
        watch.phonePut(point, now: Self.now)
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

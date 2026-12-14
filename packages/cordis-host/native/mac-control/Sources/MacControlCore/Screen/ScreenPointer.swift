import Foundation

/// The phone's pointer as the desk's own: what to post for each pointer event,
/// who is under the pointer, and what a text field in focus looks like to the
/// phone. Nothing here posts an event; the real desk does, at the system's
/// input, and the tests read the plan (docs/phone-screen.md, step 6).

/// A point in global desk points, top-left origin.
public struct ScreenPoint: Equatable {
    public let x: Double; public let y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
    public func distance(to other: ScreenPoint) -> Double { ((x - other.x) * (x - other.x) + (y - other.y) * (y - other.y)).squareRoot() }
}

/// What a pointer event starts at its point (see `PointerDriver.start`).
public enum PointerStart: Equatable { case press, scroll, hover }

/// One step of system input, in the order it is posted.
public enum PointerAction: Equatable {
    /// The pointer goes there with no button down.
    case move(ScreenPoint)
    case press(PointerButton, at: ScreenPoint, clicks: Int)
    case release(PointerButton, at: ScreenPoint, clicks: Int)
    /// The pointer goes there with the button held.
    case drag(PointerButton, to: ScreenPoint)
    /// Wheel travel in points at the pointer: positive moves the content down and right.
    case scroll(at: ScreenPoint, vertical: Int32, horizontal: Int32)
    case wait(milliseconds: Int)
}

/// Turns pointer, click and scroll events into system input, and remembers
/// what is held so that it is always let go.
public struct PointerDriver {
    /// A click this near the last one, and within `seriesGap` of it, continues its count, as the system counts a
    /// mouse's clicks. The real desk sets the gap to the system's double-click time.
    public var seriesGap = 0.5
    public static let seriesSlop = 24.0
    /// Scroll travel kept between events restarts after this long.
    public static let scrollGap = 0.5

    public private(set) var held: (button: PointerButton, point: ScreenPoint)?
    /// The last click: what the phone called it (`count`) and the click number its last press carried (`state`).
    private var lastClick: (button: PointerButton, point: ScreenPoint, count: Int, state: Int, time: Double)?
    private var scrollRest: (vertical: Double, horizontal: Double, time: Double) = (0, 0, 0)

    public init() {}

    /// What the event starts at its point, so the point must be the streamed app's: a press (a click, a button
    /// going down), a scroll, or a hover (a move with no button held). A move with the button already held (a drag
    /// belongs to the app that took the press), a release, a key and text start nothing there.
    public func start(of event: ScreenInputEvent) -> PointerStart? {
        switch event {
        case .pointer(let phase, _, _, _): return phase == .down ? .press : phase == .move && held == nil ? .hover : nil
        case .click: return .press
        case .scroll: return .scroll
        case .text, .key: return nil
        }
    }

    /// The system input for one pointer, click or scroll event at `point`, at time `now` (seconds).
    public mutating func actions(for event: ScreenInputEvent, at point: ScreenPoint, now: Double) -> [PointerAction] {
        switch event {
        case .pointer(let phase, _, _, let button):
            switch phase {
            case .down:
                var actions = release()
                held = (button, point)
                lastClick = nil
                actions += [.move(point), .press(button, at: point, clicks: 1)]
                return actions
            case .move:
                if let held {
                    self.held = (held.button, point)
                    return [.drag(held.button, to: point)]
                }
                return [.move(point)]
            case .up:
                guard let held else { return [] }
                self.held = nil
                return [.release(held.button, at: point, clicks: 1)]
            }
        case .click(_, _, let button, let count):
            var actions = release()
            // A double tap arrives as a click of one, then a click of two at the same place (or, tapped a little
            // slower than the phone counts, as two clicks of one). Either way the second adds one press to the
            // first and carries the next click number: a double click, never a triple one.
            var presses = count, state = 0
            if let last = lastClick, last.button == button, now >= last.time, now - last.time <= seriesGap, last.point.distance(to: point) <= Self.seriesSlop {
                state = last.state
                if count > last.count { presses = count - last.count }
            }
            actions.append(.move(point))
            for index in 1...presses {
                state += 1
                actions += [.press(button, at: point, clicks: state), .wait(milliseconds: 15), .release(button, at: point, clicks: state)]
                if index < presses { actions.append(.wait(milliseconds: 40)) }
            }
            lastClick = (button, point, count, state, now)
            return actions
        case .scroll(_, _, let dx, let dy):
            if now - scrollRest.time > Self.scrollGap || now < scrollRest.time { scrollRest = (0, 0, now) }
            // Whole points go now and the rest waits for the next event, so slow travel is never rounded away.
            let vertical = scrollRest.vertical + bounded(dy), horizontal = scrollRest.horizontal + bounded(dx)
            let wheel = ScreenFit.wheel(dx: horizontal.rounded(.towardZero), dy: vertical.rounded(.towardZero))
            scrollRest = (vertical - Double(wheel.vertical), horizontal - Double(wheel.horizontal), now)
            guard wheel.vertical != 0 || wheel.horizontal != 0 else { return held == nil ? [.move(point)] : [] }
            return (held == nil ? [.move(point)] : []) + [.scroll(at: point, vertical: wheel.vertical, horizontal: wheel.horizontal)]
        case .text, .key:
            return []
        }
    }

    /// Lets go of a held button where it is: on stop, on a refusal, on session loss, on exit.
    public mutating func release() -> [PointerAction] {
        guard let held else { return [] }
        self.held = nil
        return [.release(held.button, at: held.point, clicks: 1)]
    }

    private func bounded(_ value: Double) -> Double {
        value.isFinite ? max(-ScreenLimits.scrollTravel, min(ScreenLimits.scrollTravel, value)) : 0
    }
}

/// A window on screen as the cover check reads it. The list is front to back.
public struct ScreenLayerWindow: Equatable {
    public let id: UInt32; public let pid: Int32; public let layer: Int; public let alpha: Double; public let frame: ScreenRect
    public init(id: UInt32, pid: Int32, layer: Int, alpha: Double, frame: ScreenRect) { self.id = id; self.pid = pid; self.layer = layer; self.alpha = alpha; self.frame = frame }
}

public enum ScreenCoverVerdict: Equatable {
    /// The streamed app's own window (a menu, a pop-up, a sheet, the window) is the front one at the point.
    case clear
    /// Another app's ordinary window is in front there: raising the streamed window may clear it.
    case coveredByApp
    /// Something that is not an ordinary window is in front there (a system alert, the Dock, a notification, any
    /// app's floating window), or nothing of the streamed app is there at all. It is never clicked.
    case coveredBySystem
}

/// What to do about a point before anything starts there.
public enum ScreenCoverStep: Equatable { case post, raise, refuse }

public enum ScreenCover {
    /// Who a click at `point` would reach: the first window on screen that holds it. `lookThrough` names, by
    /// window number, the only windows that are looked through: the desk's "… is using your computer" indicator,
    /// which takes no clicks and which the host names exactly. Nothing else is, whoever owns it and whatever its
    /// layer: the desk app's own menu, popover or floating window is in the way like any other app's.
    public static func verdict(at point: ScreenPoint, pid: Int32, lookThrough: Set<UInt32>, windows: [ScreenLayerWindow]) -> ScreenCoverVerdict {
        for window in windows {
            guard window.alpha > 0, window.frame.holds(point.x, point.y) else { continue }
            if window.pid == pid { return .clear }
            if lookThrough.contains(window.id) { continue }
            return window.layer == 0 ? .coveredByApp : .coveredBySystem
        }
        return .coveredBySystem
    }

    /// From what is in front at the point, to what the desk does. Nothing overrides a refusal: what the window
    /// list says is covered is not clicked, whatever anything else (Accessibility's hit test, say) would answer.
    /// A press raises the streamed app once when another app's ordinary window is over the point, or when the app
    /// is not the front one (so the click presses the control, not only brings the app forward). A hover or a
    /// scroll never raises anything: it goes ahead where the app is in front at the point, and is refused where
    /// it is not, so moving the pointer never takes the focus from what the person at the desk is doing.
    public static func step(_ verdict: ScreenCoverVerdict, front: Bool, start: PointerStart, raised: Bool) -> ScreenCoverStep {
        switch verdict {
        case .coveredBySystem: return .refuse
        case .coveredByApp: return start == .press && !raised ? .raise : .refuse
        case .clear: return start == .press && !front && !raised ? .raise : .post
        }
    }
}

/// The person at the desk wins the pointer. The phone's pointer is the desk's real one, so a move of the real
/// mouse shows as the pointer not being where the phone last put it: the phone's pointer input then waits until
/// the mouse has been still for `pause` seconds. Esc at the desk still ends the session at once.
public struct DeskPointerWatch {
    /// The pointer this far from anywhere the phone lately put it was moved by the person.
    public static let slop = 3.0
    public static let pause = 1.5
    /// The system takes a moment to move the pointer to where an event put it, so the pointer may still be at
    /// any place the phone put it this recently.
    public static let settle = 0.3
    private var puts: [(point: ScreenPoint, time: Double)] = []
    private var pendingOrigin: (point: ScreenPoint, time: Double)?
    private var seen: ScreenPoint?
    private var quietFrom = -Double.infinity
    /// Where the pointer was before the phone first moved it: it goes back there at the end.
    public private(set) var home: ScreenPoint?

    public init() {}

    private func isPhones(_ pointer: ScreenPoint, now: Double) -> Bool {
        guard let last = puts.last else { return false }
        if pointer.distance(to: last.point) <= Self.slop { return true }
        return puts.contains { now - $0.time <= Self.settle && pointer.distance(to: $0.point) <= Self.slop }
    }

    public mutating func observe(pointer: ScreenPoint, now: Double) {
        guard !puts.isEmpty || seen != nil else { return }
        _ = personHasIt(pointer: pointer, now: now)
    }

    /// Before a pointer event is posted, with where the pointer is now: true while the person has the mouse.
    public mutating func personHasIt(pointer: ScreenPoint, now: Double) -> Bool {
        if home == nil { home = pointer }
        if !puts.isEmpty {
            if isPhones(pointer, now: now) {
                pendingOrigin = (pointer, now)
                return false
            }
            // A burst of wheel events can arrive before the system has applied the first move.
            // Accept only the unchanged starting position for two frames, without extending the deadline.
            if let origin = pendingOrigin, now >= origin.time, now - origin.time < 0.034,
               origin.point == pointer { return false }
            pendingOrigin = nil
            puts = []
            seen = pointer
            quietFrom = now
            return true
        }
        guard let seen else { pendingOrigin = (pointer, now); return false }
        if pointer.distance(to: seen) > Self.slop { self.seen = pointer; quietFrom = now }
        if now - quietFrom < Self.pause, now >= quietFrom { return true }
        // Still again: the phone takes the pointer from where the person left it, and that is where it goes back to.
        self.seen = nil
        pendingOrigin = (pointer, now)
        home = pointer
        return false
    }

    /// The phone's event put the pointer at `point`.
    public mutating func phonePut(_ point: ScreenPoint, now: Double) {
        puts.removeAll { now - $0.time > Self.settle || now < $0.time }
        puts.append((point, now))
    }

    /// At the end: where to put the pointer back, or nil when the person has moved it since (it is theirs) or the
    /// phone never moved it.
    public func restore(pointer: ScreenPoint, now: Double) -> ScreenPoint? {
        guard let home, isPhones(pointer, now: now) else { return nil }
        return home
    }
}

/// What has the keyboard in the streamed app, for the phone: whether it takes text, whether it hides it, and
/// where it is on the picture (0–1 across the captured area).
public struct ScreenFocus: Equatable {
    public let text: Bool
    public let secure: Bool
    public let rect: ScreenRect?
    public init(text: Bool, secure: Bool, rect: ScreenRect?) { self.text = text; self.secure = secure; self.rect = rect }

    public static let none = ScreenFocus(text: false, secure: false, rect: nil)
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField"]
    static let textSubroles: Set<String> = ["AXSearchField", "AXSecureTextField"]

    /// From the focused element's Accessibility role, subrole and frame (global points). A frame outside the
    /// captured area is left out; one partly outside is cut to it.
    public static func of(role: String?, subrole: String?, frame: ScreenRect?, area: ScreenRect) -> ScreenFocus {
        let text = role.map(textRoles.contains) == true || subrole.map(textSubroles.contains) == true
        guard text else { return .none }
        let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField"
        guard let visible = frame.flatMap({ $0.intersection(area) }), area.width > 0, area.height > 0 else { return ScreenFocus(text: true, secure: secure, rect: nil) }
        func unit(_ value: Double) -> Double { (min(1, max(0, value)) * 10_000).rounded() / 10_000 }
        let rect = ScreenRect(x: unit((visible.minX - area.minX) / area.width), y: unit((visible.minY - area.minY) / area.height),
                              width: unit(visible.width / area.width), height: unit(visible.height / area.height))
        return ScreenFocus(text: true, secure: secure, rect: rect)
    }

    public var json: [String: Any] {
        var json: [String: Any] = ["text": text]
        if text { json["secure"] = secure }
        if let rect { json["rect"] = rect.json }
        return json
    }
}

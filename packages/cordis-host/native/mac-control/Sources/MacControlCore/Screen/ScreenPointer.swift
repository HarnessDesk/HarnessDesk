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
public enum ScreenCoverStep: Equatable {
    /// Post the event.
    case post
    /// Post it only after the refusal of a raise is read again, and not if it refuses now. A press on an app that is not
    /// the front one brings it forward by itself, with all its windows, over whatever is in front by then; once a burst
    /// has raised (it raises once) a prompt or a password manager can have come up since, and the press would cover it.
    case checkThenPost
    /// Raise the streamed app, then look at the point again.
    case raise
    /// Post nothing: the point is covered.
    case refuse
}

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
    /// A press or a scroll raises the streamed app once when another app's ordinary window is over the point (the
    /// phone pointed at the app it shows, and a refusal there read as the phone not working: iOS hands-on 12-17); a
    /// press also raises it when the app is not the front one, so the click presses the control, not only brings
    /// the app forward. A hover never raises anything: it goes ahead where the app is in front at the point, and is
    /// refused where it is not, so moving the pointer never takes the focus from what the person at the desk is
    /// doing. Who may be raised over is `ScreenRaise.mayRaise`'s to say. The raise is once a burst, and a press that
    /// finds the app still not the front one after it is not raised for again: it brings the app forward itself, so it
    /// is posted only after the refusal of a raise is read again (`checkThenPost`).
    public static func step(_ verdict: ScreenCoverVerdict, front: Bool, start: PointerStart, raised: Bool) -> ScreenCoverStep {
        switch verdict {
        case .coveredBySystem: return .refuse
        case .coveredByApp: return start != .hover && !raised ? .raise : .refuse
        case .clear:
            guard start == .press, !front else { return .post }
            return raised ? .checkThenPost : .raise
        }
    }
}

/// What the host log gets for each refusal of a raise that was for an owner with no bundle id
/// (`ScreenRaise.unnamedRefusalLine`), so that a refusal that was not for a password manager can be seen. The steps
/// of one raise read the refusal one after the other, and each read of a refusal is the same line: a line is not
/// written again for the same owner and window within `repeatAfter` seconds of its being written.
public struct UnnamedRefusalLog {
    public static let repeatAfter = 2.0
    private var last: (line: String, at: Double)?
    public init() {}
    /// The line to write for this refusal, or nil when the same one has just been written. A clock that went back
    /// writes it.
    public mutating func line(owner: Int32, covering: [ScreenLayerWindow], now: Double) -> String? {
        let line = ScreenRaise.unnamedRefusalLine(owner: owner, covering: covering)
        if let last, last.line == line, now >= last.at, now - last.at < Self.repeatAfter { return nil }
        last = (line, now)
        return line
    }
}

/// What a raise came to (`ScreenRaise.bringForward`).
public enum ScreenRaiseOutcome: Equatable {
    /// The window is in front, by the first ask or because it already was.
    case reached
    /// The first ask was ignored and opening the app again through Launch Services brought the window in front.
    case reachedByReopening
    /// Everything asked was ignored, or the app could not be opened again: the window is not in front.
    case ignored
    /// Something that must not be covered, or taken the front from, was found before a step that asks for the front,
    /// and that step was not taken.
    case refused
}

/// Bringing the streamed window in front of another app's: who it may go over, and whether it got there.
public enum ScreenRaise {
    /// Never raised over, whatever is asked: the surfaces that ask for a password or approve a security change.
    public static let securitySurfaces: Set<String> = [
        "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.CoreAuthUI", "com.apple.LocalAuthentication.UIAgent",
        "com.apple.UserNotificationCenter", "com.apple.coreservices.uiagent",
    ]
    /// Whether a raise may go over the app in front at a point. Never over the desk app's own window (the person may
    /// be using it), a password manager or a security control (`neverAllowed`, the same list that keeps them off the
    /// phone), a system security surface, or an owner it cannot name.
    public static func mayRaise(over bundleId: String?, ownedByDesk: Bool, neverAllowed: (String) -> Bool) -> Bool {
        guard !ownedByDesk, let bundleId, !bundleId.isEmpty else { return false }
        return !securitySurfaces.contains(bundleId) && !neverAllowed(bundleId)
    }
    /// The process a raise of `pid`'s window must not go over, or nil when it may go ahead: the owner of a window over
    /// it that the raise would cover (`over`, the frontmost first, from `overlapping`; `mayCover`, which is
    /// `mayRaise`), else the front app, which the raise takes the front from even where the two do not overlap
    /// (`mayTakeFront`: a key typed while a password prompt is in front must not pull the streamed app over it, while
    /// the desk app left in front covers nothing). `pid` is nil for an app that is not running yet, whose windows do
    /// not exist to be over anything.
    public static func refusedBy(pid: Int32?, over: [Int32], front: Int32?, mayCover: (Int32) -> Bool, mayTakeFront: (Int32) -> Bool) -> Int32? {
        for other in over where other != pid && !mayCover(other) { return other }
        if let front, front != pid, !mayTakeFront(front) { return front }
        return nil
    }
    /// The windows over the target's, the frontmost first, in an on-screen list read front to back; empty when the
    /// target is not on the list. Every window counts, of every layer (a password manager's quick-access panel and a
    /// security prompt float above the ordinary windows, and an app's window can sit between the target and a
    /// password manager's), as long as it can be seen (`alpha` above zero), is another app's, and shares some of the
    /// target's area; a window that only shares an edge does not. A window the desk app floats (`desk`: the indicator
    /// strip, a menu) is not counted: a raise of an ordinary window cannot go over it whatever is asked, so it is no
    /// reason to refuse every raise. The desk app's ordinary windows are counted.
    public static func coveringWindows(window: UInt32, pid: Int32, windows: [ScreenLayerWindow], desk: Set<Int32> = []) -> [ScreenLayerWindow] {
        guard let own = windows.first(where: { $0.id == window }) else { return [] }
        var covering: [ScreenLayerWindow] = []
        for other in windows {
            if other.id == window { break }
            guard other.alpha > 0, other.pid != pid, other.frame.intersectionArea(own.frame) > 0 else { continue }
            if other.layer != 0, desk.contains(other.pid) { continue }
            covering.append(other)
        }
        return covering
    }
    /// The processes that own `windows`, in the order of the first window of each, and each once.
    public static func owners(of windows: [ScreenLayerWindow]) -> [Int32] {
        var owners: [Int32] = []
        for window in windows where !owners.contains(window.pid) { owners.append(window.pid) }
        return owners
    }
    /// The processes that own a window over the target's, the frontmost first and each once (`coveringWindows`).
    public static func overlapping(window: UInt32, pid: Int32, windows: [ScreenLayerWindow], desk: Set<Int32> = []) -> [Int32] {
        owners(of: coveringWindows(window: window, pid: pid, windows: windows, desk: desk))
    }
    /// The line the host log gets when a raise is refused for `owner`, a process the raise cannot name (it has no
    /// bundle id, so `mayRaise` refuses to go over it): its pid, and the layer and size of the frontmost of its windows
    /// over the target (`covering`, from `coveringWindows`), or that it is the front app when it has none there. It is
    /// there to tell a refusal that was for a helper process's window (the menu bar's, say) from
    /// one for a password manager, and so holds numbers and fixed words only: no app name, no title.
    public static func unnamedRefusalLine(owner: Int32, covering: [ScreenLayerWindow]) -> String {
        let head = "raise: refused for pid \(owner), which has no bundle id: "
        guard let window = covering.first(where: { $0.pid == owner }) else { return head + "it is the front app" }
        return head + "its window over the app is on layer \(window.layer), \(points(window.frame.width))×\(points(window.frame.height))"
    }
    /// A size in whole points; one that is not a plausible number is a question mark, never a trap.
    private static func points(_ value: Double) -> String {
        guard value.isFinite, abs(value) < 1_000_000 else { return "?" }
        return String(Int(value.rounded()))
    }
    /// The process an open of an app must not go ahead for, or nil when it may. An open does not bring the app in
    /// front (`activates` is off), so what it is refused for is what the raise after it would be: the front app, which
    /// that raise takes the front from, and, for an app that is already running (`app`, with the ids of its windows),
    /// the owners of the windows over any of its own. An app that is not running yet has no window to read, and its
    /// raise is read afresh once it has one.
    public static func refusedBeforeOpening(app: Int32?, windows own: [UInt32], over windows: [ScreenLayerWindow], desk: Set<Int32>, front: Int32?,
                                            mayCover: (Int32) -> Bool, mayTakeFront: (Int32) -> Bool) -> Int32? {
        var over: [Int32] = []
        if let app {
            for window in own {
                for owner in overlapping(window: window, pid: app, windows: windows, desk: desk) where !over.contains(owner) { over.append(owner) }
            }
        }
        return refusedBy(pid: app, over: over, front: front, mayCover: mayCover, mayTakeFront: mayTakeFront)
    }
    /// Whether `window` is in front of every other app's ordinary window over its own frame, in an on-screen list
    /// read front to back. Its own app's windows above it do not count (a sheet, a palette); a window not in the
    /// list is not in front.
    public static func inFront(window: UInt32, pid: Int32, windows: [ScreenLayerWindow]) -> Bool {
        guard let own = windows.first(where: { $0.id == window }) else { return false }
        for other in windows {
            if other.id == window { return true }
            guard other.layer == 0, other.alpha > 0, other.pid != pid else { continue }
            if other.frame.intersectionArea(own.frame) > 0 { return false }
        }
        return false
    }
    /// The process whose ordinary window is over the target, the frontmost first; nil when none is (or the window is
    /// not on screen). What a refused raise names.
    public static func over(window: UInt32, pid: Int32, windows: [ScreenLayerWindow]) -> Int32? {
        guard let own = windows.first(where: { $0.id == window }) else { return nil }
        for other in windows {
            if other.id == window { return nil }
            if other.layer == 0, other.alpha > 0, other.pid != pid, other.frame.intersectionArea(own.frame) > 0 { return other.pid }
        }
        return nil
    }
    /// Brings a window in front by the steps that ask for it, and reads `refused` (fresh, every time) before each one,
    /// so that a prompt which came up while an earlier step settled stops the raise instead of being covered by the
    /// next one. `ask` is the plain request (macOS may ignore it, since 14 under cooperative activation), `settle`
    /// waits for `there` to hold for up to the number of ticks it is given, and `reopen` opens the app again with
    /// activation, which macOS honours from any process (false when there is no app to open). A step that is not taken
    /// is not asked for later either.
    @MainActor public static func bringForward(there: () -> Bool, refused: () -> Bool, ask: () -> Void,
                                                settle: (_ tries: Int) async -> Void, reopen: () async -> Bool) async -> ScreenRaiseOutcome {
        if there() { return .reached }
        if refused() { return .refused }
        ask()
        await settle(15)
        if there() { return .reached }
        if refused() { return .refused }
        guard await reopen() else { return .ignored }
        if refused() { return .refused }
        ask()
        await settle(30)
        return there() ? .reachedByReopening : .ignored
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

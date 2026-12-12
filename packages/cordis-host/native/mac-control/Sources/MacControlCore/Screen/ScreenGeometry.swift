import Foundation

/// Desk-point geometry for the stream: the fit, the video size, input mapping
/// and the restore rule. Everything here is global desk points with a top-left
/// origin, the space Accessibility and CoreGraphics window bounds use.
public enum ScreenFit {
    /// Read-back frames within this many points count as the same frame.
    public static let tolerance = 1.0
    /// The longer video side, and the video area, the encoder is asked for at most.
    public static let maxPixelSide = 4096
    public static let maxPixelArea = 4096 * 2160

    /// AppKit's visible frame (bottom-left origin, y up) in global top-left points.
    public static func globalRect(cocoa rect: ScreenRect, primaryHeight: Double) -> ScreenRect {
        ScreenRect(x: rect.x, y: primaryHeight - rect.y - rect.height, width: rect.width, height: rect.height)
    }
    /// The display a window is on: the most overlap, else the first (main) display.
    public static func displayIndex(for window: ScreenRect, displays: [ScreenRect]) -> Int? {
        guard !displays.isEmpty else { return nil }
        let best = displays.indices.max { window.intersectionArea(displays[$0]) < window.intersectionArea(displays[$1]) }!
        return window.intersectionArea(displays[best]) > 0 ? best : 0
    }
    /// Moves a frame the least distance that puts it inside `visible`; a frame
    /// larger than `visible` keeps its top-left at the visible corner.
    public static func nudge(_ frame: ScreenRect, inside visible: ScreenRect) -> ScreenRect {
        let x = frame.width >= visible.width ? visible.minX : min(max(frame.minX, visible.minX), visible.maxX - frame.width)
        let y = frame.height >= visible.height ? visible.minY : min(max(frame.minY, visible.minY), visible.maxY - frame.height)
        return ScreenRect(x: x, y: y, width: frame.width, height: frame.height)
    }
    /// The frame a fit asks for: `round(pane ÷ textScale)` clamped to the visible
    /// frame, the top-left corner kept, nudged onto the display.
    public static func target(window: ScreenRect, viewport: ScreenViewport, visible: ScreenRect) -> ScreenRect {
        let width = min((viewport.width / viewport.textScale).rounded(), visible.width.rounded(.down))
        let height = min((viewport.height / viewport.textScale).rounded(), visible.height.rounded(.down))
        return nudge(ScreenRect(x: window.x, y: window.y, width: max(1, width), height: max(1, height)), inside: visible)
    }
    /// An app may snap to a grid or enforce a minimum; within a few points (or
    /// 4 %) of the target the fit still counts.
    public static func accepted(target: ScreenSize, actual: ScreenSize) -> Bool {
        func near(_ a: Double, _ b: Double) -> Bool { abs(a - b) <= max(16, b * 0.04) }
        return near(actual.width, target.width) && near(actual.height, target.height)
    }
    public static func same(_ a: ScreenRect, _ b: ScreenRect, tolerance: Double = ScreenFit.tolerance) -> Bool {
        abs(a.x - b.x) <= tolerance && abs(a.y - b.y) <= tolerance && abs(a.width - b.width) <= tolerance && abs(a.height - b.height) <= tolerance
    }
    /// The window's pixels, never larger than the phone pane's pixels, nor the
    /// encoder's bounds, aspect kept, both sides even (4:2:0).
    public static func pixels(window: ScreenSize, backingScale: Double, viewport: ScreenViewport) -> PixelSize {
        let scale = backingScale.isFinite && backingScale > 0 ? backingScale : 1
        let width = max(1, window.width * scale), height = max(1, window.height * scale)
        var factor = min(1, viewport.width * viewport.pixelScale / width, viewport.height * viewport.pixelScale / height)
        factor = min(factor, Double(maxPixelSide) / width, Double(maxPixelSide) / height)
        let area = width * factor * height * factor
        if area > Double(maxPixelArea) { factor *= (Double(maxPixelArea) / area).squareRoot() }
        func even(_ value: Double) -> Int { max(2, Int(value.rounded(.down)) & ~1) }
        return PixelSize(width: even(width * factor), height: even(height * factor))
    }
    /// A picture-normalised point (0–1) on the captured frame, in desk points.
    /// The far edges map just inside the frame, never onto a neighbour.
    public static func point(x: Double, y: Double, on frame: ScreenRect) throws -> (x: Double, y: Double) {
        guard x.isFinite, y.isFinite, (0...1).contains(x), (0...1).contains(y), frame.width >= 1, frame.height >= 1 else {
            throw ControlFailure(ScreenCode.badInput, "Input points must be inside the picture.")
        }
        return (frame.minX + min(x * frame.width, frame.width - 0.5), frame.minY + min(y * frame.height, frame.height - 0.5))
    }
    /// Finger travel to wheel deltas: the content moves with the finger.
    public static func wheel(dx: Double, dy: Double) -> (vertical: Int32, horizontal: Int32) {
        func clamp(_ value: Double) -> Int32 { Int32(max(-ScreenLimits.scrollTravel, min(ScreenLimits.scrollTravel, value.isFinite ? value : 0)).rounded()) }
        return (clamp(dy), clamp(dx))
    }
}

/// What happened to a fitted window at the desk since the helper last set it.
public enum FrameChange: Equatable { case unchanged, moved, resized }
public enum ScreenRestore {
    /// Per axis: neither edge moved is unchanged; both edges moved the same way
    /// is a move; otherwise a resize. A move on either axis is a move.
    public static func classify(after: ScreenRect, current: ScreenRect, tolerance: Double = ScreenFit.tolerance) -> FrameChange {
        func axis(_ lowA: Double, _ highA: Double, _ lowB: Double, _ highB: Double) -> FrameChange {
            let low = lowB - lowA, high = highB - highA
            if abs(low) <= tolerance && abs(high) <= tolerance { return .unchanged }
            if abs(low) > tolerance && abs(high) > tolerance && (low > 0) == (high > 0) { return .moved }
            return .resized
        }
        let horizontal = axis(after.minX, after.maxX, current.minX, current.maxX)
        let vertical = axis(after.minY, after.maxY, current.minY, current.maxY)
        if horizontal == .moved || vertical == .moved { return .moved }
        if horizontal == .resized || vertical == .resized { return .resized }
        return .unchanged
    }
    /// The spec's rule: back to `before` only if the frame is still `after`; a
    /// window the person moved or resized at the desk stays where they put it.
    public static func shouldRestore(after: ScreenRect, current: ScreenRect) -> Bool {
        classify(after: after, current: current) == .unchanged
    }
    /// The rule for a record: back to `before` while the window sits at any frame
    /// the session fitted it to (a refit the window never took leaves it at an
    /// earlier one).
    public static func shouldRestore(_ fit: FitRecord, current: ScreenRect) -> Bool {
        fit.afters.contains { shouldRestore(after: $0, current: current) }
    }
    public enum Step: Equatable { case restore(FitRecord), leave(FitRecord), missing(FitRecord) }
    /// What a stop does to every window fitted in the session, the most recently
    /// fitted first. `current` reads a window's frame now, nil once it is closed.
    public static func plan(_ fits: [FitRecord], current: (FitRecord) -> ScreenRect?) -> [Step] {
        fits.reversed().map { fit in
            guard let frame = current(fit) else { return .missing(fit) }
            return shouldRestore(fit, current: frame) ? .restore(fit) : .leave(fit)
        }
    }
    /// `restored` for a stop, once every step ran: at least one window went
    /// back and none was left in place.
    public static func restored(_ outcomes: [(step: Step, succeeded: Bool)]) -> Bool {
        var any = false
        for outcome in outcomes {
            switch outcome.step {
            case .restore: if outcome.succeeded { any = true } else { return false }
            case .leave: return false
            case .missing: continue
            }
        }
        return any
    }
}

/// The windows a stream has shown, most recent last. A followed window goes on
/// top; when the one shown closes, the stream returns to the most recent
/// still-open one, or to the app's front window, and ends only when the app has
/// no window left.
public struct WindowStack: Equatable {
    public enum Outcome: Equatable { case same, returnTo(UInt32), follow(UInt32), gone }
    public private(set) var shown: [UInt32] = []
    public init() {}
    public var current: UInt32? { shown.last }
    /// Puts a window on top; true when the window shown changes.
    @discardableResult public mutating func show(_ id: UInt32) -> Bool {
        let changed = current != id
        shown.removeAll { $0 == id }; shown.append(id)
        return changed
    }
    /// `open` holds which of the shown windows still exist; `appWindows` the
    /// app's eligible windows, front to back.
    public mutating func reconcile(open: Set<UInt32>, appWindows: [UInt32]) -> Outcome {
        let before = current
        shown.removeAll { !open.contains($0) }
        if let top = current { return top == before ? .same : .returnTo(top) }
        if let next = appWindows.first { shown.append(next); return .follow(next) }
        return .gone
    }
}

/// The `apps` catalogue: running regular apps first, then installed ones, each
/// bundle once, never-allowed apps left out, at most 500.
public struct CatalogApp: Equatable {
    public let bundleId: String; public let name: String; public let running: Bool
    public init(bundleId: String, name: String, running: Bool) { self.bundleId = bundleId; self.name = name; self.running = running }
    public var json: [String: Any] { ["bundleId": bundleId, "name": name, "running": running] }
}
public func screenAppCatalog(running: [CatalogApp], installed: [CatalogApp], neverAllowed: (String) -> Bool, limit: Int = 500) -> [CatalogApp] {
    var seen = Set<String>(), result: [CatalogApp] = []
    func byName(_ a: CatalogApp, _ b: CatalogApp) -> Bool { a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending }
    for app in running.sorted(by: byName) + installed.sorted(by: byName) {
        let key = app.bundleId.lowercased()
        guard result.count < limit, validBundleId(app.bundleId), !neverAllowed(app.bundleId), seen.insert(key).inserted else { continue }
        result.append(CatalogApp(bundleId: app.bundleId, name: String(app.name.prefix(256)), running: app.running))
    }
    return result
}
/// AppKit's own names for an app's Open and Save panels, as Accessibility reports a window's identifier.
public func screenFilePanel(identifier: String?) -> Bool { identifier == "open-panel" || identifier == "save-panel" }
/// When an app's Open or Save panel may be the window a phone is shown. The desk never puts one in front of a phone
/// on its own account: opening an app steps past it (`opened`), and it is not in the list a phone picks from
/// (`picked`). One the person opens during a session, from the phone's own keys, is theirs to see and choose a file
/// in: the stream follows it as it follows any other window of the app (`followed`).
public enum ScreenPanelMoment { case opened, picked, followed }
public func screenShowsFilePanel(_ moment: ScreenPanelMoment) -> Bool { moment == .followed }
/// Where a Mac app's File menu sits in its menu bar: after the Apple menu and the app's own.
public let screenFileMenuIndex = 2
/// One item of a menu, as far as choosing the New command needs it.
public struct ScreenMenuItem: Equatable {
    public let key: String?; public let modifiers: Int?; public let enabled: Bool
    public init(key: String?, modifiers: Int?, enabled: Bool) { self.key = key; self.modifiers = modifiers; self.enabled = enabled }
}
/// The File menu's New command: the item whose key equivalent is ⌘N with no other modifier (Accessibility reports
/// that as modifiers 0), whatever language its name is in. Nil when the menu has none or it is disabled. A name is
/// never read: "one word" told New from New Window only in languages written with spaces.
public func screenNewCommand(in items: [ScreenMenuItem]) -> Int? {
    guard let index = items.firstIndex(where: { $0.key?.uppercased() == "N" && $0.modifiers == 0 }), items[index].enabled else { return nil }
    return index
}
extension AppPolicy {
    /// The policy's blocked entries. The agent tiers (view-only, click-only) do
    /// not apply to the person on the phone.
    public func neverAllowed(_ bundleId: String) -> Bool { tier(bundleId) == "deny" }
}

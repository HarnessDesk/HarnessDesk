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
    /// Why a fit that was tried did not take, or nil when it did: `minimumSize` when the window stayed larger than
    /// asked on a side (the app will not go smaller, so asking again cannot help), `refused` otherwise.
    public static func shortfall(target: ScreenSize, actual: ScreenSize) -> ScreenFitReason? {
        if accepted(target: target, actual: actual) { return nil }
        func over(_ a: Double, _ b: Double) -> Bool { a - b > max(16, b * 0.04) }
        return over(actual.width, target.width) || over(actual.height, target.height) ? .minimumSize : .refused
    }
    /// The phone-shaped frame for a window that stopped larger than its target on a side (its minimum size): the
    /// target's aspect kept at the side the window would not go below, so the picture fills the phone and is only
    /// scaled down, rather than a short strip. Clamped to `visible` (the window's own minimum still wins over that),
    /// the top-left kept, nudged onto the display. Nil when the window is no larger than its target on either side.
    public static func grown(target: ScreenRect, actual: ScreenSize, visible: ScreenRect) -> ScreenRect? {
        func over(_ a: Double, _ b: Double) -> Bool { a - b > max(16, b * 0.04) }
        guard over(actual.width, target.width) || over(actual.height, target.height), target.width > 0, target.height > 0 else { return nil }
        let aspect = target.width / target.height
        var width = max(target.width, actual.width), height = max(target.height, actual.height)
        if width / height > aspect { height = width / aspect } else { width = height * aspect }
        width = max(actual.width, min(width.rounded(), visible.width.rounded(.down)))
        height = max(actual.height, min(height.rounded(), visible.height.rounded(.down)))
        return nudge(ScreenRect(x: target.x, y: target.y, width: width, height: height), inside: visible)
    }
    /// Whether a window that cannot be resized already has the phone's shape: its aspect within 8 % of the target's,
    /// so the picture fills the phone and there is nothing a fit could do better.
    public static func shaped(_ window: ScreenSize, like target: ScreenSize) -> Bool {
        guard window.width > 0, window.height > 0, target.width > 0, target.height > 0 else { return false }
        let ratio = (window.width / window.height) / (target.width / target.height)
        return ratio >= 0.92 && ratio <= 1 / 0.92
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
    /// What a zoomed region captures, in desk points: the region (a share of the window, 0–1 from its top-left)
    /// placed on the window and kept inside `area`, the part of the window on its display; nil when the region
    /// is the whole area or nothing of it is left there, and the whole area is captured.
    public static func region(_ region: ScreenRect?, window: ScreenRect, area: ScreenRect) -> ScreenRect? {
        guard let region else { return nil }
        let placed = ScreenRect(x: window.x + region.x * window.width, y: window.y + region.y * window.height,
                                width: region.width * window.width, height: region.height * window.height)
        guard let kept = placed.intersection(area), kept.width >= 1, kept.height >= 1 else { return nil }
        return same(kept, area, tolerance: 0.5) ? nil : kept
    }
    /// The captured part of the window, normalised to the window (0–1), four decimals: what a phone is told it shows.
    public static func share(_ captured: ScreenRect, of window: ScreenRect) -> ScreenRect {
        func four(_ value: Double) -> Double { (min(1, max(0, value)) * 10_000).rounded() / 10_000 }
        guard window.width > 0, window.height > 0 else { return ScreenRect(x: 0, y: 0, width: 1, height: 1) }
        return ScreenRect(x: four((captured.x - window.x) / window.width), y: four((captured.y - window.y) / window.height),
                          width: four(captured.width / window.width), height: four(captured.height / window.height))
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
    /// Its place in the Mac's own Dock, from 0 at the left; nil when it is not kept there.
    public let dock: Int?
    /// When it was last opened, in milliseconds since 1970 (Spotlight's last-used date); nil when unknown.
    public let lastUsed: Double?
    public init(bundleId: String, name: String, running: Bool, dock: Int? = nil, lastUsed: Double? = nil) {
        self.bundleId = bundleId; self.name = name; self.running = running; self.dock = dock; self.lastUsed = lastUsed
    }
    public var json: [String: Any] {
        var json: [String: Any] = ["bundleId": bundleId, "name": name, "running": running]
        if let dock { json["dock"] = dock }
        if let lastUsed { json["lastUsed"] = lastUsed }
        return json
    }
}
/**
 The apps a phone may open: the running ones by name, then the installed ones by name, each once, never a never-allowed
 one, at most `limit`. `dock` (bundle ids in Dock order, `screenDockOrder`) gives each app kept in the Dock its place, and
 those apps are kept over others when the limit cuts the list; `lastUsed` (by lower-cased bundle id, milliseconds since
 1970) says when each was last opened. Both only add fields: the order stays the names'.
 */
public func screenAppCatalog(running: [CatalogApp], installed: [CatalogApp], neverAllowed: (String) -> Bool, limit: Int = 500,
                             dock: [String] = [], lastUsed: [String: Double] = [:]) -> [CatalogApp] {
    var places: [String: Int] = [:]
    for (index, bundleId) in dock.enumerated() where places[bundleId.lowercased()] == nil { places[bundleId.lowercased()] = index }
    var seen = Set<String>(), candidates: [CatalogApp] = []
    func byName(_ a: CatalogApp, _ b: CatalogApp) -> Bool { a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending }
    for app in running.sorted(by: byName) + installed.sorted(by: byName) {
        let key = app.bundleId.lowercased()
        guard validBundleId(app.bundleId), !neverAllowed(app.bundleId), seen.insert(key).inserted else { continue }
        let used = (app.lastUsed ?? lastUsed[key]).flatMap { $0.isFinite && $0 > 0 ? $0.rounded() : nil }
        candidates.append(CatalogApp(bundleId: app.bundleId, name: String(app.name.prefix(256)), running: app.running, dock: places[key], lastUsed: used))
    }
    guard candidates.count > limit else { return candidates }
    // Cut to the limit keeping the running apps, then the Dock's, then the rest in order; the list keeps its order.
    let rank = { (app: CatalogApp) in app.running ? 0 : app.dock != nil ? 1 : 2 }
    let kept = Set(candidates.indices.sorted { (rank(candidates[$0]), $0) < (rank(candidates[$1]), $1) }.prefix(max(0, limit)))
    return candidates.indices.filter(kept.contains).map { candidates[$0] }
}
/// The bundle ids of the apps kept in the Dock, left to right, from the `com.apple.dock` preferences
/// (`persistent-apps`, each tile's `tile-data` › `bundle-identifier`). Folders, files and spacers carry none and are
/// skipped; at most 100, each once.
public func screenDockOrder(_ preferences: [String: Any]) -> [String] {
    guard let tiles = preferences["persistent-apps"] as? [Any] else { return [] }
    var seen = Set<String>(), order: [String] = []
    for tile in tiles {
        guard order.count < 100, let data = (tile as? [String: Any])?["tile-data"] as? [String: Any],
              let bundleId = data["bundle-identifier"] as? String, validBundleId(bundleId), seen.insert(bundleId.lowercased()).inserted else { continue }
        order.append(bundleId)
    }
    return order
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

/// Why a window was not fitted to the phone, on the wire as `fitReason` beside `fitted: false`. `minimumSize` and
/// `fullScreen` are the app's or the person's to change, so a phone stops offering to retry the fit; `refused` is
/// anything else (the app did not answer, the host could not record the move), and a retry may take.
public enum ScreenFitReason: String, Equatable, Sendable {
    /// The window will not go as small as the phone: it was given the phone's shape at its own minimum instead.
    case minimumSize
    /// The window cannot be resized at all (a fixed-size panel such as a calculator) and is not phone-shaped.
    case fixedSize
    case fullScreen, refused
}

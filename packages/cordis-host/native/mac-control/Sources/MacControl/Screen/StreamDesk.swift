import Foundation
import MacControlCore

/// A window the phone may stream: on screen, layer 0, at least 100 points a
/// side, owned by an allowed app.
struct DeskWindow: Equatable {
    let id: UInt32
    let pid: Int32
    let bundleId: String
    let app: String
    let title: String
    /// Global desk points, top-left origin.
    let frame: ScreenRect
    let frontmost: Bool
    let fullScreen: Bool
    func json(size: ScreenSize? = nil) -> [String: Any] {
        let shown = size ?? frame.size
        return ["id": id, "app": app, "bundleId": bundleId, "title": title, "size": shown.json, "frontmost": frontmost, "fullScreen": fullScreen]
    }
}
/// The display a window is on.
struct DeskDisplay: Equatable {
    let id: UInt32
    /// Global top-left points.
    let frame: ScreenRect
    let visible: ScreenRect
    let backingScale: Double
}
/// Where the captured picture comes from.
struct CaptureTarget: Equatable {
    let window: DeskWindow
    /// The window's frame.
    let frame: ScreenRect
    let display: DeskDisplay
    let pixels: PixelSize
    /// What is captured, and what input maps onto: the window's frame on its
    /// display (a window dragged partly off the display is cropped, never
    /// mapped onto a neighbouring display).
    var area: ScreenRect { frame.intersection(display.frame) ?? frame }
    /// The part of `area` the video is of, in desk points: the zoomed region, or nil for all of it. Input and
    /// focus stay in the whole window's terms either way; only the picture is cropped.
    let region: ScreenRect?
    /// What is captured: the region, or the whole area.
    var captured: ScreenRect { region ?? area }
    /// The region normalised to the window (0–1), for the phone: where on the window the video is.
    var regionJSON: [String: Any]? {
        region.map { ScreenFit.share($0, of: frame).json }
    }

    init(window: DeskWindow, frame: ScreenRect, display: DeskDisplay, viewport: ScreenViewport, region: ScreenRect? = nil) {
        self.window = window; self.frame = frame; self.display = display
        let area = frame.intersection(display.frame) ?? frame
        self.region = ScreenFit.region(region, window: frame, area: area)
        pixels = ScreenFit.pixels(window: (self.region ?? area).size, backingScale: display.backingScale, viewport: viewport)
    }
}

/// What the stream needs from macOS. `RealDesk` is the desk itself;
/// `SyntheticDesk` (HD_SCREEN_SYNTHETIC=1) is a drawn test pattern that needs
/// no grant and touches no app. Everything runs on the main actor.
@MainActor protocol Desk: AnyObject {
    /// A refusal before anything native happens: a lock, a screensaver, a missing grant.
    func availability() -> ControlFailure?
    func locked() -> Bool
    func windows() -> [DeskWindow]
    func window(_ id: UInt32) -> DeskWindow?
    /// The app's eligible windows, front to back.
    func appWindows(pid: Int32) -> [UInt32]
    func keyWindow(pid: Int32) -> UInt32?
    func icons(_ bundleIds: [String]) -> [String: String]
    /// When each app was last changed on disk, in seconds: an icon read under one stamp is still right under the same one.
    func iconStamps(_ bundleIds: [String]) -> [String: Double]
    /// Whether the window is the app's Open or Save panel: a browser of the person's folders, never listed or streamed on its own.
    func isFilePanel(_ window: DeskWindow) -> Bool
    func apps() -> [CatalogApp]
    /// Opens an app, or a link in the app that opens it, and returns its first normal window. The open never brings
    /// the app in front itself: that is what put an app over a password manager or a security prompt before any
    /// refusal could be read. The window is raised afterwards, only where `raiseRefusal` says it may be.
    func open(bundleId: String?, url: String?) async throws -> DeskWindow

    // Window frames through Accessibility.
    func axFrame(_ window: DeskWindow) -> ScreenRect?
    func setFrame(_ window: DeskWindow, to frame: ScreenRect) -> Bool
    /// Whether the window's size can be set at all; a fixed-size panel (a calculator) cannot.
    func isResizable(_ window: DeskWindow) -> Bool
    func isFullScreen(_ window: DeskWindow) -> Bool
    func display(for frame: ScreenRect) -> DeskDisplay?
    /// Brings the window in front and says whether it got there: its app the front one and no other app's ordinary
    /// window over it. macOS may ignore a helper's request (cooperative activation), so the answer is read back.
    @discardableResult func raise(_ window: DeskWindow) async -> Bool
    /// Why the window may not be raised now: `covered`, naming the app it would cover (the desk app's window, or a
    /// password manager or a security surface, a window of which is over any part of this one, of any layer, and not
    /// only the topmost) or take the front from (a password manager, a security surface), as `ScreenRaise.refusedBy`
    /// decides; nil when it may. Read afresh at every call, and before every step of a raise that asks for the front.
    func raiseRefusal(_ window: DeskWindow) -> ControlFailure?
    /// The bundle id of the app in front of the window: the one whose ordinary window is over it, else the front app
    /// when it is another; nil when nothing is.
    func inFrontOf(_ window: DeskWindow) -> String?
    /// A fit from an earlier helper: the window as it is now, or nil once closed.
    func restoreTarget(pid: Int32, window: UInt32) -> DeskWindow?

    // Capture into the pipeline.
    func startCapture(_ target: CaptureTarget, fps: Int, pipeline: VideoPipeline) async throws
    func retarget(_ target: CaptureTarget) async throws
    func setCaptureRate(fps: Int) async
    func stopCapture() async
    /// Keeps what the capture leaves out up to date: called on the session's watch.
    func tidyCapture() async

    // Input at the window's frame. A point where another app is in front is refused with `covered`.
    /// `lookThrough` names the desk's click-through indicator windows, the only ones the cover check looks through.
    func input(_ events: [ScreenInputEvent], target: CaptureTarget, lookThrough: [UInt32], cancelled: @escaping () -> Bool) async throws
    /// Lets go of a held button and, unless the person has moved the pointer since, puts it back where it was.
    func releaseInput()
    /// Lets go of one mouse button where the pointer is, after a helper that held it for the phone died.
    func recoverInput(_ button: PointerButton)
    /// What has the keyboard in the streamed app, for the phone's own keyboard.
    func focus(_ target: CaptureTarget) -> ScreenFocus
}

/// Where a streamed window is shown. Phase 1 fits it in place on the desk
/// (`FitStage`). Phase 2's virtual display per phone would be another Stage —
/// move the window there while shown, back on release — behind the same calls,
/// so the session and the wire do not change.
@MainActor protocol Stage: AnyObject {
    /// Fits (or places) the window for the viewport; returns its frame after, whether the fit took, and why not.
    func present(_ window: DeskWindow, viewport: ScreenViewport) async -> StagePresented
    /// Every window this session fitted, most recently fitted last.
    var fits: [FitRecord] { get }
    /// Puts every fitted window back by the restore rule; true when at least one went back and none was left.
    func restoreAll() -> Bool
}

/// A window as `Stage.present` left it. `reason` is nil exactly when `fitted` is true.
struct StagePresented {
    let frame: ScreenRect
    let reason: ScreenFitReason?
    var fitted: Bool { reason == nil }
    /// The reply's fit fields: `fitted`, and `fitReason` beside a fit that did not take.
    var json: [String: Any] { reason.map { ["fitted": false, "fitReason": $0.rawValue] } ?? ["fitted": true] }
}

/// The fit in place: `round(pane ÷ textScale)` clamped to the visible frame,
/// position then size through Accessibility, read back, nudged on screen. A
/// `fit` event goes out before every move and the move waits for the host to
/// say its record is saved; a window the host could not record is not moved.
/// Another `fit` follows when the frame taken differs from the frame asked for.
@MainActor final class FitStage: Stage {
    private unowned let desk: Desk
    /// Sends a `fit` event; true once the host has its record on disk.
    private let announce: (FitRecord) async -> Bool
    private(set) var fits: [FitRecord] = []
    init(desk: Desk, announce: @escaping (FitRecord) async -> Bool) { self.desk = desk; self.announce = announce }

    func present(_ window: DeskWindow, viewport: ScreenViewport) async -> StagePresented {
        guard let current = desk.axFrame(window) else { return StagePresented(frame: window.frame, reason: .refused) }
        if desk.isFullScreen(window) { return StagePresented(frame: current, reason: .fullScreen) }
        guard let display = desk.display(for: current) else { return StagePresented(frame: current, reason: .refused) }
        let target = ScreenFit.target(window: current, viewport: viewport, visible: display.visible)
        if ScreenFit.same(target, current) { return StagePresented(frame: current, reason: nil) }
        // A window that cannot be resized is left where it is: it fills the phone already when it has the phone's shape,
        // and no fit can do better when it has not.
        if !desk.isResizable(window) {
            return StagePresented(frame: current, reason: ScreenFit.shaped(current.size, like: target.size) ? nil : .fixedSize)
        }
        // A window fitted again keeps the frame it had before the first fit, and every frame it was fitted to since.
        let known = fits.first { $0.pid == window.pid && $0.window == window.id }
        let fit = known?.adding(target) ?? FitRecord(pid: window.pid, window: window.id, before: current, after: target)
        // The host's record of where the window was comes first: if the host cannot keep it, the window stays put.
        guard await announce(fit) else { return StagePresented(frame: current, reason: .refused) }
        keep(fit)
        _ = desk.setFrame(window, to: target)
        var actual = desk.axFrame(window) ?? target
        if !display.visible.contains(actual) {
            let nudged = ScreenFit.nudge(actual, inside: display.visible)
            if !ScreenFit.same(nudged, actual) {
                _ = desk.setFrame(window, to: nudged)
                actual = desk.axFrame(window) ?? nudged
            }
        }
        // A window that would not go as small as the phone is given the phone's shape at its own minimum, so the
        // picture fills the phone and is only scaled down, instead of a short strip across it.
        if let grown = ScreenFit.grown(target: target, actual: actual.size, visible: display.visible), !ScreenFit.same(grown, actual) {
            _ = desk.setFrame(window, to: grown)
            actual = desk.axFrame(window) ?? grown
        }
        if !ScreenFit.same(actual, target) {
            // The window already moved: this session's own restore needs the frame it took whatever the host answers.
            let taken = fit.adding(actual)
            keep(taken)
            _ = await announce(taken)
        }
        return StagePresented(frame: actual, reason: ScreenFit.shortfall(target: target.size, actual: actual.size))
    }
    private func keep(_ fit: FitRecord) {
        fits.removeAll { $0.pid == fit.pid && $0.window == fit.window }
        fits.append(fit)
    }
    func restoreAll() -> Bool {
        let result = restore(fits)
        fits = []
        return result.restored
    }
    /// The restore rule over a list of fits (this session's, or `restore`'s from
    /// an earlier helper), the most recently fitted first.
    func restore(_ list: [FitRecord]) -> (restored: Bool, count: Int) {
        var windows: [String: DeskWindow] = [:]
        let steps = ScreenRestore.plan(list) { fit in
            guard let window = self.desk.restoreTarget(pid: fit.pid, window: fit.window), let frame = self.desk.axFrame(window) else { return nil }
            windows["\(fit.pid):\(fit.window)"] = window
            return frame
        }
        var outcomes: [(step: ScreenRestore.Step, succeeded: Bool)] = [], count = 0
        for step in steps {
            guard case .restore(let fit) = step, let window = windows["\(fit.pid):\(fit.window)"] else { outcomes.append((step, true)); continue }
            _ = desk.setFrame(window, to: fit.before)
            let back = desk.axFrame(window).map { ScreenFit.same($0, fit.before, tolerance: 2) } ?? false
            if back { count += 1 }
            outcomes.append((step, back))
        }
        return (ScreenRestore.restored(outcomes), count)
    }
}

/// Whether one input call has already asked for the streamed window in front: a raise is asked for once a burst.
@MainActor final class RaiseBurst { var raised = false }

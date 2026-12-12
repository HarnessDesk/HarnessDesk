import Foundation
import MacControlCore

/// `HD_SCREEN_SYNTHETIC=1`: a desk with one drawn app and no macOS grant, so
/// the phone and the host can be built and checked end to end without a real
/// app. The picture goes through the real encoder; the fit, follow, return and
/// restore logic is the real session's.
///
/// - `windows` lists window 1 of the app "Test Pattern" (`com.example.TestPattern`).
/// - `start` takes window 1 or any `open` target. `com.example.missing` is
///   `appNotFound`, `com.example.nowindow` is `noWindow`, and a never-allowed
///   bundle id is `appNotAllowed`, as on the real desk.
/// - Keys sent as `input` drive the desk: ⌘N opens window 2 and makes it key
///   (the stream follows it), ⌘W closes the key window (the stream returns, or
///   `gone` after the last), ⌘= and ⌘- resize the key window by itself
///   (`resized`), ⌘L locks the desk for three seconds (`locked`).
/// - The pointer is drawn where the last pointer event put it. A box near the bottom is a text field: a click
///   in it takes the keyboard (`focus` says so), a click elsewhere gives it up. The top right corner is
///   another app's window: input there is refused with `covered`. A strip along the top is the desk's
///   indicator (window 9001): it is looked through only when the host names that window, and covers otherwise.
///   A box on the left is the desk app's own menu (window 9002): it always covers.
/// - Windows are at least 320 × 240 points, so a small viewport shows the
///   read-back `fit` event.
@MainActor final class SyntheticDesk: Desk {
    static let bundleId = "com.example.TestPattern"
    static let appName = "Test Pattern"
    static let minimum = ScreenSize(width: 320, height: 240)
    private struct Window { var frame: ScreenRect; let title: String }
    private let policy: AppPolicy
    private let pid = getpid()
    private let display = DeskDisplay(id: 1, frame: ScreenRect(x: 0, y: 0, width: 1920, height: 1080),
                                      visible: ScreenRect(x: 0, y: 25, width: 1920, height: 1055), backingScale: 2)
    /// Front to back.
    private var order: [UInt32] = [1]
    private var frames: [UInt32: Window] = [1: Window(frame: ScreenRect(x: 240, y: 120, width: 1280, height: 800), title: "Window 1")]
    private var lockedUntil = 0.0
    private let renderer = SyntheticRenderer()
    private var driver = PointerDriver()
    private var fieldFocused: [UInt32: Bool] = [:]
    /// The windows the host named as its indicator in the last input.
    private var named: Set<UInt32> = []

    init(policy: AppPolicy) { self.policy = policy }

    private var now: Double { ProcessInfo.processInfo.systemUptime }
    func availability() -> ControlFailure? {
        locked() ? ControlFailure(ScreenCode.locked, "Unlock this computer first.") : nil
    }
    func locked() -> Bool { now < lockedUntil }

    private func desk(_ id: UInt32) -> DeskWindow? {
        guard let window = frames[id] else { return nil }
        return DeskWindow(id: id, pid: pid, bundleId: Self.bundleId, app: Self.appName, title: window.title, frame: window.frame,
                          frontmost: order.first == id, fullScreen: false)
    }
    func windows() -> [DeskWindow] { order.compactMap(desk) }
    func window(_ id: UInt32) -> DeskWindow? { desk(id) }
    func appWindows(pid: Int32) -> [UInt32] { pid == self.pid ? order : [] }
    func keyWindow(pid: Int32) -> UInt32? { pid == self.pid ? order.first : nil }
    func restoreTarget(pid: Int32, window: UInt32) -> DeskWindow? { pid == self.pid ? desk(window) : nil }
    func icons(_ bundleIds: [String]) -> [String: String] {
        guard bundleIds.contains(Self.bundleId), let png = SyntheticPattern.iconPNG() else { return [:] }
        return [Self.bundleId: png.base64EncodedString()]
    }
    func isFilePanel(_ window: DeskWindow) -> Bool { false }
    func iconStamps(_ bundleIds: [String]) -> [String: Double] { bundleIds.contains(Self.bundleId) ? [Self.bundleId: 1] : [:] }
    func apps() -> [CatalogApp] { [CatalogApp(bundleId: Self.bundleId, name: Self.appName, running: true)] }
    func open(bundleId: String?, url: String?) async throws -> DeskWindow {
        if let bundleId {
            if policy.neverAllowed(bundleId) { throw ControlFailure(ScreenCode.appNotAllowed, "This app cannot be used from a phone.") }
            if bundleId.caseInsensitiveCompare("com.example.missing") == .orderedSame { throw ControlFailure(ScreenCode.appNotFound, "That app is not installed on this computer.") }
            if bundleId.caseInsensitiveCompare("com.example.filepanel") == .orderedSame { throw ControlFailure(ScreenCode.fileChoice, "The app is waiting for a file to be chosen on this computer.") }
            if bundleId.caseInsensitiveCompare("com.example.nowindow") == .orderedSame { throw ControlFailure(ScreenCode.noWindow, "The app opened no window within ten seconds.") }
        }
        if frames[1] == nil { frames[1] = Window(frame: ScreenRect(x: 240, y: 120, width: 1280, height: 800), title: "Window 1") }
        order.removeAll { $0 == 1 }; order.insert(1, at: 0)
        return desk(1)!
    }

    func axFrame(_ window: DeskWindow) -> ScreenRect? { frames[window.id]?.frame }
    func setFrame(_ window: DeskWindow, to frame: ScreenRect) -> Bool {
        guard var entry = frames[window.id] else { return false }
        entry.frame = ScreenRect(x: frame.x, y: frame.y, width: max(Self.minimum.width, frame.width), height: max(Self.minimum.height, frame.height))
        frames[window.id] = entry
        return true
    }
    func isFullScreen(_ window: DeskWindow) -> Bool { false }
    func display(for frame: ScreenRect) -> DeskDisplay? { display }
    func raise(_ window: DeskWindow) {
        guard frames[window.id] != nil else { return }
        order.removeAll { $0 == window.id }; order.insert(window.id, at: 0)
    }

    func startCapture(_ target: CaptureTarget, fps: Int, pipeline: VideoPipeline) async throws {
        renderer.start(target, fps: fps, pipeline: pipeline)
    }
    func retarget(_ target: CaptureTarget) async throws { renderer.retarget(target) }
    func setCaptureRate(fps: Int) async { renderer.setRate(fps: fps) }
    func stopCapture() async { renderer.stop() }
    func tidyCapture() async {}

    func input(_ events: [ScreenInputEvent], target: CaptureTarget, lookThrough: [UInt32], cancelled: @escaping () -> Bool) async throws {
        named = Set(lookThrough)
        if locked() { throw ControlFailure(ScreenCode.locked, "Unlock this computer first.") }
        guard frames[target.window.id] != nil else { throw ControlFailure(ScreenCode.windowGone, "That window is no longer open.") }
        let id = target.window.id
        for event in events {
            if cancelled() { return }
            // The same plan the real desk posts: here it only moves the drawn pointer and counts the presses.
            if case .pointer(_, let x, let y, _) = event { try point(event, x, y, id) }
            if case .click(let x, let y, _, _) = event { try point(event, x, y, id) }
            if case .scroll(let x, let y, _, _) = event { try point(event, x, y, id) }
            switch event {
            case .pointer(let phase, let x, let y, let button):
                let kind: SyntheticMark.Kind = phase == .down ? .down : phase == .up ? .up : .move
                renderer.update(id) { $0.mark(SyntheticMark(x: x, y: y, kind: kind, button: button)) }
                if phase == .down { fieldFocused[id] = SyntheticScene.field.holds(x, y) }
            case .click(let x, let y, let button, let count):
                renderer.update(id) { $0.mark(SyntheticMark(x: x, y: y, kind: .click(count), button: button)) }
                fieldFocused[id] = SyntheticScene.field.holds(x, y)
            case .scroll(let x, let y, let dx, let dy):
                renderer.update(id) { $0.mark(SyntheticMark(x: x, y: y, kind: .scroll(dx: dx, dy: dy))) }
            case .text(let text):
                renderer.update(target.window.id) { $0.type(text) }
            case .key(let name, let modifiers):
                if modifiers == [.command], trigger(name.lowercased()) { continue }
                let label = (modifiers.map { "\($0.rawValue)+" }.joined()) + name
                renderer.update(target.window.id) { $0.lastKey = label }
            }
        }
    }
    /// The desk-side changes a test drives from the phone.
    private func trigger(_ key: String) -> Bool {
        switch key {
        case "n":
            let base = frames[1]?.frame ?? ScreenRect(x: 240, y: 120, width: 1280, height: 800)
            frames[2] = Window(frame: ScreenRect(x: base.x + 60, y: base.y + 60, width: 900, height: 700), title: "Window 2")
            order.removeAll { $0 == 2 }; order.insert(2, at: 0)
        case "w":
            guard let front = order.first else { return true }
            order.removeFirst(); frames[front] = nil
        case "=", "-":
            guard let front = order.first, var entry = frames[front] else { return true }
            let factor = key == "=" ? 1.1 : 1 / 1.1
            let width = min(display.visible.width, max(Self.minimum.width, (entry.frame.width * factor).rounded()))
            let height = min(display.visible.height, max(Self.minimum.height, (entry.frame.height * factor).rounded()))
            entry.frame = ScreenFit.nudge(ScreenRect(x: entry.frame.x, y: entry.frame.y, width: width, height: height), inside: display.visible)
            frames[front] = entry
        case "l":
            lockedUntil = now + 3
        default:
            return false
        }
        return true
    }
    /// What is on the synthetic screen over the window, front to back, for the real cover check: the desk's
    /// indicator and the desk's own menu (both the desk app's, both floating), and another app's window.
    private func layers(_ id: UInt32) -> [ScreenLayerWindow] {
        [ScreenLayerWindow(id: SyntheticScene.indicatorWindow, pid: 1, layer: 1000, alpha: 1, frame: SyntheticScene.indicator),
         ScreenLayerWindow(id: SyntheticScene.deskMenuWindow, pid: 1, layer: 101, alpha: 1, frame: SyntheticScene.deskMenu),
         ScreenLayerWindow(id: 9003, pid: 2, layer: 0, alpha: 1, frame: SyntheticScene.covered),
         ScreenLayerWindow(id: id, pid: pid, layer: 0, alpha: 1, frame: ScreenRect(x: 0, y: 0, width: 1, height: 1))]
    }
    /// Where the pointer goes, or `covered` where something that is not the app's is in front; a refusal lets go
    /// of a held button. The same decision as the real desk's, with nothing to raise.
    private func point(_ event: ScreenInputEvent, _ x: Double, _ y: Double, _ id: UInt32) throws {
        if let start = driver.start(of: event) {
            let verdict = ScreenCover.verdict(at: ScreenPoint(x: x, y: y), pid: pid, lookThrough: named, windows: layers(id))
            if ScreenCover.step(verdict, front: true, start: start, raised: true) == .refuse {
                presses(driver.release(), id)
                throw ControlFailure(ScreenCode.covered, "Something else is in front of that point.")
            }
        }
        presses(driver.actions(for: event, at: ScreenPoint(x: x, y: y), now: now), id)
        renderer.update(id) { $0.pointer = (x, y); $0.focused = self.fieldFocused[id] ?? false }
    }
    private func presses(_ actions: [PointerAction], _ id: UInt32) {
        let count = actions.filter { if case .press = $0 { return true } else { return false } }.count
        if count > 0 { renderer.update(id) { $0.presses += count } }
    }
    func releaseInput() { _ = driver.release() }
    func recoverInput(_ button: PointerButton) {}
    func focus(_ target: CaptureTarget) -> ScreenFocus {
        guard fieldFocused[target.window.id] == true else { return .none }
        return ScreenFocus(text: true, secure: false, rect: SyntheticScene.field)
    }
}

/// Draws the scene of the window shown at the capture rate, on the video queue.
final class SyntheticRenderer {
    private let lock = NSLock()
    private var scenes: [UInt32: SyntheticScene] = [:]
    private var target: CaptureTarget?
    private var timer: DispatchSourceTimer?
    private weak var pipeline: VideoPipeline?
    private let pattern = SyntheticPattern()
    private var frame = 0
    private var began = 0.0

    func start(_ target: CaptureTarget, fps: Int, pipeline: VideoPipeline) {
        stop()
        lock.lock(); self.target = target; self.pipeline = pipeline; began = ProcessInfo.processInfo.systemUptime; lock.unlock()
        schedule(fps: fps, on: pipeline.queue)
    }
    private func schedule(fps: Int, on queue: DispatchQueue) {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / max(1, fps)), leeway: .milliseconds(2))
        timer.setEventHandler { [weak self] in self?.tick() }
        lock.lock(); self.timer?.cancel(); self.timer = timer; lock.unlock()
        timer.resume()
    }
    func retarget(_ target: CaptureTarget) { lock.lock(); self.target = target; lock.unlock() }
    func setRate(fps: Int) {
        lock.lock(); let queue = pipeline?.queue; let running = timer != nil; lock.unlock()
        if running, let queue { schedule(fps: fps, on: queue) }
    }
    func stop() {
        lock.lock(); timer?.cancel(); timer = nil; target = nil; lock.unlock()
    }
    func update(_ window: UInt32, _ change: (inout SyntheticScene) -> Void) {
        lock.lock(); defer { lock.unlock() }
        var scene = scenes[window] ?? SyntheticScene()
        change(&scene)
        scenes[window] = scene
    }
    private func tick() {
        lock.lock()
        guard let target, let pipeline else { lock.unlock(); return }
        var scene = scenes[target.window.id] ?? SyntheticScene()
        scene.window = target.window.id; scene.title = target.window.title; scene.points = target.area.size
        frame += 1
        let index = frame, seconds = ProcessInfo.processInfo.systemUptime - began
        lock.unlock()
        guard let buffer = pattern.render(scene, pixels: target.pixels, frame: index, seconds: seconds) else { return }
        pipeline.offer(VideoPipeline.Frame(buffer: buffer, time: ProcessInfo.processInfo.systemUptime))
    }
}

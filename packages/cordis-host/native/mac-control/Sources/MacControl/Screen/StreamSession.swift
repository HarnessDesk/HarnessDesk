import Foundation
import MacCancellation
import MacControlCore

/// Set from the stdin reader when a `stop` arrives, so input in flight ends
/// at the next event instead of after the whole batch.
final class StreamFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    func set() { lock.lock(); value = true; lock.unlock() }
    var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
}

/// One phone session: the commands, the window shown, the fits and the watch
/// for locks, closed windows, followed windows and resizes. Commands run one at
/// a time; `credit`, `keyframe` and `rate` reach the video pipeline straight
/// from the reader so a long command never starves the picture, and `recorded`
/// reaches the fit waiting for it the same way.
@MainActor final class StreamSession {
    let desk: Desk
    let output: StreamOutput
    let pipeline: VideoPipeline
    let policy: AppPolicy
    let stopping = StreamFlag()
    /// The host's `recorded` answers, handed over by the stdin reader.
    let receipts = FitReceipts()
    private lazy var stage = FitStage(desk: desk) { [output, receipts] fit in
        guard let seq = receipts.next() else { return false }
        output.event("fit", ["seq": seq, "pid": fit.pid, "window": fit.window, "before": fit.before.json, "after": fit.after.json])
        return await receipts.saved(seq)
    }
    private let limiter = InputRateLimiter()
    private var viewport: ScreenViewport?
    /// The zoomed region the phone asked for, a share of the window (0–1), while the same window is shown.
    private var region: ScreenRect?
    /// The shown window's title as the phone last heard it, and when a `title` event last went.
    private var toldTitle: (window: UInt32, title: String)?
    private var titleToldAt = -Double.infinity
    private var target: CaptureTarget?
    private var stack = WindowStack()
    private var streaming = false
    private var started = false
    private var lockReported = false
    private var finished = false
    private var exclusiveBusy = false
    /// What the phone was last told has the keyboard, and the look that follows the phone's input.
    private var toldFocus = ScreenFocus.none
    private var focusLook: Task<Void, Never>?
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init(desk: Desk, output: StreamOutput, pipeline: VideoPipeline, policy: AppPolicy) {
        self.desk = desk; self.output = output; self.pipeline = pipeline; self.policy = policy
    }

    /// Commands and the watcher take turns; neither runs inside the other's awaits.
    private func exclusive(_ body: () async -> Void) async {
        while exclusiveBusy { await withCheckedContinuation { waiters.append($0) } }
        exclusiveBusy = true
        await body()
        exclusiveBusy = false
        if !waiters.isEmpty { waiters.removeFirst().resume() }
    }

    func run(_ requests: AsyncStream<ScreenRequest>) async {
        Task { await watch() }
        for await request in requests {
            await exclusive { await handle(request) }
            if finished { return }
        }
        await finish(restore: true, replyTo: nil)
    }

    private func handle(_ request: ScreenRequest) async {
        do {
            switch request.command {
            case .windows(let icons):
                if let failure = desk.availability() { throw failure }
                let windows = desk.windows()
                var reply: [String: Any] = ["windows": windows.map { $0.json() }]
                if icons { reply["icons"] = desk.icons(Array(Set(windows.map(\.bundleId))).sorted()) }
                output.reply(request.id, reply)
            case .apps:
                output.reply(request.id, ["apps": desk.apps().map(\.json)])
            case .icons(let bundleIds, let have):
                // An app whose stamp the host already holds is named in `same` and not drawn again.
                let allowed = bundleIds.filter { !policy.neverAllowed($0) }
                let stamps = desk.iconStamps(allowed)
                let same = allowed.filter { id in have[id] != nil && have[id] == stamps[id] }
                output.reply(request.id, ["icons": desk.icons(allowed.filter { !same.contains($0) }), "stamps": stamps, "same": same])
            case .start(let startTarget, let viewport, let fps, let bitrate):
                try await start(request.id, startTarget, viewport: viewport, fps: fps, bitrate: bitrate)
            case .viewport(let viewport, let region, let raise):
                guard streaming, let current = target else { throw ControlFailure(ScreenCode.noStream, "No window is streaming.") }
                // The phone's explicit "bring it to the front": refused (`covered`) where `raiseRefusal` says, never
                // raised over a password manager or a security prompt; otherwise raised and read back, or `cannotRaise`
                // naming what is in front.
                if raise {
                    if let refusal = desk.raiseRefusal(current.window) { throw refusal }
                    if !(await desk.raise(current.window)) {
                        // A prompt that came up while the raise ran stopped it: `covered`, not a raise macOS would not honour.
                        if let refusal = desk.raiseRefusal(current.window) { throw refusal }
                        throw ControlFailure(ScreenCode.cannotRaise, desk.inFrontOf(current.window).map { "cannotRaise:\($0)" } ?? "The app could not be brought to the front.")
                    }
                }
                self.viewport = viewport
                self.region = region
                var fit: StagePresented?
                let shown = try await show(current.window, raise: false, announce: false, presented: { fit = $0 })
                var reply: [String: Any] = ["size": shown.frame.size.json, "pixels": shown.pixels.json]
                if let fit { reply.merge(fit.json) { $1 } }
                if let shownRegion = shown.regionJSON { reply["region"] = shownRegion }
                output.reply(request.id, reply)
                pipeline.queue.async { [pipeline] in pipeline.release() }
            case .input(let events, let lookThrough):
                guard streaming, let current = target else { throw ControlFailure(ScreenCode.noStream, "No window is streaming.") }
                guard limiter.admit(events.count) else { throw ControlFailure(ScreenCode.badInput, "At most 240 input events a second.") }
                defer { lookAtFocus() }
                try await desk.input(events, target: current, lookThrough: lookThrough) { [stopping] in stopping.isSet }
                output.reply(request.id)
            case .rate(let fps, _):
                // The pipeline already has the new rate; capture follows a new frame rate.
                if let fps, streaming { await desk.setCaptureRate(fps: fps) }
            case .credit, .keyframe, .recorded:
                break
            case .stop(let restore):
                await finish(restore: restore, replyTo: request.id)
            case .restore(let fits):
                if let failure = desk.availability() { throw failure }
                output.reply(request.id, ["restored": stage.restore(fits).count])
            case .release(let button):
                desk.recoverInput(button)
                output.reply(request.id)
            }
        } catch let failure as ControlFailure {
            output.fail(request.id, failure)
        } catch {
            output.fail(request.id, ControlFailure(ScreenCode.failed, "The stream could not do that."))
        }
    }

    private func start(_ id: Int64, _ startTarget: StartTarget, viewport: ScreenViewport, fps: Int, bitrate: Int) async throws {
        guard !started else { throw ControlFailure(ScreenCode.busy, "This helper already streams a window.") }
        if let failure = desk.availability() { throw failure }
        let window: DeskWindow
        switch startTarget {
        case .window(let windowId):
            guard let found = desk.window(windowId) else { throw ControlFailure(ScreenCode.windowGone, "That window is no longer open.") }
            // An Open or Save panel is not in the list a phone picks from; a stale id that names one is refused the same way.
            guard screenShowsFilePanel(.picked) || !desk.isFilePanel(found) else { throw ControlFailure(ScreenCode.fileChoice, "The app is waiting for a file to be chosen on this computer.") }
            window = found
        case .open(let bundleId, let url):
            window = try await desk.open(bundleId: bundleId, url: url)
        }
        guard !policy.neverAllowed(window.bundleId) else { throw ControlFailure(ScreenCode.appNotAllowed, "This app cannot be used from a phone.") }
        started = true
        self.viewport = viewport
        pipeline.queue.sync { [pipeline] in pipeline.setRate(fps: fps, bitrate: bitrate) }
        do {
            let presented = await stage.present(window, viewport: viewport)
            let frame = presented.frame
            // Not in front is not a failure here: the picture is of the window whatever covers it, and input that
            // finds it covered raises it again or says it could not (`cannotRaise`). Never over the desk app's
            // window, or over or in front of a password manager or a security prompt (`raiseRefusal`): an app the
            // open launched was not brought forward by the open (`Desk.open`), so this is the only raise it gets,
            // and where the refusal holds it stays where it is and the first press or key says `covered`.
            if desk.raiseRefusal(window) == nil { await desk.raise(window) }
            guard let display = desk.display(for: frame) else { throw ControlFailure(ScreenCode.failed, "The window's display is unavailable.") }
            let shown = desk.window(window.id) ?? window
            let next = CaptureTarget(window: shown, frame: frame, display: display, viewport: viewport)
            let pixels = next.pixels
            try pipeline.queue.sync { [pipeline] in try pipeline.configure(pixels: pixels) }
            try await desk.startCapture(next, fps: fps, pipeline: pipeline)
            target = next; streaming = true
            stack.show(shown.id)
            var reply: [String: Any] = ["size": frame.size.json, "pixels": pixels.json, "window": shown.json(size: frame.size)]
            reply.merge(presented.json) { $1 }
            output.reply(id, reply)
            toldTitle = (shown.id, shown.title)
            pipeline.queue.async { [pipeline] in pipeline.release() }
            // A field that has the keyboard as the window opens is told once, so the phone knows where it is
            // without taking it for something the person just did.
            lookAtFocus()
            streamLog("streaming \(pixels.width)×\(pixels.height) at \(fps) fps, \(bitrate) bit/s, \(pipeline.queue.sync { pipeline.hardware } ? "hardware" : "software") encoder")
        } catch {
            started = false
            await desk.stopCapture()
            _ = stage.restoreAll()
            throw error
        }
    }

    /// Shows a window (a followed one, one returned to, or the same one after a
    /// viewport change or a resize at the desk): fit, video size, capture, keyframe.
    /// The pipeline holds frames until the caller has written the reply or event.
    @discardableResult private func show(_ window: DeskWindow, raise: Bool, announce: Bool, refit: Bool = true,
                                         presented: (StagePresented) -> Void = { _ in }) async throws -> CaptureTarget {
        guard let viewport else { throw ControlFailure(ScreenCode.noStream, "No window is streaming.") }
        let frame: ScreenRect
        if refit {
            let fit = await stage.present(window, viewport: viewport)
            presented(fit)
            frame = fit.frame
        } else { frame = window.frame }
        if raise, desk.raiseRefusal(window) == nil { await desk.raise(window) }
        guard let display = desk.display(for: frame) else { throw ControlFailure(ScreenCode.failed, "The window's display is unavailable.") }
        let shown = desk.window(window.id) ?? window
        // A zoom is of one window: another window is shown whole, and the phone hears so in `resized`.
        if let current = target, current.window.id != shown.id { region = nil }
        let next = CaptureTarget(window: shown, frame: frame, display: display, viewport: viewport, region: region)
        let pixels = next.pixels
        try pipeline.queue.sync { [pipeline] in try pipeline.configure(pixels: pixels) }
        try await desk.retarget(next)
        // Another window, or the same one at another size: what the phone knew of the focus is of the old picture.
        if target?.window.id != shown.id {
            if toldFocus != .none { toldFocus = .none; output.event("focus", toldFocus.json) }
            lookAtFocus()
        }
        target = next
        stack.show(shown.id)
        if announce {
            var event: [String: Any] = ["size": frame.size.json, "pixels": pixels.json, "window": shown.json(size: frame.size)]
            if let shownRegion = next.regionJSON { event["region"] = shownRegion }
            output.event("resized", event)
            toldTitle = (shown.id, shown.title)
            pipeline.queue.async { [pipeline] in pipeline.release() }
        }
        return next
    }

    /// When a window is first shown, and after the phone's input settles, twice (a web page takes its focus
    /// late): tell the phone when what has the keyboard changed between a text field and anything else, or the
    /// field moved, so its own keyboard comes up for a field and the picture keeps the field in view. The app
    /// is not polled while nothing is sent.
    private func lookAtFocus() {
        focusLook?.cancel()
        focusLook = Task { [weak self] in
            for delay in [150, 450] as [UInt64] {
                try? await Task.sleep(nanoseconds: delay * 1_000_000)
                guard !Task.isCancelled, let self else { return }
                await self.exclusive { self.tellFocus() }
            }
        }
    }
    private func tellFocus() {
        guard streaming, !finished, let current = target else { return }
        let focus = desk.focus(current)
        guard focus != toldFocus else { return }
        toldFocus = focus
        output.event("focus", focus.json)
    }

    /// Four times a second: a lock, the shown window closing, another window of
    /// the app becoming key, the window changing size at the desk.
    private func watch() async {
        while !finished {
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard streaming, !exclusiveBusy, !finished else { continue }
            await exclusive { await check() }
        }
    }
    private func check() async {
        guard streaming, let current = target else { return }
        if desk.locked() {
            if !lockReported { lockReported = true; output.event("locked") }
            return
        }
        lockReported = false
        await desk.tidyCapture()
        let pid = current.window.pid
        let appWindows = desk.appWindows(pid: pid)
        let open = Set(stack.shown.filter { desk.window($0) != nil })
        do {
            switch stack.reconcile(open: open, appWindows: appWindows) {
            case .same:
                // Another window of the app took the keyboard: a pop-up, a dialog, and an Open or Save panel too. A
                // panel here is one the person opened from the phone, and they need to see it to choose a file.
                if let key = desk.keyWindow(pid: pid), key != current.window.id, appWindows.contains(key),
                   let window = desk.window(key), !policy.neverAllowed(window.bundleId),
                   screenShowsFilePanel(.followed) || !desk.isFilePanel(window) {
                    try await show(window, raise: false, announce: true)
                } else if let now = desk.window(current.window.id) {
                    try await followFrame(now, current: current)
                    tellTitle(now)
                }
            case .returnTo(let id), .follow(let id):
                guard let window = desk.window(id) else { return }
                try await show(window, raise: true, announce: true)
            case .gone:
                streaming = false
                await desk.stopCapture()
                output.event("gone")
            }
        } catch let failure as ControlFailure {
            fail(failure)
        } catch {
            fail(ControlFailure(ScreenCode.failed, "The stream could not follow the window."))
        }
    }
    /// The shown window was renamed at the desk (a document saved under a name, a page that loaded): the phone's
    /// header follows with a `title` event, at most one a second, the last change always told.
    private func tellTitle(_ window: DeskWindow) {
        guard let told = toldTitle, told.window == window.id, told.title != window.title else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - titleToldAt >= 1 else { return }
        titleToldAt = now
        toldTitle = (window.id, window.title)
        output.event("title", ["window": window.id, "title": window.title])
    }
    /// The window moved or changed size by itself (the person at the desk, the
    /// app, full screen). A move only moves the capture; a new size is announced.
    private func followFrame(_ window: DeskWindow, current: CaptureTarget) async throws {
        guard !ScreenFit.same(window.frame, current.frame), let viewport else { return }
        guard let display = desk.display(for: window.frame) else { return }
        let next = CaptureTarget(window: window, frame: window.frame, display: display, viewport: viewport, region: region)
        let sameSize = abs(window.frame.width - current.frame.width) <= ScreenFit.tolerance && abs(window.frame.height - current.frame.height) <= ScreenFit.tolerance
        if sameSize && next.pixels == current.pixels {
            try await desk.retarget(next)
            target = next
            return
        }
        try await show(window, raise: false, announce: true, refit: false)
    }
    private func fail(_ failure: ControlFailure) {
        streaming = false
        output.event("error", ["code": failure.code, "message": failure.description])
        Task { await desk.stopCapture() }
    }
    func captureFailed(_ failure: ControlFailure) {
        guard streaming else { return }
        fail(failure)
    }

    /// `stop`, the end of stdin, or a host that stopped reading: release input,
    /// end capture, put every fitted window back, answer, exit.
    func finish(restore: Bool, replyTo: Int64?) async {
        guard !finished else { return }
        finished = true; streaming = false
        focusLook?.cancel()
        stopping.set()
        receipts.close()
        desk.releaseInput()
        let stats = pipeline.queue.sync { [pipeline] () -> VideoPipeline.Stats in pipeline.stop(); return pipeline.stats }
        await desk.stopCapture()
        let restored = restore ? stage.restoreAll() : false
        streamLog("stopped: \(stats.sent) frames sent, \(stats.dropped) dropped before encoding, \(stats.oversize) oversize, \(stats.failed) encoder failures")
        if let replyTo { output.reply(replyTo, ["restored": restored]) }
        exit(0)
    }
}

/// `hd-mac-control --stream`: reads commands until stdin ends.
@MainActor func runScreenStream() async {
    let output = StreamOutput()
    // Development and test runs only: inside the packaged app the helper always streams the real desk.
    let synthetic = syntheticDeskRequested(environment: ProcessInfo.processInfo.environment,
                                           executablePath: Bundle.main.executableURL?.resolvingSymlinksInPath().path ?? "")
    guard let policy = try? AppPolicy.bundled() else {
        output.fail(nil, ControlFailure(ScreenCode.failed, "The app policy is missing."))
        return
    }
    var session: StreamSession?
    let pipeline = VideoPipeline(emit: { header, unit in output.video(header, unit) }, failure: { message in
        Task { @MainActor in session?.captureFailed(ControlFailure(ScreenCode.failed, message)) }
    })
    let desk: Desk
    var releaseInput: () -> Void = {}
    if synthetic {
        desk = SyntheticDesk(policy: policy)
    } else {
        let real = RealDesk(policy: policy)
        real.onCaptureFailure = { failure in Task { @MainActor in session?.captureFailed(failure) } }
        desk = real
        let input = real.inputDevice
        releaseInput = { input.release(); input.restorePointer() }
    }
    // SIGTERM or SIGINT: release held input and leave at once. A blocked AX or
    // capture call must not delay it; the host restores from fits.json.
    HDMacInstallCancellation()
    let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .userInteractive))
    watchdog.schedule(deadline: .now(), repeating: .milliseconds(10))
    // The host going away without closing this helper's input (it was killed, and something still holds the pipe)
    // shows as a new parent: a held button is let go then too. The next host puts the windows back from fits.json.
    let parent = getppid()
    watchdog.setEventHandler { [releaseInput] in
        if HDMacCancellationFlag() { releaseInput(); _exit(130) }
        if getppid() != parent { releaseInput(); _exit(131) }
    }
    watchdog.resume()
    streamWatchdog = watchdog
    let current = StreamSession(desk: desk, output: output, pipeline: pipeline, policy: policy)
    session = current
    output.onBroken = { Task { @MainActor in await current.finish(restore: true, replyTo: nil) } }

    let (requests, continuation) = AsyncStream<ScreenRequest>.makeStream(bufferingPolicy: .unbounded)
    let stopping = current.stopping
    let receipts = current.receipts
    let reader = Thread {
        // read(2) returns what the pipe holds; FileHandle would wait for a full buffer.
        var buffer = [UInt8](repeating: 0, count: 65536)
        let lines = BoundedLines(limit: ScreenLimits.lineBytes, read: {
            while true {
                let count = read(STDIN_FILENO, &buffer, buffer.count)
                if count > 0 { return Data(buffer[0..<count]) }
                if count < 0 && errno == EINTR { continue }
                return nil
            }
        })
        while true {
            let line: String
            do {
                guard let next = try lines.next() else { break }
                line = next
            } catch {
                output.fail(nil, ControlFailure(ScreenCode.badInput, "A command line exceeds 2 MiB."))
                continue
            }
            if line.isEmpty { continue }
            do {
                let request = try parseScreenRequest(line)
                switch request.command {
                case .credit(let n): pipeline.queue.async { pipeline.grant(n) }
                case .keyframe: pipeline.queue.async { pipeline.requestKeyframe() }
                case .rate(let fps, let bitrate):
                    pipeline.queue.async { pipeline.setRate(fps: fps, bitrate: bitrate) }
                    if fps != nil { continuation.yield(request) }
                // Answered here, not queued: the command that sent the `fit` is waiting for it.
                case .recorded(let seq, let saved): receipts.answer(seq, saved: saved)
                case .stop:
                    stopping.set(); receipts.close(); continuation.yield(request)
                default:
                    continuation.yield(request)
                }
            } catch let failure as ControlFailure {
                output.fail(screenRequestId(line), failure)
            } catch {
                output.fail(screenRequestId(line), ControlFailure(ScreenCode.badInput, "The command could not be read."))
            }
        }
        receipts.close()
        continuation.finish()
    }
    reader.stackSize = 1 << 20
    reader.start()
    await current.run(requests)
}
nonisolated(unsafe) private var streamWatchdog: DispatchSourceTimer?

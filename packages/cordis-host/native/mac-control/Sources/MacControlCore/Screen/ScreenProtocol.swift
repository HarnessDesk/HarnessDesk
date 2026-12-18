import Foundation
import CoreFoundation

/// Stream mode (`hd-mac-control --stream`) commands, validated whole before
/// anything native happens. See docs/phone-screen.md, "The helper's stream mode".
/// Every number is checked as a finite Double inside its bound before any
/// integer conversion, so a value such as 1e300 is refused, never trapped on.
public enum ScreenCode {
    public static let badInput = "badInput"
    public static let permissions = "permissions"
    public static let locked = "locked"
    public static let appNotAllowed = "appNotAllowed"
    public static let appNotFound = "appNotFound"
    public static let noWindow = "noWindow"
    /// The window the app has is its Open or Save panel, a browser of the person's folders: a session never starts on it.
    /// The app waits for a file to be chosen at the computer.
    public static let fileChoice = "fileChoice"
    public static let busy = "busy"
    public static let windowGone = "windowGone"
    public static let noStream = "noStream"
    /// Input at a point where something other than the streamed app is in front, or keys while the app could
    /// not be brought to the front: nothing was sent, and the session goes on.
    public static let covered = "covered"
    /// The streamed app was asked to come in front of what covers it, through every path macOS honours from a
    /// helper, and it did not: nothing was sent. Asking again will not help until something changes at the desk.
    public static let cannotRaise = "cannotRaise"
    /// The person at the desk moved the real mouse: the phone's pointer input waits until it is still.
    public static let inUse = "inUse"
    /// Not one of the phone-facing codes: an unexpected native failure (capture
    /// or encoder). The host ends the session as `failed`.
    public static let failed = "failed"
}

public enum ScreenLimits {
    public static let lineBytes = 2 * 1024 * 1024
    public static let viewportSide: ClosedRange<Double> = 100...4096
    /// The smallest zoomed region, in points each way: past about 40× a picture has nothing left to show.
    /// A zoomed region's smallest side, as a share of the window.
    public static let regionSide = 0.01
    public static let pixelScale: ClosedRange<Double> = 1...4
    public static let textScale: ClosedRange<Double> = 0.5...2
    public static let eventsPerCall = 64
    /// How many apps one `icons` call names: 64 icons stay well under the reply's size.
    public static let iconsPerCall = 64
    public static let lookThrough = 16
    public static let eventsPerSecond = 240
    public static let textBytes: ClosedRange<Int> = 1...4096
    public static let scrollTravel = 10_000.0
    public static let keyBytes: ClosedRange<Int> = 1...32
    public static let modifiers = 4
    public static let bundleIdLength: ClosedRange<Int> = 1...255
    public static let urlBytes = 2048
    public static let fps: ClosedRange<Double> = 1...60
    public static let bitrate: ClosedRange<Double> = 100_000...20_000_000
    public static let credit: ClosedRange<Double> = 1...64
    public static let restoreEntries = 256
    /// The frames one fit record keeps for a window: the latest this many.
    public static let fitFrames = 4
    public static let frameCoordinate = 100_000.0
    public static let defaultFps = 30
    public static let defaultBitrate = 2_000_000
}

public struct ScreenSize: Equatable {
    public let width: Double; public let height: Double
    public init(width: Double, height: Double) { self.width = width; self.height = height }
    public var json: [String: Any] { ["width": width, "height": height] }
}
public struct PixelSize: Equatable {
    public let width: Int; public let height: Int
    public init(width: Int, height: Int) { self.width = width; self.height = height }
    public var json: [String: Any] { ["width": width, "height": height] }
}
/// Global desk points, top-left origin (the Accessibility and CoreGraphics space).
public struct ScreenRect: Equatable {
    public let x: Double; public let y: Double; public let width: Double; public let height: Double
    public init(x: Double, y: Double, width: Double, height: Double) { self.x = x; self.y = y; self.width = width; self.height = height }
    public var minX: Double { x }
    public var minY: Double { y }
    public var maxX: Double { x + width }
    public var maxY: Double { y + height }
    public var size: ScreenSize { ScreenSize(width: width, height: height) }
    public var json: [String: Any] { ["x": x, "y": y, "width": width, "height": height] }
    public func intersectionArea(_ other: ScreenRect) -> Double {
        max(0, min(maxX, other.maxX) - max(minX, other.minX)) * max(0, min(maxY, other.maxY) - max(minY, other.minY))
    }
    public func intersection(_ other: ScreenRect) -> ScreenRect? {
        let left = max(minX, other.minX), top = max(minY, other.minY), right = min(maxX, other.maxX), bottom = min(maxY, other.maxY)
        guard right > left, bottom > top else { return nil }
        return ScreenRect(x: left, y: top, width: right - left, height: bottom - top)
    }
    public func holds(_ px: Double, _ py: Double) -> Bool { px >= minX && px < maxX && py >= minY && py < maxY }
    public func contains(_ other: ScreenRect, tolerance: Double = 0.5) -> Bool {
        other.minX >= minX - tolerance && other.minY >= minY - tolerance && other.maxX <= maxX + tolerance && other.maxY <= maxY + tolerance
    }
}
public struct ScreenViewport: Equatable {
    public let width: Double; public let height: Double; public let pixelScale: Double; public let textScale: Double
    public init(width: Double, height: Double, pixelScale: Double, textScale: Double) {
        self.width = width; self.height = height; self.pixelScale = pixelScale; self.textScale = textScale
    }
}
public enum StartTarget: Equatable {
    case window(UInt32)
    case open(bundleId: String?, url: String?)
}
public enum PointerPhase: String { case down, move, up }
public enum PointerButton: String { case left, right }
public enum ScreenModifier: String, CaseIterable { case command, option, control, shift }

public enum ScreenInputEvent: Equatable, CustomStringConvertible {
    case pointer(phase: PointerPhase, x: Double, y: Double, button: PointerButton)
    case click(x: Double, y: Double, button: PointerButton, count: Int)
    case scroll(x: Double, y: Double, dx: Double, dy: Double)
    case text(String)
    case key(String, modifiers: [ScreenModifier])
    /// Text is never described: a description can end up in a log.
    public var description: String {
        switch self {
        case .pointer(let phase, _, _, let button): return "pointer(\(phase.rawValue), \(button.rawValue))"
        case .click(_, _, let button, let count): return "click(\(button.rawValue), \(count))"
        case .scroll: return "scroll"
        case .text: return "text"
        case .key: return "key"
        }
    }
}
/// Where a session fitted a window: the frame it had before the session first
/// fitted it, and the frames the session fitted it to since, oldest first, the
/// latest `ScreenLimits.fitFrames` of them. A restore puts the window back while
/// it sits at any of them.
public struct FitRecord: Equatable {
    public let pid: Int32; public let window: UInt32; public let before: ScreenRect
    public let afters: [ScreenRect]
    /// The frame the window was fitted to last.
    public var after: ScreenRect { afters[afters.count - 1] }
    public init(pid: Int32, window: UInt32, before: ScreenRect, after: ScreenRect) { self.init(pid: pid, window: window, before: before, afters: [after]) }
    public init(pid: Int32, window: UInt32, before: ScreenRect, afters: [ScreenRect]) {
        precondition(!afters.isEmpty, "A fit names at least one frame.")
        self.pid = pid; self.window = window; self.before = before
        var kept: [ScreenRect] = []
        for frame in afters { kept.removeAll { $0 == frame }; kept.append(frame) }
        self.afters = Array(kept.suffix(ScreenLimits.fitFrames))
    }
    /// The same window fitted again: its first `before` stays, `frame` becomes the latest.
    public func adding(_ frame: ScreenRect) -> FitRecord { FitRecord(pid: pid, window: window, before: before, afters: afters + [frame]) }
}
public enum ScreenCommand: Equatable {
    case windows(icons: Bool)
    case apps
    /// The icons of the apps named, for a list that shows apps with no window open. Never-allowed apps get none.
    /// `have`: the stamp the host already holds for an app's icon; an app whose stamp is the same gets no picture again.
    case icons([String], have: [String: Double])
    case start(StartTarget, viewport: ScreenViewport, fps: Int, bitrate: Int)
    /// `region`: the part of the window the phone shows zoomed, in window points from its top-left corner; the
    /// video is of that part at up to the display's own pixels, so a zoomed picture is sharp. Nil is the whole window.
    case viewport(ScreenViewport, region: ScreenRect?, raise: Bool)
    /// `lookThrough`: the window numbers of the desk's click-through indicator, as the host names them now.
    case input([ScreenInputEvent], lookThrough: [UInt32])
    case credit(Int)
    case keyframe
    case rate(fps: Int?, bitrate: Int?)
    case stop(restore: Bool)
    case restore([FitRecord])
    /// Lets go of one mouse button where the pointer is: sent on a helper of its own after a session's helper
    /// died holding that button for the phone, when the press would otherwise stay down.
    case release(PointerButton)
    /// The host's answer to the `fit` event numbered `seq`: whether its record is on disk.
    case recorded(seq: Int64, saved: Bool)
    /// Commands the host sends without waiting for a reply.
    public var replies: Bool {
        switch self { case .credit, .keyframe, .rate, .recorded: return false; default: return true }
    }
}

/// The host's answers to `fit` events (docs/phone-screen.md). Each `fit` carries a `seq`, and the helper moves the
/// window only once the host answers `{"op":"recorded","seq":…,"saved":true}`: the record a crash recovery needs is
/// on disk before the window moves. Answers arrive on the stdin reader's thread; the fit waits on the main actor. A
/// fit the host could not save, one unanswered within `timeout`, and one still open when the session stops are not
/// saved, and their windows stay where they are.
public final class FitReceipts: @unchecked Sendable {
    private let lock = NSLock()
    private let timeout: TimeInterval
    private var last: Int64 = 0
    private var closed = false
    private var open: Set<Int64> = []
    private var early: [Int64: Bool] = [:]
    private var waiting: [Int64: CheckedContinuation<Bool, Never>] = [:]

    public init(timeout: TimeInterval = 5) { self.timeout = timeout }

    /// The number for the next `fit` event; nil once the session is stopping, when no window moves any more.
    public func next() -> Int64? {
        lock.lock(); defer { lock.unlock() }
        guard !closed else { return nil }
        last += 1
        open.insert(last)
        return last
    }

    /// The host's answer. An answer to a fit that is not open (never sent, already answered, timed out) is ignored.
    public func answer(_ seq: Int64, saved: Bool) {
        lock.lock()
        guard open.remove(seq) != nil else { lock.unlock(); return }
        if let waiter = waiting.removeValue(forKey: seq) { lock.unlock(); waiter.resume(returning: saved); return }
        early[seq] = saved
        lock.unlock()
    }

    /// A stop or the end of input: every open fit is refused, and so is every later one.
    public func close() {
        lock.lock()
        closed = true
        open.removeAll(); early.removeAll()
        let waiters = Array(waiting.values)
        waiting.removeAll()
        lock.unlock()
        for waiter in waiters { waiter.resume(returning: false) }
    }

    /// Whether the host saved the fit numbered `seq`: its answer, or false after a refusal, a stop or the timeout.
    public func saved(_ seq: Int64) async -> Bool {
        await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            lock.lock()
            if let answer = early.removeValue(forKey: seq) { lock.unlock(); continuation.resume(returning: answer); return }
            guard open.contains(seq) else { lock.unlock(); continuation.resume(returning: false); return }
            waiting[seq] = continuation
            lock.unlock()
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { [weak self] in self?.expire(seq) }
        }
    }

    private func expire(_ seq: Int64) {
        lock.lock()
        open.remove(seq)
        let waiter = waiting.removeValue(forKey: seq)
        lock.unlock()
        waiter?.resume(returning: false)
    }
}
public struct ScreenRequest: Equatable {
    public let id: Int64; public let command: ScreenCommand
    public init(id: Int64, command: ScreenCommand) { self.id = id; self.command = command }
}

private func bad(_ message: String) -> ControlFailure { ControlFailure(ScreenCode.badInput, message) }
/// A JSON number that is not a boolean and is finite.
func finiteNumber(_ value: Any?) -> Double? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    return double.isFinite ? double : nil
}
func boundedNumber(_ value: Any?, _ range: ClosedRange<Double>, _ name: String) throws -> Double {
    guard let number = finiteNumber(value), range.contains(number) else { throw bad("\(name) must be a number from \(range.lowerBound) to \(range.upperBound).") }
    return number
}
func boundedInteger(_ value: Any?, _ range: ClosedRange<Double>, _ name: String) throws -> Int {
    let number = try boundedNumber(value, range, name)
    guard number == number.rounded() else { throw bad("\(name) must be a whole number.") }
    return Int(number)
}
func flag(_ value: Any?, default fallback: Bool, _ name: String) throws -> Bool {
    guard let value else { return fallback }
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { throw bad("\(name) must be true or false.") }
    return number.boolValue
}

public func parseViewport(_ value: Any?) throws -> ScreenViewport {
    guard let object = value as? [String: Any] else { throw bad("A viewport needs width, height, pixelScale and textScale.") }
    return ScreenViewport(
        width: try boundedNumber(object["width"], ScreenLimits.viewportSide, "viewport.width"),
        height: try boundedNumber(object["height"], ScreenLimits.viewportSide, "viewport.height"),
        pixelScale: try boundedNumber(object["pixelScale"], ScreenLimits.pixelScale, "viewport.pixelScale"),
        textScale: try boundedNumber(object["textScale"], ScreenLimits.textScale, "viewport.textScale"))
}
public func parseRect(_ value: Any?, _ name: String) throws -> ScreenRect {
    guard let object = value as? [String: Any] else { throw bad("\(name) must be a frame.") }
    let limit = ScreenLimits.frameCoordinate
    return ScreenRect(
        x: try boundedNumber(object["x"], -limit...limit, "\(name).x"),
        y: try boundedNumber(object["y"], -limit...limit, "\(name).y"),
        width: try boundedNumber(object["width"], 1...limit, "\(name).width"),
        height: try boundedNumber(object["height"], 1...limit, "\(name).height"))
}
/// A zoomed region normalised to the window (0–1 from its top-left corner, as input points are), each side at least
/// `regionSide` of it.
public func parseRegion(_ value: Any) throws -> ScreenRect {
    guard let object = value as? [String: Any] else { throw bad("region must be a part of the window, from 0 to 1.") }
    return ScreenRect(
        x: try boundedNumber(object["x"], 0...1, "region.x"),
        y: try boundedNumber(object["y"], 0...1, "region.y"),
        width: try boundedNumber(object["width"], ScreenLimits.regionSide...1, "region.width"),
        height: try boundedNumber(object["height"], ScreenLimits.regionSide...1, "region.height"))
}
/// `A–Z a–z 0–9 . -`, 1–255 characters.
public func validBundleId(_ value: String) -> Bool {
    ScreenLimits.bundleIdLength.contains(value.utf8.count) && value.utf8.allSatisfy { byte in
        (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5A) || (byte >= 0x61 && byte <= 0x7A) || byte == 0x2E || byte == 0x2D
    }
}
/// http or https, a host, at most 2048 UTF-8 bytes, no spaces or control characters.
public func validOpenURL(_ value: String) -> URL? {
    guard !value.isEmpty, value.utf8.count <= ScreenLimits.urlBytes else { return nil }
    let refused = CharacterSet.whitespacesAndNewlines.union(.controlCharacters).union(.illegalCharacters)
    guard value.unicodeScalars.allSatisfy({ !refused.contains($0) }) else { return nil }
    guard let url = URL(string: value), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), let host = url.host, !host.isEmpty else { return nil }
    return url
}
public func parseOpenTarget(_ value: Any?) throws -> StartTarget {
    guard let object = value as? [String: Any] else { throw bad("open needs a bundleId, a url or both.") }
    var bundleId: String?, url: String?
    if let raw = object["bundleId"] {
        guard let string = raw as? String, validBundleId(string) else { throw bad("open.bundleId must be 1–255 characters from A–Z a–z 0–9 . -") }
        bundleId = string
    }
    if let raw = object["url"] {
        guard let string = raw as? String, validOpenURL(string) != nil else { throw bad("open.url must be an http or https link of at most 2048 bytes with no spaces.") }
        url = string
    }
    guard bundleId != nil || url != nil else { throw bad("open needs a bundleId, a url or both.") }
    return .open(bundleId: bundleId, url: url)
}
func parsePoint(_ object: [String: Any]) throws -> (Double, Double) {
    (try boundedNumber(object["x"], 0...1, "x"), try boundedNumber(object["y"], 0...1, "y"))
}
func parseButton(_ value: Any?) throws -> PointerButton {
    guard let string = value as? String, let button = PointerButton(rawValue: string) else { throw bad("button must be left or right.") }
    return button
}
public func parseInputEvent(_ value: Any) throws -> ScreenInputEvent {
    guard let object = value as? [String: Any], let kind = object["k"] as? String else { throw bad("Each input event needs a kind.") }
    switch kind {
    case "pointer":
        guard let raw = object["phase"] as? String, let phase = PointerPhase(rawValue: raw) else { throw bad("pointer.phase must be down, move or up.") }
        let (x, y) = try parsePoint(object)
        return .pointer(phase: phase, x: x, y: y, button: try parseButton(object["button"]))
    case "click":
        let (x, y) = try parsePoint(object)
        return .click(x: x, y: y, button: try parseButton(object["button"]), count: try boundedInteger(object["count"] ?? NSNumber(value: 1), 1...3, "click.count"))
    case "scroll":
        let (x, y) = try parsePoint(object)
        let travel = -ScreenLimits.scrollTravel...ScreenLimits.scrollTravel
        return .scroll(x: x, y: y, dx: try boundedNumber(object["dx"] ?? NSNumber(value: 0), travel, "scroll.dx"), dy: try boundedNumber(object["dy"] ?? NSNumber(value: 0), travel, "scroll.dy"))
    case "text":
        // The message never repeats the text or its length.
        guard let text = object["text"] as? String, ScreenLimits.textBytes.contains(text.utf8.count) else { throw bad("text must be 1–4096 UTF-8 bytes.") }
        return .text(text)
    case "key":
        guard let key = object["key"] as? String, ScreenLimits.keyBytes.contains(key.utf8.count), screenKey(key) != nil else { throw bad("key must be a supported key name or a single character.") }
        var modifiers: [ScreenModifier] = []
        if let raw = object["modifiers"] {
            guard let list = raw as? [Any], list.count <= ScreenLimits.modifiers else { throw bad("modifiers must be at most four of command, option, control and shift.") }
            for item in list {
                guard let name = item as? String, let modifier = ScreenModifier(rawValue: name), !modifiers.contains(modifier) else { throw bad("modifiers must be distinct: command, option, control or shift.") }
                modifiers.append(modifier)
            }
        }
        return .key(key, modifiers: modifiers)
    default:
        throw bad("Input kinds are pointer, click, scroll, text and key.")
    }
}

/// A bounded, best-effort id for answering a line that failed validation.
public func screenRequestId(_ line: String) -> Int64? {
    guard line.utf8.count <= ScreenLimits.lineBytes, let data = line.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    return requestId(object)
}
func requestId(_ object: [String: Any]) -> Int64? {
    guard let number = finiteNumber(object["id"]), number >= 1, number <= 9_007_199_254_740_991, number == number.rounded() else { return nil }
    return Int64(number)
}

public func parseScreenRequest(_ line: String) throws -> ScreenRequest {
    guard line.utf8.count <= ScreenLimits.lineBytes, let data = line.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw bad("Each command is one bounded JSON object.") }
    guard let id = requestId(object) else { throw bad("Each command needs a positive integer id.") }
    guard let op = object["op"] as? String else { throw bad("Each command needs an op.") }
    let command: ScreenCommand
    switch op {
    case "windows":
        command = .windows(icons: try flag(object["icons"], default: false, "icons"))
    case "apps":
        command = .apps
    case "icons":
        guard let ids = object["bundleIds"] as? [Any], (1...ScreenLimits.iconsPerCall).contains(ids.count) else { throw bad("icons takes 1 to \(ScreenLimits.iconsPerCall) bundle ids.") }
        var have: [String: Double] = [:]
        if let given = object["have"] {
            guard let stamps = given as? [String: Any], stamps.count <= ScreenLimits.iconsPerCall else { throw bad("have names at most \(ScreenLimits.iconsPerCall) apps.") }
            for (id, value) in stamps {
                guard validBundleId(id), let stamp = finiteNumber(value), stamp >= 0 else { throw bad("have maps a bundle id to a stamp.") }
                have[id] = stamp
            }
        }
        command = .icons(try ids.map { value in
            guard let id = value as? String, validBundleId(id) else { throw bad("Each bundle id is 1 to 255 letters, digits, dots and hyphens.") }
            return id
        }, have: have)
    case "start":
        let hasWindow = object["window"] != nil, hasOpen = object["open"] != nil
        guard hasWindow != hasOpen else { throw bad("start takes exactly one of window and open.") }
        let target: StartTarget = hasWindow
            ? .window(UInt32(try boundedInteger(object["window"], 1...Double(UInt32.max), "window")))
            : try parseOpenTarget(object["open"])
        let fps = object["fps"] == nil ? ScreenLimits.defaultFps : try boundedInteger(object["fps"], ScreenLimits.fps, "fps")
        let bitrate = object["bitrate"] == nil ? ScreenLimits.defaultBitrate : try boundedInteger(object["bitrate"], ScreenLimits.bitrate, "bitrate")
        command = .start(target, viewport: try parseViewport(object["viewport"]), fps: fps, bitrate: bitrate)
    case "viewport":
        let raise = object["raise"]
        guard raise == nil || (raise as? NSNumber).map({ CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue }) == true else { throw bad("raise must be true when given.") }
        command = .viewport(try parseViewport(object["viewport"]), region: try object["region"].map { try parseRegion($0) }, raise: raise != nil)
    case "input":
        guard let events = object["events"] as? [Any], events.count <= ScreenLimits.eventsPerCall else { throw bad("input takes at most 64 events.") }
        var lookThrough: [UInt32] = []
        if let raw = object["lookThrough"] {
            guard let list = raw as? [Any], list.count <= ScreenLimits.lookThrough else { throw bad("lookThrough names at most 16 windows.") }
            lookThrough = try list.map { UInt32(try boundedInteger($0, 1...Double(UInt32.max), "lookThrough")) }
        }
        command = .input(try events.map(parseInputEvent), lookThrough: lookThrough)
    case "credit":
        command = .credit(try boundedInteger(object["n"], ScreenLimits.credit, "n"))
    case "keyframe":
        command = .keyframe
    case "rate":
        let fps = object["fps"] == nil ? nil : try boundedInteger(object["fps"], ScreenLimits.fps, "fps")
        let bitrate = object["bitrate"] == nil ? nil : try boundedInteger(object["bitrate"], ScreenLimits.bitrate, "bitrate")
        guard fps != nil || bitrate != nil else { throw bad("rate needs fps, bitrate or both.") }
        command = .rate(fps: fps, bitrate: bitrate)
    case "stop":
        command = .stop(restore: try flag(object["restore"], default: true, "restore"))
    case "recorded":
        command = .recorded(seq: Int64(try boundedInteger(object["seq"], 1...9_007_199_254_740_991, "seq")),
                            saved: try flag(object["saved"], default: false, "saved"))
    case "restore":
        guard let fits = object["fits"] as? [Any], fits.count <= ScreenLimits.restoreEntries else { throw bad("restore takes at most 256 fits.") }
        command = .restore(try fits.map { entry in
            guard let fit = entry as? [String: Any] else { throw bad("Each fit is {pid, window, before, afters}.") }
            guard let afters = fit["afters"] as? [Any], (1...ScreenLimits.fitFrames).contains(afters.count) else {
                throw bad("afters is a list of one to \(ScreenLimits.fitFrames) frames.")
            }
            return FitRecord(pid: Int32(try boundedInteger(fit["pid"], 1...Double(Int32.max), "pid")),
                             window: UInt32(try boundedInteger(fit["window"], 1...Double(UInt32.max), "window")),
                             before: try parseRect(fit["before"], "before"), afters: try afters.map { try parseRect($0, "afters") })
        })
    case "release":
        command = .release(try parseButton(object["button"]))
    default:
        throw bad("Unknown op.")
    }
    return ScreenRequest(id: id, command: command)
}

/// 240 input events a second across calls; a call that would pass it is refused whole.
public final class InputRateLimiter {
    private let limit: Int
    private let clock: () -> Double
    private var admitted: [(time: Double, count: Int)] = []
    public init(limit: Int = ScreenLimits.eventsPerSecond, clock: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) { self.limit = limit; self.clock = clock }
    public func admit(_ count: Int) -> Bool {
        let now = clock()
        admitted.removeAll { now - $0.time >= 1 || now < $0.time }
        let used = admitted.reduce(0) { $0 + $1.count }
        guard used + count <= limit else { return false }
        if count > 0 { admitted.append((now, count)) }
        return true
    }
}

/// A key the phone may press: a virtual key code, a character to carry as the
/// event's Unicode string, or both.
public struct ScreenKey: Equatable {
    public let code: UInt16; public let character: String?
}
private let namedKeys: [String: UInt16] = [
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]
/// ANSI positions, as the computer-use helper uses them.
private let characterKeys: [Character: UInt16] = [
    "a": 0, "b": 11, "c": 8, "d": 2, "e": 14, "f": 3, "g": 5, "h": 4, "i": 34, "j": 38, "k": 40, "l": 37, "m": 46, "n": 45, "o": 31, "p": 35,
    "q": 12, "r": 15, "s": 1, "t": 17, "u": 32, "v": 9, "w": 13, "x": 7, "y": 16, "z": 6,
    "0": 29, "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25,
    "-": 27, "=": 24, "[": 33, "]": 30, "\\": 42, ";": 41, "'": 39, ",": 43, ".": 47, "/": 44, "`": 50, " ": 49,
]
public func screenKey(_ name: String) -> ScreenKey? {
    guard ScreenLimits.keyBytes.contains(name.utf8.count) else { return nil }
    if name.count == 1, let character = name.first {
        let lower = Character(character.lowercased())
        if let code = characterKeys[lower] { return ScreenKey(code: code, character: nil) }
        guard !character.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { return nil }
        return ScreenKey(code: 0, character: String(character))
    }
    let normalized = name.lowercased().replacingOccurrences(of: "arrow", with: "")
    guard let code = namedKeys[normalized] else { return nil }
    return ScreenKey(code: code, character: nil)
}
/// A keypad expression needs discrete events. Preserve larger pastes and composed text.
public func screenTypingChunks(_ text: String) -> [[UInt16]] {
    let keypad = text.utf8.count <= 64 && text.allSatisfy { "0123456789+-*/=.".contains($0) }
    return textChunks(text, units: keypad ? 1 : 20)
}

/// Text split for keyboard events: whole characters, at most 20 UTF-16 units each
/// (a lone longer character is sent alone).
public func textChunks(_ text: String, units: Int = 20) -> [[UInt16]] {
    var chunks: [[UInt16]] = [], current: [UInt16] = []
    for character in text {
        let encoded = Array(String(character).utf16)
        if !current.isEmpty && current.count + encoded.count > units { chunks.append(current); current = [] }
        current += encoded
    }
    if !current.isEmpty { chunks.append(current) }
    return chunks
}

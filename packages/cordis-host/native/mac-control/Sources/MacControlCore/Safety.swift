import Foundation

public enum NativeLimits {
    public static let accessibilityTimeout = 0.25
    public static let outlineLifetime = 8.0
    public static let installedAppsLifetime = 10.0
    public static let frameLifetime = 10.0
}

/// The clock is monotonic in production and injectable for bounded-work tests.
public final class OutlineBudget {
    private let clock: () -> Double
    private let started: Double
    public init(clock: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
        self.clock = clock; self.started = clock()
    }
    public var allowsNextCall: Bool { let age = clock() - started; return age >= 0 && age < NativeLimits.outlineLifetime }
}

public final class TimedCache<Value> {
    private let lifetime: Double
    private var cached: (time: Double, value: Value)?
    public init(lifetime: Double) { self.lifetime = lifetime }
    public func value(now: Double, load: () -> Value) -> Value {
        if let cached, now >= cached.time, now - cached.time < lifetime { return cached.value }
        let fresh = load(); cached = (now, fresh); return fresh
    }
}

/// CFHash is only a bucket selector. Equality decides whether a node was seen.
public final class EqualityBuckets<Value> {
    private var buckets: [UInt: [Value]] = [:]
    private let hash: (Value) -> UInt
    private let equal: (Value, Value) -> Bool
    public init(hash: @escaping (Value) -> UInt, equal: @escaping (Value, Value) -> Bool) { self.hash = hash; self.equal = equal }
    public func insert(_ value: Value) -> Bool {
        let key = hash(value)
        if buckets[key]?.contains(where: { equal($0, value) }) == true { return false }
        buckets[key, default: []].append(value); return true
    }
}

public struct Bounds: Equatable {
    public let x: Double; public let y: Double; public let width: Double; public let height: Double
    public init(x: Double, y: Double, width: Double, height: Double) { self.x = x; self.y = y; self.width = width; self.height = height }
    public func intersectionArea(_ other: Bounds) -> Double {
        max(0, min(x + width, other.x + other.width) - max(x, other.x)) * max(0, min(y + height, other.y + other.height) - max(y, other.y))
    }
    public func matches(_ other: Bounds) -> Bool {
        abs(x - other.x) < 0.000001 && abs(y - other.y) < 0.000001 && abs(width - other.width) < 0.000001 && abs(height - other.height) < 0.000001
    }
}
public struct DisplayGeometry {
    public let bounds: Bounds; public let scale: Double
    public init(bounds: Bounds, scale: Double) { self.bounds = bounds; self.scale = scale }
}
public struct WindowGeometry {
    public let id: UInt32; public let bounds: Bounds
    public init(id: UInt32, bounds: Bounds) { self.id = id; self.bounds = bounds }
}
public func selectMainWindow(_ windows: [WindowGeometry], preferredId: UInt32?, preferredBounds: Bounds?) throws -> WindowGeometry {
    if let preferredId, let exact = windows.first(where: { $0.id == preferredId }) { return exact }
    if let preferredBounds, let exact = windows.first(where: { $0.bounds.matches(preferredBounds) }) { return exact }
    guard let frontmost = windows.first else { throw ControlFailure("geometry", "The app has no visible window. Capture a fresh screenshot.") }
    return frontmost
}
public func screenshotScale(mainWindow: Bounds, displays: [DisplayGeometry]) throws -> Double {
    guard let display = displays.max(by: { mainWindow.intersectionArea($0.bounds) < mainWindow.intersectionArea($1.bounds) }), mainWindow.intersectionArea(display.bounds) > 0, display.scale.isFinite, display.scale > 0 else { throw ControlFailure("display", "The app window's display is unavailable. Capture a fresh screenshot.") }
    return display.scale
}
public struct FrameSnapshot {
    public let geometry: CaptureGeometry
    public let windows: [WindowGeometry]
    public let pid: Int32
    public let capturedAt: Double
    public init(geometry: CaptureGeometry, windows: [WindowGeometry], pid: Int32, capturedAt: Double) { self.geometry = geometry; self.windows = windows; self.pid = pid; self.capturedAt = capturedAt }
    public func validate(now: Double, pid: Int32, windows: [WindowGeometry], scale: Double) throws -> CaptureGeometry {
        let age = now - capturedAt
        guard age >= 0, age < NativeLimits.frameLifetime, self.pid == pid, geometry.scale == scale, self.windows.count == windows.count,
              self.windows.allSatisfy({ saved in windows.contains(where: { $0.id == saved.id && $0.bounds.matches(saved.bounds) }) }) else {
            throw ControlFailure("geometry", "The app's screenshot is stale or its windows moved or resized. Capture a fresh screenshot.")
        }
        return geometry
    }
}
public struct RecoveryMouseEvent {
    public let point: Point
    public let button: String
    public let down: Bool
}
/// Called only by the host's explicit interrupted-drag recovery operation.
public func recoveryMouseUp(at current: Point) -> RecoveryMouseEvent { RecoveryMouseEvent(point: current, button: "left", down: false) }

public func clickSequence(count: Int, inspect: () throws -> Void, deliver: (Int) throws -> Void) throws {
    guard (1...2).contains(count) else { throw ControlFailure("count", "A click count must be one or two.") }
    for index in 1...count { try inspect(); try deliver(index) }
}

/// Optional AX attributes can be unsupported; an AX timeout or invalid element
/// is different and cannot authorize reading a field value or sending keys.
public enum FieldObservation<Value> { case value(Value), absent, failed }
public func fieldIsSecure(role: FieldObservation<String>, subrole: FieldObservation<String>, protected: FieldObservation<Bool>, inherited: Bool = false) throws -> Bool {
    if inherited { return true }
    guard case .value(let name) = role, !name.isEmpty else { throw ControlFailure("accessibility", "The app's field role could not be checked safely. Read the app again.") }
    if name == "AXSecureTextField" { return true }
    if case .value("AXSecureTextField") = subrole { return true }
    if case .value(true) = protected { return true }
    if case .failed = subrole { throw ControlFailure("accessibility", "The app's secure field classification could not be checked safely. Read the app again.") }
    if case .failed = protected { throw ControlFailure("accessibility", "The app's protected content flag could not be checked safely. Read the app again.") }
    return false
}

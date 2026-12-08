import Foundation
import CoreFoundation
public struct ControlFailure: Error, CustomStringConvertible {
    public let code: String
    public let description: String
    public init(_ code: String, _ description: String) { self.code = code; self.description = description }
}
public struct Request {
    public let id: String
    public let operation: String
    public let args: [String: Any]
    public var app: String? { args["app"] as? String }
    public static func parse(_ line: String) throws -> Request {
        guard line.utf8.count <= 100_000, let data = line.data(using: .utf8), let args = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw ControlFailure("request", "Expected a bounded JSON request.") }
        guard let id = args["id"] as? String, !id.isEmpty, id.utf8.count <= 128 else { throw ControlFailure("request", "A bounded request ID is required.") }
        func number(_ value: Any?) -> NSNumber? {
            guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
            return number
        }
        guard number(args["protocolVersion"])?.doubleValue == 1 else { throw ControlFailure("version", "The computer helper protocol version is incompatible.") }
        guard let operation = args["operation"] as? String, ["apps", "resolve", "open", "screenshot", "read", "click", "type", "key", "scroll", "drag", "permissions", "requestPermissions", "preflight", "releaseInput"].contains(operation) else { throw ControlFailure("operation", "Choose a supported computer operation.") }
        if operation == "releaseInput", Set(args.keys) != Set(["id", "protocolVersion", "operation"]) { throw ControlFailure("request", "Input recovery takes no app, coordinates or input payload.") }
        if !["apps", "permissions", "requestPermissions", "screenshot", "releaseInput"].contains(operation) {
            guard let app = args["app"] as? String, !app.isEmpty, app.utf8.count <= 512 else { throw ControlFailure("app", "An app name or bundle ID is required.") }
        }
        if let app = args["app"], !(app is String) || (app as? String)?.utf8.count ?? 0 > 512 { throw ControlFailure("app", "Choose a bounded app name or bundle ID.") }
        if let modifiers = args["modifiers"] {
            guard let list = modifiers as? [String], list.count <= 4, list.allSatisfy({ ["command", "shift", "option", "control"].contains($0) }) else { throw ControlFailure("modifiers", "Modifiers must be command, shift, option or control.") }
        }
        func integer(_ key: String, _ range: ClosedRange<Int>, default fallback: Int) throws -> Int {
            if args[key] == nil { return fallback }
            guard let numeric = number(args[key]), numeric.doubleValue == Double(numeric.intValue), range.contains(numeric.intValue) else { throw ControlFailure(key, "The \(key) must be between \(range.lowerBound) and \(range.upperBound).") }
            let value = numeric.intValue
            return value
        }
        func coordinate(_ key: String) throws {
            guard let value = number(args[key])?.doubleValue, value.isFinite, value >= 0, value < 100_000 else { throw ControlFailure("point", "Input needs finite nonnegative screenshot pixel coordinates.") }
        }
        if let ref = args["ref"] { guard let string = ref as? String, string.range(of: #"^ref_[0-9]+$"#, options: .regularExpression) != nil, string.count < 64 else { throw ControlFailure("ref", "Use a ref from the latest accessibility outline.") } }
        switch operation {
        case "preflight":
            guard let action = args["action"] as? [String: Any], action["kind"] as? String == "click", Set(action.keys).isSubset(of: Set(["kind", "ref", "x", "y", "button", "count", "modifiers"])) else { throw ControlFailure("request", "A click preflight needs a bounded click action.") }
            var click = action; click.removeValue(forKey: "kind")
            click["operation"] = "click"; click["id"] = id; click["protocolVersion"] = 1; click["app"] = args["app"]
            _ = try Request.parse(String(decoding: JSONSerialization.data(withJSONObject: click), as: UTF8.self))
        case "click":
            let hasRef = args["ref"] != nil, hasPoint = args["x"] != nil || args["y"] != nil
            guard hasRef != hasPoint else { throw ControlFailure("point", "Choose either a ref or screenshot pixel coordinates.") }
            if hasPoint { try coordinate("x"); try coordinate("y") }
            if let button = args["button"] { guard let value = button as? String, ["left", "right", "middle"].contains(value) else { throw ControlFailure("button", "Choose left, right or middle.") } }
            _ = try integer("count", 1...2, default: 1)
        case "type":
            guard let text = args["text"] as? String, !text.isEmpty, text.utf8.count <= 16384 else { throw ControlFailure("text", "Text must contain between 1 and 16384 bytes.") }
        case "key":
            guard let key = args["key"] as? String, !key.isEmpty, key.utf8.count <= 32 else { throw ControlFailure("key", "A supported key of at most 32 UTF-8 bytes is required.") }
            _ = try integer("count", 1...100, default: 1)
        case "read":
            _ = try integer("maxDepth", 1...30, default: 12)
            _ = try integer("maxNodes", 1...1000, default: 500)
            if let query = args["query"] { guard let string = query as? String, string.utf8.count <= 1024 else { throw ControlFailure("query", "The outline query must be at most 1024 bytes.") } }
        case "scroll":
            for axis in ["deltaX", "deltaY"] {
                if let value = args[axis] { guard let delta = number(value)?.doubleValue, delta.isFinite, abs(delta) <= 10000 else { throw ControlFailure("scroll", "Scroll deltas must be bounded screenshot pixels.") } }
            }
            guard args["deltaX"] != nil || args["deltaY"] != nil else { throw ControlFailure("scroll", "A scroll needs deltaX or deltaY.") }
            if args["x"] != nil || args["y"] != nil { try coordinate("x"); try coordinate("y") }
        case "drag":
            for name in ["from", "to"] {
                guard let point = args[name] as? [String: Any], let x = number(point["x"])?.doubleValue, let y = number(point["y"])?.doubleValue, x.isFinite, y.isFinite, x >= 0, y >= 0, x < 100000, y < 100000 else { throw ControlFailure("drag", "A drag needs from and to points in screenshot pixels.") }
            }
            _ = try integer("durationMs", 50...5000, default: 500)
        default: break
        }
        return Request(id: id, operation: operation, args: args)
    }
}

/// What a pipe holds now, up to `count` bytes; nil at end of input. read(2) returns as soon as
/// anything arrives. FileHandle's read(upToCount:) waits for the whole count or end of input, so a
/// one-line request sat unanswered until the host gave up on it.
public func readAvailable(_ fd: Int32, upTo count: Int = 4096) -> Data? {
    var buffer = [UInt8](repeating: 0, count: count)
    while true {
        let n = read(fd, &buffer, count)
        if n > 0 { return Data(buffer[0..<n]) }
        if n < 0 && errno == EINTR { continue }
        return nil
    }
}

/// Incremental NDJSON framing retains at most one bounded request and one read
/// chunk, discarding an oversized line before allowing the next request through.
public final class BoundedLines {
    private let read: () throws -> Data?
    private var chunk: [UInt8] = []
    private var cursor = 0
    private let limit: Int
    public init(limit: Int = 100000, read: @escaping () throws -> Data?) { self.limit = limit; self.read = read }
    public func next() throws -> String? {
        var bytes: [UInt8] = [], overflow = false
        while true {
            if cursor >= chunk.count {
                guard let data = try read(), !data.isEmpty else {
                    if overflow { throw ControlFailure("request", "The computer helper request exceeds \(limit) bytes.") }
                    return bytes.isEmpty ? nil : String(decoding: bytes, as: UTF8.self)
                }
                chunk = Array(data); cursor = 0
            }
            let byte = chunk[cursor]; cursor += 1
            if byte == 10 {
                if overflow { throw ControlFailure("request", "The computer helper request exceeds \(limit) bytes.") }
                return String(decoding: bytes, as: UTF8.self)
            }
            if !overflow {
                if bytes.count >= limit { overflow = true; bytes.removeAll(keepingCapacity: false) }
                else { bytes.append(byte) }
            }
        }
    }
}
public struct Point: Equatable {
    public let x: Double; public let y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
}
public struct CaptureGeometry {
    public let x: Double; public let y: Double; public let width: Double; public let height: Double; public let scale: Double
    public init(x: Double, y: Double, width: Double, height: Double, scale: Double) { self.x = x; self.y = y; self.width = width; self.height = height; self.scale = scale }
    public func point(x: Double, y: Double) throws -> Point {
        guard scale.isFinite, scale > 0, width > 0, height > 0, x.isFinite, y.isFinite, x >= 0, y >= 0, x < width, y < height else { throw ControlFailure("bounds", "Input coordinates must be inside the latest screenshot.") }
        return Point(x: self.x + x / scale, y: self.y + y / scale)
    }
}
public func outlineLine(role: String, name: String?, value: String?, protected: Bool, enabled: Bool, selected: Bool, focused: Bool, ref: String) -> String {
    let roles = ["AXApplication": "application", "AXWindow": "window", "AXButton": "button", "AXCheckBox": "checkbox", "AXRadioButton": "radio", "AXTextField": "textbox", "AXSecureTextField": "textbox", "AXTextArea": "textbox", "AXStaticText": "text", "AXLink": "link", "AXMenu": "menu", "AXMenuItem": "menuitem", "AXPopUpButton": "combobox", "AXScrollArea": "scrollarea", "AXGroup": "group", "AXToolbar": "toolbar", "AXTable": "table", "AXRow": "row"]
    func clean(_ text: String) -> String { text.unicodeScalars.prefix(1024).map { CharacterSet.controlCharacters.contains($0) ? " " : String($0) }.joined().replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") }
    var parts = [roles[role] ?? clean(role.replacingOccurrences(of: "AX", with: "").lowercased())]
    if protected || role == "AXSecureTextField" { parts += ["secret", value?.isEmpty == false ? "filled" : "empty"] }
    else {
        if let name, !name.isEmpty { parts.append("\"\(clean(name))\"") }
        if let value, !value.isEmpty { parts.append("value=\"\(clean(value))\"") }
    }
    if !enabled { parts.append("disabled") }
    if selected { parts.append("selected") }
    if focused { parts.append("focused") }
    parts.append(ref)
    return parts.joined(separator: " ")
}
/// Read a protected value only when AX cannot report its length; retain and return
/// solely its filled state. An unavailable value must never be reported as empty.
public func secureState(characterCount: Int?, readValue: () -> String?) throws -> String {
    if let characterCount, characterCount >= 0 { return characterCount > 0 ? "filled" : "empty" }
    guard let value = readValue() else { throw ControlFailure("accessibility", "The app did not expose whether a protected field is filled.") }
    return value.isEmpty ? "empty" : "filled"
}
public struct AppPolicy {
    public struct Entry: Decodable { public let bundleId: String; public let prefix: Bool?; public let tier: String; public let reason: String }
    public let entries: [Entry]
    public static func bundled() throws -> AppPolicy {
        guard let url = Bundle.module.url(forResource: "app-policy", withExtension: "json") else { throw ControlFailure("policy", "The computer access policy is missing.") }
        return AppPolicy(entries: try JSONDecoder().decode([Entry].self, from: Data(contentsOf: url)))
    }
    public func entry(_ bundleId: String) -> Entry? {
        let id = bundleId.lowercased()
        return entries.first { $0.prefix == true ? id.hasPrefix($0.bundleId.lowercased()) : id == $0.bundleId.lowercased() }
    }
    public func tier(_ bundleId: String) -> String { entry(bundleId)?.tier ?? "full" }
    public func authorize(_ bundleId: String, operation: String) throws {
        guard let entry = entry(bundleId) else { return }
        if entry.tier == "deny" { throw ControlFailure("denied", "Computer use denied: \(entry.reason)") }
        if entry.tier == "view", !["open", "read", "screenshot", "resolve"].contains(operation) { throw ControlFailure("tier", "This app is view only. Use the browser tools to operate web pages.") }
        if entry.tier == "click", ["type", "key", "drag"].contains(operation) { throw ControlFailure("tier", "This app is click only. \(entry.reason)") }
    }
    public func authorizeClick(_ bundleId: String, button: String = "left", modifiers: [String] = [], roles: [String] = []) throws {
        try authorize(bundleId, operation: "click")
        if tier(bundleId) == "click", button != "left" || !modifiers.isEmpty || roles.contains(where: { ["AXMenu", "AXMenuBar", "AXMenuItem", "AXMenuBarItem"].contains($0) }) {
            throw ControlFailure("tier", "This app is click only. Only plain left clicks outside menus and scrolling are allowed.")
        }
    }
}

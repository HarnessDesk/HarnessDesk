import AppKit
import ApplicationServices
import MacCancellation
import MacControlCore
import Darwin

if CommandLine.arguments.contains("--version") {
    print("{\"protocolVersion\":1,\"name\":\"hd-mac-control\"}")
    exit(0)
}
if CommandLine.arguments.contains("--stream") {
    // One phone session: framed records on stdout (docs/phone-screen.md).
    await runScreenStream()
    exit(0)
}
HDMacInstallCancellation()
let input = NativeInput()
// A blocked AX or capture call must not delay a person's stop. The signal handler
// only flips sig_atomic_t; this ordinary dispatch callback releases held input.
let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .userInteractive))
watchdog.schedule(deadline: .now(), repeating: .milliseconds(10))
watchdog.setEventHandler {
    if HDMacCancelled() != 0 { input.release(); _exit(130) }
}
watchdog.resume()
let outlines = AccessibilityOutline()
let captures = ScreenCapture()
var requestedPermissions = false

func running(_ record: AppRecord) throws -> NSRunningApplication {
    guard let app = record.running, !app.isTerminated else { throw ControlFailure("app", "This app is not running. Open it first.") }
    return app
}
func activate(_ app: NSRunningApplication) throws {
    try checkDesktopAvailable()
    guard app.activate(options: []) else { throw ControlFailure("focus", "The selected app could not be activated.") }
    for _ in 0..<100 {
        if NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier { return }
        try waitInput(10)
    }
    throw ControlFailure("focus", "The selected app did not become active.")
}
func cgPoint(_ point: Point) -> CGPoint { CGPoint(x: point.x, y: point.y) }
@MainActor func pixelPoint(_ args: [String: Any], app: AppRecord) throws -> CGPoint {
    guard let x = args["x"] as? Double, let y = args["y"] as? Double else { throw ControlFailure("point", "Screenshot pixel coordinates are required.") }
    return cgPoint(try captures.geometry(app).point(x: x, y: y))
}
@MainActor func perform(_ request: Request) async throws -> [String: Any] {
    if request.operation == "releaseInput" { try input.recoverLeftMouseUp(); return ["released": true] }
    if request.operation == "permissions" { return permissions() }
    if request.operation == "requestPermissions" {
        try checkDesktopAvailable()
        if !requestedPermissions {
            requestedPermissions = true
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
            if !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
        }
        return permissions()
    }
    try checkDesktopAvailable()
    if request.operation == "apps" { return ["apps": availableApps().map(\.json)] }
    let policy = try AppPolicy.bundled()
    let app = try request.app.map(resolveApp)
    if let app { try policy.authorize(app.bundleId, operation: request.operation) }
    if request.operation == "resolve", let app { return ["app": app.json] }
    if request.operation == "screenshot" { return try await captures.capture(app) }
    guard var record = app else { throw ControlFailure("app", "An app name or bundle ID is required.") }
    if request.operation == "preflight" {
        try requireAccessibility()
        guard policy.tier(record.bundleId) == "click", let action = request.args["action"] as? [String: Any] else { throw ControlFailure("tier", "Click target preflight is only available for click-only apps.") }
        try policy.authorizeClick(record.bundleId, button: action["button"] as? String ?? "left", modifiers: action["modifiers"] as? [String] ?? [])
        let live = try running(record)
        let element: AXUIElement
        if let ref = action["ref"] as? String { element = try outlines.element(ref, app: record.bundleId) }
        else { element = try elementAtPoint(pixelPoint(action, app: record), app: live, systemWide: false) }
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success, pid == live.processIdentifier else { throw ControlFailure("ref", "This accessibility ref is stale; read the app again.") }
        return ["roles": try ancestryRoles(element)]
    }
    if ["open", "click", "type", "key", "scroll", "drag"].contains(request.operation) { try requireScreenRecording() }
    if request.operation == "click" { try policy.authorizeClick(record.bundleId, button: request.args["button"] as? String ?? "left", modifiers: request.args["modifiers"] as? [String] ?? []) }
    if request.operation == "open" {
        if let live = record.running { try activate(live) }
        else {
            guard let url = record.url else { throw ControlFailure("app", "This app cannot be launched.") }
            let configuration = NSWorkspace.OpenConfiguration(); configuration.activates = true; configuration.createsNewApplicationInstance = false
            let opened = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
            record = AppRecord(name: record.name, bundleId: record.bundleId, running: opened, url: record.url)
            try activate(opened)
        }
        try waitInput(150)
        return try await captures.capture(record)
    }
    try requireAccessibility()
    let live = try running(record)
    if request.operation == "read" { return ["outline": try outlines.read(app: live, bundleId: record.bundleId, request: request)] }
    try activate(live)
    switch request.operation {
    case "click":
        let button = request.args["button"] as? String ?? "left", count = request.args["count"] as? Int ?? 1
        let flags = modifiers(request.args)
        let authorizeTarget: ((AXUIElement) throws -> Void)? = policy.tier(record.bundleId) == "click" || request.args["x"] != nil ? { element in
            if policy.tier(record.bundleId) == "click" {
                try policy.authorizeClick(record.bundleId, button: button, modifiers: request.args["modifiers"] as? [String] ?? [], roles: ancestryRoles(element))
            }
            if request.args["x"] != nil { _ = try captures.geometry(record) }
        } : nil
        if let ref = request.args["ref"] as? String {
            let element = try outlines.element(ref, app: record.bundleId)
            var pid: pid_t = 0
            guard AXUIElementGetPid(element, &pid) == .success, pid == live.processIdentifier else { throw ControlFailure("ref", "This accessibility ref is stale; read the app again.") }
            try input.verifyTarget(live)
            try authorizeTarget?(element)
            let pressed = button == "left" && count == 1 && flags.isEmpty && AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
            if !pressed { try input.click(axPoint(element), app: live, button: button == "right" ? .right : button == "middle" ? .center : .left, count: count, flags: flags, authorizeTarget: authorizeTarget) }
        } else { try input.click(pixelPoint(request.args, app: record), app: live, button: button == "right" ? .right : button == "middle" ? .center : .left, count: count, flags: flags, authorizeTarget: authorizeTarget) }
    case "type":
        if let ref = request.args["ref"] as? String {
            let element = try outlines.element(ref, app: record.bundleId)
            guard try isSecure(element) == false else { throw ControlFailure("secure", "Computer use cannot type in a password or protected field.") }
            guard AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else { throw ControlFailure("focus", "This field could not be focused. Click it first.") }
        }
        try input.type(request.args["text"] as! String, app: live)
    case "key":
        let code = try keyCode(request.args["key"] as! String)
        for _ in 0..<(request.args["count"] as? Int ?? 1) { try input.key(code, app: live, flags: modifiers(request.args)); try waitInput(10) }
    case "scroll":
        let geometry = try captures.geometry(record)
        let point = request.args["x"] != nil ? try pixelPoint(request.args, app: record) : cgPoint(try geometry.point(x: geometry.width / 2, y: geometry.height / 2))
        try input.scroll(point, dx: (request.args["deltaX"] as? Double ?? 0) / geometry.scale, dy: (request.args["deltaY"] as? Double ?? 0) / geometry.scale, app: live)
    case "drag":
        let from = try pixelPoint(request.args["from"] as! [String: Any], app: record), to = try pixelPoint(request.args["to"] as! [String: Any], app: record)
        try input.drag(from: from, to: to, duration: request.args["durationMs"] as? Int ?? 500, app: live)
    default: throw ControlFailure("operation", "Choose a supported computer operation.")
    }
    try waitInput(150)
    return try await captures.capture(record)
}

// Each request is answered when its line arrives, not when 4096 bytes or the end of input do.
let reader = BoundedLines(read: { readAvailable(STDIN_FILENO) })
while true {
    var id = ""
    do {
        guard let line = try reader.next() else { break }
        // Extract only a bounded ID for malformed-request replies; never echo input.
        if line.utf8.count <= 100000, let data = line.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let requestId = object["id"] as? String { id = String(requestId.prefix(128)) }
        let request = try Request.parse(line); id = request.id
        let result = try await perform(request)
        let response: [String: Any] = ["protocolVersion": 1, "id": id, "result": result]
        let data = try JSONSerialization.data(withJSONObject: response, options: [.sortedKeys])
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
    } catch {
        input.release()
        let failure = error as? ControlFailure
        // Framework errors can carry paths or user-controlled app content. Keep the transport error generic.
        let response: [String: Any] = ["protocolVersion": 1, "id": id, "error": ["code": failure?.code ?? "native", "message": failure?.description ?? "The native computer operation failed. Check macOS permissions and try again."]]
        if let data = try? JSONSerialization.data(withJSONObject: response, options: [.sortedKeys]) { FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10])) }
    }
    if HDMacCancelled() != 0 { break }
}
input.release()
watchdog.cancel()

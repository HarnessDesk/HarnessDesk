import AppKit
import ApplicationServices
import ScreenCaptureKit
import MacControlCore

func checkCancelled() throws {
    if HDMacCancellationFlag() { throw ControlFailure("cancelled", "Stopped by the person.") }
}
func checkDesktopAvailable() throws {
    try checkCancelled()
    if let reason = desktopLockReason() { throw ControlFailure("locked", reason) }
}
/// The lock alone (no session, a locked screen): one cheap call, read before every phone input.
func sessionLockReason() -> String? {
    guard let state = CGSessionCopyCurrentDictionary() as? [String: Any] else { return "Computer use is unavailable while the screen is locked or no desktop session is active." }
    if state["CGSSessionScreenIsLocked"] as? Bool == true || state["kCGSSessionOnConsoleKey"] as? Bool == false {
        return "Computer use is unavailable while the screen is locked."
    }
    return nil
}
/// Why the desk cannot be used right now (no session, a lock, the
/// screensaver), or nil when it can.
func desktopLockReason() -> String? {
    if let reason = sessionLockReason() { return reason }
    if NSWorkspace.shared.runningApplications.contains(where: { $0.bundleIdentifier?.lowercased().contains("screensaver") == true || $0.executableURL?.lastPathComponent == "ScreenSaverEngine" }) {
        return "Computer use is unavailable while the screensaver is running."
    }
    return nil
}
func requireAccessibility() throws {
    guard AXIsProcessTrusted() else { throw ControlFailure("permission", "Accessibility permission is missing. Open Settings › Computer use to grant it.") }
}
func requireScreenRecording() throws {
    guard CGPreflightScreenCaptureAccess() else { throw ControlFailure("permission", "Screen Recording permission is missing. Open Settings › Computer use to grant it.") }
}
func permissions() -> [String: Any] { ["accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess()] }

struct AppRecord {
    let name: String
    let bundleId: String
    let running: NSRunningApplication?
    let url: URL?
    var json: [String: Any] { ["name": name, "bundleId": bundleId, "pid": running.map { $0.processIdentifier as Any } ?? NSNull(), "frontmost": running?.isActive ?? false] }
}
private let installedAppsCache = TimedCache<[AppRecord]>(lifetime: NativeLimits.installedAppsLifetime)
func installedApps() -> [AppRecord] {
    installedAppsCache.value(now: ProcessInfo.processInfo.systemUptime) {
        var records: [String: AppRecord] = [:], visited = 0
        for path in ["/Applications", "/System/Applications", NSHomeDirectory() + "/Applications"] {
            guard let enumerator = FileManager.default.enumerator(at: URL(fileURLWithPath: path), includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in enumerator {
                visited += 1
                if visited > 20000 || records.count >= 2000 { break }
                guard url.pathExtension.lowercased() == "app", let bundle = Bundle(url: url), let id = bundle.bundleIdentifier, id.utf8.count <= 512, records[id.lowercased()] == nil else { continue }
                let name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String ?? url.deletingPathExtension().lastPathComponent
                records[id.lowercased()] = AppRecord(name: String(name.prefix(256)), bundleId: id, running: nil, url: url)
            }
        }
        return Array(records.values)
    }
}
func runningApps() -> [AppRecord] {
    NSWorkspace.shared.runningApplications.compactMap { app in
        guard let bundleId = app.bundleIdentifier, bundleId.utf8.count <= 512, app.activationPolicy == .regular else { return nil }
        return AppRecord(name: String((app.localizedName ?? bundleId).prefix(256)), bundleId: bundleId, running: app, url: app.bundleURL)
    }
}
func availableApps() -> [AppRecord] {
    // Only installed metadata is cached. Running processes and frontmost state
    // are observed afresh, including a canonical target on every action.
    var records = Dictionary(uniqueKeysWithValues: installedApps().map { ($0.bundleId.lowercased(), $0) })
    for app in runningApps() { records[app.bundleId.lowercased()] = app }
    return records.values.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
}
func resolveApp(_ identifier: String) throws -> AppRecord {
    if let live = runningApps().first(where: { $0.bundleId.caseInsensitiveCompare(identifier) == .orderedSame }) { return live }
    let records = availableApps()
    if let exact = records.first(where: { $0.bundleId.caseInsensitiveCompare(identifier) == .orderedSame }) { return exact }
    let names = records.filter { $0.name.caseInsensitiveCompare(identifier) == .orderedSame }
    if names.count == 1 { return names[0] }
    if names.count > 1 { throw ControlFailure("app", "More than one app has that name. Choose its bundle ID from computer_apps.") }
    if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier), let bundle = Bundle(url: url), let id = bundle.bundleIdentifier {
        return AppRecord(name: bundle.object(forInfoDictionaryKey: "CFBundleName") as? String ?? identifier, bundleId: id, running: nil, url: url)
    }
    throw ControlFailure("app", "The app was not found. Choose a name or bundle ID from computer_apps.")
}

func windowBounds(_ rect: CGRect) -> Bounds { Bounds(x: rect.minX, y: rect.minY, width: rect.width, height: rect.height) }
func displayGeometries() -> [DisplayGeometry] {
    NSScreen.screens.compactMap { screen in
        guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
        return DisplayGeometry(bounds: windowBounds(CGDisplayBounds(number.uint32Value)), scale: screen.backingScaleFactor)
    }
}
func liveWindowGeometries(pid: pid_t) -> [WindowGeometry] {
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    return windows.compactMap { window in
        guard window[kCGWindowOwnerPID as String] as? Int32 == pid,
              (window[kCGWindowLayer as String] as? Int ?? -1) >= 0,
              let id = window[kCGWindowNumber as String] as? UInt32,
              let object = window[kCGWindowBounds as String] as? [String: Any],
              let rect = CGRect(dictionaryRepresentation: object as CFDictionary), rect.width > 1, rect.height > 1 else { return nil }
        return WindowGeometry(id: id, bounds: windowBounds(rect))
    }
}
func mainWindow(_ windows: [WindowGeometry], pid: pid_t) throws -> WindowGeometry {
    var preferredId: UInt32?, preferredBounds: Bounds?
    if AXIsProcessTrusted() {
        let root = AXUIElementCreateApplication(pid)
        if let value = attribute(root, kAXMainWindowAttribute) ?? attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() {
            let main = unsafeBitCast(value, to: AXUIElement.self)
            preferredId = (attribute(main, "AXWindowNumber") as? NSNumber)?.uint32Value
            if let position = attribute(main, kAXPositionAttribute), let size = attribute(main, kAXSizeAttribute), CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() {
                var p = CGPoint.zero, s = CGSize.zero
                if AXValueGetValue(unsafeBitCast(position, to: AXValue.self), .cgPoint, &p), AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &s) { preferredBounds = Bounds(x: p.x, y: p.y, width: s.width, height: s.height) }
            }
        }
    }
    // CoreGraphics orders windows front to back. Use that order if the app
    // does not expose a main/focused window, never the largest background one.
    let frontToBack = liveWindowGeometries(pid: pid)
    let ordered = frontToBack.compactMap { live in windows.first(where: { $0.id == live.id }) }
    let remaining = windows.filter { window in !ordered.contains(where: { $0.id == window.id }) }
    return try selectMainWindow(ordered + remaining, preferredId: preferredId, preferredBounds: preferredBounds)
}

final class ScreenCapture {
    private var snapshots: [String: FrameSnapshot] = [:]
    func geometry(_ app: AppRecord) throws -> CaptureGeometry {
        guard let snapshot = snapshots[app.bundleId], let pid = app.running?.processIdentifier else { throw ControlFailure("geometry", "A recent screenshot of this app is required before pixel input.") }
        let windows = liveWindowGeometries(pid: pid)
        let scale = try screenshotScale(mainWindow: mainWindow(windows, pid: pid).bounds, displays: displayGeometries())
        return try snapshot.validate(now: ProcessInfo.processInfo.systemUptime, pid: pid, windows: windows, scale: scale)
    }
    func capture(_ app: AppRecord?) async throws -> [String: Any] {
        try checkDesktopAvailable()
        try requireScreenRecording()
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        try checkDesktopAvailable()
        let image: CGImage, bounds: CGRect, scale: Double
        var capturedWindows: [WindowGeometry] = []
        if let app {
            guard let pid = app.running?.processIdentifier else { throw ControlFailure("app", "This app is not running. Open it first.") }
            let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer >= 0 && $0.frame.width > 1 && $0.frame.height > 1 && $0.title != "HarnessDesk Computer Control" }
            guard !windows.isEmpty, windows.count <= 64 else { throw ControlFailure("screenshot", "The app has no visible windows, or too many windows to capture safely.") }
            capturedWindows = windows.map { WindowGeometry(id: $0.windowID, bounds: windowBounds($0.frame)) }
            scale = try screenshotScale(mainWindow: mainWindow(capturedWindows, pid: pid).bounds, displays: displayGeometries())
            bounds = windows.reduce(CGRect.null) { $0.union($1.frame) }
            let width = Int(ceil(bounds.width * scale)), height = Int(ceil(bounds.height * scale))
            guard width > 0, height > 0, width <= 16384, height <= 16384, width * height <= 32_000_000,
                  let canvas = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw ControlFailure("screenshot", "The app's windows exceed the bounded screenshot size.") }
            // Independent-window filters include this app only, across displays, with no overlay or other apps.
            for window in windows.reversed() {
                try checkDesktopAvailable()
                let config = SCStreamConfiguration()
                config.width = max(1, Int(ceil(window.frame.width * scale))); config.height = max(1, Int(ceil(window.frame.height * scale)))
                config.showsCursor = false; config.scalesToFit = true
                if #available(macOS 14.2, *) { config.ignoreShadowsSingleWindow = true }
                let frame = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
                let rect = CGRect(x: (window.frame.minX - bounds.minX) * scale, y: (bounds.maxY - window.frame.maxY) * scale, width: window.frame.width * scale, height: window.frame.height * scale)
                canvas.draw(frame, in: rect)
            }
            guard let composite = canvas.makeImage() else { throw ControlFailure("screenshot", "The app screenshot could not be encoded.") }
            image = composite
        } else {
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) else { throw ControlFailure("display", "The main display is unavailable.") }
            bounds = display.frame
            scale = try screenshotScale(mainWindow: windowBounds(display.frame), displays: displayGeometries())
            let blocked = content.windows.filter { $0.title == "HarnessDesk Computer Control" || $0.owningApplication?.bundleIdentifier.lowercased().hasPrefix("app.harnessdesk") == true || $0.owningApplication?.bundleIdentifier.lowercased() == "com.github.electron" }
            let config = SCStreamConfiguration(); config.width = Int(bounds.width * scale); config.height = Int(bounds.height * scale); config.showsCursor = false
            guard config.width * config.height <= 32_000_000 else { throw ControlFailure("screenshot", "The display exceeds the bounded screenshot size.") }
            image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: blocked), configuration: config)
        }
        try checkDesktopAvailable()
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]), png.count <= 20_000_000 else { throw ControlFailure("screenshot", "The screenshot exceeds the bounded reply size.") }
        if let app {
            snapshots[app.bundleId] = FrameSnapshot(geometry: CaptureGeometry(x: bounds.minX, y: bounds.minY, width: Double(image.width), height: Double(image.height), scale: scale), windows: capturedWindows, pid: app.running!.processIdentifier, capturedAt: ProcessInfo.processInfo.systemUptime)
        }
        return ["url": "data:image/png;base64," + png.base64EncodedString(), "width": image.width, "height": image.height, "scale": scale, "app": app?.bundleId as Any? ?? NSNull()]
    }
}

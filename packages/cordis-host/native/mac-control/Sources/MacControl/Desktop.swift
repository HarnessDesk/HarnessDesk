import AppKit
import ApplicationServices
import ScreenCaptureKit
import MacControlCore

func checkCancelled() throws {
    if HDMacCancellationFlag() { throw ControlFailure("cancelled", "Stopped by the person.") }
}
func checkDesktopAvailable() throws {
    try checkCancelled()
    guard let state = CGSessionCopyCurrentDictionary() as? [String: Any] else { throw ControlFailure("locked", "Computer use is unavailable while the screen is locked or no desktop session is active.") }
    if state["CGSSessionScreenIsLocked"] as? Bool == true || state["kCGSSessionOnConsoleKey"] as? Bool == false {
        throw ControlFailure("locked", "Computer use is unavailable while the screen is locked.")
    }
    if NSWorkspace.shared.runningApplications.contains(where: { $0.bundleIdentifier?.lowercased().contains("screensaver") == true || $0.executableURL?.lastPathComponent == "ScreenSaverEngine" }) {
        throw ControlFailure("locked", "Computer use is unavailable while the screensaver is running.")
    }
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
func availableApps() -> [AppRecord] {
    var records: [String: AppRecord] = [:]
    for app in NSWorkspace.shared.runningApplications {
        guard let bundleId = app.bundleIdentifier, bundleId.utf8.count <= 512, app.activationPolicy == .regular else { continue }
        records[bundleId.lowercased()] = AppRecord(name: String((app.localizedName ?? bundleId).prefix(256)), bundleId: bundleId, running: app, url: app.bundleURL)
    }
    var visited = 0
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
    return records.values.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
}
func resolveApp(_ identifier: String) throws -> AppRecord {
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

final class ScreenCapture {
    private(set) var geometries: [String: CaptureGeometry] = [:]
    private var capturedAt: [String: Date] = [:]
    private var capturedPids: [String: pid_t] = [:]
    func geometry(_ app: AppRecord) throws -> CaptureGeometry {
        guard let frame = geometries[app.bundleId], let time = capturedAt[app.bundleId], Date().timeIntervalSince(time) < 60, capturedPids[app.bundleId] == app.running?.processIdentifier else { throw ControlFailure("geometry", "A recent screenshot of this app is required before pixel input.") }
        return frame
    }
    func capture(_ app: AppRecord?) async throws -> [String: Any] {
        try checkDesktopAvailable()
        try requireScreenRecording()
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        try checkDesktopAvailable()
        let scale = max(1, NSScreen.screens.map(\.backingScaleFactor).max() ?? 1)
        let image: CGImage, bounds: CGRect
        if let app {
            guard let pid = app.running?.processIdentifier else { throw ControlFailure("app", "This app is not running. Open it first.") }
            let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer >= 0 && $0.frame.width > 1 && $0.frame.height > 1 && $0.title != "HarnessDesk Computer Control" }
            guard !windows.isEmpty, windows.count <= 64 else { throw ControlFailure("screenshot", "The app has no visible windows, or too many windows to capture safely.") }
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
            let blocked = content.windows.filter { $0.title == "HarnessDesk Computer Control" || $0.owningApplication?.bundleIdentifier.lowercased().hasPrefix("app.harnessdesk") == true || $0.owningApplication?.bundleIdentifier.lowercased() == "com.github.electron" }
            let config = SCStreamConfiguration(); config.width = Int(bounds.width * scale); config.height = Int(bounds.height * scale); config.showsCursor = false
            guard config.width * config.height <= 32_000_000 else { throw ControlFailure("screenshot", "The display exceeds the bounded screenshot size.") }
            image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: blocked), configuration: config)
        }
        try checkDesktopAvailable()
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]), png.count <= 20_000_000 else { throw ControlFailure("screenshot", "The screenshot exceeds the bounded reply size.") }
        if let app {
            geometries[app.bundleId] = CaptureGeometry(x: bounds.minX, y: bounds.minY, width: Double(image.width), height: Double(image.height), scale: scale)
            capturedAt[app.bundleId] = Date(); capturedPids[app.bundleId] = app.running?.processIdentifier
        }
        return ["url": "data:image/png;base64," + png.base64EncodedString(), "width": image.width, "height": image.height, "scale": scale, "app": app?.bundleId as Any? ?? NSNull()]
    }
}

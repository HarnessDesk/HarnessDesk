import AppKit
import ApplicationServices
import CoreMedia
import ScreenCaptureKit
import MacControlCore

/// The desk itself. Grants are checked with the preflight calls only, which
/// never prompt; ScreenCaptureKit is not touched without Screen Recording.
@MainActor final class RealDesk: Desk {
    private let policy: AppPolicy
    nonisolated let inputDevice = StreamInput()
    var onCaptureFailure: ((ControlFailure) -> Void)?
    private var elements: [UInt32: AXUIElement] = [:]
    private var capture: SCStream?
    private var captureOutput: CaptureOutput?
    private var captureTarget: CaptureTarget?
    private var captureFps = ScreenLimits.defaultFps
    /// Windows of other running copies of the streamed app that the capture leaves out.
    private var captureOthers: Set<CGWindowID> = []
    /// The Accessibility timeout for a fit (the spec's one second per element)
    /// and for the four-times-a-second watch.
    private let fitTimeout: Float = 1.0, watchTimeout: Float = 0.25

    init(policy: AppPolicy) { self.policy = policy }

    func availability() -> ControlFailure? {
        if let reason = desktopLockReason() { return ControlFailure(ScreenCode.locked, reason) }
        guard CGPreflightScreenCaptureAccess(), AXIsProcessTrusted() else {
            return ControlFailure(ScreenCode.permissions, "Screen Recording and Accessibility are needed. Turn them on in Settings › Mobile on this computer.")
        }
        return nil
    }
    /// The lock itself is read afresh before every input: it is one cheap call. Whether the screensaver runs
    /// means walking every running app, which the session's watch does four times a second; input goes by what
    /// that last read, and a pointer event under a screensaver is refused by the cover check anyway.
    private var saverRead: (reason: String?, at: Double)?
    private func lockReason(fresh: Bool) -> String? {
        let now = ProcessInfo.processInfo.systemUptime
        if !fresh {
            if let reason = sessionLockReason() { return reason }
            if let saverRead, now - saverRead.at < 0.5, now >= saverRead.at { return saverRead.reason }
        }
        let reason = desktopLockReason()
        saverRead = (reason, now)
        return reason
    }
    func locked() -> Bool { lockReason(fresh: true) != nil }

    // MARK: Windows

    private struct Listed { let window: DeskWindow; let denied: Bool }
    /// On-screen layer-0 windows at least 100 points a side, front to back.
    private func listed() -> [Listed] {
        guard let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        let ownPid = getpid(), frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
        let displays = activeDisplayFrames()
        var apps: [Int32: NSRunningApplication?] = [:], frontSeen = false, result: [Listed] = []
        for info in infos {
            guard let id = info[kCGWindowNumber as String] as? UInt32, let pid = info[kCGWindowOwnerPID as String] as? Int32, pid != ownPid,
                  info[kCGWindowLayer as String] as? Int == 0, (info[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  let boundsObject = info[kCGWindowBounds as String] as? [String: Any],
                  let bounds = CGRect(dictionaryRepresentation: boundsObject as CFDictionary), bounds.width >= 100, bounds.height >= 100 else { continue }
            if apps[pid] == nil { apps[pid] = NSRunningApplication(processIdentifier: pid) }
            guard let app = apps[pid] ?? nil, let bundleId = app.bundleIdentifier, validBundleId(bundleId) else { continue }
            let frame = ScreenRect(x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height)
            let frontmost = pid == frontPid && !frontSeen
            if frontmost { frontSeen = true }
            let window = DeskWindow(id: id, pid: pid, bundleId: bundleId, app: String((app.localizedName ?? bundleId).prefix(256)),
                                    title: String((info[kCGWindowName as String] as? String ?? "").prefix(512)), frame: frame, frontmost: frontmost,
                                    fullScreen: displays.contains { ScreenFit.same($0, frame) })
            result.append(Listed(window: window, denied: policy.neverAllowed(bundleId)))
        }
        return result
    }
    private func activeDisplayFrames() -> [ScreenRect] {
        NSScreen.screens.compactMap { screen in
            guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
            let bounds = CGDisplayBounds(number.uint32Value)
            return ScreenRect(x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height)
        }
    }
    /// What a phone picks from: every allowed window but an app's Open or Save panel, which browses the person's
    /// folders and is not a window of the app's work. Each app with a window is asked for its windows' names, and
    /// the asking is bounded: an app's answer is kept for a second, each app gets a tenth of a second, and the whole
    /// list four tenths. An app that does not answer in time is listed without the filter, never waited for.
    private var panelsRead: [Int32: (panels: Set<UInt32>, at: Double)] = [:]
    func windows() -> [DeskWindow] {
        let allowed = listed().filter { !$0.denied }.map(\.window)
        let begin = ProcessInfo.processInfo.systemUptime
        var panels: Set<UInt32> = []
        for (pid, own) in Dictionary(grouping: allowed, by: \.pid) {
            let now = ProcessInfo.processInfo.systemUptime
            if let read = panelsRead[pid], now - read.at < 1, now >= read.at { panels.formUnion(read.panels); continue }
            guard now - begin < 0.4 else { continue }
            // The list's own budget holds inside an app too: windows left unread when it runs out are unknown.
            let found = fileWindows(pid: pid, among: own, timeout: 0.1, deadline: begin + 0.4)
            // An answer cut short is not kept, so the next read finishes it.
            if !found.cut { panelsRead[pid] = (found.panels, now) }
            panels.formUnion(found.panels)
        }
        panelsRead = panelsRead.filter { begin - $0.value.at < 5 }
        return allowed.filter { !panels.contains($0.id) }
    }
    /// Any eligible window, never-allowed ones included, so a start can say why it is refused.
    func window(_ id: UInt32) -> DeskWindow? { listed().first { $0.window.id == id }?.window }
    func appWindows(pid: Int32) -> [UInt32] { listed().filter { $0.window.pid == pid && !$0.denied }.map(\.window.id) }
    func restoreTarget(pid: Int32, window: UInt32) -> DeskWindow? {
        guard let found = self.window(window), found.pid == pid else { return nil }
        return found
    }

    /// The app's windows as Accessibility names them: those that are its Open or Save panel, by the identifier AppKit
    /// gives them, and those read to be something else. A window in neither set has not been read yet (the app did
    /// not answer, or the window is still moving into place and matches no Accessibility window): nothing is known
    /// of it. A sheet on a document window is part of that window and is not one of these. Past `deadline` (system
    /// uptime) no more windows are read, and `cut` says so.
    private func fileWindows(pid: Int32, among windows: [DeskWindow], timeout: Float? = nil,
                             deadline: Double? = nil) -> (panels: Set<UInt32>, plain: Set<UInt32>, cut: Bool) {
        let watchTimeout = timeout ?? self.watchTimeout
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, watchTimeout)
        guard let list = copy(root, kAXWindowsAttribute) as? [AXUIElement] else { return ([], [], false) }
        var panels: Set<UInt32> = [], plain: Set<UInt32> = [], cut = false
        // Only as many as the app has on screen, plus a few it may have just opened.
        for element in list.prefix(min(64, windows.count + 4)) {
            if let deadline, ProcessInfo.processInfo.systemUptime >= deadline { cut = true; break }
            AXUIElementSetMessagingTimeout(element, watchTimeout)
            guard let id = match(element, among: windows, timeout: watchTimeout) else { continue }
            if screenFilePanel(identifier: copy(element, "AXIdentifier") as? String) { panels.insert(id) } else { plain.insert(id) }
        }
        return (panels, plain.subtracting(panels), cut)
    }
    private func filePanels(pid: Int32, among windows: [DeskWindow]) -> Set<UInt32>? { fileWindows(pid: pid, among: windows).panels }
    func isFilePanel(_ window: DeskWindow) -> Bool {
        filePanels(pid: window.pid, among: listed().filter { $0.window.pid == window.pid }.map(\.window))?.contains(window.id) ?? false
    }
    /// Presses the New command of the app's File menu (`screenNewCommand`) so it makes an empty document. False when
    /// the menu has none or it is disabled.
    private func pressNew(pid: Int32) -> Bool {
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, fitTimeout)
        guard let bar = copy(root, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID(),
              let titles = copy(unsafeBitCast(bar, to: AXUIElement.self), kAXChildrenAttribute) as? [AXUIElement], titles.count > screenFileMenuIndex,
              let menu = (copy(titles[screenFileMenuIndex], kAXChildrenAttribute) as? [AXUIElement])?.first else { return false }
        let items = Array((copy(menu, kAXChildrenAttribute) as? [AXUIElement] ?? []).prefix(48))
        let read = items.map { item in
            ScreenMenuItem(key: copy(item, kAXMenuItemCmdCharAttribute) as? String, modifiers: copy(item, kAXMenuItemCmdModifiersAttribute) as? Int,
                           enabled: copy(item, kAXEnabledAttribute) as? Bool == true)
        }
        guard let index = screenNewCommand(in: read) else { return false }
        return AXUIElementPerformAction(items[index], kAXPressAction as CFString) == .success
    }

    func keyWindow(pid: Int32) -> UInt32? {
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, watchTimeout)
        guard let value = copy(root, kAXFocusedWindowAttribute) ?? copy(root, kAXMainWindowAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        let element = unsafeBitCast(value, to: AXUIElement.self)
        if let cached = elements.first(where: { CFEqual($0.value, element) }) { return cached.key }
        let candidates = listed().filter { $0.window.pid == pid }.map(\.window)
        guard let id = match(element, among: candidates, timeout: watchTimeout) else { return nil }
        elements[id] = element
        return id
    }

    // MARK: Accessibility

    private func copy(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }
    private func frame(of element: AXUIElement, timeout: Float) -> ScreenRect? {
        AXUIElementSetMessagingTimeout(element, timeout)
        guard let position = copy(element, kAXPositionAttribute), let size = copy(element, kAXSizeAttribute),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, extent = CGSize.zero
        guard AXValueGetValue(unsafeBitCast(position, to: AXValue.self), .cgPoint, &point),
              AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &extent) else { return nil }
        return ScreenRect(x: point.x, y: point.y, width: extent.width, height: extent.height)
    }
    /// Which CoreGraphics window an Accessibility window is: by frame, then by title.
    private func match(_ element: AXUIElement, among windows: [DeskWindow], timeout: Float) -> UInt32? {
        guard let axFrame = frame(of: element, timeout: timeout) else { return nil }
        let sameFrame = windows.filter { ScreenFit.same($0.frame, axFrame) }
        if sameFrame.count == 1 { return sameFrame[0].id }
        let title = copy(element, kAXTitleAttribute) as? String
        return sameFrame.first { $0.title == title }?.id ?? sameFrame.first?.id
    }
    private func element(_ window: DeskWindow) -> AXUIElement? {
        // A cached element stays right while it answers: a closed window's element goes invalid.
        if let cached = elements[window.id], frame(of: cached, timeout: fitTimeout) != nil { return cached }
        let root = AXUIElementCreateApplication(window.pid)
        AXUIElementSetMessagingTimeout(root, fitTimeout)
        guard let list = copy(root, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        let candidates = listed().filter { $0.window.pid == window.pid }.map(\.window)
        for candidate in list.prefix(64) where match(candidate, among: candidates, timeout: fitTimeout) == window.id {
            elements[window.id] = candidate
            return candidate
        }
        return nil
    }
    func axFrame(_ window: DeskWindow) -> ScreenRect? {
        guard let element = element(window) else { return nil }
        return frame(of: element, timeout: fitTimeout)
    }
    func setFrame(_ window: DeskWindow, to rect: ScreenRect) -> Bool {
        guard let element = element(window) else { return false }
        AXUIElementSetMessagingTimeout(element, fitTimeout)
        var point = CGPoint(x: rect.x, y: rect.y), size = CGSize(width: rect.width, height: rect.height)
        guard let position = AXValueCreate(.cgPoint, &point), let extent = AXValueCreate(.cgSize, &size) else { return false }
        let moved = AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, position) == .success
        let sized = AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, extent) == .success
        // Some apps clamp the size against the old position; place it again.
        if let now = frame(of: element, timeout: fitTimeout), abs(now.x - rect.x) > ScreenFit.tolerance || abs(now.y - rect.y) > ScreenFit.tolerance {
            _ = AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, position)
        }
        return moved && sized
    }
    func isFullScreen(_ window: DeskWindow) -> Bool {
        if window.fullScreen { return true }
        guard let element = element(window) else { return false }
        return copy(element, "AXFullScreen") as? Bool ?? false
    }
    func display(for frame: ScreenRect) -> DeskDisplay? {
        let screens = NSScreen.screens
        guard let primary = screens.first else { return nil }
        let displays: [DeskDisplay] = screens.compactMap { screen in
            guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
            let bounds = CGDisplayBounds(number.uint32Value)
            let visible = screen.visibleFrame
            return DeskDisplay(id: number.uint32Value, frame: ScreenRect(x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height),
                               visible: ScreenFit.globalRect(cocoa: ScreenRect(x: visible.minX, y: visible.minY, width: visible.width, height: visible.height), primaryHeight: primary.frame.height),
                               backingScale: screen.backingScaleFactor)
        }
        guard let index = ScreenFit.displayIndex(for: frame, displays: displays.map(\.frame)) else { return nil }
        return displays[index]
    }
    func raise(_ window: DeskWindow) {
        if let app = NSRunningApplication(processIdentifier: window.pid), !app.isActive { app.activate(options: []) }
        let root = AXUIElementCreateApplication(window.pid)
        AXUIElementSetMessagingTimeout(root, fitTimeout)
        AXUIElementSetAttributeValue(root, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        guard let element = element(window) else { return }
        AXUIElementPerformAction(element, kAXRaiseAction as CFString)
        AXUIElementSetAttributeValue(element, kAXMainAttribute as CFString, kCFBooleanTrue)
        AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    }

    // MARK: Apps and open

    func icons(_ bundleIds: [String]) -> [String: String] {
        var icons: [String: String] = [:], total = 0
        for bundleId in bundleIds {
            guard total < 600_000, let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId),
                  let png = iconPNG(NSWorkspace.shared.icon(forFile: url.path)) else { continue }
            let encoded = png.base64EncodedString()
            guard total + encoded.utf8.count <= 600_000 else { continue }
            icons[bundleId] = encoded; total += encoded.utf8.count
        }
        return icons
    }
    func iconStamps(_ bundleIds: [String]) -> [String: Double] {
        var stamps: [String: Double] = [:]
        for bundleId in bundleIds {
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId),
                  let changed = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date else { continue }
            stamps[bundleId] = changed.timeIntervalSince1970.rounded()
        }
        return stamps
    }
    private func iconPNG(_ image: NSImage) -> Data? {
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 64, pixelsHigh: 64, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        bitmap.size = NSSize(width: 64, height: 64)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        image.draw(in: NSRect(x: 0, y: 0, width: 64, height: 64))
        NSGraphicsContext.restoreGraphicsState()
        return bitmap.representation(using: .png, properties: [:])
    }
    func apps() -> [CatalogApp] {
        let running = NSWorkspace.shared.runningApplications.compactMap { app -> CatalogApp? in
            guard app.activationPolicy == .regular, let bundleId = app.bundleIdentifier else { return nil }
            return CatalogApp(bundleId: bundleId, name: app.localizedName ?? bundleId, running: true)
        }
        var installed: [CatalogApp] = [], visited = 0
        // The system's own apps (Calculator, TextEdit, Preview and the rest, with Utilities) live in /System/Applications.
        for folder in ["/Applications", "/System/Applications", NSHomeDirectory() + "/Applications"] {
            guard let enumerator = FileManager.default.enumerator(at: URL(fileURLWithPath: folder), includingPropertiesForKeys: nil,
                                                                  options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in enumerator {
                visited += 1
                if visited > 5000 { break }
                if enumerator.level > 2 { enumerator.skipDescendants(); continue }
                guard url.pathExtension.lowercased() == "app" else { continue }
                guard let bundle = Bundle(url: url), let bundleId = bundle.bundleIdentifier else { continue }
                let name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String ?? url.deletingPathExtension().lastPathComponent
                installed.append(CatalogApp(bundleId: bundleId, name: name, running: false))
            }
        }
        return screenAppCatalog(running: running, installed: installed, neverAllowed: policy.neverAllowed)
    }

    func open(bundleId: String?, url: String?) async throws -> DeskWindow {
        if let bundleId, policy.neverAllowed(bundleId) { throw ControlFailure(ScreenCode.appNotAllowed, "This app cannot be used from a phone.") }
        let link = url.flatMap(validOpenURL)
        if url != nil && link == nil { throw ControlFailure(ScreenCode.badInput, "The link must be http or https.") }
        var appURL: URL?
        if let bundleId {
            appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
                ?? NSWorkspace.shared.runningApplications.first { $0.bundleIdentifier?.caseInsensitiveCompare(bundleId) == .orderedSame }?.bundleURL
            guard appURL != nil else { throw ControlFailure(ScreenCode.appNotFound, "That app is not installed on this computer.") }
        } else if let link {
            guard let browser = NSWorkspace.shared.urlForApplication(toOpen: link) else { throw ControlFailure(ScreenCode.appNotFound, "No app on this computer opens that link.") }
            guard let browserId = Bundle(url: browser)?.bundleIdentifier, !policy.neverAllowed(browserId) else { throw ControlFailure(ScreenCode.appNotAllowed, "The app that opens this link cannot be used from a phone.") }
            appURL = browser
        }
        guard let appURL else { throw ControlFailure(ScreenCode.badInput, "open needs a bundleId, a url or both.") }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        let opened: NSRunningApplication
        do {
            if let link { opened = try await NSWorkspace.shared.open([link], withApplicationAt: appURL, configuration: configuration) }
            else { opened = try await NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) }
        } catch {
            throw ControlFailure(ScreenCode.appNotFound, "The app could not be opened.")
        }
        if let openedId = opened.bundleIdentifier, policy.neverAllowed(openedId) { throw ControlFailure(ScreenCode.appNotAllowed, "This app cannot be used from a phone.") }
        let pid = opened.processIdentifier
        // The app's first normal window, within ten seconds. A link may open a
        // new window in a running browser, so a window that was already there
        // is taken only once the app has had a moment to bring its own forward.
        //
        // An app with no document open may show only its Open panel (TextEdit does): a browser of the person's
        // folders, which is never the window a session starts on. The File menu's New command is pressed once, so it makes an empty
        // document, and that window is taken. An app with no such command is waiting for a file to be chosen at the
        // computer, and the start says so.
        // A window is taken only once it has been read not to be a panel: one that has just appeared can match no
        // Accessibility window yet, and taken then, a panel was shown. A window that is never read (an app that does
        // not answer Accessibility) is taken at the end of the wait, as before.
        let existing = Set(appWindows(pid: pid))
        let begin = ProcessInfo.processInfo.systemUptime
        var askedNew = false, sawPanel = false, unread: UInt32?
        while ProcessInfo.processInfo.systemUptime - begin < 10 {
            let all = listed().filter { $0.window.pid == pid && !$0.denied }.map(\.window)
            let read = fileWindows(pid: pid, among: all)
            if !read.panels.isEmpty { sawPanel = true }
            let windows = all.map(\.id).filter { read.plain.contains($0) }
            unread = all.map(\.id).first { !read.plain.contains($0) && !read.panels.contains($0) }
            let fresh = windows.filter { !existing.contains($0) }
            let settled = ProcessInfo.processInfo.systemUptime - begin > 0.8
            if let key = keyWindow(pid: pid), windows.contains(key), !existing.contains(key) || settled, let window = window(key) { return window }
            if let id = fresh.first ?? (settled ? windows.first : nil), let window = window(id) { return window }
            if settled, windows.isEmpty, unread == nil, !read.panels.isEmpty, !askedNew {
                askedNew = true
                if !pressNew(pid: pid) { break }
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        if !sawPanel, let unread, let window = window(unread) { return window }
        if sawPanel { throw ControlFailure(ScreenCode.fileChoice, "The app is waiting for a file to be chosen on this computer.") }
        throw ControlFailure(ScreenCode.noWindow, "The app opened no window within ten seconds.")
    }

    // MARK: Capture

    private func configuration(_ target: CaptureTarget, fps: Int) -> SCStreamConfiguration {
        let config = SCStreamConfiguration()
        config.width = target.pixels.width; config.height = target.pixels.height
        let area = target.area
        config.sourceRect = CGRect(x: area.x - target.display.frame.x, y: area.y - target.display.frame.y, width: area.width, height: area.height)
        config.scalesToFit = true
        // The pointer is the phone's own while it holds the session: the person sees where it is.
        config.showsCursor = true
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
        config.queueDepth = 6
        return config
    }
    private func filter(_ target: CaptureTarget) async throws -> SCContentFilter {
        guard CGPreflightScreenCaptureAccess() else { throw ControlFailure(ScreenCode.permissions, "Screen Recording is needed. Turn it on in Settings › Mobile on this computer.") }
        let content: SCShareableContent
        do { content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true) }
        catch { throw ControlFailure(ScreenCode.permissions, "Screen Recording is needed. Turn it on in Settings › Mobile on this computer.") }
        guard let display = content.displays.first(where: { $0.displayID == target.display.id }) else { throw ControlFailure(ScreenCode.failed, "The window's display is unavailable.") }
        guard let app = content.applications.first(where: { $0.processID == target.window.pid }) else { throw ControlFailure(ScreenCode.windowGone, "The window's app is no longer running.") }
        // The app's own windows only — its menus, pop-ups and sheets show; other apps' windows never do. An app is
        // matched by its bundle, so the windows of another running copy of it (a second browser profile, a second
        // instance) are named and left out: they are not this process's, and input never reaches them either.
        let others = content.windows.filter { window in
            guard let owner = window.owningApplication else { return false }
            return owner.processID != target.window.pid && owner.bundleIdentifier == app.bundleIdentifier
        }
        captureOthers = Set(others.map(\.windowID))
        return SCContentFilter(display: display, including: [app], exceptingWindows: others)
    }
    /// The windows on screen now that belong to another running copy of the streamed app.
    private func otherCopies(of target: CaptureTarget) -> Set<CGWindowID> {
        guard let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        var same: [Int32: Bool] = [:], found: Set<CGWindowID> = []
        for info in infos {
            guard let id = info[kCGWindowNumber as String] as? UInt32, let pid = info[kCGWindowOwnerPID as String] as? Int32, pid != target.window.pid else { continue }
            if same[pid] == nil { same[pid] = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == target.window.bundleId }
            if same[pid] == true { found.insert(id) }
        }
        return found
    }
    /// Another copy of the streamed app opened or closed a window: the capture leaves the new ones out too.
    func tidyCapture() async {
        inputDevice.samplePointer()
        guard let capture, let captureTarget else { return }
        let now = otherCopies(of: captureTarget)
        guard !now.isSubset(of: captureOthers) else { return }
        if let filter = try? await filter(captureTarget) { try? await capture.updateContentFilter(filter) }
        // Whatever the capture could not name is not asked for again every quarter second.
        captureOthers.formUnion(now)
    }
    func startCapture(_ target: CaptureTarget, fps: Int, pipeline: VideoPipeline) async throws {
        await stopCapture()
        let output = CaptureOutput(pipeline: pipeline) { [weak self] failure in
            Task { @MainActor in self?.onCaptureFailure?(failure) }
        }
        let stream = SCStream(filter: try await filter(target), configuration: configuration(target, fps: fps), delegate: output)
        do {
            try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: pipeline.queue)
            try await stream.startCapture()
        } catch {
            throw ControlFailure(ScreenCode.failed, "Screen capture could not start.")
        }
        capture = stream; captureOutput = output; captureTarget = target; captureFps = fps
    }
    func retarget(_ target: CaptureTarget) async throws {
        guard let capture else { return }
        do {
            if captureTarget?.display.id != target.display.id || captureTarget?.window.pid != target.window.pid {
                try await capture.updateContentFilter(try await filter(target))
            }
            try await capture.updateConfiguration(configuration(target, fps: captureFps))
        } catch let failure as ControlFailure { throw failure }
        catch { throw ControlFailure(ScreenCode.failed, "Screen capture could not follow the window.") }
        captureTarget = target
    }
    func setCaptureRate(fps: Int) async {
        captureFps = fps
        guard let capture, let captureTarget else { return }
        try? await capture.updateConfiguration(configuration(captureTarget, fps: fps))
    }
    func stopCapture() async {
        guard let stream = capture else { return }
        capture = nil; captureOutput = nil; captureTarget = nil
        try? await stream.stopCapture()
    }

    // MARK: Input

    func input(_ events: [ScreenInputEvent], target: CaptureTarget, lookThrough: [UInt32], cancelled: @escaping () -> Bool) async throws {
        if let reason = lockReason(fresh: false) { throw ControlFailure(ScreenCode.locked, reason) }
        guard let app = NSRunningApplication(processIdentifier: target.window.pid), !app.isTerminated else { throw ControlFailure(ScreenCode.windowGone, "The app is no longer running.") }
        let named = Set(lookThrough)
        try await inputDevice.deliver(events, frame: target.area, pid: target.window.pid,
                                      clear: { [unowned self] point, start in try await self.clear(point, start: start, target: target, lookThrough: named) },
                                      front: { [unowned self] in try await self.bringFront(target) },
                                      // The lock is read again before each event: a batch takes a moment, and nothing is posted to a locked screen.
                                      unlocked: { if let reason = sessionLockReason() { throw ControlFailure(ScreenCode.locked, reason) } },
                                      cancelled: cancelled)
    }
    func releaseInput() { inputDevice.release(); inputDevice.restorePointer() }
    func recoverInput(_ button: PointerButton) { inputDevice.recover(button) }

    /// The desk app's own processes: this helper's ancestors. A window the host names as its indicator is looked
    /// through only if one of them owns it.
    private lazy var hostPids: Set<Int32> = {
        var pids: Set<Int32> = [], pid = getppid()
        while pid > 1, pids.count < 16, pids.insert(pid).inserted {
            var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.stride
            var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
            guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { break }
            pid = info.kp_eproc.e_ppid
        }
        return pids
    }()
    private func isFront(_ pid: Int32) -> Bool { NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }
    private var layersRead: (windows: [ScreenLayerWindow], at: Double)?
    /// Every window on screen, front to back, whatever its layer. A press reads the list afresh; a hover or a
    /// scroll, which come sixty a second, may go by a list up to 50 ms old.
    private func layers(fresh: Bool) -> [ScreenLayerWindow] {
        let now = ProcessInfo.processInfo.systemUptime
        if !fresh, let layersRead, now - layersRead.at < 0.05, now >= layersRead.at { return layersRead.windows }
        guard let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        // The pointer is a window of the system's own, on a layer by itself, and always at the point it was just put.
        let pointerLayer = Int(CGWindowLevelForKey(.cursorWindow))
        let windows: [ScreenLayerWindow] = infos.compactMap { info in
            guard info[kCGWindowLayer as String] as? Int != pointerLayer else { return nil }
            guard let id = info[kCGWindowNumber as String] as? UInt32, let pid = info[kCGWindowOwnerPID as String] as? Int32,
                  let boundsObject = info[kCGWindowBounds as String] as? [String: Any],
                  let bounds = CGRect(dictionaryRepresentation: boundsObject as CFDictionary) else { return nil }
            return ScreenLayerWindow(id: id, pid: pid, layer: info[kCGWindowLayer as String] as? Int ?? 0, alpha: info[kCGWindowAlpha as String] as? Double ?? 1,
                                     frame: ScreenRect(x: bounds.minX, y: bounds.minY, width: bounds.width, height: bounds.height))
        }
        layersRead = (windows, now)
        return windows
    }
    /// Waits, a few milliseconds at a time, for the desk to show what a raise asked for.
    private func settle(_ done: () -> Bool) async {
        for _ in 0..<15 where !done() { try? await Task.sleep(nanoseconds: 20_000_000) }
    }
    /// The streamed app is what a click at `point` reaches, or the event is refused: it is never let through to
    /// another app's window (`ScreenCover.step`). Only a press raises the app; a hover or a scroll never does.
    private func clear(_ point: ScreenPoint, start: PointerStart, target: CaptureTarget, lookThrough: Set<UInt32>) async throws {
        let pid = target.window.pid
        var blocker: Int32?
        func verdict(fresh: Bool) -> ScreenCoverVerdict {
            let windows = layers(fresh: fresh)
            // A number the host named is honoured only for a floating window of the desk app's own.
            let named = Set(windows.filter { lookThrough.contains($0.id) && hostPids.contains($0.pid) && $0.layer != 0 }.map(\.id))
            // Both system surfaces can coexist over the same display. Only look through
            // exact display-sized backdrops after an independent hit on the window below.
            var transparent = named
            let stack = windows.filter { $0.alpha > 0 && $0.frame.holds(point.x, point.y) && !named.contains($0.id) }
            let backdrops = stack.prefix { window in
                guard window.layer != 0 else { return false }
                let bundle = NSRunningApplication(processIdentifier: window.pid)?.bundleIdentifier
                guard (bundle == "com.apple.dock" && window.layer == Int(CGWindowLevelForKey(.dockWindow))) ||
                      (bundle == "com.apple.screencaptureui" && window.layer == Int(CGWindowLevelForKey(.mainMenuWindow))) else { return false }
                return NSScreen.screens.contains {
                    let display = ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
                    return CGDisplayBounds(display) == CGRect(x: window.frame.x, y: window.frame.y, width: window.frame.width, height: window.frame.height)
                }
            }
            if !backdrops.isEmpty {
                var hit: AXUIElement?, owner: pid_t = 0
                let system = AXUIElementCreateSystemWide()
                AXUIElementSetMessagingTimeout(system, watchTimeout)
                guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success,
                      let hit, AXUIElementGetPid(hit, &owner) == .success, owner > 0 else {
                    blocker = nil
                    return .coveredBySystem
                }
                blocker = owner
                guard let surface = stack.dropFirst(backdrops.count).first, surface.pid == owner else { return .coveredBySystem }
                if owner != pid { return surface.layer == 0 ? .coveredByApp : .coveredBySystem }
                transparent.formUnion(backdrops.map(\.id))
            }
            if let first = stack.dropFirst(backdrops.count).first, first.pid == pid,
               first.layer == 0, first.id != target.window.id {
                blocker = pid
                return .coveredByApp
            }
            blocker = windows.first { $0.alpha > 0 && $0.frame.holds(point.x, point.y) && !transparent.contains($0.id) }?.pid
            return ScreenCover.verdict(at: point, pid: pid, lookThrough: transparent, windows: windows)
        }
        var raised = false
        while true {
            switch ScreenCover.step(verdict(fresh: start == .press), front: isFront(pid), start: start, raised: raised) {
            case .post: return
            case .refuse:
                if let blocker, blocker != pid, let bundle = NSRunningApplication(processIdentifier: blocker)?.bundleIdentifier {
                    throw ControlFailure(ScreenCode.covered, "coveredApp:\(bundle)")
                }
                throw ControlFailure(ScreenCode.covered, "A window or alert is blocking this point.")
            case .raise:
                raised = true
                raise(target.window)
                await settle { self.isFront(pid) && verdict(fresh: true) == .clear }
            }
        }
    }
    /// Keys go to the streamed app's process; it is made the front app first, so its key window takes them.
    private func bringFront(_ target: CaptureTarget) async throws {
        let pid = target.window.pid
        if isFront(pid) { return }
        raise(target.window)
        await settle { self.isFront(pid) }
        guard isFront(pid) else { throw ControlFailure(ScreenCode.covered, "The app could not be brought to the front.") }
    }

    /// What has the keyboard in the streamed app: a text field, and where it is on the picture.
    func focus(_ target: CaptureTarget) -> ScreenFocus {
        let root = AXUIElementCreateApplication(target.window.pid)
        AXUIElementSetMessagingTimeout(root, watchTimeout)
        guard let value = copy(root, kAXFocusedUIElementAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return .none }
        let element = unsafeBitCast(value, to: AXUIElement.self)
        AXUIElementSetMessagingTimeout(element, watchTimeout)
        return ScreenFocus.of(role: copy(element, kAXRoleAttribute) as? String, subrole: copy(element, kAXSubroleAttribute) as? String,
                              frame: frame(of: element, timeout: watchTimeout), area: target.area)
    }
}

/// ScreenCaptureKit's callbacks, on the video queue: complete frames go to the
/// pipeline; idle and blank ones are skipped.
final class CaptureOutput: NSObject, SCStreamOutput, SCStreamDelegate {
    private let pipeline: VideoPipeline
    private let failed: (ControlFailure) -> Void
    init(pipeline: VideoPipeline, failed: @escaping (ControlFailure) -> Void) { self.pipeline = pipeline; self.failed = failed }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid, let buffer = sampleBuffer.imageBuffer else { return }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let raw = attachments.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw), status != .complete { return }
        pipeline.offer(VideoPipeline.Frame(buffer: buffer, time: CMTimeGetSeconds(sampleBuffer.presentationTimeStamp)))
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        failed(ControlFailure(ScreenCode.failed, "Screen capture stopped."))
    }
}

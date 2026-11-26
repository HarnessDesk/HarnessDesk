import XCTest
@testable import MacControlCore

final class SafetyTests: XCTestCase {
    func testExpandedBrowserAndCommandAppTiersAndLaunch() throws {
        let policy = try AppPolicy.bundled()
        for id in ["company.thebrowser.dia", "com.kagi.kagimacOS", "com.duckduckgo.macos.browser", "org.torproject.torbrowser", "com.sigmaos.sigmaOS", "org.mozilla.nightly", "org.mozilla.firefoxdeveloperedition", "com.openai.atlas", "ai.perplexity.comet", "com.perplexity.Comet", "com.vivaldi.Vivaldi", "com.operasoftware.Opera", "com.operasoftware.OperaNext", "app.zen-browser.zen", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary", "com.microsoft.edgemac.Beta", "com.microsoft.edgemac.Dev", "com.microsoft.edgemac.Canary"] {
            XCTAssertEqual(policy.tier(id), "view", id)
            XCTAssertNoThrow(try policy.authorize(id, operation: "open"), id)
        }
        for id in ["co.zeit.hyper", "org.tabby", "dev.warp.Warp-Preview", "com.mitchellh.ghostty", "com.github.wez.wezterm", "org.alacritty", "net.kovidgoyal.kitty", "com.googlecode.iterm2", "dev.zed.Zed", "com.panic.Nova", "com.sublimetext.4", "com.barebones.bbedit", "com.vscodium", "com.jetbrains.intellij", "com.jetbrains.pycharm.ce", "com.jetbrains.webstorm", "com.jetbrains.rider", "com.apple.dt.Xcode", "com.apple.dt.Xcode-beta", "com.exafunction.windsurf", "com.google.android.studio", "com.apple.ScriptEditor2", "com.apple.Automator", "com.apple.shortcuts", "com.apple.ActivityMonitor", "com.apple.Console", "com.openai.codex", "com.ampcode.amp.macos", "ai.opencode.desktop", "dev.kiro.desktop"] {
            XCTAssertEqual(policy.tier(id), "click", id)
            XCTAssertNoThrow(try policy.authorize(id, operation: "open"), id)
            XCTAssertThrowsError(try policy.authorize(id, operation: "drag"), id)
        }
        XCTAssertNoThrow(try policy.authorize("com.apple.Safari", operation: "open"))
        XCTAssertThrowsError(try policy.authorize("com.apple.Terminal", operation: "drag"))
        XCTAssertEqual(policy.tier("com.jetbrains-unrelated.Example"), "full")
    }

    func testPlainClickTierRefusesEveryMenuAncestryAndOtherInput() throws {
        let policy = try AppPolicy.bundled()
        for button in ["right", "middle"] { XCTAssertThrowsError(try policy.authorizeClick("com.apple.Terminal", button: button)) }
        XCTAssertThrowsError(try policy.authorizeClick("com.apple.Terminal", modifiers: ["control"]))
        for role in ["AXMenu", "AXMenuBar", "AXMenuItem", "AXMenuBarItem"] {
            XCTAssertThrowsError(try policy.authorizeClick("com.apple.Terminal", roles: ["AXStaticText", role, "AXWindow"]))
        }
        XCTAssertNoThrow(try policy.authorizeClick("com.apple.Terminal", roles: ["AXButton", "AXWindow"]))
        XCTAssertNoThrow(try policy.authorizeClick("com.apple.TextEdit", button: "right", roles: ["AXMenuItem"]))
    }

    func testDoubleClickRechecksTargetWhenFirstClickOpensMenu() throws {
        let policy = try AppPolicy.bundled()
        var menuIsOpen = false, inspections = 0, delivered: [Int] = []
        XCTAssertThrowsError(try clickSequence(count: 2, inspect: {
            inspections += 1
            try policy.authorizeClick("com.apple.Terminal", roles: menuIsOpen ? ["AXStaticText", "AXMenuItem"] : ["AXButton", "AXApplication"])
        }, deliver: { index in delivered.append(index); menuIsOpen = true }))
        XCTAssertEqual(inspections, 2)
        XCTAssertEqual(delivered, [1])
    }

    func testPixelClickSequenceRejectsMovedWindowBeforeNextMouseDown() throws {
        let original = WindowGeometry(id: 1, bounds: Bounds(x: 100, y: 100, width: 600, height: 400))
        let snapshot = FrameSnapshot(geometry: CaptureGeometry(x: 100, y: 100, width: 600, height: 400, scale: 1), windows: [original], pid: 42, capturedAt: 10)
        var current = original, delivered: [Int] = []
        XCTAssertThrowsError(try clickSequence(count: 2, inspect: {
            _ = try snapshot.validate(now: 11, pid: 42, windows: [current], scale: 1)
        }, deliver: { index in
            delivered.append(index)
            current = WindowGeometry(id: 1, bounds: Bounds(x: 100.1, y: 100, width: 600, height: 400))
        }))
        XCTAssertEqual(delivered, [1])
    }

    func testReadBudgetUsesMonotonicTimeAndCacheExpiresWithoutFreezingLiveState() throws {
        var now = 10.0
        let budget = OutlineBudget(clock: { now })
        XCTAssertEqual(NativeLimits.accessibilityTimeout, 0.25)
        XCTAssertTrue(budget.allowsNextCall)
        now = 17.999; XCTAssertTrue(budget.allowsNextCall)
        now = 18; XCTAssertFalse(budget.allowsNextCall)
        var reads = 0
        let cache = TimedCache<Int>(lifetime: 10)
        XCTAssertEqual(cache.value(now: 10) { reads += 1; return reads }, 1)
        XCTAssertEqual(cache.value(now: 19.9) { reads += 1; return reads }, 1)
        XCTAssertEqual(cache.value(now: 20) { reads += 1; return reads }, 2)
        XCTAssertEqual(cache.value(now: 1) { reads += 1; return reads }, 3)
    }

    func testHashCollisionsDoNotHideDistinctAccessibilityNodes() {
        let seen = EqualityBuckets<String>(hash: { _ in 1 }, equal: ==)
        XCTAssertTrue(seen.insert("first"))
        XCTAssertTrue(seen.insert("second"))
        XCTAssertFalse(seen.insert("first"))
    }

    func testMainWindowDisplayScaleAndFrameProvenance() throws {
        let ordinary = DisplayGeometry(bounds: Bounds(x: 0, y: 0, width: 1000, height: 800), scale: 1)
        let retina = DisplayGeometry(bounds: Bounds(x: 1000, y: 0, width: 1000, height: 800), scale: 2)
        let window = WindowGeometry(id: 1, bounds: Bounds(x: 100, y: 100, width: 600, height: 400))
        let background = WindowGeometry(id: 2, bounds: Bounds(x: 1000, y: 0, width: 900, height: 700))
        XCTAssertEqual(try selectMainWindow([background, window], preferredId: nil, preferredBounds: window.bounds).id, window.id)
        XCTAssertEqual(try selectMainWindow([background, window], preferredId: window.id, preferredBounds: nil).id, window.id)
        XCTAssertEqual(try screenshotScale(mainWindow: window.bounds, displays: [ordinary, retina]), 1)
        let geometry = CaptureGeometry(x: 100, y: 100, width: 600, height: 400, scale: 1)
        let saved = FrameSnapshot(geometry: geometry, windows: [window], pid: 42, capturedAt: 10)
        XCTAssertNoThrow(try saved.validate(now: 11, pid: 42, windows: [window], scale: 1))
        let moved = WindowGeometry(id: 1, bounds: Bounds(x: 101, y: 100, width: 600, height: 400))
        let resized = WindowGeometry(id: 1, bounds: Bounds(x: 100, y: 100, width: 601, height: 400))
        let shifted = WindowGeometry(id: 1, bounds: Bounds(x: 100.1, y: 100, width: 600, height: 400))
        XCTAssertThrowsError(try saved.validate(now: 11, pid: 42, windows: [moved], scale: 1))
        XCTAssertThrowsError(try saved.validate(now: 11, pid: 42, windows: [resized], scale: 1))
        XCTAssertThrowsError(try saved.validate(now: 11, pid: 42, windows: [shifted], scale: 1))
        XCTAssertThrowsError(try saved.validate(now: 11, pid: 43, windows: [window], scale: 1))
        XCTAssertThrowsError(try saved.validate(now: 11, pid: 42, windows: [window], scale: 2))
        XCTAssertThrowsError(try saved.validate(now: 10 + NativeLimits.frameLifetime, pid: 42, windows: [window], scale: 1))
    }

    func testFailedSecureClassificationNeverPermitsOrdinaryValueOrInput() throws {
        XCTAssertThrowsError(try fieldIsSecure(role: .failed, subrole: .absent, protected: .absent))
        XCTAssertThrowsError(try fieldIsSecure(role: .value("AXTextField"), subrole: .absent, protected: .failed))
        XCTAssertThrowsError(try fieldIsSecure(role: .value("AXTextField"), subrole: .failed, protected: .value(false)))
        XCTAssertFalse(try fieldIsSecure(role: .value("AXTextField"), subrole: .absent, protected: .absent))
        XCTAssertTrue(try fieldIsSecure(role: .value("AXSecureTextField"), subrole: .failed, protected: .failed))
        XCTAssertTrue(try fieldIsSecure(role: .value("AXTextField"), subrole: .value("AXSecureTextField"), protected: .absent))
        XCTAssertTrue(try fieldIsSecure(role: .value("AXTextField"), subrole: .absent, protected: .value(true)))
    }

    func testUTF8LimitsAndRecoveryRequestsDoNotAcceptAppOrInputPayloads() throws {
        func request(_ operation: String, _ args: [String: Any]) throws -> Request {
            let object = ["id": "unicode", "protocolVersion": 1, "operation": operation].merging(args) { _, new in new }
            return try Request.parse(String(decoding: JSONSerialization.data(withJSONObject: object), as: UTF8.self))
        }
        XCTAssertNoThrow(try request("type", ["app": "com.example.App", "text": String(repeating: "😀", count: 4096)]))
        XCTAssertThrowsError(try request("type", ["app": "com.example.App", "text": String(repeating: "😀", count: 4097)]))
        XCTAssertNoThrow(try request("read", ["app": "com.example.App", "query": String(repeating: "😀", count: 256)]))
        XCTAssertThrowsError(try request("read", ["app": "com.example.App", "query": String(repeating: "😀", count: 257)]))
        XCTAssertNoThrow(try request("key", ["app": "com.example.App", "key": String(repeating: "😀", count: 8)]))
        XCTAssertThrowsError(try request("key", ["app": "com.example.App", "key": String(repeating: "😀", count: 9)]))
        XCTAssertNoThrow(try request("releaseInput", [:]))
        XCTAssertThrowsError(try request("releaseInput", ["app": "com.example.App"]))
        XCTAssertThrowsError(try request("releaseInput", ["x": 12, "y": 13]))
        let current = Point(x: -200, y: 300)
        let event = recoveryMouseUp(at: current)
        XCTAssertEqual(event.point, current); XCTAssertEqual(event.button, "left"); XCTAssertFalse(event.down)
    }
}

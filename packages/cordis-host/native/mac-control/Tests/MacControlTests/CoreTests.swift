import XCTest
@testable import MacControlCore

final class CoreTests: XCTestCase {
    func testRequestsAreBoundedBeforeNativeEffects() throws {
        XCTAssertEqual(try Request.parse(#"{"protocolVersion":1,"id":"1","operation":"permissions"}"#).operation, "permissions")
        XCTAssertThrowsError(try Request.parse(#"{"protocolVersion":2,"id":"1","operation":"apps"}"#))
        XCTAssertThrowsError(try Request.parse(#"{"protocolVersion":true,"id":"1","operation":"apps"}"#))
        XCTAssertThrowsError(try Request.parse(#"{"protocolVersion":1,"id":"1","operation":"click","app":"com.example.app","x":-1,"y":0}"#))
        XCTAssertThrowsError(try Request.parse(#"{"protocolVersion":1,"id":"1","operation":"click","app":"com.example.app","x":1,"y":0,"ref":"ref_1"}"#))
        XCTAssertThrowsError(try Request.parse(#"{"protocolVersion":1,"id":"1","operation":"key","app":"com.example.app","key":"A","count":101}"#))
        XCTAssertThrowsError(try Request.parse(#"{"protocolVersion":1,"id":"1","operation":"type","app":"com.example.app","text":"x","modifiers":["unknown"]}"#))
        XCTAssertThrowsError(try Request.parse(String(repeating: " ", count: 100_001)))
    }

    func testAOneLineRequestIsReadWithoutWaitingForMoreInput() throws {
        var fds: [Int32] = [0, 0]
        XCTAssertEqual(pipe(&fds), 0)
        defer { close(fds[0]) }
        let line = Data(#"{"protocolVersion":1,"id":"1","operation":"permissions"}"#.utf8 + [10])
        line.withUnsafeBytes { _ = write(fds[1], $0.baseAddress, line.count) }
        // The writer stays open: the request must come through on its own, as it does from the host.
        let reader = BoundedLines(read: { readAvailable(fds[0]) })
        let started = Date()
        XCTAssertEqual(try reader.next(), #"{"protocolVersion":1,"id":"1","operation":"permissions"}"#)
        XCTAssertLessThan(Date().timeIntervalSince(started), 1)
        close(fds[1])
        XCTAssertNil(try reader.next())
    }

    func testOversizedStdinLineIsDiscardedBeforeParsingAndNextRequestSurvives() throws {
        var chunks = [Data(repeating: 65, count: 100_001), Data("\n{\"ok\":true}\n".utf8)]
        let reader = BoundedLines(read: { chunks.isEmpty ? nil : chunks.removeFirst() })
        XCTAssertThrowsError(try reader.next())
        XCTAssertEqual(try reader.next(), #"{"ok":true}"#)
        XCTAssertNil(try reader.next())
    }

    func testSecureFieldsNeverReturnValueOrName() {
        let secret = outlineLine(role: "AXSecureTextField", name: "private", value: "never-emit", protected: false, enabled: true, selected: false, focused: true, ref: "ref_1")
        XCTAssertEqual(secret, #"textbox secret filled focused ref_1"#)
        XCTAssertFalse(secret.contains("never-emit"))
        XCTAssertFalse(secret.contains("private"))
        XCTAssertEqual(outlineLine(role: "AXTextField", name: "hidden", value: "", protected: true, enabled: false, selected: false, focused: false, ref: "ref_2"), "textbox secret empty disabled ref_2")
    }

    func testProtectedFilledStateFallsBackWithoutReturningSecretAndNeverGuessesEmpty() throws {
        XCTAssertEqual(try secureState(characterCount: nil, readValue: { "private-value" }), "filled")
        XCTAssertEqual(try secureState(characterCount: nil, readValue: { "" }), "empty")
        XCTAssertThrowsError(try secureState(characterCount: nil, readValue: { nil }))
        XCTAssertEqual(try secureState(characterCount: 2, readValue: { XCTFail("Character count is enough"); return nil }), "filled")
    }

    func testOutlineEscapesUntrustedControlCharactersAndBoundsValues() {
        let line = outlineLine(role: "AXButton", name: "Go\nref_999", value: nil, protected: false, enabled: true, selected: true, focused: false, ref: "ref_1")
        XCTAssertEqual(line, #"button "Go ref_999" selected ref_1"#)
    }

    func testScreenshotPixelsScaleAndCropIntoGlobalPoints() throws {
        let frame = CaptureGeometry(x: -300, y: 100, width: 800, height: 600, scale: 2)
        let point = try frame.point(x: 200, y: 300)
        XCTAssertEqual(point.x, -200)
        XCTAssertEqual(point.y, 250)
        XCTAssertThrowsError(try frame.point(x: 800, y: 0))
        XCTAssertThrowsError(try frame.point(x: .infinity, y: 0))
    }

    func testOnePolicyTableDeniesAndRestrictsRegardlessOfCase() throws {
        let policy = try AppPolicy.bundled()
        XCTAssertEqual(policy.tier("app.harnessdesk.desktop"), "deny")
        XCTAssertEqual(policy.tier("com.apple.systempreferences"), "deny")
        XCTAssertEqual(policy.tier("COM.AGILEBITS.ONEPASSWORD7"), "deny")
        XCTAssertEqual(policy.tier("com.apple.Safari"), "view")
        XCTAssertEqual(policy.tier("com.apple.Terminal"), "click")
        XCTAssertEqual(policy.tier("com.apple.TextEdit"), "full")
        XCTAssertThrowsError(try policy.authorize("com.apple.Safari", operation: "click"))
        XCTAssertThrowsError(try policy.authorize("com.apple.Terminal", operation: "key"))
        XCTAssertNoThrow(try policy.authorize("com.apple.Terminal", operation: "click"))
        XCTAssertNoThrow(try policy.authorize("com.apple.Safari", operation: "read"))
    }
}

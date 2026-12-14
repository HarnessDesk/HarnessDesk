import XCTest
import CoreMedia
import CoreVideo
import VideoToolbox
@testable import MacControlCore

/// Stream mode's pure logic (docs/phone-screen.md): the fit, restore, the
/// window stack, framing, command bounds, input mapping, H.264 packaging and
/// the credit gate, plus one encode → decode round trip through VideoToolbox.
final class ScreenFitTests: XCTestCase {
    let visible = ScreenRect(x: 0, y: 25, width: 1920, height: 1055)
    func viewport(_ width: Double, _ height: Double, pixelScale: Double = 2, textScale: Double = 1) -> ScreenViewport {
        ScreenViewport(width: width, height: height, pixelScale: pixelScale, textScale: textScale)
    }

    func testTargetIsThePaneOverTextScaleWithTheTopLeftKept() {
        let window = ScreenRect(x: 100, y: 100, width: 1280, height: 800)
        XCTAssertEqual(ScreenFit.target(window: window, viewport: viewport(390, 844), visible: visible), ScreenRect(x: 100, y: 100, width: 390, height: 844))
        XCTAssertEqual(ScreenFit.target(window: window, viewport: viewport(300, 500, textScale: 1.25), visible: visible), ScreenRect(x: 100, y: 100, width: 240, height: 400))
        // Rounded, not truncated.
        XCTAssertEqual(ScreenFit.target(window: window, viewport: viewport(391, 845, textScale: 2), visible: visible).size, ScreenSize(width: 196, height: 423))
    }

    func testTargetIsClampedToTheVisibleFrameAndNudgedOntoIt() {
        let tall = ScreenFit.target(window: ScreenRect(x: 100, y: 300, width: 800, height: 600), viewport: viewport(390, 2000), visible: visible)
        XCTAssertEqual(tall, ScreenRect(x: 100, y: 25, width: 390, height: 1055))
        let offCorner = ScreenFit.target(window: ScreenRect(x: 1800, y: 900, width: 800, height: 600), viewport: viewport(390, 844), visible: visible)
        XCTAssertEqual(offCorner, ScreenRect(x: 1530, y: 236, width: 390, height: 844))
        let above = ScreenFit.target(window: ScreenRect(x: -50, y: 0, width: 800, height: 600), viewport: viewport(390, 844), visible: visible)
        XCTAssertEqual(above, ScreenRect(x: 0, y: 25, width: 390, height: 844))
    }

    func testNudgeMovesTheLeastDistance() {
        XCTAssertEqual(ScreenFit.nudge(ScreenRect(x: 10, y: 40, width: 100, height: 100), inside: visible), ScreenRect(x: 10, y: 40, width: 100, height: 100))
        XCTAssertEqual(ScreenFit.nudge(ScreenRect(x: 1900, y: 1000, width: 100, height: 100), inside: visible), ScreenRect(x: 1820, y: 980, width: 100, height: 100))
        XCTAssertEqual(ScreenFit.nudge(ScreenRect(x: 300, y: 300, width: 2500, height: 1200), inside: visible), ScreenRect(x: 0, y: 25, width: 2500, height: 1200))
    }

    func testAcceptedAllowsAnAppsSnapButNotAMinimum() {
        XCTAssertTrue(ScreenFit.accepted(target: ScreenSize(width: 390, height: 844), actual: ScreenSize(width: 400, height: 850)))
        XCTAssertTrue(ScreenFit.accepted(target: ScreenSize(width: 1000, height: 800), actual: ScreenSize(width: 1040, height: 800)))
        XCTAssertFalse(ScreenFit.accepted(target: ScreenSize(width: 240, height: 400), actual: ScreenSize(width: 320, height: 400)))
        XCTAssertFalse(ScreenFit.accepted(target: ScreenSize(width: 390, height: 844), actual: ScreenSize(width: 390, height: 600)))
    }

    func testPixelsNeverExceedThePaneAndAreEven() {
        XCTAssertEqual(ScreenFit.pixels(window: ScreenSize(width: 390, height: 844), backingScale: 2, viewport: viewport(390, 844)), PixelSize(width: 780, height: 1688))
        XCTAssertEqual(ScreenFit.pixels(window: ScreenSize(width: 390, height: 844), backingScale: 2, viewport: viewport(390, 844, pixelScale: 1)), PixelSize(width: 390, height: 844))
        // A window wider than the pane keeps its aspect inside the pane.
        XCTAssertEqual(ScreenFit.pixels(window: ScreenSize(width: 1000, height: 500), backingScale: 1, viewport: viewport(400, 800, pixelScale: 1)), PixelSize(width: 400, height: 200))
        XCTAssertEqual(ScreenFit.pixels(window: ScreenSize(width: 391, height: 845), backingScale: 1, viewport: viewport(1000, 1000)), PixelSize(width: 390, height: 844))
        // A bad backing scale counts as 1.
        XCTAssertEqual(ScreenFit.pixels(window: ScreenSize(width: 400, height: 300), backingScale: .nan, viewport: viewport(1000, 1000)), PixelSize(width: 400, height: 300))
        let huge = ScreenFit.pixels(window: ScreenSize(width: 3000, height: 2000), backingScale: 2, viewport: viewport(4096, 4096, pixelScale: 4))
        XCTAssertLessThanOrEqual(max(huge.width, huge.height), ScreenFit.maxPixelSide)
        XCTAssertLessThanOrEqual(huge.width * huge.height, ScreenFit.maxPixelArea)
        XCTAssertEqual(huge.width % 2, 0); XCTAssertEqual(huge.height % 2, 0)
        XCTAssertEqual(Double(huge.width) / Double(huge.height), 1.5, accuracy: 0.01)
    }

    func testPointsMapOntoTheCapturedFrameAndStayInside() throws {
        let frame = ScreenRect(x: 100, y: 200, width: 400, height: 800)
        let origin = try ScreenFit.point(x: 0, y: 0, on: frame)
        XCTAssertEqual(origin.x, 100); XCTAssertEqual(origin.y, 200)
        let middle = try ScreenFit.point(x: 0.5, y: 0.25, on: frame)
        XCTAssertEqual(middle.x, 300); XCTAssertEqual(middle.y, 400)
        let far = try ScreenFit.point(x: 1, y: 1, on: frame)
        XCTAssertEqual(far.x, 499.5); XCTAssertEqual(far.y, 999.5)
        for (x, y) in [(-0.01, 0.5), (0.5, 1.01), (Double.nan, 0.5), (0.5, Double.infinity)] {
            XCTAssertThrowsError(try ScreenFit.point(x: x, y: y, on: frame)) { XCTAssertEqual(($0 as? ControlFailure)?.code, ScreenCode.badInput) }
        }
    }

    func testWheelFollowsTheFingerAndIsBounded() {
        let wheel = ScreenFit.wheel(dx: 30, dy: -50)
        XCTAssertEqual(wheel.vertical, -50); XCTAssertEqual(wheel.horizontal, 30)
        XCTAssertEqual(ScreenFit.wheel(dx: 20_000, dy: -20_000).horizontal, 10_000)
        XCTAssertEqual(ScreenFit.wheel(dx: 20_000, dy: -20_000).vertical, -10_000)
        XCTAssertEqual(ScreenFit.wheel(dx: .nan, dy: .infinity).horizontal, 0)
    }

    func testDisplaysAndCocoaRects() {
        XCTAssertEqual(ScreenFit.globalRect(cocoa: ScreenRect(x: 0, y: 0, width: 1920, height: 1055), primaryHeight: 1080), visible)
        let displays = [ScreenRect(x: 0, y: 0, width: 1920, height: 1080), ScreenRect(x: 1920, y: 0, width: 2560, height: 1440)]
        XCTAssertEqual(ScreenFit.displayIndex(for: ScreenRect(x: 1800, y: 100, width: 800, height: 600), displays: displays), 1)
        XCTAssertEqual(ScreenFit.displayIndex(for: ScreenRect(x: 100, y: 100, width: 800, height: 600), displays: displays), 0)
        XCTAssertEqual(ScreenFit.displayIndex(for: ScreenRect(x: -5000, y: -5000, width: 10, height: 10), displays: displays), 0)
        XCTAssertNil(ScreenFit.displayIndex(for: ScreenRect(x: 0, y: 0, width: 10, height: 10), displays: []))
    }
}

final class ScreenRestoreTests: XCTestCase {
    let after = ScreenRect(x: 100, y: 100, width: 390, height: 844)

    func testClassifyTellsMovesFromResizes() {
        XCTAssertEqual(ScreenRestore.classify(after: after, current: after), .unchanged)
        XCTAssertEqual(ScreenRestore.classify(after: after, current: ScreenRect(x: 100.6, y: 99.5, width: 390.4, height: 844)), .unchanged)
        XCTAssertEqual(ScreenRestore.classify(after: after, current: ScreenRect(x: 300, y: 100, width: 390, height: 844)), .moved)
        XCTAssertEqual(ScreenRestore.classify(after: after, current: ScreenRect(x: 100, y: 100, width: 500, height: 844)), .resized)
        XCTAssertEqual(ScreenRestore.classify(after: after, current: ScreenRect(x: 50, y: 100, width: 440, height: 844)), .resized)
        XCTAssertEqual(ScreenRestore.classify(after: after, current: ScreenRect(x: 300, y: 100, width: 390, height: 900)), .moved)
    }

    func testOnlyAWindowStillAtItsFitIsRestored() {
        XCTAssertTrue(ScreenRestore.shouldRestore(after: after, current: after))
        XCTAssertFalse(ScreenRestore.shouldRestore(after: after, current: ScreenRect(x: 300, y: 100, width: 390, height: 844)))
        XCTAssertFalse(ScreenRestore.shouldRestore(after: after, current: ScreenRect(x: 100, y: 100, width: 600, height: 844)))
    }

    func testEveryFittedWindowIsPlannedMostRecentFirst() {
        let before = ScreenRect(x: 100, y: 100, width: 1280, height: 800)
        let first = FitRecord(pid: 42, window: 1, before: before, after: after)
        let second = FitRecord(pid: 42, window: 2, before: ScreenRect(x: 160, y: 160, width: 900, height: 700), after: ScreenRect(x: 160, y: 160, width: 390, height: 844))
        let third = FitRecord(pid: 42, window: 3, before: before, after: after)
        let now: [UInt32: ScreenRect] = [1: after, 2: ScreenRect(x: 400, y: 160, width: 390, height: 844)]
        let plan = ScreenRestore.plan([first, second, third]) { now[$0.window] }
        XCTAssertEqual(plan, [.missing(third), .leave(second), .restore(first)])
        XCTAssertEqual(ScreenRestore.plan([]) { _ in nil }, [])
    }

    func testAWindowStillAtAnyFrameItWasFittedToGoesBack() {
        // Fitted at 390, then refitted to 420 by a helper that stopped before the window moved.
        let before = ScreenRect(x: 100, y: 100, width: 1280, height: 800)
        let refit = ScreenRect(x: 100, y: 100, width: 420, height: 844)
        let fit = FitRecord(pid: 42, window: 1, before: before, after: after).adding(refit)
        XCTAssertEqual(ScreenRestore.plan([fit]) { _ in after }, [.restore(fit)])
        XCTAssertEqual(ScreenRestore.plan([fit]) { _ in refit }, [.restore(fit)])
        XCTAssertEqual(ScreenRestore.plan([fit]) { _ in ScreenRect(x: 300, y: 100, width: 390, height: 844) }, [.leave(fit)])
        XCTAssertEqual(ScreenRestore.plan([fit]) { _ in before }, [.leave(fit)], "a window already back is left alone")
    }

    func testAFitRecordKeepsTheFirstFrameAndTheLatestFourItWasFittedTo() {
        let before = ScreenRect(x: 100, y: 100, width: 1280, height: 800)
        let at = { (width: Double) in ScreenRect(x: 100, y: 100, width: width, height: 844) }
        var fit = FitRecord(pid: 42, window: 1, before: before, after: at(390))
        fit = fit.adding(at(420)).adding(at(390))
        XCTAssertEqual(fit.afters, [at(420), at(390)], "a frame fitted to again is the latest, once")
        XCTAssertEqual(fit.after, at(390))
        for width in [440.0, 460, 480] { fit = fit.adding(at(width)) }
        XCTAssertEqual(fit.afters, [at(390), at(440), at(460), at(480)])
        XCTAssertEqual(fit.before, before)
        XCTAssertEqual(ScreenLimits.fitFrames, 4)
    }

    func testRestoredMeansSomethingWentBackAndNothingWasLeft() {
        let fit = FitRecord(pid: 1, window: 1, before: after, after: after)
        XCTAssertFalse(ScreenRestore.restored([]))
        XCTAssertTrue(ScreenRestore.restored([(.restore(fit), true), (.missing(fit), false)]))
        XCTAssertFalse(ScreenRestore.restored([(.restore(fit), true), (.leave(fit), false)]))
        XCTAssertFalse(ScreenRestore.restored([(.restore(fit), false)]))
        XCTAssertFalse(ScreenRestore.restored([(.missing(fit), false)]))
    }
}

final class WindowStackTests: XCTestCase {
    func testShowPutsAWindowOnTop() {
        var stack = WindowStack()
        XCTAssertNil(stack.current)
        XCTAssertTrue(stack.show(1)); XCTAssertFalse(stack.show(1))
        XCTAssertTrue(stack.show(2)); XCTAssertEqual(stack.shown, [1, 2])
        XCTAssertTrue(stack.show(1)); XCTAssertEqual(stack.shown, [2, 1])
    }

    func testAClosedWindowReturnsToTheMostRecentStillOpenOne() {
        var stack = WindowStack()
        stack.show(1); stack.show(2); stack.show(3)
        XCTAssertEqual(stack.reconcile(open: [1, 2, 3], appWindows: [3, 2, 1]), .same)
        XCTAssertEqual(stack.reconcile(open: [1, 2], appWindows: [1, 2]), .returnTo(2))
        XCTAssertEqual(stack.reconcile(open: [1], appWindows: [1]), .returnTo(1))
        XCTAssertEqual(stack.shown, [1])
    }

    func testWithNoShownWindowLeftTheAppsFrontWindowIsFollowedThenGone() {
        var stack = WindowStack()
        stack.show(1)
        XCTAssertEqual(stack.reconcile(open: [], appWindows: [7, 8]), .follow(7))
        XCTAssertEqual(stack.current, 7)
        XCTAssertEqual(stack.reconcile(open: [], appWindows: []), .gone)
        XCTAssertNil(stack.current)
    }
}

final class SyntheticDeskSwitchTests: XCTestCase {
    private let checkout = "/Volumes/Work/HarnessDesk/packages/cordis-host/dist/native/darwin-arm64/hd-mac-control"
    private let packaged = "/Applications/HarnessDesk.app/Contents/Resources/native/mac/hd-mac-control"

    func testOnlyTheExactValueInADevelopmentBuildTurnsItOn() {
        XCTAssertTrue(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": "1"], executablePath: checkout))
        for value in ["", "0", "true", " 1", "01"] {
            XCTAssertFalse(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": value], executablePath: checkout), value)
        }
        XCTAssertFalse(syntheticDeskRequested(environment: [:], executablePath: checkout))
    }

    func testAHelperInsideAnAppBundleAlwaysDrawsTheRealDesk() {
        XCTAssertFalse(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": "1"], executablePath: packaged))
        XCTAssertFalse(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": "1"], executablePath: "/Volumes/Work/Downloads/HarnessDesk 2.app/Contents/Resources/native/mac/hd-mac-control"))
        XCTAssertFalse(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": "1"], executablePath: "/Applications/HarnessDesk.APP/contents/Resources/native/mac/hd-mac-control"), "in any case")
        XCTAssertFalse(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": "1"], executablePath: ""), "an unknown location is not a checkout")
        XCTAssertTrue(syntheticDeskRequested(environment: ["HD_SCREEN_SYNTHETIC": "1"], executablePath: "/Volumes/Work/notes.app.d/hd-mac-control"))
    }
}

/// The record of a fit is on disk before the window moves: the helper waits for the host's answer to each `fit`.
final class FitReceiptsTests: XCTestCase {
    func testAFitIsSavedOnlyWhenTheHostAnswersThatItIs() async {
        let receipts = FitReceipts(timeout: 5)
        let first = receipts.next()!, second = receipts.next()!
        XCTAssertEqual([first, second], [1, 2])
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { receipts.answer(first, saved: true) }
        let saved = await receipts.saved(first)
        XCTAssertTrue(saved)
        receipts.answer(second, saved: false)
        let refused = await receipts.saved(second)
        XCTAssertFalse(refused, "a record the host could not write moves nothing")
    }

    func testAnAnswerCountsOnceAndOnlyForAFitThatWasSent() async {
        let receipts = FitReceipts(timeout: 0.2)
        receipts.answer(1, saved: true)
        let seq = receipts.next()!
        receipts.answer(seq, saved: false)
        receipts.answer(seq, saved: true)
        let saved = await receipts.saved(seq)
        XCTAssertFalse(saved, "the first answer stands")
        let never = await receipts.saved(99)
        XCTAssertFalse(never)
    }

    func testAnUnansweredFitIsNotSavedAndALateAnswerChangesNothing() async {
        let receipts = FitReceipts(timeout: 0.05)
        let seq = receipts.next()!
        let saved = await receipts.saved(seq)
        XCTAssertFalse(saved)
        receipts.answer(seq, saved: true)
        let again = await receipts.saved(seq)
        XCTAssertFalse(again)
    }

    func testAStopRefusesEveryOpenFitAndEveryLaterOne() async {
        let receipts = FitReceipts(timeout: 5)
        let waiting = receipts.next()!, answered = receipts.next()!
        receipts.answer(answered, saved: true)
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { receipts.close() }
        let saved = await receipts.saved(waiting)
        XCTAssertFalse(saved)
        let early = await receipts.saved(answered)
        XCTAssertFalse(early, "after a stop nothing moves")
        XCTAssertNil(receipts.next())
    }
}

final class ScreenFramingTests: XCTestCase {
    func testRecordsCountTheTypeByteAndPayload() throws {
        XCTAssertEqual(try ScreenRecord.encode(.json, [0x7B, 0x7D]), [0, 0, 0, 3, 1, 0x7B, 0x7D])
        XCTAssertEqual(try ScreenRecord.encode(.video, []), [0, 0, 0, 1, 2])
        XCTAssertEqual(try ScreenRecord.encode(.video, [UInt8](repeating: 0, count: ScreenRecord.maxLength - 1)).count, 4 + ScreenRecord.maxLength)
        XCTAssertThrowsError(try ScreenRecord.encode(.video, [UInt8](repeating: 0, count: ScreenRecord.maxLength)))
    }

    func testTheDecoderReadsRecordsSplitAnywhere() throws {
        let bytes = try ScreenRecord.encode(.json, Array(#"{"id":1,"ok":true}"#.utf8)) + ScreenRecord.encode(.video, [9, 8, 7])
        let decoder = ScreenRecordDecoder()
        var records: [(UInt8, [UInt8])] = []
        for byte in bytes {
            decoder.append([byte])
            while let record = try decoder.next() { records.append((record.type, record.payload)) }
        }
        XCTAssertEqual(records.count, 2)
        XCTAssertEqual(records[0].0, 1); XCTAssertEqual(String(decoding: records[0].1, as: UTF8.self), #"{"id":1,"ok":true}"#)
        XCTAssertEqual(records[1].0, 2); XCTAssertEqual(records[1].1, [9, 8, 7])
    }

    func testTheDecoderRefusesImpossibleLengths() {
        let zero = ScreenRecordDecoder(); zero.append([0, 0, 0, 0, 1])
        XCTAssertThrowsError(try zero.next())
        let huge = ScreenRecordDecoder(); huge.append([0, 0x20, 0, 1, 2])
        XCTAssertThrowsError(try huge.next())
    }

    func testTheMediaBodyIsTheSpecsLayoutWithoutTheStreamField() throws {
        let header = MediaHeader(keyframe: true, seq: 0x0102_0304, ptsMicros: 0x0A0B_0C0D_0E0F_1011, width: 780, height: 1688)
        let bytes = header.encode()
        XCTAssertEqual(bytes.count, MediaHeader.size)
        XCTAssertEqual(bytes, [1, 1, 1, 0, 1, 2, 3, 4, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10, 0x11, 0x03, 0x0C, 0x06, 0x98])
        let decoded = try MediaHeader.decode(bytes + [0, 0, 0, 1, 0x65])
        XCTAssertEqual(decoded.header, header)
        XCTAssertEqual(decoded.accessUnit, [0, 0, 0, 1, 0x65])
        XCTAssertFalse(MediaHeader(keyframe: false, seq: 2, ptsMicros: 0, width: 2, height: 2).encode()[2] == 1)
        XCTAssertThrowsError(try MediaHeader.decode([UInt8]([2]) + Array(bytes.dropFirst())))
        XCTAssertThrowsError(try MediaHeader.decode(Array(bytes.prefix(19))))
    }
}

final class ScreenCommandTests: XCTestCase {
    func parse(_ object: [String: Any]) throws -> ScreenRequest {
        let data = try JSONSerialization.data(withJSONObject: object)
        return try parseScreenRequest(String(decoding: data, as: UTF8.self))
    }
    func refused(_ object: [String: Any], file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try parse(object), file: file, line: line) {
            XCTAssertEqual(($0 as? ControlFailure)?.code, ScreenCode.badInput, file: file, line: line)
        }
    }
    let viewport: [String: Any] = ["width": 390, "height": 844, "pixelScale": 3, "textScale": 1]

    func testEveryOpParses() throws {
        XCTAssertEqual(try parse(["id": 1, "op": "windows"]).command, .windows(icons: false))
        XCTAssertEqual(try parse(["id": 2, "op": "windows", "icons": true]).command, .windows(icons: true))
        XCTAssertEqual(try parse(["id": 3, "op": "apps"]).command, .apps)
        let start = try parse(["id": 4, "op": "start", "window": 7, "viewport": viewport])
        XCTAssertEqual(start, ScreenRequest(id: 4, command: .start(.window(7), viewport: ScreenViewport(width: 390, height: 844, pixelScale: 3, textScale: 1), fps: 30, bitrate: 2_000_000)))
        XCTAssertEqual(try parse(["id": 5, "op": "start", "window": 7, "viewport": viewport, "fps": 15, "bitrate": 500_000]).command,
                       .start(.window(7), viewport: ScreenViewport(width: 390, height: 844, pixelScale: 3, textScale: 1), fps: 15, bitrate: 500_000))
        XCTAssertEqual(try parse(["id": 6, "op": "viewport", "viewport": viewport]).command, .viewport(ScreenViewport(width: 390, height: 844, pixelScale: 3, textScale: 1)))
        XCTAssertEqual(try parse(["id": 7, "op": "credit", "n": 2]).command, .credit(2))
        XCTAssertEqual(try parse(["id": 8, "op": "keyframe"]).command, .keyframe)
        XCTAssertEqual(try parse(["id": 9, "op": "rate", "fps": 15]).command, .rate(fps: 15, bitrate: nil))
        XCTAssertEqual(try parse(["id": 10, "op": "rate", "bitrate": 1_000_000]).command, .rate(fps: nil, bitrate: 1_000_000))
        XCTAssertEqual(try parse(["id": 11, "op": "stop"]).command, .stop(restore: true))
        XCTAssertEqual(try parse(["id": 12, "op": "stop", "restore": false]).command, .stop(restore: false))
        let frame: [String: Any] = ["x": 10, "y": 20, "width": 300, "height": 400]
        let later: [String: Any] = ["x": 10, "y": 20, "width": 320, "height": 400]
        XCTAssertEqual(try parse(["id": 13, "op": "restore", "fits": [["pid": 42, "window": 3, "before": frame, "afters": [frame, later]]]]).command,
                       .restore([FitRecord(pid: 42, window: 3, before: ScreenRect(x: 10, y: 20, width: 300, height: 400),
                                           afters: [ScreenRect(x: 10, y: 20, width: 300, height: 400), ScreenRect(x: 10, y: 20, width: 320, height: 400)])]))
        XCTAssertEqual(try parse(["id": 14, "op": "input", "events": [] as [Any]]).command, .input([], lookThrough: []))
        XCTAssertEqual(try parse(["id": 18, "op": "input", "events": [] as [Any], "lookThrough": [9001, 77]]).command, .input([], lookThrough: [9001, 77]))
        XCTAssertThrowsError(try parse(["id": 19, "op": "input", "events": [] as [Any], "lookThrough": Array(1...17)]))
        XCTAssertThrowsError(try parse(["id": 20, "op": "input", "events": [] as [Any], "lookThrough": [0]]))
        XCTAssertThrowsError(try parse(["id": 21, "op": "input", "events": [] as [Any], "lookThrough": "all"]))
        XCTAssertEqual(try parse(["id": 15, "op": "recorded", "seq": 3, "saved": true]).command, .recorded(seq: 3, saved: true))
        XCTAssertEqual(try parse(["id": 16, "op": "recorded", "seq": 4, "saved": false]).command, .recorded(seq: 4, saved: false))
        XCTAssertEqual(try parse(["id": 17, "op": "release", "button": "left"]).command, .release(.left))
        XCTAssertEqual(try parse(["id": 17, "op": "release", "button": "right"]).command, .release(.right))
        // A release names the one button the session pressed: none, or both, is not a release.
        XCTAssertThrowsError(try parse(["id": 17, "op": "release"]))
        XCTAssertTrue(ScreenCommand.release(.left).replies)
    }

    func testOnlyCreditKeyframeRateAndRecordedGoUnanswered() {
        XCTAssertFalse(ScreenCommand.credit(1).replies)
        XCTAssertFalse(ScreenCommand.keyframe.replies)
        XCTAssertFalse(ScreenCommand.rate(fps: 1, bitrate: nil).replies)
        XCTAssertFalse(ScreenCommand.recorded(seq: 1, saved: true).replies)
        XCTAssertTrue(ScreenCommand.apps.replies)
        XCTAssertTrue(ScreenCommand.stop(restore: true).replies)
    }

    func testRecordedNamesOneFitAndSavedOnlyWhenTheHostSaysSo() throws {
        XCTAssertEqual(try parse(["id": 1, "op": "recorded", "seq": 9_007_199_254_740_991, "saved": true]).command, .recorded(seq: 9_007_199_254_740_991, saved: true))
        XCTAssertEqual(try parse(["id": 1, "op": "recorded", "seq": 2]).command, .recorded(seq: 2, saved: false), "no answer is not a save")
        refused(["id": 1, "op": "recorded", "saved": true])
        refused(["id": 1, "op": "recorded", "seq": 0, "saved": true])
        refused(["id": 1, "op": "recorded", "seq": 1.5, "saved": true])
        refused(["id": 1, "op": "recorded", "seq": 1, "saved": "yes"])
        refused(["id": 1, "op": "recorded", "seq": 1, "saved": 1])
    }

    func testIdsArePositiveIntegers() throws {
        for id in [0, -1, 1.5, true, "1"] as [Any] { refused(["id": id, "op": "apps"]) }
        refused(["op": "apps"])
        XCTAssertEqual(try parse(["id": 9_007_199_254_740_991, "op": "apps"]).id, 9_007_199_254_740_991)
        refused(["id": 1])
        refused(["id": 1, "op": "nope"])
        XCTAssertThrowsError(try parseScreenRequest("not json"))
        XCTAssertThrowsError(try parseScreenRequest("[1]"))
        XCTAssertThrowsError(try parseScreenRequest(#"{"id":1,"op":"apps","pad":""#.padding(toLength: ScreenLimits.lineBytes + 1, withPad: " ", startingAt: 0)))
    }

    func testAFailedLineStillYieldsItsIdForTheReply() {
        XCTAssertEqual(screenRequestId(#"{"id":12,"op":"nope"}"#), 12)
        XCTAssertNil(screenRequestId(#"{"id":0,"op":"apps"}"#))
        XCTAssertNil(screenRequestId("garbage"))
    }

    func testStartTakesExactlyOneTarget() {
        refused(["id": 1, "op": "start", "viewport": viewport])
        refused(["id": 1, "op": "start", "window": 1, "open": ["bundleId": "com.example.App"], "viewport": viewport])
        refused(["id": 1, "op": "start", "window": 0, "viewport": viewport])
        refused(["id": 1, "op": "start", "window": 1.5, "viewport": viewport])
        refused(["id": 1, "op": "start", "window": 1])
    }

    func testStartAndRateBounds() {
        for fps in [0, 61, 30.5] as [Any] { refused(["id": 1, "op": "start", "window": 1, "viewport": viewport, "fps": fps]) }
        for bitrate in [99_999, 20_000_001] as [Any] { refused(["id": 1, "op": "start", "window": 1, "viewport": viewport, "bitrate": bitrate]) }
        refused(["id": 1, "op": "rate"])
        refused(["id": 1, "op": "rate", "fps": 0])
        for n in [0, 65, 1.5] as [Any] { refused(["id": 1, "op": "credit", "n": n]) }
        refused(["id": 1, "op": "credit"])
        refused(["id": 1, "op": "stop", "restore": 1])
        refused(["id": 1, "op": "windows", "icons": "yes"])
    }

    func testViewportBounds() {
        for (key, values) in [("width", [99, 4097]), ("height", [99, 4097]), ("pixelScale", [0.5, 5]), ("textScale", [0.4, 2.1])] as [(String, [Double])] {
            for value in values {
                var bad = viewport; bad[key] = value
                refused(["id": 1, "op": "viewport", "viewport": bad])
            }
            var missing = viewport; missing[key] = nil
            refused(["id": 1, "op": "viewport", "viewport": missing])
        }
        refused(["id": 1, "op": "viewport"])
    }

    func testRestoreBounds() {
        let frame: [String: Any] = ["x": 10, "y": 20, "width": 300, "height": 400]
        let fit: [String: Any] = ["pid": 42, "window": 3, "before": frame, "afters": [frame]]
        XCTAssertNoThrow(try parse(["id": 1, "op": "restore", "fits": Array(repeating: fit, count: 256)]))
        refused(["id": 1, "op": "restore", "fits": Array(repeating: fit, count: 257)])
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "afters": [frame]]]])
        refused(["id": 1, "op": "restore", "fits": [["pid": 0, "window": 3, "before": frame, "afters": [frame]]]])
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "before": ["x": 0, "y": 0, "width": 0, "height": 10], "afters": [frame]]]])
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "before": frame, "after": frame]]]) // afters, not a single after
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "before": frame, "afters": [] as [Any]]]])
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "before": frame, "afters": Array(repeating: frame, count: 5)]]])
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "before": frame, "afters": frame]]])
        refused(["id": 1, "op": "restore", "fits": [["pid": 42, "window": 3, "before": frame, "afters": [frame, ["x": 0, "y": 0, "width": 0, "height": 10]]]]])
        refused(["id": 1, "op": "restore"])
    }
}

final class ScreenOpenTargetTests: XCTestCase {
    func testBundleIds() {
        XCTAssertTrue(validBundleId("com.example.App-2"))
        XCTAssertTrue(validBundleId(String(repeating: "a", count: 255)))
        for bad in ["", String(repeating: "a", count: 256), "com.example/app", "com example", "com.exämple", "com.example_app", "com.example\n"] {
            XCTAssertFalse(validBundleId(bad), bad)
        }
    }

    func testLinks() {
        XCTAssertNotNil(validOpenURL("https://example.com/sign-in?next=%2Fhome"))
        XCTAssertNotNil(validOpenURL("HTTP://example.com"))
        let long = "https://example.com/" + String(repeating: "a", count: 2048 - 20)
        XCTAssertEqual(long.utf8.count, 2048)
        XCTAssertNotNil(validOpenURL(long))
        for bad in ["", long + "a", "ftp://example.com", "file:///etc/hosts", "javascript:alert(1)", "https://", "https://exa mple.com",
                    "https://example.com/\t", "https://example.com/\u{7}", "example.com", "mailto:dev@example.com"] {
            XCTAssertNil(validOpenURL(bad), bad)
        }
    }

    func testOpenTakesABundleALinkOrBoth() throws {
        XCTAssertEqual(try parseOpenTarget(["bundleId": "com.example.App"]), .open(bundleId: "com.example.App", url: nil))
        XCTAssertEqual(try parseOpenTarget(["url": "https://example.com"]), .open(bundleId: nil, url: "https://example.com"))
        XCTAssertEqual(try parseOpenTarget(["bundleId": "com.example.App", "url": "https://example.com"]), .open(bundleId: "com.example.App", url: "https://example.com"))
        for bad in [[:], ["bundleId": "com/example"], ["url": "ftp://example.com"], ["bundleId": 7]] as [[String: Any]] {
            XCTAssertThrowsError(try parseOpenTarget(bad)) { XCTAssertEqual(($0 as? ControlFailure)?.code, ScreenCode.badInput) }
        }
        XCTAssertThrowsError(try parseOpenTarget("com.example.App"))
    }
}

final class ScreenInputTests: XCTestCase {
    func event(_ object: [String: Any]) throws -> ScreenInputEvent { try parseInputEvent(object) }
    func refused(_ object: [String: Any], file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try event(object), file: file, line: line) {
            XCTAssertEqual(($0 as? ControlFailure)?.code, ScreenCode.badInput, file: file, line: line)
        }
    }

    func testEveryKindParses() throws {
        XCTAssertEqual(try event(["k": "pointer", "phase": "down", "x": 0.25, "y": 1, "button": "left"]), .pointer(phase: .down, x: 0.25, y: 1, button: .left))
        XCTAssertEqual(try event(["k": "click", "x": 0, "y": 0, "button": "right"]), .click(x: 0, y: 0, button: .right, count: 1))
        XCTAssertEqual(try event(["k": "click", "x": 0, "y": 0, "button": "left", "count": 3]), .click(x: 0, y: 0, button: .left, count: 3))
        XCTAssertEqual(try event(["k": "scroll", "x": 0.5, "y": 0.5, "dy": -10_000]), .scroll(x: 0.5, y: 0.5, dx: 0, dy: -10_000))
        XCTAssertEqual(try event(["k": "text", "text": "hello"]), .text("hello"))
        XCTAssertEqual(try event(["k": "key", "key": "return"]), .key("return", modifiers: []))
        XCTAssertEqual(try event(["k": "key", "key": "a", "modifiers": ["command", "shift", "option", "control"]]), .key("a", modifiers: [.command, .shift, .option, .control]))
    }

    func testBounds() {
        refused(["k": "pointer", "phase": "drag", "x": 0, "y": 0, "button": "left"])
        refused(["k": "pointer", "phase": "down", "x": 1.01, "y": 0, "button": "left"])
        refused(["k": "pointer", "phase": "down", "x": 0, "y": 0, "button": "middle"])
        refused(["k": "pointer", "phase": "down", "x": "0", "y": 0, "button": "left"])
        refused(["k": "click", "x": 0, "y": 0, "button": "left", "count": 4])
        refused(["k": "click", "x": 0, "y": 0, "button": "left", "count": 0])
        refused(["k": "scroll", "x": 0, "y": 0, "dx": 10_001])
        refused(["k": "key", "key": String(repeating: "a", count: 33)])
        refused(["k": "key", "key": ""])
        refused(["k": "key", "key": "hyper"])
        refused(["k": "key", "key": "a", "modifiers": ["command", "command"]])
        refused(["k": "key", "key": "a", "modifiers": ["fn"]])
        refused(["k": "key", "key": "a", "modifiers": ["command", "shift", "option", "control", "command"]])
        refused(["k": "wiggle"])
        refused(["x": 0, "y": 0])
    }

    func testTextBoundsNeverEchoTheText() throws {
        XCTAssertEqual(try event(["k": "text", "text": String(repeating: "a", count: 4096)]), .text(String(repeating: "a", count: 4096)))
        for text in ["", String(repeating: "x", count: 4097), String(repeating: "é", count: 2049)] {
            XCTAssertThrowsError(try event(["k": "text", "text": text])) { error in
                let message = "\(error)"
                XCTAssertFalse(message.contains("xxxx") || message.contains("éé"))
                XCTAssertFalse(message.contains("4097") || message.contains("4098"))
            }
        }
        refused(["k": "text", "text": 5])
        XCTAssertEqual(ScreenInputEvent.text("secret-value").description, "text")
    }

    func testAnInputCallCarriesAtMost64Events() throws {
        let one: [String: Any] = ["k": "text", "text": "a"]
        let ok = try JSONSerialization.data(withJSONObject: ["id": 1, "op": "input", "events": Array(repeating: one, count: 64)])
        guard case .input(let events, _) = try parseScreenRequest(String(decoding: ok, as: UTF8.self)).command else { return XCTFail("not input") }
        XCTAssertEqual(events.count, 64)
        let over = try JSONSerialization.data(withJSONObject: ["id": 1, "op": "input", "events": Array(repeating: one, count: 65)])
        XCTAssertThrowsError(try parseScreenRequest(String(decoding: over, as: UTF8.self)))
        // One bad event refuses the whole call.
        let mixed = try JSONSerialization.data(withJSONObject: ["id": 1, "op": "input", "events": [one, ["k": "text", "text": ""]]])
        XCTAssertThrowsError(try parseScreenRequest(String(decoding: mixed, as: UTF8.self)))
    }

    func testTheRateLimitRefusesACallThatWouldPassIt() {
        var now = 100.0
        let limiter = InputRateLimiter(limit: 240, clock: { now })
        XCTAssertTrue(limiter.admit(200))
        XCTAssertFalse(limiter.admit(41))
        XCTAssertTrue(limiter.admit(40))
        XCTAssertFalse(limiter.admit(1))
        now += 0.5
        XCTAssertFalse(limiter.admit(1))
        now += 0.5
        XCTAssertTrue(limiter.admit(240))
        XCTAssertFalse(limiter.admit(1))
        now -= 5 // A clock that goes back forgets what it admitted.
        XCTAssertTrue(limiter.admit(240))
    }

    func testKeys() {
        XCTAssertEqual(screenKey("a"), ScreenKey(code: 0, character: nil))
        XCTAssertEqual(screenKey("A"), ScreenKey(code: 0, character: nil))
        XCTAssertEqual(screenKey("w"), ScreenKey(code: 13, character: nil))
        XCTAssertEqual(screenKey("return"), ScreenKey(code: 36, character: nil))
        XCTAssertEqual(screenKey("ArrowLeft"), ScreenKey(code: 123, character: nil))
        XCTAssertEqual(screenKey("F12"), ScreenKey(code: 111, character: nil))
        XCTAssertEqual(screenKey("é"), ScreenKey(code: 0, character: "é"))
        XCTAssertNil(screenKey("\u{7}"))
        XCTAssertNil(screenKey(""))
        XCTAssertNil(screenKey("hyper"))
    }

    func testKeypadInputUsesOneEventPerKey() {
        XCTAssertEqual(screenTypingChunks("7+8"), [[55], [43], [56]])
        XCTAssertEqual(screenKey("return")?.code, 36)
        XCTAssertEqual(screenTypingChunks("hello"), [Array("hello".utf16)])
    }

    func testTextChunksKeepWholeCharacters() {
        XCTAssertEqual(textChunks("hello"), [Array("hello".utf16)])
        let long = String(repeating: "a", count: 45)
        XCTAssertEqual(textChunks(long).map(\.count), [20, 20, 5])
        let family = "👨‍👩‍👧‍👦"
        XCTAssertEqual(family.utf16.count, 11)
        let chunks = textChunks(family + family + family)
        XCTAssertEqual(chunks.map(\.count), [11, 11, 11])
        XCTAssertEqual(chunks.flatMap { $0 }, Array((family + family + family).utf16))
        XCTAssertEqual(textChunks(""), [])
    }
}

final class ScreenMediaTests: XCTestCase {
    func nal(_ type: UInt8, _ body: [UInt8] = [0xAA, 0xBB]) -> [UInt8] { [type] + body }
    func avcc(_ units: [[UInt8]], lengthSize: Int = 4) -> [UInt8] {
        units.flatMap { unit -> [UInt8] in
            let length = unit.count
            let prefix: [UInt8] = lengthSize == 4 ? [UInt8(length >> 24 & 0xFF), UInt8(length >> 16 & 0xFF), UInt8(length >> 8 & 0xFF), UInt8(length & 0xFF)]
                : lengthSize == 2 ? [UInt8(length >> 8 & 0xFF), UInt8(length & 0xFF)] : [UInt8(length)]
            return prefix + unit
        }
    }
    func types(_ accessUnit: [UInt8]) throws -> [UInt8] { try H264.splitAVCC(accessUnit).map { H264.type($0) } }

    func testSplitAVCC() throws {
        XCTAssertEqual(try H264.splitAVCC(avcc([nal(0x67), nal(0x68, [1])])).map(Array.init), [nal(0x67), nal(0x68, [1])])
        XCTAssertEqual(try H264.splitAVCC(avcc([nal(0x65)], lengthSize: 2), lengthSize: 2).map(Array.init), [nal(0x65)])
        XCTAssertThrowsError(try H264.splitAVCC([0, 0, 0, 9, 1, 2]))
        XCTAssertThrowsError(try H264.splitAVCC([0, 0, 0]))
        XCTAssertThrowsError(try H264.splitAVCC([0, 0, 0, 0]))
        XCTAssertThrowsError(try H264.splitAVCC(avcc([nal(0x65)]), lengthSize: 3))
    }

    func testAKeyframeStartsWithItsParameterSetsOnce() throws {
        let sps = nal(0x67, [0x42, 0xC0, 0x1E]), pps = nal(0x68, [0xCE, 0x3C, 0x80])
        // VideoToolbox may also put the sets and a delimiter in band; the wire carries them once, first.
        let encoded = avcc([nal(0x09, [0xF0]), sps, pps, nal(0x06), nal(0x65)], lengthSize: 2)
        let unit = try H264.accessUnit(avcc: encoded, lengthSize: 2, parameterSets: [sps, pps], keyframe: true)
        XCTAssertEqual(try types(unit), [7, 8, 6, 5])
        XCTAssertEqual(Array(try H264.splitAVCC(unit)[0]), sps)
        XCTAssertTrue(H264.isKeyframe(unit))
        XCTAssertThrowsError(try H264.accessUnit(avcc: avcc([nal(0x65)]), lengthSize: 4, parameterSets: [sps], keyframe: true))
    }

    func testADeltaFrameCarriesNoParameterSets() throws {
        let unit = try H264.accessUnit(avcc: avcc([nal(0x09, [0xF0]), nal(0x41)]), lengthSize: 4, parameterSets: [nal(0x67), nal(0x68)], keyframe: false)
        XCTAssertEqual(try types(unit), [1])
        XCTAssertFalse(H264.isKeyframe(unit))
        XCTAssertThrowsError(try H264.accessUnit(avcc: avcc([nal(0x09, [0xF0])]), lengthSize: 4, parameterSets: [], keyframe: false))
    }

    func testAnnexBRoundTrip() throws {
        let units = [nal(0x67), nal(0x68), nal(0x65, [1, 2, 3])]
        let annexB = try H264.annexB(fromAVCC: avcc(units))
        XCTAssertEqual(Array(annexB.prefix(4)), [0, 0, 0, 1])
        XCTAssertEqual(H264.splitAnnexB(annexB).map(Array.init), units)
        XCTAssertEqual(H264.avcc(fromAnnexB: annexB), avcc(units))
        // Three-byte start codes, and trailing zeros before the next start code.
        XCTAssertEqual(H264.splitAnnexB([0, 0, 1, 0x67, 1, 0, 0, 0, 0, 1, 0x68, 2]).map(Array.init), [[0x67, 1], [0x68, 2]])
    }

    func testTheGateStartsWithNoCreditAndKeepsOnlyTheNewestFrame() {
        var gate = FrameGate<Int>()
        XCTAssertEqual(gate.credit, 0)
        XCTAssertNil(gate.offer(1))
        XCTAssertNil(gate.offer(2))
        XCTAssertEqual(gate.dropped, 1); XCTAssertEqual(gate.pending, 2)
        XCTAssertEqual(gate.grant(2), 2)
        XCTAssertEqual(gate.credit, 1); XCTAssertEqual(gate.encoded, 1); XCTAssertNil(gate.pending)
        XCTAssertEqual(gate.offer(3), 3)
        XCTAssertEqual(gate.credit, 0); XCTAssertEqual(gate.encoded, 2)
        XCTAssertNil(gate.offer(4))
        XCTAssertNil(gate.grant(0)); XCTAssertNil(gate.grant(-5))
        gate.refund()
        XCTAssertEqual(gate.credit, 1); XCTAssertEqual(gate.encoded, 1)
        XCTAssertEqual(gate.grant(100), 4)
        XCTAssertEqual(gate.credit, FrameGate<Int>.maxCredit - 1)
        XCTAssertTrue(gate.takeCredit())
        XCTAssertEqual(gate.credit, FrameGate<Int>.maxCredit - 2)

        var other = FrameGate<Int>()
        XCTAssertFalse(other.takeCredit())
        XCTAssertNil(other.offer(1))
        other.clearPending()
        XCTAssertNil(other.pending); XCTAssertEqual(other.dropped, 1)
        XCTAssertNil(other.grant(1))
        XCTAssertEqual(other.credit, 1)
    }

    func testKeyframesOnDemandAndEveryTenSeconds() {
        var schedule = KeyframeSchedule()
        XCTAssertTrue(schedule.due(now: 0))
        schedule.produced(keyframe: true, now: 1)
        XCTAssertFalse(schedule.due(now: 10.9))
        XCTAssertTrue(schedule.due(now: 11))
        schedule.produced(keyframe: false, now: 11)
        XCTAssertTrue(schedule.due(now: 11))
        schedule.produced(keyframe: true, now: 12)
        schedule.request()
        XCTAssertTrue(schedule.due(now: 12))
        schedule.produced(keyframe: true, now: 20)
        XCTAssertTrue(schedule.due(now: 19), "a clock that goes back asks for one")
    }

    func testOversizeHalvesTheBitrateOnTheSecondInARow() {
        var guardrail = OversizeGuard()
        XCTAssertNil(guardrail.oversize(bitrate: 2_000_000))
        XCTAssertEqual(guardrail.oversize(bitrate: 2_000_000), 1_000_000)
        XCTAssertEqual(guardrail.oversize(bitrate: 400_000), OversizeGuard.floor)
        guardrail.fit()
        XCTAssertNil(guardrail.oversize(bitrate: 2_000_000))
        XCTAssertEqual(guardrail.total, 4)
    }
}

final class ScreenCatalogTests: XCTestCase {
    func testRunningAppsComeFirstAndEachBundleOnce() {
        let running = [CatalogApp(bundleId: "com.example.Zed", name: "Zed", running: true), CatalogApp(bundleId: "com.example.Notes", name: "notes", running: true)]
        let installed = [CatalogApp(bundleId: "com.example.Atlas", name: "Atlas", running: false), CatalogApp(bundleId: "COM.example.zed", name: "Zed", running: false),
                         CatalogApp(bundleId: "com.example.Blocked", name: "Blocked", running: false), CatalogApp(bundleId: "bad id", name: "Bad", running: false)]
        let catalog = screenAppCatalog(running: running, installed: installed, neverAllowed: { $0 == "com.example.Blocked" })
        XCTAssertEqual(catalog.map(\.bundleId), ["com.example.Notes", "com.example.Zed", "com.example.Atlas"])
        XCTAssertEqual(catalog.map(\.running), [true, true, false])
        XCTAssertEqual(screenAppCatalog(running: running, installed: installed, neverAllowed: { _ in false }, limit: 1).count, 1)
    }

    func testNeverAllowedIsTheDenyTierOnly() throws {
        let policy = try AppPolicy.bundled()
        XCTAssertTrue(policy.neverAllowed("app.harnessdesk.desktop"))
        XCTAssertTrue(policy.neverAllowed("com.apple.keychainaccess"))
        XCTAssertTrue(policy.neverAllowed("com.apple.systempreferences"))
        // The agent's view-only and click-only tiers do not fence the person.
        XCTAssertFalse(policy.neverAllowed("com.apple.Safari"))
        XCTAssertFalse(policy.neverAllowed("com.example.TestPattern"))
    }
}

final class ScreenVideoTests: XCTestCase {
    func testTheSyntheticPatternRendersAtTheAskedSize() throws {
        let pattern = SyntheticPattern()
        var scene = SyntheticScene()
        scene.mark(SyntheticMark(x: 0.5, y: 0.5, kind: .click(2)))
        scene.type("hello")
        let buffer = try XCTUnwrap(pattern.render(scene, pixels: PixelSize(width: 390, height: 844), frame: 1, seconds: 0))
        XCTAssertEqual(CVPixelBufferGetWidth(buffer), 390)
        XCTAssertEqual(CVPixelBufferGetHeight(buffer), 844)
        let png = try XCTUnwrap(SyntheticPattern.iconPNG())
        XCTAssertEqual(Array(png.prefix(4)), [0x89, 0x50, 0x4E, 0x47])
        for _ in 0..<50 { scene.mark(SyntheticMark(x: 0, y: 0, kind: .move)) }
        XCTAssertEqual(scene.marks.count, 48)
        scene.type(String(repeating: "z", count: 50))
        XCTAssertEqual(scene.typed.count, 40)
    }

    func testHardwareEncodedUnitsDecodeAndHonourCreditAndKeyframes() throws { try runPipeline(allowHardware: true) }
    func testSoftwareEncodedUnitsDecodeAndHonourCreditAndKeyframes() throws { try runPipeline(allowHardware: false) }

    /// Frames → credit gate → VideoToolbox → wire access units → VideoToolbox
    /// decode. Frames are drawn larger than the stream, so the scaler runs too.
    /// Without a hardware encoder the first run takes the software path as well.
    func runPipeline(allowHardware: Bool) throws {
        let queue = DispatchQueue(label: "test.screen.video")
        let lock = NSLock()
        var records: [(header: MediaHeader, accessUnit: [UInt8])] = []
        var failures: [String] = []
        let pipeline = VideoPipeline(queue: queue, allowHardware: allowHardware, emit: { header, unit in lock.lock(); records.append((header, unit)); lock.unlock() },
                                     failure: { message in lock.lock(); failures.append(message); lock.unlock() })
        func count() -> Int { lock.lock(); defer { lock.unlock() }; return records.count }
        func waitFor(_ expected: Int) {
            let deadline = Date().addingTimeInterval(10)
            while count() < expected && Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }
            queue.sync {}
        }
        let pattern = SyntheticPattern()
        var index = 0
        func offer() throws {
            index += 1
            let buffer = try XCTUnwrap(pattern.render(SyntheticScene(), pixels: PixelSize(width: 640, height: 480), frame: index, seconds: Double(index) / 30))
            queue.sync { pipeline.offer(VideoPipeline.Frame(buffer: buffer, time: 100 + Double(index) / 30)) }
        }

        try queue.sync { try pipeline.configure(pixels: PixelSize(width: 320, height: 240)); pipeline.release() }
        for _ in 0..<3 { try offer() }
        Thread.sleep(forTimeInterval: 0.2)
        XCTAssertEqual(count(), 0, "no video before the host grants credit")

        queue.sync { pipeline.grant(2) }
        waitFor(1)
        try offer()
        waitFor(2)
        queue.sync { XCTAssertEqual(pipeline.credit, 0) }
        try offer()
        Thread.sleep(forTimeInterval: 0.2)
        XCTAssertEqual(count(), 2, "credit spent: the frame waits")

        // A keyframe asked for while a frame is pending goes out with the next credit.
        queue.sync { pipeline.requestKeyframe(); pipeline.grant(1) }
        waitFor(3)
        // With nothing pending and no new frame, the last picture is encoded again.
        queue.sync { pipeline.requestKeyframe(); pipeline.grant(1) }
        waitFor(4)
        queue.sync { pipeline.stop() }

        lock.lock(); let units = records; let failed = failures; lock.unlock()
        XCTAssertEqual(failed, [])
        XCTAssertEqual(units.count, 4)
        XCTAssertEqual(units.map(\.header.seq), [1, 2, 3, 4])
        XCTAssertEqual(units.map(\.header.keyframe), [true, false, true, true])
        for unit in units {
            XCTAssertEqual(unit.header.width, 320); XCTAssertEqual(unit.header.height, 240)
            XCTAssertEqual(H264.isKeyframe(unit.accessUnit), unit.header.keyframe)
            XCTAssertLessThan(MediaHeader.size + unit.accessUnit.count, MediaHeader.maxPayload)
        }
        XCTAssertEqual(units.map(\.header.ptsMicros), units.map(\.header.ptsMicros).sorted())
        XCTAssertEqual(Set(units.map(\.header.ptsMicros)).count, 4, "pts strictly rises, even for a repeated picture")
        XCTAssertEqual(units[0].header.ptsMicros, 0)

        let decoded = try decode(units.map(\.accessUnit))
        XCTAssertEqual(decoded.count, 4)
        for size in decoded { XCTAssertEqual(size.width, 320); XCTAssertEqual(size.height, 240) }
    }

    /// Decodes wire access units in order; the first must be a keyframe.
    func decode(_ units: [[UInt8]]) throws -> [PixelSize] {
        let first = try H264.splitAVCC(units[0])
        let sps = Array(first[0]), pps = Array(first[1])
        var format: CMVideoFormatDescription?
        let created = sps.withUnsafeBufferPointer { s in
            pps.withUnsafeBufferPointer { p in
                CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: nil, parameterSetCount: 2, parameterSetPointers: [s.baseAddress!, p.baseAddress!],
                                                                    parameterSetSizes: [sps.count, pps.count], nalUnitHeaderLength: 4, formatDescriptionOut: &format)
            }
        }
        XCTAssertEqual(created, noErr)
        let description = try XCTUnwrap(format)
        var session: VTDecompressionSession?
        XCTAssertEqual(VTDecompressionSessionCreate(allocator: nil, formatDescription: description, decoderSpecification: nil, imageBufferAttributes: nil,
                                                    outputCallback: nil, decompressionSessionOut: &session), noErr)
        let decoder = try XCTUnwrap(session)
        defer { VTDecompressionSessionInvalidate(decoder) }
        let lock = NSLock()
        var sizes: [PixelSize] = [], statuses: [OSStatus] = []
        for unit in units {
            let body = H264.avcc(try H264.splitAVCC(unit).filter { ![H264.sps, H264.pps].contains(H264.type($0)) })
            var block: CMBlockBuffer?
            XCTAssertEqual(CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: body.count, blockAllocator: kCFAllocatorDefault,
                                                              customBlockSource: nil, offsetToData: 0, dataLength: body.count, flags: kCMBlockBufferAssureMemoryNowFlag,
                                                              blockBufferOut: &block), kCMBlockBufferNoErr)
            let buffer = try XCTUnwrap(block)
            body.withUnsafeBytes { _ = CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: buffer, offsetIntoDestination: 0, dataLength: body.count) }
            var sample: CMSampleBuffer?
            var sampleSize = body.count
            XCTAssertEqual(CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: buffer, formatDescription: description, sampleCount: 1,
                                                     sampleTimingEntryCount: 0, sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &sampleSize,
                                                     sampleBufferOut: &sample), noErr)
            let status = VTDecompressionSessionDecodeFrame(decoder, sampleBuffer: try XCTUnwrap(sample), flags: [], infoFlagsOut: nil) { status, _, image, _, _ in
                lock.lock(); defer { lock.unlock() }
                statuses.append(status)
                if let image { sizes.append(PixelSize(width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image))) }
            }
            XCTAssertEqual(status, noErr)
        }
        VTDecompressionSessionWaitForAsynchronousFrames(decoder)
        lock.lock(); defer { lock.unlock() }
        XCTAssertEqual(statuses, Array(repeating: noErr, count: units.count))
        return sizes
    }
}

/// The phone's pointer as system input: what is posted for each event, and that a held button is always let go.
final class PointerDriverTests: XCTestCase {
    private let here = ScreenPoint(x: 120, y: 240), there = ScreenPoint(x: 180, y: 300)
    private func click(_ count: Int, _ button: PointerButton = .left) -> ScreenInputEvent { .click(x: 0.5, y: 0.5, button: button, count: count) }
    private func pointer(_ phase: PointerPhase, _ button: PointerButton = .left) -> ScreenInputEvent { .pointer(phase: phase, x: 0.5, y: 0.5, button: button) }
    private func presses(_ actions: [PointerAction]) -> [Int] {
        actions.compactMap { if case .press(_, _, let clicks) = $0 { return clicks } else { return nil } }
    }

    func testAClickGoesToThePointThenPressesAndReleasesThere() {
        var driver = PointerDriver()
        XCTAssertEqual(driver.actions(for: click(1), at: here, now: 10),
                       [.move(here), .press(.left, at: here, clicks: 1), .wait(milliseconds: 15), .release(.left, at: here, clicks: 1)])
        XCTAssertNil(driver.held)
        XCTAssertEqual(driver.actions(for: click(1, .right), at: there, now: 20),
                       [.move(there), .press(.right, at: there, clicks: 1), .wait(milliseconds: 15), .release(.right, at: there, clicks: 1)])
    }

    func testADoubleTapIsTwoPressesNeverThree() {
        // The phone sends a click of one for the first tap and a click of two for the second.
        var driver = PointerDriver()
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 10)), [1])
        XCTAssertEqual(presses(driver.actions(for: click(2), at: ScreenPoint(x: 124, y: 243), now: 10.3)), [2])
        XCTAssertEqual(presses(driver.actions(for: click(3), at: here, now: 10.6)), [3])
        // Two taps a little slower than the phone counts are two clicks of one: still a double click, as with a mouse.
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 20)), [1])
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 20.4)), [2])
        // A click of two that continues nothing is a whole double click.
        XCTAssertEqual(presses(driver.actions(for: click(2), at: here, now: 30)), [1, 2])
        // Too late, too far, or another button: a whole one again.
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 40)), [1])
        XCTAssertEqual(presses(driver.actions(for: click(2), at: here, now: 40 + driver.seriesGap + 0.1)), [1, 2])
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 50)), [1])
        XCTAssertEqual(presses(driver.actions(for: click(2), at: ScreenPoint(x: 120 + PointerDriver.seriesSlop + 1, y: 240), now: 50.2)), [1, 2])
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 60)), [1])
        XCTAssertEqual(presses(driver.actions(for: click(2, .right), at: here, now: 60.2)), [1, 2])
        // A press and drag in between ends the series.
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 70)), [1])
        _ = driver.actions(for: pointer(.down), at: here, now: 70.1)
        _ = driver.actions(for: pointer(.up), at: here, now: 70.2)
        XCTAssertEqual(presses(driver.actions(for: click(1), at: here, now: 70.3)), [1])
    }

    func testAPressDragsUntilItIsReleased() {
        var driver = PointerDriver()
        XCTAssertEqual(driver.actions(for: pointer(.move), at: here, now: 1), [.move(here)])
        XCTAssertEqual(driver.actions(for: pointer(.down), at: here, now: 1), [.move(here), .press(.left, at: here, clicks: 1)])
        XCTAssertEqual(driver.held?.button, .left)
        XCTAssertEqual(driver.actions(for: pointer(.move), at: there, now: 1.1), [.drag(.left, to: there)])
        XCTAssertEqual(driver.held?.point, there)
        XCTAssertEqual(driver.actions(for: pointer(.up), at: there, now: 1.2), [.release(.left, at: there, clicks: 1)])
        XCTAssertNil(driver.held)
        // A release with nothing held posts nothing.
        XCTAssertEqual(driver.actions(for: pointer(.up), at: there, now: 1.3), [])
    }

    func testAHeldButtonIsAlwaysLetGo() {
        var driver = PointerDriver()
        _ = driver.actions(for: pointer(.down), at: here, now: 1)
        _ = driver.actions(for: pointer(.move), at: there, now: 1.1)
        // Stop, Esc at the desk, a refusal, the session lost, the helper leaving: one release, where the drag was.
        XCTAssertEqual(driver.release(), [.release(.left, at: there, clicks: 1)])
        XCTAssertEqual(driver.release(), [])
        // A new press or a click while one is held lets the old one go first.
        _ = driver.actions(for: pointer(.down, .right), at: here, now: 2)
        XCTAssertEqual(driver.actions(for: pointer(.down), at: there, now: 2.1).first, .release(.right, at: here, clicks: 1))
        XCTAssertEqual(driver.actions(for: click(1), at: here, now: 2.2).first, .release(.left, at: there, clicks: 1))
        XCTAssertNil(driver.held)
    }

    func testOnlyWhatStartsAtAPointIsCheckedThere() {
        var driver = PointerDriver()
        XCTAssertEqual(driver.start(of: click(1)), .press)
        XCTAssertEqual(driver.start(of: .scroll(x: 0.5, y: 0.5, dx: 0, dy: 10)), .scroll)
        XCTAssertEqual(driver.start(of: pointer(.down)), .press)
        XCTAssertEqual(driver.start(of: pointer(.move)), .hover)
        XCTAssertNil(driver.start(of: pointer(.up)))
        XCTAssertNil(driver.start(of: .text("a")))
        XCTAssertNil(driver.start(of: .key("tab", modifiers: [])))
        // A drag belongs to the app that took the press, wherever it goes inside the window.
        _ = driver.actions(for: pointer(.down), at: here, now: 1)
        XCTAssertNil(driver.start(of: pointer(.move)))
    }

    func testScrollTravelIsNeverRoundedAway() {
        var driver = PointerDriver()
        var total: Int32 = 0, moves = 0
        for step in 0..<10 {
            for action in driver.actions(for: .scroll(x: 0.5, y: 0.5, dx: 0, dy: 0.4), at: here, now: 1 + Double(step) * 0.016) {
                if case .scroll(_, let vertical, _) = action { total += vertical }
                if case .move = action { moves += 1 }
            }
        }
        // Ten events of 0.4 points are four points, and the pointer is under the finger for each.
        XCTAssertEqual(total, 4)
        XCTAssertEqual(moves, 10)
        // Travel left over from a gesture long ended is not added to the next one.
        XCTAssertEqual(driver.actions(for: .scroll(x: 0.5, y: 0.5, dx: 0, dy: 0.7), at: here, now: 2), [.move(here)])
        XCTAssertEqual(driver.actions(for: .scroll(x: 0.5, y: 0.5, dx: 0, dy: 0.7), at: here, now: 2 + PointerDriver.scrollGap + 0.1), [.move(here)])
        XCTAssertEqual(driver.actions(for: .scroll(x: 0.5, y: 0.5, dx: -3, dy: 12.5), at: here, now: 10),
                       [.move(here), .scroll(at: here, vertical: 12, horizontal: -3)])
    }
}

/// Who a click reaches: never another app's window through the streamed one's place.
final class ScreenCoverTests: XCTestCase {
    private let app: Int32 = 500, other: Int32 = 600, host: Int32 = 700
    private let window = ScreenRect(x: 100, y: 100, width: 400, height: 600)
    private let indicator = ScreenRect(x: 0, y: 90, width: 600, height: 44)
    private func layer(_ pid: Int32, _ layer: Int, _ frame: ScreenRect, id: UInt32 = 1, alpha: Double = 1) -> ScreenLayerWindow { ScreenLayerWindow(id: id, pid: pid, layer: layer, alpha: alpha, frame: frame) }
    private func verdict(_ windows: [ScreenLayerWindow], x: Double = 200, y: Double = 200, lookThrough: Set<UInt32> = []) -> ScreenCoverVerdict {
        ScreenCover.verdict(at: ScreenPoint(x: x, y: y), pid: app, lookThrough: lookThrough, windows: windows)
    }

    func testTheStreamedAppInFrontIsClear() {
        XCTAssertEqual(verdict([layer(app, 0, window)]), .clear)
        // Its own menu or pop-up above its window, on any layer, is the app's too.
        XCTAssertEqual(verdict([layer(app, 101, ScreenRect(x: 150, y: 150, width: 200, height: 300)), layer(other, 0, window), layer(app, 0, window)]), .clear)
        // Another app's window that does not hold the point is not in the way.
        XCTAssertEqual(verdict([layer(other, 0, ScreenRect(x: 300, y: 100, width: 400, height: 600)), layer(app, 0, window)]), .clear)
    }

    func testAnotherAppsWindowOverThePointCovers() {
        let above = ScreenRect(x: 150, y: 150, width: 300, height: 300)
        XCTAssertEqual(verdict([layer(other, 0, above), layer(app, 0, window)]), .coveredByApp)
        // The same window, a point beside it.
        XCTAssertEqual(verdict([layer(other, 0, above), layer(app, 0, window)], x: 120, y: 120), .clear)
        // A system alert, the Dock or a notification cannot be raised over.
        XCTAssertEqual(verdict([layer(other, 8, above), layer(app, 0, window)]), .coveredBySystem)
        // Nothing of the app at the point at all: the desktop is not the phone's to click.
        XCTAssertEqual(verdict([layer(app, 0, window)], x: 50, y: 50), .coveredBySystem)
        XCTAssertEqual(verdict([]), .coveredBySystem)
        // An invisible window takes nothing.
        XCTAssertEqual(verdict([layer(other, 0, window, alpha: 0), layer(app, 0, window)]), .clear)
    }

    func testOnlyTheWindowTheHostNamesIsLookedThrough() {
        // The desk's indicator takes no clicks, and the host names it by its window number.
        XCTAssertEqual(verdict([layer(host, 1000, indicator, id: 41), layer(app, 0, window)], x: 200, y: 110, lookThrough: [41]), .clear)
        // Not named, it covers: nothing is looked through for being the desk app's, or for floating.
        XCTAssertEqual(verdict([layer(host, 1000, indicator, id: 41), layer(app, 0, window)], x: 200, y: 110), .coveredBySystem)
        // The desk app's own menu, popover, tooltip or always-on-top window is in the way: a click there would land on the desk.
        let menu = ScreenRect(x: 150, y: 150, width: 200, height: 300)
        XCTAssertEqual(verdict([layer(host, 101, menu, id: 42), layer(host, 1000, indicator, id: 41), layer(app, 0, window)], lookThrough: [41]), .coveredBySystem)
        XCTAssertEqual(verdict([layer(host, 3, menu, id: 43), layer(app, 0, window)], lookThrough: [41]), .coveredBySystem)
        // The desk app's ordinary window is another app's window like any other.
        XCTAssertEqual(verdict([layer(host, 0, menu, id: 44), layer(app, 0, window)], lookThrough: [41]), .coveredByApp)
    }

    func testACoveredPointIsNeverPostedAndOnlyAPressRaises() {
        for start in [PointerStart.press, .scroll, .hover] {
            for front in [true, false] {
                for raised in [true, false] {
                    // Whatever is asked of anything else, a point the window list says is covered is refused.
                    XCTAssertEqual(ScreenCover.step(.coveredBySystem, front: front, start: start, raised: raised), .refuse)
                }
            }
        }
        // Another app's ordinary window: a press raises the streamed app once, and is refused if that did not clear it.
        XCTAssertEqual(ScreenCover.step(.coveredByApp, front: true, start: .press, raised: false), .raise)
        XCTAssertEqual(ScreenCover.step(.coveredByApp, front: true, start: .press, raised: true), .refuse)
        // A press on an app that is not the front one brings it forward first, so the click presses the control.
        XCTAssertEqual(ScreenCover.step(.clear, front: false, start: .press, raised: false), .raise)
        XCTAssertEqual(ScreenCover.step(.clear, front: false, start: .press, raised: true), .post)
        XCTAssertEqual(ScreenCover.step(.clear, front: true, start: .press, raised: false), .post)
        // Moving the pointer or scrolling never raises anything: it never takes the focus at the desk.
        for start in [PointerStart.scroll, .hover] {
            XCTAssertEqual(ScreenCover.step(.clear, front: false, start: start, raised: false), .post)
            XCTAssertEqual(ScreenCover.step(.coveredByApp, front: false, start: start, raised: false), .refuse)
            XCTAssertEqual(ScreenCover.step(.coveredByApp, front: true, start: start, raised: false), .refuse)
        }
    }
}

/// The person at the desk wins the pointer.
final class DeskPointerWatchTests: XCTestCase {
    private let a = ScreenPoint(x: 100, y: 100), b = ScreenPoint(x: 300, y: 200), mouse = ScreenPoint(x: 900, y: 500)

    func testWheelBurstBeforeThePointerMoveLands() {
        var watch = DeskPointerWatch()
        XCTAssertFalse(watch.personHasIt(pointer: mouse, now: 1))
        watch.phonePut(a, now: 1)
        XCTAssertFalse(watch.personHasIt(pointer: mouse, now: 1.005))
        watch.phonePut(a, now: 1.006)
        var delayed = watch
        XCTAssertTrue(delayed.personHasIt(pointer: mouse, now: 1.035))
        XCTAssertTrue(watch.personHasIt(pointer: b, now: 1.008))
    }

    func testQuietPeriodBeginsWhenMovementIsObservedBetweenTaps() {
        var watch = DeskPointerWatch()
        watch.phonePut(a, now: 1)
        watch.observe(pointer: mouse, now: 2)
        XCTAssertTrue(watch.personHasIt(pointer: mouse, now: 2.2))
        watch.observe(pointer: b, now: 2.5)
        XCTAssertTrue(watch.personHasIt(pointer: b, now: 3.6))
        XCTAssertFalse(watch.personHasIt(pointer: b, now: 4.1))
    }

    func testThePhoneHasThePointerUntilThePersonMovesIt() {
        var watch = DeskPointerWatch()
        XCTAssertFalse(watch.personHasIt(pointer: mouse, now: 1))
        watch.phonePut(a, now: 1)
        XCTAssertFalse(watch.personHasIt(pointer: a, now: 1.1))
        // The system has not caught up with the last event yet: the pointer is still where the one before put it.
        watch.phonePut(b, now: 1.1)
        XCTAssertFalse(watch.personHasIt(pointer: a, now: 1.105))
        XCTAssertFalse(watch.personHasIt(pointer: ScreenPoint(x: 301, y: 201), now: 1.2))
        // The pointer is somewhere the phone never put it: the person moved the mouse.
        XCTAssertTrue(watch.personHasIt(pointer: mouse, now: 2))
        // While it keeps moving, and for a moment after it stops, the phone waits.
        XCTAssertTrue(watch.personHasIt(pointer: ScreenPoint(x: 950, y: 520), now: 2.5))
        XCTAssertTrue(watch.personHasIt(pointer: ScreenPoint(x: 950, y: 520), now: 2.5 + DeskPointerWatch.pause - 0.1))
        XCTAssertFalse(watch.personHasIt(pointer: ScreenPoint(x: 950, y: 520), now: 2.5 + DeskPointerWatch.pause + 0.1))
        // An old place of the phone's is not the phone's for ever.
        watch.phonePut(a, now: 10)
        watch.phonePut(b, now: 10 + DeskPointerWatch.settle + 0.1)
        XCTAssertTrue(watch.personHasIt(pointer: a, now: 10 + DeskPointerWatch.settle + 0.2))
    }

    func testThePointerGoesBackWhereItWasUnlessThePersonMovedIt() {
        var watch = DeskPointerWatch()
        XCTAssertNil(watch.restore(pointer: mouse, now: 0), "the phone never moved it")
        _ = watch.personHasIt(pointer: mouse, now: 1)
        watch.phonePut(a, now: 1)
        XCTAssertEqual(watch.restore(pointer: a, now: 5), mouse)
        // Moved by the person since: it is theirs, and stays where they left it.
        XCTAssertNil(watch.restore(pointer: ScreenPoint(x: 700, y: 700), now: 5))
        // After the person had the mouse and let go, home is where they left it.
        XCTAssertTrue(watch.personHasIt(pointer: b, now: 6))
        XCTAssertFalse(watch.personHasIt(pointer: b, now: 6 + DeskPointerWatch.pause + 0.1))
        watch.phonePut(a, now: 8)
        XCTAssertEqual(watch.restore(pointer: a, now: 9), b)
    }
}

final class ScreenFocusTests: XCTestCase {
    private let area = ScreenRect(x: 100, y: 200, width: 400, height: 800)

    func testATextFieldIsToldWithItsPlaceOnThePicture() {
        let focus = ScreenFocus.of(role: "AXTextField", subrole: nil, frame: ScreenRect(x: 140, y: 600, width: 200, height: 40), area: area)
        XCTAssertEqual(focus, ScreenFocus(text: true, secure: false, rect: ScreenRect(x: 0.1, y: 0.5, width: 0.5, height: 0.05)))
        XCTAssertEqual(focus.json["text"] as? Bool, true)
        XCTAssertEqual(focus.json["secure"] as? Bool, false)
        XCTAssertEqual((focus.json["rect"] as? [String: Any])?["y"] as? Double, 0.5)
        for role in ["AXTextArea", "AXComboBox", "AXSearchField"] {
            XCTAssertTrue(ScreenFocus.of(role: role, subrole: nil, frame: nil, area: area).text, role)
        }
        XCTAssertTrue(ScreenFocus.of(role: "AXGroup", subrole: "AXSearchField", frame: nil, area: area).text)
    }

    func testAPasswordFieldSaysSoAndNothingElseIsText() {
        XCTAssertTrue(ScreenFocus.of(role: "AXTextField", subrole: "AXSecureTextField", frame: nil, area: area).secure)
        XCTAssertTrue(ScreenFocus.of(role: "AXSecureTextField", subrole: nil, frame: nil, area: area).secure)
        for role in ["AXButton", "AXWebArea", "AXWindow", "AXStaticText", nil] as [String?] {
            XCTAssertEqual(ScreenFocus.of(role: role, subrole: nil, frame: ScreenRect(x: 140, y: 600, width: 200, height: 40), area: area), .none)
        }
        XCTAssertNil(ScreenFocus.none.json["rect"])
        XCTAssertNil(ScreenFocus.none.json["secure"])
        XCTAssertEqual(ScreenFocus.none.json["text"] as? Bool, false)
    }

    func testAFieldOutsideThePictureCarriesNoPlaceAndOnePartlyOutsideIsCut() {
        XCTAssertNil(ScreenFocus.of(role: "AXTextField", subrole: nil, frame: ScreenRect(x: 700, y: 600, width: 200, height: 40), area: area).rect)
        let cut = ScreenFocus.of(role: "AXTextField", subrole: nil, frame: ScreenRect(x: 400, y: 980, width: 200, height: 40), area: area).rect
        XCTAssertEqual(cut, ScreenRect(x: 0.75, y: 0.975, width: 0.25, height: 0.025))
    }

    // Blind review, round 28: the apps list drew letter tiles, and opening TextEdit showed its file panel.
    func testIconsNamesOneToSixtyFourBundleIds() throws {
        XCTAssertEqual(try parseScreenRequest(#"{"id":1,"op":"icons","bundleIds":["com.apple.calculator","com.apple.TextEdit"]}"#).command,
                       .icons(["com.apple.calculator", "com.apple.TextEdit"], have: [:]))
        XCTAssertThrowsError(try parseScreenRequest(#"{"id":1,"op":"icons","bundleIds":[]}"#))
        XCTAssertThrowsError(try parseScreenRequest(#"{"id":1,"op":"icons","bundleIds":["has space"]}"#))
        XCTAssertThrowsError(try parseScreenRequest(#"{"id":1,"op":"icons"}"#))
        let many = (0..<65).map { "\"com.example.app\($0)\"" }.joined(separator: ",")
        XCTAssertThrowsError(try parseScreenRequest("{\"id\":1,\"op\":\"icons\",\"bundleIds\":[\(many)]}"))
    }
    func testAnOpenOrSavePanelIsToldByAppKitsOwnName() {
        XCTAssertTrue(screenFilePanel(identifier: "open-panel"))
        XCTAssertTrue(screenFilePanel(identifier: "save-panel"))
        XCTAssertFalse(screenFilePanel(identifier: nil))
        XCTAssertFalse(screenFilePanel(identifier: "_NS:8"))
    }
    func testTheNewCommandIsTheFileMenusCommandNWhateverItIsCalled() {
        let new = ScreenMenuItem(key: "N", modifiers: 0, enabled: true)
        let open = ScreenMenuItem(key: "O", modifiers: 0, enabled: true)
        let newWindow = ScreenMenuItem(key: "N", modifiers: 1, enabled: true)
        XCTAssertEqual(screenNewCommand(in: [new, open]), 0)
        XCTAssertEqual(screenNewCommand(in: [open, newWindow, ScreenMenuItem(key: "n", modifiers: 0, enabled: true)]), 2, "⌘⇧N is another command")
        XCTAssertNil(screenNewCommand(in: [open, newWindow]), "no ⌘N: the app waits for a file")
        XCTAssertNil(screenNewCommand(in: [ScreenMenuItem(key: "N", modifiers: 0, enabled: false), open]), "disabled")
        XCTAssertNil(screenNewCommand(in: [ScreenMenuItem(key: nil, modifiers: nil, enabled: true)]))
        XCTAssertEqual(screenFileMenuIndex, 2)
    }
    /// The rule in one place: the desk never shows a file panel on its own account, and follows one the person opens.
    func testAFilePanelIsNeverTheFirstWindowAndIsFollowedWhenThePersonOpensIt() {
        XCTAssertFalse(screenShowsFilePanel(.opened), "opening an app steps past its panel")
        XCTAssertFalse(screenShowsFilePanel(.picked), "a panel is not a window a phone picks")
        XCTAssertTrue(screenShowsFilePanel(.followed), "a panel that takes the keyboard mid-session is followed like any window of the app")
        // Mid-session the panel is one more window of the app that became key: the stack follows it and comes back.
        var stack = WindowStack()
        stack.show(1)
        XCTAssertEqual(stack.reconcile(open: [1], appWindows: [1, 2]), .same)
        stack.show(2)
        XCTAssertEqual(stack.reconcile(open: [1], appWindows: [1]), .returnTo(1))
    }
    func testIconsTakesTheStampsTheHostHolds() throws {
        XCTAssertEqual(try parseScreenRequest(#"{"id":1,"op":"icons","bundleIds":["com.apple.calculator"],"have":{"com.apple.calculator":1796000000}}"#).command,
                       .icons(["com.apple.calculator"], have: ["com.apple.calculator": 1796000000]))
        XCTAssertThrowsError(try parseScreenRequest(#"{"id":1,"op":"icons","bundleIds":["com.apple.calculator"],"have":{"bad id":1}}"#))
        XCTAssertThrowsError(try parseScreenRequest(#"{"id":1,"op":"icons","bundleIds":["com.apple.calculator"],"have":{"com.apple.calculator":"x"}}"#))
    }
}

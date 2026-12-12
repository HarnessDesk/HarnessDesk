import Foundation
import CoreVideo

/// Captured frames to H.264 records: the credit gate, keyframes, the live rate,
/// the oversize guard and a monotonic clock. Every method runs on `queue`
/// (VideoToolbox's results are brought back onto it), so the state needs no lock.
public final class VideoPipeline: @unchecked Sendable {
    public struct Frame {
        public let buffer: CVPixelBuffer
        /// Seconds on a monotonic clock (capture time).
        public let time: Double
        public init(buffer: CVPixelBuffer, time: Double) { self.buffer = buffer; self.time = time }
    }
    public struct Stats: Equatable { public let encoded: Int; public let sent: Int; public let dropped: Int; public let oversize: Int; public let failed: Int }

    public let queue: DispatchQueue
    private let emit: (MediaHeader, [UInt8]) -> Void
    private let failure: (String) -> Void
    private let allowHardware: Bool
    private var gate = FrameGate<Frame>()
    private var schedule = KeyframeSchedule()
    private var oversize = OversizeGuard()
    private var encoder: H264Encoder?
    private let scaler = FrameScaler()
    public private(set) var fps = ScreenLimits.defaultFps
    public private(set) var bitrate = ScreenLimits.defaultBitrate
    private var seq: UInt32 = 0
    private var origin: Double?
    private var lastPts: Int64 = -1
    private var lastFrame: Frame?
    private var repeatOwed = false
    private var keyInFlight = false
    private var held = false
    private var heldFrame: Frame?
    private var sent = 0, failed = 0, consecutiveFailures = 0, heldDrops = 0
    private var stopped = false
    /// Bumped with every new encoder: a unit from a replaced one is never sent.
    private var generation = 0

    /// `emit` writes one record and `failure` reports a stream that cannot go
    /// on; both are called on `queue`.
    public init(queue: DispatchQueue = DispatchQueue(label: "app.harnessdesk.screen.video", qos: .userInteractive), allowHardware: Bool = true,
                emit: @escaping (MediaHeader, [UInt8]) -> Void, failure: @escaping (String) -> Void) {
        self.queue = queue; self.allowHardware = allowHardware; self.emit = emit; self.failure = failure
    }

    public var hardware: Bool { encoder?.hardware ?? false }
    public var size: PixelSize? { encoder.map { PixelSize(width: $0.width, height: $0.height) } }
    public var credit: Int { gate.credit }
    public var stats: Stats { Stats(encoded: gate.encoded, sent: sent, dropped: gate.dropped + heldDrops, oversize: oversize.total, failed: failed) }

    /// A new video size (start, viewport, a followed or resized window). The
    /// pipeline holds frames until `release()`, so the reply or event that
    /// announces the size is written first. Credit carries over.
    public func configure(pixels: PixelSize) throws {
        if let encoder, encoder.width == pixels.width, encoder.height == pixels.height {
            schedule.request(); held = true; return
        }
        encoder?.invalidate(); encoder = nil; generation += 1
        encoder = try H264Encoder(width: pixels.width, height: pixels.height, fps: fps, bitrate: bitrate, allowHardware: allowHardware)
        gate.clearPending(); lastFrame = nil; heldFrame = nil
        schedule.request(); keyInFlight = false; repeatOwed = false; held = true
    }
    public func release() {
        held = false
        if let frame = heldFrame { heldFrame = nil; offer(frame) }
    }
    public func offer(_ frame: Frame) {
        guard !stopped, encoder != nil else { return }
        if held {
            if heldFrame != nil { heldDrops += 1 }
            heldFrame = frame; return
        }
        lastFrame = frame
        if let next = gate.offer(frame) { encode(next) }
    }
    public func grant(_ n: Int) {
        if let next = gate.grant(n) { encode(next); return }
        if repeatOwed, !held, let last = lastFrame, gate.takeCredit() { repeatOwed = false; encode(last) }
    }
    /// The phone asked for a keyframe. A window that is not changing produces no
    /// new frames, so the last one is encoded again as the keyframe.
    public func requestKeyframe() {
        schedule.request()
        guard gate.pending == nil, !held else { return }
        if let last = lastFrame, gate.takeCredit() { encode(last) } else { repeatOwed = true }
    }
    public func setRate(fps: Int?, bitrate: Int?) {
        if let fps { self.fps = fps }
        if let bitrate { self.bitrate = bitrate; oversize.fit() }
        encoder?.setRate(fps: self.fps, bitrate: self.bitrate)
    }
    /// Ends encoding; frames still in the encoder are discarded.
    public func stop() {
        stopped = true
        encoder?.invalidate(); encoder = nil; generation += 1
        gate.clearPending(); lastFrame = nil; heldFrame = nil
    }

    private func encode(_ frame: Frame) {
        guard let encoder, let buffer = scaler.scale(frame.buffer, into: encoder.pixelBufferPool, width: encoder.width, height: encoder.height) else {
            gate.refund(); return
        }
        let start = origin ?? frame.time
        origin = start
        var pts = Int64(((frame.time - start) * 1_000_000).rounded())
        if pts <= lastPts { pts = lastPts + 1 }
        lastPts = pts
        let forceKey = !keyInFlight && schedule.due(now: frame.time)
        if forceKey { keyInFlight = true }
        let width = UInt16(encoder.width), height = UInt16(encoder.height), time = frame.time, generation = generation
        encoder.encode(buffer, ptsMicros: pts, keyframe: forceKey) { [weak self] result in
            guard let self else { return }
            self.queue.async { self.finish(result, generation: generation, forced: forceKey, width: width, height: height, time: time) }
        }
    }
    private func finish(_ result: EncodeResult, generation: Int, forced: Bool, width: UInt16, height: UInt16, time: Double) {
        // A size no longer shown, or a stopped stream: the credit goes back.
        guard generation == self.generation, !stopped else { gate.refund(); return }
        if forced { keyInFlight = false }
        switch result {
        case .unit(let unit):
            consecutiveFailures = 0
            if MediaHeader.size + unit.accessUnit.count > MediaHeader.maxPayload {
                gate.refund(); schedule.request()
                if let lower = oversize.oversize(bitrate: bitrate) { bitrate = lower; encoder?.setRate(fps: fps, bitrate: lower) }
                return
            }
            oversize.fit()
            if unit.keyframe { schedule.produced(keyframe: true, now: time) }
            seq &+= 1; if seq == 0 { seq = 1 }
            sent += 1
            emit(MediaHeader(keyframe: unit.keyframe, seq: seq, ptsMicros: UInt64(unit.ptsMicros), width: width, height: height), unit.accessUnit)
        case .dropped:
            gate.refund()
            if forced { schedule.request() }
        case .failed:
            gate.refund(); failed += 1; consecutiveFailures += 1
            if forced { schedule.request() }
            if consecutiveFailures == 30 { failure("The video encoder stopped producing frames.") }
        }
    }
}

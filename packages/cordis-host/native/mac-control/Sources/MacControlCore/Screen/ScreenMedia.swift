import Foundation

/// Stdout framing for stream mode: `u32be length · u8 type · payload`, where
/// `length` counts the type byte and the payload, at most 2 MiB.
public enum RecordType: UInt8 { case json = 1, video = 2 }
public enum ScreenRecord {
    public static let maxLength = 2 * 1024 * 1024
    public static func encode(_ type: RecordType, _ payload: [UInt8]) throws -> [UInt8] {
        let length = payload.count + 1
        guard length <= maxLength else { throw ControlFailure(ScreenCode.failed, "A stream record exceeds 2 MiB.") }
        var bytes: [UInt8] = []
        bytes.reserveCapacity(4 + length)
        bytes.append(contentsOf: bigEndian(UInt32(length)))
        bytes.append(type.rawValue)
        bytes.append(contentsOf: payload)
        return bytes
    }
}
/// Incremental reader for the records above (the host's side, kept here for tests and tools).
public final class ScreenRecordDecoder {
    private var buffer: [UInt8] = []
    public init() {}
    public func append(_ bytes: [UInt8]) { buffer.append(contentsOf: bytes) }
    public func next() throws -> (type: UInt8, payload: [UInt8])? {
        guard buffer.count >= 4 else { return nil }
        let length = Int(readUInt32(buffer, 0))
        guard length >= 1, length <= ScreenRecord.maxLength else { throw ControlFailure(ScreenCode.failed, "A stream record has an invalid length.") }
        guard buffer.count >= 4 + length else { return nil }
        let type = buffer[4], payload = Array(buffer[5..<(4 + length)])
        buffer.removeFirst(4 + length)
        return (type, payload)
    }
}

func bigEndian<T: FixedWidthInteger>(_ value: T) -> [UInt8] {
    withUnsafeBytes(of: value.bigEndian) { Array($0) }
}
func readUInt32(_ bytes: [UInt8], _ at: Int) -> UInt32 {
    bytes[at..<(at + 4)].reduce(0) { $0 << 8 | UInt32($1) }
}
func readUInt64(_ bytes: [UInt8], _ at: Int) -> UInt64 {
    bytes[at..<(at + 8)].reduce(0) { $0 << 8 | UInt64($1) }
}

/// The media body without its leading `stream` field: what a type-2 record carries.
public struct MediaHeader: Equatable {
    public static let size = 20
    /// The whole type-2 payload (header and access unit) stays under this.
    public static let maxPayload = 900 * 1024
    public let keyframe: Bool; public let seq: UInt32; public let ptsMicros: UInt64; public let width: UInt16; public let height: UInt16
    public let version: UInt8 = 1; public let codec: UInt8 = 1
    public init(keyframe: Bool, seq: UInt32, ptsMicros: UInt64, width: UInt16, height: UInt16) {
        self.keyframe = keyframe; self.seq = seq; self.ptsMicros = ptsMicros; self.width = width; self.height = height
    }
    public func encode() -> [UInt8] {
        [version, codec, keyframe ? 1 : 0, 0] + bigEndian(seq) + bigEndian(ptsMicros) + bigEndian(width) + bigEndian(height)
    }
    public static func decode(_ payload: [UInt8]) throws -> (header: MediaHeader, accessUnit: [UInt8]) {
        guard payload.count >= size, payload[0] == 1, payload[1] == 1, payload[3] == 0 else { throw ControlFailure(ScreenCode.failed, "Not a version-1 H.264 media body.") }
        let width = UInt16(payload[16]) << 8 | UInt16(payload[17]), height = UInt16(payload[18]) << 8 | UInt16(payload[19])
        return (MediaHeader(keyframe: payload[2] & 1 == 1, seq: readUInt32(payload, 4), ptsMicros: readUInt64(payload, 8), width: width, height: height), Array(payload[size...]))
    }
}

/// H.264 NAL handling: VideoToolbox gives length-prefixed (AVCC) units and the
/// parameter sets beside them; the wire carries 4-byte lengths with SPS and PPS
/// in front of every keyframe.
public enum H264 {
    public static let idr: UInt8 = 5, sps: UInt8 = 7, pps: UInt8 = 8, accessUnitDelimiter: UInt8 = 9
    public static func type(_ nal: ArraySlice<UInt8>) -> UInt8 { (nal.first ?? 0) & 0x1F }

    public static func splitAVCC(_ data: [UInt8], lengthSize: Int = 4) throws -> [ArraySlice<UInt8>] {
        guard [1, 2, 4].contains(lengthSize) else { throw ControlFailure(ScreenCode.failed, "Unsupported NAL length size.") }
        var units: [ArraySlice<UInt8>] = [], at = 0
        while at < data.count {
            guard at + lengthSize <= data.count else { throw ControlFailure(ScreenCode.failed, "A NAL length is truncated.") }
            let length = data[at..<(at + lengthSize)].reduce(0) { $0 << 8 | Int($1) }
            at += lengthSize
            guard length > 0, at + length <= data.count else { throw ControlFailure(ScreenCode.failed, "A NAL unit is truncated.") }
            units.append(data[at..<(at + length)]); at += length
        }
        return units
    }
    public static func splitAnnexB(_ data: [UInt8]) -> [ArraySlice<UInt8>] {
        var starts: [(at: Int, code: Int)] = [], at = 0
        while at + 3 <= data.count {
            if data[at] == 0, data[at + 1] == 0, data[at + 2] == 1 { starts.append((at, 3)); at += 3 }
            else if at + 4 <= data.count, data[at] == 0, data[at + 1] == 0, data[at + 2] == 0, data[at + 3] == 1 { starts.append((at, 4)); at += 4 }
            else { at += 1 }
        }
        return starts.indices.compactMap { index in
            let begin = starts[index].at + starts[index].code
            var end = index + 1 < starts.count ? starts[index + 1].at : data.count
            while end > begin && data[end - 1] == 0 && index + 1 < starts.count { end -= 1 }
            return end > begin ? data[begin..<end] : nil
        }
    }
    public static func avcc<S: Sequence>(_ units: S) -> [UInt8] where S.Element == ArraySlice<UInt8> {
        var bytes: [UInt8] = []
        for unit in units { bytes += bigEndian(UInt32(unit.count)); bytes += unit }
        return bytes
    }
    public static func annexB(fromAVCC data: [UInt8]) throws -> [UInt8] {
        var bytes: [UInt8] = []
        for unit in try splitAVCC(data) { bytes += [0, 0, 0, 1]; bytes += unit }
        return bytes
    }
    public static func avcc(fromAnnexB data: [UInt8]) -> [UInt8] { avcc(splitAnnexB(data)) }

    /// One wire access unit: 4-byte lengths, delimiters and in-band parameter
    /// sets dropped, and for a keyframe the current SPS and PPS first.
    public static func accessUnit(avcc data: [UInt8], lengthSize: Int, parameterSets: [[UInt8]], keyframe: Bool) throws -> [UInt8] {
        let body = try splitAVCC(data, lengthSize: lengthSize).filter { ![sps, pps, accessUnitDelimiter].contains(type($0)) }
        guard !body.isEmpty else { throw ControlFailure(ScreenCode.failed, "The encoder produced an empty access unit.") }
        var units: [ArraySlice<UInt8>] = []
        if keyframe {
            let sets = parameterSets.map { ArraySlice($0) }
            let spsUnits = sets.filter { type($0) == sps }, ppsUnits = sets.filter { type($0) == pps }
            guard !spsUnits.isEmpty, !ppsUnits.isEmpty else { throw ControlFailure(ScreenCode.failed, "A keyframe needs its SPS and PPS.") }
            units = spsUnits + ppsUnits
        }
        return avcc(units + body)
    }
    /// A wire keyframe: starts with SPS then PPS and carries an IDR slice.
    public static func isKeyframe(_ accessUnit: [UInt8]) -> Bool {
        guard let units = try? splitAVCC(accessUnit), units.count >= 3 else { return false }
        return type(units[0]) == sps && type(units[1]) == pps && units.contains { type($0) == idr }
    }
}

/// Credit-gated frames, dropped before encoding. The helper encodes only while
/// it holds credit; meanwhile it keeps just the newest captured frame, so the
/// picture is at most one frame stale and no encoded reference is ever lost.
public struct FrameGate<Frame> {
    public static var maxCredit: Int { 64 }
    public private(set) var credit = 0
    public private(set) var pending: Frame?
    public private(set) var dropped = 0
    public private(set) var encoded = 0
    public init() {}
    /// A new captured frame. Returns it when it should be encoded now (one
    /// credit taken); otherwise it replaces the pending frame.
    public mutating func offer(_ frame: Frame) -> Frame? {
        if pending != nil { dropped += 1 }
        pending = frame
        return take()
    }
    /// Credit from the host; returns the pending frame if it can go now.
    public mutating func grant(_ n: Int) -> Frame? {
        credit = min(Self.maxCredit, credit + max(0, n))
        return take()
    }
    /// Encodes a frame outside the capture path (a keyframe of the last picture)
    /// if credit allows.
    public mutating func takeCredit() -> Bool {
        guard credit > 0 else { return false }
        credit -= 1; encoded += 1; return true
    }
    /// A taken credit whose frame never reached the host (encoder drop, oversize).
    public mutating func refund() { credit = min(Self.maxCredit, credit + 1); encoded = max(0, encoded - 1) }
    /// Forget a pending frame (it belongs to a window or size no longer shown).
    public mutating func clearPending() { if pending != nil { dropped += 1 }; pending = nil }
    private mutating func take() -> Frame? {
        guard credit > 0, let frame = pending else { return nil }
        credit -= 1; encoded += 1; pending = nil
        return frame
    }
}

/// Keyframes on demand and at least every ten seconds of stream time.
public struct KeyframeSchedule {
    public static let interval = 10.0
    public private(set) var owed = true
    private var last: Double?
    public init() {}
    public mutating func request() { owed = true }
    public func due(now: Double) -> Bool {
        guard !owed, let last else { return true }
        return now - last >= Self.interval || now < last
    }
    public mutating func produced(keyframe: Bool, now: Double) {
        if keyframe { owed = false; last = now }
    }
}

/// An access unit over the cap is dropped and a keyframe asked for; two in a
/// row halve the bitrate (to the host's floor) until the host sets a new rate.
public struct OversizeGuard {
    public static let floor = 300_000
    public private(set) var consecutive = 0
    public private(set) var total = 0
    public init() {}
    /// Returns a lower bitrate to apply, or nil.
    public mutating func oversize(bitrate: Int) -> Int? {
        consecutive += 1; total += 1
        return consecutive >= 2 ? max(Self.floor, bitrate / 2) : nil
    }
    public mutating func fit() { consecutive = 0 }
}

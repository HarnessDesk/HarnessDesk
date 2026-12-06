import Foundation
import CoreMedia
import CoreVideo
import VideoToolbox

/// One wire-ready access unit (4-byte lengths, SPS and PPS first on a keyframe).
public struct EncodedUnit {
    public let accessUnit: [UInt8]; public let keyframe: Bool; public let ptsMicros: Int64
}
public enum EncodeResult {
    case unit(EncodedUnit)
    /// The encoder skipped the frame (its credit goes back; no reference is lost).
    case dropped
    case failed(OSStatus)
}

/// VideoToolbox H.264 for the phone: real time, no frame reordering, keyframes
/// forced by the caller (on demand and every ten seconds), bitrate live.
/// Hardware first, in low-latency mode where offered; software otherwise.
///
/// Every frame must come out before the next is offered: the stream's credit
/// returns only for frames the phone received, so a frame the encoder keeps
/// back can stall it. The low-latency encoder emits each frame on its own. The
/// software encoder holds several for lookahead, even in real time without
/// reordering, and ignores a maximum frame delay; any encoder but the
/// low-latency one is therefore asked to complete each frame as it is encoded.
public final class H264Encoder {
    public let width: Int, height: Int
    public private(set) var hardware = false
    public private(set) var lowLatency = false
    private var session: VTCompressionSession?

    public init(width: Int, height: Int, fps: Int, bitrate: Int, allowHardware: Bool = true) throws {
        self.width = width; self.height = height
        guard width >= 2, height >= 2, width <= 8192, height <= 8192 else { throw ControlFailure(ScreenCode.failed, "The video size is outside the encoder's bounds.") }
        // Requiring hardware makes `hardware` true to its name: VideoToolbox does
        // not report which encoder an enabled-hardware session ended up with.
        let requireHardware = kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder as String
        let enableHardware = kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder as String
        let lowLatencyKey = kVTVideoEncoderSpecification_EnableLowLatencyRateControl as String
        let software: (spec: [String: Any], hardware: Bool, lowLatency: Bool) = ([enableHardware: false], false, false)
        let attempts: [(spec: [String: Any], hardware: Bool, lowLatency: Bool)] = allowHardware
            ? [([requireHardware: true, lowLatencyKey: true], true, true), ([requireHardware: true], true, false), software]
            : [software]
        for attempt in attempts {
            var created: VTCompressionSession?
            let status = VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
                                                    encoderSpecification: attempt.spec as CFDictionary, imageBufferAttributes: nil,
                                                    compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &created)
            guard status == noErr, let created else { continue }
            session = created; hardware = attempt.hardware; lowLatency = attempt.lowLatency
            break
        }
        guard let session else { throw ControlFailure(ScreenCode.failed, "No H.264 encoder is available.") }
        set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        if !set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_ConstrainedHigh_AutoLevel) {
            set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel)
        }
        set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, NSNumber(value: KeyframeSchedule.interval))
        set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)
        set(kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)
        set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)
        setRate(fps: fps, bitrate: bitrate)
        VTCompressionSessionPrepareToEncodeFrames(session)
    }
    deinit { invalidate() }

    @discardableResult private func set(_ key: CFString, _ value: CFTypeRef?) -> Bool {
        guard let session, let value else { return false }
        return VTSessionSetProperty(session, key: key, value: value) == noErr
    }
    /// Live rate change. The one-second data-rate limit keeps bursts (keyframes)
    /// near the average.
    public func setRate(fps: Int, bitrate: Int) {
        set(kVTCompressionPropertyKey_AverageBitRate, NSNumber(value: bitrate))
        set(kVTCompressionPropertyKey_DataRateLimits, [NSNumber(value: bitrate / 8 * 3 / 2), NSNumber(value: 1)] as CFArray)
        set(kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: fps))
        set(kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: fps * Int(KeyframeSchedule.interval)))
    }
    public var pixelBufferPool: CVPixelBufferPool? { session.flatMap { VTCompressionSessionGetPixelBufferPool($0) } }

    /// `done` runs on VideoToolbox's thread.
    public func encode(_ buffer: CVPixelBuffer, ptsMicros: Int64, keyframe: Bool, done: @escaping (EncodeResult) -> Void) {
        guard let session else { done(.failed(kVTInvalidSessionErr)); return }
        let properties: CFDictionary? = keyframe ? [kVTEncodeFrameOptionKey_ForceKeyFrame as String: true] as CFDictionary : nil
        let status = VTCompressionSessionEncodeFrame(session, imageBuffer: buffer, presentationTimeStamp: CMTime(value: ptsMicros, timescale: 1_000_000),
                                                     duration: .invalid, frameProperties: properties, infoFlagsOut: nil) { status, flags, sample in
            done(H264Encoder.unit(status: status, flags: flags, sample: sample, ptsMicros: ptsMicros))
        }
        if status != noErr { done(.failed(status)); return }
        if !lowLatency { VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: CMTime(value: ptsMicros, timescale: 1_000_000)) }
    }
    static func unit(status: OSStatus, flags: VTEncodeInfoFlags, sample: CMSampleBuffer?, ptsMicros: Int64) -> EncodeResult {
        guard status == noErr else { return .failed(status) }
        guard !flags.contains(.frameDropped), let sample, CMSampleBufferDataIsReady(sample), let block = CMSampleBufferGetDataBuffer(sample),
              let format = CMSampleBufferGetFormatDescription(sample) else { return .dropped }
        var keyframe = true
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]], let first = attachments.first,
           let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool { keyframe = !notSync }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 0, length <= ScreenRecord.maxLength else { return .failed(kVTParameterErr) }
        var data = [UInt8](repeating: 0, count: length)
        guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &data) == kCMBlockBufferNoErr else { return .failed(kVTParameterErr) }
        var count = 0, lengthSize: Int32 = 4
        guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil,
                                                                 parameterSetCountOut: &count, nalUnitHeaderLengthOut: &lengthSize) == noErr else { return .failed(kVTParameterErr) }
        var sets: [[UInt8]] = []
        for index in 0..<count {
            var pointer: UnsafePointer<UInt8>?, size = 0
            if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: &pointer, parameterSetSizeOut: &size,
                                                                  parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr, let pointer, size > 0 {
                sets.append(Array(UnsafeBufferPointer(start: pointer, count: size)))
            }
        }
        guard let accessUnit = try? H264.accessUnit(avcc: data, lengthSize: Int(lengthSize), parameterSets: sets, keyframe: keyframe) else { return .failed(kVTParameterErr) }
        return .unit(EncodedUnit(accessUnit: accessUnit, keyframe: keyframe, ptsMicros: ptsMicros))
    }
    public func invalidate() {
        if let session { VTCompressionSessionInvalidate(session) }
        session = nil
    }
}

/// Scales a captured frame to the encoder's size when the two differ (a frame
/// captured just before a resize took effect).
public final class FrameScaler {
    private var session: VTPixelTransferSession?
    public init() {}
    public func scale(_ source: CVPixelBuffer, into pool: CVPixelBufferPool?, width: Int, height: Int) -> CVPixelBuffer? {
        if CVPixelBufferGetWidth(source) == width && CVPixelBufferGetHeight(source) == height { return source }
        if session == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &session) }
        guard let session, let pool else { return nil }
        var destination: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &destination) == kCVReturnSuccess, let destination,
              VTPixelTransferSessionTransferImage(session, from: source, to: destination) == noErr else { return nil }
        return destination
    }
    deinit { if let session { VTPixelTransferSessionInvalidate(session) } }
}

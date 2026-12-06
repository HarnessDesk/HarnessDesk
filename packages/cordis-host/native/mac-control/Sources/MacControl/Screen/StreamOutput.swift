import Foundation
import Darwin
import MacControlCore

/// Stream mode's stdout: framed records only. The real stdout is kept on a
/// private descriptor and fd 1 is pointed at stderr, so a stray print from any
/// framework can never corrupt the framing.
final class StreamOutput: @unchecked Sendable {
    private let fd: Int32
    private let lock = NSLock()
    private var broken = false
    /// Runs once, off the writer's thread, when the host stops reading.
    var onBroken: (() -> Void)?

    init() {
        signal(SIGPIPE, SIG_IGN)
        fflush(stdout)
        let saved = dup(STDOUT_FILENO)
        fd = saved >= 0 ? saved : STDOUT_FILENO
        if saved >= 0 { dup2(STDERR_FILENO, STDOUT_FILENO) }
    }

    func reply(_ id: Int64, _ fields: [String: Any] = [:]) {
        var object = fields
        object["id"] = id; object["ok"] = true
        json(object)
    }
    func fail(_ id: Int64?, _ failure: ControlFailure) {
        var object: [String: Any] = ["ok": false, "code": failure.code, "message": failure.description]
        if let id { object["id"] = id }
        json(object)
    }
    func event(_ name: String, _ fields: [String: Any] = [:]) {
        var object = fields
        object["event"] = name
        json(object)
    }
    func json(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
        write(.json, [UInt8](data))
    }
    func video(_ header: MediaHeader, _ accessUnit: [UInt8]) {
        write(.video, header.encode() + accessUnit)
    }
    private func write(_ type: RecordType, _ payload: [UInt8]) {
        guard let record = try? ScreenRecord.encode(type, payload) else { return }
        lock.lock(); defer { lock.unlock() }
        guard !broken else { return }
        var offset = 0
        while offset < record.count {
            let written = record.withUnsafeBytes { Darwin.write(fd, $0.baseAddress! + offset, record.count - offset) }
            if written > 0 { offset += written; continue }
            if written < 0 && errno == EINTR { continue }
            broken = true
            if let onBroken { DispatchQueue.global().async(execute: onBroken) }
            return
        }
    }
}

/// Diagnostics for a developer reading stderr: counts and states only, never
/// a typed character, a title or a link.
func streamLog(_ message: String) {
    FileHandle.standardError.write(Data(("hd-mac-control stream: " + message + "\n").utf8))
}

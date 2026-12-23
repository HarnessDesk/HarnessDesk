import Foundation
import CoreGraphics
import CoreText
import CoreVideo
import ImageIO

/// Whether stream mode draws the synthetic desk: `HD_SCREEN_SYNTHETIC=1`, and only for a helper built in a checkout.
/// The packaged app carries this same release build inside its bundle, where the variable is ignored, so a variable
/// that reaches the packaged app's helper some other way still leaves it on the real desk. A location that cannot be
/// read is not a checkout.
public func syntheticDeskRequested(environment: [String: String], executablePath: String) -> Bool {
    guard environment["HD_SCREEN_SYNTHETIC"] == "1", !executablePath.isEmpty else { return false }
    let parts = executablePath.split(separator: "/")
    // macOS volumes are usually case-insensitive: `Foo.APP/contents` is still a bundle.
    return !zip(parts, parts.dropFirst()).contains { $0.lowercased().hasSuffix(".app") && $1.lowercased() == "contents" }
}

/// What the synthetic window shows: a test pattern with a 10 % grid, colour
/// bars, a sweeping bar (so every frame differs), a frame counter and the input
/// points the phone sent, so phone and host can be checked end to end without
/// any macOS grant or real app.
public struct SyntheticMark: Equatable {
    public enum Kind: Equatable { case down, move, up, click(Int), scroll(dx: Double, dy: Double) }
    public let x: Double; public let y: Double; public let kind: Kind; public let button: PointerButton
    public init(x: Double, y: Double, kind: Kind, button: PointerButton = .left) { self.x = x; self.y = y; self.kind = kind; self.button = button }
}
public struct SyntheticScene {
    public var window: UInt32 = 1
    public var title = "Window 1"
    public var points = ScreenSize(width: 390, height: 844)
    public var marks: [SyntheticMark] = []
    public var typed = ""
    public var lastKey = ""
    /// Where the last pointer event put the pointer, 0–1 across the picture.
    public var pointer: (x: Double, y: Double)?
    /// Presses posted so far: a double tap adds two, never three.
    public var presses = 0
    /// Whether the text field has the keyboard.
    public var focused = false
    /// Whether the pattern was raised over the other app's corner window, which is then not drawn.
    public var coverBehind = false
    /// The part of the window the picture is of, 0–1 across it, when the phone zoomed; nil is all of it.
    public var region: ScreenRect?
    /// The text field, and the corner that is another app's window, 0–1 across the picture.
    public static let field = ScreenRect(x: 0.1, y: 0.8, width: 0.8, height: 0.07)
    public static let covered = ScreenRect(x: 0.8, y: 0.1, width: 0.2, height: 0.14)
    /// The desk's click-through indicator and the desk app's own menu, with their window numbers.
    public static let indicator = ScreenRect(x: 0.2, y: 0.03, width: 0.6, height: 0.05)
    public static let indicatorWindow: UInt32 = 9001
    public static let deskMenu = ScreenRect(x: 0, y: 0.3, width: 0.25, height: 0.12)
    public static let deskMenuWindow: UInt32 = 9002
    public init() {}
    public mutating func mark(_ mark: SyntheticMark) {
        marks.append(mark)
        if marks.count > 48 { marks.removeFirst(marks.count - 48) }
    }
    public mutating func type(_ text: String) {
        typed += text
        if typed.count > 40 { typed = String(typed.suffix(40)) }
    }
}

public final class SyntheticPattern {
    private var pool: CVPixelBufferPool?
    private var poolSize = PixelSize(width: 0, height: 0)
    public init() {}

    public func render(_ scene: SyntheticScene, pixels: PixelSize, frame: Int, seconds: Double) -> CVPixelBuffer? {
        if poolSize != pixels || pool == nil {
            pool = nil; poolSize = pixels
            let attributes: [String: Any] = [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: pixels.width, kCVPixelBufferHeightKey as String: pixels.height,
                kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
            ]
            CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &pool)
        }
        guard let pool else { return nil }
        var buffer: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer) == kCVReturnSuccess, let buffer else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: pixels.width, height: pixels.height, bitsPerComponent: 8,
                                      bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
        if let region = scene.region, region.width > 0, region.height > 0 {
            // The whole window drawn larger and moved so that only the region lands on the picture, as a capture of
            // that region at the display's own pixels would show it.
            let width = Double(pixels.width) / region.width, height = Double(pixels.height) / region.height
            context.translateBy(x: -region.x * width, y: -(1 - region.y - region.height) * height)
            draw(scene, in: context, width: width, height: height, frame: frame, seconds: seconds)
        } else {
            draw(scene, in: context, width: Double(pixels.width), height: Double(pixels.height), frame: frame, seconds: seconds)
        }
        return buffer
    }

    private func draw(_ scene: SyntheticScene, in context: CGContext, width: Double, height: Double, frame: Int, seconds: Double) {
        // CoreGraphics is y-up; every position below is given top-down and flipped here.
        func top(_ y: Double) -> Double { height - y }
        let unit = max(1, min(width, height) / 390)
        let background = scene.window == 1 ? CGColor(srgbRed: 0.10, green: 0.13, blue: 0.18, alpha: 1) : CGColor(srgbRed: 0.20, green: 0.11, blue: 0.24, alpha: 1)
        context.setFillColor(background); context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        // Colour bars along the top.
        let bars: [(Double, Double, Double)] = [(1, 1, 1), (1, 1, 0), (0, 1, 1), (0, 1, 0), (1, 0, 1), (1, 0, 0), (0, 0, 1), (0, 0, 0)]
        let barHeight = 24 * unit
        for (index, bar) in bars.enumerated() {
            context.setFillColor(CGColor(srgbRed: bar.0, green: bar.1, blue: bar.2, alpha: 1))
            context.fill(CGRect(x: width * Double(index) / 8, y: top(barHeight), width: width / 8 + 1, height: barHeight))
        }
        // The 10 % grid, with the 50 % lines brighter.
        for step in 1..<10 {
            let alpha = step == 5 ? 0.55 : 0.22
            context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: alpha))
            context.fill(CGRect(x: width * Double(step) / 10 - unit / 2, y: 0, width: unit, height: height - barHeight))
            context.fill(CGRect(x: 0, y: top(height * Double(step) / 10) - unit / 2, width: width, height: unit))
        }
        // A bar sweeping across every two seconds, so every frame differs.
        let sweep = (seconds.truncatingRemainder(dividingBy: 2)) / 2
        context.setFillColor(CGColor(srgbRed: 0.25, green: 0.85, blue: 0.55, alpha: 0.6))
        context.fill(CGRect(x: sweep * width - 4 * unit, y: 0, width: 8 * unit, height: 10 * unit))
        // Labels.
        let lines = [
            "HarnessDesk test pattern · \(scene.title)",
            "\(Int(scene.points.width))×\(Int(scene.points.height)) pt · \(Int(width))×\(Int(height)) px",
            "frame \(frame) · \(String(format: "%.1f", seconds)) s",
            "typed: \(scene.typed)",
            "key: \(scene.lastKey)",
            "⌘N second window · ⌘W close",
            "⌘= ⌘- resize · ⌘L lock",
            "presses: \(scene.presses)",
        ]
        for (index, line) in lines.enumerated() {
            text(line, at: CGPoint(x: 12 * unit, y: top(barHeight + 26 * unit + Double(index) * 20 * unit)), size: 13 * unit, in: context)
        }
        // The text field, and the corner that is another app's.
        func box(_ rect: ScreenRect) -> CGRect { CGRect(x: rect.x * width, y: top((rect.y + rect.height) * height), width: rect.width * width, height: rect.height * height) }
        context.setLineWidth((scene.focused ? 3 : 1) * unit)
        context.setStrokeColor(scene.focused ? CGColor(srgbRed: 0.35, green: 0.6, blue: 1, alpha: 1) : CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.6))
        context.stroke(box(SyntheticScene.field))
        text(scene.focused ? "text field (focused)" : "text field", at: CGPoint(x: SyntheticScene.field.x * width + 6 * unit, y: top((SyntheticScene.field.y + SyntheticScene.field.height) * height) + 8 * unit), size: 12 * unit, in: context)
        if !scene.coverBehind {
            context.setFillColor(CGColor(srgbRed: 0.45, green: 0.12, blue: 0.12, alpha: 0.9)); context.fill(box(SyntheticScene.covered))
            text("another app", at: CGPoint(x: SyntheticScene.covered.x * width + 4 * unit, y: top((SyntheticScene.covered.y + SyntheticScene.covered.height) * height) + 8 * unit), size: 9 * unit, in: context)
        }
        context.setFillColor(CGColor(srgbRed: 0.15, green: 0.3, blue: 0.45, alpha: 0.9)); context.fill(box(SyntheticScene.deskMenu))
        text("desk menu", at: CGPoint(x: SyntheticScene.deskMenu.x * width + 4 * unit, y: top((SyntheticScene.deskMenu.y + SyntheticScene.deskMenu.height) * height) + 8 * unit), size: 9 * unit, in: context)
        context.setLineWidth(unit); context.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.5)); context.stroke(box(SyntheticScene.indicator))
        // Input marks, oldest faintest.
        for (index, mark) in scene.marks.enumerated() {
            let alpha = 0.35 + 0.65 * Double(index + 1) / Double(scene.marks.count)
            let point = CGPoint(x: mark.x * width, y: top(mark.y * height))
            let radius = 9 * unit
            let rect = CGRect(x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2)
            context.setLineWidth(2 * unit)
            switch mark.kind {
            case .down:
                context.setFillColor(CGColor(srgbRed: 1, green: 0.25, blue: 0.25, alpha: alpha)); context.fillEllipse(in: rect)
            case .move:
                context.setFillColor(CGColor(srgbRed: 1, green: 0.85, blue: 0.2, alpha: alpha))
                context.fillEllipse(in: rect.insetBy(dx: radius * 0.6, dy: radius * 0.6))
            case .up:
                context.setStrokeColor(CGColor(srgbRed: 0.35, green: 0.6, blue: 1, alpha: alpha)); context.strokeEllipse(in: rect)
            case .click(let count):
                context.setStrokeColor(mark.button == .right ? CGColor(srgbRed: 1, green: 0.5, blue: 0.9, alpha: alpha) : CGColor(srgbRed: 0.3, green: 1, blue: 0.4, alpha: alpha))
                for ring in 0..<count { context.strokeEllipse(in: rect.insetBy(dx: -Double(ring) * 4 * unit, dy: -Double(ring) * 4 * unit)) }
            case .scroll(let dx, let dy):
                context.setStrokeColor(CGColor(srgbRed: 1, green: 0.6, blue: 0.1, alpha: alpha))
                context.move(to: point)
                context.addLine(to: CGPoint(x: point.x + dx / scene.points.width * width, y: point.y - dy / scene.points.height * height))
                context.strokePath()
                context.strokeEllipse(in: rect.insetBy(dx: radius * 0.5, dy: radius * 0.5))
            }
        }
        // The pointer, as the real desk's picture carries it.
        if let pointer = scene.pointer {
            let tip = CGPoint(x: pointer.x * width, y: top(pointer.y * height))
            context.move(to: tip)
            context.addLine(to: CGPoint(x: tip.x, y: tip.y - 16 * unit))
            context.addLine(to: CGPoint(x: tip.x + 4 * unit, y: tip.y - 12 * unit))
            context.addLine(to: CGPoint(x: tip.x + 11 * unit, y: tip.y - 11 * unit))
            context.closePath()
            context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)); context.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
            context.setLineWidth(1.5 * unit)
            context.drawPath(using: .fillStroke)
        }
    }

    private func text(_ string: String, at point: CGPoint, size: Double, in context: CGContext) {
        let font = CTFontCreateWithName("Menlo" as CFString, size, nil)
        let attributes: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font,
                                                         NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(srgbRed: 0.95, green: 0.96, blue: 0.98, alpha: 1)]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: string, attributes: attributes))
        context.textPosition = point
        CTLineDraw(line, context)
    }

    /// A 64×64 PNG for the synthetic app's icon.
    public static func iconPNG() -> Data? {
        guard let context = CGContext(data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 256, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.setFillColor(CGColor(srgbRed: 0.10, green: 0.13, blue: 0.18, alpha: 1))
        context.addPath(CGPath(roundedRect: CGRect(x: 4, y: 4, width: 56, height: 56), cornerWidth: 12, cornerHeight: 12, transform: nil)); context.fillPath()
        let bars: [(Double, Double, Double)] = [(1, 1, 0), (0, 1, 1), (0, 1, 0), (1, 0, 1)]
        for (index, bar) in bars.enumerated() {
            context.setFillColor(CGColor(srgbRed: bar.0, green: bar.1, blue: bar.2, alpha: 1))
            context.fill(CGRect(x: 12 + Double(index) * 10, y: 16, width: 10, height: 32))
        }
        guard let image = context.makeImage() else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
}

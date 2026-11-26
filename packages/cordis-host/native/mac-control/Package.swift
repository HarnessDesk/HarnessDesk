// swift-tools-version: 6.0
import PackageDescription

let package = Package(name: "MacControl", platforms: [.macOS(.v14)], products: [
    .executable(name: "hd-mac-control", targets: ["MacControl"]),
], targets: [
    .target(name: "MacCancellation"),
    .target(name: "MacControlCore", resources: [.process("Resources")]),
    .executableTarget(name: "MacControl", dependencies: ["MacControlCore", "MacCancellation"], linkerSettings: [
        .linkedFramework("AppKit"), .linkedFramework("ApplicationServices"), .linkedFramework("ScreenCaptureKit"),
    ]),
    .testTarget(name: "MacControlTests", dependencies: ["MacControlCore"]),
], swiftLanguageModes: [.v5])

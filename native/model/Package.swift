// swift-tools-version: 5.9
import PackageDescription

// The language model for the iPhone app. The Mac app compiles the same source file, see src-tauri/build.rs.
let package = Package(
    name: "KiteModel",
    platforms: [.iOS("16.4"), .macOS("13.3")],
    products: [.library(name: "KiteModel", targets: ["KiteModel"])],
    targets: [
        .target(name: "KiteModel", dependencies: ["llama"]),
        .binaryTarget(name: "llama", path: "llama.xcframework"),
    ]
)

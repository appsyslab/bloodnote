// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BloodnoteApple",
    platforms: [
        .macOS(.v15),
        .iOS(.v17)
    ],
    products: [
        .library(name: "CompanionCore", targets: ["CompanionCore"]),
        .library(name: "CompanionPersistence", targets: ["CompanionPersistence"]),
        .library(name: "CompanionSync", targets: ["CompanionSync"]),
        .executable(name: "BloodnoteApp", targets: ["BloodnoteApp"])
    ],
    targets: [
        // Pure Swift domain models, @Observable CompanionStore, and C-ABI wrapper
        // with a 1:1 CONTRACT.md pure-Swift fallback engine.
        // To link the compiled Blood static library once built:
        //   swift build -Xswiftc -DWITH_BLOOD_CORE -Xlinker ../core/dist/libcompanion_core.a
        //   (see README.md for CCompanionCore modulemap / .xcframework setup)
        .target(
            name: "CompanionCore",
            dependencies: [],
            swiftSettings: [
                .enableExperimentalFeature("StrictConcurrency")
            ]
        ),
        // Native SQLite3 WAL-mode StoragePort adapter (zero external dependencies).
        .target(
            name: "CompanionPersistence",
            dependencies: ["CompanionCore"],
            linkerSettings: [
                .linkedLibrary("sqlite3")
            ]
        ),
        // Edge transport & E2EE adapter using URLSession + CryptoKit (AES-GCM-256).
        .target(
            name: "CompanionSync",
            dependencies: ["CompanionCore"]
        ),
        // Multiplatform Apple Notes-inspired SwiftUI app target (macOS & iOS).
        .executableTarget(
            name: "BloodnoteApp",
            dependencies: [
                "CompanionCore",
                "CompanionPersistence",
                "CompanionSync"
            ]
        ),
        .testTarget(
            name: "CompanionCoreTests",
            dependencies: [
                "CompanionCore",
                "CompanionPersistence",
                "CompanionSync"
            ]
        )
    ]
)

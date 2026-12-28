// swift-tools-version: 6.0
import PackageDescription

let useBloodCore = Context.environment["BLOOD_CORE"] == "1"
let coreDistPath = "\(Context.packageDirectory)/../core/dist"

var companionCoreDeps: [Target.Dependency] = []
var companionCoreSwiftSettings: [SwiftSetting] = [
    .enableExperimentalFeature("StrictConcurrency")
]
var companionCoreLinkerSettings: [LinkerSetting] = []
var extraTargets: [Target] = []

if useBloodCore {
    extraTargets.append(
        .systemLibrary(
            name: "CCompanionCore",
            path: "Sources/CCompanionCore"
        )
    )
    companionCoreDeps.append("CCompanionCore")
    companionCoreSwiftSettings.append(.define("WITH_BLOOD_CORE"))
    companionCoreLinkerSettings.append(
        .unsafeFlags([
            "-L", coreDistPath,
            "-lcompanion_core"
        ])
    )
}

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
    targets: extraTargets + [
        // Pure Swift domain models, @Observable CompanionStore, and C-ABI wrapper
        // with a 1:1 CONTRACT.md pure-Swift fallback engine.
        // To link the compiled Blood static library:
        //   BLOOD_CORE=1 swift build --disable-sandbox
        //   BLOOD_CORE=1 swift test --disable-sandbox
        .target(
            name: "CompanionCore",
            dependencies: companionCoreDeps,
            swiftSettings: companionCoreSwiftSettings,
            linkerSettings: companionCoreLinkerSettings
        ),
        // Native SQLite3 WAL-mode + FTS5 StoragePort adapter (zero external dependencies).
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

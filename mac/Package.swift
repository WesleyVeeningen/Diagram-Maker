// swift-tools-version: 6.2
//
// The one package behind the native Mac app (docs/mac/architecture.md §3).
// Every module and its test target is declared here, up front, with exactly the
// dependencies §3.2 allows. A new target or dependency is a small PR of its own.
import PackageDescription

/// Settings shared by every target: Swift 6 language mode (package-wide below) and
/// approachable concurrency, which is `NonisolatedNonsendingByDefault` plus
/// `InferIsolatedConformances`. Libraries stay `nonisolated`; the caller decides
/// where their work runs.
let approachableConcurrency: [SwiftSetting] = [
    .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
    .enableUpcomingFeature("InferIsolatedConformances"),
]

/// Only `DMSession`, `DMAppUI` and `dmtool` are main actor by default.
let mainActorByDefault: [SwiftSetting] =
    approachableConcurrency + [.defaultIsolation(MainActor.self)]

/// One library module: its sources under `Sources/<name>`, its tests under
/// `Tests/<name>Tests`, and the dependencies §3.2 lists for it.
struct Module {
    let name: String
    let dependencies: [String]
    var mainActor = false
    /// Files in the test folder that are data, not sources (SwiftPM warns about them otherwise)
    var testExclude: [String] = []
    /// Modules only the tests use, beyond the module itself
    var testDependencies: [String] = []
    /// Products of packages outside this repository
    var external: [Target.Dependency] = []
}

let modules: [Module] = [
    Module(name: "DMCore", dependencies: []),
    Module(name: "DMSpec", dependencies: ["DMCore"], testExclude: ["schema.lock"]),
    Module(name: "DMCalc", dependencies: ["DMCore", "DMSpec"]),
    Module(name: "DMShowMe", dependencies: ["DMSpec"]),
    Module(
        name: "DMCompiler", dependencies: ["DMCore", "DMSpec", "DMCalc", "DMShowMe"],
        // The assemble goldens run the compiler's SQL on the real engine; DMCompiler itself never imports it
        testDependencies: ["DMQuery"]),
    Module(name: "DMQuery", dependencies: ["DMCore", "DMSpec", "CDuckDB"]),
    // PostgresNIO is the one package from outside, and only DMPostgres may import it
    Module(
        name: "DMPostgres", dependencies: ["DMSpec", "DMQuery"],
        external: [.product(name: "PostgresNIO", package: "postgres-nio")]),
    Module(name: "DMRender", dependencies: ["DMCore", "DMSpec", "DMCompiler"]),
    Module(name: "DMRenderMetal", dependencies: ["DMRender"]),
    Module(name: "DMDashboard", dependencies: ["DMSpec", "DMCompiler"]),
    Module(name: "DMStories", dependencies: ["DMSpec"]),
    Module(name: "DMWorkbook", dependencies: ["DMCore", "DMSpec"]),
    Module(name: "DMExport", dependencies: ["DMRender", "DMCompiler"]),
    Module(
        name: "DMSession",
        dependencies: [
            "DMCore", "DMSpec", "DMCalc", "DMShowMe", "DMCompiler", "DMQuery", "DMPostgres",
            "DMRender", "DMDashboard", "DMStories", "DMWorkbook", "DMExport",
        ],
        mainActor: true),
    Module(name: "DMPreview", dependencies: ["DMWorkbook", "DMSession", "DMExport"]),
    Module(
        name: "DMAppUI",
        dependencies: [
            "DMCore", "DMSpec", "DMCalc", "DMShowMe", "DMCompiler", "DMQuery", "DMPostgres",
            "DMRender", "DMRenderMetal", "DMDashboard", "DMStories", "DMWorkbook", "DMExport",
            "DMSession", "DMPreview",
        ],
        mainActor: true,
        // The committed view snapshots are images the tests read, not sources
        testExclude: ["__Snapshots__"]),
]

func settings(mainActor: Bool) -> [SwiftSetting] {
    mainActor ? mainActorByDefault : approachableConcurrency
}

let libraryTargets: [Target] = modules.flatMap { module -> [Target] in
    [
        .target(
            name: module.name,
            dependencies: module.dependencies.map { .byName(name: $0) } + module.external,
            swiftSettings: settings(mainActor: module.mainActor)),
        .testTarget(
            name: "\(module.name)Tests",
            dependencies: ([module.name] + module.testDependencies).map { .byName(name: $0) },
            exclude: module.testExclude,
            swiftSettings: settings(mainActor: module.mainActor)),
    ]
}

let package = Package(
    name: "DiagramMaker",
    platforms: [.macOS(.v15)],
    products: modules.map { .library(name: $0.name, targets: [$0.name]) }
        + [.executable(name: "dmtool", targets: ["dmtool"])],
    dependencies: [
        // The Postgres driver behind DMPostgres (docs/mac/architecture.md §6.3)
        .package(url: "https://github.com/vapor/postgres-nio.git", from: "1.33.0")
    ],
    targets: libraryTargets + [
        // The official DuckDB library, wrapped by Scripts/fetch-duckdb.sh (run it once before
        // building). No DuckDB source is compiled (docs/mac/architecture.md §6.1).
        .binaryTarget(name: "CDuckDB", path: "Vendor/DuckDB.xcframework"),
        .executableTarget(
            name: "dmtool",
            dependencies: ["DMSession", "DMExport"],
            swiftSettings: mainActorByDefault),
        .testTarget(
            name: "dmtoolTests",
            dependencies: ["dmtool"],
            swiftSettings: mainActorByDefault),
        // The slice-1 definition of done (#89), through the real document and session with no
        // window: it needs the app's UI module, so it is not any one module's test target
        .testTarget(
            name: "DMEndToEndTests",
            dependencies: ["DMAppUI", "DMSession", "DMRender", "DMCompiler", "DMSpec", "DMCore"],
            swiftSettings: mainActorByDefault),
    ],
    swiftLanguageModes: [.v6]
)

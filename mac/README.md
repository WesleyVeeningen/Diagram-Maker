# Diagram Maker for Mac

The native macOS app, written in Swift. The plan is in [`docs/mac/architecture.md`](../docs/mac/architecture.md).

## Layout

- `Package.swift`: the one SwiftPM package. Every module and its test target is declared here, with only the dependencies the plan allows (§3.2). A new target or dependency is a small PR of its own.
- `Sources/DM…/`, `Tests/DM…Tests/`: one folder per module, plus `dmtool`, the command-line tool.
- `App/`: `main.swift`, `Info.plist` and entitlements for the app bundle.
- `project.yml`: the XcodeGen spec. It wraps the package into the `DiagramMaker` app. The `.xcodeproj` is generated and git-ignored.
- `Scripts/`: `make-project.sh`, `test-all.sh` and `fetch-duckdb.sh`.
- `Vendor/`: git-ignored. `fetch-duckdb.sh` builds `Vendor/DuckDB.xcframework` there, the binary target `CDuckDB`. Run it once before `swift build` (`test-all.sh` does).

Swift 6 language mode and approachable concurrency are on everywhere. Only `DMSession`, `DMAppUI` and `dmtool` are main actor by default. Tests use Swift Testing, never XCTest.

## Commands

Run them from `mac/`:

```sh
swift build
swift test
swift format lint --strict --recursive Package.swift Sources Tests
Scripts/make-project.sh        # generate DiagramMaker.xcodeproj
Scripts/test-all.sh            # everything CI runs
```

## The headless rule

Nothing here may open a window, activate the app or call `open`. Tests go through `swift test`, with no XCUITest, and snapshots render offscreen. Builds run with signing off. A test checks that no window is visible and the frontmost app did not change while the suite ran.

## CI

`.github/workflows/mac.yml` runs on changes to `mac/**`, `fixtures/**`, `src/spec/**` and itself: format lint, `swift build`, `swift test`, then XcodeGen and `xcodebuild build`.

| Pinned          | Value                                                                  |
| --------------- | ---------------------------------------------------------------------- |
| Runner label    | `xcode-27` (macOS 27 arm64 image, Xcode 27 generally available)        |
| Xcode           | 27.1 (27A9275), selected with `xcode-select`                           |
| XcodeGen        | 2.46.0, downloaded from its release page in CI                         |
| Swift tools     | `swift-tools-version: 6.2`, the lowest that has `defaultIsolation`     |
| DuckDB          | v2.0.1 official `duckdb-shared-libs-osx-universal`, SHA-256 in `Scripts/fetch-duckdb.sh` |
| Metal on runner | yes, `Apple Paravirtual device`                                        |

`Scripts/metal-probe.swift` prints a `METAL:` line in its own CI step. Local result: `Apple M4`. Hosted runner result: `Apple Paravirtual device` (the virtual GPU of GitHub's macOS VMs), so Metal tests can run in CI. Its output can differ from a real GPU's, so Metal-vs-Core Graphics parity tests compare within a tolerance (§7.1).

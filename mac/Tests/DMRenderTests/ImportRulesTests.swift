import Foundation
import Testing

/// The module rules of docs/mac/architecture.md §7: the scene builder and the formats are pure
/// (Foundation and the core modules), and only the backend touches Core Graphics and Core
/// Text. Nothing in the renderer imports AppKit, so a scene draws with no window.
@Suite struct ImportRulesTests {
    static let sources: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<2 { url.deleteLastPathComponent() }  // DMRenderTests, Tests
        url.deleteLastPathComponent()  // mac
        return url.appending(path: "Sources/DMRender")
    }()

    static func imports(in folder: String) throws -> [String: Set<String>] {
        let root = Self.sources.appending(path: folder)
        let names = try FileManager.default.contentsOfDirectory(atPath: root.path).filter {
            $0.hasSuffix(".swift")
        }
        var out: [String: Set<String>] = [:]
        for name in names {
            let text = try String(contentsOf: root.appending(path: name), encoding: .utf8)
            out[folder + "/" + name] = Set(
                text.split(separator: "\n").compactMap { line -> String? in
                    line.hasPrefix("import ") ? String(line.dropFirst(7)) : nil
                })
        }
        return out
    }

    @Test func `the scene, scales and formats import only Foundation and the core modules`() throws
    {
        let allowed: Set<String> = ["Foundation", "DMCore", "DMSpec"]
        for folder in ["Scene", "Scales", "Format", "Fixtures"] {
            for (file, imports) in try Self.imports(in: folder) {
                #expect(
                    imports.isSubset(of: allowed), "\(file) imports \(imports.subtracting(allowed))"
                )
            }
        }
    }

    @Test func `the backend imports Core Graphics and Core Text, never AppKit`() throws {
        let allowed: Set<String> = ["Foundation", "CoreGraphics", "CoreText", "Synchronization"]
        let all = try Self.imports(in: "Backend")
        #expect(all.values.contains { $0.contains("CoreGraphics") })
        #expect(all.values.contains { $0.contains("CoreText") })
        for (file, imports) in all {
            #expect(
                imports.isSubset(of: allowed), "\(file) imports \(imports.subtracting(allowed))")
            #expect(!imports.contains("AppKit") && !imports.contains("SwiftUI"))
        }
    }
}

import Foundation
import Testing

/// DMCore, DMSpec and DMWorkbook run headless and on their own: no module that draws a window
/// is imported, so none of them can ever open one.
@Suite struct ModuleRulesTests {
    @Test(arguments: ["DMCore", "DMSpec", "DMWorkbook"])
    func `a model module imports no UI framework`(module: String) throws {
        let folder = Fixtures.root.appending(path: "mac/Sources/\(module)")
        let enumerator = try #require(FileManager.default.enumerator(atPath: folder.path))
        var checked = 0
        for case let path as String in enumerator where path.hasSuffix(".swift") {
            let code = try String(contentsOf: folder.appending(path: path), encoding: .utf8)
            for line in code.split(separator: "\n")
            where line.hasPrefix("import ") || line.hasPrefix("@_exported import ") {
                let imported = line.split(separator: " ").last.map(String.init) ?? ""
                #expect(
                    !["AppKit", "SwiftUI", "UIKit", "WebKit", "Cocoa"].contains(imported),
                    "\(module)/\(path) imports \(imported)")
            }
            checked += 1
        }
        #expect(checked > 0)
    }

    @Test(arguments: ["DMCore", "DMSpec", "DMWorkbook"])
    func `the save path does not use JSONEncoder`(module: String) throws {
        let folder = Fixtures.root.appending(path: "mac/Sources/\(module)")
        let enumerator = try #require(FileManager.default.enumerator(atPath: folder.path))
        for case let path as String in enumerator where path.hasSuffix(".swift") {
            let code = try String(contentsOf: folder.appending(path: path), encoding: .utf8)
            let uses = code.split(separator: "\n").filter {
                !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//")
                    && $0.contains("JSONEncoder")
            }
            #expect(uses.isEmpty, "\(module)/\(path) uses JSONEncoder")
        }
    }
}

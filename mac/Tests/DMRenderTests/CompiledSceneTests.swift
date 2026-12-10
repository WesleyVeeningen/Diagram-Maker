import DMCore
import DMRender
import Foundation
import Testing

/// The whole chain on the compiler's corpus: a sheet compiled by the Swift compiler, laid out
/// as a pane grid, adapted, and built into a scene that matches the web's scene golden. This
/// covers the adapter (`renderInput(grid:view:)`) as well as the builder, including the
/// `integer` format the compiler gives date parts.
@Suite struct CompiledSceneTests {
    static let names = Fixtures.files(in: "fixtures/golden/scene").map {
        String($0.dropLast(".json".count))
    }.filter {
        FileManager.default.fileExists(
            atPath: Fixtures.url("fixtures/golden/compile/\($0).json").path)
    }

    @Test func `the scene goldens that come from the compiler are found`() {
        #expect(Self.names.count >= 50)
    }

    @Test func `the ones the compiler handles today are compared`() throws {
        var compared = 0
        for name in Self.names where try CompiledInput.renderInput(named: name) != nil {
            compared += 1
        }
        print("compiled scenes compared: \(compared) of \(Self.names.count)")
        #expect(compared >= 15)
    }

    @Test(arguments: names)
    func `a compiled sheet builds the web scene`(name: String) throws {
        guard let input = try CompiledInput.renderInput(named: name) else {
            // A sheet that needs a later compiler stage (#93, #106, #109): no scene to compare yet
            return
        }
        let golden = try Fixtures.json("fixtures/golden/scene/\(name).json")
        let scene = buildScene(
            layout: input.layout, rows: input.rows, encoding: input.encoding,
            options: BuildOptions(theme: .testing, size: Size(width: 640, height: 400)))
        let differences = jsonDiff(try #require(golden["scene"]), SceneExpansion.json(scene))
        let report = "\(name):\n" + differences.joined(separator: "\n")
        #expect(differences.isEmpty, Comment(rawValue: report))
    }
}

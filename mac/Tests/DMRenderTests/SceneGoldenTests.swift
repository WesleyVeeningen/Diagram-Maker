import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

/// `golden/scene`: the web's scene for the compiler's cases and the renderer's own, built with
/// `approxMeasure` and the fixed test theme so no font is involved. 640 × 400.
@Suite struct SceneGoldenTests {
    static let names = Fixtures.files(in: "fixtures/golden/scene")

    @Test func `the corpus is there`() {
        #expect(Self.names.count >= 70)
    }

    @Test(arguments: names)
    func `buildScene matches the web scene`(name: String) throws {
        let golden = try Fixtures.json("fixtures/golden/scene/\(name)")
        let input = try GoldenInput(json: try #require(golden["input"]))
        let size = try #require(golden["size"])
        let scene = buildScene(
            layout: input.layout, rows: input.rows, encoding: input.encoding,
            options: BuildOptions(
                theme: .testing,
                size: Size(
                    width: size["width"]?.number ?? 640, height: size["height"]?.number ?? 400),
                measureText: approxMeasure))
        let actual = SceneExpansion.json(scene)
        let differences = jsonDiff(try #require(golden["scene"]), actual)
        let report = "\(name):\n" + differences.joined(separator: "\n")
        #expect(differences.isEmpty, Comment(rawValue: report))
    }
}

/// The hand-written view fixtures (a port of `src/render/fixtures.ts`) build the very scenes
/// the web does, which pins the mock query results and the pane assembler as well as the scene.
@Suite struct FixtureGoldenTests {
    @Test(arguments: renderCases().map(\.id))
    func `a view fixture builds the web scene`(id: String) throws {
        let item = try #require(renderCases().first { $0.id == id })
        let golden = try Fixtures.json("fixtures/golden/scene/render-\(id).json")
        let scene = buildScene(
            layout: item.layout, rows: item.rows, encoding: item.encoding,
            options: BuildOptions(theme: .testing, size: Size(width: 640, height: 400)))
        let differences = jsonDiff(try #require(golden["scene"]), SceneExpansion.json(scene))
        let report = "\(id):\n" + differences.joined(separator: "\n")
        #expect(differences.isEmpty, Comment(rawValue: report))
    }

    @Test func `the fixtures cover every mark type`() {
        #expect(Set(renderCases().map(\.encoding.markType)) == Set(RenderMarkType.allCases))
    }
}

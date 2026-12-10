import DMRender
import Foundation
import Testing

/// Chart snapshots: a scene drawn into a bitmap by the Core Graphics backend, light and dark,
/// with real fonts through Core Text. Headless: no window is ever created.
@Suite struct SnapshotTests {
    enum Mode: String, CaseIterable {
        case light, dark

        var theme: ChartTheme { self == .light ? .light : .dark }
    }

    static func scene(_ id: String, _ mode: Mode) throws -> Scene {
        let item = try #require(renderCases().first { $0.id == id })
        return buildScene(
            layout: item.layout, rows: item.rows, encoding: item.encoding,
            options: BuildOptions(
                theme: mode.theme, size: Size(width: 640, height: 400),
                measureText: coreTextMeasure))
    }

    /// The web's ten cases (tests/e2e/render.spec.ts), one per mark type and layout
    static let cases = [
        "bar", "bar-nested", "line", "line-discrete", "area", "circle", "square", "text", "shape",
        "small-multiples",
    ]

    @Test func `the cases are the fixtures`() {
        #expect(Set(Self.cases) == Set(renderCases().map(\.id)))
    }

    @Test(arguments: cases, Mode.allCases)
    func `chart snapshot`(id: String, mode: Mode) throws {
        try Snapshot.verify(try Self.scene(id, mode), named: "\(id)-\(mode.rawValue)")
    }

    /// bar-hover-light: the first bar hovered (the web's shot also has the tooltip, which is a
    /// view of its own here: ChartTooltipView)
    @Test func `hover snapshot`() throws {
        let scene = try Self.scene("bar", .light)
        try Snapshot.verify(
            scene, named: "bar-hover-light",
            interaction: InteractionState(hover: scene.key(of: scene.markRefs[0])))
    }

    /// line-highlight-light: pointing at Consumer in the legend highlights its marks
    @Test func `legend highlight snapshot`() throws {
        let scene = try Self.scene("line", .light)
        let entry = try #require(scene.legends[0].entries.firstIndex { $0.label == "Consumer" })
        try Snapshot.verify(
            scene, named: "line-highlight-light",
            interaction: InteractionState(highlight: scene.markKeys(legend: 0, entry: entry)))
    }

    @Test func `the snapshot comparison catches a changed chart`() throws {
        let a = try Self.scene("bar", .light)
        let b = try Self.scene("bar-nested", .light)
        let one = try #require(renderImage(a))
        let two = try #require(renderImage(b))
        let p1 = try #require(Snapshot.pixels(of: one))
        let p2 = try #require(Snapshot.pixels(of: two))
        let same = try #require(Snapshot.compare(expected: p1, actual: p1))
        #expect(same.differing == 0)
        let different = try #require(Snapshot.compare(expected: p1, actual: p2))
        #expect(different.fraction > Snapshot.maxDifferingFraction)
    }

    @Test func `a bitmap has the size of the scene at the scale`() throws {
        let scene = try Self.scene("bar", .light)
        let image = try #require(renderImage(scene, scale: 2))
        #expect(image.width == 1280)
        #expect(image.height == 800)
    }

    @Test func `every mark type draws without a window`() throws {
        for item in renderCases() {
            let scene = buildScene(
                layout: item.layout, rows: item.rows, encoding: item.encoding,
                options: BuildOptions(
                    theme: .light, size: Size(width: 640, height: 400),
                    measureText: coreTextMeasure))
            let image = try #require(renderImage(scene, scale: 1), "\(item.id)")
            let pixels = try #require(Snapshot.pixels(of: image))
            // Something other than the background was drawn
            let first = Array(pixels.bytes[0..<4])
            var other = false
            var i = 4
            while i < pixels.bytes.count {
                if Array(pixels.bytes[i..<i + 4]) != first {
                    other = true
                    break
                }
                i += 4
            }
            #expect(other, "\(item.id) drew only the background")
        }
    }

    @Test func `selection dims the marks that are not picked`() throws {
        let scene = try Self.scene("bar", .light)
        let key = scene.key(of: scene.markRefs[0])
        let plainImage = try #require(renderImage(scene, scale: 1))
        let dimmedImage = try #require(
            renderImage(scene, scale: 1, interaction: InteractionState(selection: [key])))
        let plain = try #require(Snapshot.pixels(of: plainImage))
        let dimmed = try #require(Snapshot.pixels(of: dimmedImage))
        let difference = try #require(Snapshot.compare(expected: plain, actual: dimmed))
        #expect(difference.differing > 0)
    }
}

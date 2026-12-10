import CoreGraphics
import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

/// Hover, selection, highlight and Hide: what each one draws, and that none of them rebuilds the
/// scene or touches the marks layer (Hide aside, which is a mask on it).
@Suite struct InteractionTests {
    static func scene(_ id: String, rows transform: (([Row]) -> [Row])? = nil) throws -> Scene {
        let c = try #require(renderCases().first { $0.id == id })
        let rows = transform?(c.rows) ?? c.rows
        let layout =
            transform == nil
            ? c.layout
            : assemble(
                rows,
                MockShelves(rows: ["sub_category"], cols: [], x: .init("sales", stack: true)))
        return buildScene(
            layout: layout, rows: rows, encoding: c.encoding,
            options: BuildOptions(theme: .light, size: Size(width: 640, height: 400)))
    }

    static func layer(
        _ scene: Scene, _ layers: SceneLayers, _ state: InteractionState?
    ) throws -> Snapshot.Pixels {
        let width = Int(scene.width)
        let height = Int(scene.height)
        let context = try #require(
            CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 1, y: -1)
        drawScene(scene, in: context, interaction: state, layers: layers)
        let image = try #require(context.makeImage())
        return try #require(Snapshot.pixels(of: image))
    }

    static func pixel(_ p: Snapshot.Pixels, at point: (Double, Double)) -> [UInt8] {
        let i = (Int(point.1) * p.width + Int(point.0)) * 4
        return Array(p.bytes[i..<i + 4])
    }

    static func center(_ scene: Scene, _ ref: MarkRef) -> (Double, Double) {
        let b = scene.marks[ref.batch].bounds(at: ref.index)
        return (b.x + b.width / 2, b.y + b.height / 2)
    }

    // MARK: Overlay only

    @Test func `hover, selection and highlight leave the marks and chrome layers alone`() throws {
        let scene = try Self.scene("bar")
        let keys = scene.markRefs.map { scene.key(of: $0) }
        let plain = try Self.layer(scene, [.marks, .chrome], nil)
        let busy = try Self.layer(
            scene, [.marks, .chrome],
            InteractionState(hover: keys[0], selection: [keys[1]], highlight: [keys[2]]))
        #expect(plain.bytes == busy.bytes)
        // ... and the overlay is where they show
        let overlay = try Self.layer(
            scene, .overlay, InteractionState(hover: keys[0], selection: [keys[1]]))
        #expect(overlay.bytes.contains { $0 != 0 })
    }

    @Test func `a highlight from another sheet dims what it doesn't name, like a selection`()
        throws
    {
        let scene = try Self.scene("bar")
        let key = scene.key(of: scene.markRefs[0])
        let selected = try #require(
            renderImage(scene, scale: 1, interaction: InteractionState(selection: [key])))
        let highlighted = try #require(
            renderImage(scene, scale: 1, interaction: InteractionState(highlight: [key])))
        let a = try #require(Snapshot.pixels(of: selected))
        let b = try #require(Snapshot.pixels(of: highlighted))
        #expect(a.bytes == b.bytes)
    }

    // MARK: Hide

    @Test func `Hide drops a mark from drawing and from hit testing, and nothing else`() throws {
        let scene = try Self.scene("bar")
        let ref = scene.markRefs[0]
        let key = scene.key(of: ref)
        let point = Self.center(scene, ref)
        let hidden = InteractionState(hidden: [key])

        let shown = try Self.layer(scene, .marks, nil)
        let masked = try Self.layer(scene, .marks, hidden)
        let background = Self.pixel(try Self.layer(scene, .marks, nil), at: (1, 1))
        #expect(Self.pixel(shown, at: point) != background)
        #expect(Self.pixel(masked, at: point) == background)
        // Its neighbour still draws
        let next = Self.center(scene, scene.markRefs[1])
        #expect(Self.pixel(masked, at: next) == Self.pixel(shown, at: next))

        let index = HitIndex(scene)
        #expect(index.hitTest(x: point.0, y: point.1) == .mark(ref))
        let skipped = index.hitTest(x: point.0, y: point.1) { scene.key(of: $0) == key }
        #expect(skipped != .mark(ref))

        // A hidden mark has no hover outline and is not drawn again by a selection
        let overlay = try Self.layer(
            scene, .overlay, InteractionState(hover: key, selection: [key], hidden: [key]))
        let veil = try Self.layer(scene, .overlay, InteractionState(selection: [key]))
        #expect(Self.pixel(overlay, at: point) != Self.pixel(veil, at: point))
    }

    @Test func `hiding every point of a line takes the line away`() throws {
        let scene = try Self.scene("line")
        let consumer = scene.markRefs.map { scene.key(of: $0) }.filter { $0.contains("Consumer") }
        try #require(!consumer.isEmpty)
        let shown = try Self.layer(scene, .marks, nil)
        let masked = try Self.layer(scene, .marks, InteractionState(hidden: consumer))
        let everything = try Self.layer(
            scene, .marks, InteractionState(hidden: scene.markRefs.map { scene.key(of: $0) }))
        func changed(_ p: Snapshot.Pixels) -> Int {
            zip(shown.bytes, p.bytes).reduce(0) { $0 + ($1.0 != $1.1 ? 1 : 0) }
        }
        // The Consumer line goes and the other two stay
        #expect(changed(masked) > 1000)
        #expect(changed(everything) > changed(masked) + 1000)
    }

    // MARK: Selection by key

    @Test func `a selection is kept by key, so it survives a requery`() throws {
        let before = try Self.scene("bar")
        let picked = before.key(of: before.markRefs[4])
        // The same data back in another order, as a requery may return it: other mark ids
        let after = try Self.scene("bar") { Array($0.reversed()) }
        let refAfter = try #require(after.markRefs.first { after.key(of: $0) == picked })
        #expect(refAfter.id != before.markRefs[4].id)

        let state = InteractionState(selection: [picked])
        let plain = try Self.layer(after, .all, nil)
        let selected = try Self.layer(after, .all, state)
        let at = Self.center(after, refAfter)
        #expect(Self.pixel(selected, at: at) == Self.pixel(plain, at: at))
        let other = try #require(after.markRefs.first { after.key(of: $0) != picked })
        let otherAt = Self.center(after, other)
        #expect(Self.pixel(selected, at: otherAt) != Self.pixel(plain, at: otherAt))
    }

    // MARK: Legends

    @Test func `a legend entry finds the marks of its member`() throws {
        let scene = try Self.scene("line")
        let legend = try #require(scene.legends.firstIndex { $0.kind == .categorical })
        #expect(scene.legends[legend].field == "segment")
        let consumer = try #require(
            scene.legends[legend].entries.firstIndex { $0.label == "Consumer" })
        let keys = scene.markKeys(legend: legend, entry: consumer)
        #expect(!keys.isEmpty)
        #expect(keys.allSatisfy { $0.contains("Consumer") })
        let all = scene.markRefs.filter { scene.key(of: $0).contains("Consumer") }
        #expect(keys.count == all.count)
    }

    @Test func `the Other entry finds every folded member`() {
        let rows: [Row] = (0..<12).map {
            ["k": .string(JSString(String(format: "s%02d", $0))), "v": .number(Double($0 + 1))]
        }
        let scene = buildScene(
            layout: assemble(rows, MockShelves(rows: [], cols: [], x: .init("v"), y: .init("v"))),
            rows: rows,
            encoding: RenderEncoding(
                markType: .circle, color: ColorEncoding(field: "k", type: .discrete),
                key: ["k"]),
            options: BuildOptions(theme: .testing, size: Size(width: 640, height: 400)))
        let entries = scene.legends[0].entries
        #expect(entries.last?.label == "Other")
        #expect(scene.markKeys(legend: 0, entry: entries.count - 1).count == 10)
        #expect(scene.markKeys(legend: 0, entry: 0) == [["s00"]])
    }

    @Test func `ramps and size legends name no marks`() {
        let scene = MarkBehaviourTests.continuous([1, 2, 3], theme: .testing)
        #expect(scene.markKeys(legend: 0, entry: 0).isEmpty)
        #expect(scene.markKeys(legend: 9, entry: 0).isEmpty)
    }
}

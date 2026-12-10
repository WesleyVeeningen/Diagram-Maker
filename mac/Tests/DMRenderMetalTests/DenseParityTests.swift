import CoreGraphics
import DMRender
import Testing

@testable import DMRenderMetal

/// The same dense scene drawn by Core Graphics (the reference) and by the dense backends, compared
/// within a tolerance: antialiasing differs by a fraction of a pixel along edges, never in
/// colour or position. The Metal ones run wherever there is a device (the hosted runner has an
/// `Apple Paravirtual device`) and are disabled with a notice where there is not.
@Suite struct DenseParityTests {
    /// Mean difference per channel, out of 255, and the share of pixels that differ by more than
    /// a quarter. Edges of 4 px discs are most of the pixels that differ at all.
    static let meanLimit = 1.5
    static let bigShareLimit = 0.02

    func compare(_ item: RenderCase, scale: Double, name: String, useMetal: Bool) throws {
        let s = scene(of: item)
        let reference = try #require(renderImage(s, scale: scale))
        let renderer = useMetal ? metalRenderer : nil
        let dense = try #require(
            DenseRender.renderImage(s, scale: scale, renderer: renderer, threshold: 100))
        write(reference, named: "parity-\(name)-cg.png")
        write(dense, named: "parity-\(name)-\(useMetal ? "metal" : "tiled").png")
        let d = difference(reference, dense)
        print(
            "PARITY: \(name) \(useMetal ? "metal" : "tiled") mean \(d.mean) big \(d.bigShare)")
        #expect(d.mean < Self.meanLimit, "\(name): mean difference \(d.mean)")
        #expect(d.bigShare < Self.bigShareLimit, "\(name): \(d.bigShare) of pixels differ")
    }

    @Test(
        .enabled(if: metalRenderer != nil, Comment(rawValue: noMetalNotice)), arguments: [1.0, 2.0])
    func `Metal draws discs like Core Graphics`(scale: Double) throws {
        try compare(perfCase(30_000), scale: scale, name: "discs@\(Int(scale))x", useMetal: true)
    }

    @Test(.enabled(if: metalRenderer != nil, Comment(rawValue: noMetalNotice)))
    func `Metal draws bars like Core Graphics`() throws {
        try compare(barPerfCase(30_000), scale: 2, name: "bars", useMetal: true)
    }

    @Test(arguments: [1.0, 2.0])
    func `the tiled Core Graphics fallback matches one-pass Core Graphics`(scale: Double) throws {
        try compare(perfCase(30_000), scale: scale, name: "discs@\(Int(scale))x", useMetal: false)
    }

    @Test func `a scene below the threshold is drawn as before`() throws {
        let s = scene(of: perfCase(500))
        let a = try #require(renderImage(s, scale: 1))
        let b = try #require(DenseRender.renderImage(s, scale: 1, threshold: 10_000))
        #expect(difference(a, b).mean == 0)
        #expect(DenseRender.layerImage(s, scale: 1, threshold: 10_000) == nil)
    }

    @Test(.enabled(if: metalRenderer != nil, Comment(rawValue: noMetalNotice)))
    func `marks outside a clipping pane are cut at the pane`() throws {
        var s = scene(of: perfCase(2_000))
        // Squeeze the pane so most marks poke out of it, and ask for clipping
        s.panes[0].clip = true
        s.panes[0].rect = Rect(x: 100, y: 100, width: 200, height: 150)
        for i in s.marks.indices { s.marks[i].clip = s.panes[0].rect }
        let marks = DenseMarks(s, threshold: 100)
        let image = try #require(metalRenderer?.renderImage(s, marks: marks, scale: 1))
        let bytes = pixels(image)
        var outside = 0
        for y in 0..<image.height {
            for x in 0..<image.width {
                let inside = x >= 99 && x <= 301 && y >= 99 && y <= 251
                if !inside && bytes[(y * image.width + x) * 4 + 3] != 0 { outside += 1 }
            }
        }
        #expect(outside == 0)
    }
}

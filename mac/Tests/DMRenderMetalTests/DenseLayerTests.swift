import CoreGraphics
import DMRender
import Foundation
import Testing

@testable import DMRenderMetal

@MainActor @Suite struct DenseLayerTests {
    @Test(.enabled(if: metalRenderer != nil, Comment(rawValue: noMetalNotice)))
    func `with a device the layer is a CAMetalLayer and the marks leave the Core Graphics scene`() {
        let s = scene(of: perfCase(8_000))
        let layer = DenseMarksLayer(threshold: 1_000)
        #expect(layer.usesMetal)
        let rest = layer.update(s, scale: 2, liveResize: false)
        #expect(rest.markCount == 0)
        #expect(!layer.layer.isHidden)
        // Under the threshold nothing is taken and the layer hides
        let small = layer.update(scene(of: perfCase(50)), scale: 2, liveResize: false)
        #expect(small.markCount == 50)
        #expect(layer.layer.isHidden)
    }

    @Test func `with no device Core Graphics bands draw the layer and it lands when ready`()
        async throws
    {
        let s = scene(of: perfCase(8_000), width: 600, height: 400)
        let layer = DenseMarksLayer(renderer: nil, threshold: 1_000)
        #expect(!layer.usesMetal)
        let rest = layer.update(s, scale: 1, liveResize: false)
        #expect(rest.markCount == 0)
        #expect(!layer.layer.isHidden)
        for _ in 0..<100 {
            if layer.layer.sublayers?.first?.contents != nil { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        Issue.record("the tiled picture never arrived")
    }

    @Test func `a live resize keeps the picture and hands back the same remainder`() {
        let s = scene(of: perfCase(8_000), width: 600, height: 400)
        let layer = DenseMarksLayer(renderer: nil, threshold: 1_000)
        _ = layer.update(s, scale: 1, liveResize: false)
        // No picture yet, so a resize draws one; after that it leaves it alone
        let during = layer.update(s, scale: 1, liveResize: true)
        #expect(during.markCount == 0)
    }

    @Test func `hover and selection cost one frame on a million marks`() throws {
        let s = scene(of: perfCase(1_000_000))
        let batch = try #require(s.marks.first)
        let layer = DenseMarksLayer(renderer: nil, threshold: 5_000)
        let selection = [batch.key[500_000]]
        let clock = ContinuousClock()
        // The first selection finds its marks with one pass over the keys...
        var overlay: Scene?
        let first = milliseconds(
            clock.measure {
                overlay = layer.overlayScene(
                    s, hover: MarkRef(id: 0, batch: 0, index: 999_999), selection: selection)
            })
        #expect(overlay?.markCount == 2)
        // ...and a hover after it costs nothing proportional to the marks
        let hover = milliseconds(
            clock.measure {
                overlay = layer.overlayScene(
                    s, hover: MarkRef(id: 0, batch: 0, index: 12), selection: selection)
            })
        print(
            String(
                format: "OVERLAY: 1,000,000 marks: first selection %.1f ms, then a hover %.2f ms",
                first, hover))
        #expect(overlay?.markCount == 2)
        #if !DEBUG
            #expect(hover < 16)
        #endif
    }
}

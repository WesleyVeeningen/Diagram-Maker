import CoreGraphics
import DMRender
import Foundation
import Testing

/// The budget from docs/mac/architecture.md §7.3: a scene of 10,000 bars builds and draws in
/// under 50 ms.
@Suite struct PerformanceTests {
    /// The 50 ms budget is for an optimised build (`swift test -c release`). `swift test` builds
    /// without optimisation, which runs this about three times slower, so there the time is
    /// reported and only checked against a loose bound that still catches a quadratic slip.
    #if DEBUG
        static let budget = Duration.milliseconds(500)
    #else
        static let budget = Duration.milliseconds(50)
    #endif

    @Test func `10,000 bars build and draw in under 50 ms`() throws {
        let item = barPerfCase(10_000)
        let options = BuildOptions(theme: .light, size: Size(width: 1200, height: 700))
        // One warm-up pass, so a first-use cost (the colour cache, the allocator) is not counted
        let warm = buildScene(
            layout: item.layout, rows: item.rows, encoding: item.encoding, options: options)
        _ = renderImage(warm, scale: 1)

        let clock = ContinuousClock()
        var scene: Scene?
        let build = clock.measure {
            scene = buildScene(
                layout: item.layout, rows: item.rows, encoding: item.encoding, options: options)
        }
        let built = try #require(scene)
        #expect(built.markCount == 10_000)

        var drawn: CGImageBox?
        let draw = clock.measure { drawn = CGImageBox(renderImage(built, scale: 1)) }
        #expect(drawn?.image != nil)

        let total = build + draw
        let ms = { (d: Duration) in
            Double(d.components.attoseconds) / 1e15 + Double(d.components.seconds) * 1000
        }
        print(
            String(
                format: "10,000 bars: build %.1f ms, draw %.1f ms, total %.1f ms (budget 50 ms)",
                ms(build), ms(draw), ms(total)))
        Attachment.record(
            String(
                format: "build %.1f ms, draw %.1f ms, total %.1f ms of 50 ms", ms(build), ms(draw),
                ms(total)),
            named: "timing.txt")
        #expect(total < Self.budget, "build \(build) + draw \(draw), budget \(Self.budget)")
    }
}

/// A `CGImage` held across the closure `measure` takes
private struct CGImageBox {
    var image: CGImage?
    init(_ image: CGImage?) { self.image = image }
}

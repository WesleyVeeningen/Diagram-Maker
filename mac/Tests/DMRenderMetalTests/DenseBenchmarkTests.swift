import CoreGraphics
import DMRender
import Foundation
import Testing

@testable import DMRenderMetal

/// Budget B2 (docs/mac/architecture.md §7.5) and the benchmark that sets `DenseMarks.threshold`.
///
/// The numbers are for an optimised build: `swift test -c release -Xswiftc -enable-testing`.
/// `swift test` builds without optimisation, so there the times are reported and checked against
/// loose bounds that still catch a slip into a scan or a copy per mark.
@Suite(.serialized) struct DenseBenchmarkTests {
    #if DEBUG
        static let optimised = false
    #else
        static let optimised = true
    #endif

    struct Timing {
        var build: Double
        var draw: Double
        var total: Double { build + draw }
    }

    /// Scene build time, then the draw by each backend, for `n` marks on a 1440 × 900 chart at 2×
    func measure(_ n: Int, cg: Bool = true) throws -> (
        scene: Double, cg: Double?, metal: Timing?, tiled: Double
    ) {
        let item = perfCase(n)
        let clock = ContinuousClock()
        var built: Scene?
        let sceneMs = milliseconds(
            clock.measure { built = scene(of: item, width: 1440, height: 900) })
        let s = try #require(built)
        let marks = DenseMarks(s, threshold: 0)
        #expect(marks.markCount == n)

        var cgMs: Double?
        if cg { cgMs = milliseconds(clock.measure { _ = renderImage(s, scale: 2) }) }

        var metal: Timing?
        if let renderer = metalRenderer {
            // One warm-up: the first draw compiles nothing (the pipeline is made at init) but
            // touches the driver's pools
            _ = renderer.makeFrame(s, marks: marks, scale: 2)
            var frame: MetalMarkRenderer.Frame?
            let build = milliseconds(
                clock.measure { frame = renderer.makeFrame(s, marks: marks, scale: 2) })
            let size = MetalMarkRenderer.pixelSize(s, scale: 2)
            let texture = try #require(renderer.makeTexture(width: size.width, height: size.height))
            let draw = milliseconds(
                clock.measure {
                    renderer.draw(try! #require(frame), to: texture)?.waitUntilCompleted()
                })
            metal = Timing(build: build, draw: draw)
        }
        let tiled = milliseconds(
            clock.measure { _ = TiledRenderer.renderImage(s, marks: marks, scale: 2) })
        return (sceneMs, cgMs, metal, tiled)
    }

    func line(_ n: Int, _ r: (scene: Double, cg: Double?, metal: Timing?, tiled: Double)) -> String
    {
        let cg = r.cg.map { String(format: "%.1f", $0) } ?? "-"
        let metal =
            r.metal.map {
                String(format: "build %.1f + draw %.1f = %.1f", $0.build, $0.draw, $0.total)
            } ?? "no device"
        return String(
            format:
                "BENCH %9d marks: scene %.1f ms | Core Graphics %@ ms | Metal %@ ms | tiled Core Graphics %.1f ms",
            n, r.scene, cg, metal, r.tiled)
    }

    @Test func `build and draw times for 10,000, 100,000 and 1,000,000 marks on both backends`()
        throws
    {
        var report: [String] = ["optimised build: \(Self.optimised)"]
        for n in [10_000, 100_000, 1_000_000] {
            let r = try measure(n)
            let text = line(n, r)
            print(text)
            report.append(text)
        }
        Attachment.record(report.joined(separator: "\n"), named: "render-benchmark.txt")
    }

    /// B2: a million marks give a first frame in under 1 s after the data is in. Here "the data" is
    /// the rows of the mark table and "the first frame" is the scene, the instance buffer and
    /// the GPU draw; the query's share is measured in DMQuery's own test.
    @Test(.enabled(if: metalRenderer != nil, Comment(rawValue: noMetalNotice)))
    func `B2: a million marks give a first frame in under a second`() throws {
        let r = try measure(1_000_000, cg: false)
        let metal = try #require(r.metal)
        let total = r.scene + metal.total
        print(
            String(
                format: "B2: 1,000,000 marks: scene %.1f + frame %.1f = %.1f ms (budget 1000 ms)",
                r.scene, metal.total, total))
        Attachment.record(
            String(format: "scene %.1f + frame %.1f = %.1f ms", r.scene, metal.total, total),
            named: "b2.txt")
        #expect(total < (Self.optimised ? 1_000 : 5_000))
        // The GPU's share is what the spike measured (17 ms): well inside a frame budget
        #expect(metal.draw < (Self.optimised ? 100 : 300))
    }

    /// Where Core Graphics and Metal cross, which is what `DenseMarks.threshold` is set from. The
    /// threshold must sit where Metal is at least as fast as Core Graphics, and well inside it
    /// for a frame to stay quick.
    @Test(.enabled(if: metalRenderer != nil, Comment(rawValue: noMetalNotice)))
    func `the threshold is above where Metal overtakes Core Graphics`() throws {
        var rows: [String] = []
        var wins: [Int: Bool] = [:]
        var coreGraphics: [Int: Double] = [:]
        for n in [1_000, 2_000, 5_000, 10_000, 20_000, 50_000] {
            let r = try measure(n)
            let metal = try #require(r.metal).total
            let cg = try #require(r.cg)
            rows.append(
                String(
                    format: "THRESHOLD %6d marks: Core Graphics %.1f ms, Metal %.1f ms", n, cg,
                    metal))
            wins[n] = metal <= cg
            coreGraphics[n] = cg
        }
        for row in rows { print(row) }
        Attachment.record(rows.joined(separator: "\n"), named: "threshold.txt")
        if Self.optimised {
            // Metal is ahead at the threshold and everywhere above it
            for (n, metalWins) in wins where n >= DenseMarks.threshold {
                #expect(metalWins, "Core Graphics is faster at \(n) marks")
            }
            // And the threshold is not so high that Core Graphics drops frames below it
            let atThreshold = try #require(
                coreGraphics[DenseMarks.threshold], "benchmark the threshold itself")
            #expect(atThreshold > 16.7, "Core Graphics still fits a frame at the threshold")
        }
    }
}

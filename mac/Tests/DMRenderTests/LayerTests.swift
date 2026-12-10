import CoreGraphics
import DMRender
import Foundation
import Testing

/// The chart view keeps marks, chrome and overlay on three layers (#89). Stacked, they must
/// look like the one-pass drawing the snapshots cover.
@Suite struct LayerTests {
    /// Each layer drawn into its own transparent bitmap, then composited in order
    func stacked(_ scene: Scene, _ interaction: InteractionState) throws -> CGImage {
        let width = Int(scene.width)
        let height = Int(scene.height)
        func context() throws -> CGContext {
            try #require(
                CGContext(
                    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        }
        let result = try context()
        for layer: SceneLayers in [.marks, .chrome, .overlay] {
            let part = try context()
            part.setShouldSmoothFonts(false)
            part.setAllowsFontSmoothing(false)
            part.translateBy(x: 0, y: CGFloat(height))
            part.scaleBy(x: 1, y: -1)
            drawScene(scene, in: part, interaction: interaction, layers: layer)
            let image = try #require(part.makeImage())
            result.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try #require(result.makeImage())
    }

    func difference(_ scene: Scene, _ interaction: InteractionState) throws -> Double {
        let whole = try #require(renderImage(scene, scale: 1, interaction: interaction))
        let layered = try stacked(scene, interaction)
        let a = try #require(Snapshot.pixels(of: whole))
        let b = try #require(Snapshot.pixels(of: layered))
        return try #require(Snapshot.compare(expected: a, actual: b)).fraction
    }

    @Test func `marks, chrome and a hover stack up to the one-pass picture`() throws {
        let scene = try SnapshotTests.scene("bar", .light)
        let key = scene.key(of: scene.markRefs[0])
        #expect(try difference(scene, InteractionState()) == 0)
        #expect(try difference(scene, InteractionState(hover: key)) == 0)
    }

    /// The overlay veils the panes instead of dimming each mark, so only gridlines under the
    /// veil come out a shade lighter
    @Test(arguments: SnapshotTests.Mode.allCases)
    func `a selection on the overlay matches the dimmed marks`(mode: SnapshotTests.Mode) throws {
        let scene = try SnapshotTests.scene("bar", mode)
        let key = scene.key(of: scene.markRefs[1])
        #expect(try difference(scene, InteractionState(selection: [key])) < 0.02)
    }

    @Test func `the overlay is empty with nothing hovered or selected`() throws {
        let scene = try SnapshotTests.scene("bar", .light)
        let context = try #require(
            CGContext(
                data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        drawScene(scene, in: context, interaction: InteractionState(), layers: .overlay)
        let image = try #require(context.makeImage())
        let pixels = try #require(Snapshot.pixels(of: image))
        #expect(pixels.bytes.allSatisfy { $0 == 0 })
    }
}

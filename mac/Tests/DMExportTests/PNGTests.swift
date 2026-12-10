import CoreGraphics
import DMRender
import Foundation
import ImageIO
import Testing

@testable import DMExport

@Suite struct PNGTests {
    func decode(_ data: Data) throws -> (image: CGImage, properties: [CFString: Any]) {
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        let properties =
            CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
        return (image, properties)
    }

    @Test(arguments: [1.0, 2.0, 3.0])
    func `PNG at 1x, 2x and 3x`(scale: Double) throws {
        let scene = try lightScene("bar")
        let data = try pngData(scene, scale: scale)
        #expect(Array(data.prefix(8)) == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        let (image, properties) = try decode(data)
        #expect(image.width == Int(640 * scale))
        #expect(image.height == Int(400 * scale))
        // Other apps size it as the chart is on screen
        #expect((properties[kCGImagePropertyDPIWidth] as? Double) == 72 * scale)
    }

    @Test func `a scale is lowered only when the image would be too big`() throws {
        let scene = try lightScene("bar", size: Size(width: 8000, height: 4000))
        #expect(try fitScale(scene, 1) == 1)
        let used = try fitScale(scene, 3)
        #expect(used < 3 && used * 8000 <= 16_384)
        #expect(throws: ExportError.badScale(0)) { try fitScale(scene, 0) }
        #expect(throws: ExportError.badScale(-1)) { try pngData(scene, scale: -1) }
    }

    @Test func `the file draws the chart, in the same pixels as the screen`() throws {
        let scene = try lightScene("bar")
        let (image, _) = try decode(try pngData(scene, scale: 1))
        let direct = try #require(renderImage(scene, scale: 1))
        #expect(try pixels(image) == (try pixels(direct)))
    }

    @Test func `a selection is kept and hover never is`() throws {
        let scene = try lightScene("bar")
        let key = scene.key(of: scene.markRefs[0])
        let plain = try pngData(scene, scale: 1)
        #expect(try pngData(scene, scale: 1, interaction: InteractionState(hover: key)) == plain)
        #expect(
            try pngData(scene, scale: 1, interaction: InteractionState(selection: [key])) != plain)
        #expect(try pngData(scene, scale: 1, interaction: InteractionState(hidden: [key])) != plain)
    }

    func pixels(_ image: CGImage) throws -> [UInt8] {
        let context = try #require(
            CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let data = try #require(context.data)
        return Array(
            UnsafeBufferPointer(
                start: data.assumingMemoryBound(to: UInt8.self),
                count: image.width * image.height * 4))
    }
}

import CoreGraphics
import DMRender
import DMRenderMetal
import Foundation
import ImageIO
import Metal

/// The Metal renderer if this machine has a device. Tests that need one are disabled, visibly,
/// where it is nil (risk R7: a hosted runner may expose none).
let metalRenderer: MetalMarkRenderer? = MetalMarkRenderer.shared

let noMetalNotice = "No Metal device on this machine: the parity and GPU tests are skipped"

func scene(of item: RenderCase, width: Double = 1200, height: Double = 700) -> Scene {
    buildScene(
        layout: item.layout, rows: item.rows, encoding: item.encoding,
        options: BuildOptions(theme: .light, size: Size(width: width, height: height)))
}

/// RGBA bytes of an image, drawn into a fixed sRGB bitmap so two images compare channel by channel
func pixels(_ image: CGImage) -> [UInt8] {
    var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    bytes.withUnsafeMutableBytes { raw in
        let context = CGContext(
            data: raw.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
            bytesPerRow: image.width * 4, space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    }
    return bytes
}

struct ImageDifference {
    /// The mean absolute difference over all channels, 0...255
    var mean: Double
    /// The share of pixels whose largest channel difference is above `bigStep`
    var bigShare: Double
}

func difference(_ a: CGImage, _ b: CGImage, bigStep: Int = 64) -> ImageDifference {
    precondition(a.width == b.width && a.height == b.height)
    let pa = pixels(a)
    let pb = pixels(b)
    var sum = 0
    var big = 0
    for p in stride(from: 0, to: pa.count, by: 4) {
        var most = 0
        for c in 0..<4 {
            let d = abs(Int(pa[p + c]) - Int(pb[p + c]))
            sum += d
            most = max(most, d)
        }
        if most > bigStep { big += 1 }
    }
    return ImageDifference(
        mean: Double(sum) / Double(pa.count), bigShare: Double(big) / Double(pa.count / 4))
}

func milliseconds(_ d: Duration) -> Double {
    Double(d.components.attoseconds) / 1e15 + Double(d.components.seconds) * 1000
}

func write(_ image: CGImage, named name: String) {
    guard let folder = ProcessInfo.processInfo.environment["DM_E2E_OUT"] else { return }
    let url = URL(fileURLWithPath: folder).appending(path: name)
    try? FileManager.default.createDirectory(
        at: URL(fileURLWithPath: folder), withIntermediateDirectories: true)
    guard
        let destination = CGImageDestinationCreateWithURL(
            url as CFURL, "public.png" as CFString, 1, nil)
    else { return }
    CGImageDestinationAddImage(destination, image, nil)
    CGImageDestinationFinalize(destination)
}

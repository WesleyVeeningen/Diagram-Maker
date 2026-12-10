import CoreGraphics
import DMRender
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Everything bitmap: PNG files, and the image a dense mark layer becomes inside a PDF or an SVG
// (docs/mac/architecture.md §7.4). Core Graphics and ImageIO only, so it runs with no window.

public enum ExportError: Error, CustomStringConvertible, Equatable {
    case badScale(Double)
    case noImage
    case encoding(String)
    case noPages

    public var description: String {
        switch self {
        case .badScale(let scale): "PNG scale must be above 0, not \(scale)"
        case .noImage: "the chart could not be drawn into an image"
        case .encoding(let what): "could not write the \(what)"
        case .noPages: "a PDF needs at least one page"
        }
    }
}

/// The interaction an export keeps: the selection, highlight and Hide as they are now. Hover
/// never gets exported.
func exportedState(_ state: InteractionState?) -> InteractionState? {
    guard var state else { return nil }
    state.hover = nil
    return state.isEmpty ? nil : state
}

/// The largest side of a bitmap (in pixels) that the exports make
let maxImageSide = 16_384.0
private let maxImageArea = 16_384.0 * 16_384.0

/// The scale actually used: the one asked for, lowered only when the image would be bigger than
/// the largest bitmap we make (the web's limit, so both apps agree)
public func fitScale(_ scene: Scene, _ scale: Double) throws -> Double {
    guard scale > 0, scale.isFinite else { throw ExportError.badScale(scale) }
    let side = max(scene.width, scene.height, 1)
    let area = max(scene.width * scene.height, 1)
    return min(scale, maxImageSide / side, (maxImageArea / area).squareRoot())
}

/// A PNG of the scene at `scale` pixels per point (1×, 2× and 3× are the usual), tagged with the
/// matching resolution so other apps size it as the chart is on screen
public func pngData(
    _ scene: Scene, scale: Double = 2, interaction: InteractionState? = nil
) throws -> Data {
    let used = try fitScale(scene, scale)
    guard let image = renderImage(scene, scale: used, interaction: exportedState(interaction))
    else { throw ExportError.noImage }
    return try encodePNG(image, dpi: 72 * used)
}

func encodePNG(_ image: CGImage, dpi: Double? = nil) throws -> Data {
    let data = NSMutableData()
    guard
        let destination = CGImageDestinationCreateWithData(
            data, UTType.png.identifier as CFString, 1, nil)
    else { throw ExportError.encoding("PNG") }
    var properties: [CFString: Any] = [:]
    if let dpi {
        properties[kCGImagePropertyDPIWidth] = dpi
        properties[kCGImagePropertyDPIHeight] = dpi
    }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw ExportError.encoding("PNG") }
    return data as Data
}

/// The parts of a chart a vector file keeps as an image when it has too many marks: the
/// background, gridlines, lines, areas and marks, with the selection veiled over them. Axes,
/// headers, labels and legends stay vectors on top.
let denseImageLayers: SceneLayers = [.marks, .overlay]

/// The dense layer as a bitmap, in the scene's own point space. `scale` is pixels per point,
/// lowered to stay within the largest bitmap.
func denseLayerImage(
    _ scene: Scene, interaction: InteractionState?, scale: Double = 2
) throws -> CGImage {
    let used = try fitScale(scene, scale)
    let width = max(1, Int((scene.width * used).rounded()))
    let height = max(1, Int((scene.height * used).rounded()))
    guard
        let space = CGColorSpace(name: CGColorSpace.sRGB),
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw ExportError.noImage }
    context.interpolationQuality = .high
    context.translateBy(x: 0, y: CGFloat(height))
    context.scaleBy(x: CGFloat(used), y: -CGFloat(used))
    drawScene(scene, in: context, interaction: interaction, layers: denseImageLayers)
    guard let image = context.makeImage() else { throw ExportError.noImage }
    return image
}

/// Marks above this many make a PDF or SVG place the mark layer as an image
public let denseMarkThreshold = 20_000

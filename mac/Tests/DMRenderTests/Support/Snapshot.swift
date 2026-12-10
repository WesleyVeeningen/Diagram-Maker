import CoreGraphics
import DMRender
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

/// Offscreen chart snapshots (docs/mac/architecture.md §10.2): a scene is drawn into a bitmap
/// with Core Graphics, no window and no AppKit, and compared with a committed PNG.
///
/// Baselines are recorded per OS major version, because font rendering shifts between
/// releases: `Snapshots/macos27/bar-light.png`. A run on an OS with no folder of its own
/// compares against the newest folder, so a new macOS shows the drift as a tolerant
/// comparison instead of a missing file. `DM_RECORD_SNAPSHOTS=1 swift test` writes baselines.
///
/// The comparison is tolerant: a pixel counts as different when a channel moves by more than
/// `channelTolerance`, and the image fails when more than `maxDifferingFraction` of its pixels
/// differ. A failure attaches the actual image and a diff to the test run.
enum Snapshot {
    static let channelTolerance = 24
    static let maxDifferingFraction = 0.02

    static let directory: URL = {
        var url = URL(fileURLWithPath: #filePath)
        url.deleteLastPathComponent()  // Support
        url.deleteLastPathComponent()  // DMRenderTests
        return url.appending(path: "Snapshots")
    }()

    static var osMajor: Int { ProcessInfo.processInfo.operatingSystemVersion.majorVersion }

    static var recording: Bool { ProcessInfo.processInfo.environment["DM_RECORD_SNAPSHOTS"] == "1" }

    /// The folder to read baselines from: this OS, else the newest older one
    static func baselineFolder() -> URL? {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        let majors = names.compactMap { name -> Int? in
            name.hasPrefix("macos") ? Int(name.dropFirst(5)) : nil
        }
        let chosen = majors.filter { $0 <= osMajor }.max() ?? majors.max()
        return chosen.map { directory.appending(path: "macos\($0)") }
    }

    // MARK: Images

    struct Pixels {
        var width: Int
        var height: Int
        var bytes: [UInt8]  // RGBA, premultiplied, 8 bits
    }

    static func pixels(of image: CGImage) -> Pixels? {
        let width = image.width
        let height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let ok = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard
                let ctx = CGContext(
                    data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                    bytesPerRow: width * 4, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return ok ? Pixels(width: width, height: height, bytes: bytes) : nil
    }

    static func image(from pixels: Pixels) -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        var bytes = pixels.bytes
        return bytes.withUnsafeMutableBytes { buffer -> CGImage? in
            CGContext(
                data: buffer.baseAddress, width: pixels.width, height: pixels.height,
                bitsPerComponent: 8, bytesPerRow: pixels.width * 4, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()
        }
    }

    static func png(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard
            let destination = CGImageDestinationCreateWithData(
                data, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    static func decode(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    // MARK: Comparison

    struct Difference {
        var differing: Int
        var total: Int
        var fraction: Double { total == 0 ? 0 : Double(differing) / Double(total) }
        /// The actual image with differing pixels in red over a faded copy
        var diff: Pixels
    }

    static func compare(expected: Pixels, actual: Pixels) -> Difference? {
        guard expected.width == actual.width, expected.height == actual.height else { return nil }
        var diff = actual
        var differing = 0
        let count = expected.width * expected.height
        for p in 0..<count {
            let i = p * 4
            var worst = 0
            for c in 0..<4 {
                worst = max(worst, abs(Int(expected.bytes[i + c]) - Int(actual.bytes[i + c])))
            }
            if worst > channelTolerance {
                differing += 1
                diff.bytes[i] = 255
                diff.bytes[i + 1] = 0
                diff.bytes[i + 2] = 60
                diff.bytes[i + 3] = 255
            } else {
                for c in 0..<3 {
                    diff.bytes[i + c] = UInt8(255 - (255 - Int(actual.bytes[i + c])) / 4)
                }
                diff.bytes[i + 3] = 255
            }
        }
        return Difference(differing: differing, total: count, diff: diff)
    }

    /// Where the snapshot named `name` is recorded for this OS
    static func recordURL(_ name: String) -> URL {
        directory.appending(path: "macos\(osMajor)").appending(path: "\(name).png")
    }

    /// Checks `scene` against the committed snapshot `name`, or records it.
    static func verify(
        _ scene: Scene, named name: String, scale: Double = 2,
        interaction: InteractionState? = nil, sourceLocation: SourceLocation = #_sourceLocation
    ) throws {
        let image = try #require(
            renderImage(scene, scale: scale, interaction: interaction),
            "the bitmap context could not be made",
            sourceLocation: sourceLocation)
        let actual = try #require(png(image), sourceLocation: sourceLocation)
        if recording {
            let url = recordURL(name)
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try actual.write(to: url)
            return
        }
        guard let folder = baselineFolder() else {
            Attachment.record(actual, named: "\(name)-actual.png", sourceLocation: sourceLocation)
            Issue.record(
                "No snapshots are committed. Run DM_RECORD_SNAPSHOTS=1 swift test to record them.",
                sourceLocation: sourceLocation)
            return
        }
        let baselineURL = folder.appending(path: "\(name).png")
        guard let baselineData = try? Data(contentsOf: baselineURL),
            let baselineImage = decode(baselineData)
        else {
            Attachment.record(actual, named: "\(name)-actual.png", sourceLocation: sourceLocation)
            Issue.record(
                "No baseline \(baselineURL.path). Run DM_RECORD_SNAPSHOTS=1 swift test to record it.",
                sourceLocation: sourceLocation)
            return
        }
        guard let expectedPixels = pixels(of: baselineImage), let actualPixels = pixels(of: image),
            let difference = compare(expected: expectedPixels, actual: actualPixels)
        else {
            Attachment.record(actual, named: "\(name)-actual.png", sourceLocation: sourceLocation)
            Issue.record(
                "\(name): the size differs from the baseline (\(baselineImage.width) × \(baselineImage.height) against \(image.width) × \(image.height)).",
                sourceLocation: sourceLocation)
            return
        }
        if difference.fraction > maxDifferingFraction {
            Attachment.record(actual, named: "\(name)-actual.png", sourceLocation: sourceLocation)
            if let diffImage = Self.image(from: difference.diff), let diffPNG = png(diffImage) {
                Attachment.record(
                    diffPNG, named: "\(name)-diff.png", sourceLocation: sourceLocation)
            }
            Issue.record(
                "\(name): \(difference.differing) of \(difference.total) pixels differ (\(String(format: "%.2f", difference.fraction * 100))%, the limit is \(maxDifferingFraction * 100)%).",
                sourceLocation: sourceLocation)
        }
    }
}

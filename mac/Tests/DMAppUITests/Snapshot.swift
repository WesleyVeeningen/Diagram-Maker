import AppKit
import Foundation
import SwiftUI
import Testing

/// Offscreen view snapshots (architecture §10.2). The view goes into a borderless window that is
/// never shown, gets one run-loop turn to lay out, and is drawn into a bitmap with
/// `cacheDisplay`. Every render checks the headless rule: no window of this process became
/// visible and the frontmost app did not change.
///
/// Images are recorded per macOS major version, at a fixed 2× scale so a 1× runner draws the
/// same pixels count. A missing image is recorded; `DM_RECORD_SNAPSHOTS=1` re-records them all.
/// A mismatch attaches the actual image to the test run and writes it next to the temp folder.
@MainActor
enum Snapshot {
    static let scale: CGFloat = 2

    /// Where the committed images live: Tests/DMAppUITests/__Snapshots__/macOS-<major>/
    static let folder: URL = {
        var url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        url.append(path: "__Snapshots__")
        url.append(path: "macOS-\(ProcessInfo.processInfo.operatingSystemVersion.majorVersion)")
        return url
    }()

    /// A view as a bitmap, drawn offscreen in the given appearance
    static func render(
        _ view: some View, size: CGSize, appearance: NSAppearance.Name = .aqua,
        prepare: (() -> Void)? = nil
    ) throws -> NSBitmapImageRep {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier

        let window = NSWindow(
            contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless],
            backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: appearance)
        let hosting = NSHostingView(rootView: view)
        hosting.frame = CGRect(origin: .zero, size: size)
        window.contentView = hosting
        defer { window.close() }

        settle(hosting)
        if let prepare {
            prepare()
            settle(hosting)
        }

        let pixelsWide = Int(size.width * scale)
        let pixelsHigh = Int(size.height * scale)
        let bitmap = try #require(
            NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: pixelsWide, pixelsHigh: pixelsHigh,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = size
        hosting.cacheDisplay(in: hosting.bounds, to: bitmap)

        // The headless rule, checked on every render
        #expect(!window.isVisible, "the snapshot window became visible")
        #expect(NSWorkspace.shared.frontmostApplication?.processIdentifier == frontmost)
        #expect(!app.isActive)
        #expect(onScreenWindowCount() == 0, "the test process owns an on-screen window")
        return bitmap
    }

    /// Layout, then one turn of the run loop so AppKit-backed controls and geometry callbacks run
    static func settle(_ view: NSView) {
        view.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        view.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
    }

    static func onScreenWindowCount() -> Int {
        let ownPID = ProcessInfo.processInfo.processIdentifier
        let windows =
            CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID)
            as? [[String: Any]] ?? []
        return windows.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == ownPID }.count
    }

    /// Compare with the committed image, or record it
    static func assertMatches(
        _ bitmap: NSBitmapImageRep, named name: String, tolerance: Double = 0.005,
        sourceLocation: SourceLocation = #_sourceLocation
    ) throws {
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        let url = folder.appending(path: "\(name).png")
        let record = ProcessInfo.processInfo.environment["DM_RECORD_SNAPSHOTS"] == "1"
        if record || !FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try png.write(to: url)
            return
        }
        let expected = try #require(NSBitmapImageRep(data: try Data(contentsOf: url)))
        let difference = differingFraction(bitmap, expected)
        if difference > tolerance {
            Attachment.record(png, named: "\(name)-actual.png", sourceLocation: sourceLocation)
            let failed = FileManager.default.temporaryDirectory.appending(path: "dm-snapshots")
            try? FileManager.default.createDirectory(at: failed, withIntermediateDirectories: true)
            try? png.write(to: failed.appending(path: "\(name)-actual.png"))
            let percent = String(format: "%.2f", difference * 100)
            let message =
                "\(name): \(percent)% of pixels differ, \(tolerance * 100)% allowed. Actual: \(failed.path)"
            Issue.record(Comment(rawValue: message), sourceLocation: sourceLocation)
        }
    }

    /// The share of pixels whose colour differs by more than a small step in any channel
    static func differingFraction(_ a: NSBitmapImageRep, _ b: NSBitmapImageRep) -> Double {
        guard a.pixelsWide == b.pixelsWide, a.pixelsHigh == b.pixelsHigh,
            let left = rgba(a), let right = rgba(b)
        else { return 1 }
        var differing = 0
        for pixel in stride(from: 0, to: left.count, by: 4) {
            var delta = 0
            for channel in 0..<4 {
                delta = max(delta, abs(Int(left[pixel + channel]) - Int(right[pixel + channel])))
            }
            if delta > 20 { differing += 1 }
        }
        return Double(differing) / Double(a.pixelsWide * a.pixelsHigh)
    }

    /// The pixels as sRGB RGBA bytes, whatever format the bitmap was stored in
    static func rgba(_ bitmap: NSBitmapImageRep) -> [UInt8]? {
        guard let image = bitmap.cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { return nil }
        let width = bitmap.pixelsWide
        let height = bitmap.pixelsHigh
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard
                let context = CGContext(
                    data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                    bytesPerRow: width * 4, space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? bytes : nil
    }
}

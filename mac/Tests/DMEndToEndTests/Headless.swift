import AppKit
import DMAppUI
import Foundation
import SwiftUI
import Testing

/// The headless rule (architecture §10): nothing in this suite opens a window, activates the app
/// or changes the frontmost app. Each test takes a `Headless` guard at the start and checks it
/// at the end.
@MainActor
struct Headless {
    let frontmost: pid_t?

    init() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier
    }

    func check(sourceLocation: SourceLocation = #_sourceLocation) {
        #expect(
            NSWorkspace.shared.frontmostApplication?.processIdentifier == frontmost,
            "the frontmost app changed", sourceLocation: sourceLocation)
        #expect(!NSApplication.shared.isActive, sourceLocation: sourceLocation)
        #expect(
            Self.onScreenWindowCount() == 0, "the test process owns an on-screen window",
            sourceLocation: sourceLocation)
    }

    static func onScreenWindowCount() -> Int {
        let ownPID = ProcessInfo.processInfo.processIdentifier
        let windows =
            CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID)
            as? [[String: Any]] ?? []
        return windows.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == ownPID }.count
    }
}

/// Where the run's images and timings go, besides the test attachments: `DM_E2E_OUT`, or a
/// folder in the temporary directory
enum Output {
    static let folder: URL = {
        let path = ProcessInfo.processInfo.environment["DM_E2E_OUT"]
        let url =
            path.map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.temporaryDirectory.appending(path: "dm-e2e")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }()

    /// Attaches the bytes to the test run and writes them to the output folder
    static func attach(_ data: Data, named name: String) {
        Attachment.record(data, named: name)
        try? data.write(to: folder.appending(path: name))
    }

    static func png(_ image: CGImage) -> Data? {
        NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    }
}

/// The real shell drawn offscreen (architecture §10.2): a borderless window that is never shown,
/// a turn of the run loop to lay out, then `cacheDisplay` into a 2× bitmap
@MainActor
enum ShellSnapshot {
    static func render(
        _ document: WorkbookDocument, size: CGSize, appearance: NSAppearance.Name, turns: Int = 3
    ) throws -> Data {
        let window = NSWindow(
            contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless],
            backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: appearance)
        let controller = DragController(session: document.session)
        let hosting = NSHostingView(
            rootView: ShellView(controller: controller, layout: document.layout))
        hosting.frame = CGRect(origin: .zero, size: size)
        window.contentView = hosting
        defer { window.close() }

        settle(hosting, turns: turns)
        let scale: CGFloat = 2
        let bitmap = try #require(
            NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale),
                pixelsHigh: Int(size.height * scale), bitsPerSample: 8, samplesPerPixel: 4,
                hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
                bitsPerPixel: 0))
        bitmap.size = size
        hosting.cacheDisplay(in: hosting.bounds, to: bitmap)
        #expect(!window.isVisible)
        return try #require(bitmap.representation(using: .png, properties: [:]))
    }

    /// Layout and a few run-loop turns, so geometry callbacks run and the chart reports its size
    static func settle(_ view: NSView, turns: Int = 3) {
        for _ in 0..<turns {
            view.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        }
    }
}

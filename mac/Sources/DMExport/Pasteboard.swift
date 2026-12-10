import AppKit
import DMRender
import Foundation
import UniformTypeIdentifiers

/// The chart as something to drag out of the window: Finder and other apps take the PNG or the
/// PDF, whichever they prefer. Both are made when the destination asks, not when the drag starts,
/// so starting one costs nothing.
///
/// A view starts the drag with `NSDraggingItem(pasteboardWriter: ChartPasteboardItem(...))`, or
/// puts the item on the general pasteboard for Copy.
public final class ChartPasteboardItem: NSObject, NSPasteboardWriting {
    private let scene: Scene
    private let interaction: InteractionState?
    private let scale: Double
    private let title: String?

    public init(
        scene: Scene, interaction: InteractionState? = nil, scale: Double = 2, title: String? = nil
    ) {
        self.scene = scene
        self.interaction = interaction
        self.scale = scale
        self.title = title
    }

    /// Vector first: an app that can take a PDF gets the one with selectable text
    public func writableTypes(for pasteboard: NSPasteboard) -> [NSPasteboard.PasteboardType] {
        [.pdf, .png]
    }

    public func pasteboardPropertyList(forType type: NSPasteboard.PasteboardType) -> Any? {
        switch type {
        case .pdf:
            return try? pdfData(
                [PDFPage(scene: scene, interaction: interaction)],
                options: PDFOptions(pageSize: .fit, title: title))
        case .png:
            return try? pngData(scene, scale: scale, interaction: interaction)
        default:
            return nil
        }
    }
}

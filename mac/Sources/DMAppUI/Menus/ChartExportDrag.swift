import AppKit
import DMExport
import DMRender

// Dragging the chart out of the window to Finder or another app as a PNG or a PDF (#102). The
// drag itself is `ChartPasteboardItem` in DMExport, which makes both files when the destination
// asks; this is the AppKit side of starting one from the chart.

extension ChartView: NSDraggingSource {
    public func draggingSession(
        _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
    ) -> NSDragOperation {
        .copy
    }

    /// The item to drag or copy: the chart as it is now, with its selection and Hide
    var exportPasteboardItem: ChartPasteboardItem? {
        guard let scene = sheetView?.scene else { return nil }
        var state = interaction
        state.hidden = hiddenMarks
        return ChartPasteboardItem(scene: scene, interaction: state)
    }

    /// Starts a drag of the chart from `event`, which the pointer handling calls once the
    /// pointer has moved far enough to be a drag and not a click on a mark. Returns false when
    /// there is no chart to drag.
    @discardableResult
    func beginExportDrag(with event: NSEvent) -> Bool {
        guard let item = exportPasteboardItem,
            let bitmap = bitmapImageRepForCachingDisplay(in: bounds)
        else { return false }
        cacheDisplay(in: bounds, to: bitmap)
        let preview = NSImage(size: bounds.size)
        preview.addRepresentation(bitmap)
        let dragging = NSDraggingItem(pasteboardWriter: item)
        dragging.setDraggingFrame(bounds, contents: preview)
        beginDraggingSession(with: [dragging], event: event, source: self)
        return true
    }
}

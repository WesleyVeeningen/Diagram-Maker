import AppKit
import DMCompiler
import DMExport
import DMRender
import DMSession
import DMSpec
import PDFKit
import UniformTypeIdentifiers

// File › Export and Print (#102). The files themselves come from DMExport, which is the same code
// `dmtool export` runs; this is the part that asks where to save and what options to use, which
// no test can do without a window. The enabled rules and the content they export are plain
// functions of the session, and those are tested.

@MainActor
public enum ExportCommands {
    /// What a sheet exports right now: its scene and table as they are, with the selection
    public static func content(of session: WorkbookSession) -> ExportContent? {
        guard let sheetId = session.activeSheetId else { return nil }
        let view = session.view(for: sheetId)
        return ExportContent(
            scene: view.scene, table: view.marks, columns: view.columns,
            interaction: InteractionState(selection: view.selection),
            title: session.activeSheet?.name.string)
    }

    /// Whether there is something to write in this format
    public static func canExport(_ format: ExportFormat, _ context: CommandContext) -> Bool {
        guard let session = context.session, let content = content(of: session) else {
            return false
        }
        return format == .csv ? content.table != nil : content.scene != nil
    }

    /// Asks where to put the file, with the options of the format, and writes it
    public static func run(_ format: ExportFormat, session: WorkbookSession) {
        guard let content = content(of: session) else { return }
        let options = OptionsAccessory(format)
        let panel = NSSavePanel()
        panel.allowedContentTypes = [contentType(format)]
        panel.canCreateDirectories = true
        panel.isExtensionHidden = false
        panel.nameFieldStringValue =
            (content.title ?? "Chart") + "." + format.fileExtension
        panel.accessoryView = options.view
        let write: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let url = panel.url else { return }
            do {
                try exportFile(format, content, to: url, options.settings)
            } catch {
                NSAlert(error: error).runModal()
            }
        }
        if let window = NSApp.keyWindow {
            panel.beginSheetModal(for: window, completionHandler: write)
        } else {
            panel.begin(completionHandler: write)
        }
    }

    /// Print goes through the PDF: the same pages as File › Export › PDF, handed to the system's
    /// print panel, so the paper has the same vector chart and real text
    public static func print(session: WorkbookSession) {
        guard let content = content(of: session), content.scene != nil else { return }
        do {
            var settings = ExportSettings()
            settings.pdf = PDFOptions(pageSize: .fit, title: content.title)
            let data = try exportData(.pdf, content, settings)
            guard let document = PDFDocument(data: data),
                let operation = document.printOperation(
                    for: NSPrintInfo.shared, scalingMode: .pageScaleToFit, autoRotate: true)
            else { return }
            if let window = NSApp.keyWindow {
                operation.runModal(
                    for: window, delegate: nil, didRun: nil, contextInfo: nil)
            } else {
                operation.run()
            }
        } catch {
            NSAlert(error: error).runModal()
        }
    }

    static func contentType(_ format: ExportFormat) -> UTType {
        switch format {
        case .png: .png
        case .svg: .svg
        case .pdf: .pdf
        case .csv: .commaSeparatedText
        }
    }
}

/// The options a format has, shown under the file name in the save panel
@MainActor
private final class OptionsAccessory {
    let view: NSView?
    private let format: ExportFormat
    private let scale = NSPopUpButton()
    private let page = NSPopUpButton()
    private let orientation = NSPopUpButton()
    private let visibleOnly = NSButton(
        checkboxWithTitle: "Only the rows the chart shows", target: nil, action: nil)
    private let bom = NSButton(
        checkboxWithTitle: "Byte order mark (for Excel)", target: nil, action: nil)

    init(_ format: ExportFormat) {
        self.format = format
        let rows: [NSView]
        switch format {
        case .png:
            scale.addItems(withTitles: ["1×", "2×", "3×"])
            scale.selectItem(at: 1)
            rows = [Self.row("Scale", scale)]
        case .pdf:
            page.addItems(withTitles: ["A4", "Letter", "Size of the chart"])
            orientation.addItems(withTitles: ["Automatic", "Portrait", "Landscape"])
            rows = [Self.row("Page", page), Self.row("Orientation", orientation)]
        case .csv:
            rows = [visibleOnly, bom]
        case .svg:
            rows = []
        }
        if rows.isEmpty {
            view = nil
        } else {
            let stack = NSStackView(views: rows)
            stack.orientation = .vertical
            stack.alignment = .leading
            stack.spacing = 8
            stack.edgeInsets = NSEdgeInsets(top: 8, left: 16, bottom: 12, right: 16)
            view = stack
        }
    }

    private static func row(_ title: String, _ control: NSView) -> NSView {
        let label = NSTextField(labelWithString: title)
        let stack = NSStackView(views: [label, control])
        stack.spacing = 8
        return stack
    }

    var settings: ExportSettings {
        var settings = ExportSettings()
        switch format {
        case .png: settings.pngScale = Double(scale.indexOfSelectedItem + 1)
        case .pdf:
            settings.pdf.pageSize = [.a4, .letter, .fit][max(0, page.indexOfSelectedItem)]
            settings.pdf.orientation =
                [.auto, .portrait, .landscape][
                    max(0, orientation.indexOfSelectedItem)]
        case .csv:
            settings.visibleOnly = visibleOnly.state == .on
            settings.bom = bom.state == .on
        case .svg: break
        }
        return settings
    }
}

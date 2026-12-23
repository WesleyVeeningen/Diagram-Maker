import DMCompiler
import DMRender
import Foundation

// One entry point for every format, so the menu, the toolbar, drag and drop, Print and
// `dmtool export` all write the same bytes (docs/mac/architecture.md §7.4).

public enum ExportFormat: String, CaseIterable, Sendable {
    case png, svg, pdf, csv

    public var fileExtension: String { rawValue }

    public var mimeType: String {
        switch self {
        case .png: "image/png"
        case .svg: "image/svg+xml"
        case .pdf: "application/pdf"
        case .csv: "text/csv"
        }
    }

    /// A format from a file name's extension
    public init?(fileName: String) {
        guard let dot = fileName.lastIndex(of: ".") else { return nil }
        self.init(rawValue: fileName[fileName.index(after: dot)...].lowercased())
    }
}

/// What gets exported: the sheet as it is now. Filters and parameter values are already in the
/// scene and the table (they are what the query ran with), and the selection and Hide come in
/// `interaction`.
public struct ExportContent {
    public var scene: Scene?
    /// The query's result, for CSV
    public var table: MarkTable?
    /// The compiler's columns, for the CSV header captions
    public var columns: [QueryColumn]
    public var interaction: InteractionState?
    /// The sheet's name: the PDF's title and the SVG's
    public var title: String?

    public init(
        scene: Scene?, table: MarkTable? = nil, columns: [QueryColumn] = [],
        interaction: InteractionState? = nil, title: String? = nil
    ) {
        self.scene = scene
        self.table = table
        self.columns = columns
        self.interaction = interaction
        self.title = title
    }
}

public struct ExportSettings: Sendable {
    /// Pixels per point for PNG: 1, 2 or 3
    public var pngScale: Double = 2
    public var pdf = PDFOptions()
    /// CSV: only the rows of the marks the chart shows
    public var visibleOnly = false
    public var bom = false
    public var escapeFormulas = true
    public var denseThreshold = denseMarkThreshold

    public init() {}
}

public enum ExportFailure: Error, CustomStringConvertible, Equatable {
    case nothingToExport(ExportFormat)

    public var description: String {
        switch self {
        case .nothingToExport(.csv): "this sheet has no data to export yet"
        case .nothingToExport: "this sheet has nothing to draw yet"
        }
    }
}

/// The file's bytes for `format`
public func exportData(
    _ format: ExportFormat, _ content: ExportContent, _ settings: ExportSettings = .init()
) throws -> Data {
    switch format {
    case .csv:
        guard let table = content.table else { throw ExportFailure.nothingToExport(.csv) }
        var options = CSVOptions(
            columns: csvColumns(plan: content.columns, table: table),
            bom: settings.bom, escapeFormulas: settings.escapeFormulas)
        if settings.visibleOnly {
            guard let scene = content.scene else { throw ExportFailure.nothingToExport(.csv) }
            // Total rows (analytics) are drawn after the table's own rows: they aren't marks
            options.rows = visibleRows(of: scene, hidden: content.interaction?.hidden ?? [])
                .filter { $0 < table.rowCount }
        }
        // A table with no plan to caption it keeps its own column names
        if content.columns.isEmpty { options.columns = nil }
        return csvData(table, options: options)
    case .png:
        guard let scene = content.scene else { throw ExportFailure.nothingToExport(format) }
        return try pngData(scene, scale: settings.pngScale, interaction: content.interaction)
    case .svg:
        guard let scene = content.scene else { throw ExportFailure.nothingToExport(format) }
        return try svgData(
            scene,
            options: SVGOptions(
                interaction: content.interaction, title: content.title,
                denseThreshold: settings.denseThreshold))
    case .pdf:
        guard let scene = content.scene else { throw ExportFailure.nothingToExport(format) }
        var options = settings.pdf
        options.denseThreshold = settings.denseThreshold
        if options.title == nil { options.title = content.title }
        return try pdfData(
            [PDFPage(scene: scene, title: nil, interaction: content.interaction)],
            options: options)
    }
}

/// Writes the file. Never shows a panel: whoever asks has already chosen the place.
public func exportFile(
    _ format: ExportFormat, _ content: ExportContent, to url: URL,
    _ settings: ExportSettings = .init()
) throws {
    try exportData(format, content, settings).write(to: url, options: .atomic)
}

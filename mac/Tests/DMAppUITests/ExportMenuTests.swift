import DMExport
import DMSession
import Foundation
import PDFKit
import Testing

@testable import DMAppUI

/// File › Export and Print (#102). The save panel and the print panel need a window, so they are
/// never opened here: the rows, their enabled rules and the content they export are tested, and
/// the files come from DMExport (DMExportTests, dmtoolTests).
@Suite struct ExportMenuTests {
    static let ordersURL: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url.appending(path: "fixtures/orders.csv")
    }()

    static let rows: [(CommandID, ExportFormat)] = [
        (.exportPNG, .png), (.exportSVG, .svg), (.exportPDF, .pdf), (.exportCSV, .csv),
    ]

    @Test func `every export row and Print is wired, not a placeholder`() throws {
        for (id, _) in Self.rows + [(.print, .pdf)] {
            #expect(try #require(CommandTable.row(id)).isPlaceholder == false, "\(id)")
        }
    }

    @Test func `with no document, nothing exports`() throws {
        let none = CommandContext(session: nil)
        for (id, _) in Self.rows + [(.print, .pdf)] {
            #expect(try #require(CommandTable.row(id)).isEnabled(none) == false)
        }
    }

    @Test func `with a drawn sheet every format is enabled and exports its current state`()
        async throws
    {
        let session = WorkbookSession()
        try await session.openDataFile(Self.ordersURL)
        // An empty sheet has nothing to draw
        for (id, _) in Self.rows {
            #expect(
                try #require(CommandTable.row(id)).isEnabled(CommandContext(session: session))
                    == false)
        }
        session.addField("region", to: .rows)
        session.addField("sales", to: .columns)
        let sheetId = try #require(session.activeSheetId)
        let view = session.view(for: sheetId)
        session.debounce = .zero
        await view.settled()

        let context = CommandContext(session: session)
        for (id, _) in Self.rows + [(.print, .pdf)] {
            #expect(try #require(CommandTable.row(id)).isEnabled(context), "\(id)")
        }

        let content = try #require(ExportCommands.content(of: session))
        #expect(content.title == session.activeSheet?.name.string)
        let folder = FileManager.default.temporaryDirectory.appending(
            path: "dmexport-menu-\(UUID())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for (_, format) in Self.rows {
            let url = folder.appending(path: "chart.\(format.fileExtension)")
            try exportFile(format, content, to: url)
            #expect(try Data(contentsOf: url).count > 50, "\(format)")
        }
        let pdf = try #require(PDFDocument(url: folder.appending(path: "chart.pdf")))
        #expect(pdf.pageCount == 1)
        #expect(pdf.string?.contains("West") == true)
        await session.close()
    }

    @Test func `the save panel's types match the formats`() {
        #expect(ExportCommands.contentType(.png).preferredFilenameExtension == "png")
        #expect(ExportCommands.contentType(.svg).preferredFilenameExtension == "svg")
        #expect(ExportCommands.contentType(.pdf).preferredFilenameExtension == "pdf")
        #expect(ExportCommands.contentType(.csv).preferredFilenameExtension == "csv")
    }
}

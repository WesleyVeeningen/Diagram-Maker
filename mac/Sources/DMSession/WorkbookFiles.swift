import DMCore
import DMSpec
import DMWorkbook
import Foundation

/// Why a workbook file didn't open
public struct WorkbookFileError: Error, LocalizedError, Hashable, Sendable {
    public var message: String
    public var errorDescription: String? { message }

    public init(_ message: String) {
        self.message = message
    }
}

extension WorkbookSession {
    /// A session on a `.dmw` file. Its data isn't loaded: `attachData` reads each file.
    public convenience init(contentsOf url: URL) throws {
        let result = openWorkbook(data: try Data(contentsOf: url))
        guard let workbook = result.workbook else {
            throw WorkbookFileError(
                result.diagnostics.first?.message ?? "\(url.lastPathComponent) isn't a workbook")
        }
        self.init(workbook: workbook)
    }

    /// The workbook as `.dmw` bytes, in the canonical form the web app writes
    public func workbookData() -> Data {
        saveWorkbookData(workbook)
    }

    /// The files the data sources read, by data source id. Only local files: a server source has
    /// none.
    public var dataFileNames: [Id: String] {
        var names: [Id: String] = [:]
        for dataSource in workbook.dataSources {
            if case .file(let file) = dataSource.connection {
                names[dataSource.id] = file.fileName.string
            }
        }
        return names
    }

    /// Puts a field on Rows or Columns of the active sheet, one undo step. For `dmtool` and
    /// scripts; the window goes through the drop rules instead.
    @discardableResult
    public func addField(_ fieldId: Id, to shelf: ShelfName, aggregation: Aggregation? = nil)
        -> Bool
    {
        guard let sheetId = activeSheetId else { return false }
        return apply("Add \(fieldId.string)") { workbook in
            try addFieldToShelf(
                workbook, sheetId, fieldId, .shelf(shelf), NewPill(aggregation: aggregation))
        }
    }
}

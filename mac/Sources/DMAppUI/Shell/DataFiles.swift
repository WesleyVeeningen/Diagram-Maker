import AppKit
import DMSession
import DMSpec
import UniformTypeIdentifiers

/// The data files a workbook opens: what File › Open offers next to workbooks, and what a drop on
/// the window takes (port of `dataFilesFromDrop` in src/data). DMQuery reads the same list.
public enum DataFiles {
    /// By extension, as DMQuery picks the reader
    public static let extensions: Set<String> = [
        "csv", "tsv", "parquet", "pq", "json", "jsonl", "ndjson",
    ]

    /// For the open panel
    public static var contentTypes: [UTType] {
        extensions.sorted().compactMap { UTType(filenameExtension: $0) }
    }

    public static func isDataFile(_ url: URL) -> Bool {
        url.isFileURL && extensions.contains(url.pathExtension.lowercased())
    }

    /// Where a data file goes when it is opened on a window's workbook
    public enum Destination: Hashable, Sendable {
        /// The workbook waits for this file (it came from disk): read it in, keep the workbook
        case attach(Id)
        /// The workbook is empty: open a workbook on the file in this window
        case open
        /// The workbook has its own data: a new window, so nothing the user built is replaced
        case newWindow
    }

    public static func destination(of url: URL, in session: any ShellSession) -> Destination {
        if let id = session.dataSourceWaiting(for: url) { return .attach(id) }
        return session.workbook.dataSources.isEmpty ? .open : .newWindow
    }

    /// A drop on the window: the first data file opens, as on the web, but never over a workbook
    /// with data of its own. Returns whether the drop was taken. A file DuckDB can't read shows
    /// its message through `dataStatus`.
    @discardableResult
    public static func drop(_ urls: [URL], on session: any ShellSession) -> Bool {
        guard let url = urls.first(where: isDataFile) else { return false }
        if case .loading = session.dataStatus { return false }
        switch destination(of: url, in: session) {
        case .attach(let id):
            Task { try? await session.attachData(url, to: id) }
        case .open:
            Task { try? await session.openDataFile(url) }
        case .newWindow:
            NSDocumentController.shared.openDataFile(url, display: true) { _, _, error in
                if let error { NSApp.presentError(error) }
            }
        }
        return true
    }
}

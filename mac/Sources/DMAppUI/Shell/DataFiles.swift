import AppKit
import DMSession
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

    /// The data files on a drag pasteboard, in their order. A drop from Finder puts file URLs on
    /// it; anything else (text, a folder, a workbook) is not ours to open.
    public static func urls(on pasteboard: NSPasteboard) -> [URL] {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL]
        return (urls ?? []).filter(isDataFile)
    }

    /// A drop on the window: the first data file opens, as on the web. Returns whether the drop
    /// was taken.
    @discardableResult
    public static func drop(_ urls: [URL], on session: any ShellSession) -> Bool {
        guard let url = urls.first(where: isDataFile) else { return false }
        if case .loading = session.dataStatus { return false }
        Task { try? await session.openDataFile(url) }
        return true
    }
}

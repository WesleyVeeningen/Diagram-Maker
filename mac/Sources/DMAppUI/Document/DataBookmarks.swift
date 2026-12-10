import DMSpec
import Foundation

/// Where the app remembers the data files of `.dmw` workbooks (architecture §8.4): one
/// security-scoped bookmark per workbook file and data source, in a file in the app's container.
/// Never in the workbook: the schema is strict, and a path from one machine means nothing on
/// another. A workbook that has no bookmark (it came from the web, or from another Mac) opens
/// anyway and its sheets say "Locate orders.csv…".
public struct DataBookmarkStore: Sendable {
    public let file: URL

    public init(file: URL) {
        self.file = file
    }

    /// `Application Support/<app>/DataFileBookmarks.json`, inside the sandbox container when the
    /// app is sandboxed
    public static var standard: DataBookmarkStore {
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let app = Bundle.main.bundleIdentifier ?? "app.diagrammaker"
        return DataBookmarkStore(
            file: base.appending(path: app).appending(path: "DataFileBookmarks.json"))
    }

    /// workbook path -> data source id -> bookmark data
    private typealias Table = [String: [String: Data]]

    private func load() -> Table {
        guard let data = try? Data(contentsOf: file),
            let table = try? JSONDecoder().decode(Table.self, from: data)
        else { return [:] }
        return table
    }

    /// Remembers `dataFile` for this data source of this workbook
    public func remember(_ dataFile: URL, for dataSource: Id, in workbook: URL) throws {
        let bookmark: Data
        do {
            bookmark = try dataFile.bookmarkData(
                options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil)
        } catch {
            // Outside the sandbox some volumes refuse scoped bookmarks: a plain one still finds the file
            bookmark = try dataFile.bookmarkData(
                options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        }
        var table = load()
        table[workbook.standardizedFileURL.path, default: [:]][dataSource.string] = bookmark
        try FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(table).write(to: file, options: .atomic)
    }

    /// The remembered file, if it still exists. The caller starts and stops access to it.
    public func resolve(_ dataSource: Id, in workbook: URL) -> URL? {
        guard let bookmark = load()[workbook.standardizedFileURL.path]?[dataSource.string]
        else { return nil }
        var stale = false
        for options: URL.BookmarkResolutionOptions in [.withSecurityScope, []] {
            if let url = try? URL(
                resolvingBookmarkData: bookmark, options: options.union(.withoutUI),
                relativeTo: nil, bookmarkDataIsStale: &stale),
                FileManager.default.fileExists(atPath: url.path)
            {
                return url
            }
        }
        return nil
    }

    /// A workbook that moved takes its bookmarks along
    public func move(from old: URL, to new: URL) throws {
        var table = load()
        guard let entry = table[old.standardizedFileURL.path] else { return }
        table[new.standardizedFileURL.path] = entry
        try JSONEncoder().encode(table).write(to: file, options: .atomic)
    }
}

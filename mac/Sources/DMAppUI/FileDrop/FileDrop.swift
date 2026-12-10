import AppKit
import DMCore
import DMQuery
import DMSession
import DMSpec
import UniformTypeIdentifiers

/// Files dragged from Finder onto a workbook window (docs/mac/architecture.md §8.1):
/// - A `.dmw` or `.dmwx` opens in its own window, or comes to the front when it is open already.
/// - A CSV, Parquet or JSON file goes into this window's workbook: it fills in a data source that
///   waits for that file, opens on a blank workbook, and otherwise is added as one more data
///   source with a sheet of its own.
///
/// The Dock icon needs nothing here: AppKit hands a file dropped there to
/// `DocumentController.openDocument`, which opens a workbook and starts a new workbook on a data
/// file. The tests call both paths with file URLs, as a drop would; nothing is registered.
public enum FileDrop {
    /// What a drop does
    public enum Action: Hashable, Sendable {
        /// Workbooks open as documents of their own
        case openWorkbooks([URL])
        /// A data file goes into this window's workbook
        case data(URL, Destination)
    }

    /// Where a data file dropped on a window goes
    public enum Destination: Hashable, Sendable {
        /// A data source of this workbook waits for this file: read it in
        case attach(Id)
        /// The workbook is blank: open on the file, as File › Open does
        case open
        /// The workbook has data of its own: add the file as another data source
        case add
    }

    /// The document type of a workbook file, by its extension
    public static func workbookType(of url: URL) -> UTType? {
        guard url.isFileURL else { return nil }
        switch url.pathExtension.lowercased() {
        case "dmw": return .workbook
        case "dmwx": return .packagedWorkbook
        default: return nil
        }
    }

    /// What dropping these files on a window with this session does. Workbooks win over data
    /// files; of the data files only the first is taken, as on the web.
    public static func actions(for urls: [URL], in session: any ShellSession) -> [Action] {
        var actions: [Action] = []
        let workbooks = urls.filter { workbookType(of: $0) != nil }
        if !workbooks.isEmpty { actions.append(.openWorkbooks(workbooks)) }
        if let url = urls.first(where: DataFiles.isDataFile) {
            let destination: Destination =
                if let id = session.dataSourceWaiting(for: url) {
                    .attach(id)
                } else if session.workbook.dataSources.isEmpty {
                    .open
                } else {
                    .add
                }
            actions.append(.data(url, destination))
        }
        return actions
    }

    /// The window's drop: performs `actions(for:in:)` and returns whether anything was taken. A
    /// data file DuckDB can't read reports through the session's `dataStatus`.
    @discardableResult
    public static func drop(
        _ urls: [URL], on session: any ShellSession,
        controller: NSDocumentController = .shared, display: Bool = true
    ) -> Bool {
        var taken = false
        for action in actions(for: urls, in: session) {
            switch action {
            case .openWorkbooks(let workbooks):
                for url in workbooks {
                    open(url, with: controller, display: display) { _, error in
                        if let error, display { NSApp.presentError(error) }
                    }
                }
                taken = true
            case .data(let url, let destination):
                // One file at a time: a drop while another file is read is refused
                if case .loading = session.dataStatus { continue }
                taken = true
                switch destination {
                case .attach(let id):
                    Task { try? await session.attachData(url, to: id) }
                case .open:
                    Task { try? await session.openDataFile(url) }
                case .add:
                    if let session = session as? any DataSourceAdding {
                        Task { try? await session.addDataFile(url) }
                    } else {
                        controller.openDataFile(url, display: display) { _, _, _ in }
                    }
                }
            }
        }
        return taken
    }

    /// Opens a workbook file as a document, or brings it forward when it is open already. The
    /// type comes from the extension, so it doesn't depend on what Launch Services knows.
    public static func open(
        _ url: URL, with controller: NSDocumentController = .shared, display: Bool = true,
        completion: @escaping (NSDocument?, (any Error)?) -> Void = { _, _ in }
    ) {
        guard let type = workbookType(of: url) else {
            completion(
                nil, WorkbookDocumentError.unreadable("\(url.lastPathComponent) isn't a workbook"))
            return
        }
        if let open = controller.document(for: url) {
            if display { open.showWindows() }
            completion(open, nil)
            return
        }
        do {
            // Made and read here rather than by `makeDocument(withContentsOf:ofType:)`, which
            // only accepts types the running bundle declares: the same document, in any process
            let document =
                type == .packagedWorkbook ? PackagedWorkbookDocument() : WorkbookDocument()
            try document.read(from: url, ofType: type.identifier)
            document.fileURL = url
            document.fileType = type.identifier
            document.fileModificationDate =
                try? url.resourceValues(forKeys: [.contentModificationDateKey])
                .contentModificationDate
            controller.addDocument(document)
            controller.noteNewRecentDocumentURL(url)
            if display {
                document.makeWindowControllers()
                document.showWindows()
            }
            completion(document, nil)
        } catch {
            completion(nil, error)
        }
    }
}

/// A session that can take one more data source from a file
public protocol DataSourceAdding: AnyObject {
    func addDataFile(_ url: URL) async throws
}

extension WorkbookSession: DataSourceAdding {
    /// Adds the file as a new data source with a sheet of its own, as one undo step ("Add
    /// orders.csv") that selects the new sheet and is made only once the file has been read. A
    /// file DuckDB can't read leaves the workbook and the undo and redo stacks as they were.
    ///
    /// The session reads a file into a data source that is already in the workbook, so the
    /// source goes in first with undo registration off, and comes out again the same way; the
    /// step itself is then registered with the fields the file gave.
    public func addDataFile(_ url: URL) async throws {
        if case .loading(let fileName) = dataStatus { throw SessionError.busy(fileName: fileName) }
        let fileName = url.lastPathComponent
        let format = try formatOfFile(fileName)
        let taken = workbook.dataSources.map(\.id)
        let base = idFromFileName(fileName)
        let id = taken.contains(base) ? nextId(base.string, taken: taken) : base
        let name = JSString(prettyName(base.string))
        let placeholder = DataSource(
            id: id, name: name,
            connection: .file(
                FileConnection(fileName: JSString(fileName), format: format, embedded: false)),
            fields: [], weekStart: .sunday)
        let label = "Add \(fileName)"

        let placed = withoutUndo { apply(label) { try addDataSource($0, placeholder) } }
        guard placed else { throw SpecError("\(fileName) can't be added to this workbook") }
        do {
            try await attachData(url, to: id)
        } catch {
            withoutUndo { removeDataSource(id, label: label) }
            throw error
        }
        // Undone from under the load: the user took the workbook elsewhere, so it stays there
        guard let read = findDataSource(workbook, id) else { throw CancellationError() }
        withoutUndo { removeDataSource(id, label: label) }

        let sheetId = nextId(
            "sheet", taken: workbook.sheets.map(\.id) + workbook.dashboards.map(\.id))
        let added = apply(label, select: sheetId) { workbook in
            try addSheet(
                addDataSource(workbook, read),
                NewSheet(dataSourceId: id, id: sheetId, name: name))
        }
        guard added else { throw SpecError("\(fileName) can't be added to this workbook") }
    }

    private func removeDataSource(_ id: Id, label: String) {
        apply(label) { workbook in
            var after = workbook
            after.dataSources.removeAll { $0.id == id }
            return after
        }
    }

    /// Runs `edit` with the undo manager's registration off: the edit happens, no step is kept
    private func withoutUndo<Result>(_ edit: () -> Result) -> Result {
        guard let undoManager else { return edit() }
        undoManager.disableUndoRegistration()
        defer { undoManager.enableUndoRegistration() }
        return edit()
    }
}

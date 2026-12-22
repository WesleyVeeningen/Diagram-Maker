import AppKit
import DMCore
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Synchronization
import UniformTypeIdentifiers

// The AppKit lifecycle (architecture §8.1): one NSDocument per open file, its window built in
// code, SwiftUI inside an NSHostingController. DocumentGroup is not used: an NSDocument can be
// made, read and written in a test with no window.

extension UTType {
    /// `.dmw`: a workbook as JSON. The `app.diagrammaker` prefix is a placeholder (§14, Q1).
    nonisolated public static let workbook = UTType(
        exportedAs: "app.diagrammaker.workbook", conformingTo: .json)
    /// `.dmwx`: a workbook with its data packaged in. Not a zip archive as far as the system
    /// knows, so Archive Utility never claims it.
    nonisolated public static let packagedWorkbook = UTType(
        exportedAs: "app.diagrammaker.packaged-workbook", conformingTo: .data)
}

public enum WorkbookDocumentError: Error, LocalizedError {
    case unreadable(String)
    /// A save found no state to write: it didn't go through `save(to:…)`
    case noSnapshot
    case dataNotLoaded(String)

    public var errorDescription: String? {
        switch self {
        case .unreadable(let message): message
        case .noSnapshot: "The workbook couldn't be prepared for saving."
        case .dataNotLoaded(let name):
            "The data of \(name) is still loading. Try saving again in a moment."
        }
    }
}

/// What a save writes, taken on the main actor so the write itself can run on another thread
nonisolated enum SaveBody: Sendable {
    case workbookText(Data)
    case package(Workbook, [Id: PackageData], generations: [Id: Int])
}

/// What the document knows about the Parquet bytes of its packaged data, to tell unchanged data
/// (written back as it was read) from data that was loaded again
nonisolated struct PackageState: Sendable {
    /// What the file on disk holds, per data source
    var stamps: [Id: DataStamp] = [:]
    /// The session's load generation of the data that those stamps describe
    var generations: [Id: Int] = [:]
}

/// One open workbook. It reads and writes `.dmw` and `.dmwx` through DMWorkbook and keeps the
/// workbook in a `WorkbookSession`, whose edits register on this document's undo manager, so the
/// dirty dot and autosave follow them. A new document is empty until a data file is opened into
/// it. `PackagedWorkbookDocument` is the class AppKit makes for a `.dmwx`.
///
/// Reading and writing:
/// - Opening reads the spec on the main thread (a few milliseconds even for a huge package: the
///   zip's directory and two small entries). The Parquet data is read, checked and loaded into
///   DuckDB afterwards, off the main thread.
/// - Saving is asynchronous (`canAsynchronouslyWrite`): the main actor takes a snapshot (the
///   workbook, and the Parquet of any data that changed), and the write runs on another thread.
/// - Autosave is in place. A `.dmwx` whose data didn't change is saved by cloning the file and
///   rewriting its tail, so an autosave never copies the data (§5.4, R9).
@objc(WorkbookDocument)
public class WorkbookDocument: NSDocument {
    /// One session for the document's life: the window holds it, so a revert loads into it
    public let session: WorkbookSession
    public let layout = ShellLayout()

    /// Where data file bookmarks are kept. Tests give each document a store of its own.
    public var bookmarks = DataBookmarkStore.standard

    /// Set when the last save wrote a package the web viewer refuses
    public private(set) var packageWarning: String?
    /// The data sources whose file this Mac has no bookmark for: their sheets say "Locate …"
    public private(set) var missingDataFiles: [Id: String] = [:]
    /// The databases this workbook reads, the connect sheet, and the Keychain rule on reopen
    public private(set) lazy var databases = DatabaseSources(session: session) { [weak self] in
        self?.windowControllers.first?.window
    }

    nonisolated let pending = Mutex<SaveBody?>(nil)
    nonisolated let packageState = Mutex<PackageState>(PackageState())
    nonisolated let lastReport = Mutex<PackageWriteReport?>(nil)
    /// Opening and attaching data, so a revert or a close can stop it
    private var loadTask: Task<Void, Never>?

    public required override init() {
        session = WorkbookSession()
        super.init()
        session.undoManager = undoManager
        hasUndoManager = true
    }

    /// Nothing in it yet: a data file opened from File › Open goes into this window
    public var isBlank: Bool {
        session.workbook.dataSources.isEmpty && fileURL == nil && !isDocumentEdited
    }

    /// Waits until the data of the workbook is read. For tests, and for scripts.
    public func settled() async {
        await loadTask?.value
    }

    public override func close() {
        loadTask?.cancel()
        databases.closeAll()
        let session = session
        super.close()
        Task { await session.close() }
    }

    nonisolated public override class var autosavesInPlace: Bool { true }
    nonisolated public override class var preservesVersions: Bool { true }

    nonisolated public override class var readableTypes: [String] {
        [UTType.workbook.identifier, UTType.packagedWorkbook.identifier]
    }

    /// A workbook can be saved as either: Save As and Duplicate can turn a `.dmw` into a `.dmwx`
    nonisolated public override class var writableTypes: [String] {
        [UTType.workbook.identifier, UTType.packagedWorkbook.identifier]
    }

    nonisolated public override class func isNativeType(_ type: String) -> Bool {
        type == UTType.workbook.identifier || type == UTType.packagedWorkbook.identifier
    }

    // MARK: Reading

    nonisolated public override func read(from data: Data, ofType typeName: String) throws {
        guard typeName != UTType.packagedWorkbook.identifier else {
            throw WorkbookDocumentError.unreadable("A packaged workbook is read from its file")
        }
        try readText(data, from: nil)
    }

    nonisolated public override func read(from url: URL, ofType typeName: String) throws {
        if typeName == UTType.packagedWorkbook.identifier {
            let result = unpackWorkbook(contentsOf: url, limits: .app, includeData: false)
            guard case .opened(let contents) = result else {
                throw WorkbookDocumentError.unreadable(
                    result.diagnostics.first?.message ?? "This file isn't a packaged workbook")
            }
            packageState.withLock { $0 = PackageState(stamps: contents.stamps, generations: [:]) }
            deliver(contents.workbook, package: (url, contents.paths))
        } else {
            try readText(try Data(contentsOf: url), from: url)
        }
    }

    nonisolated private func readText(_ data: Data, from url: URL?) throws {
        let result = openWorkbook(data: data)
        guard let workbook = result.workbook else {
            let message = result.diagnostics.first?.message ?? "This file isn't a workbook"
            throw WorkbookDocumentError.unreadable(message)
        }
        packageState.withLock { $0 = PackageState() }
        deliver(workbook, package: nil)
    }

    /// Puts what was read in the session, on the main thread, and starts reading the data
    nonisolated private func deliver(_ workbook: Workbook, package: (URL, [Id: String])?) {
        let apply = { [self] in
            MainActor.assumeIsolated {
                let before = session.workbook
                session.load(workbook)
                // A `.dmw` keeps the data already read for each source read the same way as
                // before; a package brings its own
                session.forgetLoadedData(
                    except: package == nil ? Self.readTheSameWay(before, workbook) : [])
                undoManager?.removeAllActions()
                loadData(package: package)
            }
        }
        if Thread.isMainThread { apply() } else { DispatchQueue.main.sync(execute: apply) }
    }

    /// The sources whose table can stay across a revert: read from a file before and after, or
    /// from the same database table. Rows read from a database never stay under a source that
    /// now names a file, which a package would then carry (#104).
    static func readTheSameWay(_ before: Workbook, _ after: Workbook) -> Set<Id> {
        Set(
            after.dataSources.compactMap { source in
                switch (findDataSource(before, source.id)?.connection, source.connection) {
                case (.file?, .file): source.id
                case (.server(let old)?, .server(let new)) where old == new: source.id
                default: nil
                }
            })
    }

    /// Loads the data the workbook needs, one source after the other, off the main thread: the
    /// Parquet of a package, or the files of a `.dmw` the user has told us about
    private func loadData(package: (url: URL, paths: [Id: String])?) {
        loadTask?.cancel()
        let sources = session.workbook.dataSources
        let session = session
        loadTask = Task { [weak self] in
            for source in sources {
                // A database table: the Keychain login, else the connect sheet (#104)
                if case .server = source.connection, !Task.isCancelled {
                    await self?.databases.reconnect(source.id)
                    continue
                }
                guard !Task.isCancelled, case .file(let file) = source.connection else { continue }
                if file.embedded, let package {
                    guard let path = package.paths[source.id] else { continue }
                    do {
                        let parquet = try await readPackageData(at: package.url, path: path)
                        try await session.attachEmbedded(parquet, to: source.id)
                        if let generation = session.dataGeneration(of: source.id) {
                            self?.packageState.withLock { $0.generations[source.id] = generation }
                        }
                    } catch {
                        // The session shows the failure on the sheet; the rest still load
                    }
                } else {
                    await self?.attachDataFile(of: source, fileName: file.fileName.string)
                }
            }
            self?.persistBookmarks()
            self?.databases.showWaiting()
        }
    }

    /// A `.dmw`'s data file: the remembered one, else the one beside the workbook, else it is
    /// missing and the sheet says "Locate …". The workbook opens either way.
    private func attachDataFile(of source: DataSource, fileName: String) async {
        guard session.dataGeneration(of: source.id) == nil else { return }
        var candidates: [URL] = []
        if let workbookURL = fileURL, let remembered = bookmarks.resolve(source.id, in: workbookURL)
        {
            candidates.append(remembered)
        }
        // The name comes from the workbook, which may be someone else's: only a plain file name
        // directly inside the workbook's own folder is tried, never a path out of it
        if let folder = fileURL?.deletingLastPathComponent().standardizedFileURL
            .resolvingSymlinksInPath(), let sibling = Self.siblingURL(named: fileName, in: folder)
        {
            candidates.append(sibling)
        }
        for url in candidates where FileManager.default.isReadableFile(atPath: url.path) {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if (try? await session.attachData(url, to: source.id)) != nil {
                missingDataFiles[source.id] = nil
                return
            }
        }
        missingDataFiles[source.id] = fileName
    }

    /// `folder/name` when `name` is a plain file name that stays in `folder` after symlinks are
    /// resolved; nil for `../x.csv`, `a/b.csv`, an absolute path, or a link that leads out
    static func siblingURL(named name: String, in folder: URL) -> URL? {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0")
        else { return nil }
        let candidate = folder.appending(path: name).resolvingSymlinksInPath()
        guard candidate.deletingLastPathComponent().path == folder.path else { return nil }
        return candidate
    }

    /// The user picked the file for a data source that was missing ("Locate orders.csv…")
    public func locateData(for dataSourceId: Id, at url: URL) async throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        try await session.attachData(url, to: dataSourceId)
        missingDataFiles[dataSourceId] = nil
        persistBookmarks()
    }

    /// Asks for the missing data file in an open panel. Never called without a window.
    public func promptToLocate(_ dataSourceId: Id) {
        guard let name = missingDataFiles[dataSourceId],
            let window = windowControllers.first?.window
        else { return }
        let panel = NSOpenPanel()
        panel.message = "Locate \(name)"
        panel.nameFieldStringValue = name
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let url = panel.url else { return }
            Task { try? await self?.locateData(for: dataSourceId, at: url) }
        }
    }

    /// Remembers where each data file of this workbook came from, in the app's container
    private func persistBookmarks() {
        guard let workbookURL = fileURL else { return }
        for source in session.workbook.dataSources {
            guard let url = session.dataFileURL(for: source.id) else { continue }
            try? bookmarks.remember(url, for: source.id, in: workbookURL)
        }
    }

    // MARK: Writing

    public override func canAsynchronouslyWrite(
        to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType
    ) -> Bool { true }

    /// Takes the snapshot on the main actor (exporting the Parquet of data that changed), then
    /// lets AppKit write it on another thread
    public override func save(
        to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType,
        completionHandler: @escaping @Sendable ((any Error)?) -> Void
    ) {
        Task { @MainActor in
            do {
                let body = try await makeSnapshot(ofType: typeName)
                pending.withLock { $0 = body }
            } catch {
                completionHandler(error)
                return
            }
            super.save(to: url, ofType: typeName, for: saveOperation) { error in
                // AppKit calls this on the main thread
                MainActor.assumeIsolated { if error == nil { self.didSave(type: typeName) } }
                completionHandler(error)
            }
        }
    }

    /// A workbook value, and for a package the Parquet of each embedded source: the bytes of the
    /// file on disk where the data didn't change, an export where it did
    func makeSnapshot(ofType typeName: String) async throws -> SaveBody {
        let workbook = session.workbook
        guard typeName == UTType.packagedWorkbook.identifier else {
            return .workbookText(saveWorkbookData(workbook))
        }
        let embedded = withEmbeddedData(workbook)
        let state = packageState.withLock { $0 }
        let onDisk = fileType == UTType.packagedWorkbook.identifier && fileURL != nil
        var data: [Id: PackageData] = [:]
        var generations: [Id: Int] = [:]
        for source in embeddedSources(embedded) {
            let generation = session.dataGeneration(of: source.id)
            if onDisk, let stamp = state.stamps[source.id],
                generation == nil || generation == state.generations[source.id]
            {
                data[source.id] = .unchanged(stamp)
                continue
            }
            guard let generation else {
                throw WorkbookDocumentError.dataNotLoaded(source.name.string)
            }
            data[source.id] = .bytes(try await session.exportParquet(source.id))
            generations[source.id] = generation
        }
        return .package(embedded, data, generations: generations)
    }

    nonisolated public override func write(
        to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType,
        originalContentsURL absoluteOriginalContentsURL: URL?
    ) throws {
        let taken = pending.withLock { value -> SaveBody? in
            defer { value = nil }
            return value
        }
        // Duplicate writes a copy without going through `save(to:…)`: take the snapshot here,
        // from what the main actor holds (a `.dmw` only; a package needs its data exported first)
        let body = taken ?? duplicateSnapshot(ofType: typeName)
        guard let body else { throw WorkbookDocumentError.noSnapshot }
        switch body {
        case .workbookText(let data):
            try data.write(to: url)
        case .package(let workbook, let data, let generations):
            let previous = absoluteOriginalContentsURL ?? fileURL
            let report = try writePackage(workbook, data: data, previous: previous, to: url)
            packageState.withLock {
                $0.stamps = report.stamps
                $0.generations.merge(generations) { _, new in new }
            }
            lastReport.withLock { $0 = report }
        }
    }

    nonisolated private func duplicateSnapshot(ofType typeName: String) -> SaveBody? {
        guard typeName != UTType.packagedWorkbook.identifier, Thread.isMainThread else {
            return nil
        }
        return MainActor.assumeIsolated { .workbookText(saveWorkbookData(session.workbook)) }
    }

    private func didSave(type typeName: String) {
        persistBookmarks()
        guard typeName == UTType.packagedWorkbook.identifier,
            let report = lastReport.withLock({ $0 })
        else {
            packageWarning = nil
            return
        }
        guard report.exceedsWebViewerLimit else {
            packageWarning = nil
            return
        }
        let size = Double(report.fileSize) / 1_048_576
        packageWarning =
            "This package is \(Int(size)) MB. The web viewer refuses packages over 512 MB, so it won't open this one."
        if let window = windowControllers.first?.window, window.isVisible {
            let alert = NSAlert()
            alert.messageText = "The web viewer can't open this package"
            alert.informativeText = packageWarning ?? ""
            alert.beginSheetModal(for: window)
        }
    }

    /// A `.dmw`'s bytes, for callers that don't go through a save (copy, Share). A package is
    /// written to a file, never held in memory.
    public override func data(ofType typeName: String) throws -> Data {
        guard typeName != UTType.packagedWorkbook.identifier else {
            throw WorkbookDocumentError.unreadable("A packaged workbook is written to a file")
        }
        return saveWorkbookData(session.workbook)
    }

    public override func makeWindowControllers() {
        addWindowController(WorkbookWindowController(document: self))
        databases.showWaiting()
    }
}

/// What AppKit makes for a `.dmwx`: the same document, with its own place to decide how a package
/// is versioned (R9)
@objc(PackagedWorkbookDocument)
public final class PackagedWorkbookDocument: WorkbookDocument {
    nonisolated public override class var preservesVersions: Bool { true }
}

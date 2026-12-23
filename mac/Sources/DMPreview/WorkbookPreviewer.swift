import CoreGraphics
import DMCore
import DMDashboard
import DMRender
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Synchronization
import os

/// Finds the data file behind a data source of a `.dmw`. Never asked about a `.dmwx`: a package's
/// preview only reads what is inside the package.
public struct DataLocator: Sendable {
    let locate: @Sendable (_ dataSourceId: Id, _ fileName: String, _ workbook: URL) -> URL?

    public init(
        _ locate:
            @escaping @Sendable (_ dataSourceId: Id, _ fileName: String, _ workbook: URL)
            -> URL?
    ) {
        self.locate = locate
    }

    /// The file of that name directly beside the workbook, as the document looks for it. Only a
    /// plain file name that stays in the workbook's folder after symlinks counts. In a sandboxed
    /// Quick Look extension the folder is usually out of reach, and the card is drawn instead.
    public static let besideWorkbook = DataLocator { _, fileName, workbook in
        guard !fileName.isEmpty, fileName != ".", fileName != "..", !fileName.contains("/"),
            !fileName.contains("\0")
        else { return nil }
        let folder = workbook.deletingLastPathComponent().standardizedFileURL
            .resolvingSymlinksInPath()
        let candidate = folder.appending(path: fileName).resolvingSymlinksInPath()
        guard candidate.deletingLastPathComponent().path == folder.path,
            FileManager.default.isReadableFile(atPath: candidate.path)
        else { return nil }
        return candidate
    }

    /// Never finds anything: a `.dmw` always previews as its card
    public static let none = DataLocator { _, _, _ in nil }
}

/// Turns a workbook file into a preview (docs/mac/architecture.md §8.5). For a `.dmwx` it opens
/// the package, loads the embedded Parquet into a throwaway session and runs the real pipeline
/// for the first dashboard, or the first sheet when there is no dashboard. For a `.dmw` it does
/// the same when `locator` finds the data, and draws the summary card when it doesn't. Whatever
/// goes over the budget draws the card too.
///
/// The Quick Look extensions call this and nothing else, and so do the tests.
public struct WorkbookPreviewer: Sendable {
    public var budget: PreviewBudget
    public var locator: DataLocator
    /// The size a sheet is drawn at, in points
    public var sheetSize = CGSize(width: 800, height: 500)
    /// The space an automatic dashboard fills, in points
    public var dashboardSize = CGSize(width: 1024, height: 720)
    /// Runs once the data is loaded and before anything is drawn. Tests hold the preview here.
    var afterLoad: (@Sendable () async -> Void)?

    public init(budget: PreviewBudget = .preview, locator: DataLocator = .besideWorkbook) {
        self.budget = budget
        self.locator = locator
    }

    private static let log = Logger(subsystem: "app.diagrammaker", category: "preview")

    /// The preview of the workbook at `url`. Never throws: a file that can't be read is a card
    /// that says so.
    ///
    /// The whole of it runs under `budget.time`, opening the file included. The clock, the file
    /// and the card all stay off the main actor, so a busy main thread can't make the answer
    /// late; only the drawing goes to it, which `WorkbookSession` needs. Previews in one process
    /// take turns at drawing, so each one's memory is measured on its own.
    @concurrent
    public func preview(of url: URL) async -> WorkbookPreview {
        let clock = ContinuousClock()
        let start = clock.now
        let title = url.deletingPathExtension().lastPathComponent
        let progress = Progress()

        let outcome =
            await withDeadline(budget.time) { await self.run(url, progress) }
            ?? .fallback(.tookTooLong)

        let elapsed = clock.now - start
        switch outcome {
        case .drawn(let content, let size, let tiles):
            Self.log.debug(
                "\(title, privacy: .private) drawn in \(String(describing: elapsed), privacy: .public)"
            )
            return WorkbookPreview(
                content: content, size: size, elapsed: elapsed, memoryGrowth: progress.growth,
                tiles: tiles)
        case .fallback(let reason):
            Self.log.debug(
                "\(title, privacy: .private) as a card: \(reason.message, privacy: .public)")
            // What was read before the budget ran out; nothing when the file itself was too much
            let summary = WorkbookSummary(progress.workbook ?? Workbook(), title: title)
            let (size, tiles) = SummaryCard.tiles(summary, reason)
            return WorkbookPreview(
                content: .summary(summary, reason), size: size, elapsed: elapsed,
                memoryGrowth: progress.growth, tiles: tiles)
        }
    }

    /// What a running preview has got to, for the card when the clock stops it. Written by the
    /// work and read by the caller, which may be on different threads.
    final class Progress: Sendable {
        private let state = Mutex<(workbook: Workbook?, growth: Int)>((nil, 0))

        var workbook: Workbook? {
            get { state.withLock { $0.workbook } }
            set { state.withLock { $0.workbook = newValue } }
        }

        var growth: Int {
            get { state.withLock { $0.growth } }
            set { state.withLock { $0.growth = newValue } }
        }
    }

    private func run(_ url: URL, _ progress: Progress) async -> Outcome {
        let prepared = await prepare(url)
        let plan: Plan
        switch prepared {
        case .failure(let failure):
            progress.workbook = failure.workbook
            return .fallback(failure.reason)
        case .success(let value):
            plan = value
            progress.workbook = value.workbook
        }
        return await drawInTurn(plan, progress)
    }

    @MainActor
    private func drawInTurn(_ plan: Plan, _ progress: Progress) async -> Outcome {
        await DrawingTurns.shared.take {
            // Cancelled while it waited: the deadline has already answered with the card
            if Task.isCancelled { return .fallback(.tookTooLong) }
            let baseline = MemoryProbe.footprint()
            let outcome = await self.draw(plan, baseline: baseline)
            progress.growth = max(0, MemoryProbe.footprint() - baseline)
            return outcome
        }
    }

    // MARK: Opening

    /// The largest spec a preview reads: `workbook.json` in a package, or a whole `.dmw`. Real
    /// workbooks are a few hundred KB at most.
    public static let maxSpecBytes = 16 << 20

    /// A workbook as read from disk, and for a package where its data is
    struct OpenedFile: Sendable {
        var workbook: Workbook
        /// Set for a `.dmwx`: the Parquet entry and its size per embedded source
        var package: PackageIndex?
    }

    struct PackageIndex: Sendable {
        var paths: [Id: String]
        var stamps: [Id: DataStamp]
    }

    /// Why a file can't be drawn, with the workbook when it was read, for the card
    struct PrepareFailure: Error {
        var reason: PreviewFallback
        var workbook: Workbook?
    }

    /// Opens and plans off the main actor, so a huge or hostile file never holds up the clock
    @concurrent
    func prepare(_ url: URL) async -> Result<Plan, PrepareFailure> {
        let file: OpenedFile
        switch open(url) {
        case .failure(let reason): return .failure(PrepareFailure(reason: reason, workbook: nil))
        case .success(let opened): file = opened
        }
        if Task.isCancelled {
            return .failure(PrepareFailure(reason: .tookTooLong, workbook: file.workbook))
        }
        return plan(file, url: url).mapError {
            PrepareFailure(reason: $0, workbook: file.workbook)
        }
    }

    func open(_ url: URL) -> Result<OpenedFile, PreviewFallback> {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if url.pathExtension.lowercased() == "dmwx" {
            // The data entries are not inflated here: only their sizes are read, for the budget.
            // The cap bounds what the spec and the data together may claim to inflate to.
            let cap = budget.dataBytes + Self.maxSpecBytes
            if size > cap { return .failure(.tooMuchData(bytes: size)) }
            let limits = PackageLimits(maxEntries: PackageLimits.app.maxEntries, maxTotalBytes: cap)
            let result = unpackWorkbook(contentsOf: url, limits: limits, includeData: false)
            guard case .opened(let contents) = result else {
                return .failure(
                    .failed(result.diagnostics.first?.message ?? "This file can't be opened"))
            }
            return .success(
                OpenedFile(
                    workbook: contents.workbook,
                    package: PackageIndex(paths: contents.paths, stamps: contents.stamps)))
        }
        if size > Self.maxSpecBytes { return .failure(.tooMuchData(bytes: size)) }
        guard let data = try? Data(contentsOf: url) else {
            return .failure(.failed("This file can't be read"))
        }
        let result = openWorkbook(data: data)
        guard let workbook = result.workbook else {
            return .failure(
                .failed(result.diagnostics.first?.message ?? "This file isn't a workbook"))
        }
        return .success(OpenedFile(workbook: workbook, package: nil))
    }

    // MARK: Planning

    enum Target: Hashable, Sendable {
        case dashboard(Dashboard)
        case sheet(Id)
    }

    enum Load: Sendable {
        /// A Parquet entry inside the package
        case packaged(Id, package: URL, path: String)
        /// A `.dmw`'s file, found by the locator
        case file(Id, URL)
    }

    struct Plan: Sendable {
        var workbook: Workbook
        var target: Target
        var loads: [Load]
    }

    /// What to draw and which data it needs, checked against the data budget before anything is
    /// read
    func plan(_ file: OpenedFile, url: URL) -> Result<Plan, PreviewFallback> {
        let workbook = file.workbook
        guard let target = target(in: workbook) else { return .failure(.nothingToDraw) }

        let sheetIds: [Id]
        switch target {
        case .sheet(let id): sheetIds = [id]
        case .dashboard(let dashboard):
            sheetIds = solveLayout(dashboard, viewport: dashboardViewport).zones.compactMap {
                if case .sheet(let item) = $0.item { return item.sheetId }
                return nil
            }
        }
        let sheets = Dictionary(
            workbook.sheets.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var sourceIds: [Id] = []
        for id in sheetIds {
            guard let sheet = sheets[id] else { continue }
            if !sourceIds.contains(sheet.dataSourceId) { sourceIds.append(sheet.dataSourceId) }
        }

        var loads: [Load] = []
        var bytes = 0
        for id in sourceIds {
            guard let source = findDataSource(workbook, id) else {
                return .failure(.failed("A sheet's data source is missing"))
            }
            guard case .file(let connection) = source.connection else {
                return .failure(.failed("Open the workbook to connect to \(source.name.string)"))
            }
            let fileName = connection.fileName.string
            if let package = file.package {
                // Inside the package or nowhere: a source that isn't packaged is never looked
                // for beside the file
                guard connection.embedded, let path = package.paths[id] else {
                    return .failure(.dataMissing(fileName: fileName))
                }
                bytes += package.stamps[id]?.byteLength ?? 0
                loads.append(.packaged(id, package: url, path: path))
            } else {
                guard !connection.embedded,
                    let found = locator.locate(id, fileName, url)
                else { return .failure(.dataMissing(fileName: fileName)) }
                bytes += (try? found.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                loads.append(.file(id, found))
            }
        }
        if bytes > budget.dataBytes { return .failure(.tooMuchData(bytes: bytes)) }
        return .success(Plan(workbook: workbook, target: target, loads: loads))
    }

    /// The first dashboard in tab order, else the first sheet. Linear in the number of tabs.
    func target(in workbook: Workbook) -> Target? {
        let dashboards = Set(workbook.dashboards.map(\.id))
        if let id = workbook.order.first(where: dashboards.contains),
            let dashboard = workbook.dashboards.first(where: { $0.id == id })
        {
            return .dashboard(dashboard)
        }
        if let dashboard = workbook.dashboards.first { return .dashboard(dashboard) }
        let sheets = Set(workbook.sheets.map(\.id))
        if let id = workbook.order.first(where: sheets.contains) ?? workbook.sheets.first?.id {
            return .sheet(id)
        }
        return nil
    }

    private var dashboardViewport: DMDashboard.Size {
        DMDashboard.Size(width: dashboardSize.width, height: dashboardSize.height)
    }

    // MARK: Drawing

    enum Outcome: Sendable {
        case drawn(WorkbookPreview.Content, CGSize, [Tile])
        case fallback(PreviewFallback)
    }

    /// Loads the data into a throwaway session and runs the pipeline. The session is closed on
    /// every path, which also removes DuckDB's working folder.
    @MainActor
    private func draw(_ plan: Plan, baseline: Int) async -> Outcome {
        let session = WorkbookSession(workbook: plan.workbook)
        session.debounce = .zero
        let outcome = await draw(plan, in: session, baseline: baseline)
        await session.close()
        return outcome
    }

    @MainActor
    private func draw(_ plan: Plan, in session: WorkbookSession, baseline: Int) async -> Outcome {
        do {
            for load in plan.loads {
                try Task.checkCancellation()
                switch load {
                case .packaged(let id, let package, let path):
                    let parquet = try await readPackageData(at: package, path: path)
                    try await session.attachEmbedded(parquet, to: id)
                case .file(let id, let url):
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    try await session.attachData(url, to: id)
                }
                if let over = overMemory(baseline) { return .fallback(over) }
            }
        } catch is CancellationError {
            return .fallback(.tookTooLong)
        } catch {
            return .fallback(.failed(describe(error)))
        }
        await afterLoad?()
        if Task.isCancelled { return .fallback(.tookTooLong) }

        let outcome: Outcome
        switch plan.target {
        case .sheet(let id): outcome = await drawSheet(id, in: session)
        case .dashboard(let dashboard): outcome = await drawDashboard(dashboard, in: session)
        }
        if Task.isCancelled { return .fallback(.tookTooLong) }
        if let over = overMemory(baseline) { return .fallback(over) }
        return outcome
    }

    private func overMemory(_ baseline: Int) -> PreviewFallback? {
        let growth = MemoryProbe.footprint() - baseline
        return growth > budget.memoryBytes ? .tooMuchMemory(bytes: growth) : nil
    }

    @MainActor
    private func drawSheet(_ id: Id, in session: WorkbookSession) async -> Outcome {
        switch await scene(of: id, size: sheetSize, in: session) {
        case .success(let scene):
            let size = CGSize(width: scene.width, height: scene.height)
            return .drawn(
                .sheet(id), size,
                [Tile(rect: CGRect(origin: .zero, size: size), kind: .scene(scene))])
        case .failure(let reason):
            return .fallback(reason)
        }
    }

    @MainActor
    private func drawDashboard(_ dashboard: Dashboard, in session: WorkbookSession) async
        -> Outcome
    {
        let layout = solveLayout(dashboard, viewport: dashboardViewport)
        let titleHeight: CGFloat = 28
        let inset: CGFloat = 8
        var tiles: [Tile] = []
        for zone in layout.zones {
            let rect = CGRect(
                x: zone.rect.x, y: zone.rect.y, width: zone.rect.width, height: zone.rect.height)
            switch zone.item {
            case .sheet(let item):
                var chart = rect
                if item.showTitle, let sheet = findSheet(session.workbook, item.sheetId) {
                    tiles.append(
                        Tile(
                            rect: CGRect(
                                x: rect.minX + inset, y: rect.minY + inset,
                                width: max(0, rect.width - 2 * inset), height: titleHeight - inset),
                            kind: .text(sheet.name.string, .tileTitle)))
                    chart = CGRect(
                        x: rect.minX, y: rect.minY + titleHeight, width: rect.width,
                        height: max(1, rect.height - titleHeight))
                }
                switch await scene(of: item.sheetId, size: chart.size, in: session) {
                case .success(let scene):
                    tiles.append(Tile(rect: chart, kind: .scene(scene)))
                case .failure(let reason):
                    return .fallback(reason)
                }
            case .text(let text):
                tiles.append(
                    Tile(
                        rect: rect.insetBy(dx: inset, dy: inset), kind: .text(text.string, .body)))
            default:
                // Legends, filter cards and controls are for working with a dashboard, not for a
                // glance at it
                break
            }
        }
        if tiles.isEmpty { return .fallback(.nothingToDraw) }
        return .drawn(
            .dashboard(dashboard.id),
            CGSize(width: layout.canvas.width, height: layout.canvas.height), tiles)
    }

    /// Runs one sheet's pipeline at `size` and waits for its scene. A cancelled preview closes
    /// the session, which stops the query.
    @MainActor
    private func scene(of id: Id, size: CGSize, in session: WorkbookSession) async
        -> Result<DMRender.Scene, PreviewFallback>
    {
        let view = session.view(for: id)
        session.setViewport(
            Viewport(width: max(1, size.width), height: max(1, size.height)), for: id)
        let phase = await withTaskCancellationHandler {
            await view.settled()
        } onCancel: {
            Task { @MainActor in await session.close() }
        }
        switch phase {
        case .ready:
            guard let scene = view.scene else { return .failure(.nothingToDraw) }
            return .success(scene)
        case .failed(let message):
            return .failure(.failed(message))
        case .idle, .loading:
            return .failure(.nothingToDraw)
        }
    }
}

/// An error as one line for the card
private func describe(_ error: any Error) -> String {
    if let error = error as? LocalizedError, let text = error.errorDescription { return text }
    return String(describing: error)
}

// MARK: Taking turns

/// Previews in one process draw one at a time. Finder asks for many thumbnails at once; drawing
/// them together would charge each one for the others' memory and slow them all past the clock.
@MainActor
final class DrawingTurns {
    static let shared = DrawingTurns()

    private var busy = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func take<Value>(_ body: () async -> Value) async -> Value {
        if busy {
            await withCheckedContinuation { waiting.append($0) }
        }
        busy = true
        defer {
            if waiting.isEmpty {
                busy = false
            } else {
                // The turn passes straight on, so nobody can slip in between
                waiting.removeFirst().resume()
            }
        }
        return await body()
    }
}

// MARK: The deadline

/// Who finished first: the work or the clock. Either may call from any thread.
private final class Race<Value: Sendable>: Sendable {
    private let continuation: Mutex<CheckedContinuation<Value?, Never>?>

    init(_ continuation: CheckedContinuation<Value?, Never>) {
        self.continuation = Mutex(continuation)
    }

    /// True for the first caller only
    @discardableResult
    func finish(_ value: Value?) -> Bool {
        let first = continuation.withLock { held in
            defer { held = nil }
            return held
        }
        guard let first else { return false }
        first.resume(returning: value)
        return true
    }
}

/// `work`'s value, or nil when `limit` passes first. The work is cancelled then and finishes on
/// its own (closing its session), while the caller already goes on with the card. Called from a
/// nonisolated context, so the clock runs on the global pool and never waits for the main actor.
func withDeadline<Value: Sendable>(
    _ limit: Duration, _ work: @escaping @Sendable () async -> Value
) async -> Value? {
    await withCheckedContinuation { (continuation: CheckedContinuation<Value?, Never>) in
        let race = Race(continuation)
        let clock = Task {
            try? await Task.sleep(for: limit)
            return Task.isCancelled ? false : race.finish(nil)
        }
        let worker = Task {
            let value = await work()
            if race.finish(value) { clock.cancel() }
        }
        Task {
            if await clock.value { worker.cancel() }
        }
    }
}

import DMCompiler
import DMCore
import DMPostgres
import DMQuery
import DMRender
import DMSpec
import Foundation
import Observation
import os

/// Where opening a data file is
public enum DataStatus: Hashable, Sendable {
    case idle
    /// A file is being read into DuckDB
    case loading(fileName: String)
    case failed(fileName: String, message: String)
}

/// Why the session turned a request down
public enum SessionError: Error, LocalizedError, Hashable {
    /// One file at a time: another one is still being read
    case busy(fileName: String)

    public var errorDescription: String? {
        switch self {
        case .busy(let fileName): "Still opening \(fileName). Try again once it is open."
        }
    }
}

/// One open workbook and everything that is not spec: the DuckDB engine with the files read into
/// it, the views of the sheets, the result cache and undo. The one owner of the pipeline glue
/// (docs/mac/architecture.md §3.2): the window, `dmtool` and the end-to-end tests all drive this
/// object, and none of them compiles, queries or builds a scene on its own.
///
/// Port of the dispatch part of src/ui/store, src/ui/canvas/pipeline.ts and session.ts:
/// - Every change to a sheet is a new revision. The previous query is cancelled, and an answer
///   that still arrives for an older revision is dropped.
/// - Queries start `debounce` (30 ms) after the last change, so a burst runs one query.
/// - A sheet that doesn't compile keeps its last good scene, with the diagnostics.
/// - A small result cache draws undo-style flips without a query, in the same turn.
/// - A new viewport rebuilds the scene only. Hover and selection never reach the pipeline.
@Observable
public final class WorkbookSession {
    public private(set) var workbook: Workbook
    /// The sheet on screen. Switching tabs is not an undo step.
    public private(set) var activeSheetId: Id?
    /// The dashboard on screen, or nil when the active sheet is. Not an undo step either.
    public internal(set) var activeDashboardId: Id?
    /// The last change, for the status bar: "Add Region to Rows"
    public private(set) var lastChange: String?
    public private(set) var dataStatus: DataStatus = .idle

    /// The document's undo manager, so the dirty dot and Undo in the Edit menu work
    @ObservationIgnored public var undoManager: UndoManager? {
        get { recorder.undoManager }
        set { recorder.undoManager = newValue }
    }
    /// The clock the 500 ms merge window reads. Tests move it instead of waiting.
    @ObservationIgnored public var now: () -> ContinuousClock.Instant {
        get { recorder.now }
        set { recorder.now = newValue }
    }
    /// How long a query waits after the last change
    @ObservationIgnored public var debounce: Duration = .milliseconds(30)
    /// Today, as an ISO date, for relative date filters. Passed in, so tests don't read the clock.
    @ObservationIgnored public var today: () -> String = { isoToday() }
    /// The viewport a new view starts with, until its chart reports a size
    @ObservationIgnored public var defaultViewport = Viewport(width: 800, height: 500)

    @ObservationIgnored private let recorder = UndoRecorder()
    @ObservationIgnored private var engineStore: DuckDBEngine?
    /// A sheet's own view, and one per sheet tile on a dashboard
    @ObservationIgnored var views: [ViewKey: SheetView] = [:]
    @ObservationIgnored var cache = ResultCache()
    /// One DuckDB run per query, however many views wait for it
    @ObservationIgnored let sharedQueries = SharedQueries()
    /// What each dashboard's editor shows besides the spec: selection, a drag, a draft
    @ObservationIgnored var dashboardStates: [Id: DashboardState] = [:]
    /// Filter card members and bounds, and colour domains, apart from the marks so a busy filter
    /// card never pushes a sheet's rows out (FilterDomains.swift)
    @ObservationIgnored var domainCache = ResultCache(capacity: 64)
    /// Domain queries on their way, so the same one asked twice at once runs once
    @ObservationIgnored var domainQueries: [ResultCache.Key: Task<MarkTable, any Error>] = [:]
    /// Data sources whose table is in DuckDB, with a generation that goes up on every load
    @ObservationIgnored private(set) var loaded: [Id: Int] = [:]
    @ObservationIgnored private var loadCount = 0
    /// The file each data source was last read from, for the document's bookmarks (#94)
    @ObservationIgnored private var loadedFiles: [Id: URL] = [:]
    @ObservationIgnored private let log = Logger(subsystem: "app.diagrammaker", category: "session")
    /// Queries sent to DuckDB, for the tests: a burst of changes runs one, and views that ask
    /// for the same query share one
    var queryCount: Int { sharedQueries.runs }
    /// Runs after a query answers and before its revision is checked. Tests hold an answer here
    /// to make it arrive late.
    @ObservationIgnored var afterQuery: (() async -> Void)?

    public init(workbook: Workbook = createWorkbook(), undoManager: UndoManager? = nil) {
        self.workbook = workbook
        self.activeSheetId = workbook.order.first { findSheet(workbook, $0) != nil }
        recorder.restore = { [weak self] snapshot, label in
            self?.restore(snapshot, label: label)
        }
        self.undoManager = undoManager
    }

    /// Stops every query and removes DuckDB's working folder
    public func close() async {
        for view in views.values { view.task?.cancel() }
        await engineStore?.close()
        engineStore = nil
    }

    /// Puts a workbook read from disk in place of the one open (opening a file, Revert To Saved).
    /// The window keeps this session; data already read stays, under the same data source ids,
    /// and every view runs again. Not an undo step: the document clears its undo stack.
    public func load(_ workbook: Workbook) {
        self.workbook = workbook
        activeSheetId = workbook.order.first { findSheet(workbook, $0) != nil }
        activeDashboardId = nil
        lastChange = nil
        recorder.closeStep()
        refreshViews(force: true)
    }

    func engine() throws -> DuckDBEngine {
        if let engineStore { return engineStore }
        let made = try DuckDBEngine()
        engineStore = made
        return made
    }

    // MARK: Workbook edits

    public var activeSheet: Sheet? {
        activeSheetId.flatMap { findSheet(workbook, $0) }
    }

    public func selectSheet(_ id: Id) {
        guard findSheet(workbook, id) != nil else { return }
        activeSheetId = id
        activeDashboardId = nil
        _ = view(for: id)
    }

    /// Runs a command as one undo step (port of `dispatch` in editorStore.ts). A command that
    /// changes nothing adds no step, and the same merge key within 500 ms folds into the step
    /// before.
    @discardableResult
    public func dispatch(_ command: Command) -> DispatchResult {
        run(command.label, mergeKey: command.mergeKey, select: command.select, command.apply)
    }

    /// Runs one edit as one undo step. Returns false when the edit threw; an edit that changes
    /// nothing adds no step but still counts as done.
    @discardableResult
    public func apply(_ label: String, select: Id? = nil, _ edit: (Workbook) throws -> Workbook)
        -> Bool
    {
        var choose: (@Sendable (Workbook) -> Id?)?
        if let select { choose = { _ in select } }
        return run(label, mergeKey: nil, select: choose, edit).isDone
    }

    /// Pick an aggregation for a pill: the pill menu's SUM, AVG and COUNT
    @discardableResult
    public func setAggregation(_ aggregation: Aggregation, pillId: Id) -> Bool {
        guard let sheetId = activeSheetId else { return false }
        let name = aggregation.rawValue.uppercased()
        return apply("Change Aggregation to \(name)") { workbook in
            try DMSpec.setAggregation(workbook, sheetId, pillId, aggregation)
        }
    }

    public func setMarkType(_ markType: MarkType, layerId: Id) {
        guard let sheetId = activeSheetId else { return }
        apply("Change Mark Type") { workbook in
            guard let sheetIndex = workbook.sheets.firstIndex(where: { $0.id == sheetId }),
                let layerIndex = workbook.sheets[sheetIndex].layers.firstIndex(where: {
                    $0.id == layerId
                })
            else { throw SpecError("Unknown layer \"\(layerId)\"") }
            var after = workbook
            after.sheets[sheetIndex].layers[layerIndex].markType = markType
            return after
        }
    }

    private func run(
        _ label: String, mergeKey: String?, select: (@Sendable (Workbook) -> Id?)?,
        _ edit: (Workbook) throws -> Workbook
    ) -> DispatchResult {
        guard let after = try? edit(workbook) else { return .failed }
        guard after != workbook else { return .unchanged }
        commit(after, label: label, mergeKey: mergeKey, select: select?(after))
        return .changed
    }

    private func commit(_ after: Workbook, label: String, mergeKey: String? = nil, select: Id?) {
        let before = Snapshot(workbook: workbook, activeSheetId: activeSheetId)
        // A command may show a dashboard (New Dashboard, a layout edit) or a sheet
        let showsDashboard = select.map { id in after.dashboards.contains { $0.id == id } } ?? false
        if let select { activeDashboardId = showsDashboard ? select : nil }
        set(after, active: showsDashboard ? activeSheetId : select ?? activeSheetId, label: label)
        if recorder.merge(mergeKey) { return }
        recorder.register(before: before, label: label, mergeKey: mergeKey)
    }

    /// Undo and redo: put the snapshot back and register the opposite step
    private func restore(_ snapshot: Snapshot, label: String) {
        let current = Snapshot(workbook: workbook, activeSheetId: activeSheetId)
        set(snapshot.workbook, active: snapshot.activeSheetId, label: label)
        recorder.register(before: current, label: label, mergeKey: nil)
    }

    private func set(_ workbook: Workbook, active: Id?, label: String) {
        self.workbook = workbook
        let valid = active.flatMap { findSheet(workbook, $0) } != nil
        activeSheetId = valid ? active : workbook.order.first { findSheet(workbook, $0) != nil }
        lastChange = label
        if let id = activeDashboardId, !workbook.dashboards.contains(where: { $0.id == id }) {
            activeDashboardId = nil
        }
        refreshViews()
    }

    // MARK: Data

    /// Reads a data file into DuckDB and opens a workbook on it, one undo step (port of
    /// `useOpenFile` and `openDataSourceCommand`): one data source, one sheet.
    public func openDataFile(_ url: URL) async throws {
        let name = url.lastPathComponent
        try checkNotLoading()
        dataStatus = .loading(fileName: name)
        do {
            let dataSource = try await engine().loadDataSource(.url(url))
            markLoaded(dataSource.id)
            loadedFiles[dataSource.id] = url
            let workbook = try addSheet(
                addDataSource(createWorkbook(), dataSource),
                NewSheet(dataSourceId: dataSource.id, id: "sheet1", name: "Sheet 1"))
            dataStatus = .idle
            commit(workbook, label: "Open \(name)", select: "sheet1")
        } catch {
            log.error("Could not open \(name, privacy: .public): \(error, privacy: .public)")
            dataStatus = .failed(fileName: name, message: Self.message(error))
            throw error
        }
    }

    /// Reads the file behind a data source of the open workbook into DuckDB, keeping its id and
    /// the user's field edits. For a workbook opened from disk, and for `dmtool`. Not an undo
    /// step: the data isn't spec.
    public func attachData(_ url: URL, to dataSourceId: Id) async throws {
        try checkNotLoading()
        guard let existing = findDataSource(workbook, dataSourceId) else {
            throw SpecError("Unknown data source \"\(dataSourceId)\"")
        }
        dataStatus = .loading(fileName: url.lastPathComponent)
        do {
            let dataSource = try await engine().loadDataSource(.url(url), existing: existing)
            markLoaded(dataSource.id)
            loadedFiles[dataSource.id] = url
            var after = workbook
            if let index = after.dataSources.firstIndex(where: { $0.id == dataSourceId }) {
                after.dataSources[index] = dataSource
            }
            dataStatus = .idle
            workbook = after
            refreshViews(force: true)
        } catch {
            dataStatus = .failed(
                fileName: url.lastPathComponent, message: Self.message(error))
            throw error
        }
    }

    // MARK: Database tables (#104)

    /// Reads a database table into DuckDB and opens a workbook on it, one undo step, like
    /// `openDataFile`. The connection is the connect sheet's: the session keeps no login. Nothing
    /// is logged, since a database message could carry what was typed into the sheet.
    ///
    /// - Parameter onRows: the rows read so far, after each batch
    public func openDatabaseTable(
        _ request: DatabaseTableRequest, from database: DatabaseConnection,
        onRows: (@Sendable (Int) -> Void)? = nil
    ) async throws {
        let name = request.table
        try checkNotLoading()
        dataStatus = .loading(fileName: name)
        do {
            let dataSource = try await engine().loadDatabaseTable(
                request, from: database, onBatch: onRows)
            markLoaded(dataSource.id)
            let workbook = try addSheet(
                addDataSource(createWorkbook(), dataSource),
                NewSheet(dataSourceId: dataSource.id, id: "sheet1", name: "Sheet 1"))
            dataStatus = .idle
            commit(workbook, label: "Open \(name)", select: "sheet1")
        } catch {
            databaseReadFailed(name, error)
            throw error
        }
    }

    /// Reads the table behind a database source of the open workbook (again): a reopened
    /// workbook, Refresh Data Source. Keeps its id, name, connection and the user's field edits.
    /// Not an undo step. A failed or cancelled read leaves the last extract in place.
    public func attachDatabaseTable(
        from database: DatabaseConnection, to dataSourceId: Id,
        onRows: (@Sendable (Int) -> Void)? = nil
    ) async throws {
        try checkNotLoading()
        guard let existing = findDataSource(workbook, dataSourceId),
            case .server(let connection) = existing.connection
        else { throw SpecError("Unknown database source \"\(dataSourceId)\"") }
        let name = existing.name.string
        // DuckDB folds the case of names, so `ds_A` is `ds_a`: rows from a database must never
        // land in another source's table, whose data a .dmwx packs
        let folded = dataSourceId.string.lowercased()
        guard
            !workbook.dataSources.contains(where: {
                $0.id != dataSourceId && $0.id.string.lowercased() == folded
            })
        else {
            let error = DatabaseError(
                .refused,
                "Another data source's id differs from \"\(dataSourceId)\" only in letter case, so this table isn't read"
            )
            dataStatus = .failed(fileName: name, message: error.message)
            throw error
        }
        dataStatus = .loading(fileName: name)
        do {
            let dataSource = try await engine().loadDatabaseTable(
                DatabaseTableRequest(connection), from: database, existing: existing,
                onBatch: onRows)
            markLoaded(dataSource.id)
            var after = workbook
            if let index = after.dataSources.firstIndex(where: { $0.id == dataSourceId }) {
                after.dataSources[index] = dataSource
            }
            dataStatus = .idle
            workbook = after
            refreshViews(force: true)
        } catch {
            databaseReadFailed(name, error)
            throw error
        }
    }

    /// A read the user cancelled isn't a failure: the status goes back to idle
    private func databaseReadFailed(_ name: String, _ error: any Error) {
        dataStatus =
            error is CancellationError
            ? .idle : .failed(fileName: name, message: Self.message(error))
    }

    // MARK: Packaged data (#94)

    /// Goes up every time the data source's table is read again; nil while it isn't loaded. The
    /// document compares it to know whether a source's data changed since the last save.
    public func dataGeneration(of id: Id) -> Int? { loaded[id] }

    /// The file the data source was last read from, when it came from a file on disk
    public func dataFileURL(for id: Id) -> URL? { loadedFiles[id] }

    /// The table of a data source as Parquet bytes, for a `.dmwx`
    public func exportParquet(_ id: Id) async throws -> Data {
        try await engine().exportParquet(id)
    }

    /// Reads the Parquet bytes a `.dmwx` carries into a data source of the open workbook. Unlike
    /// `attachData`, the source's connection stays as the file says (the name of the CSV it came
    /// from), so opening and saving gives the same workbook back. Not an undo step.
    public func attachEmbedded(_ parquet: Data, to dataSourceId: Id) async throws {
        try checkNotLoading()
        guard let existing = findDataSource(workbook, dataSourceId) else {
            throw SpecError("Unknown data source \"\(dataSourceId)\"")
        }
        dataStatus = .loading(fileName: existing.name.string)
        do {
            var dataSource = try await engine().loadDataSource(
                .bytes(name: "data.parquet", parquet), existing: existing)
            dataSource.connection = existing.connection
            markLoaded(dataSource.id)
            var after = workbook
            if let index = after.dataSources.firstIndex(where: { $0.id == dataSourceId }) {
                after.dataSources[index] = dataSource
            }
            dataStatus = .idle
            workbook = after
            refreshViews(force: true)
        } catch {
            dataStatus = .failed(fileName: existing.name.string, message: Self.message(error))
            throw error
        }
    }

    /// Forgets which data is loaded: after a revert to a file whose data sources are different
    public func forgetLoadedData(except keep: Set<Id>) {
        loaded = loaded.filter { keep.contains($0.key) }
        loadedFiles = loadedFiles.filter { keep.contains($0.key) }
    }

    /// One file at a time: a second open or attach while DuckDB reads the first is refused, so
    /// its caller can say so instead of reporting success
    private func checkNotLoading() throws {
        if case .loading(let fileName) = dataStatus { throw SessionError.busy(fileName: fileName) }
    }

    /// The data source of this workbook that waits for a file of this name: one whose file is
    /// not read yet (a workbook from disk, an autosaved one after a relaunch). Opening that file
    /// attaches it, instead of replacing the workbook.
    public func dataSourceWaiting(for url: URL) -> Id? {
        let name = url.lastPathComponent
        return workbook.dataSources.first { dataSource in
            guard loaded[dataSource.id] == nil,
                case .file(let file) = dataSource.connection
            else { return false }
            return file.fileName.string == name
        }?.id
    }

    private func markLoaded(_ id: Id) {
        loadCount += 1
        loaded[id] = loadCount
    }

    static func message(_ error: any Error) -> String {
        if let error = error as? LocalizedError, let text = error.errorDescription { return text }
        return String(describing: error)
    }

    // MARK: Views

    /// The view of a sheet. Asking for it starts its pipeline; from then on every change to the
    /// sheet, its data source or the parameters updates it.
    public func view(for sheetId: Id) -> SheetView {
        let key = ViewKey(sheetId: sheetId, tile: nil)
        if let view = views[key] { return view }
        let view = SheetView(sheetId: sheetId, viewport: defaultViewport)
        views[key] = view
        update(view)
        return view
    }

    /// The chart's size or appearance changed: rebuild the scene only
    public func setViewport(_ viewport: Viewport, for sheetId: Id) {
        setViewport(viewport, for: view(for: sheetId))
    }

    /// A sheet's or a tile's chart changed size or appearance: rebuild its scene only
    public func setViewport(_ viewport: Viewport, for view: SheetView) {
        guard view.viewport != viewport else { return }
        view.viewport = viewport
        if view.prepared != nil { buildScene(view, data: false) }
    }

    private func refreshViews(force: Bool = false) {
        for view in views.values { update(view, force: force) }
    }

    private func input(for view: SheetView) -> PipelineInput? {
        // A tile whose dashboard or tile is gone (undo of the drop) has nothing to draw
        if let tile = view.tile, !hasSheetTile(tile, sheetId: view.sheetId) { return nil }
        guard let sheet = findSheet(workbook, view.sheetId) else { return nil }
        let dataSource = findDataSource(workbook, sheet.dataSourceId)
        return PipelineInput(
            sheet: sheet, dataSource: dataSource,
            generation: dataSource.flatMap { loaded[$0.id] }, parameters: workbook.parameters)
    }

    /// One pipeline run for one view (port of `update` in pipeline.ts)
    func update(_ view: SheetView, force: Bool = false) {
        let input = input(for: view)
        if !force, input == view.lastInput { return }
        view.lastInput = input

        view.task?.cancel()
        view.task = nil
        view.revision += 1
        let revision = view.revision

        guard let input else {
            // The sheet is gone (undo of its creation, say)
            clear(view, phase: .idle, diagnostics: [])
            return
        }
        guard let dataSource = input.dataSource else {
            view.phase = .failed("This sheet's data source is missing")
            return
        }

        // 1. Compile: pure and fast, so it runs right away
        let clock = ContinuousClock()
        let start = clock.now
        let result = compile(
            input.sheet, dataSource,
            options: CompileOptions(now: today(), parameters: input.parameters))
        let compileTime = clock.now - start
        guard case .ok(let compiled) = result else {
            let diagnostics = result.diagnostics
            let first = diagnostics.first { $0.severity == .error } ?? diagnostics.first
            view.diagnostics = diagnostics
            view.phase = .failed(first?.message ?? "This sheet doesn't compile")
            return
        }
        guard let sql = compiled.sql else {
            clear(view, phase: .idle, diagnostics: compiled.diagnostics)
            return
        }
        guard let generation = input.generation else {
            view.diagnostics = compiled.diagnostics
            view.phase = .failed(missingDataMessage(dataSource))
            return
        }

        // 2. Query, unless this SQL already ran on this data. With a dimension on Color, its
        // members too: the colours follow the full member list, so a filter that takes a member
        // away doesn't repaint the others.
        let key = ResultCache.Key(dataSource: dataSource, generation: generation, sql: sql)
        let colorKey = colorDomainQuery(
            input.sheet, dataSource, compiled,
            options: CompileOptions(now: today(), parameters: input.parameters)
        ).map { ResultCache.Key(dataSource: dataSource, generation: generation, sql: $0.sql) }
        var cachedColors: MarkTable?
        if let colorKey { cachedColors = domainCache.table(for: colorKey) }
        // Totals re-aggregate the rows of the surviving marks in a query of their own (#109)
        let totalsKey = compiled.plan.totals?.sql.map {
            ResultCache.Key(dataSource: dataSource, generation: generation, sql: $0)
        }
        let cachedTotals = totalsKey.flatMap { domainCache.table(for: $0) }
        if let table = cache.table(for: key), colorKey == nil || cachedColors != nil,
            totalsKey == nil || cachedTotals != nil
        {
            show(
                view, compiled, table, colors: cachedColors.flatMap(colorDomain),
                totals: cachedTotals, pipeline: input,
                timings: StageTimings(
                    compile: compileTime, query: .zero, assemble: .zero, scene: .zero,
                    cached: true))
            return
        }
        view.diagnostics = compiled.diagnostics
        view.phase = .loading
        let debounce = debounce
        let engine: DuckDBEngine
        do { engine = try self.engine() } catch {
            view.phase = .failed(Self.message(error))
            return
        }
        let tag = "\(view.sheetId.string):marks"
        let log = log
        let shared = sharedQueries
        view.task = Task { [weak self, weak view] in
            do {
                try await Task.sleep(for: debounce)
                let queryStart = clock.now
                // Joins a run of the same query another view started, or starts one
                let table = try await shared.table(
                    for: key, run: { markTable(try await engine.run(sql, tag: tag)) },
                    remember: { [weak self] table in self?.cache.insert(table, for: key) })
                var colors: [Scalar]?
                if let colorKey, let self {
                    colors = colorDomain(try await self.domainTable(colorKey, tag: "\(tag):color"))
                }
                // A failed totals query loses the totals, not the view (pipeline.ts)
                var totals: MarkTable?
                var totalsFailure: String?
                if let totalsKey, let self {
                    do {
                        totals = try await self.domainTable(totalsKey, tag: "\(tag):totals")
                    } catch let error as CancellationError {
                        throw error
                    } catch {
                        totalsFailure = "Totals failed: \(Self.message(error))"
                    }
                }
                let queryTime = clock.now - queryStart
                await self?.afterQuery?()
                // An answer for an older revision is dropped, cancelled or not
                guard let self, let view, view.revision == revision else { return }
                self.show(
                    view, compiled, table, colors: colors, totals: totals, pipeline: input,
                    timings: StageTimings(
                        compile: compileTime, query: queryTime, assemble: .zero, scene: .zero,
                        cached: false))
                if let totalsFailure {
                    view.diagnostics.append(Diagnostic(severity: .warning, message: totalsFailure))
                }
            } catch {
                // A newer revision took over: nothing to report
                guard let view, view.revision == revision, !(error is CancellationError),
                    !Task.isCancelled
                else { return }
                log.error(
                    "rev \(revision) \(tag, privacy: .public) failed: \(error, privacy: .public)")
                view.phase = .failed(Self.message(error))
            }
            if let view, view.revision == revision { view.task = nil }
        }
    }

    private func missingDataMessage(_ dataSource: DataSource) -> String {
        if case .file(let file) = dataSource.connection {
            return "Open \(file.fileName.string) to see this sheet"
        }
        return "The data of \(dataSource.name.string) isn't loaded"
    }

    private func clear(_ view: SheetView, phase: ViewPhase, diagnostics: [Diagnostic]) {
        view.prepared = nil
        view.scene = nil
        view.annotations = []
        view.timings = nil
        view.diagnostics = diagnostics
        view.phase = phase
        view.contentRevision += 1
    }

    /// 3. Assemble and adapt for the renderer, 4. the scene
    private func show(
        _ view: SheetView, _ compiled: CompiledView, _ table: MarkTable, colors: [Scalar]?,
        totals: MarkTable?, pipeline: PipelineInput, timings: StageTimings
    ) {
        let clock = ContinuousClock()
        let start = clock.now
        let grid = assemble(compiled, table)
        var input = renderInput(grid: grid, view: compiled)
        input.encoding.color?.domain = colors
        // Totals placed, reference lines and trend lines computed from the marks (#109)
        let analysed = prepareAnalytics(
            sheet: pipeline.sheet, input: input, compiled: compiled, pages: grid.pages,
            page: grid.page, totalRows: totals.map(renderRows), parameters: pipeline.parameters)
        var timings = timings
        timings.assemble = clock.now - start
        view.prepared = PreparedView(
            compiled: compiled, grid: grid, input: analysed.input, analytics: analysed.analytics)
        view.diagnostics =
            compiled.diagnostics + grid.warnings
            + analysed.analytics.warnings.map { Diagnostic(severity: .warning, message: $0) }
        timings.scene = buildScene(view, data: true)
        view.timings = timings
        view.phase = .ready
        log.debug(
            "rev \(view.revision) \(view.sheetId.string, privacy: .public): \(timings.summary, privacy: .public)"
        )
    }

    @discardableResult
    private func buildScene(_ view: SheetView, data: Bool) -> Duration {
        guard let prepared = view.prepared else { return .zero }
        let clock = ContinuousClock()
        let start = clock.now
        let viewport = view.viewport
        let options = BuildOptions(
            theme: viewport.dark ? .dark : .light,
            size: Size(width: viewport.width, height: viewport.height),
            measureText: coreTextMeasure)
        let drawn = drawAnalytics(
            DMRender.buildScene(
                layout: prepared.input.layout, rows: prepared.input.rows,
                encoding: prepared.input.encoding, options: options),
            prepared.analytics, theme: options.theme)
        view.scene = drawn.scene
        view.annotations = drawn.annotations
        view.sceneSerial += 1
        if data { view.contentRevision += 1 }
        return clock.now - start
    }
}

/// Today in the user's time zone, as `YYYY-MM-DD`
private func isoToday() -> String {
    let parts = Calendar.current.dateComponents([.year, .month, .day], from: Date())
    return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
}

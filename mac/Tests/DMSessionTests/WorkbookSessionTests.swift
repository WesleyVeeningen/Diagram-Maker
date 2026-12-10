import DMCompiler
import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

@testable import DMSession

/// `fixtures/orders.csv`, the shared file both apps test against
let ordersURL: URL = {
    var url = URL(fileURLWithPath: #filePath)
    // WorkbookSessionTests.swift, DMSessionTests, Tests, mac
    for _ in 0..<4 { url.deleteLastPathComponent() }
    return url.appending(path: "fixtures/orders.csv")
}()

/// A session on orders.csv with Region on Rows, a view on Sheet 1 and its first answer in
func regionSession(debounce: Duration = .zero) async throws -> (WorkbookSession, SheetView) {
    let session = WorkbookSession()
    session.debounce = debounce
    session.today = { "2026-01-01" }
    try await session.openDataFile(ordersURL)
    let view = session.view(for: "sheet1")
    #expect(session.addField("region", to: .rows))
    await view.settled()
    return (session, view)
}

/// The value of a mark by its caption
func number(_ mark: DrawnMark, _ caption: String) -> Double? {
    if case .number(let value)? = mark.values[caption] { return value }
    return nil
}

@MainActor @Suite struct WorkbookSessionTests {
    @Test func `opening a data file makes one data source and Sheet 1, as one undo step`()
        async throws
    {
        let session = WorkbookSession()
        let undo = UndoManager()
        undo.groupsByEvent = false
        session.undoManager = undo
        undo.beginUndoGrouping()
        try await session.openDataFile(ordersURL)
        undo.endUndoGrouping()
        defer { Task { await session.close() } }

        #expect(session.workbook.dataSources.map(\.id) == ["orders"])
        #expect(session.workbook.sheets.map(\.name) == ["Sheet 1"])
        #expect(session.activeSheetId == "sheet1")
        #expect(session.lastChange == "Open orders.csv")
        #expect(session.dataStatus == .idle)
        #expect(undo.undoActionName == "Open orders.csv")
        undo.undo()
        #expect(session.workbook == createWorkbook())
        #expect(session.activeSheetId == nil)
    }

    @Test func `a file DuckDB can't read fails with its message and leaves the workbook alone`()
        async throws
    {
        let session = WorkbookSession()
        let missing = FileManager.default.temporaryDirectory.appending(path: "nope-\(UUID()).csv")
        await #expect(throws: (any Error).self) { try await session.openDataFile(missing) }
        guard case .failed(let fileName, _) = session.dataStatus else {
            Issue.record("expected a failure, got \(session.dataStatus)")
            return
        }
        #expect(fileName == missing.lastPathComponent)
        #expect(session.workbook == createWorkbook())
        await session.close()
    }

    @Test func `a text column with nulls draws, instead of trapping`() async throws {
        // orders.csv's ORD-1043 has no city
        let session = WorkbookSession()
        session.debounce = .zero
        try await session.openDataFile(ordersURL)
        let view = session.view(for: "sheet1")
        session.addField("city", to: .rows)
        #expect(await view.settled() == .ready)
        #expect(!view.drawnMarks().isEmpty)
        await session.close()
    }

    @Test func `an empty sheet is idle, and a pill makes it ready with a scene`() async throws {
        let session = WorkbookSession()
        session.debounce = .zero
        try await session.openDataFile(ordersURL)
        let view = session.view(for: "sheet1")
        #expect(view.phase == .idle)
        #expect(view.scene == nil)

        session.addField("region", to: .rows)
        #expect(view.phase == .loading)
        #expect(await view.settled() == .ready)
        #expect(view.scene != nil)
        #expect(view.drawnMarks().count == 4)
        let timings = try #require(view.timings)
        #expect(!timings.cached)
        await session.close()
    }

    @Test func `latest wins: a new revision cancels the running query`() async throws {
        let (session, view) = try await regionSession(debounce: .milliseconds(200))
        let first = view.revision

        session.addField("sales", to: .columns)
        let waiting = try #require(view.task)
        #expect(view.revision == first + 1)

        session.apply("Average") { workbook in
            try setAggregation(workbook, "sheet1", session.activeSheet!.columns[0].id, .avg)
        }
        #expect(waiting.isCancelled)
        #expect(view.revision == first + 2)
        #expect(await view.settled() == .ready)
        // Only the last revision's answer is on screen
        #expect(view.drawnMarks().allSatisfy { $0.values["AVG(Sales)"] != nil })
        #expect(view.drawnMarks().allSatisfy { $0.values["SUM(Sales)"] == nil })
        await session.close()
    }

    @Test func `an answer that arrives for an older revision is dropped`() async throws {
        let (session, view) = try await regionSession()
        let contentBefore = view.contentRevision
        // Hold the next answer after DuckDB returns it, until a newer revision is on screen
        let (arrived, answered) = AsyncStream.makeStream(of: Void.self)
        let (gate, release) = AsyncStream.makeStream(of: Void.self)
        session.afterQuery = {
            answered.yield()
            for await _ in gate { break }
        }
        session.addField("sales", to: .columns)
        let stale = try #require(view.task)
        for await _ in arrived { break }
        session.afterQuery = nil
        let queries = session.queryCount

        // A revision the cache answers at once, in this turn: Region only
        session.apply("Back") { workbook in
            var copy = workbook
            copy.sheets[0].columns = []
            return copy
        }
        #expect(view.phase == .ready)
        let shown = view.contentRevision
        #expect(shown == contentBefore + 1)

        // The SUM(Sales) answer arrives now, and is dropped
        release.finish()
        await stale.value
        #expect(view.contentRevision == shown)
        #expect(view.phase == .ready)
        #expect(view.drawnMarks().allSatisfy { $0.values["SUM(Sales)"] == nil })
        #expect(session.queryCount == queries)
        await session.close()
    }

    @Test func `queries wait 30 ms after the last change`() async throws {
        let (session, view) = try await regionSession()
        session.debounce = .milliseconds(30)
        let clock = ContinuousClock()
        let start = clock.now
        session.addField("sales", to: .columns)
        #expect(view.phase == .loading)
        await view.settled()
        #expect(clock.now - start >= .milliseconds(30))
        #expect(session.debounce == .milliseconds(30))
        await session.close()
    }

    @Test func `a burst of changes runs one query, for the last of them`() async throws {
        let (session, view) = try await regionSession()
        session.debounce = .milliseconds(30)
        let before = session.queryCount
        session.addField("sales", to: .columns)
        let pillId = try #require(session.activeSheet?.columns.first?.id)
        session.setAggregation(.avg, pillId: pillId)
        session.setAggregation(.count, pillId: pillId)
        #expect(await view.settled() == .ready)
        #expect(session.queryCount == before + 1)
        #expect(view.drawnMarks().allSatisfy { $0.values["CNT(Sales)"] != nil })
        await session.close()
    }

    @Test func `a second file while one is opening is refused, not reported as opened`()
        async throws
    {
        let session = WorkbookSession()
        let first = Task { try await session.openDataFile(ordersURL) }
        while session.dataStatus == .idle { await Task.yield() }
        try #require(session.dataStatus == .loading(fileName: "orders.csv"))
        await #expect(throws: SessionError.busy(fileName: "orders.csv")) {
            try await session.openDataFile(ordersURL)
        }
        await #expect(throws: SessionError.busy(fileName: "orders.csv")) {
            try await session.attachData(ordersURL, to: "orders")
        }
        try await first.value
        #expect(session.workbook.dataSources.map(\.id) == ["orders"])
        #expect(session.dataStatus == .idle)
        await session.close()
    }

    @Test func `undo-style flips draw from the cache in the same turn, with no query`()
        async throws
    {
        let (session, view) = try await regionSession()
        let undo = UndoManager()
        undo.groupsByEvent = false
        session.undoManager = undo
        undo.beginUndoGrouping()
        session.addField("sales", to: .columns)
        undo.endUndoGrouping()
        await view.settled()
        #expect(view.timings?.cached == false)

        undo.undo()
        #expect(view.phase == .ready)
        #expect(view.task == nil)
        #expect(view.timings?.cached == true)
        undo.redo()
        #expect(view.phase == .ready)
        #expect(view.task == nil)
        #expect(view.timings?.cached == true)
        #expect(view.drawnMarks().count == 4)
        await session.close()
    }

    @Test func `a compile error keeps the last good scene, with its diagnostics`() async throws {
        let (session, view) = try await regionSession()
        let scene = try #require(view.scene)
        let content = view.contentRevision
        session.apply("Break it") { workbook in
            var copy = workbook
            copy.sheets[0].rows.append(Pill(id: "broken", field: "no_such_field"))
            return copy
        }
        guard case .failed = view.phase else {
            Issue.record("expected a failure, got \(view.phase)")
            return
        }
        #expect(view.diagnostics.contains { $0.severity == .error })
        #expect(view.contentRevision == content)
        #expect(view.scene?.markCount == scene.markCount)
        await session.close()
    }

    @Test func `a new viewport rebuilds the scene and nothing else`() async throws {
        let (session, view) = try await regionSession()
        let revision = view.revision
        let content = view.contentRevision
        session.setViewport(Viewport(width: 400, height: 300, dark: true), for: "sheet1")
        #expect(view.scene?.width == 400)
        #expect(view.scene?.height == 300)
        #expect(view.revision == revision)
        #expect(view.contentRevision == content)
        #expect(view.task == nil)
        await session.close()
    }

    @Test func `selection is the view's, and never reaches the pipeline`() async throws {
        let (session, view) = try await regionSession()
        let revision = view.revision
        let serial = view.sceneSerial
        view.selection = [view.drawnMarks()[0].key]
        #expect(view.revision == revision)
        #expect(view.sceneSerial == serial)
        await session.close()
    }

    @Test func `the pill menu's aggregation changes the numbers`() async throws {
        let (session, view) = try await regionSession()
        session.addField("sales", to: .columns)
        await view.settled()
        let sums = view.drawnMarks().compactMap { number($0, "SUM(Sales)") }
        let pillId = try #require(session.activeSheet?.columns.first?.id)

        #expect(session.setAggregation(.count, pillId: pillId))
        #expect(session.lastChange == "Change Aggregation to COUNT")
        await view.settled()
        let counts = view.drawnMarks().compactMap { number($0, "CNT(Sales)") }
        #expect(counts.count == 4)
        #expect(counts.reduce(0, +) <= 50)
        #expect(counts != sums)
        await session.close()
    }

    @Test func `a workbook from disk asks for its data, and draws once it is attached`()
        async throws
    {
        let (session, view) = try await regionSession()
        let data = session.workbookData()
        await session.close()
        _ = view

        let folder = FileManager.default.temporaryDirectory.appending(path: "dm-\(UUID())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let book = folder.appending(path: "book.dmw")
        try data.write(to: book)

        let reopened = try WorkbookSession(contentsOf: book)
        reopened.debounce = .zero
        #expect(reopened.dataFileNames == ["orders": "orders.csv"])
        let again = reopened.view(for: "sheet1")
        #expect(again.phase == .failed("Open orders.csv to see this sheet"))
        #expect(reopened.dataSourceWaiting(for: ordersURL) == "orders")
        #expect(reopened.dataSourceWaiting(for: URL(fileURLWithPath: "/tmp/other.csv")) == nil)
        try await reopened.attachData(ordersURL, to: "orders")
        #expect(await again.settled() == .ready)
        #expect(again.drawnMarks().count == 4)
        #expect(reopened.dataSourceWaiting(for: ordersURL) == nil)
        await reopened.close()
    }
}

@Suite struct ResultCacheTests {
    func key(_ sql: String, generation: Int = 1) -> ResultCache.Key {
        ResultCache.Key(
            dataSource: DataSource(
                id: "d", name: "D",
                connection: .file(FileConnection(fileName: "d.csv", format: .csv, embedded: false)),
                extractFilters: [], dataSourceFilters: [], transforms: [], fields: [],
                hierarchies: [], weekStart: .sunday),
            generation: generation, sql: sql)
    }

    let table = MarkTable(columns: [ResultColumn(name: "m0", data: .number([1]))])

    @Test func `keeps the most recently used and drops the oldest`() {
        var cache = ResultCache(capacity: 2)
        cache.insert(table, for: key("a"))
        cache.insert(table, for: key("b"))
        _ = cache.table(for: key("a"))
        cache.insert(table, for: key("c"))
        #expect(cache.table(for: key("a")) != nil)
        #expect(cache.table(for: key("b")) == nil)
        #expect(cache.table(for: key("c")) != nil)
        #expect(cache.count == 2)
    }

    @Test func `a reload is another generation, so its old rows are never shown`() {
        var cache = ResultCache()
        cache.insert(table, for: key("a", generation: 1))
        #expect(cache.table(for: key("a", generation: 2)) == nil)
    }
}

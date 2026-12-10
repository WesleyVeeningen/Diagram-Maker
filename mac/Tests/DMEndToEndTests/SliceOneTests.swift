import AppKit
import DMCore
import DMRender
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// `fixtures/orders.csv`
nonisolated let ordersURL: URL = {
    var url = URL(fileURLWithPath: #filePath)
    // SliceOneTests.swift, DMEndToEndTests, Tests, mac
    for _ in 0..<4 { url.deleteLastPathComponent() }
    return url.appending(path: "fixtures/orders.csv")
}()

/// The 1M-row file CI and `Scripts/test-all.sh` generate (`DM_ORDERS_1M`)
nonisolated let largeOrdersURL: URL? = ProcessInfo.processInfo.environment["DM_ORDERS_1M"].map {
    URL(fileURLWithPath: $0)
}

/// Slice 1 (#89), the definition of done, through the objects the window drives: a new
/// `WorkbookDocument` (no window controller is made), its `WorkbookSession`, the drop rules, the
/// compiler, DuckDB, `assemble`, the scene and the Core Graphics backend. The drops are the call
/// the pill gesture makes once it has a target.
@MainActor @Suite(.serialized) struct SliceOneTests {
    /// A new document with `file` opened, Region on Rows, and the view of Sheet 1
    func regionOnRows(_ file: URL) async throws -> (WorkbookDocument, SheetView) {
        let document = WorkbookDocument()
        #expect(document.windowControllers.isEmpty)
        let session = document.session
        try await session.openDataFile(file)
        let view = session.view(for: "sheet1")
        #expect(session.drop(.field("region"), on: .shelf(.rows), slot: nil).isAccepted)
        await view.settled()
        return (document, view)
    }

    func pillTitles(_ session: WorkbookSession, _ pills: [Pill]) -> [String] {
        let dataSource = session.workbook.dataSources[0]
        return pills.map { pillTitle(pillText($0, dataSource)) }
    }

    /// Region -> the number a mark holds under `caption`
    func values(_ marks: [DrawnMark], _ caption: String) -> [String: Double] {
        var out: [String: Double] = [:]
        for mark in marks {
            guard case .string(let region)? = mark.key.first,
                case .number(let value)? = mark.values[caption]
            else { continue }
            out[region.string] = value
        }
        return out
    }

    func expectSums(
        _ drawn: [String: Double], _ truth: CSVTruth,
        sourceLocation: SourceLocation = #_sourceLocation
    ) {
        #expect(drawn.keys.sorted() == truth.regions, sourceLocation: sourceLocation)
        for region in truth.regions {
            let expected = truth.sales(region)
            let actual = drawn[region] ?? .nan
            #expect(
                abs(actual - expected) <= max(1e-9 * abs(expected), 1e-6),
                "\(region): drew \(actual), the CSV sums to \(expected)",
                sourceLocation: sourceLocation)
        }
    }

    @Test func `Region on Rows and Sales on Columns draws the four sums as bars`() async throws {
        let headless = Headless()
        let truth = try CSVTruth.read(ordersURL)
        #expect(truth.regions.count == 4)

        let (document, view) = try await regionOnRows(ordersURL)
        let session = document.session
        #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)
        #expect(await view.settled() == .ready)

        let sheet = try #require(session.activeSheet)
        #expect(pillTitles(session, sheet.rows) == ["Region"])
        #expect(pillTitles(session, sheet.columns) == ["SUM(Sales)"])
        #expect(view.markType == .bar)

        let bars = view.drawnMarks()
        #expect(bars.count == 4)
        #expect(bars.allSatisfy { $0.kind == .rect })
        expectSums(values(bars, "SUM(Sales)"), truth)

        // The bars are as long as their sums: same scale, so length / value is one number
        let ratios = bars.compactMap { bar -> Double? in
            guard case .number(let value)? = bar.values["SUM(Sales)"], value > 0 else { return nil }
            return bar.bounds.width / value
        }
        let spread = (ratios.max() ?? 0) - (ratios.min() ?? 0)
        #expect(ratios.count == 4 && spread / (ratios.max() ?? 1) < 0.01)

        let png = try #require(view.image().flatMap(Output.png))
        Output.attach(png, named: "slice1-bars.png")
        headless.check()
        await session.close()
    }

    @Test func `Region on Rows and Sales on Text draws a text table with the same numbers`()
        async throws
    {
        let headless = Headless()
        let truth = try CSVTruth.read(ordersURL)
        let (document, view) = try await regionOnRows(ordersURL)
        let session = document.session
        #expect(
            session.drop(.field("sales"), on: .encoding(.list(.label)), slot: nil).isAccepted)
        #expect(await view.settled() == .ready)

        let layer = try #require(session.activeSheet?.layers.first)
        #expect(pillTitles(session, layer.encodings.label) == ["SUM(Sales)"])
        #expect(view.markType == .text)
        let cells = view.drawnMarks()
        #expect(cells.count == 4)
        #expect(cells.allSatisfy { $0.kind == .text })
        expectSums(values(cells, "SUM(Sales)"), truth)

        let png = try #require(view.image().flatMap(Output.png))
        Output.attach(png, named: "slice1-text.png")
        headless.check()
        await session.close()
    }

    @Test func `the pill menu switches between SUM, AVG and COUNT`() async throws {
        let truth = try CSVTruth.read(ordersURL)
        let (document, view) = try await regionOnRows(ordersURL)
        let session = document.session
        session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        await view.settled()
        let pillId = try #require(session.activeSheet?.columns.first?.id)

        #expect(session.setAggregation(.avg, pillId: pillId))
        await view.settled()
        #expect(pillTitles(session, session.activeSheet!.columns) == ["AVG(Sales)"])
        let averages = values(view.drawnMarks(), "AVG(Sales)")
        for region in truth.regions {
            let expected = truth.sales(region) / Double(truth.salesCount[region] ?? 1)
            #expect(abs((averages[region] ?? .nan) - expected) < 1e-9)
        }

        #expect(session.setAggregation(.count, pillId: pillId))
        await view.settled()
        #expect(pillTitles(session, session.activeSheet!.columns) == ["CNT(Sales)"])
        let counts = values(view.drawnMarks(), "CNT(Sales)")
        for region in truth.regions {
            #expect(counts[region] == Double(truth.salesCount[region] ?? 0))
        }

        #expect(session.setAggregation(.sum, pillId: pillId))
        await view.settled()
        expectSums(values(view.drawnMarks(), "SUM(Sales)"), truth)
        await session.close()
    }

    // MARK: Opening the file

    @Test func `orders.csv opens through File › Open into a new workbook, with no window`()
        async throws
    {
        let headless = Headless()
        // The app makes a DocumentController before anything else; here the shared controller
        // may already be AppKit's own, so the data-file path it routes to is called directly
        let controller = NSDocumentController.shared
        let document: WorkbookDocument = try await withCheckedThrowingContinuation { done in
            controller.openDataFile(ordersURL, display: false) {
                document, _, error in
                if let document = document as? WorkbookDocument, error == nil {
                    done.resume(returning: document)
                } else {
                    done.resume(throwing: error ?? CSVTruth.Failure(description: "no document"))
                }
            }
        }
        #expect(document.windowControllers.isEmpty)
        #expect(document.fileURL == nil, "the CSV is never the document")
        #expect(document.session.workbook.dataSources.map(\.id) == ["orders"])
        #expect(document.session.activeSheetId == "sheet1")
        let panelTypes = DataFiles.contentTypes.map(\.identifier)
        #expect(panelTypes.contains("public.comma-separated-values-text"))
        #expect(DataFiles.isDataFile(ordersURL))
        #expect(!DataFiles.isDataFile(URL(fileURLWithPath: "/tmp/book.dmw")))
        #expect(controller.documents.contains { $0 === document })
        document.close()
        headless.check()
    }

    /// Waits for a drop's file to be read: the drop hands it to a task and returns
    func waitForData(_ session: WorkbookSession, _ done: (WorkbookSession) -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(10)
        while !done(session), clock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        if case .loading = session.dataStatus { try await Task.sleep(for: .milliseconds(10)) }
    }

    @Test func `orders.csv dropped on a blank window opens a workbook on it`() async throws {
        let headless = Headless()
        let notData = URL(fileURLWithPath: "/tmp/notes.txt")
        let document = WorkbookDocument()
        #expect(DataFiles.destination(of: ordersURL, in: document.session) == .open)
        #expect(!DataFiles.drop([notData], on: document.session))
        // The handler ShellView's drop destination calls, with what Finder put on the drag
        #expect(DataFiles.drop([notData, ordersURL], on: document.session))
        try await waitForData(document.session) { !$0.workbook.dataSources.isEmpty }
        #expect(document.session.workbook.dataSources.map(\.id) == ["orders"])
        #expect(document.session.activeSheetId == "sheet1")
        headless.check()
        await document.session.close()
    }

    @Test func `orders.csv dropped on a workbook from disk attaches it, and keeps the workbook`()
        async throws
    {
        let headless = Headless()
        let (built, builtView) = try await regionOnRows(ordersURL)
        built.session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        await builtView.settled()
        let data = try built.data(ofType: "app.diagrammaker.workbook")
        await built.session.close()

        let reopened = WorkbookDocument()
        try reopened.read(from: data, ofType: "app.diagrammaker.workbook")
        let session = reopened.session
        let saved = session.workbook
        let view = session.view(for: "sheet1")
        #expect(view.phase == .failed("Open orders.csv to see this sheet"))
        #expect(DataFiles.destination(of: ordersURL, in: session) == .attach("orders"))

        #expect(DataFiles.drop([ordersURL], on: session))
        try await waitForData(session) { $0.dataSourceWaiting(for: ordersURL) == nil }
        #expect(await view.settled() == .ready)
        #expect(session.workbook.sheets == saved.sheets, "the drop never replaces the sheets")
        #expect(view.drawnMarks().count == 4)
        #expect(!reopened.isDocumentEdited)

        // Now it has data of its own: another file goes to a new window, never over this one
        let other = URL(fileURLWithPath: "/tmp/other.csv")
        #expect(DataFiles.destination(of: other, in: session) == .newWindow)
        #expect(DataFiles.destination(of: ordersURL, in: session) == .newWindow)
        headless.check()
        await session.close()
    }

    @Test func `Revert To Saved loads into the window's session, which keeps working`()
        async throws
    {
        let (document, view) = try await regionOnRows(ordersURL)
        let session = document.session
        let saved = try document.data(ofType: "app.diagrammaker.workbook")
        session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        await view.settled()
        #expect(view.drawnMarks().allSatisfy { $0.values["SUM(Sales)"] != nil })

        try document.read(from: saved, ofType: "app.diagrammaker.workbook")
        #expect(document.session === session, "the window still holds the document's session")
        #expect(session.activeSheet?.columns.isEmpty == true)
        #expect(await view.settled() == .ready)
        #expect(view.drawnMarks().allSatisfy { $0.values["SUM(Sales)"] == nil })

        // An edit after the revert queries the data already read, and is what gets saved
        session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        #expect(await view.settled() == .ready)
        #expect(view.drawnMarks().count == 4)
        let after = try document.data(ofType: "app.diagrammaker.workbook")
        #expect(after != saved)
        await session.close()
    }

    @Test func `dmtool's pipeline renders a saved workbook with no window`() async throws {
        let (document, view) = try await regionOnRows(ordersURL)
        document.session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        await view.settled()
        let data = try document.data(ofType: "app.diagrammaker.workbook")
        await document.session.close()

        let reopened = WorkbookDocument()
        try reopened.read(from: data, ofType: "app.diagrammaker.workbook")
        try await reopened.session.attachData(ordersURL, to: "orders")
        let again = reopened.session.view(for: "sheet1")
        #expect(await again.settled() == .ready)
        #expect(again.drawnMarks().count == 4)
        await reopened.session.close()
    }

    // MARK: The shell

    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `the real shell shows the chart, drawn offscreen`(
        theme: String, appearance: NSAppearance.Name
    ) async throws {
        let headless = Headless()
        let (document, view) = try await regionOnRows(ordersURL)
        document.session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        await view.settled()

        let size = CGSize(width: 1280, height: 800)
        // Twice: the first pass reports the chart's size, which rebuilds the scene for it
        _ = try ShellSnapshot.render(document, size: size, appearance: appearance)
        let png = try ShellSnapshot.render(document, size: size, appearance: appearance)
        #expect(view.viewport.dark == (theme == "dark"))
        #expect(view.viewport.width < size.width)
        Output.attach(png, named: "slice1-shell-\(theme).png")
        headless.check()
        await document.session.close()
    }

    @Test func `hover outlines one mark and redraws only the overlay`() async throws {
        let (document, view) = try await regionOnRows(ordersURL)
        document.session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        await view.settled()

        let chart = ChartView(frame: CGRect(x: 0, y: 0, width: 800, height: 500))
        chart.onViewport = { document.session.setViewport($0, for: "sheet1") }
        chart.sheetView = view
        chart.layout()
        let bar = try #require(view.drawnMarks().first)
        let marksBefore = chart.marksLayer.contents as AnyObject?
        let sceneSerial = view.contentRevision

        chart.hover(at: CGPoint(x: bar.bounds.x + 4, y: bar.bounds.y + bar.bounds.height / 2))
        #expect(chart.hover == bar.key)
        #expect(chart.overlayLayer.contents != nil)
        #expect(marksBefore != nil)
        #expect(chart.chromeLayer.contents != nil)
        #expect((chart.marksLayer.contents as AnyObject?) === marksBefore)
        #expect(view.contentRevision == sceneSerial)

        chart.select(
            at: CGPoint(x: bar.bounds.x + 4, y: bar.bounds.y + bar.bounds.height / 2),
            extending: false)
        #expect(view.selection == [bar.key])
        chart.hover(at: CGPoint(x: -10, y: -10))
        #expect(chart.hover == nil)
        await document.session.close()
    }

    // MARK: Budget B1

    /// From the drop of SUM(Sales) to a ready scene, with the stages reported
    func budget(_ file: URL, rows: Int, label: String) async throws {
        let truth = try CSVTruth.read(file)
        #expect(truth.rows.values.reduce(0, +) == rows)
        let (document, view) = try await regionOnRows(file)
        let session = document.session

        let clock = ContinuousClock()
        let start = clock.now
        #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)
        let phase = await view.settled()
        let total = clock.now - start
        #expect(phase == .ready)

        let timings = try #require(view.timings)
        #expect(!timings.cached)
        let report = """
            \(label): drop of SUM(Sales) to a ready scene \(String(format: "%.1f", total.milliseconds)) ms
              debounce \(String(format: "%.0f", session.debounce.milliseconds)) ms (waits for more changes before querying)
              \(timings.summary)
            """
        print("TIMING: " + report.replacingOccurrences(of: "\n", with: "\nTIMING: "))
        Output.attach(Data(report.utf8), named: "timings-\(label).txt")
        #expect(total < .seconds(1), "B1: \(report)")
        expectSums(values(view.drawnMarks(), "SUM(Sales)"), truth)
        await session.close()
    }

    @Test func `100,000 rows: the drop draws in under 1 s with the right sums`() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "dm-e2e-\(UUID())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "orders-100k.csv")
        try OrdersFile.write(rows: 100_000, to: file)
        try await budget(file, rows: 100_000, label: "100k")
    }

    @Test(.enabled(if: largeOrdersURL != nil, "DM_ORDERS_1M is not set"))
    func `1M rows: the drop draws in under 1 s with the right sums`() async throws {
        try await budget(try #require(largeOrdersURL), rows: 1_000_000, label: "1M")
    }
}

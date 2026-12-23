import CoreGraphics
import DMCore
import DMDashboard
import DMSpec
import DMWorkbook
import Foundation
import Synchronization
import Testing

@testable import DMPreview

/// The shared corpus at the root of the repository
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // DMPreviewTests.swift, DMPreviewTests, Tests, mac
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url
    }()

    static func url(_ path: String) -> URL { root.appending(path: path) }

    static let packagedSheet = url("fixtures/compat/mac/mac-sales-by-region.dmwx")
    /// The web's dashboard fixture. Its calculated field compiles once #98 lands; until then it
    /// previews as its card.
    static let webDashboard = url("fixtures/compat/web/dashboard-1.dmwx")
    static let workbook = url("fixtures/compat/mac/mac-sales-by-region.dmw")
    static let orders = url("fixtures/orders.csv")
}

/// The Mac fixture with a second sheet and a dashboard of both side by side, a text tile on top,
/// written as a package with the fixture's own Parquet
func dashboardPackage(in folder: borrowing TempFolder) throws -> URL {
    let contents = try #require(unpackWorkbook(contentsOf: Fixtures.packagedSheet).contents)
    var workbook = contents.workbook
    var second = workbook.sheets[0]
    second.id = "sheet2"
    second.name = "Sheet 2"
    workbook.sheets.append(second)
    workbook.order.append("sheet2")
    workbook = try addDashboard(workbook, NewDashboard(id: "dashboard1", name: "Overview"))
    var dashboard = workbook.dashboards[0]
    let root = dashboard.root.id
    dashboard = try addTiled(
        dashboard, .sheet(SheetItem(sheetId: "sheet1", fit: .entire, showTitle: true)),
        TiledDropTarget(nodeId: root, edge: .fill))
    guard case .container(let container) = dashboard.root, let first = container.children.first?.id
    else { throw TestFailure("the dashboard has no tile") }
    dashboard = try addTiled(
        dashboard, .sheet(SheetItem(sheetId: "sheet2", fit: .entire, showTitle: true)),
        TiledDropTarget(nodeId: first, edge: .right))
    dashboard = try addTiled(
        dashboard, .text("Sales by region"), TiledDropTarget(nodeId: root, edge: .top))
    workbook.dashboards[0] = dashboard
    let data = contents.data.mapValues { PackageData.bytes($0) }
    let url = folder.url.appending(path: "overview.dmwx")
    _ = try writePackage(workbook, data: data, previous: nil, to: url)
    return url
}

/// Writes a preview as a PNG into `DM_E2E_OUT`, which CI uploads, so the previews are looked
/// at as images in the PR. Nothing is written when it isn't set.
func keep(_ preview: WorkbookPreview, as name: String) {
    guard let path = ProcessInfo.processInfo.environment["DM_E2E_OUT"], !path.isEmpty,
        let png = preview.pngData()
    else { return }
    let folder = URL(fileURLWithPath: path).appending(path: "previews")
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try? png.write(to: folder.appending(path: "\(name).png"))
}

struct TestFailure: Error {
    var message: String
    init(_ message: String) { self.message = message }
}

/// A folder of its own per test, removed afterwards
struct TempFolder: ~Copyable {
    let url: URL

    init() throws {
        url = FileManager.default.temporaryDirectory.appending(
            path: "DMPreviewTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    }

    func copy(_ file: URL, as name: String? = nil) throws -> URL {
        let target = url.appending(path: name ?? file.lastPathComponent)
        try FileManager.default.copyItem(at: file, to: target)
        return target
    }

    deinit { try? FileManager.default.removeItem(at: url) }
}

/// Counts what a locator is asked, so a test can say it was never asked
final class LocatorSpy: Sendable {
    let asked = Mutex<[String]>([])

    var locator: DataLocator {
        DataLocator { [self] _, fileName, workbook in
            asked.withLock { $0.append(fileName) }
            return DataLocator.besideWorkbook.locate(Id("orders"), fileName, workbook)
        }
    }
}

@Suite struct PackagedPreviewTests {
    @Test func `a package with one sheet draws that sheet from its embedded data`() async throws {
        let preview = await WorkbookPreviewer().preview(of: Fixtures.packagedSheet)
        #expect(preview.content == .sheet(Id("sheet1")))
        keep(preview, as: "sheet")
        #expect(preview.size == CGSize(width: 800, height: 500))
        #expect(preview.tiles.count == 1)

        let pdf = preview.pdfData()
        #expect(pdf.starts(with: Data("%PDF".utf8)))
        let document = try #require(CGPDFDocument(CGDataProvider(data: pdf as CFData)!))
        #expect(document.numberOfPages == 1)
        let box = try #require(document.page(at: 1)).getBoxRect(.mediaBox)
        #expect(box.size == preview.size)
    }

    @Test func `a package with a dashboard draws its first dashboard with every sheet in it`()
        async throws
    {
        let folder = try TempFolder()
        let preview = await WorkbookPreviewer().preview(of: try dashboardPackage(in: folder))
        #expect(
            preview.content == .dashboard(Id("dashboard1")),
            "\(String(describing: preview.fallback))")
        keep(preview, as: "dashboard")
        let scenes = preview.tiles.filter {
            if case .scene = $0.kind { return true }
            return false
        }
        #expect(scenes.count == 2)
        // Both titles, since both tiles show them
        let titles = preview.tiles.compactMap { tile -> String? in
            if case .text(let text, _) = tile.kind { return text }
            return nil
        }
        #expect(titles == ["Sales by region", "Sheet 1", "Sheet 2"])
        #expect(preview.size.width == 1024)
        #expect(preview.pdfData().count > 1000)
    }

    @Test func `the drawn sheet has marks, so the pipeline really ran on the Parquet`() async throws
    {
        let preview = await WorkbookPreviewer().preview(of: Fixtures.packagedSheet)
        let tile = try #require(preview.tiles.first)
        guard case .scene(let scene) = tile.kind else {
            Issue.record("expected a scene")
            return
        }
        #expect(scene.markCount > 0)
    }

    @Test func `a package alone in an empty folder still draws: the data is the package's`()
        async throws
    {
        let folder = try TempFolder()
        let copy = try folder.copy(Fixtures.packagedSheet)
        let spy = LocatorSpy()
        var previewer = WorkbookPreviewer()
        previewer.locator = spy.locator
        let preview = await previewer.preview(of: copy)
        #expect(preview.content == .sheet(Id("sheet1")))
        #expect(spy.asked.withLock { $0 }.isEmpty)
    }
}

/// "It never reads data from outside the package"
@Suite struct OutsideThePackageTests {
    /// A package whose source says its data is `orders.csv` but doesn't carry it, with the real
    /// `orders.csv` right beside the package. Reading that file would draw the chart; the preview
    /// must draw the card instead, and never ask where the file is.
    @Test func `a source not inside the package is never looked for beside it`() async throws {
        let folder = try TempFolder()
        _ = try folder.copy(Fixtures.orders)
        let opened = try #require(
            unpackWorkbook(contentsOf: Fixtures.packagedSheet).contents?.workbook)
        var workbook = opened
        for index in workbook.dataSources.indices {
            if case .file(var file) = workbook.dataSources[index].connection {
                file.embedded = false
                workbook.dataSources[index].connection = .file(file)
            }
        }
        let package = folder.url.appending(path: "outside.dmwx")
        _ = try writePackage(workbook, data: [:], previous: nil, to: package)

        let spy = LocatorSpy()
        var previewer = WorkbookPreviewer()
        previewer.locator = spy.locator
        let preview = await previewer.preview(of: package)

        #expect(preview.fallback == .dataMissing(fileName: "orders.csv"))
        #expect(spy.asked.withLock { $0 }.isEmpty)
    }

    /// A crafted package whose file name points out of its folder is no different
    @Test func `a source that names a path out of the folder is never followed`() async throws {
        let folder = try TempFolder()
        let opened = try #require(
            unpackWorkbook(contentsOf: Fixtures.packagedSheet).contents?.workbook)
        var workbook = opened
        workbook.dataSources[0].connection = .file(
            FileConnection(
                fileName: JSString(Fixtures.orders.path), format: .csv, embedded: false))
        let package = folder.url.appending(path: "escape.dmwx")
        _ = try writePackage(workbook, data: [:], previous: nil, to: package)

        let spy = LocatorSpy()
        var previewer = WorkbookPreviewer()
        previewer.locator = spy.locator
        let preview = await previewer.preview(of: package)
        #expect(preview.fallback == .dataMissing(fileName: Fixtures.orders.path))
        #expect(spy.asked.withLock { $0 }.isEmpty)
    }
}

@Suite struct WorkbookFilePreviewTests {
    @Test func `a dmw whose data resolves draws the same view as its package`() async throws {
        let folder = try TempFolder()
        let workbook = try folder.copy(Fixtures.workbook)
        _ = try folder.copy(Fixtures.orders)

        let preview = await WorkbookPreviewer().preview(of: workbook)
        #expect(preview.content == .sheet(Id("sheet1")))
        let packaged = await WorkbookPreviewer().preview(of: Fixtures.packagedSheet)
        #expect(preview.size == packaged.size)
    }

    @Test func `a dmw whose data doesn't resolve draws the summary card`() async throws {
        let folder = try TempFolder()
        let workbook = try folder.copy(Fixtures.workbook)

        let preview = await WorkbookPreviewer().preview(of: workbook)
        #expect(preview.fallback == .dataMissing(fileName: "orders.csv"))
        keep(preview, as: "card")
        guard case .summary(let summary, _) = preview.content else {
            Issue.record("expected the card")
            return
        }
        #expect(summary.title == "mac-sales-by-region")
        #expect(summary.tabs == ["Sheet 1"])
        #expect(summary.sources.count == 1)
        #expect(summary.sources[0].detail == "orders.csv")
        #expect(summary.sources[0].dimensions.contains("Region"))
        #expect(summary.sources[0].measures.contains("Sales"))
        #expect(preview.pdfData().starts(with: Data("%PDF".utf8)))
    }

    @Test func `the locator decides: none means the card even with the file beside it`()
        async throws
    {
        let folder = try TempFolder()
        let workbook = try folder.copy(Fixtures.workbook)
        _ = try folder.copy(Fixtures.orders)
        let preview = await WorkbookPreviewer(locator: .none).preview(of: workbook)
        #expect(preview.fallback == .dataMissing(fileName: "orders.csv"))
    }

    @Test func `a file that isn't a workbook draws a card that says so`() async throws {
        let folder = try TempFolder()
        let broken = folder.url.appending(path: "broken.dmwx")
        try Data("not a zip".utf8).write(to: broken)
        let preview = await WorkbookPreviewer().preview(of: broken)
        guard case .failed(let message)? = preview.fallback else {
            Issue.record("expected a failure card, got \(String(describing: preview.fallback))")
            return
        }
        #expect(!message.isEmpty)
        #expect(preview.image() != nil)
    }
}

@Suite struct BudgetTests {
    @Test func `more data than the budget draws the card before anything is read`() async {
        var previewer = WorkbookPreviewer(
            budget: PreviewBudget(time: .seconds(3), dataBytes: 100, memoryBytes: 1 << 30))
        let loaded = Mutex(false)
        previewer.afterLoad = { loaded.withLock { $0 = true } }
        let preview = await previewer.preview(of: Fixtures.packagedSheet)
        #expect(preview.fallback == .tooMuchData(bytes: 5428))
        #expect(!loaded.withLock { $0 })
    }

    @Test func `a preview that runs out of time draws the card, on time`() async {
        var previewer = WorkbookPreviewer(
            budget: PreviewBudget(
                time: .milliseconds(100), dataBytes: 1 << 30, memoryBytes: 1 << 30))
        previewer.afterLoad = { try? await Task.sleep(for: .seconds(5)) }
        let clock = ContinuousClock()
        let start = clock.now
        let preview = await previewer.preview(of: Fixtures.packagedSheet)
        #expect(preview.fallback == .tookTooLong)
        #expect(clock.now - start < .seconds(2))
    }

    @Test func `a preview that grows past the memory budget draws the card`() async {
        // Any growth at all is over this budget, even none
        let previewer = WorkbookPreviewer(
            budget: PreviewBudget(time: .seconds(3), dataBytes: 1 << 30, memoryBytes: .min))
        let preview = await previewer.preview(of: Fixtures.packagedSheet)
        guard case .tooMuchMemory? = preview.fallback else {
            Issue.record("expected the memory card, got \(String(describing: preview.fallback))")
            return
        }
    }

    /// Opening is under the clock too: a package with thousands of tabs answers on time
    @Test func `a workbook too big to open in time still answers on time`() async throws {
        let folder = try TempFolder()
        let contents = try #require(unpackWorkbook(contentsOf: Fixtures.packagedSheet).contents)
        var workbook = contents.workbook
        let first = workbook.sheets[0]
        for index in 2...8000 {
            var sheet = first
            sheet.id = Id("sheet\(index)")
            sheet.name = JSString("Sheet \(index)")
            workbook.sheets.append(sheet)
            workbook.order.append(sheet.id)
        }
        let url = folder.url.appending(path: "tabs.dmwx")
        _ = try writePackage(
            workbook, data: contents.data.mapValues { PackageData.bytes($0) }, previous: nil,
            to: url)

        let previewer = WorkbookPreviewer(
            budget: PreviewBudget(
                time: .milliseconds(200), dataBytes: 1 << 30, memoryBytes: 1 << 30))
        let clock = ContinuousClock()
        let start = clock.now
        let preview = await previewer.preview(of: url)
        #expect(clock.now - start < .seconds(1))
        // Drawn when this machine opens it in time, the card when it doesn't: never late
        if let fallback = preview.fallback { #expect(fallback == .tookTooLong) }
    }

    @Test func `a spec bigger than any real workbook is not read`() async throws {
        let folder = try TempFolder()
        let url = folder.url.appending(path: "huge.dmw")
        try Data(count: WorkbookPreviewer.maxSpecBytes + 1).write(to: url)
        let preview = await WorkbookPreviewer().preview(of: url)
        #expect(preview.fallback == .tooMuchData(bytes: WorkbookPreviewer.maxSpecBytes + 1))
    }

    /// Finder asks for a folder of thumbnails at once. They take turns at drawing, so none is
    /// charged for another's memory, and all of them are drawn.
    @Test func `many thumbnails at once are all drawn`() async {
        let previewer = WorkbookPreviewer(
            budget: PreviewBudget(time: .seconds(10), dataBytes: 1 << 20, memoryBytes: 96 << 20))
        // Started together, as Finder's requests arrive, and collected in order
        let tasks = (0..<12).map { _ in
            Task { await previewer.preview(of: Fixtures.packagedSheet) }
        }
        var previews: [WorkbookPreview] = []
        for task in tasks { previews.append(await task.value) }
        #expect(previews.count == 12)
        #expect(previews.allSatisfy { $0.content == .sheet(Id("sheet1")) })
    }

    /// The numbers for the PR: each preview against its budget
    @Test(arguments: ["sheet", "dashboard"])
    func `previews stay inside their budget`(name: String) async throws {
        let folder = try TempFolder()
        let file = name == "sheet" ? Fixtures.packagedSheet : try dashboardPackage(in: folder)
        for (kind, budget) in [("preview", PreviewBudget.preview), ("thumbnail", .thumbnail)] {
            let preview = await WorkbookPreviewer(budget: budget).preview(of: file)
            #expect(preview.fallback == nil)
            #expect(preview.elapsed < budget.time)
            #expect(preview.memoryGrowth <= budget.memoryBytes)
            print(
                "TIMING: \(name) \(kind): \(String(format: "%.1f", ms(preview.elapsed))) ms of \(String(format: "%.0f", ms(budget.time))) ms, memory +\(preview.memoryGrowth >> 20) MB of \(budget.memoryBytes >> 20) MB"
            )
        }
    }
}

@Suite struct WebFixtureTests {
    /// Whatever the compiler supports today, the web's dashboard never fails to preview: it is
    /// its dashboard, or its card naming every tab
    @Test func `the web's dashboard previews as its dashboard or its card`() async {
        let preview = await WorkbookPreviewer().preview(of: Fixtures.webDashboard)
        switch preview.content {
        case .dashboard(let id):
            #expect(id == "dashboard1")
        case .summary(let summary, _):
            #expect(summary.tabs == ["Sheet 1", "Sheet 2", "Dashboard 1"])
            #expect(summary.dashboardCount == 1)
        case .sheet:
            Issue.record("a workbook with a dashboard previews its dashboard")
        }
        #expect(preview.pdfData().starts(with: Data("%PDF".utf8)))
    }
}

@Suite struct ThumbnailTests {
    @Test func `a thumbnail keeps the preview's shape inside the box Finder asks for`() async throws
    {
        let preview = await WorkbookPreviewer(budget: .thumbnail).preview(
            of: Fixtures.packagedSheet)
        let image = try #require(preview.image(fitting: CGSize(width: 256, height: 256), scale: 2))
        #expect(image.width == 512)
        #expect(image.height == 320)
    }

    @Test func `the card draws as a thumbnail too`() async throws {
        let preview = await WorkbookPreviewer(locator: .none).preview(of: Fixtures.workbook)
        let image = try #require(preview.image(fitting: CGSize(width: 128, height: 128), scale: 1))
        #expect(max(image.width, image.height) == 128)
    }
}

/// A duration in milliseconds, for the timings line
private func ms(_ duration: Duration) -> Double {
    let (seconds, attoseconds) = duration.components
    return Double(seconds) * 1000 + Double(attoseconds) / 1e15
}

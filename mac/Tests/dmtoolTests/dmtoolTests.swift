import CoreGraphics
import DMSession
import Foundation
import ImageIO
import Testing

@testable import dmtool

/// `fixtures/orders.csv`
nonisolated let ordersURL: URL = {
    var url = URL(fileURLWithPath: #filePath)
    // dmtoolTests.swift, dmtoolTests, Tests, mac
    for _ in 0..<4 { url.deleteLastPathComponent() }
    return url.appending(path: "fixtures/orders.csv")
}()

@Suite struct DMToolTests {
    let folder: URL

    init() throws {
        folder = FileManager.default.temporaryDirectory.appending(path: "dmtool-\(UUID())")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    func pixelSize(_ url: URL) throws -> (Int, Int) {
        let source = try #require(CGImageSourceCreateWithURL(url as CFURL, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        return (image.width, image.height)
    }

    @Test func `render writes a PNG for a workbook and sheet, with its data next to it`()
        async throws
    {
        // A workbook made the way the app makes one, saved next to a copy of its data
        let session = WorkbookSession()
        try await session.openDataFile(ordersURL)
        session.addField("region", to: .rows)
        session.addField("sales", to: .columns)
        let book = folder.appending(path: "book.dmw")
        try session.workbookData().write(to: book)
        await session.close()
        try FileManager.default.copyItem(at: ordersURL, to: folder.appending(path: "orders.csv"))

        let out = folder.appending(path: "chart.png")
        var log: [String] = []
        let status = await DMTool.run(
            [
                "render", book.path, "--sheet", "sheet1", "--out", out.path, "--width", "640",
                "--height", "400", "--scale", "1",
            ]
        ) { log.append($0) }
        #expect(status == 0, "\(log)")
        #expect(try pixelSize(out) == (640, 400))
        #expect(log.last?.hasPrefix("wrote") == true)
    }

    @Test func `render draws a data file with fields named on the command line`() async throws {
        let out = folder.appending(path: "csv.png")
        var log: [String] = []
        let status = await DMTool.run(
            [
                "render", ordersURL.path, "--rows", "region", "--columns", "sales", "--dark",
                "--out", out.path,
            ]
        ) { log.append($0) }
        #expect(status == 0, "\(log)")
        #expect(try pixelSize(out) == (1600, 1000))
    }

    @Test func `a missing data file or a bad option fails with a message`() async throws {
        let session = WorkbookSession()
        try await session.openDataFile(ordersURL)
        let book = folder.appending(path: "alone.dmw")
        try session.workbookData().write(to: book)
        await session.close()

        var log: [String] = []
        let status = await DMTool.run(["render", book.path, "--out", "x.png"]) { log.append($0) }
        #expect(status == 1)
        #expect(log.last?.contains("--data orders=") == true)

        #expect(await DMTool.run(["render", "--width", "wide"]) { _ in } == 1)
        #expect(await DMTool.run(["frobnicate"]) { _ in } == 1)
        #expect(await DMTool.run([]) { _ in } == 64)
    }

    @Test func `options parse`() throws {
        let options = try DMTool.parseRender([
            "book.dmw", "-o", "out.png", "--sheet", "s2", "--data", "orders=/d/o.csv", "--dark",
        ])
        #expect(options.input == "book.dmw")
        #expect(options.output == "out.png")
        #expect(options.sheet == "s2")
        #expect(options.data == ["orders": "/d/o.csv"])
        #expect(options.dark)
    }
}

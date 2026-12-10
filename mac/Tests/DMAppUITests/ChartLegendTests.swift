import AppKit
import DMCore
import DMRender
import DMSession
import DMSpec
import Foundation
import SwiftUI
import Testing

@testable import DMAppUI

/// The legend view and the chart's interaction states, headless: offscreen snapshots and a
/// `ChartView` that is never put in a window.
@MainActor @Suite(.serialized) struct ChartLegendTests {
    static func scene(_ id: String, _ theme: ChartTheme) throws -> DMRender.Scene {
        let c = try #require(renderCases().first { $0.id == id })
        return buildScene(
            layout: c.layout, rows: c.rows, encoding: c.encoding,
            options: BuildOptions(theme: theme, size: Size(width: 640, height: 400)))
    }

    /// Every kind of legend: categorical swatches, glyphs, a diverging ramp and sizes
    static func gallery(_ theme: ChartTheme) throws -> some View {
        let rows: [Row] = [-40, 5, 60].enumerated().map {
            ["k": .string(JSString("k\($0.offset)")), "v": .number(Double($0.element))]
        }
        let layout = assemble(rows, MockShelves(rows: [], cols: [], x: .init("v"), y: .init("v")))
        let ramp = buildScene(
            layout: layout, rows: rows,
            encoding: RenderEncoding(
                markType: .circle, color: ColorEncoding(field: "v", type: .continuous),
                size: SizeEncoding(field: "v"), fields: ["v": FieldInfo(label: "Profit")]),
            options: BuildOptions(theme: theme, size: Size(width: 640, height: 400)))
        let line = try scene("line", theme)
        let shape = try scene("shape", theme)
        return HStack(alignment: .top, spacing: 16) {
            ChartLegendView(scene: line) { _ in }
            ChartLegendView(scene: shape) { _ in }
            ChartLegendView(scene: ramp) { _ in }
        }
        .padding(16)
        .frame(width: 640, height: 300, alignment: .topLeading)
        .background(Theme.canvas)
    }

    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `legends snapshot`(mode: String, appearance: NSAppearance.Name) throws {
        let view = try Self.gallery(mode == "light" ? .light : .dark)
        let bitmap = try Snapshot.render(
            view, size: CGSize(width: 640, height: 300), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "legends-\(mode)")
    }

    @Test func `pointing at an entry asks for its marks, and leaving lets them go`() throws {
        let scene = try Self.scene("line", .light)
        var asked: [[MarkKey]] = []
        let card = LegendCard(legend: scene.legends[0]) { entry in
            asked.append(entry.map { scene.markKeys(legend: 0, entry: $0) } ?? [])
        }
        card.onPoint(0)
        card.onPoint(nil)
        #expect(asked.count == 2)
        #expect(!asked[0].isEmpty && asked[0].allSatisfy { $0.contains("Consumer") })
        #expect(asked[1].isEmpty)
    }

    // MARK: ChartView

    static func chart() async throws -> (WorkbookSession, ChartView) {
        let session = WorkbookSession()
        session.debounce = .zero
        session.today = { "2026-01-01" }
        try await session.openDataFile(Fixtures.url("fixtures/orders.csv"))
        let view = session.view(for: "sheet1")
        #expect(session.addField("region", to: .rows))
        #expect(session.addField("sales", to: .columns))
        await view.settled()
        let chart = ChartView(frame: CGRect(x: 0, y: 0, width: 640, height: 400))
        chart.sheetView = view
        chart.drawContent(animated: false)
        return (session, chart)
    }

    static func firstMark(_ chart: ChartView) throws -> (CGPoint, MarkKey) {
        let scene = try #require(chart.sheetView?.scene)
        let ref = try #require(scene.markRefs.first)
        let b = scene.marks[ref.batch].bounds(at: ref.index)
        return (CGPoint(x: b.x + b.width / 2, y: b.y + b.height / 2), scene.key(of: ref))
    }

    @Test func `a highlight redraws the overlay and never the marks`() async throws {
        let (session, chart) = try await Self.chart()
        defer { Task { await session.close() } }
        let marks = chart.marksLayer.contents as AnyObject?
        try #require(marks != nil)
        let (_, key) = try Self.firstMark(chart)
        chart.highlight = [key]
        #expect(chart.overlayLayer.contents != nil)
        #expect(chart.marksLayer.contents as AnyObject? === marks)
        chart.highlight = []
        #expect(chart.overlayLayer.contents == nil)
    }

    @Test func `Hide masks the marks layer and the hit test, and keeps the scene`() async throws {
        let (session, chart) = try await Self.chart()
        defer { Task { await session.close() } }
        let scene = chart.sheetView?.scene
        let marks = chart.marksLayer.contents as AnyObject?
        let (point, key) = try Self.firstMark(chart)
        #expect(chart.mark(at: point)?.key == key)
        chart.hiddenMarks = [key]
        #expect(chart.mark(at: point)?.key != key)
        #expect(chart.marksLayer.contents as AnyObject? !== marks)
        #expect(chart.sheetView?.contentRevision != nil)
        #expect(chart.sheetView?.scene?.markCount == scene?.markCount)
        // Hovering where it was shows nothing for it
        chart.hover(at: point)
        #expect(chart.hover != key)
    }

    @Test func `a selection survives a requery and Escape clears it at once`() async throws {
        let (session, chart) = try await Self.chart()
        defer { Task { await session.close() } }
        let (point, key) = try Self.firstMark(chart)
        chart.select(at: point, extending: false)
        #expect(chart.sheetView?.selection == [key])
        // A requery: SUM(Sales) becomes AVG(Sales), the regions stay
        let view = try #require(chart.sheetView)
        let pill = try #require(session.workbook.sheets.first?.columns.first)
        let revision = view.contentRevision
        #expect(session.setAggregation(.avg, pillId: pill.id))
        await view.settled()
        #expect(view.contentRevision != revision)
        #expect(view.selection == [key])
        chart.cancelOperation(nil)
        #expect(view.selection.isEmpty)
        #expect(chart.overlayLayer.contents == nil)
        #expect(chart.overlayLayer.animation(forKey: "dim") == nil)
    }
}

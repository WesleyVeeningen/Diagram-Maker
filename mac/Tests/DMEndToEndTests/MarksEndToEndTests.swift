import AppKit
import DMCore
import DMRender
import DMSession
import DMShowMe
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// Slice 2 (#100): the Marks card and Show Me through the real document and session, with no
/// window. The drops are the calls the wells make; the numbers come from the CSV itself.
@MainActor @Suite(.serialized) struct MarksEndToEndTests {
    /// Sales in cents by (region, category), straight from the file: RFC 4180 fields, money in
    /// integer cents so the truth is exact
    static func salesByRegionAndCategory(_ url: URL) throws -> [String: [String: Int]] {
        let text = try String(contentsOf: url, encoding: .utf8)
        var records: [[String]] = []
        var record: [String] = []
        var field = ""
        var inQuotes = false
        var characters = Array(text)[...]
        while let character = characters.popFirst() {
            if inQuotes {
                if character == "\"" {
                    if characters.first == "\"" {
                        field.append("\"")
                        characters.removeFirst()
                    } else {
                        inQuotes = false
                    }
                } else {
                    field.append(character)
                }
            } else if character == "\"" {
                inQuotes = true
            } else if character == "," {
                record.append(field)
                field = ""
            } else if character == "\n" || character == "\r\n" {
                record.append(field)
                records.append(record)
                record = []
                field = ""
            } else {
                field.append(character)
            }
        }
        if !field.isEmpty || !record.isEmpty {
            record.append(field)
            records.append(record)
        }

        let header = records.removeFirst()
        let region = try #require(header.firstIndex(of: "region"))
        let category = try #require(header.firstIndex(of: "category"))
        let sales = try #require(header.firstIndex(of: "sales"))
        var out: [String: [String: Int]] = [:]
        for row in records where row.count == header.count {
            guard !row[sales].isEmpty, let cents = CSVTruth.cents(row[sales]) else { continue }
            out[row[region], default: [:]][row[category], default: 0] += cents
        }
        return out
    }

    func string(_ scalar: Scalar?) -> String? {
        if case .string(let text)? = scalar { return text.string }
        return nil
    }

    @Test func `Category on Colour splits the bars and the legend, checked against the CSV`()
        async throws
    {
        let headless = Headless()
        let truth = try Self.salesByRegionAndCategory(ordersURL)
        let categories = Set(truth.values.flatMap(\.keys)).sorted()
        #expect(categories.count == 3)

        let document = WorkbookDocument()
        let session = document.session
        try await session.openDataFile(ordersURL)
        let view = session.view(for: "sheet1")
        #expect(session.drop(.field("region"), on: .shelf(.rows), slot: nil).isAccepted)
        #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)
        #expect(await view.settled() == .ready)
        #expect(view.drawnMarks().count == truth.count)
        #expect(view.scene?.legends.isEmpty == true)

        // The Color well asks canDrop, then runs the drop: one undo step
        let sheet = try #require(session.activeSheet)
        let layerId = activeLayerId(sheet, .all)
        let color = DropTarget.encoding(.single(.color), layerId: layerId)
        #expect(session.verdict(.field("category"), on: color) == .yes)
        #expect(session.drop(.field("category"), on: color, slot: nil).isAccepted)
        #expect(session.undoManager?.canUndo == true)
        #expect(await view.settled() == .ready)

        // One bar segment per region and category that has sales, each with the CSV's sum
        let marks = view.drawnMarks()
        let pairs = truth.reduce(0) { $0 + $1.value.count }
        #expect(marks.count == pairs)
        for mark in marks {
            let region = try #require(string(mark.values["Region"]))
            let category = try #require(string(mark.values["Category"]))
            guard case .number(let drawn)? = mark.values["SUM(Sales)"] else {
                Issue.record("\(region) / \(category) has no SUM(Sales)")
                continue
            }
            let expected = Double(truth[region]?[category] ?? 0) / 100
            #expect(
                abs(drawn - expected) <= 1e-6, "\(region) / \(category): \(drawn) vs \(expected)")
        }

        // The legend beside the sheet: one entry per category, each its own colour, and every
        // segment of a category painted that colour
        let scene = try #require(view.scene)
        let legend = try #require(scene.legends.first)
        #expect(legend.kind == .categorical)
        #expect(legend.title == "Category")
        #expect(legend.entries.map(\.label).sorted() == categories)
        #expect(Set(legend.entries.map(\.color)).count == categories.count)

        // drawnMarks() walks the batches in order, so the colours line up with the marks
        let colors = scene.marks.flatMap { batch in
            (0..<batch.count).map { batch.color.isEmpty ? nil : batch.color[$0] }
        }
        #expect(colors.count == marks.count)
        var colorsByCategory: [String: Set<UInt32>] = [:]
        for (mark, color) in zip(marks, colors) {
            if let name = string(mark.values["Category"]), let color {
                colorsByCategory[name, default: []].insert(color)
            }
        }
        #expect(colorsByCategory.keys.sorted() == categories)
        #expect(colorsByCategory.values.allSatisfy { $0.count == 1 })
        #expect(Set(colorsByCategory.values.compactMap(\.first)).count == categories.count)

        // The card shows the pill on Color, and undo takes it off again
        let after = try #require(session.activeSheet)
        #expect(after.layers[0].encodings.color?.field == "category")
        session.undoManager?.undo()
        #expect(session.activeSheet?.layers[0].encodings.color == nil)
        #expect(await view.settled() == .ready)
        #expect(view.drawnMarks().count == truth.count)

        headless.check()
        await session.close()
    }

    @Test func `Show Me rebuilds the sheet as one undo step`() async throws {
        let headless = Headless()
        let document = WorkbookDocument()
        let session = document.session
        try await session.openDataFile(ordersURL)
        let view = session.view(for: "sheet1")
        #expect(session.drop(.field("order_date"), on: .shelf(.columns), slot: nil).isAccepted)
        #expect(session.drop(.field("sales"), on: .shelf(.rows), slot: nil).isAccepted)
        #expect(await view.settled() == .ready)
        let before = session.workbook

        let sheet = try #require(session.activeSheet)
        let fields = session.workbook.dataSources[0].fields
        let suggestions = suggest([], sheet, fields)
        let best = try #require(suggestions.first { $0.isBest })
        #expect(best.chart == .continuousLines)

        #expect(session.dispatch(showMeCommand(sheetId: sheet.id, suggestion: best)) == .changed)
        #expect(session.lastChange == "Show Me Lines (continuous)")
        #expect(await view.settled() == .ready)
        #expect(view.markType == .line)
        // Picking it again changes nothing and adds no step
        let rebuilt = try #require(session.activeSheet)
        let again = try #require(suggest([], rebuilt, fields).first { $0.chart == best.chart })
        #expect(
            session.dispatch(showMeCommand(sheetId: sheet.id, suggestion: again)) == .unchanged)

        session.undoManager?.undo()
        #expect(session.workbook == before)
        headless.check()
        await session.close()
    }

    /// The real shell with the chart, its legend and the Marks card, drawn offscreen for the PR
    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `the shell with Category on Colour, drawn offscreen`(
        theme: String, appearance: NSAppearance.Name
    ) async throws {
        let headless = Headless()
        let document = WorkbookDocument()
        let session = document.session
        try await session.openDataFile(ordersURL)
        let view = session.view(for: "sheet1")
        session.drop(.field("region"), on: .shelf(.rows), slot: nil)
        session.drop(.field("sales"), on: .shelf(.columns), slot: nil)
        session.drop(.field("category"), on: .encoding(.single(.color)), slot: nil)
        #expect(await view.settled() == .ready)

        let png = try ShellSnapshot.render(
            document, size: CGSize(width: 1280, height: 800), appearance: appearance)
        Output.attach(png, named: "marks-category-on-colour-\(theme).png")
        headless.check()
        await session.close()
    }
}

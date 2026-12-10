import AppKit
import DMCore
import DMRender
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// The filters slice (#101) through the objects the window drives: a new `WorkbookDocument`, its
/// session, the drop on Filters, the dialog's model, a quick filter card's model, the compiler,
/// DuckDB and the scene. The truth is computed from the CSV file in the test.
@MainActor @Suite(.serialized) struct FilterEndToEndTests {
    /// Region on Rows, SUM(Sales) on Columns, Category on Color, and the window's filters UI
    func bars() async throws -> (WorkbookDocument, SheetView, FilterEditor) {
        let document = WorkbookDocument()
        let session = document.session
        try await session.openDataFile(ordersURL)
        let view = session.view(for: "sheet1")
        #expect(session.drop(.field("region"), on: .shelf(.rows), slot: nil).isAccepted)
        #expect(session.drop(.field("sales"), on: .shelf(.columns), slot: nil).isAccepted)
        #expect(
            session.drop(.field("category"), on: .encoding(.single(.color)), slot: nil).isAccepted)
        #expect(await view.settled() == .ready)
        return (document, view, FilterEditor(session: session))
    }

    /// SUM(Sales) by region, adding up the stacked category segments of each bar
    func sums(_ view: SheetView) -> [String: Double] {
        var out: [String: Double] = [:]
        for mark in view.drawnMarks() {
            guard case .string(let region)? = mark.values["Region"],
                case .number(let value)? = mark.values["SUM(Sales)"]
            else { continue }
            out[region.string, default: 0] += value
        }
        return out
    }

    func categories(_ view: SheetView) -> Set<String> {
        Set(
            view.drawnMarks().compactMap {
                if case .string(let category)? = $0.values["Category"] { return category.string }
                return nil
            })
    }

    func expectSums(
        _ drawn: [String: Double], _ truth: CSVTruth,
        sourceLocation: SourceLocation = #_sourceLocation
    ) {
        #expect(drawn.keys.sorted() == truth.regions, sourceLocation: sourceLocation)
        for region in truth.regions {
            let expected = truth.sales(region)
            #expect(
                abs((drawn[region] ?? .nan) - expected) <= max(1e-9 * abs(expected), 1e-6),
                "\(region): drew \(drawn[region] ?? .nan), the CSV sums to \(expected)",
                sourceLocation: sourceLocation)
        }
    }

    @Test func `unchecking Technology leaves exactly the marks the CSV computes`() async throws {
        let headless = Headless()
        let all = try CSVTruth.read(ordersURL)
        let withoutTechnology = try CSVTruth.read(
            ordersURL, excluding: (column: "category", value: "Technology"))
        #expect(withoutTechnology.salesCents != all.salesCents, "the fixture has Technology sales")

        let (document, view, editor) = try await bars()
        let session = document.session
        expectSums(sums(view), all)
        #expect(categories(view) == ["Furniture", "Office Supplies", "Technology"])

        // The drop on Filters opens the General tab with every member ticked
        let outcome = session.drop(.field("category"), on: .filters, slot: nil)
        guard case .accepted(.filter(let filterId)?) = outcome else {
            Issue.record("the drop on Filters was refused")
            return
        }
        editor.filterAdded(filterId)
        #expect(editor.dialog?.draft.tab == .list)
        editor.loadDomains()
        await editor.settled()
        let members = editor.loader("dialog").domain.members
        #expect(members == ["Furniture", "Office Supplies", "Technology"])

        // Untick Technology, as the checkbox does, and OK
        guard case .list(let list)? = editor.dialog?.draft.condition else {
            Issue.record("the dialog isn't on the list")
            return
        }
        #expect(keptMembers(list, members) == members)
        editor.dialog?.draft.condition = .list(toggleMember(list, "Technology"))
        #expect(editor.commitDialog())
        #expect(await view.settled() == .ready)

        expectSums(sums(view), withoutTechnology)
        #expect(categories(view) == ["Furniture", "Office Supplies"])
        let png = try #require(view.image().flatMap(Output.png))
        Output.attach(png, named: "filters-without-technology.png")

        // The quick filter card ticks it back, and undo takes that away again
        editor.setCondition(.list(keepAll()), filterId: filterId)
        #expect(await view.settled() == .ready)
        expectSums(sums(view), all)
        document.undoManager?.undo()
        #expect(await view.settled() == .ready)
        expectSums(sums(view), withoutTechnology)

        headless.check()
        await session.close()
    }

    /// The shell with the Category card beside the chart, light and dark, for the run's output
    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `the shell shows a quick filter card beside the chart`(
        theme: String, appearance: NSAppearance.Name
    ) async throws {
        let headless = Headless()
        let (document, view, editor) = try await bars()
        let session = document.session
        let outcome = session.drop(.field("category"), on: .filters, slot: nil)
        guard case .accepted(.filter(let filterId)?) = outcome else {
            Issue.record("the drop on Filters was refused")
            return
        }
        editor.setCondition(
            .list(ListCondition(values: ["Technology"], exclude: true)), filterId: filterId)
        await view.settled()
        // Warm the domain cache so the card's own query answers within the render's run loop
        _ = await session.filterDomain(
            for: try #require(session.activeSheet?.filters.first), sheetId: "sheet1",
            need: .members, relevance: .all)

        let size = CGSize(width: 1280, height: 800)
        _ = try ShellSnapshot.render(document, size: size, appearance: appearance)
        // More run-loop turns: the card's members load in a task once the view appears
        let png = try ShellSnapshot.render(document, size: size, appearance: appearance, turns: 10)
        Output.attach(png, named: "filters-shell-\(theme).png")
        headless.check()
        await session.close()
    }
}

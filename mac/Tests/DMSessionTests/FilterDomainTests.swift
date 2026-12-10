import DMCompiler
import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

@testable import DMSession

/// The domain queries behind the filter cards, and the colour domain the pipeline hands the
/// renderer
@MainActor @Suite struct FilterDomainTests {
    func keepAll(_ field: Id, id: Id = "") -> Filter {
        Filter(
            id: id, field: field, stage: .dimension,
            condition: .list(ListCondition(values: [], exclude: true)))
    }

    @Test func `members are sorted, null last, and cached per load`() async throws {
        let (session, _) = try await regionSession()
        defer { Task { await session.close() } }
        let domain = await session.filterDomain(
            for: keepAll("category", id: "f1"), sheetId: "sheet1", need: .members)
        #expect(domain.status == .ready)
        #expect(domain.members == ["Furniture", "Office Supplies", "Technology"])
        #expect(!domain.truncated)
        let cached = session.domainCache.count
        _ = await session.filterDomain(
            for: keepAll("category", id: "f1"), sheetId: "sheet1", need: .members)
        #expect(session.domainCache.count == cached)
    }

    @Test func `a range's bounds, and none for a field that isn't there`() async throws {
        let (session, _) = try await regionSession()
        defer { Task { await session.close() } }
        var quantity = keepAll("quantity", id: "f1")
        quantity.condition = .range(RangeCondition(includeNull: false))
        let range = await session.filterDomain(for: quantity, sheetId: "sheet1", need: .range)
        #expect(range.min == .number(1))
        guard case .number(let max)? = range.max else {
            Issue.record("no upper bound")
            return
        }
        #expect(max > 1)
        let missing = await session.filterDomain(
            for: keepAll("no_such_field"), sheetId: "sheet1", need: .members)
        #expect(missing == .none)
    }

    @Test func `an aggregate's bounds span the view's marks`() async throws {
        let (session, _) = try await regionSession()
        defer { Task { await session.close() } }
        #expect(session.addField("sales", to: .columns))
        let sum = Filter(
            id: "f1", field: "sales", stage: .measure, aggregation: .sum,
            condition: .range(RangeCondition(includeNull: true)))
        let range = await session.filterDomain(for: sum, sheetId: "sheet1", need: .range)
        // The four region bars: the smallest and largest SUM(Sales)
        guard case .number(let low)? = range.min, case .number(let high)? = range.max else {
            Issue.record("no bounds")
            return
        }
        #expect(low > 0 && low < high)
    }

    /// The colour of each category's marks, read from the scene
    func colors(_ view: SheetView) throws -> [String: String] {
        let scene = try #require(view.scene)
        let marks = view.drawnMarks()
        var out: [String: String] = [:]
        var index = 0
        for batch in scene.marks {
            for i in 0..<batch.count {
                if case .string(let category)? = marks[index].values["Category"],
                    i < batch.color.count
                {
                    out[category.string] = scene.palette[Int(batch.color[i])]
                }
                index += 1
            }
        }
        return out
    }

    @Test func `a filter that takes a category away doesn't repaint the others`() async throws {
        let (session, view) = try await regionSession()
        defer { Task { await session.close() } }
        #expect(session.addField("sales", to: .columns))
        #expect(session.drop(color: "category"))
        await view.settled()
        let before = try colors(view)
        #expect(before.count == 3)

        // Furniture is the first member: without the full domain, Office Supplies would take its
        // slot and change colour
        #expect(
            session.apply("Filter Category") { workbook in
                var filter = keepAll("category")
                filter.condition = .list(ListCondition(values: ["Furniture"], exclude: true))
                return try addFilter(workbook, "sheet1", filter, id: "f1")
            })
        await view.settled()
        let after = try colors(view)
        #expect(after.keys.sorted() == ["Office Supplies", "Technology"])
        for (category, color) in after {
            #expect(color == before[category], "\(category) changed colour")
        }
    }
}

extension WorkbookSession {
    /// Category on Color, as the Marks card's drop does
    fileprivate func drop(color field: Id) -> Bool {
        apply("Add to Color") { workbook in
            try addFieldToShelf(
                workbook, "sheet1", field, .marks(encoding: .single(.color), layerId: nil),
                NewPill())
        }
    }
}

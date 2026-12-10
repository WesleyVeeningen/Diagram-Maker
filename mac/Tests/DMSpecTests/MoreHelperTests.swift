import DMCore
import Foundation
import Testing

@testable import DMSpec

/// The helpers the goldens don't reach, and the rules every helper shares
@Suite struct MoreHelperTests {
    @Test func `a helper that changes nothing returns an equal workbook`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.columns))
        workbook = try setSort(workbook, "s1", "p1", .alphabetic(direction: .asc))
        #expect(try setSort(workbook, "s1", "p1", .alphabetic(direction: .asc)) == workbook)
        #expect(try setAggregation(workbook, "s1", "p2", .sum) == workbook)
        #expect(try setPillRole(workbook, "s1", "p1", .dimension) == workbook)
        #expect(try setMarkType(workbook, "s1", .auto) == workbook)
        #expect(try setSheetOptions(workbook, "s1", SheetOptionsChanges(stack: .auto)) == workbook)
        #expect(try setTotals(workbook, "s1", TotalsChanges(using: .automatic)) == workbook)
        #expect(try setHiddenValues(workbook, "s1", "p1", []) == workbook)
        #expect(try setTableCalc(workbook, "s1", "p2", nil) == workbook)
        #expect(try setDualAxis(workbook, "s1", "p2", false) == workbook)
    }

    @Test func `swapping empty shelves changes nothing`() throws {
        let workbook = try testWorkbook()
        #expect(try swapRowsColumns(workbook, "s1") == workbook)
    }

    @Test func `a role change drops what belongs to the other role`() throws {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "region", .shelf(.rows))
        workbook = try setSort(workbook, "s1", "p1", .alphabetic(direction: .desc))
        workbook = try setPillRole(workbook, "s1", "p1", .measure)
        let pill = workbook.sheets[0].rows[0]
        #expect(pill.role == .measure)
        #expect(pill.sort == nil)
        #expect(pill.aggregation == .count)
    }

    @Test func `table calcs only go on measures`() throws {
        let workbook = try addFieldToShelf(try testWorkbook(), "s1", "region", .shelf(.rows))
        let calc = TableCalc(quick: .percentOfTotal, compute: .layout(.tableAcross))
        #expect(throws: SpecError("Table calculations only apply to measures")) {
            try setTableCalc(workbook, "s1", "p1", calc)
        }
        let measure = try addFieldToShelf(workbook, "s1", "sales", .shelf(.columns))
        let set = try setTableCalc(measure, "s1", "p2", calc)
        #expect(set.sheets[0].columns[0].tableCalc == calc)
        #expect(try setTableCalc(set, "s1", "p2", nil).sheets[0].columns[0].tableCalc == nil)
    }

    @Test func `dual axis needs two continuous pills next to each other`() throws {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "sales", .shelf(.rows))
        #expect(throws: SpecError("Dual axis needs two continuous pills next to each other")) {
            try setDualAxis(workbook, "s1", "p1", true)
        }
        workbook = try addFieldToShelf(workbook, "s1", "profit", .shelf(.rows))
        let on = try setDualAxis(workbook, "s1", "p2", true, synchronized: true)
        #expect(on.sheets[0].rows[1].dualAxis == DualAxis(synchronized: true))
        // Moving the pill away breaks the dual axis
        let moved = try moveField(on, "s1", "p2", .shelf(.columns))
        #expect(moved.sheets[0].columns[0].dualAxis == nil)
        #expect(throws: SpecError("Dual axis needs a pill on Rows or Columns")) {
            try setDualAxis(
                try addFieldToShelf(workbook, "s1", "profit", .marks(encoding: .single(.size))),
                "s1", "p3", true)
        }
    }

    @Test func `hidden values are set and an empty list clears them`() throws {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "region", .shelf(.rows))
        workbook = try setHiddenValues(workbook, "s1", "p1", ["East", nil])
        #expect(workbook.sheets[0].rows[0].hiddenValues == ["East", nil])
        workbook = try setHiddenValues(workbook, "s1", "p1", [])
        #expect(workbook.sheets[0].rows[0].hiddenValues == nil)
    }

    @Test func `a pill that is discrete only cannot turn continuous`() throws {
        let workbook = try addFieldToShelf(try testWorkbook(), "s1", "region", .shelf(.rows))
        #expect(throws: SpecError("A string field can only be discrete")) {
            try toggleDiscreteContinuous(workbook, "s1", "p1")
        }
    }

    @Test func `drilling down a date adds the next level, once`() throws {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "order_date", .shelf(.columns))
        workbook = try drillDown(workbook, "s1", "p1")
        #expect(workbook.sheets[0].columns.map(\.date) == [.part(.year), .part(.quarter)])
        #expect(try drillDown(workbook, "s1", "p1") == workbook)
        workbook = try drillDown(workbook, "s1", "p2")
        workbook = try drillDown(workbook, "s1", "p3")
        #expect(
            workbook.sheets[0].columns.map(\.date) == [
                .part(.year), .part(.quarter), .part(.month), .part(.day),
            ])
        #expect(throws: SpecError("This date level has no level below it")) {
            try drillDown(workbook, "s1", "p4")
        }
        // Drilling up removes the deeper levels
        let up = try drillUp(workbook, "s1", "p2")
        #expect(up.sheets[0].columns.map(\.date) == [.part(.year), .part(.quarter)])
        #expect(try drillUp(up, "s1", "p2") == up)
    }

    @Test func `drilling a hierarchy follows its levels`() throws {
        var source = testDataSource()
        source.hierarchies = [Hierarchy(id: "h1", name: "Where", levels: ["region", "sales"])]
        var workbook = try addSheet(
            addDataSource(createWorkbook(), source), NewSheet(dataSourceId: "orders", id: "s1"))
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try drillDown(workbook, "s1", "p1")
        #expect(workbook.sheets[0].rows.map(\.field) == ["region", "sales"])
        #expect(throws: SpecError("Field \"sales\" has no level below it")) {
            try drillDown(workbook, "s1", "p2")
        }
        #expect(throws: SpecError("Pill \"p9\" is not part of a hierarchy")) {
            var plain = try addFieldToShelf(try testWorkbook(), "s1", "profit", .shelf(.rows))
            plain.sheets[0].rows[0].id = "p9"
            return try drillUp(plain, "s1", "p9")
        }
    }

    @Test func `a measure layer copies the first card with fresh pill ids and can be removed`()
        throws
    {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "sales", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "region", .marks(encoding: .single(.color)))
        workbook = try addMeasureLayer(workbook, "s1", "p1")
        let layer = workbook.sheets[0].layers[1]
        #expect(layer.pillId == "p1")
        #expect(layer.encodings.color?.id == "p3")
        #expect(try addMeasureLayer(workbook, "s1", "p1") == workbook)
        #expect(throws: SpecError("The first Marks card cannot be removed")) {
            try removeMeasureLayer(workbook, "s1", "l1")
        }
        let removed = try removeMeasureLayer(workbook, "s1", layer.id)
        #expect(removed.sheets[0].layers.count == 1)
    }

    @Test func `removing a filter removes its filter cards, removing a sheet its tiles`() throws {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "region", .shelf(.rows))
        workbook = try addFilter(
            workbook, "s1",
            Filter(
                id: "x", field: "region", stage: .dimension,
                condition: .list(ListCondition(values: ["East"], exclude: false))))
        workbook = try addDashboard(workbook)
        let card = LayoutItem(
            id: "n2",
            item: .filterCard(
                FilterCardItem(
                    sheetId: "s1", filterId: "f1", display: .multiList, values: .all,
                    showApply: false)))
        let tile = LayoutItem(
            id: "n3", item: .sheet(SheetItem(sheetId: "s1", fit: .standard, showTitle: true)))
        if case .container(var root) = workbook.dashboards[0].root {
            root.children = [.item(card), .item(tile)]
            workbook.dashboards[0].root = .container(root)
        }

        let withoutFilter = try removeFilter(workbook, "s1", "f1")
        guard case .container(let afterFilter) = withoutFilter.dashboards[0].root else {
            Issue.record("no container")
            return
        }
        #expect(afterFilter.children.map(\.id) == ["n3"])

        let withoutSheet = try removeSheet(workbook, "s1")
        guard case .container(let afterSheet) = withoutSheet.dashboards[0].root else {
            Issue.record("no container")
            return
        }
        #expect(afterSheet.children.isEmpty)
        #expect(withoutSheet.order == ["dashboard1"])
    }

    @Test func `an analytics item gets an id and can be removed`() throws {
        var workbook = try addFieldToShelf(try testWorkbook(), "s1", "sales", .shelf(.rows))
        let item = AnalyticsItem.trendLine(
            TrendLine(
                id: "ignored", model: .linear, perColor: false, confidenceBands: false,
                forceZeroIntercept: false))
        workbook = try addAnalyticsItem(workbook, "s1", item)
        #expect(workbook.sheets[0].analytics.map(\.id) == ["a1"])
        #expect(throws: SpecError("Id \"a1\" is already used on \"s1\"")) {
            try addAnalyticsItem(workbook, "s1", item, id: "a1")
        }
        workbook = try removeAnalyticsItem(workbook, "s1", "a1")
        #expect(workbook.sheets[0].analytics.isEmpty)
        #expect(throws: SpecError("Unknown analytics item \"a1\" on sheet \"s1\"")) {
            try removeAnalyticsItem(workbook, "s1", "a1")
        }
    }

    @Test func `field names stay unique and ids stay clear of the generated ones`() throws {
        var workbook = try testWorkbook()
        let group = Field.group(
            GroupField(
                base: FieldBase(
                    id: "x", name: "Region", dataType: .string, role: .dimension, kind: .discrete,
                    defaultAggregation: .count), of: "region", groups: [], includeOther: false))
        var renamed = group
        renamed.base.name = "Area 2"
        #expect(throws: SpecError("A field called \"Region\" already exists")) {
            try addField(workbook, "orders", group)
        }
        #expect(throws: SpecError("A field name cannot be empty")) {
            try renameField(workbook, "orders", "region", "  ")
        }
        #expect(throws: SpecError("Field ids starting with \"$\" are reserved")) {
            try addField(workbook, "orders", renamed, id: "$x")
        }
        workbook = try renameField(workbook, "orders", "region", "Area")
        #expect(try renameField(workbook, "orders", "region", "Area") == workbook)
        #expect(throws: SpecError("Field \"region\" is not a calculation")) {
            try updateCalculatedField(workbook, "orders", "region", CalculatedFieldChanges())
        }
    }
}

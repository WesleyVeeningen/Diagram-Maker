import DMCore
import Foundation
import Testing

@testable import DMSpec

@Suite struct ShelfHelperTests {
    @Test func `creating a workbook gives the empty one`() {
        let workbook = createWorkbook()
        #expect(workbook.dataSources.isEmpty && workbook.sheets.isEmpty && workbook.order.isEmpty)
        #expect(workbook.stories == nil)
    }

    @Test func `a new sheet gets the next id, a default name and a place in the tab order`() throws
    {
        var workbook = try addDataSource(createWorkbook(), testDataSource())
        workbook = try addSheet(workbook, NewSheet(dataSourceId: "orders"))
        workbook = try addSheet(workbook, NewSheet(dataSourceId: "orders"))
        #expect(workbook.sheets.map(\.id) == ["sheet1", "sheet2"])
        #expect(workbook.sheets.map(\.name) == ["Sheet 1", "Sheet 2"])
        #expect(workbook.order == ["sheet1", "sheet2"])
        #expect(workbook.sheets[0].layers.count == 1)
        #expect(workbook.sheets[0].layers[0].markType == .auto)
    }

    @Test func `an id is unique across sheets, dashboards and stories`() throws {
        var workbook = try testWorkbook()
        workbook.stories = [
            Story(
                id: "tour", name: "Tour", showTitle: true, size: .automatic, navigator: .dots,
                points: [])
        ]
        #expect(throws: SpecError("Id \"tour\" is already used")) {
            try addSheet(workbook, NewSheet(dataSourceId: "orders", id: "tour"))
        }
        // The next generated id skips what exists
        let next = try addSheet(workbook, NewSheet(dataSourceId: "orders"))
        #expect(next.sheets.last?.id == "sheet1")
    }

    @Test func `adding the same data source twice is refused`() throws {
        let workbook = try addDataSource(createWorkbook(), testDataSource())
        #expect(throws: SpecError("Data source \"orders\" already exists")) {
            try addDataSource(workbook, testDataSource())
        }
    }

    @Test func `an unknown data source is refused`() {
        #expect(throws: SpecError("Unknown data source \"nope\"")) {
            try addSheet(createWorkbook(), NewSheet(dataSourceId: "nope"))
        }
    }

    @Test func `a dropped measure gets its aggregation written down`() throws {
        let workbook = try addFieldToShelf(try testWorkbook(), "s1", "sales", .shelf(.columns))
        #expect(workbook.sheets[0].columns == [Pill(id: "p1", field: "sales", aggregation: .sum)])
    }

    @Test func `a dropped date is the discrete year part`() throws {
        let workbook = try addFieldToShelf(try testWorkbook(), "s1", "order_date", .shelf(.rows))
        #expect(
            workbook.sheets[0].rows == [Pill(id: "p1", field: "order_date", date: .part(.year))])
    }

    @Test func `a dimension dropped on Measure Values becomes a measure`() throws {
        let workbook = try addFieldToShelf(
            try testWorkbook(), "s1", "region", .shelf(.measureValues))
        let pill = workbook.sheets[0].measureValues[0]
        #expect(pill.role == .measure)
        #expect(pill.aggregation == .count)
    }

    @Test func `Measure Values cannot go on its own card`() throws {
        #expect(throws: SpecError("Measure Values cannot go on its own card")) {
            try addFieldToShelf(
                try testWorkbook(), "s1", GeneratedField.measureValues, .shelf(.measureValues))
        }
        var workbook = try addFieldToShelf(
            try testWorkbook(), "s1", GeneratedField.measureValues, .shelf(.columns))
        #expect(workbook.sheets[0].columns == [Pill(id: "p1", field: GeneratedField.measureValues)])
        #expect(throws: SpecError("Measure Values cannot go on its own card")) {
            try moveField(workbook, "s1", "p1", .shelf(.measureValues))
        }
        workbook = try addFieldToShelf(workbook, "s1", GeneratedField.measureNames, .shelf(.rows))
        #expect(workbook.sheets[0].rows.count == 1)
    }

    @Test func `an index puts the pill there and is clamped to the list`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.rows, index: 0))
        workbook = try addFieldToShelf(workbook, "s1", "profit", .shelf(.rows, index: 99))
        workbook = try addFieldToShelf(workbook, "s1", "profit", .shelf(.rows, index: -5))
        #expect(workbook.sheets[0].rows.map(\.id) == ["p4", "p2", "p1", "p3"])
    }

    @Test func `a single encoding replaces the pill that was there and a list adds to it`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .marks(encoding: .single(.color)))
        workbook = try addFieldToShelf(
            workbook, "s1", "order_date", .marks(encoding: .single(.color)))
        #expect(workbook.sheets[0].layers[0].encodings.color?.field == "order_date")
        workbook = try addFieldToShelf(workbook, "s1", "region", .marks(encoding: .list(.label)))
        workbook = try addFieldToShelf(
            workbook, "s1", "sales", .marks(encoding: .list(.label), index: 0))
        #expect(workbook.sheets[0].layers[0].encodings.label.map(\.field) == ["sales", "region"])
    }

    @Test func `a pill id that is taken is refused, and so is an unknown layer`() throws {
        let workbook = try addFieldToShelf(try testWorkbook(), "s1", "region", .shelf(.rows))
        #expect(throws: SpecError("Id \"p1\" is already used on \"s1\"")) {
            try addFieldToShelf(workbook, "s1", "sales", .shelf(.rows), NewPill(id: "p1"))
        }
        #expect(throws: SpecError("Id \"l1\" is already used on \"s1\"")) {
            try addFieldToShelf(workbook, "s1", "sales", .shelf(.rows), NewPill(id: "l1"))
        }
        #expect(throws: SpecError("Unknown marks layer \"l9\" on sheet \"s1\"")) {
            try addFieldToShelf(
                workbook, "s1", "sales", .marks(encoding: .single(.size), layerId: "l9"))
        }
    }

    @Test func `moving a pill keeps its id and settings and takes it off the old shelf`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.rows))
        workbook = try setAggregation(workbook, "s1", "p2", .avg)
        workbook = try moveField(workbook, "s1", "p2", .shelf(.columns))
        #expect(workbook.sheets[0].rows.map(\.id) == ["p1"])
        #expect(workbook.sheets[0].columns == [Pill(id: "p2", field: "sales", aggregation: .avg)])
        // movePill is the same function
        let again = try movePill(workbook, "s1", "p1", .shelf(.columns, index: 0))
        #expect(again.sheets[0].columns.map(\.id) == ["p1", "p2"])
    }

    @Test func `moving a pill where it already is changes nothing`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "profit", .shelf(.rows))
        #expect(try moveField(workbook, "s1", "p1", .shelf(.rows, index: 0)) == workbook)
        // Without an index it is a move to the end
        let toEnd = try moveField(workbook, "s1", "p1", .shelf(.rows))
        #expect(toEnd.sheets[0].rows.map(\.id) == ["p2", "p1"])
        workbook = try addFieldToShelf(workbook, "s1", "sales", .marks(encoding: .single(.size)))
        #expect(try moveField(workbook, "s1", "p3", .marks(encoding: .single(.size))) == workbook)
    }

    @Test func `removing a pill takes it from wherever it is and removePill is the same`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "sales", .marks(encoding: .single(.color)))
        workbook = try addFieldToShelf(workbook, "s1", "profit", .marks(encoding: .list(.tooltip)))
        let withoutColor = try removeField(workbook, "s1", "p2")
        #expect(withoutColor.sheets[0].layers[0].encodings.color == nil)
        let withoutTooltip = try removePill(workbook, "s1", "p3")
        #expect(withoutTooltip.sheets[0].layers[0].encodings.tooltip.isEmpty)
        #expect(throws: SpecError("Unknown pill \"p9\" on sheet \"s1\"")) {
            try removeField(workbook, "s1", "p9")
        }
    }

    @Test func `a dual axis goes when its neighbour does`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "profit", .shelf(.rows))
        workbook.sheets[0].rows[1].dualAxis = DualAxis(synchronized: true)
        workbook.sheets[0].layers.append(
            MarksLayer(id: "l2", pillId: "p2", markType: .line, encodings: Encodings()))
        // Removing the first pill leaves the second without a continuous pill before it
        let removed = try removeField(workbook, "s1", "p1")
        #expect(removed.sheets[0].rows == [Pill(id: "p2", field: "profit", aggregation: .sum)])
        #expect(removed.sheets[0].layers.map(\.id) == ["l1", "l2"])
        // Removing the pill that owns the second Marks card removes the card
        let withoutOwner = try removeField(workbook, "s1", "p2")
        #expect(withoutOwner.sheets[0].layers.map(\.id) == ["l1"])
    }

    @Test func `setAggregation changes a measure and turns a dimension into one`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.columns))
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        let same = try setAggregation(workbook, "s1", "p1", .sum)
        #expect(same == workbook)

        let average = try setAggregation(workbook, "s1", "p1", .avg)
        #expect(average.sheets[0].columns[0].aggregation == .avg)

        let counted = try setAggregation(workbook, "s1", "p2", .countd)
        let pill = counted.sheets[0].rows[0]
        #expect(pill.aggregation == .countd)
        #expect(pill.role == .measure)
        #expect(pill.sort == nil)
    }

    @Test func `a dimension turned into a measure drops what only a dimension has`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "order_date", .shelf(.rows))
        workbook.sheets[0].rows[0].sort = .alphabetic(direction: .desc)
        workbook.sheets[0].rows[0].subtotals = true
        workbook.sheets[0].rows[0].hiddenValues = ["2020"]
        workbook = try setAggregation(workbook, "s1", "p1", .max)
        let pill = workbook.sheets[0].rows[0]
        #expect(pill == Pill(id: "p1", field: "order_date", role: .measure, aggregation: .max))
    }

    @Test func `Measure Names has no settings to change`() throws {
        var workbook = try addFieldToShelf(
            try testWorkbook(), "s1", GeneratedField.measureNames, .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.columns))
        #expect(throws: SpecError("Measure Names and Measure Values have no settings to change")) {
            try setAggregation(workbook, "s1", "p1", .sum)
        }
        #expect(throws: SpecError("Unknown sheet \"nope\"")) {
            try setAggregation(workbook, "nope", "p1", .sum)
        }
        #expect(throws: SpecError("Unknown pill \"p9\" on sheet \"s1\"")) {
            try setAggregation(workbook, "s1", "p9", .sum)
        }
    }

    @Test func `renaming a sheet`() throws {
        let workbook = try testWorkbook()
        #expect(
            try renameSheet(workbook, "s1", "Sales by region").sheets[0].name == "Sales by region")
        #expect(throws: SpecError("A sheet name cannot be empty")) {
            try renameSheet(workbook, "s1", "  \u{A0}\n")
        }
        #expect(throws: SpecError("A sheet name cannot be empty")) {
            try renameSheet(workbook, "s1", "")
        }
        #expect(throws: SpecError("Unknown sheet \"nope\"")) {
            try renameSheet(workbook, "nope", "x")
        }
    }

    @Test func `parameters get the next id and a value`() throws {
        func parameter(_ id: Id? = nil) -> NewParameter {
            NewParameter(id: id, name: "Top N", dataType: .integer, value: 5, allowed: .all)
        }
        var workbook = try addParameter(createWorkbook(), parameter())
        workbook = try addParameter(workbook, parameter())
        #expect(workbook.parameters.map(\.id) == ["param1", "param2"])
        #expect(throws: SpecError("Parameter \"param1\" already exists")) {
            try addParameter(workbook, parameter("param1"))
        }
        workbook = try setParameterValue(workbook, "param2", 9)
        #expect(workbook.parameters[1].value == 9)
        workbook = try setParameterValue(workbook, "param2", nil)
        #expect(workbook.parameters[1].value == .null)
        #expect(throws: SpecError("Unknown parameter \"nope\"")) {
            try setParameterValue(workbook, "nope", 1)
        }
    }

    @Test func `a helper that fails leaves the workbook as it was, because it returns a new value`()
        throws
    {
        let workbook = try testWorkbook()
        let before = workbook
        _ = try? addFieldToShelf(workbook, "s1", "nope", .shelf(.rows))
        #expect(workbook == before)
    }
}

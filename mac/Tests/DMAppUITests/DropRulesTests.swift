import DMCore
import DMSpec
import Testing

@testable import DMAppUI

/// `canDrop` against every verdict in fixtures/golden/model/drop-rules.json, which the web's
/// rules.ts wrote: four workbooks, every field, pill and filter on every target.
@Suite struct DropRulesTests {
    static func workbook(_ name: String) throws -> Workbook {
        guard name == "empty" else { return try Fixtures.workbook(name) }
        // The orders data source with one blank sheet, as the golden script builds it
        var workbook = try Fixtures.workbook("example-ex1")
        workbook.sheets = [emptySheet(id: "sheet1", name: "Sheet 1", dataSourceId: "orders")]
        workbook.order = ["sheet1"]
        return workbook
    }

    static func item(_ json: JSONValue) throws -> DragItem {
        switch json["kind"]?.stringValue {
        case "field": .field(Id(try #require(json["fieldId"]?.stringValue)))
        case "pill": .pill(Id(try #require(json["pillId"]?.stringValue)))
        default: .filter(Id(try #require(json["filterId"]?.stringValue)))
        }
    }

    static func target(_ json: JSONValue) throws -> DropTarget {
        switch json["kind"]?.stringValue {
        case "shelf": .shelf(try #require(Shelf(rawValue: json["shelf"]?.stringValue ?? "")))
        case "filters": .filters
        case "remove": .remove
        default:
            try #require(
                EncodingName.all.first { $0.name == json["encoding"]?.stringValue }
                    .map { DropTarget.encoding($0) })
        }
    }

    @Test(arguments: ["example-ex1", "example-ex7", "everything-sheet", "empty"])
    func `canDrop matches the web`(name: String) throws {
        let golden = try Fixtures.json("fixtures/golden/model/drop-rules.json")
        let cases = golden["cases"]?.arrayValue ?? []
        let entry = try #require(cases.first { $0["workbook"]?.stringValue == name })
        let workbook = try Self.workbook(name)
        let sheet = try #require(findSheet(workbook, Id(entry["sheet"]?.stringValue ?? "")))

        let verdicts = entry["verdicts"]?.arrayValue ?? []
        #expect(!verdicts.isEmpty)
        var mismatches: [String] = []
        for verdict in verdicts {
            let item = try Self.item(try #require(verdict["item"]))
            let target = try Self.target(try #require(verdict["target"]))
            let expected = verdict["verdict"]?.stringValue
            let actual = canDrop(item, target, sheet, workbook).rawValue
            if actual != expected {
                mismatches.append("\(item) → \(target): \(actual), web says \(expected ?? "?")")
            }
        }
        #expect(
            mismatches.isEmpty,
            "\(mismatches.count) mismatches:\n\(mismatches.prefix(10).joined(separator: "\n"))")
    }

    // The rules.test.ts cases that matter most, spelled out

    @Test func `Pages takes only discrete pills`() throws {
        let workbook = try Self.workbook("empty")
        let sheet = workbook.sheets[0]
        #expect(canDrop(.field("region"), .shelf(.pages), sheet, workbook) == .yes)
        #expect(canDrop(.field("sales"), .shelf(.pages), sheet, workbook) == .no)
        #expect(canDrop(.field("sales"), .shelf(.rows), sheet, workbook) == .yes)
    }

    @Test func `fields can't be removed and filter cards only come off`() throws {
        let workbook = try Self.workbook("everything-sheet")
        let sheet = workbook.sheets[0]
        let filter = try #require(sheet.filters.first)
        #expect(canDrop(.field("region"), .remove, sheet, workbook) == .no)
        #expect(canDrop(.filter(filter.id), .remove, sheet, workbook) == .yes)
        #expect(canDrop(.filter(filter.id), .shelf(.rows), sheet, workbook) == .no)
    }

    @Test func `a single encoding that is taken is replaced`() throws {
        let workbook = SampleWorkbook.workbook
        let sheet = workbook.sheets[0]
        // Segment is on Color
        #expect(
            canDrop(.field("category"), .encoding(.single(.color)), sheet, workbook) == .replace)
        #expect(canDrop(.pill("p3"), .encoding(.single(.color)), sheet, workbook) == .yes)
        #expect(canDrop(.field("category"), .encoding(.list(.detail)), sheet, workbook) == .yes)
        // Bars have no Path; a date against a measure turns Automatic into a line, which does
        #expect(canDrop(.field("category"), .encoding(.single(.path)), sheet, workbook) == .no)
        let trend = workbook.sheets[2]
        #expect(autoMarkType(trend, workbook.dataSources[0], layerId: nil) == .line)
        #expect(canDrop(.field("category"), .encoding(.single(.path)), trend, workbook) == .yes)
    }

    @Test func `a move along the same shelf counts the slot without the pill`() throws {
        var workbook = SampleWorkbook.workbook
        workbook = try addFieldToShelf(
            workbook, "sheet1", "category", .shelf(.rows, index: nil), NewPill(id: "p9"))
        // Rows: Sub-Category (p2), Category (p9). Drag p2 to slot 2 (after Category).
        let sheet = workbook.sheets[0]
        let drop = try #require(dropCommand(.pill("p2"), .shelf(.rows), slot: 2, sheet, workbook))
        let after = try drop.apply(workbook)
        #expect(after.sheets[0].rows.map(\.id) == ["p9", "p2"])
        #expect(drop.label == "Move Sub-Category to Rows")
        #expect(drop.settle == .pill("p2"))
    }

    @Test func `dropping a pill back on its own encoding is not a change`() throws {
        let workbook = SampleWorkbook.workbook
        let drop = try #require(
            dropCommand(
                .pill("p3"), .encoding(.single(.color)), slot: nil, workbook.sheets[0], workbook))
        #expect(try drop.apply(workbook) == workbook)
    }

    @Test func `a field on Filters adds a keep-everything filter`() throws {
        let workbook = SampleWorkbook.workbook
        let drop = try #require(
            dropCommand(.field("sales"), .filters, slot: nil, workbook.sheets[0], workbook))
        let after = try drop.apply(workbook)
        let filter = try #require(after.sheets[0].filters.last)
        #expect(filter.field == "sales")
        #expect(filter.stage == .measure)
        #expect(filter.aggregation == .sum)
        #expect(drop.label == "Filter on SUM(Sales)")
    }

    @Test func `refused drops have no command`() throws {
        let workbook = SampleWorkbook.workbook
        #expect(
            dropCommand(.field("sales"), .shelf(.pages), slot: nil, workbook.sheets[0], workbook)
                == nil)
        #expect(
            dropCommand(.field("sales"), .remove, slot: nil, workbook.sheets[0], workbook) == nil)
    }

    @Test func `homes of pills`() throws {
        let sheet = SampleWorkbook.workbook.sheets[0]
        #expect(homeOf(.pill("p2"), sheet)?.target == .shelf(.rows))
        #expect(homeOf(.pill("p2"), sheet)?.slot == 0)
        #expect(homeOf(.pill("p3"), sheet)?.target == .encoding(.single(.color), layerId: "l1"))
        #expect(homeOf(.field("region"), sheet) == nil)
    }
}

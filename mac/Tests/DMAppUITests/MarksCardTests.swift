import AppKit
import DMCore
import DMSession
import DMShowMe
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// A workbook on the sample data source with one sheet built for the test
@MainActor
func marksWorkbook(_ build: (inout Sheet) -> Void) -> Workbook {
    var workbook = SampleWorkbook.workbook
    var sheet = emptySheet(id: "sheet1", name: "Sheet 1", dataSourceId: "orders")
    build(&sheet)
    workbook.sheets = [sheet]
    workbook.order = ["sheet1"]
    return workbook
}

/// Region on Rows, SUM(Sales) and SUM(Profit) on Columns: two measures on one shelf
@MainActor
func twoMeasuresWorkbook(profitHasOwnCard: Bool = false) -> Workbook {
    marksWorkbook { sheet in
        sheet.rows = [Pill(id: "p1", field: "region")]
        sheet.columns = [
            Pill(id: "p2", field: "sales", aggregation: .sum),
            Pill(id: "p3", field: "profit", aggregation: .sum),
        ]
        if profitHasOwnCard {
            var own = sheet.layers[0]
            own.id = "l2"
            own.pillId = "p3"
            own.markType = .circle
            sheet.layers.append(own)
        }
    }
}

/// The Marks card's model (port of src/ui/marks/cards.test.ts and commands.test.ts)
@MainActor @Suite struct MarksCardTests {
    let dataSource = SampleWorkbook.workbook.dataSources[0]

    @Test func `one measure per shelf has a single card`() throws {
        let workbook = marksWorkbook { sheet in
            sheet.columns = [Pill(id: "p1", field: "sales", aggregation: .sum)]
            sheet.rows = [Pill(id: "p2", field: "profit", aggregation: .sum)]
        }
        let cards = cardTabs(workbook.sheets[0], dataSource)
        #expect(cards.map(\.title) == ["All"])
    }

    @Test func `two measures on a shelf get a tab each, and a dual axis keeps its own card`() {
        let sheet = twoMeasuresWorkbook(profitHasOwnCard: true).sheets[0]
        let cards = cardTabs(sheet, dataSource)
        #expect(cards.map(\.title) == ["All", "SUM(Sales)", "SUM(Profit)"])
        #expect(cards[1].layer == nil)
        #expect(cards[2].layer?.id == "l2")
        // Drops follow the open card; a tab without its own card uses All
        #expect(activeLayerId(sheet, .measure("p3")) == "l2")
        #expect(activeLayerId(sheet, .measure("p2")) == "l1")
        #expect(activeLayerId(sheet, .measure("gone")) == "l1")
        #expect(currentCard(cards, .measure("gone")).tab == .all)
    }

    @Test func `Automatic names what it draws, from Show Me's rule`() {
        let sheet = twoMeasuresWorkbook(profitHasOwnCard: true).sheets[0]
        #expect(resolvedMarkType(sheet, dataSource, sheet.layers[0]) == .bar)
        #expect(resolvedMarkType(sheet, dataSource, sheet.layers[1]) == .circle)
    }

    @Test(arguments: [
        (MarkType.bar, ["Color", "Size", "Label", "Detail", "Tooltip"]),
        (.line, ["Color", "Size", "Label", "Detail", "Tooltip", "Path"]),
        (.shape, ["Color", "Size", "Shape", "Label", "Detail", "Tooltip"]),
        (.pie, ["Color", "Size", "Angle", "Label", "Detail", "Tooltip"]),
        (.polygon, ["Color", "Size", "Label", "Detail", "Tooltip", "Path"]),
    ])
    func `the wells follow the mark`(markType: MarkType, wells: [String]) {
        let workbook = marksWorkbook { $0.layers[0].markType = markType }
        let sheet = workbook.sheets[0]
        #expect(visibleEncodings(sheet, dataSource, sheet.layers[0]).map(\.label) == wells)
    }

    @Test func `a text mark calls its Label well Text`() {
        #expect(EncodingName.list(.label).tileLabel(on: .text) == "Text")
        #expect(EncodingName.list(.label).tileLabel(on: .bar) == "Label")
    }

    @Test func `the pills come in well order`() {
        var layer = marksWorkbook { _ in }.sheets[0].layers[0]
        layer.encodings.tooltip = [Pill(id: "p1", field: "profit", aggregation: .sum)]
        layer.encodings.detail = [Pill(id: "p2", field: "city")]
        layer.encodings.color = Pill(id: "p3", field: "category")
        layer.encodings.size = Pill(id: "p4", field: "sales", aggregation: .sum)
        #expect(encodedPills(layer).map(\.pill.id) == ["p3", "p4", "p2", "p1"])
    }

    // MARK: Drops on the wells

    @Test func `every well accepts exactly what canDrop allows`() throws {
        let workbook = twoMeasuresWorkbook(profitHasOwnCard: true)
        for encoding in EncodingName.all {
            for field in dataSource.fields {
                let session = FakeSession(workbook: workbook)
                let target = DropTarget.encoding(encoding, layerId: "l2")
                let verdict = session.verdict(.field(field.id), on: target)
                let outcome = session.drop(.field(field.id), on: target, slot: nil)
                #expect(
                    outcome.isAccepted == (verdict != .no), "\(field.id) on \(encoding.label)")
            }
        }
    }

    @Test func `a drop on a measure's own card lands on that card`() throws {
        let session = FakeSession(workbook: twoMeasuresWorkbook(profitHasOwnCard: true))
        let target = DropTarget.encoding(
            .single(.color),
            layerId: activeLayerId(
                try #require(session.activeSheet), .measure("p3")))
        #expect(session.drop(.field("category"), on: target, slot: nil).isAccepted)
        let sheet = try #require(session.activeSheet)
        #expect(sheet.layers[1].encodings.color?.field == "category")
        #expect(sheet.layers[0].encodings.color == nil)
    }

    // MARK: Commands, one undo step each

    @Test func `mark type, own card and back are one undo step each`() throws {
        let undo = UndoManager()
        undo.groupsByEvent = false
        let session = FakeSession(workbook: twoMeasuresWorkbook(), undoManager: undo)
        func step(_ command: Command) -> DispatchResult {
            undo.beginUndoGrouping()
            defer { undo.endUndoGrouping() }
            return session.dispatch(command)
        }

        #expect(
            step(setMarkTypeCommand(sheetId: "sheet1", layerId: "l1", markType: .circle))
                == .changed)
        #expect(session.lastChange == "Change mark type to Circle")
        // The same pick again changes nothing and registers nothing
        #expect(
            session.dispatch(
                setMarkTypeCommand(sheetId: "sheet1", layerId: "l1", markType: .circle))
                == .unchanged)

        #expect(
            step(separateCardCommand(sheetId: "sheet1", pillId: "p3", title: "SUM(Profit)"))
                == .changed)
        let own = try #require(session.activeSheet?.layers.first { $0.pillId == "p3" })
        #expect(
            step(shareCardCommand(sheetId: "sheet1", layerId: own.id, title: "SUM(Profit)"))
                == .changed)
        #expect(session.activeSheet?.layers.count == 1)

        undo.undo()
        #expect(session.activeSheet?.layers.count == 2)
        undo.undo()
        #expect(session.activeSheet?.layers.count == 1)
        undo.undo()
        #expect(session.activeSheet?.layers[0].markType == .auto)
        #expect(!undo.canUndo)
    }

    @Test func `Show Me applies as one undo step and gives the suggestion's sheet`() throws {
        let undo = UndoManager()
        let workbook = marksWorkbook { sheet in
            sheet.rows = [Pill(id: "p1", field: "region")]
            sheet.columns = [Pill(id: "p2", field: "sales", aggregation: .sum)]
        }
        let session = FakeSession(workbook: workbook, undoManager: undo)
        let sheet = workbook.sheets[0]
        let pie = try #require(suggest([], sheet, dataSource.fields).first { $0.chart == .pie })
        #expect(pie.enabled)
        undo.beginUndoGrouping()
        #expect(session.dispatch(showMeCommand(sheetId: "sheet1", suggestion: pie)) == .changed)
        undo.endUndoGrouping()
        #expect(session.activeSheet == (try pie.apply(sheet)))
        #expect(session.lastChange == "Show Me Pie chart")
        undo.undo()
        #expect(session.workbook == workbook)
    }

    // MARK: The pill menu

    func items(_ pill: Pill) -> [String: PillMenuItem] {
        let groups = pillMenuGroups("sheet1", pill, dataSource)
        return Dictionary(uniqueKeysWithValues: groups.flatMap(\.items).map { ($0.id, $0) })
    }

    @Test func `a date pill offers its part and its value`() throws {
        let groups = pillMenuGroups(
            "sheet1", Pill(id: "p1", field: "order_date", date: .part(.year)), dataSource)
        #expect(
            groups.compactMap(\.label) == ["Date Part", "Date Value", "Aggregate as Measure"])
        let menu = items(Pill(id: "p1", field: "order_date", date: .part(.year)))
        #expect(menu["date-part-year"]?.checked == true)
        #expect(menu["date-trunc-year"]?.checked == false)
        #expect(menu["discrete"]?.checked == true)
        #expect(
            menu["date-trunc-month"]?.command.label == "Change YEAR(Order Date) to continuous Month"
        )
    }

    @Test func `a text field can't be continuous; a measure lists its aggregations`() throws {
        let text = items(Pill(id: "p1", field: "region"))
        #expect(text["continuous"]?.disabled == true)
        #expect(text["agg-attr"] != nil)

        let sales = items(Pill(id: "p2", field: "sales", aggregation: .sum))
        #expect(sales["measure"]?.checked == true)
        #expect(sales["agg-sum"]?.checked == true)
        #expect(sales["agg-median"]?.command.label == "Change SUM(Sales) to Median")
        #expect(sales["remove"]?.command.label == "Remove SUM(Sales)")
    }

    @Test func `the menu's commands change the pill`() throws {
        let workbook = marksWorkbook { sheet in
            sheet.columns = [Pill(id: "p1", field: "order_date", date: .part(.year))]
        }
        let session = FakeSession(workbook: workbook)
        let pill = Pill(id: "p1", field: "order_date", date: .part(.year))
        let menu = items(pill)
        #expect(session.dispatch(try #require(menu["date-trunc-month"]).command) == .changed)
        #expect(session.activeSheet?.columns[0].date == .trunc(.month))
        #expect(session.dispatch(try #require(menu["discrete"]).command) == .changed)
        #expect(session.activeSheet?.columns[0].date == .part(.month))
    }

    // MARK: Show Me panel

    @Test func `the panel keeps chart order and the footer names the best pick`() throws {
        let sheet = twoMeasuresWorkbook().sheets[0]
        let suggestions = suggest([], sheet, dataSource.fields)
        #expect(panelOrder(suggestions).map(\.chart) == ChartId.allCases)
        let best = try #require(suggestions.first { $0.isBest })
        #expect(describeChart(best).hasSuffix("Best pick for these fields."))
        let disabled = try #require(suggestions.first { !$0.enabled })
        #expect(describeChart(disabled) == "\(disabled.label): \(disabled.reason)")
    }

    @Test func `the glyph paths parse the web's SVG`() {
        let line = svgPath("M2 12 6 7l3 2.5L14 4").boundingRect
        #expect(line == CGRect(x: 2, y: 4, width: 12, height: 8))
        let triangle = svgPath("m4.5 2.5 2.5 4.25h-5z").boundingRect
        #expect(triangle == CGRect(x: 2, y: 2.5, width: 5, height: 4.25))
        for chart in ChartId.allCases {
            let box = chart.glyph.path(size: 16).boundingRect
            #expect(box.minX >= 1 && box.maxX <= 15, "\(chart)")
            #expect(box.minY >= 1 && box.maxY <= 15, "\(chart)")
        }
    }
}

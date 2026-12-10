import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMShowMe

/// The Automatic mark rule (vizql.md §3), one row per rule: port of src/showme/autoMark.test.ts
@Suite struct AutoMarkTests {
    // MARK: fields and pills, the same as the web fixtures

    private static func column(
        _ id: String, _ name: String, _ dataType: String, role: String, kind: String,
        aggregation: String, geo: String? = nil
    ) -> String {
        let geoRole = geo.map { ", \"geoRole\": \"\($0)\"" } ?? ""
        return """
            {"id": "\(id)", "name": "\(name)", "source": "column", "column": "\(id)", "dataType": "\(dataType)", "role": "\(role)", "kind": "\(kind)", "defaultAggregation": "\(aggregation)"\(geoRole)}
            """
    }

    /// The orders fields with State and City as places, and latitude and longitude
    static let fields: [Field] = {
        let texts = [
            column(
                "region", "Region", "string", role: "dimension", kind: "discrete",
                aggregation: "countd"),
            column(
                "category", "Category", "string", role: "dimension", kind: "discrete",
                aggregation: "countd"),
            column(
                "segment", "Segment", "string", role: "dimension", kind: "discrete",
                aggregation: "countd"),
            column(
                "state", "State", "string", role: "dimension", kind: "discrete",
                aggregation: "countd", geo: "state"),
            column(
                "city", "City", "string", role: "dimension", kind: "discrete",
                aggregation: "countd", geo: "city"),
            column(
                "order_date", "Order Date", "date", role: "dimension", kind: "discrete",
                aggregation: "max"),
            column(
                "sales", "Sales", "float", role: "measure", kind: "continuous", aggregation: "sum"),
            column(
                "profit", "Profit", "float", role: "measure", kind: "continuous", aggregation: "sum"
            ),
            column(
                "latitude", "Latitude", "float", role: "measure", kind: "continuous",
                aggregation: "avg", geo: "latitude"),
            column(
                "longitude", "Longitude", "float", role: "measure", kind: "continuous",
                aggregation: "avg", geo: "longitude"),
        ]
        return try! texts.map { try Field(json: JSONParser.parse($0)) }
    }()

    private static func pill(
        _ id: String, _ field: String, aggregation: String? = nil, date: String? = nil
    ) -> String {
        var members = ["\"id\": \"\(id)\"", "\"field\": \"\(field)\""]
        if let aggregation { members.append("\"aggregation\": \"\(aggregation)\"") }
        if let date { members.append("\"date\": \(date)") }
        return "{\(members.joined(separator: ", "))}"
    }

    static let region = pill("p1", "region")
    static let category = pill("p2", "category")
    static let sales = pill("p3", "sales", aggregation: "sum")
    static let profit = pill("p4", "profit", aggregation: "sum")
    static let yearPart = pill("p5", "order_date", date: "{\"mode\": \"part\", \"part\": \"year\"}")
    static let month = pill("p6", "order_date", date: "{\"mode\": \"trunc\", \"level\": \"month\"}")
    static let longitude = pill("p7", "longitude", aggregation: "avg")
    static let latitude = pill("p8", "latitude", aggregation: "avg")

    /// One Marks card with these encodings (JSON members, like `"color": {...}`)
    private static func card(_ encodings: String = "", id: String = "l1", pillId: String? = nil)
        -> String
    {
        let own = pillId.map { ", \"pillId\": \"\($0)\"" } ?? ""
        let members = encodings.isEmpty ? "" : "\(encodings), "
        return """
            {"id": "\(id)"\(own), "markType": "auto", "encodings": {\(members)"detail": [], "label": [], "tooltip": []}}
            """
    }

    /// The sheet and the card to ask about
    struct Case: CustomTestStringConvertible, Sendable {
        var rule: String
        var sheet: Sheet
        var layer: Id?
        var markType: ResolvedMarkType
        var testDescription: String { rule }

        init(
            _ rule: String, columns: [String] = [], rows: [String] = [],
            layers: [String] = [AutoMarkTests.card()], layer: Id? = nil,
            _ markType: ResolvedMarkType
        ) {
            self.rule = rule
            self.layer = layer
            self.markType = markType
            func list(_ items: [String]) -> String { "[\(items.joined(separator: ", "))]" }
            let text = """
                {"id": "sheet1", "name": "Sheet 1", "dataSourceId": "orders", "analytics": [],
                 "columns": \(list(columns)), "rows": \(list(rows)), "pages": [], "filters": [],
                 "measureValues": [], "layers": \(list(layers)),
                 "options": {"aggregateMeasures": true, "showEmptyColumns": false, "showEmptyRows": false, "stack": "auto"},
                 "totals": {"columnGrandTotals": false, "columnGrandTotalsAt": "bottom", "rowGrandTotals": false, "rowGrandTotalsAt": "right", "using": "automatic"}}
                """
            sheet = try! Sheet(json: JSONParser.parse(text))
        }
    }

    static let cases: [Case] = [
        Case(
            "1. longitude × latitude with a state on the card is a filled map",
            columns: [longitude], rows: [latitude],
            layers: [
                card("\"detail\": [{\"id\": \"p9\", \"field\": \"state\"}]").replacingEmptyDetail()
            ],
            .map),
        Case(
            "1. longitude × latitude with a city (a point) draws circles",
            columns: [longitude], rows: [latitude],
            layers: [
                card("\"detail\": [{\"id\": \"p9\", \"field\": \"city\"}]").replacingEmptyDetail()
            ],
            .circle),
        Case(
            "1. latitude × longitude, the other way round, is a map too",
            columns: [latitude], rows: [longitude],
            layers: [
                card("\"detail\": [{\"id\": \"p9\", \"field\": \"state\"}]").replacingEmptyDetail()
            ],
            .map),
        Case(
            "2. a continuous date against a measure is a line", columns: [month], rows: [sales],
            .line),
        Case(
            "2. a discrete date part against a measure is a line, either way round",
            columns: [sales], rows: [yearPart], .line),
        Case("3. measure × measure draws circles", columns: [sales], rows: [profit], .circle),
        Case("4. a dimension against a measure is a bar", columns: [sales], rows: [region], .bar),
        Case("4. a measure alone draws one bar", columns: [sales], .bar),
        Case(
            "4. the innermost pill decides: Region / Sales on Columns, Category on Rows",
            columns: [region, sales], rows: [category], .bar),
        Case(
            "5. headers only with a measure on Color is a square (heat map)",
            columns: [category], rows: [region], layers: [card("\"color\": \(sales)")], .square),
        Case(
            "5. headers only with a dimension on Color is not a heat map",
            columns: [category], rows: [region],
            layers: [card("\"color\": \(pill("p9", "segment"))")], .text),
        Case("6. headers only is text", columns: [category], rows: [region], .text),
        Case("6. an empty sheet is text", .text),
        Case(
            "a per-measure card is drawn against its own measure: the All card sees Sales × Region",
            columns: [month], rows: [sales, region],
            layers: [card(), card(id: "l2", pillId: "p3")], .bar),
        Case(
            "a per-measure card is drawn against its own measure: the Sales card sees month × Sales",
            columns: [month], rows: [sales, region],
            layers: [card(), card(id: "l2", pillId: "p3")], layer: "l2", .line),
    ]

    @Test(arguments: cases)
    func `picks the mark the rule says`(_ example: Case) {
        #expect(
            autoMarkType(example.sheet, fields: Self.fields, layerId: example.layer)
                == example.markType)
    }

    @Test func `a card the sheet does not have falls back to the first card`() throws {
        let example = Self.cases[3]
        #expect(autoMarkType(example.sheet, fields: Self.fields, layerId: "gone") == .line)
    }

    @Test func `auto is not a resolved mark type, every other mark type is`() {
        #expect(ResolvedMarkType(.auto) == nil)
        for markType in MarkType.allCases where markType != .auto {
            #expect(ResolvedMarkType(markType)?.rawValue == markType.rawValue)
        }
    }
}

extension String {
    /// `card(...)` puts the encodings first and then adds empty lists after them, which repeats
    /// the `detail` key when a test sets one. Keep the test's own.
    fileprivate func replacingEmptyDetail() -> String {
        replacingOccurrences(of: ", \"detail\": [], \"label\"", with: ", \"label\"")
    }
}

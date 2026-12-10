import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMShowMe

/// `suggest` against fixtures/golden/model/show-me.json, which the web's suggest.ts wrote: the
/// ranking, which charts are enabled and why not, and the sheet the first enabled chart makes
@Suite struct SuggestTests {
    struct Case: CustomTestStringConvertible, Sendable {
        let name: String
        let json: JSONValue
        var testDescription: String { name }
    }

    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // SuggestTests.swift, DMShowMeTests, Tests, mac
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url
    }()

    static let golden: JSONValue = {
        let url = root.appending(path: "fixtures/golden/model/show-me.json")
        // The golden is committed next to the web code; a missing file is a broken checkout
        return try! JSONParser.parse(String(decoding: try! Data(contentsOf: url), as: UTF8.self))
    }()

    static let fields: [Field] = {
        let dataSource = try! DataSource(json: golden["dataSource"]!, path: JSONPath())
        return dataSource.fields
    }()

    static let cases: [Case] = golden["cases"]!.arrayValue.map {
        Case(name: $0["selection"]!.stringValue!, json: $0)
    }

    @Test func `every case of the golden is here`() {
        #expect(Self.cases.count == ChartId.allCases.count * 3 + 5)
    }

    @Test(arguments: cases)
    func `the ranking, what is enabled and why match the web`(_ entry: Case) throws {
        let sheet = try Sheet(json: try #require(entry.json["sheet"]), path: JSONPath())
        let selected = entry.json["selected"]!.arrayValue.map { Id($0.stringValue!) }
        let actual = suggest(selected, sheet, Self.fields)

        let expected = entry.json["suggestions"]!.arrayValue
        #expect(actual.map(\.chart.rawValue) == expected.map { $0["chart"]!.stringValue! })
        for (suggestion, want) in zip(actual, expected) {
            #expect(suggestion.label == want["label"]!.stringValue!)
            #expect(suggestion.enabled == want["enabled"]!.boolValue!, "\(suggestion.chart)")
            #expect(Double(suggestion.score) == want["score"]!.numberValue!, "\(suggestion.chart)")
            #expect(suggestion.reason == want["reason"]!.stringValue!, "\(suggestion.chart)")
        }
    }

    @Test(arguments: cases)
    func `applying the first enabled chart makes the web's sheet`(_ entry: Case) throws {
        let sheet = try Sheet(json: try #require(entry.json["sheet"]), path: JSONPath())
        let selected = entry.json["selected"]!.arrayValue.map { Id($0.stringValue!) }
        let first = suggest(selected, sheet, Self.fields).first { $0.enabled }

        guard case .object = entry.json["appliedFirst"] else {
            #expect(first == nil)
            return
        }
        let applied = try #require(entry.json["appliedFirst"])
        let suggestion = try #require(first)
        #expect(suggestion.chart.rawValue == applied["chart"]!.stringValue!)

        let made = try suggestion.apply(sheet)
        // Compared as the canonical text both apps save, so a stray default shows up too
        let want = CanonicalJSON.write(try #require(applied["sheet"]))
        #expect(CanonicalJSON.write(made.json) == want)
    }

    @Test func `a disabled chart refuses to apply`() throws {
        let sheet = emptySheet(id: "sheet1", name: "Sheet 1", dataSourceId: "orders")
        let pie = try #require(suggest(["region"], sheet, Self.fields).first { $0.chart == .pie })
        #expect(!pie.enabled)
        #expect(throws: SpecError.self) { try pie.apply(sheet) }
    }

    @Test func `the chart list is the whole panel, in order`() {
        #expect(charts.map(\.id) == ChartId.allCases)
    }

    /// Every enabled chart, applied, gives a sheet that validates: the layouts only make what a
    /// user could make by hand
    @Test(arguments: ChartId.allCases)
    func `every enabled chart makes a valid sheet`(_ id: ChartId) throws {
        let dataSource = try DataSource(json: Self.golden["dataSource"]!, path: JSONPath())
        var applied = 0
        for entry in Self.cases where entry.name.hasPrefix("\(id.rawValue)/") {
            let sheet = try Sheet(json: try #require(entry.json["sheet"]), path: JSONPath())
            let selected = entry.json["selected"]!.arrayValue.map { Id($0.stringValue!) }
            let suggestion = try #require(
                suggest(selected, sheet, Self.fields).first { $0.chart == id })
            guard suggestion.enabled else { continue }
            var workbook = try addDataSource(createWorkbook(), dataSource)
            workbook.sheets = [try suggestion.apply(sheet)]
            workbook.order = [sheet.id]
            let errors = validate(workbook).filter { $0.severity == .error }
            #expect(errors.isEmpty, "\(entry.name): \(errors.map(\.message))")
            applied += 1
        }
        #expect(applied >= 2, "each chart has an enabling and a rich selection")
    }

    /// Pages, filters and the sheet's name survive; the view and its analytics are rebuilt
    @Test func `applying keeps pages and filters and drops the old view`() throws {
        var sheet = emptySheet(id: "sheet1", name: "Sheet 1", dataSourceId: "orders")
        sheet.pages = [Pill(id: "p1", field: "segment")]
        sheet.columns = [Pill(id: "p2", field: "sales", aggregation: .sum)]
        sheet.layers[0].markType = .line
        let bars = try #require(
            suggest(["region"], sheet, Self.fields).first { $0.chart == .horizontalBars })
        let made = try bars.apply(sheet)
        #expect(made.pages == sheet.pages)
        #expect(made.rows.map(\.field) == ["region"])
        #expect(made.columns.map(\.field) == ["sales"])
        // Automatic already draws bars, so the card stays Automatic
        #expect(made.layers.map(\.markType) == [.auto])
    }
}

extension JSONValue {
    subscript(key: String) -> JSONValue? {
        if case .object(let object) = self { return object[key] }
        return nil
    }

    var stringValue: String? {
        if case .string(let string) = self { return string.string }
        return nil
    }

    var numberValue: Double? {
        if case .number(let number) = self { return number }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let bool) = self { return bool }
        return nil
    }

    var arrayValue: [JSONValue] {
        if case .array(let array) = self { return array }
        return []
    }
}

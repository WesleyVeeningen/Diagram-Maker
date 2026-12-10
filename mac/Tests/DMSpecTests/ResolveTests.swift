import DMCore
import Foundation
import Testing

@testable import DMSpec

/// A data source with the fields these tests use, built the way the web's `ordersDataSource` is
/// shaped: a dimension, two measures and a date.
func testDataSource() -> DataSource {
    func column(
        _ id: String, _ dataType: DataType, _ role: Role, _ kind: Kind, _ aggregation: Aggregation
    ) -> Field {
        .column(
            ColumnField(
                base: FieldBase(
                    id: Id(id), name: JSString(id.capitalized), dataType: dataType, role: role,
                    kind: kind, defaultAggregation: aggregation),
                column: JSString(id)))
    }
    return DataSource(
        id: "orders", name: "Orders",
        connection: .file(FileConnection(fileName: "orders.csv", format: .csv, embedded: false)),
        fields: [
            column("region", .string, .dimension, .discrete, .count),
            column("sales", .float, .measure, .continuous, .sum),
            column("profit", .float, .measure, .continuous, .sum),
            column("order_date", .date, .dimension, .discrete, .count),
        ], weekStart: .sunday)
}

func testWorkbook() throws -> Workbook {
    try addSheet(
        addDataSource(createWorkbook(), testDataSource()),
        NewSheet(dataSourceId: "orders", id: "s1"))
}

@Suite struct ResolveTests {
    private let dataSource = testDataSource()

    @Test func `a pill falls back to its field's defaults`() throws {
        let resolved = try #require(resolvePill(Pill(id: "p1", field: "sales"), dataSource))
        #expect(resolved.role == .measure)
        #expect(resolved.kind == .continuous)
        #expect(resolved.aggregation == .sum)
        #expect(resolved.dataType == .float)
        #expect(resolved.field?.id == "sales")
    }

    @Test func `a dimension pill has no aggregation`() throws {
        let resolved = try #require(resolvePill(Pill(id: "p1", field: "region"), dataSource))
        #expect(resolved.role == .dimension)
        #expect(resolved.aggregation == nil)
        #expect(resolved.kind == .discrete)
    }

    @Test func `the pill's own settings win`() throws {
        let pill = Pill(
            id: "p1", field: "sales", role: .measure, kind: .discrete, aggregation: .avg)
        let resolved = try #require(resolvePill(pill, dataSource))
        #expect(resolved.aggregation == .avg)
        #expect(resolved.kind == .discrete)
    }

    @Test func `a date part is discrete and a truncation or exact date is continuous`() throws {
        let field = try #require(findField(dataSource, "order_date"))
        #expect(
            defaultKind(Pill(id: "p", field: "order_date", date: .part(.year)), field) == .discrete)
        #expect(
            defaultKind(Pill(id: "p", field: "order_date", date: .trunc(.month)), field)
                == .continuous)
        #expect(defaultKind(Pill(id: "p", field: "order_date", date: .exact), field) == .continuous)
    }

    @Test func `converting a pill's role changes its default kind`() throws {
        let sales = try #require(findField(dataSource, "sales"))
        let region = try #require(findField(dataSource, "region"))
        #expect(defaultKind(Pill(id: "p", field: "sales", role: .dimension), sales) == .discrete)
        #expect(defaultKind(Pill(id: "p", field: "region", role: .measure), region) == .continuous)
        #expect(defaultKind(Pill(id: "p", field: "sales", role: .measure), sales) == .continuous)
    }

    @Test func `Measure Names and Measure Values resolve without a field`() throws {
        let names = try #require(
            resolvePill(Pill(id: "p", field: GeneratedField.measureNames), dataSource))
        #expect(names.field == nil)
        #expect(names.dataType == .string)
        #expect(names.kind == .discrete)
        let values = try #require(
            resolvePill(Pill(id: "p", field: GeneratedField.measureValues), dataSource))
        #expect(values.role == .measure)
        #expect(values.kind == .continuous)
        #expect(values.aggregation == nil)
        #expect(isGeneratedField("$measure_names"))
        #expect(!isGeneratedField("region"))
    }

    @Test func `a pill of a missing field does not resolve`() {
        #expect(resolvePill(Pill(id: "p", field: "nope"), dataSource) == nil)
    }

    @Test func `only counted strings and booleans can be continuous`() {
        #expect(!canBeContinuous(.string))
        #expect(!canBeContinuous(.boolean))
        #expect(canBeContinuous(.string, aggregation: .count))
        #expect(canBeContinuous(.boolean, aggregation: .countd))
        #expect(canBeContinuous(.integer))
        #expect(canBeContinuous(.date))
        #expect(!canBeContinuous(.string, aggregation: .min))
        #expect(isDateType(.datetime))
        #expect(!isDateType(.string))
    }

    @Test func `pills are listed shelves first and then each Marks card`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        workbook = try addFieldToShelf(workbook, "s1", "sales", .shelf(.columns))
        workbook = try addFieldToShelf(workbook, "s1", "profit", .marks(encoding: .single(.color)))
        workbook = try addFieldToShelf(workbook, "s1", "region", .marks(encoding: .list(.label)))
        let located = sheetPills(workbook.sheets[0])
        #expect(located.map(\.pill.id) == ["p2", "p1", "p3", "p4"])
        #expect(located[0].location == .shelf(.columns, index: 0))
        #expect(located[1].location == .shelf(.rows, index: 0))
        #expect(located[2].location == .marks(layerId: "l1", encoding: .single(.color), index: 0))
        #expect(located[3].location == .marks(layerId: "l1", encoding: .list(.label), index: 0))
        #expect(findPill(workbook.sheets[0], "p3")?.pill.field == "profit")
        #expect(findPill(workbook.sheets[0], "p9") == nil)
    }
}

@Suite struct IdsTests {
    @Test func `nextId is one more than the highest number with that prefix`() {
        #expect(nextId("p", taken: ["p1", "p4", "f2"]) == "p5")
        #expect(nextId("p", taken: []) == "p1")
        #expect(nextId("sheet", taken: ["sheet1", "sheet2"]) == "sheet3")
    }

    @Test func `only ASCII digits after the prefix count`() {
        #expect(nextId("p", taken: ["p", "pa", "p1a", "p-3", "p٣", "p 7"]) == "p1")
        #expect(nextId("p", taken: ["p07", "p9"]) == "p10")
        #expect(nextId("p", taken: ["px9", "p2"]) == "p3")
    }

    @Test func `a prefix is matched by code unit`() {
        #expect(nextId("p", taken: ["P5"]) == "p1")
        // "é" spelled with a combining accent does not start with the precomposed prefix
        #expect(nextId("caf\u{E9}", taken: [JSString("cafe\u{301}7")]) == JSString("caf\u{E9}1"))
    }

    @Test func `the number is a double, like Number() in JavaScript`() {
        #expect(nextId("p", taken: ["p99999999999999999999"]) == "p100000000000000000000")
        // 2^53 + 1 is not a double, so the id stalls where JavaScript stalls
        #expect(nextId("p", taken: ["p9007199254740993"]) == "p9007199254740992")
    }

    @Test func `ids that live inside a sheet`() throws {
        var workbook = try testWorkbook()
        workbook = try addFieldToShelf(workbook, "s1", "region", .shelf(.rows))
        #expect(sheetIds(workbook.sheets[0]) == ["p1", "l1"])
    }

    @Test func `ids that live inside a dashboard`() {
        let dashboard = Dashboard(
            id: "d",
            name: "D", size: .automatic,
            root: .container(
                LayoutContainer(
                    id: "root", direction: .vertical, distributeEvenly: false,
                    children: [.item(LayoutItem(id: "i1", item: .blank))])),
            floating: [
                Floating(
                    node: .item(LayoutItem(id: "f1", item: .blank)), x: 0, y: 0, width: 1, height: 1
                )
            ],
            actions: [
                .goToSheet(
                    GoToSheetAction(
                        base: ActionBase(id: "a1", name: "Go", sources: ["s1"], runOn: .menu),
                        target: "s1"))
            ])
        #expect(dashboardIds(dashboard) == ["root", "i1", "f1", "a1"])
    }
}

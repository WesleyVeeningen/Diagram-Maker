import DMCore

// The orders fixture (fixtures/orders.csv) as a data source, the way DMQuery would infer it:
// text and dates are dimensions, numbers are SUM measures. Field ids are the column names. Port
// of src/spec/examples/orders.ts.

/// An example workbook: the number matches the worked example in docs/recon/vizql.md §5
/// (`ex1` ... `ex13`), `dashboard` is the one with a dashboard.
public struct Example: Hashable, Sendable {
    public var id: String
    public var title: String
    /// What the example shows, in shelf terms
    public var shelves: String
    public var workbook: Workbook

    public init(id: String, title: String, shelves: String, workbook: Workbook) {
        self.id = id
        self.title = title
        self.shelves = shelves
        self.workbook = workbook
    }
}

private func dimension(_ column: String, _ name: String, _ dataType: DataType = .string) -> Field {
    .column(
        ColumnField(
            base: FieldBase(
                id: Id(column), name: JSString(name), dataType: dataType, role: .dimension,
                kind: .discrete, defaultAggregation: dataType == .date ? .max : .countd),
            column: JSString(column)))
}

private func measure(_ column: String, _ name: String, _ dataType: DataType) -> Field {
    .column(
        ColumnField(
            base: FieldBase(
                id: Id(column), name: JSString(name), dataType: dataType, role: .measure,
                kind: .continuous, defaultAggregation: column == "discount" ? .avg : .sum),
            column: JSString(column)))
}

public let ordersDataSource = DataSource(
    id: "orders", name: "Orders",
    connection: .file(FileConnection(fileName: "orders.csv", format: .csv, embedded: false)),
    fields: [
        dimension("order_id", "Order ID"),
        dimension("order_date", "Order Date", .date),
        dimension("ship_date", "Ship Date", .date),
        dimension("customer_name", "Customer Name"),
        dimension("region", "Region"),
        dimension("state", "State"),
        dimension("city", "City"),
        dimension("category", "Category"),
        dimension("sub_category", "Sub-Category"),
        dimension("segment", "Segment"),
        dimension("product", "Product"),
        measure("sales", "Sales", .float),
        measure("quantity", "Quantity", .integer),
        measure("discount", "Discount", .float),
        measure("profit", "Profit", .float),
    ],
    weekStart: .sunday)

/// A blank sheet on the orders data source, with the given parts filled in
func ordersSheet(_ id: String, _ name: String, _ fill: (inout Sheet) -> Void) -> Sheet {
    var sheet = emptySheet(id: Id(id), name: JSString(name), dataSourceId: "orders")
    fill(&sheet)
    return sheet
}

/// A workbook with just the orders data source and these sheets
func ordersWorkbook(_ sheets: [Sheet], dataSource: DataSource = ordersDataSource) -> Workbook {
    Workbook(
        dataSources: [dataSource], sheets: sheets, order: sheets.map(\.id))
}

import DMCore

// The worked examples from docs/recon/vizql.md §5, as specs on the orders fixture (port of
// src/spec/examples/charts.ts). DMCompiler's tests turn each one into SQL and a pane layout.

/// One Marks card with empty list encodings unless given
private func marks(_ markType: MarkType, _ encodings: Encodings = Encodings(), id: Id = "l1")
    -> MarksLayer
{
    MarksLayer(id: id, markType: markType, encodings: encodings)
}

private func sum(_ id: String, _ field: String) -> Pill {
    Pill(id: Id(id), field: Id(field), aggregation: .sum)
}

private func plain(_ id: String, _ field: String) -> Pill {
    Pill(id: Id(id), field: Id(field))
}

private func dated(_ id: String, _ field: String, _ date: DateOption) -> Pill {
    Pill(id: Id(id), field: Id(field), date: date)
}

private let barChart = Example(
    id: "ex1", title: "Bar chart", shelves: "Columns Category · Rows SUM(Sales)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Bar chart") {
            $0.columns = [plain("p1", "category")]
            $0.rows = [sum("p2", "sales")]
        }
    ]))

private let textTable = Example(
    id: "ex2", title: "Text table",
    shelves: "Rows Region · Columns YEAR(Order Date) discrete · Label SUM(Sales)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Text table") {
            $0.rows = [plain("p1", "region")]
            $0.columns = [dated("p2", "order_date", .part(.year))]
            $0.layers = [marks(.auto, Encodings(label: [sum("p3", "sales")]))]
        }
    ]))

private let nesting = Example(
    id: "ex3", title: "Nesting", shelves: "Rows Category, Sub-Category · Columns SUM(Profit)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Nesting") {
            $0.rows = [plain("p1", "category"), plain("p2", "sub_category")]
            $0.columns = [sum("p3", "profit")]
        }
    ]))

private let crossWithEmpty = Example(
    id: "ex4", title: "Cross with Show Empty Columns",
    shelves: "Columns YEAR(Order Date), Region (Show Empty Columns) · Rows SUM(Sales)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Cross") {
            $0.columns = [dated("p1", "order_date", .part(.year)), plain("p2", "region")]
            $0.rows = [sum("p3", "sales")]
            $0.options = SheetOptions(
                showEmptyRows: false, showEmptyColumns: true, stack: .auto,
                aggregateMeasures: true)
        }
    ]))

private let concatenation = Example(
    id: "ex5", title: "Concatenated measures",
    shelves: "Columns MONTH(Order Date) continuous · Rows SUM(Sales), SUM(Profit)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Concatenation") {
            $0.columns = [dated("p1", "order_date", .trunc(.month))]
            $0.rows = [sum("p2", "sales"), sum("p3", "profit")]
        }
    ]))

private let scatterWithDetail = Example(
    id: "ex6", title: "Scatter plot with Detail",
    shelves: "Columns SUM(Sales) · Rows SUM(Profit) · Detail Customer Name",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Scatter") {
            $0.columns = [sum("p1", "sales")]
            $0.rows = [sum("p2", "profit")]
            $0.layers = [marks(.auto, Encodings(detail: [plain("p3", "customer_name")]))]
        }
    ]))

private let smallMultiples = Example(
    id: "ex7", title: "Small multiples",
    shelves: "Columns Region, SUM(Sales) · Rows Segment, Category",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Small multiples") {
            $0.columns = [plain("p1", "region"), sum("p2", "sales")]
            $0.rows = [plain("p3", "segment"), plain("p4", "category")]
        }
    ]))

private let stackedBar = Example(
    id: "ex8", title: "Stacked bar via Color",
    shelves: "Columns Category · Rows SUM(Sales) · Color Segment",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Stacked bar") {
            $0.columns = [plain("p1", "category")]
            $0.rows = [sum("p2", "sales")]
            $0.layers = [marks(.auto, Encodings(color: plain("p3", "segment")))]
        }
    ]))

private let filtersAndPages = Example(
    id: "ex9", title: "Filters, measure filter and Pages",
    shelves:
        "Columns MONTH(Order Date) discrete · Rows SUM(Sales) · Filters Region = 'West', SUM(Sales) >= 1000 · Pages YEAR(Order Date)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Filters and pages") {
            $0.columns = [dated("p1", "order_date", .part(.month))]
            $0.rows = [sum("p2", "sales")]
            $0.pages = [dated("p3", "order_date", .part(.year))]
            $0.filters = [
                Filter(
                    id: "f1", field: "region", stage: .dimension,
                    condition: .list(ListCondition(values: ["West"], exclude: false))),
                Filter(
                    id: "f2", field: "sales", stage: .measure, aggregation: .sum,
                    condition: .range(RangeCondition(min: .number(1000), includeNull: false))),
            ]
        }
    ]))

private let heatMap = Example(
    id: "ex10", title: "Heat map",
    shelves: "Rows Sub-Category · Columns Region · Color SUM(Profit) · Mark Square",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Heat map") {
            $0.rows = [plain("p1", "sub_category")]
            $0.columns = [plain("p2", "region")]
            $0.layers = [marks(.square, Encodings(color: sum("p3", "profit")))]
        }
    ]))

private let dualAxis = Example(
    id: "ex11", title: "Dual axis",
    shelves:
        "Columns MONTH(Order Date) continuous · Rows SUM(Sales) bar, SUM(Profit) line, dual axis",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Dual axis") {
            $0.columns = [dated("p1", "order_date", .trunc(.month))]
            var profit = sum("p3", "profit")
            profit.dualAxis = DualAxis(synchronized: false)
            $0.rows = [sum("p2", "sales"), profit]
            // The first card is the "All" card (Sales uses it); Profit has its own
            var own = marks(.line, id: "l2")
            own.pillId = "p3"
            $0.layers = [marks(.bar), own]
        }
    ]))

/// Ex 12 needs a bin field: Sales (bin) with size 100
private let ordersWithSalesBin: DataSource = {
    var dataSource = ordersDataSource
    dataSource.fields.append(
        .bin(
            BinField(
                base: FieldBase(
                    id: "sales_bin", name: "Sales (bin)", dataType: .float, role: .dimension,
                    kind: .discrete, defaultAggregation: .countd),
                of: "sales", size: .value(100))))
    return dataSource
}()

private let histogram = Example(
    id: "ex12", title: "Histogram", shelves: "Columns Sales (bin, size 100) · Rows CNT(Sales)",
    workbook: ordersWorkbook(
        [
            ordersSheet("sheet1", "Histogram") {
                $0.columns = [plain("p1", "sales_bin")]
                $0.rows = [Pill(id: "p2", field: "sales", aggregation: .count)]
            }
        ], dataSource: ordersWithSalesBin))

private let measureNamesValues = Example(
    id: "ex13", title: "Measure Names / Measure Values",
    shelves: "Rows Region · Columns Measure Names · Label Measure Values (Sales, Profit, Quantity)",
    workbook: ordersWorkbook([
        ordersSheet("sheet1", "Measure values") {
            $0.rows = [plain("p1", "region")]
            $0.columns = [Pill(id: "p2", field: GeneratedField.measureNames)]
            $0.measureValues = [sum("p4", "sales"), sum("p5", "profit"), sum("p6", "quantity")]
            $0.layers = [
                marks(
                    .auto, Encodings(label: [Pill(id: "p3", field: GeneratedField.measureValues)]))
            ]
        }
    ]))

public let chartExamples: [Example] = [
    barChart, textTable, nesting, crossWithEmpty, concatenation, scatterWithDetail, smallMultiples,
    stackedBar, filtersAndPages, heatMap, dualAxis, histogram, measureNamesValues,
]

import DMCore

// A full workbook close to the epic's definition of done: a calculated profit ratio, a color
// split, filters (one in context), a table calc, a parameter-driven Top N set, a group, a
// hierarchy, a reference line, and a dashboard where selecting a region on one sheet filters
// another. It uses every part of the spec at least once. Port of src/spec/examples/dashboard.ts.

private func fieldBase(
    _ id: String, _ name: String, _ dataType: DataType, _ role: Role,
    _ kind: Kind, _ aggregation: Aggregation
) -> FieldBase {
    FieldBase(
        id: Id(id), name: JSString(name), dataType: dataType, role: role, kind: kind,
        defaultAggregation: aggregation)
}

private let salesDataSource: DataSource = {
    var dataSource = ordersDataSource
    dataSource.dataSourceFilters = [
        SourceFilter(
            id: "dsf1", field: "order_date", date: .exact,
            condition: .range(RangeCondition(min: .text("2023-01-01"), includeNull: false)))
    ]
    var ratio = fieldBase("profit_ratio", "Profit Ratio", .float, .measure, .continuous, .agg)
    ratio.format = ".1%"
    dataSource.fields += [
        .calc(CalcField(base: ratio, formula: "SUM([Profit]) / SUM([Sales])")),
        .group(
            GroupField(
                base: fieldBase(
                    "region_group", "Region (group)", .string, .dimension, .discrete, .countd),
                of: "region",
                groups: [FieldGroup(label: "North & East", members: ["North", "East"])],
                includeOther: false)),
        .set(
            SetField(
                base: fieldBase(
                    "top_customers", "Top Customers", .boolean, .dimension, .discrete, .countd),
                of: "customer_name",
                definition: .topN(
                    TopN(
                        direction: .top, n: .parameter(ParameterRef(parameter: "top_n")),
                        by: "sales", aggregation: .sum)))),
    ]
    dataSource.hierarchies = [
        Hierarchy(id: "h1", name: "Product", levels: ["category", "sub_category", "product"])
    ]
    return dataSource
}()

private func sheetTile(_ id: String, _ sheetId: String, _ fit: SheetFit) -> LayoutNode {
    .item(
        LayoutItem(
            id: Id(id), item: .sheet(SheetItem(sheetId: Id(sheetId), fit: fit, showTitle: true))))
}

private func container(
    _ id: String, _ direction: LayoutDirection, evenly: Bool = false, size: TileSize? = nil,
    _ children: [LayoutNode]
) -> LayoutNode {
    .container(
        LayoutContainer(
            id: Id(id), direction: direction, distributeEvenly: evenly, children: children,
            size: size))
}

private let salesBoard: Dashboard = {
    let title = LayoutNode.item(
        LayoutItem(id: "n10", item: .text("Sales overview"), size: .fixed(px: 48)))
    let legend = LayoutNode.item(
        LayoutItem(
            id: "n6", item: .legend(LegendItem(sheetId: "sheet1", encoding: .color))))
    let card = LayoutNode.item(
        LayoutItem(
            id: "n7",
            item: .filterCard(
                FilterCardItem(
                    sheetId: "sheet1", filterId: "f2", display: .multiList, values: .relevant,
                    showApply: false))))
    let control = LayoutNode.item(
        LayoutItem(
            id: "n8",
            item: .parameterControl(
                ParameterControlItem(parameterId: "top_n", display: .slider))))
    let root = container(
        "n0", .vertical,
        [
            title,
            container(
                "n1", .horizontal,
                [
                    container(
                        "n2", .vertical, evenly: true,
                        [
                            sheetTile("n3", "sheet1", .entire), sheetTile("n4", "sheet2", .entire),
                        ]),
                    container(
                        "n5", .vertical, size: .fixed(px: 240),
                        [legend, card, control, sheetTile("n9", "sheet3", .fitWidth)]),
                ]),
        ])
    let filter = Action.filter(
        FilterAction(
            base: ActionBase(
                id: "action1", name: "Filter by region", sources: ["sheet1"], runOn: .select),
            targets: ["sheet2"], singleSelectOnly: false,
            fields: .selected(pairs: [FieldPair(source: "region", target: "region")]),
            onClear: .showAll))
    let highlight = Action.highlight(
        HighlightAction(
            base: ActionBase(
                id: "action2", name: "Highlight customers", sources: ["sheet3"], runOn: .hover),
            targets: ["sheet1"], fields: .all))
    return Dashboard(
        id: "dashboard1", name: "Sales overview", size: .fixed(width: 1200, height: 800),
        root: root, floating: [], actions: [filter, highlight])
}()

private let workbook: Workbook = {
    let byRegion = ordersSheet("sheet1", "Sales by region") {
        $0.columns = [Pill(id: "p1", field: "region")]
        $0.rows = [Pill(id: "p2", field: "sales", aggregation: .sum)]
        $0.filters = [
            Filter(
                id: "f1", field: "segment", stage: .context,
                condition: .list(
                    ListCondition(values: ["Consumer", "Corporate"], exclude: false))),
            Filter(
                id: "f2", field: "category", stage: .dimension,
                condition: .list(ListCondition(values: ["Office Supplies"], exclude: true))),
        ]
        $0.layers = [
            MarksLayer(
                id: "l1", markType: .auto,
                encodings: Encodings(
                    color: Pill(id: "p3", field: "category"),
                    label: [Pill(id: "p4", field: "profit_ratio", aggregation: .agg)],
                    tooltip: [Pill(id: "p5", field: "profit", aggregation: .sum)]))
        ]
        $0.analytics = [
            .referenceLine(
                ReferenceLine(
                    placement: AxisPlacement(id: "a1", scope: .table, axisPillId: "p2"),
                    value: .measure(
                        MeasureValue(field: "sales", aggregation: .sum, computation: .avg)),
                    label: .value))
        ]
    }

    let monthly = ordersSheet("sheet2", "Monthly sales") {
        $0.columns = [Pill(id: "p1", field: "order_date", date: .trunc(.month))]
        $0.rows = [
            Pill(
                id: "p2", field: "sales", aggregation: .sum,
                tableCalc: TableCalc(
                    quick: .runningTotal(aggregation: .sum),
                    compute: .layout(.tableAcross)))
        ]
        // Written by the filter action below after the user selected West
        $0.filters = [
            Filter(
                id: "f1", field: "region", stage: .dimension,
                condition: .tuples(
                    TuplesCondition(
                        fields: [DimRef(field: "region")], values: [["West"]], exclude: false)),
                origin: FilterOrigin(actionId: "action1"))
        ]
        $0.layers = [MarksLayer(id: "l1", markType: .line, encodings: Encodings())]
    }

    let top = ordersSheet("sheet3", "Top customers") {
        $0.rows = [
            Pill(
                id: "p1", field: "customer_name",
                sort: .field(FieldSort(field: "sales", aggregation: .sum, direction: .desc)))
        ]
        $0.columns = [Pill(id: "p2", field: "sales", aggregation: .sum)]
        $0.filters = [
            Filter(
                id: "f1", field: "customer_name", stage: .dimension,
                condition: .topN(
                    TopN(
                        direction: .top, n: .parameter(ParameterRef(parameter: "top_n")),
                        by: "sales", aggregation: .sum)))
        ]
        $0.layers = [
            MarksLayer(
                id: "l1", markType: .bar,
                encodings: Encodings(color: Pill(id: "p3", field: "region_group")))
        ]
    }

    return Workbook(
        dataSources: [salesDataSource],
        parameters: [
            Parameter(
                id: "top_n", name: "Top N", dataType: .integer, value: 5,
                allowed: .range(min: .number(1), max: .number(20), step: 1))
        ],
        sheets: [byRegion, monthly, top], dashboards: [salesBoard],
        order: ["sheet1", "sheet2", "sheet3", "dashboard1"])
}()

public let dashboardExample = Example(
    id: "dashboard", title: "Sales overview dashboard",
    shelves: "Three sheets on a dashboard, a filter action from Sales by region to Monthly sales",
    workbook: workbook)

/// Every worked example from docs/recon/vizql.md §5 plus one dashboard. Each one passes
/// `validate()` and builds the same JSON as the web's.
public let examples: [Example] = chartExamples + [dashboardExample]

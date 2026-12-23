import DMCore
import DMShowMe
import DMSpec

// compile(sheet, dataSource): our VizQL (port of src/compiler/compile.ts). Pure, no data needed.
// It decides what to ask DuckDB (one marks query, built as the CTE chain in Stages.swift) and how
// the answer will be laid out (the pane layout). `assemble` fills the layout with the rows that
// come back.

private func shelfName(_ shelf: ShelfName) -> String {
    shelf == .rows ? "Rows" : "Columns"
}

extension LayerEncodings {
    fileprivate subscript(single encoding: SingleEncoding) -> EncodingRef? {
        get {
            switch encoding {
            case .color: color
            case .size: size
            case .shape: shape
            case .path: path
            case .angle: angle
            }
        }
        set {
            switch encoding {
            case .color: color = newValue
            case .size: size = newValue
            case .shape: shape = newValue
            case .path: path = newValue
            case .angle: angle = newValue
            }
        }
    }

    fileprivate subscript(list encoding: ListEncoding) -> [EncodingRef] {
        get {
            switch encoding {
            case .label: label
            case .detail: detail
            case .tooltip: tooltip
            }
        }
        set {
            switch encoding {
            case .label: label = newValue
            case .detail: detail = newValue
            case .tooltip: tooltip = newValue
            }
        }
    }
}

public func compile(_ sheet: Sheet, _ dataSource: DataSource, options: CompileOptions = .init())
    -> CompileResult
{
    let report = Report()

    if sheet.dataSourceId != dataSource.id {
        report.error(
            path("dataSourceId"), "Sheet uses data source \"\(sheet.dataSourceId.string)\"")
        return .failed(diagnostics: report.diagnostics)
    }

    let aggregate = sheet.options.aggregateMeasures
    let parameters = options.parameters
    let set = ColumnSet(dataSource: dataSource, report: report, parameters: parameters)

    /// A layer with pillId is the whole Marks card for that one measure, the first layer is the
    /// card for everything else
    func layerFor(_ pillId: Id) -> Id {
        sheet.layers.first { $0.pillId == pillId }?.id ?? sheet.layers[0].id
    }

    /// The result column a pill reads. Measure Names and Measure Values only exist after the
    /// unpivot in `assemble`. A dimension on Tooltip doesn't split marks, so it's shown as ATTR()
    /// (vizql.md §3). A table calc pill reads its plain column until #106 plans it.
    func pillColumn(_ resolved: ResolvedPill, _ path: JSONPath, onTooltip: Bool = false) -> String?
    {
        if resolved.pill.field == GeneratedField.measureNames { return measureNamesColumn }
        if resolved.pill.field == GeneratedField.measureValues { return measureValuesColumn }

        if resolved.role == .dimension {
            if onTooltip && aggregate {
                return set.add(
                    resolved, ColumnRequest(role: .measure, aggregation: .attr), path: path)?
                    .name
            }
            return set.add(resolved, ColumnRequest(role: .dimension), path: path)?.name
        }
        let aggregation = aggregate ? resolved.aggregation : nil
        return set.add(
            resolved, ColumnRequest(role: .measure, aggregation: aggregation), path: path)?
            .name
    }

    // Measure Values: the measures behind it, each its own column
    let usesMeasureValues = sheetPills(sheet).contains { located in
        located.location.shelfName != .measureValues && isGeneratedField(located.pill.field)
    }
    var members: [MeasureValuesMember] = []
    if usesMeasureValues {
        for (index, pill) in sheet.measureValues.enumerated() {
            let pillPath = path("measureValues", .index(index))
            guard let resolved = resolveOrReport(pill, dataSource, path: pillPath, report: report)
            else { continue }
            if resolved.role != .measure || isGeneratedField(pill.field) {
                report.error(pillPath, "Measure Values only holds measures")
                continue
            }
            if let column = pillColumn(resolved, pillPath) {
                members.append(
                    MeasureValuesMember(
                        pill: pill.id, column: column,
                        caption: pillCaption(resolved, aggregate: aggregate)))
            }
        }
        if sheet.measureValues.isEmpty {
            report.error(path("measureValues"), "Measure Values has no measures")
        }
    }

    // Header levels sorted by a field, built into the query by addSorts
    var sorts: [SortRequest] = []

    /// `outer` holds the levels before this one, for a nested sort
    func headerLevel(
        _ pill: Pill, _ resolved: ResolvedPill, _ path: JSONPath, join: HeaderJoin,
        outer: [HeaderLevel]
    ) -> HeaderLevel? {
        guard let column = pillColumn(resolved, path) else { return nil }
        var level = HeaderLevel(
            pill: pill.id, column: column, caption: pillCaption(resolved, aggregate: aggregate),
            join: join, direction: .asc)
        // Measure Names shows the Measure Values pills, in shelf order
        if pill.field == GeneratedField.measureNames {
            level.members = members.map { .string($0.pill) }
        }
        planSort(
            &level, resolved, outer: outer, dataSource: dataSource, requests: &sorts, path: path,
            report: report)
        return level
    }

    /// Rows or Columns: discrete pills first (headers), then continuous pills (axes). Anything
    /// else is a layout we don't guess at (architecture.md risk R1).
    func planShelf(_ shelf: ShelfName, showEmpty: Bool) -> ShelfLayout {
        var headers: [HeaderLevel] = []
        var axes: [AxisSlot] = []
        let pills = sheet.pills(on: shelf)

        for (index, pill) in pills.enumerated() {
            let pillPath = path(.key(shelf.rawValue), .index(index))
            guard let resolved = resolveOrReport(pill, dataSource, path: pillPath, report: report)
            else { continue }

            if resolved.kind == .discrete {
                if !axes.isEmpty {
                    report.error(
                        pillPath,
                        "Put discrete fields before continuous fields on \(shelfName(shelf))")
                    continue
                }
                let join: HeaderJoin = !headers.isEmpty && showEmpty ? .cross : .nest
                if let level = headerLevel(pill, resolved, pillPath, join: join, outer: headers) {
                    headers.append(level)
                }
                continue
            }

            guard let column = pillColumn(resolved, pillPath) else { continue }
            let axisPill = AxisPill(
                pill: pill.id, column: column, caption: pillCaption(resolved, aggregate: aggregate),
                layer: layerFor(pill.id), includeZero: resolved.role == .measure)

            // Dual axis: share the slot of the continuous pill right before this one
            if let dual = pill.dualAxis {
                let previousPill = index > 0 ? pills[index - 1] : nil
                guard let previous = axes.last,
                    previous.pills.last?.pill == previousPill?.id, previous.pills.count <= 1
                else {
                    report.error(pillPath, "Dual axis needs one continuous field right before it")
                    continue
                }
                axes[axes.count - 1].pills.append(axisPill)
                axes[axes.count - 1].synchronized = dual.synchronized
                continue
            }
            axes.append(AxisSlot(pills: [axisPill], synchronized: false))
        }

        return ShelfLayout(
            algebra: formatAlgebra(shelfAlgebra(headers: headers, axes: axes)), headers: headers,
            axes: axes)
    }

    // Columns first, so x columns come before y columns in the SELECT
    let columns = planShelf(.columns, showEmpty: sheet.options.showEmptyColumns)
    let rows = planShelf(.rows, showEmpty: sheet.options.showEmptyRows)

    // Pages: one grid per member, so only discrete pills make sense
    var pages: [HeaderLevel] = []
    for (index, pill) in sheet.pages.enumerated() {
        let pillPath = path("pages", .index(index))
        guard let resolved = resolveOrReport(pill, dataSource, path: pillPath, report: report)
        else { continue }
        if resolved.kind != .discrete {
            report.error(pillPath, "Pages only takes discrete fields")
            continue
        }
        if let level = headerLevel(pill, resolved, pillPath, join: .nest, outer: pages) {
            pages.append(level)
        }
    }

    // The Marks cards that draw something: the first card, unless every measure has its own, and
    // the card of each measure on Rows or Columns
    let axisPills = (rows.axes + columns.axes).flatMap(\.pills)
    let drawingLayers = sheet.layers.enumerated().filter { index, layer in
        if let pillId = layer.pillId { return axisPills.contains { $0.pill == pillId } }
        return index == 0 && (axisPills.isEmpty || axisPills.contains { $0.layer == layer.id })
    }.map(\.element)

    // Every discrete column a card adds to the level of detail
    var lodByLayer: [Id: [String]] = [:]

    func planLayer(_ layer: MarksLayer) -> LayerLayout {
        let layerIndex = sheet.layers.firstIndex(of: layer) ?? -1
        func encodingPath(_ encoding: String, _ index: Int? = nil) -> JSONPath {
            let base = path("layers", .index(layerIndex), "encodings", .key(encoding))
            return index.map { base.appending(.index($0)) } ?? base
        }
        var lod: [String] = []

        func encodingRef(_ pill: Pill, _ path: JSONPath, onTooltip: Bool = false) -> EncodingRef? {
            guard let resolved = resolveOrReport(pill, dataSource, path: path, report: report),
                let column = pillColumn(resolved, path, onTooltip: onTooltip)
            else { return nil }

            let ref = EncodingRef(
                pill: pill.id, column: column,
                caption: pillCaption(resolved, aggregate: aggregate), kind: resolved.kind)
            let splitsMarks =
                !onTooltip
                && (resolved.role == .dimension || pill.field == GeneratedField.measureNames)
            if splitsMarks { lod.append(column) }
            return ref
        }

        let encodings = layer.encodings
        var layout = LayerEncodings()
        for name in SingleEncoding.allCases {
            guard let pill = encodings[single: name] else { continue }
            let ref = encodingRef(pill, encodingPath(name.rawValue))
            if name == .shape && ref?.kind == .continuous {
                report.error(encodingPath(name.rawValue), "Shape only takes discrete fields")
            }
            if let ref { layout[single: name] = ref }
        }
        for name in ListEncoding.allCases {
            for (index, pill) in encodings[list: name].enumerated() {
                if let ref = encodingRef(
                    pill, encodingPath(name.rawValue, index), onTooltip: name == .tooltip)
                {
                    layout[list: name].append(ref)
                }
            }
        }
        lodByLayer[layer.id] = lod

        let automatic = layer.markType == .auto
        // The Automatic rule lives in Show Me, so the compiler and its suggestions always agree
        // on what a card draws
        let markType =
            ResolvedMarkType(layer.markType)
            ?? autoMarkType(sheet, fields: dataSource.fields, layerId: layer.id)

        let stack = sheet.options.stack
        let stacked = stack == .on || (stack == .auto && (markType == .bar || markType == .area))
        return LayerLayout(
            id: layer.id, markType: markType, automatic: automatic, stacked: stacked,
            encodings: layout)
    }

    let layers = drawingLayers.map(planLayer)

    // One query serves every card only when they split marks the same way
    // TODO: one query per distinct level of detail, like Polaris
    let lodKeys = Set(
        drawingLayers.map { layer in
            var unique: [String] = []
            for column in lodByLayer[layer.id] ?? [] where !unique.contains(column) {
                unique.append(column)
            }
            return unique.sorted().joined(separator: "|")
        })
    if lodKeys.count > 1 {
        report.error(path("layers"), "Marks cards with different detail are not supported yet")
    }

    // Measure Values becomes one row per measure in assemble()
    var post: [PostStep] = []
    if usesMeasureValues { post.append(.unpivotMeasureValues(measures: members)) }

    // The marks query
    var stages = QueryStages(source: options.source ?? "dsv_\(dataSource.id.string)")
    let dimensions = set.columns.filter { $0.role == .dimension }
    let measures = set.columns.filter { $0.role == .measure }
    let lod = dimensions.map(\.name)
    stages.marks.select = (dimensions + measures).map { "\($0.sql) AS \(quoteId($0.name))" }
    stages.marks.groupBy = aggregate && !lod.isEmpty
    stages.orderBy = sortTerms(
        pages + rows.headers + columns.headers, lod: lod, columns: set.columns)

    // The later stages: filters, LODs, calcs, sorts, table calcs, totals, table calc filters
    var context = StageContext(
        sheet: sheet, dataSource: dataSource, parameters: parameters, options: options,
        stages: stages, columns: set.columns, post: post, sorts: sorts, report: report,
        layout: PaneLayout(columns: columns, rows: rows, pages: pages, layers: layers))
    for extension_ in stageExtensions { extension_.run(&context) }

    if report.hasErrors { return .failed(diagnostics: report.diagnostics) }

    // A stage can rewrite a column's SQL (LODs look their value up per mark)
    let plannedColumns =
        context.columns.filter { $0.role == .dimension }
        + context.columns.filter { $0.role == .measure }
    let sql = set.columns.isEmpty ? nil : renderSql(context.stages)
    let x = shelfAlgebra(headers: columns.headers, axes: columns.axes)
    let y = shelfAlgebra(headers: rows.headers, axes: rows.axes)
    return .ok(
        CompiledView(
            sql: sql,
            paneLayout: PaneLayout(
                columns: columns, rows: rows, pages: pages, layers: layers,
                measureValues: usesMeasureValues ? members : nil),
            plan: QueryPlan(
                x: x, y: y, lod: lod, columns: plannedColumns, post: context.post),
            diagnostics: report.diagnostics))
}

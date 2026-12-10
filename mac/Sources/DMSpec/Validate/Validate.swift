import DMCore
import Foundation

// Rules the schema can't express: references between ids, and view rules such as "strings can't
// be continuous" (port of src/spec/validate.ts). Returns diagnostics and never throws, so a file
// with problems can still be opened and shown with its errors.
//
// The order of the diagnostics is part of the contract: the goldens record it, so each check
// reports in the order the web's does.

private typealias Report = (Diagnostic.Severity, JSONPath, String) -> Void

public func validate(_ workbook: Workbook) -> [Diagnostic] {
    var collected: [Diagnostic] = []
    let report: Report = { severity, path, message in
        collected.append(Diagnostic(severity: severity, message: message, path: path))
    }

    checkWorkbookIds(workbook, report)
    for (index, parameter) in workbook.parameters.enumerated() {
        checkParameter(workbook, parameter, path("parameters", index), report)
    }
    for (index, dataSource) in workbook.dataSources.enumerated() {
        checkDataSource(workbook, dataSource, path("dataSources", index), report)
    }
    for (index, sheet) in workbook.sheets.enumerated() {
        checkSheet(workbook, sheet, path("sheets", index), report)
    }
    for (index, dashboard) in workbook.dashboards.enumerated() {
        checkDashboard(workbook, dashboard, path("dashboards", index), report)
    }
    for (index, story) in (workbook.stories ?? []).enumerated() {
        checkStory(workbook, story, path("stories", index), report)
    }
    return collected
}

private func path(_ key: String, _ index: Int) -> JSONPath {
    JSONPath.root.appending(key).appending(index)
}

/// Report every id that appears more than once in one list
private func checkUnique(_ ids: [Id], _ path: JSONPath, _ what: String, _ report: Report) {
    var seen = Set<Id>()
    for id in ids {
        if seen.contains(id) { report(.error, path, "Duplicate \(what) id \"\(id.string)\"") }
        seen.insert(id)
    }
}

private func checkWorkbookIds(_ workbook: Workbook, _ report: Report) {
    checkUnique(
        workbook.dataSources.map(\.id), JSONPath.root.appending("dataSources"), "data source",
        report)
    checkUnique(
        workbook.parameters.map(\.id), JSONPath.root.appending("parameters"), "parameter", report)
    // Sheets, dashboards and stories share the tab order, so they share one namespace
    let tabs =
        workbook.sheets.map(\.id) + workbook.dashboards.map(\.id)
        + (workbook.stories ?? []).map(\.id)
    checkUnique(tabs, JSONPath.root.appending("sheets"), "sheet, dashboard or story", report)

    let orderPath = JSONPath.root.appending("order")
    checkUnique(workbook.order, orderPath, "tab order", report)
    for id in workbook.order where !tabs.contains(id) {
        report(.error, orderPath, "Tab order lists unknown \"\(id.string)\"")
    }
    for id in tabs where !workbook.order.contains(id) {
        report(.error, orderPath, "\"\(id.string)\" is missing from the tab order")
    }
}

private func checkParameterRef(
    _ workbook: Workbook, _ parameter: Id, _ path: JSONPath, _ report: Report
) {
    if !workbook.parameters.contains(where: { $0.id == parameter }) {
        report(.error, path, "Unknown parameter \"\(parameter.string)\"")
    }
}

// MARK: - Parameters

private func isDigit(_ unit: UInt16) -> Bool { unit >= 0x30 && unit <= 0x39 }

/// `/^\d{4}-\d{2}-\d{2}$/` over code units
private func matchesDate(_ units: ArraySlice<UInt16>) -> Bool {
    let shape: [Character] = ["d", "d", "d", "d", "-", "d", "d", "-", "d", "d"]
    guard units.count == shape.count else { return false }
    for (unit, expected) in zip(units, shape) {
        if expected == "d" ? !isDigit(unit) : unit != 0x2D { return false }
    }
    return true
}

/// `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?$/` over code units
private func matchesDatetime(_ units: [UInt16]) -> Bool {
    guard units.count >= 16, matchesDate(units[0..<10]), units[10] == 0x54 else { return false }
    func digits(_ start: Int, _ count: Int) -> Bool {
        start + count <= units.count && units[start..<(start + count)].allSatisfy(isDigit)
    }
    guard digits(11, 2), units[13] == 0x3A, digits(14, 2) else { return false }
    var index = 16
    if index < units.count, units[index] == 0x3A {
        guard digits(index + 1, 2) else { return false }
        index += 3
        if index < units.count, units[index] == 0x2E {
            var end = index + 1
            while end < units.count, isDigit(units[end]) { end += 1 }
            guard end > index + 1 else { return false }
            index = end
        }
    }
    if index < units.count, units[index] == 0x5A { index += 1 }
    return index == units.count
}

private func valueFitsType(_ value: Scalar, _ dataType: DataType) -> Bool {
    if case .null = value { return true }
    switch dataType {
    case .string:
        if case .string = value { return true }
        return false
    case .boolean:
        if case .bool = value { return true }
        return false
    case .integer:
        if case .number(let number) = value { return number.isFinite && number == number.rounded() }
        return false
    case .float:
        if case .number = value { return true }
        return false
    case .date:
        if case .string(let text) = value { return matchesDate(text.units[...]) }
        return false
    case .datetime:
        if case .string(let text) = value { return matchesDatetime(text.units) }
        return false
    }
}

/// JavaScript's `Number(text)` for the spellings a bound can have
private func javaScriptNumber(_ text: JSString) -> Double {
    let trimmed = text.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return 0 }
    switch trimmed {
    case "Infinity", "+Infinity": return .infinity
    case "-Infinity": return -.infinity
    default: break
    }
    let allowed = Set("0123456789.eE+-")
    guard trimmed.allSatisfy({ allowed.contains($0) }), let number = Double(trimmed) else {
        return .nan
    }
    return number
}

private enum Primitive {
    case text(JSString)
    case number(Double)
}

private func primitive(_ value: Scalar) -> Primitive {
    switch value {
    case .string(let text): .text(text)
    case .number(let number): .number(number)
    case .bool(let flag): .number(flag ? 1 : 0)
    case .null: .number(0)
    }
}

private func primitive(_ bound: NumberOrText) -> Primitive {
    switch bound {
    case .number(let number): .number(number)
    case .text(let text): .text(text)
    }
}

/// JavaScript's `a < b` for numbers and strings: two strings compare by code unit, anything
/// else is compared as numbers
private func jsLess(_ left: Primitive, _ right: Primitive) -> Bool {
    if case .text(let a) = left, case .text(let b) = right { return utf16Less(a, b) }
    func number(_ value: Primitive) -> Double {
        switch value {
        case .number(let number): number
        case .text(let text): javaScriptNumber(text)
        }
    }
    return number(left) < number(right)
}

private func checkParameter(
    _ workbook: Workbook, _ parameter: Parameter, _ path: JSONPath, _ report: Report
) {
    if !valueFitsType(parameter.value, parameter.dataType) {
        report(
            .error, path.appending("value"),
            "Value doesn't match the parameter's type \(parameter.dataType.rawValue)")
    }
    switch parameter.allowed {
    case .all: break
    case .list(let values):
        for (index, entry) in values.enumerated()
        where !valueFitsType(entry.value, parameter.dataType) {
            report(
                .error, path.appending("allowed").appending("values").appending(index),
                "List value doesn't match type \(parameter.dataType.rawValue)")
        }
        if !values.contains(where: { $0.value == parameter.value }) {
            report(
                .warning, path.appending("value"),
                "Current value is not in the list of allowed values")
        }
    case .range(let min, let max, _):
        if case .null = parameter.value { break }
        let value = primitive(parameter.value)
        let below = min.map { jsLess(value, primitive($0)) } ?? false
        let above = max.map { jsLess(primitive($0), value) } ?? false
        if below || above {
            report(.warning, path.appending("value"), "Current value is outside the allowed range")
        }
    }
    if let onOpen = parameter.onOpen {
        let at = path.appending("onOpen")
        if let dataSource = workbook.dataSources.first(where: { $0.id == onOpen.dataSourceId }) {
            if findField(dataSource, onOpen.field) == nil {
                report(.error, at, "Unknown field \"\(onOpen.field.string)\"")
            }
        } else {
            report(.error, at, "Unknown data source \"\(onOpen.dataSourceId.string)\"")
        }
    }
}

// MARK: - Data sources

/// A field id that must exist in the data source (Measure Names/Values count as existing)
@discardableResult
private func checkFieldRef(
    _ dataSource: DataSource, _ fieldId: Id, _ path: JSONPath, _ report: Report
) -> Field? {
    if isGeneratedField(fieldId) { return nil }
    let field = findField(dataSource, fieldId)
    if field == nil { report(.error, path, "Unknown field \"\(fieldId.string)\"") }
    return field
}

private func checkDataSource(
    _ workbook: Workbook, _ dataSource: DataSource, _ path: JSONPath, _ report: Report
) {
    let fieldsPath = path.appending("fields")
    checkUnique(dataSource.fields.map(\.id), fieldsPath, "field", report)
    checkUnique(
        dataSource.hierarchies.map(\.id), path.appending("hierarchies"), "hierarchy", report)
    checkUnique(
        (dataSource.extractFilters + dataSource.dataSourceFilters).map(\.id), path,
        "data source filter", report)

    var names = Set<JSString>()
    for (index, field) in dataSource.fields.enumerated() {
        let at = fieldsPath.appending(index)
        if field.id.hasPrefix("$") {
            report(.error, at, "Field id \"\(field.id.string)\" uses the reserved \"$\" prefix")
        }
        if names.contains(field.name) {
            report(.error, at, "Duplicate field name \"\(field.name.string)\"")
        }
        names.insert(field.name)

        let aggregationForKind = field.role == .measure ? field.defaultAggregation : nil
        if field.kind == .continuous
            && !canBeContinuous(field.dataType, aggregation: aggregationForKind)
        {
            report(.error, at, "A \(field.dataType.rawValue) field can't be continuous")
        }
        if field.defaultAggregation == .agg && field.source != "calc" {
            report(.error, at, "Only a calculated field can use the AGG aggregation")
        }
        checkFieldDefinition(workbook, dataSource, field, at, report)
    }

    var inHierarchy = Set<Id>()
    for (index, hierarchy) in dataSource.hierarchies.enumerated() {
        for (levelIndex, level) in hierarchy.levels.enumerated() {
            let at = path.appending("hierarchies").appending(index).appending("levels")
                .appending(levelIndex)
            checkFieldRef(dataSource, level, at, report)
            if inHierarchy.contains(level) {
                report(.error, at, "Field \"\(level.string)\" is in more than one hierarchy")
            }
            inHierarchy.insert(level)
        }
    }

    for (key, filters) in [
        ("extractFilters", dataSource.extractFilters),
        ("dataSourceFilters", dataSource.dataSourceFilters),
    ] {
        for (index, filter) in filters.enumerated() {
            let at = path.appending(key).appending(index)
            let field = checkFieldRef(dataSource, filter.field, at.appending("field"), report)
            checkDateOption(field, filter.date, at, report)
            checkConditionRefs(
                workbook, dataSource, FilterCondition(filter.condition), at.appending("condition"),
                report)
        }
    }
}

private func checkFieldDefinition(
    _ workbook: Workbook, _ dataSource: DataSource, _ field: Field, _ path: JSONPath,
    _ report: Report
) {
    switch field {
    case .group(let group):
        checkFieldRef(dataSource, group.of, path.appending("of"), report)
    case .bin(let bin):
        let base = checkFieldRef(dataSource, bin.of, path.appending("of"), report)
        if let base, base.dataType != .integer && base.dataType != .float {
            report(.error, path.appending("of"), "Only a number field can be binned")
        }
        if case .parameter(let reference) = bin.size {
            checkParameterRef(workbook, reference.parameter, path.appending("size"), report)
        }
    case .set(let set):
        checkFieldRef(dataSource, set.of, path.appending("of"), report)
        checkSetDefinition(workbook, dataSource, set, path.appending("definition"), report)
    case .column, .calc:
        break
    }
}

private func checkSetDefinition(
    _ workbook: Workbook, _ dataSource: DataSource, _ field: SetField, _ at: JSONPath,
    _ report: Report
) {
    switch field.definition {
    case .combined(let combined):
        for (side, id) in [("left", combined.left), ("right", combined.right)] {
            if case .set(let other)? = findField(dataSource, id) {
                if other.of != field.of {
                    report(.error, at.appending(side), "Combined sets must be on the same field")
                }
            } else {
                report(.error, at.appending(side), "\"\(id.string)\" is not a set")
            }
        }
    case .topN(let topN):
        checkFieldRef(dataSource, topN.by, at.appending("by"), report)
        if case .parameter(let reference) = topN.n {
            checkParameterRef(workbook, reference.parameter, at.appending("n"), report)
        }
    case .condition(.compare(let compare)):
        checkFieldRef(
            dataSource, compare.by, at.appending("condition").appending("by"), report)
        if case .parameter(let reference) = compare.value {
            checkParameterRef(
                workbook, reference.parameter, at.appending("condition").appending("value"), report
            )
        }
    case .condition(.formula), .fixed:
        break
    }
}

private func checkDateOption(
    _ field: Field?, _ date: DateOption?, _ path: JSONPath, _ report: Report
) {
    if let field, date != nil, !isDateType(field.dataType) {
        report(
            .error, path.appending("date"),
            "Field \"\(field.id.string)\" is not a date, so it has no date option")
    }
}

/// Fields and parameters named inside a filter condition
private func checkConditionRefs(
    _ workbook: Workbook, _ dataSource: DataSource, _ condition: FilterCondition,
    _ path: JSONPath, _ report: Report
) {
    switch condition {
    case .range(let range):
        for bound in [range.min, range.max] {
            if case .parameter(let reference)? = bound {
                checkParameterRef(workbook, reference.parameter, path, report)
            }
        }
    case .relativeDate(let relative):
        if case .parameter(let reference)? = relative.anchor {
            checkParameterRef(workbook, reference.parameter, path.appending("anchor"), report)
        }
        if relative.mode == .lastN || relative.mode == .nextN, (relative.n ?? 0) == 0 {
            report(.error, path.appending("n"), "Last N and Next N need n")
        }
    case .topN(let topN):
        checkFieldRef(dataSource, topN.by, path.appending("by"), report)
        if case .parameter(let reference) = topN.n {
            checkParameterRef(workbook, reference.parameter, path.appending("n"), report)
        }
    case .compare(let compare):
        checkFieldRef(dataSource, compare.by, path.appending("by"), report)
        if case .parameter(let reference) = compare.value {
            checkParameterRef(workbook, reference.parameter, path.appending("value"), report)
        }
    case .tuples(let tuples):
        for (index, reference) in tuples.fields.enumerated() {
            checkFieldRef(
                dataSource, reference.field, path.appending("fields").appending(index), report)
        }
        for (index, tuple) in tuples.values.enumerated() where tuple.count != tuples.fields.count {
            report(
                .error, path.appending("values").appending(index),
                "Expected \(tuples.fields.count) values, got \(tuple.count)")
        }
    case .list, .special, .wildcard, .formula:
        break
    }
}

// MARK: - Sheets

private func pillPath(_ sheetPath: JSONPath, _ sheet: Sheet, _ location: PillLocation) -> JSONPath {
    switch location {
    case .shelf(let shelf, let index):
        return sheetPath.appending(shelf.rawValue).appending(index)
    case .marks(let layerId, let encoding, let index):
        let layerIndex = sheet.layers.firstIndex { $0.id == layerId } ?? -1
        let base = sheetPath.appending("layers").appending(layerIndex).appending("encodings")
            .appending(encoding.name)
        return encoding.isSingle ? base : base.appending(index)
    }
}

private func sameDimRef(_ reference: DimRef, _ pill: Pill) -> Bool {
    reference.field == pill.field && reference.date == pill.date
}

/// Dimensions in the view, for table calc addressing
private func viewDimensionsOf(_ sheet: Sheet, _ dataSource: DataSource) -> [Pill] {
    sheetPills(sheet).compactMap { located in
        guard let resolved = resolvePill(located.pill, dataSource), resolved.role == .dimension
        else { return nil }
        return resolved.pill
    }
}

private func checkSheet(
    _ workbook: Workbook, _ sheet: Sheet, _ path: JSONPath, _ report: Report
) {
    let located = sheetPills(sheet)
    checkUnique(located.map(\.pill.id), path, "pill", report)
    checkUnique(sheet.layers.map(\.id), path.appending("layers"), "marks layer", report)
    checkUnique(sheet.filters.map(\.id), path.appending("filters"), "filter", report)
    checkUnique(sheet.analytics.map(\.id), path.appending("analytics"), "analytics item", report)

    guard let dataSource = workbook.dataSources.first(where: { $0.id == sheet.dataSourceId })
    else {
        report(
            .error, path.appending("dataSourceId"),
            "Unknown data source \"\(sheet.dataSourceId.string)\"")
        return
    }

    let viewDimensions = viewDimensionsOf(sheet, dataSource)
    let axisPills = sheet.rows + sheet.columns

    for item in located {
        let pill = item.pill
        let at = pillPath(path, sheet, item.location)
        let field = checkFieldRef(dataSource, pill.field, at.appending("field"), report)
        guard let resolved = resolvePill(pill, dataSource) else { continue }

        checkDateOption(field, pill.date, at, report)
        if resolved.kind == .continuous
            && !canBeContinuous(resolved.dataType, aggregation: resolved.aggregation)
        {
            report(.error, at, "A \(resolved.dataType.rawValue) pill can't be continuous")
        }
        if case .marks(_, .single(.shape), _) = item.location, resolved.kind != .discrete {
            report(.error, at, "Shape only takes a discrete pill")
        }
        if case .marks(_, .single(.angle), _) = item.location, resolved.role != .measure {
            report(.error, at, "Angle only takes a measure")
        }
        if case .shelf(.measureValues, _) = item.location,
            resolved.role != .measure || pill.field == GeneratedField.measureValues
        {
            report(.error, at, "Measure Values only holds measures")
        }
        if pill.aggregation == .agg && field?.defaultAggregation != .agg {
            report(
                .error, at.appending("aggregation"),
                "AGG only applies to a calculation that aggregates itself")
        }
        if field?.defaultAggregation == .agg && resolved.role == .measure
            && resolved.aggregation != .agg
        {
            report(
                .error, at.appending("aggregation"),
                "A calculation that aggregates itself can only use AGG")
        }
        if let tableCalc = pill.tableCalc {
            if resolved.role != .measure {
                report(
                    .error, at.appending("tableCalc"),
                    "Table calculations only apply to measures")
            }
            checkAddressing(
                tableCalc.compute, viewDimensions,
                at.appending("tableCalc").appending("compute"), report)
        }
        if pill.sort != nil && resolved.role != .dimension {
            report(.warning, at.appending("sort"), "Only dimension pills are sorted")
        }
        switch pill.sort {
        case .field(let sort)?, .nested(let sort)?:
            checkFieldRef(dataSource, sort.field, at.appending("sort").appending("field"), report)
        default: break
        }
        if pill.dualAxis != nil {
            var previousKind: Kind?
            var onAxis = false
            if case .shelf(let shelf, let index) = item.location,
                shelf == .rows || shelf == .columns
            {
                onAxis = true
                let pills = sheet.pills(on: shelf)
                if index >= 1, index - 1 < pills.count {
                    previousKind = resolvePill(pills[index - 1], dataSource)?.kind
                }
            }
            if !onAxis || previousKind != .continuous || resolved.kind != .continuous {
                report(
                    .error, at.appending("dualAxis"),
                    "Dual axis needs a continuous pill right after another one on Rows or Columns")
            }
        }
    }

    if located.contains(where: { $0.pill.field == GeneratedField.measureValues })
        && sheet.measureValues.isEmpty
    {
        report(
            .warning, path.appending("measureValues"),
            "Measure Values is used but holds no measures")
    }

    // Marks cards: the first is the shared card, the others belong to one axis measure each
    for (index, layer) in sheet.layers.enumerated() {
        let at = path.appending("layers").appending(index)
        if index == 0 && layer.pillId != nil {
            report(
                .error, at.appending("pillId"), "The first Marks card belongs to every measure")
        }
        if index > 0 && layer.pillId == nil {
            report(.error, at.appending("pillId"), "Only the first Marks card can be shared")
        }
        guard let pillId = layer.pillId else { continue }
        let pill = axisPills.first { $0.id == pillId }
        if pill.flatMap({ resolvePill($0, dataSource) })?.kind != .continuous {
            report(
                .error, at.appending("pillId"),
                "\"\(pillId.string)\" is not a continuous pill on Rows or Columns")
        }
    }
    checkUnique(
        sheet.layers.compactMap(\.pillId), path.appending("layers"), "Marks card measure", report)

    for (index, filter) in sheet.filters.enumerated() {
        checkFilter(
            workbook, dataSource, filter, viewDimensions,
            path.appending("filters").appending(index), report)
    }

    for (index, item) in sheet.analytics.enumerated() {
        let at = path.appending("analytics").appending(index)
        checkAnalyticsItem(workbook, dataSource, item, axisPills, at, report)
    }
}

private func checkAnalyticsItem(
    _ workbook: Workbook, _ dataSource: DataSource, _ item: AnalyticsItem, _ axisPills: [Pill],
    _ at: JSONPath, _ report: Report
) {
    var axisPillId: Id?
    var values: [AnalyticsValue] = []
    switch item {
    case .referenceLine(let line):
        axisPillId = line.placement.axisPillId
        values = [line.value]
    case .referenceBand(let band):
        axisPillId = band.placement.axisPillId
        values = [band.from, band.to]
    case .distributionBand(let band):
        axisPillId = band.placement.axisPillId
        if case .percentages(_, let of) = band.distribution { values = [of] }
    case .boxPlot(let box):
        axisPillId = box.placement.axisPillId
    case .trendLine, .forecast, .cluster:
        break
    }
    if let axisPillId {
        let pill = axisPills.first { $0.id == axisPillId }
        if pill.flatMap({ resolvePill($0, dataSource) })?.kind != .continuous {
            report(
                .error, at.appending("axisPillId"),
                "\"\(axisPillId.string)\" is not a continuous pill on Rows or Columns")
        }
    }
    for value in values {
        switch value {
        case .parameter(let parameter): checkParameterRef(workbook, parameter, at, report)
        case .measure(let measure): checkFieldRef(dataSource, measure.field, at, report)
        case .constant: break
        }
    }
    if case .cluster(let cluster) = item {
        for (index, variable) in cluster.variables.enumerated() {
            checkFieldRef(dataSource, variable, at.appending("variables").appending(index), report)
        }
    }
}

/// Specific Dimensions must name dimensions that are in the view
private func checkAddressing(
    _ addressing: Addressing, _ viewDimensions: [Pill], _ path: JSONPath, _ report: Report
) {
    guard case .specific(let specific) = addressing else { return }
    var references: [(DimRef, JSONPath)] = specific.fields.enumerated().map {
        ($1, path.appending("fields").appending($0))
    }
    if let atLevel = specific.atLevel { references.append((atLevel, path.appending("atLevel"))) }
    if let restart = specific.restartEvery {
        references.append((restart, path.appending("restartEvery")))
    }
    for (reference, at) in references
    where !viewDimensions.contains(where: { sameDimRef(reference, $0) }) {
        report(.error, at, "\"\(reference.field.string)\" is not a dimension in the view")
    }
}

private func checkFilter(
    _ workbook: Workbook, _ dataSource: DataSource, _ filter: Filter, _ viewDimensions: [Pill],
    _ path: JSONPath, _ report: Report
) {
    let field = checkFieldRef(dataSource, filter.field, path.appending("field"), report)
    checkDateOption(field, filter.date, path, report)
    checkConditionRefs(workbook, dataSource, filter.condition, path.appending("condition"), report)

    if filter.stage == .measure && filter.aggregation == nil {
        report(.error, path.appending("aggregation"), "A measure filter needs an aggregation")
    }
    if (filter.stage == .context || filter.stage == .dimension) && filter.aggregation != nil {
        report(
            .error, path.appending("aggregation"),
            "An aggregated filter runs at the measure stage")
    }
    if filter.tableCalc != nil && filter.stage != .tableCalc {
        report(
            .error, path.appending("tableCalc"),
            "A filter with a table calc runs at the table calc stage")
    }
    if let tableCalc = filter.tableCalc {
        checkAddressing(
            tableCalc.compute, viewDimensions, path.appending("tableCalc").appending("compute"),
            report)
    }
    if case .tuples(let tuples) = filter.condition, let first = tuples.fields.first {
        if first.field != filter.field || first.date != filter.date {
            report(
                .error, path.appending("condition").appending("fields").appending(0),
                "The first tuple field must be the filter's own field")
        }
    }
    if let origin = filter.origin {
        let exists = workbook.dashboards.contains { dashboard in
            dashboard.actions.contains { $0.id == origin.actionId }
        }
        if !exists {
            report(
                .warning, path.appending("origin"),
                "Filter comes from unknown action \"\(origin.actionId.string)\"")
        }
    }
}

// MARK: - Dashboards

private struct LocatedNode {
    var node: LayoutNode
    var path: JSONPath
}

private func layoutItems(_ node: LayoutNode, _ path: JSONPath) -> [LocatedNode] {
    switch node {
    case .item: return [LocatedNode(node: node, path: path)]
    case .container(let container):
        return [LocatedNode(node: node, path: path)]
            + container.children.enumerated().flatMap { index, child in
                layoutItems(child, path.appending("children").appending(index))
            }
    }
}

private func checkDashboard(
    _ workbook: Workbook, _ dashboard: Dashboard, _ path: JSONPath, _ report: Report
) {
    let nodes =
        layoutItems(dashboard.root, path.appending("root"))
        + dashboard.floating.enumerated().flatMap { index, floating in
            layoutItems(
                floating.node, path.appending("floating").appending(index).appending("node"))
        }
    checkUnique(
        nodes.map(\.node.id) + dashboard.actions.map(\.id), path, "layout node or action", report)

    let sheetIds = workbook.sheets.map(\.id)
    let tabIds = workbook.order
    for located in nodes {
        guard case .item(let layoutItem) = located.node else { continue }
        let at = located.path.appending("item")
        switch layoutItem.item {
        case .sheet(let item):
            _ = sheetOf(workbook, item.sheetId, at, report)
        case .legend(let item):
            if let sheet = sheetOf(workbook, item.sheetId, at, report), let layerId = item.layerId,
                !sheet.layers.contains(where: { $0.id == layerId })
            {
                report(
                    .error, at.appending("layerId"), "Unknown marks layer \"\(layerId.string)\"")
            }
        case .filterCard(let item):
            if let sheet = sheetOf(workbook, item.sheetId, at, report),
                !sheet.filters.contains(where: { $0.id == item.filterId })
            {
                report(
                    .error, at.appending("filterId"),
                    "Unknown filter \"\(item.filterId.string)\" on \"\(sheet.id.string)\"")
            }
        case .parameterControl(let item):
            if !workbook.parameters.contains(where: { $0.id == item.parameterId }) {
                report(
                    .error, at.appending("parameterId"),
                    "Unknown parameter \"\(item.parameterId.string)\"")
            }
        case .navigation(let target, _):
            if !tabIds.contains(target) {
                report(
                    .error, at.appending("target"),
                    "Unknown sheet, dashboard or story \"\(target.string)\"")
            }
        case .text, .image, .webPage, .blank:
            break
        }
    }

    func dataSourcesOf(_ ids: [Id]) -> [DataSource] {
        workbook.sheets.filter { ids.contains($0.id) }
            .compactMap { sheet in workbook.dataSources.first { $0.id == sheet.dataSourceId } }
    }
    func existsIn(_ dataSources: [DataSource], _ fieldId: Id) -> Bool {
        isGeneratedField(fieldId) || dataSources.contains { findField($0, fieldId) != nil }
    }

    for (index, action) in dashboard.actions.enumerated() {
        let at = path.appending("actions").appending(index)
        for (sourceIndex, id) in action.base.sources.enumerated() where !sheetIds.contains(id) {
            report(
                .error, at.appending("sources").appending(sourceIndex),
                "Unknown sheet \"\(id.string)\"")
        }
        let sources = dataSourcesOf(action.base.sources)

        func checkTargets(_ targets: [Id]) -> [DataSource] {
            for (targetIndex, id) in targets.enumerated() where !sheetIds.contains(id) {
                report(
                    .error, at.appending("targets").appending(targetIndex),
                    "Unknown sheet \"\(id.string)\"")
            }
            return dataSourcesOf(targets)
        }

        switch action {
        case .filter(let filter):
            let targets = checkTargets(filter.targets)
            if case .selected(let pairs) = filter.fields {
                for (pairIndex, pair) in pairs.enumerated() {
                    let pairPath = at.appending("fields").appending("pairs").appending(pairIndex)
                    if !existsIn(sources, pair.source) {
                        report(
                            .error, pairPath.appending("source"),
                            "Unknown field \"\(pair.source.string)\"")
                    }
                    if !existsIn(targets, pair.target) {
                        report(
                            .error, pairPath.appending("target"),
                            "Unknown field \"\(pair.target.string)\"")
                    }
                }
            }
            if let targetDashboard = filter.targetDashboard,
                !workbook.dashboards.contains(where: { $0.id == targetDashboard })
            {
                report(
                    .error, at.appending("targetDashboard"),
                    "Unknown dashboard \"\(targetDashboard.string)\"")
            }
        case .highlight(let highlight):
            _ = checkTargets(highlight.targets)
            if case .selected(let fields) = highlight.fields {
                for (fieldIndex, fieldId) in fields.enumerated() where !existsIn(sources, fieldId) {
                    report(
                        .error, at.appending("fields").appending("fields").appending(fieldIndex),
                        "Unknown field \"\(fieldId.string)\"")
                }
            }
        case .parameter(let parameter):
            if !workbook.parameters.contains(where: { $0.id == parameter.parameterId }) {
                report(
                    .error, at.appending("parameterId"),
                    "Unknown parameter \"\(parameter.parameterId.string)\"")
            }
            if !existsIn(sources, parameter.field) {
                report(
                    .error, at.appending("field"), "Unknown field \"\(parameter.field.string)\"")
            }
        case .set(let set):
            let isSet = sources.contains { dataSource in
                if case .set? = findField(dataSource, set.setField) { return true }
                return false
            }
            if !isSet {
                report(.error, at.appending("setField"), "\"\(set.setField.string)\" is not a set")
            }
        case .goToSheet(let goTo):
            if !tabIds.contains(goTo.target) {
                report(
                    .error, at.appending("target"),
                    "Unknown sheet, dashboard or story \"\(goTo.target.string)\"")
            }
        case .url(let url):
            if case .webPage(let itemId) = url.target {
                var isWebPage = false
                if let match = nodes.first(where: { $0.node.id == itemId }),
                    case .item(let layoutItem) = match.node, case .webPage = layoutItem.item
                {
                    isWebPage = true
                }
                if !isWebPage {
                    report(
                        .error, at.appending("target").appending("itemId"),
                        "\"\(itemId.string)\" is not a web page tile")
                }
            }
        }
    }
}

/// The sheet a dashboard item shows, or a report that there is none
private func sheetOf(_ workbook: Workbook, _ sheetId: Id, _ at: JSONPath, _ report: Report)
    -> Sheet?
{
    guard let sheet = workbook.sheets.first(where: { $0.id == sheetId }) else {
        report(.error, at.appending("sheetId"), "Unknown sheet \"\(sheetId.string)\"")
        return nil
    }
    return sheet
}

// MARK: - Stories

private func checkStory(
    _ workbook: Workbook, _ story: Story, _ path: JSONPath, _ report: Report
) {
    checkUnique(story.points.map(\.id), path.appending("points"), "story point", report)
    let stories = Set((workbook.stories ?? []).map(\.id))
    let shows = Set(workbook.sheets.map(\.id) + workbook.dashboards.map(\.id))
    for (index, point) in story.points.enumerated() {
        let at = path.appending("points").appending(index)
        checkPointState(workbook, point.state, at.appending("state"), report)
        if shows.contains(point.target) { continue }
        if stories.contains(point.target) {
            report(
                .error, at.appending("target"),
                "A story point can't show a story (\"\(point.target.string)\")")
        } else {
            // Deleting a sheet keeps the points that showed it, so the author sees what's
            // missing instead of losing the caption and state without a word
            report(
                .warning, at.appending("target"),
                "Story point shows \"\(point.target.string)\", which is gone")
        }
    }
}

/// `Object.entries` order: keys that look like array indexes first, in numeric order, then the rest as written
private func entriesInScriptOrder<Value: Hashable & Sendable>(_ record: OrderedRecord<Value>)
    -> [(key: JSString, value: Value)]
{
    let entries = record.entries.map { (key: $0.key, value: $0.value) }
    let indexed = entries.filter { CanonicalJSON.arrayIndex($0.key) != nil }
        .sorted { CanonicalJSON.arrayIndex($0.key)! < CanonicalJSON.arrayIndex($1.key)! }
    return indexed + entries.filter { CanonicalJSON.arrayIndex($0.key) == nil }
}

/// A point's state is checked like the workbook parts it overrides, but its problems are
/// warnings: showing the point only skips what doesn't fit. Keys for sheets, parameters or set
/// fields that are gone are skipped when the point shows, so they aren't reported.
private func checkPointState(
    _ workbook: Workbook, _ state: PointState, _ path: JSONPath, _ report: Report
) {
    withoutActuallyEscaping(report) { report in
        let warn: Report = { _, at, message in report(.warning, at, message) }
        checkPointState(workbook, state, path, warn: warn)
    }
}

private func checkPointState(
    _ workbook: Workbook, _ state: PointState, _ path: JSONPath, warn: Report
) {

    for (sheetId, patch) in entriesInScriptOrder(state.filters) {
        guard let sheet = workbook.sheets.first(where: { $0.id == sheetId }),
            let dataSource = workbook.dataSources.first(where: { $0.id == sheet.dataSourceId })
        else { continue }
        let viewDimensions = viewDimensionsOf(sheet, dataSource)
        for (index, filter) in patch.set.enumerated() {
            checkFilter(
                workbook, dataSource, filter, viewDimensions,
                path.appending("filters").appending(sheetId).appending("set").appending(index),
                warn)
        }
    }

    for (parameterId, value) in entriesInScriptOrder(state.parameters) {
        if let parameter = workbook.parameters.first(where: { $0.id == parameterId }),
            !valueFitsType(value, parameter.dataType)
        {
            warn(
                .error, path.appending("parameters").appending(parameterId),
                "Value doesn't match the parameter's type \(parameter.dataType.rawValue)")
        }
    }

    for (dataSourceId, definitions) in entriesInScriptOrder(state.sets) {
        guard let dataSource = workbook.dataSources.first(where: { $0.id == dataSourceId })
        else { continue }
        for (fieldId, definition) in entriesInScriptOrder(definitions) {
            guard case .set(var set)? = findField(dataSource, fieldId) else { continue }
            set.definition = definition
            checkFieldDefinition(
                workbook, dataSource, .set(set),
                path.appending("sets").appending(dataSourceId).appending(fieldId), warn)
        }
    }
}

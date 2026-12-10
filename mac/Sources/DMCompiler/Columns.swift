import DMCalc
import DMCore
import DMSpec

// Turns pills into the columns of the marks query: a SQL expression per field, captions, and one
// shared column for pills that ask for the same thing (port of src/compiler/columns.ts).
//
// Calculated fields go through the calc compiler (DMCalc/SQL, #98). Groups and sets need #108 and
// are reported as "not supported yet", so a view never shows numbers that were silently left out.
// Bins with a typed or parameter size are the one other derived kind compiled here: their SQL is
// a single expression.

/// One step of a diagnostic's path: a key or an index, like `["rows", 0]`
public enum PathStep: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral {
    case key(String)
    case index(Int)

    public init(stringLiteral value: String) { self = .key(value) }
    public init(integerLiteral value: Int) { self = .index(value) }
}

/// `path("rows", 0)` is the diagnostic path `rows[0]`
public func path(_ steps: PathStep...) -> JSONPath {
    path(steps)
}

public func path(_ steps: [PathStep]) -> JSONPath {
    JSONPath(
        steps.map { step in
            switch step {
            case .key(let key): .key(JSString(key))
            case .index(let index): .index(index)
            }
        })
}

extension JSONPath {
    func appending(_ steps: PathStep...) -> JSONPath {
        var result = self
        for step in steps {
            switch step {
            case .key(let key): result = result.appending(key)
            case .index(let index): result = result.appending(index)
            }
        }
        return result
    }
}

/// Collects what `compile` finds wrong. A reference type on purpose: every stage reports into the
/// same list while it walks the sheet, in order.
public final class Report {
    public private(set) var diagnostics: [Diagnostic] = []

    public init() {}

    public func error(_ path: JSONPath, _ message: String) {
        diagnostics.append(Diagnostic(severity: .error, message: message, path: path))
    }

    public func warning(_ path: JSONPath, _ message: String) {
        diagnostics.append(Diagnostic(severity: .warning, message: message, path: path))
    }

    public var hasErrors: Bool { diagnostics.contains { $0.severity == .error } }
}

/// A number typed in the spec, or the current value of the parameter it points at
/// (port of `resolveNumber`, src/calc/params/parameters.ts)
func resolveNumber(_ value: ParameterOr<Double>, _ parameters: [Parameter]) -> Result<
    Double, SqlError
> {
    switch value {
    case .value(let number):
        return .success(number)
    case .parameter(let reference):
        guard let parameter = parameters.first(where: { $0.id == reference.parameter }) else {
            return .failure(SqlError("Parameter \"\(reference.parameter.string)\" doesn't exist"))
        }
        guard case .number(let number) = parameter.value, number.isFinite else {
            return .failure(
                SqlError("Parameter \"\(parameter.name.string)\" doesn't hold a number"))
        }
        return .success(number)
    }
}

/// The SQL expression for one row's value of a field. The data source view `dsv_<id>` exposes
/// every column field by its id, already cast to the field's data type.
func fieldSql(
    _ field: Field, _ dataSource: DataSource, path: JSONPath, report: Report,
    seen: [Id] = [], parameters: [Parameter] = []
) -> String? {
    switch field {
    case .column:
        return quoteId(field.id)

    // Equal-width buckets: FLOOR(x / size) * size, the size typed or from a parameter
    case .bin(let bin):
        let size: Double
        switch resolveNumber(bin.size, parameters) {
        case .failure(let error):
            report.error(path, "Bin \"\(field.name.string)\": \(error.message)")
            return nil
        case .success(let value):
            size = value
        }
        guard size > 0 else {
            report.error(
                path,
                "Bin \"\(field.name.string)\" needs a size above 0 (it is \(jsString(size)))")
            return nil
        }
        guard let of = findField(dataSource, bin.of), !seen.contains(field.id) else {
            report.error(path, "Bin \"\(field.name.string)\" points at a missing field")
            return nil
        }
        guard
            let inner = fieldSql(
                of, dataSource, path: path, report: report, seen: seen + [field.id],
                parameters: parameters)
        else { return nil }
        return try? binSql(inner, size: size)

    // Row-level calcs are columns of the `rows` stage, by id (addRowCalcs). Aggregate calcs only
    // exist per mark, so they are read through ColumnSet's AGG.
    case .calc(let calc):
        switch compileCalc(calc, dataSource, parameters) {
        case .failed(let diagnostics):
            reportCalc(calc, diagnostics, path, report)
            return nil
        case .ok(_, _, let level):
            if level == .aggregate {
                report.error(
                    path, "\"\(field.name.string)\" aggregates itself, so it can only be AGG")
                return nil
            }
            return quoteId(field.id)
        }
    case .group:
        report.error(path, "Group \"\(field.name.string)\" is not supported yet")
        return nil
    case .set:
        report.error(path, "Set \"\(field.name.string)\" is not supported yet")
        return nil
    }
}

/// What a calc can read (DMCalc/SQL, #98). Other fields it reads go through `fieldSql`, so bins
/// work inside calcs too.
func calcScope(_ dataSource: DataSource, _ parameters: [Parameter]) -> SqlScope {
    SqlScope(
        fields: dataSource.fields, parameters: parameters, weekStart: dataSource.weekStart,
        dataSourceName: dataSource.name,
        readField: { inner in
            // A bin of a calc reads the calc's column from the rows stage, which isn't there yet
            // while the rows stage itself is being computed
            var of: Field? = inner
            var chain: [Id] = []
            while case .bin(let bin)? = of, !chain.contains(bin.base.id) {
                chain.append(bin.base.id)
                of = findField(dataSource, bin.of)
            }
            if case .calc? = of {
                return .failure(
                    CalcSqlError(
                        "[\(inner.name.string)] is a bin of a calculation, not supported here yet.")
                )
            }
            let report = Report()
            guard
                let sql = fieldSql(
                    inner, dataSource, path: JSONPath(), report: report, parameters: parameters)
            else {
                return .failure(
                    CalcSqlError(
                        report.diagnostics.first?.message ?? "Can't read [\(inner.name.string)]."))
            }
            return .success(sql)
        },
        // The columns an LOD expression reads are joined in by #107. Until then a calc with one
        // is an error, not a query that names a column nothing makes.
        translate: { expr, _ in
            if case .lod = expr.kind {
                throw CalcSqlError(
                    "Level of detail expressions are not supported yet", at: expr.span)
            }
            return nil
        })
}

/// A calculated field as SQL
func compileCalc(_ field: CalcField, _ dataSource: DataSource, _ parameters: [Parameter])
    -> SqlResult
{
    calcFieldToSql(field, calcScope(dataSource, parameters))
}

private func reportCalc(
    _ field: CalcField, _ diagnostics: [CalcDiagnostic], _ path: JSONPath, _ report: Report
) {
    for diagnostic in diagnostics {
        report.error(path, "\"\(field.base.name.string)\": \(diagnostic.message)")
    }
}

private func dateCaption(_ date: DateOption) -> String? {
    switch date {
    case .exact: nil
    case .part(let part): part.rawValue.uppercased()
    case .trunc(let level): level.rawValue.uppercased()
    }
}

private func aggregationCaption(_ aggregation: Aggregation) -> String {
    switch aggregation {
    case .count: "CNT"
    case .countd: "CNTD"
    default: aggregation.rawValue.uppercased()
    }
}

/// The text on a pill: "Region", "YEAR(Order Date)", "SUM(Sales)", "CNT(Sales)"
public func pillCaption(_ resolved: ResolvedPill, aggregate: Bool = true) -> String {
    if resolved.pill.field == GeneratedField.measureNames { return "Measure Names" }
    if resolved.pill.field == GeneratedField.measureValues { return "Measure Values" }

    var caption = (resolved.field?.name ?? resolved.pill.field).string
    if let date = resolved.pill.date, let label = dateCaption(date) {
        caption = "\(label)(\(caption))"
    }
    if resolved.role == .measure, let aggregation = resolved.aggregation, aggregate {
        caption = "\(aggregationCaption(aggregation))(\(caption))"
    }
    return caption
}

/// Applies a pill's date option to a date field's expression
private func withDate(
    _ expr: String, _ date: DateOption?, _ dataType: DataType, _ weekStart: WeekStart
) -> (sql: String, dataType: DataType) {
    guard let date, isDateType(dataType) else { return (expr, dataType) }
    switch date {
    case .exact: return (expr, dataType)
    case .part(let part): return (datePartSql(part, expr, weekStart: weekStart), .integer)
    case .trunc(let level):
        return (dateTruncSql(level, expr, dataType: dataType, weekStart: weekStart), dataType)
    }
}

private func dateKey(_ date: DateOption?) -> String {
    switch date {
    case .part(let part): "part:\(part.rawValue)"
    case .trunc(let level): "trunc:\(level.rawValue)"
    case .exact, nil: "exact"
    }
}

/// What a pill needs from the query
public struct ColumnRequest: Sendable {
    public var role: Role
    /// `nil` for a dimension, or a measure when measures are disaggregated
    public var aggregation: Aggregation?

    public init(role: Role, aggregation: Aggregation? = nil) {
        self.role = role
        self.aggregation = aggregation
    }
}

/// The columns of one query. `add` returns the existing column when another pill already asked
/// for the same field, date option and aggregation.
final class ColumnSet {
    private struct Key: Hashable {
        var role: Role
        var field: Id
        var date: String
        var aggregation: Aggregation?
    }

    private(set) var columns: [QueryColumn] = []
    private var indexByKey: [Key: Int] = [:]
    private var dimensionCount = 0
    private var measureCount = 0

    private let dataSource: DataSource
    private let report: Report
    private let parameters: [Parameter]

    init(dataSource: DataSource, report: Report, parameters: [Parameter] = []) {
        self.dataSource = dataSource
        self.report = report
        self.parameters = parameters
    }

    func add(_ resolved: ResolvedPill, _ request: ColumnRequest, path: JSONPath) -> QueryColumn? {
        guard let field = resolved.field else { return nil }

        let aggregation = request.aggregation
        let key = Key(
            role: request.role, field: field.id, date: dateKey(resolved.pill.date),
            aggregation: aggregation)
        if let existing = indexByKey[key] {
            if !columns[existing].pills.contains(resolved.pill.id) {
                columns[existing].pills.append(resolved.pill.id)
            }
            return columns[existing]
        }

        var sql: String
        var dataType: DataType
        if aggregation == .agg {
            // An aggregate calc is compiled inline, at the view's level of detail
            let notOwnCalc = "\"\(field.name.string)\" can only be aggregated by its own calc"
            guard case .calc(let calc) = field else {
                report.error(path, notOwnCalc)
                return nil
            }
            switch compileCalc(calc, dataSource, parameters) {
            case .failed(let diagnostics):
                reportCalc(calc, diagnostics, path, report)
                return nil
            case .ok(let calcSql, let calcType, let level):
                guard level == .aggregate else {
                    report.error(path, notOwnCalc)
                    return nil
                }
                sql = calcSql
                // The checker's `null` and `unknown` aren't column types
                dataType = DataType(rawValue: calcType.rawValue) ?? field.dataType
            }
        } else {
            guard
                let base = fieldSql(
                    field, dataSource, path: path, report: report, parameters: parameters)
            else { return nil }
            let value = withDate(base, resolved.pill.date, field.dataType, dataSource.weekStart)
            sql = value.sql
            dataType = value.dataType
            // A set as a dimension draws In and Out headers (#108): sets are not compiled yet,
            // so `fieldSql` has already reported them.
        }

        if let aggregation, aggregation != .agg {
            if !aggregationFits(aggregation, dataType) {
                report.error(path, "Can't use \(aggregation.rawValue) on \"\(field.name.string)\"")
                return nil
            }
            sql = aggregateSql(aggregation, sql, dataType: dataType)
            dataType = aggregateType(aggregation, dataType)
        }

        let name: String
        if request.role == .dimension {
            name = "d\(dimensionCount)"
            dimensionCount += 1
        } else {
            name = "m\(measureCount)"
            measureCount += 1
        }
        let column = QueryColumn(
            name: name, role: request.role, sql: sql, field: field.id,
            date: resolved.pill.date, aggregation: aggregation, dataType: dataType,
            caption: pillCaption(resolved, aggregate: aggregation != nil),
            pills: [resolved.pill.id])

        indexByKey[key] = columns.count
        columns.append(column)
        return column
    }
}

/// `resolvePill`, with an error when the pill's field is gone
func resolveOrReport(_ pill: Pill, _ dataSource: DataSource, path: JSONPath, report: Report)
    -> ResolvedPill?
{
    let resolved = resolvePill(pill, dataSource)
    if resolved == nil { report.error(path, "Field \"\(pill.field.string)\" doesn't exist") }
    return resolved
}

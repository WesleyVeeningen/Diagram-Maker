import DMCore
import DMShowMe
import DMSpec

// The compiler's public shapes (port of src/compiler/types.ts). `compile()` turns a sheet into a
// `QueryPlan` (SQL plus how to read it back) and a `PaneLayout` (the structure of the pane
// grid). `assemble()` then fills that structure with the rows the SQL returned.

// MARK: - Table algebra (vizql.md §4)

/// O = ordinal (discrete, headers), Q = quantitative (continuous, axis)
public enum AlgebraType: String, Hashable, Sendable {
    case ordinal = "O"
    case quantitative = "Q"
}

public enum AlgebraOperator: String, Hashable, Sendable {
    /// Only the combinations in the data
    case nest
    /// Every combination
    case cross
    /// One after the other
    case concat
    /// A dual axis (Polaris z): one pane for both
    case layer
}

public indirect enum AlgebraExpr: Hashable, Sendable {
    case empty
    case field(pill: Id, type: AlgebraType, caption: String)
    case combined(AlgebraOperator, [AlgebraExpr])
}

// MARK: - Query plan

/// One column of the marks query, named "d0", "d1", ... for dimensions and "m0", ... for
/// measures. Two pills that ask for the same thing (SUM(Sales) on Rows and on Label) share one
/// column.
public struct QueryColumn: Hashable, Sendable {
    public var name: String
    public var role: Role
    /// The SELECT expression, already aggregated for measures
    public var sql: String
    public var field: FieldId
    public var date: DateOption?
    /// Only for measures. `nil` when measures are disaggregated.
    public var aggregation: Aggregation?
    /// Type of the values the column returns
    public var dataType: DataType
    /// Display caption, like "SUM(Sales)" or "YEAR(Order Date)"
    public var caption: String
    /// Every pill that reads this column
    public var pills: [Id]
}

/// Generated columns that only exist after the Measure Values unpivot (`assemble`)
public let measureNamesColumn = "$measure_names"
public let measureValuesColumn = "$measure_values"

public struct MeasureValuesMember: Hashable, Sendable {
    public var pill: Id
    public var column: String
    public var caption: String
}

/// Steps that run on the query result, in this order (architecture.md §6 steps 8-9). Table
/// calcs (#106) add their own case when they land.
public enum PostStep: Hashable, Sendable {
    /// One row per measure: Measure Names says which, Measure Values holds the value
    case unpivotMeasureValues(measures: [MeasureValuesMember])
    /// Step 8: grand totals, subtotals and analytics totals (Totals.swift). `assemble` skips it:
    /// DMRender/Analytics places the total rows in the grid.
    case totals(TotalsStep)
    /// Step 9: hide the marks whose value in `column` fails the test. Never recomputes step 8.
    case tableCalcFilter(filter: Id, column: String, keep: MarkTest)
}

public struct QueryPlan: Hashable, Sendable {
    /// Columns and Rows as table algebra
    public var x: AlgebraExpr
    public var y: AlgebraExpr
    /// The dimension columns the query groups by (the view's level of detail)
    public var lod: [String]
    public var columns: [QueryColumn]
    public var post: [PostStep]
}

// MARK: - Pane layout: the structure of the grid, before any data

public enum HeaderJoin: String, Hashable, Sendable {
    /// Keeps only combinations in the data
    case nest
    /// Pads every combination (Show Empty Rows/Columns)
    case cross
}

/// One discrete field that draws headers (or splits pages)
public struct HeaderLevel: Hashable, Sendable {
    public var pill: Id
    /// Result column holding the header values
    public var column: String
    public var caption: String
    public var join: HeaderJoin
    public var direction: SortDirection
    /// Manual sort: these members first, in this order, the rest after them ascending
    public var order: [Scalar]?
    /// Sort by field: the result column with each member's sort value. Nested sorts look the
    /// value up per outer header, so each pane sorts on its own.
    public var sortColumn: String?
    public var sortNested: Bool?
    /// A fixed list of members in display order, instead of the values in the data. Measure
    /// Names uses it: its members are the Measure Values pills.
    public var members: [Scalar]?
}

/// A continuous pill that draws an axis
public struct AxisPill: Hashable, Sendable {
    public var pill: Id
    public var column: String
    public var caption: String
    /// The Marks card (layer) that draws this measure
    public var layer: Id
    /// Aggregated measures include zero in their axis by default, dimensions don't
    public var includeZero: Bool
}

/// One row (or column) of panes per header tuple and slot. Concatenated measures each get a slot.
/// A dual axis puts two pills in one slot.
public struct AxisSlot: Hashable, Sendable {
    public var pills: [AxisPill]
    /// Dual axis only: both axes share one range
    public var synchronized: Bool
}

public struct ShelfLayout: Hashable, Sendable {
    /// Printable algebra, like "Region × SUM(Sales)"
    public var algebra: String
    public var headers: [HeaderLevel]
    public var axes: [AxisSlot]
}

public struct EncodingRef: Hashable, Sendable {
    public var pill: Id
    public var column: String
    public var caption: String
    public var kind: Kind
}

public struct LayerEncodings: Hashable, Sendable {
    public var color: EncodingRef?
    public var size: EncodingRef?
    public var shape: EncodingRef?
    public var path: EncodingRef?
    public var angle: EncodingRef?
    public var label: [EncodingRef] = []
    public var detail: [EncodingRef] = []
    public var tooltip: [EncodingRef] = []
}

public struct LayerLayout: Hashable, Sendable {
    public var id: Id
    public var markType: ResolvedMarkType
    /// True when the spec said Automatic and `markType` was picked by the rule
    public var automatic: Bool
    public var stacked: Bool
    public var encodings: LayerEncodings
}

public struct PaneLayout: Hashable, Sendable {
    public var columns: ShelfLayout
    public var rows: ShelfLayout
    /// Pages split the result into one grid per member (a hidden third axis)
    public var pages: [HeaderLevel]
    public var layers: [LayerLayout]
    /// Set when Measure Names or Measure Values is in the view
    public var measureValues: [MeasureValuesMember]?
}

// MARK: - compile()

public struct CompileOptions: Sendable {
    /// DuckDB relation to read from. Defaults to the data source view "dsv_<id>".
    public var source: String?
    /// Today, as an ISO date or datetime, for relative date filters. Passed in, so compile stays
    /// pure and tests don't depend on the clock.
    public var now: String?
    /// The workbook's parameters: calcs read their current values as constants, and filters
    /// read them for Top N, range bounds and anchors
    public var parameters: [Parameter]

    public init(source: String? = nil, now: String? = nil, parameters: [Parameter] = []) {
        self.source = source
        self.now = now
        self.parameters = parameters
    }
}

public struct CompiledView: Sendable {
    /// `nil` when the sheet has nothing to query (no pills at all)
    public var sql: String?
    public var paneLayout: PaneLayout
    public var plan: QueryPlan
    /// Warnings only. Errors make the result a failure.
    public var diagnostics: [Diagnostic]
}

public enum CompileResult: Sendable {
    case ok(CompiledView)
    case failed(diagnostics: [Diagnostic])

    public var diagnostics: [Diagnostic] {
        switch self {
        case .ok(let view): view.diagnostics
        case .failed(let diagnostics): diagnostics
        }
    }

    public var view: CompiledView? {
        if case .ok(let view) = self { return view }
        return nil
    }
}

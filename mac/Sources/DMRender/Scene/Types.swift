import DMCore
import DMSpec
import Foundation

// Types for the renderer: what it takes in (pane layout, rows, encoding, theme) and the scene
// it hands to a backend. A port of src/render/types.ts, with the scene's marks columnar
// (docs/mac/architecture.md §7.2): a chart of a million marks is a few arrays, not a million
// nodes.

// MARK: Compiler output

public typealias AxisId = String

/// One cell value of a query result row, keyed by column. One row is one mark.
public typealias Row = [String: Scalar]

/// One header in the nested row or column header tree, outer to inner. The leaves, in order,
/// are the pane rows (for row headers) or pane columns (for column headers).
public struct HeaderNode: Hashable, Sendable {
    public var field: String
    public var value: Scalar
    /// Display text. Falls back to the formatted value.
    public var label: String?
    /// Leaves only: pane lines this header covers. Concatenated measures give each header tuple
    /// one line per axis (Region × (Sales + Profit)). Defaults to 1.
    public var span: Int?
    public var children: [HeaderNode]

    public init(
        field: String, value: Scalar, label: String? = nil, span: Int? = nil,
        children: [HeaderNode] = []
    ) {
        self.field = field
        self.value = value
        self.label = label
        self.span = span
        self.children = children
    }
}

public struct Axis: Hashable, Sendable {
    public enum Orientation: String, Hashable, Sendable { case x, y }
    public enum SharedBy: String, Hashable, Sendable { case column, row, pane }
    /// Numbers for a quantitative axis, ISO date strings for a time axis.
    public enum Domain: Hashable, Sendable {
        case numbers(Double, Double)
        case dates(String, String)
    }

    public var id: AxisId
    public var field: String
    public var orientation: Orientation
    public var domain: Domain
    public var sharedBy: SharedBy

    public init(
        id: AxisId, field: String, orientation: Orientation, domain: Domain, sharedBy: SharedBy
    ) {
        self.id = id
        self.field = field
        self.orientation = orientation
        self.domain = domain
        self.sharedBy = sharedBy
    }
}

public struct Pane: Hashable, Sendable {
    public var row: Int
    public var col: Int
    /// Indices into the rows array: one row is one mark.
    public var marks: [UInt32]
    public var xAxis: AxisId?
    public var yAxis: AxisId?
    public var layer: Int

    public init(
        row: Int, col: Int, marks: [UInt32], xAxis: AxisId? = nil, yAxis: AxisId? = nil,
        layer: Int = 0
    ) {
        self.row = row
        self.col = col
        self.marks = marks
        self.xAxis = xAxis
        self.yAxis = yAxis
        self.layer = layer
    }
}

public struct PaneLayout: Hashable, Sendable {
    public var rowHeaders: [HeaderNode]
    public var colHeaders: [HeaderNode]
    public var panes: [Pane]
    public var axes: [Axis]

    public init(
        rowHeaders: [HeaderNode] = [], colHeaders: [HeaderNode] = [], panes: [Pane] = [],
        axes: [Axis] = []
    ) {
        self.rowHeaders = rowHeaders
        self.colHeaders = colHeaders
        self.panes = panes
        self.axes = axes
    }
}

// MARK: Renderer input

/// Mark types the renderer draws. `auto` is resolved by the compiler before it gets here.
public enum RenderMarkType: String, Hashable, Sendable, CaseIterable {
    case bar, line, area, circle, square, text, shape
}

/// How a value is written: a d3-format specifier, a preset, or a d3-time-format specifier
/// (UTC). `integer` writes a number with no thousands separator, for date parts: 2023, not 2,023.
public enum ValueFormat: Hashable, Sendable {
    case number, integer, compact, currency, percent, date, month, year
    case d3(String)
    case time(String)
}

public struct FieldInfo: Hashable, Sendable {
    public var label: String?
    public var format: ValueFormat?

    public init(label: String? = nil, format: ValueFormat? = nil) {
        self.label = label
        self.format = format
    }
}

public struct ColorEncoding: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable { case discrete, continuous }
    public enum Scheme: String, Hashable, Sendable { case sequential, diverging }

    public var field: String
    public var type: Kind
    /// Discrete: member order, which fixes each member's slot. Defaults to sorted values.
    public var domain: [Scalar]?
    /// Continuous: defaults to diverging when the values cross zero, else sequential.
    public var scheme: Scheme?

    public init(field: String, type: Kind, domain: [Scalar]? = nil, scheme: Scheme? = nil) {
        self.field = field
        self.type = type
        self.domain = domain
        self.scheme = scheme
    }
}

public struct SizeEncoding: Hashable, Sendable {
    public var field: String
    public var type: ColorEncoding.Kind?
    public var domain: [Scalar]?

    public init(field: String, type: ColorEncoding.Kind? = nil, domain: [Scalar]? = nil) {
        self.field = field
        self.type = type
        self.domain = domain
    }
}

public struct ShapeEncoding: Hashable, Sendable {
    public var field: String
    public var domain: [Scalar]?

    public init(field: String, domain: [Scalar]? = nil) {
        self.field = field
        self.domain = domain
    }
}

/// The visual encoding for one Marks card layer
public struct RenderEncoding: Hashable, Sendable {
    public var markType: RenderMarkType
    public var color: ColorEncoding?
    public var size: SizeEncoding?
    /// Discrete field mapped to a glyph (shape marks)
    public var shape: ShapeEncoding?
    /// Text shown on the mark. For text marks this is the mark.
    public var label: [String]
    /// Discrete fields that split marks without encoding them
    public var detail: [String]
    /// Extra fields for the tooltip. Axis and encoded fields are always listed.
    public var tooltip: [String]
    /// Order in which line and area points join. Defaults to the x position.
    public var path: String?
    /// Stack bars and areas. Defaults to on for bar and area.
    public var stack: Bool?
    public enum BarAxis: String, Hashable, Sendable { case x, y }
    /// Which axis a bar grows along when a pane has both. Defaults to y.
    public var barAxis: BarAxis?
    /// Fields whose values form a mark's key. Defaults to every header field plus the discrete
    /// color, shape and detail fields.
    public var key: [String]?
    /// Labels and formats per field
    public var fields: [String: FieldInfo]

    public init(
        markType: RenderMarkType, color: ColorEncoding? = nil, size: SizeEncoding? = nil,
        shape: ShapeEncoding? = nil, label: [String] = [], detail: [String] = [],
        tooltip: [String] = [], path: String? = nil, stack: Bool? = nil, barAxis: BarAxis? = nil,
        key: [String]? = nil, fields: [String: FieldInfo] = [:]
    ) {
        self.markType = markType
        self.color = color
        self.size = size
        self.shape = shape
        self.label = label
        self.detail = detail
        self.tooltip = tooltip
        self.path = path
        self.stack = stack
        self.barAxis = barAxis
        self.key = key
        self.fields = fields
    }
}

/// Raw colours and fonts. The app builds this from the design tokens; DMRender never reads them.
public struct ChartTheme: Hashable, Sendable {
    public enum Mode: String, Hashable, Sendable { case light, dark }
    public struct SeriesCap: Hashable, Sendable {
        public var adjacent: Int
        public var allPairs: Int

        public init(adjacent: Int, allPairs: Int) {
            self.adjacent = adjacent
            self.allPairs = allPairs
        }
    }
    public struct Diverging: Hashable, Sendable {
        /// Strongest first
        public var negative: [String]
        public var midpoint: String
        /// Weakest first
        public var positive: [String]

        public init(negative: [String], midpoint: String, positive: [String]) {
            self.negative = negative
            self.midpoint = midpoint
            self.positive = positive
        }
    }
    public struct FontSizes: Hashable, Sendable {
        public var xs: Double
        public var sm: Double
        public var md: Double

        public init(xs: Double, sm: Double, md: Double) {
            self.xs = xs
            self.sm = sm
            self.md = md
        }
    }

    public var mode: Mode
    /// Categorical slots in fixed order
    public var categorical: [String]
    /// Colour for the folded "Other" bucket
    public var other: String
    /// Series caps: `adjacent` for bars, lines, areas; `allPairs` for the rest
    public var seriesCap: SeriesCap
    /// Light to dark. Reversed in dark mode.
    public var sequential: [String]
    public var diverging: Diverging
    public var surface: String
    public var raised: String
    public var ink: String
    public var ink2: String
    public var ink3: String
    public var grid: String
    public var axis: String
    public var rule: String
    public var radius: Double
    public var font: String
    public var monoFont: String
    public var fontSize: FontSizes

    public init(
        mode: Mode, categorical: [String], other: String, seriesCap: SeriesCap,
        sequential: [String], diverging: Diverging, surface: String, raised: String, ink: String,
        ink2: String, ink3: String, grid: String, axis: String, rule: String, radius: Double,
        font: String, monoFont: String, fontSize: FontSizes
    ) {
        self.mode = mode
        self.categorical = categorical
        self.other = other
        self.seriesCap = seriesCap
        self.sequential = sequential
        self.diverging = diverging
        self.surface = surface
        self.raised = raised
        self.ink = ink
        self.ink2 = ink2
        self.ink3 = ink3
        self.grid = grid
        self.axis = axis
        self.rule = rule
        self.radius = radius
        self.font = font
        self.monoFont = monoFont
        self.fontSize = fontSize
    }
}

public struct Size: Hashable, Sendable {
    public var width: Double
    public var height: Double

    public init(width: Double, height: Double) {
        self.width = width
        self.height = height
    }
}

/// Width of `text` in px at `font` (a CSS font shorthand, `"500 13px sans-serif"`). A parameter
/// of `buildScene`: Core Text for real drawing, `approxMeasure` for the goldens.
public typealias MeasureText = @Sendable (_ text: String, _ font: String) -> Double

public struct BuildOptions: Sendable {
    public var theme: ChartTheme
    public var size: Size
    /// Real text metrics. Defaults to a Plex Sans approximation.
    public var measureText: MeasureText

    public init(theme: ChartTheme, size: Size, measureText: @escaping MeasureText = approxMeasure) {
        self.theme = theme
        self.size = size
        self.measureText = measureText
    }
}

// MARK: Scene: shapes

public struct Rect: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public static let zero = Rect(x: 0, y: 0, width: 0, height: 0)

    public var maxX: Double { x + width }
    public var maxY: Double { y + height }

    public func contains(x px: Double, y py: Double) -> Bool {
        px >= x && px <= x + width && py >= y && py <= y + height
    }
}

public struct Point: Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct FontSpec: Hashable, Sendable {
    public enum Family: String, Hashable, Sendable { case sans, mono }

    public var size: Double
    /// 400, 500 or 600
    public var weight: Int
    public var family: Family

    public init(size: Double, weight: Int = 400, family: Family = .sans) {
        self.size = size
        self.weight = weight
        self.family = family
    }
}

/// Corner radii: top-left, top-right, bottom-right, bottom-left
public struct CornerRadii: Hashable, Sendable {
    public var topLeft: Double
    public var topRight: Double
    public var bottomRight: Double
    public var bottomLeft: Double

    public static let zero = CornerRadii(topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0)

    public init(topLeft: Double, topRight: Double, bottomRight: Double, bottomLeft: Double) {
        self.topLeft = topLeft
        self.topRight = topRight
        self.bottomRight = bottomRight
        self.bottomLeft = bottomLeft
    }

    public var isZero: Bool { self == .zero }
}

public struct RectShape: Hashable, Sendable {
    public var rect: Rect
    public var radii: CornerRadii?
    public var fill: String?
    public var stroke: String?
    public var strokeWidth: Double?
    public var opacity: Double?

    public init(
        rect: Rect, radii: CornerRadii? = nil, fill: String? = nil, stroke: String? = nil,
        strokeWidth: Double? = nil, opacity: Double? = nil
    ) {
        self.rect = rect
        self.radii = radii
        self.fill = fill
        self.stroke = stroke
        self.strokeWidth = strokeWidth
        self.opacity = opacity
    }
}

public struct LineShape: Hashable, Sendable {
    public var x1: Double
    public var y1: Double
    public var x2: Double
    public var y2: Double
    public var stroke: String
    public var strokeWidth: Double

    public init(
        x1: Double, y1: Double, x2: Double, y2: Double, stroke: String, strokeWidth: Double
    ) {
        self.x1 = x1
        self.y1 = y1
        self.x2 = x2
        self.y2 = y2
        self.stroke = stroke
        self.strokeWidth = strokeWidth
    }
}

/// A polyline or polygon. The web scene carries an SVG path string; every path the renderer
/// writes is straight segments, so the points are the whole story.
public struct PathShape: Hashable, Sendable {
    public var points: [Point]
    public var closed: Bool
    public var fill: String?
    public var stroke: String?
    public var strokeWidth: Double?
    public var opacity: Double?

    public init(
        points: [Point], closed: Bool = false, fill: String? = nil, stroke: String? = nil,
        strokeWidth: Double? = nil, opacity: Double? = nil
    ) {
        self.points = points
        self.closed = closed
        self.fill = fill
        self.stroke = stroke
        self.strokeWidth = strokeWidth
        self.opacity = opacity
    }
}

public struct CircleShape: Hashable, Sendable {
    public var cx: Double
    public var cy: Double
    public var r: Double
    public var fill: String?
    public var stroke: String?
    public var strokeWidth: Double?
    public var opacity: Double?

    public init(
        cx: Double, cy: Double, r: Double, fill: String? = nil, stroke: String? = nil,
        strokeWidth: Double? = nil, opacity: Double? = nil
    ) {
        self.cx = cx
        self.cy = cy
        self.r = r
        self.fill = fill
        self.stroke = stroke
        self.strokeWidth = strokeWidth
        self.opacity = opacity
    }
}

public enum SymbolName: String, Hashable, Sendable, CaseIterable {
    case circle, square, triangle, diamond, cross, wye, star, times
}

public struct SymbolShape: Hashable, Sendable {
    public var symbol: SymbolName
    public var cx: Double
    public var cy: Double
    /// Area in px²
    public var size: Double
    public var fill: String?
    public var stroke: String?
    public var strokeWidth: Double?
    public var opacity: Double?

    public init(
        symbol: SymbolName, cx: Double, cy: Double, size: Double, fill: String? = nil,
        stroke: String? = nil, strokeWidth: Double? = nil, opacity: Double? = nil
    ) {
        self.symbol = symbol
        self.cx = cx
        self.cy = cy
        self.size = size
        self.fill = fill
        self.stroke = stroke
        self.strokeWidth = strokeWidth
        self.opacity = opacity
    }
}

public enum TextAlign: String, Hashable, Sendable { case left, center, right }
public enum TextBaseline: String, Hashable, Sendable { case top, middle, bottom, alphabetic }

public struct TextShape: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var text: String
    public var font: FontSpec
    public var fill: String
    public var align: TextAlign
    public var baseline: TextBaseline
    /// Rotation in degrees around (x, y)
    public var rotate: Double?

    public init(
        x: Double, y: Double, text: String, font: FontSpec, fill: String,
        align: TextAlign = .center, baseline: TextBaseline = .middle, rotate: Double? = nil
    ) {
        self.x = x
        self.y = y
        self.text = text
        self.font = font
        self.fill = fill
        self.align = align
        self.baseline = baseline
        self.rotate = rotate
    }
}

public enum Shape: Hashable, Sendable {
    case rect(RectShape)
    case line(LineShape)
    case path(PathShape)
    case circle(CircleShape)
    case symbol(SymbolShape)
    case text(TextShape)
}

// MARK: Scene: marks

/// A mark's key: its tuple of dimension values (architecture.md §4.6)
public typealias MarkKey = [Scalar]

public struct TooltipRow: Hashable, Sendable {
    public var label: String
    public var value: String

    public init(label: String, value: String) {
        self.label = label
        self.value = value
    }
}

public struct Tooltip: Hashable, Sendable {
    public var title: String
    public var rows: [TooltipRow]

    public init(title: String, rows: [TooltipRow]) {
        self.title = title
        self.rows = rows
    }
}

/// The marks of one pane, or of one line or area series, as parallel arrays. The marks of the
/// scene are numbered in batch order, so mark `id` is `firstID + index`.
///
/// What the painted geometry arrays hold depends on `kind`:
/// - `.rect`: `px, py, pw, ph` is the rectangle, `radii` its corners.
/// - `.circle`: centre and radius come from the bounds (`bw / 2` is the radius).
/// - `.symbol`: the centre is the middle of the bounds, `size` the area.
/// - `.text`: `px, py` is the anchor, `text` the shown string and `align` how it sits on it.
/// - `.point`: nothing is painted; the bounds are the hover dot (line and area vertices).
public struct MarkBatch: Sendable {
    public enum Kind: UInt8, Sendable { case rect, circle, symbol, text, point }

    public var kind: Kind
    public var pane: Int
    /// Index in `Scene.series` for line and area points
    public var series: Int?
    public var firstID: Int
    /// The pane rectangle, for the backend to clip to when the pane says so
    public var clip: Rect
    /// Outline drawn around each mark (the surface colour: a gap between neighbours)
    public var outline: String?
    public var outlineWidth: Double
    /// Text marks: the font and the fill of every mark in the batch
    public var font: FontSpec?
    public var ink: String?

    // Hover and hit bounds
    public var bx: [Float] = []
    public var by: [Float] = []
    public var bw: [Float] = []
    public var bh: [Float] = []
    // Painted geometry
    public var px: [Float] = []
    public var py: [Float] = []
    public var pw: [Float] = []
    public var ph: [Float] = []
    public var radii: [CornerRadii] = []
    public var size: [Float] = []
    public var symbol: [SymbolName] = []
    public var text: [String] = []
    public var align: [TextAlign] = []
    // Identity
    /// Index into `Scene.palette`
    public var color: [UInt32] = []
    /// Index into the rows array
    public var row: [UInt32] = []
    public var key: [MarkKey] = []

    public var count: Int { row.count }

    public func bounds(at i: Int) -> Rect {
        Rect(
            x: Double(bx[i]), y: Double(by[i]), width: Double(bw[i]), height: Double(bh[i]))
    }

    init(
        kind: Kind, pane: Int, series: Int? = nil, firstID: Int, clip: Rect,
        outline: String? = nil, outlineWidth: Double = 0, font: FontSpec? = nil,
        ink: String? = nil
    ) {
        self.kind = kind
        self.pane = pane
        self.series = series
        self.firstID = firstID
        self.clip = clip
        self.outline = outline
        self.outlineWidth = outlineWidth
        self.font = font
        self.ink = ink
    }
}

/// A line or area: one path joining several marks
public struct SceneSeries: Hashable, Sendable {
    public var pane: Int
    /// A pane, or a whole row or column of panes when the line runs across them
    public var clip: Rect
    public var shapes: [Shape]
    public var marks: [Int]
}

/// Where values sit along one axis of a pane, so overlays can place reference lines and trend
/// lines the way the marks were placed.
public struct PaneScale: Hashable, Sendable {
    public var axis: AxisId
    /// The column the axis reads
    public var field: String
    /// Values are ISO dates, and `domain` counts ms since the epoch
    public var time: Bool
    /// The axis domain after rounding to ticks
    public var domain: [Double]
    /// px where domain[0] and domain[1] sit
    public var range: [Double]
}

public struct ScenePane: Hashable, Sendable {
    public var index: Int
    public var rect: Rect
    /// Some mark pokes out of the pane, so the backends clip to it
    public var clip: Bool
    public var x: PaneScale?
    public var y: PaneScale?
}

public struct HeaderKey: Hashable, Sendable {
    public enum Side: String, Hashable, Sendable { case row, col }
    public var axis: Side
    public var path: [Scalar]
}

public struct SceneHeader: Hashable, Sendable {
    public var key: HeaderKey
    public var rect: Rect
}

public struct SceneAxis: Hashable, Sendable {
    public var id: AxisId
    public var rect: Rect
}

public struct LegendEntry: Hashable, Sendable {
    public var label: String
    public var color: String
    public var value: Scalar
    public var symbol: SymbolName?
    /// Size legends only: the mark area in px² for this value
    public var size: Double?
}

public struct SceneLegend: Hashable, Sendable {
    public enum Kind: String, Hashable, Sendable { case categorical, sequential, diverging, size }
    public var title: String
    public var kind: Kind
    public var entries: [LegendEntry]
    /// Sequential and diverging only: the ramp from the first entry to the last, evenly spaced
    public var stops: [String]?
    /// Categorical only: the field whose members the entries are, so pointing at an entry can
    /// find its marks. Not part of the web's scene JSON.
    public var field: String? = nil
}

/// Hover outline and dimming colours, so the backends need no theme
public struct SceneStyle: Hashable, Sendable {
    public var hover: String
    public var surface: String
    public var dimOpacity: Double
    public var sansFont: String
    public var monoFont: String
}

public struct Scene: Sendable {
    public var width: Double
    public var height: Double
    public var background: String
    public var markType: RenderMarkType
    /// Gridlines and pane dividers: drawn under the marks
    public var under: [Shape]
    /// Axes, headers and labels: drawn over the marks
    public var over: [Shape]
    public var panes: [ScenePane]
    /// One batch per pane (bars, points) or per series (lines, areas), in mark id order
    public var marks: [MarkBatch]
    /// Colours the batches index into
    public var palette: [String]
    public var series: [SceneSeries]
    public var headers: [SceneHeader]
    public var axes: [SceneAxis]
    public var legends: [SceneLegend]
    public var style: SceneStyle
    /// What a tooltip is made of, computed when a mark is hovered rather than for all of them
    var tooltips: TooltipSource

    public var markCount: Int { marks.reduce(0) { $0 + $1.count } }
}

/// A reference to one mark: where it sits in its batch, and its id
public struct MarkRef: Hashable, Sendable {
    public var id: Int
    public var batch: Int
    public var index: Int

    public init(id: Int, batch: Int, index: Int) {
        self.id = id
        self.batch = batch
        self.index = index
    }
}

/// Ephemeral interaction state. Never stored in the spec.
///
/// Hover, selection and highlight only change the overlay. `hidden` is a visibility mask: the
/// marks with those keys are not drawn and can't be hovered, and nothing is rebuilt or requeried.
public struct InteractionState: Sendable {
    public var hover: MarkKey?
    public var selection: [MarkKey]
    /// Marks another sheet or a legend points at: everything else dims, as for a selection
    public var highlight: [MarkKey]
    /// Marks Hide took away
    public var hidden: [MarkKey]

    public init(
        hover: MarkKey? = nil, selection: [MarkKey] = [], highlight: [MarkKey] = [],
        hidden: [MarkKey] = []
    ) {
        self.hover = hover
        self.selection = selection
        self.highlight = highlight
        self.hidden = hidden
    }

    /// Nothing hovered, picked, highlighted or hidden
    public var isEmpty: Bool {
        hover == nil && selection.isEmpty && highlight.isEmpty && hidden.isEmpty
    }
}

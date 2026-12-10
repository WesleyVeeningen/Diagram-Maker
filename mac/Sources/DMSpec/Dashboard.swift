import DMCore

// Dashboards (port of src/spec/dashboard.ts): tiled layout tree, floating items, actions and
// device layouts.

public enum DashboardSize: Hashable, Sendable {
    case fixed(width: Int, height: Int)
    /// Fills the window it's shown in
    case automatic
    case range(minWidth: Int, minHeight: Int, maxWidth: Int, maxHeight: Int)
}

extension DashboardSize: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["fixed", "automatic", "range"]) {
        case "fixed":
            self = .fixed(
                width: try object.int("width", rule: .nonNegativeInteger),
                height: try object.int("height", rule: .nonNegativeInteger))
        case "automatic":
            self = .automatic
        default:
            self = .range(
                minWidth: try object.int("minWidth", rule: .nonNegativeInteger),
                minHeight: try object.int("minHeight", rule: .nonNegativeInteger),
                maxWidth: try object.int("maxWidth", rule: .nonNegativeInteger),
                maxHeight: try object.int("maxHeight", rule: .nonNegativeInteger))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .fixed(let width, let height):
            object([
                "mode": jsonString("fixed"), "width": jsonNumber(width),
                "height": jsonNumber(height),
            ])
        case .automatic:
            object(["mode": jsonString("automatic")])
        case .range(let minWidth, let minHeight, let maxWidth, let maxHeight):
            object([
                "mode": jsonString("range"), "minWidth": jsonNumber(minWidth),
                "minHeight": jsonNumber(minHeight), "maxWidth": jsonNumber(maxWidth),
                "maxHeight": jsonNumber(maxHeight),
            ])
        }
    }
}

public enum SheetFit: String, StringEnum {
    case standard, fitWidth, fitHeight, entire
}

public enum LegendEncoding: String, StringEnum {
    case color, size, shape
}

public enum FilterCardDisplay: String, StringEnum {
    case singleList, singleDropdown, singleSlider, multiList, multiDropdown, wildcard, range
    case relativeDate
}

/// Which members a filter card offers: all, only those left by the other filters, or all within
/// the context
public enum FilterCardValues: String, StringEnum {
    case all, relevant, context
}

public enum ParameterControlDisplay: String, StringEnum {
    case list, dropdown, slider, typeIn
}

public enum ImageFit: String, StringEnum {
    case fit, fill, center
}

public struct SheetItem: Hashable, Sendable {
    public var sheetId: Id
    public var fit: SheetFit
    public var showTitle: Bool

    public init(sheetId: Id, fit: SheetFit, showTitle: Bool) {
        self.sheetId = sheetId
        self.fit = fit
        self.showTitle = showTitle
    }
}

/// The legend of one encoding of a sheet's Marks card
public struct LegendItem: Hashable, Sendable {
    public var sheetId: Id
    public var layerId: Id?
    public var encoding: LegendEncoding

    public init(sheetId: Id, layerId: Id? = nil, encoding: LegendEncoding) {
        self.sheetId = sheetId
        self.layerId = layerId
        self.encoding = encoding
    }
}

public struct FilterCardItem: Hashable, Sendable {
    public var sheetId: Id
    public var filterId: Id
    public var display: FilterCardDisplay
    public var values: FilterCardValues
    public var showApply: Bool

    public init(
        sheetId: Id, filterId: Id, display: FilterCardDisplay, values: FilterCardValues,
        showApply: Bool
    ) {
        self.sheetId = sheetId
        self.filterId = filterId
        self.display = display
        self.values = values
        self.showApply = showApply
    }
}

public struct ParameterControlItem: Hashable, Sendable {
    public var parameterId: Id
    public var display: ParameterControlDisplay

    public init(parameterId: Id, display: ParameterControlDisplay) {
        self.parameterId = parameterId
        self.display = display
    }
}

public struct ImageItem: Hashable, Sendable {
    public var src: JSString
    public var fit: ImageFit
    public var link: JSString?

    public init(src: JSString, fit: ImageFit, link: JSString? = nil) {
        self.src = src
        self.fit = fit
        self.link = link
    }
}

/// What a tile shows
public enum DashboardItem: Hashable, Sendable {
    case sheet(SheetItem)
    case legend(LegendItem)
    case filterCard(FilterCardItem)
    case parameterControl(ParameterControlItem)
    case text(JSString)
    case image(ImageItem)
    case webPage(url: JSString)
    case blank
    /// Goes to a sheet, dashboard or story
    case navigation(target: Id, label: JSString)
}

extension DashboardItem: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let kind = try object.discriminator(
            "kind",
            among: [
                "sheet", "legend", "filterCard", "parameterControl", "text", "image", "webPage",
                "blank", "navigation",
            ])
        switch kind {
        case "sheet":
            self = .sheet(
                SheetItem(
                    sheetId: try object.id("sheetId"), fit: try object.decode("fit"),
                    showTitle: try object.bool("showTitle")))
        case "legend":
            self = .legend(
                LegendItem(
                    sheetId: try object.id("sheetId"), layerId: try object.idIfPresent("layerId"),
                    encoding: try object.decode("encoding")))
        case "filterCard":
            self = .filterCard(
                FilterCardItem(
                    sheetId: try object.id("sheetId"), filterId: try object.id("filterId"),
                    display: try object.decode("display"), values: try object.decode("values"),
                    showApply: try object.bool("showApply")))
        case "parameterControl":
            self = .parameterControl(
                ParameterControlItem(
                    parameterId: try object.id("parameterId"), display: try object.decode("display")
                ))
        case "text":
            self = .text(try object.string("text"))
        case "image":
            self = .image(
                ImageItem(
                    src: try object.string("src"), fit: try object.decode("fit"),
                    link: try object.stringIfPresent("link")))
        case "webPage":
            self = .webPage(url: try object.string("url"))
        case "blank":
            self = .blank
        default:
            self = .navigation(target: try object.id("target"), label: try object.string("label"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .sheet(let item):
            object([
                "kind": jsonString("sheet"), "sheetId": .string(item.sheetId), "fit": item.fit.json,
                "showTitle": .bool(item.showTitle),
            ])
        case .legend(let item):
            object([
                "kind": jsonString("legend"), "sheetId": .string(item.sheetId),
                "layerId": item.layerId.map { .string($0) }, "encoding": item.encoding.json,
            ])
        case .filterCard(let item):
            object([
                "kind": jsonString("filterCard"), "sheetId": .string(item.sheetId),
                "filterId": .string(item.filterId), "display": item.display.json,
                "values": item.values.json, "showApply": .bool(item.showApply),
            ])
        case .parameterControl(let item):
            object([
                "kind": jsonString("parameterControl"), "parameterId": .string(item.parameterId),
                "display": item.display.json,
            ])
        case .text(let text):
            object(["kind": jsonString("text"), "text": .string(text)])
        case .image(let item):
            object([
                "kind": jsonString("image"), "src": .string(item.src), "fit": item.fit.json,
                "link": item.link.map { .string($0) },
            ])
        case .webPage(let url):
            object(["kind": jsonString("webPage"), "url": .string(url)])
        case .blank:
            object(["kind": jsonString("blank")])
        case .navigation(let target, let label):
            object([
                "kind": jsonString("navigation"), "target": .string(target),
                "label": .string(label),
            ])
        }
    }
}

/// A tile's share of its parent container along the container's direction. Without a size, a
/// tile fills with weight 1.
public enum TileSize: Hashable, Sendable {
    case fill(weight: Double)
    case fixed(px: Int)
}

extension TileSize: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["fill", "fixed"]) {
        case "fill": self = .fill(weight: try object.double("weight", rule: .positive))
        default: self = .fixed(px: try object.int("px", rule: .nonNegativeInteger))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .fill(let weight): object(["mode": jsonString("fill"), "weight": .number(weight)])
        case .fixed(let px): object(["mode": jsonString("fixed"), "px": jsonNumber(px)])
        }
    }
}

public enum LayoutDirection: String, StringEnum {
    case horizontal, vertical
}

public struct LayoutItem: Hashable, Sendable {
    public var id: Id
    public var item: DashboardItem
    public var size: TileSize?

    public init(id: Id, item: DashboardItem, size: TileSize? = nil) {
        self.id = id
        self.item = item
        self.size = size
    }
}

public struct LayoutContainer: Hashable, Sendable {
    public var id: Id
    public var direction: LayoutDirection
    /// Give every child the same size along the direction
    public var distributeEvenly: Bool
    public var children: [LayoutNode]
    public var size: TileSize?

    public init(
        id: Id, direction: LayoutDirection, distributeEvenly: Bool, children: [LayoutNode],
        size: TileSize? = nil
    ) {
        self.id = id
        self.direction = direction
        self.distributeEvenly = distributeEvenly
        self.children = children
        self.size = size
    }
}

/// The tiled layout is a tree: containers split space, items fill it, nothing overlaps
public indirect enum LayoutNode: Hashable, Sendable {
    case item(LayoutItem)
    case container(LayoutContainer)

    public var id: Id {
        switch self {
        case .item(let item): item.id
        case .container(let container): container.id
        }
    }

    public var size: TileSize? {
        switch self {
        case .item(let item): item.size
        case .container(let container): container.size
        }
    }
}

extension LayoutNode: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("type", among: ["container", "item"]) {
        case "container":
            self = .container(
                LayoutContainer(
                    id: try object.id("id"), direction: try object.decode("direction"),
                    distributeEvenly: try object.bool("distributeEvenly"),
                    children: try object.decodeArray("children"),
                    size: try object.decodeIfPresent("size")))
        default:
            self = .item(
                LayoutItem(
                    id: try object.id("id"), item: try object.decode("item"),
                    size: try object.decodeIfPresent("size")))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .item(let item):
            object([
                "id": .string(item.id), "type": jsonString("item"), "item": item.item.json,
                "size": item.size.optionalJSON,
            ])
        case .container(let container):
            object([
                "id": .string(container.id), "type": jsonString("container"),
                "direction": container.direction.json,
                "distributeEvenly": .bool(container.distributeEvenly),
                "children": container.children.jsonArray, "size": container.size.optionalJSON,
            ])
        }
    }
}

/// Absolute position in pixels. Later entries in the list draw on top.
public struct Floating: Hashable, Sendable {
    public var node: LayoutNode
    public var x: Int
    public var y: Int
    public var width: Int
    public var height: Int
    public var hidden: Bool?

    public init(node: LayoutNode, x: Int, y: Int, width: Int, height: Int, hidden: Bool? = nil) {
        self.node = node
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.hidden = hidden
    }
}

extension Floating: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        node = try object.decode("node")
        x = try object.int("x")
        y = try object.int("y")
        width = try object.int("width", rule: .nonNegativeInteger)
        height = try object.int("height", rule: .nonNegativeInteger)
        hidden = try object.boolIfPresent("hidden")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "node": node.json, "x": jsonNumber(x), "y": jsonNumber(y), "width": jsonNumber(width),
            "height": jsonNumber(height), "hidden": hidden.optionalJSON,
        ])
    }
}

/// A device layout without root/floating follows the default layout
public struct DeviceLayout: Hashable, Sendable {
    public var size: DashboardSize?
    public var root: LayoutNode?
    public var floating: [Floating]?

    public init(size: DashboardSize? = nil, root: LayoutNode? = nil, floating: [Floating]? = nil) {
        self.size = size
        self.root = root
        self.floating = floating
    }
}

extension DeviceLayout: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        size = try object.decodeIfPresent("size")
        root = try object.decodeIfPresent("root")
        floating = try object.decodeArrayIfPresent("floating")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "size": size.optionalJSON, "root": root.optionalJSON, "floating": floating?.jsonArray,
        ])
    }
}

public struct DeviceLayouts: Hashable, Sendable {
    public var desktop: DeviceLayout?
    public var tablet: DeviceLayout?
    public var phone: DeviceLayout?

    public init(
        desktop: DeviceLayout? = nil, tablet: DeviceLayout? = nil, phone: DeviceLayout? = nil
    ) {
        self.desktop = desktop
        self.tablet = tablet
        self.phone = phone
    }
}

extension DeviceLayouts: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        desktop = try object.decodeIfPresent("desktop")
        tablet = try object.decodeIfPresent("tablet")
        phone = try object.decodeIfPresent("phone")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "desktop": desktop.optionalJSON, "tablet": tablet.optionalJSON,
            "phone": phone.optionalJSON,
        ])
    }
}

// MARK: - Actions

public enum RunOn: String, StringEnum {
    case hover, select, menu
}

/// What every action has: a name (actions of one kind run in name order), the sheets the user
/// clicks in, and the trigger
public struct ActionBase: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var sources: [Id]
    public var runOn: RunOn

    public init(id: Id, name: JSString, sources: [Id], runOn: RunOn) {
        self.id = id
        self.name = name
        self.sources = sources
        self.runOn = runOn
    }

    init(object: inout ObjectDecoder) throws {
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        sources = try object.ids("sources", minimum: 1)
        runOn = try object.decode("runOn")
    }

    func fields(kind: String) -> OrderedRecord<JSONValue> {
        guard
            case .object(let record) = object([
                "id": .string(id), "name": .string(name),
                "sources": .array(sources.map { .string($0) }), "runOn": runOn.json,
                "kind": jsonString(kind),
            ])
        else { fatalError("object() makes objects") }
        return record
    }
}

public struct FieldPair: Hashable, Sendable {
    public var source: Id
    public var target: Id

    public init(source: Id, target: Id) {
        self.source = source
        self.target = target
    }
}

extension FieldPair: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        source = try object.id("source")
        target = try object.id("target")
        try object.finish()
    }

    public var json: JSONValue { object(["source": .string(source), "target": .string(target)]) }
}

public enum FilterActionFields: Hashable, Sendable {
    case all
    case selected(pairs: [FieldPair])
}

extension FilterActionFields: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["all", "selected"]) {
        case "all": self = .all
        default: self = .selected(pairs: try object.decodeArray("pairs", minimum: 1))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .all: object(["mode": jsonString("all")])
        case .selected(let pairs):
            object(["mode": jsonString("selected"), "pairs": pairs.jsonArray])
        }
    }
}

public enum FilterClear: String, StringEnum {
    case keep, showAll, excludeAll
}

/// Filters the target sheets to the selected marks. Written as dimension filters with
/// `origin.actionId` on the targets.
public struct FilterAction: Hashable, Sendable {
    public var base: ActionBase
    public var targets: [Id]
    /// When the targets live on another dashboard, the user is taken there
    public var targetDashboard: Id?
    public var singleSelectOnly: Bool
    public var fields: FilterActionFields
    public var onClear: FilterClear

    public init(
        base: ActionBase, targets: [Id], targetDashboard: Id? = nil, singleSelectOnly: Bool,
        fields: FilterActionFields, onClear: FilterClear
    ) {
        self.base = base
        self.targets = targets
        self.targetDashboard = targetDashboard
        self.singleSelectOnly = singleSelectOnly
        self.fields = fields
        self.onClear = onClear
    }
}

public enum HighlightFields: Hashable, Sendable {
    case all
    case selected(fields: [Id])
    case dates(part: DatePart)
}

extension HighlightFields: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["all", "selected", "dates"]) {
        case "all": self = .all
        case "selected": self = .selected(fields: try object.ids("fields", minimum: 1))
        default: self = .dates(part: try object.decode("part"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .all: object(["mode": jsonString("all")])
        case .selected(let fields):
            object(["mode": jsonString("selected"), "fields": .array(fields.map { .string($0) })])
        case .dates(let part): object(["mode": jsonString("dates"), "part": part.json])
        }
    }
}

/// Dims the non-matching marks on the targets. No query, nothing removed.
public struct HighlightAction: Hashable, Sendable {
    public var base: ActionBase
    public var targets: [Id]
    public var fields: HighlightFields

    public init(base: ActionBase, targets: [Id], fields: HighlightFields) {
        self.base = base
        self.targets = targets
        self.fields = fields
    }
}

public enum UrlTarget: Hashable, Sendable {
    case newTab
    case sameTab
    case webPage(itemId: Id)
}

extension UrlTarget: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["newTab", "sameTab", "webPage"]) {
        case "newTab": self = .newTab
        case "sameTab": self = .sameTab
        default: self = .webPage(itemId: try object.id("itemId"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .newTab: object(["mode": jsonString("newTab")])
        case .sameTab: object(["mode": jsonString("sameTab")])
        case .webPage(let itemId):
            object(["mode": jsonString("webPage"), "itemId": .string(itemId)])
        }
    }
}

public struct MultipleValues: Hashable, Sendable {
    public var delimiter: JSString
    public var escape: JSString

    public init(delimiter: JSString, escape: JSString) {
        self.delimiter = delimiter
        self.escape = escape
    }
}

extension MultipleValues: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        delimiter = try object.string("delimiter", nonEmpty: true)
        escape = try object.string("escape")
        try object.finish()
    }

    public var json: JSONValue {
        object(["delimiter": .string(delimiter), "escape": .string(escape)])
    }
}

public struct UrlAction: Hashable, Sendable {
    public var base: ActionBase
    /// With `<Field>` placeholders
    public var template: JSString
    public var target: UrlTarget
    public var encodeValues: Bool
    public var multipleValues: MultipleValues?

    public init(
        base: ActionBase, template: JSString, target: UrlTarget, encodeValues: Bool,
        multipleValues: MultipleValues? = nil
    ) {
        self.base = base
        self.template = template
        self.target = target
        self.encodeValues = encodeValues
        self.multipleValues = multipleValues
    }
}

public enum ParameterClear: Hashable, Sendable {
    case keep
    case set(value: Scalar)
}

extension ParameterClear: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        switch try object.discriminator("mode", among: ["keep", "set"]) {
        case "keep": self = .keep
        default: self = .set(value: try object.decode("value"))
        }
        try object.finish()
    }

    public var json: JSONValue {
        switch self {
        case .keep: object(["mode": jsonString("keep")])
        case .set(let value): object(["mode": jsonString("set"), "value": value.json])
        }
    }
}

/// Sets a parameter to a field's value on the clicked mark(s)
public struct ParameterAction: Hashable, Sendable {
    public var base: ActionBase
    public var parameterId: Id
    public var field: Id
    public var aggregation: Aggregation?
    public var onClear: ParameterClear

    public init(
        base: ActionBase, parameterId: Id, field: Id, aggregation: Aggregation? = nil,
        onClear: ParameterClear
    ) {
        self.base = base
        self.parameterId = parameterId
        self.field = field
        self.aggregation = aggregation
        self.onClear = onClear
    }
}

public enum SetClear: String, StringEnum {
    case keep, addAll, removeAll
}

/// Replaces a set's members with the clicked marks. Add/Remove modes are left out on purpose:
/// they make the set depend on click history. The file's `mode` is always `assign`.
public struct SetAction: Hashable, Sendable {
    public var base: ActionBase
    public var setField: Id
    public var onClear: SetClear

    public init(base: ActionBase, setField: Id, onClear: SetClear) {
        self.base = base
        self.setField = setField
        self.onClear = onClear
    }
}

public struct GoToSheetAction: Hashable, Sendable {
    public var base: ActionBase
    public var target: Id

    public init(base: ActionBase, target: Id) {
        self.base = base
        self.target = target
    }
}

public enum Action: Hashable, Sendable {
    case filter(FilterAction)
    case highlight(HighlightAction)
    case url(UrlAction)
    case parameter(ParameterAction)
    case set(SetAction)
    case goToSheet(GoToSheetAction)

    public var base: ActionBase {
        get {
            switch self {
            case .filter(let action): action.base
            case .highlight(let action): action.base
            case .url(let action): action.base
            case .parameter(let action): action.base
            case .set(let action): action.base
            case .goToSheet(let action): action.base
            }
        }
        set {
            switch self {
            case .filter(var action):
                action.base = newValue
                self = .filter(action)
            case .highlight(var action):
                action.base = newValue
                self = .highlight(action)
            case .url(var action):
                action.base = newValue
                self = .url(action)
            case .parameter(var action):
                action.base = newValue
                self = .parameter(action)
            case .set(var action):
                action.base = newValue
                self = .set(action)
            case .goToSheet(var action):
                action.base = newValue
                self = .goToSheet(action)
            }
        }
    }

    public var id: Id { base.id }
}

extension Action: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        let kind = try object.discriminator(
            "kind", among: ["filter", "highlight", "url", "parameter", "set", "goToSheet"])
        let base = try ActionBase(object: &object)
        switch kind {
        case "filter":
            self = .filter(
                FilterAction(
                    base: base, targets: try object.ids("targets", minimum: 1),
                    targetDashboard: try object.idIfPresent("targetDashboard"),
                    singleSelectOnly: try object.bool("singleSelectOnly"),
                    fields: try object.decode("fields"), onClear: try object.decode("onClear")))
        case "highlight":
            self = .highlight(
                HighlightAction(
                    base: base, targets: try object.ids("targets", minimum: 1),
                    fields: try object.decode("fields")))
        case "url":
            self = .url(
                UrlAction(
                    base: base, template: try object.string("template"),
                    target: try object.decode("target"),
                    encodeValues: try object.bool("encodeValues"),
                    multipleValues: try object.decodeIfPresent("multipleValues")))
        case "parameter":
            self = .parameter(
                ParameterAction(
                    base: base, parameterId: try object.id("parameterId"),
                    field: try object.id("field"),
                    aggregation: try object.decodeIfPresent("aggregation"),
                    onClear: try object.decode("onClear")))
        case "set":
            _ = try object.discriminator("mode", among: ["assign"])
            self = .set(
                SetAction(
                    base: base, setField: try object.id("setField"),
                    onClear: try object.decode("onClear")))
        default:
            self = .goToSheet(GoToSheetAction(base: base, target: try object.id("target")))
        }
        try object.finish()
    }

    public var json: JSONValue {
        func make(_ kind: String, _ extra: KeyValuePairs<String, JSONValue?>) -> JSONValue {
            var record = base.fields(kind: kind)
            if case .object(let more) = object(extra) {
                for entry in more { record[entry.key] = entry.value }
            }
            return .object(record)
        }
        switch self {
        case .filter(let action):
            return make(
                "filter",
                [
                    "targets": .array(action.targets.map { .string($0) }),
                    "targetDashboard": action.targetDashboard.map { .string($0) },
                    "singleSelectOnly": .bool(action.singleSelectOnly),
                    "fields": action.fields.json,
                    "onClear": action.onClear.json,
                ])
        case .highlight(let action):
            return make(
                "highlight",
                [
                    "targets": .array(action.targets.map { .string($0) }),
                    "fields": action.fields.json,
                ])
        case .url(let action):
            return make(
                "url",
                [
                    "template": .string(action.template), "target": action.target.json,
                    "encodeValues": .bool(action.encodeValues),
                    "multipleValues": action.multipleValues.optionalJSON,
                ])
        case .parameter(let action):
            return make(
                "parameter",
                [
                    "parameterId": .string(action.parameterId), "field": .string(action.field),
                    "aggregation": action.aggregation.optionalJSON, "onClear": action.onClear.json,
                ])
        case .set(let action):
            return make(
                "set",
                [
                    "setField": .string(action.setField), "mode": jsonString("assign"),
                    "onClear": action.onClear.json,
                ])
        case .goToSheet(let action):
            return make("goToSheet", ["target": .string(action.target)])
        }
    }
}

public struct Dashboard: Hashable, Sendable {
    public var id: Id
    public var name: JSString
    public var size: DashboardSize
    public var root: LayoutNode
    public var floating: [Floating]
    public var actions: [Action]
    public var deviceLayouts: DeviceLayouts?

    public init(
        id: Id, name: JSString, size: DashboardSize, root: LayoutNode, floating: [Floating] = [],
        actions: [Action] = [], deviceLayouts: DeviceLayouts? = nil
    ) {
        self.id = id
        self.name = name
        self.size = size
        self.root = root
        self.floating = floating
        self.actions = actions
        self.deviceLayouts = deviceLayouts
    }
}

extension Dashboard: SpecCodable {
    public init(json: JSONValue, path: JSONPath) throws {
        var object = try ObjectDecoder(json, path: path)
        id = try object.id("id")
        name = try object.string("name", nonEmpty: true)
        size = try object.decode("size")
        root = try object.decode("root")
        floating = try object.decodeArray("floating")
        actions = try object.decodeArray("actions")
        deviceLayouts = try object.decodeIfPresent("deviceLayouts")
        try object.finish()
    }

    public var json: JSONValue {
        object([
            "id": .string(id), "name": .string(name), "size": size.json, "root": root.json,
            "floating": floating.jsonArray, "actions": actions.jsonArray,
            "deviceLayouts": deviceLayouts.optionalJSON,
        ])
    }
}

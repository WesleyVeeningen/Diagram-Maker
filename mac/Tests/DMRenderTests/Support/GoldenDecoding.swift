import DMCore
import DMRender
import DMSpec
import Foundation

/// The render input a scene golden records (`input`), decoded from its JSON
struct RenderInput {
    var layout: PaneLayout
    var rows: [Row]
    var encoding: RenderEncoding

    init(json: JSONValue) throws {
        guard let layoutJSON = json["layout"], let rowsJSON = json["rows"],
            let encodingJSON = json["encoding"]
        else { throw DecodeError("input needs layout, rows and encoding") }
        layout = try Self.layout(layoutJSON)
        rows = try (rowsJSON.array ?? []).map(Self.row)
        encoding = try Self.encoding(encodingJSON)
    }

    struct DecodeError: Error, CustomStringConvertible {
        var description: String
        init(_ description: String) { self.description = description }
    }

    static func scalar(_ json: JSONValue) -> Scalar {
        switch json {
        case .string(let value): return .string(value)
        case .number(let value): return .number(value)
        case .bool(let value): return .bool(value)
        default: return .null
        }
    }

    static func row(_ json: JSONValue) throws -> Row {
        guard case .object(let record) = json else { throw DecodeError("row is not an object") }
        var out: Row = [:]
        for entry in record.entries { out[entry.key.string] = scalar(entry.value) }
        return out
    }

    static func header(_ json: JSONValue) throws -> HeaderNode {
        HeaderNode(
            field: json["field"]?.text ?? "", value: scalar(json["value"] ?? .null),
            label: json["label"]?.text, span: json["span"]?.number.map { Int($0) },
            children: try (json["children"]?.array ?? []).map(header))
    }

    static func layout(_ json: JSONValue) throws -> PaneLayout {
        PaneLayout(
            rowHeaders: try (json["rowHeaders"]?.array ?? []).map(header),
            colHeaders: try (json["colHeaders"]?.array ?? []).map(header),
            panes: (json["panes"]?.array ?? []).map { p in
                Pane(
                    row: Int(p["row"]?.number ?? 0), col: Int(p["col"]?.number ?? 0),
                    marks: paneMarks(p["marks"]),
                    xAxis: p["xAxis"]?.text, yAxis: p["yAxis"]?.text,
                    layer: Int(p["layer"]?.number ?? 0))
            },
            axes: (json["axes"]?.array ?? []).map { a in
                let domain = a["domain"]?.array ?? []
                let value: Axis.Domain =
                    domain.first?.text != nil
                    ? .dates(domain[0].text ?? "", domain[1].text ?? "")
                    : .numbers(domain.first?.number ?? 0, domain.last?.number ?? 0)
                return Axis(
                    id: a["id"]?.text ?? "", field: a["field"]?.text ?? "",
                    orientation: Axis.Orientation(rawValue: a["orientation"]?.text ?? "x") ?? .x,
                    domain: value,
                    sharedBy: Axis.SharedBy(rawValue: a["sharedBy"]?.text ?? "pane") ?? .pane)
            })
    }

    /// A typed array goes through JSON.stringify as `{"0": 3, "1": 4}`
    static func paneMarks(_ json: JSONValue?) -> [UInt32] {
        if let items = json?.array { return items.map { UInt32($0.number ?? 0) } }
        guard case .object(let record)? = json else { return [] }
        var pairs: [(Int, UInt32)] = []
        for entry in record.entries {
            guard let index = Int(entry.key.string), let value = entry.value.number else {
                continue
            }
            pairs.append((index, UInt32(value)))
        }
        pairs.sort { $0.0 < $1.0 }
        return pairs.map { $0.1 }
    }

    static func format(_ json: JSONValue) -> ValueFormat? {
        if let name = json.text {
            switch name {
            case "number": return .number
            case "integer": return .integer
            case "compact": return .compact
            case "currency": return .currency
            case "percent": return .percent
            case "date": return .date
            case "month": return .month
            case "year": return .year
            default: return nil
            }
        }
        if let spec = json["d3"]?.text { return .d3(spec) }
        if let spec = json["time"]?.text { return .time(spec) }
        return nil
    }

    static func encoding(_ json: JSONValue) throws -> RenderEncoding {
        guard let mark = json["markType"]?.text, let markType = RenderMarkType(rawValue: mark)
        else { throw DecodeError("unknown mark type") }
        func strings(_ key: String) -> [String] { (json[key]?.array ?? []).compactMap(\.text) }
        func domain(_ value: JSONValue?) -> [Scalar]? { value?.array?.map(scalar) }
        var fields: [String: FieldInfo] = [:]
        if case .object(let record)? = json["fields"] {
            for entry in record.entries {
                fields[entry.key.string] = FieldInfo(
                    label: entry.value["label"]?.text,
                    format: entry.value["format"].flatMap(format))
            }
        }
        return RenderEncoding(
            markType: markType,
            color: json["color"].map {
                ColorEncoding(
                    field: $0["field"]?.text ?? "",
                    type: ColorEncoding.Kind(rawValue: $0["type"]?.text ?? "") ?? .discrete,
                    domain: domain($0["domain"]),
                    scheme: $0["scheme"]?.text.flatMap(ColorEncoding.Scheme.init))
            },
            size: json["size"].map {
                SizeEncoding(
                    field: $0["field"]?.text ?? "",
                    type: $0["type"]?.text.flatMap(ColorEncoding.Kind.init),
                    domain: domain($0["domain"]))
            },
            shape: json["shape"].map {
                ShapeEncoding(field: $0["field"]?.text ?? "", domain: domain($0["domain"]))
            },
            label: strings("label"), detail: strings("detail"), tooltip: strings("tooltip"),
            path: json["path"]?.text, stack: json["stack"]?.flag,
            barAxis: json["barAxis"]?.text.flatMap(RenderEncoding.BarAxis.init),
            key: json["key"] == nil ? nil : strings("key"), fields: fields)
    }
}

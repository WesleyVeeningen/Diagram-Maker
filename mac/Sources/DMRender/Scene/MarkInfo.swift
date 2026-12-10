import DMCore
import DMSpec
import Foundation

/// What a tooltip is made of, kept so it is written when a mark is hovered and not for every
/// mark of a million-mark scene.
struct TooltipSource: Sendable {
    struct Line: Sendable {
        var label: String
        var field: String
        var format: ValueFormat?
    }

    var rows: [Row] = []
    /// The header labels of each pane, outer to inner: its rows then its columns
    var paneTitles: [[String]] = []
    var colorField: String?
    var colorFormat: ValueFormat?
    var fallbackTitle = ""
    var lines: [Line] = []

    func tooltip(row: Int, pane: Int) -> Tooltip {
        let values = rows[row]
        var title = pane < paneTitles.count ? paneTitles[pane] : []
        if let colorField {
            title.append(formatValue(values[colorField] ?? .null, colorFormat))
        }
        return Tooltip(
            title: title.isEmpty ? fallbackTitle : title.joined(separator: " · "),
            rows: lines.map {
                TooltipRow(
                    label: $0.label, value: formatValue(values[$0.field] ?? .null, $0.format))
            })
    }
}

extension Scene {
    /// The tooltip of a mark
    public func tooltip(for mark: MarkRef) -> Tooltip {
        let batch = marks[mark.batch]
        return tooltips.tooltip(row: Int(batch.row[mark.index]), pane: batch.pane)
    }

    /// The mark's series colour as a CSS string, for the tooltip key
    public func color(of mark: MarkRef) -> String {
        palette[Int(marks[mark.batch].color[mark.index])]
    }

    /// The key of a mark
    public func key(of mark: MarkRef) -> MarkKey {
        marks[mark.batch].key[mark.index]
    }

    /// Every mark, in id order
    public var markRefs: [MarkRef] {
        var out: [MarkRef] = []
        out.reserveCapacity(markCount)
        for (b, batch) in marks.enumerated() {
            for i in 0..<batch.count {
                out.append(MarkRef(id: batch.firstID + i, batch: b, index: i))
            }
        }
        return out
    }
}

/// `JSON.stringify(key)`: the string a mark key is looked up by
public func keyID(_ key: MarkKey) -> String {
    "[" + key.map(jsonText).joined(separator: ",") + "]"
}

private func jsonText(_ value: Scalar) -> String {
    switch value {
    case .null: return "null"
    case .bool(let flag): return flag ? "true" : "false"
    case .number(let n): return n.isFinite ? jsString(n) : "null"
    case .string(let text): return jsonTextWithSurrogates(text)
    }
}

private func jsonTextWithSurrogates(_ text: JSString) -> String {
    var out = "\""
    let units = text.units
    var i = 0
    while i < units.count {
        let unit = units[i]
        if unit >= 0xD800 && unit <= 0xDBFF, i + 1 < units.count,
            units[i + 1] >= 0xDC00 && units[i + 1] <= 0xDFFF
        {
            out += String(decoding: [unit, units[i + 1]], as: UTF16.self)
            i += 2
            continue
        }
        switch unit {
        case 0x22: out += "\\\""
        case 0x5C: out += "\\\\"
        case 0x08: out += "\\b"
        case 0x0C: out += "\\f"
        case 0x0A: out += "\\n"
        case 0x0D: out += "\\r"
        case 0x09: out += "\\t"
        case ..<0x20: out += String(format: "\\u%04x", unit)
        case 0xD800...0xDFFF: out += String(format: "\\u%04x", unit)  // a lone surrogate
        default: out += String(decoding: [unit], as: UTF16.self)
        }
        i += 1
    }
    return out + "\""
}

import DMCore
import DMSpec
import Foundation

// Which marks a legend entry stands for, so pointing at it can highlight them. A port of
// src/ui/marks/legend.ts `keysFor`, reading the rows the scene keeps for its tooltips.

extension Scene {
    /// The keys of every mark whose value of the legend's field is the entry's. "Other" matches
    /// the members folded into it: every value the legend doesn't name. Empty for a legend that
    /// isn't about a field's members (a ramp or a size legend).
    public func markKeys(legend: Int, entry: Int) -> [MarkKey] {
        guard legends.indices.contains(legend) else { return [] }
        let l = legends[legend]
        guard l.kind == .categorical, let field = l.field, l.entries.indices.contains(entry)
        else { return [] }
        let picked = l.entries[entry]
        let folded = picked.label == "Other" && picked.value == .null
        let named = Set(l.entries.map(\.value))
        var out: [MarkKey] = []
        for batch in marks {
            for i in 0..<batch.count {
                let value = tooltips.rows[Int(batch.row[i])][field] ?? .null
                if folded ? !named.contains(value) : value == picked.value {
                    out.append(batch.key[i])
                }
            }
        }
        return out
    }
}

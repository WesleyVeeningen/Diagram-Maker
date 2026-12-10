import DMCore
import DMSpec

// Step 9: table calc filters. They run on the marks after every table calc and only hide marks;
// nothing in step 8 is computed again (architecture.md §6; port of
// src/compiler/filters/mask.ts).

/// A bound of a range test: a number, or a date as ISO text
public enum MarkBound: Hashable, Sendable {
    case number(Double)
    case text(String)
}

/// What a mark's value must pass to stay visible. `compile` resolves parameters and relative
/// dates up front, so a test is plain data and needs no clock.
public enum MarkTest: Hashable, Sendable {
    case list(values: [Scalar], exclude: Bool)
    /// Inclusive bounds, except `before`, which is exclusive (the end of a relative date)
    case range(min: MarkBound?, max: MarkBound?, before: String?, includeNull: Bool)
    case special(keep: SpecialKeep)
    case wildcard(mode: WildcardMode, pattern: JSString, exclude: Bool)
}

/// Numbers compare as numbers, dates as ISO text (which sorts like the dates themselves)
private func compare(_ lhs: Scalar, _ rhs: MarkBound) -> Int {
    if case .number(let a) = lhs, case .number(let b) = rhs { return a < b ? -1 : a > b ? 1 : 0 }
    let right: String
    switch rhs {
    case .number(let number): right = jsString(number)
    case .text(let text): right = text
    }
    let left = scalarText(lhs)
    return utf16Less(left, right) ? -1 : utf16Less(right, left) ? 1 : 0
}

func passes(_ value: Scalar, _ test: MarkTest) -> Bool {
    switch test {
    case .list(let values, let exclude):
        let inList = values.contains(value)
        return exclude ? !inList : inList

    case .range(let min, let max, let before, let includeNull):
        if value == .null { return includeNull }
        if case .bool = value { return false }
        if let min, compare(value, min) < 0 { return false }
        if let max, compare(value, max) > 0 { return false }
        if let before, compare(value, .text(before)) >= 0 { return false }
        return true

    case .special(let keep):
        return keep == .null ? value == .null : value != .null

    case .wildcard(let mode, let pattern, let exclude):
        // An empty pattern matches everything, nulls included
        if pattern.isEmpty { return !exclude }
        if value == .null { return exclude }
        let text = scalarText(value).lowercased()
        let needle = pattern.string.lowercased()
        let matches =
            switch mode {
            case .contains: text.contains(needle)
            case .startsWith: text.hasPrefix(needle)
            case .endsWith: text.hasSuffix(needle)
            case .exact: text == needle
            }
        return exclude ? !matches : matches
    }
}

extension MarkTable {
    /// The marks that stay visible
    func masked(column: String, test: MarkTest) -> MarkTable {
        let keep = (0..<rowCount).filter { passes(scalar(column, at: $0), test) }
        return keep.count == rowCount ? self : selecting(rows: keep)
    }
}

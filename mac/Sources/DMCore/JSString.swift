/// A string the way JavaScript sees it: a sequence of UTF-16 code units.
///
/// Swift's `String` cannot stand in for it in a workbook, for two reasons:
///
/// - `String ==` treats `é` and `e` + a combining accent as equal, while `===` in JavaScript
///   compares code units. Ids and members that differ only that way are different things.
/// - A JavaScript string may hold a lone surrogate (`"\ud800"`), which a Swift `String` can't.
///   `JSON.stringify` writes it back as an escape, so a file that has one only round-trips if
///   the value keeps it.
///
/// Equality, hashing and `utf16Less` all work on code units, so none of them normalises.
public struct JSString: Hashable, Sendable {
    public let units: [UInt16]

    public init(units: [UInt16]) {
        self.units = units
    }

    public init(_ string: String) {
        self.units = Array(string.utf16)
    }

    public static let empty = JSString(units: [])

    public var isEmpty: Bool { units.isEmpty }

    /// The text as a Swift `String`. A lone surrogate, which a `String` cannot hold, becomes
    /// U+FFFD, so use this to display text and never to compare or save it.
    public var string: String {
        String(decoding: units, as: UTF16.self)
    }

    /// True when some code unit is a surrogate without its partner.
    public var hasLoneSurrogate: Bool {
        var index = 0
        while index < units.count {
            let unit = units[index]
            if UTF16.isLeadSurrogate(unit) {
                if index + 1 < units.count, UTF16.isTrailSurrogate(units[index + 1]) {
                    index += 2
                    continue
                }
                return true
            }
            if UTF16.isTrailSurrogate(unit) { return true }
            index += 1
        }
        return false
    }

    /// `startsWith` on code units, like `String.prototype.startsWith`.
    public func hasPrefix(_ prefix: JSString) -> Bool {
        units.starts(with: prefix.units)
    }

    public func hasPrefix(_ prefix: String) -> Bool {
        units.starts(with: prefix.utf16)
    }

    /// The code units after the first `count`, like `slice(count)`.
    public func dropFirst(_ count: Int) -> JSString {
        JSString(units: Array(units.dropFirst(count)))
    }

    /// `string.trim() === ''`: nothing but the characters JavaScript counts as white space
    /// (tab, line feed, vertical tab, form feed, carriage return, space, no-break space, the
    /// Unicode space separators, line and paragraph separators and the byte order mark)
    public var isBlank: Bool {
        units.allSatisfy { unit in
            switch unit {
            case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F,
                0x3000, 0xFEFF:
                true
            default:
                false
            }
        }
    }

    public static func + (lhs: JSString, rhs: JSString) -> JSString {
        JSString(units: lhs.units + rhs.units)
    }
}

extension JSString: ExpressibleByStringLiteral {
    public init(stringLiteral value: String) {
        self.init(value)
    }
}

extension JSString: CustomStringConvertible {
    public var description: String { string }
}

/// `a < b` for JavaScript's default `sort()`: strings compared code unit by code unit, so
/// `😀` (surrogates, `D83D`) sorts before `｡` (`FF61`) even though its scalar is larger.
/// Swift's `<` on `String` is a different order (canonical equivalence, then scalars).
public func utf16Less(_ lhs: JSString, _ rhs: JSString) -> Bool {
    lhs.units.lexicographicallyPrecedes(rhs.units)
}

public func utf16Less(_ lhs: String, _ rhs: String) -> Bool {
    lhs.utf16.lexicographicallyPrecedes(rhs.utf16)
}

/// Swift's `==` on `String`, minus the normalisation: equal only when the scalars are.
/// Use it for ids and members that are held as plain `String`.
public func exactlyEqual(_ lhs: String, _ rhs: String) -> Bool {
    lhs.unicodeScalars.elementsEqual(rhs.unicodeScalars)
}

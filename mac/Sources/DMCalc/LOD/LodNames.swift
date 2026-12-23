// The names an LOD column goes by, and finding them in SQL again (port of the helpers in
// src/calc/lod/token.ts). The column name itself is made in SQL/LodToken.swift.

/// The keys of the FIXED columns some SQL reads, in order of first use
func fixedKeysIn(_ sql: String) -> [String] {
    var keys: [String] = []
    for name in quotedNames(sql) {
        guard let key = hexKey(name, after: lodFixedPrefix), !keys.contains(key) else { continue }
        keys.append(key)
    }
    return keys
}

/// True when the SQL reads an INCLUDE or EXCLUDE column
func readsViewLod(_ sql: String) -> Bool {
    quotedNames(sql).contains { hexKey($0, after: lodViewPrefix) != nil }
}

/// `"$lod_<key>"` without its quotes is a FIXED column when the key is lower-case hex only. The
/// join columns `"$lod_<key>$0"` are not columns of a calc, so they never match.
private func hexKey(_ name: String, after prefix: String) -> String? {
    guard name.hasPrefix(prefix) else { return nil }
    let key = name.dropFirst(prefix.count)
    guard !key.isEmpty,
        key.utf8.allSatisfy({ ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) })
    else { return nil }
    return String(key)
}

/// Every double-quoted identifier in some SQL, skipping string literals, so text a user typed
/// (`'"$lod_…"'`) never reads as a column
private func quotedNames(_ sql: String) -> [String] {
    let units = Array(sql.utf16)
    var names: [String] = []
    var index = 0
    while index < units.count {
        let quote = units[index]
        guard quote == 0x22 || quote == 0x27 else {
            index += 1
            continue
        }
        // Up to the closing quote; a doubled quote is an escaped one
        var text: [UInt16] = []
        index += 1
        while index < units.count {
            if units[index] == quote {
                if index + 1 >= units.count || units[index + 1] != quote { break }
                index += 1
            }
            text.append(units[index])
            index += 1
        }
        index += 1
        if quote == 0x22 { names.append(String(decoding: text, as: UTF16.self)) }
    }
    return names
}

/// The FIXED column for a key, and the names of its CTE and join columns. The key is hex, so
/// none of these need quoting beyond the double quotes.
struct FixedNames {
    let cte: String
    let value: String
    let key: String

    init(_ key: String) {
        self.key = key
        cte = "lod_\(key)"
        value = "\"\(lodFixedPrefix)\(key)\""
    }

    func dim(_ index: Int) -> String { "\"\(lodFixedPrefix)\(key)$\(index)\"" }
}

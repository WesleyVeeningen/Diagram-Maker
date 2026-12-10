// The column an LOD expression compiles to (port of src/calc/lod/token.ts, the part the calc
// SQL needs). Every LOD expression gets a column name made from what it computes, like
// `"$lod_0f3a…"` for a FIXED and `"$vlod_9c21…"` for an INCLUDE or EXCLUDE. The same expression
// gets the same name wherever it is written, so the compiler can join the column in once and every
// calc that reads it agrees. The joins themselves belong to the LOD issue (#107).

private let fixedPrefix = "$lod_"
private let viewPrefix = "$vlod_"

func lodToken(
    _ type: LodType, dims: [Expr], body: Expr, _ translator: any NodeTranslator
) throws -> String {
    var parts = [type.rawValue]
    for dim in dims { parts.append(try translator.visit(dim)) }
    parts.append(try translator.visit(body))
    let key = lodHash(parts.joined(separator: "\u{1}"))
    return try quoteIdentifier("\(type == .fixed ? fixedPrefix : viewPrefix)\(key)")
}

/// Two 32-bit FNV-1a hashes with different seeds, as 16 hex digits. Not for security: it only has
/// to tell apart the handful of LODs in one workbook. It reads UTF-16 code units, as the web does.
private func lodHash(_ text: String) -> String {
    var a: UInt32 = 0x811c_9dc5
    var b: UInt32 = 0x050c_5d1f
    for unit in text.utf16 {
        a = (a ^ UInt32(unit)) &* 0x0100_0193
        b = (b ^ UInt32(unit)) &* 0x0100_0193
    }
    func hex(_ n: UInt32) -> String {
        let digits = String(n, radix: 16)
        return String(repeating: "0", count: 8 - digits.count) + digits
    }
    return hex(a) + hex(b)
}

import Foundation

/// The numbers a chart must show, computed from the CSV file itself, the way a reader of the
/// file would: no DuckDB, no compiler. Fields are split by RFC 4180 (quotes, doubled quotes,
/// commas and newlines inside quotes). Money is summed in integer cents, so the truth is exact.
struct CSVTruth {
    /// Rows by region, null regions under ""
    var rows: [String: Int] = [:]
    /// Sales in cents by region, rows with an empty Sales left out (SQL's SUM skips nulls)
    var salesCents: [String: Int] = [:]
    /// Rows by region with a Sales value (COUNT(Sales))
    var salesCount: [String: Int] = [:]

    var regions: [String] { salesCents.keys.filter { !$0.isEmpty }.sorted() }

    func sales(_ region: String) -> Double { Double(salesCents[region] ?? 0) / 100 }

    struct Failure: Error, CustomStringConvertible {
        var description: String
    }

    /// Reads `url`, grouping `measure` by `dimension` (column names from the header). Rows whose
    /// `excluding.column` holds `excluding.value` are left out, as an exclude filter would.
    static func read(
        _ url: URL, dimension: String = "region", measure: String = "sales",
        excluding: (column: String, value: String)? = nil
    ) throws -> CSVTruth {
        let data = try Data(contentsOf: url, options: .alwaysMapped)
        var truth = CSVTruth()
        var header: [String]?
        var dimensionIndex = -1
        var measureIndex = -1
        var excludedIndex = -1
        var currentExcluded = ""

        var field: [UInt8] = []
        field.reserveCapacity(64)
        var column = 0
        var inQuotes = false
        var currentDimension = ""
        var currentMeasure: String?
        var headerFields: [String] = []

        func endField() {
            let text = String(decoding: field, as: UTF8.self)
            if header == nil {
                headerFields.append(text)
            } else if column == dimensionIndex {
                currentDimension = text
            } else if column == measureIndex {
                currentMeasure = text.isEmpty ? nil : text
            }
            if header != nil && column == excludedIndex { currentExcluded = text }
            field.removeAll(keepingCapacity: true)
            column += 1
        }

        func endRow() throws {
            if header == nil {
                header = headerFields
                guard let d = headerFields.firstIndex(of: dimension),
                    let m = headerFields.firstIndex(of: measure)
                else { throw Failure(description: "no \(dimension) or \(measure) column") }
                dimensionIndex = d
                measureIndex = m
                if let excluding {
                    guard let e = headerFields.firstIndex(of: excluding.column) else {
                        throw Failure(description: "no \(excluding.column) column")
                    }
                    excludedIndex = e
                }
            } else if column > 1 && (excluding == nil || currentExcluded != excluding?.value) {
                truth.rows[currentDimension, default: 0] += 1
                if let text = currentMeasure {
                    guard let cents = Self.cents(text) else {
                        throw Failure(description: "\(measure) \"\(text)\" is not money")
                    }
                    truth.salesCents[currentDimension, default: 0] += cents
                    truth.salesCount[currentDimension, default: 0] += 1
                }
            }
            column = 0
            currentDimension = ""
            currentMeasure = nil
            currentExcluded = ""
        }

        let quote = UInt8(ascii: "\"")
        let comma = UInt8(ascii: ",")
        let newline = UInt8(ascii: "\n")
        let carriage = UInt8(ascii: "\r")
        try data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            var i = 0
            let count = bytes.count
            while i < count {
                let byte = bytes[i]
                if inQuotes {
                    if byte == quote {
                        if i + 1 < count && bytes[i + 1] == quote {
                            field.append(quote)
                            i += 1
                        } else {
                            inQuotes = false
                        }
                    } else {
                        field.append(byte)
                    }
                } else if byte == quote {
                    inQuotes = true
                } else if byte == comma {
                    endField()
                } else if byte == newline {
                    endField()
                    try endRow()
                } else if byte != carriage {
                    field.append(byte)
                }
                i += 1
            }
            if !field.isEmpty || column > 0 {
                endField()
                try endRow()
            }
        }
        return truth
    }

    /// "590.00" -> 59000, "-3.5" -> -350
    static func cents(_ text: String) -> Int? {
        let negative = text.hasPrefix("-")
        let body = negative ? text.dropFirst() : Substring(text)
        let parts = body.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2, let whole = Int(parts[0].isEmpty ? "0" : parts[0]) else {
            return nil
        }
        var fraction = parts.count == 2 ? String(parts[1]) : ""
        guard fraction.count <= 2 else { return nil }
        while fraction.count < 2 { fraction += "0" }
        guard let hundredths = Int(fraction) else { return nil }
        let value = whole * 100 + hundredths
        return negative ? -value : value
    }
}

/// A seeded orders file of any size, written by the test so the 100,000-row variant needs no
/// node and no download. Same header as `fixtures/orders.csv`, with its awkward parts: empty
/// fields, quoted names with commas and doubled quotes, non-ASCII places.
enum OrdersFile {
    static let header =
        "order_id,order_date,ship_date,customer_name,region,state,city,category,sub_category,segment,product,sales,quantity,discount,profit"

    static let places: [(String, String, String)] = [
        ("North", "Noord-Holland", "Amsterdam"), ("North", "Skåne", "Malmö"),
        ("South", "São Paulo", "São Paulo"), ("South", "Andalucía", "Sevilla"),
        ("East", "Małopolska", "Kraków"), ("East", "Tokyo", "東京"),
        ("West", "Zürich", "Zürich"), ("West", "Bretagne", "Rennes"),
    ]
    static let products: [(String, String, String, Int)] = [
        ("Office Supplies", "Paper", "Copy Paper A4 500", 490),
        ("Furniture", "Chairs", "Ergo Mesh Chair", 19450),
        ("Technology", "Accessories", "USB-C Hub 7-in-1", 5900),
        ("Technology", "Phones", "Phone \"Pro\" 128GB", 89900),
    ]
    static let names = ["Anna de Vries", "\"Ng, Lin\"", "José Álvarez", "\"O\"\"Brien, Pat\""]

    static func write(rows: Int, to url: URL, seed: UInt64 = 20_260_229) throws {
        var state = seed
        func next() -> UInt64 {
            // SplitMix64
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
        var text = header + "\n"
        text.reserveCapacity(rows * 150)
        for row in 0..<rows {
            let place = places[Int(next() % UInt64(places.count))]
            let product = products[Int(next() % UInt64(products.count))]
            let quantity = Int(next() % 9) + 1
            let cents = product.3 * quantity - Int(next() % 100)
            let sales = next() % 100 == 0 ? "" : String(format: "%d.%02d", cents / 100, cents % 100)
            let name = names[Int(next() % UInt64(names.count))]
            let day = Int(next() % 28) + 1
            let month = Int(next() % 12) + 1
            text +=
                "ORD-\(row),2024-\(String(format: "%02d", month))-\(String(format: "%02d", day)),,"
                + "\(name),\(place.0),\(place.1),\(place.2),\(product.0),\(product.1),Consumer,"
                + "\(product.2.contains("\"") ? "\"Phone \"\"Pro\"\" 128GB\"" : product.2),"
                + "\(sales),\(quantity),0,1.00\n"
        }
        try Data(text.utf8).write(to: url)
    }
}

import DMCore
import DMSpec
import Testing

@testable import DMQuery

// Ported from src/data/infer.test.ts: the same cases, so both apps infer the same fields.

@Suite struct NaturalDataTypeTests {
    @Test func `maps DuckDB types to data types`() {
        #expect(naturalDataType("BIGINT") == .integer)
        #expect(naturalDataType("UBIGINT") == .integer)
        #expect(naturalDataType("HUGEINT") == .integer)
        #expect(naturalDataType("DOUBLE") == .float)
        #expect(naturalDataType("DECIMAL(18,3)") == .float)
        #expect(naturalDataType("BOOLEAN") == .boolean)
        #expect(naturalDataType("DATE") == .date)
        #expect(naturalDataType("TIMESTAMP") == .datetime)
        #expect(naturalDataType("TIMESTAMP WITH TIME ZONE") == .datetime)
        #expect(naturalDataType("VARCHAR") == .string)
    }

    @Test func `leaves types we can only show as text nil`() {
        #expect(naturalDataType("TIME") == nil)
        #expect(naturalDataType("UUID") == nil)
        #expect(naturalDataType("VARCHAR[]") == nil)
        #expect(naturalDataType("STRUCT(a INTEGER)") == nil)
    }
}

@Suite struct ClassifyTextTests {
    @Test func `reads numbers, booleans and blanks`() {
        #expect(classifyText("42") == .integer)
        #expect(classifyText("-7") == .integer)
        #expect(classifyText("0") == .integer)
        #expect(classifyText("3.14") == .float)
        #expect(classifyText(".5") == .float)
        #expect(classifyText("1e6") == .float)
        #expect(classifyText("TRUE") == .boolean)
        #expect(classifyText("false") == .boolean)
        #expect(classifyText("   ") == .null)
    }

    @Test func `keeps codes with leading zeros and huge numbers as text`() {
        #expect(classifyText("00123") == .string)
        #expect(classifyText("1234567890123456789012") == .string)
        #expect(classifyText("123456789012345678") == .integer)
    }

    @Test func `accepts real dates only, including leap days`() {
        #expect(classifyText("2024-02-29") == .date)
        #expect(classifyText("2000-02-29") == .date)
        #expect(classifyText("2023-02-29") == .string)
        #expect(classifyText("1900-02-29") == .string)
        #expect(classifyText("2024-13-01") == .string)
        #expect(classifyText("2024-04-31") == .string)
    }

    @Test func `reads datetimes with or without seconds`() {
        #expect(classifyText("2024-02-29 13:05") == .datetime)
        #expect(classifyText("2024-02-29T13:05:09") == .datetime)
        #expect(classifyText("2024-02-29 13:05:09.123") == .datetime)
        #expect(classifyText("2024-02-29 24:00") == .string)
    }

    @Test func `treats other date formats as text`() {
        // TRY_CAST can't read these the same way everywhere, so we don't guess
        #expect(classifyText("29/02/2024") == .string)
        #expect(classifyText("Feb 29, 2024") == .string)
    }

    // Cases the TypeScript regexes decide in a way a Swift port could easily get wrong
    @Test(arguments: [
        ("١٢٣", TextClass.string),  // Arabic-Indic digits: \d is ASCII only
        ("+5", .integer), ("+.5", .float), ("5.", .float), ("-0", .integer), ("01", .string),
        ("0.5", .float), ("00.5", .string), ("1e", .string), ("1e+5", .float), ("e5", .string),
        (".", .string), ("-", .string), ("1.5.2", .string), ("1_000", .string),
        ("  42  ", .integer), ("\u{A0}42\u{FEFF}", .integer), ("True", .boolean), ("yes", .string),
        ("2024-02-29 13:05:09.", .string), ("2024-02-29 13:05:", .string),
        ("2024-02-29  13:05", .string), ("2024-02-29 13:05:60", .string),
        ("2024-02-29 13:60", .string), ("2024-2-29", .string), ("2024-02-29x", .string),
    ])
    func `matches the JavaScript patterns`(value: String, expected: TextClass) {
        #expect(classifyText(value) == expected)
    }
}

@Suite struct InferTextTypeTests {
    @Test func `skips nulls and blanks`() {
        #expect(inferTextType([nil, "1", nil, "", "2"]) == .integer)
    }

    @Test func `is text when there are no values at all`() {
        #expect(inferTextType([]) == .string)
        #expect(inferTextType([nil, nil]) == .string)
    }

    @Test func `widens whole numbers among decimals, and dates among datetimes`() {
        #expect(inferTextType(["1", "2.5"]) == .float)
        #expect(inferTextType(["2024-01-01", "2024-01-02 10:00"]) == .datetime)
    }

    @Test func `lets a type win a mixed column when it covers nearly all values`() {
        let values: [String?] = (0..<19).map { String($0) } + ["N/A"]
        #expect(inferTextType(values) == .integer)
    }

    @Test func `stays text when the mix is too even`() {
        #expect(inferTextType(["1", "2", "abc"]) == .string)
        #expect(inferTextType(["2024-01-01", "soon"]) == .string)
    }
}

@Suite struct PrettyNameTests {
    @Test func `turns column names into field names`() {
        #expect(prettyName("order_date") == "Order Date")
        #expect(prettyName("customer_id") == "Customer ID")
        #expect(prettyName("sales") == "Sales")
        #expect(prettyName("Sub-Category") == "Sub-Category")
        #expect(prettyName("OrderDate") == "OrderDate")
        #expect(prettyName("  spaced__out_ ") == "Spaced Out")
    }

    @Test func `handles unicode`() {
        #expect(prettyName("città") == "Città")
        #expect(prettyName("東京") == "東京")
        #expect(prettyName("łódź_region") == "Łódź Region")
    }

    @Test func `keeps names that would end up empty`() {
        #expect(prettyName("___") == "___")
    }
}

@Suite struct GuessGeoRoleTests {
    @Test func `finds geographic columns by name`() {
        #expect(guessGeoRole("Country", .string) == .country)
        #expect(guessGeoRole("state_province", .string) == .state)
        #expect(guessGeoRole("city", .string) == .city)
        #expect(guessGeoRole("Postal Code", .integer) == .postcode)
        #expect(guessGeoRole("lat", .float) == .latitude)
        #expect(guessGeoRole("LNG", .float) == .longitude)
    }

    @Test func `needs the right type`() {
        #expect(guessGeoRole("latitude", .string) == nil)
        #expect(guessGeoRole("city", .integer) == nil)
        #expect(guessGeoRole("region", .string) == nil)
    }
}

@Suite struct InferFieldTests {
    @Test func `makes numbers continuous SUM measures`() {
        let field = inferField(ColumnInfo(name: "sales", sqlType: "DOUBLE"), values: [])
        #expect(
            field
                == ColumnField(
                    base: FieldBase(
                        id: "sales", name: "Sales", dataType: .float, role: .measure,
                        kind: .continuous, defaultAggregation: .sum),
                    column: "sales"))
    }

    @Test func `keeps ID-like numbers as measures`() {
        let field = inferField(ColumnInfo(name: "customer_id", sqlType: "BIGINT"), values: [])
        #expect(field.base.role == .measure)
    }

    @Test func `makes text, dates and booleans discrete dimensions`() {
        let text = inferField(ColumnInfo(name: "region", sqlType: "VARCHAR"), values: ["East"])
        #expect(text.base.role == .dimension && text.base.kind == .discrete)
        #expect(text.base.defaultAggregation == .countd)

        let date = inferField(ColumnInfo(name: "order_date", sqlType: "DATE"), values: [])
        #expect(date.base.dataType == .date && date.base.role == .dimension)
        #expect(date.base.kind == .discrete)
        #expect(date.base.defaultAggregation == .max)

        let flag = inferField(ColumnInfo(name: "returned", sqlType: "BOOLEAN"), values: [])
        #expect(flag.base.dataType == .boolean && flag.base.role == .dimension)
        #expect(flag.base.kind == .discrete)
    }

    @Test func `reads dates and numbers stored as text`() {
        let date = inferField(
            ColumnInfo(name: "day", sqlType: "VARCHAR"), values: ["2024-02-29", nil])
        #expect(date.base.dataType == .date && date.base.role == .dimension)

        let amount = inferField(
            ColumnInfo(name: "amount", sqlType: "VARCHAR"), values: ["1.5", "2"])
        #expect(amount.base.dataType == .float && amount.base.role == .measure)
    }

    @Test func `averages latitude and longitude, and keeps numeric postcodes as dimensions`() {
        let lat = inferField(ColumnInfo(name: "Latitude", sqlType: "DOUBLE"), values: [])
        #expect(lat.base.geoRole == .latitude && lat.base.role == .measure)
        #expect(lat.base.defaultAggregation == .avg)

        let zip = inferField(ColumnInfo(name: "zip", sqlType: "BIGINT"), values: [])
        #expect(zip.base.geoRole == .postcode && zip.base.role == .dimension)
        #expect(zip.base.kind == .discrete)
    }

    @Test func `shows types we only have as text as strings`() {
        let field = inferField(ColumnInfo(name: "tags", sqlType: "VARCHAR[]"), values: [])
        #expect(field.base.dataType == .string && field.base.role == .dimension)
    }

    @Test func `is a string dimension when the column is all null`() {
        let field = inferField(ColumnInfo(name: "empty", sqlType: "VARCHAR"), values: [nil, nil])
        #expect(field.base.dataType == .string && field.base.role == .dimension)
    }
}

@Suite struct InferFieldsTests {
    @Test func `uses the column names as ids, in column order`() {
        let fields = inferFields(
            [
                ColumnInfo(name: "region", sqlType: "VARCHAR"),
                ColumnInfo(name: "sales", sqlType: "DOUBLE"),
            ],
            sample: [["region": "East"]])
        #expect(fields.map(\.base.id) == ["region", "sales"])
    }

    @Test func `keeps ids free of the reserved dollar and names unique`() {
        let fields = inferFields(
            [
                ColumnInfo(name: "$amount", sqlType: "DOUBLE"),
                ColumnInfo(name: "order_id", sqlType: "VARCHAR"),
                ColumnInfo(name: "Order ID", sqlType: "VARCHAR"),
            ], sample: [])
        #expect(fields.map(\.base.id) == ["_$amount", "order_id", "Order ID"])
        #expect(fields.map(\.base.name) == ["$amount", "Order ID", "Order ID (2)"])
    }

    @Test func `works with unicode column names`() {
        let fields = inferFields(
            [ColumnInfo(name: "Stadt_Zürich", sqlType: "VARCHAR")],
            sample: [["Stadt_Zürich": "Zürich"]])
        #expect(fields[0].base.id == "Stadt_Zürich" && fields[0].base.name == "Stadt Zürich")
    }
}

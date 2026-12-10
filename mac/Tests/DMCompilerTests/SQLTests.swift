import DMCore
import DMSpec
import Testing

@testable import DMCompiler

@Suite struct SQLTests {
    // MARK: quoteId

    @Test func `quoteId wraps in double quotes`() {
        #expect(quoteId("region") == "\"region\"")
        #expect(quoteId("") == "\"\"")
    }

    @Test func `quoteId doubles every quote`() {
        #expect(quoteId("my \"quoted\" name") == "\"my \"\"quoted\"\" name\"")
        #expect(quoteId("\"") == "\"\"\"\"")
        #expect(quoteId("a\"\"b") == "\"a\"\"\"\"b\"")
    }

    @Test func `quoteId leaves everything else as it is`() {
        #expect(quoteId("Zürich ; DROP TABLE x --") == "\"Zürich ; DROP TABLE x --\"")
        #expect(quoteId("O'Brien") == "\"O'Brien\"")
        #expect(quoteId("日本語") == "\"日本語\"")
    }

    // MARK: literal

    @Test func `literal writes null, booleans and numbers`() throws {
        #expect(try literal(.null) == "NULL")
        #expect(try literal(.bool(true)) == "TRUE")
        #expect(try literal(.bool(false)) == "FALSE")
        #expect(try literal(.number(5)) == "5")
        #expect(try literal(.number(-0.5)) == "-0.5")
        #expect(try literal(.number(1e21)) == "1e+21")
        #expect(try literal(.number(0.1 + 0.2)) == "0.30000000000000004")
    }

    @Test func `literal doubles single quotes in text`() throws {
        #expect(try literal("O'Brien") == "'O''Brien'")
        #expect(try literal("'; DROP TABLE orders; --") == "'''; DROP TABLE orders; --'")
        #expect(try literal("") == "''")
        // A double quote is not special inside a string
        #expect(try literal("Monitor 27\" 4K") == "'Monitor 27\" 4K'")
    }

    @Test func `literal rejects numbers that are not finite`() {
        #expect(throws: SqlError("Can't use NaN in a query")) { try literal(.number(.nan)) }
        #expect(throws: SqlError("Can't use Infinity in a query")) {
            try literal(.number(.infinity))
        }
        #expect(throws: SqlError("Can't use -Infinity in a query")) {
            try literal(.number(-.infinity))
        }
    }

    @Test func `literal types dates when it is told the data type`() throws {
        #expect(try literal("2024-02-29", dataType: .date) == "DATE '2024-02-29'")
        #expect(try literal("2024-02-29", dataType: .string) == "'2024-02-29'")
        #expect(try literal("2024-02-29") == "'2024-02-29'")
        #expect(
            try literal("2024-02-29T13:45", dataType: .datetime) == "TIMESTAMP '2024-02-29 13:45'")
        #expect(
            try literal("2024-02-29 13:45:10.25", dataType: .datetime)
                == "TIMESTAMP '2024-02-29 13:45:10.25'")
    }

    @Test(arguments: [
        "2024-2-29", "2024-02-29 ", "2024-02-29'", "'; DROP TABLE x; --", "2024-02-29T00:00",
        "٢٠٢٤-٠٢-٢٩", "", "2024-02-29\n",
    ])
    func `literal never lets a bad date out of its quotes`(text: String) {
        #expect(throws: SqlError.self) {
            try literal(Scalar.string(JSString(text)), dataType: .date)
        }
    }

    @Test(arguments: [
        "2024-02-29", "2024-02-29T", "2024-02-29T1:00", "2024-02-29T13:45:1",
        "2024-02-29T13:45:10.", "2024-02-29T13:45'",
    ])
    func `literal never lets a bad datetime out of its quotes`(text: String) {
        #expect(throws: SqlError.self) {
            try literal(Scalar.string(JSString(text)), dataType: .datetime)
        }
    }

    // MARK: dates

    @Test func `date parts count from the start of the week`() {
        #expect(datePartSql(.year, "d", weekStart: .sunday) == "year(d)")
        #expect(datePartSql(.weekday, "d", weekStart: .sunday) == "(dayofweek(d) + 1)")
        #expect(datePartSql(.weekday, "d", weekStart: .monday) == "((isodow(d) - 1) + 1)")
        #expect(
            datePartSql(.week, "d", weekStart: .sunday)
                == "((dayofyear(d) - 1 + dayofweek(date_trunc('year', d))) // 7 + 1)")
        #expect(
            datePartSql(.week, "d", weekStart: .monday)
                == "((dayofyear(d) - 1 + (isodow(date_trunc('year', d)) - 1)) // 7 + 1)")
    }

    @Test func `truncating a date gives a date and truncating a datetime keeps its type`() {
        #expect(
            dateTruncSql(.month, "d", dataType: .date, weekStart: .sunday)
                == "CAST(date_trunc('month', d) AS DATE)")
        #expect(
            dateTruncSql(.month, "d", dataType: .datetime, weekStart: .sunday)
                == "date_trunc('month', d)")
        #expect(
            dateTruncSql(.hour, "d", dataType: .date, weekStart: .sunday) == "date_trunc('hour', d)"
        )
        #expect(
            dateTruncSql(.week, "d", dataType: .date, weekStart: .sunday)
                == "CAST((date_trunc('week', d + INTERVAL 1 DAY) - INTERVAL 1 DAY) AS DATE)")
        #expect(
            dateTruncSql(.week, "d", dataType: .date, weekStart: .monday)
                == "CAST(date_trunc('week', d) AS DATE)")
    }

    // MARK: aggregates

    @Test func `integers sum into a BIGINT and other types do not`() {
        #expect(aggregateSql(.sum, "x", dataType: .integer) == "CAST(SUM(x) AS BIGINT)")
        #expect(aggregateSql(.sum, "x", dataType: .float) == "SUM(x)")
        #expect(aggregateSql(.countd, "x", dataType: .string) == "COUNT(DISTINCT x)")
        #expect(
            aggregateSql(.attr, "x", dataType: .string)
                == "CASE WHEN MIN(x) IS NOT DISTINCT FROM MAX(x) THEN MIN(x) END")
        #expect(aggregateSql(.var, "x", dataType: .float) == "VAR_SAMP(x)")
    }

    @Test func `text and dates can be counted and compared, numbers do everything`() {
        #expect(!aggregationFits(.sum, .string))
        #expect(!aggregationFits(.avg, .date))
        #expect(aggregationFits(.countd, .string))
        #expect(aggregationFits(.min, .date))
        #expect(aggregationFits(.attr, .boolean))
        #expect(aggregationFits(.median, .integer))
        #expect(!aggregationFits(.agg, .float))
    }

    @Test func `aggregates return the type the renderer expects`() {
        #expect(aggregateType(.count, .string) == .integer)
        #expect(aggregateType(.avg, .integer) == .float)
        #expect(aggregateType(.sum, .integer) == .integer)
        #expect(aggregateType(.max, .date) == .date)
    }

    @Test func `a bin is a floor and a multiplication, anchored at zero`() throws {
        #expect(try binSql("\"sales\"", size: 100) == "FLOOR(\"sales\" / 100) * 100")
        #expect(try binSql("x", size: 2.5) == "FLOOR(x / 2.5) * 2.5")
        #expect(throws: SqlError.self) { try binSql("x", size: .nan) }
    }
}

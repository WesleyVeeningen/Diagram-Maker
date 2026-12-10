import DMCalc
import DMCore
import DMQuery
import DMSpec
import Foundation
import Testing

@testable import DMCompiler

/// The calc SQL run for real, on native DuckDB and `orders.csv` (port of the checks in
/// src/calc/sql/duckdb.test.ts): the semantics `src/calc/README.md` spells out, and the
/// profit-ratio answer in `fixtures/expected`.
@Suite struct CalcOnDuckDBTests {
    private static let scope = SqlScope(
        fields: TestSheets.orders.fields, parameters: [], weekStart: .sunday)

    /// Orders loaded once, then any number of queries
    private static func open() async throws -> DuckDBEngine {
        let engine = try DuckDBEngine()
        _ = try await engine.loadDataSource(
            .url(Fixtures.url("orders.csv")), options: LoadOptions(id: "orders"))
        return engine
    }

    private static func sql(_ formula: String, _ scope: SqlScope = scope) throws -> String {
        switch formulaToSql(formula, scope) {
        case .ok(let sql, _, _): return sql
        case .failed(let diagnostics):
            throw CalcSqlError("\(formula): \(diagnostics.map(\.message))")
        }
    }

    private static func value(_ formula: String, _ engine: DuckDBEngine, _ scope: SqlScope = scope)
        async throws -> JSONValue
    {
        let result = try await engine.run(
            "SELECT \(try sql(formula, scope)) AS v", tag: "test:calc")
        return DuckDB.objects(result)[0]["v"] ?? .null
    }

    private static func column(_ formula: String, _ engine: DuckDBEngine) async throws
        -> [JSONValue]
    {
        let result = try await engine.run(
            "SELECT \(try sql(formula)) AS v FROM \"dsv_orders\" ORDER BY \"order_id\", \"product\"",
            tag: "test:calc")
        return DuckDB.objects(result).map { $0["v"] ?? .null }
    }

    @Test func `every catalog example that is an equation holds`() async throws {
        let engine = try await Self.open()
        let equations = functionCatalog.filter {
            $0.category != .tableCalc && $0.example.contains(" = ") && !$0.example.contains("[")
                // The two sides differ in the last bits of a double
                && $0.example != "COT(PI()/4) = 1"
        }
        #expect(equations.count > 50)
        for def in equations {
            let held = try await Self.value(def.example, engine)
            #expect(held == .bool(true), "\(def.name): \(def.example)")
        }
        await engine.close()
    }

    @Test func `every function but the table calcs compiles, with fields too`() throws {
        for def in functionCatalog where def.category != .tableCalc {
            _ = try Self.sql(def.example)
        }
    }

    @Test func `operators follow Tableau, not DuckDB`() async throws {
        let engine = try await Self.open()
        let cases: [(String, JSONValue)] = [
            // x / 0 is NULL, integer / integer is a float
            ("7 / 2", .number(3.5)), ("7 / 0", .null), ("7.5 / 0", .null), ("7 % 3", .number(1)),
            ("-7 % 3", .number(-1)), ("7 % 0", .null), ("2 ^ 10", .number(1024)),
            ("-2 ^ 2", .number(4)), ("NULL + 1", .null), ("1 - NULL", .null), ("1 = NULL", .null),
            ("NULL = NULL", .null), ("TRUE AND NULL", .null), ("FALSE AND NULL", .bool(false)),
            ("TRUE OR NULL", .bool(true)), ("NOT (1 > 2)", .bool(true)),
            ("'a' + 'b'", .string("ab")), ("'a' + NULL", .null), ("3 IN (1, 2, 3)", .bool(true)),
            ("3 NOT IN (1, 2)", .bool(true)), ("3 NOT IN (1, NULL)", .null),
            // INTEGER * INTEGER would overflow 32 bits in DuckDB: integer arithmetic widens
            ("2147483647 * 2", .number(4_294_967_294)), ("2147483647 + 1", .number(2_147_483_648)),
            ("1.5 + 1", .number(2.5)),
            ("IF NULL THEN 1 ELSE 2 END", .number(2)),
            ("IF 1 > 2 THEN 1 ELSEIF NULL THEN 2 ELSEIF 3 > 2 THEN 3 END", .number(3)),
            ("IF 1 > 2 THEN 1 END", .null),
        ]
        for (formula, expected) in cases {
            let actual = try await Self.value(formula, engine)
            #expect(actual == expected, "\(formula) = \(actual), not \(expected)")
        }
        await engine.close()
    }

    @Test func `a function that would fail on one bad value gives NULL`() async throws {
        let engine = try await Self.open()
        for formula in [
            "SQRT(-1)", "LN(0)", "LOG(-5)", "ACOS(2)", "ASIN(2)", "POWER(-8, 1 / 3)",
            "CHAR(55296)", "CHAR(0)", "MAKEDATE(2024, 2, 30)", "DIV(1, 0)", "COT(0) * 0 + NULL",
            "DATEADD('year', 100000000, #2024-01-01#)", "INT('abc')", "DATE('nope')",
        ] {
            let actual = try await Self.value(formula, engine)
            #expect(actual == .null, "\(formula) = \(actual)")
        }
        await engine.close()
    }

    @Test func `two-argument MIN and MAX are NULL when either side is`() async throws {
        let engine = try await Self.open()
        let cases: [(String, JSONValue)] = [
            ("MIN(1, 2)", .number(1)), ("MAX(1, 2)", .number(2)), ("MIN(1, NULL)", .null),
            ("MAX(NULL, 2)", .null), ("MAX('a', 'b')", .string("b")),
        ]
        for (formula, expected) in cases {
            let actual = try await Self.value(formula, engine)
            #expect(actual == expected, "\(formula) = \(actual)")
        }
        await engine.close()
    }

    @Test func `DATEDIFF counts boundaries and weeks follow the week start`() async throws {
        let engine = try await Self.open()
        let cases: [(String, JSONValue)] = [
            ("DATEDIFF('year', #2023-12-31#, #2024-01-01#)", .number(1)),
            ("DATEDIFF('month', #2024-01-31#, #2024-02-01#)", .number(1)),
            ("DATEDIFF('day', #2024-01-01#, #2024-01-31#)", .number(30)),
            // Saturday to Sunday: a boundary when weeks start on Sunday, not on Monday
            ("DATEDIFF('week', #2024-01-06#, #2024-01-07#)", .number(1)),
            ("DATEDIFF('week', #2024-01-06#, #2024-01-07#, 'monday')", .number(0)),
            ("DATEPART('weekday', #2024-01-07#)", .number(1)),
            ("DATEPART('weekday', #2024-01-07#, 'monday')", .number(7)),
            ("DATEPART('week', #2024-01-01#)", .number(1)),
            ("DATETRUNC('week', #2024-01-10#)", .string("2024-01-07")),
            ("DATETRUNC('week', #2024-01-10#, 'monday')", .string("2024-01-08")),
            ("DATEADD('month', 1, #2024-01-31#)", .string("2024-02-29")),
        ]
        for (formula, expected) in cases {
            let actual = try await Self.value(formula, engine)
            #expect(actual == expected, "\(formula) = \(actual)")
        }
        // The data source's week start is the default for week parts
        var monday = Self.scope
        monday.weekStart = .monday
        let weekday = try await Self.value("DATEPART('weekday', #2024-01-07#)", engine, monday)
        #expect(weekday == .number(7))
        await engine.close()
    }

    @Test func `row-level formulas read the order lines`() async throws {
        let engine = try await Self.open()
        // 50 lines, none of them divided by zero
        let division = try await Self.column("[Sales] / 0", engine)
        #expect(division.count == 50)
        #expect(division.allSatisfy { $0 == .null })
        // [Quantity] is an INTEGER column: the product must not overflow 32 bits
        let wide = try await Self.column("[Quantity] * 1000000000", engine)
        #expect(wide.contains { if case .number(let n) = $0 { n > 2_147_483_647 } else { false } })
        // A NULL profit stays NULL, ZN makes it 0
        let profit = try await Self.column("[Profit]", engine)
        let zeroed = try await Self.column("ZN([Profit])", engine)
        #expect(profit.filter { $0 == .null }.count == 2)
        #expect(zeroed.filter { $0 == .null }.isEmpty)
        await engine.close()
    }

    @Test func `strings, regular expressions and the pre-check`() async throws {
        let engine = try await Self.open()
        let cases: [(String, JSONValue)] = [
            ("REGEXP_EXTRACT('abc 123', '(\\d+)')", .string("123")),
            ("REGEXP_EXTRACT('abc', '(\\d+)')", .null),
            ("REGEXP_EXTRACT_NTH('ab12', '([a-z]+)(\\d+)', 2)", .string("12")),
            ("REGEXP_MATCH('Chair', '^Ch')", .bool(true)),
            ("REGEXP_REPLACE('a1b2', '\\d', '')", .string("ab")),
            ("PROPER('new york-city')", .string("New York-City")),
            ("FINDNTH('a-b-c', '-', 2)", .number(4)),
            ("SPLIT('a-b-c', '-', -1)", .string("c")),
            ("LEFT('Furniture', 3)", .string("Fur")),
            ("DATEPARSE('dd.MM.yyyy', '31.01.2024')", .string("2024-01-31T00:00:00")),
        ]
        for (formula, expected) in cases {
            let actual = try await Self.value(formula, engine)
            #expect(actual == expected, "\(formula) = \(actual)")
        }
        await engine.close()

        // A literal pattern RE2 can't run is refused before the query, with the pattern underlined
        for (formula, message) in [
            (
                "REGEXP_MATCH('a', '(?<=a)b')",
                "Lookahead and lookbehind are not supported in patterns."
            ),
            ("REGEXP_MATCH('a', '(a)\\1')", "Backreferences are not supported in patterns."),
            ("REGEXP_MATCH('a', '(')", "\"(\" is not a valid pattern."),
            (
                "REGEXP_EXTRACT('abc', 'abc')",
                "The pattern needs a group in parentheses to extract, like (\\d+)."
            ),
            ("REGEXP_EXTRACT_NTH('ab', '(a)', 2)", "The pattern has fewer than 2 groups."),
        ] {
            let result = formulaToSql(formula, Self.scope)
            #expect(result.diagnostics.first?.message == message, "\(formula)")
        }
    }

    @Test func `arguments that change the SQL must be literals`() {
        for formula in [
            "DATEADD([Region], 1, [Order Date])", "DATEPARSE([Region], [City])",
            "DATEPART('nope', [Order Date])", "DATEPART('week', [Order Date], 'friday')",
            "PERCENTILE([Sales], [Sales])",
        ] {
            let result = formulaToSql(formula, Self.scope)
            #expect(!result.isOK, "\(formula) compiled to \(result.sql ?? "")")
        }
    }

    @Test func `nothing the user typed is pasted into SQL as it is`() async throws {
        let engine = try await Self.open()
        let text = "x'); DROP TABLE ds_orders; --"
        let literal = try Self.sql("'\(text.replacingOccurrences(of: "'", with: "''"))'")
        #expect(literal == "'x''); DROP TABLE ds_orders; --'")
        let echoed = try await Self.value(
            "'\(text.replacingOccurrences(of: "'", with: "''"))'", engine)
        #expect(echoed == .string(JSString(text)))

        // A field named with a quote is quoted, not trusted
        let odd = Field.column(
            ColumnField(
                base: FieldBase(
                    id: "we\"ird", name: "Odd \"name\"", dataType: .float, role: .measure,
                    kind: .continuous, defaultAggregation: .sum),
                column: "weird"))
        var scope = Self.scope
        scope.fields.append(odd)
        #expect(try Self.sql("[Odd \"name\"] + 1", scope) == "(\"we\"\"ird\" + 1)")

        // A NUL, or a number that isn't one, is refused
        #expect(formulaToSql("'a\u{0}b'", Self.scope).isOK == false)
        #expect(formulaToSql("1e999", Self.scope).isOK == false)
        await engine.close()
    }

    @Test func `parameters are constants from their current value`() async throws {
        let engine = try await Self.open()
        let parameter = Parameter(
            id: "top_n", name: "Top N", dataType: .integer, value: .number(7),
            allowed: .all)
        var scope = Self.scope
        scope.parameters = [parameter]
        #expect(try Self.sql("[Parameters].[Top N] * 2", scope) == "(CAST(7 AS BIGINT) * 2)")
        let doubled = try await Self.value("[Parameters].[Top N] * 2", engine, scope)
        #expect(doubled == .number(14))

        scope.parameters[0].value = .number(8)
        let changed = try await Self.value("[Parameters].[top n]", engine, scope)
        #expect(changed == .number(8))
        await engine.close()
    }

    // MARK: Calculated fields in the compiler

    private static func ordersWith(_ calc: CalcField) -> DataSource {
        var dataSource = TestSheets.orders
        dataSource.fields.append(.calc(calc))
        return dataSource
    }

    private static func calc(
        _ id: String, _ formula: String, dataType: DataType, role: Role, aggregation: Aggregation
    ) -> CalcField {
        CalcField(
            base: FieldBase(
                id: Id(id), name: JSString(id), dataType: dataType, role: role,
                kind: role == .measure ? .continuous : .discrete, defaultAggregation: aggregation),
            formula: JSString(formula))
    }

    @Test func `a row-level calc is a column of the rows stage, read by its id`() async throws {
        let calc = Self.calc(
            "margin", "[Profit] / [Sales]", dataType: .float, role: .measure, aggregation: .avg)
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "margin", aggregation: "avg")],
            rows: [TestSheets.pill("p1", "category")])
        let result = compile(sheet, Self.ordersWith(calc))
        let view = try #require(result.view, "\(result.diagnostics.map(\.message))")
        let sql = try #require(view.sql)
        #expect(sql.contains("rows AS ("))
        #expect(sql.contains("AS \"margin\""))
        #expect(sql.contains("AVG(\"margin\")"))
    }

    @Test func `a row-level calc that reads another calc inlines it`() throws {
        let first = Self.calc(
            "double", "[Sales] * 2", dataType: .float, role: .measure, aggregation: .sum)
        let second = Self.calc(
            "double_plus", "[double] + 1", dataType: .float, role: .measure, aggregation: .sum)
        var dataSource = Self.ordersWith(first)
        dataSource.fields.append(.calc(second))
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "double_plus", aggregation: "sum")],
            rows: [TestSheets.pill("p1", "category")])
        let result = compile(sheet, dataSource)
        let sql = try #require(result.view?.sql, "\(result.diagnostics.map(\.message))")
        #expect(sql.contains("(((\"sales\" * 2)) + 1) AS \"double_plus\""))
        #expect(!sql.contains("\"double\""))
    }

    @Test func `an aggregate calc compiles inline as an AGG measure`() throws {
        let calc = Self.calc(
            "profit_ratio", "SUM([Profit]) / SUM([Sales])", dataType: .float, role: .measure,
            aggregation: .agg)
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "profit_ratio", aggregation: "agg")],
            rows: [TestSheets.pill("p1", "category")])
        let result = compile(sheet, Self.ordersWith(calc))
        let view = try #require(result.view, "\(result.diagnostics.map(\.message))")
        #expect(view.plan.columns.last?.sql == "(SUM(\"profit\") / NULLIF(SUM(\"sales\"), 0))")
        #expect(!(view.sql ?? "").contains("rows AS ("))
    }

    @Test func `fixtures expected profit ratio by category is reproduced`() async throws {
        let calc = Self.calc(
            "profit_ratio", "SUM([Profit]) / SUM([Sales])", dataType: .float, role: .measure,
            aggregation: .agg)
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "profit_ratio", aggregation: "agg")],
            rows: [TestSheets.pill("p1", "category")])
        let view = try #require(compile(sheet, Self.ordersWith(calc)).view)
        let rows = try await DuckDB.rows(of: try #require(view.sql))

        let expected = try #require(
            try Fixtures.json("expected/profit-ratio-by-category.json")["result"]?.array)
        #expect(rows.count == expected.count)
        for (row, want) in zip(rows, expected) {
            #expect(row["d0"] == want["category"])
            guard case .number(let ratio)? = row["m0"],
                case .number(let wanted)? = want["profit_ratio"]
            else {
                Issue.record("not numbers: \(row)")
                continue
            }
            // The expected file rounds ratios to 4 decimals
            #expect(abs(ratio - wanted) < 0.00005, "\(String(describing: want["category"]))")
        }
    }

    @Test func `an aggregate calc can't be read per row, and a row calc can't be AGG`() throws {
        let aggregate = Self.calc(
            "profit_ratio", "SUM([Profit]) / SUM([Sales])", dataType: .float, role: .measure,
            aggregation: .agg)
        var sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "profit_ratio", aggregation: "sum")],
            rows: [TestSheets.pill("p1", "category")])
        var result = compile(sheet, Self.ordersWith(aggregate))
        #expect(result.view == nil)
        #expect(
            result.diagnostics.first?.message
                == "\"profit_ratio\" aggregates itself, so it can only be AGG")

        let row = Self.calc(
            "margin", "[Profit] / [Sales]", dataType: .float, role: .measure, aggregation: .avg)
        sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "margin", aggregation: "agg")],
            rows: [TestSheets.pill("p1", "category")])
        result = compile(sheet, Self.ordersWith(row))
        #expect(result.view == nil)
        #expect(
            result.diagnostics.first?.message
                == "\"margin\" can only be aggregated by its own calc")
    }

    @Test func `a broken calc is reported with its name and where it is read`() throws {
        let broken = Self.calc(
            "broken", "[Sales] +", dataType: .float, role: .measure, aggregation: .sum)
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "broken", aggregation: "sum")],
            rows: [TestSheets.pill("p1", "category")])
        let result = compile(sheet, Self.ordersWith(broken))
        #expect(result.view == nil)
        let first = try #require(result.diagnostics.first)
        #expect(first.message.hasPrefix("\"broken\": "))
        #expect(first.path == path("columns", 0))
    }

    @Test func `a calc reads a parameter as a constant from the compile options`() throws {
        let calc = Self.calc(
            "scaled", "[Sales] * [Parameters].[Scale]", dataType: .float, role: .measure,
            aggregation: .sum)
        let sheet = try TestSheets.sheet(
            columns: [TestSheets.pill("p2", "scaled", aggregation: "sum")],
            rows: [TestSheets.pill("p1", "category")])
        let scale = Parameter(
            id: "scale", name: "Scale", dataType: .float, value: .number(2.5), allowed: .all)
        let result = compile(
            sheet, Self.ordersWith(calc), options: CompileOptions(parameters: [scale]))
        let sql = try #require(result.view?.sql, "\(result.diagnostics.map(\.message))")
        #expect(sql.contains("(\"sales\" * CAST(2.5 AS DOUBLE))"))
    }
}

import DMCore
import DMSpec
import Testing

@testable import DMCalc

private func sexpr(_ source: String) -> String {
    guard let ast = parse(source).ast else {
        return "ERROR " + parse(source).diagnostics[0].message
    }
    return toSExpr(ast)
}

/// The choices src/calc/README.md lists, one by one
@Suite struct LanguageChoicesTests {
    @Test func `unary minus binds tighter than power`() {
        #expect(sexpr("-2 ^ 2") == "(^ (- 2) 2)")
        #expect(sexpr("2 ^ 3 ^ 2") == "(^ (^ 2 3) 2)")
    }

    @Test func `comparisons do not chain`() throws {
        let result = parse("1 < 2 < 3")
        #expect(result.ast == nil)
        let diagnostic = try #require(result.diagnostics.first)
        #expect(diagnostic.message.hasPrefix("Comparisons can't be chained"))
        #expect(sexpr("1 < 2 AND 2 < 3") == "(AND (< 1 2) (< 2 3))")
    }

    @Test func `ELSEIF continues and ELSE IF nests`() {
        #expect(sexpr("IF a THEN 1 ELSEIF b THEN 2 END") == "(IF [a] 1 [b] 2)")
        // ELSE IF opens its own IF, which needs its own END
        #expect(sexpr("IF a THEN 1 ELSE IF b THEN 2 END END") == "(IF [a] 1 ELSE (IF [b] 2))")
        #expect(sexpr("IF a THEN 1 ELSE IF b THEN 2 END").hasPrefix("ERROR Expected ELSEIF"))
    }

    @Test func `bare names are fields and a name before a parenthesis is a call`() {
        #expect(sexpr("Sales + sum(Sales)") == "(+ [Sales] (SUM [Sales]))")
    }

    @Test func `dates are ISO only`() {
        #expect(sexpr("#2024-02-29#") == "#2024-02-29#")
        #expect(sexpr("#2024-02-29 13:45#") == "#2024-02-29T13:45:00#")
        #expect(sexpr("#2023-02-29#").hasPrefix("ERROR Invalid date #2023-02-29#"))
        #expect(sexpr("#0099-01-01#").hasPrefix("ERROR Invalid date"))
        #expect(sexpr("#01/31/2024#").hasPrefix("ERROR Invalid date"))
        #expect(sexpr("#2024-01-31 24:00:00#").hasPrefix("ERROR Invalid date"))
    }

    @Test func `positions are UTF-16 offsets`() throws {
        // 😀 is two UTF-16 units, so the error after it starts at 5, not 4 characters in
        let result = parse("\"😀\" @")
        let diagnostic = try #require(result.diagnostics.first)
        #expect(diagnostic.from == 5 && diagnostic.to == 6)
        #expect(diagnostic.nsRange.location == 5 && diagnostic.nsRange.length == 1)
    }

    @Test func `field names compare by code units, exact first and then case-insensitively`() throws
    {
        func field(_ id: String, _ name: String) -> Field {
            .column(
                ColumnField(
                    base: FieldBase(
                        id: JSString(id), name: JSString(name), dataType: .float,
                        role: .measure, kind: .continuous, defaultAggregation: .sum),
                    column: JSString(id)))
        }
        // "é" as one scalar and as "e" + a combining accent are different fields
        let env = CheckEnv(
            fields: [field("a", "Sales"), field("b", "sales"), field("c", "caf\u{E9}")],
            parameters: [])
        #expect(checkFormula("[Sales]", env).refs == ["a"])
        #expect(checkFormula("[sales]", env).refs == ["b"])
        #expect(checkFormula("[SALES]", env).refs == ["a"])
        let combining = checkFormula("[cafe\u{301}]", env)
        #expect(combining.diagnostics.map(\.message) == ["Unknown field [cafe\u{301}]."])
    }
}

@Suite struct LevelTests {
    @Test func `mixing errors underline the row-like part`() throws {
        let result = checkFormula("SUM([Sales]) + [Profit]", Fixtures.everything)
        let diagnostic = try #require(result.diagnostics.first)
        #expect(diagnostic.message == "Cannot mix aggregate and non-aggregate values in '+'.")
        #expect(diagnostic.from == 15 && diagnostic.to == 23)
        #expect(result.level == .aggregate)
    }

    @Test func `INCLUDE counts as row-like when mixed with an aggregate`() {
        let result = checkFormula(
            "SUM([Sales]) + {INCLUDE [Region] : SUM([Sales])}", Fixtures.everything)
        #expect(result.diagnostics.count == 1)
    }

    @Test func `constants mix with anything`() {
        let result = checkFormula("SUM([Sales]) * 2 + [Parameters].[Top N]", Fixtures.everything)
        #expect(result.diagnostics.isEmpty && result.level == .aggregate)
    }
}

@Suite struct CalcFieldTests {
    private func calc(_ id: String, _ formula: String, _ type: DataType = .float) -> Field {
        .calc(
            CalcField(
                base: FieldBase(
                    id: JSString(id), name: JSString(id), dataType: type, role: .measure,
                    kind: .continuous, defaultAggregation: .agg),
                formula: JSString(formula)))
    }

    private let sales = Field.column(
        ColumnField(
            base: FieldBase(
                id: "sales", name: "Sales", dataType: .float, role: .measure, kind: .continuous,
                defaultAggregation: .sum),
            column: "sales"))

    @Test func `a calc has the level of its own formula`() {
        let env = CheckEnv(
            fields: [sales, calc("margin", "[Sales] * 2"), calc("total", "SUM([margin])")],
            parameters: [])
        let result = checkFormula("[total] + 1", env)
        #expect(result.diagnostics.isEmpty)
        #expect(result.level == .aggregate)
        #expect(result.refs == ["total"])
    }

    @Test func `a circular reference is reported at every step`() {
        let env = CheckEnv(
            fields: [calc("a", "[b] + 1"), calc("b", "[a] + 1"), calc("self", "[self]")],
            parameters: [])
        #expect(
            checkFormula("[a]", env).diagnostics.map(\.message)
                == ["Circular reference: [a] depends on itself."])
        #expect(
            checkFormula("[self]", env).diagnostics.map(\.message)
                == ["Circular reference: [self] depends on itself."])
        // Checking the calc being edited catches a reference to itself
        let editing = CheckEnv(fields: env.fields, parameters: [], fieldId: "a")
        #expect(
            checkFormula("[a] + 1", editing).diagnostics.map(\.message)
                == ["Circular reference: [a] depends on itself."])
    }

    @Test func `a calc with errors is reported once at the use`() {
        let env = CheckEnv(fields: [sales, calc("bad", "[Nope] + 1")], parameters: [])
        #expect(
            checkFormula("[bad]", env).diagnostics.map(\.message)
                == ["[bad] has errors in its formula."])
    }

    @Test func `a very long chain of calcs is an error, not a crash`() {
        var fields = [sales]
        for index in 0..<500 {
            fields.append(calc("c\(index)", index == 499 ? "[Sales]" : "[c\(index + 1)] + 1"))
        }
        let result = checkFormula("[c0]", CheckEnv(fields: fields, parameters: []))
        #expect(!result.diagnostics.isEmpty)
    }
}

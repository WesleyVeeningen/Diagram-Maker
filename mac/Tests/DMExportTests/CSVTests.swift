import DMCompiler
import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMExport

/// Rows by hand, the way the web's tests write them: one object per row
func table(_ rows: [[String: Scalar]], columns: [String]? = nil) -> MarkTable {
    var names: [String] = columns ?? []
    if columns == nil {
        for row in rows {
            for key in row.keys.sorted() where !names.contains(key) { names.append(key) }
        }
    }
    let built = names.map { name -> ResultColumn in
        let values = rows.map { $0[name] ?? .null }
        return ResultColumn(name: name, data: .mixed(values))
    }
    return MarkTable(columns: built, rowCount: rows.count)
}

/// An RFC 4180 reader for checking the output: an unquoted empty field is nil, "" is ""
func parseCSV(_ text: String) -> [[String?]] {
    var rows: [[String?]] = []
    var row: [String?] = []
    let chars = Array(text.unicodeScalars)
    var i = 0
    while i < chars.count {
        var field: String?
        if chars[i] == "\"" {
            var value = String.UnicodeScalarView()
            i += 1
            while i < chars.count {
                if chars[i] == "\"" {
                    if i + 1 < chars.count, chars[i + 1] == "\"" {
                        value.append("\"")
                        i += 2
                        continue
                    }
                    i += 1
                    break
                }
                value.append(chars[i])
                i += 1
            }
            field = String(value)
        } else {
            var value = String.UnicodeScalarView()
            while i < chars.count, chars[i] != ",", chars[i] != "\r" {
                value.append(chars[i])
                i += 1
            }
            field = value.isEmpty ? nil : String(value)
        }
        row.append(field)
        if i < chars.count, chars[i] == "," {
            i += 1
        } else if i + 1 < chars.count, chars[i] == "\r", chars[i + 1] == "\n" {
            i += 2
            rows.append(row)
            row = []
        }
    }
    if !row.isEmpty { rows.append(row) }
    return rows
}

// The cases of src/export/csv.test.ts, with the web's expected strings
@Suite struct CSVTests {
    @Test func `quotes commas, quotes and line breaks, and nothing else`() {
        let rows: [[String: Scalar]] = [
            ["product": "Desk Lamp, Brass", "note": "plain"],
            ["product": "Monitor 27\" 4K", "note": "two\nlines"],
            ["product": "Carriage\rreturn", "note": " spaced "],
        ]
        #expect(
            csvText(table(rows, columns: ["product", "note"]))
                == "product,note\r\n"
                + "\"Desk Lamp, Brass\",plain\r\n"
                + "\"Monitor 27\"\" 4K\",\"two\nlines\"\r\n"
                + "\"Carriage\rreturn\", spaced \r\n")
    }

    @Test func `writes null as an empty field and an empty string as two quotes`() {
        let rows: [[String: Scalar]] = [["a": .null, "b": "", "d": 0]]
        let text = csvText(table(rows, columns: ["a", "b", "d"]))
        #expect(text == "a,b,d\r\n,\"\",0\r\n")
        #expect(parseCSV(text)[1] == [nil, "", "0"])
    }

    @Test func `keeps numbers at full precision, as JavaScript writes them`() {
        let numbers: [Double] = [
            0.1 + 0.2, 1.0 / 3, -0.000001234, 1e21, Double(Int(Int32.max)),
            9_007_199_254_740_991,
        ]
        let rows = numbers.map { ["n": Scalar.number($0)] }
        let values = parseCSV(csvText(table(rows))).dropFirst().map { $0[0] }
        #expect(
            values == [
                "0.30000000000000004", "0.3333333333333333", "-0.000001234", "1e+21", "2147483647",
                "9007199254740991",
            ])
        #expect(values.prefix(4).map { Double($0!) } == numbers.prefix(4).map { Optional($0) })
    }

    @Test func `writes unicode as is, with an optional byte order mark on the file`() {
        let rows: [[String: Scalar]] = [["city": "Łódź"], ["city": "東京"], ["city": "São Paulo"]]
        let t = table(rows)
        #expect(csvText(t) == "city\r\nŁódź\r\n東京\r\nSão Paulo\r\n")
        let plain = csvData(t)
        let withBOM = csvData(t, options: CSVOptions(bom: true))
        #expect(Array(plain.prefix(4)) == Array("city".utf8))
        #expect(Array(withBOM.prefix(3)) == [0xEF, 0xBB, 0xBF])
        #expect(String(decoding: withBOM.dropFirst(3), as: UTF8.self) == csvText(t))
    }

    @Test func `takes columns to pick, order and caption`() {
        let t = table([["d0": "East", "m0": 10, "m1": 2]])
        let text = csvText(
            t,
            options: CSVOptions(
                columns: [CSVColumn(name: "m0", caption: "SUM(Sales), €"), CSVColumn(name: "d0")],
                escapeFormulas: false))
        #expect(text == "\"SUM(Sales), €\",d0\r\n10,East\r\n")
    }

    @Test func `a column the table does not have is empty`() {
        let t = table([["a": 1]])
        let options = CSVOptions(
            columns: [CSVColumn(name: "a"), CSVColumn(name: "b")], escapeFormulas: false)
        #expect(csvText(t, options: options) == "a,b\r\n1,\r\n")
    }

    @Test func `booleans are true and false`() {
        #expect(csvText(table([["flag": true], ["flag": false]])) == "flag\r\ntrue\r\nfalse\r\n")
    }

    @Test func `typed columns write the same as mixed ones`() {
        let t = MarkTable(columns: [
            ResultColumn(
                name: "region", data: .text(["East", "West", "North"]), valid: [true, true, false]),
            ResultColumn(name: "sales", data: .number([10.5, 20, 0]), valid: [true, true, false]),
            ResultColumn(name: "ok", data: .bool([true, false, true])),
        ])
        #expect(csvText(t) == "region,sales,ok\r\nEast,10.5,true\r\nWest,20,false\r\n,,true\r\n")
    }

    @Test func `only the rows asked for, in that order`() {
        let t = table([["a": 1], ["a": 2], ["a": 3]])
        #expect(
            csvText(t, options: CSVOptions(rows: [2, 0], escapeFormulas: false))
                == "a\r\n3\r\n1\r\n")
    }
}

// OWASP CSV Injection: the payloads from its page and the usual bypasses
@Suite struct FormulaInjectionTests {
    static let payloads = [
        "=1+1", "=HYPERLINK(\"http://evil.example\",\"Click\")", "+cmd|' /C calc'!A0",
        "-2+3+cmd|' /C calc'!A0", "@SUM(1+9)*cmd|' /C calc'!A0", "\t=1+1", "\r=1+1", "\n=1+1",
        "＝1+1", "＠SUM(1)",
    ]

    @Test(arguments: payloads)
    func `puts an apostrophe in front of text a spreadsheet would run`(payload: String) {
        #expect(escapeFormula(payload) == "'" + payload)
    }

    @Test(arguments: [
        "East", "a=b", "Monitor 27\" 4K", "", " =1", "-5", "+0.25", "-1e-3", ".5", "5.", "1E+9",
    ])
    func `leaves ordinary text alone, and text that is just a number`(text: String) {
        #expect(escapeFormula(text) == text)
    }

    @Test(arguments: ["-", "+", "-.", "-e5", "-5e", "--5", "-5-"])
    func `text that only starts like a number is still a formula`(text: String) {
        #expect(escapeFormula(text) == "'" + text)
    }

    @Test func `a file escapes text cells and captions, never numbers`() {
        let t = table(
            [
                ["name": "=1+1", "profit": -5, "note": "-2+3"],
                ["name": "@SUM(A1)", "profit": -0.25, "note": "fine"],
            ], columns: ["name", "profit", "note"])
        let text = String(
            decoding: csvData(
                t,
                options: CSVOptions(columns: [
                    CSVColumn(name: "name"), CSVColumn(name: "profit"),
                    CSVColumn(name: "note", caption: "=Note"),
                ])), as: UTF8.self)
        #expect(
            text == "name,profit,'=Note\r\n'=1+1,-5,'-2+3\r\n'@SUM(A1),-0.25,fine\r\n")
        // The values themselves are kept after the apostrophe
        #expect(parseCSV(text)[1] == ["'=1+1", "-5", "'-2+3"])
    }

    @Test func `an escaped cell that needs quotes gets them`() {
        let t = table([["a": "=1,2"], ["a": "\r=1"]])
        #expect(
            csvText(t, options: CSVOptions(escapeFormulas: true))
                == "a\r\n\"'=1,2\"\r\n\"'\r=1\"\r\n")
    }

    @Test func `is off in csvText by default and can be turned off in a file`() {
        let t = table([["a": "=1+1"]])
        #expect(csvText(t) == "a\r\n=1+1\r\n")
        let file = csvData(t, options: CSVOptions(escapeFormulas: false))
        #expect(String(decoding: file, as: UTF8.self) == "a\r\n=1+1\r\n")
    }

    @Test func `escapes text inside a mixed Measure Values column and leaves its numbers`() {
        let t = MarkTable(columns: [
            ResultColumn(name: measureValuesColumn, data: .mixed(["=1", -3, "ok"]))
        ])
        #expect(
            csvText(t, options: CSVOptions(escapeFormulas: true))
                == "\(measureValuesColumn)\r\n'=1\r\n-3\r\nok\r\n")
    }
}

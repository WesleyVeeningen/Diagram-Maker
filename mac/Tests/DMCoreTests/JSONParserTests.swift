import Testing

@testable import DMCore

@Suite struct JSONParserTests {
    private func parse(_ text: String) throws -> JSONValue {
        try JSONParser.parse(text)
    }

    @Test func `scalars`() throws {
        #expect(try parse("null") == .null)
        #expect(try parse("true") == .bool(true))
        #expect(try parse("false") == .bool(false))
        #expect(try parse("12") == .number(12))
        #expect(try parse("-0.5e2") == .number(-50))
        #expect(try parse(" \t\r\n\"hi\"\n") == .string("hi"))
    }

    @Test func `a missing key and a null are different`() throws {
        let value = try parse(#"{"present": null}"#)
        guard case .object(let record) = value else {
            Issue.record("not an object")
            return
        }
        #expect(record["present"] == .null)
        #expect(record["absent"] == nil)
    }

    @Test func `a duplicate key keeps the last value in the first position`() throws {
        let value = try parse(#"{"a": 1, "b": 2, "a": 3}"#)
        guard case .object(let record) = value else {
            Issue.record("not an object")
            return
        }
        #expect(record.keys == ["a", "b"])
        #expect(record["a"] == .number(3))
    }

    @Test func `numbers are read as JavaScript reads them`() throws {
        #expect(try parse("2.0") == .number(2))
        #expect(try parse("1e2") == .number(100))
        #expect(try parse("1E21") == .number(1e21))
        #expect(try parse("-0") == .number(-0.0))
        #expect(try parse("0.1") == .number(0.1))
        #expect(try parse("9007199254740993") == .number(9_007_199_254_740_992))
        #expect(try parse("5e-324") == .number(5e-324))
        #expect(try parse("1e999") == .number(.infinity))
    }

    @Test func `escapes decode to code units, and a lone surrogate stays`() throws {
        #expect(try parse(#""\u00e9\/\n\"\\""#) == .string("é/\n\"\\"))
        #expect(try parse(#""\ud83d\ude00""#) == .string("😀"))
        #expect(try parse(#""\ud800""#) == .string(JSString(units: [0xD800])))
        #expect(try parse(#""\ud800x""#) == .string(JSString(units: [0xD800, 0x78])))
        #expect(try parse(#""\uDC00\uD800""#) == .string(JSString(units: [0xDC00, 0xD800])))
    }

    @Test func `strings keep scalars as written`() throws {
        // Composed and decomposed é are different strings
        #expect(try parse("\"caf\u{E9}\"") == .string(JSString("caf\u{E9}")))
        #expect(try parse("\"cafe\u{301}\"") != .string(JSString("caf\u{E9}")))
        #expect(try parse("\"😀 東京\"") == .string("😀 東京"))
        #expect(try parse("\"\u{2028}\"") == .string(JSString(units: [0x2028])))
    }

    @Test(arguments: [
        "", " ", "{", "[", "[1,]", "{\"a\":1,}", "[1 2]", "{\"a\" 1}", "{a: 1}", "'a'", "NaN",
        "Infinity", "-", "01", "1.", ".5", "1e", "+1", "tru", "nul", "\"abc", "\"\\x\"",
        "\"\\u12\"", "\"\\ud8\"", "\"a\nb\"", "\"a\tb\"", "[1] 2", "{} {}", "// c\n1",
        "[1, /* c */ 2]",
        "\u{FEFF}{}", "\u{00A0}1", "{\"a\":}", "[,1]", "{,}", "[\"a\" \"b\"]",
        "{\"a\":1 \"b\":2}", "-a", "--1",
    ])
    func `text that is not JSON is refused`(text: String) {
        #expect(throws: JSONParseError.self) { try JSONParser.parse(text) }
    }

    @Test func `an unexpected end says so`() {
        do {
            _ = try JSONParser.parse("")
            Issue.record("parsed")
        } catch {
            #expect(error.message == "Unexpected end of JSON input")
        }
        do {
            _ = try JSONParser.parse("{\"a\": [1, 2")
            Issue.record("parsed")
        } catch {
            #expect(error.message == "Unexpected end of JSON input")
        }
    }

    @Test func `an unexpected token names it and where it is`() {
        do {
            _ = try JSONParser.parse("{\"version\": NaN}")
            Issue.record("parsed")
        } catch {
            #expect(error.message.contains("'N'"))
            #expect(error.offset == 12)
        }
    }

    @Test func `nesting is capped instead of overflowing the stack`() throws {
        let deep = String(repeating: "[", count: 100_000) + String(repeating: "]", count: 100_000)
        #expect(throws: JSONParseError.self) { try JSONParser.parse(deep) }
        let openOnly = String(repeating: "{\"a\":", count: 100_000)
        #expect(throws: JSONParseError.self) { try JSONParser.parse(openOnly) }

        let limit = JSONParser.maximumDepth
        let allowed = String(repeating: "[", count: limit) + String(repeating: "]", count: limit)
        _ = try JSONParser.parse(allowed)
        let tooDeep =
            String(repeating: "[", count: limit + 1) + String(repeating: "]", count: limit + 1)
        #expect(throws: JSONParseError.self) { try JSONParser.parse(tooDeep) }
    }

    @Test func `every prefix of a document is refused or is a complete document`() throws {
        let text = #"{"a": [1, 2.5e3, "x\u00e9\ud800", true, null], "b": {"c": -0}}"#
        let bytes = Array(text.utf8)
        for length in 0..<bytes.count {
            let prefix = String(decoding: bytes[..<length], as: UTF8.self)
            // Must return or throw, never trap. Only the whole text is a document here.
            #expect(throws: JSONParseError.self) { try JSONParser.parse(prefix) }
        }
        _ = try JSONParser.parse(text)
    }
}

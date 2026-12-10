import Testing

@testable import DMCore

@Suite struct CanonicalWriterTests {
    private func write(_ text: String) throws -> String {
        CanonicalJSON.write(try JSONParser.parse(text))
    }

    @Test func `two space indent and a trailing newline`() throws {
        #expect(
            try write(#"{"a":[1,2],"b":{"c":true}}"#)
                == """
                {
                  "a": [
                    1,
                    2
                  ],
                  "b": {
                    "c": true
                  }
                }

                """)
    }

    @Test func `empty arrays and objects stay on one line`() throws {
        #expect(
            try write(#"{"a":[],"b":{},"c":[[],{}]}"#)
                == "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    [],\n    {}\n  ]\n}\n")
        #expect(try write("[]") == "[]\n")
        #expect(try write("{}") == "{}\n")
    }

    @Test func `scalars at the root`() throws {
        #expect(try write("null") == "null\n")
        #expect(try write("  \"x\"  ") == "\"x\"\n")
        #expect(try write("-0") == "0\n")
    }

    @Test func `keys are sorted by UTF-16 code unit at every level`() throws {
        let text = try write(#"{"b":1,"a":{"z":1,"Z":2,"é":3,"😀":4,"｡":5},"B":0}"#)
        #expect(
            text
                == "{\n  \"B\": 0,\n  \"a\": {\n    \"Z\": 2,\n    \"z\": 1,\n    \"é\": 3,\n    \"😀\": 4,\n    \"｡\": 5\n  },\n  \"b\": 1\n}\n"
        )
    }

    @Test func `index-like keys come first in numeric order`() throws {
        let text = try write(
            #"{"b":1,"10":2,"a":3,"2":4,"01":5,"4294967295":6,"4294967294":7,"0":8,"-1":9}"#)
        let keys = text.split(separator: "\n").dropFirst().dropLast().map {
            $0.split(separator: "\"")[1]
        }
        #expect(keys == ["0", "2", "10", "4294967294", "-1", "01", "4294967295", "a", "b"])
    }

    @Test func `array index rule`() {
        #expect(CanonicalJSON.arrayIndex("0") == 0)
        #expect(CanonicalJSON.arrayIndex("2023") == 2023)
        #expect(CanonicalJSON.arrayIndex("4294967294") == 4_294_967_294)
        #expect(CanonicalJSON.arrayIndex("4294967295") == nil)
        #expect(CanonicalJSON.arrayIndex("01") == nil)
        #expect(CanonicalJSON.arrayIndex("-1") == nil)
        #expect(CanonicalJSON.arrayIndex("1.5") == nil)
        #expect(CanonicalJSON.arrayIndex("") == nil)
        #expect(CanonicalJSON.arrayIndex("99999999999") == nil)
        #expect(CanonicalJSON.arrayIndex("١٢") == nil)  // Arabic-Indic digits
    }

    @Test func `numbers are written as V8 writes them`() throws {
        #expect(
            try write("[2.0, 1e2, 1E21, 1e-7, -0, 0.1, 5e-324, 123456789012345680000, 1.5E+3]")
                == "[\n  2,\n  100,\n  1e+21,\n  1e-7,\n  0,\n  0.1,\n  5e-324,\n  123456789012345680000,\n  1500\n]\n"
        )
    }

    @Test func `a number JSON can't hold is written as null, as JSON.stringify does`() {
        #expect(
            CanonicalJSON.write(.array([.number(.nan), .number(.infinity)]))
                == "[\n  null,\n  null\n]\n")
    }

    @Test func `strings are escaped like JSON stringify and no more`() {
        let value = JSONValue.string(
            JSString(
                units: Array("q\"b\\s/\u{8}\u{C}\n\r\t\u{1}\u{1F}\u{7F}é\u{2028}😀".utf16) + [
                    0xD800, 0x41, 0xDC00,
                ]))
        #expect(
            CanonicalJSON.write(value)
                == "\"q\\\"b\\\\s/\\b\\f\\n\\r\\t\\u0001\\u001f\u{7F}é\u{2028}😀\\ud800A\\udc00\"\n")
    }

    @Test func `a lone surrogate key is escaped too`() {
        var record = OrderedRecord<JSONValue>()
        record[JSString(units: [0xD800])] = .string("lone")
        #expect(CanonicalJSON.write(.object(record)) == "{\n  \"\\ud800\": \"lone\"\n}\n")
    }

    @Test func `a high and a low surrogate next to each other are one character`() {
        let value = JSONValue.string(JSString(units: [0xD83D, 0xDE00]))
        #expect(CanonicalJSON.write(value) == "\"😀\"\n")
    }

    @Test func `composed and decomposed keys stay two keys`() throws {
        let text = try write("{\"caf\u{E9}\": 1, \"cafe\u{301}\": 2}")
        #expect(text == "{\n  \"cafe\u{301}\": 2,\n  \"caf\u{E9}\": 1\n}\n")
    }

    @Test func `writing twice gives the same text`() throws {
        let once = try write(#"{"x":[1,{"a":"b"}],"y":null}"#)
        #expect(try write(once) == once)
    }

    @Test func `crlf and tab indentation and a BOM-free input become canonical`() throws {
        #expect(try write("{\r\n\t\"a\":\t1\r\n}") == "{\n  \"a\": 1\n}\n")
    }
}

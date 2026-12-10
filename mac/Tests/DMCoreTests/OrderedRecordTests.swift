import Testing

@testable import DMCore

@Suite struct OrderedRecordTests {
    @Test func `keeps insertion order`() {
        var record = OrderedRecord<Int>()
        record["b"] = 1
        record["a"] = 2
        record["c"] = 3
        #expect(record.keys == ["b", "a", "c"])
        #expect(record.values == [1, 2, 3])
    }

    @Test func `setting an existing key replaces the value in place`() {
        var record: OrderedRecord<Int> = ["x": 1, "y": 2]
        record["x"] = 9
        #expect(record.keys == ["x", "y"])
        #expect(record["x"] == 9)
        #expect(record.count == 2)
    }

    @Test func `removing a key closes the gap`() {
        var record: OrderedRecord<Int> = ["x": 1, "y": 2, "z": 3]
        record["y"] = nil
        #expect(record.keys == ["x", "z"])
        #expect(record["z"] == 3)
        #expect(record["y"] == nil)
        record["y"] = 4
        #expect(record.keys == ["x", "z", "y"])
    }

    @Test func `lookup is by exact match`() {
        var record = OrderedRecord<String>()
        record[JSString("caf\u{E9}")] = "composed"
        record[JSString("cafe\u{301}")] = "decomposed"
        #expect(record.count == 2)
        #expect(record[JSString("caf\u{E9}")] == "composed")
        #expect(record[JSString("cafe\u{301}")] == "decomposed")
    }

    @Test func `equality ignores order but not content`() {
        let a: OrderedRecord<Int> = ["x": 1, "y": 2]
        let b: OrderedRecord<Int> = ["y": 2, "x": 1]
        let c: OrderedRecord<Int> = ["y": 2, "x": 3]
        #expect(a == b)
        #expect(a.hashValue == b.hashValue)
        #expect(a != c)
        let d: OrderedRecord<Int> = ["x": 1]
        #expect(a != d)
    }

    @Test func `a missing key is not a stored null`() {
        var record = OrderedRecord<JSONValue>()
        record["present"] = .null
        #expect(record["present"] == .null)
        #expect(record["absent"] == nil)
        #expect(record.contains("present"))
        #expect(!record.contains("absent"))
    }

    @Test func `building from pairs keeps the last value at the first position`() {
        let record = OrderedRecord<Int>([("a", 1), ("b", 2), ("a", 3)] as [(JSString, Int)])
        #expect(record.keys == ["a", "b"])
        #expect(record["a"] == 3)
    }
}

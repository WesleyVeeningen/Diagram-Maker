/// A JavaScript object used as a record: keys in insertion order, looked up by exact match.
///
/// Keys are `JSString`s, so `café` spelled with one scalar and `café` spelled with two stay two
/// keys, as they are on the web. Setting a key that exists keeps its place and replaces its
/// value (what `obj[key] = value` does), so a duplicate key in a file resolves to the last
/// value at the position of the first, like `JSON.parse`.
///
/// Two records are equal when they hold the same keys with equal values, whatever the order:
/// the order only matters to code that enumerates, and the canonical writer sorts anyway.
public struct OrderedRecord<Value: Hashable & Sendable>: Sendable {
    public struct Entry: Hashable, Sendable {
        public var key: JSString
        public var value: Value

        public init(key: JSString, value: Value) {
            self.key = key
            self.value = value
        }
    }

    public private(set) var entries: [Entry] = []
    private var positions: [JSString: Int] = [:]

    public init() {}

    /// Later entries with a key already seen replace its value in place.
    public init(_ entries: some Sequence<Entry>) {
        for entry in entries { self[entry.key] = entry.value }
    }

    public init(_ pairs: some Sequence<(JSString, Value)>) {
        for (key, value) in pairs { self[key] = value }
    }

    public var count: Int { entries.count }
    public var isEmpty: Bool { entries.isEmpty }
    public var keys: [JSString] { entries.map(\.key) }
    public var values: [Value] { entries.map(\.value) }

    public func contains(_ key: JSString) -> Bool {
        positions[key] != nil
    }

    /// `nil` means the key is not there. A stored `null` is a value, so a record of
    /// `JSONValue` tells the two apart.
    public subscript(key: JSString) -> Value? {
        get {
            positions[key].map { entries[$0].value }
        }
        set {
            if let position = positions[key] {
                if let newValue {
                    entries[position].value = newValue
                } else {
                    entries.remove(at: position)
                    positions = [:]
                    for (index, entry) in entries.enumerated() { positions[entry.key] = index }
                }
            } else if let newValue {
                positions[key] = entries.count
                entries.append(Entry(key: key, value: newValue))
            }
        }
    }

    public subscript(key: String) -> Value? {
        get { self[JSString(key)] }
        set { self[JSString(key)] = newValue }
    }
}

extension OrderedRecord: Sequence {
    public func makeIterator() -> IndexingIterator<[Entry]> {
        entries.makeIterator()
    }
}

extension OrderedRecord: Hashable {
    public static func == (lhs: Self, rhs: Self) -> Bool {
        guard lhs.count == rhs.count else { return false }
        for entry in lhs.entries {
            guard let other = rhs[entry.key], other == entry.value else { return false }
        }
        return true
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(count)
        // Order independent: add up the hash of each entry
        var combined = 0
        for entry in entries { combined &+= entry.hashValue }
        hasher.combine(combined)
    }
}

extension OrderedRecord: ExpressibleByDictionaryLiteral {
    public init(dictionaryLiteral elements: (JSString, Value)...) {
        self.init(elements)
    }
}

/// A parsed JSON document, as `JSON.parse` would build it.
///
/// It exists so the model can be decoded from something that remembers what `JSONDecoder`
/// forgets: a missing key (`object[key] == nil`) is not the same as a key holding `null`
/// (`.null`), strings keep every code unit (including lone surrogates), and a number is the
/// double JavaScript would have read.
public indirect enum JSONValue: Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(JSString)
    case array([JSONValue])
    case object(OrderedRecord<JSONValue>)

    public static func string(_ text: String) -> JSONValue {
        .string(JSString(text))
    }

    /// A short word for messages: "an object", "a string".
    public var kind: String {
        switch self {
        case .null: "null"
        case .bool: "a boolean"
        case .number: "a number"
        case .string: "a string"
        case .array: "an array"
        case .object: "an object"
        }
    }
}

/// Where in a document a value sits, for error messages: `sheets[0].filters[2].condition`.
public struct JSONPath: Hashable, Sendable, CustomStringConvertible {
    public enum Step: Hashable, Sendable {
        case key(JSString)
        case index(Int)
    }

    public var steps: [Step]

    public init(_ steps: [Step] = []) {
        self.steps = steps
    }

    public static let root = JSONPath()

    public func appending(_ key: JSString) -> JSONPath {
        JSONPath(steps + [.key(key)])
    }

    public func appending(_ key: String) -> JSONPath {
        appending(JSString(key))
    }

    public func appending(_ index: Int) -> JSONPath {
        JSONPath(steps + [.index(index)])
    }

    public var description: String {
        if steps.isEmpty { return "(root)" }
        var text = ""
        for step in steps {
            switch step {
            case .key(let key):
                if !text.isEmpty { text += "." }
                text += key.string
            case .index(let index):
                text += "[\(index)]"
            }
        }
        return text
    }
}

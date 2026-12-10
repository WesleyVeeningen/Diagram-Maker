import DMCore

/// A problem found in a workbook or in a file: how bad it is, what is wrong, and where. The same
/// three parts as the web's `Diagnostic`; `validate()` (which produces the rest of them) is
/// ported with the validation issue.
public struct Diagnostic: Hashable, Sendable {
    public enum Severity: String, Hashable, Sendable {
        case error, warning
    }

    public var severity: Severity
    public var message: String
    public var path: JSONPath

    public init(severity: Severity, message: String, path: JSONPath = .root) {
        self.severity = severity
        self.message = message
        self.path = path
    }
}

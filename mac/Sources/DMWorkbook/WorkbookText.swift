import DMCore
import DMSpec
import Foundation

// `.dmw` text (port of src/workbook/save.ts and open.ts): the spec as canonical JSON, nothing else.

/// Workbook to `.dmw` text: two-space JSON, keys sorted, a newline at the end. Not
/// `JSONEncoder`: the writer is `CanonicalJSON`, which is what `JSON.stringify` writes.
public func saveWorkbook(_ workbook: Workbook) -> String {
    CanonicalJSON.write(workbook.json)
}

public func saveWorkbookData(_ workbook: Workbook) -> Data {
    Data(saveWorkbook(workbook).utf8)
}

/// What opening gives back. A file that can't be read at all fails with diagnostics. A file that
/// reads fine opens even when validation finds problems (a sheet pointing at a removed field,
/// say), so the user can see them and fix them. Those come back as `diagnostics`.
public enum OpenResult: Hashable, Sendable {
    case opened(Workbook, diagnostics: [Diagnostic])
    case failed(diagnostics: [Diagnostic])

    public var workbook: Workbook? {
        if case .opened(let workbook, _) = self { return workbook }
        return nil
    }

    public var diagnostics: [Diagnostic] {
        switch self {
        case .opened(_, let diagnostics): diagnostics
        case .failed(let diagnostics): diagnostics
        }
    }
}

private func failure(_ message: String, path: JSONPath = .root) -> OpenResult {
    .failed(diagnostics: [Diagnostic(severity: .error, message: message, path: path)])
}

/// `.dmw` text to the current workbook, or why it can't be opened. The text is read the way the
/// web reads it: a byte order mark in front is ignored, a duplicate key keeps its last value.
///
/// Opening a file from another version fails with a clear message: migrations come with the
/// issue that ports `migrate.ts`, and until then version 1 is the only version there is. Problems
/// that only `validate()` finds are not reported yet either, so `diagnostics` is empty when the
/// file opens.
public func openWorkbook(_ text: String) -> OpenResult {
    var body = text
    if body.unicodeScalars.first == "\u{FEFF}" {
        body = String(String.UnicodeScalarView(body.unicodeScalars.dropFirst()))
    }

    let raw: JSONValue
    do {
        raw = try JSONParser.parse(body)
    } catch {
        return failure("This file isn't a workbook: it isn't valid JSON (\(error.message))")
    }

    if let message = versionProblem(in: raw) { return failure(message) }

    do {
        return .opened(try Workbook(json: raw), diagnostics: [])
    } catch let error as SpecDecodingError {
        return failure(
            "The workbook doesn't match the spec: \(error.path): \(error.message)", path: error.path
        )
    } catch {
        return failure("The workbook doesn't match the spec: \(error)")
    }
}

/// `.dmw` bytes. Text that isn't UTF-8 is read with U+FFFD in place of what can't be decoded, as a
/// browser's `TextDecoder` does.
public func openWorkbook(data: Data) -> OpenResult {
    openWorkbook(String(decoding: data, as: UTF8.self))
}

/// The part of `migrate()` that decides whether a file is at the current version. A newer file,
/// a file with no version (version 0) and an older one each get the message the web gives.
private func versionProblem(in raw: JSONValue) -> String? {
    guard case .object(let record) = raw else { return "A workbook must be a JSON object" }
    var version = 0.0
    if let value = record["version"] {
        guard case .number(let number) = value, number == number.rounded(), number >= 0,
            number.isFinite
        else {
            return "\"\(javaScriptText(of: value))\" is not a valid workbook version"
        }
        version = number
    }
    if version > Double(currentVersion) {
        return
            "This workbook was saved by a newer version (file version \(jsString(version)), this app reads up to \(currentVersion))"
    }
    if version < Double(currentVersion) { return "No migration from version \(jsString(version))" }
    return nil
}

/// `String(value)` for the values a version field can hold, for the message
private func javaScriptText(of value: JSONValue) -> String {
    switch value {
    case .null: "null"
    case .bool(let flag): flag ? "true" : "false"
    case .number(let number): jsString(number)
    case .string(let text): text.string
    case .array(let items):
        items.map { item in
            if case .null = item { return "" }
            return javaScriptText(of: item)
        }.joined(separator: ",")
    case .object: "[object Object]"
    }
}

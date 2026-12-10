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

/// `.dmw` text to the current workbook, or why it can't be opened: parse, then `migrate`, then
/// `validate`, as `openWorkbook` does on the web. The text is read the way the web reads it: a
/// byte order mark in front is ignored, a duplicate key keeps its last value.
///
/// A file that can't be parsed, is from a newer version, has no migration, or doesn't match the
/// spec fails. A file that reads fine opens even when `validate()` finds problems: they come back
/// as `diagnostics`. `registry` is only swapped out by tests, to try a migration that doesn't
/// exist yet.
public func openWorkbook(_ text: String, registry: [Migration] = migrations) -> OpenResult {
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

    // A migration step that trips over a malformed old file throws its own error, so catch all
    let workbook: Workbook
    do {
        workbook = try migrate(raw, registry: registry)
    } catch let error as MigrationError {
        return failure(error.message, path: error.path)
    } catch {
        return failure("\(error)")
    }
    return .opened(workbook, diagnostics: validate(workbook))
}

/// `.dmw` bytes. Text that isn't UTF-8 is read with U+FFFD in place of what can't be decoded, as a
/// browser's `TextDecoder` does.
public func openWorkbook(data: Data, registry: [Migration] = migrations) -> OpenResult {
    openWorkbook(String(decoding: data, as: UTF8.self), registry: registry)
}

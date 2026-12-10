import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMWorkbook

private let validFiles = Fixtures.files(in: "fixtures/spec/valid")
private let invalidFiles = Fixtures.files(in: "fixtures/spec/invalid")
private let canonicalCases = Fixtures.files(in: "fixtures/spec/canonical", suffix: ".input.dmw")
    .map { String($0.dropLast(".input.dmw".count)) }

@Suite struct CorpusTests {
    @Test func `the corpus is where the tests expect it`() {
        #expect(validFiles.count >= 19)
        #expect(invalidFiles.count >= 35)
        #expect(canonicalCases.count >= 8)
    }

    @Test(arguments: validFiles)
    func `a valid file opens and saves to the same bytes`(name: String) throws {
        let original = try Fixtures.bytes("fixtures/spec/valid/\(name)")
        let result = openWorkbook(data: original)
        let workbook = try #require(result.workbook, "\(result.diagnostics)")
        #expect(saveWorkbookData(workbook) == original)
    }

    @Test(arguments: validFiles)
    func `a valid file opened from the saved text opens equal`(name: String) throws {
        let text = try Fixtures.text("fixtures/spec/valid/\(name)")
        let first = try #require(openWorkbook(text).workbook)
        let second = try #require(openWorkbook(saveWorkbook(first)).workbook)
        #expect(first == second)
    }

    @Test(arguments: canonicalCases)
    func `a file that is not canonical opens and saves as the canonical one`(name: String) throws {
        let input = try Fixtures.bytes("fixtures/spec/canonical/\(name).input.dmw")
        let expected = try Fixtures.bytes("fixtures/spec/canonical/\(name).dmw")
        let workbook = try #require(openWorkbook(data: input).workbook)
        #expect(saveWorkbookData(workbook) == expected)
        // And the canonical file is a fixed point
        let again = try #require(openWorkbook(data: expected).workbook)
        #expect(saveWorkbookData(again) == expected)
    }

    @Test(arguments: invalidFiles)
    func `an invalid file is rejected`(name: String) throws {
        let result = openWorkbook(data: try Fixtures.bytes("fixtures/spec/invalid/\(name)"))
        guard case .failed(let diagnostics) = result else {
            Issue.record("\(name) opened")
            return
        }
        let first = try #require(diagnostics.first)
        #expect(first.severity == .error)
        #expect(!first.message.isEmpty)
    }

    /// The messages that don't depend on V8's JSON parser or on zod's wording are the web's, word for word
    @Test(arguments: invalidFiles)
    func `the version and shape messages are the web's`(name: String) throws {
        let base = String(name.dropLast(".dmw".count))
        let meta = try Fixtures.json("fixtures/spec/invalid/\(base).json")
        guard case .object(let record) = meta, case .array(let messages)? = record["webMessages"],
            case .string(let webMessage)? = messages.first
        else { return }
        let web = webMessage.string
        guard
            web.hasPrefix("This workbook was saved by a newer")
                || web.hasPrefix("A workbook must be a JSON object")
                || web.hasPrefix("No migration from")
                || web.contains("is not a valid workbook version")
        else { return }
        let result = openWorkbook(data: try Fixtures.bytes("fixtures/spec/invalid/\(name)"))
        #expect(result.diagnostics.first?.message == web)
    }

    @Test func `a byte order mark in front is ignored`() throws {
        let text = try Fixtures.text("fixtures/spec/valid/example-ex1.dmw")
        let withMark = "\u{FEFF}" + text
        let marked = try #require(openWorkbook(withMark).workbook)
        let plain = try #require(openWorkbook(text).workbook)
        #expect(marked == plain)
    }

    @Test func `opening a file from another version says so`() throws {
        let text = try Fixtures.text("fixtures/spec/valid/example-ex1.dmw")
        let newer = text.replacingOccurrences(of: "\"version\": 1", with: "\"version\": 2")
        #expect(newer != text)
        #expect(
            openWorkbook(newer).diagnostics.first?.message
                == "This workbook was saved by a newer version (file version 2, this app reads up to 1)"
        )
        let older = text.replacingOccurrences(of: "\"version\": 1", with: "\"version\": 0")
        #expect(openWorkbook(older).diagnostics.first?.message == "No migration from version 0")
        let missing = text.replacingOccurrences(of: ",\n  \"version\": 1", with: "")
        #expect(missing != text)
        #expect(openWorkbook(missing).diagnostics.first?.message == "No migration from version 0")
        let odd = text.replacingOccurrences(of: "\"version\": 1", with: "\"version\": \"x\"")
        #expect(
            openWorkbook(odd).diagnostics.first?.message == "\"x\" is not a valid workbook version")
    }

    @Test func `the bytes are decoded as UTF-8 with replacement`() {
        // 0xFF is not UTF-8. A browser's TextDecoder replaces it, and so does open.
        let bytes = Data([0x7B, 0x22, 0xFF, 0x22, 0x3A, 0x31, 0x7D])
        guard case .failed(let diagnostics) = openWorkbook(data: bytes) else {
            Issue.record("opened")
            return
        }
        #expect(diagnostics.first?.message.contains("Unrecognized key") == false)
    }
}

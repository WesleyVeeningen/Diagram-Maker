import DMSpec
import Foundation
import Testing

@testable import DMWorkbook

private let validFiles = Fixtures.files(in: "fixtures/spec/valid")

/// A small deterministic generator, so a failure can be reproduced from the file name
private struct Generator {
    var state: UInt64

    init(seed: String) {
        state = seed.utf8.reduce(0xcbf2_9ce4_8422_2325) { ($0 ^ UInt64($1)) &* 0x100_0000_01b3 }
    }

    mutating func next(_ bound: Int) -> Int {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return Int((state >> 33) % UInt64(bound))
    }
}

/// Truncated and corrupted files must come back as an error, never trap. Swift traps on an
/// out-of-range index, an overflow or a forced unwrap, so a run that finishes is the proof.
@Suite struct FuzzTests {
    @Test(arguments: validFiles)
    func `a truncated file is refused or opens as the same workbook`(name: String) throws {
        let original = try Fixtures.bytes("fixtures/spec/valid/\(name)")
        let workbook = try #require(openWorkbook(data: original).workbook)

        var cuts = Set(0..<min(200, original.count))
        cuts.formUnion(max(0, original.count - 100)..<original.count)
        var generator = Generator(seed: name)
        for _ in 0..<300 { cuts.insert(generator.next(original.count)) }

        for cut in cuts.sorted() {
            switch openWorkbook(data: original.prefix(cut)) {
            case .failed(let diagnostics):
                let message = diagnostics.first?.message ?? ""
                #expect(message.isEmpty == false)
            case .opened(let opened, _):
                // Only the trailing newline can be cut away from a canonical file
                #expect(opened == workbook, "\(name) cut at \(cut)")
            }
        }
    }

    @Test(arguments: validFiles)
    func `a corrupted file is refused or opens and stays stable`(name: String) throws {
        let original = Array(try Fixtures.bytes("fixtures/spec/valid/\(name)"))
        var generator = Generator(seed: "corrupt " + name)
        let special: [UInt8] =
            Array("{}[]\",:\\-+0.eE9tfnu \n".utf8) + [0x00, 0x1F, 0x7F, 0x80, 0xC3, 0xFF]

        for _ in 0..<200 {
            var bytes = original
            for _ in 0...generator.next(3) {
                let position = generator.next(bytes.count)
                switch generator.next(4) {
                case 0: bytes[position] = special[generator.next(special.count)]
                case 1: bytes.remove(at: position)
                case 2: bytes.insert(special[generator.next(special.count)], at: position)
                default: bytes[position] = UInt8(truncatingIfNeeded: generator.next(256))
                }
            }
            switch openWorkbook(data: Data(bytes)) {
            case .failed(let diagnostics):
                let message = diagnostics.first?.message ?? ""
                #expect(message.isEmpty == false)
            case .opened(let workbook, _):
                // Whatever opened can be saved, and what is saved opens as the same workbook
                let saved = saveWorkbook(workbook)
                #expect(openWorkbook(saved).workbook == workbook, "\(name)")
                #expect(saveWorkbook(try #require(openWorkbook(saved).workbook)) == saved)
            }
        }
    }

    @Test func `text that is nothing like a workbook is refused`() {
        let samples = [
            "", " ", "\0", "\u{FEFF}", "\u{FEFF}\u{FEFF}{}", "{", "}", "[", "]", "\"", "{}", "[]",
            "null",
            "true", "0", "{\"version\":1}", "{\"version\":1,\"sheets\":null}",
            String(repeating: "[", count: 5000),
            String(repeating: "{\"a\":", count: 5000), String(repeating: "9", count: 5000),
            "{\"version\":" + String(repeating: "9", count: 400) + "}", "{\"version\":1e999}",
            "\u{1F600}",
            "{\"\\ud800",
        ]
        for sample in samples {
            if case .opened = openWorkbook(sample) { Issue.record("opened \(sample.prefix(20))") }
        }
    }

    @Test func `a gigantic number is an error and a huge index is not a crash`() {
        let text = """
            {"version":1,"dataSources":[],"parameters":[],"sheets":[],"dashboards":[],"order":[],"stories":[{"x":1e999}]}
            """
        #expect(openWorkbook(text).workbook == nil)
        let big =
            #"{"version":1,"dataSources":[],"parameters":[],"sheets":[],"dashboards":[{"id":"d","name":"D","size":{"mode":"fixed","width":1e300,"height":1},"root":{"id":"r","type":"item","item":{"kind":"blank"}},"floating":[],"actions":[]}],"order":[]}"#
        #expect(openWorkbook(big).workbook == nil)
    }
}

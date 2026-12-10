import DMCore
import DMSpec
import Foundation
import Testing

@testable import DMWorkbook

/// `.dmwx` (#94): the zip layer, the manifest, the limits against zip bombs, and the files the
/// web app saved.
@Suite struct PackageTests {
    static let webPackage = "fixtures/compat/web/dashboard-1.dmwx"
    static let webText = "fixtures/compat/web/dashboard-1.dmw"

    func temp(_ name: String) -> URL {
        FileManager.default.temporaryDirectory.appending(path: "dmwx-\(UUID().uuidString)-\(name)")
    }

    func opened(_ bytes: Data, limits: PackageLimits = .web) throws -> PackageContents {
        try #require(unpackWorkbook(bytes, limits: limits).contents)
    }

    // MARK: The web's file

    @Test func opensThePackageTheWebSaved() throws {
        let contents = try opened(try Fixtures.bytes(Self.webPackage))
        #expect(contents.workbook.sheets.count == 2)
        #expect(contents.diagnostics.isEmpty)
        let parquet = try #require(contents.data["orders"])
        #expect(parquet.prefix(4) == Data("PAR1".utf8))
        #expect(contents.stamps["orders"]?.byteLength == parquet.count)
    }

    @Test func theWorkbookEntryIsTheDmwText() throws {
        let archive = try ZipArchive(try Fixtures.bytes(Self.webPackage))
        let entry = try #require(archive.entry(named: "workbook.json"))
        let inside = try archive.contents(of: entry)
        // The .dmw text with the data marked embedded, and nothing else different
        let dmw = try #require(openWorkbook(data: try Fixtures.bytes(Self.webText)).workbook)
        #expect(saveWorkbookData(withEmbeddedData(dmw)) == inside)
        // and what this app writes for the package's workbook is the same bytes
        let workbook = try #require(openWorkbook(data: inside).workbook)
        #expect(saveWorkbookData(workbook) == inside)
    }

    @Test func manifestTextMatchesTheWebs() throws {
        let archive = try ZipArchive(try Fixtures.bytes(Self.webPackage))
        let text = try archive.contents(of: try #require(archive.entry(named: "manifest.json")))
        let manifest = try Manifest.parse(text).get()
        #expect(manifest.text() == String(decoding: text, as: UTF8.self))
    }

    @Test func parquetBytesComeBackExactlyAndFixedTimestamps() throws {
        let original = try opened(try Fixtures.bytes(Self.webPackage))
        let source = temp("a.dmwx")
        try Fixtures.bytes(Self.webPackage).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }

        // The web puts the data after the spec, so the first save copies it
        let first = temp("b.dmwx")
        defer { try? FileManager.default.removeItem(at: first) }
        let report = try writePackage(
            original.workbook, data: ["orders": .unchanged(original.stamps["orders"]!)],
            previous: source, to: first)
        #expect(report.mode == .copied)
        let again = try #require(unpackWorkbook(contentsOf: first, limits: .web).contents)
        #expect(again.data["orders"] == original.data["orders"])
        #expect(again.workbook == original.workbook)

        // The data is now first: the next save clones the file and writes only the tail
        let second = temp("c.dmwx")
        defer { try? FileManager.default.removeItem(at: second) }
        let next = try writePackage(
            again.workbook, data: ["orders": .unchanged(again.stamps["orders"]!)],
            previous: first, to: second)
        #expect(next.mode == .clonedTail)
        #expect(next.bytesWritten < 20_000)
        let third = try #require(unpackWorkbook(contentsOf: second, limits: .web).contents)
        #expect(third.data["orders"] == original.data["orders"])

        // Same input, same bytes
        let fourth = temp("d.dmwx")
        defer { try? FileManager.default.removeItem(at: fourth) }
        _ = try writePackage(
            again.workbook, data: ["orders": .unchanged(again.stamps["orders"]!)],
            previous: first, to: fourth)
        #expect(try Data(contentsOf: fourth) == (try Data(contentsOf: second)))
        let archive = try ZipArchive(try Data(contentsOf: second))
        #expect(archive.entries.allSatisfy { $0.dosDate == 10273 && $0.dosTime == 0 })
    }

    @Test func changedDataIsWrittenAndStamped() throws {
        let original = try opened(try Fixtures.bytes(Self.webPackage))
        let out = temp("e.dmwx")
        defer { try? FileManager.default.removeItem(at: out) }
        let replacement = Data("PAR1 not really parquet".utf8)
        let report = try writePackage(
            original.workbook, data: ["orders": .bytes(replacement)], previous: nil, to: out)
        #expect(report.mode == .fresh)
        let back = try #require(unpackWorkbook(contentsOf: out, limits: .web).contents)
        #expect(back.data["orders"] == replacement)
        #expect(back.stamps["orders"] == report.stamps["orders"])
    }

    @Test func keptDataThatIsNotInThePreviousFileIsRefused() throws {
        let original = try opened(try Fixtures.bytes(Self.webPackage))
        let out = temp("f.dmwx")
        defer { try? FileManager.default.removeItem(at: out) }
        #expect(throws: PackageWriteError.self) {
            try writePackage(
                original.workbook,
                data: ["orders": .unchanged(DataStamp(crc32: 1, byteLength: 1))], previous: nil,
                to: out)
        }
    }

    @Test func manifestEscapesLikeJSONStringify() {
        let manifest = Manifest(
            packageVersion: 1, specVersion: 1,
            data: [Manifest.Item(dataSourceId: "a\"b\\c\n", path: "data/x.parquet", byteLength: 3)])
        #expect(manifest.text().contains("\"dataSourceId\": \"a\\\"b\\\\c\\n\""))
        #expect(PackageFormat.dataPath("a/b c") == "data/a%2Fb%20c.parquet")
    }

    // MARK: Limits and broken archives

    /// A zip whose headers claim `claimed` bytes for its one entry, in `payload`
    func zip(name: String, payload: Data, claimed: UInt32, method: UInt16 = 8) -> Data {
        func le16(_ v: UInt16) -> [UInt8] { [UInt8(v & 255), UInt8(v >> 8)] }
        func le32(_ v: UInt32) -> [UInt8] { (0..<4).map { UInt8((v >> UInt32(8 * $0)) & 255) } }
        let nameBytes = Array(name.utf8)
        var out: [UInt8] = []
        out += le32(0x0403_4B50) + le16(20) + le16(0) + le16(method) + le16(0) + le16(0x21)
        out += le32(0) + le32(UInt32(payload.count)) + le32(claimed)
        out += le16(UInt16(nameBytes.count)) + le16(0) + nameBytes + Array(payload)
        let directoryStart = out.count
        out += le32(0x0201_4B50) + le16(20) + le16(20) + le16(0) + le16(method) + le16(0)
        out += le16(0x21) + le32(0) + le32(UInt32(payload.count)) + le32(claimed)
        out += le16(UInt16(nameBytes.count)) + le16(0) + le16(0) + le16(0) + le16(0) + le32(0)
        out += le32(0) + nameBytes
        let directorySize = out.count - directoryStart
        out += le32(0x0605_4B50) + le16(0) + le16(0) + le16(1) + le16(1)
        out += le32(UInt32(directorySize)) + le32(UInt32(directoryStart)) + le16(0)
        return Data(out)
    }

    @Test func zipBombIsRefusedBeforeInflating() {
        // 4 bytes of deflate that claim 600 MB: over the 512 MB total
        let bomb = zip(name: "data/x.parquet", payload: Data([3, 0, 0, 0]), claimed: 600_000_000)
        let result = unpackWorkbook(bomb, limits: .web)
        #expect(result.contents == nil)
        #expect(result.diagnostics.first?.message.contains("too large") == true)
    }

    @Test func realDeflateBombIsRefusedWithLoweredLimits() throws {
        let zeros = Data(count: 4_000_000)
        let out = temp("bomb.dmwx")
        defer { try? FileManager.default.removeItem(at: out) }
        let writer = try ZipWriter(creating: out)
        try writer.add(name: "data/x.parquet", zeros, compress: true)
        try writer.finish()
        let size = try Data(contentsOf: out).count
        #expect(size < 10_000)  // a few KB that claim 4 MB
        let result = unpackWorkbook(
            contentsOf: out, limits: PackageLimits(maxEntries: 10, maxTotalBytes: 1_000_000))
        #expect(result.diagnostics.first?.message.contains("too large") == true)
    }

    @Test func entriesAreCappedBeforeAnyIsRead() throws {
        let out = temp("many.dmwx")
        defer { try? FileManager.default.removeItem(at: out) }
        let writer = try ZipWriter(creating: out)
        for index in 0..<12 {
            try writer.add(name: "junk/\(index).txt", Data("x".utf8), compress: false)
        }
        try writer.finish()
        let result = unpackWorkbook(
            contentsOf: out, limits: PackageLimits(maxEntries: 10, maxTotalBytes: 1 << 20))
        #expect(result.diagnostics.first?.message.contains("too many files") == true)
    }

    @Test func unknownEntriesAreNeverInflated() throws {
        // A stray entry that would inflate past the cap is ignored: only known entries count
        let original = try opened(try Fixtures.bytes(Self.webPackage))
        let out = temp("stray.dmwx")
        defer { try? FileManager.default.removeItem(at: out) }
        let writer = try ZipWriter(creating: out)
        try writer.add(name: "evil.bin", Data(count: 4_000_000), compress: true)
        try writer.add(name: "data/orders.parquet", original.data["orders"]!, compress: false)
        try writer.add(name: "workbook.json", saveWorkbookData(original.workbook), compress: true)
        let manifest = Manifest(
            packageVersion: 1, specVersion: 1,
            data: [
                Manifest.Item(
                    dataSourceId: "orders", path: "data/orders.parquet",
                    byteLength: original.data["orders"]!.count)
            ])
        try writer.add(name: "manifest.json", Data(manifest.text().utf8), compress: true)
        try writer.finish()
        let result = unpackWorkbook(
            contentsOf: out, limits: PackageLimits(maxEntries: 10, maxTotalBytes: 1_000_000))
        #expect(result.contents != nil)
    }

    @Test func lyingSizeIsCaught() {
        // Says 5 bytes, inflates to nothing
        let lie = zip(name: "workbook.json", payload: Data([3, 0]), claimed: 5)
        #expect(unpackWorkbook(lie, limits: .web).contents == nil)
    }

    @Test func truncatedAndCorruptArchivesAreRefusedWithoutATrap() throws {
        let good = try Fixtures.bytes(Self.webPackage)
        for length in stride(from: 0, to: good.count, by: 97) {
            #expect(unpackWorkbook(good.prefix(length), limits: .web).contents == nil)
        }
        // Flip bytes all over: never a trap, and a data change is caught by a checksum
        var generator = SystemRandomNumberGenerator()
        for _ in 0..<300 {
            var bytes = good
            for _ in 0..<3 {
                bytes[Int.random(in: 0..<bytes.count, using: &generator)] = UInt8.random(
                    in: 0...255, using: &generator)
            }
            _ = unpackWorkbook(bytes, limits: .web)
        }
        var flipped = good
        let archive = try ZipArchive(good)
        let entry = try #require(archive.entry(named: "data/orders.parquet"))
        flipped[Int(entry.offset) + 60] ^= 0xFF
        let result = unpackWorkbook(flipped, limits: .web)
        #expect(result.diagnostics.first?.message.contains("damaged") == true)
    }

    @Test func notAZipIsRefused() {
        #expect(
            unpackWorkbook(Data("hello".utf8)).diagnostics.first?.message.contains("valid zip")
                == true)
        #expect(unpackWorkbook(Data()).contents == nil)
    }

    @Test func zip64EntriesAreRead() throws {
        // One stored entry whose sizes and offset are in a zip64 extra field
        func le16(_ v: UInt16) -> [UInt8] { [UInt8(v & 255), UInt8(v >> 8)] }
        func le32(_ v: UInt32) -> [UInt8] { (0..<4).map { UInt8((v >> UInt32(8 * $0)) & 255) } }
        func le64(_ v: UInt64) -> [UInt8] { (0..<8).map { UInt8((v >> UInt64(8 * $0)) & 255) } }
        let body = Array("hello".utf8)
        let name = Array("data/x.parquet".utf8)
        var out: [UInt8] = []
        out += le32(0x0403_4B50) + le16(20) + le16(0) + le16(0) + le16(0) + le16(0x21)
        out += le32(crc32(of: Data(body))) + le32(5) + le32(5) + le16(UInt16(name.count)) + le16(0)
        out += name + body
        let directoryStart = out.count
        var extra = le16(1) + le16(24)
        extra += le64(5) + le64(5) + le64(0)
        out += le32(0x0201_4B50) + le16(45) + le16(45) + le16(0) + le16(0) + le16(0) + le16(0x21)
        out += le32(crc32(of: Data(body))) + le32(0xFFFF_FFFF) + le32(0xFFFF_FFFF)
        out += le16(UInt16(name.count)) + le16(UInt16(extra.count)) + le16(0) + le16(0) + le16(0)
        out += le32(0) + le32(0xFFFF_FFFF) + name + extra
        let directorySize = out.count - directoryStart
        let recordOffset = out.count
        out += le32(0x0606_4B50) + le64(44) + le16(45) + le16(45) + le32(0) + le32(0)
        out += le64(1) + le64(1) + le64(UInt64(directorySize)) + le64(UInt64(directoryStart))
        out += le32(0x0706_4B50) + le32(0) + le64(UInt64(recordOffset)) + le32(1)
        out += le32(0x0605_4B50) + le16(0) + le16(0) + le16(0xFFFF) + le16(0xFFFF)
        out += le32(0xFFFF_FFFF) + le32(0xFFFF_FFFF) + le16(0)
        let archive = try ZipArchive(Data(out))
        let entry = try #require(archive.entries.first)
        #expect(entry.uncompressedSize == 5)
        #expect(try archive.contents(of: entry) == Data(body))
    }

    @Test func crcMatchesKnownValue() {
        #expect(crc32(of: Data("123456789".utf8)) == 0xCBF4_3926)
    }
}

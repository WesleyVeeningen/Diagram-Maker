import Compression
import Foundation

// A small zip reader and writer, for the subset `.dmwx` uses (docs/mac/architecture.md §5.4):
// stored and deflated entries, fixed timestamps, zip64 for data past 4 GiB. It is our own code
// because a `.dmwx` can come from anywhere: every offset and size read from the archive is
// checked against the bytes in hand, and nothing is inflated before the caps have been applied
// to the sizes the archive claims. A broken archive is an error, never a trap.

/// Why an archive couldn't be read
public enum ZipError: Error, LocalizedError, Hashable, Sendable {
    /// Not a zip at all, or damaged so no entry list can be found
    case notAZip(String)
    /// More entries than the limit allows (counted before any is read)
    case tooManyEntries(limit: Int)
    /// The entries to read claim more bytes than the limit allows
    case tooLarge(limit: Int)
    /// One entry is damaged: bad offsets, wrong size or checksum, or a deflate stream that fails
    case corrupt(entry: String, String)
    /// A feature outside the subset: encryption, or a method other than stored and deflated
    case unsupported(entry: String, String)

    public var errorDescription: String? {
        switch self {
        case .notAZip(let reason): "it isn't a valid zip (\(reason))"
        case .tooManyEntries(let limit): "it has too many files (more than \(limit))"
        case .tooLarge(let limit): "it unpacks to more than \(zipSizeText(limit))"
        case .corrupt(let entry, let reason): "\(entry) is damaged (\(reason))"
        case .unsupported(let entry, let reason): "\(entry) can't be read (\(reason))"
        }
    }
}

/// `5 MB`, `300 KB`: sizes in messages, as the web writes them
func zipSizeText(_ bytes: Int) -> String {
    let mb = 1024 * 1024
    return bytes >= mb ? "\((bytes + mb / 2) / mb) MB" : "\((bytes + 1023) / 1024) KB"
}

/// What one entry of the central directory says
public struct ZipEntry: Hashable, Sendable {
    public enum Method: UInt16, Sendable {
        case stored = 0
        case deflated = 8
    }

    public var name: String
    /// The raw method number: `Method(rawValue:)` is nil for one outside the subset
    public var methodCode: UInt16
    public var crc32: UInt32
    public var compressedSize: UInt64
    public var uncompressedSize: UInt64
    /// Where the local header starts in the file
    public var offset: UInt64
    var flags: UInt16 = 0
    var dosTime: UInt16 = zipFixedTime
    var dosDate: UInt16 = zipFixedDate

    public var method: Method? { Method(rawValue: methodCode) }
}

/// 2000-01-01 00:00:00 in MS-DOS time: the same on every entry, so the same input packs to the
/// same bytes (`ENTRY_TIME` in pack.ts)
let zipFixedTime: UInt16 = 0
let zipFixedDate: UInt16 = (20 << 9) | (1 << 5) | 1

// MARK: Reading

/// An archive in memory. `Data` may be mapped from a file: stored entries come back as slices of
/// it, never copied.
public struct ZipArchive: Sendable {
    public let entries: [ZipEntry]
    let bytes: Data

    private enum Signature {
        static let endOfCentralDirectory: UInt32 = 0x0605_4B50
        static let zip64Locator: UInt32 = 0x0706_4B50
        static let zip64End: UInt32 = 0x0606_4B50
        static let central: UInt32 = 0x0201_4B50
        static let local: UInt32 = 0x0403_4B50
    }

    /// Reads the entry list. `maxEntries` applies to the count the archive declares, before any
    /// entry is parsed.
    public init(_ bytes: Data, maxEntries: Int = 1000) throws(ZipError) {
        self.bytes = bytes
        let reader = ByteReader(bytes)
        let size = bytes.count
        guard size >= 22 else { throw .notAZip("it is too short") }

        // The end record is in the last 22 bytes, or up to 64 KiB earlier when a comment follows
        var end: Int?
        var position = size - 22
        let stop = max(0, size - 22 - 0xFFFF)
        while position >= stop {
            if reader.u32(position) == Signature.endOfCentralDirectory {
                end = position
                break
            }
            position -= 1
        }
        guard let end else { throw .notAZip("no end of central directory") }

        var count = UInt64(reader.u16(end + 10) ?? 0)
        var directorySize = UInt64(reader.u32(end + 12) ?? 0)
        var directoryOffset = UInt64(reader.u32(end + 16) ?? 0)
        if reader.u16(end + 4) != 0 || reader.u16(end + 6) != 0 {
            throw .notAZip("it is split over several disks")
        }

        // zip64: the real values are in a record the locator in front of the end record names
        let needs64 =
            count == 0xFFFF || directorySize == 0xFFFF_FFFF || directoryOffset == 0xFFFF_FFFF
        if needs64 {
            guard end >= 20, reader.u32(end - 20) == Signature.zip64Locator,
                let recordOffset = reader.u64(end - 20 + 8), recordOffset < UInt64(size),
                reader.u32(Int(recordOffset)) == Signature.zip64End,
                let total = reader.u64(Int(recordOffset) + 32),
                let sizeOf = reader.u64(Int(recordOffset) + 40),
                let offsetOf = reader.u64(Int(recordOffset) + 48)
            else { throw .notAZip("the zip64 end record is missing or damaged") }
            count = total
            directorySize = sizeOf
            directoryOffset = offsetOf
        }

        guard count <= UInt64(maxEntries) else { throw .tooManyEntries(limit: maxEntries) }
        guard directoryOffset <= UInt64(size), directorySize <= UInt64(size) - directoryOffset
        else { throw .notAZip("the central directory is outside the file") }
        // Every entry takes at least 46 bytes, so a count the directory can't hold is a lie
        guard count <= directorySize / 46 else {
            throw .notAZip("the entry count doesn't fit the central directory")
        }

        var entries: [ZipEntry] = []
        entries.reserveCapacity(Int(count))
        var cursor = Int(directoryOffset)
        let directoryEnd = Int(directoryOffset + directorySize)
        for _ in 0..<count {
            guard cursor + 46 <= directoryEnd, reader.u32(cursor) == Signature.central,
                let flags = reader.u16(cursor + 8), let method = reader.u16(cursor + 10),
                let time = reader.u16(cursor + 12), let date = reader.u16(cursor + 14),
                let crc = reader.u32(cursor + 16), let compressed32 = reader.u32(cursor + 20),
                let uncompressed32 = reader.u32(cursor + 24),
                let nameLength = reader.u16(cursor + 28), let extraLength = reader.u16(cursor + 30),
                let commentLength = reader.u16(cursor + 32),
                let offset32 = reader.u32(cursor + 42)
            else { throw .notAZip("the central directory is damaged") }
            let nameStart = cursor + 46
            let extraStart = nameStart + Int(nameLength)
            let next = extraStart + Int(extraLength) + Int(commentLength)
            guard next <= directoryEnd, let name = reader.string(nameStart, Int(nameLength))
            else { throw .notAZip("the central directory is damaged") }

            var compressed = UInt64(compressed32)
            var uncompressed = UInt64(uncompressed32)
            var offset = UInt64(offset32)
            if compressed32 == 0xFFFF_FFFF || uncompressed32 == 0xFFFF_FFFF
                || offset32 == 0xFFFF_FFFF
            {
                // The zip64 extra holds, in this order, only the fields that overflowed
                var field = extraStart
                let extraEnd = extraStart + Int(extraLength)
                var found = false
                while field + 4 <= extraEnd, let id = reader.u16(field),
                    let length = reader.u16(field + 2)
                {
                    let body = field + 4
                    guard body + Int(length) <= extraEnd else { break }
                    if id == 1 {
                        var at = body
                        func next64() -> UInt64? {
                            guard at + 8 <= body + Int(length), let value = reader.u64(at)
                            else { return nil }
                            at += 8
                            return value
                        }
                        if uncompressed32 == 0xFFFF_FFFF {
                            guard let value = next64() else { break }
                            uncompressed = value
                        }
                        if compressed32 == 0xFFFF_FFFF {
                            guard let value = next64() else { break }
                            compressed = value
                        }
                        if offset32 == 0xFFFF_FFFF {
                            guard let value = next64() else { break }
                            offset = value
                        }
                        found = true
                        break
                    }
                    field = body + Int(length)
                }
                if !found { throw .notAZip("a zip64 entry has no zip64 field") }
            }
            entries.append(
                ZipEntry(
                    name: name, methodCode: method, crc32: crc, compressedSize: compressed,
                    uncompressedSize: uncompressed, offset: offset, flags: flags, dosTime: time,
                    dosDate: date))
            cursor = next
        }
        self.entries = entries
    }

    public func entry(named name: String) -> ZipEntry? {
        entries.first { $0.name == name }
    }

    /// The bytes of one entry, checked: bounds, size and CRC-32. A stored entry is a slice of the
    /// archive's bytes. A deflated one is inflated into a buffer of exactly its claimed size, so
    /// the caller's cap on claimed sizes is a cap on memory, even when the claim is a lie.
    public func contents(of entry: ZipEntry) throws(ZipError) -> Data {
        let name = entry.name
        if entry.flags & 1 != 0 { throw .unsupported(entry: name, "it is encrypted") }
        guard let method = entry.method else {
            throw .unsupported(entry: name, "compression method \(entry.methodCode)")
        }
        let stored = try located(entry)
        let result: Data
        switch method {
        case .stored:
            guard entry.compressedSize == entry.uncompressedSize else {
                throw .corrupt(entry: name, "its stored size and real size differ")
            }
            result = stored
        case .deflated:
            result = try inflate(stored, to: Int(entry.uncompressedSize), name: name)
        }
        guard crc32(of: result) == entry.crc32 else {
            throw .corrupt(entry: name, "its checksum doesn't match")
        }
        return result
    }

    private func located(_ entry: ZipEntry) throws(ZipError) -> Data {
        let reader = ByteReader(bytes)
        let name = entry.name
        let size = UInt64(bytes.count)
        guard entry.offset <= size, size - entry.offset >= 30,
            reader.u32(Int(entry.offset)) == Signature.local,
            let nameLength = reader.u16(Int(entry.offset) + 26),
            let extraLength = reader.u16(Int(entry.offset) + 28)
        else { throw .corrupt(entry: name, "the local header is missing") }
        let start = entry.offset + 30 + UInt64(nameLength) + UInt64(extraLength)
        guard start <= size, entry.compressedSize <= size - start else {
            throw .corrupt(entry: name, "its data runs past the end of the file")
        }
        guard entry.uncompressedSize <= UInt64(Int.max / 2) else {
            throw .corrupt(entry: name, "its size is impossible")
        }
        let first = bytes.startIndex + Int(start)
        return bytes[first..<(first + Int(entry.compressedSize))]
    }

    /// Where an entry's data ends in the file: the next entry can start there
    public func end(of entry: ZipEntry) -> UInt64? {
        let reader = ByteReader(bytes)
        guard let nameLength = reader.u16(Int(entry.offset) + 26),
            let extraLength = reader.u16(Int(entry.offset) + 28)
        else { return nil }
        return entry.offset + 30 + UInt64(nameLength) + UInt64(extraLength) + entry.compressedSize
    }

    /// The entry's bytes as stored in the archive, compressed or not, with no checks beyond bounds
    func rawBody(of entry: ZipEntry) throws(ZipError) -> Data {
        try located(entry)
    }

    private func inflate(_ source: Data, to size: Int, name: String) throws(ZipError) -> Data {
        if size == 0 {
            // Nothing to inflate, but a stream that claims otherwise is still a bad archive
            return Data()
        }
        // One byte more than the claim, so an overlong stream shows as a size mismatch instead of
        // being cut off silently
        let capacity = size + 1
        var out = Data(count: capacity)
        let produced = out.withUnsafeMutableBytes {
            (destination: UnsafeMutableRawBufferPointer) -> Int in
            source.withUnsafeBytes { (input: UnsafeRawBufferPointer) -> Int in
                guard let from = input.bindMemory(to: UInt8.self).baseAddress,
                    let to = destination.bindMemory(to: UInt8.self).baseAddress
                else { return 0 }
                return compression_decode_buffer(
                    to, capacity, from, input.count, nil, COMPRESSION_ZLIB)
            }
        }
        guard produced == size else {
            throw .corrupt(
                entry: name, "it inflates to \(produced) bytes, not the \(size) it claims")
        }
        out.removeSubrange(size...)
        return out
    }
}

/// Bounds-checked little-endian reads: a read past the end is nil, never a trap
struct ByteReader {
    let bytes: Data

    init(_ bytes: Data) { self.bytes = bytes }

    private func byte(_ offset: Int) -> UInt64 {
        UInt64(bytes[bytes.startIndex + offset])
    }

    func u16(_ offset: Int) -> UInt16? {
        guard offset >= 0, offset + 2 <= bytes.count else { return nil }
        return UInt16(byte(offset) | byte(offset + 1) << 8)
    }

    func u32(_ offset: Int) -> UInt32? {
        guard offset >= 0, offset + 4 <= bytes.count else { return nil }
        var value: UInt64 = 0
        for i in 0..<4 { value |= byte(offset + i) << UInt64(8 * i) }
        return UInt32(value)
    }

    func u64(_ offset: Int) -> UInt64? {
        guard offset >= 0, offset + 8 <= bytes.count else { return nil }
        var value: UInt64 = 0
        for i in 0..<8 { value |= byte(offset + i) << UInt64(8 * i) }
        return value
    }

    func string(_ offset: Int, _ length: Int) -> String? {
        guard offset >= 0, length >= 0, offset + length <= bytes.count else { return nil }
        let start = bytes.startIndex + offset
        return String(decoding: bytes[start..<(start + length)], as: UTF8.self)
    }
}

// MARK: CRC-32

private let crcTables: [[UInt32]] = {
    var tables = [[UInt32]](repeating: [UInt32](repeating: 0, count: 256), count: 4)
    for n in 0..<256 {
        var c = UInt32(n)
        for _ in 0..<8 { c = c & 1 != 0 ? 0xEDB8_8320 ^ (c >> 1) : c >> 1 }
        tables[0][n] = c
    }
    for n in 0..<256 {
        for k in 1..<4 {
            let previous = tables[k - 1][n]
            tables[k][n] = tables[0][Int(previous & 0xFF)] ^ (previous >> 8)
        }
    }
    return tables
}()

/// CRC-32 of the zip format (the same value zlib's `crc32` gives), four bytes at a time
func crc32(of data: Data) -> UInt32 {
    let t0 = crcTables[0]
    let t1 = crcTables[1]
    let t2 = crcTables[2]
    let t3 = crcTables[3]
    return data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> UInt32 in
        var crc: UInt32 = 0xFFFF_FFFF
        var i = 0
        let count = raw.count
        while i + 4 <= count {
            let word =
                UInt32(raw[i]) | UInt32(raw[i + 1]) << 8 | UInt32(raw[i + 2]) << 16
                | UInt32(raw[i + 3]) << 24
            crc ^= word
            crc =
                t3[Int(crc & 0xFF)] ^ t2[Int((crc >> 8) & 0xFF)] ^ t1[Int((crc >> 16) & 0xFF)]
                ^ t0[Int(crc >> 24)]
            i += 4
        }
        while i < count {
            crc = t0[Int((crc ^ UInt32(raw[i])) & 0xFF)] ^ (crc >> 8)
            i += 1
        }
        return ~crc
    }
}

// MARK: Writing

/// Writes an archive to a file as it goes: an entry's bytes are written when it is added, so a
/// large entry is never held twice. Entries are added in the order they will appear. `finish()`
/// writes the central directory.
///
/// To save a package whose data didn't change without copying the data, `init(appendingTo:keeping:)`
/// opens a file that already holds the first entries (an APFS clone of the previous save),
/// cuts it where the kept entries end, and writes the new ones after them.
public final class ZipWriter {
    private let handle: FileHandle
    private(set) var entries: [ZipEntry] = []
    private var position: UInt64 = 0
    private var finished = false

    /// A new, empty file at `url`
    public init(creating url: URL) throws {
        let manager = FileManager.default
        manager.createFile(atPath: url.path, contents: nil)
        handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: 0)
    }

    /// An existing file whose first bytes are the entries `keeping`: it is cut right after them.
    /// They must be in file order, with nothing between them.
    public init(appendingTo url: URL, keeping kept: [ZipEntry], endingAt end: UInt64) throws {
        handle = try FileHandle(forUpdating: url)
        try handle.truncate(atOffset: end)
        try handle.seek(toOffset: end)
        entries = kept
        position = end
    }

    deinit { try? handle.close() }

    /// Adds an entry. Deflated when that makes it smaller and `compress` is true, else stored.
    @discardableResult
    public func add(name: String, _ data: Data, compress: Bool) throws -> ZipEntry {
        var method = ZipEntry.Method.stored
        var body = data
        if compress, data.count > 0, let deflated = deflate(data), deflated.count < data.count {
            method = .deflated
            body = deflated
        }
        return try write(
            ZipEntry(
                name: name, methodCode: method.rawValue, crc32: crc32(of: data),
                compressedSize: UInt64(body.count), uncompressedSize: UInt64(data.count),
                offset: position),
            body)
    }

    /// Copies an entry of another archive as it is, compressed bytes and checksum included
    @discardableResult
    public func copy(_ entry: ZipEntry, from archive: ZipArchive) throws -> ZipEntry {
        let body = try archive.rawBody(of: entry)
        return try write(entry, body)
    }

    private func write(_ entry: ZipEntry, _ body: Data) throws -> ZipEntry {
        var entry = entry
        entry.offset = position
        entry.flags = 0x0800  // names are UTF-8
        let name = Data(entry.name.utf8)
        let big = entry.compressedSize >= 0xFFFF_FFFF || entry.uncompressedSize >= 0xFFFF_FFFF
        var header = Data()
        header.append(le32: 0x0403_4B50)
        header.append(le16: big ? 45 : 20)
        header.append(le16: entry.flags)
        header.append(le16: entry.methodCode)
        header.append(le16: entry.dosTime)
        header.append(le16: entry.dosDate)
        header.append(le32: entry.crc32)
        header.append(le32: big ? 0xFFFF_FFFF : UInt32(entry.compressedSize))
        header.append(le32: big ? 0xFFFF_FFFF : UInt32(entry.uncompressedSize))
        header.append(le16: UInt16(name.count))
        header.append(le16: big ? 20 : 0)
        header.append(name)
        if big {
            header.append(le16: 1)
            header.append(le16: 16)
            header.append(le64: entry.uncompressedSize)
            header.append(le64: entry.compressedSize)
        }
        try handle.write(contentsOf: header)
        try handle.write(contentsOf: body)
        position += UInt64(header.count) + UInt64(body.count)
        entries.append(entry)
        return entry
    }

    /// Writes the central directory and closes the file
    public func finish() throws {
        guard !finished else { return }
        finished = true
        let directoryStart = position
        var directory = Data()
        for entry in entries {
            let name = Data(entry.name.utf8)
            let sizeBig =
                entry.compressedSize >= 0xFFFF_FFFF || entry.uncompressedSize >= 0xFFFF_FFFF
            let offsetBig = entry.offset >= 0xFFFF_FFFF
            var extra = Data()
            if sizeBig || offsetBig {
                var body = Data()
                if sizeBig {
                    body.append(le64: entry.uncompressedSize)
                    body.append(le64: entry.compressedSize)
                }
                if offsetBig { body.append(le64: entry.offset) }
                extra.append(le16: 1)
                extra.append(le16: UInt16(body.count))
                extra.append(body)
            }
            directory.append(le32: 0x0201_4B50)
            directory.append(le16: sizeBig || offsetBig ? 45 : 20)
            directory.append(le16: sizeBig || offsetBig ? 45 : 20)
            directory.append(le16: entry.flags)
            directory.append(le16: entry.methodCode)
            directory.append(le16: entry.dosTime)
            directory.append(le16: entry.dosDate)
            directory.append(le32: entry.crc32)
            directory.append(le32: sizeBig ? 0xFFFF_FFFF : UInt32(entry.compressedSize))
            directory.append(le32: sizeBig ? 0xFFFF_FFFF : UInt32(entry.uncompressedSize))
            directory.append(le16: UInt16(name.count))
            directory.append(le16: UInt16(extra.count))
            directory.append(le16: 0)  // comment
            directory.append(le16: 0)  // disk
            directory.append(le16: 0)  // internal attributes
            directory.append(le32: 0)  // external attributes
            directory.append(le32: offsetBig ? 0xFFFF_FFFF : UInt32(entry.offset))
            directory.append(name)
            directory.append(extra)
        }
        let directorySize = UInt64(directory.count)
        let count = UInt64(entries.count)
        let needs64 =
            count >= 0xFFFF || directoryStart >= 0xFFFF_FFFF || directorySize >= 0xFFFF_FFFF
        if needs64 {
            let recordOffset = directoryStart + directorySize
            directory.append(le32: 0x0606_4B50)
            directory.append(le64: 44)
            directory.append(le16: 45)
            directory.append(le16: 45)
            directory.append(le32: 0)
            directory.append(le32: 0)
            directory.append(le64: count)
            directory.append(le64: count)
            directory.append(le64: directorySize)
            directory.append(le64: directoryStart)
            directory.append(le32: 0x0706_4B50)
            directory.append(le32: 0)
            directory.append(le64: recordOffset)
            directory.append(le32: 1)
        }
        directory.append(le32: 0x0605_4B50)
        directory.append(le16: 0)
        directory.append(le16: 0)
        directory.append(le16: needs64 ? 0xFFFF : UInt16(count))
        directory.append(le16: needs64 ? 0xFFFF : UInt16(count))
        directory.append(le32: needs64 ? 0xFFFF_FFFF : UInt32(directorySize))
        directory.append(le32: needs64 ? 0xFFFF_FFFF : UInt32(directoryStart))
        directory.append(le16: 0)
        try handle.write(contentsOf: directory)
        try handle.synchronize()
        try handle.close()
    }

    /// Raw deflate, or nil when it didn't work
    private func deflate(_ data: Data) -> Data? {
        let capacity = data.count + data.count / 100 + 64
        var out = Data(count: capacity)
        let produced = out.withUnsafeMutableBytes {
            (destination: UnsafeMutableRawBufferPointer) -> Int in
            data.withUnsafeBytes { (input: UnsafeRawBufferPointer) -> Int in
                guard let from = input.bindMemory(to: UInt8.self).baseAddress,
                    let to = destination.bindMemory(to: UInt8.self).baseAddress
                else { return 0 }
                return compression_encode_buffer(
                    to, capacity, from, input.count, nil, COMPRESSION_ZLIB)
            }
        }
        guard produced > 0 else { return nil }
        out.removeSubrange(produced...)
        return out
    }
}

extension Data {
    fileprivate mutating func append(le16 value: UInt16) {
        append(UInt8(value & 0xFF))
        append(UInt8(value >> 8))
    }

    fileprivate mutating func append(le32 value: UInt32) {
        for i in 0..<4 { append(UInt8((value >> UInt32(8 * i)) & 0xFF)) }
    }

    fileprivate mutating func append(le64 value: UInt64) {
        for i in 0..<8 { append(UInt8((value >> UInt64(8 * i)) & 0xFF)) }
    }
}

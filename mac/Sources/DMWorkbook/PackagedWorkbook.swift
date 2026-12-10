import DMCore
import DMSpec
import Foundation

// The packaged workbook, `.dmwx` (port of src/workbook/pack.ts; docs/mac/architecture.md §5.4):
// a zip with `manifest.json`, `workbook.json` (exactly the `.dmw` text) and one
// `data/<id>.parquet` per embedded data source.

public enum PackageFormat {
    public static let manifestPath = "manifest.json"
    public static let workbookPath = "workbook.json"
    public static let format = "diagram-maker-packaged-workbook"
    /// Version of the zip layout. The spec inside has its own version.
    public static let version = 1
    /// The web viewer refuses packages over this size
    public static let webViewerLimit = 512 * 1024 * 1024

    /// Ids can be any string, so they are encoded before they become a file name
    public static func dataPath(_ id: Id) -> String {
        let allowed = CharacterSet(
            charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        let encoded = id.string.addingPercentEncoding(withAllowedCharacters: allowed) ?? id.string
        return "data/\(encoded).parquet"
    }

    static func isDataPath(_ name: String) -> Bool {
        guard name.hasPrefix("data/"), name.hasSuffix(".parquet") else { return false }
        let middle = name.dropFirst(5).dropLast(8)
        return !middle.isEmpty && !middle.contains("/")
    }
}

/// Caps on what unpacking may read. A `.dmwx` can come from any URL, and a zip's headers can
/// promise far more than the bytes on disk: a zip bomb.
public struct PackageLimits: Hashable, Sendable {
    public var maxEntries: Int
    /// The sum of the sizes the archive says the entries we read unpack to, and the file's size
    public var maxTotalBytes: Int

    public init(maxEntries: Int, maxTotalBytes: Int) {
        self.maxEntries = maxEntries
        self.maxTotalBytes = maxTotalBytes
    }

    /// The web's limits (`UNPACK_LIMITS`)
    public static let web = PackageLimits(maxEntries: 1000, maxTotalBytes: 512 * 1024 * 1024)
    /// What the app reads: the same entry count, and room for packages the web refuses. Their
    /// stored data is mapped from the file, not copied.
    public static let app = PackageLimits(maxEntries: 1000, maxTotalBytes: 64 * 1024 * 1024 * 1024)
}

/// What identifies the Parquet bytes of one data source: if both match, the bytes are the same
public struct DataStamp: Hashable, Sendable {
    public var crc32: UInt32
    public var byteLength: Int

    public init(crc32: UInt32, byteLength: Int) {
        self.crc32 = crc32
        self.byteLength = byteLength
    }
}

public struct PackageContents: Sendable {
    public var workbook: Workbook
    /// From opening the spec, plus a warning for each embedded source whose data is missing
    public var diagnostics: [Diagnostic]
    /// Parquet bytes per data source. Stored entries are slices of the (mapped) file.
    public var data: [Id: Data]
    public var stamps: [Id: DataStamp]
    /// Where each source's Parquet is inside the zip
    public var paths: [Id: String]
}

public enum PackageOpenResult: Sendable {
    case opened(PackageContents)
    case failed(diagnostics: [Diagnostic])

    public var contents: PackageContents? {
        if case .opened(let contents) = self { return contents }
        return nil
    }

    public var diagnostics: [Diagnostic] {
        switch self {
        case .opened(let contents): contents.diagnostics
        case .failed(let diagnostics): diagnostics
        }
    }
}

private func failure(_ message: String) -> PackageOpenResult {
    .failed(diagnostics: [Diagnostic(severity: .error, message: message)])
}

/// Every file source travels inside the package (`withEmbeddedData` in src/viewer/model.ts)
public func withEmbeddedData(_ workbook: Workbook) -> Workbook {
    var copy = workbook
    for index in copy.dataSources.indices {
        if case .file(var file) = copy.dataSources[index].connection {
            file.embedded = true
            copy.dataSources[index].connection = .file(file)
        }
    }
    return copy
}

/// The data sources whose data travels inside the package: files marked embedded
public func embeddedSources(_ workbook: Workbook) -> [DataSource] {
    workbook.dataSources.filter {
        if case .file(let file) = $0.connection { return file.embedded }
        return false
    }
}

/// `.dmwx` file to the workbook and its data, or why it can't be opened. The file is mapped, not
/// read into memory.
public func unpackWorkbook(
    contentsOf url: URL, limits: PackageLimits = .app, includeData: Bool = true
) -> PackageOpenResult {
    do {
        return unpackWorkbook(
            try Data(contentsOf: url, options: .alwaysMapped), limits: limits,
            includeData: includeData)
    } catch {
        return failure("This file can't be read: \(error.localizedDescription)")
    }
}

/// `.dmwx` bytes to the workbook and its data, or why it can't be opened. Missing data for an
/// embedded source is a warning: the workbook still opens and that source needs reloading.
/// Never traps on a bad archive.
///
/// With `includeData` false the Parquet entries are not read (no inflating, no checksum): the
/// contents carry their stamps and paths only, and `readPackageData` reads one later, off the
/// main thread. Opening a large package then costs a few milliseconds.
public func unpackWorkbook(
    _ bytes: Data, limits: PackageLimits = .app, includeData: Bool = true
) -> PackageOpenResult {
    if bytes.count > limits.maxTotalBytes {
        return failure(
            "This packaged workbook is too large to open: it is over \(zipSizeText(limits.maxTotalBytes))"
        )
    }
    let archive: ZipArchive
    do { archive = try ZipArchive(bytes, maxEntries: limits.maxEntries) } catch {
        return failure(describe(error))
    }

    // Only the entries we know are read, so stray files in a crafted zip are never inflated. The
    // sizes the archive claims are capped before anything is inflated.
    var wanted: [String: ZipEntry] = [:]
    for entry in archive.entries
    where entry.name == PackageFormat.manifestPath || entry.name == PackageFormat.workbookPath
        || PackageFormat.isDataPath(entry.name)
    {
        wanted[entry.name] = entry
    }
    var total: UInt64 = 0
    for entry in wanted.values {
        total += entry.uncompressedSize
        if total > UInt64(limits.maxTotalBytes) {
            return failure(describe(ZipError.tooLarge(limit: limits.maxTotalBytes)))
        }
    }

    // The manifest
    guard let manifestEntry = wanted[PackageFormat.manifestPath] else {
        return failure("This packaged workbook has no \(PackageFormat.manifestPath)")
    }
    let manifestBytes: Data
    do { manifestBytes = try archive.contents(of: manifestEntry) } catch {
        return failure(describe(error))
    }
    let manifest: Manifest
    switch Manifest.parse(manifestBytes) {
    case .success(let value): manifest = value
    case .failure(let problem): return failure(problem.message)
    }
    if manifest.packageVersion > PackageFormat.version {
        return failure(
            "This packaged workbook was made by a newer version (package version \(manifest.packageVersion), this app reads up to \(PackageFormat.version))"
        )
    }

    // The spec, opened the way a .dmw is
    guard let workbookEntry = wanted[PackageFormat.workbookPath] else {
        return failure("This packaged workbook has no \(PackageFormat.workbookPath)")
    }
    let workbookBytes: Data
    do { workbookBytes = try archive.contents(of: workbookEntry) } catch {
        return failure(describe(error))
    }
    let opened = openWorkbook(data: workbookBytes)
    guard let workbook = opened.workbook else { return .failed(diagnostics: opened.diagnostics) }
    var diagnostics = opened.diagnostics

    // The data of every embedded source
    var data: [Id: Data] = [:]
    var stamps: [Id: DataStamp] = [:]
    var paths: [Id: String] = [:]
    for (index, dataSource) in workbook.dataSources.enumerated() {
        guard case .file(let file) = dataSource.connection, file.embedded else { continue }
        let path = JSONPath().appending("dataSources").appending(index)
        guard let item = manifest.data.first(where: { $0.dataSourceId == dataSource.id }),
            let entry = wanted[item.path]
        else {
            diagnostics.append(
                Diagnostic(
                    severity: .warning,
                    message:
                        "The data for \"\(dataSource.name.string)\" is missing from this package. Load the file again.",
                    path: path))
            continue
        }
        paths[dataSource.id] = item.path
        guard includeData else {
            stamps[dataSource.id] = DataStamp(
                crc32: entry.crc32, byteLength: Int(clamping: entry.uncompressedSize))
            continue
        }
        let parquet: Data
        do { parquet = try archive.contents(of: entry) } catch { return failure(describe(error)) }
        if parquet.count != item.byteLength {
            diagnostics.append(
                Diagnostic(
                    severity: .warning,
                    message:
                        "The data for \"\(dataSource.name.string)\" is \(parquet.count) bytes, but the manifest says \(item.byteLength). The package may be damaged.",
                    path: path))
        }
        data[dataSource.id] = parquet
        stamps[dataSource.id] = DataStamp(crc32: entry.crc32, byteLength: parquet.count)
    }
    return .opened(
        PackageContents(
            workbook: workbook, diagnostics: diagnostics, data: data, stamps: stamps, paths: paths))
}

/// Reads one data entry of a package, checked (size and CRC-32), on the global pool: the file is
/// mapped, a stored entry is a slice of the map, and the checksum is the only pass over it.
@concurrent
public func readPackageData(at url: URL, path: String, limits: PackageLimits = .app) async throws
    -> Data
{
    let archive = try ZipArchive(
        try Data(contentsOf: url, options: .alwaysMapped), maxEntries: limits.maxEntries)
    guard let entry = archive.entries.last(where: { $0.name == path }) else {
        throw ZipError.corrupt(entry: path, "it is not in the package")
    }
    guard entry.uncompressedSize <= UInt64(limits.maxTotalBytes) else {
        throw ZipError.tooLarge(limit: limits.maxTotalBytes)
    }
    return try archive.contents(of: entry)
}

private func describe(_ error: any Error) -> String {
    guard let zip = error as? ZipError else { return "This packaged workbook can't be opened" }
    switch zip {
    case .notAZip(let reason):
        return "This file isn't a packaged workbook: it isn't a valid zip (\(reason))"
    case .tooManyEntries(let limit):
        return "This packaged workbook has too many files to open (more than \(limit))"
    case .tooLarge(let limit):
        return
            "This packaged workbook is too large to open: it unpacks to more than \(zipSizeText(limit))"
    case .corrupt, .unsupported:
        return "This packaged workbook is damaged: \(zip.errorDescription ?? "")"
    }
}

// MARK: Manifest

struct Manifest: Hashable, Sendable {
    struct Item: Hashable, Sendable {
        var dataSourceId: Id
        var path: String
        var byteLength: Int
    }

    var packageVersion: Int
    var specVersion: Int
    var data: [Item]

    struct Problem: Error { var message: String }

    /// Checked like the web's strict zod object: exactly these keys, of these types
    static func parse(_ bytes: Data) -> Result<Manifest, Problem> {
        let name = PackageFormat.manifestPath
        let value: JSONValue
        do { value = try JSONParser.parse(String(decoding: bytes, as: UTF8.self)) } catch {
            return .failure(Problem(message: "\(name) isn't valid JSON (\(error.message))"))
        }
        func bad(_ text: String) -> Result<Manifest, Problem> {
            .failure(Problem(message: "\(name) doesn't match the package format: \(text)"))
        }
        guard case .object(let object) = value else { return bad("expected an object") }
        if let extra = object.keys.first(where: {
            !["format", "packageVersion", "specVersion", "data"].contains($0.string)
        }) {
            return bad("unrecognized key \"\(extra.string)\"")
        }
        guard case .string(let format)? = object["format"], format.string == PackageFormat.format
        else { return bad("format must be \"\(PackageFormat.format)\"") }
        func integer(_ value: JSONValue?, min: Int) -> Int? {
            guard case .number(let number)? = value, number == number.rounded(),
                number >= Double(min), number < 9e15
            else { return nil }
            return Int(number)
        }
        guard let packageVersion = integer(object["packageVersion"], min: 1) else {
            return bad("packageVersion must be a positive integer")
        }
        guard let specVersion = integer(object["specVersion"], min: 0) else {
            return bad("specVersion must be a non-negative integer")
        }
        guard case .array(let list)? = object["data"] else { return bad("data must be an array") }
        var items: [Item] = []
        for element in list {
            guard case .object(let entry) = element else { return bad("data entries are objects") }
            if let extra = entry.keys.first(where: {
                !["dataSourceId", "path", "byteLength"].contains($0.string)
            }) {
                return bad("unrecognized key \"\(extra.string)\"")
            }
            guard case .string(let id)? = entry["dataSourceId"], !id.isEmpty else {
                return bad("dataSourceId must be a non-empty string")
            }
            guard case .string(let path)? = entry["path"], PackageFormat.isDataPath(path.string)
            else { return bad("path must be data/<id>.parquet") }
            guard let length = integer(entry["byteLength"], min: 0) else {
                return bad("byteLength must be a non-negative integer")
            }
            items.append(Item(dataSourceId: id, path: path.string, byteLength: length))
        }
        return .success(
            Manifest(packageVersion: packageVersion, specVersion: specVersion, data: items))
    }

    /// `JSON.stringify(manifest, null, 2) + '\n'`, keys in the web's order
    func text() -> String {
        var out = "{\n"
        out += "  \"format\": \(jsonQuoted(PackageFormat.format)),\n"
        out += "  \"packageVersion\": \(packageVersion),\n"
        out += "  \"specVersion\": \(specVersion),\n"
        if data.isEmpty {
            out += "  \"data\": []\n"
        } else {
            out += "  \"data\": [\n"
            out += data.map {
                "    {\n      \"dataSourceId\": \(jsonQuoted($0.dataSourceId.string)),\n"
                    + "      \"path\": \(jsonQuoted($0.path)),\n"
                    + "      \"byteLength\": \($0.byteLength)\n    }"
            }.joined(separator: ",\n")
            out += "\n  ]\n"
        }
        return out + "}\n"
    }
}

/// A string as `JSON.stringify` writes it
private func jsonQuoted(_ text: String) -> String {
    var out = "\""
    for scalar in text.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\u{08}": out += "\\b"
        case "\u{09}": out += "\\t"
        case "\u{0A}": out += "\\n"
        case "\u{0C}": out += "\\f"
        case "\u{0D}": out += "\\r"
        default:
            if scalar.value < 0x20 {
                out += "\\u" + String(format: "%04x", scalar.value)
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
    }
    return out + "\""
}

// MARK: Writing

/// What to write for one embedded data source
public enum PackageData: Sendable {
    /// Parquet bytes, new or changed
    case bytes(Data)
    /// The Parquet bytes already in the previous file, which has this stamp: written back as
    /// they were, never re-exported
    case unchanged(DataStamp)
}

public enum PackageWriteError: Error, LocalizedError, Hashable, Sendable {
    /// The data kept from the previous save isn't in that file any more (it changed on disk)
    case keptDataMissing(String)
    case missingData(String)

    public var errorDescription: String? {
        switch self {
        case .keptDataMissing(let name):
            "The data of \(name) is no longer in the file it was read from. Close and open the workbook again."
        case .missingData(let name): "There is no data to save for \(name)"
        }
    }
}

public struct PackageWriteReport: Hashable, Sendable {
    public enum Mode: Hashable, Sendable {
        /// A new file, every byte written
        case fresh
        /// The previous file was cloned (copy-on-write) and only its tail rewritten
        case clonedTail
        /// Kept data was copied from the previous file, because it couldn't be cloned
        case copied
    }

    public var mode: Mode
    public var fileSize: UInt64
    /// Bytes this save wrote itself, on top of a clone
    public var bytesWritten: UInt64
    public var stamps: [Id: DataStamp]

    public init(mode: Mode, fileSize: UInt64, bytesWritten: UInt64, stamps: [Id: DataStamp]) {
        self.mode = mode
        self.fileSize = fileSize
        self.bytesWritten = bytesWritten
        self.stamps = stamps
    }

    /// The web viewer refuses packages over 512 MB
    public var exceedsWebViewerLimit: Bool { fileSize > UInt64(PackageFormat.webViewerLimit) }
}

/// Writes `.dmwx` to `url`. The Parquet entries go first and `workbook.json` and the manifest
/// last, so a later save whose data didn't change can clone the file and rewrite just the tail
/// (a few KB), instead of copying hundreds of MB. `previous` is the file the unchanged data is
/// read from. The workbook is written as given: the caller marks sources embedded.
public func writePackage(
    _ workbook: Workbook, data: [Id: PackageData], previous: URL?, to url: URL
) throws -> PackageWriteReport {
    let sources = embeddedSources(workbook)
    for source in sources where data[source.id] == nil {
        throw PackageWriteError.missingData(source.name.string)
    }

    // The previous file, for the data that didn't change
    var archive: ZipArchive?
    var kept: [(id: Id, entry: ZipEntry)] = []
    for source in sources {
        guard case .unchanged(let stamp)? = data[source.id] else { continue }
        if archive == nil, let previous,
            let bytes = try? Data(contentsOf: previous, options: .alwaysMapped)
        {
            archive = try? ZipArchive(bytes, maxEntries: PackageLimits.app.maxEntries)
        }
        guard let archive,
            let entry = archive.entries.last(where: { $0.name == PackageFormat.dataPath(source.id) }
            ),
            entry.crc32 == stamp.crc32, entry.uncompressedSize == UInt64(stamp.byteLength)
        else { throw PackageWriteError.keptDataMissing(source.name.string) }
        kept.append((source.id, entry))
    }

    // The kept entries that form the start of the previous file, back to back, can stay where
    // they are. A clone shares their blocks with the previous file, so nothing is copied.
    var prefix: [ZipEntry] = []
    var prefixEnd: UInt64 = 0
    if let archive {
        for item in kept.map(\.entry).sorted(by: { $0.offset < $1.offset }) {
            guard item.offset == prefixEnd, let end = archive.end(of: item) else { break }
            prefix.append(item)
            prefixEnd = end
        }
    }

    var mode = PackageWriteReport.Mode.fresh
    var writer: ZipWriter?
    if !prefix.isEmpty, let previous {
        try? FileManager.default.removeItem(at: url)
        if clone(previous, to: url) {
            writer = try? ZipWriter(appendingTo: url, keeping: prefix, endingAt: prefixEnd)
            if writer != nil { mode = .clonedTail }
        }
    }
    let output = try writer ?? ZipWriter(creating: url)
    let alreadyThere = Set(prefix.map(\.name))
    var items: [Manifest.Item] = []
    var stamps: [Id: DataStamp] = [:]

    for source in sources {
        let path = PackageFormat.dataPath(source.id)
        switch data[source.id]! {
        case .bytes(let bytes):
            let entry = try output.add(name: path, bytes, compress: false)
            stamps[source.id] = DataStamp(crc32: entry.crc32, byteLength: bytes.count)
        case .unchanged(let stamp):
            if !alreadyThere.contains(path), let archive,
                let entry = kept.first(where: { $0.id == source.id })?.entry
            {
                try output.copy(entry, from: archive)
                if mode == .fresh { mode = .copied }
            }
            stamps[source.id] = stamp
        }
        items.append(
            Manifest.Item(
                dataSourceId: source.id, path: path, byteLength: stamps[source.id]!.byteLength))
    }
    try output.add(name: PackageFormat.workbookPath, saveWorkbookData(workbook), compress: true)
    let manifest = Manifest(
        packageVersion: PackageFormat.version, specVersion: currentVersion, data: items)
    try output.add(
        name: PackageFormat.manifestPath, Data(manifest.text().utf8), compress: true)
    try output.finish()

    let size =
        ((try? FileManager.default.attributesOfItem(atPath: url.path)[.size]) as? NSNumber)?
        .uint64Value ?? 0
    return PackageWriteReport(
        mode: mode, fileSize: size, bytesWritten: size - (mode == .clonedTail ? prefixEnd : 0),
        stamps: stamps)
}

/// A copy-on-write clone (APFS): same blocks, no data copied. False when the volume can't.
private func clone(_ source: URL, to destination: URL) -> Bool {
    clonefile(source.path, destination.path, 0) == 0
}

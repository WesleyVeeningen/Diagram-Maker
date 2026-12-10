import DMCore
import DMSpec
import Foundation

// Loading a file into DuckDB (port of src/data/load.ts). Loading a local file is an extract in
// Tableau terms: the bytes are read once into table ds_<id>, and every query reads that
// columnar table. View dsv_<id> sits on top with the user's type changes, and exposes columns by
// field id. DuckDB reads the file itself, from a clone in the working folder; nothing goes
// through app memory.

/// A file to load: one the user opened, or bytes with a name (a `.dmwx` that embeds its data)
public enum DataFile: Sendable {
    case url(URL)
    case bytes(name: String, Data)

    var name: String {
        switch self {
        case .url(let url): url.lastPathComponent
        case .bytes(let name, _): name
        }
    }
}

public struct LoadOptions: Sendable {
    /// Id for a new data source. Default: made from the file name
    public var id: Id?
    /// Extract filters as a SQL predicate, compiled by DMCompiler
    public var extractWhere: String?

    public init(id: Id? = nil, extractWhere: String? = nil) {
        self.id = id
        self.extractWhere = extractWhere
    }
}

/// Rows used to guess the type of text columns
private let sampleRows = 2000

private let formatsByExtension: [String: FileFormat] = [
    "csv": .csv, "tsv": .csv, "txt": .csv,
    "parquet": .parquet, "pq": .parquet,
    "json": .json, "jsonl": .json, "ndjson": .json,
]

func extensionOf(_ fileName: String) -> String {
    guard let dot = fileName.lastIndex(of: ".") else { return "" }
    return fileName[fileName.index(after: dot)...].lowercased()
}

public func formatOfFile(_ fileName: String) throws(DuckDBError) -> FileFormat {
    guard let format = formatsByExtension[extensionOf(fileName)] else {
        throw .unsupportedFile(fileName)
    }
    return format
}

/// `Orders 2024.csv` -> `orders_2024`
public func idFromFileName(_ fileName: String) -> Id {
    var base = fileName
    if let dot = fileName.lastIndex(of: ".") { base = String(fileName[..<dot]) }
    var id = ""
    var pendingSeparator = false
    for scalar in base.lowercased().unicodeScalars {
        if isLetterOrNumber(scalar) {
            if pendingSeparator, !id.isEmpty { id.unicodeScalars.append("_") }
            pendingSeparator = false
            id.unicodeScalars.append(scalar)
        } else {
            pendingSeparator = true
        }
    }
    return JSString(id.isEmpty ? "data" : id)
}

private func readSQL(_ format: FileFormat, path: String, fullSniff: Bool) -> String {
    let file = quoteString(path)
    switch format {
    case .parquet: return "read_parquet(\(file))"
    case .json: return "read_json_auto(\(file))"
    // Look at every row when the first rows weren't enough to get the types right
    case .csv: return fullSniff ? "read_csv(\(file), sample_size = -1)" : "read_csv(\(file))"
    }
}

/// On a reload, keep what the user did to columns that are still there, drop columns that are
/// gone, and add new ones. Calcs, groups, bins and sets are kept as they are.
func mergeFields(existing: [Field], inferred: [ColumnField]) -> [Field] {
    let columns = Set(inferred.map(\.column))
    let kept = existing.filter { field in
        if case .column(let column) = field { return columns.contains(column.column) }
        return true
    }
    let known = Set(
        kept.compactMap { field -> JSString? in
            if case .column(let column) = field { return column.column }
            return nil
        })

    var takenIds = Set(kept.map(\.id))
    var takenNames = Set(kept.map(\.name))
    var added: [Field] = []
    for var field in inferred where !known.contains(field.column) {
        field.base.id = uniqueFieldId(field.column, taken: takenIds)
        field.base.name = uniqueName(field.base.name, taken: takenNames)
        takenIds.insert(field.base.id)
        takenNames.insert(field.base.name)
        added.append(.column(field))
    }
    return kept + added
}

/// SQL for view dsv_<id>: every column field by its id, cast when its type was changed. Pure,
/// so the compiler tests can check it without DuckDB.
public func buildViewSQL(_ dataSource: DataSource, columns: [ColumnInfo]) throws(DuckDBError)
    -> String
{
    var typeOf: [String: String] = [:]
    for column in columns { typeOf[column.name] = column.sqlType }
    var select: [String] = []
    for case .column(let field) in dataSource.fields {
        guard let sqlType = typeOf[field.column.string] else {
            throw .columnNotLoaded(field.column.string)
        }
        let column = quoteIdent(field.column.string)
        let value =
            naturalDataType(sqlType) == field.base.dataType
            ? column : "TRY_CAST(\(column) AS \(DMQuery.sqlType(for: field.base.dataType)))"
        select.append("\(value) AS \(quoteIdent(field.base.id.string))")
    }
    // A view needs at least one column
    let list = select.isEmpty ? "NULL AS \"$none\"" : select.joined(separator: ", ")
    return
        "CREATE OR REPLACE VIEW \(viewName(dataSource.id)) AS SELECT \(list) FROM \(tableName(dataSource.id))"
}

public struct TableSourceOptions: Sendable {
    public var id: Id
    public var name: JSString
    public var connection: Connection
    /// On a reload: keep the user's edits on columns that are still there
    public var existing: DataSource?
    /// Guess the type of text columns from a sample (default). Off for a live database source,
    /// where the database's own types are what every query sees.
    public var inferText = true

    public init(id: Id, name: JSString, connection: Connection, existing: DataSource? = nil) {
        self.id = id
        self.name = name
        self.connection = connection
        self.existing = existing
    }
}

extension DuckDBEngine {
    /// Loads a file into table `ds_<id>` (applying extract filters) and view `dsv_<id>`.
    /// The file is cloned into the working folder first, so DuckDB never reads outside it.
    public func loadDataSource(
        _ file: DataFile, existing: DataSource? = nil, options: LoadOptions = LoadOptions()
    ) async throws -> DataSource {
        if let existing, !existing.transforms.isEmpty {
            throw DuckDBError.file("Pivot and split are not supported yet")
        }
        let format = try formatOfFile(file.name)
        let id = existing?.id ?? options.id ?? idFromFileName(file.name)

        let staged = try await stage(file)
        defer { try? FileManager.default.removeItem(at: staged) }

        let whereClause = options.extractWhere.map { " WHERE \($0)" } ?? ""
        func create(fullSniff: Bool) -> String {
            "CREATE OR REPLACE TABLE \(tableName(id)) AS "
                + "SELECT * FROM \(readSQL(format, path: staged.path, fullSniff: fullSniff))\(whereClause)"
        }
        do {
            _ = try await run(create(fullSniff: false))
        } catch let error as DuckDBError {
            // DuckDB guesses CSV types from the first rows. If a later row doesn't fit, try
            // again looking at all rows (slower, but only for such files).
            guard format == .csv else { throw error }
            _ = try await run(create(fullSniff: true))
        }

        var wasEmbedded = false
        if case .file(let connection)? = existing?.connection { wasEmbedded = connection.embedded }
        return try await dataSourceFromTable(
            TableSourceOptions(
                id: id,
                name: existing?.name ?? JSString(prettyName(idFromFileName(file.name).string)),
                connection: .file(
                    FileConnection(
                        fileName: JSString(file.name), format: format, embedded: wasEmbedded)),
                existing: existing))
    }

    /// Table `ds_<id>` is loaded (from a file, or from a server extract): infer its fields and
    /// build view `dsv_<id>` over it.
    public func dataSourceFromTable(_ options: TableSourceOptions) async throws -> DataSource {
        let existing = options.existing
        let columns = try await describeTable(options.id)
        let sample = options.inferText ? try await sampleTextColumns(options.id, columns) : []
        let inferred = inferFields(columns, sample: sample)

        let dataSource = DataSource(
            id: options.id, name: options.name, connection: options.connection,
            extractFilters: existing?.extractFilters ?? [],
            dataSourceFilters: existing?.dataSourceFilters ?? [], transforms: [],
            fields: existing.map { mergeFields(existing: $0.fields, inferred: inferred) }
                ?? inferred.map { .column($0) },
            hierarchies: existing?.hierarchies ?? [], weekStart: existing?.weekStart ?? .sunday)
        _ = try await run(buildViewSQL(dataSource, columns: columns))
        return dataSource
    }

    /// Rebuild the view after a field's type changed (or fields were added or removed)
    public func refreshView(_ dataSource: DataSource) async throws {
        let columns = try await describeTable(dataSource.id)
        _ = try await run(buildViewSQL(dataSource, columns: columns))
    }

    /// For `.dmwx`: the loaded table as Parquet bytes. Load them back with `loadDataSource`.
    ///
    /// The options are pinned and conservative, so the web's DuckDB (an older release) reads
    /// the file: Parquet format version 1, Snappy, no experimental encodings.
    public func exportParquet(_ dataSourceId: Id) async throws -> Data {
        let url = filesFolder.appendingPathComponent("export-\(UUID().uuidString).parquet")
        defer { try? FileManager.default.removeItem(at: url) }
        _ = try await run(
            "COPY \(tableName(dataSourceId)) TO \(quoteString(url.path)) (\(parquetOptions))")
        do { return try Data(contentsOf: url) } catch {
            throw DuckDBError.file(
                "Could not read the exported file: \(error.localizedDescription)")
        }
    }

    /// Remove a data source's table and view
    public func dropDataSource(_ dataSourceId: Id) async throws {
        _ = try await run("DROP VIEW IF EXISTS \(viewName(dataSourceId))")
        _ = try await run("DROP TABLE IF EXISTS \(tableName(dataSourceId))")
    }

    // MARK: Pieces

    func describeTable(_ dataSourceId: Id) async throws -> [ColumnInfo] {
        let result = try await run("DESCRIBE \(tableName(dataSourceId))")
        guard let names = result.column(named: "column_name"),
            let types = result.column(named: "column_type")
        else { return [] }
        return (0..<result.rowCount).map {
            ColumnInfo(name: names.text(at: $0) ?? "", sqlType: types.text(at: $0) ?? "")
        }
    }

    /// A repeatable random sample of the text columns, for guessing their types
    private func sampleTextColumns(_ dataSourceId: Id, _ columns: [ColumnInfo]) async throws
        -> [[String: String?]]
    {
        let textColumns = columns.filter { naturalDataType($0.sqlType) == .string }
        if textColumns.isEmpty { return [] }
        let select = textColumns.map { quoteIdent($0.name) }.joined(separator: ", ")
        let result = try await run(
            "SELECT \(select) FROM \(tableName(dataSourceId)) "
                + "USING SAMPLE reservoir(\(sampleRows) ROWS) REPEATABLE (42)")
        return (0..<result.rowCount).map { row in
            var values: [String: String?] = [:]
            for column in result.columns { values[column.name] = column.text(at: row) }
            return values
        }
    }

    /// Puts the file in the working folder. An APFS clone costs no time and no space; a copy is
    /// the fallback (another volume, another file system), so this runs off the caller's actor:
    /// copying a large file must never hold up the main thread.
    @concurrent private func stage(_ file: DataFile) async throws -> URL {
        let target = filesFolder.appendingPathComponent(
            "\(UUID().uuidString).\(extensionOf(file.name))")
        do {
            try FileManager.default.createDirectory(
                at: filesFolder, withIntermediateDirectories: true)
            switch file {
            case .url(let source):
                if clonefile(source.path, target.path, 0) != 0 {
                    try FileManager.default.copyItem(at: source, to: target)
                }
            case .bytes(_, let data):
                try data.write(to: target)
            }
        } catch {
            throw DuckDBError.file("Could not read \(file.name): \(error.localizedDescription)")
        }
        return target
    }

    private var filesFolder: URL {
        workingFolder.appendingPathComponent("files", isDirectory: true)
    }
}

/// `COPY … TO` options that stay readable by older DuckDB releases
private let parquetOptions =
    "FORMAT parquet, COMPRESSION snappy, PARQUET_VERSION V1, ROW_GROUP_SIZE 122880, USE_TMP_FILE false"

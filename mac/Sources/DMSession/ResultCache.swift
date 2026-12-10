import DMCompiler
import DMSpec

/// The rows of recent queries, so undo, redo and swapping Rows and Columns (same SQL, another
/// layout) draw again without asking DuckDB (port of the cache in src/ui/canvas/pipeline.ts).
///
/// A key holds the whole data source and the generation of its loaded table: a field edit makes
/// another data source and a reload another generation, so stale rows are never shown for them.
struct ResultCache {
    struct Key: Hashable {
        var dataSource: DataSource
        var generation: Int
        var sql: String
    }

    let capacity: Int
    /// Least recently used first
    private var keys: [Key] = []
    private var tables: [Key: MarkTable] = [:]

    init(capacity: Int = 32) {
        self.capacity = capacity
    }

    mutating func table(for key: Key) -> MarkTable? {
        guard let table = tables[key] else { return nil }
        if let index = keys.firstIndex(of: key) {
            keys.remove(at: index)
            keys.append(key)
        }
        return table
    }

    mutating func insert(_ table: MarkTable, for key: Key) {
        if tables.updateValue(table, forKey: key) != nil {
            keys.removeAll { $0 == key }
        }
        keys.append(key)
        while keys.count > capacity {
            tables[keys.removeFirst()] = nil
        }
    }

    var count: Int { tables.count }
}

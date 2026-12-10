import DMCompiler
import DMCore
import DMQuery
import DMSpec

// The values a filter control offers, read from DuckDB (port of `useFilterDomain` in
// src/ui/filters/domain.ts, on top of the compiler's `compileDomainQuery`): the members of a
// checkbox list, or the bounds of a slider. Also the colour domain the pipeline hands the
// renderer, so a filter never repaints the members it leaves.

/// What a filter control can offer
public struct FilterDomain: Hashable, Sendable {
    public enum Status: Hashable, Sendable {
        /// This control needs no values, or its field can't be read (a calc that doesn't
        /// compile yet): it shows the condition as text
        case none
        case ready
        case failed(String)
    }

    public var status: Status
    /// The members, sorted like the renderer sorts a discrete domain: numbers by value, text by
    /// code point, null last. At most `maxDomainMembers`.
    public var members: [Scalar]
    /// More members than `maxDomainMembers`: the list shows the first ones
    public var truncated: Bool
    /// A slider's bounds: numbers, or dates as ISO text
    public var min: Scalar?
    public var max: Scalar?

    public init(
        status: Status, members: [Scalar] = [], truncated: Bool = false, min: Scalar? = nil,
        max: Scalar? = nil
    ) {
        self.status = status
        self.members = members
        self.truncated = truncated
        self.min = min
        self.max = max
    }

    public static let none = FilterDomain(status: .none)
}

extension WorkbookSession {
    /// The values for `filter`'s control on a sheet. `filter` may be a draft that isn't on the
    /// sheet yet (the dialog's), and is never filtered by itself. Answers are cached per data
    /// source, load and SQL, and the same query asked twice at once runs once.
    public func filterDomain(
        for filter: Filter, sheetId: Id, need: DomainNeed, relevance: DomainRelevance = .all
    ) async -> FilterDomain {
        let key: ResultCache.Key
        let query: DomainQuery
        switch domainKey(filter, sheetId, need, relevance) {
        case .answer(let domain): return domain
        case .query(let found, let compiled): (key, query) = (found, compiled)
        }
        do {
            let table = try await domainTable(key, tag: "\(sheetId.string):filter-domain")
            return Self.domain(query.need, table)
        } catch {
            return FilterDomain(status: .failed(Self.message(error)))
        }
    }

    /// The answer when it is already known (cached, or there is nothing to ask), with no
    /// suspension: a card that comes back on screen draws its members in the same frame
    public func cachedFilterDomain(
        for filter: Filter, sheetId: Id, need: DomainNeed, relevance: DomainRelevance = .all
    ) -> FilterDomain? {
        switch domainKey(filter, sheetId, need, relevance) {
        case .answer(let domain): return domain
        case .query(let key, let query):
            return domainCache.table(for: key).map { Self.domain(query.need, $0) }
        }
    }

    private enum DomainLookup {
        case answer(FilterDomain)
        case query(ResultCache.Key, DomainQuery)
    }

    private func domainKey(
        _ filter: Filter, _ sheetId: Id, _ need: DomainNeed, _ relevance: DomainRelevance
    ) -> DomainLookup {
        guard let sheet = findSheet(workbook, sheetId),
            let dataSource = findDataSource(workbook, sheet.dataSourceId)
        else { return .answer(.none) }
        guard
            let query = compileDomainQuery(
                sheet, dataSource, filter: filter, need: need, relevance: relevance,
                options: CompileOptions(now: today(), parameters: workbook.parameters))
        else { return .answer(.none) }
        guard let generation = loaded[dataSource.id] else {
            return .answer(FilterDomain(status: .failed("The data isn't loaded")))
        }
        return .query(
            ResultCache.Key(dataSource: dataSource, generation: generation, sql: query.sql), query)
    }

    /// The rows of a domain query: from the cache, from a query already on its way, or a new one
    func domainTable(_ key: ResultCache.Key, tag: String) async throws -> MarkTable {
        if let table = domainCache.table(for: key) { return table }
        let task: Task<MarkTable, any Error>
        if let running = domainQueries[key] {
            task = running
        } else {
            let engine = try engine()
            let sql = key.sql
            task = Task { markTable(try await engine.run(sql, tag: tag)) }
            domainQueries[key] = task
        }
        do {
            let table = try await task.value
            domainQueries[key] = nil
            domainCache.insert(table, for: key)
            return table
        } catch {
            // A failed query may work next time (the file was still being read)
            domainQueries[key] = nil
            throw error
        }
    }

    static func domain(_ need: DomainNeed, _ table: MarkTable) -> FilterDomain {
        switch need {
        case .members:
            let count = table.rowCount
            let shown = Swift.min(count, maxDomainMembers)
            return FilterDomain(
                status: .ready, members: (0..<shown).map { table.scalar("value", at: $0) },
                truncated: count > maxDomainMembers)
        case .range:
            guard table.rowCount > 0 else { return FilterDomain(status: .ready) }
            func bound(_ name: String) -> Scalar? {
                let value = table.scalar(name, at: 0)
                return value == .null ? nil : value
            }
            return FilterDomain(status: .ready, min: bound("min"), max: bound("max"))
        }
    }
}

// MARK: The colour domain

/// The query for every member of the discrete dimension on Color, ignoring the sheet's filters
/// (Tableau's colours belong to the member, not to the marks that happen to be left). `nil` when
/// Color holds no plain dimension: a measure, Measure Names, nothing.
func colorDomainQuery(
    _ sheet: Sheet, _ dataSource: DataSource, _ compiled: CompiledView, options: CompileOptions
) -> DomainQuery? {
    guard let color = compiled.paneLayout.layers.first?.encodings.color, color.kind == .discrete,
        let column = compiled.plan.columns.first(where: { $0.name == color.column }),
        column.role == .dimension, column.aggregation == nil
    else { return nil }
    let probe = Filter(
        id: "color-domain", field: column.field, date: column.date, stage: .dimension,
        condition: .list(ListCondition(values: [], exclude: true)))
    return compileDomainQuery(
        sheet, dataSource, filter: probe, need: .members, relevance: .all, options: options)
}

/// The members a colour domain query returned, or `nil` past the member cap: the renderer then
/// reads the domain from the marks, as before
func colorDomain(_ table: MarkTable) -> [Scalar]? {
    guard table.rowCount <= maxDomainMembers else { return nil }
    return (0..<table.rowCount).map { table.scalar("value", at: $0) }
}

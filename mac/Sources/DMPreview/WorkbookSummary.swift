import DMCore
import DMSpec

/// What the summary card shows: the sheets, the data sources and their fields. Read from the spec
/// alone, so it never needs the data.
public struct WorkbookSummary: Hashable, Sendable {
    public struct Source: Hashable, Sendable {
        public var name: String
        /// "orders.csv, packaged" or "Postgres: shop.orders"
        public var detail: String
        public var dimensions: [String]
        public var measures: [String]
    }

    /// The file name, without its extension
    public var title: String
    /// Sheets, dashboards and stories in tab order
    public var tabs: [String]
    public var sheetCount: Int
    public var dashboardCount: Int
    public var storyCount: Int
    public var sources: [Source]

    public init(_ workbook: Workbook, title: String) {
        self.title = title
        var names: [Id: String] = [:]
        for sheet in workbook.sheets { names[sheet.id] = sheet.name.string }
        for dashboard in workbook.dashboards { names[dashboard.id] = dashboard.name.string }
        for story in workbook.stories ?? [] { names[story.id] = story.name.string }
        tabs = workbook.order.compactMap { names[$0] }
        sheetCount = workbook.sheets.count
        dashboardCount = workbook.dashboards.count
        storyCount = workbook.stories?.count ?? 0
        sources = workbook.dataSources.map { dataSource in
            let visible = dataSource.fields.filter { $0.base.hidden != true }
            return Source(
                name: dataSource.name.string, detail: Self.detail(dataSource.connection),
                dimensions: visible.filter { $0.role == .dimension }.map(\.name.string),
                measures: visible.filter { $0.role == .measure }.map(\.name.string))
        }
    }

    /// "2 sheets, 1 dashboard"
    public var countsLine: String {
        var parts = [plural(sheetCount, "sheet")]
        if dashboardCount > 0 { parts.append(plural(dashboardCount, "dashboard")) }
        if storyCount > 0 { parts.append(plural(storyCount, "story", "stories")) }
        parts.append(plural(sources.count, "data source"))
        return parts.joined(separator: ", ")
    }

    private static func detail(_ connection: Connection) -> String {
        switch connection {
        case .file(let file):
            file.embedded ? "\(file.fileName.string), packaged" : file.fileName.string
        case .server(let server):
            "Postgres: \(server.database.string).\(server.table.string)"
        }
    }
}

private func plural(_ count: Int, _ one: String, _ many: String? = nil) -> String {
    "\(count) \(count == 1 ? one : (many ?? one + "s"))"
}

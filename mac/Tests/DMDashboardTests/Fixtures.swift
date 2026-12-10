import DMCore
import DMSpec
import Foundation

@testable import DMDashboard

/// Where the shared corpus lives: `fixtures/` at the root of the repository, which the web side
/// writes (`pnpm golden`) and this suite only reads.
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // Fixtures.swift, DMDashboardTests, Tests, mac: then fixtures/ next to mac/
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url.appending(path: "fixtures")
    }()

    static func json(_ path: String) throws -> JSONValue {
        let data = try Data(contentsOf: root.appending(path: path))
        return try JSONParser.parse(String(decoding: data, as: UTF8.self))
    }

    static func workbooks() -> [String] {
        let names =
            (try? FileManager.default.contentsOfDirectory(
                atPath: root.appending(path: "spec/valid").path)) ?? []
        return names.filter { $0.hasSuffix(".dmw") }.sorted()
    }

    static func workbook(_ name: String) throws -> Workbook {
        try Workbook(json: json("spec/valid/\(name)"))
    }
}

extension JSONValue {
    subscript(key: String) -> JSONValue? {
        guard case .object(let record) = self else { return nil }
        return record[key]
    }

    var array: [JSONValue]? {
        guard case .array(let items) = self else { return nil }
        return items
    }

    var text: String? {
        guard case .string(let value) = self else { return nil }
        return value.string
    }
}

// MARK: small builders, the Swift side of src/dashboard/layout/testing.ts

func sheetItem(_ sheetId: String) -> DashboardItem {
    .sheet(SheetItem(sheetId: JSString(sheetId), fit: .entire, showTitle: true))
}

func tile(_ id: String, _ size: TileSize? = nil, item: DashboardItem? = nil) -> LayoutNode {
    .item(LayoutItem(id: JSString(id), item: item ?? sheetItem(id), size: size))
}

func box(
    _ id: String, _ direction: LayoutDirection, _ children: [LayoutNode],
    evenly: Bool = false, size: TileSize? = nil
) -> LayoutNode {
    .container(
        LayoutContainer(
            id: JSString(id), direction: direction, distributeEvenly: evenly, children: children,
            size: size))
}

func dashboard(_ root: LayoutNode, floating: [Floating] = []) -> Dashboard {
    Dashboard(
        id: "dashboard1", name: "Dashboard 1", size: .automatic, root: root, floating: floating)
}

func id(_ text: String) -> Id { JSString(text) }

/// The tree as nested ids: `["n1:h", "a", ["n2:v", "b", "c"]]` written as a string
func shape(_ node: LayoutNode) -> String {
    switch node {
    case .item(let item): item.id.string
    case .container(let container):
        "[\(container.id.string):\(container.direction.rawValue.prefix(1))"
            + container.children.map { " " + shape($0) }.joined() + "]"
    }
}

let viewport = Size(width: 1000, height: 600)

import DMCore
import DMSpec
import Testing

@testable import DMDashboard

// The layout and edit goldens the web writes (`pnpm golden`): this suite only reads them.

private func number(_ value: Double) -> JSONValue { .number(value) }

private func rectJSON(_ rect: Rect) -> JSONValue {
    object([
        "x": number(rect.x), "y": number(rect.y), "width": number(rect.width),
        "height": number(rect.height),
    ])
}

private func object(_ pairs: KeyValuePairs<String, JSONValue?>) -> JSONValue {
    var record = OrderedRecord<JSONValue>()
    for (key, value) in pairs { if let value { record[key] = value } }
    return .object(record)
}

private func layoutJSON(_ layout: SolvedLayout) -> JSONValue {
    object([
        "canvas": object([
            "width": number(layout.canvas.width), "height": number(layout.canvas.height),
        ]),
        "zones": .array(
            layout.zones.map { zone in
                object([
                    "nodeId": .string(zone.nodeId), "item": zone.item.json,
                    "rect": rectJSON(zone.rect),
                    "z": number(Double(zone.z)), "floating": .bool(zone.floating),
                    "depth": number(Double(zone.depth)),
                    "parentId": zone.parentId.map { .string($0) },
                ])
            }),
        "containers": .array(
            layout.containers.map { container in
                object([
                    "nodeId": .string(container.nodeId), "direction": container.direction.json,
                    "rect": rectJSON(container.rect), "z": number(Double(container.z)),
                    "floating": .bool(container.floating), "depth": number(Double(container.depth)),
                    "parentId": container.parentId.map { .string($0) },
                    "children": .array(
                        container.children.map {
                            object(["nodeId": .string($0.nodeId), "length": number($0.length)])
                        }),
                ])
            }),
    ])
}

private struct LayoutCase: CustomTestStringConvertible {
    var name: String
    var testDescription: String { name }
}

private let layoutGolden = (try? Fixtures.json("golden/model/dashboard-layouts.json")) ?? .null
private let layoutCases = (layoutGolden["cases"]?.array ?? []).map {
    LayoutCase(name: $0["name"]?.text ?? "?")
}

@Suite struct GoldenTests {
    @Test func `the layout golden is there`() {
        #expect(layoutCases.count >= 2)
    }

    @Test(arguments: layoutCases)
    fileprivate func `solveLayout matches the web layout to the pixel`(testCase: LayoutCase) throws
    {
        let golden = try #require(
            layoutGolden["cases"]?.array?.first { $0["name"]?.text == testCase.name })
        let dashboard = try Dashboard(json: #require(golden["dashboard"]))
        let solved = try #require(golden["solved"]?.array)
        #expect(solved.count == 4)
        for entry in solved {
            let viewportJSON = try #require(entry["viewport"])
            guard case .number(let width) = viewportJSON["width"],
                case .number(let height) = viewportJSON["height"]
            else {
                Issue.record("viewport expected")
                continue
            }
            let actual = layoutJSON(
                solveLayout(dashboard, viewport: Size(width: width, height: height)))
            #expect(actual == entry["layout"], "\(testCase.name) at \(width) × \(height)")
        }
    }

    @Test func `the edit script gives the web dashboards step by step`() throws {
        let golden = try Fixtures.json("golden/model/dashboard-edits.json")
        let steps = try #require(golden["steps"]?.array)
        #expect(steps.count == 10)

        // The script starts from the dashboard the first step recorded, before its own edit
        var current = Dashboard(
            id: "d", name: "D",
            size: .range(minWidth: 400, minHeight: 300, maxWidth: 1200, maxHeight: 900),
            root: box("n1", .vertical, []))

        for (index, step) in steps.enumerated() {
            let call = try #require(step["call"]?.text)
            let args = try #require(step["args"]?.array)
            current = try apply(call, args, to: current)
            #expect(step["error"] == nil)
            #expect(current.json == step["dashboard"], "step \(index + 1): \(call)")
        }
    }

    private func rect(_ json: JSONValue) throws -> Rect {
        func value(_ key: String) throws -> Double {
            guard case .number(let number) = try #require(json[key]) else {
                throw SpecError("number expected")
            }
            return number
        }
        return Rect(
            x: try value("x"), y: try value("y"), width: try value("width"),
            height: try value("height"))
    }

    private func apply(_ call: String, _ args: [JSONValue], to dashboard: Dashboard) throws
        -> Dashboard
    {
        switch call {
        case "addTiled":
            let edgeName = try #require(args[1]["edge"]?.text)
            let target = TiledDropTarget(
                nodeId: try Id(json: #require(args[1]["nodeId"])),
                edge: try #require(DropEdge(rawValue: edgeName)))
            return try addTiled(dashboard, DashboardItem(json: args[0]), target)
        case "addFloating":
            return addFloating(dashboard, try DashboardItem(json: args[0]), try rect(args[1]))
        case "setDistributeEvenly":
            guard case .bool(let evenly) = args[1] else { throw SpecError("bool expected") }
            return setDistributeEvenly(dashboard, try Id(json: args[0]), evenly)
        case "setTileSize":
            return setTileSize(dashboard, try Id(json: args[0]), try TileSize(json: args[1]))
        case "setDashboardSize":
            return setDashboardSize(dashboard, try DashboardSize(json: args[0]))
        case "removeNode":
            return removeNode(dashboard, try Id(json: args[0]))
        default:
            throw SpecError("The golden script has a call this suite does not know: \(call)")
        }
    }
}

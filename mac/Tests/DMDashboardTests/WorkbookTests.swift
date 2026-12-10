import DMCore
import DMSpec
import Testing

@testable import DMDashboard

@Suite struct WorkbookTests {
    private func workbook() throws -> Workbook {
        try Fixtures.workbook("example-dashboard.dmw")
    }

    @Test func `updating a dashboard changes only that dashboard`() throws {
        let wb = try workbook()
        let target = wb.dashboards[0].id
        let next = try updateDashboardIn(wb, target) { setDashboardSize($0, .automatic) }
        #expect(next.dashboards[0].size == .automatic)
        #expect(next.sheets == wb.sheets)
    }

    @Test func `an update that changes nothing gives an equal workbook`() throws {
        let wb = try workbook()
        #expect(try updateDashboardIn(wb, wb.dashboards[0].id) { $0 } == wb)
    }

    @Test func `an unknown dashboard throws`() throws {
        let wb = try workbook()
        #expect(throws: SpecError.self) { try updateDashboardIn(wb, id("nope")) { $0 } }
        #expect(throws: SpecError.self) { try removeDashboard(wb, id("nope")) }
    }

    @Test func `renaming checks the name`() throws {
        let wb = try workbook()
        let target = wb.dashboards[0].id
        #expect(try renameDashboard(wb, target, wb.dashboards[0].name) == wb)
        #expect(
            try renameDashboard(wb, target, JSString("Overview")).dashboards[0].name
                == JSString("Overview"))
        #expect(throws: SpecError.self) { try renameDashboard(wb, target, JSString("   ")) }
    }

    @Test func `removing a dashboard takes its tab and the filters its actions wrote`() throws {
        var wb = try workbook()
        let dashboard = wb.dashboards[0]
        let action = try #require(dashboard.actions.first)
        wb.sheets[0].filters.append(
            try Filter(
                json: JSONParser.parse(
                    """
                    {"id":"fx","field":"region","stage":"context","condition":{"kind":"list","exclude":false,"values":["East"]},"origin":{"actionId":"\(action.id.string)"}}
                    """)))
        let kept = wb.sheets[0].filters.count - 1
        let next = try removeDashboard(wb, dashboard.id)
        #expect(next.dashboards.isEmpty)
        #expect(!next.order.contains(dashboard.id))
        #expect(next.sheets[0].filters.count == kept)
    }
}

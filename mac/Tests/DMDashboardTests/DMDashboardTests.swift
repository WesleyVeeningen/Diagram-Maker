import Testing

@testable import DMDashboard

@Suite struct DMDashboardTests {
    @Test func `module is wired up`() {
        #expect(DMDashboardModule.name == "DMDashboard")
    }
}

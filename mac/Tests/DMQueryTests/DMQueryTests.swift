import Testing

@testable import DMQuery

@Suite struct DMQueryTests {
    @Test func `module is wired up`() {
        #expect(DMQueryModule.name == "DMQuery")
    }
}

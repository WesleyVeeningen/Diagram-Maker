import Testing

@testable import DMShowMe

@Suite struct DMShowMeTests {
    @Test func `module is wired up`() {
        #expect(DMShowMeModule.name == "DMShowMe")
    }
}

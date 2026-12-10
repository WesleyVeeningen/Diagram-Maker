import Testing

@testable import DMSpec

@Suite struct DMSpecTests {
    @Test func `module is wired up`() {
        #expect(DMSpecModule.name == "DMSpec")
    }
}

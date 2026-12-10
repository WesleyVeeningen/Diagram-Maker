import Testing

@testable import DMCore

@Suite struct DMCoreTests {
    @Test func `module is wired up`() {
        #expect(DMCoreModule.name == "DMCore")
    }
}

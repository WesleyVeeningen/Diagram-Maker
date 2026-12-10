import Testing

@testable import DMSession

@Suite struct DMSessionTests {
    @Test func `module is wired up`() {
        #expect(DMSessionModule.name == "DMSession")
    }
}

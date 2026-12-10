import Testing

@testable import dmtool

@Suite struct DMToolTests {
    @Test func `tool is wired up`() {
        #expect(DMTool.name == "dmtool")
    }
}

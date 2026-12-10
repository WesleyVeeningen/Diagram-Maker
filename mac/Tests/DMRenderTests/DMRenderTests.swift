import Testing

@testable import DMRender

@Suite struct DMRenderTests {
    @Test func `module is wired up`() {
        #expect(DMRenderModule.name == "DMRender")
    }
}

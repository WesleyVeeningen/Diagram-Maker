import Testing

@testable import DMPreview

@Suite struct DMPreviewTests {
    @Test func `module is wired up`() {
        #expect(DMPreviewModule.name == "DMPreview")
    }
}

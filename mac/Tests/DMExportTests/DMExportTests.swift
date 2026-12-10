import Testing

@testable import DMExport

@Suite struct DMExportTests {
    @Test func `module is wired up`() {
        #expect(DMExportModule.name == "DMExport")
    }
}

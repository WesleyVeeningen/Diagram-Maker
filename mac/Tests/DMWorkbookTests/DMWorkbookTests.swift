import Testing

@testable import DMWorkbook

@Suite struct DMWorkbookTests {
    @Test func `module is wired up`() {
        #expect(DMWorkbookModule.name == "DMWorkbook")
    }
}

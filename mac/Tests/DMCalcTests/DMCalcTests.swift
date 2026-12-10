import Testing

@testable import DMCalc

@Suite struct DMCalcTests {
    @Test func `module is wired up`() {
        #expect(DMCalcModule.name == "DMCalc")
    }
}

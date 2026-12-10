import Testing

@testable import DMCompiler

@Suite struct DMCompilerTests {
    @Test func `module is wired up`() {
        #expect(DMCompilerModule.name == "DMCompiler")
    }
}

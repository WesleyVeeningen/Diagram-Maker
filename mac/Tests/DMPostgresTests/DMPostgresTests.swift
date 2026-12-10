import Testing

@testable import DMPostgres

@Suite struct DMPostgresTests {
    @Test func `module is wired up`() {
        #expect(DMPostgresModule.name == "DMPostgres")
    }
}

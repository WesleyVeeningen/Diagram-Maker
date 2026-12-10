import Testing

@testable import DMStories

@Suite struct DMStoriesTests {
    @Test func `module is wired up`() {
        #expect(DMStoriesModule.name == "DMStories")
    }
}

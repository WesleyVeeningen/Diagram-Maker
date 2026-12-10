import Testing

@testable import DMCore

@Suite struct JSStringTests {
    private let composed = "caf\u{E9}"
    private let decomposed = "cafe\u{301}"

    @Test func `Swift treats the two spellings of é as equal, JSString does not`() {
        // The reason the type exists
        #expect(composed == decomposed)
        #expect(JSString(composed) != JSString(decomposed))
        #expect(!exactlyEqual(composed, decomposed))
        #expect(exactlyEqual(composed, "caf\u{E9}"))
    }

    @Test func `hashing does not normalise either`() {
        let set: Set<JSString> = [JSString(composed), JSString(decomposed)]
        #expect(set.count == 2)
        var dictionary: [JSString: Int] = [:]
        dictionary[JSString(composed)] = 1
        dictionary[JSString(decomposed)] = 2
        #expect(dictionary.count == 2)
        #expect(dictionary[JSString(composed)] == 1)
    }

    @Test func `a lone surrogate is kept`() {
        let lone = JSString(units: [0x61, 0xD800, 0x62])
        #expect(lone.hasLoneSurrogate)
        #expect(lone.units == [0x61, 0xD800, 0x62])
        #expect(lone != JSString("a\u{FFFD}b"))
        #expect(!JSString("😀").hasLoneSurrogate)
        #expect(JSString(units: [0xDC00, 0xD800]).hasLoneSurrogate)
    }

    @Test func `UTF-16 order puts an emoji before a high BMP character`() {
        // 😀 is D83D DE00 in UTF-16, ｡ is FF61, but as scalars 😀 is the larger one
        #expect(utf16Less("😀", "\u{FF61}"))
        #expect("😀" > "\u{FF61}")  // Swift's order disagrees
        #expect(utf16Less(JSString("😀"), JSString("\u{FF61}")))
    }

    @Test func `UTF-16 order is code unit order`() {
        #expect(utf16Less("a", "b"))
        #expect(utf16Less("B", "a"))
        #expect(utf16Less("10", "2"))
        #expect(utf16Less("a", "ab"))
        #expect(!utf16Less("ab", "ab"))
        #expect(utf16Less("", "a"))
        // Not by locale and not by case
        #expect(utf16Less("Z", "a"))
        #expect(utf16Less("Zürich", "東京"))
        #expect(utf16Less(JSString(units: [0xD800]), JSString(units: [0xDC00])))
    }

    @Test func `sorting with utf16Less matches JavaScript's default sort`() {
        let words = ["b", "a", "é", "Z", "😀", "\u{FF61}", "10", "2", ""]
        #expect(
            words.sorted(by: utf16Less) == ["", "10", "2", "Z", "a", "b", "é", "😀", "\u{FF61}"])
    }

    @Test func `string conversion replaces a lone surrogate for display`() {
        #expect(JSString(units: [0x61, 0xD800]).string == "a\u{FFFD}")
        #expect(JSString("héllo").string == "héllo")
    }

    @Test func `prefix and concatenation work on code units`() {
        #expect(JSString("sheet12").hasPrefix("sheet"))
        #expect(!JSString("shee").hasPrefix("sheet"))
        #expect(JSString("sheet12").dropFirst(5) == "12")
        #expect(JSString("a") + JSString("b") == "ab")
    }
}

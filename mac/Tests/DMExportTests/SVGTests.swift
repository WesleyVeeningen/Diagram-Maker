import DMRender
import Foundation
import Testing

@testable import DMExport

@Suite struct SVGTests {
    static func text(_ id: String, _ options: SVGOptions = .init()) throws -> String {
        try svgFileText(try fixtureScene(id), options: options)
    }

    @Test(arguments: fixtureIDs)
    func `a fixture scene is a standalone SVG document`(id: String) throws {
        let scene = try fixtureScene(id)
        let text = try svgFileText(scene)
        #expect(text.hasPrefix("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg "))
        let nodes = try parseXML(text)
        let root = try #require(nodes.first)
        #expect(root.name == "svg")
        #expect(root.attributes["xmlns"] == "http://www.w3.org/2000/svg")
        #expect(root.attributes["version"] == "1.1")
        #expect(root.attributes["width"] == jsNumber(scene.width))
        #expect(
            root.attributes["viewBox"] == "0 0 \(jsNumber(scene.width)) \(jsNumber(scene.height))")

        // Nothing points outside the file: no stylesheets, variables or links
        for banned in ["var(", "currentColor", "@import", "<style"] {
            #expect(!text.contains(banned))
        }
        // Every clip it uses is defined in it
        let defined = Set(nodes.filter { $0.name == "clipPath" }.compactMap { $0.attributes["id"] })
        for node in nodes {
            if let clip = node.attributes["clip-path"] {
                let id = clip.dropFirst(5).dropLast()  // url(#c0)
                #expect(defined.contains(String(id)), "\(clip) is not defined")
            }
        }
        // Every painted element has a literal colour
        for node in nodes {
            for key in ["fill", "stroke"] {
                guard let value = node.attributes[key] else { continue }
                #expect(
                    value == "none" || value.hasPrefix("#") || value.hasPrefix("rgba("),
                    "\(node.name) \(key)=\(value)")
            }
        }
    }

    @Test func `text is text, with the font stack and size on every element`() throws {
        let scene = try fixtureScene("bar")
        let nodes = try parseXML(try svgFileText(scene))
        let texts = nodes.filter { $0.name == "text" }
        #expect(!texts.isEmpty)
        for node in texts {
            #expect(node.attributes["font-family"] == scene.style.sansFont)
            #expect((Double(node.attributes["font-size"] ?? "") ?? 0) > 0)
            #expect(!node.text.isEmpty)
        }
        #expect(texts.contains { $0.text == "$0" })
        // One element per text shape of the scene
        let shapes = (scene.under + scene.over).filter {
            if case .text = $0 { true } else { false }
        }
        #expect(texts.count == shapes.count)
    }

    @Test func `every mark that has a shape is drawn`() throws {
        let scene = try fixtureScene("bar")
        let nodes = try parseXML(try svgFileText(scene))
        let bars = scene.marks.filter { $0.kind == .rect }.reduce(0) { $0 + $1.count }
        #expect(bars > 0)
        #expect(nodes.filter { $0.name == "rect" || $0.name == "path" }.count >= bars + 1)
    }

    @Test func `writes a title, escaped`() throws {
        let text = try Self.text("bar", SVGOptions(title: "Sales <by> \"Category\" & co"))
        let nodes = try parseXML(text)
        #expect(nodes.first { $0.name == "title" }?.text == "Sales <by> \"Category\" & co")
    }

    @Test func `escapes text, and drops what XML can't hold`() {
        #expect(
            escapeXML("a & b < c > \"d\" 'e'")
                == "a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;")
        #expect(escapeXML("a\u{1}b\u{B}c\td\n") == "abc\td\n")
    }

    @Test func `keeps a selection dimmed and drops hover`() throws {
        let scene = try fixtureScene("bar")
        let key = scene.key(of: scene.markRefs[0])
        let dimmed = try svgFileText(
            scene, options: SVGOptions(interaction: InteractionState(hover: key, selection: [key])))
        #expect(dimmed.contains("opacity=\"\(jsNumber(scene.style.dimOpacity))\""))
        let plain = try svgFileText(scene)
        let hovered = try svgFileText(
            scene, options: SVGOptions(interaction: InteractionState(hover: key)))
        #expect(hovered == plain)
    }

    @Test func `a hidden mark is left out`() throws {
        let scene = try fixtureScene("bar")
        let key = scene.key(of: scene.markRefs[0])
        let all = try parseXML(try svgFileText(scene))
        let hidden = try parseXML(
            try svgFileText(
                scene, options: SVGOptions(interaction: InteractionState(hidden: [key]))))
        #expect(hidden.count == all.count - 1)
    }

    @Test func `colours are literal: opaque ones in hex, translucent ones as rgba`() throws {
        let scene = try lightScene("bar")
        let text = try svgFileText(scene)
        // The light theme's rule colour is written `rgb(0 0 0 / 0.09)` in CSS
        #expect(text.contains("rgba(0,0,0,0.09)") || !text.contains("rgb("))
        #expect(!text.contains("rgb(0 0 0"))
        #expect(text.contains("fill=\"#ffffff\""))
    }

    // MARK: The web's SVG

    /// `Golden/svg/<id>.svg`: what the web's `svgFileText` writes for the same fixture scene
    /// (written by running src/export/svg.ts on src/render/fixtures.ts)
    @Test(arguments: fixtureIDs)
    func `matches the web's SVG in structure`(id: String) throws {
        let web = try parseXML(try goldenText("svg/\(id).svg"))
        let mine = try parseXML(try Self.text(id))
        #expect(mine.map(\.name) == web.map(\.name), "element sequence")
        for (index, (a, b)) in zip(mine, web).enumerated() where a.name == b.name {
            #expect(
                Set(a.attributes.keys) == Set(b.attributes.keys),
                "#\(index) <\(a.name)> attributes \(a.attributes.keys.sorted()) vs \(b.attributes.keys.sorted())"
            )
            #expect(a.text == b.text, "#\(index) text")
            for (key, value) in a.attributes {
                guard let other = b.attributes[key] else { continue }
                // A glyph's outline: d3 writes relative commands (h8v8) where we write absolute
                // ones, and the same shape comes out. Its place (transform) is compared.
                if key == "d", a.attributes["transform"] != nil { continue }
                #expect(
                    attributeMatches(key, value, other),
                    "#\(index) <\(a.name)> \(key): \(value) vs the web's \(other)")
            }
        }
    }

    // MARK: Dense layers

    @Test func `a dense mark layer is one image, with chrome and text still vectors`() throws {
        let scene = try fixtureScene("circle")
        #expect(scene.markCount > 5)
        let vector = try parseXML(try svgFileText(scene))
        let dense = try parseXML(try svgFileText(scene, options: SVGOptions(denseThreshold: 5)))
        let images = dense.filter { $0.name == "image" }
        #expect(images.count == 1)
        #expect(images[0].attributes["href"]?.hasPrefix("data:image/png;base64,") == true)
        #expect(vector.filter { $0.name == "image" }.isEmpty)
        // The marks are in the image, not the file
        #expect(
            dense.filter { $0.name == "circle" }.count < vector.filter { $0.name == "circle" }.count
        )
        // Axis labels and legend text are the same text elements
        #expect(dense.filter { $0.name == "text" } == vector.filter { $0.name == "text" })
    }
}

/// Numbers within a hundredth (the batches hold single-precision floats), colours by value,
/// paths by their commands and numbers, the rest as text
func attributeMatches(_ key: String, _ a: String, _ b: String) -> Bool {
    if a == b { return true }
    if key == "fill" || key == "stroke", let x = CSSColor(a), let y = CSSColor(b) {
        let (p, q) = (x.components, y.components)
        return abs(p.r - q.r) < 0.01 && abs(p.g - q.g) < 0.01 && abs(p.b - q.b) < 0.01
            && abs(p.a - q.a) < 0.01
    }
    if let x = Double(a), let y = Double(b) { return abs(x - y) <= 0.02 }
    let (xs, ys) = (tokens(a), tokens(b))
    guard xs.count == ys.count else { return false }
    return zip(xs, ys).allSatisfy { x, y in
        if let p = Double(x), let q = Double(y) { return abs(p - q) <= 0.02 }
        return x == y
    }
}

/// Numbers and command letters of path data, a transform or a viewBox
private func tokens(_ text: String) -> [String] {
    var out: [String] = []
    var number = ""
    func flush() {
        if !number.isEmpty { out.append(number) }
        number = ""
    }
    for c in text {
        if c.isNumber || c == "." || (c == "-" && number.isEmpty) {
            number.append(c)
        } else if c == "-" {
            flush()
            number = "-"
        } else {
            flush()
            if !c.isWhitespace && c != "," { out.append(String(c)) }
        }
    }
    flush()
    return out
}

func jsNumber(_ value: Double) -> String {
    value == value.rounded() ? String(Int(value)) : "\(value)"
}

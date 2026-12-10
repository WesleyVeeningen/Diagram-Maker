import CoreGraphics
import DMRender
import Foundation
import Testing

/// The renderer's own view fixtures (the web's ten cases), built the way the goldens are: the
/// fixed test theme and the deterministic text measure, 640 × 400
func fixtureScene(_ id: String, size: Size = Size(width: 640, height: 400)) throws -> Scene {
    let item = try #require(renderCases().first { $0.id == id })
    return buildScene(
        layout: item.layout, rows: item.rows, encoding: item.encoding,
        options: BuildOptions(theme: .testing, size: size, measureText: approxMeasure))
}

let fixtureIDs = renderCases().map(\.id)

/// A scene with real fonts and the app's light theme, for the files a person looks at
func lightScene(_ id: String, size: Size = Size(width: 640, height: 400)) throws -> Scene {
    let item = try #require(renderCases().first { $0.id == id })
    return buildScene(
        layout: item.layout, rows: item.rows, encoding: item.encoding,
        options: BuildOptions(theme: .light, size: size, measureText: coreTextMeasure))
}

/// A folder of its own under the temp directory, for the files a test writes
func scratchFolder() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "dmexport-\(UUID())")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

func goldenText(_ path: String) throws -> String {
    var url = URL(fileURLWithPath: #filePath)
    url.deleteLastPathComponent()
    return String(
        decoding: try Data(contentsOf: url.appending(path: "Golden/\(path)")), as: UTF8.self)
}

/// One element of an XML document: its name, attributes and text, flattened in document order
struct XMLNode: Equatable {
    var name: String
    var attributes: [String: String]
    var text = ""
}

final class XMLFlattener: NSObject, XMLParserDelegate {
    var nodes: [XMLNode] = []
    private var stack: [Int] = []

    func parser(
        _ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?,
        qualifiedName qName: String?, attributes: [String: String]
    ) {
        nodes.append(XMLNode(name: elementName, attributes: attributes))
        stack.append(nodes.count - 1)
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        if let last = stack.last { nodes[last].text += string }
    }

    func parser(
        _ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?,
        qualifiedName qName: String?
    ) {
        _ = stack.popLast()
    }
}

/// Parses `text` as XML, or fails the test: well-formedness is the first thing an SVG owes
func parseXML(_ text: String) throws -> [XMLNode] {
    let parser = XMLParser(data: Data(text.utf8))
    let flattener = XMLFlattener()
    parser.delegate = flattener
    let ok = parser.parse()
    #expect(ok, "\(parser.parserError.map(String.init(describing:)) ?? "")")
    return flattener.nodes
}

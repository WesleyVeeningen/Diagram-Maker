import DMCore
import Foundation

/// Where the shared corpus lives: `fixtures/` at the root of the repository, which the web
/// side writes (`pnpm golden`) and this suite only reads.
enum Fixtures {
    static let root: URL = {
        var url = URL(fileURLWithPath: #filePath)
        // Fixtures.swift, DMWorkbookTests, Tests, mac
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url
    }()

    static func url(_ path: String) -> URL {
        root.appending(path: path)
    }

    static func text(_ path: String) throws -> String {
        String(decoding: try Data(contentsOf: url(path)), as: UTF8.self)
    }

    static func bytes(_ path: String) throws -> Data {
        try Data(contentsOf: url(path))
    }

    /// File names in a folder of the corpus, sorted, filtered by a suffix
    static func files(in folder: String, suffix: String = ".dmw", excluding: String? = nil)
        -> [String]
    {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: url(folder).path)) ?? []
        return names.filter {
            $0.hasSuffix(suffix) && (excluding.map { !$0.isEmpty && !$0.contains($0) } ?? true)
        }
        .sorted()
    }

    static func json(_ path: String) throws -> JSONValue {
        try JSONParser.parse(try text(path))
    }
}

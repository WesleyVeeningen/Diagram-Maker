import DMCore

// The web function catalog as JSON (`functionCatalog` from src/calc): name, category, description,
// example and every signature (label, params, returns, level). CatalogTests compares the Swift
// catalog with it. The web side writes it with `pnpm golden`
// (`fixtures/golden/calc/catalog.json`), so a change to src/calc/functions.ts reaches this test
// without anyone pasting it in.
enum WebCatalog {
    static func load() throws -> JSONValue {
        try Fixtures.json("golden/calc/catalog.json")
    }
}

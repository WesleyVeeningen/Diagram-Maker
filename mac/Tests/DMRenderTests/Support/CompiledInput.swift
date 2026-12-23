import DMCompiler
import DMCore
import DMRender
import DMSpec
import Foundation

// The compiler's side of the corpus, for the end-to-end check: a golden sheet is compiled,
// laid out with the rows its SQL returned, and handed to the renderer through the adapter.
// This file imports DMCompiler, whose `Axis`, `Pane` and `PaneLayout` share names with the
// renderer's, so it names only what is unique and passes the rest along.

enum CompiledInput {
    struct Failure: Error, CustomStringConvertible {
        var description: String
        init(_ description: String) { self.description = description }
    }

    /// The renderer input for a golden of `golden/compile`, with the rows of `golden/assemble`.
    /// `nil` when the compiler does not compile the sheet yet (a later stage).
    static func renderInput(named name: String) throws -> RenderInput? {
        try compiled(named: name)?.input
    }

    /// The golden's sheet (changed by `edit` first, which must leave the marks query alone),
    /// its compiled view and the renderer input
    static func compiled(
        named name: String, edit: (inout Sheet) -> Void = { _ in }
    ) throws -> (sheet: Sheet, view: CompiledView, input: RenderInput)? {
        let golden = try Fixtures.json("fixtures/golden/compile/\(name).json")
        let assembled = try Fixtures.json("fixtures/golden/assemble/\(name).json")
        guard let input = golden["input"], let sheetJSON = input["sheet"],
            let sourceJSON = input["dataSource"], let options = golden["options"]
        else { throw Failure("\(name): not a compile golden") }
        var sheet = try Sheet(json: sheetJSON)
        edit(&sheet)
        let source = try DataSource(json: sourceJSON)
        let parameters = try (options["parameters"]?.array ?? []).map { try Parameter(json: $0) }
        let compileOptions = CompileOptions(
            source: options["source"]?.text, now: options["now"]?.text, parameters: parameters)
        guard let view = compile(sheet, source, options: compileOptions).view else { return nil }
        let rows = assembled["rows"]?.array ?? []
        let names: [String]
        if case .object(let first)? = rows.first {
            names = first.keys.map { $0.string }
        } else {
            names = view.plan.columns.map(\.name)
        }
        let grid = assemble(view, try table(rows, names))
        return (sheet, view, DMRender.renderInput(grid: grid, view: view))
    }

    private static func table(_ rows: [JSONValue], _ names: [String]) throws -> MarkTable {
        var columns: [ResultColumn] = []
        for name in names {
            var numbers: [Double] = []
            var texts: [String] = []
            var flags: [Bool] = []
            var text = false
            for row in rows {
                let value = row[name] ?? .null
                flags.append(!value.isNull)
                switch value {
                case .number(let n):
                    numbers.append(n)
                    texts.append("")
                case .string(let s):
                    text = true
                    texts.append(s.string)
                    numbers.append(0)
                default:
                    numbers.append(0)
                    texts.append("")
                }
            }
            columns.append(
                ResultColumn(
                    name: name, data: text ? .text(texts) : .number(numbers),
                    valid: flags.contains(false) ? flags : nil))
        }
        return MarkTable(columns: columns, rowCount: rows.count)
    }
}

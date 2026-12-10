import CoreGraphics
import DMCore
import DMSession
import DMSpec
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// The command-line tool: the session's pipeline with no window (architecture §10.3)
///
/// ```
/// dmtool render book.dmw --sheet sheet1 --out chart.png [--data orders=orders.csv]
///               [--width 800] [--height 500] [--scale 2] [--dark]
/// dmtool render orders.csv --rows region --columns sales --out chart.png
/// ```
enum DMTool {
    static let name = "dmtool"

    static let usage = """
        usage: dmtool render <workbook.dmw | data file> --out <file.png> [options]

          --sheet <id>          the sheet to draw (default: the first)
          --data <id>=<path>    the file behind a data source (default: its file name, next to
                                the workbook)
          --rows <field id>     with a data file: a field for Rows (repeatable)
          --columns <field id>  with a data file: a field for Columns (repeatable)
          --width <points>      default 800
          --height <points>     default 500
          --scale <factor>      pixels per point, default 2
          --dark                the dark chart theme
        """

    struct Failure: Error, CustomStringConvertible {
        var description: String
        init(_ description: String) { self.description = description }
    }

    struct RenderOptions: Equatable {
        var input = ""
        var output = ""
        var sheet: String?
        var data: [String: String] = [:]
        var rows: [String] = []
        var columns: [String] = []
        var width = 800.0
        var height = 500.0
        var scale = 2.0
        var dark = false
    }

    /// Runs one command and returns the exit status. Messages go to `log`.
    static func run(_ arguments: [String], log: (String) -> Void = printError) async -> Int32 {
        guard let command = arguments.first else {
            log(usage)
            return 64
        }
        do {
            switch command {
            case "render":
                let options = try parseRender(Array(arguments.dropFirst()))
                let report = try await render(options)
                log(report)
                return 0
            case "help", "--help", "-h":
                log(usage)
                return 0
            default:
                throw Failure("unknown command \"\(command)\"\n\n\(usage)")
            }
        } catch {
            log("dmtool: \(error)")
            return 1
        }
    }

    static func parseRender(_ arguments: [String]) throws -> RenderOptions {
        var options = RenderOptions()
        var rest = arguments[...]
        func value(_ flag: String) throws -> String {
            guard let next = rest.popFirst() else { throw Failure("\(flag) needs a value") }
            return next
        }
        func number(_ flag: String) throws -> Double {
            let text = try value(flag)
            guard let number = Double(text), number > 0 else {
                throw Failure("\(flag) needs a positive number, not \"\(text)\"")
            }
            return number
        }
        while let argument = rest.popFirst() {
            switch argument {
            case "--out", "-o": options.output = try value(argument)
            case "--sheet": options.sheet = try value(argument)
            case "--data":
                let pair = try value(argument)
                guard let equals = pair.firstIndex(of: "=") else {
                    throw Failure("--data takes <id>=<path>, not \"\(pair)\"")
                }
                options.data[String(pair[..<equals])] = String(pair[pair.index(after: equals)...])
            case "--rows": options.rows.append(try value(argument))
            case "--columns": options.columns.append(try value(argument))
            case "--width": options.width = try number(argument)
            case "--height": options.height = try number(argument)
            case "--scale": options.scale = try number(argument)
            case "--dark": options.dark = true
            default:
                if argument.hasPrefix("-") { throw Failure("unknown option \(argument)") }
                guard options.input.isEmpty else { throw Failure("one input file, please") }
                options.input = argument
            }
        }
        if options.input.isEmpty { throw Failure("no input file\n\n\(usage)") }
        if options.output.isEmpty { throw Failure("--out is required") }
        return options
    }

    /// Opens the input, draws one sheet and writes the PNG. Returns a line for the log.
    static func render(_ options: RenderOptions) async throws -> String {
        let input = URL(fileURLWithPath: options.input)
        let isWorkbook = input.pathExtension.lowercased() == "dmw"
        let session = isWorkbook ? try WorkbookSession(contentsOf: input) : WorkbookSession()
        do {
            let report = try await render(session, input, options)
            await session.close()
            return report
        } catch {
            // DuckDB's working folder goes either way
            await session.close()
            throw error
        }
    }

    private static func render(
        _ session: WorkbookSession, _ input: URL, _ options: RenderOptions
    ) async throws -> String {
        if input.pathExtension.lowercased() == "dmw" {
            for (id, fileName) in session.dataFileNames {
                let path =
                    options.data[id.string]
                    ?? input.deletingLastPathComponent().appending(path: fileName).path
                guard FileManager.default.fileExists(atPath: path) else {
                    throw Failure(
                        "data source \"\(id.string)\" reads \(fileName), which isn't at \(path). Pass --data \(id.string)=<path>."
                    )
                }
                try await session.attachData(URL(fileURLWithPath: path), to: id)
            }
        } else {
            try await session.openDataFile(input)
            for field in options.rows {
                guard session.addField(Id(field), to: .rows) else {
                    throw Failure("no field \"\(field)\" for Rows")
                }
            }
            for field in options.columns {
                guard session.addField(Id(field), to: .columns) else {
                    throw Failure("no field \"\(field)\" for Columns")
                }
            }
        }
        let sheetId =
            options.sheet.map { Id($0) } ?? session.activeSheetId
        guard let sheetId, findSheet(session.workbook, sheetId) != nil else {
            throw Failure("no sheet \"\(options.sheet ?? "")\"")
        }
        session.debounce = .zero
        session.defaultViewport = Viewport(
            width: options.width, height: options.height, dark: options.dark)
        let view = session.view(for: sheetId)
        let phase = await view.settled()
        if case .failed(let message) = phase { throw Failure(message) }
        guard let image = view.image(scale: options.scale) else {
            throw Failure("sheet \"\(sheetId.string)\" has nothing to draw")
        }
        try writePNG(image, to: URL(fileURLWithPath: options.output))
        let timings = view.timings.map { " (\($0.summary))" } ?? ""
        return "wrote \(options.output), \(image.width)×\(image.height) px\(timings)"
    }

    static func writePNG(_ image: CGImage, to url: URL) throws {
        guard
            let destination = CGImageDestinationCreateWithURL(
                url as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { throw Failure("can't write \(url.path)") }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw Failure("can't write \(url.path)")
        }
    }

    nonisolated static func printError(_ text: String) {
        FileHandle.standardError.write(Data((text + "\n").utf8))
    }
}

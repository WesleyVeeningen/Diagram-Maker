import CoreGraphics
import DMCore
import DMExport
import DMRender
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
/// dmtool export book.dmw --sheet sheet1 --out chart.pdf [--format png|svg|pdf|csv]
/// ```
enum DMTool {
    static let name = "dmtool"

    static let usage = """
        usage: dmtool render <workbook.dmw | data file> --out <file.png> [options]
               dmtool export <workbook.dmw | data file> --out <file> [--format <format>] [options]

        export writes png, svg, pdf or csv (default: by the file's extension) with no window.

          --sheet <id>          the sheet to draw (default: the first)
          --data <id>=<path>    the file behind a data source (default: its file name, next to
                                the workbook)
          --rows <field id>     with a data file: a field for Rows (repeatable)
          --columns <field id>  with a data file: a field for Columns (repeatable)
          --width <points>      default 800
          --height <points>     default 500
          --scale <factor>      pixels per point, default 2
          --dark                the dark chart theme

        export only:
          --format <format>     png, svg, pdf or csv
          --page <size>         pdf: a4 (default), letter or fit
          --orientation <o>     pdf: portrait, landscape or auto (default)
          --visible-only        csv: only the rows of the marks the chart draws
          --bom                 csv: start with a UTF-8 byte order mark
          --no-escape           csv: leave text that looks like a formula as it is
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
        // export
        var format: ExportFormat?
        var page = PDFOptions.PageSize.a4
        var orientation = PDFOptions.Orientation.auto
        var visibleOnly = false
        var bom = false
        var escapeFormulas = true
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
            case "export":
                let options = try parseRender(Array(arguments.dropFirst()), exporting: true)
                log(try await render(options, exporting: true))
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

    static func parseRender(_ arguments: [String], exporting: Bool = false) throws
        -> RenderOptions
    {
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
            case "--format" where exporting:
                let name = try value(argument)
                guard let format = ExportFormat(rawValue: name.lowercased()) else {
                    throw Failure("--format takes png, svg, pdf or csv, not \"\(name)\"")
                }
                options.format = format
            case "--page" where exporting:
                let name = try value(argument)
                guard let size = PDFOptions.PageSize(rawValue: name.lowercased()) else {
                    throw Failure("--page takes a4, letter or fit, not \"\(name)\"")
                }
                options.page = size
            case "--orientation" where exporting:
                let name = try value(argument)
                guard let orientation = PDFOptions.Orientation(rawValue: name.lowercased()) else {
                    throw Failure(
                        "--orientation takes portrait, landscape or auto, not \"\(name)\"")
                }
                options.orientation = orientation
            case "--visible-only" where exporting: options.visibleOnly = true
            case "--bom" where exporting: options.bom = true
            case "--no-escape" where exporting: options.escapeFormulas = false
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
    static func render(_ options: RenderOptions, exporting: Bool = false) async throws -> String {
        let input = URL(fileURLWithPath: options.input)
        let isWorkbook = input.pathExtension.lowercased() == "dmw"
        let session = isWorkbook ? try WorkbookSession(contentsOf: input) : WorkbookSession()
        do {
            let report = try await render(session, input, options, exporting: exporting)
            await session.close()
            return report
        } catch {
            // DuckDB's working folder goes either way
            await session.close()
            throw error
        }
    }

    private static func render(
        _ session: WorkbookSession, _ input: URL, _ options: RenderOptions, exporting: Bool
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
        if exporting { return try export(view, options) }
        guard let image = view.image(scale: options.scale) else {
            throw Failure("sheet \"\(sheetId.string)\" has nothing to draw")
        }
        try writePNG(image, to: URL(fileURLWithPath: options.output))
        let timings = view.timings.map { " (\($0.summary))" } ?? ""
        return "wrote \(options.output), \(image.width)×\(image.height) px\(timings)"
    }

    /// Writes the sheet as it is now (its filters, parameters and selection) in the chosen format
    private static func export(_ view: SheetView, _ options: RenderOptions) throws -> String {
        let url = URL(fileURLWithPath: options.output)
        guard let format = options.format ?? ExportFormat(fileName: options.output) else {
            throw Failure("can't tell the format from \"\(options.output)\": pass --format")
        }
        var settings = ExportSettings()
        settings.pngScale = options.scale
        settings.pdf = PDFOptions(pageSize: options.page, orientation: options.orientation)
        settings.visibleOnly = options.visibleOnly
        settings.bom = options.bom
        settings.escapeFormulas = options.escapeFormulas
        let content = ExportContent(
            scene: view.scene, table: view.marks, columns: view.columns,
            interaction: InteractionState(selection: view.selection), title: nil)
        do {
            try exportFile(format, content, to: url, settings)
        } catch let failure as ExportFailure {
            throw Failure("\(failure)")
        }
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
        return "wrote \(options.output) (\(format.rawValue), \(size) bytes)"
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

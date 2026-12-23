import AppKit
import DMExport
import DMSession
import DMSpec
import DMWorkbook
import UniformTypeIdentifiers

/// The toolbar's Share button (docs/mac/architecture.md §8.1): the workbook as a `.dmwx`, with
/// its data inside so whoever gets it can open it, and the sheet on screen as the image exports
/// (PNG and PDF, the same bytes as File › Export), through the system share picker.
///
/// Nothing is written when the picker opens. Each item is an `NSItemProvider` that makes its file
/// only when the chosen service asks for it, so opening the picker on a large workbook costs
/// nothing and a cancelled share writes nothing.
public enum Share {
    /// What the picker offers for this document, in order: the package, then the sheet on
    /// screen as PNG and PDF once it has been drawn
    public static func items(for document: WorkbookDocument) -> [NSItemProvider] {
        var items = [packageItem(for: document)]
        for format in imageFormats {
            if let item = exportItem(format, for: document) { items.append(item) }
        }
        return items
    }

    /// The image exports Share offers
    static let imageFormats: [ExportFormat] = [.png, .pdf]

    /// The name the shared files start with: the file's own name without its extension, or the
    /// window title of an untitled document. Not `displayName` with its extension cut off, which
    /// would turn "Report v1.2" (extension hidden) into "Report v1".
    static func baseName(_ document: WorkbookDocument) -> String {
        let name =
            document.fileURL?.deletingPathExtension().lastPathComponent
            ?? document.displayName ?? ""
        return name.isEmpty ? "Workbook" : name
    }

    /// The workbook as a `.dmwx`, written into a folder of its own when a service asks, and the
    /// folder removed once the service has taken it. Written beside the document, never through
    /// it: the document, its file and what it knows about that file's data stay as they were.
    static func packageItem(for document: WorkbookDocument) -> NSItemProvider {
        let provider = NSItemProvider()
        let name = baseName(document)
        provider.suggestedName = name + ".dmwx"
        provider.registerFileRepresentation(
            for: .packagedWorkbook, visibility: .all, openInPlace: false
        ) { completion in
            let completion = ShareHandler(completion)
            Task { @MainActor in
                let folder = FileManager.default.temporaryDirectory.appending(
                    path: "Share-\(UUID().uuidString)")
                defer { try? FileManager.default.removeItem(at: folder) }
                do {
                    try FileManager.default.createDirectory(
                        at: folder, withIntermediateDirectories: true)
                    let url = folder.appending(path: name + ".dmwx")
                    try await writeCopy(of: document, to: url)
                    completion.call(url, false, nil)
                } catch {
                    completion.call(nil, false, error)
                }
            }
            return nil
        }
        return provider
    }

    /// The sheet on screen in one of the export formats, made by DMExport when a service asks.
    /// Nil while the sheet has nothing drawn.
    static func exportItem(_ format: ExportFormat, for document: WorkbookDocument)
        -> NSItemProvider?
    {
        let session = document.session
        guard let content = ExportCommands.content(of: session), content.scene != nil,
            let type = UTType(filenameExtension: format.fileExtension)
        else { return nil }
        let provider = NSItemProvider()
        provider.suggestedName =
            "\(baseName(document)) - \(content.title ?? "Sheet").\(format.fileExtension)"
        provider.registerDataRepresentation(for: type, visibility: .all) { completion in
            let completion = ShareHandler(completion)
            Task { @MainActor in
                // The sheet as it is when the service asks, not when the picker opened
                guard let content = ExportCommands.content(of: session) else {
                    completion.call(nil, ExportFailure.nothingToExport(format))
                    return
                }
                do {
                    completion.call(try exportData(format, content), nil)
                } catch {
                    completion.call(nil, error)
                }
            }
            return nil
        }
        return provider
    }

    /// The snapshot a save would take (unchanged Parquet copied from the document's own file,
    /// changed data exported), written off the main actor
    static func writeCopy(of document: WorkbookDocument, to url: URL) async throws {
        guard
            case .package(let workbook, let data, _) = try await document.makeSnapshot(
                ofType: UTType.packagedWorkbook.identifier)
        else { throw WorkbookDocumentError.noSnapshot }
        try await writeOffMain(workbook, data, previous: document.fileURL, to: url)
    }

    @concurrent
    nonisolated private static func writeOffMain(
        _ workbook: Workbook, _ data: [Id: PackageData], previous: URL?, to url: URL
    ) async throws {
        _ = try writePackage(workbook, data: data, previous: previous, to: url)
    }
}

/// One of `NSItemProvider`'s completion blocks, carried to the main actor. The provider allows
/// calling it once from any thread; the SDK just doesn't mark the block Sendable.
nonisolated private struct ShareHandler<Block>: @unchecked Sendable {
    let call: Block

    init(_ call: Block) {
        self.call = call
    }
}

extension NSToolbarItem.Identifier {
    /// The window toolbar's Share button
    public static let share = NSToolbarItem.Identifier("share")
}

/// The Share button: the system's share picker, asking `Share.items` for what to offer each time
/// it opens. It is its own delegate, since the toolbar keeps the item and a delegate is weak.
public final class ShareToolbarItem: NSSharingServicePickerToolbarItem,
    NSSharingServicePickerToolbarItemDelegate
{
    private let document: () -> WorkbookDocument?

    /// `document` is read when the picker opens, so the item follows the window's document
    public init(document: @escaping () -> WorkbookDocument?) {
        self.document = document
        super.init(itemIdentifier: .share)
        label = "Share"
        toolTip = "Share the workbook or an image of this sheet"
        delegate = self
    }

    public func items(for pickerToolbarItem: NSSharingServicePickerToolbarItem) -> [Any] {
        guard let document = document() else { return [] }
        return Share.items(for: document)
    }
}

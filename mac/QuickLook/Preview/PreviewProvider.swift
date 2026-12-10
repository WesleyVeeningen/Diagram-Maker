import DMPreview
import QuickLookUI
import UniformTypeIdentifiers

/// Space bar in Finder: a data-based preview, so it is a PDF and has no view code and no state
/// (docs/mac/architecture.md §8.5). Everything happens in `WorkbookPreviewer`, which the tests call
/// directly; this class only hands Quick Look the result.
nonisolated final class PreviewProvider: QLPreviewProvider, QLPreviewingController {
    func providePreview(for request: QLFilePreviewRequest) async throws -> QLPreviewReply {
        let preview = await WorkbookPreviewer(budget: .preview).preview(of: request.fileURL)
        let pdf = preview.pdfData()
        let reply = QLPreviewReply(dataOfContentType: .pdf, contentSize: preview.size) { _ in pdf }
        reply.title = request.fileURL.deletingPathExtension().lastPathComponent
        return reply
    }
}

import CoreGraphics
import DMPreview
import QuickLookThumbnailing

/// Finder's icons: the preview's drawing, small, on a tighter budget (docs/mac/architecture.md
/// §8.5). `WorkbookPreviewer` does the work; the tests call it directly.
nonisolated final class ThumbnailProvider: QLThumbnailProvider {
    override func provideThumbnail(
        for request: QLFileThumbnailRequest,
        _ handler: @escaping (QLThumbnailReply?, (any Error)?) -> Void
    ) {
        let url = request.fileURL
        let box = request.maximumSize
        let scale = request.scale
        let reply = Reply(handler)
        // Off the main actor: the previewer goes there only to draw
        Task {
            let preview = await WorkbookPreviewer(budget: .thumbnail).preview(of: url)
            let fit = min(box.width / preview.size.width, box.height / preview.size.height)
            let size = CGSize(width: preview.size.width * fit, height: preview.size.height * fit)
            let image = preview.image(fitting: box, scale: scale)
            reply.send(
                QLThumbnailReply(contextSize: size) { @Sendable context in
                    guard let image else { return false }
                    // Quick Look may call this on any thread: it touches only the image. The
                    // reply's context is y up and the bitmap is upright, so it is drawn as it is.
                    context.draw(image, in: CGRect(origin: .zero, size: size))
                    return true
                })
        }
    }
}

/// Quick Look's completion handler, called exactly once from the task above. The header doesn't
/// mark the block Sendable, but Quick Look takes the reply on any thread.
nonisolated private struct Reply: @unchecked Sendable {
    let handler: (QLThumbnailReply?, (any Error)?) -> Void

    init(_ handler: @escaping (QLThumbnailReply?, (any Error)?) -> Void) {
        self.handler = handler
    }

    func send(_ reply: QLThumbnailReply) { handler(reply, nil) }
}

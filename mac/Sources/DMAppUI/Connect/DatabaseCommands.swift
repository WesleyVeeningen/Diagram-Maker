import AppKit
import DMSession
import DMSpec

// The two rows of the command table that reach a database: File › Connect to Data… and
// Data › Refresh Data Source. MainMenu lists them; they act on the document in front.

enum DatabaseCommands {
    static var connect: MenuCommand {
        MenuCommand(
            "Connect to Data…", id: .connectToData, symbol: "cylinder.split.1x2",
            perform: { session in WorkbookDocument.holding(session)?.databases.connect() },
            isEnabled: { context in
                guard let session = context.session else { return false }
                return !session.isLoadingData
            })
    }

    /// ⌘R, the web's key. Reads the active sheet's database table again.
    static var refresh: MenuCommand {
        MenuCommand(
            "Refresh Data Source", id: .refreshDataSource, key: "r", symbol: "arrow.clockwise",
            perform: { session in
                guard let id = refreshable(CommandContext(session: session)),
                    let document = WorkbookDocument.holding(session)
                else { return }
                Task { await document.databases.refresh(id) }
            },
            isEnabled: { refreshable($0) != nil })
    }

    /// The source Refresh reads: the active sheet's, when it comes from a database and nothing
    /// is loading
    static func refreshable(_ context: CommandContext) -> Id? {
        guard let session = context.session, !session.isLoadingData, let id = context.dataSourceId,
            let source = findDataSource(session.workbook, id), case .server = source.connection
        else { return nil }
        return id
    }
}

extension WorkbookSession {
    var isLoadingData: Bool {
        if case .loading = dataStatus { return true }
        return false
    }
}

extension WorkbookDocument {
    /// The open document whose session this is
    static func holding(_ session: WorkbookSession) -> WorkbookDocument? {
        NSDocumentController.shared.documents.lazy
            .compactMap { $0 as? WorkbookDocument }
            .first { $0.session === session }
    }
}

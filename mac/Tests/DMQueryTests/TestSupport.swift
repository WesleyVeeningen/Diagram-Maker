import DMCore
import DMSpec
import Foundation

@testable import DMQuery

enum Fixtures {
    /// The repository's `fixtures/` folder, found from this file's own path
    static let folder = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().appending(path: "fixtures", directoryHint: .isDirectory)

    static let orders = folder.appending(path: "orders.csv")

    /// The 1M-row file from `fixtures/scripts/generate-orders.js`. Never committed: CI and
    /// `Scripts/test-all.sh` generate it and pass its path in `DM_ORDERS_1M`.
    static let largeOrders: URL? = ProcessInfo.processInfo.environment["DM_ORDERS_1M"].map {
        URL(filePath: $0)
    }
}

/// A fresh engine per test. The working folder goes away with it.
func makeEngine() throws -> DuckDBEngine {
    try DuckDBEngine()
}

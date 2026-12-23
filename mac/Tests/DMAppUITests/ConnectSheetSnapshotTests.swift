import AppKit
import DMPostgres
import SwiftUI
import Testing

@testable import DMAppUI

/// The connect sheet's two steps, drawn offscreen like the shell, light and dark. No database:
/// the fake service lists three tables.
@MainActor @Suite(.serialized) struct ConnectSheetSnapshotTests {
    static func model() -> ConnectModel {
        let tables = [
            CatalogTable(schema: "public", name: "orders", isView: false),
            CatalogTable(schema: "public", name: "returns", isView: false),
            CatalogTable(schema: "public", name: "orders_by_region", isView: true),
        ]
        return ConnectModel(
            purpose: .open, service: FakeDatabases(tables: tables), store: MemoryCredentialStore()
        ) { _, _, _ in }
    }

    /// The sheet's own size, as its window would get it
    static func size(of view: some View) -> CGSize {
        let hosting = NSHostingView(rootView: view)
        let fitting = hosting.fittingSize
        return CGSize(width: ceil(fitting.width), height: ceil(fitting.height))
    }

    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `the login`(theme: String, appearance: NSAppearance.Name) throws {
        let model = Self.model()
        model.host = "db.example.com"
        model.database = "sales"
        model.user = "reader"
        let view = ConnectSheet(model: model).background(.background)
        let bitmap = try Snapshot.render(view, size: Self.size(of: view), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "connect-login-\(theme)")
    }

    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `the table picker`(theme: String, appearance: NSAppearance.Name) async throws {
        let model = Self.model()
        model.host = "db.example.com"
        model.database = "sales"
        model.user = "reader"
        model.submit()
        await model.settled()
        #expect(model.step == .table)
        let view = ConnectSheet(model: model).background(.background)
        let bitmap = try Snapshot.render(view, size: Self.size(of: view), appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "connect-table-\(theme)")
    }
}

import Foundation
import Testing

/// A static check of the Quick Look extensions' `Info.plist` (docs/mac/architecture.md §10.4):
/// Finder can't be asked in a test whether it would use them, so the files are read instead
@Suite struct ExtensionInfoTests {
    struct Extension: Sendable, CustomTestStringConvertible {
        var folder: String
        var point: String
        var principalClass: String
        var testDescription: String { folder }
    }

    static let extensions = [
        Extension(
            folder: "Preview", point: "com.apple.quicklook.preview",
            principalClass: "$(PRODUCT_MODULE_NAME).PreviewProvider"),
        Extension(
            folder: "Thumbnail", point: "com.apple.quicklook.thumbnail",
            principalClass: "$(PRODUCT_MODULE_NAME).ThumbnailProvider"),
    ]

    static func plist(_ path: String) throws -> [String: Any] {
        let data = try Data(contentsOf: Fixtures.url("mac/\(path)"))
        let value = try PropertyListSerialization.propertyList(from: data, format: nil)
        return try #require(value as? [String: Any])
    }

    /// What the app exports: `.dmw` and `.dmwx`
    static func exportedTypes() throws -> [String] {
        let types = try #require(
            try plist("App/Info.plist")["UTExportedTypeDeclarations"] as? [[String: Any]])
        return types.compactMap { $0["UTTypeIdentifier"] as? String }
    }

    @Test(arguments: extensions)
    func `each extension lists both workbook types`(_ item: Extension) throws {
        let info = try Self.plist("QuickLook/\(item.folder)/Info.plist")
        let ns = try #require(info["NSExtension"] as? [String: Any])
        let attributes = try #require(ns["NSExtensionAttributes"] as? [String: Any])
        let types = try #require(attributes["QLSupportedContentTypes"] as? [String])
        #expect(Set(types) == ["app.diagrammaker.workbook", "app.diagrammaker.packaged-workbook"])
        #expect(Set(types) == Set(try Self.exportedTypes()))
        #expect(ns["NSExtensionPointIdentifier"] as? String == item.point)
        #expect(ns["NSExtensionPrincipalClass"] as? String == item.principalClass)
        #expect(info["CFBundlePackageType"] as? String == "XPC!")
    }

    @Test func `the preview is data based: a PDF, no view`() throws {
        let info = try Self.plist("QuickLook/Preview/Info.plist")
        let ns = try #require(info["NSExtension"] as? [String: Any])
        let attributes = try #require(ns["NSExtensionAttributes"] as? [String: Any])
        #expect(attributes["QLIsDataBasedPreview"] as? Bool == true)
    }

    @Test(arguments: extensions)
    func `each extension is sandboxed and asks for nothing else`(_ item: Extension) throws {
        let entitlements = try Self.plist(
            "QuickLook/\(item.folder)/\(item.folder).entitlements")
        #expect(entitlements.keys.sorted() == ["com.apple.security.app-sandbox"])
        #expect(entitlements["com.apple.security.app-sandbox"] as? Bool == true)
    }

    @Test func `the app embeds both extensions`() throws {
        let project = try String(contentsOf: Fixtures.url("mac/project.yml"), encoding: .utf8)
        for target in ["DiagramMakerPreview", "DiagramMakerThumbnail"] {
            #expect(project.contains("- target: \(target)"))
            #expect(project.contains("  \(target):\n    type: app-extension"))
        }
    }
}

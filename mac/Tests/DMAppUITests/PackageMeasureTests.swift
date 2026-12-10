import AppKit
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI

/// The measurement behind R9 (#94): save time and disk growth of a large package. Skipped unless
/// `DM_BIG_CSV` names a large CSV (the PR used a 238 MB one that packs to about 200 MB). Results
/// are written to `DM_MEASURE_OUT` (default `/tmp/dm-package-measure.txt`).
@MainActor @Suite(.serialized) struct PackageMeasureTests {
    func freeBytes(_ url: URL) -> Int64 {
        var info = statfs()
        statfs(url.path, &info)
        return Int64(info.f_bavail) * Int64(info.f_bsize)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["DM_BIG_CSV"] != nil))
    func `a large package autosaves without copying its data`() async throws {
        let csv = URL(fileURLWithPath: ProcessInfo.processInfo.environment["DM_BIG_CSV"]!)
        let out = URL(
            fileURLWithPath: ProcessInfo.processInfo.environment["DM_MEASURE_OUT"]
                ?? "/tmp/dm-package-measure.txt")
        let folder = FileManager.default.temporaryDirectory.appending(
            path: "dm-measure-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        var log = ""
        func note(_ text: String) {
            log += text + "\n"
            try? log.write(to: out, atomically: true, encoding: .utf8)
        }
        let clock = ContinuousClock()

        let document = PackagedWorkbookDocument()
        document.bookmarks = DataBookmarkStore(file: folder.appending(path: "b.json"))
        var elapsed = try await clock.measure { try await document.session.openDataFile(csv) }
        note("load CSV into DuckDB: \(elapsed)")

        func save(_ doc: WorkbookDocument, _ op: NSDocument.SaveOperationType, _ url: URL)
            async throws
        {
            try await withCheckedThrowingContinuation {
                (done: CheckedContinuation<Void, any Error>) in
                doc.save(to: url, ofType: UTType.packagedWorkbook.identifier, for: op) { error in
                    if let error { done.resume(throwing: error) } else { done.resume() }
                }
            }
            try await Task.sleep(for: .milliseconds(200))
        }
        func size(_ url: URL) -> Int {
            (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
        }

        let url = folder.appending(path: "Big.dmwx")
        var before = freeBytes(folder)
        elapsed = try await clock.measure { try await save(document, .saveAsOperation, url) }
        note(
            "first save (export Parquet + write): \(elapsed), file \(size(url) / 1_048_576) MB, disk used \((before - freeBytes(folder)) / 1_048_576) MB"
        )
        await document.session.close()

        // Open it: the main thread reads the spec only, the data loads after
        let reopened = PackagedWorkbookDocument()
        reopened.bookmarks = document.bookmarks
        elapsed = clock.measure {
            try? reopened.read(from: url, ofType: UTType.packagedWorkbook.identifier)
        }
        note("open, main thread (spec only): \(elapsed)")
        reopened.fileURL = url
        reopened.fileType = UTType.packagedWorkbook.identifier
        elapsed = await clock.measure { await reopened.settled() }
        note("open, data read + loaded into DuckDB (off main): \(elapsed)")

        // Autosaves after spec edits
        let layer = try #require(reopened.session.activeSheet?.layers.first?.id)
        let marks: [MarkType] = [.line, .bar, .line, .bar, .line]
        for (index, mark) in marks.enumerated() {
            reopened.session.setMarkType(mark, layerId: layer)
            before = freeBytes(folder)
            elapsed = try await clock.measure {
                try await save(reopened, .autosaveInPlaceOperation, url)
            }
            let report = reopened.lastReport.withLock { $0 }
            let versions = NSFileVersion.otherVersionsOfItem(at: url)?.count ?? -1
            note(
                "autosave \(index + 1): \(elapsed), mode \(String(describing: report?.mode)), wrote \(report?.bytesWritten ?? 0) bytes, disk used \((before - freeBytes(folder)) / 1024) KB, versions kept \(versions), file \(size(url) / 1_048_576) MB"
            )
        }
        await reopened.session.close()
    }
}

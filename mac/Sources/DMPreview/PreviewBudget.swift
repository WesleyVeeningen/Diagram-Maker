import Darwin
import Foundation

/// How much a preview may cost before it gives up and draws the summary card instead
/// (docs/mac/architecture.md §8.5). Quick Look runs the extension in a small process and kills it
/// when it takes too long or grows too big, so the preview checks itself first.
public struct PreviewBudget: Hashable, Sendable {
    /// From opening the file to the finished drawing
    public var time: Duration
    /// The data the preview may read into DuckDB: the Parquet of a package, or a `.dmw`'s files.
    /// Checked before anything is read, from the sizes the package and the file system report.
    public var dataBytes: Int
    /// How much the process may grow while the preview loads and draws. Checked after each stage.
    public var memoryBytes: Int

    public init(time: Duration, dataBytes: Int, memoryBytes: Int) {
        self.time = time
        self.dataBytes = dataBytes
        self.memoryBytes = memoryBytes
    }

    /// Space bar in Finder: room for a real workbook, well inside Quick Look's own limits
    public static let preview = PreviewBudget(
        time: .seconds(3), dataBytes: 64 << 20, memoryBytes: 384 << 20)

    /// Finder asks for many thumbnails at once, so each gets less
    public static let thumbnail = PreviewBudget(
        time: .milliseconds(1500), dataBytes: 16 << 20, memoryBytes: 192 << 20)
}

/// Why a preview drew the summary card and not the view
public enum PreviewFallback: Error, Hashable, Sendable {
    /// The workbook has no sheet with anything to draw
    case nothingToDraw
    /// A `.dmw` whose data file wasn't found, or a package source that isn't inside the package
    case dataMissing(fileName: String)
    /// More data than `PreviewBudget.dataBytes`
    case tooMuchData(bytes: Int)
    /// The drawing took longer than `PreviewBudget.time`
    case tookTooLong
    /// The process grew more than `PreviewBudget.memoryBytes`
    case tooMuchMemory(bytes: Int)
    /// A sheet doesn't compile, or DuckDB couldn't read the data
    case failed(String)

    /// One line for the card, under the title
    public var message: String {
        switch self {
        case .nothingToDraw: "No sheet to show yet"
        case .dataMissing(let fileName): "Open the workbook to locate \(fileName)"
        case .tooMuchData(let bytes): "Too much data for a preview (\(byteText(bytes)))"
        case .tookTooLong: "Too large to draw for a preview"
        case .tooMuchMemory: "Too large to draw for a preview"
        case .failed(let message): message
        }
    }
}

func byteText(_ bytes: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
}

/// The process's memory footprint: the number Quick Look holds an extension to
enum MemoryProbe {
    static func footprint() -> Int {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(
            MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let status = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard status == KERN_SUCCESS else { return 0 }
        return Int(info.phys_footprint)
    }
}

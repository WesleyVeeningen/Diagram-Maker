import Foundation

// Deep formulas need more stack than a worker thread has. The parser, the checker and the
// printer recurse over the tree, a debug build spends a few KB of stack on every level, and Swift
// concurrency's threads have 512 KB. So work that can go deep runs on a thread of its own with
// room for the deepest tree the parser accepts, and the caller waits for it. Small inputs, the
// usual case, stay on the caller's thread.

/// Room for `maxExpressionDepth` levels at a generous 20 KB each. Only the pages a formula
/// reaches are ever touched.
private let largeStackSize = 128 * 1024 * 1024

private final class Result<Value: Sendable>: @unchecked Sendable {
    var value: Value?
}

func onLargeStack<Value: Sendable>(_ body: @escaping @Sendable () -> Value) -> Value {
    let result = Result<Value>()
    let finished = DispatchSemaphore(value: 0)
    let thread = Thread {
        result.value = body()
        finished.signal()
    }
    thread.stackSize = largeStackSize
    thread.qualityOfService = .userInitiated
    thread.start()
    finished.wait()
    guard let value = result.value else { fatalError("The calc worker thread ended early") }
    return value
}

/// Formulas this short can't nest deeply enough to matter
let smallFormulaUnits = 32

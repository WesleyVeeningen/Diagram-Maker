import DMRender

/// Which mark batches of a scene the dense backend draws, and how a scene is split between it
/// and Core Graphics (docs/mac/architecture.md §7.1).
///
/// A scene goes dense as a whole: when the marks Metal can draw (discs, squares and bars) number
/// more than `threshold`, all of those batches are drawn by the dense backend, so they keep their
/// order among themselves. Lines, areas, text and the other symbols stay on Core Graphics.
public struct DenseMarks: Sendable {
    /// The scene's marks above which discs, squares and bars are drawn as instanced quads.
    ///
    /// Set by `DenseBenchmarkTests` (optimised build, M4, 1440 × 900 at 2×, discs with an outline):
    /// Core Graphics takes 16 ms for 2,000 marks and 37 ms for 5,000, over a frame at 60 Hz;
    /// Metal takes 2 to 3 ms for the same, with a fixed cost under 8 ms. Metal is ahead from 2,000
    /// marks. The threshold is above that crossing, at the first size where Core Graphics no
    /// longer fits a frame, so smaller charts keep the reference backend and its output.
    public static let threshold = 5_000

    /// Indices into `Scene.marks`, ascending
    public let batches: [Int]
    public let markCount: Int

    public var isEmpty: Bool { batches.isEmpty }

    public init(_ scene: Scene, threshold: Int = DenseMarks.threshold) {
        var batches: [Int] = []
        var total = 0
        for (index, batch) in scene.marks.enumerated() where Self.canDraw(batch) {
            batches.append(index)
            total += batch.count
        }
        if total > threshold {
            self.batches = batches
            self.markCount = total
        } else {
            self.batches = []
            self.markCount = 0
        }
    }

    /// Discs, bars and squares. A batch of other symbols, text, or the hover points of a line
    /// stays with Core Graphics.
    static func canDraw(_ batch: MarkBatch) -> Bool {
        guard batch.count > 0 else { return false }
        switch batch.kind {
        case .circle, .rect: return true
        case .symbol: return batch.symbol.allSatisfy { $0 == .square }
        case .text, .point: return false
        }
    }

    /// The scene Core Graphics draws: the dense batches emptied (their metadata stays, so batch
    /// numbers and panes still line up)
    public func remainder(of scene: Scene) -> Scene {
        guard !isEmpty else { return scene }
        var scene = scene
        for index in batches { scene.marks[index] = scene.marks[index].subset([], keepKeys: true) }
        return scene
    }

    /// A scene with only the dense batches: no chrome, no background (`transparent`), the panes
    /// and the palette as they were. What the tiled Core Graphics fallback draws.
    func onlyDense(of scene: Scene) -> Scene {
        var scene = scene
        scene.background = "transparent"
        scene.under = []
        scene.over = []
        scene.series = []
        scene.marks = batches.map { scene.marks[$0] }
        // Batch numbers change, and a batch's pane index does not
        return scene
    }

    /// The indices, per dense batch, of the marks a selection or highlight names. One pass over
    /// the keys of every dense batch: about 25 ms for a million marks on one core, so the caller
    /// keeps the answer while the selection stays the same (a hover never needs it).
    public func indices(of keys: [MarkKey], in scene: Scene) -> [Int: [Int]] {
        guard !isEmpty, !keys.isEmpty else { return [:] }
        let lookup = Set(keys)
        let linear = keys.count <= 12
        var found: [Int: [Int]] = [:]
        for index in batches {
            let batch = scene.marks[index]
            var kept: [Int] = []
            for i in 0..<batch.count {
                let key = batch.key[i]
                if linear ? keys.contains(key) : lookup.contains(key) { kept.append(i) }
            }
            found[index] = kept
        }
        return found
    }

    /// The scene for the overlay layer: the dense batches cut down to the marks that are hovered
    /// (`hover`, the hit index's answer), or that `selected` holds. The overlay draws those over
    /// a veil and never scans a million marks to find them.
    public func overlay(
        of scene: Scene, hover: MarkRef? = nil, selected: [Int: [Int]] = [:]
    ) -> Scene {
        guard !isEmpty else { return scene }
        var scene = scene
        for index in batches {
            var kept = selected[index] ?? []
            if let hover, hover.batch == index, !kept.contains(hover.index) {
                kept.append(hover.index)
                kept.sort()
            }
            scene.marks[index] = scene.marks[index].subset(kept, keepKeys: true)
        }
        return scene
    }
}

extension MarkBatch {
    /// The marks at `indices`, in that order, keeping every array that was filled. The batch's
    /// own `firstID` stays: ids of a subset are not meaningful to a backend, which draws by index.
    func subset(_ indices: [Int], keepKeys: Bool) -> MarkBatch {
        var out = self
        func pick<T>(_ source: [T]) -> [T] { source.isEmpty ? [] : indices.map { source[$0] } }
        out.bx = pick(bx)
        out.by = pick(by)
        out.bw = pick(bw)
        out.bh = pick(bh)
        out.px = pick(px)
        out.py = pick(py)
        out.pw = pick(pw)
        out.ph = pick(ph)
        out.radii = pick(radii)
        out.size = pick(size)
        out.symbol = pick(symbol)
        out.text = pick(text)
        out.align = pick(align)
        out.color = pick(color)
        out.row = pick(row)
        out.key = keepKeys ? pick(key) : []
        return out
    }
}

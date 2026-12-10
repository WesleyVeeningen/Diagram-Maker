import DMSpec

// Dashboard size modes and the presets offered for a fixed size (port of
// src/dashboard/layout/size.ts). Pure.

public struct SizePreset: Hashable, Sendable {
    public var id: String
    public var name: String
    public var width: Int
    public var height: Int
}

/// Our own list of common screens and pages. Pages are at 96 dpi, portrait.
public let sizePresets: [SizePreset] = [
    SizePreset(id: "desktop", name: "Desktop", width: 1280, height: 800),
    SizePreset(id: "laptop", name: "Laptop", width: 1024, height: 768),
    SizePreset(id: "wide", name: "Wide screen", width: 1600, height: 900),
    SizePreset(id: "tablet", name: "Tablet", width: 768, height: 1024),
    SizePreset(id: "phone", name: "Phone", width: 390, height: 844),
    SizePreset(id: "letter", name: "Letter page", width: 816, height: 1056),
    SizePreset(id: "a4", name: "A4 page", width: 794, height: 1123),
]

/// The preset a fixed size matches, if any
public func presetOf(_ size: DashboardSize) -> SizePreset? {
    guard case .fixed(let width, let height) = size else { return nil }
    return sizePresets.first { $0.width == width && $0.height == height }
}

private func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double {
    min(high, max(low, value))
}

/// The canvas size for a viewport. `min` is the smallest size the tiled layout fits in:
/// automatic and range never go below it (the canvas scrolls instead), fixed keeps its size
/// and lets the tiles squeeze or clip.
public func canvasSize(_ size: DashboardSize, viewport: Size, min minimum: Size) -> Size {
    if case .fixed(let width, let height) = size {
        return Size(width: Double(width), height: Double(height))
    }

    var width = viewport.width.rounded(.down)
    var height = viewport.height.rounded(.down)
    if case .range(let minWidth, let minHeight, let maxWidth, let maxHeight) = size {
        // Below the minimum it scrolls, above the maximum the extra space goes around it
        width = clamp(width, Double(minWidth), Double(max(minWidth, maxWidth)))
        height = clamp(height, Double(minHeight), Double(max(minHeight, maxHeight)))
    }
    return Size(width: max(width, minimum.width), height: max(height, minimum.height))
}

/// "1280 × 800", "Automatic", "800–1200 × 600–900"
public func describeSize(_ size: DashboardSize) -> String {
    switch size {
    case .automatic:
        return "Automatic"
    case .fixed(let width, let height):
        let pixels = "\(width) × \(height)"
        if let preset = presetOf(size) { return "\(preset.name) (\(pixels))" }
        return pixels
    case .range(let minWidth, let minHeight, let maxWidth, let maxHeight):
        return "\(minWidth)–\(maxWidth) × \(minHeight)–\(maxHeight)"
    }
}

import CoreGraphics
import CoreText
import Foundation
import Synchronization

// Fonts and text measurement for the Core Graphics backend. Core Graphics and Core Text only:
// no AppKit, so a scene draws on a machine with no window server.

/// The platform's own fonts (docs/design.md): the system font for the UI and the fixed-pitch
/// font for expressions, with true tabular figures for numbers in tables and axes.
enum CoreTextFonts {
    /// The macOS font weight trait for the CSS weights the design uses
    private static func weightTrait(_ weight: Int) -> CGFloat {
        switch weight {
        case ..<450: return 0
        case ..<550: return 0.23
        case ..<650: return 0.3
        default: return 0.4
        }
    }

    static func font(size: Double, weight: Int, mono: Bool) -> CTFont {
        let points = CGFloat(size)
        let base: CTFont =
            CTFontCreateUIFontForLanguage(mono ? .userFixedPitch : .system, points, nil)
            ?? CTFontCreateWithName("Helvetica" as CFString, points, nil)
        var descriptor = CTFontCopyFontDescriptor(base)
        if weight != 400 {
            let traits: [CFString: Any] = [kCTFontWeightTrait: weightTrait(weight)]
            descriptor = CTFontDescriptorCreateCopyWithAttributes(
                descriptor, [kCTFontTraitsAttribute: traits] as CFDictionary)
        }
        // Tabular figures: digits all take the same width
        descriptor = CTFontDescriptorCreateCopyWithFeature(
            descriptor, kNumberSpacingType as CFNumber, kMonospacedNumbersSelector as CFNumber)
        return CTFontCreateWithFontDescriptor(descriptor, points, nil)
    }

    /// A laid-out line of text: Core Text, one font and no wrapping
    static func line(_ text: String, font: CTFont) -> CTLine {
        let attributes: [CFString: Any] = [
            kCTFontAttributeName: font, kCTForegroundColorFromContextAttributeName: true,
        ]
        return CTLineCreateWithAttributedString(
            CFAttributedStringCreate(nil, text as CFString, attributes as CFDictionary))
    }

    static func width(_ text: String, font: CTFont) -> Double {
        if text.isEmpty { return 0 }
        return CTLineGetTypographicBounds(line(text, font: font), nil, nil, nil)
    }
}

/// `MeasureText` with real fonts. Reads the CSS font string the scene builder passes
/// (`"500 13px <family>"`): the weight, the size in px, and mono when the family says so.
public func coreTextMeasure(_ text: String, _ font: String) -> Double {
    if text.isEmpty { return 0 }
    let key = font + "\u{0}" + text
    if let hit = measureCache.withLock({ $0[key] }) { return hit }
    var weight = 400
    var size = 12.0
    for token in font.split(separator: " ") {
        if token.hasSuffix("px"), let v = Double(token.dropLast(2)) {
            size = v
            break
        }
        if let w = Int(token) { weight = w }
    }
    let lower = font.lowercased()
    let mono = lower.contains("mono") || lower.contains("menlo") || lower.contains("consolas")
    let width = CoreTextFonts.width(
        text, font: CoreTextFonts.font(size: size, weight: weight, mono: mono))
    measureCache.withLock {
        if $0.count > 20_000 { $0.removeAll(keepingCapacity: true) }
        $0[key] = width
    }
    return width
}

private let measureCache = Mutex<[String: Double]>([:])

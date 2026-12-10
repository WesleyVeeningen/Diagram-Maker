/// How many marks a view may have before it is not drawn (docs/mac/architecture.md §13, Q6).
///
/// On the web the cap is 100,000. The Mac draws a million marks in a frame when it has a Metal
/// device, so the cap rises to 1,000,000. Without one, Core Graphics draws in tiled bands at
/// about a second a million, so above 100,000 the chart waits behind a "show anyway" step.
public enum MarkCap {
    /// Above this the view is not laid out at all
    public static let hardLimit = 1_000_000
    /// Above this, and with no Metal device, the user has to ask for the chart
    public static let confirmAbove = 100_000

    /// The `maxMarks` for `assemble`: the limit the chart is drawn up to without a question, or
    /// `nil` for "show anyway"
    public static func limit(metalAvailable: Bool = MetalMarkRenderer.shared != nil) -> Int {
        metalAvailable ? hardLimit : confirmAbove
    }

    /// The limit once the user has chosen "show anyway": the hard limit still applies
    public static let afterConfirmation = hardLimit
}

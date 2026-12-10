import DMCore
import DMSpec

// Parameters (calculations.md §5): workbook-wide, single-valued variables. Their current value
// goes into SQL as a typed literal, so changing one is a spec change and a recompile
// (port of src/calc/params/parameters.ts). This file reads values where the spec allows a
// ParameterRef (Top N, bin size, set conditions, reference lines) and checks what a control may
// set.

/// Why a parameter, bin or set can't be used, as a short sentence for a dialog or a diagnostic
public struct ParamError: Error, Hashable, Sendable, CustomStringConvertible {
    public let message: String

    public init(_ message: String) {
        self.message = message
    }

    public var description: String { message }
}

public func findParameter(_ parameters: [Parameter], _ id: Id) -> Parameter? {
    parameters.first { $0.id == id }
}

/// A number typed in the spec, or the current value of the parameter it points at
public func resolveNumber(_ value: ParameterOr<Double>, _ parameters: [Parameter]) -> Result<
    Double, ParamError
> {
    switch value {
    case .value(let number):
        return .success(number)
    case .parameter(let reference):
        return parameterNumber(reference.parameter, parameters)
    }
}

/// The same for a whole-number spec value, like the N of Top N
public func resolveNumber(_ value: ParameterOr<Int>, _ parameters: [Parameter]) -> Result<
    Double, ParamError
> {
    switch value {
    case .value(let number): .success(Double(number))
    case .parameter(let reference): parameterNumber(reference.parameter, parameters)
    }
}

private func parameterNumber(_ id: Id, _ parameters: [Parameter]) -> Result<Double, ParamError> {
    guard let parameter = findParameter(parameters, id) else {
        return .failure(ParamError("Parameter \"\(id.string)\" doesn't exist"))
    }
    guard case .number(let number) = parameter.value, number.isFinite else {
        return .failure(ParamError("Parameter \"\(parameter.name.string)\" doesn't hold a number"))
    }
    return .success(number)
}

/// A count, like the N of Top N: a parameter's value is rounded down to a whole number
public func resolveCount(_ value: ParameterOr<Int>, _ parameters: [Parameter]) -> Result<
    Int, ParamError
> {
    resolveNumber(value, parameters).flatMap { number in
        let n = number.rounded(.down)
        if n < 0 { return .failure(ParamError("N can't be negative (\(jsString(number)))")) }
        guard n <= Double(Int.max / 2) else { return .failure(ParamError("N is too large")) }
        return .success(Int(n))
    }
}

/// The value a reference line, band or distribution is drawn at, when it doesn't depend on the
/// marks. `nil` for measure-based values, which the renderer's analytics compute (#109).
public func analyticsConstant(_ value: AnalyticsValue, _ parameters: [Parameter]) -> Result<
    Double, ParamError
>? {
    switch value {
    case .constant(let number): .success(number)
    case .parameter(let id): parameterNumber(id, parameters)
    case .measure: nil
    }
}

// MARK: What a control may set

private func isDigit(_ unit: UInt16) -> Bool { unit >= 0x30 && unit <= 0x39 }

/// `^\d{4}-\d{2}-\d{2}$`
func isParameterDate(_ text: JSString) -> Bool {
    let units = text.units
    guard units.count == 10 else { return false }
    return units.enumerated().allSatisfy { index, unit in
        index == 4 || index == 7 ? unit == 0x2D : isDigit(unit)
    }
}

/// `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$`
func isParameterDateTime(_ text: JSString) -> Bool {
    let units = text.units
    guard units.count == 16 || units.count == 19 else { return false }
    return units.enumerated().allSatisfy { index, unit in
        switch index {
        case 4, 7: unit == 0x2D
        case 10: unit == 0x54
        case 13, 16: unit == 0x3A
        default: isDigit(unit)
        }
    }
}

private func fitsType(_ value: Scalar, _ dataType: DataType) -> Bool {
    switch (value, dataType) {
    case (.null, _): true
    case (.string, .string), (.bool, .boolean): true
    case (.number(let number), .integer): number.isFinite && number == number.rounded()
    case (.number(let number), .float): number.isFinite
    case (.string(let text), .date): isParameterDate(text)
    case (.string(let text), .datetime): isParameterDateTime(text) || isParameterDate(text)
    default: false
    }
}

/// What a control typed or picked, turned into the parameter's type. Text from an input box comes
/// in as a string; numbers are parsed, booleans read as true/false.
public func parseParameterInput(_ parameter: Parameter, _ input: String) -> Result<
    Scalar, ParamError
> {
    let text = input.trimmingJSWhitespace()
    switch parameter.dataType {
    case .string:
        return .success(.string(JSString(input)))
    case .boolean:
        switch text.lowercased() {
        case "true": return .success(.bool(true))
        case "false": return .success(.bool(false))
        default: return .failure(ParamError("Use true or false"))
        }
    case .integer, .float:
        guard !text.isEmpty, let value = jsNumber(text), value.isFinite else {
            return .failure(ParamError("Not a number"))
        }
        if parameter.dataType == .integer && value != value.rounded() {
            return .failure(ParamError("Use a whole number"))
        }
        return .success(.number(value))
    case .date:
        if isParameterDate(JSString(text)) { return .success(.string(JSString(text))) }
        return .failure(ParamError("Use a date like 2024-02-29"))
    case .datetime:
        let typed = JSString(text)
        if isParameterDateTime(typed) || isParameterDate(typed) { return .success(.string(typed)) }
        return .failure(ParamError("Use a date and time like 2024-02-29T13:05"))
    }
}

extension String {
    /// `String.prototype.trim()`: spaces, tabs and line breaks at both ends
    fileprivate func trimmingJSWhitespace() -> String {
        let isSpace: (Character) -> Bool = { $0.isWhitespace }
        guard let first = firstIndex(where: { !isSpace($0) }),
            let last = lastIndex(where: { !isSpace($0) })
        else { return "" }
        return String(self[first...last])
    }
}

/// `Number(text)` for what a person types: decimal numbers with an optional exponent, and the
/// hex, octal and binary forms JavaScript accepts. `nil` where JavaScript gives NaN.
func jsNumber(_ text: String) -> Double? {
    let lower = text.lowercased()
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] where lower.hasPrefix(prefix) {
        return Int(lower.dropFirst(2), radix: radix).map(Double.init)
    }
    // Swift reads "inf", "nan" and hex floats; JavaScript doesn't (Infinity is rejected later)
    let allowed = Set("0123456789+-.e")
    guard lower.allSatisfy({ allowed.contains($0) }), lower.contains(where: \.isNumber) else {
        return nil
    }
    return Double(lower)
}

/// Snap a number onto a range: the nearest step counted from min that lies inside min...max
private func snapToRange(_ value: Double, min: Double?, max: Double?, step: Double?) -> Double {
    var snapped = Swift.min(max ?? value, Swift.max(min ?? value, value))
    if let step {
        let base = min ?? 0
        // Math.round rounds halves up, toward +∞
        let steps = ((snapped - base) / step + 0.5).rounded(.down)
        // A max that isn't on a step: the last step below it
        let lastStep = max.map { ((($0 - base) / step)).rounded(.down) } ?? steps
        snapped = base + Swift.min(steps, lastStep) * step
        // Floating steps like 0.1 leave noise in the last digits
        snapped = toPrecision12(snapped)
    }
    return snapped
}

/// `Number(x.toPrecision(12))`
func toPrecision12(_ value: Double) -> Double {
    guard value.isFinite, value != 0 else { return value }
    return Double(String(format: "%.11e", value)) ?? value
}

private func rangeNumber(_ value: NumberOrText?) -> Double? {
    if case .number(let number)? = value { return number }
    return nil
}

private func rangeText(_ value: NumberOrText?) -> JSString? {
    if case .text(let text)? = value { return text }
    return nil
}

/// The value a control may actually set: of the parameter's type, in its list or snapped onto its
/// range. Errors read as a short sentence for the control.
public func allowedValue(_ parameter: Parameter, _ value: Scalar) -> Result<Scalar, ParamError> {
    guard fitsType(value, parameter.dataType) else {
        return .failure(ParamError("Not a \(parameter.dataType.rawValue)"))
    }
    switch parameter.allowed {
    case .all:
        return .success(value)
    case .list(let values):
        return values.contains(where: { $0.value == value })
            ? .success(value) : .failure(ParamError("Not one of the listed values"))
    case .range(let min, let max, let step):
        switch value {
        case .number(let number):
            let snapped = snapToRange(
                number, min: rangeNumber(min), max: rangeNumber(max), step: step)
            return .success(
                .number(parameter.dataType == .integer ? jsRound(snapped) : snapped))
        case .string(let text):
            // Dates: ISO strings compare in calendar order
            if let min = rangeText(min), utf16Less(text, min) { return .success(.string(min)) }
            if let max = rangeText(max), utf16Less(max, text) { return .success(.string(max)) }
            return .success(value)
        default:
            return .success(value)
        }
    }
}

/// `Math.round`: halves go up
func jsRound(_ value: Double) -> Double { (value + 0.5).rounded(.down) }

/// `String(value)` in JavaScript, for a scalar
public func scalarText(_ value: Scalar) -> String {
    switch value {
    case .string(let text): text.string
    case .number(let number): jsString(number)
    case .bool(let flag): flag ? "true" : "false"
    case .null: "null"
    }
}

/// Text for a parameter's value in a control or caption: the list alias when there is one
public func displayValue(_ parameter: Parameter, _ value: Scalar? = nil) -> String {
    let value = value ?? parameter.value
    if case .list(let values) = parameter.allowed,
        let alias = values.first(where: { $0.value == value })?.alias
    {
        return alias.string
    }
    if value == .null { return "Null" }
    return scalarText(value)
}

/// The kind of control a parameter gets on the sheet
public enum ParameterControl: String, Hashable, Sendable {
    case list, slider, toggle, input
}

public func controlFor(_ parameter: Parameter) -> ParameterControl {
    if case .list = parameter.allowed { return .list }
    if parameter.dataType == .boolean { return .toggle }
    let numeric = parameter.dataType == .integer || parameter.dataType == .float
    if numeric, case .range(.number?, .number?, _) = parameter.allowed { return .slider }
    return .input
}

/// A parameter name is how calcs refer to it (`[Parameters].[Top N]`), so it must be unique
public func parameterNameError(_ parameters: [Parameter], _ name: String, exceptId: Id? = nil)
    -> String?
{
    let trimmed = name.trimmingJSWhitespace()
    if trimmed.isEmpty { return "Give the parameter a name" }
    if trimmed.contains("[") || trimmed.contains("]") { return "Names can’t contain [ or ]" }
    let lower = trimmed.lowercased()
    let clash = parameters.contains { $0.id != exceptId && $0.name.string.lowercased() == lower }
    return clash ? "A parameter called “\(trimmed)” already exists" : nil
}

extension String {
    /// The trimmed name a dialog stores
    public var trimmedName: String { trimmingJSWhitespace() }
}

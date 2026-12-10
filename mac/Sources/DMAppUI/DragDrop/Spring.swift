import CoreGraphics
import Foundation

// The motion of a released pill: a critically damped spring per axis, in closed form. Closed
// form means the position at any time is a pure function, so the ghost can be drawn from a
// timeline, grabbed mid-flight from exactly where it is on screen, and checked in a test.

/// A critically damped spring on one axis (damping ratio 1: no overshoot, no bounce).
/// `response` is Apple's parameter: roughly how long it takes to get there, in seconds.
public struct CriticalSpring: Hashable, Sendable {
    public var target: Double
    /// Displacement from the target at `start`
    public var displacement: Double
    /// Velocity at `start`, in points per second
    public var velocity: Double
    public var response: Double

    public init(from position: Double, to target: Double, velocity: Double, response: Double) {
        self.target = target
        self.displacement = position - target
        self.velocity = velocity
        self.response = response
    }

    var omega: Double { 2 * .pi / response }

    /// x(t) = target + (x0 + (v0 + ω x0) t) e^(−ωt)
    public func position(at time: Double) -> Double {
        let t = max(0, time)
        return target + (displacement + (velocity + omega * displacement) * t) * exp(-omega * t)
    }

    /// v(t) = (v0 − ω (v0 + ω x0) t) e^(−ωt)
    public func velocity(at time: Double) -> Double {
        let t = max(0, time)
        return (velocity - omega * (velocity + omega * displacement) * t) * exp(-omega * t)
    }

    /// Settled: within half a point of the target and slower than a point per second
    public func isSettled(at time: Double) -> Bool {
        abs(position(at: time) - target) < 0.5 && abs(velocity(at: time)) < 1
    }

    /// The first time, on a 1/120 s grid, when the spring is settled
    public var settleTime: Double {
        var time = 0.0
        while !isSettled(at: time) && time < 5 { time += 1.0 / 120 }
        return time
    }
}

/// Two independent springs, so x and y keep their own velocity (a single spring on the 2D
/// distance desyncs when the pointer was moving sideways)
public struct Spring2D: Hashable, Sendable {
    public var x: CriticalSpring
    public var y: CriticalSpring

    public init(from position: CGPoint, to target: CGPoint, velocity: CGVector, response: Double) {
        x = CriticalSpring(
            from: position.x, to: target.x, velocity: velocity.dx, response: response)
        y = CriticalSpring(
            from: position.y, to: target.y, velocity: velocity.dy, response: response)
    }

    public var target: CGPoint { CGPoint(x: x.target, y: y.target) }

    public func position(at time: Double) -> CGPoint {
        CGPoint(x: x.position(at: time), y: y.position(at: time))
    }

    public func velocity(at time: Double) -> CGVector {
        CGVector(dx: x.velocity(at: time), dy: y.velocity(at: time))
    }

    public var settleTime: Double { max(x.settleTime, y.settleTime) }

    /// The same motion aimed somewhere else, from where it is now and as fast as it goes now:
    /// no jump and no velocity seam. Used when the real pill's frame arrives after layout.
    public func retargeted(to target: CGPoint, at time: Double) -> Spring2D {
        Spring2D(
            from: position(at: time), to: target, velocity: velocity(at: time),
            response: x.response)
    }
}

/// The pointer's velocity at release, from the last few samples rather than the last two (one
/// late event would otherwise decide the throw)
public struct VelocityTracker: Sendable {
    private var samples: [(time: Double, point: CGPoint)] = []
    /// Only samples this recent count
    public var window = 0.1

    public init() {}

    public mutating func add(_ point: CGPoint, at time: Double) {
        samples.append((time, point))
        samples.removeAll { $0.time < time - window }
    }

    public mutating func reset() {
        samples.removeAll()
    }

    /// Points per second. Zero when the pointer rested for longer than the window.
    public func velocity(at time: Double) -> CGVector {
        guard let first = samples.first, let last = samples.last, last.time - first.time > 0,
            time - last.time < window
        else { return .zero }
        let dt = last.time - first.time
        return CGVector(
            dx: (last.point.x - first.point.x) / dt, dy: (last.point.y - first.point.y) / dt)
    }
}

import Metal
import Testing

@testable import DMRenderMetal

@Suite struct DMRenderMetalTests {
    @Test func `module is wired up`() {
        #expect(DMRenderMetalModule.name == "DMRenderMetal")
    }

    /// Records whether this machine (a laptop, or a CI runner) exposes a Metal device.
    /// The line is read by a person, and copied into mac/README.md for the hosted runner.
    @Test func `reports the Metal device`() {
        let devices = MTLCopyAllDevices()
        if devices.isEmpty {
            print("METAL: no device")
        } else {
            for device in devices {
                let kind = "lowPower=\(device.isLowPower) headless=\(device.isHeadless)"
                print("METAL: device=\(device.name) \(kind)")
            }
        }
        // Parity tests against Core Graphics skip, visibly, when this is empty (risk R7).
        #expect(devices.count >= 0)
    }
}

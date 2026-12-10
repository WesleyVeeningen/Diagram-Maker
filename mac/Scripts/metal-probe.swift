// Prints the Metal devices this machine exposes, one `METAL:` line each.
// CI runs it as a script because `swift test` does not pass a test's stdout through.
import Metal

let devices = MTLCopyAllDevices()
if devices.isEmpty {
    print("METAL: no device")
} else {
    for device in devices {
        print("METAL: device=\(device.name) lowPower=\(device.isLowPower)")
    }
}

// Pure AppKit image rendering: no NSApplication, Electron, user profile or network.
import AppKit
import Foundation
let arguments = CommandLine.arguments
if arguments.count != 3 { throw NSError(domain: "IrisIcon", code: 1, userInfo: [NSLocalizedDescriptionKey: "Expected SVG and new PNG paths"]) }
let data = try Data(contentsOf: URL(fileURLWithPath: arguments[1]))
guard let image = NSImage(data: data),
      let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
    throw NSError(domain: "IrisIcon", code: 2, userInfo: [NSLocalizedDescriptionKey: "Cannot decode tracked SVG"])
}
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
image.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024), from: .zero, operation: .copy, fraction: 1)
NSGraphicsContext.restoreGraphicsState()
guard let png = bitmap.representation(using: .png, properties: [:]) else {
    throw NSError(domain: "IrisIcon", code: 3, userInfo: [NSLocalizedDescriptionKey: "Cannot render PNG"])
}
try png.write(to: URL(fileURLWithPath: arguments[2]), options: .withoutOverwriting)

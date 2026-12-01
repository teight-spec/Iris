import AppKit
import Foundation
func pixels(_ path: String) throws -> Data {
    let input = try Data(contentsOf: URL(fileURLWithPath: path))
    guard let image = NSImage(data: input), let decoded = NSBitmapImageRep(data: input),
          let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil,
            pixelsWide: decoded.pixelsWide, pixelsHigh: decoded.pixelsHigh,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
          let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
        throw NSError(domain: "IrisIcon", code: 4)
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    image.draw(in: NSRect(x: 0, y: 0, width: decoded.pixelsWide, height: decoded.pixelsHigh), from: .zero, operation: .copy, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()
    guard let bytes = bitmap.bitmapData else { throw NSError(domain: "IrisIcon", code: 5) }
    return Data(bytes: bytes, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
}
let source = CommandLine.arguments[1], decoded = CommandLine.arguments[2]
for name in try FileManager.default.contentsOfDirectory(atPath: source).sorted() where name.hasSuffix(".png") {
    if try pixels(source + "/" + name) != pixels(decoded + "/" + name) {
        throw NSError(domain: "IrisIcon", code: 6, userInfo: [NSLocalizedDescriptionKey: "ICNS decoded pixels differ: " + name])
    }
}

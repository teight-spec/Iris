// Atomic no-replace publication on macOS; neither an existing file nor directory is replaced.
import Darwin
import Foundation
let source = CommandLine.arguments[1], target = CommandLine.arguments[2]
let result = source.withCString { old in target.withCString { new in renamex_np(old, new, UInt32(RENAME_EXCL)) } }
if result != 0 { fputs("Atomic publication failed: " + String(cString: strerror(errno)) + "\n", stderr); exit(1) }

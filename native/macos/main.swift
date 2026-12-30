// The macOS helper: what the server cannot do from TypeScript.
//   manina-helper radio        a Bluetooth keyboard and pointer for the iPhone (JSON lines on stdin and stdout)
//   manina-helper radio --own  the same, asking for Bluetooth as Manina.app and not as the app that started the server
//   manina-helper video        decodes the mirrored H.264 and hands out the current picture as a JPEG
//   manina-helper ocr PICTURE  the text on a picture, with where each word is
//   manina-helper usbshot OUT.jpg  one picture of the iPhone's screen over its USB cable (not while it mirrors)
import Foundation

/**
 * Starts this program again in its own place (same process id, stdin and stdout) as an app that answers for itself.
 * macOS asks for Bluetooth on behalf of the app a process was started from. When that app does not say what it uses
 * Bluetooth for (a coding agent's own program has no Info.plist), macOS ends the process instead of asking; Manina.app
 * says it. Returns only when it could not be done: the radio then runs as before.
 */
func answerForItself(_ arguments: [String]) {
  typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim"),
    let program = Bundle.main.executablePath
  else { return }
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
  guard unsafeBitCast(symbol, to: Disclaim.self)(&attributes, 1) == 0 else { return }
  var argv: [UnsafeMutablePointer<CChar>?] = ([program] + arguments).map { strdup($0) } + [nil]
  _ = posix_spawn(nil, program, nil, &attributes, &argv, environ)
}

let arguments = CommandLine.arguments.dropFirst()
switch arguments.first {
case "radio":
  if arguments.last == "--own" { answerForItself(["radio"]) }
  runRadio()
case "video": runVideo()
case "ocr" where arguments.count == 2: runOCR(arguments.last!)
case "ocr-serve": serveOCR()
case "usbshot" where arguments.count == 2: runUsbShot(arguments.last!)
case "sim" where arguments.count == 2: runSim(arguments.last!)
default:
  FileHandle.standardError.write(Data("usage: manina-helper radio | video | ocr PICTURE | ocr-serve | sim UDID | usbshot OUT.jpg\n".utf8))
  exit(2)
}

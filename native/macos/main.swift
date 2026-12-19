// The macOS helper: what the server cannot do from TypeScript.
//   manina-helper radio        a Bluetooth keyboard and pointer for the iPhone (JSON lines on stdin and stdout)
//   manina-helper video        decodes the mirrored H.264 and hands out the current picture as a JPEG
//   manina-helper ocr PICTURE  the text on a picture, with where each word is
import Foundation

let arguments = CommandLine.arguments.dropFirst()
switch arguments.first {
case "radio": runRadio()
case "video": runVideo()
case "ocr" where arguments.count == 2: runOCR(arguments.last!)
case "ocr-serve": serveOCR()
case "sim" where arguments.count == 2: runSim(arguments.last!)
default:
  FileHandle.standardError.write(Data("usage: manina-helper radio | video | ocr PICTURE | ocr-serve | sim UDID\n".utf8))
  exit(2)
}

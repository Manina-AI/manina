// Text on a picture: one JSON array of {text, left, top, right, bottom} (0..1, top-left origin), one entry per
// run of characters between spaces, so each candidate of a keyboard's bar has its own box.
import Foundation
import Vision

private enum OCRFailure: Error {
  case unreadable
}

private func recognize(_ image: CGImage, _ level: VNRequestTextRecognitionLevel) throws -> [VNRecognizedTextObservation] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = level
  request.recognitionLanguages = level == .accurate ? ["zh-Hans", "en-US"] : ["en-US"]
  request.usesLanguageCorrection = false
  try VNImageRequestHandler(cgImage: image).perform([request])
  return request.results ?? []
}

private func words(_ path: String) throws -> [[String: Any]] {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { throw OCRFailure.unreadable }
  var results: [VNRecognizedTextObservation]
  do {
    results = try recognize(image, .accurate)
  } catch {
    // On our test Mac on macOS 27, a helper that has run a while can fail every picture at the accurate level
    // (TextRecognition.CRImageReaderError 1) while the fast level still reads it: Latin text only, but not nothing.
    guard let fast = try? recognize(image, .fast) else { throw error }
    results = fast
  }
  var out: [[String: Any]] = []
  for line in results {
    guard let best = line.topCandidates(1).first else { continue }
    let text = best.string
    var start = text.startIndex
    while start < text.endIndex {
      while start < text.endIndex, text[start] == " " { start = text.index(after: start) }
      var end = start
      while end < text.endIndex, text[end] != " " { end = text.index(after: end) }
      if start < end, let box = try? best.boundingBox(for: start..<end)?.boundingBox {
        out.append([
          "text": String(text[start..<end]),
          "left": box.minX, "top": 1 - box.maxY, "right": box.maxX, "bottom": 1 - box.minY,
        ])
      }
      start = end
    }
  }
  return out
}

func runOCR(_ path: String) -> Never {
  do {
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: words(path)))
    exit(0)
  } catch {
    FileHandle.standardError.write(Data("ocr: \(error.localizedDescription)\n".utf8))
    exit(1)
  }
}

// Keep Vision warm between pictures. Release the image and its observations after each reply.
func serveOCR() {
  struct Picture: Decodable { let path: String }
  while let line = readLine() {
    autoreleasepool {
      do {
        let picture = try JSONDecoder().decode(Picture.self, from: Data(line.utf8))
        let reply = try JSONSerialization.data(withJSONObject: ["words": words(picture.path)])
        FileHandle.standardOutput.write(reply + Data([10]))
      } catch {
        let reply = try? JSONSerialization.data(withJSONObject: ["error": "cannot read picture: \(error.localizedDescription)"])
        FileHandle.standardOutput.write((reply ?? Data("{\"error\":\"cannot read picture\"}".utf8)) + Data([10]))
      }
    }
  }
}

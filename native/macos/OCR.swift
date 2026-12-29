// Text on a picture: one JSON array of {text, left, top, right, bottom} (0..1, top-left origin), one entry per
// run of characters between spaces, so each candidate of a keyboard's bar has its own box.
import Foundation
import Vision

private enum OCRFailure: Error {
  case unreadable
}

func readText(
  serving: Bool, revisionTwo: Bool = VNRecognizeTextRequest.supportedRevisions.contains(2),
  _ perform: (VNRecognizeTextRequest) throws -> Void
) throws -> [VNRecognizedTextObservation] {
  func recognize(_ level: VNRequestTextRecognitionLevel, revision: Int? = nil) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    if let revision { request.revision = revision }
    request.recognitionLevel = level
    request.recognitionLanguages = level == .accurate ? ["zh-Hans", "en-US"] : ["en-US"]
    request.usesLanguageCorrection = false
    try perform(request)
    return request.results ?? []
  }

  do {
    return try recognize(.accurate)
  } catch {
    // On macOS 27 the Neural Engine can lose a cached model (CRImageReaderError 1).
    // Revision 2 still reads Chinese and English. The fast reader only reads Latin text.
    if #available(macOS 27, *), revisionTwo, let text = try? recognize(.accurate, revision: 2) {
      return text
    }
    // A reader that has run a while can fail every picture after that (on macOS 26 after about 500). The fast
    // reader would answer with Latin guesses that look like words, and the server would keep this process. Let the
    // server read this picture in a fresh process and start a new one for the next.
    if serving { throw error }
    guard let fast = try? recognize(.fast) else { throw error }
    return fast
  }
}

private func words(_ path: String, serving: Bool) throws -> [[String: Any]] {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { throw OCRFailure.unreadable }
  let results = try readText(serving: serving) { try VNImageRequestHandler(cgImage: image).perform([$0]) }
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
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: words(path, serving: false)))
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
        let reply = try JSONSerialization.data(withJSONObject: ["words": words(picture.path, serving: true)])
        FileHandle.standardOutput.write(reply + Data([10]))
      } catch {
        let reply = try? JSONSerialization.data(withJSONObject: ["error": "cannot read picture: \(error.localizedDescription)"])
        FileHandle.standardOutput.write((reply ?? Data("{\"error\":\"cannot read picture\"}".utf8)) + Data([10]))
      }
    }
  }
}

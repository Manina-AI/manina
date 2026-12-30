import Vision

// Simulate a failed first read. A successful retry must stop before the Latin-only reader.
enum Failure: Error { case first, retry }
var attempts = 0
_ = try readText(serving: true) { request in
  attempts += 1
  if attempts == 1 { throw Failure.first }
  if #available(macOS 27, *), VNRecognizeTextRequest.supportedRevisions.contains(2) {
    precondition(request.revision == 2 && request.recognitionLevel == .accurate)
    precondition(request.recognitionLanguages == ["zh-Hans", "en-US"] && !request.usesLanguageCorrection)
  } else {
    precondition(request.recognitionLevel == .fast)
  }
}
precondition(attempts == 2)

// A stale server must let the caller retry in a new process before accepting a Latin-only result.
for serving in [true, false] {
  var triedFast = false
  var first = true
  do {
    _ = try readText(serving: serving) { request in
      if request.recognitionLevel == .fast { triedFast = true }
      defer { first = false }
      throw first ? Failure.first : Failure.retry
    }
    fatalError("all readers failed")
  } catch Failure.first {
    if #available(macOS 27, *) {
      precondition(triedFast == !serving)
    } else {
      precondition(triedFast)
    }
  }
}

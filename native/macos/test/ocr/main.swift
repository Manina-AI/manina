import Vision

enum Failure: Error { case first, retry }

// A failed accurate read in `ocr-serve`: revision 2 on macOS 27 where it exists, otherwise the error goes to the
// server (never the fast reader, whose Latin guesses would keep a stale process).
for revisionTwo in [true, false] {
  var retried = false
  if #available(macOS 27, *) { retried = revisionTwo }
  var attempts = 0
  do {
    _ = try readText(serving: true, revisionTwo: revisionTwo) { request in
      attempts += 1
      if attempts == 1 { throw Failure.first }
      precondition(request.revision == 2 && request.recognitionLevel == .accurate)
      precondition(request.recognitionLanguages == ["zh-Hans", "en-US"] && !request.usesLanguageCorrection)
    }
    precondition(retried)
  } catch Failure.first {
    precondition(!retried)
  }
  precondition(attempts == (retried ? 2 : 1))
}

// Every reader fails: `ocr-serve` never tries the fast reader, a single `ocr` does last.
for serving in [true, false] {
  for revisionTwo in [true, false] {
    var triedFast = false
    var first = true
    do {
      _ = try readText(serving: serving, revisionTwo: revisionTwo) { request in
        if request.recognitionLevel == .fast { triedFast = true }
        defer { first = false }
        throw first ? Failure.first : Failure.retry
      }
      fatalError("all readers failed")
    } catch Failure.first {
      precondition(triedFast == !serving)
    }
  }
}

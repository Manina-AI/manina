// Decodes the mirrored screen as it arrives and keeps the current picture, so a screenshot is one request.
// stdin: a type byte, the payload's length (4 bytes, little-endian), the payload.
//   V  one H.264 access unit, Annex B (parameter sets come in the stream)
//   P / L  begin replay / return to live video without resetting the reference pictures
//   F  the current picture: answered on stdout with a length (4 bytes, little-endian) and that many bytes
//      of JPEG; length 0 when there is no picture
//   R  forget the picture and the decoder (mirroring started or stopped)
import CoreImage
import CoreMedia
import Foundation
import VideoToolbox

// Asynchronous callbacks from a discarded session cannot invalidate a later session.
private final class ReplayResult: @unchecked Sendable {
  private let lock = NSLock()
  private var failed = false
  func fail() { lock.withLock { failed = true } }
  var valid: Bool { lock.withLock { !failed } }
}

final class Decoder {
  private var replayResult = ReplayResult()
  var sps: Data?, pps: Data?
  var format: CMVideoFormatDescription?
  var session: VTDecompressionSession?
  var latest: CVPixelBuffer?
  // A decoder starts at a keyframe: what comes before one is skipped.
  var waitingForKey = true
  let context = CIContext()

  func reset() {
    if let session { VTDecompressionSessionInvalidate(session) }
    replayResult = ReplayResult()
    session = nil
    format = nil
    sps = nil
    pps = nil
    latest = nil
    waitingForKey = true
  }

  /// The NAL units of an Annex B buffer, without their start codes.
  func units(_ data: Data) -> [Data] {
    let bytes = [UInt8](data)
    var starts: [(code: Int, body: Int)] = []
    var i = 0
    while i + 3 <= bytes.count {
      if bytes[i] == 0, bytes[i + 1] == 0, bytes[i + 2] == 1 {
        starts.append((i > 0 && bytes[i - 1] == 0 ? i - 1 : i, i + 3))
        i += 3
      } else {
        i += 1
      }
    }
    var out: [Data] = []
    for (n, start) in starts.enumerated() {
      let end = n + 1 < starts.count ? starts[n + 1].code : bytes.count
      if end > start.body { out.append(Data(bytes[start.body..<end])) }
    }
    return out
  }

  func rebuild() {
    guard let sps, let pps else { return }
    if let session { VTDecompressionSessionInvalidate(session) }
    replayResult = ReplayResult()
    session = nil
    format = nil
    waitingForKey = true
    let status = sps.withUnsafeBytes { s in
      pps.withUnsafeBytes { p in
        let sets = [s.bindMemory(to: UInt8.self).baseAddress!, p.bindMemory(to: UInt8.self).baseAddress!]
        return CMVideoFormatDescriptionCreateFromH264ParameterSets(
          allocator: nil, parameterSetCount: 2, parameterSetPointers: sets,
          parameterSetSizes: [sps.count, pps.count], nalUnitHeaderLength: 4, formatDescriptionOut: &format)
      }
    }
    guard status == noErr, let format else { return }
    let wanted = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA] as CFDictionary
    VTDecompressionSessionCreate(
      allocator: nil, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: wanted,
      outputCallback: nil, decompressionSessionOut: &session)
  }

  func feed(_ data: Data, replay: Bool) {
    var slices: [Data] = []
    var key = false
    var changed = false
    for unit in units(data) {
      switch unit[unit.startIndex] & 31 {
      case 7: if sps != unit { sps = unit; changed = true }
      case 8: if pps != unit { pps = unit; changed = true }
      case 5: key = true; slices.append(unit)
      case 1: slices.append(unit)
      default: break
      }
    }
    if changed { rebuild() }
    guard !slices.isEmpty, let session, let format else { return }
    if waitingForKey {
      guard key else { return }
      waitingForKey = false
    }
    // The decoder takes each unit with its length in front (AVCC), not a start code.
    var sample = Data()
    for slice in slices {
      var size = UInt32(slice.count).bigEndian
      withUnsafeBytes(of: &size) { sample.append(contentsOf: $0) }
      sample.append(slice)
    }
    var block: CMBlockBuffer?
    guard CMBlockBufferCreateWithMemoryBlock(
      allocator: nil, memoryBlock: nil, blockLength: sample.count, blockAllocator: nil, customBlockSource: nil,
      offsetToData: 0, dataLength: sample.count, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
      == noErr, let block
    else { return }
    let copied = sample.withUnsafeBytes {
      CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: sample.count)
    }
    var buffer: CMSampleBuffer?
    var size = sample.count
    guard copied == noErr, CMSampleBufferCreateReady(
      allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 0,
      sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &buffer) == noErr,
      let buffer
    else { return }
    // A takeover needs every reference picture, but none of the intermediate display buffers.
    if replay {
      let result = replayResult
      let status = VTDecompressionSessionDecodeFrame(
        session, sampleBuffer: buffer, flags: [._DoNotOutputFrame, ._EnableAsynchronousDecompression], infoFlagsOut: nil
      ) { status, _, _, _, _ in
        if status != noErr { result.fail() }
      }
      if status != noErr { waitingForKey = true }
      return
    }
    // No flags: the frame is decoded before this returns, and the handler has run. A stream whose parameter sets do
    // not say it has no reordered frames (Android's encoders) has its pictures held back by the decoder, one or more
    // frames late: finishing the delayed frames hands each one out now. Apple's streams say so, and nothing is held.
    var decoded = false
    let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: buffer, flags: [], infoFlagsOut: nil) {
      status, _, image, _, _ in
      if status == noErr, let image {
        self.latest = image
        decoded = true
      }
    }
    if status == noErr, !decoded {
      VTDecompressionSessionFinishDelayedFrames(session)
      VTDecompressionSessionWaitForAsynchronousFrames(session)
    }
    if status != noErr || !decoded { waitingForKey = true }
  }

  func finishReplay() {
    guard let session else { return }
    if VTDecompressionSessionWaitForAsynchronousFrames(session) != noErr || !replayResult.valid {
      waitingForKey = true
    }
  }

  func jpeg() -> Data {
    guard let latest, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return Data() }
    let quality = [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.9]
    return context.jpegRepresentation(of: CIImage(cvPixelBuffer: latest), colorSpace: space, options: quality) ?? Data()
  }
}

func runVideo() -> Never {
  let input = FileHandle.standardInput
  let output = FileHandle.standardOutput
  let decoder = Decoder()
  var replay = false
  func read(_ count: Int) -> Data? {
    var data = Data()
    while data.count < count {
      guard let more = try? input.read(upToCount: count - data.count), !more.isEmpty else { return nil }
      data.append(more)
    }
    return data
  }
  while let head = read(5) {
    let size = head.subdata(in: 1..<5).withUnsafeBytes { Int(UInt32(littleEndian: $0.loadUnaligned(as: UInt32.self))) }
    guard size <= 16 << 20, let body = size == 0 ? Data() : read(size) else { break }
    switch head[0] {
    case UInt8(ascii: "P"): replay = true; decoder.latest = nil
    case UInt8(ascii: "L"):
      decoder.finishReplay()
      replay = false
    case UInt8(ascii: "V"): decoder.feed(body, replay: replay)
    case UInt8(ascii: "R"): replay = false; decoder.reset()
    case UInt8(ascii: "F"):
      // An older helper ignores the payload and answers with a JPEG, never this marker.
      let picture = body == Data([1]) ? (decoder.latest == nil ? Data() : Data([1])) : decoder.jpeg()
      var length = UInt32(picture.count).littleEndian
      output.write(withUnsafeBytes(of: &length) { Data($0) } + picture)
    default: break
    }
  }
  exit(0)
}

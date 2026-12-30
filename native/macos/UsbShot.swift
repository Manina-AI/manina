// One picture of an iPhone's screen over its USB cable (the way QuickTime's movie recording sees it). It works while
// the phone does not mirror, which is when nothing else shows the screen.
//   manina-helper usbshot OUT.jpg
// The screen devices do not say which phone they are (their identifiers are made up, and several phones are all named
// "iPhone"), so this works with one iPhone on the cable and refuses with more.
import AVFoundation
import AppKit
import CoreImage
import CoreMediaIO

func runUsbShot(_ out: String) -> Never {
  var allow = CMIOObjectPropertyAddress(
    mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyAllowScreenCaptureDevices),
    mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
    mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
  var on: UInt32 = 1
  CMIOObjectSetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &allow, 0, nil, UInt32(MemoryLayout<UInt32>.size), &on)

  func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
  }
  func screens() -> [AVCaptureDevice] {
    // `.external` is macOS 14's name for what macOS 13 calls `.externalUnknown`.
    var kind = AVCaptureDevice.DeviceType.externalUnknown
    if #available(macOS 14.0, *) { kind = .external }
    return AVCaptureDevice.DiscoverySession(deviceTypes: [kind], mediaType: .muxed, position: .unspecified).devices
  }
  // The screen shows up a moment after the phone is plugged in or has stopped mirroring.
  var found: [AVCaptureDevice] = []
  for _ in 0..<30 {
    RunLoop.main.run(until: Date().addingTimeInterval(0.5))
    found = screens()
    if !found.isEmpty { break }
  }
  if found.isEmpty { fail("no iPhone screen over USB (on its cable, unlocked once, trusted, and not mirroring)") }
  guard found.count == 1, let device = found.first else { fail("\(found.count) iPhone screens over USB: they cannot be told apart, so none is taken") }

  final class Grab: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    var frames = 0
    var done = false
    let out: String
    init(_ out: String) { self.out = out }
    func captureOutput(_ output: AVCaptureOutput, didOutput buffer: CMSampleBuffer, from connection: AVCaptureConnection) {
      frames += 1
      // The first frames can be black while the stream warms up.
      guard frames >= 5, !done, let image = CMSampleBufferGetImageBuffer(buffer) else { return }
      let picture = CIImage(cvPixelBuffer: image)
      guard let png = NSBitmapImageRep(ciImage: picture).representation(using: .jpeg, properties: [.compressionFactor: 0.9]),
        (try? png.write(to: URL(fileURLWithPath: out))) != nil
      else { return }
      done = true
    }
  }
  let grab = Grab(out)
  let session = AVCaptureSession()
  guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { fail("the iPhone's screen could not be opened (Camera access for this program?)") }
  session.addInput(input)
  let output = AVCaptureVideoDataOutput()
  output.setSampleBufferDelegate(grab, queue: DispatchQueue(label: "usbshot"))
  session.addOutput(output)
  session.startRunning()
  let deadline = Date().addingTimeInterval(15)
  while !grab.done && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
  session.stopRunning()
  if grab.done { exit(0) }
  fail("no picture in 15 s (\(grab.frames) frames): the screen is locked or asleep, or the phone is mirroring")
}

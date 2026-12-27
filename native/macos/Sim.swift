// One booted iOS Simulator's touch screen, buttons and keyboard, as Simulator.app sends them, through Xcode's own
// SimulatorKit (SimDeviceLegacyHIDClient and its Indigo messages): no Simulator window is needed. The message layout
// follows idb's FBSimulatorControl (MIT, github.com/facebook/idb: FBSimulatorControl/HID/SimulatorIndigoHID.swift
// and PrivateHeaders/SimulatorApp/Indigo.h).
//
// manina-helper sim UDID
// stdin, one JSON object per line:
//   {"op":"touch","x":0.5,"y":0.5,"down":true}            x, y in 0..1 of the screen from the top left; a down at a
//                                                         new place moves the finger ("edge" is SimulatorKit's, 0)
//   {"op":"button","name":"home"|"lock","down":true}
//   {"op":"key","usage":4,"down":true}                    a keyboard key by its HID usage (page 7)
// stdout: one line per command, in order: {"ok":true} or {"ok":false,"error":"..."}. A line {"ok":false,...} before
// any command means the simulator could not be reached; the program then exits.
import Darwin
import Foundation

private typealias MouseFn = @convention(c) (UnsafeMutablePointer<CGPoint>?, UnsafeMutablePointer<CGPoint>?, UInt32, UInt, CGSize, UInt32) -> UnsafeMutableRawPointer
private typealias ButtonFn = @convention(c) (Int32, Int32, Int32) -> UnsafeMutableRawPointer
private typealias KeyFn = @convention(c) (Int32, Int32) -> UnsafeMutableRawPointer
private typealias InitFn = @convention(c) (AnyObject, Selector, AnyObject, UnsafeMutablePointer<NSError?>?) -> AnyObject?
private typealias SendFn = @convention(c) (AnyObject, Selector, UnsafeMutableRawPointer, Bool, DispatchQueue, @escaping @convention(block) (NSError?) -> Void) -> Void

private struct SimError: Error { let message: String }

private final class Simulator {
  let client: AnyObject
  let send: SendFn
  let mouse: MouseFn
  let button: ButtonFn
  let key: KeyFn
  let queue = DispatchQueue(label: "manina.sim")

  init(udid: String) throws {
    let developer = Simulator.developerDir()
    guard dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW) != nil else { throw SimError(message: "CoreSimulator is missing: install Xcode") }
    // Xcode 27 keeps SimulatorKit in Contents/SharedFrameworks, beside Contents/Developer; earlier ones inside it.
    let kits = ["\(developer)/Library/PrivateFrameworks", "\((developer as NSString).deletingLastPathComponent)/SharedFrameworks"].map { "\($0)/SimulatorKit.framework/SimulatorKit" }
    guard let kit = kits.lazy.compactMap({ dlopen($0, RTLD_NOW) }).first else { throw SimError(message: "SimulatorKit is missing under \(developer): install Xcode") }
    func symbol(_ name: String) throws -> UnsafeMutableRawPointer {
      guard let found = dlsym(kit, name) else { throw SimError(message: "this Xcode's SimulatorKit has no \(name)") }
      return found
    }
    mouse = unsafeBitCast(try symbol("IndigoHIDMessageForMouseNSEvent"), to: MouseFn.self)
    button = unsafeBitCast(try symbol("IndigoHIDMessageForButton"), to: ButtonFn.self)
    key = unsafeBitCast(try symbol("IndigoHIDMessageForKeyboardArbitrary"), to: KeyFn.self)

    guard let contextClass = NSClassFromString("SimServiceContext") as? NSObject.Type,
      let context = contextClass.perform(NSSelectorFromString("sharedServiceContextForDeveloperDir:error:"), with: developer, with: nil)?.takeUnretainedValue() as? NSObject,
      let set = context.perform(NSSelectorFromString("defaultDeviceSetWithError:"), with: nil)?.takeUnretainedValue() as? NSObject,
      let devices = set.value(forKey: "devices") as? [NSObject]
    else { throw SimError(message: "CoreSimulator did not list the simulators") }
    guard let device = devices.first(where: { ($0.value(forKey: "UDID") as? NSUUID)?.uuidString == udid.uppercased() }) else { throw SimError(message: "no simulator \(udid)") }
    guard let clientClass = NSClassFromString("SimulatorKit.SimDeviceLegacyHIDClient") as? NSObject.Type,
      let blank = clientClass.perform(NSSelectorFromString("alloc"))?.takeUnretainedValue()
    else { throw SimError(message: "this Xcode has no SimDeviceLegacyHIDClient") }
    let initSelector = NSSelectorFromString("initWithDevice:error:")
    let sendSelector = NSSelectorFromString("sendWithMessage:freeWhenDone:completionQueue:completion:")
    guard let initImp = class_getMethodImplementation(clientClass, initSelector), let sendImp = class_getMethodImplementation(clientClass, sendSelector) else { throw SimError(message: "SimDeviceLegacyHIDClient changed") }
    var error: NSError?
    guard let made = unsafeBitCast(initImp, to: InitFn.self)(blank, initSelector, device, &error) else { throw SimError(message: "could not reach the simulator's input: \(error?.localizedDescription ?? "no reason given")") }
    client = made
    send = unsafeBitCast(sendImp, to: SendFn.self)
  }

  static func developerDir() -> String {
    if let set = ProcessInfo.processInfo.environment["DEVELOPER_DIR"], !set.isEmpty { return set }
    let pipe = Pipe()
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
    process.arguments = ["-p"]
    process.standardOutput = pipe
    try? process.run()
    process.waitUntilExit()
    let path = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    return path.isEmpty ? "/Applications/Xcode.app/Contents/Developer" : path
  }

  /// Hands one malloc'd message to the client, which frees it; waits up to two seconds for it to be delivered.
  func deliver(_ message: UnsafeMutableRawPointer) throws {
    let done = DispatchSemaphore(value: 0)
    var failure: NSError?
    send(client, NSSelectorFromString("sendWithMessage:freeWhenDone:completionQueue:completion:"), message, true, queue) { error in
      failure = error
      done.signal()
    }
    if done.wait(timeout: .now() + 2) == .timedOut { throw SimError(message: "the simulator did not take the event in 2 s") }
    if let failure { throw SimError(message: failure.localizedDescription) }
  }

  /// A single-touch message: SimulatorKit only builds multi-touch ones, so its contact is copied into a message of
  /// two payloads (idb's touchMessage). Offsets: payload at 0x20 (0x90 long), its touch at 0x30, ratios at 0x3c/0x44.
  func touch(x: Double, y: Double, down: Bool, edge: UInt32) throws {
    var point = CGPoint(x: x, y: y)
    let source = mouse(&point, nil, 0x32, down ? 1 : 2, CGSize(width: 1, height: 1), edge)
    source.storeBytes(of: x, toByteOffset: 0x3c, as: Double.self)
    source.storeBytes(of: y, toByteOffset: 0x44, as: Double.self)
    let payload = 0x90, size = 0x20 + 2 * payload
    guard let message = calloc(1, size) else { throw SimError(message: "out of memory") }
    message.storeBytes(of: UInt32(payload), toByteOffset: 0x18, as: UInt32.self)
    message.storeBytes(of: UInt8(2), toByteOffset: 0x1c, as: UInt8.self)
    message.storeBytes(of: UInt32(0xB), toByteOffset: 0x20, as: UInt32.self)
    message.storeBytes(of: mach_absolute_time(), toByteOffset: 0x24, as: UInt64.self)
    memcpy(message + 0x30, source + 0x30, 0x70)
    free(source)
    memcpy(message + 0x20 + payload, message + 0x20, payload)
    message.storeBytes(of: UInt32(1), toByteOffset: 0x30 + payload, as: UInt32.self)
    message.storeBytes(of: UInt32(2), toByteOffset: 0x34 + payload, as: UInt32.self)
    try deliver(message)
  }

  func press(button name: String, down: Bool) throws {
    let source: Int32
    switch name {
    case "home": source = 0
    case "lock": source = 1
    default: throw SimError(message: "no button \(name)")
    }
    try deliver(button(source, down ? 1 : 2, 0x33))
  }

  func press(key usage: Int32, down: Bool) throws {
    try deliver(key(usage, down ? 1 : 2))
  }
}

func runSim(_ udid: String) -> Never {
  func answer(_ fields: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: fields) { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
  }
  let simulator: Simulator
  do {
    simulator = try Simulator(udid: udid)
  } catch {
    answer(["ok": false, "error": (error as? SimError)?.message ?? "\(error)"])
    exit(1)
  }
  answer(["ok": true, "ready": true])
  while let line = readLine() {
    guard let command = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], let op = command["op"] as? String else {
      answer(["ok": false, "error": "not a command"])
      continue
    }
    let down = command["down"] as? Bool ?? true
    do {
      switch op {
      case "touch":
        try simulator.touch(x: command["x"] as? Double ?? 0, y: command["y"] as? Double ?? 0, down: down, edge: UInt32(command["edge"] as? Int ?? 0))
      case "button":
        try simulator.press(button: command["name"] as? String ?? "", down: down)
      case "key":
        try simulator.press(key: Int32(command["usage"] as? Int ?? 0), down: down)
      default:
        throw SimError(message: "unknown op \(op)")
      }
      answer(["ok": true])
    } catch {
      answer(["ok": false, "error": (error as? SimError)?.message ?? "\(error)"])
    }
  }
  exit(0)
}

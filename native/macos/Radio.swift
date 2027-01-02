// A Bluetooth LE keyboard and pointer for this Mac's iPhones: HID over GATT on this Mac's own radio. One process
// serves them all (a Mac has one GATT database and one Bluetooth address), and each report goes to one phone.
// stdin, one JSON object per line:
//   {"op":"init","name":…,"owners":[ID],"accepting":bool,"denied":[ID]}   start; `owners` are the phones that
//                                                                paired before, `denied` devices never get the reports.
//                                                                Without `owners`, the server is one from before there
//                                                                could be several (`"owner":ID or null`): see `single`.
//   {"op":"owners","ids":[ID]}                                    the phones that are paired from now on (one forgotten)
//   {"op":"accept","on":bool}                                     open or close the window for a new phone
//   {"op":"identity","id":UUID}                                   another identity of a phone (see attachPhone)
//   {"op":"deny","id":UUID}                                       a device that is not a mirroring phone: no reports
//   {"op":"hid","ticket":N,"to":ID,"report":1|2|3|4,"data":base64}  send one input report to that phone alone
//   {"op":"state"}                                                report which phones are listening
//   {"op":"stop"}
// stdout, one JSON object per line: radio, advertising, error, setup, hid, paired, ack.
//   {"event":"hid","ready":[ID]}   the phones listening to the keyboard and pointer now: owners (and while the window
//                                  is open, any device not denied) subscribed to the keyboard report, not suspended
//   {"event":"paired","id":ID}     while the window is open, a device that is not an owner paired: an owner from now on
// A server from before there could be several phones gets what it knew: `hid` as {"ready":bool,"id":ID|null,
// "detail":…} for one phone, and its reports, which name none, go to that phone (`single`).
import AppKit
import CoreBluetooth
import Foundation
import IOBluetooth

typealias Message = [String: Any]

func emit(_ value: Message) {
  guard var data = try? JSONSerialization.data(withJSONObject: value) else { return }
  data.append(10)
  // The throwing write: once the server is gone (killed), the pipe is broken, and the old write raised an
  // exception that ended the helper before it had let go of the phone's buttons (`finish`).
  try? FileHandle.standardOutput.write(contentsOf: data)
}

/// A line for server.log (the helper's stderr goes there), with the time, as the Windows helper writes them: what the
/// link to a phone did, so that a link that ended can be told from a phone that only stopped listening on it.
let clock: DateFormatter = {
  let f = DateFormatter()
  f.dateFormat = "HH:mm:ss.SSS"
  return f
}()
func logLine(_ line: String) {
  try? FileHandle.standardError.write(contentsOf: Data("\(clock.string(from: Date())) \(line)\n".utf8))
}
func short(_ id: UUID) -> String { String(id.uuidString.prefix(8)) }

// CoreBluetooth rejects the 16-bit form of Bluetooth SIG UUIDs for local services. The full form is accepted.
func sig(_ n: Int) -> CBUUID {
  CBUUID(string: String(format: "0000%04X-0000-1000-8000-00805F9B34FB", n))
}
func hex(_ s: String) -> Data { Data(s.split(separator: " ").map { UInt8($0, radix: 16)! }) }

// The report map: a relative mouse with wheel and pan is report 1, a keyboard 2, consumer keys 3.
let mouseMap = hex(
  "05 01 09 02 a1 01 85 01 09 01 a1 00 05 09 19 01 29 05 15 00 25 01 75 01 95 05 81 02 75 03 95 01 81 01 05 01 09 30 09 31 09 38 15 81 25 7f 75 08 95 03 81 06 05 0c 0a 38 02 95 01 81 06 c0 c0"
)
let keyboardMap = hex(
  "05 01 09 06 a1 01 85 02 05 07 19 e0 29 e7 15 00 25 01 75 01 95 08 81 02 95 01 75 08 81 01 95 05 75 01 05 08 19 01 29 05 91 02 95 01 75 03 91 01 95 06 75 08 15 00 26 ff 00 05 07 19 00 2a ff 00 81 00 c0"
)
let consumerMap = hex("05 0c 09 01 a1 01 85 03 15 00 26 ff 03 19 00 2a ff 03 75 10 95 01 81 00 c0")

// Touch Screen. Push/Pop restores the 8-bit count fields after each Finger.
// Each slot holds Tip and Confidence, an ID, then absolute X and Y (0..10000).
let finger = hex("09 22 a1 02 a4 09 42 09 47 25 01 75 01 95 02 81 02 75 06 95 01 81 03 09 51 25 02 75 08 81 02 05 01 09 30 09 31 26 10 27 75 10 95 02 81 02 b4 c0")
let touchMap = hex("05 0d 09 04 a1 01 85 04 15 00 25 02 75 08 95 01") + finger + finger + hex("09 54 81 02 85 05 09 55 b1 02 c0")

/// The reports the server sends, by its own numbers: the report's id on the wire and its length.
let reportShapes: [(id: Int, wire: Int, length: Int)] = [(2, 1, 5), (1, 2, 8), (3, 3, 2), (4, 4, 13)]

final class Radio: NSObject, CBPeripheralManagerDelegate, CBCentralManagerDelegate {
  // bluetoothd looks for a session attached to the phone before it lets a pairing request through. The phone
  // can be known under a second identifier (its private address), so this session attaches to every identity
  // of the connected phone as a central too.
  var cm: CBCentralManager?
  var held: [UUID: CBPeripheral] = [:]
  var identities: Set<UUID> = []
  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    if c.state == .poweredOn, centralAgent == nil { centralAgent = pairingAgent(of: c) }
    reachPhone()
  }
  // An iPhone does not come back by itself to a Mac that advertises a keyboard: it listens again only on a link
  // that already exists. So this Mac asks for the link to its phone, and keeps asking: the request waits until
  // the phone is in range and awake, and is made again whenever the link goes.
  func reachPhone() {
    guard let cm, cm.state == .poweredOn else { return }
    let ids = owners.compactMap(UUID.init(uuidString:)).filter { held[$0] == nil && !waiting($0) }
    for p in cm.retrievePeripherals(withIdentifiers: ids) where held[p.identifier] == nil {
      held[p.identifier] = p
      cm.connect(p)
    }
  }
  /// Links to each phone that ended before it listened, one after another.
  var lost: [UUID: Int] = [:]
  /// The phones that listened on the link that is up now: a link of theirs that ends was a drop, not a stale bond.
  var listened: Set<UUID> = []
  /// A phone that takes the link and drops it without listening is reached for later each time (1 s doubling to
  /// 30 s; `failed` counts them until it listens), not again at once for as long as it does so. One that listened
  /// is reached for at once.
  var failed: [UUID: Int] = [:]
  /// When the links that end without the phone listening began: a phone is unpaired only after a minute of them.
  var failingSince: [UUID: Date] = [:]
  var reachAfter: [UUID: Date] = [:]
  var repaired: [UUID: Date] = [:]
  func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
    guard owners.contains(p.identifier.uuidString) else { return }
    logLine("link: \(short(p.identifier)) up")
    emit(["event": "setup", "stage": "reached the iPhone"])
  }
  func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
    if owners.contains(p.identifier.uuidString) { logLine("link: \(short(p.identifier)) not made: \(error?.localizedDescription ?? "no error")") }
    linkEnded(p)
  }
  func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
    if owners.contains(p.identifier.uuidString) {
      let code = (error as NSError?).map { " (\($0.domain) \($0.code))" } ?? ""
      logLine("link: \(short(p.identifier)) ended: \(error?.localizedDescription ?? "no error")\(code)")
    }
    linkEnded(p)
  }
  // The keys this Mac keeps for the phone go out of date (the phone slept, or forgot this Mac): every link then
  // ends within a second or two, on an encryption timeout, and the phone never listens. Nothing repairs that by
  // itself, so after three such links, over a minute at least, this Mac's record of the phone is removed. A phone on
  // the Mac's Apple Account is then paired again by the system at once; another phone pairs again from Settings >
  // Bluetooth. An idle phone that drops the link also refuses the next few for a while (13 to 38 s on our test
  // Mac): removed then, its pairing was made again and dropped again about once a minute.
  func linkEnded(_ p: CBPeripheral) {
    let id = p.identifier
    held[id] = nil
    guard owners.contains(id.uuidString) else { return }
    // Listened on this link (the unsubscription may be told before the link's end): it is a drop, not a stale bond.
    if listened.remove(id) != nil || ready(id) {
      lost[id] = 0
      failed[id] = nil
      failingSince[id] = nil
      reachAfter[id] = nil
    } else {
      lost[id, default: 0] += 1
      failed[id, default: 0] += 1
      if failingSince[id] == nil { failingSince[id] = Date() }
      reachAfter[id] = Date().addingTimeInterval(min(30, pow(2, Double(failed[id]! - 1))))
      let unpair = NSSelectorFromString("unpairPeer:")
      if lost[id, default: 0] >= 3, Date().timeIntervalSince(failingSince[id]!) >= 60,
        Date().timeIntervalSince(repaired[id] ?? .distantPast) > 60,
        let a = centralAgent ?? agent, a.responds(to: unpair)
      {
        lost[id] = 0
        repaired[id] = Date()
        a.perform(unpair, with: p)
        emit(["event": "setup", "stage": "this Mac's pairing with the iPhone was out of date: removed, pairing again"])
      }
    }
    reachPhone()
  }
  func waiting(_ id: UUID) -> Bool { Date() < (reachAfter[id] ?? .distantPast) }
  func attachPhone() {
    guard let cm, cm.state == .poweredOn else { return }
    for p in cm.retrievePeripherals(withIdentifiers: Array(identities)) where held[p.identifier] == nil && !waiting(p.identifier) {
      held[p.identifier] = p
      cm.connect(p)
    }
    let known = ["180A", "1805", "180F", "7905F431-B5CE-4E99-A40F-4B1E122D00D0", "D0611E78-BBB4-4591-A5F8-487910AE4366", "9FA480E0-4967-4542-9390-D343DC5D04AE"]
    for p in cm.retrieveConnectedPeripherals(withServices: known.map { CBUUID(string: $0) })
    where held[p.identifier] == nil && !waiting(p.identifier) {
      held[p.identifier] = p
      cm.connect(p)
      emit(["event": "setup", "stage": "attached to phone identity \(p.identifier.uuidString.prefix(8))"])
    }
  }

  var pm: CBPeripheralManager!
  var name = "Manina"
  /// The phones that paired before: only they may pair again while the window is closed.
  var owners: Set<String> = []
  /// The window in which a phone that is not an owner may pair.
  var accepting = false
  /// Devices made owners while this window is open: each is made one once.
  var offered: Set<UUID> = []
  /// Devices found not to be a phone that mirrors (one on the same Apple Account bonds with this Mac by itself).
  var denied: Set<String> = []
  /// Phones whose HID host said it is suspended (the control point).
  var suspended: Set<UUID> = []
  var reports: [Int: CBMutableCharacteristic] = [:]  // the server's report number -> input report
  var dynamic: [ObjectIdentifier: Data] = [:]  // values served by read requests
  var writable: Set<ObjectIdentifier> = []
  var subscriptions: [UUID: Set<Int>] = [:]
  var centrals: [UUID: CBCentral] = [:]
  var adding: [CBMutableService] = []
  /// A report waiting for room to be sent, for each phone: one phone's backlog does not refuse another's report.
  /**
   * Reports waiting for room on a phone's link, in order, one per characteristic: a newer report of the same kind
   * takes the place of the one waiting (each report says the whole state of its buttons or keys). A release that
   * came while a press waited was refused before, and the press went out later: the button stayed down.
   */
  var pending: [UUID: [(ch: CBMutableCharacteristic, data: Data, ticket: Int)]] = [:]
  /// Each phone's own values of the reports and of what it wrote (the LEDs, the protocol mode): one phone reading a
  /// report never gets what was sent to another, a key held or a button down there.
  var own: [UUID: [ObjectIdentifier: Data]] = [:]
  /// Every central seen, bonded or not: each that is not bonded is asked to pair while the window is open.
  var seen: [UUID: CBCentral] = [:]
  /// When each central subscribed, for `single`.
  var subscribed: [UUID: Date] = [:]
  /// The server is one from before there could be several phones: it knows one phone, and names none.
  var single = false
  /// For `single`: the phone its reports go to, as that server's helper had it: the one listening that subscribed
  /// last (outside the window only the one owner may listen).
  func singlePhone() -> UUID? {
    subscriptions.keys.filter(ready).max { (subscribed[$0] ?? .distantPast) < (subscribed[$1] ?? .distantPast) }
  }
  /// A phone's HID host listens: it subscribes to the keyboard report on its bonded link.
  func ready(_ id: UUID) -> Bool {
    !suspended.contains(id) && allowed(id.uuidString) && subscriptions[id]?.contains(2) == true
  }
  var lastTouch: [String] = []
  var lastReady: [String]?
  func reportState(always: Bool = false) {
    let now = single ? [singlePhone()?.uuidString].compactMap { $0 } : subscriptions.keys.filter(ready).map(\.uuidString).sorted()
    for id in subscriptions.keys where ready(id) {
      listened.insert(id)
      failed[id] = nil
      failingSince[id] = nil
      reachAfter[id] = nil
    }
    let touch = now.filter { UUID(uuidString: $0).map { subscriptions[$0]?.contains(4) == true } ?? false }
    guard always || lastReady != now || lastTouch != touch else { return }
    lastTouch = touch
    if lastReady != now {
      // Why each owner is not listening: whether it subscribed to the reports, and whether its host said it is suspended.
      let why = owners.compactMap(UUID.init(uuidString:)).filter { !now.contains($0.uuidString) }.map { id in
        "\(short(id)): subscribed \((subscriptions[id] ?? []).sorted())\(suspended.contains(id) ? ", suspended" : "")"
      }
      logLine("listening: [\(now.map { String($0.prefix(8)) }.joined(separator: ", "))]")
      if !why.isEmpty { logLine("not listening: \(why.joined(separator: "; "))") }
    }
    lastReady = now
    if single {
      emit([
        "event": "hid", "ready": !now.isEmpty, "id": now.first ?? NSNull(),
        "detail": now.isEmpty ? "waiting for the iPhone to connect and pair" : "the iPhone is listening to the keyboard and pointer",
      ])
    } else {
      emit(["event": "hid", "ready": now, "touch": touch])
    }
  }

  // bluetoothd denies an incoming LE pairing request unless the process that owns the peripheral has a pairing
  // agent. A background helper gets none by default, so it registers CoreBluetooth's own agent (a private class).
  var agent: NSObject?
  var centralAgent: NSObject?
  func pairingAgent(of manager: CBManager?) -> NSObject? {
    let sel = NSSelectorFromString("sharedPairingAgent")
    guard let manager, manager.responds(to: sel),
      let a = manager.perform(sel)?.takeUnretainedValue() as? NSObject
    else { return nil }
    a.perform(NSSelectorFromString("setDelegate:"), with: self)
    return a
  }
  func isPaired(_ c: CBCentral) -> Bool {
    let peers = agent?.perform(NSSelectorFromString("retrievePairedPeers"))?.takeUnretainedValue() as? [CBPeer]
    return peers?.contains { $0.identifier == c.identifier } == true
  }
  // A phone can be listed as paired over classic Bluetooth even though it uses our LE keyboard.
  // unpairPeer: alone then leaves the pairing in place. Only on an explicit forget, ask macOS to
  // forget the same phone as in Bluetooth Settings. Never match by name or remove a cloud pairing.
  func forgetPhone(_ peer: CBPeer) {
    let lookup = NSSelectorFromString("deviceWithCBPeer:")
    let peripheral = NSSelectorFromString("peripheral"), remove = NSSelectorFromString("remove")
    guard owners.contains(peer.identifier.uuidString), IOBluetoothDevice.responds(to: lookup),
      let device = IOBluetoothDevice.perform(lookup, with: peer)?.takeUnretainedValue() as? IOBluetoothDevice,
      device.isPaired(), device.deviceClassMajor == BluetoothDeviceClassMajor(kBluetoothDeviceClassMajorPhone),
      device.responds(to: peripheral), device.responds(to: remove),
      let p = device.perform(peripheral)?.takeUnretainedValue() as? CBPeripheral, p.identifier == peer.identifier
    else { return }
    typealias Flag = @convention(c) (AnyObject, Selector) -> Bool
    for name in ["isiCloudPaired", "isMCPaired"] {
      let sel = NSSelectorFromString(name)
      guard device.responds(to: sel), !unsafeBitCast(device.method(for: sel), to: Flag.self)(device, sel) else { return }
    }
    device.perform(remove)
  }
  func allowed(_ id: String) -> Bool { !denied.contains(id) && (owners.contains(id) || accepting) }
  /// A phone that listens to the reports is bonded (they need an encrypted link). One that bonded with this Mac
  /// before never pairs again, so while a new phone may pair, a device listening that is not an owner becomes one,
  /// once in each window. No owner is replaced by it: the server says which of its phones it is, if any.
  func adopt() {
    guard accepting else { return }
    if single {
      // One owner, replaced by the phone listening, as that server's helper did.
      guard let id = singlePhone(), !owners.contains(id.uuidString) else { return }
      owners = [id.uuidString]
      emit(["event": "paired", "id": id.uuidString])
      return
    }
    for (id, subscribed) in subscriptions where !subscribed.isEmpty && !offered.contains(id) {
      guard allowed(id.uuidString), !owners.contains(id.uuidString) else { continue }
      offered.insert(id)
      owners.insert(id.uuidString)
      emit(["event": "paired", "id": id.uuidString])
    }
  }
  // The keyboard and pointer need a bonded link. iOS does not start pairing by itself with a Mac on its own
  // Apple Account (that link is encrypted by the account's keys), so it is asked for from this side, and again
  // while the phone is not bonded: iOS ignores a request that follows a failed pairing too closely.
  var asked: [UUID: (Int, Date)] = [:]
  func requestPairing(_ c: CBCentral) {
    seen[c.identifier] = c
    attachPhone()
    // Asked for only while a phone may pair: outside that, the keys that are there are the ones to use.
    guard accepting, let a = agent, allowed(c.identifier.uuidString), !isPaired(c) else { return }
    let (count, last) = asked[c.identifier] ?? (0, .distantPast)
    guard count < 10, Date().timeIntervalSince(last) > 12 else { return }
    asked[c.identifier] = (count + 1, Date())
    emit(["event": "setup", "stage": "requesting Bluetooth pairing"])
    a.perform(NSSelectorFromString("pairPeer:"), with: c)
  }
  @objc(pairingAgent:peerDidRequestPairing:type:passkey:)
  func pairingAgent(_ a: NSObject, peerDidRequestPairing peer: CBPeer, type: Int, passkey: NSNumber?) {
    // The owners may pair again at any time. Another phone is accepted only while the window is open.
    let accept = allowed(peer.identifier.uuidString)
    emit(["event": "setup", "stage": accept ? "accepting Bluetooth pairing" : "Bluetooth pairing denied: not the paired iPhone"])
    let sel = NSSelectorFromString("respondToPairingRequest:type:accept:data:")
    guard a.responds(to: sel) else { return }
    typealias Fn = @convention(c) (AnyObject, Selector, AnyObject, Int, Bool, AnyObject?) -> Void
    unsafeBitCast(a.method(for: sel), to: Fn.self)(a, sel, peer, type, accept, nil)
  }
  @objc(pairingAgent:peerDidCompletePairing:)
  func pairingAgent(_ a: NSObject, peerDidCompletePairing peer: CBPeer) {
    emit(["event": "setup", "stage": "Bluetooth pairing complete"])
    if single {
      guard !owners.contains(peer.identifier.uuidString) else { return }
      owners = [peer.identifier.uuidString]
      emit(["event": "paired", "id": peer.identifier.uuidString, "fresh": true])
      return
    }
    guard owners.insert(peer.identifier.uuidString).inserted else { return }
    offered.insert(peer.identifier)
    // Paired now, on the iPhone: the newest pairing, taken before any device that only began to listen (`adopt`).
    emit(["event": "paired", "id": peer.identifier.uuidString, "fresh": true])
  }
  @objc(pairingAgent:peerDidFailToCompletePairing:error:)
  func pairingAgent(_ a: NSObject, peerDidFailToCompletePairing peer: CBPeer, error: NSError?) {
    // A phone that has forgotten this Mac pairs afresh, and bluetoothd refuses while it still holds the old keys
    // (status 4815, "Unknown error"). `manina iphone forget` removes them (`unpair`); forgotten on the iPhone alone,
    // this Mac's record of that phone is dropped here, so that the phone's next attempt is a first pairing.
    let id = peer.identifier.uuidString
    let known = (a.perform(NSSelectorFromString("retrievePairedPeers"))?.takeUnretainedValue() as? [CBPeer])?
      .contains { $0.identifier == peer.identifier } == true
    let unpair = NSSelectorFromString("unpairPeer:")
    if known, allowed(id), a.responds(to: unpair) {
      a.perform(unpair, with: peer)
      asked[peer.identifier] = nil
      emit(["event": "setup", "stage": "the iPhone had forgotten this Mac: its old pairing is removed here, pair again on the iPhone"])
      return
    }
    emit(["event": "setup", "stage": "Bluetooth pairing failed: \(error?.localizedDescription ?? "unknown")"])
  }
  @objc(pairingAgent:peerDidUnpair:)
  func pairingAgent(_ a: NSObject, peerDidUnpair peer: CBPeer) {}

  func services() -> [CBMutableService] {
    let read: CBAttributePermissions = [.readEncryptionRequired]
    let both: CBAttributePermissions = [.readEncryptionRequired, .writeEncryptionRequired]
    func ch(_ id: Int, _ p: CBCharacteristicProperties, _ v: Data?, _ perm: CBAttributePermissions)
      -> CBMutableCharacteristic
    { CBMutableCharacteristic(type: sig(id), properties: p, value: v, permissions: perm) }
    // A value served on request (not a fixed one) tells this side which central is reading.
    func served(_ id: Int, _ value: Data) -> CBMutableCharacteristic {
      let c = ch(id, .read, nil, [.readable])
      dynamic[ObjectIdentifier(c)] = value
      return c
    }
    let control = ch(0x2A4C, .writeWithoutResponse, nil, [.writeEncryptionRequired])
    let mode = ch(0x2A4E, [.read, .writeWithoutResponse], nil, both)
    dynamic[ObjectIdentifier(mode)] = Data([1])
    writable = [ObjectIdentifier(control), ObjectIdentifier(mode)]
    var list = [
      ch(0x2A4A, .read, Data([0x11, 1, 0, 3]), read),
      ch(0x2A4B, .read, mouseMap + keyboardMap + consumerMap + touchMap, read),
      control, mode,
    ]
    reports.removeAll()
    for shape in reportShapes {
      let r = ch(0x2A4D, [.read, .notifyEncryptionRequired], nil, read)
      r.descriptors = [CBMutableDescriptor(type: sig(0x2908), value: Data([UInt8(shape.wire), 1]) as NSData)]
      dynamic[ObjectIdentifier(r)] = Data(count: shape.length)
      reports[shape.id] = r
      list.append(r)
    }
    let led = ch(0x2A4D, [.read, .write, .writeWithoutResponse], nil, both)
    led.descriptors = [CBMutableDescriptor(type: sig(0x2908), value: Data([2, 2]) as NSData)]
    dynamic[ObjectIdentifier(led)] = Data([0])
    writable.insert(ObjectIdentifier(led))
    // Keep the LED at its old position for peers with cached handles.
    list.insert(led, at: list.count - 1)
    let maximum = ch(0x2A4D, .read, nil, read)
    maximum.descriptors = [CBMutableDescriptor(type: sig(0x2908), value: Data([5, 3]) as NSData)]
    dynamic[ObjectIdentifier(maximum)] = Data([2])
    list.append(maximum)
    let hid = CBMutableService(type: sig(0x1812), primary: true)
    hid.characteristics = list
    // The phone reads these before the link is bonded: that is how this side learns who to ask for pairing.
    let battery = CBMutableService(type: sig(0x180F), primary: true)
    battery.characteristics = [served(0x2A19, Data([100]))]
    let info = CBMutableService(type: sig(0x180A), primary: true)
    info.characteristics = [
      served(0x2A29, Data("Manina".utf8)),
      // The PnP ID the pointer's travel was measured with.
      served(0x2A50, Data([2, 0x3A, 0x30, 0x1F, 0x84, 0x01, 0x01])),
    ]
    return [hid, battery, info]
  }
  func peripheralManagerDidUpdateState(_ pm: CBPeripheralManager) {
    emit(["event": "radio", "state": pm.state.rawValue])
    guard pm.state == .poweredOn else {
      subscriptions.removeAll()
      dropped()
      return
    }
    if agent == nil { agent = pairingAgent(of: pm) }
    pm.removeAllServices()
    dynamic.removeAll()
    subscriptions.removeAll()
    adding = services()
    pm.add(adding.removeFirst())
  }
  func peripheralManager(_ pm: CBPeripheralManager, didAdd service: CBService, error: Error?) {
    if let error {
      emit(["event": "error", "message": error.localizedDescription])
      return
    }
    guard adding.isEmpty else {
      pm.add(adding.removeFirst())
      return
    }
    pm.startAdvertising([
      CBAdvertisementDataLocalNameKey: name,
      CBAdvertisementDataServiceUUIDsKey: [CBUUID(string: "1812")],
    ])
  }
  func peripheralManagerDidStartAdvertising(_ pm: CBPeripheralManager, error: Error?) {
    emit(["event": error == nil ? "advertising" : "error", "message": error?.localizedDescription ?? name])
  }
  func peripheralManager(_ pm: CBPeripheralManager, central c: CBCentral, didSubscribeTo ch: CBCharacteristic) {
    guard let id = reports.first(where: { $0.value === ch })?.key else { return }
    subscriptions[c.identifier, default: []].insert(id)
    centrals[c.identifier] = c
    subscribed[c.identifier] = Date()
    // Every device bonded with this Mac may subscribe: only an owner, or a new phone while one may pair, listens,
    // and a report goes to the one phone it is addressed to (2026-12-01: a phone on the Mac's Apple Account took
    // the pointer while another phone mirrored).
    emit(["event": "setup", "stage": "the iPhone subscribed to report \(id)"])
    adopt()
    requestPairing(c)
    reportState()
  }
  /// A report waiting for a phone that no longer listens is not sent; with `all`, none is.
  func dropped(all: Bool = false) {
    for (id, queue) in pending where all || !ready(id) {
      queue.forEach { ack($0.ticket, false) }
      pending[id] = nil
    }
    reportState()
  }
  func peripheralManager(_ pm: CBPeripheralManager, central c: CBCentral, didUnsubscribeFrom ch: CBCharacteristic) {
    guard let id = reports.first(where: { $0.value === ch })?.key else { return }
    subscriptions[c.identifier]?.remove(id)
    // Gone, or no longer listening: what it is read again starts from nothing held (a drag cut off leaves no button down).
    own[c.identifier]?[ObjectIdentifier(ch)] = nil
    dropped()
  }
  func peripheralManager(_ pm: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
    requestPairing(request.central)
    let key = ObjectIdentifier(request.characteristic)
    guard let bytes = own[request.central.identifier]?[key] ?? dynamic[key] else {
      pm.respond(to: request, withResult: .readNotPermitted)
      return
    }
    guard request.offset <= bytes.count else {
      pm.respond(to: request, withResult: .invalidOffset)
      return
    }
    request.value = bytes.subdata(in: request.offset..<bytes.count)
    pm.respond(to: request, withResult: .success)
  }
  func peripheralManager(_ pm: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
    guard let first = requests.first else { return }
    guard requests.allSatisfy({ writable.contains(ObjectIdentifier($0.characteristic)) }) else {
      pm.respond(to: first, withResult: .writeNotPermitted)
      return
    }
    for req in requests {
      guard let d = req.value, d.count == 1 else { continue }
      if req.characteristic.uuid == sig(0x2A4C) {
        logLine("control point: \(short(req.central.identifier)) \(d[0] == 0 ? "suspend" : "exit suspend")")
        if d[0] == 0 { suspend(req.central.identifier) } else { suspended.remove(req.central.identifier) }
      } else {
        own[req.central.identifier, default: [:]][ObjectIdentifier(req.characteristic)] = d
      }
    }
    pm.respond(to: first, withResult: .success)
    reportState()
  }
  func suspend(_ id: UUID) {
    suspended.insert(id)
    // The host can resume before the link has room again. Keep a queued release, but never replay a move or press.
    guard let mouse = reports[2], let item = pending[id]?.first(where: { $0.ch === mouse }),
      item.data.contains(where: { $0 != 0 }) else { return }
    pending[id]?.removeAll { $0.ch === mouse }
    if pending[id]?.isEmpty == true { pending[id] = nil }
    own[id]?[ObjectIdentifier(mouse)] = nil
    ack(item.ticket, false)
  }
  /** Ticket 0 is the helper's own report (`finish`): no one waits for it. */
  func ack(_ ticket: Int, _ ok: Bool) { if ticket != 0 { emit(["event": "ack", "ticket": ticket, "ok": ok]) } }
  func peripheralManagerIsReady(toUpdateSubscribers pm: CBPeripheralManager) {
    for id in Array(pending.keys) {
      guard let phone = centrals[id] else { continue }
      while let next = pending[id]?.first {
        // No room again: the rest wait for the next call.
        guard pm.updateValue(next.data, for: next.ch, onSubscribedCentrals: [phone]) else { return }
        pending[id]!.removeFirst()
        ack(next.ticket, true)
      }
      pending[id] = nil
    }
  }
  func input(_ m: Message) {
    switch m["op"] as? String {
    case "init":
      name = m["name"] as? String ?? name
      single = m["owners"] == nil
      owners = Set(m["owners"] as? [String] ?? [m["owner"] as? String].compactMap { $0 })
      denied = Set(m["denied"] as? [String] ?? [])
      accepting = m["accepting"] as? Bool == true
      pm = CBPeripheralManager(delegate: self, queue: .main)
      cm = CBCentralManager(delegate: self, queue: .main)
    case "owners":
      owners = Set(m["ids"] as? [String] ?? [])
      failed.removeAll()
      failingSince.removeAll()
      reachAfter.removeAll()
      dropped()
      reachPhone()
    case "accept":
      accepting = m["on"] as? Bool == true
      if accepting { offered.removeAll(); asked.removeAll() }
      adopt()
      dropped()
      if accepting { seen.values.forEach(requestPairing) }
    case "deny":
      guard let id = m["id"] as? String else { return }
      denied.insert(id)
      owners.remove(id)
      dropped()
      reportState(always: true)
    case "identity":
      // The id bluetoothd used for a pairing request it denied: the phone under its private address.
      guard let id = (m["id"] as? String).flatMap(UUID.init(uuidString:)) else { return }
      identities.insert(id)
      attachPhone()
    case "state":
      reachPhone()
      seen.values.forEach(requestPairing)
      reportState(always: true)
    case "unpair":
      // A phone forgotten here (`manina iphone forget`): bluetoothd would keep its keys, and the phone's next first
      // pairing would fail once on them (4815) before `peerDidFailToCompletePairing` removed them. Only when it is
      // forgotten: a paired phone that is asleep as a window opens ("pair") reconnects by itself, and removed, it
      // would have to pair again. A device turned away (`denied`) is more likely a phone on this Mac's Apple Account,
      // whose pairing is the Mac's own: it stays.
      guard m["why"] as? String == "forget", let a = centralAgent ?? agent,
        let peers = a.perform(NSSelectorFromString("retrievePairedPeers"))?.takeUnretainedValue() as? [CBPeer]
      else { return }
      let ids = Set(m["ids"] as? [String] ?? []).subtracting(denied), unpair = NSSelectorFromString("unpairPeer:")
      for peer in peers where ids.contains(peer.identifier.uuidString) && a.responds(to: unpair) {
        seen[peer.identifier] = nil
        forgetPhone(peer)
        a.perform(unpair, with: peer)
        logLine("requested unpair for \(short(peer.identifier)): forgotten")
      }
    case "stop":
      finish()
    case "hid":
      guard let ticket = m["ticket"] as? Int else { return }
      let named = (m["to"] as? String).flatMap(UUID.init(uuidString:))
      guard !ending, let to = single ? singlePhone() : named, ready(to),
        let phone = centrals[to], let ch = reports[m["report"] as? Int ?? 0],
        let d = (m["data"] as? String).flatMap({ Data(base64Encoded: $0) }),
        dynamic[ObjectIdentifier(ch)]?.count == d.count,
        ch !== reports[4] || (subscriptions[to]?.contains(4) == true && d[12] <= 2)
      else {
        ack(ticket, false)
        return
      }
      own[to, default: [:]][ObjectIdentifier(ch)] = d
      deliver(d, ch, to: to, phone, ticket)
    default: break
    }
  }
  var ending = false
  /** One report to a phone now, or once its link has room: it takes the place of a waiting one of its kind. */
  func deliver(_ d: Data, _ ch: CBMutableCharacteristic, to: UUID, _ phone: CBCentral, _ ticket: Int) {
    var queue = pending[to] ?? []
    if queue.isEmpty, pm.updateValue(d, for: ch, onSubscribedCentrals: [phone]) {
      ack(ticket, true)
      return
    }
    for old in queue where old.ch === ch { ack(old.ticket, false) }
    queue.removeAll { $0.ch === ch }
    queue.append((ch, d, ticket))
    pending[to] = queue
  }
  /**
   * Before the helper ends (stopped, or the server gone): every phone that listens gets one report with nothing
   * held, for the pointer, the keyboard and the consumer keys, and the helper waits up to a second for them to
   * go out. The link can outlive the helper (the Mac and the iPhone share it for other things), and the phone
   * kept the last button state it had: a button down stayed down, and touches on the phone went wrong until it
   * restarted.
   */
  func finish() {
    guard !ending else { return }
    ending = true
    for (id, subscribed) in subscriptions where ready(id) {
      guard let phone = centrals[id] else { continue }
      for (report, ch) in reports where subscribed.contains(report) {
        let length = dynamic[ObjectIdentifier(ch)]?.count ?? 0
        own[id, default: [:]][ObjectIdentifier(ch)] = Data(count: length)
        deliver(Data(count: length), ch, to: id, phone, 0)
      }
    }
    let until = Date().addingTimeInterval(1)
    func end() {
      guard pending.values.allSatisfy(\.isEmpty) || Date() >= until else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.02, execute: end)
        return
      }
      dropped(all: true)
      pm?.stopAdvertising()
      exit(0)
    }
    end()
  }
}

func runRadio() -> Never {
  // A write to the pipe of a server that is gone fails with EPIPE instead of ending the helper.
  signal(SIGPIPE, SIG_IGN)
  let radio = Radio()
  DispatchQueue.global().async {
    while let line = readLine(), let data = line.data(using: .utf8),
      let m = (try? JSONSerialization.jsonObject(with: data)) as? Message
    {
      DispatchQueue.main.async { radio.input(m) }
    }
    DispatchQueue.main.async { radio.finish() }
  }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  app.run()
  exit(0)
}

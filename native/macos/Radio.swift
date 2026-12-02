// A Bluetooth LE keyboard and pointer for one iPhone: HID over GATT on this Mac's own radio.
// stdin, one JSON object per line:
//   {"op":"init","name":…,"owner":ID or null,"accepting":bool,"denied":[ID]}   start; `owner` is the phone that
//                                                                paired before, `denied` devices never get the reports
//   {"op":"accept","on":bool}                                     open or close the window for a new phone
//   {"op":"identity","id":UUID}                                   another identity of the phone (see attachPhone)
//   {"op":"deny","id":UUID}                                       a device that is not the mirroring phone: no reports
//   {"op":"hid","ticket":N,"report":1|2|3,"data":base64}          send one input report
//   {"op":"state"}                                                report whether the phone is listening
//   {"op":"stop"}
// stdout, one JSON object per line: radio, advertising, error, setup, hid, paired, ack.
import AppKit
import CoreBluetooth
import Foundation

typealias Message = [String: Any]

func emit(_ value: Message) {
  guard var data = try? JSONSerialization.data(withJSONObject: value) else { return }
  data.append(10)
  FileHandle.standardOutput.write(data)
}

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

/// The reports the server sends, by its own numbers: the report's id on the wire and its length.
let reportShapes: [(id: Int, wire: Int, length: Int)] = [(2, 1, 5), (1, 2, 8), (3, 3, 2)]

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
    guard let cm, cm.state == .poweredOn, let id = owner.flatMap(UUID.init(uuidString:)), held[id] == nil,
      let p = cm.retrievePeripherals(withIdentifiers: [id]).first
    else { return }
    held[id] = p
    cm.connect(p)
  }
  /// Links to the phone that ended before it listened, one after another.
  var lost = 0
  var repaired = Date.distantPast
  func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
    if p.identifier.uuidString == owner { emit(["event": "setup", "stage": "reached the iPhone"]) }
  }
  func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
    linkEnded(p)
  }
  func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
    linkEnded(p)
  }
  // The keys this Mac keeps for the phone go out of date (the phone slept, or forgot this Mac): every link then
  // ends within a second or two, on an encryption timeout, and the phone never listens. Nothing repairs that by
  // itself, so after three such links this Mac's record of the phone is removed. A phone on the Mac's Apple
  // Account is then paired again by the system at once; another phone pairs again from Settings > Bluetooth.
  func linkEnded(_ p: CBPeripheral) {
    held[p.identifier] = nil
    guard p.identifier.uuidString == owner else { return }
    if ready {
      lost = 0
    } else {
      lost += 1
      let unpair = NSSelectorFromString("unpairPeer:")
      if lost >= 3, Date().timeIntervalSince(repaired) > 60, let a = centralAgent ?? agent, a.responds(to: unpair) {
        lost = 0
        repaired = Date()
        a.perform(unpair, with: p)
        emit(["event": "setup", "stage": "this Mac's pairing with the iPhone was out of date: removed, pairing again"])
      }
    }
    reachPhone()
  }
  func attachPhone() {
    guard let cm, cm.state == .poweredOn else { return }
    for p in cm.retrievePeripherals(withIdentifiers: Array(identities)) where held[p.identifier] == nil {
      held[p.identifier] = p
      cm.connect(p)
    }
    let known = ["180A", "1805", "180F", "7905F431-B5CE-4E99-A40F-4B1E122D00D0", "D0611E78-BBB4-4591-A5F8-487910AE4366", "9FA480E0-4967-4542-9390-D343DC5D04AE"]
    for p in cm.retrieveConnectedPeripherals(withServices: known.map { CBUUID(string: $0) })
    where held[p.identifier] == nil {
      held[p.identifier] = p
      cm.connect(p)
      emit(["event": "setup", "stage": "attached to phone identity \(p.identifier.uuidString.prefix(8))"])
    }
  }

  var pm: CBPeripheralManager!
  var name = "Manina"
  /// The phone that paired before: only it may pair again while the window is closed.
  var owner: String?
  /// The window in which a phone that is not the owner may pair.
  var accepting = false
  /// Devices found not to be the phone that mirrors (one on the same Apple Account bonds with this Mac by itself).
  var denied: Set<String> = []
  var suspended = false
  var reports: [Int: CBMutableCharacteristic] = [:]  // the server's report number -> input report
  var dynamic: [ObjectIdentifier: Data] = [:]  // values served by read requests
  var writable: Set<ObjectIdentifier> = []
  var subscriptions: [UUID: Set<Int>] = [:]
  var centrals: [UUID: CBCentral] = [:]
  var adding: [CBMutableService] = []
  var pending: (CBMutableCharacteristic, Data, Int)?
  /// The phone's HID host: it subscribes to the reports on its bonded link.
  var phone: CBCentral?
  /// The last central seen at all, bonded or not: the one a pairing request goes to.
  var seen: CBCentral?
  var ready: Bool {
    guard !suspended, let phone else { return false }
    return subscriptions[phone.identifier]?.contains(2) == true
  }
  var lastReady: Bool?
  func reportState(always: Bool = false) {
    guard always || lastReady != ready else { return }
    lastReady = ready
    emit([
      "event": "hid", "ready": ready, "id": phone?.identifier.uuidString ?? NSNull(),
      "detail": ready ? "the iPhone is listening to the keyboard and pointer" : "waiting for the iPhone to connect and pair",
    ])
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
  func allowed(_ id: String) -> Bool { !denied.contains(id) && (owner == nil ? accepting : owner == id || accepting) }
  /// A phone that listens to the reports is bonded (they need an encrypted link). One that bonded with this Mac
  /// before never pairs again, so while a new phone may pair, the one listening becomes the owner.
  func adopt() {
    guard accepting, let phone, allowed(phone.identifier.uuidString), subscriptions[phone.identifier]?.isEmpty == false
    else { return }
    let id = phone.identifier.uuidString
    guard owner != id else { return }
    owner = id
    emit(["event": "paired", "id": id])
  }
  // The keyboard and pointer need a bonded link. iOS does not start pairing by itself with a Mac on its own
  // Apple Account (that link is encrypted by the account's keys), so it is asked for from this side, and again
  // while the phone is not bonded: iOS ignores a request that follows a failed pairing too closely.
  var asked: [UUID: (Int, Date)] = [:]
  func requestPairing(_ c: CBCentral) {
    seen = c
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
    // One phone owns the keyboard and pointer. Another is accepted only while the window is open.
    let accept = allowed(peer.identifier.uuidString)
    emit(["event": "setup", "stage": accept ? "accepting Bluetooth pairing" : "Bluetooth pairing denied: not the paired iPhone"])
    let sel = NSSelectorFromString("respondToPairingRequest:type:accept:data:")
    guard a.responds(to: sel) else { return }
    typealias Fn = @convention(c) (AnyObject, Selector, AnyObject, Int, Bool, AnyObject?) -> Void
    unsafeBitCast(a.method(for: sel), to: Fn.self)(a, sel, peer, type, accept, nil)
  }
  @objc(pairingAgent:peerDidCompletePairing:)
  func pairingAgent(_ a: NSObject, peerDidCompletePairing peer: CBPeer) {
    owner = peer.identifier.uuidString
    emit(["event": "setup", "stage": "Bluetooth pairing complete"])
    emit(["event": "paired", "id": peer.identifier.uuidString])
  }
  @objc(pairingAgent:peerDidFailToCompletePairing:error:)
  func pairingAgent(_ a: NSObject, peerDidFailToCompletePairing peer: CBPeer, error: NSError?) {
    // A phone that has forgotten this Mac pairs afresh, and bluetoothd refuses while it still holds the old keys
    // (status 4815, "Unknown error"). Nothing else removes them: this Mac's record of that phone is dropped here,
    // so that the phone's next attempt is a first pairing.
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
      ch(0x2A4B, .read, mouseMap + keyboardMap + consumerMap, read),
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
    list.append(led)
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
      dropped()
      subscriptions.removeAll()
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
    // Every device bonded with this Mac may subscribe: only the owner, or a new phone while one may pair, gets the
    // reports (2026-12-01: a phone on the Mac's Apple Account took the pointer while another phone mirrored).
    if allowed(c.identifier.uuidString) { phone = c }
    emit(["event": "setup", "stage": "the iPhone subscribed to report \(id)"])
    adopt()
    requestPairing(c)
    reportState()
  }
  func dropped() {
    if let (_, _, ticket) = pending {
      ack(ticket, false)
      pending = nil
    }
    reportState()
  }
  func peripheralManager(_ pm: CBPeripheralManager, central c: CBCentral, didUnsubscribeFrom ch: CBCharacteristic) {
    guard let id = reports.first(where: { $0.value === ch })?.key else { return }
    subscriptions[c.identifier]?.remove(id)
    if subscriptions[c.identifier]?.isEmpty == true, phone?.identifier == c.identifier { phone = nil }
    dropped()
  }
  func peripheralManager(_ pm: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
    requestPairing(request.central)
    guard let bytes = dynamic[ObjectIdentifier(request.characteristic)] else {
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
        suspended = d[0] == 0
      } else if req.characteristic.uuid == sig(0x2A4D) {
        dynamic[ObjectIdentifier(req.characteristic)] = d
      }
    }
    pm.respond(to: first, withResult: .success)
    reportState()
  }
  func ack(_ ticket: Int, _ ok: Bool) { emit(["event": "ack", "ticket": ticket, "ok": ok]) }
  func peripheralManagerIsReady(toUpdateSubscribers pm: CBPeripheralManager) {
    guard let (ch, data, ticket) = pending, let phone else { return }
    if pm.updateValue(data, for: ch, onSubscribedCentrals: [phone]) {
      pending = nil
      ack(ticket, true)
    }
  }
  func input(_ m: Message) {
    switch m["op"] as? String {
    case "init":
      name = m["name"] as? String ?? name
      owner = m["owner"] as? String
      denied = Set(m["denied"] as? [String] ?? [])
      accepting = m["accepting"] as? Bool == true
      pm = CBPeripheralManager(delegate: self, queue: .main)
      cm = CBCentralManager(delegate: self, queue: .main)
    case "accept":
      accepting = m["on"] as? Bool == true
      adopt()
      if accepting, let seen { requestPairing(seen) }
    case "deny":
      guard let id = m["id"] as? String else { return }
      denied.insert(id)
      if owner == id { owner = nil }
      if phone?.identifier.uuidString == id {
        // another phone already listening, and allowed, takes over
        phone = centrals.first { subscriptions[$0.key]?.contains(2) == true && allowed($0.key.uuidString) }?.value
        adopt()
      }
      reportState(always: true)
    case "identity":
      // The id bluetoothd used for a pairing request it denied: the phone under its private address.
      guard let id = (m["id"] as? String).flatMap(UUID.init(uuidString:)) else { return }
      identities.insert(id)
      attachPhone()
    case "state":
      reachPhone()
      if let seen { requestPairing(seen) }
      reportState(always: true)
    case "stop":
      dropped()
      pm?.stopAdvertising()
      exit(0)
    case "hid":
      guard let ticket = m["ticket"] as? Int else { return }
      guard ready, pending == nil, let phone, let ch = reports[m["report"] as? Int ?? 0],
        let d = (m["data"] as? String).flatMap({ Data(base64Encoded: $0) }),
        dynamic[ObjectIdentifier(ch)]?.count == d.count
      else {
        ack(ticket, false)
        return
      }
      dynamic[ObjectIdentifier(ch)] = d
      if pm.updateValue(d, for: ch, onSubscribedCentrals: [phone]) {
        ack(ticket, true)
      } else {
        pending = (ch, d, ticket)
      }
    default: break
    }
  }
}

func runRadio() -> Never {
  let radio = Radio()
  DispatchQueue.global().async {
    while let line = readLine(), let data = line.data(using: .utf8),
      let m = (try? JSONSerialization.jsonObject(with: data)) as? Message
    {
      DispatchQueue.main.async { radio.input(m) }
    }
    DispatchQueue.main.async {
      radio.dropped()
      exit(0)
    }
  }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  app.run()
  exit(0)
}

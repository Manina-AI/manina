import CoreBluetooth
import Foundation

// Model a full link by starting with reports waiting for room. No Bluetooth manager is started.
let radio = Radio()
let mouse = CBMutableCharacteristic(type: sig(0x2A4D), properties: .notify, value: nil, permissions: [])
let key = ObjectIdentifier(mouse)
radio.reports[2] = mouse
let a = UUID(), b = UUID()
let down = Data([1, 0, 0, 0, 0]), move = Data([0, 4, 0, 0, 0]), release = Data(count: 5)
radio.pending[b] = [(mouse, move, 3)]
radio.own[b] = [key: move]

for (ticket, data) in [(1, down), (2, move), (4, release)] {
  radio.pending[a] = [(mouse, data, ticket)]
  radio.own[a] = [key: data]
  radio.suspend(a)
  radio.suspend(a)
  radio.suspended.remove(a)
  precondition(radio.pending[a]?.map(\.data) ?? [] == (data == release ? [release] : []))
  precondition(radio.own[a]?[key] ?? release == release)
}
precondition(radio.pending[b]?.map(\.data) == [move])
precondition(radio.own[b]?[key] == move)

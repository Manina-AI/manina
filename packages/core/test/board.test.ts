import { expect, test } from "bun:test"
import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto"
import { boardHelper, pairKey, record, records, seal, sessionKeys, unseal, type Port } from "../src/device/iphone/board.ts"

const hex = (text: string) => Buffer.from(text, "hex")
const raw = (key: ReturnType<typeof createPublicKey>) => Buffer.from(key.export({ format: "jwk" }).x!, "base64url")

test("keys and frames are the ones the board's firmware makes", () => {
  // From cli/testdata/vectors.json of the board's repository, which its firmware is tested with.
  const ours = hex("07a37cbc142093c8b755dc1b10e86cb426374ad16aa853ed0bdfc0b2b86d1c7c")
  const own = createPrivateKey({ key: { kty: "OKP", crv: "X25519", x: ours.toString("base64url"), d: hex("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20").toString("base64url") }, format: "jwk" })
  const key = pairKey(own, ours, hex("5714769d116bf76436ae74bc793d2c30ad1903c59ac5273805c7e2698b410c36"))
  expect(key.toString("hex")).toBe("efcbf0a5e51d114b9d6c9570183c9e44cb623c0581ee3ae762c00d6acc18fbf9")
  const [to, from] = sessionKeys(key, hex("101112131415161718191a1b1c1d1e1f"), hex("202122232425262728292a2b2c2d2e2f"))
  expect(seal(to, "C", 1, Buffer.from("c7 ping")).toString("hex")).toBe("100100000068afc0f78c919458f5b70b4012515053649a24")
  expect(unseal(from, "B", hex("1002000000caf6fbb8977c45ee4dff70db24f7ebd04d"))).toEqual({ count: 2, text: Buffer.from("r7 ok") })
})

/** A board plugged in: its side of the link, with the phone listening once `phone` is true. */
function fakeBoard() {
  const board = { input: "usb", phone: false, commands: [] as string[], plain: "", tell: () => {} }
  const open = (): Port => {
    let out!: ReadableStreamDefaultController<Uint8Array>
    const output = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) })
    const mac = (key: Buffer, ...parts: (string | Buffer)[]) => parts.reduce((h, p) => h.update(p), createHmac("sha256", key)).digest().subarray(0, 16)
    const id = hex("246f28aa6ad5"), nonce = Buffer.alloc(16, 7)
    let key: Buffer, fromComputer: Buffer, toComputer: Buffer
    let sent = 0
    const say = (text: string) => out.enqueue(record(seal(toComputer, "B", ++sent, Buffer.from(text))))
    board.tell = () => say("s" + JSON.stringify({ name: "ESP32 Agent 6AD5", hidm: board.input, hid: board.phone ? "ok" : "off", up: 200_000, ble: { n: 0 } }))
    const read = records()
    return {
      output,
      close: () => {},
      write(bytes) {
        if (Buffer.from(bytes).toString().startsWith("0 ")) return void (board.plain += Buffer.from(bytes))
        for (const frame of read(bytes)) {
          if (frame[0] === 1) {
            const pair = generateKeyPairSync("x25519")
            key = pairKey(pair.privateKey, frame.subarray(1, 33), raw(pair.publicKey), "board")
            out.enqueue(Buffer.from("[12] a log line\n"))
            out.enqueue(record(Buffer.concat([Buffer.of(0x81), raw(pair.publicKey), id, mac(key, "paired", frame.subarray(33))])))
          } else if (frame[0] === 2) {
            ;[fromComputer, toComputer] = sessionKeys(key, frame.subarray(17), nonce)
            sent = 0
            out.enqueue(record(Buffer.concat([Buffer.of(0x82), nonce, id, mac(key, "hello", frame.subarray(17), nonce)])))
          } else {
            const [n, ...rest] = unseal(fromComputer, "C", frame)!.text.subarray(1).toString().split(" ")
            board.commands.push(rest.join(" "))
            if (rest[0] === "hidmode") {
              board.input = "ble" // it starts again
              return out.close()
            }
            say(`r${n} ${rest[0] === "type" ? "err typed 3 of 5: budget" : "ok"}`)
            if (rest[0] === "ping") board.tell()
          }
        }
      },
    }
  }
  return { board, plug: { wait: async () => {}, open } }
}

test("an ESP32 board plugged in is switched to Bluetooth input, pairs a new iPhone, and carries out whole commands", async () => {
  const { board, plug } = fakeBoard()
  const helper = boardHelper(plug)
  const events: any[] = []
  void (async () => {
    for await (const chunk of helper.output) events.push(...new TextDecoder().decode(chunk).trim().split("\n").map((line) => JSON.parse(line)))
  })()
  const until = async (seen: () => unknown) => {
    for (let i = 0; i < 500 && !seen(); i++) await Bun.sleep(10)
    expect(seen()).toBeTruthy()
  }
  const send = (m: object) => helper.write(JSON.stringify(m) + "\n")
  send({ op: "init", name: "Manina", owners: [], accepting: false, denied: [] })
  await until(() => events.some((e) => e.event === "board" && e.name === "ESP32 Agent 6AD5"))
  expect(board.commands).toEqual(["ping", "hidmode ble", "ping"])
  expect(events.find((e) => e.event === "radio")).toEqual({ event: "radio", state: 5 })

  // It started more than three minutes ago and lets no new phone pair by itself: it is asked to, once.
  send({ op: "accept", on: true })
  board.tell()
  board.tell()
  await Bun.sleep(20)
  expect(board.plain).toBe("0 unpair\n")
  board.phone = true
  board.tell()
  await until(() => events.some((e) => e.event === "paired"))
  expect(events.find((e) => e.event === "paired")).toEqual({ event: "paired", id: "board:246f28aa6ad5", fresh: true })
  expect(events.at(-1)).toEqual({ event: "hid", ready: ["board:246f28aa6ad5"] })

  send({ op: "command", ticket: 1, line: "move 30 -4 10" })
  send({ op: "command", ticket: 2, line: "type hello" })
  await until(() => events.filter((e) => e.event === "ack").length === 2)
  expect(board.commands.slice(-2)).toEqual(["move 30 -4 10", "type hello"])
  expect(events.filter((e) => e.event === "ack")).toEqual([{ event: "ack", ticket: 1, ok: true }, { event: "ack", ticket: 2, ok: false, error: "typed 3 of 5: budget" }])
  helper.end()
  await helper.exited
})

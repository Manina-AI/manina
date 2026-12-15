// Which AirPlay receivers the local network lists, as an iPhone sees them under Screen Mirroring. When another
// computer already announces "Manina", Bonjour renames this one ("Manina (2)"): the name to choose is the one the
// network shows, found here by this receiver's own device id.
import { createSocket } from "node:dgram"
import { hostname } from "node:os"

/** An AirPlay receiver on the network: its name under Screen Mirroring, its device id and its host. */
export interface Receiver {
  name: string
  deviceId?: string
  host?: string
}

/** What the network shows for one of this computer's receivers. */
export interface Seen {
  /** The name it is listed under, when found. */
  name?: string
  /** Other receivers listed under the same name or a renamed copy of it ("Manina", "Manina (3)"). */
  alike: string[]
  /** This computer's own AirPlay Receiver (a Mac's, under the computer's name), which Manina does not use. */
  own?: string
}

const SERVICE = ["_airplay", "_tcp", "local"]

/** One mDNS question for every AirPlay receiver, asked from an ordinary port: each answers this asker directly. */
export function airplayQuery(): Uint8Array {
  const labels = SERVICE.flatMap((label) => [label.length, ...Buffer.from(label)])
  return Uint8Array.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, 0, 12, 0, 1])
}

/** A name at `at` (with compression) as its labels, and where the record goes on. */
function readName(p: Buffer, at: number): [string[], number] {
  const labels: string[] = []
  let end = -1
  for (let hops = 0; hops < 32 && at < p.length; hops++) {
    const n = p[at]!
    if (n === 0) return [labels, end < 0 ? at + 1 : end]
    if ((n & 0xc0) === 0xc0) {
      if (end < 0) end = at + 2
      at = ((n & 0x3f) << 8) | p[at + 1]!
      continue
    }
    labels.push(p.subarray(at + 1, at + 1 + n).toString("utf8"))
    at += 1 + n
  }
  throw new Error("bad name")
}

const key = (labels: string[]) => labels.join("\u0000").toLowerCase()

/** The receivers named in mDNS answers. A packet that cannot be read is skipped. */
export function parseReplies(packets: Uint8Array[]): Receiver[] {
  const found = new Map<string, Receiver>()
  const txt = new Map<string, string>()
  const srv = new Map<string, string>()
  for (const packet of packets) {
    const p = Buffer.from(packet)
    try {
      let at = 12
      for (let q = p.readUInt16BE(4); q > 0; q--) at = readName(p, at)[1] + 4
      const records = p.readUInt16BE(6) + p.readUInt16BE(8) + p.readUInt16BE(10)
      for (let r = 0; r < records; r++) {
        const [owner, next] = readName(p, at)
        const type = p.readUInt16BE(next)
        const size = p.readUInt16BE(next + 8)
        const data = next + 10
        at = data + size
        const tail = owner.slice(1)
        if (type === 12 && key(owner) === key(SERVICE)) {
          const [instance] = readName(p, data)
          if (instance.length === 4 && key(instance.slice(1)) === key(SERVICE)) found.set(key(instance), { name: instance[0]! })
        } else if (type === 16 && key(tail) === key(SERVICE)) {
          for (let i = data; i < data + size; i += 1 + p[i]!) {
            const entry = p.subarray(i + 1, i + 1 + p[i]!).toString("utf8")
            if (entry.toLowerCase().startsWith("deviceid=")) txt.set(key(owner), entry.slice(9))
          }
        } else if (type === 33 && key(tail) === key(SERVICE)) srv.set(key(owner), readName(p, data + 6)[0].join("."))
      }
    } catch {}
  }
  return [...found].map(([k, r]) => ({ ...r, ...(txt.has(k) ? { deviceId: txt.get(k) } : {}), ...(srv.has(k) ? { host: srv.get(k) } : {}) }))
}

/** "Manina (2)" → "Manina": the name before Bonjour renamed it. */
const unrenamed = (name: string) => name.replace(/ \(\d+\)$/, "")

/** A Manina receiver: its device id is a locally administered "02:…", its host "manina-…". */
const manina = (r: Receiver) => /^02(:[0-9a-f]{2}){5}$/i.test(r.deviceId ?? "") || /^manina-/i.test(r.host ?? "")

/**
 * What the network shows for the receiver announced as `name` with device id `identity`. This computer's own
 * AirPlay Receiver is a Mac's, on this host and not Manina's (this computer's other phones' receivers are not it);
 * Windows has none.
 */
export function seenAs(receivers: Receiver[], identity: string, name: string, host = hostname(), windows = process.platform === "win32"): Seen {
  const mine = receivers.find((r) => r.deviceId?.toLowerCase() === identity.toLowerCase())
  const alike = receivers.filter((r) => r !== mine && unrenamed(r.name) === unrenamed(name)).map((r) => r.name)
  const local = (h: string) => h.toLowerCase().replace(/\.$/, "").replace(/\.local$/, "")
  const own = windows ? undefined : receivers.find((r) => r !== mine && !manina(r) && r.host && local(r.host) === local(host) && !alike.includes(r.name))
  return { ...(mine ? { name: mine.name } : {}), alike: [...new Set(alike)].sort(), ...(own ? { own: own.name } : {}) }
}

/**
 * What one look at the network found: the receivers that answered, and whether macOS refused to send the question
 * at all. From macOS 15, Local Network privacy keeps an app that was not allowed (System Settings → Privacy &
 * Security → Local Network) and everything it started off the local network: a datagram to it fails at once with
 * EHOSTUNREACH, and Bonjour does not announce what it registers (Apple's TN3179). Terminal is let through by itself.
 */
export interface Look {
  receivers: Receiver[]
  /** The question could not be sent, as macOS refuses it to a program kept off the local network. */
  denied: boolean
}

/** Asks the local network for its AirPlay receivers and gathers the answers for `ms`; none on any failure. */
export function lookAirPlay(ms = 1500, from?: string): Promise<Look> {
  return new Promise((resolve) => {
    const packets: Uint8Array[] = []
    let socket: ReturnType<typeof createSocket> | undefined
    let denied = false
    const done = () => {
      try {
        socket?.close()
      } catch {}
      resolve({ receivers: parseReplies(packets), denied })
    }
    try {
      socket = createSocket({ type: "udp4" })
      socket.on("message", (message) => packets.length < 200 && packets.push(new Uint8Array(message)))
      socket.on("error", done)
      socket.bind(0, () => {
        try {
          if (from) socket!.setMulticastInterface(from)
        } catch {}
        socket!.send(airplayQuery(), 5353, "224.0.0.251", (error) => {
          // Only on a network this computer is on: with none, the question has nowhere to go either.
          if ((error as NodeJS.ErrnoException | null)?.code === "EHOSTUNREACH" && from) denied = true
        })
      })
      setTimeout(done, ms).unref?.()
    } catch {
      done()
    }
  })
}

/** The AirPlay receivers the local network lists, gathered for `ms`; none on any failure. */
export const browseAirPlay = (ms = 1500, from?: string): Promise<Receiver[]> => lookAirPlay(ms, from).then((look) => look.receivers)

import { Connection } from "@manina/client"
import type { IPhoneStatus } from "@manina/contracts"
import { restartServer, running, type ServerInfo } from "@manina/server"
import type { Output } from "./output.ts"

/**
 * How long the new server is given to show an iPhone's picture again before the phone is said to need a choice:
 * 15 s, and while it catches up with the video its receiver kept since the phone began mirroring, as long as that
 * takes, up to 5 minutes (on our test Mac, 47-60 s for 40-50 MB, about nine minutes of runs).
 */
const PICTURE_MS = 15_000
const CATCH_UP_MS = 300_000

/** What became of one iPhone's mirroring across the restart. */
export interface Remirrored {
  phone: string
  receiver: string
  /** The mirroring went on: seconds from the old server's end to the new one's first picture. */
  seconds?: number
  /** Why it did not, when it did not. */
  why?: string
  /** The phone still mirrors, with no picture: it stops mirroring before choosing the receiver again. */
  stop?: boolean
}

const api = (info: ServerInfo) => new Connection({ url: `http://127.0.0.1:${info.port}`, token: info.token })
const spec = (s: IPhoneStatus) => `iphone:${s.name}`

/** One line for a person. */
export function remirroredLine(r: Remirrored): string {
  if (r.seconds !== undefined) return `${r.phone} mirrors on: its picture was back ${r.seconds.toFixed(1)} s after the restart.`
  if (r.stop) return `${r.phone} has no picture (${r.why}): on the iPhone, Control Centre → Screen Mirroring → Stop Mirroring, then “${r.receiver}” again.`
  return `${r.phone} stopped mirroring (${r.why}): on the iPhone, Control Centre → Screen Mirroring → “${r.receiver}”.`
}

/** Whether the iPhone `s` names mirrors on in `server`, and how soon its picture came back. */
async function after(server: Connection, s: IPhoneStatus, since: number): Promise<Remirrored> {
  const out = { phone: spec(s), receiver: s.receiver }
  const query = `phone=${encodeURIComponent(spec(s))}`
  let now: IPhoneStatus | undefined
  for (let until = Date.now() + PICTURE_MS; Date.now() < until; await Bun.sleep(100)) {
    now = await server.get<IPhoneStatus>(`/iphone?${query}`).catch(() => undefined)
    if (now?.mirroringLost === "catching_up") until = Math.max(until, since + CATCH_UP_MS)
    if (now?.receiverKept === "taken" && now.mirroringLost === "no_picture") break
    if (now?.receiverKept === "replaced") return { ...out, why: "the receiver was replaced by a new build, so it could not be kept" }
    // Taken over, and caught up with what the receiver kept: the picture now is the phone's screen, not an old one.
    if (now?.receiverKept !== "taken" || !now.mirroring) continue
    const picture = await server.bytes(`/iphone/screen?${query}`).catch(() => undefined)
    if (picture?.length) return { ...out, seconds: (Date.now() - since) / 1000 }
  }
  return { ...out, why: now?.receiverKept === "taken" ? "its picture did not come back" : "its receiver was not kept", ...(now?.mirroringLost === "no_picture" ? { stop: true } : {}) }
}

/**
 * `manina serve --restart`: the server starts again, and the iPhones that mirrored go on mirroring (their receivers
 * are kept for the new server). Each one that stopped is named with the one thing to choose on it.
 */
export async function restart(out: Output): Promise<number> {
  const old = await running()
  const mirrored = old ? ((await api(old).get<{ phones: IPhoneStatus[] }>("/iphones").catch(() => undefined))?.phones ?? []).filter((s) => s.mirroring) : []
  const since = Date.now()
  const server = api(await restartServer())
  const phones = await Promise.all(mirrored.map((s) => after(server, s, since)))
  const said = old ? "The server started again." : "The server was not running: it started."
  const data = { restarted: Boolean(old), phones }
  const text = [said, ...phones.map(remirroredLine)].join("\n")
  return phones.every((p) => p.seconds !== undefined) ? (out.print(data, text), 0) : out.printFailed(data, text)
}

// A receiver kept running through a restart of the server (`manina serve --restart`): the phone's mirroring never
// drops, so nothing has to be chosen again on it. The server going tells its receiver to wait on a Unix socket, and
// writes down which receiver that is; the next server takes it over when it is the same program, and else ends it
// and starts its own (the phone then has to choose Screen Mirroring again). On Windows the receiver waits on a named
// pipe that only this user can open, from this computer only.

import { readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { configDir, writePrivate } from "../../paths.ts"

/**
 * How long a kept receiver waits for the next server, in seconds: a server a command starts answers within about two;
 * this leaves room for a slow start. Nobody comes, and it ends by itself (and the phone stops mirroring).
 */
export const KEEP_SECONDS = 30

/** What the server that went wrote about its receiver. */
export interface Kept {
  pid: number
  socket: string
  /** The receiver program, and what its file held when it started, so that another build is not taken for the same. */
  program: string
  sha256: string
  /** When it stops waiting (ms since the epoch). */
  until: number
}

const hex = (identity: string) => identity.replaceAll(":", "").toLowerCase()
const keptFile = (identity: string) => join(configDir(), `kept-${hex(identity)}.json`)

/** Kept on a Mac and on Windows. */
export const canKeep = () => process.platform === "darwin" || process.platform === "win32"

/**
 * What the receiver program's file holds, taken as it starts: a build put in its place since then is told apart, and
 * the same receiver in a new version's folder (an update that did not change it) is the same.
 */
export type Stamp = { sha256: string }

export function stamp(program: string): Stamp | undefined {
  try {
    return { sha256: new Bun.CryptoHasher("sha256").update(readFileSync(program)).digest("hex") }
  } catch {
    return undefined
  }
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Where the receiver for `identity` (`program` as it was when it started: `was`) waits for the next server, and the
 * note that it does.
 */
export function keepReceiver(identity: string, pid: number, program: string, was: Stamp): { seconds: number; socket: string } {
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\manina-receiver-${hex(identity)}-${pid}` : join(configDir(), `receiver-${hex(identity)}.sock`)
  writePrivate(keptFile(identity), JSON.stringify({ pid, socket, program, sha256: was.sha256, until: Date.now() + KEEP_SECONDS * 1000 } satisfies Kept))
  return { seconds: KEEP_SECONDS, socket }
}

/**
 * The receiver a server before this one kept for `identity`, when it is still waiting and holds what `program` holds
 * now (the same build, wherever it is): to be taken over. `replaced`: one is waiting, but it is another build of the
 * receiver (an update that changed it), so it is not taken. The note is read once.
 */
export function keptReceiver(identity: string, program: string): { kept?: Kept; replaced?: boolean } {
  let kept: Kept
  try {
    kept = JSON.parse(readFileSync(keptFile(identity), "utf8"))
  } catch {
    return {}
  }
  rmSync(keptFile(identity), { force: true })
  if (!(kept.until > Date.now()) || !running(kept.pid)) return {}
  return kept.sha256 === stamp(program)?.sha256 ? { kept } : { replaced: true }
}

/** The pids of the receivers kept waiting for the next server now. */
export function keptPids(): number[] {
  let files: string[]
  try {
    files = readdirSync(configDir()).filter((f) => /^kept-[0-9a-f]{12}\.json$/.test(f))
  } catch {
    return []
  }
  return files.flatMap((f) => {
    try {
      const kept = JSON.parse(readFileSync(join(configDir(), f), "utf8")) as Kept
      return kept.until > Date.now() && running(kept.pid) ? [kept.pid] : []
    } catch {
      return []
    }
  })
}

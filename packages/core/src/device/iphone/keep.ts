// A receiver kept running through a restart of the server (`manina serve --restart`): the phone's mirroring never
// drops, so nothing has to be chosen again on it. The server going tells its receiver to wait on a Unix socket, and
// writes down which receiver that is; the next server takes it over when it is the same program, and else ends it
// and starts its own (the phone then has to choose Screen Mirroring again). Not on Windows yet.

import { readdirSync, readFileSync, rmSync, statSync } from "node:fs"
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
  /** The receiver program, and its size and time, so that a new build of it is not taken for the same. */
  program: string
  size: number
  mtimeMs: number
  /** When it stops waiting (ms since the epoch). */
  until: number
}

const hex = (identity: string) => identity.replaceAll(":", "").toLowerCase()
const keptFile = (identity: string) => join(configDir(), `kept-${hex(identity)}.json`)

/** Kept only where the receiver can wait on a Unix socket. */
export const canKeep = () => process.platform !== "win32"

/** The receiver program's size and time: taken as it starts, so that a build put in its place since then is told apart. */
export type Stamp = { size: number; mtimeMs: number }

export function stamp(program: string): Stamp | undefined {
  try {
    const { size, mtimeMs } = statSync(program)
    return { size, mtimeMs }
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
  const socket = join(configDir(), `receiver-${hex(identity)}.sock`)
  writePrivate(keptFile(identity), JSON.stringify({ pid, socket, program, size: was.size, mtimeMs: was.mtimeMs, until: Date.now() + KEEP_SECONDS * 1000 } satisfies Kept))
  return { seconds: KEEP_SECONDS, socket }
}

/**
 * The receiver a server before this one kept for `identity`, when it is still waiting and is `program` as it is
 * now: to be taken over. `replaced`: one is waiting, but it is another build of the receiver (an update), so it is
 * not taken. The note is read once.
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
  const now = stamp(program)
  const same = kept.program === program && now?.size === kept.size && now.mtimeMs === kept.mtimeMs
  return same ? { kept } : { replaced: true }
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

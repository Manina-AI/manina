import { nativePath } from "@manina/core"
import { createHash, randomBytes } from "node:crypto"
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, writeSync } from "node:fs"
import { join } from "node:path"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"

const USAGE = "manina receive NAME --usb UDID --app BUNDLE --into DIR [--bytes N] [--sha256 HEX]"
const LIMIT = 16 * 1024 ** 3

/** Hash a complete file from its open descriptor, including a check for changes during verification. */
function digest(fd: number, bytes: number): string {
  const before = fstatSync(fd)
  const hash = createHash("sha256")
  const buffer = Buffer.alloc(4 * 1024 * 1024)
  for (let pos = 0; pos < bytes;) {
    const n = readSync(fd, buffer, 0, buffer.length, pos)
    if (!n) throw new Error("Incomplete file.")
    hash.update(buffer.subarray(0, n))
    pos += n
  }
  const after = fstatSync(fd)
  if (before.size !== bytes || after.size !== bytes || before.mtimeMs !== after.mtimeMs) throw new Error("File changed during verification.")
  return hash.digest("hex")
}

export async function receive(out: Output, args: string[]) {
  const a = parse(args, { usb: "value", app: "value", into: "value", bytes: "value", sha256: "value" }, USAGE, true)
  const name = a.rest[0], dir = a.value("into"), expected = a.value("sha256")?.toLowerCase()
  const id = a.value("usb"), app = a.value("app")
  if (!name || a.rest.length !== 1 || !dir || !id || !app || (expected && !/^[a-f0-9]{64}$/.test(expected))) throw new UsageError(USAGE)
  const size = a.value("bytes") === undefined ? undefined : Number(a.value("bytes"))
  if (size !== undefined && (!/^\d+$/.test(a.value("bytes")!) || size > LIMIT)) throw new UsageError(USAGE)
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{8}-[a-f0-9]{16})$/i.test(id)) throw new UsageError("Give the full USB device identifier.")
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(app)) throw new UsageError("Give the exact app bundle identifier.")
  if (process.platform !== "darwin") throw new UsageError("Run receive on the Mac that will save the file.")
  if (name.startsWith(".") || /[/\\:\p{Cc}\p{Cf}]/u.test(name) || Buffer.byteLength(name) > 255) throw new UsageError("Give one visible file name without a path.")
  const folder = lstatSync(dir)
  if (!folder.isDirectory() || folder.uid !== process.getuid!() || (folder.mode & 0o077)) throw new UsageError("Choose a private directory you own (mkdir -m 700).")
  const target = realpathSync(dir)
  const file = join(target, name)
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error("That name is already taken. Check the existing file or use a different folder.")
  const partial = join(target, ".manina-" + randomBytes(16).toString("hex") + ".part")

  let helper: string
  try {
    helper = nativePath("manina-receive-usb")
  } catch {
    throw new Error("Missing native/manina-receive-usb. Reinstall the Mac package or run native/build.sh from source.")
  }
  const fd = openSync(partial, "wx+", 0o600)
  try {
    const child = Bun.spawn([helper, id, app, name], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 15 * 60_000, env: { PATH: "/usr/bin:/bin" },
    })
    let cancelled = false
    const cancel = () => {
      cancelled = true
      child.kill()
    }
    process.once("SIGINT", cancel)
    process.once("SIGTERM", cancel)
    try {
      const hash = createHash("sha256")
      let header = Buffer.alloc(0), bytes = 0, total = -1
      out.say("Reading one shared document over USB…")
      for await (let chunk of child.stdout) {
        if (total === -1) {
          const n = Math.min(8 - header.length, chunk.length)
          header = Buffer.concat([header, chunk.subarray(0, n)])
          if (header.length < 8) continue
          total = Number(header.readBigUInt64BE())
          if (total > LIMIT || (size !== undefined && size !== total)) throw new Error("Unexpected file size.")
          chunk = chunk.subarray(n)
        }
        if (!chunk.length) continue
        bytes += chunk.length
        if (bytes > total || writeSync(fd, chunk) !== chunk.length) throw new Error("Unexpected USB data or short write.")
        hash.update(chunk)
        if (bytes === total || (bytes >> 24) !== ((bytes - chunk.length) >> 24)) out.say(`Received ${bytes} of ${total} bytes`)
      }
      const code = await child.exited
      if (cancelled) throw new Error("Transfer cancelled.")
      if (code !== 0 || bytes !== total) throw new Error(failures[code] ?? "USB transfer incomplete.")
      fsyncSync(fd)
      out.say("Verifying the saved file…")
      const sha256 = digest(fd, bytes)
      if (sha256 !== hash.digest("hex") || (expected && sha256 !== expected)) throw new Error("SHA-256 mismatch.")
      linkSync(partial, file)
      const verified = expected ? "source SHA-256" : "USB byte count, stream and saved file only"
      out.print({ file, bytes, sha256, verified }, `Saved ${file} (${bytes} bytes)\nSHA-256 ${sha256}\nVerified ${verified}.`)
    } finally {
      process.off("SIGINT", cancel)
      process.off("SIGTERM", cancel)
      if (child.exitCode === null) child.kill()
      await child.exited
    }
  } finally {
    closeSync(fd)
    unlinkSync(partial)
  }
}

const failures: Record<number, string> = {
  2: "Expected exactly one matching USB device.",
  3: "An unlocked iPhone already trusted by this Mac is required.",
  4: "The named app did not share its Documents folder.",
  5: "Expected one regular file in the root of the app’s shared Documents folder.",
  6: "USB read interrupted or source changed.",
}

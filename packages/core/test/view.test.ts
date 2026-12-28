import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeView, newText, ocr, OutsideError, toFrame, viewSize, VIEW_MAX } from "../src/device/view.ts"
import { png } from "./png.ts"

test("a frame no longer than the limit is shown as it is, a longer one shrunk to it", () => {
  expect(viewSize(720, 1560)).toEqual([720, 1560])
  expect(viewSize(1080, 2400)).toEqual([702, VIEW_MAX])
  expect(viewSize(2400, 1080)).toEqual([VIEW_MAX, 702])
})

test("a place on the picture is the same place on the frame", () => {
  expect(toFrame(100, 200, 720, 1560)).toEqual([100, 200])
  expect(toFrame(351, 780, 1080, 2400)).toEqual([540, 1200])
  expect(toFrame(701, 1559, 1080, 2400)).toEqual([1078, 2398])
})

test("a place that is not on the picture is refused, with the picture's size", () => {
  expect(() => toFrame(702, 10, 1080, 2400)).toThrow(OutsideError)
  expect(() => toFrame(1000, 10, 1080, 2400)).toThrow("the picture is 702 x 1560")
})

test("the picture made from a frame is a JPEG of the size shown", async () => {
  const view = await makeView(png(1080, 2400, () => 128))
  expect([view.width, view.height, view.frameWidth, view.frameHeight]).toEqual([702, 1560, 1080, 2400])
  expect(await new Bun.Image(view.picture).metadata()).toMatchObject({ width: 702, height: 1560, format: "jpeg" })
})

/** A helper that runs `script` (sh) for `ocr PICTURE`. */
function helper(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), "manina-fake-helper-"))
  const program = join(dir, "helper")
  writeFileSync(program, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  return program
}

test("ocr reads a picture through the helper without holding up anything else", async () => {
  const program = helper(`[ "$1" = ocr ] && [ "$(cat "$2")" = picture ] || exit 3; echo "$2" > "$0.seen"; sleep 0.3; echo '[{"text":"备忘录","left":0.1,"top":0.6,"right":0.2,"bottom":0.65}]'`)
  let ticks = 0
  const timer = setInterval(() => ticks++, 10)
  const tokens = await ocr(program, new TextEncoder().encode("picture")).finally(() => clearInterval(timer))
  expect(tokens).toEqual([{ text: "备忘录", left: 0.1, top: 0.6, right: 0.2, bottom: 0.65 }])
  expect(ticks).toBeGreaterThan(10)
  // The picture it was given is gone afterwards.
  expect(existsSync(readFileSync(program + ".seen", "utf8").trim())).toBe(false)
})

test("ocr says why it failed, stops at its time limit, and stops when asked", async () => {
  const picture = new Uint8Array([1])
  expect(ocr(helper("echo 'no picture' >&2; exit 1"), picture)).rejects.toThrow("reading the text on it failed: no picture")
  const slow = helper("exec sleep 5")
  let started = Date.now()
  expect(ocr(slow, picture, { timeout: 200 })).rejects.toThrow("reading the screen took more than 0.2 s")
  expect(Date.now() - started).toBeLessThan(2000)
  started = Date.now()
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 100)
  const stopped = await ocr(slow, picture, { signal: stop.signal }).catch((error: unknown) => error)
  expect((stopped as Error).name).toBe("AbortError")
  expect(Date.now() - started).toBeLessThan(2000)
})

test.skipIf(process.platform !== "darwin")("a Mac helper that fails a picture: that picture is read again on its own, the next by a new helper", async () => {
  const program = helper(`[ "$1" = ocr ] && { echo "$(cat "$2")" >> "$0.alone"; echo 'unreadable' >&2; exit 1; }
[ "$1" = ocr-serve ] || exit 3
echo started >> "$0.serving"
[ -e "$0.warm" ] && { read -r any; echo '{"words":[{"text":"Again","left":0.1,"top":0.1,"right":0.3,"bottom":0.2}]}'; exit 0; }
: > "$0.warm"
read -r first
echo '{"error":"cannot read picture"}'
read -r second
echo '{"words":[{"text":"Clock","left":0.1,"top":0.1,"right":0.3,"bottom":0.2}]}'
read -r none && exit 4`)
  const first = ocr(program, Uint8Array.of(49))
  const second = ocr(program, Uint8Array.of(50))
  await expect(first).rejects.toThrow("reading the text on it failed: unreadable")
  expect(readFileSync(program + ".alone", "utf8")).toBe("1\n")
  // The picture already sent is still answered by the helper it went to.
  expect((await second).map((word) => word.text)).toEqual(["Clock"])
  expect((await ocr(program, Uint8Array.of(51))).map((word) => word.text)).toEqual(["Again"])
  expect(readFileSync(program + ".serving", "utf8")).toBe("started\nstarted\n")
})

/**
 * Waits until `done` holds, for up to 10 s: a helper started while many other tests run can take over a second to
 * do what a quiet computer does at once.
 */
async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !done() && Date.now() < end; ) await Bun.sleep(10)
}

const gone = (pid: number) => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

// In the two tests below the helper answers a first picture, so that it is running before the picture that gets
// stuck is sent: the time limit then covers the stuck read alone, not the start of a helper on a busy computer.

test.skipIf(process.platform !== "darwin")("a cancelled first read cannot leave later reads behind a stuck helper", async () => {
  const program = helper(`[ "$1" = ocr-serve ] || exit 3
while read -r picture; do
  if [ -e "$0.warm" ] && [ ! -e "$0.started" ]; then
    echo $$ > "$0.started"
    exec sleep 8
  fi
  : > "$0.warm"
  echo '{"words":[]}'
done`)
  const stop = new AbortController()
  const picture = Uint8Array.of(1)
  expect(await ocr(program, picture)).toEqual([])
  const first = ocr(program, picture, { signal: stop.signal, timeout: 2000 }).catch((error: Error) => error.name)
  await until(() => existsSync(program + ".started"))
  expect(existsSync(program + ".started")).toBe(true)
  stop.abort()
  expect(await first).toBe("AbortError")
  // Its time limit still ends the stuck helper; a read after that has one of its own.
  const pid = Number(readFileSync(program + ".started", "utf8"))
  await until(() => gone(pid))
  expect(gone(pid)).toBe(true)
  expect(await ocr(program, picture, { timeout: 2000 })).toEqual([])
}, 30_000)

test.skipIf(process.platform !== "darwin")("a reader timeout fails queued pictures without resending them", async () => {
  const program = helper(`[ "$1" = ocr-serve ] || { : > "$0.resent"; echo "[]"; exit 0; }
while read -r first; do
  if [ -e "$0.warm" ] && [ ! -e "$0.started" ]; then
    read -r second
    : > "$0.started"
    exec sleep 8
  fi
  : > "$0.warm"
  echo '{"words":[]}'
done`)
  expect(await ocr(program, Uint8Array.of(0))).toEqual([])
  const first = ocr(program, Uint8Array.of(1), { timeout: 2000 })
  const queued = ocr(program, Uint8Array.of(2), { timeout: 15_000 })
  const results = await Promise.allSettled([first, queued])
  expect(existsSync(program + ".started")).toBe(true)
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"])
  expect(await ocr(program, Uint8Array.of(3))).toEqual([])
  expect(existsSync(program + ".resent")).toBe(false)
}, 30_000)

test("a tap that shows the next card reads new text; one that closes a menu again does not", () => {
  const t = (...texts: string[]) => texts.map((text, i) => ({ text, left: 0, top: i / 10, right: 1, bottom: i / 10 + 0.05 }))
  expect(newText(t("Profiles", "Ava · 1 of 21", "Next"), t("Profiles", "Ben · 2 of 21", "Next"))).toBe(true)
  expect(newText(t("Profiles", "Menu", "Share", "Next"), t("Profiles", "Next"))).toBe(false)
})

test.skipIf(process.platform !== "darwin" || !Bun.which("swiftc"))("Mac OCR keeps Chinese on a failed read on macOS 27", async () => {
  const mac = join(import.meta.dir, "../../../native/macos")
  const program = join(mkdtempSync(join(tmpdir(), "manina-ocr-test-")), "reader")
  await Bun.$`swiftc ${mac}/OCR.swift ${mac}/test/ocr/main.swift -o ${program}`
  await Bun.$`${program}`
}, 30_000)

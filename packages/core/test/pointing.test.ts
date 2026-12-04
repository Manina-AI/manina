import { expect, test } from "bun:test"
import type { Gray } from "../src/pixels.ts"
import { png } from "./png.ts"
import { changedNear, differs, pointerAt } from "../src/device/iphone/pointing.ts"

/** A screen of one gray, 480 x 1040 unless said, with discs drawn on it: [x, y, diameter] in pixels. */
function screen(discs: [number, number, number][] = [], level = 40, [width, height] = [480, 1040]): Gray {
  const data = new Uint8Array(width * height).fill(level)
  for (const [cx, cy, across] of discs) {
    for (let y = Math.floor(cy - across / 2); y <= cy + across / 2; y++) {
      for (let x = Math.floor(cx - across / 2); x <= cx + across / 2; x++) {
        if (Math.hypot(x - cx, y - cy) <= across / 2) data[y * width + x] = 200
      }
    }
  }
  return { width, height, data }
}
const HOME: [number, number, number] = [62, 20, 21] // where `home` leaves the pointer: 13% in, at the top

test("the pointer is found where it landed, in thousandths", () => {
  const seen = pointerAt(screen([HOME]), screen([[250, 530, 21]]), 500, 500)!
  expect(Math.abs(seen[0] - (250 / 480) * 1000)).toBeLessThan(3)
  expect(Math.abs(seen[1] - (530 / 1040) * 1000)).toBeLessThan(3)
})

test("what is not a pointer-sized disc is not taken for the pointer", () => {
  expect(pointerAt(screen([HOME]), screen(), 500, 500)).toBeUndefined() // it left the corner and is nowhere near
  expect(pointerAt(screen([HOME]), screen([[240, 520, 60]]), 500, 500)).toBeUndefined() // the screen changed
  expect(pointerAt(screen([HOME]), screen([[62, 20, 21]]), 130, 20)).toBeUndefined() // the corner itself is ignored
  expect(pointerAt(screen(), { ...screen(), width: 240 }, 500, 500)).toBeUndefined()
})

test("two screens differ when more than a pointer and a clock moved", () => {
  const thumb = (level: number, rows = 0): Gray => {
    const data = new Uint8Array(90 * 195).fill(40)
    data.fill(level, 0, rows * 90)
    return { width: 90, height: 195, data }
  }
  expect(differs(thumb(40), thumb(200, 0))).toBe(false)
  expect(differs(thumb(40), thumb(200, 1))).toBe(true)
  expect(differs(thumb(40), thumb(55, 100))).toBe(false)
})

test("a pointer arriving shows near its place; on another device's pointer nothing does", () => {
  const disc = (480 * 0.02) ** 2
  // the mirrored phone listens: the pointer shows up near (500, 450) and leaves again
  expect(changedNear(screen([HOME]), screen([[250, 470, 21]]), 500, 450)).toBeGreaterThanOrEqual(disc)
  expect(changedNear(screen([[250, 470, 21]]), screen([HOME]), 500, 450)).toBeGreaterThanOrEqual(disc)
  // another device listens: the mirrored picture stays as it was
  expect(changedNear(screen([HOME]), screen([HOME]), 500, 450)).toBe(0)
  // a change far from the place does not count
  expect(changedNear(screen([HOME]), screen([HOME, [400, 1000, 21]]), 500, 450)).toBe(0)
})

/**
 * An iPhone with no phone behind it: what it is sent is kept, and its screen shows the pointer at each place in
 * `seen` in turn ([x, y] in pixels, or nothing). A look more than those fails, as a frame that cannot be read.
 */
async function aimed(
  seen: ([number, number] | undefined)[],
  exact = false,
  first = screen([HOME]),
  confirmed: { signal?: AbortSignal; check?: (frame: Uint8Array) => Promise<void>; onInput?: (line: string) => void } = {},
) {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
  const sent: string[] = []
  const looks = [first, ...seen.map((at) => screen(at ? [[...at, 21]] : []))]
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    input: async (line: string) => {
      sent.push(line)
      confirmed.onInput?.(line)
    },
    frame: async () => blank,
    gray: async () => {
      const look = looks.shift()
      if (!look) throw new Error("the mirrored picture could not be read")
      return look
    },
  })
  // the frame's size makes (240, 520) on it the place (500, 500) in thousandths
  const error = await (exact
    ? phone.tapConfirmed(240, 520, [480, 1040], confirmed.signal, confirmed.check)
    : (phone as unknown as { tapAt(x: number, y: number): Promise<void> }).tapAt(500, 500)
  ).catch((error: Error) => error)
  return { aim: phone.aim, sent, error }
}
/** A 480 x 1040 PNG: the size `tapConfirmed` turns its pixels into thousandths with. */
const blank = png(480, 1040)

test("the pointer's aim is corrected twice at most, from one look each, and the stats count only what those looks saw", async () => {
  // Off twice: two corrections, and given up; a third look, not counted, is still off: nothing is clicked.
  const off = await aimed([[275, 555], [275, 555], [275, 555]])
  expect(off.aim).toEqual({ corrections: 2, notFound: 0, gaveUp: 1 })
  expect(off.sent.filter((line) => line.startsWith("move"))).toHaveLength(3)
  expect(off.sent.at(-1)).toBe(off.sent.at(-2))
  expect([off.error?.message, off.sent.includes("click")]).toEqual([expect.stringContaining("nothing was tapped"), false])
  // Right after one correction: no more looks, not given up.
  expect((await aimed([[275, 555], [240, 520]])).aim).toEqual({ corrections: 1, notFound: 0, gaveUp: 0 })
  // Right at once.
  expect((await aimed([[240, 520]])).aim).toEqual({ corrections: 0, notFound: 0, gaveUp: 0 })
  // Not seen at first, or after a correction: nothing more is corrected, and nothing is clicked.
  const unseen = await aimed([undefined])
  expect([unseen.aim, unseen.sent.includes("click")]).toEqual([{ corrections: 0, notFound: 1, gaveUp: 0 }, false])
  expect((await aimed([[275, 555], undefined])).aim).toEqual({ corrections: 1, notFound: 1, gaveUp: 0 })
}, 10_000)

test("a tap that must land on its place clicks only once a look sees the pointer there", async () => {
  // The mirrored picture does not change at all (another device's pointer, or a frozen picture): no click.
  const frozen = await aimed([undefined], true, screen())
  expect(frozen.error).toBeInstanceOf(Error)
  expect(frozen.error?.message).toContain("nothing was tapped")
  expect(frozen.error?.message).toContain("manina tap X Y")
  expect(frozen.sent).not.toContain("click")
  // Still off after both corrections: a look is added for this, and it is off too.
  const off = await aimed([[275, 555], [275, 555], [275, 555]], true)
  expect([off.error?.message, off.sent.includes("click")]).toEqual([expect.stringContaining("nothing was tapped"), false])
  expect(off.aim).toEqual({ corrections: 2, notFound: 0, gaveUp: 1 })
  // The second correction landed: the added look sees it, and it clicks.
  const landed = await aimed([[275, 555], [275, 555], [240, 520]], true)
  expect([landed.error, landed.sent.at(-1)]).toEqual([undefined, "click"])
  // Right at once.
  expect((await aimed([[240, 520]], true)).sent.at(-1)).toBe("click")
}, 10_000)

test("a tap that must land on its place clicks nothing once cancelled, or when the picture with the pointer fails its check", async () => {
  // Cancelled while the pointer is on its way: no look after, and no click.
  const stop = new AbortController()
  const cancelled = await aimed([[240, 520]], true, screen([HOME]), { signal: stop.signal, onInput: (line) => line.startsWith("move ") && stop.abort() })
  expect([cancelled.error?.name, cancelled.sent.includes("click")]).toEqual(["AbortError", false])
  // Cancelled during the check of that picture: still no click.
  const late = new AbortController()
  const checked = await aimed([[240, 520]], true, screen([HOME]), { signal: late.signal, check: async () => late.abort() })
  expect([checked.error?.name, checked.sent.includes("click")]).toEqual(["AbortError", false])
  // The check is given the frame that showed the pointer there, and refusing there clicks nothing.
  const given: Uint8Array[] = []
  const refused = await aimed([[240, 520]], true, screen([HOME]), {
    check: async (frame) => {
      given.push(frame)
      throw new Error("not the label")
    },
  })
  expect([refused.error?.message, refused.sent.includes("click"), given]).toEqual(["not the label", false, [blank]])
  // passing it, the click is made
  expect((await aimed([[240, 520]], true, screen([HOME]), { check: async () => {} })).sent.at(-1)).toBe("click")
}, 10_000)

/**
 * The phone as tried sideways: its pointer moves in the phone's own upright frame (in thousandths of it, from
 * where `home` leaves it), and the picture, 1040 x 480, shows that frame with its top at the picture's left or
 * right. A first move after `home` lands 4% long, as pointer acceleration does. `stuck`: no move after that one
 * gets through. `deaf`: nothing gets through (another device listens). `upright`: a flick turns the screen
 * upright (the app was left).
 */
async function sideways(turn: "topLeft" | "topRight", { stuck = false, deaf = false, upright = false } = {}) {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
  let size: [number, number] = [1040, 480]
  let at = [130, 20]
  let moves = 0
  const shown = (): [number, number] => {
    const [x, y] = turn === "topLeft" ? [at[1]!, 1000 - at[0]!] : [1000 - at[1]!, at[0]!]
    return [(x * size[0]) / 1000, (y * size[1]) / 1000]
  }
  const clicks: [number, number][] = []
  const flicks: { from: [number, number]; to: [number, number] }[] = []
  const denied: string[] = []
  const go = (dx: number, dy: number) => {
    const long = moves++ === 0 ? 1.04 : 1
    if (stuck && long === 1) return
    at = [Math.max(0, Math.min(1000, at[0]! + (dx * long * 1000) / 543)), Math.max(0, Math.min(1000, at[1]! + (dy * long * 1000) / 1177))]
  }
  const pictures = { wide: png(1040, 480), tall: png(480, 1040) }
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    session: 1,
    mirroring: true,
    saved: { identity: "test" },
    save: () => {},
    radio: { status: { phone: "aa:bb:cc:dd", ready: true }, deny: (device: string) => denied.push(device) },
    input: async (line: string) => {
      if (deaf) return
      const [command, dx = 0, dy = 0] = line.split(" ").map((word, i) => (i ? Number(word) : word)) as [string, number, number]
      if (command === "home") [at, moves] = [[130, 20], 0]
      else if (command === "move") go(dx, dy)
      else if (command === "click") clicks.push(shown())
      else if (command === "flick") {
        const from = shown()
        go(dx, dy)
        flicks.push({ from, to: shown() })
        if (upright) size = [480, 1040]
      }
    },
    frame: async () => (size[0] > size[1] ? pictures.wide : pictures.tall),
    gray: async () => screen([[...shown(), 21]], 40, size),
  })
  return { phone, clicks, flicks, denied }
}

test("sideways, a tap lands on its place whichever way the phone is turned", async () => {
  for (const turn of ["topLeft", "topRight"] as const) {
    const { phone, clicks } = await sideways(turn)
    for (const [x, y] of [[300, 150], [800, 350]]) {
      await phone.tap(x!, y!)
      const [cx, cy] = clicks.at(-1)!
      expect(Math.hypot(cx - x!, cy - y!)).toBeLessThan(8)
    }
    expect(clicks).toHaveLength(2)
  }
}, 20_000)

test("sideways, a tap whose aim cannot be corrected or seen clicks nothing", async () => {
  const stuck = await sideways("topLeft", { stuck: true })
  expect(await stuck.phone.tap(300, 150).catch((error: Error) => error.message)).toContain("nothing was tapped")
  expect(stuck.clicks).toEqual([])
  const deaf = await sideways("topRight", { deaf: true })
  expect(await deaf.phone.tap(300, 150).catch((error: Error) => error.message)).toContain("sideways")
  expect(deaf.clicks).toEqual([])
}, 20_000)

test("a swipe moves along the picture as named, sideways either way and upright as before", async () => {
  for (const turn of ["topLeft", "topRight"] as const) {
    const { phone, flicks } = await sideways(turn)
    for (const direction of ["up", "down", "left", "right"] as const) await phone.swipe(direction)
    const moved = flicks.map(({ from, to }) => [Math.sign(Math.round(to[0] - from[0])), Math.sign(Math.round(to[1] - from[1]))])
    expect(moved).toEqual([[0, -1], [0, 1], [-1, 0], [1, 0]])
  }
  const sent: string[] = []
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.assign(Object.create(IPhone.prototype), { input: async (line: string) => void sent.push(line), frame: async () => blank })
  for (const direction of ["up", "down", "left", "right"] as const) await phone.swipe(direction)
  expect(sent.filter((line: string) => line.startsWith("flick"))).toEqual(["flick 0 -450 10", "flick 0 450 10", "flick -350 0 10", "flick 350 0 10"])
}, 20_000)

test("sideways, home flicks up from the bottom, and says so when the screen stays sideways", async () => {
  const left = await sideways("topRight", { upright: true })
  await left.phone.home()
  expect(left.flicks).toHaveLength(1)
  const { from, to } = left.flicks[0]!
  expect([from[1] > 400, to[1] < from[1] - 100, Math.abs(to[0] - from[0]) < 2]).toEqual([true, true, true])
  const stayed = await sideways("topLeft")
  expect(await stayed.phone.home().catch((error: Error) => error.message)).toContain("still shows sideways")
  expect(stayed.flicks).toHaveLength(2)
}, 20_000)

test("starting sideways, the pointer check passes for the phone that mirrors and turns nothing away", async () => {
  const listening = await sideways("topRight")
  expect(await listening.phone.verify()).toBe(true)
  const other = await sideways("topLeft", { deaf: true })
  expect(await other.phone.verify().catch((error: Error) => error.message)).toContain("nothing was turned away")
  expect(other.denied).toEqual([])
}, 20_000)

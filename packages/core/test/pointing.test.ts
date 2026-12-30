import { expect, test } from "bun:test"
import type { Gray } from "../src/pixels.ts"
import { png } from "./png.ts"
import { changedNear, dimmedStroke, litAround, movedShare, pointerAnywhere, pointerAt } from "../src/device/iphone/pointing.ts"
import { fastClockInTests } from "./clock.ts"

fastClockInTests()

/** A 480 x 1040 screen of one gray, with discs drawn on it: [x, y, diameter] in pixels. */
function screen(discs: [number, number, number][] = [], level = 40): Gray {
  const [width, height] = [480, 1040]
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

test("a dark pointer over a dark key dims only the middle of a bright stroke", () => {
  const key = (level: number, half: number) => {
    const g = screen()
    for (let y = 505; y < 535; y++) {
      const shade = y >= 520 - half && y < 520 + half ? level : 240
      g.data.fill(shade, y * g.width + 238, y * g.width + 242)
    }
    return g
  }
  const before = key(240, 15)
  const landed = key(150, 10)
  expect(pointerAt(before, landed, 500, 500)).toBeUndefined()
  expect(dimmedStroke(before, landed, 500, 500)).toEqual([500, 500])
  expect(dimmedStroke(before, landed, 570, 500)).toBeUndefined()
  expect(dimmedStroke(before, key(150, 15), 500, 500)).toBeUndefined()
  expect(dimmedStroke(before, key(40, 10), 500, 500)).toBeUndefined()
  expect(dimmedStroke(before, key(150, 4), 500, 500)).toBeUndefined()
  landed.data[200 * 480 + 300] = 220
  expect(dimmedStroke(before, landed, 500, 500)).toBeUndefined()
})

test("the pointer beside text the video's compression shifted a little is still found", () => {
  // Faint changes beside the disc (an H.264 frame redrawing the edges of text the pointer sits on): too wide at the
  // usual step, the disc alone among the pixels that changed by much.
  const after = screen([[250, 530, 21]])
  for (let y = 524; y < 536; y++) for (const x of [228, 229, 271, 272]) after.data[y * 480 + x] = 40 + 20
  const seen = pointerAt(screen([HOME]), after, 500, 500)!
  expect(Math.abs(seen[0] - (250 / 480) * 1000)).toBeLessThan(3)
  // A screen that really changed beside it is still refused.
  for (let y = 524; y < 536; y++) for (const x of [228, 229, 271, 272]) after.data[y * 480 + x] = 200
  expect(pointerAt(screen([HOME]), after, 500, 500)).toBeUndefined()
})

test("what is not a pointer-sized disc is not taken for the pointer", () => {
  expect(pointerAt(screen([HOME]), screen(), 500, 500)).toBeUndefined() // it left the corner and is nowhere near
  expect(pointerAt(screen([HOME]), screen([[240, 520, 60]]), 500, 500)).toBeUndefined() // the screen changed
  expect(pointerAt(screen([HOME]), screen([[62, 20, 21]]), 130, 20)).toBeUndefined() // the corner itself is ignored
  expect(pointerAt(screen(), { ...screen(), width: 240 }, 500, 500)).toBeUndefined()
})

test("the pointer stopped at the right edge, part of its disc showing, is found there", () => {
  // Aimed at 960 across: it went past and stopped at the edge, 8 of its 21 pixels showing.
  const seen = pointerAt(screen([HOME]), screen([[481, 500, 21]]), 960, 480)!
  expect(Math.abs(seen[0] - (481 / 480) * 1000)).toBeLessThan(15)
  expect(Math.abs(seen[1] - (500 / 1040) * 1000)).toBeLessThan(3)
})

test("a button the pointer lit up around the place is the pointer on it; a row or a far change is not", () => {
  // The round back button (34 pixels) lighting up at (40, 70) as the pointer hovers it, its disc drawn off its middle.
  const button = (lit: boolean) => {
    const g = screen()
    for (let y = 53; y <= 87; y++) for (let x = 23; x <= 57; x++) if (Math.hypot(x - 40, y - 70) <= 17) g.data[y * 480 + x] = lit ? 70 : 50
    if (lit) for (let y = 70; y <= 82; y++) for (let x = 30; x <= 42; x++) g.data[y * 480 + x] = 200
    return g
  }
  expect(litAround(button(false), button(true), (40 / 480) * 1000, (70 / 1040) * 1000)).toBeDefined()
  expect(litAround(button(false), button(true), (100 / 480) * 1000, (70 / 1040) * 1000)).toBeUndefined()
  // On our test 13 Pro: Notes' compose button lit up while the disc stopped below it, off the button. Taken with the
  // disc, the box held the disc, and the click there missed; the button alone does not.
  const beside = button(true)
  for (let y = 84; y <= 104; y++) for (let x = 44; x <= 64; x++) if (Math.hypot(x - 54, y - 94) <= 10) beside.data[y * 480 + x] = 200
  const disc: [number, number] = [(54 / 480) * 1000, (94 / 1040) * 1000]
  expect(litAround(button(false), beside, (40 / 480) * 1000, (70 / 1040) * 1000, disc)!.bottom).toBeLessThan(disc[1])
  expect(litAround(button(false), beside, (40 / 480) * 1000, (70 / 1040) * 1000)!.bottom).toBeGreaterThan(disc[1])
  // A whole row lit up is not one control: too wide.
  const row = screen()
  for (let y = 300; y < 340; y++) for (let x = 0; x < 480; x++) row.data[y * 480 + x] = 70
  expect(litAround(screen(), row, 500, 307)).toBeUndefined()
})

test("an app icon grown under the pointer on the Home Screen is the pointer on it; a page changing is not", () => {
  // On our test 13 Pro: Settings with its badge, grown under the pointer, changed a box 23% of the width across and
  // 25% down, and the disc was gone into it.
  const icon = screen()
  for (let y = 400; y < 510; y++) for (let x = 180; x < 290; x++) icon.data[y * 480 + x] = 90
  expect(litAround(screen(), icon, (235 / 480) * 1000, (455 / 1040) * 1000)).toBeDefined()
  const page = screen([], 90)
  expect(litAround(screen(), page, (235 / 480) * 1000, (455 / 1040) * 1000)).toBeUndefined()
})

test("the pointer is found anywhere below the top: one disc of its size, and nothing else moving much", () => {
  // Far from any place aimed at (a travel that is another phone's): found all the same.
  const seen = pointerAnywhere(screen([HOME]), screen([[400, 900, 21]])).at!
  expect(Math.abs(seen[0] - (400 / 480) * 1000)).toBeLessThan(3)
  expect(Math.abs(seen[1] - (900 / 1040) * 1000)).toBeLessThan(3)
  // The pointer at home, at the top, is left out; so is a disc of another size (the AssistiveTouch button lighting up).
  expect(pointerAnywhere(screen(), screen([HOME, [100, 600, 70]]))).toEqual({ moving: false })
  expect(pointerAnywhere(screen(), screen([[100, 600, 70], [300, 300, 21]])).at).toBeDefined()
  // Two pointer-sized discs: which one is the pointer is not known.
  expect(pointerAnywhere(screen(), screen([[100, 600, 21], [300, 300, 21]]))).toEqual({ moving: false })
  // Much of the screen changed: moving, whatever discs there are.
  expect(pointerAnywhere(screen(), screen([[300, 300, 21]], 120))).toEqual({ moving: true })
  expect(movedShare(screen(), screen([], 120))).toBeGreaterThan(0.9)
  expect(movedShare(screen([HOME]), screen([HOME]))).toBe(0)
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
  pictureLag = 100,
  late = pictureLag > 100,
  fps?: number,
  place: [number, number] = [500, 500],
) {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
  const sent: string[] = []
  const looks = [first, ...seen.map((at) => screen(at ? [[...at, 21]] : []))]
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 },
    input: async (line: string) => {
      sent.push(line)
      confirmed.onInput?.(line)
    },
    pictureLag,
    ...(fps ? { fps } : {}),
    // a late picture is looked at again only when it is a new one
    frame: async () => (late ? Uint8Array.of(sent.length, looks.length) : blank),
    gray: async () => {
      const look = looks.shift()
      if (!look) throw new Error("the mirrored picture could not be read")
      return look
    },
  })
  // the frame's size makes (240, 520) on it the place (500, 500) in thousandths
  if (exact) {
    const error = await phone.tapConfirmed(240, 520, [480, 1040], confirmed.signal, confirmed.check).catch((error: Error) => error)
    return { aim: phone.aim, sent, error }
  }
  await (phone as unknown as { tapAt(x: number, y: number): Promise<void> }).tapAt(...place)
  return { aim: phone.aim, sent, error: undefined }
}
/** A 480 x 1040 PNG: the size `tapConfirmed` turns its pixels into thousandths with. */
const blank = png(480, 1040)

test("the pointer's aim is corrected three times at most on a Mac, from one look each, and the stats count only what those looks saw", async () => {
  // The last correction needs a fourth look before the click.
  const off = await aimed([[275, 555], [262, 545], [250, 530], [240, 520]])
  expect(off.aim).toEqual({ corrections: 3, notFound: 0, gaveUp: 1, nowhere: 0 })
  expect(off.sent.filter((line) => line.startsWith("move"))).toHaveLength(4)
  expect(off.sent.at(-1)).toBe("click")
  // Right after one correction: no more looks, not given up.
  expect((await aimed([[275, 555], [240, 520]])).aim).toEqual({ corrections: 1, notFound: 0, gaveUp: 0, nowhere: 0 })
  // Right at once.
  expect((await aimed([[240, 520]])).aim).toEqual({ corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 })
  // Not seen at first, or after a correction: nothing more is corrected.
  expect((await aimed([undefined], true)).aim).toEqual({ corrections: 0, notFound: 1, gaveUp: 0, nowhere: 1 })
  expect((await aimed([[275, 555], undefined], true)).aim).toEqual({ corrections: 1, notFound: 1, gaveUp: 0, nowhere: 1 })
}, 10_000)

test("on a Mac, a long move goes in reports of 40, its correction in reports of 10, and it clicks once on the place", async () => {
  const fast = await aimed([[275, 555], [240, 520]])
  const moves = fast.sent.filter((line) => line.startsWith("move "))
  expect([moves.length, moves[0]!.endsWith(" 40"), moves[1]!.endsWith(" 10"), fast.sent.at(-1)]).toEqual([2, true, true, "click"])
}, 10_000)

test("a late picture is looked at until two agree: the pointer seen on its way is not corrected from", async () => {
  // Two pictures of the pointer far off and still moving, then two of it on the place: no correction.
  const moving = await aimed([[330, 640], [300, 600], [240, 520], [240, 520]], false, screen([HOME]), {}, 250)
  expect(moving.aim).toEqual({ corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 })
  expect(moving.sent.at(-1)).toBe("click")
  // Far off and standing there: corrected from there.
  const far = await aimed([[330, 640], [330, 640], [240, 520], [240, 520]], false, screen([HOME]), {}, 250)
  expect(far.aim).toEqual({ corrections: 1, notFound: 0, gaveUp: 0, nowhere: 0 })
  // Still moving after four new pictures: not settled, nothing corrected from it; looked at again in the next
  // round, standing on the place by then: clicked.
  const unsettled = await aimed([[330, 640], [300, 600], [280, 580], [260, 560], [245, 525], [240, 520]], false, screen([HOME]), {}, 250)
  expect([unsettled.aim, unsettled.sent.at(-1)]).toEqual([{ corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 }, "click"])
  // With a Mac's picture too, a pointer far off is looked for and corrected from (a travel that no longer fits).
  const mac = await aimed([[330, 640], [240, 520]], true)
  expect([mac.aim.corrections, mac.aim.notFound, mac.sent.at(-1)]).toEqual([1, 0, "click"])
}, 10_000)

test("on a Mac, a pointer short of a place at the bottom is neither corrected from its way there nor lost beside it", async () => {
  // The first picture still shows it on its way, short of the place; the next two show it there: no correction.
  const late = await aimed([[240, 470], [240, 520], [240, 520]], true, screen([HOME]), {}, 100, true)
  expect([late.aim.corrections, late.sent.at(-1)]).toEqual([0, "click"])
  // Stopped just outside the square searched near the place, its disc reaching into it: corrected onto the place.
  const short = await aimed([[240, 445], [240, 520]], true)
  expect([short.aim, short.sent.at(-1)]).toEqual([{ corrections: 1, notFound: 0, gaveUp: 0, nowhere: 0 }, "click"])
}, 10_000)

test("a pointer not seen after a move to the bottom edge is lifted once, seen again and corrected onto the place", async () => {
  // As on our test 13 Pro with Safari's address bar at 930: the move went on to the Home indicator, where the pointer was
  // not seen and the click did nothing. Lifted, it shows above the bar (y 894 of 1040) and is corrected onto it (967).
  const bottom = await aimed([undefined, [240, 894], [240, 967]], false, screen([HOME]), {}, 100, false, undefined, [500, 930])
  expect(bottom.sent.filter((line) => /^move 0 -\d+ 10$/.test(line))).toHaveLength(1)
  expect([bottom.aim, bottom.sent.at(-1)]).toEqual([{ corrections: 1, notFound: 0, gaveUp: 0, nowhere: 0 }, "click"])
}, 10_000)

test("on a Mac's 30 pictures a second, three quick pictures without the pointer do not end the look while it lands", async () => {
  // As on our test 13 Pro: the first pictures after the move show no pointer (it lands on a key that lights up under
  // it), and the one 50 ms later shows it on the place. Found there and clicked, not "not seen".
  const landing = await aimed([undefined, undefined, undefined, [240, 520], [240, 520]], false, screen([HOME]), {}, 100, true, 30)
  expect([landing.aim, landing.sent.at(-1)]).toEqual([{ corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 }, "click"])
}, 10_000)

test("the travel is measured again after first aims off by a third tap after tap, not after aims a few percent off", async () => {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  // Each tap aims at (240, 520) from home, about 500 pixels down: its first look shows the pointer at `at`, the
  // correction's look on the place.
  const drifted = async (landings: [number, number][]) => {
    const phone = Object.create(IPhone.prototype) as Record<string, unknown> & { tapAt(x: number, y: number): Promise<void> }
    const looks: Gray[] = []
    Object.assign(phone, { aim: { corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 }, drifted: false, input: async () => {}, pictureLag: 100, frame: async () => blank, gray: async () => looks.shift()! })
    for (const at of landings) {
      looks.push(screen([HOME]), screen([[...at, 21]]), screen([[240, 520, 21]]))
      phone.lastAt = undefined
      await phone.tapAt(500, 500)
    }
    return phone.drifted
  }
  // A third short: on a Mac a long move goes fast, and a quarter off what the fast reports have done is still learned.
  expect(await drifted([[240, 350], [240, 350], [240, 350]])).toBe(true)
  // 25 pixels short: as many units as before counted as far, but a twentieth of the move.
  expect(await drifted([[240, 495], [240, 495], [240, 495]])).toBe(false)
}, 10_000)

test("a tap that must land on its place clicks only once a look sees the pointer there", async () => {
  // The mirrored picture does not change at all (another device's pointer, or a frozen picture): no click.
  const frozen = await aimed([undefined], true, screen())
  expect(frozen.error).toBeInstanceOf(Error)
  expect(frozen.error?.message).toContain("nothing was tapped")
  expect(frozen.error?.message).toContain('manina find "WHAT" --tap')
  expect(frozen.sent).not.toContain("click")
  // Still off after all three corrections: a look is added for this, and it is off too.
  const off = await aimed([[275, 555], [262, 545], [262, 545], [262, 545], [262, 545]], true)
  expect([off.error?.message, off.sent.includes("click")]).toEqual([expect.stringContaining("nothing was tapped"), false])
  expect(off.aim).toEqual({ corrections: 3, notFound: 0, gaveUp: 1, nowhere: 0 })
  // The last correction landed: the added look sees it, and it clicks.
  const landed = await aimed([[275, 555], [262, 545], [250, 530], [240, 520]], true)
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

test("after an action an iPhone waits until its picture holds still, and for a page that starts moving late", async () => {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  // The screen starts changing `from` ms after the action (never, when undefined), and goes on changing.
  const settling = async (from?: number) => {
    const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
    let n = 0
    const start = Date.now()
    // every look is a new picture; on a changing screen each shows another page, on a still one the same
    Object.assign(phone, { pictureLag: 100, fps: 30, frame: async () => Uint8Array.of(n++ % 256), gray: async () => screen([], from !== undefined && Date.now() - start >= from ? (n * 40) % 256 : 40) })
    await phone.settle(700)
    return Date.now() - start
  }
  expect(await settling()).toBeLessThan(650)
  expect(await settling(0)).toBeGreaterThanOrEqual(700)
  // On our test 13 Pro a page sliding in after 0.43 s was caught halfway, and the step was tapped again.
  expect(await settling(450)).toBeGreaterThanOrEqual(700)
})

test("only a visible key response on a live keypad can end the wait early", async () => {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const settle = async (pixels: number, keypad = true, pc = false) => {
    const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone>
    const start = Date.now()
    Object.assign(phone, {
      mirroring: true, pc, fps: 30, pictureLag: 100,
      frame: async () => Uint8Array.of(Number(Date.now() - start >= 80)),
      gray: async (frame: Uint8Array) => ({ width: 100, height: 100, data: new Uint8Array(10000).fill(255, 1000, 1000 + pixels * frame[0]!) }),
    })
    await phone.settle(700, undefined, keypad)
    return Date.now() - start
  }
  const cost = await settle(100)
  expect(cost).toBeGreaterThanOrEqual(260)
  expect(cost).toBeLessThan(450)
  for (const pixels of [0, 5, 2000]) expect(await settle(pixels)).toBeGreaterThanOrEqual(530)
  expect(await settle(100, false)).toBeGreaterThanOrEqual(530)
  expect(await settle(100, true, true)).toBeGreaterThanOrEqual(530)
})

test("quiet time can include a fading key highlight only if a small response remains", async () => {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const elapsed = async (remaining: number) => {
    const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone>
    const start = Date.now()
    Object.assign(phone, {
      mirroring: true, fps: 30, pictureLag: 100,
      frame: async () => Uint8Array.of(Math.floor((Date.now() - start) / 40)),
      gray: async ([tick]: Uint8Array) => {
        const pixels = tick! < 2 ? 0 : tick! < 5 ? 260 : Math.max(remaining, 260 - (tick! - 4) * 40)
        return { width: 100, height: 100, data: new Uint8Array(10000).fill(255, 1000, 1000 + pixels) }
      },
    })
    await phone.settle(700, undefined, true)
    return Date.now() - start
  }
  expect(await elapsed(160)).toBeLessThan(350)
  expect(await elapsed(260)).toBeGreaterThanOrEqual(530)
})

test("asked to, an iPhone's wait ends once the screen changed and then held still, and says so", async () => {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  // The screen changes from 50 to `until` ms after the action (never with undefined), then holds still.
  const settle = async (until: number | undefined, early: boolean) => {
    const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone>
    const start = Date.now()
    Object.assign(phone, {
      mirroring: true, fps: 30, pictureLag: 100,
      frame: async () => Uint8Array.of(Math.floor((Date.now() - start) / 20) % 256),
      gray: async () => {
        const t = Date.now() - start
        const level = until === undefined || t < 50 ? 0 : Math.min(t, until)
        return { width: 100, height: 100, data: new Uint8Array(10000).fill((level * 7) % 256, 1000, 3000) }
      },
    })
    const said = await phone.settle(700, undefined, false, early)
    return { said, ms: Date.now() - start }
  }
  const quick = await settle(150, true)
  expect(quick.said).toBe("early")
  expect(quick.ms).toBeLessThan(400)
  // Not asked: the whole wait, as before. Nothing changed: no early end.
  expect((await settle(150, false)).ms).toBeGreaterThanOrEqual(530)
  // Still changing when the wait ran out (a video playing): not taken for a screen that stood still.
  expect((await settle(1000, false)).said).toBe("limit")
  const still = await settle(undefined, true)
  expect([still.said, still.ms >= 530]).toEqual(["still", true])
})

test("over USB (uncompressed) a dark pointer that differs by a few levels is found with a small step, not with the video's", () => {
  const dim = (discs: [number, number, number][]) => {
    const s = screen(discs, 60)
    for (let i = 0; i < s.data.length; i++) if (s.data[i] === 200) s.data[i] = 66
    return s
  }
  const before = dim([HOME])
  const after = dim([[250, 530, 21]])
  expect(pointerAt(before, after, 500, 500)).toBeUndefined()
  const seen = pointerAt(before, after, 500, 500, undefined, 3)!
  expect(Math.abs(seen[0] - (250 / 480) * 1000)).toBeLessThan(3)
  expect(Math.abs(seen[1] - (530 / 1040) * 1000)).toBeLessThan(3)
})

import { expect, test } from "bun:test"
import { aimAtReceiver, mirrorBack, rowOf, type Hands, type WayBack } from "../src/device/iphone/remirror.ts"

const ME = "02:aa:bb:cc:dd:ee"
const WAY: WayBack = { tile: [300, 470], row: [500, 610], alone: true }
const listed = [{ name: "Manina work", deviceId: ME }, { name: "Office Mac", deviceId: "11:22:33:44:55:66" }, { name: "Living Room", deviceId: "aa:bb:cc:dd:ee:ff" }]

/** Hands on a phone that starts mirroring `after` ms after the row is tapped (never, when undefined), the receiver contacted or not. */
function phone({ after, contacted = false, receivers = listed.slice(0, 1) }: { after?: number; contacted?: boolean; receivers?: typeof listed } = {}) {
  const sent: string[] = []
  let clock = 0
  let tappedAt: number | undefined
  const hands: Hands = {
    input: async (line) => void sent.push(line),
    aim: async (x, y) => {
      sent.push(`aim ${x},${y}`)
      if (x === WAY.row[0] && y === WAY.row[1]) tappedAt = clock
    },
    mirroring: () => after !== undefined && tappedAt !== undefined && clock - tappedAt >= after,
    contactedSince: () => contacted,
    receivers: async () => receivers,
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
  }
  return { hands, sent }
}

test("mirroring chosen again blind: wake, Control Centre from the top right, Screen Mirroring, then this receiver's row", async () => {
  const { hands, sent } = phone({ after: 3000 })
  const done = await mirrorBack(WAY, ME, hands)
  expect(done).toMatchObject({ ok: true })
  expect(sent).toEqual([
    "consumer 64",
    "aim 940,4", "press", ...Array(6).fill("move 0 40 4"), "release",
    "aim 300,470", "click",
    "aim 500,610", "click",
  ])
})

test("nothing is tapped on the phone when a saved row might belong to another receiver", async () => {
  for (const [receivers, step] of [
    [listed.slice(1), "receiver_unlisted"],
    [[...listed, { name: "Bedroom TV", deviceId: "01:02:03:04:05:06" }], "list_changed"],
    [listed.slice(0, 2), "list_changed"],
  ] as const) {
    const { hands, sent } = phone({ after: 0, receivers: [...receivers] })
    expect(await mirrorBack(WAY, ME, hands)).toMatchObject({ ok: false, step })
    expect(sent).toEqual([])
  }
  const { hands, sent } = phone({ after: 0 })
  expect(await mirrorBack(undefined, ME, hands)).toMatchObject({ ok: false, step: "not_learned" })
  expect(sent).toEqual([])
})

test("no mirroring after the tap: Control Centre is closed, and it says whether the receiver was reached", async () => {
  const chose = phone()
  expect(await mirrorBack(WAY, ME, chose.hands)).toMatchObject({ ok: false, step: "not_chosen" })
  expect(chose.sent.at(-1)).toBe("consumer 64")
  expect(await mirrorBack(WAY, ME, phone({ contacted: true }).hands)).toMatchObject({ ok: false, step: "not_let_in" })
})

test("the receiver's row is read by its whole name, once, below the status bar", () => {
  const t = (text: string, top: number) => ({ text, left: 0.3, right: 0.7, top, bottom: top + 0.03 })
  expect(rowOf([t("Screen Mirroring", 0.4), t("Manina work", 0.6), t("Manina", 0.65)], "Manina work")).toEqual([500, 615])
  expect(rowOf([t("Manina", 0.6)], "Manina work")).toBeUndefined()
  expect(rowOf([t("Manina", 0.6), t("Manina", 0.7)], "Manina")).toBeUndefined()
  const split = [t("Manina", 0.5), t("Manina", 0.6), { ...t("office", 0.6), left: 0.699, right: 0.85 }]
  expect(rowOf(split, "Manina")).toEqual([500, 515])
  expect(rowOf(split, "Manina office")).toEqual([500, 615])
})


test("with several receivers only a freshly verified row is clicked, even if Bonjour lists the same names", async () => {
  const many = { ...WAY, alone: false }
  for (const verified of [undefined, false, true]) {
    const { hands, sent } = phone({ receivers: listed, after: 500 })
    if (verified !== undefined) hands.aimRow = async (name) => {
      expect(name).toBe(listed[0]!.name)
      if (verified) await hands.aim(...WAY.row)
      return verified
    }
    expect((await mirrorBack(many, ME, hands)).ok).toBe(verified === true)
    expect(sent.filter((line) => line === "click")).toHaveLength(verified === undefined ? 0 : verified ? 2 : 1)
  }
})

test("a highlight one row above the receiver is corrected once and only a verified target is clicked", async () => {
  for (const final of ["target", "above", "moved"]) {
    const { hands, sent } = phone({ receivers: listed })
    let frame = 0
    hands.aimRow = () => aimAtReceiver(hands, async () => {
      const gray = { width: 400, height: 1000, data: new Uint8Array(400000) }
      const y = frame === 2 && final !== "above" ? 610 : 565
      if (frame++) gray.data.fill(100, 400 * (y - 20), 400 * (y + 20))
      return { gray, row: final === "moved" && frame === 3 ? [500, 655] : WAY.row }
    })
    await mirrorBack({ ...WAY, alone: false }, ME, hands)
    expect(sent.filter((line) => line === "click")).toHaveLength(final === "target" ? 2 : 1)
  }
})

test("when the picture returns while the list opens, the receiver is not tapped", async () => {
  const { hands, sent } = phone()
  hands.mirroring = () => sent.includes("click")
  expect(await mirrorBack(WAY, ME, hands)).toEqual({ ok: true, ms: 0 })
  expect(sent.filter((line) => line === "click")).toHaveLength(1)
})

test("the disconnected Bluetooth move needs this receiver and two matching menu reads", async () => {
  const move = "move 91 240 10"
  for (const scenario of ["renamed", "missing", "changed", "returned", "same"]) {
    const { hands, sent } = phone({ receivers: listed })
    let reads = 0
    hands.path = {
      name: scenario === "renamed" ? "Other" : listed[0]!.name,
      move,
      order: "original",
      readOrder: async () => {
        reads++
        if (scenario === "missing") return
        if (scenario === "changed" && reads === 2) return "reordered"
        return "original"
      },
    }
    const clicks = () => sent.filter((line) => line === "click").length
    hands.mirroring = () => (reads === 2 && scenario === "returned") || clicks() === 2
    const result = await mirrorBack({ ...WAY, alone: false }, ME, hands)
    expect(result.ok).toBe(scenario === "same" || scenario === "returned")
    expect(clicks()).toBe(scenario === "same" ? 2 : scenario === "renamed" ? 0 : 1)
    expect(reads).toBe(scenario === "renamed" ? 0 : scenario === "missing" ? 1 : 2)
    expect(sent.includes(move)).toBe(reads === 2)
    expect(sent).not.toContain("aim 500,610")
  }
})

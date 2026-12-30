import { expect, test } from "bun:test"
import { showsScreen } from "../src/device/iphone/bonjour.ts"
import { aimAtReceiver, assistiveControlItem, assistiveMenuOpen, controlCentreOpen, listedNow, mirrorBack, openControlCentre, rowOf, type Hands, type WayBack } from "../src/device/iphone/remirror.ts"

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

test("a row the phone listed alone is chosen again while the network lists the same screen receivers, beside ones the phone did not show", async () => {
  const speaker = { name: "Kitchen", deviceId: "77:66:55:44:33:22", screen: false }
  const way: WayBack = { ...WAY, listed: listedNow([...listed.slice(0, 2), speaker]) }
  // The same receivers as when the row was read (a speaker that shows no screen is not counted): the row is tapped.
  expect(await mirrorBack(way, ME, phone({ after: 1000, receivers: [...listed.slice(0, 2), speaker] }).hands)).toMatchObject({ ok: true })
  expect(await mirrorBack(way, ME, phone({ after: 1000, receivers: listed.slice(0, 2) }).hands)).toMatchObject({ ok: true })
  // One more that shows a screen, or one gone: the phone's list may have changed, nothing is tapped.
  for (const receivers of [listed, listed.slice(0, 1)]) {
    const { hands, sent } = phone({ after: 0, receivers })
    expect(await mirrorBack(way, ME, hands)).toMatchObject({ ok: false, step: "list_changed" })
    expect(sent).toEqual([])
  }
  // The phone's own list showed another row: never blind.
  expect(await mirrorBack({ ...way, alone: false }, ME, phone({ after: 0, receivers: listed.slice(0, 2) }).hands)).toMatchObject({ ok: false, step: "list_changed" })
})

test("receivers that show a screen, by the TXT records seen on our network, and audio-only ones", () => {
  // A Mac's own AirPlay Receiver and Manina's receiver, as announced on our network: both under Screen Mirroring.
  expect(showsScreen("0x4A7FCFD5,0x38174FDE", "Mac16,5")).toBe(true)
  expect(showsScreen("0x5A7FFEE6,0x0", "AppleTV3,2")).toBe(true)
  expect(showsScreen("0x445F8A00,0x1C340", "AirPort10,115")).toBe(false)
  expect(showsScreen("0x4A7FDFD5,0xBC157FDE", "AudioAccessory5,1")).toBe(false)
  expect(showsScreen(undefined, undefined)).toBeUndefined()
})

test("a row read just now (a recording with the mirroring paused) is tapped beside other receivers, while the network lists the same ones", async () => {
  const way: WayBack = { ...WAY, alone: false, listed: listedNow(listed.slice(0, 2)) }
  expect(await mirrorBack(way, ME, phone({ after: 0, receivers: listed.slice(0, 2) }).hands)).toMatchObject({ ok: false, step: "list_changed" })
  expect(await mirrorBack(way, ME, phone({ after: 1000, receivers: listed.slice(0, 2) }).hands, true)).toMatchObject({ ok: true })
  expect(await mirrorBack(way, ME, phone({ after: 0, receivers: listed }).hands, true)).toMatchObject({ ok: false, step: "list_changed" })
})

test("a name the text reader gives with a multiplication sign is the same receiver", () => {
  const t = (text: string, top: number) => ({ text, left: 0.3, right: 0.7, top, bottom: top + 0.03 })
  expect(rowOf([t("Manina ×3", 0.6)], "Manina x3")).toEqual([500, 615])
})

test("with a view of the screen, Screen Mirroring's button is aimed at where it is seen now, not where it was learned while mirroring", async () => {
  const { hands, sent } = phone({ after: 3000 })
  hands.findTile = async () => [390, 405]
  hands.aimRow = async () => (hands.aim(...WAY.row), true)
  expect(await mirrorBack(WAY, ME, hands)).toMatchObject({ ok: true })
  expect(sent).toContain("aim 390,405")
  expect(sent).not.toContain("aim 300,470")
})

const word = (text: string, left: number, top: number) => ({ text, left, right: left + 0.2, top, bottom: top + 0.02 })

test("Control Centre is told from an app and from AssistiveTouch's menu by the labels on the picture", () => {
  expect(controlCentreOpen([word("Settings", 0.4, 0.1), word("Focus", 0.2, 0.55)])).toBe(true)
  expect(controlCentreOpen([word("Screen", 0.2, 0.4), word("Mirroring", 0.2, 0.42)])).toBe(true)
  expect(controlCentreOpen([word("Settings", 0.4, 0.1), word("Wallpaper", 0.2, 0.2)])).toBe(false)
  const menu = [word("Notification", 0.4, 0.58), word("Center", 0.4, 0.6), word("Custom", 0.1, 0.7), word("Device", 0.6, 0.7), word("Gestures", 0.1, 0.8), word("Control", 0.6, 0.82), word("Center", 0.6, 0.84), word("Home", 0.4, 0.88)]
  expect(assistiveMenuOpen(menu)).toBe(true)
  expect(controlCentreOpen(menu)).toBe(false)
  expect(assistiveMenuOpen([word("Notification", 0.4, 0.2), word("Settings", 0.4, 0.1)])).toBe(false)
})

test("AssistiveTouch's Control Center item is read as one line or as two words, and tapped a little above its label's middle", () => {
  const two = [word("Gestures", 0.1, 0.8), word("Control", 0.6, 0.82), word("Center", 0.6, 0.84)]
  expect(assistiveControlItem(two)).toEqual([700, 820])
  expect(assistiveControlItem([word("Control Center", 0.6, 0.82)])).toEqual([700, 820])
  expect(assistiveControlItem([word("Control", 0.6, 0.82), word("Center", 0.1, 0.84)])).toBeUndefined()
  expect(assistiveControlItem([word("Notification Center", 0.4, 0.6)])).toBeUndefined()
})

test("a phone that opens Control Centre its own way (a picture checks it) is not pulled from the corner by the blind gesture", async () => {
  const sent: string[] = []
  const hands = { input: async (l: string) => void sent.push(l), aim: async () => void sent.push("aim"), sleep: async () => {}, openCentre: async () => void sent.push("own way") }
  await openControlCentre(hands)
  expect(sent).toEqual(["own way"])
  sent.length = 0
  await openControlCentre({ ...hands, openCentre: undefined })
  expect(sent[0]).toBe("aim")
  expect(sent).toContain("press")
})

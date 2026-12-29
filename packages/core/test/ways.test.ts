import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Pointer } from "../src/device/iphone/hid.ts"
import { RadioView } from "../src/device/iphone/radio.ts"
import { backButton, guessed, homeLanguage, homeScreen, IPhone } from "../src/device/iphone/phone.ts"
import { NoEffectError } from "../src/device/types.ts"
import { coded, codeOf } from "../src/stats.ts"
import type { Token } from "../src/device/view.ts"
import type { Gray } from "../src/pixels.ts"
import { fastClockInTests } from "./clock.ts"

fastClockInTests()

// How `home` and `back` find a way that works on a phone, say when none did, and keep the one that did. No phone:
// a screen that is one of a few states, changed by the inputs the phone takes.
const before = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-ways-"))
  writeFileSync(file(), JSON.stringify({ identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }))
})
afterAll(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
})
const file = () => join(process.env.MANINA_CONFIG_DIR!, "iphone.json")
const ways = () => JSON.parse(readFileSync(file(), "utf8")).ways

type Screen = "app" | "spotlight" | "home" | "general" | "settings" | "sheet" | "root" | "form" | "icon" | "alert"
const SHADE: Record<Screen, number> = { app: 10, spotlight: 60, home: 100, general: 150, settings: 200, sheet: 240, root: 30, form: 40, icon: 50, alert: 70 }
const token = (text: string, left: number, top: number, right: number, bottom: number): Token => ({ text, left, top, right, bottom })
const TEXT: Partial<Record<Screen, Token[]>> = {
  home: [token("FaceTime", 0.08, 0.17, 0.22, 0.19), token("Search", 0.45, 0.82, 0.56, 0.85)],
  // "◀ Search" in the status bar goes to another app: never taken for the back button.
  general: [token("Search", 0.08, 0.035, 0.18, 0.05), token("<", 0.03, 0.075, 0.06, 0.087), token("Settings", 0.1, 0.075, 0.23, 0.087), token("General", 0.44, 0.075, 0.57, 0.087)],
  // Up with its keyboard: the heading of its suggestions, and the letter keys.
  spotlight: [token("Siri Suggestions", 0.04, 0.08, 0.3, 0.1), ...[..."qwertyuiop"].map((k, i) => token(k, 0.05 + i * 0.09, 0.7, 0.1 + i * 0.09, 0.73)), token("Search", 0.7, 0.85, 0.82, 0.9)],
  // An app's first page: "New" at the top left makes something; it is no way back.
  root: [token("New", 0.06, 0.077, 0.13, 0.09), token("Notes", 0.4, 0.077, 0.6, 0.09)],
  // A page whose back button is an icon alone: nothing to read.
  icon: [token("Details", 0.4, 0.077, 0.6, 0.09)],
  // An app's first-run question over it: neither the key nor the flick gets out of it.
  alert: [token("\u201cMaps\u201d would like to", 0.2, 0.4, 0.8, 0.42), token("use your location.", 0.3, 0.42, 0.7, 0.44), token("Allow Once", 0.3, 0.55, 0.7, 0.57), token("Don\u2019t Allow", 0.3, 0.65, 0.7, 0.67)],
}

/**
 * A phone on `screen` that takes `key` (the consumer key Menu: Home), `flick` (the flick up from the home bar),
 * `edge` (the swipe back from the left edge) and `arrow` (a tap on the back button), as `takes` says.
 */
function phone(screen: Screen, takes: { key?: boolean; flick?: boolean; edge?: boolean; arrow?: boolean; spotlight?: boolean; bounce?: boolean; stale?: boolean; ignored?: number }) {
  const { phones: _, ...first } = JSON.parse(readFileSync(file(), "utf8"))
  const fake = Object.create(IPhone.prototype) as IPhone & Record<string, any>
  const log = { input: [] as string[], taps: [] as [number, number][], reads: 0 }
  // `bounce`: the edge swipe is given up, the page shown partly slid over for one picture, then back where it was;
  // `stale`: for two, the same one twice, as a picture that comes up late on Windows.
  let sliding = 0
  const homeFrom = (s: Screen) => (s === "app" || s === "spotlight" || s === "general" || s === "settings" ? "home" : s)
  Object.assign(fake, {
    saved: { ...first, name: "main" },
    radio: { owners: () => {} },
    mirroring: true,
    pictureLag: takes.stale ? 250 : 100,
    busy: Promise.resolve(),
    moves: 0,
    sent: 0,
    homeSent: -1,
    pointer: { run: async (command: string, args: string) => {
      const line = (command + " " + args).trimEnd()
      log.input.push(line)
      if (line === "consumer 64" && takes.key) screen = homeFrom(screen)
      if (line === "flick 0 -1000 40" && takes.flick && screen !== "spotlight") screen = homeFrom(screen)
      if (line.startsWith("flick ") && line.endsWith(" 20") && takes.bounce && screen === "general") sliding = takes.stale ? 2 : 1
      if (line.startsWith("flick ") && line.endsWith(" 20") && takes.edge && screen === "general") screen = "settings"
      if (line.startsWith("flick ") && line.endsWith(" 20") && takes.edge && screen === "icon") screen = "settings"
      if (line === "key cmd+[" && screen === "general") screen = "settings"
      // `ignored`: so many Cmd+Space do nothing first (iOS 26 just after Spotlight was closed).
      if (line === "key cmd+space" && screen === "home" && takes.spotlight !== false && (takes.ignored = (takes.ignored ?? 0) - 1) < 0) screen = "spotlight"
    } },
    point: async () => {},
    tapAt: async (x: number, y: number) => {
      log.taps.push([x, y])
      if (takes.arrow && screen === "general") screen = "settings"
      if (screen === "root" && y < 120) screen = "form" // "New" opens a form
      if (screen === "home" && y > 800) screen = "spotlight" // the Search button
    },
    frame: async () => (sliding-- > 0 ? Uint8Array.of(SHADE.sheet) : Uint8Array.of(SHADE[screen])),
    gray: async (frame: Uint8Array) => ({ width: 90, height: 195, data: new Uint8Array(90 * 195).fill(frame[0]!) }),
    textOn: async (frame: Uint8Array) => {
      log.reads++
      return TEXT[(Object.keys(SHADE) as Screen[]).find((s) => SHADE[s] === frame[0])!] ?? []
    },
  })
  return { fake, log, screen: () => screen }
}

test("home with the consumer key, as on iOS 26: from an app and from Spotlight, and kept for the phone", async () => {
  const p = phone("app", { key: true, flick: true })
  await p.fake.home()
  expect([p.screen(), p.log.input, ways()]).toEqual(["home", ["consumer 64"], { home: "key" }])
  // From Spotlight with its keyboard up, where the flick does nothing.
  const spot = phone("spotlight", { key: true, flick: true })
  await spot.fake.home()
  expect([spot.screen(), spot.log.input]).toEqual(["home", ["consumer 64"]])
})

test("a phone where the key does nothing goes home with the flick, kept, and the key is still tried first afterwards", async () => {
  const first = phone("app", { flick: true })
  await first.fake.home()
  expect([first.screen(), first.log.input.filter((line) => line !== "move 0 120 10"), ways()]).toEqual(["home", ["consumer 64", "flick 0 -1000 40"], { home: "flick" }])
  const next = phone("app", { flick: true })
  await next.fake.home()
  expect([next.screen(), next.log.input.filter((line) => line !== "move 0 120 10")]).toEqual(["home", ["consumer 64", "flick 0 -1000 40"]])
}, 10_000)

test("home on the Home Screen already: nothing changes, the Search button is read there, and it is not a failure", async () => {
  const p = phone("home", { key: true })
  await p.fake.home()
  expect([p.screen(), p.log.input, p.log.reads, ways()]).toEqual(["home", ["consumer 64"], 1, undefined])
})

test("home held by an iOS permission alert says the question and that a finger answers it, with no flick after", async () => {
  const p = phone("alert", { key: true, flick: true })
  const error = await p.fake.home().catch((e: Error) => e)
  expect(error).toBeInstanceOf(NoEffectError)
  expect((error as Error).message).toContain("\u201cMaps\u201d would like to use your location.")
  expect((error as Error).message).toContain("with a finger")
  expect([p.screen(), p.log.input]).toEqual(["alert", ["consumer 64"]])
})

test("home on a phone where the flick was kept goes with the key where the key works, and keeps the key", async () => {
  writeFileSync(file(), JSON.stringify({ ...JSON.parse(readFileSync(file(), "utf8")), ways: { home: "flick" } }))
  const p = phone("app", { key: true, flick: true })
  await p.fake.home()
  expect([p.screen(), p.log.input, ways()]).toEqual(["home", ["consumer 64"], { home: "key" }])
  // On the Home Screen already: the key changes nothing, the Search button is read, and no flick is made.
  const home = phone("home", { flick: true })
  await home.fake.home()
  expect([home.screen(), home.log.input]).toEqual(["home", ["consumer 64"]])
})

test("on a phone where the key works, a key that changes nothing is the Home Screen even with its Search button unread: no flick", async () => {
  writeFileSync(file(), JSON.stringify({ ...JSON.parse(readFileSync(file(), "utf8")), ways: { home: "key" } }))
  const p = phone("sheet", { key: true, flick: true })
  await p.fake.home()
  expect(p.log.input).toEqual(["consumer 64"])
})

test("home that changes nothing anywhere else says so instead of ok", async () => {
  const p = phone("sheet", { key: true, flick: true })
  const tried = p.fake.home()
  await expect(tried).rejects.toBeInstanceOf(NoEffectError)
  await expect(tried).rejects.toThrow("the screen did not change")
  expect(p.log.input.filter((line) => line !== "move 0 120 10")).toEqual(["consumer 64", "flick 0 -1000 40"])
}, 10_000)

test("back with the edge swipe where it works, kept for the phone", async () => {
  const p = phone("general", { edge: true, arrow: true })
  await p.fake.back()
  expect([p.screen(), p.log.taps, ways()]).toEqual(["settings", [], { back: "edge" }])
})

test("back on a phone that takes no edge swipe, as on iOS 16: the back button read at the top left, then that first", async () => {
  const p = phone("general", { arrow: true })
  await p.fake.back()
  // The tap is on the leftmost piece of the button, the chevron, not on "◀ Search" in the status bar.
  expect([p.screen(), p.log.taps, ways()]).toEqual(["settings", [[45, 81]], { back: "arrow" }])
  const next = phone("general", { arrow: true })
  await next.fake.back()
  expect([next.screen(), next.log.input.some((line) => line.startsWith("flick")), next.log.taps.length]).toEqual(["settings", false, 1])
}, 10_000)

test("Back tries the keyboard after an unseen pointer only while the same page is open", async () => {
  for (const changed of [false, true]) {
    const p = phone("general", { arrow: true })
    p.fake.locate = async () => [45, 81]
    const tap = p.fake["tapAt"].bind(p.fake)
    p.fake["tapAt"] = async () => {
      if (changed) await tap(45, 81)
      throw coded(new Error("pointer missing"), "pointer_unseen", "iphone.input")
    }
    await p.fake.back()
    expect(p.screen()).toBe("settings")
    expect(p.log.input).toEqual(changed ? [] : ["key cmd+["])
  }
})

test("back where neither the swipe nor the arrow does anything tries Cmd+[, and with nothing to go back to it says so", async () => {
  const keys = phone("general", {})
  await keys.fake.back()
  expect([keys.screen(), keys.log.input.at(-1), ways()]).toEqual(["settings", "key cmd+[", undefined])
  const top = phone("settings", { edge: true, arrow: true })
  await expect(top.fake.back()).rejects.toThrow("nothing went back")
}, 20_000)

test("open types the app's name in the language of the phone's Home Screen when both names are known", async () => {
  const english = phone("app", { key: true })
  await english.fake.open("设置")
  expect(english.log.input.filter((line) => line.startsWith("type "))).toEqual(["type Settings"])
  const chinese = phone("app", { key: true })
  const read = chinese.fake["textOn"] as (frame: Uint8Array) => Promise<Token[]>
  chinese.fake["textOn"] = async (frame: Uint8Array) => (await read(frame)).map((t) => (t.text === "Search" ? { ...t, text: "搜索" } : t))
  await chinese.fake.open("Calculator")
  expect(chinese.log.input.filter((line) => line.startsWith("type "))).toEqual(["type jisuanqi"])
}, 20_000)

test("open searches an app with an English name by it, and by the name it was asked by when that finds none", async () => {
  const chinese = (p: ReturnType<typeof phone>) => {
    const read = p.fake["textOn"] as (frame: Uint8Array) => Promise<Token[]>
    p.fake["textOn"] = async (frame: Uint8Array) => (await read(frame)).map((t) => (t.text === "Search" ? { ...t, text: "搜索" } : t))
  }
  const found = phone("app", { key: true })
  chinese(found)
  await found.fake.open("微信")
  expect(found.log.input.filter((line) => line.startsWith("type "))).toEqual(["type WeChat"])
  // No app in the results for "WeChat": then its pinyin, as before.
  const none = phone("app", { key: true })
  chinese(none)
  none.fake["locate"] = async () => undefined
  await expect(none.fake.open("微信")).rejects.toThrow('no app named "微信"')
  expect(none.log.input.filter((line) => line.startsWith("type "))).toEqual(["type WeChat", "type weixin"])
}, 30_000)

test("open taps the Home Screen's Search button when Cmd+Space does not bring Spotlight up", async () => {
  const p = phone("app", { key: true, spotlight: false })
  await p.fake.open("Clock")
  expect([p.log.taps, p.log.input.filter((line) => line.startsWith("type "))]).toEqual([[[505, 835]], ["type Clock"]])
}, 20_000)

// On our test 13 Pro, Cmd+Space just after Home closed Spotlight did nothing, every time; the next one opened it.
test("open presses Cmd+Space again when the first does nothing, without the Search button", async () => {
  const p = phone("app", { key: true, ignored: 1 })
  await p.fake.open("Notes")
  expect([p.log.taps, p.log.input.filter((line) => line === "key cmd+space").length, p.screen()]).toEqual([[], 2, "spotlight"])
}, 20_000)

// Item 173: keys typed after the screen changed went somewhere else. The focus is seen right before the name is typed.
test("open types the name only once Spotlight's focus is seen on a screen that held still, and never where it is not seen", async () => {
  // The screen changes while the focus is read: read again, then typed.
  const moved = phone("app", { key: true })
  const look = IPhone.prototype["look"] as (this: IPhone) => Promise<{ frame: Uint8Array; thumb: Gray }>
  let looks = 0
  moved.fake["look"] = async function (this: IPhone) {
    const seen = await look.call(this)
    return moved.screen() === "spotlight" && looks++ === 1 ? { ...seen, thumb: await moved.fake["gray"](Uint8Array.of(SHADE.sheet), true) } : seen
  }
  await moved.fake.open("Notes")
  expect(moved.log.input.filter((line) => line.startsWith("type "))).toEqual(["type Notes"])
  expect(looks).toBeGreaterThan(3)
  // Cmd+Space changes the screen, but to no Spotlight (its keyboard never comes up): nothing is typed.
  const blind = phone("app", { key: true })
  blind.fake["textOn"] = async (frame: Uint8Array) => (frame[0] === SHADE.spotlight ? [token("Search", 0.7, 0.85, 0.82, 0.9)] : TEXT.home!)
  const error = await blind.fake.open("Notes").catch((e: unknown) => e)
  expect(codeOf(error)?.code).toBe("spotlight_failed")
  expect(blind.log.input.filter((line) => line.startsWith("type "))).toEqual([])
}, 30_000)

// Spotlight_failed on phones whose Spotlight was up: its keyboard not read as one, its results still coming in, or
// no Spotlight at all where the app's icon is on the Home Screen.
test("open takes Spotlight by its headings with no keyboard read, and by every look while its results move", async () => {
  const nokeys = phone("app", { key: true })
  nokeys.fake["textOn"] = async (frame: Uint8Array) => (frame[0] === SHADE.spotlight ? [token("Siri建议", 0.04, 0.08, 0.3, 0.1)] : TEXT.home!)
  await nokeys.fake.open("Notes")
  expect(nokeys.log.input.filter((line) => line.startsWith("type "))).toEqual(["type Notes"])
  const moving = phone("app", { key: true })
  const look = IPhone.prototype["look"] as (this: IPhone) => Promise<{ frame: Uint8Array; thumb: Gray }>
  let flip = 0
  moving.fake["look"] = async function (this: IPhone) {
    const seen = await look.call(this)
    return moving.screen() === "spotlight" && flip++ % 2 === 1 ? { ...seen, thumb: await moving.fake["gray"](Uint8Array.of(SHADE.sheet), true) } : seen
  }
  await moving.fake.open("Notes")
  expect(moving.log.input.filter((line) => line.startsWith("type "))).toEqual(["type Notes"])
}, 30_000)

test("open with no Spotlight taps the app's icon above its label on the Home Screen, and nothing it does not read there", async () => {
  const p = phone("app", { key: true })
  const home = [...TEXT.home!, token("Notes", 0.3, 0.3, 0.4, 0.32)]
  p.fake["textOn"] = async (frame: Uint8Array) => (frame[0] === SHADE.spotlight ? [token("Search", 0.7, 0.85, 0.82, 0.9)] : home)
  await p.fake.open("Notes")
  expect([p.log.taps.at(-1), p.log.input.filter((line) => line.startsWith("type "))]).toEqual([[350, 265], []])
}, 40_000)

test("open from the Home Screen types into Spotlight that came back with the last search kept, its results and no suggestions", async () => {
  const p = phone("app", { key: true })
  const keys = [..."qwertyuiop"].map((k, i) => token(k, 0.05 + i * 0.09, 0.7, 0.1 + i * 0.09, 0.73))
  p.fake["textOn"] = async (frame: Uint8Array) => (frame[0] === SHADE.spotlight ? [token("Settings", 0.1, 0.06, 0.3, 0.08), token("Settings", 0.04, 0.12, 0.2, 0.14), ...keys] : TEXT.home!)
  await p.fake.open("Notes")
  expect(p.log.input.filter((line) => line === "key cmd+space" || line.startsWith("type ") || line === "key cmd+a")).toEqual(["key cmd+space", "key cmd+a", "type Notes"])
}, 20_000)

test("open clears what Spotlight kept from the last search before it types the name", async () => {
  const p = phone("app", { key: true })
  await p.fake.open("Clock")
  const typed = p.log.input.indexOf("type Clock")
  expect(p.log.input.slice(typed - 2, typed)).toEqual(["key cmd+a", "key backspace"])
}, 20_000)

test("the Home Screen, its language and the back button, as read off the screen", () => {
  expect(homeScreen(TEXT.home!)).toBe(true)
  // Spotlight's own field and its keyboard's search key are not the Home Screen's button.
  expect(homeScreen(TEXT.spotlight!)).toBe(false)
  expect(homeScreen([token("search", 0.83, 0.86, 0.92, 0.89), token("Search", 0.7, 0.42, 0.8, 0.45)])).toBe(false)
  expect([homeLanguage(TEXT.home!), homeLanguage([token("搜索", 0.48, 0.82, 0.55, 0.84)]), homeLanguage([])]).toEqual(["en", "zh", undefined])
  expect(backButton([token("14:32", 0.05, 0.02, 0.15, 0.035), token("Edit", 0.04, 0.08, 0.1, 0.095)])).toBeUndefined()
  expect(backButton([token("Settings", 0.1, 0.075, 0.23, 0.087), token("<", 0.03, 0.075, 0.06, 0.087)])).toEqual([45, 81])
})

test("back never taps a word that is no back button: \"New\" at the top left of an app's first page is left alone", async () => {
  const p = phone("root", { edge: true, arrow: true })
  await expect(p.fake.back()).rejects.toThrow("nothing went back")
  expect([p.screen(), p.log.taps, ways()]).toEqual(["root", [], undefined])
  expect(backButton([token("New", 0.06, 0.077, 0.13, 0.09)])).toBeUndefined()
  expect(backButton([token("‹ Notes", 0.03, 0.077, 0.15, 0.09)])).toEqual([90, 83])
  expect(backButton([token("返回", 0.03, 0.077, 0.1, 0.09)])).toEqual([65, 83])
}, 20_000)

test("the way back kept for the phone goes first, and the edge swipe is still tried where it finds nothing (an icon alone)", async () => {
  writeFileSync(file(), JSON.stringify({ ...JSON.parse(readFileSync(file(), "utf8")), ways: { back: "arrow" } }))
  const p = phone("icon", { edge: true, arrow: true })
  await p.fake.back()
  expect([p.screen(), p.log.taps, p.log.input.some((line) => line.startsWith("flick ") && line.endsWith(" 20"))]).toEqual(["settings", [], true])
}, 20_000)

test("an edge swipe given up, the page sliding partly over and back, is no way back: the back button is tapped", async () => {
  const p = phone("general", { bounce: true, arrow: true })
  await p.fake.back()
  expect([p.screen(), p.log.taps.length, ways()]).toEqual(["settings", 1, { back: "arrow" }])
}, 10_000)

test("an edge swipe given up is no way back either when the picture halfway comes twice, late (Windows)", async () => {
  const p = phone("general", { bounce: true, arrow: true, stale: true })
  await p.fake.back()
  expect([p.screen(), p.log.taps.length]).toEqual(["settings", 1])
}, 10_000)

test("a search field's guess after the letters keyed to tell the keyboard is seen, so its n does not stay in the text", () => {
  // As read on our test 13 Pro in Spotlight: "Manina ni — ..." in boxes, or in one.
  expect(guessed([token("Manina", 0.14, 0.6, 0.25, 0.62), token("ni", 0.28, 0.6, 0.32, 0.62), token("—", 0.33, 0.6, 0.35, 0.62), token("Nike", 0.4, 0.6, 0.5, 0.62)])).toBe(true)
  expect(guessed([token("ni — Nike", 0.1, 0.6, 0.4, 0.62)])).toBe(true)
  // Letters with no guess, or a dash of the page elsewhere: none.
  expect(guessed([token("Manina ni", 0.1, 0.6, 0.3, 0.62), token("—", 0.5, 0.3, 0.52, 0.32)])).toBe(false)
})

test("opening Settings for Bluetooth leaves About and General, but keeps About when the next step reads it", async () => {
  const p = phone("general", { edge: true })
  const about = [token("关于本机", 0.42, 0.07, 0.58, 0.09), token("蓝牙", 0.1, 0.6, 0.2, 0.62)]
  let page = 0
  Object.assign(p.fake, {
    openAs: async () => {},
    read: async () => [about, TEXT.general, []][page],
    goBack: async () => { page++ },
  })
  await p.fake.open("设置", undefined, "读取蓝牙地址")
  expect(page).toBe(0)
  await p.fake.open("Settings", undefined, "Tap Bluetooth")
  expect(page).toBe(2)
})

test.each(["read", "queued", "layout", "probe", "reconnect", "shortcut", "held", "erase", "typing", "return"])(
  "stopping an app open releases the held key and sends no further presses (%s)",
  async (when) => {
    const { fake } = phone("home", { key: true })
    const stop = new AbortController()
    const reports: boolean[] = []
    const stopOn: Record<string, string> = {
      shortcut: "cmd+space", layout: "ctrl+space", probe: "ni", held: "cmd+a", erase: "backspace", typing: "Clock", return: "enter",
    }
    let queued = false
    let stoppedAt = -1
    let command = ""
    let reads = 0
    const cancel = () => {
      if (stop.signal.aborted) return
      stoppedAt = reports.length
      stop.abort()
    }
    const view = Object.create(RadioView.prototype) as RadioView
    Object.assign(view, {
      phone: { owner: () => "A" },
      radio: {
        statusOf: () => ({ phone: when === "reconnect" && command === "cmd+a" ? undefined : "A" }),
        back: async () => { cancel(); return "A" },
        report: async (_: string, id: number, data: Uint8Array) => {
          if (id !== 1) return
          const down = data.some(Boolean)
          reports.push(down)
          if (down && command === stopOn[when]) cancel()
        },
      },
    })
    const pointer = new Pointer((...args) => view.report(...args))
    const run = pointer.run.bind(pointer)
    pointer.run = (...args) => {
      command = args[1] ?? ""
      return run(...args)
    }
    Object.assign(fake, {
      pointer, input: IPhone.prototype.input, busy: Promise.resolve(), hops: new Map(), sent: 0, moves: 0, pc: when === "probe",
      changes: async () => ({ changed: command === "cmd+space", frame: Uint8Array.of(1) }),
      textOn: async () => {
        if (command !== "cmd+space") return TEXT.home
        if (when === "read") cancel()
        if (when === "queued") {
          // Hold the queue until Select All has been enqueued behind this command.
          const before = fake["sent"]
          fake["busy"] = new Promise<void>((resolve) => setImmediate(() => {
            queued = fake["sent"] > before
            cancel()
            resolve()
          }))
        }
        const heading = token("Siri Suggestions", 0.04, 0.08, 0.3, 0.1)
        if (when === "layout" || (when === "probe" && ++reads === 1)) return [heading, token("かな", 0.1, 0.75, 0.2, 0.8)]
        return [heading, ...[..."qwerty"].map((key) => token(key, 0.1, 0.75, 0.2, 0.8))]
      },
    })
    const error = await fake.open("Clock", stop.signal).catch((e: unknown) => e)
    if (when === "queued") expect(queued).toBe(true)
    expect(stoppedAt).toBeGreaterThan(0)
    expect(reports.slice(stoppedAt)).toEqual(stoppedAt % 2 ? [false] : [])
    expect(error).toBe(stop.signal.reason)
  },
)

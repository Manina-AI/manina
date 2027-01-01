import type { Host, Pairing } from "./host.ts"

/** The helper's bundle identifier, as bluetoothd's log names it. */
const BUNDLE = "ai.manina.helper"

/** A Mac as an iPhone's host: Manina.app (native/macos, Swift) and the AirPlay receiver (native/airplay, C). */
export const macos: Host = {
  helper: "Manina.app/Contents/MacOS/manina-helper",
  receiver: "receiver",
  pictureLag: 100,
  unpairs: true,

  /** The address of the first network service that has one, in the order System Settings lists them. */
  lanAddress() {
    const listing = Bun.spawnSync(["/usr/sbin/networksetup", "-listnetworkserviceorder"]).stdout.toString()
    for (const [, device] of listing.matchAll(/Device: (en\d+)\)/g)) {
      const found = Bun.spawnSync(["/usr/sbin/ipconfig", "getifaddr", device!])
      const address = found.stdout.toString().trim()
      if (found.exitCode === 0 && /^\d+\.\d+\.\d+\.\d+$/.test(address)) return address
    }
    return undefined
  },

  /**
   * Follow bluetoothd's pairing decisions. It denies a pairing request from a phone identity no session is
   * attached to, and names that identity only in its log: the helper is told, attaches, and the phone's next
   * request is shown. macOS then asks its own user to confirm; while a pairing is wanted (`Pairing.wanted`), that
   * is answered here (it needs Accessibility permission; without it, click Connect on the Mac).
   */
  followPairing(pairing) {
    const predicate = 'process == "bluetoothd" AND (eventMessage CONTAINS "Denying pairing request from device" OR eventMessage CONTAINS "Displaying pairing request alert")'
    let confirming = false
    let lastConfirmedAt = 0
    const runConfirm = (tries: number) => {
      if (confirming || Date.now() - lastConfirmedAt < 3000) return
      confirming = true
      void confirm(pairing, tries)
        .then((clicked) => {
          if (clicked) lastConfirmedAt = Date.now()
        })
        .finally(() => {
          confirming = false
        })
    }
    // Newer macOS releases open BluetoothUIServer without logging "Displaying pairing request alert" from bluetoothd:
    // check for the prompt directly, but only while a pairing is wanted (a window is open, or a paired phone has just
    // asked to pair again). The prompt clicked is whatever window 1 shows, for any device: clicked at other times, a
    // stranger's keyboard asking to pair would be let into this Mac.
    const poll = setInterval(() => {
      if (pairing.wanted()) runConfirm(1)
    }, 1500)
    poll.unref?.()
    let watcher: ReturnType<typeof Bun.spawn> | undefined
    try {
      watcher = Bun.spawn(["/usr/bin/log", "stream", "--style", "compact", "--predicate", predicate], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
    } catch {
      return () => clearInterval(poll)
    }
    if (watcher.stdout && typeof watcher.stdout !== "number") {
      const stdout = watcher.stdout
      void (async () => {
        let buffer = ""
        for await (const chunk of stdout.pipeThrough(new TextDecoderStream())) {
          buffer += chunk
          for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
            const line = buffer.slice(0, end)
            if (line.includes("Denying pairing request")) {
              const id = /device "([0-9A-Fa-f-]{36})"/.exec(line)?.[1]
              if (id) pairing.identity(id)
            } else if (line.includes(BUNDLE) && pairing.wanted()) runConfirm(10)
          }
        }
      })()
    }
    return () => {
      clearInterval(poll)
      watcher?.kill()
    }
  },

  /**
   * Whether osascript, started from here as `confirm` starts it, may click (Accessibility). macOS asks that of the
   * app it was all started from: the terminal, for a server a command started.
   */
  async mayClick() {
    try {
      const child = Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", 'ObjC.import("ApplicationServices"); $.AXIsProcessTrusted()'], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
      const said = (await new Response(child.stdout).text()).trim()
      return (await child.exited) === 0 ? said === "true" : undefined
    } catch {
      return undefined
    }
  },

  appPath: () => startedFromApp(),

  clipboard(text) {
    // pbcopy and pbpaste use the locale's encoding, and a server started by launchd has no locale: Chinese would go on
    // the clipboard as other characters.
    const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" }
    const copy = (text: string) => {
      const done = Bun.spawnSync(["/usr/bin/pbcopy"], { stdin: Buffer.from(text), env })
      if (done.exitCode !== 0) throw new Error(`this Mac's clipboard could not be set: ${done.stderr.toString().trim() || `pbcopy exited ${done.exitCode}`}`)
    }
    // Only text is put back: pbpaste gives nothing for a picture, which is left replaced.
    const held = Bun.spawnSync(["/usr/bin/pbpaste"], { env })
    const before = held.exitCode === 0 ? held.stdout.toString() : ""
    // Universal Clipboard carries the clipboard only from a Mac someone used lately: on our test Mac, idle 75 min, the
    // phone pasted its own old clipboard. The person is said to be active for the 10 s the phone is given to take it.
    Bun.spawn(["/usr/bin/caffeinate", "-u", "-t", "10"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref()
    copy(text)
    return () => {
      if (before) copy(before)
    }
  },

  clipboardHolds(text) {
    const held = Bun.spawnSync(["/usr/bin/pbpaste"], { env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" } })
    return held.exitCode === 0 && held.stdout.toString() === text
  },

  openSettings(pane) {
    Bun.spawn(["/usr/bin/open", PANES[pane]], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    if (pane !== "accessibility") return
    // macOS's own prompt for the app this was started from, and that app shown in Finder to be dragged into the list.
    const prompt = 'ObjC.import("ApplicationServices"); $.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true }))'
    Bun.spawn(["/usr/bin/osascript", "-l", "JavaScript", "-e", prompt], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    const app = startedFromApp()
    if (app) Bun.spawn(["/usr/bin/open", "-R", app], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
  },
}

/** Where each pane is in System Settings. */
const PANES = {
  bluetooth: "x-apple.systempreferences:com.apple.BluetoothSettings",
  "bluetooth-privacy": "x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  "local-network": "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork",
}

/** Where macOS keeps the words of the pairing prompt, in each of its languages. */
const PROMPT_STRINGS = "/System/Library/CoreServices/BluetoothUIServer.app/Contents/Resources/Localizable.loctable"

/**
 * The names of the prompt's Connect and Allow buttons in every language macOS has, from its own strings (`table`, as
 * `plutil` reads PROMPT_STRINGS): a Mac set to Japanese says 接続, one in German Verbinden. English and Chinese are
 * always in, also when the strings cannot be read.
 */
export function promptButtons(table?: Record<string, Record<string, unknown> | undefined>): string[] {
  const names = new Set(["连接", "Connect", "配对", "Pair", "允许", "Allow"])
  for (const strings of Object.values(table ?? {}))
    for (const key of ["kBTUIServerPairButton", "kBTUIServerAllowButton"]) {
      const name = strings?.[key]
      if (typeof name === "string" && name.trim()) names.add(name.trim())
    }
  return [...names]
}

/**
 * AppleScript that clicks Connect / Pair on BluetoothUIServer's pairing sheet, by any of `names`. Explicit loop avoids
 * the `-1700` type-specifier error newer System Events throws on `whose name is in {...}`.
 */
export const pairingScript = (names: string[]) =>
  [
    'tell application "System Events"',
    '  if not (exists process "BluetoothUIServer") then error "no prompt"',
    '  tell process "BluetoothUIServer"',
    '    if (count of windows) is 0 then error "no window"',
    `    repeat with label in {${names.map((name) => JSON.stringify(name)).join(", ")}}`,
    '      if exists button (label as text) of window 1 then',
    '        click button (label as text) of window 1',
    '        return "clicked"',
    '      end if',
    '    end repeat',
    '  end tell',
    'end tell',
    'error "no button"',
  ].join("\n")

let confirmScript: string | undefined

/** The script, with the button names read from macOS once. */
function confirmPairingScript(): string {
  if (confirmScript) return confirmScript
  let table: Record<string, Record<string, unknown>> | undefined
  try {
    table = JSON.parse(Bun.spawnSync(["/usr/bin/plutil", "-convert", "json", "-o", "-", PROMPT_STRINGS], { stderr: "ignore" }).stdout.toString())
  } catch {}
  return (confirmScript = pairingScript(promptButtons(table)))
}

/** Click Connect on the Mac's pairing prompt. The phone shows the same request, and its user confirms it there. */
async function confirm(pairing: Pairing, tries = 10): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (tries > 1) await Bun.sleep(1000)
    if (!pairing.wanted()) return false
    const done = Bun.spawn(["/usr/bin/osascript", "-e", confirmPairingScript()], { stdout: "ignore", stderr: "ignore" })
    if ((await done.exited) === 0) {
      pairing.note("confirmed the pairing request on this Mac")
      pairing.clicked()
      return true
    }
  }
  return false
}

let appPath: string | null | undefined

/**
 * Where the app this was started from is (the terminal, by the bundle id macOS gives what it starts): the one to
 * allow under Accessibility. Looked up once.
 */
export function startedFromApp(env: Record<string, string | undefined> = process.env): string | undefined {
  if (appPath !== undefined) return appPath ?? undefined
  const id = env.__CFBundleIdentifier
  appPath = null
  if (id && /^[\w.-]+$/.test(id)) {
    const found = Bun.spawnSync(["/usr/bin/osascript", "-e", `POSIX path of (path to application id "${id}")`], { stderr: "ignore" })
    const path = found.stdout.toString().trim().replace(/\/$/, "")
    if (found.exitCode === 0 && path.endsWith(".app")) appPath = path
  }
  return appPath ?? undefined
}

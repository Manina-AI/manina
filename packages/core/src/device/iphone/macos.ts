import type { Host, Pairing } from "./host.ts"

/** The helper's bundle identifier, as bluetoothd's log names it. */
const BUNDLE = "ai.manina.helper"

/** A Mac as an iPhone's host: Manina.app (native/macos, Swift) and the AirPlay receiver (native/airplay, C). */
export const macos: Host = {
  helper: "Manina.app/Contents/MacOS/manina-helper",
  receiver: "receiver",
  pictureLag: 100,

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
   * request is shown. macOS then asks its own user to confirm; when a pairing is wanted, that is answered here
   * (it needs Accessibility permission; without it, click Connect on the Mac).
   */
  followPairing(pairing) {
    const predicate = 'process == "bluetoothd" AND (eventMessage CONTAINS "Denying pairing request from device" OR eventMessage CONTAINS "Displaying pairing request alert")'
    let watcher
    try {
      watcher = Bun.spawn(["/usr/bin/log", "stream", "--style", "compact", "--predicate", predicate], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
    } catch {
      return () => {}
    }
    void (async () => {
      let buffer = ""
      for await (const chunk of watcher.stdout.pipeThrough(new TextDecoderStream())) {
        buffer += chunk
        for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
          const line = buffer.slice(0, end)
          if (line.includes("Denying pairing request")) {
            const id = /device "([0-9A-Fa-f-]{36})"/.exec(line)?.[1]
            if (id) pairing.identity(id)
          } else if (line.includes(BUNDLE) && pairing.wanted()) void confirm(pairing)
        }
      }
    })()
    return () => watcher.kill()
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
}

/** Click Connect on the Mac's pairing prompt. The phone shows the same request, and its user confirms it there. */
async function confirm(pairing: Pairing) {
  const script =
    'tell application "System Events" to tell process "BluetoothUIServer" to click (first button of window 1 whose name is in {"连接", "Connect", "配对", "Pair"})'
  for (let i = 0; i < 10; i++) {
    await Bun.sleep(1000)
    const done = Bun.spawn(["/usr/bin/osascript", "-e", script], { stdout: "ignore", stderr: "ignore" })
    if ((await done.exited) === 0) return pairing.note("confirmed the pairing request on this Mac")
  }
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

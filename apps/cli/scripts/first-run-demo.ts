// `bun run demo`: a new user's first run, from the installer's last lines to a task that ends, in the real
// interface with nothing real behind it. No server is started, nothing is downloaded, no page is opened and no
// phone is touched: the interface talks to the scripted server below, which signs in five seconds after Enter and
// lets an iPhone pair and mirror by the clock. Where a new user most often gets stuck is said before and after.

import { ServerError, type Connection } from "@manina/client"
import type { DeviceList, IPhoneStatus, RunResult, ServerEvent } from "@manina/contracts"
import { VERSION } from "@manina/core"
import { bold, dim, signal } from "../src/theme.ts"
import { tui } from "../src/tui/index.ts"

const seconds = (since: number | undefined) => (since === undefined ? -1 : (Date.now() - since) / 1000)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** When Enter asked to sign in, when the window to pair opened, and whether the task was stopped. */
let signInAt: number | undefined
let pairAt: number | undefined
let stopped = false
let goal = ""
let config: Record<string, unknown> = { mode: "ask" }
const signedIn = () => seconds(signInAt) >= 5

/** The iPhone as the server would say it, by the seconds since the window to pair opened. */
function devices(): DeviceList {
  const at = seconds(pairAt)
  if (at < 0) return { devices: [], problems: [], mac: { app: "Terminal" } }
  const keyboard = at >= 10
  const mirroring = at >= 17
  const iphone: IPhoneStatus = {
    name: "main",
    receiver: "Manina",
    bluetooth: at < 2 ? "starting" : "powered on",
    advertising: !keyboard,
    paired: keyboard,
    keyboard,
    stage: "",
    mirroring,
    pointerSeen: mirroring,
    model: "iPhone 15 Pro",
    phoneIp: null,
    pairingSeconds: Math.max(0, Math.round(180 - at)),
  }
  // The Mac's own prompt: the terminal may not click it at first, and is allowed to a few seconds later.
  return { devices: [{ id: "iphone", platform: "iphone", name: "iPhone 15 Pro", state: keyboard && mirroring ? "device" : "connecting", iphone }], problems: [], mac: { app: "Terminal", accessibility: at >= 6 } }
}

const steps = [
  { n: 1, op: "OPEN", text: "Open Settings", value: "Settings", capture_ms: 41, act_ms: 1900 },
  { n: 2, op: "TAP", text: "Tap Wi-Fi", capture_ms: 38, act_ms: 620, at: { x: 500, y: 290 } },
]
const result = (status: RunResult["status"]): RunResult => ({ id: "demo", at: new Date().toISOString(), goal, phone: "iPhone 15 Pro", planner: "auto", plan: "", status, text: status === "done" ? "The Wi-Fi page is open." : "stopped", seconds: 7, steps: status === "done" ? steps : [] })

const api = {
  async get(path: string) {
    if (path === "/auth") return { providers: [{ id: "manina", name: "Manina", method: "browser", connected: signedIn() }], config }
    if (path === "/devices") return devices()
    if (path.startsWith("/auth/manina/login")) return signedIn() ? { state: "done", email: "you@example.com" } : { state: "waiting", attempt: 1, url: "" }
    if (path === "/account") return { email: "you@example.com", env: "live", balanceMicroUsd: null, freeCredit: null }
    if (path === "/runs") return { runs: [] }
    if (path === "/intents") return { kind: "local", intents: [] }
    if (path === "/history") return { runs: [] }
    if (path === "/schedule") return { schedules: [] }
    if (path.startsWith("/models")) return { models: [] }
    throw new ServerError("the demo has no answer for " + path, 404)
  },
  async post(path: string, body?: { goal?: string; turns?: unknown[] }) {
    // The account's model, played back: it asks for one check, then answers from it.
    if (path === "/diagnose") {
      await sleep(1500)
      if (!body?.turns?.length) return { tool: "phones" }
      return devices().devices.some((d) => d.state === "device")
        ? { answer: "Nothing is in the way: the iPhone has paired, listens to the keyboard and pointer, and mirrors. Type a goal. (demo: this answer is played back)" }
        : { answer: "The iPhone has not finished connecting.\n1. On the iPhone: Settings → Bluetooth → Manina → Pair.\n2. Settings → Accessibility → Touch → AssistiveTouch on.\n3. Control Centre → Screen Mirroring → Manina, on the same Wi-Fi as this Mac.\n(demo: this answer is played back)" }
    }
    if (path === "/auth/manina/login") {
      signInAt = Date.now()
      return { state: "waiting", attempt: 1, url: "https://manina.ai/cli/login?port=49213&state=demo&kinds=firebase,manina" }
    }
    if (path === "/iphone/pair") pairAt ??= Date.now()
    if (path === "/runs") {
      goal = body?.goal ?? ""
      stopped = false
      return { id: "demo", phone: "iPhone 15 Pro" }
    }
    if (path.endsWith("/stop")) stopped = true
    return { ok: true }
  },
  async put(_path: string, body: Record<string, unknown>) {
    return (config = { ...config, ...body })
  },
  async delete() {
    signInAt = undefined
    return { ok: true }
  },
  async *events(): AsyncGenerator<ServerEvent> {
    const script: [number, ServerEvent][] = [
      [600, { type: "planning" }],
      [1800, { type: "plan", plan: "1. Open Settings\n2. Tap Wi-Fi\n3. Check that the Wi-Fi page is shown" }],
      [300, { type: "note", text: "demo: these steps are played back, whatever the goal; no phone is touched" }],
      [2200, { type: "step", step: steps[0]! }],
      [1600, { type: "step", step: steps[1]! }],
      [1200, { type: "end", result: result("done") }],
    ]
    for (const [wait, event] of script) {
      for (let waited = 0; waited < wait && !stopped; waited += 100) await sleep(100)
      if (stopped) return void (yield { type: "end", result: result("stopped") })
      yield event
    }
  },
} as unknown as Connection

const say = (text = "") => process.stdout.write(text + "\n")
const pitfall = (text: string) => say(`  ${signal("turn")("!")} ${text}`)

say()
say(bold("A new user's first run, played back") + dim("   nothing is downloaded, started or opened; no phone is touched"))
say()
say(dim("$ curl -fsSL https://manina.ai/install.sh | sh"))
say(`Installed manina ${VERSION} in ~/.manina.`)
say("Update it later with: manina update")
say()
say("Next:")
say("  manina                 open it: it leads you to sign in, connect your phone and give it a goal")
say("  manina skill install   let Claude Code and Codex use the phone")
say()
pitfall("`manina: command not found`: ~/.local/bin is not on the PATH (the installer says the line to add); on Windows, open a new terminal.")
pitfall("Windows asks for an administrator once, for the firewall: turned down, choose Allow when the iPhone first mirrors.")
say()
say(bold("Now in the interface below:"))
say("  1. Press Enter to sign in. (Or type a goal first, as a hasty user would: it leads to the sign-in too.)")
say("  2. The sign-in “happens” by itself after 5 seconds; the phone pairs and mirrors by itself in about 17 more.")
say("  3. While the phone connects, type /diagnose: Manina's model runs a check here and says what to do.")
say("  4. Type a goal, such as: Open Settings and go to Wi-Fi. Esc twice stops it. Ctrl+D leaves.")
say()
say(dim("$ manina"))

await tui(api, () => true)

say()
say(bold("Where new users get stuck, step by step"))
say(dim("  Sign in"))
pitfall("The browser did not open (ssh, a remote desktop): the address is under the step, open it anywhere on this computer.")
pitfall("On the page, signing in is not all: “allow this computer” is the click that ends the wait. It waits ten minutes.")
say(dim("  Connect an iPhone"))
pitfall("The Mac asks for Bluetooth and Accessibility for the terminal: System Settings opens there. Allowed and it still asks? `manina serve --stop`, then open manina again.")
pitfall("In Settings → Bluetooth the entry may carry the Mac's name, not “Manina”.")
pitfall("The window to pair is three minutes: it now opens again by itself while the steps are shown.")
pitfall("AssistiveTouch goes on before Screen Mirroring: a phone whose pointer never shows is turned away, and Enter lets it in again.")
pitfall("“Manina” is not listed under Screen Mirroring: the iPhone and the computer are not on the same Wi-Fi.")
pitfall("Still stuck after the steps: /diagnose (or `manina doctor --ask`) has Manina's model run the checks and say what to do.")
pitfall("After the phone was locked or the server started again, Screen Mirroring is chosen again on the phone; the pairing is kept.")
say(dim("  Use it"))
pitfall("Chinese is typed through the Simplified Pinyin keyboard: it has to be among the iPhone's keyboards.")
pitfall("An iOS permission alert (“… would like to access the Camera”) takes a finger: the run stops and says so.")
pitfall("Tasks are billed to the Manina account: `manina auth` shows the balance and the free credit.")
say()
process.exit(0)

// The HTTP API of the server on this computer: every request carries the token of server.json as a bearer
// token. For each call, what is sent (a schema the server checks) and what comes back.

import { z } from "zod"
import { MODES, type RunResult, type RunStatus, type Step } from "./run.ts"
import { liveRecipe } from "./live.ts"
import { completeSchedule, type Config, type DeviceInfo, type Intent, type ModelInfo, type ProviderInfo, type Schedule } from "./things.ts"

/** GET /health */
export interface Health {
  version: string
  pid: number
  /** Whether this server runs scheduled intents. */
  schedules: boolean
  /** The tasks going on, from when each takes its phone until its end has been told; absent from older servers. */
  tasks?: number
  /**
   * The server holds several iPhones, each by its name (`--phone iphone:NAME`). Absent from an older server, which
   * drives one and takes any `iphone:NAME` for that one.
   */
  iphones?: boolean
  /** When it started (ms since 1970), and after how many unused minutes it ends itself (0: it stays). Absent from older servers. */
  started?: number
  idle?: number
}

/**
 * The longest goal a run takes, once trimmed, counted as api.manina.ai counts it for /act and /plan: in UTF-16 code
 * units (JavaScript's `length`, so an emoji such as 😀 is 2). Its run records and intents count code points, which
 * are never more. What the person sends while a run goes on is given to the models with the goal, so it counts too.
 */
export const MAX_GOAL = 1000

/** Why a goal is longer than a run takes ("is 1001 characters, ..."), or undefined when it is not. */
export function goalTooLong(goal: string): string | undefined {
  const length = goal.trim().length
  return length > MAX_GOAL ? `is ${length} characters, more than the ${MAX_GOAL} Manina takes` : undefined
}

/**
 * A goal kept before that rule, for the account's record: trimmed, and cut to MAX_GOAL at a whole code point (never
 * half an emoji).
 */
export function cutGoal(goal: string): string {
  let cut = goal.trim()
  if (cut.length <= MAX_GOAL) return cut
  cut = cut.slice(0, MAX_GOAL)
  // A high surrogate left at the end is half of a code point.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

const goal = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, context) => {
    const why = goalTooLong(value)
    if (why) context.addIssue({ code: "custom", message: why })
  })

/** POST /runs: start a task. */
export const runBody = z.object({
  goal,
  /** The person's own steps, one per line; empty: the planner writes them. */
  steps: z.string().optional(),
  phone: z.string().optional(),
  maxSteps: z.number().int().min(0).optional(),
  /** Someone is following the run and can answer questions. */
  attended: z.boolean().optional(),
  /** How much the run does without asking. Default: manina.json's, else "ask". */
  mode: z.enum(MODES).optional(),
  /** The saved intent this run is of, for the synced record. */
  intentId: z.string().optional(),
})
export type RunRequest = z.infer<typeof runBody>
export interface RunStarted {
  id: string
  /** The phone's name. */
  phone: string
  /**
   * The --phone value of the iPhone it runs on: for `--phone iphone:any`, the one the server chose (`iphone`, or
   * `iphone:NAME`); with several iPhones paired, also the one named (`iphone:NAME`).
   */
  chosen?: string
}

/** POST /runs/:id/answer: yes or no to the question with this id. */
export const answerBody = z.object({ id: z.number(), yes: z.boolean() })
export type Answer = z.infer<typeof answerBody>

/**
 * POST /runs/:id/message: change what a running task is doing. The run takes it up before its next step; the
 * step in flight finishes first. It is never an answer to a question the run asked.
 */
// No length of its own: one that, with the goal and what was sent before, is longer than a run takes is refused
// with 422 (see MAX_GOAL).
export const messageBody = z.object({ text: z.string().trim().min(1) })
export interface MessageQueued {
  /** How many messages wait for the run's next step, this one among them. */
  waiting: number
}

/**
 * POST /runs/:id/stop. A run that had already ended (it is kept for ten minutes) is not stopped: `stopped` is false
 * and `status` is how it ended, or "stopping" when an earlier stop already stopped it and it is still ending.
 */
export type RunStopped = { stopped: true } | { stopped: false; status: RunStatus | "stopping" }

/** One run that is going on, in GET /runs. */
export interface LiveRun {
  id: string
  at: string
  goal: string
  /** The phone's name. */
  phone: string
  /** Which of this Mac's iPhones, as --phone takes it ("iphone:NAME"), when it is not the only one: for this computer alone. */
  local?: string
  /** The --phone values that name the phone it is on (iphone, iphone:NAME, android:SERIAL, simulator:UDID). */
  phones?: string[]
  /** How many steps it has done. */
  steps: number
  /** The question it waits on, if any. */
  asking?: { id: number; question: string; final?: boolean }
}
/** GET /runs: the runs this server is doing now, oldest first. */
export interface LiveRuns {
  runs: LiveRun[]
}

/** GET /runs/:id: how far a run is, while it goes on and for a while after its end. */
export interface Progress {
  id: string
  at: string
  goal: string
  /** What the person sent that the run has taken up. */
  messages: string[]
  /** The phone's name. */
  phone: string
  /** The plan it is on now; "" before the first one is written. */
  plan: string
  steps: Step[]
  /** What it is doing now: writing a plan, looking at the screen and acting, waiting on a question, or over. */
  phase: "planning" | "acting" | "asking" | "ended"
  asking?: { id: number; question: string; final?: boolean }
  /**
   * The question the run waits on (the same as `asking`): answer it with POST /runs/:id/answer and this `id`.
   * `action` is what a yes does, in words; `final`: it publishes, sends, pays or deletes. `onPhone`: only someone at
   * the phone can do it, and a yes says it was done there (Manina does nothing on a yes); a client that cannot act on
   * the phone answers no, or sends POST /runs/:id/message with what to do instead and then answers.
   */
  question?: { id: number; prompt: string; action?: string; final?: boolean; onPhone?: boolean }
  /**
   * Whether a question waits for POST /runs/:id/answer now. A run that ended as "needs" has `answerable` false: it
   * is over, and what it left is for a person on the phone (said in `text`). A run started without `attended`
   * asks nothing: where it would ask, it ends so.
   */
  answerable: boolean
  seconds: number
  /**
   * "running" until it ends (whatever `phase` says), then how it ended: done, needs, error, stopped or max_steps.
   * Always there; a server before 0.2.15 sent it only once the run had ended.
   */
  status: RunStatus | "running"
  text?: string
  /** An `error` of the network or of Manina's service for a moment (`text` says which): the run may be started again. */
  retryable?: boolean
}

/**
 * GET /runs/:id?include_screen=1 adds `screen`: the last picture of the screen the run read (base64 JPEG), and its
 * size in its own pixels. Absent before the first look and once the run has ended. To tap by hand, take places
 * from GET /phones/screen, whose picture may be of another size.
 */
export interface RunScreen {
  picture: string
  width: number
  height: number
}

/**
 * POST /runs/:id/ask: a question about a run, answered in words from the goal, the plan, the steps so far and
 * the last picture of the screen the run took. It changes nothing in the run and does not touch the phone.
 */
export const questionBody = z.object({ question: z.string().trim().min(1).max(2000) })
/**
 * POST /diagnose: one turn of asking the account's model why the phone does not connect. `turns`: the checks it
 * asked for so far, each with what this computer found. It answers with the next check, or with the answer.
 */
export const diagnoseBody = z.object({ problem: z.string().trim().max(500).optional(), turns: z.array(z.object({ tool: z.string().max(40), result: z.string().max(6000) })).max(8) })
export type Diagnosis = { tool: string } | { answer: string }
export interface QuestionAnswered {
  answer: string
  /** "provider/model" that answered. */
  model: string
  /** Whether the model was shown the screen: only the actor is, when it takes pictures and the run had read one. */
  sawScreen: boolean
}

/** PUT /auth/:id: a provider's key. */
export const keyBody = z.object({ key: z.string().min(1) })

/** DELETE /auth/:id: whether a credential was there to remove, and the roles that named it, now unset. */
export interface Removed {
  removed: boolean
  unset?: ("actor" | "planner")[]
}

/** PUT /config; the answer is the whole manina.json. */
export const configBody = z.object({ planner: z.string().optional(), actor: z.string().optional(), mode: z.enum(MODES).optional() })

/** PUT /providers/:id: a provider of your own. */
export const providerBody = z.object({
  name: z.string().optional(),
  api: z.string().url(),
  npm: z.string().optional(),
  models: z.record(z.string(), z.object({ name: z.string().optional(), vision: z.boolean().optional() })).optional(),
})

/**
 * POST /auth/:id/login: start a sign-in through the browser, for the Manina account (`env` says which one) or a
 * provider that is signed in to. `device`: the person types a short code on any device instead of being sent
 * back to this computer, for a computer with no browser.
 */
export const loginBody = z.object({ env: z.string().optional(), device: z.boolean().optional() })

/**
 * A sign-in through the browser that is under way, or how it ended: GET /auth/:id/login?attempt=N, with the
 * number its start gave, so that the client that started one is not told about another's. While it waits: the
 * page to open, and with `device` the code to type there. DELETE /auth/:id/login?attempt=N stops it.
 */
export type SignIn = { state: "waiting"; attempt: number; url: string; code?: string } | { state: "done"; email?: string } | { state: "error"; error: string }

/** One provider in GET /auth: Manina signs in through the browser, the others take a key. */
export interface AuthProvider extends Omit<ProviderInfo, "models"> {
  method: "browser" | "key"
  models?: number
}
/** GET /auth */
export interface AuthState {
  providers: AuthProvider[]
  config: Config
}

/** GET /account: the Manina account that is signed in. The amounts are passed on as the account's API gave them. */
export interface Account {
  email?: string
  env: string
  balanceMicroUsd: number | null
  freeCredit: { remainingMicroUsd?: number } | null
  freeCreditDeclined?: boolean
  pricePerCallMicroUsd?: number
  /** Set when this computer cannot reach where the sign-in is renewed: what to do, as a sentence. */
  renewal?: string
}

export const CREDIT_HELP =
  "Before paying, check that the browser account matches `manina auth`. After payment, check the balance with `manina auth`, " +
  "inspect the current phone screen and retry only the remaining steps. Top up ($10 minimum) at https://manina.ai/account/billing?amount=10"
export const OUT_OF_CREDIT = "Manina credit is used up: Manina's model cannot be used until it is topped up. " + CREDIT_HELP

/** GET /models */
export interface ModelList {
  models: ModelInfo[]
}

/** GET /devices */
export interface DeviceList {
  /** The unambiguous default for a run or find among several phones. Omitted for a restricted remote. */
  defaultPhone?: string
  devices: DeviceInfo[]
  /** Why a kind of phone could not be listed. */
  problems: string[]
  /** This computer can drive an iPhone (a Mac): what it has for that. Absent elsewhere, and from an older server. */
  mac?: MacState
  /**
   * A newer Manina release than the server's, while one is out (from the check made about every four hours). Absent when
   * there is none, when release checks are off, and from an older server.
   */
  update?: UpdateHint
}

/** A newer release, for an agent or a program: in GET /devices, `manina … --json` output and MCP tool results. */
export interface UpdateHint {
  /** The newer release ("0.2.0"). */
  latest: string
  /** The version in use. */
  current: string
  /** What gets it: a command ("manina update", "npm i -g manina@latest"…), or the releases page. */
  command: string
  /** The same in a sentence, for a person. */
  message: string
}

/** What a Mac has for driving an iPhone, beside each iPhone's own status. */
export interface MacState {
  /**
   * Whether the app the server was started from may click on this Mac (Accessibility), which confirms the Mac's
   * own Bluetooth prompt when an iPhone pairs. Looked at only while one could pair; absent otherwise.
   */
  accessibility?: boolean
  /** That app, as the person finds it in System Settings: "Terminal", "iTerm", … */
  app: string
  /** Where that app is, when known: what is turned on (or dragged in) under Accessibility. */
  appPath?: string
  /**
   * This computer is a Windows PC, not a Mac: the name an iPhone lists it under in Settings > Bluetooth (the PC's own),
   * and once looked at (as an iPhone pairs, or connects without mirroring), whether Windows Firewall lets the iPhone's
   * screen in to the receiver: a rule does, Windows' administrator prompt to make one is up, or none was made.
   */
  windows?: { name: string; firewall?: "allowed" | "asking" | "not_allowed" }
  /** The name an iPhone lists this Mac under in Settings > Bluetooth: its computer name (System Settings > General > Sharing). */
  bluetoothName?: string
  /**
   * A Mac, once looked at (as an iPhone connects without mirroring): whether its firewall lets the iPhone's screen in
   * to the receiver: it does (or is off), macOS's password prompt to let it in is up, that was turned down, or it
   * blocks all incoming connections.
   */
  firewall?: "allowed" | "asking" | "not_allowed" | "block_all"
}

/** POST /mac/settings: open a pane of this Mac's System Settings, for the person to allow or turn on something there. */
export const settingsBody = z.object({ pane: z.enum(["bluetooth", "bluetooth-privacy", "accessibility", "local-network"]) })
export type SettingsPane = z.infer<typeof settingsBody>["pane"]

/** How to turn USB debugging on, on most Android phones. */
export const USB_DEBUGGING =
  "on the phone, Settings → About phone → tap Build number seven times (Samsung: under Software information; Xiaomi: MIUI version or OS version), then Settings → Developer options (on some phones under System or Additional settings) → USB debugging on"

/** A phone used over Wi-Fi before, not seen now: its address and port are new each time Wireless debugging is turned on. */
export const WIFI_AGAIN =
  "over Wi-Fi: turn Wireless debugging on again and run `manina android connect IP:PORT` with the IP address and port it shows now (they change after a restart or on another network; no need to pair again)"

/** A serial adb gives a phone it reaches over Wi-Fi: IP:PORT, or the name it found it under (adb-…._adb-tls-connect._tcp). */
export const overWifi = (serial: string) => serial.includes(":") || serial.includes("_adb-tls-connect")

/** On Windows, a phone adb does not see may need its maker's USB driver. */
export const WINDOWS_DRIVER = "on Windows, still not seen: install the phone maker's USB driver"

/** GET /android?phone=android[:SERIAL]: how this server drives an Android phone. */
export interface AndroidStatus {
  /** Which phone, as --phone takes it. */
  phone: string
  name: string
  /** Android's API level (23 is Android 6, 33 is Android 13). */
  sdk: number
  /** The phone takes taps and keys from this computer. When false, `help` says what to change on it. */
  input: boolean
  help?: string
  /** "stream": the screen arrives as video, a look is immediate; "screenshots": each look is one `screencap`. */
  screen: "stream" | "screenshots"
  /** Why there is no stream, when there is none. */
  note?: string
  /** Touches come from a touch screen made on the phone for Manina (as a finger's do), not injected. */
  touchscreen: boolean
}

// GET /iphone/screen returns image/jpeg from the iPhone already mirroring here, or 404 if no picture is
// available. GET /iphone/frame is the explicit screenshot and can start the iPhone helpers. Every /iphone request
// is for the iPhone its `phone` names ("iphone:NAME"; in the query of a GET, in the body of a POST), else for the
// only one: with several, it is refused (409, `several_phones`). GET /iphones is the status of each.

/** POST /iphone/pair and /iphone/forget/prepare take an optional iphone:NAME.
 * POST /iphone/forget/commit requires the exact name and single-use id returned by prepare. */
export const phoneBody = z.object({ phone: z.string().optional() })
/** What `manina iphone pair` found of the firewall in front of the receiver: Windows' rule for it, or the Mac's firewall. */
export const FIREWALL_STATES = ["allowed", "blocked", "no_rule", "block_all", "off", "unknown"] as const
/** `manina iphone pair`'s page for the iPhone: its QR code not drawn, drawn and never opened, or opened on the phone. */
export const QR_STATES = ["not_shown", "shown_not_opened", "opened"] as const
/**
 * POST /iphone/pair/hold, every second while `manina iphone pair` waits: the window stays open (up to 30 minutes
 * from when it opened), and at least 15 minutes from its opening after the asks stop. With what the command found on this computer while
 * the phone did not mirror, as words only (for the usage stats): whether its Bonjour look found the receiver, and
 * the firewall; and whether its QR code was drawn and its page opened on the iPhone. The answer is `{ ok: true }`.
 */
export const pairHoldBody = z.object({ phone: z.string().optional(), announced: z.enum(["yes", "no", "unknown"]).optional(), firewall: z.enum(FIREWALL_STATES).optional(), qr: z.enum(QR_STATES).optional() })
/**
 * POST /iphone/pair: the phone's status, its window open. `again`: it had been turned away (its pointer did not
 * show on its picture), so it was let in again first: forgotten, and the Bluetooth helper started again without
 * refusing its device. Mirroring is then chosen again on it. `advice`: said once when this pairing takes the
 * computer's paired iPhones past the number recommended (4); the pairing goes on all the same.
 */
export type Pairing = import("./things.ts").IPhoneStatus & { again?: boolean; advice?: string }

/**
 * POST /iphone/rename: the iPhone `phone` names ("iphone:NAME"; with none, the only one) is called `name` from now on.
 * Refused (409, `busy`) while a run or a command has it, and (422) for a name that cannot be given or is taken.
 * Answered with its status: `receiver` is still the one it mirrors to.
 */
export const renameBody = z.object({ phone: z.string().optional(), name: z.string() })
/** POST /iphone/awake: minutes an iPhone is kept from locking after its last use (0: never). */
export const awakeBody = z.object({ phone: z.string().optional(), minutes: z.number().int().min(0).max(240) })

/**
 * POST /iphone/input: one keyboard or pointer command, sent as it is. It takes the iPhone like any other use of
 * it: while a run or a direct command has the iPhone, it is refused with 409 and code `busy`, and nothing is sent.
 */
/** iOS's own Screen Recording: start it, stop it, or whether it runs (`manina iphone record`). */
export const recordBody = z.object({ op: z.enum(["start", "stop", "status"]), phone: z.string().optional(), pauseMirroring: z.boolean().optional(), usb: z.boolean().optional() })
/** POST /iphone/record/picture: the recording command's USB pictures of the phone's screen, as the server asks for them (`take`). */
export const recordPictureBody = z.object({ phone: z.string().optional(), png: z.string().optional() })
export const inputBody = z.object({ line: z.string().min(1), phone: z.string().optional() })
/** POST /live: a live recipe run on an iPhone (live.ts), its ticks and its end as server-sent events. */
export const liveBody = z.object({ recipe: liveRecipe, phone: z.string().optional(), seconds: z.number().positive().optional(), side: z.enum(["left", "right"]).optional() })

/**
 * Live touch: each finger (1 or 2) down or moved to x, y (0..1 of the mirrored frame), or lifted. `side` says which
 * side of a landscape picture the top of the phone is on, when the caller knows it: the picture alone does not tell.
 */
export const touchBody = z.object({
  side: z.enum(["left", "right"]).optional(),
  fingers: z.array(z.union([
    z.object({ id: z.union([z.literal(1), z.literal(2)]), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
    z.object({ id: z.union([z.literal(1), z.literal(2)]), up: z.literal(true) }),
  ])).min(1).max(2),
  phone: z.string().optional(),
})

/**
 * POST /iphone/pointer: set an iPhone's pointer travel by hand ("x0 width height" in `move` units, as MANINA_POINTER
 * takes it); with null drop that and the measured one, so that it is measured again at the next command; with
 * "measure", measure it now (the phone is held as for any command, and only its pointer moves). Answered with the
 * phone's status, and for "measure" with `measured` (`PointerMeasured`), or 422 saying why nothing was saved.
 */
export const pointerBody = z.object({
  phone: z.string().optional(),
  // "settle": right after pairing, measured when still the default, and the way back to mirroring read when due.
  travel: z.union([z.tuple([z.number().int(), z.number().int(), z.number().int()]), z.literal("measure"), z.literal("settle")]).nullable(),
})

/**
 * What measuring a pointer's travel came to: the travel saved, the seconds it took, and how far off (in `move` units)
 * the first aim landed at the four test places (a quarter in from each side) with the travel before and after; -1
 * where the pointer was not seen.
 */
export interface PointerMeasured {
  travel: [number, number, number]
  seconds: number
  off: number[]
  before: { travel: [number, number, number]; off: number[] }
}

/**
 * GET /phones/screen: the phone's screen now, for whoever looks at it and decides themselves. No model sees it.
 * Places in POST /phones/act are this picture's pixels.
 */
export interface Screen {
  /** Which phone, as --phone takes it: pass it to what is done next. */
  phone: string
  name: string
  width: number
  height: number
  /** A JPEG, base64. */
  picture: string
  /** With ?text=1: the text on the picture, top to bottom, each with its middle and its box in the picture's pixels. */
  text?: { text: string; x: number; y: number; left: number; top: number; right: number; bottom: number }[]
  /**
   * iPhone: ms since the phone last sent a new picture when this one was taken. A still screen sends none, so it
   * grows while nothing moves; compare it with the time since your last action to tell whether the picture is from
   * after it.
   */
  frameAgeMs?: number
  /** iPhone: no new picture and no heartbeat from the phone for 8 s while it mirrors: this picture may be old. */
  stale?: true
  /** Said with `stale`: what may be wrong and what to do. */
  warning?: string
}

/** POST /phones/act: one thing done on the phone, with nothing deciding it here. */
export const actBody = z.discriminatedUnion("op", [
  // A place on the picture (x, y), or a label (text): the server reads the screen, finds the one piece of text that
  // is the label, and taps it while it holds the phone, so nothing else acts on it in between. On iPhone the label
  // is read once more on the picture that shows the pointer on it. Refused, with nothing tapped: 422 with code
  // `text_not_found` (none, or gone before the tap), `text_ambiguous` (more than one), `text_moving` (still moving,
  // moved before the tap, or the screen turned, also while the pointer moved) or `pointer_unseen` (iPhone: the
  // pointer not seen inside the label's box on the picture the click would be made on); 409 with
  // `busy` while a run or another command has the phone.
  z
    .object({ op: z.literal("tap"), x: z.number().int().optional(), y: z.number().int().optional(), text: z.string().trim().min(1).max(200).optional(), phone: z.string().optional() })
    .refine((b) => (b.x === undefined) === (b.y === undefined) && (b.x === undefined) !== (b.text === undefined), "a tap is a place (x and y) or a label (text)"),
  z.object({ op: z.literal("press"), x: z.number().int(), y: z.number().int(), ms: z.number().int().min(100).max(10_000).optional(), phone: z.string().optional() }),
  z.object({ op: z.literal("drag"), x: z.number().int(), y: z.number().int(), toX: z.number().int(), toY: z.number().int(), hold: z.number().int().min(0).max(5_000).optional(), slider: z.boolean().optional(), scroll: z.boolean().optional(), phone: z.string().optional() }),
  z.object({ op: z.literal("swipe"), direction: z.enum(["up", "down", "left", "right"]), phone: z.string().optional() }),
  z.object({ op: z.literal("back"), phone: z.string().optional() }),
  z.object({ op: z.literal("home"), phone: z.string().optional() }),
  // `hid`: the keys go to the phone as they are, with no check that a keyboard is on the screen (a password or code field
  // is masked from the mirrored picture, keyboard included).
  z.object({ op: z.literal("type"), text: z.string().min(1).max(2000), hid: z.boolean().optional(), phone: z.string().optional() }),
  // iPhone from a Mac: through this Mac's clipboard and Universal Clipboard, then Cmd+V. Refused elsewhere (422,
  // `unsupported`).
  z.object({ op: z.literal("paste"), text: z.string().min(1).max(2000), phone: z.string().optional() }),
])
export type ActRequest = z.infer<typeof actBody>
export interface Acted {
  ok: true
  phone: string
  /** Text not fully confirmed on screen, or an unconfirmed coordinate click from an older server. */
  note?: string
  /**
   * iPhone, `tap X Y`: the click was sent (a tap that was not sent fails instead), and whether the pointer was seen
   * on the place first. `pointerConfirmed: false` means the tap may well have landed: look before tapping again.
   */
  sent?: true
  pointerConfirmed?: boolean
  /** A tap on a label: the text that was tapped, and its middle on the picture. */
  text?: string
  x?: number
  y?: number
}

/**
 * POST /find: where one thing is on the phone's screen now; with `tap`, it is tapped. `text`: `what` is text that
 * reads so on the screen (`tap --text`), and it is not there when no line of the screen's text has all its words.
 */
export const findBody = z.object({ what: z.string().min(1), tap: z.boolean().optional(), text: z.boolean().optional(), settle: z.boolean().optional(), edge: z.boolean().optional(), phone: z.string().optional() })
export interface Found {
  x: number
  y: number
  on_screen: boolean
  present_prob: number
  tapped: boolean
  /** The caller will read the screen next and the phone has already waited for it to settle. */
  settled?: boolean
  /** Asked with `edge`: a tap at the bottom edge changed nothing on the screen a second later. */
  still?: boolean
}

/**
 * POST /check: whether the phone's screen shows `text` (a page, "the notes list"), as the planner judges a run's goal
 * done on a screen. 422 with code `model_not_connected` when no planner that sees the screen is connected.
 */
export const checkBody = z.object({ text: z.string().trim().min(1).max(200), phone: z.string().optional() })
export interface Checked {
  yes: boolean
  /** The planner's answer: DONE, or what it would do to get there. */
  why: string
}

/** GET /history */
export interface History {
  runs: RunResult[]
}

/** PUT /intents: create (no id) or replace. */
export const intentBody = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  goal,
  steps: z.string().nullable().default(null),
  platform: z.string().default("any"),
  schedule: z
    .object({ kind: z.enum(["daily", "weekly", "interval"]), time: z.string().optional(), days: z.array(z.number().int().min(0).max(6)).optional(), minutes: z.number().int().min(5).optional() })
    .refine(completeSchedule, "daily takes an HH:MM time, weekly that and days 0-6, interval 5 to 10080 minutes")
    .nullable()
    .default(null),
  enabled: z.boolean().default(true),
})
/** The answer of PUT /intents: the intent as it is kept. */
export interface IntentSaved {
  intent: Intent
}
/** GET /intents */
export interface IntentList {
  /** "account": shared with the Manina account. "local": on this computer only. */
  kind: "account" | "local"
  intents: Intent[]
}

/** GET /schedule */
export interface ScheduleState {
  /** Whether this server runs schedules. */
  running: boolean
  schedules: { id?: string; title: string; schedule: Schedule | null; describes: string; enabled: boolean; next: string | null }[]
}

export const receiptId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)

/** JSON.parse keeps only the last value of a repeated key. In valid JSON every colon outside
 * a string introduces one member. A smaller parsed count means a key was lost, even if escaped. */
export function feedbackJson(text: string): unknown {
  let members = 0
  const value = JSON.parse(text, (_, item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) members += Object.keys(item).length
    return item
  })
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) {
    if (token === ":") members--
  }
  if (members !== 0) throw new FeedbackError()
  return value
}

const receipts = {
  feedback: z.strictObject({ id: receiptId }),
  report: z.strictObject({ id: receiptId, report_id: receiptId }),
}

export function confirmedId(text: string, expected: unknown, endpoint: keyof typeof receipts): string | undefined {
  const result = receipts[endpoint].safeParse(feedbackJson(text))
  if (!result.success || result.data.id !== expected) return
  if ("report_id" in result.data && result.data.report_id !== expected) return
  return result.data.id
}

export const feedbackPreview = z.strictObject({
  draft: z.object({ words: z.string(), about: z.string(), logLines: z.number(), screenshot: z.boolean() }),
})

const localReceipt = feedbackPreview.extend({
  sent: z.strictObject({ via: z.literal("feedback"), id: receiptId }),
})

export function localFeedbackId(answer: unknown, expected: string): string {
  const result = localReceipt.safeParse(answer)
  if (!result.success || result.data.sent.id !== expected) throw new FeedbackError()
  return result.data.sent.id
}

export class FeedbackError extends Error {
  constructor(readonly status = 0) {
    const reason = status === 429 ? "Rate limited. Try again later." : status === 404 || status === 503 ? "The service is unavailable." : status === 201 ? "Invalid receipt." : "Delivery could not be confirmed."
    super(`Feedback failed. ${reason} Run manina feedback --export and attach the resulting log to an email to support@manina.ai.`)
  }
}

/** POST /feedback: feedback about a run (its whole id; the last one when none), sent only with `send`. */
export const feedbackBody = z.object({
  feedback_id: receiptId.optional(),
  run: z.string().optional(),
  words: z.string().max(10_000).default(""),
  screenshot: z.boolean().default(true),
  send: z.boolean().default(false),
})
/** What feedback holds, in short, for the person to read before it is sent. */
export interface FeedbackDraft {
  words: string
  /** Manina's version, the OS, who acts and plans, the phone. */
  about: string
  run?: { id: string; goal: string; status: string; steps: number; notes: number }
  /** How many lines of the server's log of that run. */
  logLines: number
  /** The run's last screen goes with it. */
  screenshot: boolean
  /** The state of the phones goes with it (kind, paired, mirroring, …; no names or addresses). */
  phones?: boolean
}
/** Previous answers remain readable. Only localFeedbackId validates a new submission. */
export type FeedbackSent = { via: "feedback" | "report"; id: string } | { via: "github"; why: string }
/** The answer of POST /feedback: what it holds, and how it went when it was sent. */
export interface FeedbackAnswer {
  draft: FeedbackDraft
  sent?: FeedbackSent
}

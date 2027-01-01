// Anonymous usage stats: every event Manina may send, and every property each one may carry, declared here and
// nowhere else. A value is a boolean, a number, or one of the words listed for it in this file: nothing a person
// typed or a phone showed can become one (no goal, message, app name, path, model name, error text, screen text,
// phone name or identifier, coordinates). `stat` refuses anything else, and under `bun test` it throws, so a test
// that sends something undeclared fails.
//
// Sending them is the program's (apps/cli/src/telemetry.ts): release builds only, and never once they are
// turned off. Without a sink (a build from source, the tests) nothing goes anywhere.

import { FIREWALL_STATES, MODES, QR_STATES, RUN_STATUSES } from "@manina/contracts"
import { logTime } from "./log.ts"
import { VERSION } from "./version.ts"
import { REMIRROR_STEPS } from "./device/iphone/remirror.ts"

type Words = readonly string[]
type Spec = { kind: "word"; words: Words } | { kind: "number" } | { kind: "boolean" }

const word = <const W extends Words>(words: W) => ({ kind: "word", words }) as const
const number = { kind: "number" } as const
const boolean = { kind: "boolean" } as const

/**
 * The ways in to the phone. "api": a program of its own that talks to the server (`manina serve --ensure`).
 * A new way in is one more word here.
 */
export const WAYS = ["run", "tui", "web", "schedule", "phone", "api"] as const
export type Way = (typeof WAYS)[number]

/** The coding agent a command was run from, as its own environment says; "other": one that says it is an agent. */
export const AGENTS = ["claude_code", "codex", "other", "none"] as const
export type Agent = (typeof AGENTS)[number]

/** The commands, by name; anything else typed is "unknown". */
export const COMMANDS = ["tui", "web", "help", "version", "serve", "schedule", "login", "logout", "auth", "model", "devices", "run", "send", "ask", "runs", "find", "intents", "iphone", "history", "mode", "telemetry",
  // the phone by hand: a picture of the screen, and one thing done on it
  "screen", "tap", "press", "drag", "swipe", "back", "home", "type", "paste", "wait",
  // a coding agent's skill for them, and what is in the way of using the phone
  "skill", "doctor",
  // the same commands as an MCP server
  "mcp",
  // the newest version, installed
  "update",
  // Android over adb (`android connect`, `push`), and what had no word before
  "android", "push", "feedback", "remote", "stop",
  // a task given to ChatGPT's Skydive
  "skydive",
  // one replay picture of a task's steps, made on this computer
  "storyboard",
  "unknown",
] as const
/** The commands whose next word is a subcommand; for the others it is something typed (a goal, a question). */
export const WITH_SUBCOMMAND: readonly string[] = ["auth", "model", "intents", "iphone", "schedule", "history", "telemetry", "skill"]
/**
 * The form a command was run in, where it has more than one: find, or find that taps (`--tap`); run with the
 * planner's steps, or with steps given (`--steps`); tap at x, y, or on a text (`--text`); screen alone, or with its
 * text (`--text`); wait until a text is there, or gone (`--gone`); doctor's checks, or its model asked (`--ask`).
 */
export const FORMS = ["find", "find_tap", "run", "run_steps", "tap_xy", "tap_text", "screen", "screen_text", "wait", "wait_gone", "doctor", "doctor_ask"] as const
export type Form = (typeof FORMS)[number]
export const SUBCOMMANDS = ["", "login", "list", "logout", "actor", "planner", "pair", "status", "forget", "shot", "input", "record", "add", "run", "rm", "approve", "show", "export", "install", "uninstall", "on", "off", "internal"] as const

/**
 * The model providers Manina has built in (packages/core/src/models.ts), by id. A provider of the person's own,
 * from manina.json, is "custom", whatever its name.
 */
export const PROVIDERS = [
  "manina", "typesafe", "openai", "openai-codex", "anthropic", "google", "deepseek", "openrouter", "xai", "mistral", "groq", "cerebras",
  "together", "fireworks", "moonshotai", "moonshotai-cn", "zai", "minimax", "minimax-cn", "nvidia", "huggingface", "baseten",
  "vercel-ai-gateway", "custom", "none",
] as const
export type ProviderWord = (typeof PROVIDERS)[number]

/**
 * What failed, fine enough to act on: given where an error is thrown or caught (`coded`), or told from our own
 * error classes. "none": nothing failed (a task that is done). Anything else is "other".
 */
export const FAILURES = [
  "none",
  // a task, when it is refused before its first step
  "busy", "no_model", "model_not_connected", "model_misconfigured", "no_phone", "helper_missing",
  // a direct phone command when more than one phone could be meant and none was named
  "several_phones",
  "not_paired", "bluetooth_not_connected", "not_mirroring", "other_device",
  // this computer's Bluetooth, while an iPhone pairs: off, not allowed for Manina, not started, or a PC's that cannot
  // act as a keyboard (or none at all)
  "bluetooth_off", "bluetooth_permission", "bluetooth_error", "bluetooth_unsupported",
  // the phone: the screen
  "screenshot_failed", "mirroring_lost", "video_helper_stopped", "ocr_failed",
  // the phone: Bluetooth, the pointer and the keyboard
  "bluetooth_lost", "bluetooth_ack_timeout", "bluetooth_report_refused", "input_invalid", "pointer_unseen",
  // an iPhone's pointer travel still the default: measuring it failed, or it was measured on the Home Screen just now
  "calibration_failed", "uncalibrated",
  "spotlight_failed", "app_not_found", "no_effect", "no_keys_for_app", "keyboard_not_english", "keyboard_not_pinyin", "candidate_not_found", "typed_not_seen", "no_focus",
  // a direct tap on a label read off the screen, refused before anything is clicked
  "text_not_found", "text_ambiguous", "text_moving",
  // Android, through adb: adb missing, its server not started (another program holds its port), another adb of a
  // different version stopping this one's server, the computer not allowed, the phone offline, a screenshot or the
  // phone's list of what is on its screen not given, input refused, an adb command that failed otherwise
  "adb_not_found", "adb_server_failed", "adb_version_mismatch", "unauthorized", "offline", "screencap_failed", "ui_dump_failed", "inject_refused", "adb_failed",
  // the phone, when nothing above says more
  "unsupported", "phone_error",
  // the models
  "model_refused", "model_auth", "model_rate_limited", "model_unavailable", "model_unreachable", "model_output_unreadable", "model_error",
  // the Manina account
  "signed_out", "out_of_credit", "plan_limit", "account_not_open", "account_unavailable",
  "timeout",
  // how a task that is not done ended without an error
  "stopped", "max_steps", "stuck", "unsure", "offscreen", "lost", "final_step", "phone_couldnt", "needs_person",
  // ... on what only the person can do on the phone (it is locked, an iOS alert only a finger answers)
  "person_only",
  // ... and when a required visual check did not confirm completion
  "not_done",
  // a command: typed wrong, or the server could not be reached or refused it
  "usage", "server_unreachable", "server_refused",
  // ... or failed on this computer: the server did not start in time, the config dir (or a folder it is in) cannot
  // be made or written (EACCES, EPERM, EROFS), something else cannot, the disk is full, or another error from the
  // system (an errno)
  "server_not_started", "config_unwritable", "permission_denied", "disk_full", "os_error",
  "other",
] as const
export type FailureCode = (typeof FAILURES)[number]

/** Where in Manina's own code it failed: one fixed name per place an error is thrown or caught. */
export const STAGES = [
  "none", "run.start", "run.screen", "run.model", "run.phone", "run.decide", "run.plan",
  "brain.resolve", "phones.pick", "phones.ready",
  "iphone.host", "iphone.frame", "iphone.video", "iphone.ocr", "iphone.radio", "iphone.input", "iphone.open", "iphone.keyboard", "iphone.type",
  "android.adb",
  "provider.http", "provider.chat", "provider.answer", "manina.api", "manina.session",
  "skydive",
  "cli", "server", "server.start", "other",
] as const
export type Stage = (typeof STAGES)[number]

/** The class of an error that maps to no code: one of ours, a built-in one, else "other". Never its message. */
export const ERROR_CLASSES = [
  "none", "InputError", "ProviderError", "ApiError", "InvalidAnswerError", "SignedOutError", "UnsupportedError", "NotReadyError", "BusyError",
  "UsageError", "ServerError", "Error", "TypeError", "DOMException", "other",
] as const
export type ErrorClass = (typeof ERROR_CLASSES)[number]

/**
 * The adb command that failed: the program run on the phone for `adb shell` and `adb exec-out` when it is one of
 * these, else adb's own subcommand. Never its arguments.
 */
export const ADB_COMMANDS = [
  "devices", "connect", "disconnect", "pair", "push", "forward", "shell", "exec-out",
  "input", "screencap", "uiautomator", "monkey", "am", "pm", "dumpsys", "getprop", "settings", "ime", "other",
] as const
export type AdbCommand = (typeof ADB_COMMANDS)[number]

/** The word for the adb command with these arguments (`-s SERIAL` left out). */
export function adbCommand(args: readonly string[]): AdbCommand {
  const rest = args[0] === "-s" ? args.slice(2) : args
  const sub = rest[0] ?? ""
  if (sub === "shell" || sub === "exec-out") {
    const program = (rest[1] ?? "").trim().split(/\s+/)[0]!
    if (program !== "shell" && program !== "exec-out" && (ADB_COMMANDS as readonly string[]).includes(program)) return program as AdbCommand
  }
  return oneOf(ADB_COMMANDS, sub, "other")
}

/** What is known of a failure: all of it words and numbers. */
export interface FailureInfo {
  code: FailureCode
  stage: Stage
  /** The HTTP status a model or the account answered with. */
  status?: number
  /** How many times the call was tried again before it failed. */
  retries?: number
  /** Android: the adb command that failed. */
  adb?: AdbCommand
}

const TAG = Symbol.for("manina.failure")

/**
 * Say what an error is, where it is thrown or caught: the first place to say so wins, so a cause stays what it
 * was as the error goes up. Returns the error.
 */
export function coded<E>(error: E, code: FailureCode, stage: Stage, more: { status?: number; retries?: number; adb?: AdbCommand } = {}): E {
  const status = httpStatus(more.status)
  const retries = Number.isInteger(more.retries) && more.retries! >= 0 ? more.retries : undefined
  const adb = more.adb ? oneOf(ADB_COMMANDS, more.adb, "other") : undefined
  const info: FailureInfo = { code, stage, ...(status ? { status } : {}), ...(retries !== undefined ? { retries } : {}), ...(adb ? { adb } : {}) }
  if (error && typeof error === "object" && !Object.hasOwn(error, TAG)) Object.defineProperty(error, TAG, { value: info })
  return error
}

/** An HTTP status a model or the account answered with: a whole number from 400 to 599, else undefined. */
export function httpStatus(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599 ? value : undefined
}

/** What `coded` said about an error, if anything. */
export function codeOf(error: unknown): FailureInfo | undefined {
  return error && typeof error === "object" && Object.hasOwn(error, TAG) ? ((error as Record<symbol, FailureInfo>)[TAG] as FailureInfo) : undefined
}

/** An error made from another keeps what was said about the other. */
export function recoded<E>(from: unknown, to: E): E {
  const info = codeOf(from)
  return info ? coded(to, info.code, info.stage, info) : to
}

/** What an HTTP status from a model provider says. */
export function httpCode(status: number): FailureCode {
  if (status === 401 || status === 403) return "model_auth"
  if (status === 429) return "model_rate_limited"
  if (status >= 500) return "model_unavailable"
  return "model_refused"
}

/** The kinds of action a step can be. "none": it failed before one was chosen. */
export const ACTION_KINDS = ["tap", "swipe", "type", "open", "back", "home", "wait", "done", "handback", "none"] as const
export type ActionKind = (typeof ACTION_KINDS)[number]

/**
 * What was still missing when a pairing ended; "none" when nothing was. The computer's Bluetooth: turned off, not
 * allowed, still starting, or not usable at all (`bluetooth_error`: no adapter, one that cannot act as a keyboard,
 * the helper stopped or could not publish the keyboard).
 */
export const MISSING = ["none", "bluetooth_off", "bluetooth_permission", "bluetooth_starting", "bluetooth_error", "not_paired", "bluetooth_not_connected", "not_mirroring", "other_device"] as const
export type Missing = (typeof MISSING)[number]

/**
 * This computer's Bluetooth as the helper said it, when a pairing ended on `bluetooth_error`: its power state, the
 * helper still starting, stopped or too old, a PC with no adapter or one that cannot act as a keyboard, the keyboard
 * not published or not advertised; "other" for anything else.
 */
export const RADIO_STATES = ["unknown", "resetting", "unsupported", "starting", "helper_stopped", "helper_outdated", "no_adapter", "no_peripheral_role", "not_advertised", "other"] as const
export type RadioState = (typeof RADIO_STATES)[number]

/**
 * How this computer's Bluetooth helper ended by itself: macOS ended it for asking for Bluetooth on behalf of an app
 * that does not say why it uses it (`privacy`), it crashed, something killed it, it exited, or it could not be started.
 * "unknown": one that stays between servers (Windows), whose end is only seen as its pipe closing.
 */
export const HELPER_ENDS = ["privacy", "crashed", "killed", "exited", "not_started", "unknown"] as const
export type HelperEnd = (typeof HELPER_ENDS)[number]

/** How long something lasted, or how long ago it was. */
export const SPANS = ["under_1m", "1_5m", "5_15m", "15_60m", "1_6h", "6_24h", "1_7d", "over_7d"] as const
export type Span = (typeof SPANS)[number]

/**
 * The first time each of these happened on this computer: the steps of getting started, and the first time each
 * thing that stops a first task was met (`stuck_*`).
 */
export const FUNNEL = [
  "first_run", "help_read", "doctor_run", "signed_in", "pairing_started", "paired", "mirroring", "phone_found", "first_action", "first_done",
  "stuck_no_phone", "stuck_adb_missing", "stuck_adb_unauthorized", "stuck_signed_out", "stuck_iphone_unpaired",
] as const

/** The failure codes that stop a first task, by the funnel step that counts the first time each was met. */
const STUCK: Partial<Record<FailureCode, FunnelStep>> = {
  no_phone: "stuck_no_phone",
  adb_not_found: "stuck_adb_missing",
  unauthorized: "stuck_adb_unauthorized",
  signed_out: "stuck_signed_out",
  no_model: "stuck_signed_out",
  not_paired: "stuck_iphone_unpaired",
}
export type FunnelStep = (typeof FUNNEL)[number]

/** How this program came to the computer: install.sh or install.ps1, the npm package, Homebrew, an archive unpacked by hand, the source. */
export const INSTALLS = ["managed", "npm", "brew", "archive", "source"] as const
export type InstallWord = (typeof INSTALLS)[number]

/** The checks of `manina doctor`, by name (apps/cli/src/doctor.ts), and how each came out: the worst of its lines. */
export const DOCTOR_CHECKS = ["server", "phone", "bluetooth", "iphone", "mirroring", "pointer", "input", "stream", "screen", "account", "version"] as const
export const CHECK_RESULTS = ["ok", "warn", "fail", "none"] as const

/** The script of a text, as one word: what a goal is written in, or what was typed. Never the text. */
export const LANGUAGES = ["zh", "en", "other"] as const
export const TYPED = ["none", "ascii", "cjk", "mixed"] as const
/**
 * iPhone: why measuring the pointer's travel failed. It took longer than it may (`timeout`), the screen moved by
 * itself, the pointer was not seen at enough places, the places it was seen at are not on one line, the line is no
 * iPhone's travel, the last aims still landed off, or something else failed meanwhile (the picture, the keyboard).
 */
export const CALIBRATION_REASONS = ["timeout", "screen_moving", "pointer_unseen", "not_on_line", "implausible", "aim_off", "error"] as const
export type CalibrationReason = (typeof CALIBRATION_REASONS)[number]

/**
 * iPhone: when the travel was measured, or aimed with unmeasured: before a task's first step, by itself at a tap
 * (or a swipe, any move that aims), or asked for (`manina iphone pointer NAME measure`).
 */
export const CALIBRATION_WHEN = ["run", "tap", "command", "pair"] as const

/** How the person stepped in while a task ran: stopped it, sent a message, or said no to a question. */
export const CORRECTIONS = ["stop", "message", "declined_final", "declined"] as const

/**
 * What kind of phone it was: a real iPhone, an iOS Simulator, a real Android phone, an Android emulator, or
 * "unknown" when it cannot be told. Told from what Manina already has (`deviceKind`), never asked of the phone.
 */
export const DEVICE_KINDS = ["iphone", "ios_simulator", "android", "android_emulator", "unknown"] as const
export type DeviceKind = (typeof DEVICE_KINDS)[number]

/** An Android model or hardware that only the emulator has (`sdk_gphone64_arm64`, `ranchu`, `goldfish`...). */
const EMULATOR_MODEL = /sdk[_ ]gphone|\branchu\b|\bgoldfish\b|android sdk built for/i

/**
 * The kind of phone from what is known of it: how it is driven (`platform`: a Device's `source`, "adb", "iphone"
 * or "simulator", or the kind of a --phone value, "android"), its adb serial, its model or hardware as given, and
 * `ro.kernel.qemu` when it was read. Nothing of these is sent: only the word.
 */
export function deviceKind(o: { platform?: string; serial?: string; model?: string; hardware?: string; qemu?: string }): DeviceKind {
  const model = `${o.model ?? ""} ${o.hardware ?? ""}`
  if (o.platform === "simulator") return "ios_simulator"
  if (o.platform === "iphone") return /\bsimulator\b/i.test(model) ? "ios_simulator" : "iphone"
  if (o.platform === "adb" || o.platform === "android") {
    return /^emulator-\d+$/.test(o.serial ?? "") || o.qemu?.trim() === "1" || EMULATOR_MODEL.test(model) ? "android_emulator" : "android"
  }
  return "unknown"
}

/** The kind of a phone being driven: its `source`, its id ("android-SERIAL") and its name ("Android MODEL"). */
export function deviceKindOf(device: { source: string; id: string; name: string }): DeviceKind {
  const serial = device.source === "adb" ? device.id.replace(/^android-/, "") : undefined
  return deviceKind({ platform: device.source, serial, model: device.name })
}

/** The kind of a --phone value as the server answers it ("iphone:NAME", "android:SERIAL", "simulator:UDID"); "unknown" for none. */
export function phoneKind(phone: string | undefined): DeviceKind {
  if (!phone) return "unknown"
  const at = phone.indexOf(":")
  const [platform, id] = at < 0 ? [phone, ""] : [phone.slice(0, at), phone.slice(at + 1)]
  return deviceKind({ platform, serial: id })
}

const way = word(WAYS)
const agent = word(AGENTS)
const phone = word(["iphone", "android", "other"])
const link = word(["mirroring", "bluetooth"])
const deviceKindWord = word(DEVICE_KINDS)
const check = word(CHECK_RESULTS)
const adbWord = word(ADB_COMMANDS)

/** Every event, with every property it may carry. */
export const EVENTS = {
  /** Which commands are run, from which coding agent, whether they work, and when not, what failed and where, as codes. */
  /**
   * `via`: typed on the command line, or a tool call of `manina mcp` (one event per call); `form`: which form of the
   * command (FORMS), for those that have more than one; `ms`: how long it took, start to end (whole ms).
   * `signed_in`: whether a Manina account is signed in here; `credit`: whether it could pay for a call when last read
   * ("unknown": not read since the sign-in); `skill`: the installed skill against this version's.
   * For `tap X Y` alone, what came before it with no pause of half an hour: the help, `doctor`, a `find` or `run`.
   */
  cli_command: { command: word(COMMANDS), subcommand: word(SUBCOMMANDS), form: word(FORMS), via: word(["cli", "mcp"]), ms: number, ok: boolean, agent, failure_code: word(FAILURES), failure_stage: word(STAGES), error_class: word(ERROR_CLASSES), http_status: number, adb_command: adbWord, signed_in: boolean, credit: word(["has", "none", "unknown"]), skill: word(["none", "current", "stale", "other"]), hint: word(["skill", "update", "login", "none"]), help_before: boolean, doctor_before: boolean, model_before: boolean },
  /**
   * Which way in the phone is used from, and from which coding agent: once per task, and per direct phone command
   * that worked, with whether it acted or only looked, and on which kind of phone (DEVICE_KINDS). Raw `iphone input` also drives setup and counts only in cli_command.
   */
  phone_used: { via: way, agent, acted: boolean, device_kind: deviceKindWord },
  /** Where a task is refused before its first step, and why. */
  run_not_started: { via: way, agent, failure_code: word(FAILURES), failure_stage: word(STAGES), error_class: word(ERROR_CLASSES), adb_command: adbWord },
  /**
   * How a task ended, on which kind of model, and how its steps went: counts and totals for the whole task, in
   * place of one event per step.
   */
  run_ended: {
    via: way,
    agent,
    phone,
    /** A real phone, or a simulator or emulator (DEVICE_KINDS). */
    device_kind: deviceKindWord,
    status: word(RUN_STATUSES),
    // How the abort arrived, not a guess at why the person stopped.
    stop_source: word(["client", "shutdown", "unknown"]),
    last_phase: word(["screen", "model", "phone", "question", "unknown"]),
    /**
     * For a task that is not done, what ended it ("none" for done), where in Manina's code, the class of the
     * error when no code says more, and the HTTP status a model answered with.
     */
    failure_code: word(FAILURES),
    failure_stage: word(STAGES),
    error_class: word(ERROR_CLASSES),
    http_status: number,
    /** Android: the adb command that failed, when one ended it. */
    adb_command: adbWord,
    /**
     * The step that ended it: its number, its kind of action, how often the call was tried again and how often the
     * same plan step was tried in a row, the model's own confidence in it when it gives one, the steps done
     * before it, and how long it took (ms, to 100).
     */
    failed_step: number,
    failed_action: word(ACTION_KINDS),
    call_retries: number,
    step_attempts: number,
    failed_confidence: number,
    steps_done: number,
    last_step_ms: number,
    /** Planner calls that failed while the task went on, and the last one's code. */
    plan_failures: number,
    plan_failure_code: word(FAILURES),
    /** "auto": a planner wrote the steps; "own": the person did. */
    planner: word(["auto", "own"]),
    /** Whether the model that looks at the screen is the Manina account's, or a provider of the person's own. */
    model: word(["manina", "own"]),
    actor: word(PROVIDERS),
    plan_model: word(PROVIDERS),
    mode: word(MODES),
    attended: boolean,
    seconds: number,
    /** Steps decided, and actions done on the phone by Manina, by kind. */
    steps: number,
    actions: number,
    taps: number,
    swipes: number,
    types: number,
    opens: number,
    backs: number,
    homes: number,
    waits: number,
    /** Steps the person did on the phone when asked. */
    by_person: number,
    /** The person said the goal is done when no check of the planner could confirm it. */
    done_by_person: boolean,
    /** Steps the model was unsure of. */
    unsure: number,
    /** Answers of the model whose op the run made another before doing it (each logged as `rewrote OP→OP (why)`). */
    rewrites: number,
    /** Action Space V2 ops made as the model gave them, sent to the planner for want of a way to make them, and stops before a final step left to the person. */
    v2_native: number,
    v2_planner: number,
    confirms: number,
    /** Actions after which the screen was the same; and of them, taps. */
    unchanged: number,
    taps_unchanged: number,
    /** iPhone: taps whose pointer had to be moved again, and the moves in all. */
    taps_corrected: number,
    pointer_corrections: number,
    /**
     * iPhone: times the pointer was not seen on the screen to correct its aim; and times it gave up, when one
     * correction still left it off, so the second and last was made (whether that one landed is not looked at).
     */
    pointer_not_found: number,
    pointer_gave_up: number,
    /** iPhone: of the times the pointer was not seen, those it was nowhere on the picture (not seen elsewhere either). */
    pointer_nowhere: number,
    /**
     * iPhone: whether the pointer's travel was this phone's (measured, or set by hand), and where it came from:
     * measured (`auto`), measured only approximately (`approx`: taps correct the rest), set by hand, still the default
     * after measuring failed, or never measured.
     */
    calibrated: boolean,
    calibration: word(["auto", "approx", "manual", "failed", "default"]),
    /** What the goal is written in (Chinese, English or other), never the goal. */
    goal_language: word(LANGUAGES),
    /** What the task typed, all together: plain ASCII, Chinese, both, or nothing; and type steps the phone could not do. */
    typed: word(TYPED),
    types_failed: number,
    /** Plans written again, by the run or for a message. */
    replans: number,
    /** Times the planner checked the screen against the goal (before done, or when the task went back and forth or past its plan); and of them, times it was not done. */
    done_checks: number,
    not_done: number,
    /** Interventions for repeated actions on an unchanged screen, back-and-forth navigation or a cycle handed back. */
    stalls: number,
    /** Messages that changed the task; those sent after its last step. */
    messages: number,
    late_messages: number,
    /** Time reading the screen, waiting on the planner, waiting on the model that looks, and acting on the phone (ms, to 100). */
    screen_ms: number,
    plan_ms: number,
    model_ms: number,
    phone_ms: number,
    /**
     * Calls to Manina's model that looks at the screen (Manina-4B-Lite): each act and each lookup, every retry
     * counted; 0 when that model is a provider of the person's own. And the median time of a step (ms, to 100).
     */
    act_calls: number,
    step_ms_p50: number,
    /** iPhone: time measuring the pointer's travel, and waiting for Bluetooth to link again after a drop (ms, to 100). */
    calibrate_ms: number,
    link_wait_ms: number,
  },
  /**
   * iPhone: measuring the pointer's travel failed, and why: when it was tried (CALIBRATION_WHEN), how many tries it
   * made, and whether the phone had a travel of its own before (`had_travel`: it is kept) or still the default. Of the
   * last try: at how many of the places it looked at the pointer showed (`seen` of `looked`); how late the picture
   * came after the pointer moved (`lag_ms`, 0 when that was not seen); whether Settings opened to measure in (a PC).
   */
  calibration_failed: { when: word(CALIBRATION_WHEN), reason: word(CALIBRATION_REASONS), tries: number, had_travel: boolean, seen: number, looked: number, lag_ms: number, settings: boolean },
  /**
   * iPhone: a task, or a direct command that moves the pointer, starts with no travel of this phone's: still the
   * default, never measured or measuring failed (`calibration`). Once per task or command.
   */
  uncalibrated: { when: word(["run", "tap"]), calibration: word(["failed", "default"]) },
  /**
   * iPhone: a direct tap at a place (`manina tap X Y`, or its MCP tool) refused because the pointer was not confirmed:
   * not seen, and whether it was nowhere on the picture; or still off after the last correction. Only taps that missed.
   * `calibration`: where the phone's travel came from, as in run_ended: measuring failed (`failed`) is told apart from
   * never measured (`default`).
   */
  tap_unconfirmed: { pointer: word(["not_seen", "nowhere", "still_off"]), calibrated: boolean, calibration: word(["auto", "approx", "manual", "failed", "default"]) },
  /** When and how the person steps in while a task runs, at which step. */
  run_corrected: { via: way, kind: word(CORRECTIONS), step: number },
  /** The Manina account signed in on this computer (from the command line, the interface or the page). */
  signed_in: {},
  /** A script install. A failure can be reported only when a working CLI is available. */
  install_ended: {
    kind: word(["new", "update", "reinstall"]), script: word(["sh", "ps1"]),
    result: word(["succeeded", "failed"]), failure_code: word(["download", "checksum", "unpack", "probe", "install"]),
  },
  /** `manina doctor` ran: whether it found everything ready, and how each of its checks came out. */
  doctor_ended: { ready: boolean, server: check, phone: check, bluetooth: check, iphone: check, mirroring: check, pointer: check, input: check, stream: check, screen: check, account: check, version_check: check },
  /** How often pairing an iPhone is begun. */
  pairing_started: {},
  /**
   * Whether pairing gets all the way, and what was missing when it did not; and what was seen of why. Not mirroring:
   * whether this computer's own Bonjour look found the receiver (`announced`), the firewall in front of it, and
   * whether any AirPlay sender reached the receiver in the window (`contacted`; the first from `manina iphone
   * pair`, "unknown" without it; the firewall from it too, else as the server found it). Not paired: whether any Bluetooth central connected or asked to pair in the window.
   * Bluetooth not usable: what the helper said of it (RADIO_STATES). "stopped": the server stopped meanwhile. Paired, not connected: whether the iPhone held a
   * link it did not use (`link`: "unused"), this computer held a pairing the iPhone no longer had ("old_bond"), or,
   * neither said, how far the sitting got: the keyboard connected and dropped ("dropped"), a central came and never
   * took the keyboard ("no_keyboard"), no central came ("no_contact"); "other" is from builds before these.
   * Always: whether `manina iphone pair` drew its QR code, and whether the iPhone opened the page behind it (`qr`;
   * "not_shown" without the command); and what the whole sitting saw, whatever was missing: a Bluetooth central
   * (`bluetooth_seen`), an AirPlay sender (`contacted`), mirroring (`mirrored`), whether the phone had not paired before
   * (`first`), and how many windows it opened (`windows`: one that ran out and was opened again within a minute is the
   * same pairing, ended once). A window that ran out with only mirroring missing ends when the phone mirrors, as a
   * success with how long after the window ran out (`after_window`), or an hour later.
   */
  pairing_ended: {
    result: word(["succeeded", "timed_out", "forgotten", "stopped"]), missing: word(MISSING), took: word(SPANS),
    announced: word(["yes", "no", "unknown"]), firewall: word(FIREWALL_STATES), contacted: word(["yes", "no"]),
    bluetooth_seen: word(["yes", "no"]), radio: word(RADIO_STATES), link: word(["unused", "old_bond", "dropped", "no_keyboard", "no_contact", "other"]), qr: word(QR_STATES),
    mirrored: word(["yes", "no"]), first: boolean, windows: number, after_window: word(SPANS),
  },
  /**
   * This computer's Bluetooth helper ended by itself, once per server for each way (HELPER_ENDS): how long it had run,
   * whether it had said the state of Bluetooth yet, and whether it asked for Bluetooth as Manina itself (`own`, a Mac).
   */
  helper_ended: { how: word(HELPER_ENDS), ran: word(SPANS), radio_seen: boolean, own: boolean },
  /**
   * A link to the iPhone came up: whether it is the first since the server started, and whether pairing was open.
   * The first mirroring since a start, with pairing closed, is mirroring chosen again after a restart.
   */
  iphone_connected: { link, first_since_start: boolean, while_pairing: boolean },
  /**
   * Further commands and task starts blocked by the same Bluetooth readiness failure, and how long it lasted from the
   * first, said once it changed (or after a pause).
   */
  bluetooth_retries: { commands: number, starts: number, lasted: word(SPANS) },
  /** Duplicate failed status checks after the first. The doctor report and command are counted separately. */
  check_retries: { check: word(["android", "doctor", "doctor_ended", "other"]), repeats: number, failure_code: word(FAILURES), failure_stage: word(STAGES) },
  /**
   * A link to the iPhone ended, and how long it had lasted: "lost", it went down while the server was up;
   * "server_stopped", it was still up when the server stopped (its time is how long it was used). A link counts as
   * lost only once it has been down 45 s; shorter drops it came back from are `drops`. When lost: what was missing
   * then (`reason`), and whether no input had been sent for a minute before (`idle`: the phone may have slept).
   */
  iphone_disconnected: { link, lasted: word(SPANS), ended: word(["lost", "server_stopped"]), reason: word(MISSING), idle: boolean, drops: number },
  /**
   * A link to the iPhone came back after it dropped. `way`: Manina chose the receiver again on the phone itself
   * ("manina", mirroring only), or it came back without Manina (the phone linked Bluetooth again, or the person chose
   * the receiver: "itself"). `result` "failed": Manina tried and the link stayed down, `failed_step` says where.
   * `seconds`: how long Manina's try took, or how long the link was down; `attempt`: Manina's tries in a row so far.
   * `reconnects`: how often Bluetooth came back since the server started.
   */
  iphone_recovered: {
    link, way: word(["manina", "itself"]), result: word(["succeeded", "failed"]), failed_step: word(["none", ...REMIRROR_STEPS]),
    seconds: number, attempt: number, reconnects: number,
  },
  /** Where people drop out on the way in: each step the first time it happens on this computer, and how long after the first run. */
  funnel: { step: word(FUNNEL), since_first: word(SPANS), new_install: boolean, installed_by: word(INSTALLS) },
  /** Who comes back: the first event of each day, with the days since the first run. */
  active_day: { days_since_first: number, new_install: boolean },
} as const satisfies Record<string, Record<string, Spec>>

export type EventName = keyof typeof EVENTS
type ValueOf<S> = S extends { kind: "word"; words: infer W extends Words } ? W[number] : S extends { kind: "number" } ? number : S extends { kind: "boolean" } ? boolean : never
export type Props<E extends EventName> = { [K in keyof (typeof EVENTS)[E]]?: ValueOf<(typeof EVENTS)[E][K]> }
export type Value = string | number | boolean

/**
 * What goes with every event: the version, the operating system and the processor, and PostHog's own three:
 * the library, no person profile (`$process_person_profile` false), and no place looked up from the address the
 * batch came from (`$geoip_disable` true). The last two are always so: the sender refuses a batch otherwise.
 */
export const BASE = {
  version: word([VERSION]),
  os: word(["darwin", "linux", "win32", "other"]),
  arch: word(["arm64", "x64", "other"]),
  $lib: word(["manina-cli"]),
  $process_person_profile: boolean,
  $geoip_disable: boolean,
  /** A computer marked as one of Manina's own test machines (`manina telemetry internal`), to leave out of the counts. */
  internal: boolean,
} as const satisfies Record<string, Spec>

/** A word from a list, or `otherwise` for anything else. */
export const oneOf = <W extends Words>(words: W, value: unknown, otherwise: W[number]): W[number] => (typeof value === "string" && words.includes(value) ? value : otherwise)

export function base(): Record<string, Value> {
  return {
    version: VERSION,
    os: oneOf(BASE.os.words, process.platform, "other"),
    arch: oneOf(BASE.arch.words, process.arch, "other"),
    $lib: "manina-cli",
    $process_person_profile: false,
    $geoip_disable: true,
  }
}

function fits(spec: Spec, value: unknown): boolean {
  if (spec.kind === "boolean") return typeof value === "boolean"
  if (spec.kind === "number") return typeof value === "number" && Number.isFinite(value)
  return typeof value === "string" && spec.words.includes(value)
}

/** What is wrong with an event, or undefined when every part of it is declared and every value fits. */
export function invalid(event: string, props: Record<string, unknown>): string | undefined {
  if (!Object.hasOwn(EVENTS, event)) return `undeclared event "${event}"`
  const specs: Record<string, Spec> = { ...BASE, ...EVENTS[event as EventName] }
  for (const [name, value] of Object.entries(props)) {
    const spec = specs[name]
    if (!spec || !Object.hasOwn(specs, name)) return `undeclared property "${name}" of "${event}"`
    if (!fits(spec, value)) return `a value of "${name}" of "${event}" that is not declared`
  }
  return undefined
}

/** Takes an event that was checked. */
export type StatsSink = (event: EventName, props: Record<string, Value>) => void

let sink: StatsSink | undefined
let onHold: (() => void) | undefined
let heldOff = false
let offHere: () => string | undefined = () => statsOffByEnv()

/**
 * Where stats go from this process; none: nowhere. `hold` is called when a client whose stats are off speaks to
 * this process: it drops what was noted and not sent, and stops what is being sent.
 */
export function setStatsSink(next: StatsSink | undefined, hold?: () => void): void {
  sink = next
  onHold = hold
}

/** A client whose stats are off spoke to this process: nothing more is sent from it until it ends. */
export function holdStatsOff(on = true): void {
  heldOff = on
  if (on) onHold?.()
}

export function statsHeldOff(): boolean {
  return heldOff
}

/** Running under `bun test`: there, something undeclared throws, so the test that sends it fails. */
const testing = () => process.env.NODE_ENV === "test" && /\.test\.[jt]sx?$/.test(typeof Bun === "undefined" ? "" : Bun.main)

/** Note one event. Anything undeclared is dropped, and under `bun test` it throws. */
export function stat<E extends EventName>(event: E, props: Props<E>): void {
  const problem = invalid(event, props as Record<string, unknown>)
  if (problem) {
    if (testing()) throw new Error("usage stats: " + problem)
    return
  }
  // To see what would be sent, on this computer only: every event that was checked, on stderr (the server's goes to server.log).
  if (process.env.MANINA_STATS_LOG === "1") console.error(`${logTime()} stat ${event} ${JSON.stringify(props)}`)
  if (heldOff || !sink) return
  sink(event, { ...(props as Record<string, Value>) })
}

/**
 * Why this program's own stats are off, for a client to tell the server it talks to (which may be another
 * build): its environment, by default; the program says more (`telemetry.ts`: no key, `manina telemetry off`).
 */
export function statsOffHere(): string | undefined {
  return offHere()
}

export function setStatsOffHere(why: () => string | undefined): void {
  offHere = why
}

/** Why stats are off from this process's environment, or undefined. */
export function statsOffByEnv(env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.DO_NOT_TRACK && env.DO_NOT_TRACK !== "0") return "DO_NOT_TRACK is set"
  if (env.MANINA_TELEMETRY === "0" || env.MANINA_TELEMETRY === "off") return "MANINA_TELEMETRY is off"
  if (env.CI) return "running in CI"
  return undefined
}

/** The names of the variables each coding agent sets for the commands it runs. */
const AGENT_NAMES: [Agent, string[]][] = [
  ["claude_code", ["CLAUDECODE"]],
  ["codex", ["CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_CI"]],
  ["other", ["AI_AGENT", "GEMINI_CLI", "CURSOR_AGENT"]],
]

/**
 * The coding agent this process runs under, from the variables each one sets for the commands it runs: whether
 * a variable of that name is set, whatever its value (an empty one too). No value is read, and none is sent.
 * "other": one that says it is an agent without saying which.
 */
export function codingAgent(env: Record<string, string | undefined> = process.env): Agent {
  const names = new Set(Object.keys(env))
  for (const [agent, wanted] of AGENT_NAMES) if (wanted.some((name) => names.has(name))) return agent
  return "none"
}

/** The word for a model provider: "manina" for the account, a built-in provider's id, else "custom". */
export function providerWord(spec: string | undefined, own: Record<string, unknown> = {}): ProviderWord {
  if (!spec || spec === "none") return "none"
  if (spec === "manina") return "manina"
  const id = spec.split("/")[0]!
  if (Object.hasOwn(own, id)) return "custom"
  return oneOf(PROVIDERS, id, "custom")
}

/** A length of time as a span. */
export function span(ms: number): Span {
  const minutes = ms / 60_000
  if (!(minutes >= 1)) return "under_1m"
  if (minutes < 5) return "1_5m"
  if (minutes < 15) return "5_15m"
  if (minutes < 60) return "15_60m"
  if (minutes < 360) return "1_6h"
  if (minutes < 1440) return "6_24h"
  if (minutes < 10080) return "1_7d"
  return "over_7d"
}

/** The steps of the way in that an event marks, each sent once per computer. */
export function funnelSteps(event: EventName, props: Record<string, Value>): FunnelStep[] {
  const steps: FunnelStep[] = ["first_run"]
  if (event === "cli_command" && props.command === "help") steps.push("help_read")
  if (event === "cli_command" && props.command === "doctor") steps.push("doctor_run")
  if (event === "signed_in") steps.push("signed_in")
  if (event === "pairing_started") steps.push("pairing_started")
  if (event === "pairing_ended" && props.result === "succeeded") steps.push("paired")
  if (event === "iphone_connected" && props.link === "mirroring") steps.push("mirroring")
  // A phone answered: a task reached one, or a direct command used it.
  if (event === "phone_used" || event === "run_ended") steps.push("phone_found")
  // Something done on the phone: an action in a task, or a direct command that tapped or typed (not one that only looked).
  if ((event === "run_ended" && Number(props.actions) > 0) || (event === "phone_used" && props.via === "phone" && props.acted === true)) steps.push("first_action")
  if (event === "run_ended" && props.status === "done") steps.push("first_done")
  const stuck = (event === "cli_command" || event === "run_not_started") && typeof props.failure_code === "string" ? STUCK[props.failure_code as FailureCode] : undefined
  if (stuck) steps.push(stuck)
  return steps
}

/** What a text is written in, as one word: any Chinese character makes it "zh", Latin letters alone "en". */
export function languageOf(text: string): (typeof LANGUAGES)[number] {
  if (/[\u3400-\u9fff]/.test(text)) return "zh"
  return /[A-Za-z]/.test(text) ? "en" : "other"
}

/** What was typed, all of it together, as one word. */
export function typedOf(texts: string[]): (typeof TYPED)[number] {
  const all = texts.join("")
  if (!all) return "none"
  const ascii = /^[\x00-\x7f]*$/.test(all)
  if (ascii) return "ascii"
  return /[\x21-\x7e]/.test(all.replace(/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/g, "")) ? "mixed" : "cjk"
}

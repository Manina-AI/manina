import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { CREDIT_HELP, MODES, type DeviceList, type LiveRun } from "@manina/contracts"
import { keypadKey, VERSION, writePrivate } from "@manina/core"
import { noteCommand } from "./command-context.ts"
import { commandFailure, commandStat } from "./command-stats.ts"
import { Output } from "./output.ts"
import { ran } from "./ran.ts"
import { announcePhone, onlyPerson, runFailure } from "./tasks.ts"
import { updateHint } from "./update.ts"

// `manina mcp`: the commands a coding agent runs from the skill, as the tools of an MCP server over stdio. Each tool
// call is the same command line `main` runs (the same checks and the same errors; with several phones and none named,
// the phone the session was started with or used last, see choosePhone), with its
// answer kept instead of printed: stdout is the protocol's, and nothing else may be written there.

/** The protocol versions this server speaks, newest first: a client's own is answered with itself. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

/** What the agent is told once, at the start: the skill's rules in short. */
export const INSTRUCTIONS = `Manina drives a real iPhone or Android phone connected to this computer with Manina's own phone model (Manina-4B-Lite). Do the phone's steps through the model:
- run: the way to do a task. Give the goal with its end state and, when you know the route, steps, one action per line, from where the phone is now: "Open Settings" (just the app name, even when its icon is out of sight), "Tap General", a step that focuses a field and then type "TEXT" on a line of its own. Manina's model reads each screen, decides and does each step, opening the app included. One app or outcome per run; a long task is several runs, each ended on a screen you check. Without steps it plans the route too, for an app you do not know.
- find_tap: the way to tap one thing yourself. Describe it ("the search field at the top", "the blue Continue button", "the Settings icon"); the model finds it on the screen now and taps it.
run and find_tap end their answer with the text on the screen after them: read it there instead of calling screen.
- Scrolling and going back go through the model too: to read a list longer than the screen, run with the step "Scroll down to the end of the list" (its answer has all the text it passed); to tap a thing further down, find_tap with scroll: true; to leave a page on the way, a step "Go back" in run.
- screen: where the phone is now, as text, when you have not just had it from run or find_tap; picture: true only when you must see an icon, a picture or a switch's state.
type, wait, and swipe, back and home (single moves, for when run does not fit) each do one thing; look again with screen or wait after each, never assume it worked. Apps can resume on a subpage, and a failed type can leave part of the text: look before retrying.
tap x, y is a fallback, for when the person chose to go on without Manina's model, or find_tap missed twice on a target described exactly: x, y are pixels of the screen, as screen gives them with picture: true or text: true.
If signed out, ask the person to run \`manina login\`. If credit is insufficient, stop and show them the billing instructions. Wait for them to confirm the balance or explicitly choose to continue without the model. Check the current screen before continuing with only the remaining steps.
Stop and ask the person before you send, post, pay, buy, order, delete or sign out (unless that exact thing is what they asked for), give an app a permission, or go past a passcode, password, Face ID, a code sent to them or a CAPTCHA: those are theirs to do.
With no phone yet: \`manina iphone pair\` (iPhone) or adb (Android), and \`manina doctor\` in a terminal says what is missing.`

type Input = Record<string, unknown>
type Schema = { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }

/** The MCP tool annotations: hints a client may use to decide what to ask the person before a call. */
type Annotations = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }

export interface Tool {
  name: string
  title: string
  description: string
  inputSchema: Schema
  annotations: Annotations
  /** The command line this call is, after `manina`; throws when the arguments are not what the tool takes. */
  argv: (input: Input) => string[]
}

const PHONE = { type: "string", description: "Which phone to use, as devices lists it: iphone, iphone:NAME, android, android:SERIAL or simulator:UDID. Without it the last named phone is used. Otherwise run and find prefer Android, then iPhone, then simulator. Ties require a choice. Omit when one phone is connected, or when the session was started with manina mcp --phone (then any other phone is refused)." }
const XY = {
  x: { type: "integer", minimum: 0, description: "Pixels from the left edge of the last screen picture." },
  y: { type: "integer", minimum: 0, description: "Pixels from the top edge of the last screen picture." },
}

class ArgumentError extends Error {}

function get(input: Input, name: string, kind: "string" | "integer" | "boolean", required = false): string | undefined {
  const value = input[name]
  if (value === undefined || value === null) {
    if (required) throw new ArgumentError(`${name} is required`)
    return undefined
  }
  const ok = kind === "string" ? typeof value === "string" : kind === "boolean" ? typeof value === "boolean" : Number.isInteger(value) && (value as number) >= 0
  if (!ok) throw new ArgumentError(`${name} must be ${kind === "integer" ? "a whole number, 0 or more" : `a ${kind}`}`)
  return String(value)
}

/** `--name=value` when it was given: a value that starts with -- stays a value. */
function option(input: Input, name: string, flag = name, kind: "string" | "integer" = "string"): string[] {
  const value = get(input, name, kind)
  return value === undefined ? [] : [`--${flag}=${value}`]
}

const flag = (input: Input, name: string, flag = name) => (get(input, name, "boolean") === "true" ? [`--${flag}`] : [])
const phone = (input: Input) => option(input, "phone")
const schema = (properties: Record<string, unknown>, required: string[] = []): Schema => ({ type: "object", properties: { ...properties, phone: PHONE }, ...(required.length ? { required } : {}), additionalProperties: false })
/** Looks only: the phone and the computer are left as they were. */
const reading: Annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
/** Moves around on the phone without changing anything in an app. */
const moving: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
/** Does what the control it touches does in the app: that can send, buy or delete. */
const acting: Annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
const RECT = "x, y are pixels of the screen from its top left, as screen gives them with picture: true or text: true; it fails, doing nothing, if the screen's size changed since (call screen again)."

export const TOOLS: Tool[] = [
  {
    name: "run",
    title: "Run a whole task on the phone",
    description: "The way to do a task on the phone: Manina's own phone model reads the screen, decides and does each step, opening the app included, and the call waits for it to end (its progress lines come as progress notifications when the client asks for them). Give steps, one action per line, when you know the route (\"Open Settings\", \"Tap General\", \"Tap About\"); give only the goal for a route you cannot know, and Manina plans it. One app or outcome per run: a long task is several runs, each ended on a screen you check with screen. For one tap on a screen you are looking at, use find_tap. Needs a signed-in Manina account (`manina login`), billed per step. It never answers for the person: a question, or what mode does not allow, ends the run as needs. Its answer also has the text it saw on the way: to read or count a list, add the step \"Scroll down to the end of the list\", or the run may stop at what the first screen shows. Write one action per line: \"Tap 1\", \"Tap 2\", not \"Tap 1, 2, then =\". Returns the steps done, how it ended (done, needs: left to you or the person, error, stopped by stop, or max_steps) and the text on the screen at the end (with its picture when it ended short), so no screen call is needed to check it. See runs while it goes.",
    inputSchema: schema({
      goal: { type: "string", description: "The task in plain words with its end state, e.g. \"Turn on Wi-Fi and see it connected\" (at most 1000 characters)." },
      steps: { type: "string", description: "Your own steps, one action per line (e.g. \"Open Settings\", \"tap Wi-Fi\", type \"hello\"), done instead of Manina's plan. Omit to let Manina plan." },
      mode: { type: "string", enum: [...MODES], description: "How much it does without asking. ask (default): nothing unsure, nothing that publishes, sends, pays or deletes; auto: also sends, posts and deletes what the goal names; always: all of it." },
      max_steps: { type: "integer", minimum: 0, description: "Stop a run that goes nowhere after this many steps (default 100; 0: no limit)." },
    }, ["goal"]),
    annotations: acting,
    argv: (input) => ["run", ...option(input, "mode"), ...option(input, "max_steps", "max-steps", "integer"), ...phone(input), "--", get(input, "goal", "string", true)!],
  },
  {
    name: "find_tap",
    title: "Tap a thing described in words",
    description: "The way to tap: describe one thing on the phone's screen (a button, a field, a row, an app icon, icons without a label included) and Manina-4B-Lite finds it on the screen as it is now and taps it, only when it is there. It aims more exactly than x, y read off a picture, and no picture enters your context. Say which one when there are several (\"the second result\", \"Send next to the message field\"). Several things, one per line, are tapped in order in one call (the keys of a number on a keypad: \"1\", \"2\", \"×\"...), stopping at the first one not found. Returns `(x, y) on screen true|false, present P` (P: 0-1, how sure it is the thing is there) and `tapped` when it tapped, then the text on the screen after the tap; on screen false: call it again with scroll: true for a thing further down a list or page, or go back. Needs a signed-in Manina account and uses its credit; if signed out, ask the person to run `manina login`. If credit is insufficient, stop and show them the billing instructions.",
    inputSchema: schema({
      what: { type: "string", description: "The thing, in words that pick it out (several, one per line, are tapped in order): label, kind, colour or place, e.g. \"the search field at the top\", \"the blue Continue button\", \"the Settings app icon\"." },
      scroll: { type: "boolean", description: "true: when it is not on the screen, scroll down and look again, until it is found or the page ends (default false). For a list or a page, not the Home Screen." },
    }, ["what"]),
    annotations: acting,
    argv: (input) => (get(input, "scroll", "boolean"), ["find", "--tap", ...phone(input), "--", get(input, "what", "string", true)!]),
  },
  {
    name: "screen",
    title: "See what is on the phone's screen",
    description: "Read the phone's screen as it is now. Returns a line `WIDTH x HEIGHT PHONE` and the text on the screen, top to bottom (the picture itself when no text could be read). Call it to see where the phone is before a step (run and find_tap already end with the screen's text). Then act through Manina's model: find_tap with a description to tap one thing, run for a task of several steps. picture: true adds the picture, for an icon, a photo or a switch's state that text cannot show; text: true lists each piece's x y, for tap x, y when find_tap cannot be used. To wait for text to appear use wait. Nothing is touched. Fails when no phone is connected (see devices).",
    inputSchema: schema({
      picture: { type: "boolean", description: "true: also return the picture of the screen, with the x y of each piece of text (default false: text only)." },
      text: { type: "boolean", description: "true: list the x y of each piece of text, for tap x, y (default false)." },
    }),
    annotations: reading,
    argv: (input) => (get(input, "picture", "boolean"), get(input, "text", "boolean"), ["screen", "--text", ...phone(input)]),
  },
  {
    name: "type",
    title: "Type text into the focused field",
    description: "Type text into the field that has the keyboard. Tap the field first (find_tap; its answer shows whether the keyboard came): with no field focused the text goes nowhere. On iPhone each newline presses Return, which can submit a form or send a message. Returns `ok PHONE`, or `not confirmed PHONE` with what the field reads when the text was typed but not read back in it, then the text on the screen after typing; correct only what is missing or wrong, as some of it is already in the field.",
    inputSchema: schema({ text: { type: "string", description: "The text to type, as is. Each newline presses Return." } }, ["text"]),
    annotations: acting,
    argv: (input) => ["type", ...phone(input), "--", get(input, "text", "string", true)!],
  },
  {
    name: "swipe",
    title: "Swipe to scroll",
    description: "Scroll the content on the screen one way: up shows what is below, down what is above, left the next page (of the Home Screen, a carousel), right the previous one. To read a whole list, give run the step \"Scroll down to the end of the list\" instead: its answer has all the text it passed; to find a thing further down and tap it, find_tap with scroll: true. Use swipe for one move of your own, then screen to see what came; to move one item use drag, to go back a page use back. Returns `ok PHONE`. It touches no control, but a swipe down at the top of some lists refreshes them.",
    inputSchema: schema({ direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Which way the content moves: up (see below), down (see above), left (next page), right (previous page)." } }, ["direction"]),
    annotations: moving,
    argv: (input) => ["swipe", get(input, "direction", "string", true)!, ...phone(input)],
  },
  {
    name: "back",
    title: "Go back one screen",
    description: "Go back one screen in the app: the Back button on Android, the back action on iPhone. Use it for one move of your own, to leave a page or close a sheet; inside a task, a step \"Go back\" in run does it. To leave the app use home. Returns `ok PHONE`. Some apps ask before dropping an unsent draft: check with screen.",
    inputSchema: schema({}),
    annotations: moving,
    argv: (input) => ["back", ...phone(input)],
  },
  {
    name: "home",
    title: "Go to the Home Screen",
    description: "Go to the phone's Home Screen. The app on the screen stays open in the background; nothing is closed or lost. Use it before opening another app (then run with the step \"Open APP\", or find_tap its icon); to go back one page inside an app use back. Returns `ok PHONE`.",
    inputSchema: schema({}),
    annotations: { ...moving, idempotentHint: true },
    argv: (input) => ["home", ...phone(input)],
  },
  {
    name: "wait",
    title: "Wait for text to appear or go",
    description: "Wait until text is on the phone's screen, or with gone: true until it is not, reading the screen about once a second (case and spaces ignored; longer text containing it also counts). Use it after an action whose result takes time (a page loading, a message sending) instead of calling screen again and again; it reads text only, so for an icon or a picture use screen or find. Returns the text found and its x y with the seconds waited, or that it is gone. Fails after timeout seconds without the change. Touches nothing.",
    inputSchema: schema({
      text: { type: "string", description: "The text to wait for, as it reads on the screen, e.g. \"Sent\"." },
      gone: { type: "boolean", description: "true: wait until the text is no longer on the screen (default false: until it is)." },
      timeout: { type: "integer", minimum: 1, maximum: 120, description: "Seconds to wait before failing (default 10, at most 120)." },
    }, ["text"]),
    annotations: reading,
    argv: (input) => ["wait", ...flag(input, "gone"), ...option(input, "timeout", "timeout", "integer"), ...phone(input), "--", get(input, "text", "string", true)!],
  },
  {
    name: "find",
    title: "Find where a described thing is on screen",
    description: "Locate one thing described in words on the phone's screen as it is now, found by Manina-4B-Lite, without tapping it; with tap: true it also taps it, as find_tap does. Use it to check whether something is there; to tap it, call find_tap. Returns `(x, y) on screen true|false, present P` (P: 0-1, how sure it is the thing is there) and `tapped` when it tapped; on screen false: swipe or go back, then try again. Needs a signed-in Manina account and uses its credit; if signed out, ask the person to run `manina login`. If credit is insufficient, stop and show them the billing instructions.",
    inputSchema: schema({
      what: { type: "string", description: "The one thing, in words that pick it out: label, kind, colour or place, e.g. \"the search field at the top\", \"Send next to the message box\"." },
      tap: { type: "boolean", description: "true: tap it when it is found on the screen (default false: only say where it is)." },
    }, ["what"]),
    annotations: acting,
    argv: (input) => ["find", ...flag(input, "tap"), ...phone(input), "--", get(input, "what", "string", true)!],
  },
  {
    name: "tap",
    title: "Tap at x, y or on a label (fallback)",
    description: `Fallback for find_tap: use find_tap to tap, and this only when the person chose to go on without Manina's model (signed out or out of credit), or find_tap has missed twice on a target described exactly. Taps once, either at x, y or, with text, on the piece of text on the screen now that reads it. ${RECT} With text and a signed-in account, Manina-4B-Lite finds the label, as find_tap does; otherwise, or when the model does not find it, it matches the text read on the screen ignoring case and spaces (whole text first, else text containing it), waits for the label to stand still and taps its middle; when the text is not there, is there several times or keeps moving, it taps nothing and says why. To hold use press. Returns \`ok PHONE\` (with the text it tapped and where). The tap does whatever that control does in the app: check with screen.`,
    inputSchema: schema({ ...XY, text: { type: "string", description: "A label on the screen to tap instead of x, y, e.g. \"Wi-Fi\". Give either text or both x and y." } }),
    annotations: acting,
    argv: (input) => {
      const text = get(input, "text", "string")
      if (text !== undefined) return ["tap", `--text=${text}`, ...phone(input)]
      return ["tap", get(input, "x", "integer", true)!, get(input, "y", "integer", true)!, ...phone(input)]
    },
  },
  {
    name: "press",
    title: "Long press (touch and hold)",
    description: `Touch and hold at x, y, then let go. ${RECT} Use it to open a context menu, start moving Home Screen icons, or select text; for a short touch use tap, to hold and move use drag. Returns \`ok PHONE\`. What the hold opens depends on the app: check with screen.`,
    inputSchema: schema({ ...XY, ms: { type: "integer", minimum: 0, description: "How long to hold, in milliseconds (default 800)." } }, ["x", "y"]),
    annotations: acting,
    argv: (input) => ["press", get(input, "x", "integer", true)!, get(input, "y", "integer", true)!, ...option(input, "ms", "for", "integer"), ...phone(input)],
  },
  {
    name: "drag",
    title: "Drag from one point to another",
    description: `Press at x, y, hold, move to to_x, to_y and let go (on an Android phone with no live picture of its own, a slow swipe from one to the other). ${RECT} Use it to move one thing (a slider, a list row, an app icon, a floating button); to scroll the content use swipe. Returns \`ok PHONE\`.`,
    inputSchema: schema({
      ...XY,
      to_x: { type: "integer", minimum: 0, description: "Where to let go: pixels from the left edge of the last screen picture." },
      to_y: { type: "integer", minimum: 0, description: "Where to let go: pixels from the top edge of the last screen picture." },
      hold: { type: "integer", minimum: 0, description: "How long to hold before moving, in milliseconds (default 300; 800 picks up an app icon or a list row)." },
      slider: { type: "boolean", description: "Set it when dragging a system slider's knob (iPhone): the drag lets go where it went. Without it, a drag whose pressed thing is not seen to follow goes back before letting go (default false)." },
      scroll: { type: "boolean", description: "Set it when scrolling a picker wheel or inner scrollable list (iPhone): paced vertical drag with end brake and settle, without patch snap-back or retry (default false)." },
    }, ["x", "y", "to_x", "to_y"]),
    annotations: acting,
    argv: (input) => ["drag", ...["x", "y", "to_x", "to_y"].map((name) => get(input, name, "integer", true)!), ...option(input, "hold", "hold", "integer"), ...flag(input, "slider"), ...flag(input, "scroll"), ...phone(input)],
  },
  {
    name: "push",
    title: "Put a file on the phone",
    description: "Copy a file from this computer onto the phone, for an app there to open (a photo, a document). Android: saved into Download. iPhone: served once on the local Wi-Fi and saved by its default browser in Files (Safari: Downloads; Chrome: On My iPhone → Chrome); the phone and the computer must be on the same Wi-Fi. iOS Simulator: a photo or a video goes into Photos; other files are refused. Returns `ok PHONE NAME is in ...` with where it went. Fails, copying nothing, when there is no file at path.",
    inputSchema: schema({ path: { type: "string", description: "The file on this computer: an absolute path." } }, ["path"]),
    annotations: { ...moving, openWorldHint: true },
    argv: (input) => ["push", ...phone(input), "--", get(input, "path", "string", true)!],
  },
  {
    name: "devices",
    title: "List connected phones",
    description: "List the phones this computer can drive now: Android phones and emulators over adb, paired iPhones, booted iOS Simulators. Returns one line per phone (platform, id, state, name), then any problem found (adb missing, an iPhone not reachable), or how to connect one when there is none. Call it first, or when another tool says no phone is available or several are connected; pass an id from it as phone to the other tools. Touches no phone.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: reading,
    argv: () => ["devices"],
  },
  {
    name: "runs",
    title: "List runs going on",
    description: "List the tasks that run (or the manina command line) started and that are still going on this computer: each one's id start, phone, steps so far, goal, and the question it waits on, if any. Finished runs are not listed. Use it to see whether a run still goes, or to get the id stop takes. Returns `No run is going on.` when there is none. Touches no phone.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: reading,
    argv: () => ["runs"],
  },
  {
    name: "stop",
    title: "Stop a run going on",
    description: "Stop a task that run started and that still goes: the only one going, or with run, the one whose id starts with it. Steps already done on the phone are not undone, and the run ends as stopped. Fails, stopping nothing, when no run goes, when several go and none is named, or when it has already ended. Returns `Stopped ID (goal)`.",
    inputSchema: { type: "object", properties: { run: { type: "string", description: "The start of the run's id as runs shows it (4 characters or more). Omit when one run is going." } }, additionalProperties: false },
    annotations: { ...moving, destructiveHint: true },
    argv: (input) => ["stop", ...option(input, "run")],
  },
]

/** An Output that keeps a command's answer, and its lines along the way, for the tool's result. */
export class Kept extends Output {
  data: unknown
  text = ""
  error?: string
  /** What the command failed with, for the usage stats (as codes, never its message). */
  failed?: unknown
  lines: string[] = []
  /** A read the server makes for its own answer, not one the agent asked for: left out of the usage stats. */
  uncounted = false
  override aside = false
  constructor(private readonly onLine?: (text: string) => void) {
    super(true)
  }
  override print(data: unknown, text: string): void {
    this.data = data
    this.text = text
  }
  override say(text: string): void {
    this.lines.push(text)
    this.onLine?.(text)
  }
  override need(text: string): void {
    this.say(text)
  }
  override fail(error: unknown, data?: unknown): number {
    this.failed = error
    this.error = error instanceof Error ? error.message : String(error)
    if (data !== undefined) this.data = data
    return 1
  }
}

/** One command line run as `main` runs it, its answer in `out`. */
export type Command = (argv: string[], out: Kept) => Promise<number>

/**
 * Each tool call counted in the usage stats as the command it is, like one typed (`cli_command`, via "mcp"): its
 * name, form, time and whether it worked, never its arguments.
 */
export function counted(command: Command): Command {
  return async (argv, out) => {
    const started = performance.now()
    const code = await command(argv, out)
    const event = commandStat(argv.filter((arg) => arg !== "--json"), { code, ms: performance.now() - started, via: "mcp", failed: out.failed ?? (code !== 0 ? ran.failed : undefined), run: argv[0] === "run" ? runFailure() : undefined })
    if (event && !out.uncounted) noteCommand(argv, event)
    return code
  }
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
export type ToolResult = { content: Content[]; isError?: boolean; structuredContent?: Record<string, unknown> }

let shots = 0

/**
 * One tool call: the tool's command line, run, and what it answered as the tool's result; with `hint`'s line (a
 * newer release, once a day) as a text of its own after the answer, when it has one.
 */
export async function callTool(name: unknown, input: unknown, command: Command, onLine?: (text: string) => void, hint?: () => string | undefined, session: Session = {}): Promise<ToolResult> {
  const result = await answerTool(name, input, command, onLine, session)
  let line: string | undefined
  try {
    line = hint?.()
  } catch {}
  if (line) result.content.push({ type: "text", text: line })
  return result
}

async function answerTool(name: unknown, input: unknown, command: Command, onLine: ((text: string) => void) | undefined, session: Session): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) throw Object.assign(new Error(`unknown tool ${JSON.stringify(name)}`), { rpc: -32602 })
  const failed = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true })
  let given = (input ?? {}) as Input
  if (typeof given !== "object" || Array.isArray(given)) return failed("the arguments must be an object")
  const unknown = Object.keys(given).filter((key) => !Object.hasOwn(tool.inputSchema.properties, key))
  if (unknown.length) return failed(`${tool.name} does not take ${unknown.join(", ")}`)
  // A session held to one phone stops only the run on it, never another agent's on another phone.
  if (tool.name === "stop" && session.pinned) {
    const listed = new Kept()
    listed.uncounted = true
    const going = (await command(["runs"], listed).catch(() => 1)) === 0 ? (listed.data as LiveRun[] | undefined) : undefined
    if (Array.isArray(going) && going.every((r) => r.phones)) {
      const named = typeof given.run === "string" ? given.run : undefined
      const mine = going.filter((r) => onPin(r.phones!, session.pinned!) && (named === undefined || r.id.startsWith(named)))
      if (mine.length !== 1) return failed(`pinned: no run${named ? ` whose id starts with "${named}"` : ""} is going on ${session.pinned}, the only phone this session drives: nothing was stopped.`)
      given = { ...given, run: mine[0]!.id }
    }
  }
  let notice = ""
  if (Object.hasOwn(tool.inputSchema.properties, "phone")) {
    // A session started with --phone drives that phone only: a call naming another is refused before anything runs.
    const named = typeof given.phone === "string" ? given.phone : undefined
    if (session.pinned && named !== undefined && named.toLowerCase() !== session.pinned.toLowerCase()) {
      return failed(`pinned: this session drives only ${session.pinned} (manina mcp --phone ${session.pinned}), not ${named}. Leave phone out, or ask the person to change the pin in the agent's MCP settings.`)
    }
    const model = ["run", "find", "find_tap"].includes(tool.name) || (tool.name === "tap" && given.text !== undefined)
    const chosen = await choosePhone(given, command, session, model ? (line) => {
      notice = line + "\n"
      onLine?.(line)
    } : undefined)
    if (typeof chosen !== "string" && chosen !== undefined) return chosen
    if (chosen !== undefined) given = { ...given, phone: chosen }
  }
  let argv: string[]
  try {
    argv = tool.argv(given)
  } catch (error) {
    if (error instanceof ArgumentError) return failed(`${tool.name}: ${error.message}`)
    throw error
  }
  // The picture goes to a file of its own, read back and taken away: it is someone's phone.
  const file = tool.name === "screen" ? join(tmpdir(), `manina-mcp-${process.pid}-${++shots}.jpg`) : undefined
  if (file) argv.splice(1, 0, file)
  // Steps are a file on the command line.
  const steps = tool.name === "run" ? get(given, "steps", "string") : undefined
  const stepsFile = steps ? join(tmpdir(), `manina-mcp-${process.pid}-${++shots}.txt`) : undefined
  if (stepsFile) writePrivate(stepsFile, steps!), argv.splice(1, 0, `--steps=${stepsFile}`)
  let out = new Kept(onLine)
  // While a run goes, its screens are read along the way: the text it scrolled past comes back with its answer.
  const passed = tool.name === "run" ? watch(given, command, () => out.lines.length > 0) : undefined
  try {
    let code: number
    if (tool.name === "find_tap") ({ code, out } = await findTaps(given, command))
    else code = await command(argv, out)
    const seenOnTheWay = passed ? await passed.stop() : ""
    const lines = notice + (tool.name === "run" && out.lines.length ? out.lines.join("\n") + "\n\n" : "")
    const ok = code === 0 && out.error === undefined
    const result = tool.name === "run" ? (out.data as { status?: string; failure?: string; text?: string } | undefined) : undefined
    const status = result?.status
    // Signed out or out of credit, as what ended the run or as the refusal of the call itself: the person is told first.
    const stop = accountStop(result?.failure ?? (out.failed === undefined ? undefined : commandFailure(out.failed).failure_code), out.error ?? out.text)
    if (!notice && (ok || status !== undefined)) remember(given, session)
    // The phones may have changed (one connected, one gone): the next call lists them again.
    if (!ok) session.seen = undefined
    const short = status === "needs" || status === "error" || status === "max_steps"
    // A run that ended needs or max_steps ran as it should: its answer is no error. Clients drop the pictures of an
    // error (Claude Code does), so only such an answer can carry the screen's picture.
    const ended = status === "needs" || status === "max_steps"
    // After the model acted or text was typed, the screen's text comes with the answer: no screen call is needed.
    const now = tool.name === "run" || ((tool.name === "find_tap" || tool.name === "type") && ok) ? await screenText(given, command, ended) : { text: "" }
    const after = now.text + seenOnTheWay
    const image: Content[] = now.image ? [now.image] : []
    // A run that ended short is gone on through the model too, not with taps at x, y.
    const onward = short && !stop && result && onlyPerson(result) ? "\n\nOnly the person can do this, on the phone: tell them what the screen shows and wait for them before calling run or find_tap again." : short && !stop ? `\n\nTo go on through Manina's model: run again with steps from the screen now (mode: auto when the goal itself names what it left, e.g. clearing a calculator or sending the message asked for), or find_tap for one tap. Ask the person first for what only they may do (see the instructions).` : ""
    if (!ok && !ended) return failed(lines + (out.error ?? (out.text || "failed")) + onward + stop + after)
    if (!ok) return { content: [{ type: "text", text: lines + (out.error ?? out.text) + onward + stop + after }, ...image] }
    if (file) return seen(given, out.data as Seen, file)
    // A tap at x, y read off a picture is often a little off: the next one is said to go through the model.
    const nudge = tool.name === "tap" && given.text === undefined ? "\n\nNext tap: find_tap with the thing in words; Manina-4B-Lite aims at it on the screen as it is then." : ""
    return { content: [{ type: "text", text: lines + out.text + nudge + after }, ...image] }
  } finally {
    void passed?.stop()
    for (const made of [file, stepsFile]) if (made) rmSync(made, { force: true })
  }
}

/**
 * What an agent is told when the model could not be used for the account: to stop and tell the person, rather than
 * go on with tap x, y for the rest of the task without the person hearing of it.
 */
export function accountStop(code: string | undefined, message = ""): string {
  if (code === "signed_out") return "\n\nManina's model cannot be used: this computer is signed out. Stop and ask the person to run `manina login` (eligible new accounts get $0.10 signup credit), then call this again. Tap at x, y only if they choose to go on without the model."
  if (code === "out_of_credit") {
    const help = message.includes(CREDIT_HELP) ? "" : CREDIT_HELP + "\n"
    return "\n\n" + help + "Stop and tell the person. Wait for their confirmation. Tap at x, y only if they choose to go on without the model."
  }
  return ""
}

/** One MCP session (one `manina mcp` process): the phone its calls went to, and the one it is held to (--phone). */
export type Session = { phone?: string; pinned?: string; seen?: { at: number; phones: DeviceList["devices"] } }

/** Whether a run on the phone `phones` names is on the pinned phone (`android` alone: any Android phone). */
const onPin = (phones: string[], pin: string) => phones.some((p) => p.toLowerCase() === pin.toLowerCase() || (/^(android|simulator)$/i.test(pin) && p.toLowerCase().startsWith(pin.toLowerCase() + ":")))

/** A phone as --phone takes it, the way the server tells them apart when it refuses several. */
const phoneOf = (d: DeviceList["devices"][number]) => d.phone ?? (d.platform === "iphone" ? d.id : `${d.platform}:${d.id}`)

/**
 * The phone a call that names none goes to: the session's pinned one, or the one it named last (see `remember`);
 * else model calls can use the server's default without pinning it. With one phone or an older server, the
 * call goes on as before, without a phone, and the session is not held to it: the lone phone may be another agent's,
 * and a second phone may connect later.
 */
async function choosePhone(given: Input, command: Command, session: Session, announce?: (line: string) => void): Promise<string | ToolResult | undefined> {
  if (given.phone !== undefined && given.phone !== null) return undefined
  if (session.pinned) return session.pinned
  if (session.phone) return session.phone
  // The list is kept a few seconds: each tap of a one-phone agent would otherwise ask adb and simctl again.
  let phones = session.seen && Date.now() - session.seen.at < 5000 ? session.seen.phones : undefined
  if (!phones) {
    const out = new Kept()
    out.uncounted = true
    if ((await command(["devices"], out).catch(() => 1)) !== 0 || out.error !== undefined) return undefined
    const devices = out.data as DeviceList | undefined
    if (announce && devices?.defaultPhone) return announcePhone(devices, announce)
    const list = devices?.devices
    if (!Array.isArray(list)) return undefined
    phones = list.filter((d) => d.platform !== "android" || d.state === "device")
    if (phones.length < 2) session.seen = { at: Date.now(), phones }
  }
  if (phones.length < 2) return undefined
  const listed = phones.map((d) => ({ phone: phoneOf(d), platform: d.platform, ...(d.name ? { name: d.name } : {}) }))
  const text = [
    `several_phones: ${phones.length} phones are connected and this call names none. Call it again with phone, one of:`,
    ...listed.map((p) => `${p.phone}  ${p.platform}${p.name ? `  ${p.name}` : ""}`),
    "Calls without phone then go to the phone named last.",
  ].join("\n")
  return { content: [{ type: "text", text }], isError: true, structuredContent: { code: "several_phones", phones: listed } }
}

/** A phone a call named and that worked is the session's, for the calls after it (iphone:any is not one phone). */
function remember(given: Input, session: Session): void {
  if (typeof given.phone === "string" && !/^iphone:(any|all)$/i.test(given.phone)) session.phone = given.phone
}

/**
 * find_tap: each line of what found by the model and tapped, in order (a number on a keypad, a few rows), each
 * looked for further down the page with scroll. It stops at the first one not tapped: the rest is not tapped.
 */
async function findTaps(given: Input, command: Command): Promise<{ code: number; out: Kept }> {
  const targets = get(given, "what", "string", true)!.split("\n").map((line) => line.trim()).filter(Boolean)
  const said: string[] = []
  let out = new Kept()
  let code = 0
  for (const [i, what] of targets.entries()) {
    const argv = ["find", "--tap", ...phone(given), "--", what]
    const output = () => {
      const kept = new Kept()
      kept.waitAfterTap = i === targets.length - 1
      kept.askEdge = !keypadKey(what)
      return kept
    }
    out = output()
    code = await command(argv, out)
    let scrolled = 0
    // With scroll: what is not on the screen is looked for further down, by the model again.
    for (; given.scroll === true && code === 0 && (out.data as { on_screen?: boolean })?.on_screen === false && scrolled < SCROLLS; scrolled++) {
      const before = (await readText(given, command))?.join("\n")
      await command(["swipe", "up", ...phone(given)], quiet())
      if ((await readText(given, command))?.join("\n") === before) {
        out.text += " · the page did not move: the end of it"
        break
      }
      out = output()
      code = await command(argv, out)
    }
    // Tapped at the bottom edge and nothing changed: the thing is under a bar that floats over the page (on our test
    // phone, General in iOS Settings under its Search bar). The page is scrolled up once and the model finds it again.
    // Not for a key of a keypad (=, 7): a calculator does not scroll.
    // The screen is read only then, for its size.
    const still = !scrolled && code === 0 && out.error === undefined && (out.data as { still?: boolean } | undefined)?.still
    const size = still ? await readSeen(given, command) : undefined
    if (size) {
      // A quarter of the screen: a whole swipe takes it up under the title bar, where the model finds it less well.
      const [x, from, to] = [String(Math.round(size.width / 2)), String(Math.round(size.height * 0.6)), String(Math.round(size.height * 0.35))]
      await command(["drag", x, from, x, to, ...phone(given)], quiet())
      await Bun.sleep(2000) // the page glides on after the drag: found while it moves, the place is not where it stops
      out = output()
      code = await command(argv, out)
      out.text += " · the tap at the bottom edge changed nothing: scrolled up a little and tapped it again"
    }
    if (scrolled) out.text += ` · scrolled down ${scrolled} time${scrolled > 1 ? "s" : ""}`
    if (scrolled === SCROLLS && (out.data as { on_screen?: boolean })?.on_screen === false) out.text += ` (it stops after ${SCROLLS}; call it again to go on)`
    said.push(targets.length > 1 ? `${what}: ${out.error ?? out.text}` : out.text)
    const tapped = code === 0 && out.error === undefined && (out.data as { on_screen?: boolean })?.on_screen !== false
    if (!tapped) {
      if (i < targets.length - 1) said.push(`stopped there: ${targets.slice(i + 1).join(", ")} not tapped`)
      break
    }
  }
  if (targets.length > 1) out.text = said.join("\n")
  if (targets.length > 1 && out.error !== undefined) out.error = said.join("\n")
  return { code, out }
}

/** How many times find_tap with scroll swipes down before it stops: far past a long settings page. */
const SCROLLS = 10

/** A Kept for the server's own reads and moves: left out of the usage stats. */
function quiet(): Kept {
  const out = new Kept()
  out.uncounted = true
  return out
}

/** The pieces of text on the screen now, top to bottom; undefined when it cannot be read. */
async function readText(given: Input, command: Command): Promise<string[] | undefined> {
  return (await readSeen(given, command))?.text
}

/** The text on the screen now and the screen's size in pixels; undefined when it cannot be read. */
async function readSeen(given: Input, command: Command, keep = false): Promise<{ text: string[]; width: number; height: number; image?: Content } | undefined> {
  const file = join(tmpdir(), `manina-mcp-${process.pid}-${++shots}.jpg`)
  const out = quiet()
  try {
    const code = await command(["screen", file, "--text", ...phone(given)], out)
    const screen = out.data as Seen | undefined
    if (code !== 0 || !screen) return undefined
    return { text: (screen.text ?? []).map((piece) => piece.text), width: screen.width, height: screen.height, ...(keep ? { image: picture(file) } : {}) }
  } catch {
    return undefined
  } finally {
    rmSync(file, { force: true })
  }
}

/**
 * The text a run's screens show while it goes, read about every 1.5 s, each piece once in the order first seen:
 * a list the run scrolled through comes back whole. stop() gives it as a paragraph, empty when nothing was read.
 * Reading starts once the run has said its first line, so it already holds the phone: a read before that would
 * take the phone itself for a moment, and the run would be refused as busy.
 */
function watch(given: Input, command: Command, started: () => boolean): { stop: () => Promise<string> } {
  const pieces = new Set<string>()
  let going = true
  const loop = (async () => {
    while (going && !started()) await Bun.sleep(300)
    while (going) {
      for (const piece of (await readText(given, command)) ?? []) pieces.add(piece)
      if (going) await Bun.sleep(1500)
    }
  })()
  return {
    stop: async () => {
      going = false
      await loop
      return pieces.size ? `\n\nText seen during the run, in the order first seen: ${[...pieces].join(" · ")}` : ""
    },
  }
}

/**
 * The text on the screen now, as a paragraph to add to an answer (nothing when it cannot be read); with `keep`, its
 * picture too, for a run that ended short: the agent judges that screen, and would ask screen for it otherwise.
 */
async function screenText(given: Input, command: Command, keep = false): Promise<{ text: string; image?: Content }> {
  if (given.text !== undefined && get(given, "what", "string") === undefined) await Bun.sleep(500) // typed text to show
  const seen = await readSeen(given, command, keep)
  const text = seen?.text.length ? `\n\nThe screen now (read just now: no screen call is needed${seen.image ? "; its picture follows" : ""}), top to bottom: ${seen.text.join(" · ")}` : ""
  return { text, image: seen?.image }
}

/** A picture file as an MCP image. */
function picture(file: string): Content {
  const bytes = readFileSync(file)
  return { type: "image", data: bytes.toString("base64"), mimeType: bytes[0] === 0x89 ? "image/png" : "image/jpeg" }
}

type Seen = { width: number; height: number; phone: string; name?: string; text?: { text: string; x: number; y: number }[] }

/**
 * What screen answers: the text on the screen, which is enough to know where the phone is and to describe a target
 * to find_tap; the picture only when asked for, or when no text could be read (the agent is not left blind).
 */
function seen(given: Input, screen: Seen, file: string): ToolResult {
  const pieces = screen.text ?? []
  const shown = given.picture === true || !pieces.length
  const places = shown || given.text === true
  const lines = [`${screen.width} x ${screen.height}  ${screen.phone}${screen.name ? ` · ${screen.name}` : ""}`]
  if (places) for (const piece of pieces) lines.push(`${String(piece.x).padStart(5)} ${String(piece.y).padStart(5)}  ${piece.text}`)
  else if (pieces.length) lines.push(`Text on the screen, top to bottom: ${pieces.map((piece) => piece.text).join(" · ")}`)
  lines.push(pieces.length ? "Next: find_tap \"what to tap, in words\" for one tap, run for a task of several steps." : "No text could be read: the picture follows.")
  const content: Content[] = [{ type: "text", text: lines.join("\n") }]
  if (shown) content.push(picture(file))
  return { content }
}

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

/**
 * Serve MCP: one JSON-RPC message a line from `lines`, each answer to `send`. Calls run side by side, as two
 * commands in two terminals would; it ends with its input.
 */
export async function serveMcp(lines: AsyncIterable<string>, send: (message: object) => void, command: Command, hint?: () => string | undefined, pinned?: string): Promise<void> {
  const going = new Set<Promise<void>>()
  const session: Session = { pinned }
  const answer = (id: Message["id"], result: object) => send({ jsonrpc: "2.0", id, result })
  const refuse = (id: Message["id"], code: number, message: string) => send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })
  const handle = async (message: Message) => {
    const { id, method, params = {} } = message
    if (id === undefined) return // a notification: initialized, cancelled... nothing to answer
    try {
      if (method === "initialize") {
        const asked = String(params.protocolVersion ?? "")
        answer(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "manina", title: "Manina", version: VERSION },
          instructions: pinned ? `${INSTRUCTIONS}\nThis session drives only the phone ${pinned}: leave phone out of calls.` : INSTRUCTIONS,
        })
      } else if (method === "ping") answer(id, {})
      else if (method === "tools/list") answer(id, { tools: TOOLS.map(({ argv, ...tool }) => tool) })
      else if (method === "tools/call") {
        const token = (params._meta as { progressToken?: unknown } | undefined)?.progressToken
        let progress = 0
        const onLine = token === undefined ? undefined : (text: string) => send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++progress, message: text } })
        answer(id, await callTool(params.name, params.arguments, command, onLine, hint, session))
      } else refuse(id, -32601, `no method ${JSON.stringify(method)}`)
    } catch (error) {
      const rpc = (error as { rpc?: number }).rpc
      refuse(id, rpc ?? -32603, (error as Error).message)
    }
  }
  for await (const line of lines) {
    if (!line.trim()) continue
    let message: Message
    try {
      message = JSON.parse(line)
    } catch {
      refuse(null, -32700, "not JSON")
      continue
    }
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      refuse(null, -32600, "not a JSON-RPC request")
      continue
    }
    const done: Promise<void> = handle(message).finally(() => going.delete(done))
    going.add(done)
  }
  await Promise.allSettled([...going])
}

/** The line a tool result ends with, once a day, while a newer release is out (the agent can tell the person). */
export function mcpHint(o?: Parameters<typeof updateHint>[2]): string | undefined {
  const hint = updateHint("mcp", [], o)
  return hint && `${hint.message}. Nothing has to wait for it: tell the person when it suits.`
}

/** `manina mcp [--phone P]`: serve on stdin and stdout until stdin ends; with a phone, every call goes to it. */
export async function mcp(command: Command, pinned?: string): Promise<void> {
  // Whatever else would print to stdout (a command's own console.log) goes to stderr: stdout is the protocol's.
  console.log = console.error
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  await serveMcp(lines, (message) => void process.stdout.write(JSON.stringify(message) + "\n"), command, mcpHint, pinned)
}

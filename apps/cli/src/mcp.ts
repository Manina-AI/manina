import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { MODES } from "@manina/contracts"
import { stat, VERSION, writePrivate } from "@manina/core"
import { commandStat } from "./command-stats.ts"
import { Output } from "./output.ts"
import { ran } from "./ran.ts"
import { runFailure } from "./tasks.ts"
import { updateHint } from "./update.ts"

// `manina mcp`: the commands a coding agent runs from the skill, as the tools of an MCP server over stdio. Each tool
// call is the same command line `main` runs (the same phone chosen, the same checks and the same errors), with its
// answer kept instead of printed: stdout is the protocol's, and nothing else may be written there.

/** The protocol versions this server speaks, newest first: a client's own is answered with itself. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

/** What the agent is told once, at the start: the skill's rules in short. */
export const INSTRUCTIONS = `Manina drives a real iPhone or Android phone connected to this computer.
Plan one action per line from the current screen. Use just the app name in an opening step (Open Settings). Focus a field before a separate type "TEXT" line. Call run with your steps and the goal including the end state. Manina's model decides and does each step. Check with screen, then adjust from there if needed. Apps can resume on a subpage. Check for partial input before retrying.
If run or find reports a signed-out account, stop and ask the person to run \`manina login\` (new accounts get free credits). Wait for sign-in or an explicit choice to proceed without the account.
Step by step, where you must read the screen and judge, or be careful: call screen, do one thing (tap, type, swipe, back, home...), then call screen again or wait for what should appear: never assume it worked. To tap, call find with tap: true and a description ("the search field at the top", "the blue Continue button"); only when find cannot be used (no account), tap x, y: places are pixels of the last picture screen returned, from its top left (its size is in its text); scale back if you see it smaller.
To open an app on iPhone: home, look, then tap the icon just above its label as the phone writes it; not on this page: swipe left and look again.
run without steps lets Manina plan too, for a route you cannot know (billed per step); stop ends it.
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

const PHONE = { type: "string", description: "Which phone to use, as devices lists it: iphone, iphone:NAME, android, android:SERIAL or simulator:UDID. Omit when one phone is connected; with several, the call fails until you name one." }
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
const RECT = "x, y are pixels of the last picture screen returned, from its top left; it fails, doing nothing, if the screen's size changed since (call screen again)."

export const TOOLS: Tool[] = [
  {
    name: "devices",
    title: "List connected phones",
    description: "List the phones this computer can drive now: Android phones and emulators over adb, paired iPhones, booted iOS Simulators. Returns one line per phone (platform, id, state, name), then any problem found (adb missing, an iPhone not reachable), or how to connect one when there is none. Call it first, or when another tool says no phone is available or several are connected; pass an id from it as phone to the other tools. Touches no phone.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: reading,
    argv: () => ["devices"],
  },
  {
    name: "screen",
    title: "Look at the phone's screen",
    description: "Take a picture of the phone's screen as it is now. Returns the image and a line `WIDTH x HEIGHT PHONE`: the x, y that tap, press and drag take are pixels of this picture from its top left (scale back if you see it smaller). With text: true it also lists each piece of text read off the screen as `x y text` lines. Call it before acting and after each action to check what happened; to wait for text to appear use wait, to locate a thing described in words use find. Nothing is touched and no model sees the picture. Fails when no phone is connected (see devices).",
    inputSchema: schema({ text: { type: "boolean", description: "true: also list the text on the screen with the x y of each piece (default false)." } }),
    annotations: reading,
    argv: (input) => ["screen", ...flag(input, "text"), ...phone(input)],
  },
  {
    name: "tap",
    title: "Tap a point or a label",
    description: `Tap once on the phone, either at x, y or, with text, on the one piece of text on the screen now that reads it. ${RECT} The text form matches ignoring case and spaces (whole text first, else text containing it), waits for the label to stand still and taps its middle; when the text is not there, is there several times or keeps moving, it taps nothing and says why. Use it for a point you read off the screen or a visible label; for a thing described in words (an icon, "the blue Continue button") find with tap: true aims more exactly; to hold use press. Returns \`ok PHONE\` (with the text it tapped and where). The tap does whatever that control does in the app: check with screen.`,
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
    description: `iPhone only (on Android it fails and does nothing): press at x, y, hold, move to to_x, to_y and let go. ${RECT} Use it to move one thing (a slider, a list row, an app icon, a floating button); to scroll the content use swipe. Returns \`ok PHONE\`.`,
    inputSchema: schema({
      ...XY,
      to_x: { type: "integer", minimum: 0, description: "Where to let go: pixels from the left edge of the last screen picture." },
      to_y: { type: "integer", minimum: 0, description: "Where to let go: pixels from the top edge of the last screen picture." },
      hold: { type: "integer", minimum: 0, description: "How long to hold before moving, in milliseconds (default 300; 800 picks up an app icon or a list row)." },
    }, ["x", "y", "to_x", "to_y"]),
    annotations: acting,
    argv: (input) => ["drag", ...["x", "y", "to_x", "to_y"].map((name) => get(input, name, "integer", true)!), ...option(input, "hold", "hold", "integer"), ...phone(input)],
  },
  {
    name: "swipe",
    title: "Swipe to scroll",
    description: "Scroll the content on the screen one way: up shows what is below, down what is above, left the next page (of the Home Screen, a carousel), right the previous one. Use it to bring something off the screen into view, then screen or find to see what came; to move one item use drag, to go back a page use back. Returns `ok PHONE`. It touches no control, but a swipe down at the top of some lists refreshes them.",
    inputSchema: schema({ direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Which way the content moves: up (see below), down (see above), left (next page), right (previous page)." } }, ["direction"]),
    annotations: moving,
    argv: (input) => ["swipe", get(input, "direction", "string", true)!, ...phone(input)],
  },
  {
    name: "type",
    title: "Type text into the focused field",
    description: "Type text into the field that has the keyboard. Tap the field first and see the keyboard with screen: with no field focused the text goes nowhere. On iPhone each newline presses Return, which can submit a form or send a message. Returns `ok PHONE`, or `not confirmed PHONE` with what the field reads when the text was typed but not read back in it; then look with screen and correct only what is missing or wrong, as some of it is already in the field.",
    inputSchema: schema({ text: { type: "string", description: "The text to type, as is. Each newline presses Return." } }, ["text"]),
    annotations: acting,
    argv: (input) => ["type", ...phone(input), "--", get(input, "text", "string", true)!],
  },
  {
    name: "back",
    title: "Go back one screen",
    description: "Go back one screen in the app: the Back button on Android, the back action on iPhone. Use it to leave a page, close a sheet; to leave the app use home. Returns `ok PHONE`. Some apps ask before dropping an unsent draft: check with screen.",
    inputSchema: schema({}),
    annotations: moving,
    argv: (input) => ["back", ...phone(input)],
  },
  {
    name: "home",
    title: "Go to the Home Screen",
    description: "Go to the phone's Home Screen. The app on the screen stays open in the background; nothing is closed or lost. Use it before opening another app (then tap its icon, or find it); to go back one page inside an app use back. Returns `ok PHONE`.",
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
    title: "Find a described thing on screen (and tap it)",
    description: "Locate one thing described in words on the phone's screen as it is now, found by Manina-4B-Lite; with tap: true it also taps it, only when it is on the screen. Use it to tap anything you can describe, icons without a label included: it aims more exactly than x, y read off a scaled picture, and no picture enters your context. Use tap instead for a plain visible label, or when find is not available (no signed-in account). Returns `(x, y) on screen true|false, present P` (P: 0-1, how sure it is the thing is there) and `tapped` when it tapped; on screen false: swipe or go back, then try again. Needs a signed-in Manina account and uses its credit; signed out or out of credit, it fails and says so (the person runs `manina login`).",
    inputSchema: schema({
      what: { type: "string", description: "The one thing, in words that pick it out: label, kind, colour or place, e.g. \"the search field at the top\", \"Send next to the message box\"." },
      tap: { type: "boolean", description: "true: tap it when it is found on the screen (default false: only say where it is)." },
    }, ["what"]),
    annotations: acting,
    argv: (input) => ["find", ...flag(input, "tap"), ...phone(input), "--", get(input, "what", "string", true)!],
  },
  {
    name: "push",
    title: "Put a file on the phone",
    description: "Copy a file from this computer onto the phone, for an app there to open (a photo, a document). Android: saved into Download. iPhone: served once on the local Wi-Fi and saved by its default browser in Files (Safari: Downloads; Chrome: On My iPhone → Chrome); the phone and the computer must be on the same Wi-Fi. Not on an iOS Simulator. Returns `ok PHONE NAME is in ...` with where it went. Fails, copying nothing, when there is no file at path.",
    inputSchema: schema({ path: { type: "string", description: "The file on this computer: an absolute path." } }, ["path"]),
    annotations: { ...moving, openWorldHint: true },
    argv: (input) => ["push", ...phone(input), "--", get(input, "path", "string", true)!],
  },
  {
    name: "run",
    title: "Run a whole task on the phone",
    description: "Hand a task to Manina's own phone model, which reads the screen, decides and does each step, and wait for it to end (often minutes; its progress lines come as progress notifications when the client asks for them). Give steps, one action per line, when you know the route; give only the goal for a route you cannot know, and Manina plans it. Use it for a task of several steps; for one action, or where you must judge each screen yourself, use tap, type, swipe and screen. Needs a signed-in Manina account (`manina login`), billed per step. It never answers for the person: a question, or what mode does not allow, ends the run as needs. Returns the steps done and how it ended: done, needs (left to you or the person), error, stopped (by stop) or max_steps. See runs while it goes.",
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
    if (event) stat("cli_command", event)
    return code
  }
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
export type ToolResult = { content: Content[]; isError?: boolean }

let shots = 0

/**
 * One tool call: the tool's command line, run, and what it answered as the tool's result; with `hint`'s line (a
 * newer release, once a day) as a text of its own after the answer, when it has one.
 */
export async function callTool(name: unknown, input: unknown, command: Command, onLine?: (text: string) => void, hint?: () => string | undefined): Promise<ToolResult> {
  const result = await answerTool(name, input, command, onLine)
  let line: string | undefined
  try {
    line = hint?.()
  } catch {}
  if (line) result.content.push({ type: "text", text: line })
  return result
}

async function answerTool(name: unknown, input: unknown, command: Command, onLine?: (text: string) => void): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) throw Object.assign(new Error(`unknown tool ${JSON.stringify(name)}`), { rpc: -32602 })
  const failed = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true })
  const given = (input ?? {}) as Input
  if (typeof given !== "object" || Array.isArray(given)) return failed("the arguments must be an object")
  const unknown = Object.keys(given).filter((key) => !Object.hasOwn(tool.inputSchema.properties, key))
  if (unknown.length) return failed(`${tool.name} does not take ${unknown.join(", ")}`)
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
  const out = new Kept(onLine)
  try {
    const code = await command(argv, out)
    const lines = tool.name === "run" && out.lines.length ? out.lines.join("\n") + "\n\n" : ""
    if (code !== 0 || out.error !== undefined) return failed(lines + (out.error ?? (out.text || "failed")))
    // The picture's file is gone once read: the text keeps its size, phone and text.
    const content: Content[] = [{ type: "text", text: lines + (file ? out.text.replace(`${file}  `, "") : out.text) }]
    if (file) {
      const picture = readFileSync(file)
      content.push({ type: "image", data: picture.toString("base64"), mimeType: picture[0] === 0x89 ? "image/png" : "image/jpeg" })
    }
    return { content }
  } finally {
    for (const made of [file, stepsFile]) if (made) rmSync(made, { force: true })
  }
}

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

/**
 * Serve MCP: one JSON-RPC message a line from `lines`, each answer to `send`. Calls run side by side, as two
 * commands in two terminals would; it ends with its input.
 */
export async function serveMcp(lines: AsyncIterable<string>, send: (message: object) => void, command: Command, hint?: () => string | undefined): Promise<void> {
  const going = new Set<Promise<void>>()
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
          instructions: INSTRUCTIONS,
        })
      } else if (method === "ping") answer(id, {})
      else if (method === "tools/list") answer(id, { tools: TOOLS.map(({ argv, ...tool }) => tool) })
      else if (method === "tools/call") {
        const token = (params._meta as { progressToken?: unknown } | undefined)?.progressToken
        let progress = 0
        const onLine = token === undefined ? undefined : (text: string) => send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++progress, message: text } })
        answer(id, await callTool(params.name, params.arguments, command, onLine, hint))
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

/** `manina mcp`: serve on stdin and stdout until stdin ends. */
export async function mcp(command: Command): Promise<void> {
  // Whatever else would print to stdout (a command's own console.log) goes to stderr: stdout is the protocol's.
  console.log = console.error
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  await serveMcp(lines, (message) => void process.stdout.write(JSON.stringify(message) + "\n"), command, mcpHint)
}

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

export interface Tool {
  name: string
  title: string
  description: string
  inputSchema: Schema
  annotations: { readOnlyHint: boolean; openWorldHint?: boolean }
  /** The command line this call is, after `manina`; throws when the arguments are not what the tool takes. */
  argv: (input: Input) => string[]
}

const PHONE = { type: "string", description: "Which phone: iphone, iphone:NAME, android, android:SERIAL, simulator:UDID (see devices). Needed only with several." }
const XY = { x: { type: "integer", minimum: 0 }, y: { type: "integer", minimum: 0 } }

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
const reading = { readOnlyHint: true }
const acting = { readOnlyHint: false }

export const TOOLS: Tool[] = [
  {
    name: "devices",
    title: "List phones",
    description: "The phones this computer reaches: Android phones and emulators over adb, paired iPhones, booted iOS Simulators.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: reading,
    argv: () => ["devices"],
  },
  {
    name: "screen",
    title: "Look at the screen",
    description: "A picture of the phone's screen now, with its size. text: true also lists each piece of text on it with where it is (x y text). No model sees it.",
    inputSchema: schema({ text: { type: "boolean", description: "Also list the text on the screen with its places." } }),
    annotations: reading,
    argv: (input) => ["screen", ...flag(input, "text"), ...phone(input)],
  },
  {
    name: "tap",
    title: "Tap",
    description: "A tap at x, y on the last screen picture, or, with text, on the one piece of text on the screen now that reads it (refused, tapping nothing, when there are none or several). To tap something, use find with tap: true first; this is for when find cannot be used.",
    inputSchema: schema({ ...XY, text: { type: "string", description: "Tap the text that reads this instead of x, y." } }),
    annotations: acting,
    argv: (input) => {
      const text = get(input, "text", "string")
      if (text !== undefined) return ["tap", `--text=${text}`, ...phone(input)]
      return ["tap", get(input, "x", "integer", true)!, get(input, "y", "integer", true)!, ...phone(input)]
    },
  },
  {
    name: "press",
    title: "Long press",
    description: "A long press at x, y on the last screen picture.",
    inputSchema: schema({ ...XY, ms: { type: "integer", minimum: 0, description: "How long, in milliseconds." } }, ["x", "y"]),
    annotations: acting,
    argv: (input) => ["press", get(input, "x", "integer", true)!, get(input, "y", "integer", true)!, ...option(input, "ms", "for", "integer"), ...phone(input)],
  },
  {
    name: "drag",
    title: "Drag",
    description: "iPhone only: press at x, y, hold, move to to_x, to_y and let go. Moves a slider or a floating button, where swipe moves the content.",
    inputSchema: schema({ ...XY, to_x: { type: "integer", minimum: 0 }, to_y: { type: "integer", minimum: 0 }, hold: { type: "integer", minimum: 0, description: "Hold first, in milliseconds (default 300; 800 for icons and rows)." } }, ["x", "y", "to_x", "to_y"]),
    annotations: acting,
    argv: (input) => ["drag", ...["x", "y", "to_x", "to_y"].map((name) => get(input, name, "integer", true)!), ...option(input, "hold", "hold", "integer"), ...phone(input)],
  },
  {
    name: "swipe",
    title: "Swipe",
    description: "Move the content that way: up shows what is below.",
    inputSchema: schema({ direction: { type: "string", enum: ["up", "down", "left", "right"] } }, ["direction"]),
    annotations: acting,
    argv: (input) => ["swipe", get(input, "direction", "string", true)!, ...phone(input)],
  },
  {
    name: "type",
    title: "Type text",
    description: "Type into the field that has the keyboard (tap the field and see the keyboard first). On iPhone every newline presses Return and can send a message.",
    inputSchema: schema({ text: { type: "string" } }, ["text"]),
    annotations: acting,
    argv: (input) => ["type", ...phone(input), "--", get(input, "text", "string", true)!],
  },
  {
    name: "back",
    title: "Back",
    description: "Go back.",
    inputSchema: schema({}),
    annotations: acting,
    argv: (input) => ["back", ...phone(input)],
  },
  {
    name: "home",
    title: "Home",
    description: "Go to the Home Screen.",
    inputSchema: schema({}),
    annotations: acting,
    argv: (input) => ["home", ...phone(input)],
  },
  {
    name: "wait",
    title: "Wait for text",
    description: "Wait until text is on the screen (gone: until it is not), 10 s unless timeout says more (at most 120).",
    inputSchema: schema({ text: { type: "string" }, gone: { type: "boolean" }, timeout: { type: "integer", minimum: 1, maximum: 120, description: "Seconds." } }, ["text"]),
    annotations: reading,
    argv: (input) => ["wait", ...flag(input, "gone"), ...option(input, "timeout", "timeout", "integer"), ...phone(input), "--", get(input, "text", "string", true)!],
  },
  {
    name: "find",
    title: "Find on screen",
    description: "Where one thing (described in words) is on the screen now, found by Manina-4B-Lite; tap: true also taps it. The first way to tap something: more exact than x, y read off a picture. Needs a signed-in Manina account.",
    inputSchema: schema({ what: { type: "string" }, tap: { type: "boolean" } }, ["what"]),
    annotations: acting,
    argv: (input) => ["find", ...flag(input, "tap"), ...phone(input), "--", get(input, "what", "string", true)!],
  },
  {
    name: "push",
    title: "Put a file on the phone",
    description: "Copy a file from this computer onto the phone. Android: into Download. iPhone: served once on the local Wi-Fi and saved by its default browser in Files (Safari: Downloads; Chrome: On My iPhone → Chrome) (phone and computer on the same Wi-Fi). Not on a Simulator.",
    inputSchema: schema({ path: { type: "string", description: "The file on this computer; an absolute path." } }, ["path"]),
    annotations: acting,
    argv: (input) => ["push", ...phone(input), "--", get(input, "path", "string", true)!],
  },
  {
    name: "run",
    title: "Run a task",
    description: "Hand your steps (or only a goal) to Manina's own phone model, which decides and does each step, and wait for its end. Needs `manina login` (billed per step). Questions it would ask are answered no: mode says how much it does without asking.",
    inputSchema: schema({
      goal: { type: "string" },
      steps: { type: "string", description: "Your own steps, one per line, instead of the planner's." },
      mode: { type: "string", enum: [...MODES], description: "ask (default): nothing unsure, nothing that publishes, sends, pays or deletes; auto: sends, posts and deletes the goal names; always: all." },
      max_steps: { type: "integer", minimum: 0, description: "Stop a run that goes nowhere (default 100; 0: no limit)." },
    }, ["goal"]),
    annotations: { readOnlyHint: false, openWorldHint: true },
    argv: (input) => ["run", ...option(input, "mode"), ...option(input, "max_steps", "max-steps", "integer"), ...phone(input), "--", get(input, "goal", "string", true)!],
  },
  {
    name: "runs",
    title: "Runs going on",
    description: "The runs going on now, with their ids.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: reading,
    argv: () => ["runs"],
  },
  {
    name: "stop",
    title: "Stop a run",
    description: "Stop a running task: the only one, or the one whose id starts with run.",
    inputSchema: { type: "object", properties: { run: { type: "string" } }, additionalProperties: false },
    annotations: acting,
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

/** One tool call: the tool's command line, run, and what it answered as the tool's result. */
export async function callTool(name: unknown, input: unknown, command: Command, onLine?: (text: string) => void): Promise<ToolResult> {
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
export async function serveMcp(lines: AsyncIterable<string>, send: (message: object) => void, command: Command): Promise<void> {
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
        answer(id, await callTool(params.name, params.arguments, command, onLine))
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

/** `manina mcp`: serve on stdin and stdout until stdin ends. */
export async function mcp(command: Command): Promise<void> {
  // Whatever else would print to stdout (a command's own console.log) goes to stderr: stdout is the protocol's.
  console.log = console.error
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  await serveMcp(lines, (message) => void process.stdout.write(JSON.stringify(message) + "\n"), command)
}

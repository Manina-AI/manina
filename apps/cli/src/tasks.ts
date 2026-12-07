import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { codingAgent, configDir, describeSchedule, findIntent, MODES, parseSchedule, stat, type Intent, type Mode, type RunResult } from "@manina/core"
import { installService, phoneFor, running, serve, serveCommand, stopServer, uninstallService } from "@manina/server"
import { confirmCode, describeProgress, indent, printable, readAnswer, readFinal, ServerError, TYPED_BEFORE_MS, whenNext, Connection } from "@manina/client"
import { goalTooLong, type DeviceList, type Found, type History, type IntentList, type IntentSaved, type LiveRun, type LiveRuns, type MessageQueued, type Progress, type QuestionAnswered, type RunStarted, type RunStopped, type ScheduleState, type ServerEvent } from "@manina/contracts"
import { parse, UsageError } from "./args.ts"
import { readLine, type Output } from "./output.ts"

export function readSteps(spec?: string): string {
  if (!spec) return ""
  return readFileSync(spec === "-" ? 0 : spec, "utf8")
}

export interface Task {
  goal: string
  steps?: string
  phone?: string
  maxSteps?: number
  intentId?: string
  /** How much the run does without asking. Default: manina.json's, else "ask". */
  mode?: Mode
}

/** --mode's value, checked; --yes is "always". */
function modeFlag(a: { value(name: string): string | undefined; flag(name: string): boolean }, usage: string): Mode | undefined {
  const value = a.value("mode") ?? (a.flag("yes") ? "always" : undefined)
  if (value !== undefined && !MODES.includes(value as Mode)) throw new UsageError(usage)
  return value as Mode | undefined
}

type Ask = ServerEvent & { type: "ask" }

/** Where a followed run's questions are answered from; the terminal, unless a test says otherwise. */
export interface Typing {
  /** Somebody is there to type. */
  attended: boolean
  readLine: () => Promise<string | undefined>
  /** Shown without a line end, the way a question waits for its answer. */
  prompt: (text: string) => void
  /** The code to type for a final step. */
  code: () => string
  /** The clock a line is judged on, typed before its question or after it. */
  now: () => number
  /** How long an answer that did not arrive waits before it is sent again. */
  retryMs: number
}

/** What ended the last run this command followed when it was not done, as the server counted it for its stats. */
let ended: Extract<ServerEvent, { type: "end" }>["failure"]
export const runFailure = () => ended

/**
 * Start one task on the server and follow it to its end. What the person types while it runs is an answer when
 * the run is asking, and else a message that changes the task from its next step on. The rules for answers are
 * the client package's: the interface and the page in a browser go by the same ones.
 */
export async function follow(api: Connection, out: Output, task: Task, typing?: Partial<Typing>): Promise<RunResult> {
  const io: Typing = { attended: !out.json && Boolean(process.stdin.isTTY), readLine, prompt: (text) => void process.stderr.write(printable(text)), code: confirmCode, now: () => performance.now(), retryMs: 500, ...typing }
  const { id, phone } = await api.post<RunStarted>("/runs", { ...task, attended: io.attended })
  out.say(`${phone} · ${task.goal}`)
  if (io.attended) out.say("  (while it runs: type a message to change the task, or ? and a question to ask about it)")
  // Ctrl-C stops the run on the server; its end still comes through.
  const stop = () => void api.post(`/runs/${id}/stop`).catch(() => {})
  process.once("SIGINT", stop)
  /** The question that waits: when it was shown, the code a final step takes, and whether an answer is on its way. */
  let asking: { ask: Ask; shown: number; code?: string; sent?: boolean } | undefined
  let over = false
  /** The end of input: a no to the question that waits, and to every later one. */
  let silent = !io.attended
  const hint = (q: { ask: Ask; code?: string }) => (q.code ? ` Type ${q.code} to do it, or n: ` : " [Y/n] ")
  /**
   * What goes to the server, one after another in the order it was typed: a later message overrides an earlier
   * one, so they must not overtake each other. The terminal is read meanwhile: a line is judged when it is read.
   */
  let sending: Promise<void> = Promise.resolve()
  const send = (work: () => Promise<void>) => void (sending = sending.then(work, work))
  /** Every code shown in this run: one typed after its question closed is not a message to the task. */
  const codes = new Set<string>()
  const answer = (q: NonNullable<typeof asking>, yes: boolean, tries = 1) => {
    q.sent = true
    send(async () => {
      for (let n = 1; ; n++) {
        try {
          await api.post(`/runs/${id}/answer`, { id: q.ask.id, yes })
          return
        } catch (error) {
          // Somebody else answered it, or the run moved on: nothing waits.
          if (error instanceof ServerError && error.status === 409) return
          // Nobody is there to be asked again (the input ended): what they answered is tried a few times.
          if (n < (silent ? Math.max(tries, 3) : tries)) {
            await Bun.sleep(io.retryMs)
            continue
          }
          // It still waits: asked again, when it is still the one on the screen and somebody can answer.
          q.sent = false
          if (asking === q && !over && !silent) io.prompt(`not answered (${(error as Error).message}).${hint(q)}`)
          return
        }
      }
    })
  }
  /** Questions about the run that are being answered beside it. */
  const told = new Set<Promise<void>>()
  const typed = async () => {
    while (!over) {
      const line = await io.readLine()
      if (over) return
      if (line === undefined) {
        silent = true
        // Nobody is there to ask again: tried a few times.
        if (asking && !asking.sent) answer(asking, false, 3)
        return
      }
      if (/^\s*[?？]/.test(line)) {
        // By the way: a question about the run, at any time, also before answering one of its own. It is answered
        // beside the run, which goes on meanwhile.
        const question = line.trim().slice(1).trim()
        const text = question ? api.post<QuestionAnswered>(`/runs/${id}/ask`, { question }).then((a) => a.answer) : api.get<Progress>(`/runs/${id}`).then(describeProgress)
        const shown: Promise<void> = text
          .then((text) => out.say(indent(text)), (error) => out.say(indent("no answer: " + (error as Error).message)))
          .then(() => {
            told.delete(shown)
            if (asking && !asking.sent && !over) io.prompt(asking.ask.question + hint(asking))
          })
        told.add(shown)
      } else if (asking && !asking.sent) {
        const q = asking
        const yes = q.code ? readFinal(line, q.code) : readAnswer(line)
        if (io.now() - q.shown < TYPED_BEFORE_MS) io.prompt(`That was typed before the question: answer it now.${hint(q)}`)
        else if (yes === undefined) io.prompt(`Answer the question first.${hint(q)}`)
        else answer(q, yes)
      } else if (line.trim() && (readAnswer(line) !== undefined || codes.has(line.trim()))) {
        // An answer with no question open (it was typed ahead, or the question is answered, perhaps by another
        // client while the code was being typed): not a message either.
        out.say(indent(`no question is waiting: "${line.trim()}" was not sent`))
      } else if (line.trim()) {
        const text = line.trim()
        send(() => api.post<MessageQueued>(`/runs/${id}/message`, { text }).then(() => {}, (error) => out.say(indent(`not sent (${text}): ${(error as Error).message}`))))
      }
    }
  }
  if (io.attended) void typed()
  try {
    for await (const event of api.events(id)) {
      // Anything the run says after a question means the question is closed, here or by another client.
      if (event.type !== "ask") asking = undefined
      if (event.type === "planning") out.say("  planning…")
      else if (event.type === "plan") out.say(`${event.why ?? "plan"}:\n${indent(event.plan)}`)
      else if (event.type === "note") out.say(indent(event.text))
      else if (event.type === "message") out.say(indent("you: " + event.text))
      else if (event.type === "step") {
        const s = event.step
        out.say(`${String(s.n).padStart(2)} ${s.op.padEnd(11)} ${s.text ?? ""}  (before model ${s.capture_ms} ms, act ${s.act_ms} ms)`)
      } else if (event.type === "ask") {
        asking = { ask: event, shown: io.now(), code: event.final ? io.code() : undefined }
        if (asking.code) codes.add(asking.code)
        io.prompt(event.question + hint(asking))
        if (silent) answer(asking, false, 3)
      } else if (event.type === "end") {
        ended = event.failure
        return event.result
      }
    }
  } finally {
    // Nothing more is taken from the terminal; what was taken is still sent and answered, or said not to be.
    over = true
    process.off("SIGINT", stop)
    await sending
    while (told.size > 0) await Promise.allSettled([...told])
  }
  throw new Error("the server went away before the run ended")
}

/** The runs going on now. */
export async function runs(api: Connection, out: Output): Promise<void> {
  const { runs: going } = await api.get<LiveRuns>("/runs")
  const lines = going.map((r) => `${r.id.slice(0, 8)}  ${r.phone.padEnd(16)} ${String(r.steps).padStart(2)} steps  ${r.goal}${r.asking ? `\n          asking: ${r.asking.question}` : ""}`)
  out.print(going, lines.join("\n") || "No run is going on.")
}

/** The run a command is about: the going run whose id starts with --run's value, else the only one going. */
function pickRun(going: LiveRuns["runs"], named: string | undefined, usage: string): LiveRuns["runs"][number] {
  if (named !== undefined) {
    const hits = going.filter((r) => r.id.startsWith(named))
    if (named.length < 4 || hits.length !== 1) throw new Error(`no one run going on has an id that starts with "${named}" (manina runs)`)
    return hits[0]!
  }
  if (going.length === 0) throw new Error("no run is going on")
  if (going.length > 1) throw new Error("several runs are going on: say which one with --run ID (manina runs)\n" + usage)
  return going[0]!
}

/** Send a message to a running task: the only one, or the one --run names. */
export async function sendCommand(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina send "MESSAGE" [--run ID]   change what a running task is doing (ID: the start of its id, from `manina runs`)'
  const a = parse(args, { run: "value" }, usage)
  const text = a.rest.join(" ").trim()
  if (!text) throw new UsageError(usage)
  const run = pickRun((await api.get<LiveRuns>("/runs")).runs, a.value("run"), usage)
  const { waiting } = await api.post<MessageQueued>(`/runs/${run.id}/message`, { text })
  out.print({ run: run.id, waiting }, `Sent to ${run.id.slice(0, 8)} (${run.goal}): it takes it up before its next step.`)
}

/** Ask a running task how far it is; with a question, a model answers it from what the run did and last saw. */
export async function askCommand(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina ask ["QUESTION"] [--run ID]   how far a running task is, or an answer about it (ID: the start of its id, from `manina runs`)'
  const a = parse(args, { run: "value" }, usage)
  const run = pickRun((await api.get<LiveRuns>("/runs")).runs, a.value("run"), usage)
  const question = a.rest.join(" ").trim()
  if (!question) {
    const progress = await api.get<Progress>(`/runs/${run.id}`)
    return out.print(progress, describeProgress(progress))
  }
  const told = await api.post<QuestionAnswered>(`/runs/${run.id}/ask`, { question })
  out.print({ run: run.id, ...told }, told.answer + (told.sawScreen ? "" : `\n(${told.model} answered from the steps alone: only the model that looks at the screen for this run is shown it)`))
}

/** Stop a running task: the only one, or the one --run names. */
export async function stopCommand(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = "manina stop [--run ID]   stop a running task (ID: the start of its id, from `manina runs`)"
  const a = parse(args, { run: "value" }, usage)
  if (a.rest.length) throw new UsageError(usage)
  const run = pickRun((await api.get<LiveRuns>("/runs")).runs, a.value("run"), usage)
  const short = run.id.slice(0, 8)
  // A server from before this answer says only { ok: true }, and it did stop the run.
  const said = await api.post<Partial<RunStopped>>(`/runs/${run.id}/stop`).catch((error) => {
    // It ended between the list and the stop, and is no longer kept.
    if (error instanceof ServerError && error.status === 404) throw new Error(`${short} is no longer going on (manina runs)`)
    throw error
  })
  if (said.stopped === false && said.status === "stopping") throw new Error(`${short} is already stopping: nothing more to do`)
  // It ended on its own between the list and the stop: nothing was stopped.
  if (said.stopped === false && said.status) throw new Error(`${short} had already ended (${said.status}): nothing was stopped`)
  out.print({ run: run.id, goal: run.goal }, `Stopped ${short} (${run.goal}).`)
}

/** Print how a run ended; the exit code is 0 only for "done". */
export function report(out: Output, result: RunResult): number {
  let text = `${result.status} · ${result.steps.length} steps · ${result.seconds.toFixed(0)}s`
  if (result.text && result.text !== result.status) text += " · " + result.text
  out.print(result, text)
  return result.status === "done" ? 0 : 1
}

/** A goal as typed, refused before it is sent when it is longer than a run takes. */
function goalFrom(words: string[]): string {
  const goal = words.join(" ")
  const long = goalTooLong(goal)
  if (long) throw new UsageError("the goal " + long)
  return goal
}

export async function runCommand(api: Connection, out: Output, args: string[]): Promise<number> {
  const usage = 'manina run "GOAL" [--steps FILE|-] [--phone P] [--mode ask|auto|always] [--max-steps N] [--save NAME]'
  const a = parse(args, { steps: "value", phone: "value", yes: true, mode: "value", "max-steps": "value", save: "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  // Digits only: an empty value is not 0, which would mean no limit; nor is one too long to be a number (Infinity).
  // Checked, as the goal, before anything is saved or sent.
  const given = a.value("max-steps")
  const maxSteps = given === undefined ? undefined : Number(given)
  if (given !== undefined && !(/^\d+$/.test(given) && Number.isSafeInteger(maxSteps))) throw new UsageError(usage)
  const mode = modeFlag(a, usage)
  const goal = goalFrom(a.rest)
  const steps = readSteps(a.value("steps"))
  if (a.value("save")) {
    await api.put("/intents", { title: a.value("save"), goal, steps: steps || null }).catch((error) => {
      throw new Error("saving the intent: " + (error as Error).message)
    })
  }
  const result = await follow(api, out, { goal, steps, phone: a.value("phone"), maxSteps, mode })
  return report(out, result)
}

export async function devices(api: Connection, out: Output): Promise<void> {
  const found = await api.get<DeviceList>("/devices")
  const lines = found.devices.map((d) => `${d.platform.padEnd(8)} ${d.id.padEnd(20)} ${(d.state ?? "").padEnd(14)} ${d.name ?? ""}`)
  lines.push(...found.problems.map((p) => `(${p})`))
  if (lines.length === 0) lines.push("No phones. Plug in an Android phone with USB debugging on; for an iPhone, `manina iphone pair` on a Mac.")
  out.print(found, lines.join("\n"))
}

/** Where one thing is on the phone's screen now; --tap taps it. */
export async function find(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina find "WHAT" [--tap] [--phone P]'
  const a = parse(args, { tap: true, phone: "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  const hit = await api.post<Found>("/find", { what: a.rest.join(" "), tap: a.flag("tap"), phone: a.value("phone") })
  stat("phone_used", { via: "phone", agent: codingAgent(), acted: hit.tapped === true })
  const { tapped, ...data } = hit
  out.print(data, `(${hit.x}, ${hit.y}) on screen ${hit.on_screen}, present ${hit.present_prob.toFixed(2)}${tapped ? " · tapped" : ""}`)
}

export async function history(api: Connection, out: Output, args: string[]): Promise<void> {
  const { runs } = await api.get<History>("/history")
  const [sub = "list", ...rest] = args
  if (sub === "list" || sub === "ls") {
    const lines = runs.slice(0, 30).map((r) => `${r.id.slice(0, 8)}  ${r.at.slice(0, 16)}  ${r.status.padEnd(9)} ${String(r.steps.length).padStart(2)} steps ${r.seconds.toFixed(0).padStart(4)}s  ${r.goal}`)
    out.print(runs, lines.join("\n") || "No runs yet.")
  } else if (sub === "show") {
    if (!rest[0]) throw new UsageError("manina history show ID|latest")
    const named = rest[0]
    const hits = named === "latest" ? runs.slice(0, 1) : runs.filter((r) => r.id.startsWith(named))
    if (hits.length > 1) throw new Error(`several runs have an id that starts with "${named}": give more of it`)
    const found = hits[0]
    if (!found) throw new Error(runs.length ? `no run "${named}"` : "no runs yet")
    out.print(found, JSON.stringify(found, null, 2))
  } else if (sub === "export") {
    const a = parse(rest, { output: "value" }, "manina history export [--output FILE]")
    const file = a.value("output") ?? `manina-runs-${new Date().toLocaleDateString("sv")}.json`
    writeFileSync(file, JSON.stringify({ exported: new Date().toISOString(), runs }, null, 2), { mode: 0o600 })
    out.print({ file, runs: runs.length }, `Wrote ${runs.length} runs to ${file}`)
  } else throw new UsageError("manina history [list] | show ID|latest | export [--output FILE]")
}

const INTENTS_USAGE = `manina intents [list]
manina intents add NAME "GOAL" [--steps FILE] [--every 30m|--daily 08:30|--weekly mon,wed@09:00] [--platform any|android[:SERIAL]|iphone] [--off]
manina intents run NAME|ID [--phone P] [--mode ask|auto|always]
manina intents rm NAME|ID`

export async function intents(api: Connection, out: Output, args: string[]): Promise<number> {
  const [sub = "list", ...rest] = args
  const listed = () => api.get<IntentList>("/intents")
  if (sub === "list" || sub === "ls") {
    const { kind, intents: list } = await listed()
    const lines = list.map((intent) => {
      const when = intent.schedule ? ` · ${describeSchedule(intent.schedule)}${intent.enabled ? "" : " (off)"}` : ""
      return `${intent.title.padEnd(20)} ${intent.id}\n    ${intent.goal}${when}`
    })
    if (lines.length === 0) lines.push('No intents yet: manina intents add NAME "GOAL"')
    else if (kind === "local") lines.push("", "Kept on this computer. Sign in with `manina auth login manina` to share intents with your account.")
    out.print(list, lines.join("\n"))
  } else if (sub === "add" || sub === "save") {
    const a = parse(rest, { steps: "value", every: "value", daily: "value", weekly: "value", platform: "value", off: true }, INTENTS_USAGE)
    if (a.rest.length < 2) throw new UsageError(INTENTS_USAGE)
    const title = a.rest[0]!
    // What is wrong with them is said before the intents are asked for: the server may not be there, and a
    // scheduled intent with a phone that is not one would fail at each of its runs, unseen.
    const goal = goalFrom(a.rest.slice(1))
    const platform = a.value("platform") ?? "any"
    if (!/^(any|iphone|android(:.+)?)$/.test(platform)) throw new UsageError(`--platform takes any, android, android:SERIAL or iphone, not "${platform}"`)
    // One kind of schedule: given several, all but one would be dropped without a word.
    const when = { every: a.value("every"), daily: a.value("daily"), weekly: a.value("weekly") }
    if (Object.values(when).filter(Boolean).length > 1) throw new UsageError("give one schedule: --every, --daily or --weekly")
    // The same name replaces the intent.
    const old = (await listed()).intents.find((intent) => intent.title.toLowerCase() === title.toLowerCase())
    const { intent } = await api.put<IntentSaved>("/intents", {
      id: old?.id,
      title,
      goal,
      steps: readSteps(a.value("steps")) || null,
      platform,
      schedule: parseSchedule(when),
      enabled: !a.flag("off"),
    })
    out.print(intent, `Saved ${intent.title} (${intent.id})`)
  } else if (sub === "rm" || sub === "delete") {
    if (rest.length !== 1) throw new UsageError(INTENTS_USAGE)
    const intent = findIntent((await listed()).intents, rest[0]!)
    await api.delete(`/intents/${encodeURIComponent(intent.id!)}`)
    out.print({ deleted: intent.id }, "Deleted " + intent.title)
  } else if (sub === "run") {
    const a = parse(rest, { phone: "value", yes: true, mode: "value" }, INTENTS_USAGE)
    if (a.rest.length !== 1) throw new UsageError(INTENTS_USAGE)
    const intent = findIntent((await listed()).intents, a.rest[0]!)
    const result = await follow(api, out, { goal: intent.goal, steps: intent.steps ?? "", phone: phoneFor(intent, a.value("phone")), intentId: intent.id, mode: modeFlag(a, INTENTS_USAGE) })
    return report(out, result)
  } else throw new UsageError(INTENTS_USAGE)
  return 0
}

/** How the step before a schedule command stops the server asks it about its tasks (a test shortens both). */
export const asking = { every: 1000, timeout: 1000 }

/**
 * The tasks going on in the server of this config dir, asked once. Undefined when that is no clear answer: no
 * server, one from before `GET /runs` (every released version), a refusal, no answer within a second.
 */
async function tasksGoingOn(): Promise<LiveRun[] | undefined> {
  try {
    const info = JSON.parse(readFileSync(join(configDir(), "server.json"), "utf8"))
    const { runs } = await new Connection({ url: `http://127.0.0.1:${info.port}`, token: info.token }).get<LiveRuns>("/runs", AbortSignal.timeout(asking.timeout))
    return Array.isArray(runs) && runs.every((run) => typeof run?.id === "string" && typeof run.goal === "string") ? runs : undefined
  } catch {
    return undefined
  }
}

const named = (runs: LiveRun[]) =>
  runs.map((run) => `"${run.goal.length > 60 ? run.goal.slice(0, 59) + "…" : run.goal}" (${run.id.slice(0, 8)})${run.asking ? ", which is waiting for an answer" : ""}`).join(", ")

/**
 * Before a schedule command does what it did before (and stops the server of this config dir): the tasks going
 * on in that server. In a terminal it waits until there are none, saying which it waits for; nothing has been
 * changed while it waits, so Ctrl-C leaves all as it was. Anywhere else (a script, --json) it does not wait: it
 * returns them, and the command says it ended them. With no clear answer, the command goes on as before.
 */
async function beforeStop(out: Output, attended: boolean): Promise<LiveRun[]> {
  const told = new Set<string>()
  for (;;) {
    const going = await tasksGoingOn()
    if (going === undefined && told.size && (await running())) {
      await Bun.sleep(asking.every) // no clear answer from a server that is there: ask again
      continue
    }
    if (!going?.length) return []
    if (!attended) return going
    const fresh = going.filter((run) => !told.has(run.id + (run.asking ? "?" : "")))
    if (fresh.length && !told.size) out.say(`Waiting for ${going.length === 1 ? "the task" : "the tasks"} going on in the Manina server to end first: ${named(fresh)}. Ctrl-C cancels this command and leaves everything as it is.`)
    else if (fresh.length) out.say(`Still waiting, for: ${named(fresh)}.`)
    for (const run of going) told.add(run.id + (run.asking ? "?" : ""))
    await Bun.sleep(asking.every)
  }
}

/** The tasks a command that did not wait ended, as words and as an additive field of its JSON. */
const endedLine = (runs: LiveRun[]) => `This command ended ${runs.length === 1 ? "the task" : "the tasks"} going on in the Manina server: ${named(runs)}.`
const endedField = (runs: LiveRun[]) => (runs.length ? { ended: runs.map((run) => ({ id: run.id, goal: run.goal })) } : {})

/** The login service that runs schedules in the background (a test gives its own: nothing is installed). */
export interface Service {
  install(command: string[]): string
  uninstall(): void
}

export async function schedule(out: Output, args: string[], connect: () => Promise<Connection>, service: Service = { install: installService, uninstall: uninstallService }, attended = !out.json && Boolean(process.stdin.isTTY && process.stderr.isTTY)): Promise<void> {
  const sub = args[0] ?? "list"
  if (sub === "install") {
    const ended = await beforeStop(out, attended)
    await (await connect()).get("/intents") // the intents can be read: signed in, or kept here
    await stopServer()
    const where = service.install(serveCommand(true))
    for (let i = 0; i < 100 && !(await running()); i++) await Bun.sleep(100)
    out.print({ service: where, ...endedField(ended) }, `Schedules now run in the background (${where}). Keep the phone connected and the computer awake.`)
    if (ended.length) out.say(endedLine(ended))
  } else if (sub === "uninstall") {
    const ended = await beforeStop(out, attended)
    service.uninstall()
    await stopServer()
    out.print({ removed: true, ...endedField(ended) }, "Background schedules removed.")
    if (ended.length) out.say(endedLine(ended))
  } else if (sub === "run") {
    // Schedules in this terminal: this process becomes the server, with schedules on.
    if ((await running())?.schedules) throw new Error("schedules are already running in the background (manina schedule uninstall removes them)")
    const ended = await beforeStop(out, attended)
    await stopServer()
    if (ended.length) out.need(printable(endedLine(ended))) // with --json too: this command prints no result to carry it
    out.say("Ctrl-C stops")
    await serve({ schedules: true })
  } else if (sub === "list" || sub === "ls") {
    const state = await (await connect()).get<ScheduleState>("/schedule")
    const rows = state.schedules.map((row) => {
      const next = whenNext(row)
      return { id: row.id, title: row.title, schedule: row.schedule, describes: row.describes, next }
    })
    const lines = rows.map((row) => `${row.title.padEnd(20)} ${row.describes.padEnd(18)} ${row.next}`)
    if (lines.length === 0) lines.push('No schedules: manina intents add NAME "GOAL" --daily 08:30')
    else if (!state.running) lines.push("", "Schedules are not running: `manina schedule install` runs them in the background, `manina schedule run` in this terminal.")
    out.print(rows.map(({ describes, ...row }) => row), lines.join("\n"))
  } else throw new UsageError("manina schedule [list] | install | uninstall | run")
}

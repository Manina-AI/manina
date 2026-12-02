import { readFileSync, writeFileSync } from "node:fs"
import { describeSchedule, findIntent, MODES, parseSchedule, type Intent, type Mode, type RunResult } from "@manina/core"
import { installService, phoneFor, running, serve, serveCommand, stopServer, uninstallService } from "@manina/server"
import type { Connection } from "@manina/client"
import type { DeviceList, Found, History, IntentList, IntentSaved, LiveRun, LiveRuns, MessageQueued, Progress, QuestionAnswered, RunStarted, ScheduleState, ServerEvent } from "@manina/contracts"
import { parse, UsageError } from "./args.ts"
import { readLine, type Output } from "./output.ts"
import { track } from "./telemetry.ts"

export function readSteps(spec?: string): string {
  if (!spec) return ""
  return readFileSync(spec === "-" ? 0 : spec, "utf8")
}

const indent = (text: string) => "   " + text.replaceAll("\n", "\n   ")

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

/** What a typed line says to a question: yes, no, or neither (it was not an answer). */
export function readAnswer(line: string, final?: boolean): boolean | undefined {
  const said = line.trim().toLowerCase()
  // A final step takes a plain yes: Enter is not one.
  if (said === "") return final ? false : true
  if (/^y(es)?$/.test(said)) return true
  if (/^no?$/.test(said)) return false
  return undefined
}

/**
 * Start one task on the server and follow it to its end. What the person types while it runs is an answer when
 * the run is asking, and else a message that changes the task from its next step on.
 */
export async function follow(api: Connection, out: Output, task: Task): Promise<RunResult> {
  const attended = !out.json && Boolean(process.stdin.isTTY)
  const { id, phone } = await api.post<RunStarted>("/runs", { ...task, attended })
  out.say(`${phone} · ${task.goal}`)
  if (attended) out.say("  (while it runs: type a message to change the task, or ? and a question to ask about it)")
  // Ctrl-C stops the run on the server; its end still comes through.
  const stop = () => void api.post(`/runs/${id}/stop`).catch(() => {})
  process.once("SIGINT", stop)
  let asking: (ServerEvent & { type: "ask" }) | undefined
  let over = false
  /** The end of input: a no to the question that waits, and to every later one. */
  let silent = !attended
  const answer = (ask: ServerEvent & { type: "ask" }, yes: boolean) => {
    if (asking === ask) asking = undefined
    return api.post(`/runs/${id}/answer`, { id: ask.id, yes }).catch(() => {})
  }
  const typed = async () => {
    while (!over) {
      const line = await readLine()
      if (over) return
      if (line === undefined) {
        silent = true
        if (asking) await answer(asking, false)
        return
      }
      if (asking) {
        const yes = readAnswer(line, asking.final)
        if (yes === undefined) process.stderr.write(`Answer the question first: y or n. ${asking.final ? "[y/N] " : "[Y/n] "}`)
        else await answer(asking, yes)
      } else if (line.trim().startsWith("?") || line.trim().startsWith("？")) {
        // By the way: a question about the run. It is answered beside the run, which goes on meanwhile.
        const question = line.trim().slice(1).trim()
        const told = question
          ? api.post<QuestionAnswered>(`/runs/${id}/ask`, { question }).then((a) => a.answer)
          : api.get<Progress>(`/runs/${id}`).then(describeProgress)
        void told.then((text) => out.say(indent(text)), (error) => out.say(indent("no answer: " + (error as Error).message)))
      } else if (line.trim()) {
        await api.post<MessageQueued>(`/runs/${id}/message`, { text: line.trim() }).catch((error) => out.say(indent("not sent: " + (error as Error).message)))
      }
    }
  }
  if (attended) void typed()
  try {
    for await (const event of api.events(id)) {
      if (event.type === "planning") out.say("  planning…")
      else if (event.type === "plan") out.say(`${event.why ?? "plan"}:\n${indent(event.plan)}`)
      else if (event.type === "note") out.say(indent(event.text))
      else if (event.type === "message") out.say(indent("you: " + event.text))
      else if (event.type === "step") {
        const s = event.step
        out.say(`${String(s.n).padStart(2)} ${s.op.padEnd(11)} ${s.text ?? ""}  (screen ${s.capture_ms} ms, act ${s.act_ms} ms)`)
      } else if (event.type === "ask") {
        process.stderr.write(event.question + (event.final ? " [y/N] " : " [Y/n] "))
        asking = event
        if (silent) await answer(event, false)
      } else if (event.type === "end") return event.result
    }
  } finally {
    over = true
    process.off("SIGINT", stop)
  }
  throw new Error("the server went away before the run ended")
}

/** The runs going on now. */
export async function runs(api: Connection, out: Output): Promise<void> {
  const { runs: going } = await api.get<LiveRuns>("/runs")
  const lines = going.map((r) => `${r.id.slice(0, 8)}  ${r.phone.padEnd(16)} ${String(r.steps).padStart(2)} steps  ${r.goal}${r.asking ? `\n          asking: ${r.asking.question}` : ""}`)
  out.print(going, lines.join("\n") || "No run is going on.")
}

/** The run a command is about, and the words after it: the going run whose id starts with the first word, else the only one. */
function pickRun(going: LiveRun[], args: string[], command: string): { run: LiveRun; rest: string[] } {
  const named = args[0] && args[0].length >= 4 ? going.filter((r) => r.id.startsWith(args[0]!)) : []
  const among = named.length ? named : going
  if (among.length === 0) throw new Error("no run is going on")
  if (among.length > 1) throw new Error(`several runs are going on: say which one, as \`manina ${command} RUN ...\` (manina runs)`)
  return { run: among[0]!, rest: named.length ? args.slice(1) : args }
}

/** Send a message to a running task: the only one, or the one whose id starts with RUN. */
export async function sendCommand(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina send [RUN] "MESSAGE"   change what a running task is doing (RUN: the start of its id, from `manina runs`)'
  if (args.length === 0) throw new UsageError(usage)
  const { run, rest } = pickRun((await api.get<LiveRuns>("/runs")).runs, args, "send")
  const text = rest.join(" ").trim()
  if (!text) throw new UsageError(usage)
  const { waiting } = await api.post<MessageQueued>(`/runs/${run.id}/message`, { text })
  out.print({ run: run.id, waiting }, `Sent to ${run.id.slice(0, 8)} (${run.goal}): it takes it up before its next step.`)
}

const stepLine = (s: Progress["steps"][number]) => `${String(s.n).padStart(2)} ${s.op.padEnd(11)} ${s.text ?? ""}${s.by === "you" ? "  (you)" : ""}`

/** How far a run is, for a person. */
export function describeProgress(p: Progress): string {
  const now = { planning: "planning", acting: "looking at the screen and acting", asking: "waiting for your answer: " + (p.asking?.question ?? ""), ended: `${p.status}${p.text && p.text !== p.status ? " · " + p.text : ""}` }[p.phase]
  return [
    `${p.id.slice(0, 8)} · ${p.phone} · ${p.goal}`,
    ...p.messages.map((text) => indent("you: " + text)),
    ...(p.plan ? ["plan:", indent(p.plan)] : []),
    ...p.steps.map(stepLine),
    `${p.phase === "ended" ? "ended" : "now"}: ${now} · ${p.steps.length} steps · ${p.seconds.toFixed(0)}s`,
  ].join("\n")
}

/** Ask a running task how far it is; with a question, a model answers it from what the run did and last saw. */
export async function askCommand(api: Connection, out: Output, args: string[]): Promise<void> {
  const { run, rest } = pickRun((await api.get<LiveRuns>("/runs")).runs, args, "ask")
  const question = rest.join(" ").trim()
  if (!question) {
    const progress = await api.get<Progress>(`/runs/${run.id}`)
    return out.print(progress, describeProgress(progress))
  }
  const told = await api.post<QuestionAnswered>(`/runs/${run.id}/ask`, { question })
  out.print({ run: run.id, ...told }, told.answer + (told.sawScreen ? "" : `\n(${told.model} answered from the steps alone: only a chat model that is the actor is shown the screen)`))
}

/** Print how a run ended; the exit code is 0 only for "done". */
export function report(out: Output, result: RunResult): number {
  let text = `${result.status} · ${result.steps.length} steps · ${result.seconds.toFixed(0)}s`
  if (result.text && result.text !== result.status) text += " · " + result.text
  out.print(result, text)
  track("cli_run_ended", {
    status: result.status,
    phone: result.phone.startsWith("iPhone") ? "iphone" : "android",
    planner: result.planner,
    steps: result.steps.length,
    seconds: Math.round(result.seconds),
  })
  return result.status === "done" ? 0 : 1
}

export async function runCommand(api: Connection, out: Output, args: string[]): Promise<number> {
  const usage = 'manina run "GOAL" [--steps FILE|-] [--phone P] [--mode ask|auto|always] [--max-steps N] [--save NAME]'
  const a = parse(args, { steps: "value", phone: "value", yes: true, mode: "value", "max-steps": "value", save: "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  const maxSteps = a.value("max-steps") === undefined ? undefined : Number(a.value("max-steps"))
  if (maxSteps !== undefined && !(Number.isInteger(maxSteps) && maxSteps >= 0)) throw new UsageError(usage)
  const mode = modeFlag(a, usage)
  const goal = a.rest.join(" ")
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
  const { tapped, ...data } = hit
  out.print(data, `(${hit.x}, ${hit.y}) on screen ${hit.on_screen}, present ${hit.present_prob.toFixed(2)}${tapped ? " · tapped" : ""}`)
}

export async function history(api: Connection, out: Output, args: string[]): Promise<void> {
  const { runs } = await api.get<History>("/history")
  const [sub = "list", ...rest] = args
  if (sub === "list" || sub === "ls") {
    const lines = runs.slice(0, 30).map((r) => `${r.at.slice(0, 16)}  ${r.status.padEnd(9)} ${String(r.steps.length).padStart(2)} steps ${r.seconds.toFixed(0).padStart(4)}s  ${r.goal}`)
    out.print(runs, lines.join("\n") || "No runs yet.")
  } else if (sub === "show") {
    if (!rest[0] || runs.length === 0) throw new UsageError("manina history show ID|latest")
    const found = runs.find((r) => rest[0] === "latest" || r.id.startsWith(rest[0]!))
    if (!found) throw new Error(`no run "${rest[0]}"`)
    out.print(found, JSON.stringify(found, null, 2))
  } else if (sub === "export") {
    const a = parse(rest, { output: "value" }, "manina history export [--output FILE]")
    const file = a.value("output") ?? `manina-runs-${new Date().toLocaleDateString("sv")}.json`
    writeFileSync(file, JSON.stringify({ exported: new Date().toISOString(), runs }, null, 2), { mode: 0o600 })
    out.print({ file, runs: runs.length }, `Wrote ${runs.length} runs to ${file}`)
  } else throw new UsageError("manina history [list] | show ID|latest | export [--output FILE]")
}

const INTENTS_USAGE = `manina intents [list]
manina intents add NAME "GOAL" [--steps FILE] [--every 30m|--daily 08:30|--weekly mon,wed@09:00] [--platform android|iphone] [--off]
manina intents run NAME|ID [--phone P] [--mode ask|auto|always]
manina intents rm NAME|ID`

export async function intents(api: Connection, out: Output, args: string[]): Promise<number> {
  const [sub = "list", ...rest] = args
  const { kind, intents: list } = await api.get<IntentList>("/intents")
  if (sub === "list" || sub === "ls") {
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
    // The same name replaces the intent.
    const old = list.find((intent) => intent.title.toLowerCase() === title.toLowerCase())
    const { intent } = await api.put<IntentSaved>("/intents", {
      id: old?.id,
      title,
      goal: a.rest.slice(1).join(" "),
      steps: readSteps(a.value("steps")) || null,
      platform: a.value("platform") ?? "any",
      schedule: parseSchedule({ every: a.value("every"), daily: a.value("daily"), weekly: a.value("weekly") }),
      enabled: !a.flag("off"),
    })
    out.print(intent, `Saved ${intent.title} (${intent.id})`)
  } else if (sub === "rm" || sub === "delete") {
    if (rest.length !== 1) throw new UsageError(INTENTS_USAGE)
    const intent = findIntent(list, rest[0]!)
    await api.delete(`/intents/${encodeURIComponent(intent.id!)}`)
    out.print({ deleted: intent.id }, "Deleted " + intent.title)
  } else if (sub === "run") {
    const a = parse(rest, { phone: "value", yes: true, mode: "value" }, INTENTS_USAGE)
    if (a.rest.length !== 1) throw new UsageError(INTENTS_USAGE)
    const intent = findIntent(list, a.rest[0]!)
    const result = await follow(api, out, { goal: intent.goal, steps: intent.steps ?? "", phone: phoneFor(intent, a.value("phone")), intentId: intent.id, mode: modeFlag(a, INTENTS_USAGE) })
    return report(out, result)
  } else throw new UsageError(INTENTS_USAGE)
  return 0
}

export async function schedule(out: Output, args: string[], connect: () => Promise<Connection>): Promise<void> {
  const sub = args[0] ?? "list"
  if (sub === "install") {
    await (await connect()).get("/intents") // the intents can be read: signed in, or kept here
    await stopServer()
    const where = installService(serveCommand(true))
    for (let i = 0; i < 100 && !(await running()); i++) await Bun.sleep(100)
    out.print({ service: where }, `Schedules now run in the background (${where}). Keep the phone connected and the computer awake.`)
  } else if (sub === "uninstall") {
    uninstallService()
    await stopServer()
    out.print({ removed: true }, "Background schedules removed.")
  } else if (sub === "run") {
    // Schedules in this terminal: this process becomes the server, with schedules on.
    if ((await running())?.schedules) throw new Error("schedules are already running in the background (manina schedule uninstall removes them)")
    await stopServer()
    out.say("Ctrl-C stops")
    await serve({ schedules: true })
  } else if (sub === "list" || sub === "ls") {
    const state = await (await connect()).get<ScheduleState>("/schedule")
    const rows = state.schedules.map((row) => {
      const next = !row.enabled ? "off" : row.next ? "next " + new Date(row.next).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }).replace(",", "") : "starts counting when schedules run"
      return { id: row.id, title: row.title, schedule: row.schedule, describes: row.describes, next }
    })
    const lines = rows.map((row) => `${row.title.padEnd(20)} ${row.describes.padEnd(18)} ${row.next}`)
    if (lines.length === 0) lines.push('No schedules: manina intents add NAME "GOAL" --daily 08:30')
    else if (!state.running) lines.push("", "Schedules are not running: `manina schedule install` runs them in the background, `manina schedule run` in this terminal.")
    out.print(rows.map(({ describes, ...row }) => row), lines.join("\n"))
  } else throw new UsageError("manina schedule [list] | install | uninstall | run")
}

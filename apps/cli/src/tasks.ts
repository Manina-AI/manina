import { readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client, Session, compile, flowsOn, formatPlan, listRuns, planLines, remember, codingAgent, describeSchedule, phoneKind, findIntent, MODES, parseSchedule, stat, writePrivate, type Mode, type RunResult } from "@manina/core"
import { installService, running, serve, serveCommand, stopServer, uninstallService } from "@manina/server"
import { confirmCode, describeProgress, describeRun, endingText, historyLine, indent, phoneState, plainNote, planHeading, printable, specOf, stepText, readAnswer, readFinal, ServerError, TYPED_BEFORE_MS, whenNext, type Connection } from "@manina/client"
import { goalTooLong, type Acted, type AuthState, type Checked, type DeviceList, type Found, type History, type IntentList, type IntentSaved, type LiveRuns, type MessageQueued, type Progress, type QuestionAnswered, type RunStarted, type RunStopped, type ScheduleState, type Screen, type ServerEvent } from "@manina/contracts"
import { parse, UsageError } from "./args.ts"
import { cut, fold } from "./fold.ts"
import { noteUnusable, readLine, type Output } from "./output.ts"
import { serverUpdate } from "./update.ts"
import { FIX } from "./start.ts"
import { approveFlow, findFlow, listFlows, removeFlow, runFlow, saveFlow, type FlowIntent } from "./flow.ts"
import { runLive } from "./live.ts"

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

/** --mode's value, checked; --yes and --no-safety are "always", --safety is "auto" (the safety stop on for this run). */
function modeFlag(a: { value(name: string): string | undefined; flag(name: string): boolean }, usage: string): Mode | undefined {
  const value = a.value("mode") ?? (a.flag("yes") || a.flag("no-safety") ? "always" : a.flag("safety") ? "auto" : undefined)
  if (value !== undefined && !MODES.includes(value as Mode)) throw new UsageError(`--mode takes ask, auto or always, not "${value}"\n${usage}`)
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
  /** How long the run may say nothing before a line says which step it is working on; 0: never. */
  quietMs: number
}

/**
 * Whether a question about a run gets an answer in words: only a chat model answers one (the actor or the planner
 * when it is one, else DeepSeek). The Manina account acts on the screen and answers none.
 */
function answersQuestions(auth: AuthState): boolean {
  const chat = (model?: string) => Boolean(model?.includes("/")) && !model!.startsWith("typesafe/")
  return chat(auth.config.actor) || chat(auth.config.planner) || auth.providers.some((p) => p.id === "deepseek" && p.connected)
}

/** What ended the last run this command followed when it was not done, as the server counted it for its stats. */
let ended: Extract<ServerEvent, { type: "end" }>["failure"]
export const runFailure = () => ended

/**
 * Start one task on the server and follow it to its end. What the person types while it runs is an answer when
 * the run is asking, and else a message that changes the task from its next step on. The rules for answers are
 * the client package's: the interface and the page in a browser go by the same ones.
 */
export async function follow(api: Connection, out: Output, task: Task, typing?: Partial<Typing>): Promise<Followed> {
  const io: Typing = { attended: !out.json && Boolean(process.stdin.isTTY), readLine, prompt: (text) => (out.clear(), void process.stderr.write(printable(text))), code: confirmCode, now: () => performance.now(), retryMs: 500, quietMs: !out.json && process.stderr.isTTY ? 3000 : 0, ...typing }
  /**
   * Ctrl-C stops the run on the server, and its end still comes through. It is listened for from the start: one
   * pressed before the run has its id is sent once it has. A second Ctrl-C ends this command as usual.
   */
  let id: string | undefined
  let stopping = false
  const stop = () => {
    if (!id || stopping) return
    stopping = true
    say("stopping…")
    const short = id.slice(0, 8)
    api.post(`/runs/${id}/stop`).catch((error) => {
      // Gone (404) or already ended (409): its end is on its way.
      if (error instanceof ServerError && (error.status === 404 || error.status === 409)) return
      out.need(`the stop was not sent (${(error as Error).message}): the phone may still be acting. \`manina stop --run ${short}\` stops it from any terminal; \`manina ask --run ${short}\` says how far it is.`)
    })
  }
  let interrupted = false
  const interrupt = () => ((interrupted = true), stop())
  process.once("SIGINT", interrupt)
  // The terminal or the shell it was started from went away (SIGHUP): the run is stopped too, and does not keep the
  // phone with nobody to follow it until `manina stop`. A run
  // whose command is only cut off (a timeout: SIGTERM, SIGKILL) goes on, as before: `manina runs` finds it.
  process.once("SIGHUP", interrupt)
  let started: RunStarted
  let answers = false
  try {
    // Only what works is offered: a question in words needs a chat model.
    answers = io.attended && (await Promise.resolve().then(() => api.get<AuthState>("/auth")).then(answersQuestions, () => false))
    started = await api.post<RunStarted>("/runs", { ...task, attended: io.attended })
  } catch (error) {
    process.off("SIGINT", interrupt)
    process.off("SIGHUP", interrupt)
    throw error
  }
  const { phone, chosen } = started
  /** When a line was last said, and whether the run is acting (not planning, nor waiting on a question). */
  let lastSaid = Date.now()
  let acting = false
  let lastStep = 0
  let toldStep = 0
  const say = (text: string) => {
    out.say(text)
    lastSaid = Date.now()
  }
  const status = (text: string) => {
    out.status(text)
    lastSaid = Date.now()
  }
  // The iPhone it runs on, as --phone names it (the one iphone:any took, or among several the one named): what the
  // next commands for that phone are given.
  say(`${chosen ? chosen + " · " : ""}${phone} · ${task.goal}`)
  if (io.attended) say(`  (type to change the task, ? to see how far it is${answers ? ", ? QUESTION to ask about it" : ""}, Ctrl-C to stop)`)
  id = started.id
  if (interrupted) stop()
  // A step is said once it is done, and one can take ten seconds or more: after a while with nothing said, which
  // step it is working on.
  const alive = io.quietMs
    ? setInterval(() => {
        if (stopping && Date.now() - lastSaid >= io.quietMs) return status("stopping…")
        if (!acting || asking || Date.now() - lastSaid < io.quietMs || toldStep === lastStep + 1) return
        toldStep = lastStep + 1
        status(`   working on step ${toldStep}…`)
      }, Math.min(500, io.quietMs))
    : undefined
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
          .then((text) => say(indent(text)), (error) => say(indent("no answer: " + (error as Error).message)))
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
        say(indent(`no question is waiting: "${line.trim()}" was not sent`))
      } else if (line.trim()) {
        const text = line.trim()
        send(() => api.post<MessageQueued>(`/runs/${id}/message`, { text }).then(() => {}, (error) => say(indent(`not sent (${text}): ${(error as Error).message}`))))
      }
    }
  }
  if (io.attended) void typed()
  try {
    for await (const event of api.events(id)) {
      // Anything the run says after a question means the question is closed, here or by another client.
      if (event.type !== "ask") asking = undefined
      if (event.type === "planning") {
        acting = false
        status("  planning…")
      } else if (event.type === "plan") {
        acting = true
        say(`${planHeading(event.why)}:\n${indent(event.plan)}`)
      } else if (event.type === "note") say(indent(plainNote(event.text)))
      else if (event.type === "message") say(indent("you: " + event.text))
      else if (event.type === "step") {
        const s = event.step
        // The plan line, and what was done when it does not say it; the times only for MANINA_DEBUG.
        const debug = process.env.MANINA_DEBUG ? `  (screen ${s.capture_ms} ms, ${s.plan_ms ? `plan ${s.plan_ms} ms, ` : ""}act ${s.act_ms} ms)` : ""
        say(stepText(s) + debug)
        lastStep = s.n
        acting = true
      } else if (event.type === "answered") acting = true
      else if (event.type === "ask") {
        asking = { ask: event, shown: io.now(), code: event.final ? io.code() : undefined }
        if (asking.code) codes.add(asking.code)
        io.prompt(event.question + hint(asking))
        if (silent) answer(asking, false, 3)
      } else if (event.type === "end") {
        ended = event.failure
        return chosen ? { ...event.result, chosen } : event.result
      }
    }
  } finally {
    // Nothing more is taken from the terminal; what was taken is still sent and answered, or said not to be.
    over = true
    clearInterval(alive)
    out.clear()
    process.off("SIGINT", interrupt)
    process.off("SIGHUP", interrupt)
    await sending
    while (told.size > 0) await Promise.allSettled([...told])
  }
  throw new Error("the server went away before the run ended")
}

/** The runs going on now. */
export async function runs(api: Connection, out: Output): Promise<void> {
  const { runs: going } = await api.get<LiveRuns>("/runs")
  // With several iPhones, each by the name it has here: two of one model look alike otherwise.
  const lines = going.map((r) => `${r.id.slice(0, 8)}  ${(r.local ? `${r.local} ${r.phone}` : r.phone).padEnd(16)} ${String(r.steps).padStart(2)} steps  ${r.goal}${r.asking ? `\n          asking: ${r.asking.question}` : ""}`)
  out.print(going, lines.join("\n") || "No run is going on.")
}

/** The run a command is about: the going run whose id starts with --run's value, else the only one going. */
async function pickRun(api: Connection, named: string | undefined, usage: string): Promise<LiveRuns["runs"][number]> {
  const { runs: going } = await api.get<LiveRuns>("/runs")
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
  const run = await pickRun(api, a.value("run"), usage)
  const { waiting } = await api.post<MessageQueued>(`/runs/${run.id}/message`, { text })
  out.print({ run: run.id, waiting }, `Sent to ${run.id.slice(0, 8)} (${run.goal}): it takes it up before its next step.`)
}

/** Ask a running task how far it is; with a question, a model answers it from what the run did and last saw. */
export async function askCommand(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina ask ["QUESTION"] [--run ID]   how far a running task is, or an answer about it (ID: the start of its id, from `manina runs`)'
  const a = parse(args, { run: "value" }, usage)
  const run = await pickRun(api, a.value("run"), usage)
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
  const run = await pickRun(api, a.value("run"), usage)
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

/** What a command-line run that ended short says to do next. */
export const GO_ON = 'Go on through Manina\'s model: `manina run` again with steps from the screen below, or `manina find "WHAT" --tap` for one tap. Ask the person first for what only they may do.'

/** What a run that ended on what only the person can do says instead of GO_ON: another run would only be billed. */
export const PERSON_ONLY = "Only the person can do this, on the phone: tell them what the screen below shows and wait for them before going on."

/**
 * Whether a run ended on what only the person can do: the iPhone locked, an iOS alert a finger must answer
 * (`person_only`), or the phone's screen no longer mirrored here.
 */
export function onlyPerson(result: { failure?: string }): boolean {
  return result.failure === "mirroring_lost" || result.failure === "person_only"
}

/** How a followed run ended; `chosen` (iphone:any, or one of several iPhones): the --phone value of the iPhone it ran on. */
export type Followed = RunResult & { chosen?: string }

/** Print how a run ended, and what to do next when it was not done; the exit code is 0 only for "done". */
export function report(out: Output, result: Followed, screen?: Seen, maxSteps?: number): number {
  noteUnusable(result.failure)
  const [head, ...next] = endingText(result).split("\n")
  // A run that ended short is gone on through the model too, not with taps at places read off a picture.
  const onward = out.aside && result.failure !== "out_of_credit" && ["needs", "error", "max_steps"].includes(result.status) ? "\n" + (onlyPerson(result) ? PERSON_ONLY : GO_ON) : ""
  const limit = result.status === "max_steps" && maxSteps
    ? `\nThe requested limit of ${maxSteps} covers the whole run, including progress. Check the result before repeating any action. Allow room for verification if more work remains.`
    : ""
  const text = [head + (result.chosen ? " · on " + result.chosen : ""), ...next].join("\n") + (limit || onward) + screenParagraph(screen)
  if (limit || screen) result = { ...result, ...screen, ...(limit && { maxSteps }) } as Followed
  if (result.status === "done" || !out.json) return out.print(result, text), result.status === "done" ? 0 : 1
  // With --json the outer status agrees with the exit code; the run's own ending stays in data.status, and what
  // ended it, as the server counted it, in code.
  return out.fail(Object.assign(new Error(text), { code: ended?.code ?? result.failure }), result)
}

/** The intent saved under `title`, whatever its case: the one a save under that name replaces. */
const savedAs = async (api: Connection, title: string) => (await api.get<IntentList>("/intents")).intents.find((intent) => intent.title.toLowerCase() === title.toLowerCase())

/** A goal as typed, refused before it is sent when it is longer than a run takes. */
function goalFrom(words: string[]): string {
  const goal = words.join(" ")
  const long = goalTooLong(goal)
  if (long) throw new UsageError("the goal " + long)
  return goal
}

/** Announce the server's choice before acting and use it again for the screen after the action. */
export function announcePhone(list: DeviceList, say: (text: string) => void): string | undefined {
  const chosen = list.defaultPhone
  if (!chosen) return
  const others = list.devices.filter((d) => d.platform !== "android" || d.state === "device")
    .map((d) => d.platform === "iphone" ? d.id : `${d.platform}:${d.id}`).filter((id) => id !== chosen)
  say(printable(`Using ${chosen}. Other phones: ${others.join(", ")}. To choose one, pass --phone ${others[0]}.`))
  return chosen
}

export async function modelPhone(api: Connection, out: Output, named?: string): Promise<string | undefined> {
  if (named !== undefined || out.json && !out.aside) return named // MCP already checked its session and the device list.
  const list = await api.get<DeviceList>("/devices").catch(() => undefined)
  // A person's run names its phone in its first line, and `devices` lists the others.
  return list && announcePhone(list, out.aside ? (line) => out.need(line) : () => {})
}

export async function runCommand(api: Connection, out: Output, args: string[]): Promise<number> {
  const usage = 'manina run "GOAL" [--steps FILE|-] [--phone P] [--no-safety | --safety | --mode ask|auto|always] [--max-steps N] [--save NAME]'
  const a = parse(args, { steps: "value", phone: "value", yes: true, "no-safety": true, safety: true, mode: "value", "max-steps": "value", save: "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  // Digits only: an empty value is not 0, which would mean no limit; nor is one too long to be a number (Infinity).
  // Checked, as the goal, before anything is saved or sent.
  const given = a.value("max-steps")
  const maxSteps = given === undefined ? undefined : Number(given)
  if (given !== undefined && !(/^\d+$/.test(given) && Number.isSafeInteger(maxSteps))) throw new UsageError(`--max-steps takes a whole number (0: no limit), not "${given}"\n${usage}`)
  const mode = modeFlag(a, usage)
  const goal = goalFrom(a.rest)
  const steps = readSteps(a.value("steps"))
  const title = a.value("save")
  if (title) {
    // The same name replaces the intent, as `intents add` does, keeping its schedule; --phone is its platform.
    const save = async () => {
      const old = await savedAs(api, title)
      await api.put("/intents", { id: old?.id, title, goal, steps: steps || null, platform: a.value("phone") ?? old?.platform ?? "any", schedule: old?.schedule ?? null, enabled: old?.enabled ?? true })
    }
    // A save that fails does not keep the task from running.
    await save().catch((error) => out.need(`not saved as "${title}": ${(error as Error).message}; running it anyway`))
  }
  const phone = await modelPhone(api, out, a.value("phone"))
  const result = await follow(api, out, { goal, steps, phone, maxSteps, mode })
  // How it ended comes with the screen's text: no `screen` is needed to check it.
  return report(out, result, out.aside ? await screenNow(api, result.chosen ?? phone) : undefined, maxSteps)
}

export async function devices(api: Connection, out: Output): Promise<void> {
  const found = await api.get<DeviceList>("/devices")
  if (out.person) return out.print(found, phoneTable(found, process.platform, process.stdout.columns || 80))
  const idWidth = Math.max(20, ...found.devices.map((d) => d.id.length))
  const lines = found.devices.map((d) => `${d.platform.padEnd(9)} ${d.id.padEnd(idWidth)} ${(d.state ?? "").padEnd(14)} ${d.name ?? ""}`)
  lines.push(...found.problems.map((p) => `(${p})`))
  if (!found.devices.length) lines.push(noPhone(found, process.platform))
  out.print(found, lines.join("\n"))
}

/** The phones for a person: what each is called, whether it is ready, and what --phone takes for it. */
export function phoneTable(found: DeviceList, platform: string, columns: number): string {
  const rows = [["PHONE", "STATUS", "--phone"], ...found.devices.map((d) => [printable(d.name || { android: "Android", iphone: "iPhone", simulator: "Simulator" }[d.platform]), phoneState(d), specOf(d)])]
  const wide = [0, 1].map((n) => Math.max(...rows.map((row) => Bun.stringWidth(row[n]!))))
  const pad = (text: string, n: number) => text + " ".repeat(wide[n]! - Bun.stringWidth(text) + 3)
  return [
    ...(found.devices.length ? rows.map(([name, state, spec]) => pad(name!, 0) + pad(state!, 1) + spec) : noPhone(found, platform).split("\n").flatMap((line) => fold(line, columns, 4))),
    ...found.problems.flatMap((p) => fold(`! ${p}`, columns, 2)),
  ].join("\n")
}

/** No phone listed: one command for each way to get one, adb first when it is missing. */
export function noPhone(found: DeviceList, platform: string): string {
  const noAdb = found.problems.some((p) => p.startsWith("android: adb not found"))
  return [
    "No phone yet. One command for each:",
    `  Android: ${noAdb ? `${FIX.adb}, ` : ""}${FIX.android}`,
    `  iPhone: ${platform === "linux" ? FIX.linuxIphone : FIX.iphone}`,
  ].join("\n")
}

/** Where one thing is on the phone's screen now; --tap taps it. */
export async function find(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina find "WHAT" [--tap] [--phone P]'
  const a = parse(args, { tap: true, phone: "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  const settle = a.flag("tap") && (out.aside || out.waitAfterTap)
  const phone = await modelPhone(api, out, a.value("phone"))
  const hit = await api.post<Found>("/find", { what: a.rest.join(" "), tap: a.flag("tap"), phone, ...(settle ? { settle } : {}), ...(out.askEdge ? { edge: true } : {}) })
  phoneUsed(hit.tapped === true, phone)
  const { tapped, settled, ...data } = hit
  // After a tap, the screen's text comes with the answer: no `screen` is needed to see what the tap opened.
  const after = tapped && out.aside
  if (tapped && settle && !settled) await Bun.sleep(800) // older server or a phone without a stream
  const screen = after ? await screenNow(api, phone) : undefined
  // Not found: found again through the model, by other words, not tapped at a place read off a picture.
  const missed = a.flag("tap") && !hit.on_screen && out.aside ? `\n${NOT_FOUND}${screenParagraph(await screenNow(api, phone))}` : ""
  // Found and not tapped: the tap goes through find --tap too, not tap X Y at the place found here.
  const next = !a.flag("tap") && hit.on_screen && out.aside ? FIND_TAP_HINT(a.rest.join(" ")) : undefined
  // For a person: where it is, or that it is not there, and on which phone when there are several.
  const at = a.value("phone") === undefined && phone ? ` · on ${phone}` : ""
  const plain = hit.on_screen || tapped ? `(${hit.x}, ${hit.y})${tapped ? " · tapped" : ""}${at}` : `Not on the screen now${a.flag("tap") ? ": nothing was tapped" : ""}${at}`
  out.print({ ...data, ...screen, ...(next && { next }) }, out.person ? plain : `(${hit.x}, ${hit.y}) on screen ${hit.on_screen}, present ${hit.present_prob.toFixed(2)}${tapped ? " · tapped" : ""}${screenParagraph(screen)}${missed}${next ? `\n${next}` : ""}`)
}

/** What `find` without --tap says when it found the thing: tap it the same way. */
export const FIND_TAP_HINT = (what: string) => `To tap it: manina find ${JSON.stringify(what)} --tap (Manina-4B-Lite aims at the screen as it is then; the x y here are for reading).`

/** What `find --tap` says when the thing is not on the screen. */
export const NOT_FOUND = 'Not tapped. Describe it again as it shows on the screen below (its text as read there, its kind and place: "the Timer tab at the top"), swipe or go back when it is further on, or `manina run "GOAL" --steps -` with the step. A tap at x y read off a picture misses more often.'

/** The pieces of text on the phone's screen now, top to bottom; undefined when it cannot be read. */
export async function screenNow(api: Connection, phone?: string): Promise<Seen | undefined> {
  const query = new URLSearchParams({ text: "1" })
  if (phone) query.set("phone", phone)
  try {
    const { text, picture } = await api.get<Screen>("/phones/screen?" + query)
    // The picture beside it, where `manina screen` writes it: to look at an icon or a switch without another call.
    const file = screenFile()
    writePrivate(file, Buffer.from(picture, "base64"))
    return { screen: (text ?? []).map((piece) => piece.text), picture: file }
  } catch {
    return undefined
  }
}

/** Where `manina screen` writes the picture when it is given no FILE, and where a command's look after it goes. */
export const screenFile = () => join(tmpdir(), `manina-screen-${process.getuid?.() ?? "me"}.jpg`)

/**
 * A command of the person's or an agent's used the phone, for the usage stats; `acted`: it did something on it;
 * `phone`: the --phone value the server answered with (only its kind is sent).
 */
export const phoneUsed = (acted: boolean, phone?: string) => stat("phone_used", { via: "phone", agent: codingAgent(), acted, device_kind: phoneKind(phone) })

/** The screen after a command: its text, and its picture in a file. */
export type Seen = { screen: string[]; picture: string }

/** The screen's text as a paragraph after an answer; nothing when it was not read. */
export const screenParagraph = (seen: Seen | undefined) => (seen ? `\n\nThe screen now (read just now: no \`manina screen\` is needed; its picture: ${seen.picture}), top to bottom: ${seen.screen.join(" · ")}` : "")

export async function history(api: Connection, out: Output, args: string[]): Promise<void> {
  const [sub = "list", ...rest] = args
  // As many as are shown: the record keeps up to a thousand runs.
  const limit = sub === "list" || sub === "ls" ? 30 : sub === "show" && rest[0] === "latest" ? 1 : 0
  const { runs } = await api.get<History>(limit ? `/history?limit=${limit}` : "/history")
  if (sub === "list" || sub === "ls") {
    const columns = process.stdout.columns || 80
    // For a person, a run is one line: `history show` tells all of it.
    const lines = runs.map(historyLine).map((line) => (out.person ? cut(line.replace(/\s*\n\s*/g, " "), columns) : line))
    out.print(runs, lines.join("\n") || "No runs yet.")
  } else if (sub === "show") {
    if (!rest[0]) throw new UsageError("manina history show ID|latest")
    const named = rest[0]
    const hits = named === "latest" ? runs.slice(0, 1) : runs.filter((r) => r.id.startsWith(named))
    if (hits.length > 1) throw new Error(`several runs have an id that starts with "${named}": give more of it`)
    const found = hits[0]
    if (!found) throw new Error(runs.length ? `no run "${named}"` : "no runs yet")
    const told = describeRun(found)
    out.print(found, out.person ? told.split("\n").flatMap((line) => fold(line, process.stdout.columns || 80, line.search(/\S|$/) + 2)).join("\n") : told)
  } else if (sub === "export") {
    const a = parse(rest, { output: "value" }, "manina history export [--output FILE]")
    const file = a.value("output") ?? `manina-runs-${new Date().toLocaleDateString("sv")}.json`
    writeFileSync(file, JSON.stringify({ exported: new Date().toISOString(), runs }, null, 2), { mode: 0o600 })
    out.print({ file, runs: runs.length }, `Wrote ${runs.length} runs to ${file}`)
  } else throw new UsageError("manina history [list] | show ID|latest | export [--output FILE]")
}

const INTENTS_USAGE = `manina intents [list]
manina intents add NAME "GOAL" [--steps FILE] [--every 30m|--daily 08:30|--weekly mon,wed@09:00] [--platform any|android[:SERIAL]|iphone[:NAME]|iphone:any] [--off]
manina intents add NAME --flow FILE
manina intents run NAME|ID [--phase P] [--set KEY=VALUE ...] [--phone P] [--no-safety | --safety | --mode ask|auto|always]
manina intents approve NAME [--phone P]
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
    const flows = listFlows()
    lines.push(...flows.map((f) => `${f.title.padEnd(20)} ${f.id}\n    flow: ${Object.keys(f.flow.phases).join(", ")} (on this computer)`))
    if (lines.length === 0) lines.push('No intents yet: manina intents add NAME "GOAL"')
    else if (kind === "local" && list.length) lines.push("", "Kept on this computer. Sign in with `manina login` to share intents with your account.")
    out.print([...list, ...flows], lines.join("\n"))
  } else if (sub === "learn" && flowsOn()) {
    if (rest.length !== 2) throw new UsageError("manina intents learn RUN_ID NAME")
    const intent = findIntent((await listed()).intents, rest[1]!)
    const run = listRuns().find(r => r.id === rest[0])
    const steps = intent.steps?.trim() ? formatPlan(planLines(intent.steps)) : ""
    if (!run || !intent.id || run.goal !== intent.goal || (run.planner === "own" ? run.plan : "") !== steps) {
      throw new UsageError("Choose a local run with exactly this saved goal and the intent's own steps, if it has any.")
    }
    const item = await compile(new Client(Session.load()), run, intent.id)
    remember(item, true)
    out.print({ title: intent.title, steps: item.steps.length, rate: item.rate }, `Learned ${item.steps.length} steps for ${intent.title} on this computer.`)
  } else if (sub === "add" || sub === "save") {
    const a = parse(rest, { steps: "value", every: "value", daily: "value", weekly: "value", platform: "value", off: true, flow: "value" }, INTENTS_USAGE)
    if (a.value("flow")) {
      // A flow is kept on this computer only: the account's intents do not carry one.
      if (a.rest.length !== 1 || rest.some((arg) => /^--(steps|every|daily|weekly|platform|off)\b/.test(arg))) throw new UsageError(`manina intents add NAME --flow FILE: a flow takes no goal, steps, schedule or platform`)
      const saved = saveFlow(a.rest[0]!, readSteps(a.value("flow")))
      out.print(saved, `Saved ${saved.title} (${saved.id}) on this computer: phases ${Object.keys(saved.flow.phases).join(", ")}`)
      return 0
    }
    if (a.rest.length < 2) throw new UsageError(INTENTS_USAGE)
    const title = a.rest[0]!
    // What is wrong with them is said before the intents are asked for: the server may not be there, and a
    // scheduled intent with a phone that is not one would fail at each of its runs, unseen.
    const goal = goalFrom(a.rest.slice(1))
    const platform = a.value("platform") ?? "any"
    if (!/^(any|iphone(:[A-Za-z0-9_-]+)?|android(:.+)?)$/.test(platform) || /^iphone:all$/i.test(platform)) {
      throw new UsageError(`--platform takes any, android, android:SERIAL, iphone, iphone:NAME or iphone:any, not "${platform}"`)
    }
    // One kind of schedule: given several, all but one would be dropped without a word.
    const when = { every: a.value("every"), daily: a.value("daily"), weekly: a.value("weekly") }
    if (Object.values(when).filter(Boolean).length > 1) throw new UsageError("give one schedule: --every, --daily or --weekly")
    // The same name replaces the intent.
    const old = await savedAs(api, title)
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
    const flow = findFlow(rest[0]!)
    if (flow) return removeFlow(flow.id), out.print({ deleted: flow.id }, "Deleted " + flow.title), 0
    const intent = findIntent((await listed()).intents, rest[0]!)
    await api.delete(`/intents/${encodeURIComponent(intent.id!)}`)
    out.print({ deleted: intent.id }, "Deleted " + intent.title)
  } else if (sub === "approve") {
    // A person's yes to a flow's approval phase, which the phases after it need.
    const a = parse(rest, { phone: "value" }, INTENTS_USAGE)
    if (a.rest.length !== 1) throw new UsageError(INTENTS_USAGE)
    const flow = findFlow(a.rest[0]!)
    if (!flow) throw new Error(`no flow "${a.rest[0]}" on this computer (manina intents)`)
    approveFlow(flow, a.value("phone") ?? "")
    out.print({ approved: flow.id, phase: flow.flow.approval }, `Approved ${flow.title} ${flow.flow.approval}: the phases after it may run in the next 15 minutes.`)
  } else if (sub === "run") {
    const a = parse(rest, { phone: "value", yes: true, "no-safety": true, safety: true, mode: "value", phase: "value", set: "value" }, INTENTS_USAGE)
    if (a.rest.length !== 1) throw new UsageError(INTENTS_USAGE)
    const flow = findFlow(a.rest[0]!)
    if (flow) return await flowCommand(api, out, flow, rest, { phone: a.value("phone"), phase: a.value("phase"), mode: modeFlag(a, INTENTS_USAGE) })
    if (a.value("phase") || a.value("set")) throw new UsageError(`--phase and --set are for a flow (manina intents add NAME --flow FILE)\n${INTENTS_USAGE}`)
    const intent = findIntent((await listed()).intents, a.rest[0]!)
    const result = await follow(api, out, { goal: intent.goal, steps: intent.steps ?? "", phone: await modelPhone(api, out, a.value("phone") || (intent.platform === "any" ? undefined : intent.platform)), intentId: intent.id, mode: modeFlag(a, INTENTS_USAGE) })
    return report(out, result)
  } else throw new UsageError(INTENTS_USAGE)
  return 0
}

/** Every --set KEY=VALUE, in order: a later one of a key wins. */
function sets(args: string[]): Record<string, string> {
  const set: Record<string, string> = {}
  args.forEach((arg, at) => {
    const pair = arg === "--set" ? args[at + 1] : arg.startsWith("--set=") ? arg.slice(6) : undefined
    if (pair === undefined) return
    const eq = pair.indexOf("=")
    if (eq < 1) throw new UsageError(`--set takes KEY=VALUE, not "${pair}"`)
    set[pair.slice(0, eq)] = pair.slice(eq + 1)
  })
  return set
}

/** One phase of a flow, step by step; the exit code is 0 only when every step was done. */
async function flowCommand(api: Connection, out: Output, intent: FlowIntent, args: string[], o: { phone?: string; phase?: string; mode?: Mode }): Promise<number> {
  const result = await runFlow({
    intent,
    phase: o.phase,
    set: sets(args),
    phoneKey: o.phone ?? "",
    say: (line) => out.say(line),
    phone: {
      find: (what, tap) => api.post<Found>("/find", { what, tap, phone: o.phone }),
      type: (text) => api.post<Acted>("/phones/act", { op: "type", text, phone: o.phone }),
      paste: (text) => api.post<Acted>("/phones/act", { op: "paste", text, phone: o.phone }),
      // No planner that sees the screen (or a server from before /check): the flow judges pages by locate.
      check: (text) =>
        api.post<Checked>("/check", { text, phone: o.phone }).catch((error) => {
          if (error instanceof ServerError && (error.status === 404 || error.code === "model_not_connected")) return undefined
          throw error
        }),
      // Unattended: nobody answers "not sure" on the way. Approval and final steps are the gate.
      run: (task) => follow(api, out, { ...task, phone: o.phone, mode: o.mode ?? "auto" }),
      sleep: (ms) => Bun.sleep(ms),
      live: (recipe, seconds) => runLive(api, out, recipe, { seconds, phone: o.phone }),
    },
  })
  const failed = result.steps.find((s) => !s.ok)
  const text = result.status === "done" ? `${intent.title} ${result.phase}: done (${result.steps.length} steps)` : `${intent.title} ${result.phase}: ${result.status} at step ${failed?.n} (${failed?.do}): ${failed?.why}`
  if (result.status === "done") return out.print(result, text), 0
  return out.json ? out.fail(new Error(text), result) : (out.fail(new Error(text)), 1)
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
    await serve({ schedules: true, update: serverUpdate })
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

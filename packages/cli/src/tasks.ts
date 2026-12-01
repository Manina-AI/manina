import { readFileSync, writeFileSync } from "node:fs"
import type { RunResult } from "@manina/core"
import type { Connection } from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { readLine, type Output } from "./output.ts"

export function readSteps(spec?: string): string {
  if (!spec) return ""
  return readFileSync(spec === "-" ? 0 : spec, "utf8")
}

const indent = (text: string) => "   " + text.replaceAll("\n", "\n   ")

export interface Task {
  goal: string
  steps?: string
  phone?: string
  yes?: boolean
  maxSteps?: number
  intentId?: string
}

/** Start one task on the server and follow it to its end, answering its questions from the terminal. */
export async function follow(api: Connection, out: Output, task: Task): Promise<RunResult> {
  const attended = !task.yes && !out.json && Boolean(process.stdin.isTTY)
  const { id, phone } = await api.post<{ id: string; phone: string }>("/runs", { ...task, attended })
  out.say(`${phone} · ${task.goal}`)
  // Ctrl-C stops the run on the server; its end still comes through.
  const stop = () => void api.post(`/runs/${id}/stop`).catch(() => {})
  process.once("SIGINT", stop)
  try {
    for await (const event of api.events(id)) {
      if (event.type === "planning") out.say("  planning…")
      else if (event.type === "plan") out.say(`${event.why ?? "plan"}:\n${indent(event.plan)}`)
      else if (event.type === "note") out.say(indent(event.text))
      else if (event.type === "step") {
        const s = event.step
        out.say(`${String(s.n).padStart(2)} ${s.op.padEnd(11)} ${s.text ?? ""}  (screen ${s.capture_ms} ms, act ${s.act_ms} ms)`)
      } else if (event.type === "ask") {
        process.stderr.write(event.question + " [Y/n] ")
        const yes = !(await readLine()).trim().toLowerCase().startsWith("n")
        await api.post(`/runs/${id}/answer`, { yes }).catch(() => {})
      } else if (event.type === "end") return event.result
    }
  } finally {
    process.off("SIGINT", stop)
  }
  throw new Error("the server went away before the run ended")
}

/** Print how a run ended; the exit code is 0 only for "done". */
export function report(out: Output, result: RunResult): number {
  let text = `${result.status} · ${result.steps.length} steps · ${result.seconds.toFixed(0)}s`
  if (result.text && result.text !== result.status) text += " · " + result.text
  out.print(result, text)
  return result.status === "done" ? 0 : 1
}

export async function runCommand(api: Connection, out: Output, args: string[]): Promise<number> {
  const usage = 'manina run "GOAL" [--steps FILE|-] [--phone P] [--yes] [--max-steps N]'
  const a = parse(args, { steps: "value", phone: "value", yes: true, "max-steps": "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  const maxSteps = a.value("max-steps") === undefined ? undefined : Number(a.value("max-steps"))
  if (maxSteps !== undefined && !(Number.isInteger(maxSteps) && maxSteps >= 0)) throw new UsageError(usage)
  const result = await follow(api, out, { goal: a.rest.join(" "), steps: readSteps(a.value("steps")), phone: a.value("phone"), yes: a.flag("yes"), maxSteps })
  return report(out, result)
}

export async function devices(api: Connection, out: Output): Promise<void> {
  const found = await api.get<{ devices: { id: string; platform: string; name?: string; state?: string }[]; problems: string[] }>("/devices")
  const lines = found.devices.map((d) => `${d.platform.padEnd(8)} ${d.id.padEnd(20)} ${(d.state ?? "").padEnd(14)} ${d.name ?? ""}`)
  lines.push(...found.problems.map((p) => `(${p})`))
  if (lines.length === 0) lines.push("No phones. Plug in an Android phone with USB debugging on.")
  out.print(found, lines.join("\n"))
}

/** Where one thing is on the phone's screen now; --tap taps it. */
export async function find(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = 'manina find "WHAT" [--tap] [--phone P]'
  const a = parse(args, { tap: true, phone: "value" }, usage)
  if (a.rest.length === 0) throw new UsageError(usage)
  const hit = await api.post("/find", { what: a.rest.join(" "), tap: a.flag("tap"), phone: a.value("phone") })
  const { tapped, ...data } = hit
  out.print(data, `(${hit.x}, ${hit.y}) on screen ${hit.on_screen}, present ${hit.present_prob.toFixed(2)}${tapped ? " · tapped" : ""}`)
}

export async function history(api: Connection, out: Output, args: string[]): Promise<void> {
  const { runs } = await api.get<{ runs: RunResult[] }>("/history")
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

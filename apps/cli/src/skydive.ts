// `manina skydive`: a task given to Skydive, ChatGPT's model that watches the phone's screen as video and says
// what to do on it. Followed here until it ends.

import type { Connection } from "@manina/client"
import { MAX_SKYDIVE_TEXT, type SkydiveEnd, type SkydiveEvent, type SkydiveList, type SkydiveProgress, type SkydiveSignIn, type SkydiveStarted } from "@manina/contracts"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"
import { screenNow, screenParagraph } from "./tasks.ts"

const USAGE = `manina skydive "TASK" [--phone P] [--most N]   Skydive does the task on the phone (--most: that many actions at most)
manina skydive send "TEXT" [--phone P]         say more to the session going on (--phone: the one on that phone)
manina skydive stop [--phone P]                stop it
manina skydive check                           whose ChatGPT sign-in a session would use, without starting one
    (it runs on a ChatGPT account: manina login openai-codex, or the Codex CLI's own sign-in)`

/** How each ending reads, and whether the command ends with 0. */
const ENDINGS: Record<SkydiveEnd["reason"], [ok: boolean, words: string]> = {
  finished: [true, "Skydive says the task is done"],
  idle: [true, "Skydive stopped acting (it does not always say when it is done: check the screen)"],
  nothing: [false, "Skydive did nothing: it may have taken the task for done already, or not understood it"],
  stopped: [false, "Stopped"],
  failed: [false, "Skydive failed"],
}

/** The session going on, on `phone` when one is named: there must be one and no more. */
async function going(api: Connection, phone?: string): Promise<SkydiveList["sessions"][number]> {
  const all = (await api.get<SkydiveList>("/skydive")).sessions
  const sessions = phone ? all.filter((session) => session.phone === phone) : all
  if (sessions.length === 0) throw new Error(phone && all.length ? `no Skydive session is going on on ${phone} (there is one on ${all.map((s) => s.phone).join(", ")})` : "no Skydive session is going on")
  if (sessions.length > 1) throw new Error(`${sessions.length} Skydive sessions are going on: say which with --phone (${sessions.map((s) => s.phone).join(", ")})`)
  return sessions[0]!
}

function line(event: SkydiveEvent): string | undefined {
  if (event.type === "ready") return "Skydive is watching the screen"
  if (event.type === "acting") return `${event.step}. ${event.label}`
  if (event.type === "done") return `   ${event.effect ? "done" : "sent; the screen showed no change"} (${(event.ms / 1000).toFixed(1)} s)`
  if (event.type === "refresh") return "   the screen moved on first: looking again"
  if (event.type === "notice") return `   ${event.text}`
  return undefined
}

export async function skydive(api: Connection, out: Output, args: string[]): Promise<number> {
  const a = parse(args, { phone: "value", most: "value" }, USAGE)
  const [first, ...more] = a.rest
  if (first === "check" && more.length === 0) {
    const { from } = await api.get<SkydiveSignIn>("/skydive/sign-in")
    out.print({ from }, from === "manina" ? "Skydive would run on the ChatGPT account Manina is signed in to (manina login openai-codex)." : "Skydive would run on the ChatGPT account the Codex CLI is signed in to on this computer (its sign-in is only read; `manina login openai-codex` gives Manina one of its own).")
    return 0
  }
  if (first === "stop" && more.length === 0) {
    const live = await going(api, a.value("phone"))
    const { stopped } = await api.post<{ stopped: boolean }>(`/skydive/${live.id}/stop`)
    out.print({ id: live.id, stopped }, stopped ? "Stopping the Skydive session." : "It had ended already.")
    return 0
  }
  if (first === "send") {
    if (more.length === 0) throw new UsageError(USAGE)
    const live = await going(api, a.value("phone"))
    const { taken } = await api.post<{ taken: boolean }>(`/skydive/${live.id}/message`, { text: more.join(" ") })
    if (!taken) return out.printFailed({ id: live.id, taken }, "It had ended already.")
    out.print({ id: live.id, taken }, "Sent.")
    return 0
  }
  const text = a.rest.join(" ").trim()
  if (!text) throw new UsageError(USAGE)
  if ([...text].length > MAX_SKYDIVE_TEXT) throw new UsageError(`the task is ${[...text].length} characters, and Skydive takes ${MAX_SKYDIVE_TEXT} at most`)
  const given = a.value("most")
  if (given !== undefined && !/^[1-9]\d{0,2}$/.test(given)) throw new UsageError(`--most takes a whole number from 1 to 500, not "${given}"\n${USAGE}`)
  const began = Date.now()
  const started = await api.post<SkydiveStarted>("/skydive", { text, phone: a.value("phone"), most: given === undefined ? undefined : Number(given) })
  out.say(`Skydive on ${started.phone} (Ctrl-C stops it)`)
  // Ctrl-C stops the session, and the command goes on to read how it ended.
  const stop = () => void api.post(`/skydive/${started.id}/stop`).catch(() => {})
  process.once("SIGINT", stop)
  const events: SkydiveEvent[] = []
  let end: SkydiveEnd | undefined
  try {
    for (let after = 0; !end; ) {
      const progress = await api.get<SkydiveProgress>(`/skydive/${started.id}?after=${after}&wait=20`)
      for (const event of progress.events) {
        // Where the pointer went, a drag's way and Skydive's marks are for a page to draw, not for the answer.
        if (event.type !== "move" && event.type !== "path" && event.type !== "drawing") events.push(event)
        const words = line(event)
        if (words) out.say(words)
      }
      after = progress.next
      end = progress.end
    }
  } finally {
    process.off("SIGINT", stop)
  }
  const [ok, words] = ENDINGS[end.reason]
  const seconds = Math.round((Date.now() - began) / 100) / 10
  const said = `${words}${end.error ? `: ${end.error}` : ""} — ${end.actions} action${end.actions === 1 ? "" : "s"} in ${seconds} s.`
  // How it ended comes with the screen's text, as a run's does: whether the task is done is read there.
  const seen = out.aside && end.reason !== "failed" ? await screenNow(api, started.phone) : undefined
  const data = { id: started.id, phone: started.phone, reason: end.reason, actions: end.actions, seconds, ...(end.error ? { error: end.error } : {}), ...(end.code ? { code: end.code } : {}), events, ...(seen ? { screen: seen.screen, picture: seen.picture } : {}) }
  if (ok) out.print(data, said + screenParagraph(seen))
  else out.fail(Object.assign(new Error(said + screenParagraph(seen)), end.code ? { code: end.code } : {}), data)
  return ok ? 0 : 1
}

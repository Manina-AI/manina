import { expect, test } from "bun:test"
import { ApiError, Client, readAct, run as runTask, Session, type Actor, type Device, type Planner } from "../src/index.ts"
import { png } from "./png.ts"

const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A keypad screen whose display grows a band per key, or another page altogether. */
const keypad = (keys: number) => png(540, 1170, (x, y) => (y < 48 ? 160 : y >= 210 && y < 210 + keys * 12 && x >= 60 && x <= 480 ? 40 : 176))
const otherPage = () => png(540, 1170, (x, y) => ((x >> 4) + (y >> 4)) % 2 === 0 ? 230 : 60)
/** Settings with its search bar, focused with a keyboard under it. */
const search = (focused: boolean) =>
  png(540, 1170, (x, y) => {
    if (x >= 28 && x <= 512 && y >= 130 && y <= 186) return focused ? (x < 34 || x > 506 || y < 136 || y > 180 ? 30 : 252) : 230
    if (focused && y >= 700) return ((x >> 5) + (y >> 5)) % 2 === 0 ? 245 : 75
    return y < 48 ? 160 : 176
  })

const device = (over: Partial<Device>): Device => ({
  name: "test phone",
  id: "test",
  source: "iphone",
  frame: async () => keypad(0),
  settle: async () => "still",
  tap: async () => {},
  press: async () => {},
  swipe: async () => {},
  back: async () => {},
  home: async () => {},
  type: async () => {},
  open: async () => {},
  ...over,
})

const chunkAnswer = (now: object) =>
  readAct({
    now,
    predict_eligible: true,
    predict_type: "SAME_SCREEN_CHUNK",
    chunk_actions: [
      { op: "TAP", point: { x: 150, y: 900 }, target: "5", confidence: 0.97 },
      { op: "TAP", point: { x: 400, y: 800 }, target: "×", confidence: 0.97 },
    ],
    commit_guard: { blocked: false },
  })

test("SAME_SCREEN_CHUNK: an answer the run made otherwise (Home for \"Press Home\") arms no chunk, so chunk_actions[0] is never tapped in place of `now`", async () => {
  const did: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () => {
      calls++
      if (calls === 1) return chunkAnswer({ op: "TAP", op_prob: 0.98, step: "step 1", step_text: "Press Home", point: { x: 270, y: 1100 }, present_prob: 0.99 })
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const res = await run({ actor }, device({ tap: async (x, y) => void did.push(`tap ${x},${y}`), home: async () => void did.push("home") }), {
    goal: "Go home",
    steps: "1. Press Home\n2. Tap Settings",
    mode: "auto",
    maxSteps: 4,
  })
  expect(did[0]).toBe("home")
  // The chunk was for the screen a tap at (270, 1100) would leave: nothing of it is tapped, the actor is asked again.
  expect(did).not.toContain("tap 150,900")
  expect(calls).toBeGreaterThanOrEqual(2)
  expect(res.steps[1]?.op).not.toBe("TAP")
})

test("SAME_SCREEN_CHUNK: no chunk tap once `now` led to another page", async () => {
  let page = false
  const did: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () =>
      ++calls === 1
        ? chunkAnswer({ op: "TAP", op_prob: 0.98, step: "step 1", step_text: "Tap 1", point: { x: 60, y: 820 }, present_prob: 0.99, target: "1" })
        : readAct({ op: "DONE", op_prob: 0.99, step: "done" }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  await run({ actor }, device({ frame: async () => (page ? otherPage() : keypad(0)), tap: async (x, y) => void (did.push(`${x},${y}`), (page = true)) }), {
    goal: "keys",
    steps: "1. Tap 1\n2. Tap 5\n3. Tap ×",
    mode: "auto",
    maxSteps: 4,
  })
  expect(did[0]).toBe("60,820")
  expect(did).not.toContain("150,900")
  expect(calls).toBe(2)
})

test("FOCUS_THEN_TYPE: the screen changing after the focus and before the type drops the prediction (nothing typed into the new page)", async () => {
  // Tap the search bar: the first picture after it shows the bar focused with its keyboard (the prediction verifies
  // on it), then another page comes over it before the type is made.
  let after = -1
  const did: string[] = []
  const notes: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () => {
      calls++
      if (calls === 1)
        return readAct({
          now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap the search bar", box: [28, 130, 512, 186], point: { x: 270, y: 158 }, present_prob: 0.99 },
          predict_eligible: true,
          predict_type: "FOCUS_THEN_TYPE",
          predict_next: { op: "TYPE", kind: "FOCUS_THEN_TYPE", text: "WLAN", guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true } },
        })
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const planner: Planner = { id: "manina", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : '1. Tap the search bar\n2. Type "WLAN"') }
  const res = await run({ actor, planner }, device({
    source: "adb",
    frame: async () => (after < 0 ? search(false) : after++ === 0 ? search(true) : otherPage()),
    tap: async (x, y) => void (did.push(`tap ${x} ${y}`), (after = 0)),
    type: async (text) => void did.push(`type ${text}`),
  }), { goal: "Search for WLAN", mode: "auto", maxSteps: 6, onEvent: (e) => void (e.type === "note" && notes.push(e.text)) })
  expect(did).toEqual(["tap 270 158"])
  expect(notes.some((n) => /moved after the prediction was verified, before TYPE/.test(n))).toBe(true)
  expect(res.steps.some((s) => s.op === "TYPE")).toBe(false)
  // The actor was asked about the new page.
  expect(calls).toBe(2)
})

test("a plan of keys done in order sends act-predict the due key with the keys after it (up to 8); an actor not on act-predict, only the due one", async () => {
  const sent: string[] = []
  let predicts = true
  const actor: Actor = {
    id: "manina",
    get predicts() {
      return predicts
    },
    act: async ({ plan }) => (sent.push(plan), readAct({ op: "DONE", op_prob: 0.99, step: "done" })),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const steps = Array.from("1234567890", (k) => `Tap "${k}"`).join("\n")
  await run({ actor }, device({}), { goal: "keys", steps, mode: "auto", maxSteps: 2 })
  expect(sent[0]).toBe(Array.from("12345678", (k, i) => `${i + 1}. Tap "${k}"`).join("\n"))
  predicts = false
  sent.length = 0
  await run({ actor }, device({}), { goal: "keys", steps, mode: "auto", maxSteps: 2 })
  expect(sent[0]).toBe('1. Tap "1"')
})

test("SEMANTIC_TARGET_PREFETCH: a target not in the screen's text is found by Manina's locate on the new screen and tapped there", async () => {
  let page = false
  const did: string[] = []
  const located: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () =>
      ++calls === 1
        ? readAct({
            now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap General", point: { x: 270, y: 600 }, present_prob: 0.99, target: "General" },
            predict_eligible: true,
            predict_type: "SEMANTIC_TARGET_PREFETCH",
            predict_next: { op: "SEMANTIC_LOCATE", kind: "SEMANTIC_TARGET_PREFETCH", next_op: "TAP", target_query: "About" },
          })
        : readAct({ op: "DONE", op_prob: 0.99, step: "done" }),
    locate: async ({ text }) => (located.push(text), { point: { x: 120, y: 300 }, on_screen: true, present_prob: 0.95 }),
  }
  await run({ actor }, device({ frame: async () => (page ? otherPage() : keypad(0)), tap: async (x, y) => void (did.push(`${x},${y}`), (page = true)) }), {
    goal: "About",
    steps: "1. Tap General\n2. Tap About",
    mode: "auto",
    maxSteps: 4,
  })
  expect(located).toContain("About")
  expect(did.slice(0, 2)).toEqual(["270,600", "120,300"])
  expect(calls).toBe(2)
})

test("adaptive mode asks the actor directly when a prefetched target is absent", async () => {
  let page = false
  const events: string[] = []
  const actor: Actor = {
    id: "manina",
    adaptive: true,
    act: async () => {
      events.push("act")
      return page ? readAct({ op: "DONE", op_prob: 0.99, step: "done" }) : readAct({
        now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap General", point: { x: 270, y: 600 }, present_prob: 0.99 },
        predict_eligible: true,
        predict_type: "SEMANTIC_TARGET_PREFETCH",
        predict_next: { op: "SEMANTIC_LOCATE", kind: "SEMANTIC_TARGET_PREFETCH", next_op: "TAP", target_query: "About" },
      })
    },
    locate: async () => (events.push("locate"), { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  await run({ actor }, device({ frame: async () => page ? otherPage() : keypad(0), tap: async () => { events.push("tap"); page = true } }), {
    goal: "About", steps: "1. Tap General\n2. Tap About", mode: "auto", maxSteps: 4,
  })
  expect(events).toEqual(["act", "tap", "act"])
})

test("409 api_key_spend_limit_exceeded on act-predict falls back to /act; refused there too, it says the key's spend limit, not the planner's day", async () => {
  const paths: string[] = []
  let actRefuses = false
  const srv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const u = new URL(req.url)
      paths.push(u.pathname)
      const spent = Response.json({ error: { code: "api_key_spend_limit_exceeded", message: "spend limit" } }, { status: 409 })
      if (u.pathname === "/api/playground/act-predict") return spent
      if (u.pathname === "/api/playground/act")
        return actRefuses ? spent : Response.json({ id: "act_1", op: "BACK", op_prob: 0.94, step: "step 1", latency_ms: 5 })
      return new Response("not found", { status: 404 })
    },
  })
  const previous = process.env.MANINA_ACT_PREDICT
  try {
    process.env.MANINA_ACT_PREDICT = "1"
    const api = `http://127.0.0.1:${srv.port}`
    expect((await new Client(Session.fake(api)).act("Back", "aGVsbG8=", "1. Go back", "", "run-409")).op).toBe("BACK")
    expect(paths).toEqual(["/api/playground/act-predict", "/api/playground/act"])
    actRefuses = true
    const error = await new Client(Session.fake(api)).act("Back", "aGVsbG8=", "1. Go back", "", "run-409").catch((e) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(409)
    expect(error.message).toContain("spend limit")
    expect(error.message).not.toContain("2,000")
  } finally {
    if (previous === undefined) delete process.env.MANINA_ACT_PREDICT
    else process.env.MANINA_ACT_PREDICT = previous
    srv.stop(true)
  }
})

test("own steps: a FOCUS_THEN_TYPE that typed the last line ends in the check, not a second act-predict with that line cut from done_steps", async () => {
  let focused = false
  let typed = false
  const did: string[] = []
  const asked: number[][] = []
  const checks: string[] = []
  const actor: Actor = {
    id: "manina",
    takesDone: true,
    predicts: true,
    act: async ({ done }) => {
      asked.push(done ?? [])
      return asked.length === 1
        ? readAct({
            now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap the search bar", box: [28, 130, 512, 186], point: { x: 270, y: 158 }, present_prob: 0.99 },
            predict_eligible: true,
            predict_type: "FOCUS_THEN_TYPE",
            predict_next: { op: "TYPE", kind: "FOCUS_THEN_TYPE", text: "WLAN", guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true } },
          })
        : // Before the fix: asked again with done_steps [1], it typed "WLAN" a second time ("BatteryBattery" on our test phone).
          readAct({ op: "TYPE", op_prob: 0.9, step: "step 2", step_text: 'Type "WLAN"', value: "WLAN" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const planner: Planner = { id: "manina", sees: true, plan: async ({ ask }) => (checks.push(ask.kind), ask.kind === "check" ? "DONE" : "") }
  const res = await run({ actor, planner }, device({
    source: "adb",
    // The text in the field changes the screen, as it does on a phone.
    frame: async () => (typed ? keypad(3) : search(focused)),
    tap: async (x, y) => void (did.push(`tap ${x} ${y}`), (focused = true)),
    type: async (text) => void (did.push(`type ${text}`), (typed = true)),
  }), { goal: "Search for WLAN", steps: '1. Tap the search bar\n2. Type "WLAN"', mode: "auto", maxSteps: 6 })
  expect(res.status).toBe("done")
  expect(did).toEqual(["tap 270 158", "type WLAN"])
  expect(asked).toEqual([[]])
  expect(checks).toContain("check")
})

const title = (text: string, top = 0.08, left = 0.4, right = 0.6) => ({ text, top, left, right, bottom: top + 0.022 })
const noTarget = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })
const complete = () => readAct({ op: "DONE", step: "done", op_prob: 1, done_verified_prob: 1 })

async function searchRun(ink: number, verdict: string, extra = "", fallback: false | "fresh" | "wait" = false) {
  let focused = false, writes = 0, calls = 0, checks = 0
  const actor: Actor = {
    id: "manina", adaptive: true, predicts: true, takesDone: true, locate: noTarget,
    act: async () => {
      calls++
      if (calls === 1) return readAct({
        now: { op: "TAP", op_prob: 1, step: "step 1", step_text: "Tap the search bar", point: { x: 270, y: 158 }, present_prob: 1 },
        predict_eligible: !fallback, predict_type: "FOCUS_THEN_TYPE",
        predict_next: { op: "TYPE", kind: "FOCUS_THEN_TYPE", text: "NFC", guard: { prev_box: [28, 130, 512, 186] } },
      })
      if (fallback === "wait" && calls === 2) return readAct({ op: "WAIT", step: "step 1", op_prob: 1 })
      if (fallback && calls === (fallback === "wait" ? 3 : 2)) {
        return readAct({ op: "TYPE", step: "step 1", step_text: 'Type "NFC"', text: "NFC", op_prob: 1 })
      }
      return complete()
    },
  }
  const planner: Planner = {
    id: "manina", sees: true,
    plan: async ({ ask }) => ask.kind === "check" ? (checks++, verdict) : '1. Tap the search bar\n2. Type "NFC"' + extra,
  }
  const filled = png(540, 1170, (x, y) => {
    if (y >= 700) return ((x >> 5) + (y >> 5)) % 2 ? 245 : 75
    if (y >= 130 && y <= 186) return x >= 80 && x < 160 && y >= 143 && y < 170 && x % 8 < 3 ? ink : 250
    return 176
  })
  const result = await run({ actor, planner }, device({
    source: "adb",
    frame: async () => writes ? otherPage() : focused ? filled : search(false),
    texts: async () => [writes ? title("NFC settings", 0.27) : title("NFC", 0.122, 0.15, 0.29)],
    tap: async () => { focused = true },
    type: async () => { writes++ },
  }), { goal: 'Search for "NFC" and stop with the search results visible.', mode: "auto", maxSteps: 5 })
  return { status: result.status, writes, calls, checks, ops: result.steps.map(s => s.op) }
}

test("a predicted TYPE already in the field is checked without a second write", async () => {
  expect(await searchRun(20, "DONE")).toMatchObject({ writes: 0, calls: 1, checks: 1, status: "done", ops: ["TAP", "CHECK"] })
})

test("a fresh actor TYPE after tapping the search field also checks existing text", async () => {
  expect(await searchRun(20, "DONE", "", "fresh")).toMatchObject({ writes: 0, calls: 2, checks: 1, status: "done" })
})

test("waiting for search results preserves the focus check", async () => {
  expect(await searchRun(20, "DONE", "", "wait")).toMatchObject({ writes: 0, calls: 3, checks: 1, status: "done" })
})

test("a gray hint is typed over, then a visual model judges the result without another actor call", async () => {
  expect(await searchRun(160, "DONE")).toMatchObject({ writes: 1, calls: 1, checks: 1, status: "done" })
  const refused = await searchRun(160, "NEEDS: No matching results")
  expect(refused.calls).toBe(1)
  expect(refused.status).not.toBe("done")
  expect((await searchRun(160, "DONE", '\n3. Type "more"')).calls).toBeGreaterThan(1)
})

test("a confident model DONE on a parent row cannot verify the requested child", async () => {
  const actor: Actor = { id: "manina", act: async () => complete(), locate: noTarget }
  for (const child of [false, true]) {
    const result = await run({ actor }, device({
      texts: async () => child ? [title("About")] : [title("General"), title("About", 0.25)],
    }), { goal: "Open General, then open About.", mode: "auto", maxSteps: 3 })
    expect(result.status).toBe(child ? "done" : "needs")
  }
})

test("a tour advances on titles, including repeated returns, and asks for just the next visit", async () => {
  const lines = ["Tap General", "Tap About", "Go back to General", "Tap AirDrop", "Go back to General", "Tap Keyboard"]
  const screens = ["Settings", "General", "About", "General", "AirDrop", "General", "Keyboard"]
  const asked: string[] = []
  let at = 0
  const actor: Actor = {
    id: "manina", takesDone: true, locate: noTarget,
    act: async ({ plan }) => {
      asked.push(plan)
      return readAct({ op: "TAP", step: "step 1", op_prob: 1, point: { x: 120, y: 300 + 50 * at }, present_prob: 1 })
    },
  }
  const planner: Planner = { id: "manina", sees: true, plan: async () => "DONE" }
  const result = await run({ actor, planner }, device({
    frame: async () => at % 2 ? otherPage() : keypad(at),
    texts: async () => [title(screens[at]!)],
    tap: async () => { at++ },
  }), { goal: "In Settings, check About and AirDrop, then finish on the Keyboard page.", steps: lines.join("\n"), mode: "auto", maxSteps: 9 })
  expect(asked).toEqual(lines.map(line => "1. " + line))
  expect(result.status).toBe("done")
})

test("a model tap on an already visited sibling is rejected before the device sees it", async () => {
  const screens = ["General", "About", "General", "Keyboard"]
  let taps = 0
  let calls = 0
  const actor: Actor = {
    id: "manina", locate: noTarget,
    act: async () => readAct({
      op: "TAP", step: "step 1", op_prob: 1,
      point: { x: 120, y: [590, 85, 590, 775][calls++]! }, present_prob: 1,
    }),
  }
  const planner: Planner = { id: "manina", sees: true, plan: async () => "DONE" }
  const result = await run({ actor, planner }, device({
    frame: async () => taps % 2 ? otherPage() : keypad(taps),
    texts: async () => [title(screens[taps]!), title("About", 0.49, 0.1, 0.3)],
    tap: async () => { taps++ },
  }), { goal: "In Settings, visit About and Keyboard.", steps: "Tap About\nGo back to General\nTap Keyboard", mode: "auto", maxSteps: 7 })
  expect(result.steps[2]?.op).toBe("CHECK")
  expect(taps).toBe(3)
  expect(result.status).toBe("done")
})

test("a visual verdict cannot skip a requested visit, even on the correct last page", async () => {
  const actor: Actor = { id: "manina", act: async () => complete(), locate: noTarget }
  const planner: Planner = { id: "manina", sees: true, plan: async () => "DONE" }
  const result = await run({ actor, planner }, device({ texts: async () => [title("Keyboard"), title("About", 0.4)] }),
    { goal: "In Settings, check About and AirDrop, then finish on the Keyboard page.", steps: "Tap Keyboard", mode: "auto", maxSteps: 3 })
  expect(result.status).toBe("needs")
})

test("a predicted row is rechecked on the aiming frame and never clicked after it moves", async () => {
  for (const touching of [false, true]) for (const moved of [false, true]) {
    let aiming = false, taps = 0, checks = 0, calls = 0, reads = 0
    const actor: Actor = {
      id: "manina", locate: noTarget,
      act: async () => ++calls > 1 ? complete() : readAct({
        now: { op: "TAP", op_prob: 1, step: "step 1", point: { x: 200, y: 410 }, present_prob: 1 },
        predict_eligible: true, predict_type: "SAME_SCREEN_CHUNK",
        chunk_actions: [{ op: "TAP", point: { x: 200, y: 655 }, target: "Battery Health", confidence: 0.99 }],
      }),
    }
    const result = await run({ actor }, device({
      touching,
      frame: async () => keypad(taps),
      texts: async () => {
        // The digitizer checks a fresh frame without moving the pointer to the row.
        const rechecking = touching ? taps === 1 && ++reads > 1 : aiming
        return [title("Battery Health", rechecking && moved ? 0.83 : 0.55, 0.1, 0.53)]
      },
      tap: async () => { taps++ },
      tapConfirmed: async (x, y, _size, _signal, verify) => {
        aiming = true
        checks++
        await verify!(keypad(taps), [x, y])
        taps++
      },
    }), { goal: "Show battery details", steps: "Tap Details\nTap Battery Health", mode: "auto", maxSteps: 4 })
    expect(checks).toBe(touching ? 0 : 1)
    expect(taps).toBe(moved ? 1 : 2)
    expect(result.steps[1]?.op).toBe(moved ? "CHECK" : "TAP")
    expect(calls).toBe(2)
  }
})

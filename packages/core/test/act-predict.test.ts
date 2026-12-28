import { afterAll, beforeAll, expect, test } from "bun:test"
import { gunzipSync } from "node:zlib"
import {
  checkCommitSafetyBoundary,
  Client,
  dhash64Roi,
  DRAG_DWELL_MS,
  DRAG_HOLD_MS,
  hamming64,
  hasUnexpectedCenterAlert,
  IPhone,
  isMacroJiggle,
  keepModelSocket,
  maninaBrain,
  playing,
  readAct,
  regionMeanAbsDiff,
  run as runTask,
  Session,
  verifyPrediction,
  type Actor,
  type Device,
  type Gray,
  type Planner,
} from "../src/index.ts"
import { modelSocket } from "../src/manina/socket.ts"
import { makeShot } from "../src/shot.ts"
import { png } from "./png.ts"

const previous = process.env.MANINA_ACT_PREDICT
beforeAll(() => {
  process.env.MANINA_ACT_PREDICT = "1"
})
afterAll(() => {
  if (previous === undefined) delete process.env.MANINA_ACT_PREDICT
  else process.env.MANINA_ACT_PREDICT = previous
})

const run: typeof runTask = (brain, device, options) =>
  runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** Synthetic 540x1170 phone screen with an optional focused search bar & keyboard, or a centered modal alert. */
function makeScreenPng(opts: {
  focused?: boolean
  keyboard?: boolean
  centerAlert?: boolean
  dimBackdrop?: boolean
  digitBand?: number
  navTransition?: boolean
} = {}): Uint8Array {
  return png(540, 1170, (x, y) => {
    let v = opts.navTransition ? ((x + y) % 19 < 9 ? 195 : 150) : 176
    // Top status bar
    if (y < 48) v = 160
    // Search input box [28, 130, 512, 186]
    if (x >= 28 && x <= 512 && y >= 130 && y <= 186) {
      const border = x < 34 || x > 506 || y < 136 || y > 180
      v = opts.focused ? (border ? 30 : 252) : border ? 140 : 230
    }
    // Calculator / keypad display strip that shifts slightly per digit
    if (opts.digitBand && y >= 210 && y < 210 + opts.digitBand * 12 && x >= 60 && x <= 480) {
      v = 40
    }
    // Bottom 40% keyboard zone (y >= 700)
    if (opts.keyboard && y >= 700) {
      const keyCell = ((x >> 5) + (y >> 5)) % 2 === 0
      v = keyCell ? 245 : 75
    }
    if (opts.dimBackdrop) {
      v = Math.max(20, Math.round(v * 0.45))
    }
    // Centered bright modal alert card (rows 22..37, cols 5..30 on 36x64 grid => x ~ 85..455, y ~ 410..685)
    if (opts.centerAlert && x >= 85 && x <= 455 && y >= 410 && y <= 685) {
      v = y >= 615 && x >= 265 && x <= 275 ? 160 : 246
    }
    return v
  })
}

test("opting in advertises prediction and chunking and requests single-finger actions", async () => {
  const seen: { path: string; caps: string | null; encoding: string | null; body: any }[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      const encoding = req.headers.get("content-encoding")
      const raw = new Uint8Array(await req.arrayBuffer())
      const text = encoding === "gzip" ? gunzipSync(raw).toString("utf8") : Buffer.from(raw).toString("utf8")
      const body = text ? JSON.parse(text) : null
      seen.push({ path, caps: req.headers.get("x-manina-capabilities"), encoding, body })
      return Response.json(
        {
          id: "actp_0123456789abcdef",
          now: {
            op: "TAP",
            op_prob: 0.96,
            step: "step 1",
            step_prob: 0.95,
            step_text: "Tap the search bar",
            box: [28, 130, 512, 186],
            point: { x: 270, y: 158 },
            present_prob: 0.98,
            confidence: 0.96,
            target: "Search",
          },
          predict_eligible: true,
          predict_type: "FOCUS_THEN_TYPE",
          predict_prob: 0.93,
          chunk_actions: [],
          predict_next: {
            op: "TYPE",
            kind: "FOCUS_THEN_TYPE",
            text: "Bluetooth",
            guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true },
          },
          commit_guard: { blocked: false, matched_category: null },
          latency_ms: 140,
          balanceMicroUsd: 900_000,
          freeCreditMicroUsd: 0,
        },
        { headers: { "X-Manina-Accept-Encoding": "gzip" } },
      )
    },
  })
  try {
    const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))
    const first = await client.act("Search Bluetooth", "img1", '1. Tap the search bar\n2. Type "Bluetooth"', "", "run-p1")
    expect(seen[0]).toMatchObject({
      path: "/api/playground/act-predict",
      caps: "gestures, act-v2, predict-v1, chunk-1f, goal-only-no-step-text",
      encoding: null,
      body: { goal: "Search Bluetooth", touch_mode: "single", run_id: "run-p1" },
    })
    expect(first.op).toBe("TAP")
    expect(first.point).toEqual({ x: 270, y: 158 })
    expect(first.prediction?.predictEligible).toBe(true)
    expect(first.prediction?.predictType).toBe("FOCUS_THEN_TYPE")
    expect(first.prediction?.predictNext?.text).toBe("Bluetooth")

    // Second request uses Content-Encoding: gzip after X-Manina-Accept-Encoding: gzip was advertised.
    const second = await client.act("Search Bluetooth", "img2".repeat(500), '1. Tap the search bar\n2. Type "Bluetooth"', "", "run-p1")
    expect(seen[1]?.path).toBe("/api/playground/act-predict")
    expect(seen[1]?.encoding).toBe("gzip")
    expect(seen[1]?.body.image).toBe("img2".repeat(500))
    expect(second.op).toBe("TAP")
  } finally {
    server.stop(true)
  }
})

test("404, 405, 501, and gzip 415 fall back seamlessly without errors and remember per origin", async () => {
  for (const status of [404, 405, 501]) {
    const paths: string[] = []
    const legacy = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname
        paths.push(path)
        if (path === "/api/playground/act-predict") {
          return Response.json({ error: { code: "not_found" } }, { status })
        }
        return Response.json({ id: "act_abcdef0123456789", op: "BACK", op_prob: 0.91, step: "step 1", latency_ms: 8 })
      },
    })
    try {
      const client = new Client(Session.fake(`http://127.0.0.1:${legacy.port}`))
      const a1 = await client.act("Go back", "img", "1. Go back", "", "run-old")
      const a2 = await client.act("Go back", "img", "1. Go back", "", "run-old")
      expect([a1.op, a2.op]).toEqual(["BACK", "BACK"])
      // First call probed /act-predict once and fell back to /act; second call went straight to /act!
      expect(paths).toEqual(["/api/playground/act-predict", "/api/playground/act", "/api/playground/act"])
    } finally {
      legacy.stop(true)
    }
  }

  // Intermediary advertising X-Manina-Accept-Encoding: gzip on plaintext but refusing Content-Encoding: gzip with 415.
  const encodings: (string | null)[] = []
  const middlebox = Bun.serve({
    port: 0,
    fetch(req) {
      const enc = req.headers.get("content-encoding")
      encodings.push(enc)
      if (enc === "gzip") return new Response("", { status: 415 })
      return Response.json(
        { now: { op: "BACK", op_prob: 0.92, step: "step 1" }, predict_eligible: false, latency_ms: 6 },
        { headers: { "X-Manina-Accept-Encoding": "gzip" } },
      )
    },
  })
  try {
    const client = new Client(Session.fake(`http://127.0.0.1:${middlebox.port}`))
    expect((await client.act("g", "img", "1. Back", "", "r1")).op).toBe("BACK")
    expect((await client.act("g", "img", "1. Back", "", "r1")).op).toBe("BACK")
    expect((await client.act("g", "img", "1. Back", "", "r1")).op).toBe("BACK")
    // Call 1: plaintext -> Call 2: tries gzip (415) & retries plaintext -> Call 3: stays plaintext without repeating 415.
    expect(encodings).toEqual([null, "gzip", null, null])
  } finally {
    middlebox.stop(true)
  }
})

test("WebSocket multiplexes act_predict frames, and falls back to act on older sockets answering unknown_type", async () => {
  const frames: string[] = []
  let legacyWs = false
  const wsServer = Bun.serve({
    port: 0,
    fetch(req, s) {
      if (new URL(req.url).pathname === "/api/playground/ws") return s.upgrade(req) ? undefined : new Response("", { status: 400 })
      return Response.json({ now: { op: "BACK", op_prob: 0.9, step: "step 1" }, predict_eligible: false })
    },
    websocket: {
      message(ws, data) {
        const msg = JSON.parse(String(data))
        frames.push(msg.type)
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ id: msg.id, type: "auth", ok: true, status: 200, body: { authenticated: true } }))
          return
        }
        if (legacyWs && msg.type === "act_predict") {
          ws.send(JSON.stringify({ id: msg.id, ok: false, status: 400, body: { error: { code: "unknown_type" } } }))
          return
        }
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            status: 200,
            body: { id: "actp_1111222233334444", now: { op: "BACK", op_prob: 0.94, step: "step 1" }, predict_eligible: false },
          }),
        )
      },
    },
  })
  try {
    keepModelSocket(true)
    const origin = `http://127.0.0.1:${wsServer.port}`
    const client = new Client(Session.fake(origin))
    client.warm()
    for (const end = Date.now() + 5000; !modelSocket(origin)?.ready && Date.now() < end; ) await Bun.sleep(10)
    expect(modelSocket(origin)?.ready).toBe(true)

    expect((await client.act("g", "img", "1. Back", "", "r-ws")).op).toBe("BACK")
    expect(frames).toContain("act_predict")

    // Simulate an older WebSocket endpoint that rejects act_predict with unknown_type.
    frames.length = 0
    legacyWs = true
    expect((await client.act("g", "img", "1. Back", "", "r-ws")).op).toBe("BACK")
    expect((await client.act("g", "img", "1. Back", "", "r-ws")).op).toBe("BACK")
    expect(frames).toEqual(["act_predict", "act", "act"])
  } finally {
    keepModelSocket(false)
    wsServer.stop(true)
  }
})

test("< 2 ms pure-CPU 36x64 prediction verifier: FOCUS_THEN_TYPE, SAME_SCREEN_CHUNK, MODAL_CLOSE_CHAIN, SEMANTIC_TARGET_PREFETCH & commit safety", async () => {
  const shotIdle = await makeShot(makeScreenPng())
  const shotFocused = await makeShot(makeScreenPng({ focused: true, keyboard: true }))
  const shotAlertBright = await makeShot(makeScreenPng({ focused: true, keyboard: true, centerAlert: true }))
  const shotAlertDimmed = await makeShot(makeScreenPng({ centerAlert: true, dimBackdrop: true }))
  const shotTransitioned = await makeShot(makeScreenPng({ navTransition: true }))

  expect(hasUnexpectedCenterAlert(shotIdle, shotFocused)).toBe(false)
  expect(hasUnexpectedCenterAlert(shotIdle, shotAlertBright)).toBe(true)
  expect(hasUnexpectedCenterAlert(shotIdle, shotAlertDimmed)).toBe(true)
  expect(regionMeanAbsDiff(shotIdle, shotFocused)).toBeGreaterThanOrEqual(3.0)
  expect(regionMeanAbsDiff(shotIdle, shotFocused, [28, 130, 512, 186])).toBeGreaterThanOrEqual(1.8)
  expect(hamming64(dhash64Roi(shotIdle, "full"), dhash64Roi(shotIdle, "full"))).toBe(0)

  // Commit safety boundary blocks send, payment, purchase, order, transfer, delete, confirm/submit, and permissions.
  for (const unsafe of ["Send", "Pay Now", "Place Order", "立即支付", "确认转账", "提交订单", "彻底删除", "确认提交", "Allow Paste", "允许粘贴"]) {
    const gate = checkCommitSafetyBoundary({ nowOp: "TAP", predOp: "TAP", predTarget: unsafe, activeStepText: `Tap ${unsafe}` })
    expect(gate.blocked).toBe(true)
  }
  expect(checkCommitSafetyBoundary({ nowOp: "TAP", nowTarget: "Search", predOp: "TYPE", activeStepText: "Tap the search bar" }).blocked).toBe(false)

  // 1. FOCUS_THEN_TYPE: passes in < 2 ms when keyboard/focus appears; aborts when unchanged or center alert appears.
  const focusResp = {
    now: { op: "TAP", op_prob: 0.96, step: "step 1", step_text: "Tap the search bar", box: [28, 130, 512, 186], target: "Search" },
    predict_eligible: true,
    predict_type: "FOCUS_THEN_TYPE",
    predict_next: { op: "TYPE", text: "Wi-Fi", guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true } },
    commit_guard: { blocked: false },
  }
  // Warm once so JIT compilation is not counted, then verify < 2 ms budget.
  verifyPrediction(shotIdle, shotFocused, focusResp)
  const hitFocus = verifyPrediction(shotIdle, shotFocused, focusResp)
  expect(hitFocus.verified).toBe(true)
  expect(hitFocus.reason).toBe("verified_focus_then_type")
  expect(hitFocus.resolvedAction?.op).toBe("TYPE")
  expect(hitFocus.resolvedAction?.text).toBe("Wi-Fi")
  expect(hitFocus.elapsedMs).toBeLessThan(2.0)

  const abortUnfocused = verifyPrediction(shotIdle, shotIdle, focusResp)
  expect(abortUnfocused.verified).toBe(false)
  expect(abortUnfocused.speculativeAbort).toBe(true)
  expect(abortUnfocused.reason).toBe("speculative_abort_focus_or_keyboard_unchanged")

  const abortAlert = verifyPrediction(shotIdle, shotAlertBright, focusResp)
  expect(abortAlert.verified).toBe(false)
  expect(abortAlert.speculativeAbort).toBe(true)
  expect(abortAlert.reason).toBe("speculative_abort_unexpected_center_alert")

  // 2. SAME_SCREEN_CHUNK: passes on clean keypad transition, aborts on center alert or commit target.
  const chunkResp = {
    now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap 1", target: "1" },
    predict_eligible: true,
    predict_type: "SAME_SCREEN_CHUNK",
    chunk_actions: [{ op: "TAP", box: [240, 820, 320, 900], point: { x: 280, y: 860 }, target: "2", confidence: 0.96 }],
  }
  const hitChunk = verifyPrediction(shotIdle, await makeShot(makeScreenPng({ digitBand: 1 })), chunkResp)
  expect(hitChunk.verified).toBe(true)
  expect(hitChunk.reason).toBe("verified_same_screen_chunk")
  expect(hitChunk.resolvedAction?.point).toEqual({ x: 280, y: 860 })
  expect(hitChunk.elapsedMs).toBeLessThan(2.0)

  const blockedChunk = verifyPrediction(shotIdle, shotIdle, {
    ...chunkResp,
    chunk_actions: [{ op: "TAP", point: { x: 280, y: 860 }, target: "Pay Now", confidence: 0.96 }],
  })
  expect(blockedChunk.verified).toBe(false)
  expect(blockedChunk.reason).toContain("commit_guard_blocked:")

  // 3. MODAL_CLOSE_CHAIN: passes once clear/modal region changes, aborts when frozen.
  const modalResp = {
    now: { op: "TAP", op_prob: 0.95, step: "step 1", step_text: "Tap clear", box: [470, 140, 505, 175] },
    predict_eligible: true,
    predict_type: "MODAL_CLOSE_CHAIN",
    predict_next: { op: "TYPE", text: "Battery", guard: { prev_box: [28, 130, 512, 186] } },
  }
  expect(verifyPrediction(shotFocused, shotIdle, modalResp).verified).toBe(true)
  expect(verifyPrediction(shotIdle, shotIdle, modalResp).verified).toBe(false)

  // 4. SEMANTIC_TARGET_PREFETCH: resolves via < 2 ms UI tree or fast locate callback after page transition.
  const prefetchResp = {
    now: { op: "TAP", op_prob: 0.94, step: "step 1", step_text: "Tap General" },
    predict_eligible: true,
    predict_type: "SEMANTIC_TARGET_PREFETCH",
    predict_next: { op: "SEMANTIC_LOCATE", next_op: "TAP", target_query: "About" },
  }
  const hitTree = verifyPrediction(shotIdle, shotTransitioned, prefetchResp, {
    uiTreeT1: { elements: [{ label: "About", box: [40, 220, 500, 280] }] },
  })
  expect(hitTree.verified).toBe(true)
  expect(hitTree.reason).toBe("verified_semantic_prefetch_ui_tree")
  expect(hitTree.resolvedAction?.point).toEqual({ x: 270, y: 250 })
  expect(hitTree.elapsedMs).toBeLessThan(2.0)
})

test("end-to-end run: calculator SAME_SCREEN_CHUNK executes 5 keys in 1 cloud call and aborts safely on unexpected popup", async () => {
  // Run 1: clean calculator sequence 1, 2, +, 3, = -> 1 act-predict call instead of 5!
  let digits = 0
  const did: string[] = []
  const keypadFlags: boolean[] = []
  const device: Device = {
    name: "test phone",
    id: "calc-phone",
    source: "iphone",
    frame: async () => makeScreenPng({ digitBand: digits }),
    settle: async (_most, _sig, keypad) => {
      keypadFlags.push(Boolean(keypad))
      return "still"
    },
    tap: async (x, y) => {
      did.push(`tap ${x} ${y}`)
      digits++
    },
    press: async () => {},
    swipe: async () => {},
    back: async () => {},
    home: async () => {},
    type: async () => {},
    open: async () => {},
  }

  let actCalls = 0
  let locateCalls = 0
  const actor: Actor = {
    id: "manina",
    takesDone: true,
    act: async () => {
      actCalls++
      if (actCalls === 1) {
        return readAct({
          id: "actp_aaaa1111bbbb2222",
          now: {
            op: "TAP",
            op_prob: 0.98,
            step: "step 1",
            step_text: "Tap 1",
            point: { x: 110, y: 820 },
            present_prob: 0.99,
            confidence: 0.98,
            target: "1",
          },
          predict_eligible: true,
          predict_type: "SAME_SCREEN_CHUNK",
          chunk_actions: [
            { op: "TAP", point: { x: 240, y: 820 }, target: "2", confidence: 0.98 },
            { op: "TAP", point: { x: 430, y: 820 }, target: "+", confidence: 0.98 },
            { op: "TAP", point: { x: 360, y: 820 }, target: "3", confidence: 0.98 },
            { op: "TAP", point: { x: 430, y: 950 }, target: "=", confidence: 0.98 },
          ],
          commit_guard: { blocked: false },
          balanceMicroUsd: 800_000,
          freeCreditMicroUsd: 0,
        })
      }
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => (locateCalls++, { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
    locateMany: async () => (locateCalls++, undefined),
  }
  const planner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask }) => (ask.kind === "check" ? "DONE: 15" : "1. Tap 1, 2, +, 3, ="),
  }

  const res = await runTask({ actor, planner }, device, { goal: "Work out 12 + 3", mode: "auto", maxSteps: 10 })
  expect(res.status).toBe("done")
  expect(res.text).toBe("15")
  expect(did).toEqual(["tap 110 820", "tap 240 820", "tap 430 820", "tap 360 820", "tap 430 950"])
  // All 5 keys tapped from 1 act-predict call, with 0 redundant locateAhead calls!
  expect(actCalls).toBe(1)
  expect(locateCalls).toBe(0)
  expect(keypadFlags.some(Boolean)).toBe(true)

  // Run 2: unexpected centered popup appears right after tap 2 -> remaining chunk actions abort with zero blind taps!
  let stepCount = 0
  const popupDid: string[] = []
  let popupActCalls = 0
  const popupDevice: Device = {
    ...device,
    frame: async () => makeScreenPng({ digitBand: stepCount, centerAlert: stepCount === 2, dimBackdrop: stepCount === 2 }),
    tap: async (x, y) => {
      popupDid.push(`tap ${x} ${y}`)
      stepCount++
    },
  }
  const popupActor: Actor = {
    id: "manina",
    act: async () => {
      popupActCalls++
      if (popupActCalls === 1) {
        return readAct({
          now: { op: "TAP", op_prob: 0.98, step: "step 1", step_text: "Tap 1", point: { x: 110, y: 820 }, present_prob: 0.99 },
          predict_eligible: true,
          predict_type: "SAME_SCREEN_CHUNK",
          chunk_actions: [
            { op: "TAP", point: { x: 240, y: 820 }, target: "2", confidence: 0.98 },
            { op: "TAP", point: { x: 430, y: 820 }, target: "+", confidence: 0.98 },
            { op: "TAP", point: { x: 360, y: 820 }, target: "3", confidence: 0.98 },
          ],
        })
      }
      if (popupActCalls === 2) {
        // Cloud actor is immediately consulted on the popup screen and dismisses Cancel at (180, 640).
        return readAct({ op: "TAP", op_prob: 0.96, step: "step 2", step_text: "Dismiss alert", point: { x: 180, y: 640 }, present_prob: 0.99 })
      }
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const popupRes = await run(
    { actor: popupActor },
    popupDevice,
    { goal: "Tap keys", steps: "1. Tap 1\n2. Tap 2\n3. Tap +\n4. Tap 3", mode: "auto", maxSteps: 6 },
  )
  expect(popupRes.status).toBe("done")
  // Tap 1 (now) -> Tap 2 (chunk[0]) -> popup appears -> "+" and "3" aborted, cloud actor taps Dismiss (180, 640)!
  expect(popupDid).toEqual(["tap 110 820", "tap 240 820", "tap 180 640"])
  expect(popupActCalls).toBe(3)
})

test("end-to-end run: FOCUS_THEN_TYPE chains tap + type in 1 cloud actor call, and reverse single-finger HOLD_DRAG chunks run without locate", async () => {
  // 1. Search bar tap -> keyboard pops up -> types query with 0 extra actor or planner calls.
  let focused = false
  const actions: string[] = []
  let searchActCalls = 0
  let plannerCalls = 0
  const searchDevice: Device = {
    name: "test phone",
    id: "search-phone",
    source: "adb",
    frame: async () => makeScreenPng({ focused, keyboard: focused }),
    tap: async (x, y) => {
      actions.push(`tap ${x} ${y}`)
      focused = true
    },
    type: async (text) => {
      actions.push(`type ${text}`)
    },
    press: async () => {},
    swipe: async () => {},
    back: async () => {},
    home: async () => {},
    open: async () => {},
  }
  const searchActor: Actor = {
    id: "manina",
    act: async () => {
      searchActCalls++
      if (searchActCalls === 1) {
        return readAct({
          now: {
            op: "TAP",
            op_prob: 0.97,
            step: "step 1",
            step_text: "Tap the search bar",
            box: [28, 130, 512, 186],
            point: { x: 270, y: 158 },
            present_prob: 0.99,
          },
          predict_eligible: true,
          predict_type: "FOCUS_THEN_TYPE",
          predict_next: {
            op: "TYPE",
            kind: "FOCUS_THEN_TYPE",
            text: "AirDrop",
            guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true },
          },
        })
      }
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const searchPlanner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask }) => {
      plannerCalls++
      return ask.kind === "check" ? "DONE" : '1. Tap the search bar\n2. Type "AirDrop"'
    },
  }
  const searchRes = await run({ actor: searchActor, planner: searchPlanner }, searchDevice, { goal: "Search for AirDrop", mode: "auto", maxSteps: 6 })
  expect(searchRes.status).toBe("done")
  expect(actions).toEqual(["tap 270 158", "type AirDrop"])
  // Only 2 actor calls total: (1) act-predict returning TAP + predicted TYPE, (2) DONE! And 0 planner "type" calls!
  expect(searchActCalls).toBe(2)
  expect(plannerCalls).toBe(2) // initial plan + final done check

  // 2. Reverse single-finger HOLD_DRAG chunk_actions on Home Screen: 3 drags from 1 actor call, 0 locate calls.
  let dragStep = 0
  const drags: string[] = []
  let dragActCalls = 0
  let dragLocates = 0
  const dragDevice: Device = {
    ...searchDevice,
    frame: async () => makeScreenPng({ digitBand: dragStep }),
    drag: async (x, y, toX, toY, hold, _sig, dwell) => {
      drags.push(`drag ${x},${y}->${toX},${toY} (${hold}/${dwell})`)
      dragStep++
    },
  }
  const dragActor: Actor = {
    id: "manina",
    act: async () => {
      dragActCalls++
      if (dragActCalls === 1) {
        return readAct({
          now: {
            op: "HOLD_DRAG",
            op_prob: 0.96,
            step: "step 1",
            step_text: "Move Weather, Clock, and Maps onto Travel",
            point: { x: 420, y: 520 },
            present_prob: 0.99,
            to_point: { x: 120, y: 260 },
            to_present_prob: 0.99,
            duration_ms: 900,
          },
          predict_eligible: true,
          predict_type: "SAME_SCREEN_CHUNK",
          chunk_actions: [
            { op: "HOLD_DRAG", point: { x: 270, y: 520 }, to_point: { x: 120, y: 260 }, duration_ms: 900, target: "Clock", to_target: "Travel" },
            { op: "HOLD_DRAG", point: { x: 120, y: 520 }, to_point: { x: 120, y: 260 }, duration_ms: 900, target: "Maps", to_target: "Travel" },
          ],
        })
      }
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => (dragLocates++, { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const dragRes = await run(
    { actor: dragActor },
    dragDevice,
    { goal: "Group apps", steps: "1. Move Weather, Clock, and Maps onto Travel", mode: "auto", maxSteps: 6 },
  )
  expect(dragRes.status).toBe("done")
  expect(drags).toEqual([
    `drag 420,520->120,260 (${DRAG_HOLD_MS}/${DRAG_DWELL_MS})`,
    `drag 270,520->120,260 (${DRAG_HOLD_MS}/${DRAG_DWELL_MS})`,
    `drag 120,520->120,260 (${DRAG_HOLD_MS}/${DRAG_DWELL_MS})`,
  ])
  expect(dragActCalls).toBe(2) // 1 call for all 3 drags + 1 call for DONE
  expect(dragLocates).toBe(0)
})

test("macro-grid jiggle rule: Home Screen icon wobble settles as still without burning full timeout or triggering playing()", async () => {
  const makeJiggleGray = (phase: number): Gray => {
    const [width, height] = [90, 195]
    const data = new Uint8Array(width * height).fill(40)
    // 4x3 grid of app icons, each icon wobbling by 1 px horizontally with `phase` while staying inside its macro cell.
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        const cx = 14 + c * 20 + phase
        const cy = 35 + r * 42
        for (let y = cy - 3; y <= cy + 3; y++) {
          for (let x = cx - 3; x <= cx + 3; x++) {
            data[y * width + x] = 220
          }
        }
      }
    }
    return { width, height, data }
  }

  const j0 = makeJiggleGray(0)
  const j1 = makeJiggleGray(1)
  expect(isMacroJiggle(j0, j1)).toBe(true)
  expect(playing(j0, j1)).toBe(false)

  // A real vertical scroll changes macro cell luminance and is NOT treated as jiggle.
  const scrolled: Gray = { width: 90, height: 195, data: new Uint8Array(90 * 195) }
  for (let y = 0; y < 195; y++) {
    for (let x = 0; x < 90; x++) scrolled.data[y * 90 + x] = y > 90 ? 230 : 30
  }
  expect(isMacroJiggle(j0, scrolled)).toBe(false)

  // IPhone.settle returns "still" well before the 2500 ms swipe ceiling even when every frame wobbles in jiggle mode.
  const fakeIphone = Object.create(IPhone.prototype) as IPhone & Record<string, any>
  let frameTick = 0
  Object.assign(fakeIphone, {
    mirroring: true,
    pc: false,
    fps: 30,
    pictureLag: 60,
    frame: async () => Uint8Array.of(++frameTick & 255),
    gray: async (f: Uint8Array) => makeJiggleGray(f[0]! % 2),
  })
  const t0 = Date.now()
  const settled = await fakeIphone.settle(2500)
  const waitedMs = Date.now() - t0
  expect(settled).toBe("still")
  expect(waitedMs).toBeLessThan(900)
})

test("maninaBrain records actp_ call receipts from /api/playground/act-predict", async () => {
  const api = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/api/playground/plan") return Response.json({ plan: ["1. Tap Wi-Fi"] })
      if (path === "/api/playground/act-predict") {
        return Response.json({
          id: "actp_feedfacecafebeef",
          now: { op: "DONE", op_prob: 0.99, step: "done", done_verified_prob: 0.98 },
          predict_eligible: false,
          balanceMicroUsd: 500_000,
          freeCreditMicroUsd: 25_000,
        })
      }
      return new Response("", { status: 404 })
    },
  })
  try {
    const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${api.port}`)))
    const { device } = {
      device: {
        name: "test phone",
        id: "t",
        source: "adb",
        frame: async () => makeScreenPng(),
        tap: async () => {},
        press: async () => {},
        swipe: async () => {},
        back: async () => {},
        home: async () => {},
        type: async () => {},
        open: async () => {},
      } satisfies Device,
    }
    const res = await run({ actor: brain, planner: brain }, device, { goal: "View Wi-Fi", maxSteps: 3 })
    expect(res.status).toBe("done")
    expect(res.calls?.act_ids).toEqual(["actp_feedfacecafebeef"])
    expect(res.calls?.balance_micro_usd).toEqual({ first: 500_000, last: 500_000 })
  } finally {
    api.stop(true)
  }
})

test("strict /act-predict schema rejecting touch_mode retries without it, and unchanged tap / post-drag skips redundant settle & covered scroll", async () => {
  const bodies: any[] = []
  const strictApi = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json()
      bodies.push(body)
      if ("touch_mode" in (body as Record<string, unknown>)) {
        return Response.json({ error: { code: "invalid_request" } }, { status: 400 })
      }
      return Response.json({
        id: "actp_2222333344445555",
        now: { op: "BACK", op_prob: 0.93, step: "step 1" },
        predict_eligible: false,
      })
    },
  })
  try {
    const client = new Client(Session.fake(`http://127.0.0.1:${strictApi.port}`))
    expect((await client.act("g", "img", "1. Back", "", "r-strict")).op).toBe("BACK")
    expect((await client.act("g", "img", "1. Back", "", "r-strict")).op).toBe("BACK")
    // Call 1 tried touch_mode then retried without it; Call 2 remembered bodyTouchMode=false!
    expect(bodies.map((b) => "touch_mode" in b)).toEqual([true, false, false])
  } finally {
    strictApi.stop(true)
  }

  // Post-drag bottom-band tap (e.g. exiting Home Screen edit mode near Dock) does not trigger COVERED_SCROLL SWIPE_UP,
  // and an unchanged tap whose device.change() returns false does not call a redundant second device.settle().
  let stepIdx = 0
  let settleCalls = 0
  const ops: string[] = []
  const staticPng = makeScreenPng()
  const shiftedPng = makeScreenPng({ digitBand: 2 })
  const device: Device = {
    name: "test phone",
    id: "drag-dock",
    source: "iphone",
    frame: async () => (stepIdx === 0 ? staticPng : shiftedPng),
    change: async () => false,
    settle: async () => {
      settleCalls++
      return "still"
    },
    drag: async (x, y, toX, toY) => {
      ops.push(`drag ${x},${y}->${toX},${toY}`)
      stepIdx = 1
    },
    tap: async (x, y) => {
      ops.push(`tap ${x},${y}`)
    },
    swipe: async (dir) => {
      ops.push(`swipe ${dir}`)
    },
    press: async () => {},
    back: async () => {},
    home: async () => {},
    type: async () => {},
    open: async () => {},
  }
  const script = [
    readAct({
      op: "HOLD_DRAG",
      op_prob: 0.96,
      step: "step 1",
      step_text: "Drag Maps onto Travel",
      point: { x: 120, y: 300 },
      present_prob: 0.99,
      to_point: { x: 280, y: 300 },
      to_present_prob: 0.99,
    }),
    // Bottom-band tap (y = 1080 => 923 thousandths >= BOTTOM_BAND 850) that leaves the screen unchanged.
    readAct({
      op: "TAP",
      op_prob: 0.96,
      step: "step 2",
      step_text: "Tap Done",
      point: { x: 270, y: 1080 },
      present_prob: 0.99,
    }),
    readAct({ op: "DONE", op_prob: 0.99, step: "done" }),
  ]
  const actor: Actor = {
    id: "a",
    act: async () => script.shift()!,
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const res = await runTask({ actor }, device, { goal: "Group Maps", steps: "1. Drag Maps onto Travel\n2. Tap Done", mode: "auto", maxSteps: 5 })
  expect(res.status).toBe("done")
  // Zero bogus "swipe up" after the post-drag bottom-band tap, and only 2 post-action settles (1 for drag, 1 for tap, no duplicate settle after change()=false)!
  expect(ops).toEqual(["drag 120,300->280,300", "tap 270,1080"])
  expect(settleCalls).toBe(2)
})

test("un-topped-up 402 paid_account_required on /api/playground/act-predict falls back cleanly to /api/playground/act and caches actPredict=false", async () => {
  const paths: string[] = []
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url)
      paths.push(u.pathname)
      if (u.pathname === "/api/playground/act-predict") {
        return Response.json(
          { error: { code: "paid_account_required", message: "Top up required for act-predict." } },
          { status: 402 },
        )
      }
      if (u.pathname === "/api/playground/act") {
        return Response.json({
          id: "act_free_fallback_1",
          op: "TAP",
          op_prob: 0.94,
          step: "step 1",
          step_prob: 0.9,
          step_text: "Tap Wi-Fi",
          box: [100, 200, 300, 280],
          point: { x: 200, y: 240 },
          present_prob: 0.97,
          confidence: 0.9,
          latency_ms: 210,
          image: { width: 540, height: 1170 },
        })
      }
      return new Response("not found", { status: 404 })
    },
  })
  try {
    const client = new Client(Session.fake(`http://127.0.0.1:${srv.port}`))
    const r1 = await client.act("Open Wi-Fi", "aGVsbG8=", "1. Tap Wi-Fi", "", "run-fg-1")
    expect(r1.op).toBe("TAP")
    const r2 = await client.act("Open Wi-Fi", "aGVsbG8=", "1. Tap Wi-Fi", "", "run-fg-1")
    expect(r2.op).toBe("TAP")
    expect(paths).toEqual(["/api/playground/act-predict", "/api/playground/act", "/api/playground/act"])
  } finally {
    srv.stop(true)
  }
})



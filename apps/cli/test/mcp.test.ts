import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setStatsSink, VERSION } from "@manina/core"
import { callTool, counted, Kept, TOOLS } from "../src/mcp.ts"

// `manina mcp` against a stand-in server: the tools it lists, and each call as the command line it is.

test("manina mcp lists its tools and runs each call as the command it is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-cli-mcp-"))
  let action: unknown
  let phones = true
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION, iphones: true })
    if (!phones) return Response.json({ error: "no phone available: see `manina devices` and connect a phone", code: "no_phone" }, { status: 409 })
    if (url.pathname === "/devices") return Response.json({ devices: [{ id: "iphone", phone: "iphone:main", platform: "iphone", state: "device" }], problems: [] })
    if (url.pathname === "/phones/screen") return Response.json({ phone: "iphone", width: 100, height: 200, picture: "/9j/4A==", text: [{ text: "Settings", x: 10, y: 20 }] })
    action = await request.json()
    return Response.json({ ok: true, phone: "iphone" })
  } })
  writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid, version: VERSION, token: "test" }))
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "mcp"], {
    env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1", CI: "1" }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  })
  const reader = proc.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ""
  let next = 0
  const call = async (method: string, params?: object) => {
    const id = ++next
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    for (;;) {
      const end = buffered.indexOf("\n")
      if (end >= 0) {
        const message = JSON.parse(buffered.slice(0, end))
        buffered = buffered.slice(end + 1)
        if (message.id === id) return message
        continue
      }
      const { value, done } = await reader.read()
      if (done) throw new Error("manina mcp ended")
      buffered += value
    }
  }
  const tool = (name: string, args: object = {}) => call("tools/call", { name, arguments: args }).then((m) => m.result)
  try {
    const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } })
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "manina", version: VERSION } })
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
    const { tools } = (await call("tools/list")).result
    expect(tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name))
    expect(tools.every((t: { inputSchema: { type: string } }) => t.inputSchema.type === "object")).toBe(true)

    // A readable screen returns text, with a picture on request.
    const read = await tool("screen")
    expect(read.isError).toBeUndefined()
    expect(read.content).toHaveLength(1)
    expect(read.content[0].text).toContain("Text on the screen, top to bottom: Settings")
    const shot = await tool("screen", { picture: true })
    expect(shot.content[0].text.split("\n")[0]).toBe("100 x 200  iphone")
    expect(shot.content[0].text).toContain("   10    20  Settings")
    expect(shot.content[1]).toEqual({ type: "image", data: "/9j/4A==", mimeType: "image/jpeg" })
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith(`manina-mcp-${proc.pid}-`))).toEqual([])

    expect((await tool("tap", { x: 5, y: 7, phone: "iphone" })).content[0].text).toStartWith("ok  iphone")
    expect(action).toEqual({ op: "tap", x: 5, y: 7, phone: "iphone" })
    // A call that names no phone goes to the one this session used last.
    await tool("type", { text: "--json" })
    expect(action).toEqual({ op: "type", text: "--json", phone: "iphone" })
    await tool("swipe", { direction: "left" })
    expect(action).toEqual({ op: "swipe", direction: "left", phone: "iphone" })

    // Arguments the tool does not take are refused before anything reaches the phone.
    action = undefined
    for (const [name, args] of [["tap", { x: -1, y: 2 }], ["tap", { x: "1", y: 2 }], ["swipe", { direction: "sideways" }], ["home", { force: true }], ["find", { what: "Settings", tap: "true" }], ["type", {}], ["screen", { picture: "true" }]] as const) {
      expect(await tool(name, args)).toMatchObject({ isError: true })
    }
    expect(action).toBeUndefined()
    expect((await call("tools/call", { name: "nope", arguments: {} })).error.code).toBe(-32602)
    expect((await call("nope/nope")).error.code).toBe(-32601)

    // With no phone, a call says so, as the command does.
    phones = false
    const none = await tool("screen")
    expect(none.isError).toBe(true)
    expect(none.content[0].text).toContain("no phone available")
  } finally {
    proc.stdin.end()
    expect(await proc.exited).toBe(0)
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a tool's arguments become its command line, the text after --; find_tap is find with tap; run and find_tap come first", () => {
  const argv = (name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.argv(args)
  expect(argv("run", { goal: "--open Maps", mode: "auto", max_steps: 0, phone: "android" })).toEqual(["run", "--mode=auto", "--max-steps=0", "--phone=android", "--", "--open Maps"])
  expect(() => argv("run", {})).toThrow()
  expect(argv("push", { path: "/tmp/--photo.jpg", phone: "iphone" })).toEqual(["push", "--phone=iphone", "--", "/tmp/--photo.jpg"])
  expect(() => argv("push", {})).toThrow()
  expect(argv("find_tap", { what: "--the Settings icon", phone: "iphone" })).toEqual(["find", "--tap", "--phone=iphone", "--", "--the Settings icon"])
  expect(argv("find", { what: "--tap" })).toEqual(["find", "--", "--tap"])
  expect(argv("find", { what: "Settings", tap: true })).toEqual(["find", "--tap", "--", "Settings"])
  expect(TOOLS.find((t) => t.name === "find")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  expect(TOOLS.slice(0, 3).map((t) => t.name)).toEqual(["run", "find_tap", "screen"])
})

test("each tool call is counted as the command it is, via mcp, with its form and time and never its arguments", async () => {
  const sent: Record<string, unknown>[] = []
  setStatsSink((event, props) => void (event === "cli_command" && sent.push(props)))
  try {
    const secret = "the private label"
    await callTool("find", { what: secret, tap: true }, counted(async () => 0))
    await callTool("tap", { text: secret }, counted(async (_, out) => out.fail(new Error(secret))))
    await callTool("run", { goal: secret, steps: "Open Notes" }, counted(async () => 0))
    // The screen read that ends run's answer is the server's own, not counted as a screen command.
    expect(sent.map((props) => props.command)).toEqual(["find", "tap", "run"])
    expect(sent).toMatchObject([
      { command: "find", form: "find_tap", via: "mcp", ok: true },
      { command: "tap", form: "tap_text", via: "mcp", ok: false, failure_code: "other", failure_stage: "cli" },
      { command: "run", form: "run_steps", via: "mcp", ok: true },
    ])
    for (const props of sent) expect(Number.isInteger(props.ms)).toBe(true)
    expect(JSON.stringify(sent)).not.toContain(secret)
  } finally {
    setStatsSink(undefined)
  }
})

test("each tool says what every argument is, has a title of its own and all four hints", () => {
  const docs = readFileSync(join(import.meta.dir, "../../../docs/mcp.md"), "utf8")
  for (const tool of TOOLS) {
    expect(tool.title.length).toBeGreaterThan(tool.name.length)
    for (const [name, property] of Object.entries(tool.inputSchema.properties)) expect([tool.name, name, (property as { description?: string }).description?.length ?? 0]).not.toEqual([tool.name, name, 0])
    expect(Object.keys(tool.annotations).sort()).toEqual(["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint"])
    if (tool.annotations.readOnlyHint) expect(tool.annotations.destructiveHint).toBe(false)
    // docs/mcp.md gives each description as it is.
    expect(docs).toContain(tool.description)
  }
})

test("find_tap with scroll swipes down and asks the model again until it finds the thing", async () => {
  const called: string[] = []
  let page = 0
  const result = await callTool("find_tap", { what: "Alarm 9", scroll: true }, async (argv, out) => {
    called.push(argv[0]!)
    if (argv[0] === "swipe") page++
    if (argv[0] === "screen") out.print({ width: 1, height: 1, phone: "android", text: [{ text: `page ${page}`, x: 0, y: 0 }] }, "")
    if (argv[0] === "find") out.print({ on_screen: page === 2 }, `on screen ${page === 2}`)
    return 0
  })
  expect(called.filter((name) => name !== "screen" && name !== "devices")).toEqual(["find", "swipe", "find", "swipe", "find"])
  expect((result.content[0] as { text: string }).text).toContain("on screen true · scrolled down 2 times")
})

test("a run that ended needs is no error, so its answer can carry the screen's picture; an error stays one", async () => {
  const runEnding = (status: string) => async (argv: string[], out: Parameters<Parameters<typeof callTool>[2]>[1]) => {
    if (argv[0] === "screen") {
      writeFileSync(argv[1]!, Buffer.from([0xff, 0xd8, 0xff]))
      out.print({ width: 1, height: 1, phone: "iphone", text: [{ text: "Timers", x: 0, y: 0 }] }, "")
      return 0
    }
    out.print({ status }, `${status} · 3 steps`)
    return 1
  }
  const needs = await callTool("run", { goal: "Set a timer" }, runEnding("needs"))
  expect(needs.isError).toBeUndefined()
  expect((needs.content[0] as { text: string }).text).toContain("its picture follows")
  expect(needs.content[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" })
  const error = await callTool("run", { goal: "Set a timer" }, runEnding("error"))
  expect(error.isError).toBe(true)
  expect(error.content).toHaveLength(1)
  expect((error.content[0] as { text: string }).text).not.toContain("picture")
})

test("model calls use the default until a phone is named, and ask when there is no default", async () => {
  const two = { devices: [{ id: "iphone", phone: "iphone:main", platform: "iphone", name: "iPhone", state: "device" }, { id: "abc123", platform: "android", name: "Pixel", state: "device" }], problems: [] }
  const ran: string[][] = []
  const command = (list: object) => async (argv: string[], out: Parameters<Parameters<typeof callTool>[2]>[1]) => {
    if (argv[0] === "devices") return out.print(list, ""), 0
    if (argv[0] !== "screen") ran.push(argv)
    out.print({ status: "done", width: 1, height: 1, phone: "x", text: [] }, "done")
    return 0
  }
  const session = {}
  const mixed = { ...two, defaultPhone: "android:abc123" }
  await callTool("run", { goal: "Open Settings" }, command(mixed), undefined, undefined, session)
  await callTool("find_tap", { what: "General" }, command(mixed), undefined, undefined, session)
  expect(ran.map((argv) => argv.find((arg) => arg.startsWith("--phone")))).toEqual(["--phone=android:abc123", "--phone=android:abc123"])
  ran.length = 0
  const tied = { devices: [two.devices[0], { platform: "iphone", id: "iphone:work", state: "device" }] }
  const refused = await callTool("run", { goal: "Open Settings" }, command(tied), undefined, undefined, session)
  expect(refused).toMatchObject({ isError: true, structuredContent: { code: "several_phones", phones: [{ phone: "iphone:main", platform: "iphone" }, { phone: "iphone:work", platform: "iphone" }] } })
  expect((refused.content[0] as { text: string }).text).toStartWith("several_phones:")
  expect(ran).toEqual([])

  await callTool("find_tap", { what: "General", phone: "iphone:main" }, command(two), undefined, undefined, session)
  await callTool("run", { goal: "Open Settings" }, command(two), undefined, undefined, session)
  expect(ran.map((argv) => argv.find((arg) => arg.startsWith("--phone")))).toEqual(["--phone=iphone:main", "--phone=iphone:main"])

  // One phone: the call names none, as before.
  ran.length = 0
  await callTool("run", { goal: "Open Settings" }, command({ devices: [two.devices[1]], problems: [] }), undefined, undefined, {})
  expect(ran[0]!.some((arg) => arg.startsWith("--phone"))).toBe(false)
})

test("a session started with --phone sends every call to that phone and refuses another, even with only another one connected", async () => {
  const ran: string[][] = []
  const command = async (argv: string[], out: Parameters<Parameters<typeof callTool>[2]>[1]) => {
    if (argv[0] === "devices") return out.print({ devices: [{ id: "abc123", platform: "android", state: "device" }], problems: [] }, ""), 0
    if (argv[0] !== "screen") ran.push(argv)
    out.print({ status: "done", width: 1, height: 1, phone: "x", text: [] }, "done")
    return 0
  }
  const session = { pinned: "iphone:15pro" }
  await callTool("run", { goal: "Open Settings" }, command, undefined, undefined, session)
  expect(ran[0]).toContain("--phone=iphone:15pro")
  const refused = await callTool("tap", { x: 1, y: 2, phone: "android:abc123" }, command, undefined, undefined, session)
  expect(refused.isError).toBe(true)
  expect((refused.content[0] as { text: string }).text).toStartWith("pinned:")
  expect(ran).toHaveLength(1)
})

test("a session held to one phone does not stop a run on another phone", async () => {
  const ran: string[][] = []
  const command = async (argv: string[], out: Parameters<Parameters<typeof callTool>[2]>[1]) => {
    ran.push(argv)
    if (argv[0] === "runs") return out.print([{ id: "b0b0b0b0-1", goal: "Open Maps", phone: "iPhone", phones: ["iphone:15pro"], steps: 2 }], ""), 0
    return out.print({}, "Stopped"), 0
  }
  const result = await callTool("stop", {}, command, undefined, undefined, { pinned: "android:R58N" })
  expect((result.content[0] as { text: string }).text).toStartWith("pinned:")
  expect(ran.some((argv) => argv[0] === "stop")).toBe(false)
})

test("find_tap keeps purchase links out of account errors", async () => {
  const { ServerError } = await import("@manina/client")
  const result = await callTool("find_tap", { what: "General", phone: "iphone" }, async (argv, out) => {
    if (argv[0] === "screen") return out.print({ width: 1, height: 1, phone: "iphone", text: [] }, ""), 0
    return out.fail(new ServerError("https://manina.ai/account/billing", 402, "out_of_credit", "manina.api"))
  })
  expect(result.isError).toBe(true)
  const text = (result.content[0] as { text: string }).text
  expect(text).not.toContain("account/billing")
  expect(text).toContain("credit is used up")
  expect(text).toContain("manina auth")
})

test("account failures stop a run without purchase links", async () => {
  // As `report` answers --json: the run's failure in data, the error a plain one with its code.
  const runEnding = (status: string, failure: string) => async (argv: string[], out: Parameters<Parameters<typeof callTool>[2]>[1]) => {
    if (argv[0] === "screen") return out.print({ width: 1, height: 1, phone: "iphone", text: [] }, ""), 0
    return out.fail(Object.assign(new Error("https://manina.ai/account/billing"), { code: failure }), { status, failure, steps: [] })
  }
  for (const steps of [undefined, "Open Settings"]) {
    const credit = await callTool("run", { goal: "Open Settings", ...(steps ? { steps } : {}) }, runEnding("error", "out_of_credit"))
    const text = (credit.content[0] as { text: string }).text
    expect(credit.isError).toBe(true)
    expect(text).not.toContain("account/billing")
  }
  const out = await callTool("run", { goal: "Open Settings" }, runEnding("needs", "signed_out"))
  expect(out.isError).toBe(true)
  expect(JSON.stringify(out)).not.toContain("account/billing")
})

test("an action at pixels and a screen with places point the agent at run and find_tap; a tap by text does not", async () => {
  const command = async (argv: string[], out: Kept) => {
    if (argv[0] === "devices") return out.print({ devices: [] }, ""), 0
    if (argv[0] === "screen") return out.print({ width: 1, height: 1, phone: "iphone", text: [{ text: "General", x: 1, y: 1 }] }, ""), 0
    return out.print({ ok: true }, "ok  iphone"), 0
  }
  const text = async (name: string, args: object) => ((await callTool(name, args, command)).content[0] as { text: string }).text
  for (const [name, args] of [["tap", { x: 1, y: 2 }], ["drag", { x: 1, y: 2, to_x: 3, to_y: 4 }], ["swipe", { direction: "up" }], ["screen", { text: true }]] as const) {
    expect(await text(name, args)).toContain("find_tap")
  }
  expect(await text("tap", { text: "General" })).not.toContain("find_tap")
  expect(await text("screen", {})).not.toContain("find_tap")
})

test("find without tap that found the thing says to tap it with find_tap; tapped or not found, it does not", async () => {
  let onScreen = true
  const command = async (argv: string[], out: Kept) => {
    if (argv[0] === "devices") return out.print({ devices: [] }, ""), 0
    if (argv[0] === "screen") return out.print({ width: 1, height: 1, phone: "iphone", text: [] }, ""), 0
    return out.print({ x: 1, y: 2, on_screen: onScreen, present_prob: 1, tapped: argv.includes("--tap") }, "(1, 2) on screen"), 0
  }
  const text = async (args: object) => ((await callTool("find", args, command)).content[0] as { text: string }).text
  expect(await text({ what: "Continue" })).toContain("find_tap with the same words")
  expect(await text({ what: "Continue", tap: true })).not.toContain("find_tap with the same words")
  onScreen = false
  expect(await text({ what: "Continue" })).not.toContain("find_tap with the same words")
})

import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Connection } from "@manina/client"
import { commandArgs, main } from "../src/main.ts"
import { PHONE_COMMANDS } from "../src/phone.ts"
import { MARK, SKILL, SKILL_FILES } from "../src/skill.ts"

const root = join(import.meta.dir, "../../..")

test("the skill is one both Claude Code and Codex take: a name that is its directory's, and a description", () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(SKILL_FILES["SKILL.md"]!)![1]!
  const fields = Object.fromEntries(front.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]))
  expect(Object.keys(fields).sort()).toEqual(["description", "metadata", "name"])
  // metadata is one line of JSON (OpenClaw's skill format reads what the skill needs from it); the agents ignore it
  expect(JSON.parse(fields.metadata!).openclaw.requires.bins).toEqual(["manina"])
  expect(fields.name).toBe(SKILL)
  expect(fields.name).toMatch(/^[a-z0-9-]{1,64}$/)
  expect(fields.description!.length).toBeLessThanOrEqual(1024)
  // skills/ is also the Claude Code plugin (.claude-plugin/, README.md, icon.png): the only skill in it is this one
  expect(readdirSync(join(root, "skills")).filter(name => existsSync(join(root, "skills", name, "SKILL.md")))).toEqual([SKILL])
})

test("every file of the skill is in the program, and every file it links to is one of them", () => {
  const onDisk = (dir: string, under = ""): string[] => readdirSync(join(dir, under), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? onDisk(dir, join(under, e.name)) : [join(under, e.name)]))
  expect(Object.keys(SKILL_FILES).sort()).toEqual(onDisk(join(root, "skills", SKILL)).sort())
  for (const [file, text] of Object.entries(SKILL_FILES)) {
    for (const [, link] of text.matchAll(/\]\((?!#|https?:)([^)#]+)/g)) expect(Object.keys(SKILL_FILES)).toContain(join(file, "..", link!))
  }
})

/** Every `manina …` the skill shows: in backticks, and on the lines of its code blocks. */
function examples(): string[] {
  const found = new Set<string>()
  for (const text of Object.values(SKILL_FILES)) {
    for (const [, line] of text.matchAll(/`(manina [^`\n]+)`/g)) found.add(line!)
    for (const [, block] of text.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) for (const line of block!.split("\n")) if (line.startsWith("manina ")) found.add(line.trim())
  }
  return [...found]
}

/** A command line split as a shell splits it: words, and "…" as one. */
const words = (line: string) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!)

/**
 * Run a command line through the program's own `main`, with a stand-in for the server that notes the one request
 * and answers none: no server is started and no phone is touched. What the program did before asking the server
 * is all real, its argument parsing above all. It runs in a home of its own, which is also its working directory
 * and holds the one file an example may read: steps.txt.
 */
async function dryRun(line: string): Promise<{ code: number; asked: { method: string; path: string; body?: unknown }[]; said: string }> {
  const refused = notForStandIn(line)
  if (refused) throw new Error(refused)
  const asked: { method: string; path: string; body?: unknown }[] = []
  const request = (method: string) => async (path: string, body?: unknown) => {
    // Supply the preliminary phone list so the command reaches its action on the stand-in server.
    if (path === "/devices" && /^manina (run |find |tap --text )/.test(line)) return { devices: [], problems: [] }
    asked.push({ method, path, body })
    throw new Error("stand-in server")
  }
  // Not a promise itself: `then` is no request.
  const api = new Proxy({}, { get: (_, method) => (method === "then" ? undefined : request(String(method))) }) as Connection
  const said: string[] = []
  const [log, error, write] = [console.log, console.error, process.stdout.write]
  // A settings folder and home of its own, whatever this process was started with or an earlier test file left.
  const env = { MANINA_CONFIG_DIR: process.env.MANINA_CONFIG_DIR, HOME: process.env.HOME }
  const own = mkdtempSync(join(tmpdir(), "manina-skill-run-"))
  writeFileSync(join(own, "steps.txt"), STEPS)
  const cwd = process.cwd()
  Object.assign(process.env, { MANINA_CONFIG_DIR: join(own, "manina"), HOME: own })
  process.chdir(own)
  console.log = console.error = (...parts: unknown[]) => void said.push(parts.join(" "))
  process.stdout.write = ((text: string) => (said.push(String(text)), true)) as typeof process.stdout.write
  try {
    const code = await main(words(line).slice(1), async () => api)
    return { code, asked, said: said.join("\n") }
  } finally {
    ;[console.log, console.error, process.stdout.write] = [log, error, write]
    process.chdir(cwd)
    for (const [name, value] of Object.entries(env)) value === undefined ? delete process.env[name] : (process.env[name] = value)
    rmSync(own, { recursive: true, force: true })
  }
}


/**
 * The commands `main` hands to `connectTo` and nothing else: the stand-in is all they reach. Any other command acts
 * on this computer before or without a server (`serve --stop` ends the real one, `skill` writes files), so it is not run.
 * `feedback` without --yes, out of a terminal, only says what it would send.
 */
const STAND_IN = new Set(["help", "feedback", "screens", "open", "login", "logout", "auth", "model", "devices", "run", "send", "ask", "stop", "runs", "find", "push", ...PHONE_COMMANDS, "intents", "intent", "iphone", "android", "history", "mode", "safety", "doctor"])
const STEPS = "Open Settings\nTap General\nTap About\n"

function notForStandIn(line: string): string | undefined {
  const [command = ""] = commandArgs(words(line).slice(1))
  return STAND_IN.has(command) ? undefined : `"${line}" is not run here: \`${command}\` may act on this computer without asking the server`
}

/** Every line is looked at before any is run: one the stand-in cannot take fails the test, and nothing has run. */
async function dryRunAll(lines: string[]) {
  const refused = lines.map(notForStandIn).filter(Boolean)
  if (refused.length) throw new Error(refused.join("\n"))
  const ran = []
  for (const line of lines) ran.push({ line, ...(await dryRun(line)) })
  return ran
}

test("every manina command line the skill shows is taken as written by the program's own argument parsing", async () => {
  const shown = examples()
  expect(shown.length).toBeGreaterThan(12)
  // What the skill leaves for the agent to fill in, filled in: files are in the run's own home.
  // Steps the skill pipes in (`--steps - <<'EOF'`) are read from steps.txt here: reading stdin would wait for ever
  // when the tests run with an open pipe there (an agent's shell), not a terminal or /dev/null.
  const lines = shown.map((example) => example.replace("/tmp/phone.jpg", "phone.jpg").replace("FILE", "steps.txt").replace("X Y", "100 200").replace("TO_X TO_Y", "300 400").replace(/ --steps -( |$)/, " --steps steps.txt$1").replace(/\s*<<'?EOF'?$/, ""))
  // Local commands have their own isolated examples in storyboard.test.ts and receive.test.ts.
  for (const { line, ...ran } of await dryRunAll(lines.filter((line) => !line.startsWith("manina storyboard") && !line.startsWith("manina receive ")))) {
    // `manina help` answers by itself, and `doctor` asks for each thing it checks and says what failed; every
    // other one gets as far as asking the server, once.
    if (line === "manina help") expect([ran.code, ran.asked]).toEqual([0, []])
    else if (line.startsWith("manina feedback")) expect([ran.code, ran.asked, ran.said]).toEqual([0, [], expect.stringContaining("Would send to the developers")])
    else if (line === "manina doctor") expect([ran.code, ran.said]).toEqual([1, expect.stringContaining("could not list devices: stand-in server")])
    // `iphone pair` first asks whether another Manina runs on this computer, and goes on when that cannot be told.
    else expect({ line, asked: ran.asked.length, said: ran.said }).toEqual({ line, asked: line === "manina iphone pair" ? 2 : 1, said: expect.stringContaining("stand-in server") })
  }
  // Every command that acts on the phone is shown, and asks for what the skill says it does.
  const named = new Set(shown.map((line) => words(line)[1]))
  for (const command of PHONE_COMMANDS) expect(named).toContain(command)
  expect((await dryRun("manina press 100 200 --for 800")).asked[0]!.body).toEqual({ op: "press", x: 100, y: 200, ms: 800, phone: undefined })
  expect((await dryRun("manina screen phone.jpg --text --phone iphone")).asked[0]!.path).toBe("/phones/screen?phone=iphone&text=1")
  expect((await dryRun("manina drag 100 200 300 400 --hold 800")).asked[0]!.body).toEqual({ op: "drag", x: 100, y: 200, toX: 300, toY: 400, hold: 800, phone: undefined })
  expect((await dryRun('manina run "Show the iOS version in Settings" --steps steps.txt')).asked[0]).toMatchObject({ path: "/runs", body: { steps: STEPS } })
  expect((await dryRun('manina tap --text "Done"')).asked).toEqual([{ method: "post", path: "/find", body: { what: "Done", tap: true, text: true, phone: undefined } }])
  // And a line the program would not take is caught: a flag of the wrong command, a word too many, a misspelling.
  // `open` is not a command (yet): the skill must not lead the agent to it.
  for (const wrong of ["manina press 100 200 --hold 800", "manina tap 100 200 --for 800", "manina drag 100 200 --for 800", "manina wait", "manina back now", "manina swipe upward", "manina screens", "manina open 设置"]) {
    const ran = await dryRun(wrong)
    expect({ wrong, code: ran.code, asked: ran.asked }).toEqual({ wrong, code: 1, asked: [] })
  }
})


/** `manina skill ARGS` as its own process, in a home of its own with the environment given. */
function manina(home: string, args: string[], env: Record<string, string> = {}) {
  const done = Bun.spawnSync(["bun", join(root, "apps/cli/src/index.ts"), "skill", ...args], {
    env: { PATH: process.env.PATH!, HOME: home, DO_NOT_TRACK: "1", MANINA_CONFIG_DIR: join(home, "manina"), ...env },
  })
  return { code: done.exitCode, out: done.stdout.toString(), err: done.stderr.toString() }
}

const home = () => mkdtempSync(join(tmpdir(), "manina-skill-"))
const read = (...path: string[]) => readFileSync(join(...path), "utf8")

test("a skill of that name that Manina did not write is not written over, and not taken out", () => {
  const h = home()
  const theirs = join(h, "skills", SKILL)
  mkdirSync(join(theirs, "scripts"), { recursive: true })
  writeFileSync(join(theirs, "SKILL.md"), "---\nname: phone\ndescription: someone else's\n---\n")
  writeFileSync(join(theirs, "scripts", "dial.sh"), "echo hi\n")
  const refused = manina(h, ["install", "--to", join(h, "skills")])
  expect(refused.code).toBe(1)
  expect(refused.err).toContain("holds a skill Manina did not install")
  expect(refused.err).toContain("--force")
  expect(read(theirs, "SKILL.md")).toContain("someone else's")
  expect(existsSync(join(theirs, MARK))).toBe(false)
  // uninstall leaves it, says so, and is not an error: nothing of Manina's is there.
  const left = manina(h, ["uninstall", "--to", join(h, "skills"), "--force"])
  expect([left.code, left.out.trim()]).toEqual([0, `left ${theirs}: a skill Manina did not install`])
  expect(read(theirs, "SKILL.md")).toContain("someone else's")
  // --force writes Manina's over it; taking it out again leaves what was not Manina's.
  expect(manina(h, ["install", "--to", join(h, "skills"), "--force"]).code).toBe(0)
  expect(read(theirs, "SKILL.md")).toBe(SKILL_FILES["SKILL.md"]!)
  expect(manina(h, ["uninstall", "--to", join(h, "skills")]).code).toBe(0)
  expect(readdirSync(theirs, { recursive: true }).sort()).toEqual(["scripts", join("scripts", "dial.sh")])
})


test("uninstall takes out only what install wrote, and with nothing there says nothing", () => {
  const h = home()
  const skills = join(h, "skills")
  expect(manina(h, ["install", "--to", skills]).code).toBe(0)
  writeFileSync(join(skills, SKILL, "notes.md"), "kept\n") // the person's own file beside it
  const out = manina(h, ["uninstall", "--to", skills])
  expect([out.code, out.out.trim()]).toEqual([0, `removed ${join(skills, SKILL)}`])
  expect(readdirSync(join(skills, SKILL))).toEqual(["notes.md"])
  rmSync(join(skills, SKILL), { recursive: true })
  const nothing = manina(h, ["uninstall", "--to", skills])
  expect([nothing.code, nothing.out, nothing.err]).toEqual([0, "", ""])
  expect(manina(h, ["uninstall"]).code).toBe(0)
  expect(manina(h, ["uninstall", "--to"]).code).toBe(1)
})

test("install and uninstall cover extra ~/.claude-* profile folders when CLAUDE_CONFIG_DIR is unset", () => {
  const h = home()
  mkdirSync(join(h, ".claude-us"), { recursive: true })
  const installed = manina(h, ["install", "claude"])
  expect(installed.code).toBe(0)
  expect(existsSync(join(h, ".claude", "skills", SKILL, "SKILL.md"))).toBe(true)
  expect(existsSync(join(h, ".claude-us", "skills", SKILL, "SKILL.md"))).toBe(true)
  expect(manina(h, ["uninstall", "claude"]).code).toBe(0)
  expect(existsSync(join(h, ".claude", "skills", SKILL))).toBe(false)
  expect(existsSync(join(h, ".claude-us", "skills", SKILL))).toBe(false)
})


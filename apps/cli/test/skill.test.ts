import { expect, test } from "bun:test"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join, posix, win32 } from "node:path"
import type { Connection } from "@manina/client"
import { parse } from "../src/args.ts"
import { commandArgs, main } from "../src/main.ts"
import { Output } from "../src/output.ts"
import { PHONE_COMMANDS } from "../src/phone.ts"
import { MARK, SKILL, SKILL_FILES, skillCommand } from "../src/skill.ts"

const root = join(import.meta.dir, "../../..")

test("the skill is one both Claude Code and Codex take: a name that is its directory's, and a description", () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(SKILL_FILES["SKILL.md"]!)![1]!
  const fields = Object.fromEntries(front.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]))
  expect(Object.keys(fields).sort()).toEqual(["description", "name"])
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
 * The commands `main` hands to `connectTo` and nothing else (its SERVER_COMMANDS, and doctor): the stand-in is all
 * they reach. `help` only prints. Any other command acts on this computer before or without a server (`serve
 * --stop` ends the real one, `skill` writes files, `telemetry` and `schedule` change settings), so it is not run.
 */
const STAND_IN = new Set(["login", "logout", "auth", "model", "devices", "run", "send", "ask", "stop", "runs", "find", ...PHONE_COMMANDS, "intents", "intent", "iphone", "android", "history", "mode", "doctor"])
const PRINTS_ONLY = new Set(["help"])
/** Not commands: `main` says so before anything else (the misspellings checked below). */
const NOT_COMMANDS = new Set(["screens", "open"])

const STEPS = "Open Settings\nTap General\nTap About\n"

/**
 * The options `run` and `intents add|save` take, as tasks.ts gives them to `parse` (runCommand, intents): with them
 * the CLI's own parsing says what `--steps` is. An option missing here makes the example unreadable, so it is not run.
 */
const RUN_OPTIONS = { steps: "value", phone: "value", yes: true, mode: "value", "max-steps": "value", save: "value" } as const
const INTENT_OPTIONS = { steps: "value", every: "value", daily: "value", weekly: "value", platform: "value", off: true } as const

/** The file `--steps` makes the CLI read, as it reads its command line: after `commandArgs`, through `parse`. */
function stepsRead(command: string, args: string[]): string | undefined {
  if (command === "run") return parse(args, RUN_OPTIONS, "run").value("steps")
  if ((command === "intents" || command === "intent") && (args[0] === "add" || args[0] === "save")) return parse(args.slice(1), INTENT_OPTIONS, "intents").value("steps")
  return undefined
}

/**
 * A path read from somewhere other than the run's own home: stdin, absolute on any system, on a drive (`C:x` is
 * relative to drive C's own folder), the user's home, or up.
 */
const outsideHome = (file: string) =>
  file === "-" || posix.isAbsolute(file) || win32.isAbsolute(file) || /^[A-Za-z]:/.test(file) || file.startsWith("~") || file.split(/[\\/]/).includes("..")

/** Why a command line is not run against the stand-in, or undefined when it may be. */
function notForStandIn(line: string): string | undefined {
  const [program, ...argv] = words(line)
  // The command and what it takes, as `main` takes them.
  const [command = "", ...args] = commandArgs(argv)
  if (!(program === "manina" && (STAND_IN.has(command) || PRINTS_ONLY.has(command) || NOT_COMMANDS.has(command)))) {
    return `"${line}" is not run here: \`${command}\` may act on this computer without asking the server. Add it to the test only with a check of its own`
  }
  // `--steps` is read before the server is asked: only a file in the run's own home, never stdin (`-`) or elsewhere.
  let steps: string | undefined
  try {
    steps = stepsRead(command, args)
  } catch {
    return `"${line}" is not run here: its options could not be read as the CLI reads them, so what --steps reads is not known`
  }
  if (steps !== undefined && outsideHome(steps)) return `"${line}" is not run here: --steps ${steps} would be read from outside the run's own home (use steps.txt)`
  return undefined
}

/** Every line is looked at before any is run: one the stand-in cannot take fails the test, and nothing has run. */
async function dryRunAll(lines: string[], run = dryRun) {
  const refused = lines.map(notForStandIn).filter(Boolean)
  if (refused.length) throw new Error(refused.join("\n"))
  const ran = []
  for (const line of lines) ran.push({ line, ...(await run(line)) })
  return ran
}

test("a skill example the stand-in cannot take fails the test without being run", async () => {
  let runs = 0
  const run = async () => (runs++, { code: 0, asked: [], said: "" })
  for (const line of ["manina serve --stop", "manina serve", "manina skill install", "manina telemetry off", "manina schedule install", "manina web", "manina version", "manina"]) {
    await expect(dryRunAll(["manina devices", line], run)).rejects.toThrow("is not run here")
  }
  expect(runs).toBe(0)
  await expect(dryRun("manina serve --stop")).rejects.toThrow("is not run here")
  expect(await dryRunAll(["manina devices", "manina help"], run)).toHaveLength(2)
})

test("an example that would read steps from stdin or from outside its own home is not run", async () => {
  let runs = 0
  const run = async () => (runs++, { code: 0, asked: [], said: "" })
  for (const line of [
    "manina run go --steps -",
    "manina run go --steps=-",
    "manina run go --steps /etc/hosts",
    "manina run go --steps ~/notes.txt",
    "manina run go --steps=sub/../../x",
    "manina intents add a go --steps ../steps.txt",
    "manina intent save a go --steps=/etc/hosts",
    // Windows: a drive, a drive's root, a share
    "manina run go --steps C:\\Users\\x\\steps.txt",
    "manina run go --steps C:/x.txt",
    "manina run go --steps C:x.txt",
    "manina run go --steps \\\\server\\share\\x.txt",
    // what the CLI reads after taking out --json, not the word after --steps
    "manina run go --steps --json -",
    "manina --json run go --steps /etc/hosts",
  ]) {
    await expect(dryRunAll([line], run)).rejects.toThrow("would be read from outside the run's own home")
  }
  // Options the CLI's parsing does not take (here or in a future version of the command) are not guessed at.
  await expect(dryRunAll(["manina run go --steps steps.txt --somewhere x"], run)).rejects.toThrow("could not be read as the CLI reads them")
  expect(runs).toBe(0)
  // After `--` it is the goal's text, not an option: nothing is read, and the example may run.
  expect(await dryRunAll(["manina run go -- --steps /etc/hosts", "manina run go --steps steps.txt --json"], run)).toHaveLength(2)
})

test("an example runs in a home of its own: its working directory, its settings, and the one steps file there", async () => {
  const [cwd, config] = [process.cwd(), process.env.MANINA_CONFIG_DIR]
  const ran = await dryRun('manina run "Show the iOS version in Settings" --steps steps.txt')
  expect(ran.asked[0]).toMatchObject({ path: "/runs", body: { steps: STEPS } })
  // and everything is as it was afterwards
  expect([process.cwd(), process.env.MANINA_CONFIG_DIR]).toEqual([cwd, config])
})

test("every manina command line the skill shows is taken as written by the program's own argument parsing", async () => {
  const shown = examples()
  expect(shown.length).toBeGreaterThan(12)
  // What the skill leaves for the agent to fill in, filled in: files are in the run's own home.
  const lines = shown.map((example) => example.replace("/tmp/phone.jpg", "phone.jpg").replace("FILE", "steps.txt").replace("X Y", "100 200").replace("TO_X TO_Y", "300 400"))
  for (const { line, ...ran } of await dryRunAll(lines)) {
    // `manina help` answers by itself, and `doctor` asks for each thing it checks and says what failed; every
    // other one gets as far as asking the server, once.
    if (line === "manina help") expect([ran.code, ran.asked]).toEqual([0, []])
    else if (line === "manina doctor") expect([ran.code, ran.said]).toEqual([1, expect.stringContaining("could not list devices: stand-in server")])
    else expect({ line, asked: ran.asked.length, said: ran.said }).toEqual({ line, asked: 1, said: expect.stringContaining("stand-in server") })
  }
  // Every command that acts on the phone is shown, and asks for what the skill says it does.
  const named = new Set(shown.map((line) => words(line)[1]))
  for (const command of PHONE_COMMANDS) expect(named).toContain(command)
  expect((await dryRun("manina press 100 200 --for 800")).asked[0]!.body).toEqual({ op: "press", x: 100, y: 200, ms: 800, phone: undefined })
  expect((await dryRun("manina screen phone.jpg --text --phone iphone")).asked[0]!.path).toBe("/phones/screen?phone=iphone&text=1")
  expect((await dryRun("manina drag 100 200 300 400 --hold 800")).asked[0]!.body).toEqual({ op: "drag", x: 100, y: 200, toX: 300, toY: 400, hold: 800, phone: undefined })
  expect((await dryRun('manina run "Show the iOS version in Settings" --steps steps.txt')).asked[0]).toMatchObject({ path: "/runs", body: { steps: STEPS } })
  expect((await dryRun('manina tap --text "Done"')).asked).toEqual([{ method: "post", path: "/phones/act", body: { op: "tap", text: "Done", phone: undefined } }])
  // And a line the program would not take is caught: a flag of the wrong command, a word too many, a misspelling.
  // `open` is not a command (yet): the skill must not lead the agent to it.
  for (const wrong of ["manina press 100 200 --hold 800", "manina tap 100 200 --for 800", "manina drag 100 200 --for 800", "manina wait", "manina back now", "manina swipe upward", "manina screens", "manina open 设置"]) {
    const ran = await dryRun(wrong)
    expect({ wrong, code: ran.code, asked: ran.asked }).toEqual({ wrong, code: 1, asked: [] })
  }
})

test("the skill starts from doctor, says how to name one of several phones, and where to report what went wrong", () => {
  const text = SKILL_FILES["SKILL.md"]!
  expect(text).toContain("manina doctor")
  expect(text).toContain("`--phone iphone`")
  expect(text).toContain("https://github.com/Manina-AI/manina/issues")
  // Small enough to be read whole at the start of every task: the rest is in references/.
  expect(Buffer.byteLength(text)).toBeLessThan(5000)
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

test("an unknown agent name gets the installer usage", () => {
  expect(() => skillCommand(new Output(true), ["install", "constructor"])).toThrow("manina skill install")
})

test("install writes the skill under the directory named, with a note of what it wrote", () => {
  const dir = home()
  skillCommand(new Output(true), ["install", "--to", dir])
  expect(read(dir, SKILL, "SKILL.md")).toBe(SKILL_FILES["SKILL.md"]!)
  expect(read(dir, SKILL, "references", "iphone.md")).toBe(SKILL_FILES["references/iphone.md"]!)
  expect(Object.keys(JSON.parse(read(dir, SKILL, MARK)).files).sort()).toEqual(Object.keys(SKILL_FILES).sort())
  // Again over its own: an update, not a refusal.
  skillCommand(new Output(true), ["install", "--to", dir])
  expect(() => skillCommand(new Output(true), ["install", "cursor"])).toThrow("manina skill install")
})

test("install and uninstall go where each agent is told to keep its files: CLAUDE_CONFIG_DIR, CODEX_HOME", () => {
  const h = home()
  const env = { CLAUDE_CONFIG_DIR: join(h, "claude-config"), CODEX_HOME: join(h, "codex-home") }
  const installed = manina(h, ["install", "--json"], env)
  expect(installed.code).toBe(0)
  expect(JSON.parse(installed.out).data.installed).toEqual([
    { agent: "claude", dir: join(h, "claude-config", "skills", SKILL) },
    { agent: "codex", dir: join(h, "codex-home", "skills", SKILL) },
  ])
  expect(read(h, "claude-config", "skills", SKILL, "SKILL.md")).toBe(SKILL_FILES["SKILL.md"]!)
  expect(read(h, "codex-home", "skills", SKILL, "SKILL.md")).toBe(SKILL_FILES["SKILL.md"]!)
  expect(existsSync(join(h, ".claude"))).toBe(false)
  expect(existsSync(join(h, ".agents"))).toBe(false)
  expect(manina(h, ["uninstall", "claude", "codex"], env).code).toBe(0)
  expect(readdirSync(join(h, "claude-config", "skills"))).toEqual([])
  expect(readdirSync(join(h, "codex-home", "skills"))).toEqual([])
  // Without them, the agents' own defaults.
  expect(manina(h, ["install", "claude", "codex"]).code).toBe(0)
  expect(existsSync(join(h, ".claude", "skills", SKILL, "SKILL.md"))).toBe(true)
  expect(existsSync(join(h, ".agents", "skills", SKILL, "SKILL.md"))).toBe(true)
})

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

test("a skill changed since Manina installed it is kept, unless --force", () => {
  const h = home()
  const skills = join(h, "skills")
  expect(manina(h, ["install", "--to", skills]).code).toBe(0)
  writeFileSync(join(skills, SKILL, "references", "pitfalls.md"), "my own notes\n")
  const again = manina(h, ["install", "--to", skills])
  expect(again.code).toBe(1)
  expect(again.err).toContain("was changed since Manina installed it (references/pitfalls.md)")
  const out = manina(h, ["uninstall", "--to", skills])
  expect(out.code).toBe(1)
  expect(read(skills, SKILL, "references", "pitfalls.md")).toBe("my own notes\n")
  expect(manina(h, ["uninstall", "--to", skills, "--force"]).code).toBe(0)
  expect(readdirSync(skills)).toEqual([])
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

test("uninstall preserves an empty phone folder without an installation marker", () => {
  const h = home()
  const dir = join(h, SKILL)
  mkdirSync(dir)
  const { ino } = statSync(dir)
  for (const flags of [[], ["--force"]]) {
    const out = manina(h, ["uninstall", "--to", h, ...flags])
    expect([out.code, out.out.trim()]).toEqual([0, `left ${dir}: a skill Manina did not install`])
    expect(statSync(dir).ino).toBe(ino)
  }
})

test("the note's file names are used only inside the skill: one pointing out of it makes the note not Manina's", () => {
  const h = home()
  const skills = join(h, "skills")
  expect(manina(h, ["install", "--to", skills]).code).toBe(0)
  writeFileSync(join(h, "victim.txt"), "keep me\n")
  const note = JSON.parse(read(skills, SKILL, MARK))
  note.files["../../victim.txt"] = createHash("sha256").update("keep me\n").digest("hex")
  writeFileSync(join(skills, SKILL, MARK), JSON.stringify(note))
  for (const force of [[], ["--force"]]) {
    const out = manina(h, ["uninstall", "--to", skills, ...force])
    expect([out.code, out.out.trim()]).toEqual([0, `left ${join(skills, SKILL)}: a skill Manina did not install`])
  }
  expect(read(h, "victim.txt")).toBe("keep me\n")
  expect(existsSync(join(skills, SKILL, "SKILL.md"))).toBe(true)
  // install takes it for someone else's too, and only --force writes over it, inside the skill.
  expect(manina(h, ["install", "--to", skills]).err).toContain("is not a note Manina wrote")
  expect(manina(h, ["install", "--to", skills, "--force"]).code).toBe(0)
  expect(read(h, "victim.txt")).toBe("keep me\n")
})

test("nothing is written through a symbolic link, with --force or without", () => {
  const h = home()
  const skills = join(h, "skills")
  const elsewhere = join(h, "elsewhere")
  mkdirSync(elsewhere)
  expect(manina(h, ["install", "--to", skills]).code).toBe(0)
  rmSync(join(skills, SKILL, "references"), { recursive: true })
  symlinkSync(elsewhere, join(skills, SKILL, "references"))
  const linked = manina(h, ["install", "--to", skills, "--force"])
  expect(linked.code).toBe(1)
  expect(linked.err).toContain(`nothing was installed: ${join(skills, SKILL, "references")} is a symbolic link. Move it out of the way first`)
  expect(readdirSync(elsewhere)).toEqual([])
  // The note itself, and the skill's own folder, as links.
  rmSync(join(skills, SKILL, "references"))
  writeFileSync(join(h, "note.json"), "{}")
  rmSync(join(skills, SKILL, MARK))
  symlinkSync(join(h, "note.json"), join(skills, SKILL, MARK))
  expect(manina(h, ["install", "--to", skills, "--force"]).err).toContain(`${join(skills, SKILL, MARK)} is not a plain file`)
  expect(read(h, "note.json")).toBe("{}")
  const other = join(h, "other")
  mkdirSync(join(other, "linked"), { recursive: true })
  symlinkSync(join(other, "linked"), join(other, SKILL))
  expect(manina(h, ["install", "--to", other, "--force"]).err).toContain(`${join(other, SKILL)} is a symbolic link: Manina writes no skill through one`)
  expect(readdirSync(join(other, "linked"))).toEqual([])
  const left = manina(h, ["uninstall", "--to", other, "--force"])
  expect([left.code, left.out.trim()]).toEqual([0, `left ${join(other, SKILL)}: a symbolic link, not a skill Manina installed`])
  expect(lstatSync(join(other, SKILL)).isSymbolicLink()).toBe(true)
})

test("an upgrade does not write over a file of the person's that the new version adds", () => {
  const h = home()
  const skills = join(h, "skills")
  expect(manina(h, ["install", "--to", skills]).code).toBe(0)
  // As if the version installed had no references/iphone.md, and the person put their own there.
  const note = JSON.parse(read(skills, SKILL, MARK))
  delete note.files["references/iphone.md"]
  writeFileSync(join(skills, SKILL, MARK), JSON.stringify(note))
  writeFileSync(join(skills, SKILL, "references", "iphone.md"), "mine\n")
  const out = manina(h, ["install", "--to", skills])
  expect(out.code).toBe(1)
  expect(out.err).toContain(`${join(skills, SKILL, "references", "iphone.md")} is not Manina's, and this version would write over it`)
  expect(read(skills, SKILL, "references", "iphone.md")).toBe("mine\n")
  expect(manina(h, ["install", "--to", skills, "--force"]).code).toBe(0)
  expect(read(skills, SKILL, "references", "iphone.md")).toBe(SKILL_FILES["references/iphone.md"]!)
})

test("a place that cannot take the skill is found before anything is written anywhere, even with --force", () => {
  // A plain file named references, in someone's skill that --force would write over.
  const h = home()
  const theirs = join(h, "skills", SKILL)
  mkdirSync(theirs, { recursive: true })
  writeFileSync(join(theirs, "SKILL.md"), "theirs\n")
  writeFileSync(join(theirs, "references"), "a file\n")
  const forced = manina(h, ["install", "--to", join(h, "skills"), "--force"])
  expect([forced.code, forced.err.trim()]).toEqual([1, `manina: nothing was installed: ${join(theirs, "references")} is a file, not a folder. Move it out of the way first`])
  expect(readdirSync(theirs).sort()).toEqual(["SKILL.md", "references"])
  expect(read(theirs, "SKILL.md")).toBe("theirs\n")
  // Two agents, the second one's configuration folder a plain file: the first is not installed either.
  const env = { CLAUDE_CONFIG_DIR: join(h, "claude-config"), CODEX_HOME: join(h, "codex-home") }
  writeFileSync(join(h, "codex-home"), "a file\n")
  const two = manina(h, ["install"], env)
  expect([two.code, two.err.trim()]).toEqual([1, `manina: nothing was installed: ${join(h, "codex-home")} is a file, not a folder. Move it out of the way first`])
  expect(existsSync(join(h, "claude-config"))).toBe(false)
  // uninstall of a plain file named phone: left, said in a sentence.
  writeFileSync(join(h, "skills2"), "")
  mkdirSync(join(h, "s3"))
  writeFileSync(join(h, "s3", SKILL), "a file\n")
  const left = manina(h, ["uninstall", "--to", join(h, "s3")])
  expect([left.code, left.out.trim(), left.err]).toEqual([0, `left ${join(h, "s3", SKILL)}: a file, not a skill folder`, ""])
})

test("a write that fails part way puts back what was there, in every place", () => {
  const h = home()
  const env = { CLAUDE_CONFIG_DIR: join(h, "claude-config"), CODEX_HOME: join(h, "codex-home") }
  // The second place passes the checks but cannot be written: its skills folder is read-only.
  mkdirSync(join(h, "codex-home", "skills"), { recursive: true })
  chmodSync(join(h, "codex-home", "skills"), 0o500)
  try {
    const out = manina(h, ["install"], env)
    expect(out.code).toBe(1)
    expect(out.err.trim()).toBe(`manina: the skill could not be installed, and nothing was changed: ${join(h, "codex-home", "skills", SKILL)}: permission denied`)
    expect(existsSync(join(h, "claude-config"))).toBe(false)
  } finally {
    chmodSync(join(h, "codex-home", "skills"), 0o700)
  }
  // An update over someone's skill (with --force) that fails: their files are as they were, and no note.
  const theirs = join(h, "skills", SKILL)
  mkdirSync(join(theirs, "references"), { recursive: true })
  writeFileSync(join(theirs, "SKILL.md"), "theirs\n")
  chmodSync(join(theirs, "references"), 0o500)
  try {
    const out = manina(h, ["install", "--to", join(h, "skills"), "--force"])
    expect(out.code).toBe(1)
    expect(out.err).toContain("permission denied")
  } finally {
    chmodSync(join(theirs, "references"), 0o700)
  }
  expect(readdirSync(theirs, { recursive: true }).sort()).toEqual(["SKILL.md", "references"])
  expect(read(theirs, "SKILL.md")).toBe("theirs\n")
})

test("a failed install puts back each file as it was: the same file, with its mode", () => {
  const h = home()
  const env = { CLAUDE_CONFIG_DIR: join(h, "claude-config"), CODEX_HOME: join(h, "codex-home") }
  // The first place holds someone's skill, readable by its owner only; the second cannot be written.
  const theirs = join(h, "claude-config", "skills", SKILL)
  mkdirSync(theirs, { recursive: true })
  writeFileSync(join(theirs, "SKILL.md"), "theirs\n", { mode: 0o600 })
  chmodSync(join(theirs, "SKILL.md"), 0o600)
  const before = statSync(join(theirs, "SKILL.md"))
  mkdirSync(join(h, "codex-home", "skills"), { recursive: true })
  chmodSync(join(h, "codex-home", "skills"), 0o500)
  try {
    const out = manina(h, ["install", "--force"], env)
    expect(out.code).toBe(1)
    expect(out.err.trim()).toBe(`manina: the skill could not be installed, and nothing was changed: ${join(h, "codex-home", "skills", SKILL)}: permission denied`)
  } finally {
    chmodSync(join(h, "codex-home", "skills"), 0o700)
  }
  const after = statSync(join(theirs, "SKILL.md"))
  expect(read(theirs, "SKILL.md")).toBe("theirs\n")
  expect([after.mode & 0o777, after.ino, after.uid]).toEqual([0o600, before.ino, before.uid])
  expect(readdirSync(theirs)).toEqual(["SKILL.md"])
})

test("an uninstall that cannot take out every place takes out none, and says so", () => {
  const h = home()
  const env = { CLAUDE_CONFIG_DIR: join(h, "claude-config"), CODEX_HOME: join(h, "codex-home") }
  expect(manina(h, ["install"], env).code).toBe(0)
  const first = join(h, "claude-config", "skills", SKILL)
  const second = join(h, "codex-home", "skills", SKILL)
  const listing = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort()
  const was = [listing(first), listing(second)]
  // Only the second place's references folder is read-only.
  chmodSync(join(second, "references"), 0o500)
  try {
    const out = manina(h, ["uninstall"], env)
    expect(out.code).toBe(1)
    expect(out.err.trim()).toBe(`manina: nothing was taken out: ${join(second, "references")}: permission denied`)
    expect([listing(first), listing(second)]).toEqual(was)
    expect(read(second, "SKILL.md")).toBe(SKILL_FILES["SKILL.md"]!)
  } finally {
    chmodSync(join(second, "references"), 0o700)
  }
  // Writable again, it all comes out.
  expect(manina(h, ["uninstall"], env).code).toBe(0)
  expect([existsSync(first), existsSync(second)]).toEqual([false, false])
})

test("two agents that keep their skills in the same folder get one install and one uninstall", () => {
  const h = home()
  const shared = join(h, "agents")
  mkdirSync(shared)
  symlinkSync(shared, join(h, "linked"))
  for (const env of [
    { CLAUDE_CONFIG_DIR: shared, CODEX_HOME: shared },
    { CLAUDE_CONFIG_DIR: shared, CODEX_HOME: join(h, "linked") },
  ]) {
    const installed = manina(h, ["install"], env)
    expect([installed.code, installed.err]).toEqual([0, ""])
    expect(installed.out.split("\n")[0]).toBe(`Claude Code, Codex: ${join(shared, "skills", SKILL)}`)
    expect(read(shared, "skills", SKILL, "SKILL.md")).toBe(SKILL_FILES["SKILL.md"]!)
    const removed = manina(h, ["uninstall", "--json"], env)
    expect([removed.code, removed.err]).toEqual([0, ""])
    expect(JSON.parse(removed.out).data.removed.map((r: { agent: string }) => r.agent)).toEqual(["claude", "codex"])
    expect(readdirSync(join(shared, "skills"))).toEqual([])
  }
})

test.skipIf(process.platform !== "darwin")("a file that will not move, though its folder is writable, puts every moved file back", () => {
  const h = home()
  const env = { CLAUDE_CONFIG_DIR: join(h, "claude-config"), CODEX_HOME: join(h, "codex-home") }
  expect(manina(h, ["install"], env).code).toBe(0)
  const first = join(h, "claude-config", "skills", SKILL)
  const second = join(h, "codex-home", "skills", SKILL)
  const listing = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort()
  const was = [listing(first), listing(second)]
  const locked = join(second, "references", "pitfalls.md")
  Bun.spawnSync(["chflags", "uchg", locked]) // immutable: renaming it is not permitted
  try {
    const out = manina(h, ["uninstall"], env)
    expect(out.code).toBe(1)
    expect(out.err.trim()).toBe(`manina: nothing was taken out: ${locked}: not permitted`)
    expect([listing(first), listing(second)]).toEqual(was)
  } finally {
    Bun.spawnSync(["chflags", "nouchg", locked])
  }
  expect(manina(h, ["uninstall"], env).code).toBe(0)
})

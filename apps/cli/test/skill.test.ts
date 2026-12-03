import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Output } from "../src/output.ts"
import { PHONE_COMMANDS } from "../src/phone.ts"
import { MARK, SKILL, SKILL_FILES, skillCommand } from "../src/skill.ts"

const root = join(import.meta.dir, "../../..")
const usage = Bun.spawnSync(["bun", join(root, "apps/cli/src/index.ts"), "help"]).stdout.toString()

test("the skill is one both Claude Code and Codex take: a name that is its directory's, and a description", () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(SKILL_FILES["SKILL.md"]!)![1]!
  const fields = Object.fromEntries(front.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]))
  expect(Object.keys(fields).sort()).toEqual(["description", "name"])
  expect(fields.name).toBe(SKILL)
  expect(fields.name).toMatch(/^[a-z0-9-]{1,64}$/)
  expect(fields.description!.length).toBeLessThanOrEqual(1024)
  expect(readdirSync(join(root, "skills"))).toEqual([SKILL])
})

test("every file of the skill is in the program, and every file it links to is one of them", () => {
  const onDisk = (dir: string, under = ""): string[] => readdirSync(join(dir, under), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? onDisk(dir, join(under, e.name)) : [join(under, e.name)]))
  expect(Object.keys(SKILL_FILES).sort()).toEqual(onDisk(join(root, "skills", SKILL)).sort())
  for (const [file, text] of Object.entries(SKILL_FILES)) {
    for (const [, link] of text.matchAll(/\]\((?!#|https?:)([^)#]+)/g)) expect(Object.keys(SKILL_FILES)).toContain(join(file, "..", link!))
  }
})

test("every manina command the skill names is a command of this program", () => {
  // the left column of the usage: "tap X Y | press X Y [--for MS]   a tap, ..." names tap and press
  const known = new Set(usage.split("\n").filter((line) => /^  [a-z]/.test(line)).flatMap((line) => line.trim().split(/\s{2,}/)[0]!.split(" | ").map((part) => part.split(" ")[0]!)))
  known.add("help") // what prints the usage
  for (const command of PHONE_COMMANDS) expect(known).toContain(command)
  const named = new Set(Object.values(SKILL_FILES).flatMap((text) => [...text.matchAll(/`manina ([a-z]+)\b/g)].map((m) => m[1]!)))
  expect(named.size).toBeGreaterThan(8)
  for (const command of named) expect(known).toContain(command)
})

test("with several phones, the skill names the phone at the first look and reads the answer from the JSON", () => {
  const text = SKILL_FILES["SKILL.md"]!
  expect(text).toContain("manina screen /tmp/phone.jpg --text --json --phone iphone")
  expect(text).toContain("`data.phone`")
  expect(text).toContain("`data.file`")
  expect(text).toContain('{"status":"error"')
})

test("every flag the skill gives a manina command is one that command takes", () => {
  // --json is every command's, --phone every one that acts on a phone; the rest are in the command's usage line.
  // a usage line's left column, for each command it names: "tap X Y | press X Y [--for MS]" for tap and for press
  const columns = usage.split("\n").filter((line) => /^  [a-z]/.test(line)).flatMap((line) => line.trim().split(/\s{2,}/)[0]!.split(" | ").map((part) => [part.split(" ")[0]!, part] as const))
  for (const text of Object.values(SKILL_FILES)) {
    for (const [, command, rest] of text.matchAll(/manina ([a-z]+)([^`\n]*)/g)) {
      for (const [flag] of rest!.matchAll(/--[a-z]+/g)) {
        if (flag === "--json" || (flag === "--phone" && [...PHONE_COMMANDS, "find", "run"].includes(command!))) continue
        expect(columns.filter(([name]) => name === command).map(([, part]) => part).join(" ")).toContain(flag)
      }
    }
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

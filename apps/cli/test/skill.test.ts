import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Output } from "../src/output.ts"
import { PHONE_COMMANDS } from "../src/phone.ts"
import { SKILL, SKILL_FILES, skillCommand } from "../src/skill.ts"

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
  for (const command of PHONE_COMMANDS) expect(known).toContain(command)
  const named = new Set(Object.values(SKILL_FILES).flatMap((text) => [...text.matchAll(/`manina ([a-z]+)\b/g)].map((m) => m[1]!)))
  expect(named.size).toBeGreaterThan(8)
  for (const command of named) expect(known).toContain(command)
})

test("install writes the skill under the directory named", () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-skill-"))
  skillCommand(new Output(true), ["install", "--to", dir])
  expect(readFileSync(join(dir, SKILL, "SKILL.md"), "utf8")).toBe(SKILL_FILES["SKILL.md"]!)
  expect(readFileSync(join(dir, SKILL, "references", "iphone.md"), "utf8")).toBe(SKILL_FILES["references/iphone.md"]!)
  expect(() => skillCommand(new Output(true), ["install", "cursor"])).toThrow("manina skill install")
})

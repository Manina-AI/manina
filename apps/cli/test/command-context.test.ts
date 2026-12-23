import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { skillState } from "../src/command-context.ts"
import { MARK, SKILL, SKILL_FILES } from "../src/skill.ts"

const before = process.env.CLAUDE_CONFIG_DIR
afterEach(() => {
  if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = before
})

test("the installed skill is this version's, an older one of Manina's, someone else's or not there", () => {
  const home = (process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-context-")))
  const put = (file: string, text: string) => {
    const at = join(home, "skills", SKILL, file)
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, text)
  }
  expect(skillState("claude_code")).toBe("none")
  for (const [file, text] of Object.entries(SKILL_FILES)) put(file, text)
  expect(skillState("claude_code")).toBe("current")
  put("SKILL.md", "an older text")
  expect(skillState("claude_code")).toBe("other")
  put(MARK, "{}")
  expect(skillState("claude_code")).toBe("stale")
})

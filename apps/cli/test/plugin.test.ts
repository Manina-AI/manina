import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "../../..")
const json = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"))

test("the Claude Code plugin carries the release's version and points at the skill", () => {
  const plugin = json("skills/.claude-plugin/plugin.json")
  expect(plugin.version).toBe(json("package.json").version)
  expect(existsSync(join(root, "skills", plugin.icon))).toBe(true)
  expect(existsSync(join(root, "skills/phone/SKILL.md"))).toBe(true)
  const market = json(".claude-plugin/marketplace.json")
  expect(market.plugins.map((p: { name: string; source: string }) => [p.name, p.source])).toEqual([[plugin.name, "./skills"]])
})

test("the Claude Code plugin's MCP server is the installed command line's", () => {
  expect(json("skills/.mcp.json").mcpServers).toEqual({ manina: { command: "manina", args: ["mcp"] } })
})

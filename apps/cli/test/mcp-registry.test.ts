import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "../../..")
const json = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"))

test("server.json names the npm package of this release, which names it back", () => {
  const server = json("server.json")
  const npm = json("npm/package.json")
  expect(npm.mcpName).toBe(server.name)
  expect(server.version).toBe(json("package.json").version)
  expect(server.packages).toEqual([expect.objectContaining({ registryType: "npm", identifier: npm.name, version: server.version, transport: { type: "stdio" }, packageArguments: [{ type: "positional", value: "mcp" }] })])
  expect(server.description.length).toBeLessThanOrEqual(100)
})

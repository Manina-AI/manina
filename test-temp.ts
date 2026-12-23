// Loaded before every test file (bunfig.toml): the temporary files and folders the tests make, and the caches of the
// programs they start with HOME in one of them, go in one folder of this run's, removed when the run ends. Without
// it they stayed, a few MB each, at every `bun test`. Its name is short: a socket's path has a length limit.
import { afterAll } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const run = mkdtempSync(join(tmpdir(), "m"))
process.env.TMPDIR = run
afterAll(() => rmSync(run, { recursive: true, force: true }))

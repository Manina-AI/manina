import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("feedback previews, refused delivery and a private offline export", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "manina-"))
  const ids: string[] = []
  let status = 429
  const stand = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const { feedback_id } = await request.json() as { feedback_id: string }
      ids.push(feedback_id)
      return Response.json({ id: feedback_id, ...(status === 429 ? { error: { message: "sensitive" } } : {}) }, { status })
    },
  })
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "feedback", "--json", ...args], {
      cwd, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, MANINA_CONFIG_DIR: cwd, MANINA_SITE: "http://site.test", MANINA_API: `http://127.0.0.1:${stand.port}`, MANINA_TELEMETRY: "0", MANINA_NO_UPDATE_CHECK: "1" },
    })
    const result = JSON.parse(await new Response(child.stdout).text())
    return { ...result, code: await child.exited }
  }
  try {
    expect((await run("sample")).data.sent).toBe(false)
    expect((await run("sample", "--show")).data.feedback_id).toBeUndefined()
    const issue = await run("sensitive", "--github", "--no-open", "--yes", "--contact", "private")
    expect(issue.data).toEqual({ sent: false, url: "https://github.com/Manina-AI/manina/issues/new?labels=feedback" })
    expect(ids).toHaveLength(0)
    const refused = await run("sensitive", "--yes")
    expect(refused).toMatchObject({ code: 1, status: "error" })
    expect(refused.error).toContain("support@manina.ai")
    expect(JSON.stringify(refused)).not.toContain(ids[0]!)
    expect(refused.error).not.toMatch(/github|sensitive/i)
    const exported = await run("--export")
    expect(exported.data).toMatchObject({ sent: false, support: "support@manina.ai" })
    const file = join(cwd, exported.data.file)
    const log = readFileSync(file, "utf8")
    expect(log).toContain("Last failed delivery: feedback HTTP 429")
    for (const value of [ids[0]!, cwd, "sensitive", "private"]) expect(log).not.toContain(value)
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0)
    writeFileSync(join(cwd, "feedback-status"), JSON.stringify({ endpoint: "sensitive", status: "private" }))
    const next = join(cwd, (await run("--export")).data.file)
    expect(readFileSync(next, "utf8")).not.toMatch(/sensitive|private/)
    expect(ids).toHaveLength(1)
    status = 201
    expect((await run("sample", "--yes")).data).toMatchObject({ sent: true, id: ids[1] })
  } finally {
    stand.stop(true)
  }
}, 30_000)

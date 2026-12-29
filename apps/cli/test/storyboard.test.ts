import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { main } from "../src/main.ts"
import { renderStoryboardSvg } from "../src/storyboard.ts"

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

test("renderStoryboardSvg auto-detects English and Chinese and marks tap/drag steps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-sb-"))
  try {
    const img = join(dir, "s.png")
    writeFileSync(img, PNG_1X1)
    const en = await renderStoryboardSvg({
      title: "Replay",
      steps: [
        { image: img, title: "Open", note: "Tap item", action: "tap", x: 10, y: 20 },
        { image: img, title: "Scroll", note: "Picker", action: "drag", x: 10, y: 80, toX: 10, toY: 20 },
      ],
    })
    expect(en.lang).toBe("en")
    expect(en.svg).toContain("Red = tap")
    expect(en.svg).toContain("<circle")
    expect(en.svg).toContain("<line")

    const zh = await renderStoryboardSvg({
      title: "操作回放",
      steps: [{ image: img, title: "微信列表", note: "点击联系人", action: "tap", x: 10, y: 20 }],
    })
    expect(zh.lang).toBe("zh")
    expect(zh.svg).toContain("红圈 = 点击")
    expect(zh.svg).toContain("点击联系人")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the skill's storyboard example makes one picture from a manifest, its images found beside the manifest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-sb-"))
  const cwd = process.cwd()
  const log = console.log
  try {
    for (const name of ["step1.png", "step2.png"]) writeFileSync(join(dir, name), PNG_1X1)
    const steps = { title: "Turn on Dark Mode", steps: [{ image: "step1.png", title: "Settings", action: "tap", x: 0, y: 0 }, { image: "step2.png", action: "done" }] }
    // With a byte order mark, as Windows PowerShell 5.1 writes UTF-8.
    writeFileSync(join(dir, "steps.json"), "\uFEFF" + JSON.stringify(steps))
    process.chdir(tmpdir())
    console.log = () => {}
    expect(await main(["storyboard", "--steps", join(dir, "steps.json"), "--out", join(dir, "replay.svg")], async () => { throw new Error("no server") })).toBe(0)
    const svg = readFileSync(join(dir, "replay.svg"), "utf8")
    expect(svg.match(/<image /g)).toHaveLength(2)
    expect(svg).toContain("Turn on Dark Mode")
  } finally {
    console.log = log
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("storyboard --runs: the steps of the last runs on the pictures kept of them, oldest first, each tap where it went", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-sb-"))
  const was = process.env.MANINA_CONFIG_DIR
  process.env.MANINA_CONFIG_DIR = dir
  try {
    const { fromRuns } = await import("../src/storyboard.ts")
    for (const id of ["a", "b"]) {
      mkdirSync(join(dir, "replay", id), { recursive: true })
      writeFileSync(join(dir, "replay", id, "1.jpg"), PNG_1X1)
    }
    const run = (id: string, goal: string) => ({ id, goal, steps: [{ n: 1, op: "TAP", text: "Tap Search", at: { x: 500, y: 500 } }, { n: 2, op: "DONE" }] }) as never
    const manifest = await fromRuns([run("a", "first"), run("b", "second")])
    expect(manifest.steps.map((s) => [s.note, s.action, s.x])).toEqual([["first", "tap", 1], ["second", "tap", 1]])
  } finally {
    if (was === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = was
    rmSync(dir, { recursive: true, force: true })
  }
})

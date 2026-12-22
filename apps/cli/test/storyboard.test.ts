import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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

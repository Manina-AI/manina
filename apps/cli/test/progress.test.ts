import { expect, spyOn, test } from "bun:test"
import { Output } from "../src/output.ts"
import { barLine } from "../src/progress.ts"

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "")

test("a download's line never wraps: in a narrower terminal the speed goes first, then the amount, then the bar", () => {
  const at = (columns: number) => plain(barLine("Downloading manina 1.2.3", { got: 35 * 2 ** 20, total: 70 * 2 ** 20, rate: 12 * 2 ** 20 }, columns))
  expect(at(100)).toBe("Downloading manina 1.2.3  ━━━━━━━━━━━━────────────  50%  35/70 MB  12 MB/s")
  expect(at(70)).toBe("Downloading manina 1.2.3  ━━━━━━━━━━━━────────────  50%  35/70 MB")
  expect(at(40)).toBe("Downloading manina 1.2.3  50%")
  for (let columns = 1; columns < 100; columns++) expect(at(columns).length).toBeLessThan(Math.max(2, columns))
  expect(plain(barLine("Downloading manina 1.2.3", { got: 35 * 2 ** 20 }))).toBe("Downloading manina 1.2.3  35 MB")
})

test("in a terminal a download and what is waited for stay one line, gone when the result comes; elsewhere each is said once", () => {
  const tty = process.stderr.isTTY
  const term = process.env.TERM
  const drawn: string[] = []
  const said: string[] = []
  const mocks = [spyOn(process.stderr, "write").mockImplementation((text) => (drawn.push(String(text)), true)), spyOn(console, "error").mockImplementation((text) => void said.push(text)), spyOn(console, "log").mockImplementation((text) => void said.push(text))]
  const download = () => {
    const out = new Output(false)
    const progress = out.progress("Downloading x")
    for (const got of [1, 50, 100]) progress.at(got, 100)
    out.status("Installing x…")
    out.print({}, "Updated.")
  }
  try {
    process.env.TERM = "xterm"
    process.stderr.isTTY = true
    download()
    expect(said).toEqual(["Updated."])
    expect(drawn.every((text) => text.startsWith("\r\x1b[2K") && !text.includes("\n"))).toBe(true)
    expect(drawn.at(-1)).toBe("\r\x1b[2K")
    drawn.length = said.length = 0
    process.stderr.isTTY = false
    download()
    expect([drawn, said]).toEqual([[], ["Downloading x…", "Installing x…", "Updated."]])
  } finally {
    for (const mock of mocks) mock.mockRestore()
    process.stderr.isTTY = tty
    if (term === undefined) delete process.env.TERM
    else process.env.TERM = term
  }
})

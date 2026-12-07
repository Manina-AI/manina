import { expect, test } from "bun:test"
import { colorAllowed, colorDepth, rainbow, rainbowAt, brand } from "../src/theme.ts"
import { paint } from "../src/output.ts"
import { MASCOT } from "../src/tui/mascot-art.ts"

test("colour is off with NO_COLOR, FORCE_COLOR=0 or TERM=dumb, and on otherwise", () => {
  expect(colorAllowed({})).toBe(true)
  expect(colorAllowed({ NO_COLOR: "1" })).toBe(false)
  // https://no-color.org: set and empty does not count.
  expect(colorAllowed({ NO_COLOR: "" })).toBe(true)
  expect(colorAllowed({ FORCE_COLOR: "0" })).toBe(false)
  expect(colorAllowed({ TERM: "dumb" })).toBe(false)
})

test("the colour depth follows what the terminal says it takes", () => {
  expect(colorDepth({ COLORTERM: "truecolor", TERM: "xterm-256color" })).toBe("full")
  expect(colorDepth({ TERM_PROGRAM: "iTerm.app" })).toBe("full")
  expect(colorDepth({ TERM: "xterm-256color" })).toBe("256")
  expect(colorDepth({ TERM: "xterm" })).toBe("16")
  expect(colorDepth({ COLORTERM: "truecolor", NO_COLOR: "1" })).toBe("none")
})

test("the rainbow runs from the site's first colour to its last", () => {
  expect(rainbowAt(0)).toBe(brand.rainbow[0])
  expect(rainbowAt(1)).toBe(brand.rainbow.at(-1)!)
  expect(rainbow(27)).toHaveLength(27)
  expect(rainbow(27).every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true)
})

test("plain output keeps to the basic colours", () => {
  expect(paint("good", "ok", true)).toBe("\x1b[32mok\x1b[39m")
  expect(paint("bad", "x", false)).toBe("x")
})

test("every frame of the character is seven rows of fourteen cells, at every depth", () => {
  for (const depth of Object.values(MASCOT))
    for (const frame of Object.values(depth)) {
      expect(frame).toHaveLength(7)
      for (const row of frame) expect(Bun.stringWidth(row)).toBe(14)
    }
  // Lines only means no colour at all.
  expect(Object.values(MASCOT.mono).flat().join("")).not.toContain("\x1b")
})

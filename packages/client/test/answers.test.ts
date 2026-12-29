import { expect, test } from "bun:test"
import { confirmCode, printable, readAnswer, readFinal } from "../src/index.ts"

test("only yes, no and Enter answer a question: anything else typed was meant as a message", () => {
  expect(readAnswer("y")).toBe(true)
  expect(readAnswer(" Yes ")).toBe(true)
  expect(readAnswer("")).toBe(true)
  expect(readAnswer("n")).toBe(false)
  expect(readAnswer("no")).toBe(false)
  expect(readAnswer("not that one, the second result")).toBeUndefined()
})

test("a step that publishes, sends, pays or deletes is done only for the code shown with its question", () => {
  expect(readFinal("4821", "4821")).toBe(true)
  expect(readFinal(" 4821 ", "4821")).toBe(true)
  // what could have been typed ahead, before the question and its code were there
  expect(readFinal("y", "4821")).toBeUndefined()
  expect(readFinal("yes", "4821")).toBeUndefined()
  expect(readFinal("4822", "4821")).toBeUndefined()
  expect(readFinal("open the next one", "4821")).toBeUndefined()
  // Enter is not a yes here, and no is no
  expect(readFinal("", "4821")).toBe(false)
  expect(readFinal("n", "4821")).toBe(false)
  for (let i = 0; i < 50; i++) expect(confirmCode()).toMatch(/^[1-9]\d{3}$/)
})

test("what a model or the phone wrote is printed without the characters a terminal acts on", () => {
  expect(printable("\u001b[2K\u001b[1Ait says 12\r\u0007\nnext\tline \u009b31m")).toBe("[2K[1Ait says 12\nnext\tline 31m")
})

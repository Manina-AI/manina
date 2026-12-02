import { expect, test } from "bun:test"
import { readAnswer } from "../src/tasks.ts"

test("only yes and no answer a question: anything else typed was meant as a message", () => {
  expect(readAnswer("y")).toBe(true)
  expect(readAnswer(" Yes ")).toBe(true)
  expect(readAnswer("n")).toBe(false)
  expect(readAnswer("no")).toBe(false)
  expect(readAnswer("")).toBe(true)
  // a final step takes a plain yes: Enter is not one
  expect(readAnswer("", true)).toBe(false)
  expect(readAnswer("yes", true)).toBe(true)
  expect(readAnswer("not that one, the second result")).toBeUndefined()
  expect(readAnswer("open the next one", true)).toBeUndefined()
})

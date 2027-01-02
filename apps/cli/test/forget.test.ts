import { expect, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import { iphone } from "../src/iphone.ts"
import { Output } from "../src/output.ts"
import { UsageError } from "../src/args.ts"

test("forget never chooses a default or accepts a piped confirmation", async () => {
  const sent: unknown[] = []
  const api = { post: async (...args: unknown[]) => (sent.push(args), { name: "work", id: "fixture" }) } as unknown as Connection
  for (const json of [true, false]) {
    const out = Object.assign(new Output(json), { print() {} })
    for (const args of [[], [""], ["  "], ["work", "other"]]) {
      await expect(iphone(api, out, ["forget", ...args], null)).rejects.toThrow(UsageError)
    }
    expect(sent).toEqual([])
    expect(await iphone(api, out, ["forget", "work"])).toBe(0)
    expect(sent.splice(0)).toEqual([["/iphone/forget/prepare", { phone: "iphone:work" }], ["/iphone/forget/commit", { name: "work", id: "fixture" }]])
  }
})

test("only the exact terminal confirmation submits the preview, never a default forget", async () => {
  const preview = { name: "work", id: "fixture" }
  const sent: unknown[] = []
  const api = { post: async (...args: unknown[]) => (sent.push(args), preview) } as unknown as Connection
  const out = Object.assign(new Output(false), { print() {}, need() {} })
  for (const answer of ["no", "", undefined, "yes", "forget other"]) {
    await expect(iphone(api, out, ["forget"], async () => answer)).rejects.toThrow(UsageError)
    expect(sent.splice(0)).toEqual([["/iphone/forget/prepare", {}]])
  }
  await expect(iphone(api, out, ["forget"], async () => { throw new Error("interrupted") })).rejects.toThrow()
  expect(sent.splice(0)).toEqual([["/iphone/forget/prepare", {}]])
  await expect(iphone(api, new Output(true), ["forget"], async () => "forget work")).rejects.toThrow(UsageError)
  expect(sent).toEqual([])
  expect(await iphone(api, out, ["forget"], async () => "forget work")).toBe(0)
  expect(sent).toEqual([["/iphone/forget/prepare", {}], ["/iphone/forget/commit", preview]])
})

test("a server without preview support never receives an unnamed forget", async () => {
  const paths: string[] = []
  const api = { post: async (path: string) => {
    paths.push(path)
    throw new ServerError("unknown route", 404)
  } } as unknown as Connection
  await expect(iphone(api, new Output(false), ["forget"], async () => "forget work")).rejects.toThrow(UsageError)
  expect(paths).toEqual(["/iphone/forget/prepare"])
})

test("a mismatch or a replaced server never falls back to a name-only request", async () => {
  for (const name of ["other", "work"]) {
    const paths: string[] = []
    const api = { post: async (path: string) => {
      paths.push(path)
      if (paths.length === 1) return { name, id: "fixture" }
      throw new ServerError("unknown confirmation", 404)
    } } as unknown as Connection
    await expect(iphone(api, new Output(true), ["forget", "Work"], null)).rejects.toThrow()
    expect(paths).toEqual(name === "work" ? ["/iphone/forget/prepare", "/iphone/forget/commit"] : ["/iphone/forget/prepare"])
  }
})

// The lookup the server hands its iPhone asks the brain the way main did: the resolver is called on the Phones that
// holds the phone, and the actor is given the shot and the text, nothing more. A real IPhone would start native
// helpers, so a stand-in takes its place in Phones for this file, and the real one is put back after it.

import { afterAll, expect, mock, test } from "bun:test"
import * as core from "@manina/core"
import { png } from "../../../packages/core/test/png.ts"

const real = { ...core }
class StandIn {
  locate?: core.Locator
  status() {
    return { paired: false, keyboard: false, mirroring: false, pairingSeconds: 0 }
  }
  async stop() {}
}
afterAll(() => {
  mock.module("@manina/core", () => real)
})

test("the iPhone's lookup calls the brain resolver on its Phones, and gives the actor only the shot and the text", async () => {
  mock.module("@manina/core", () => ({ ...real, IPhone: StandIn }))
  // A fresh copy of phones.ts, which takes the stand-in.
  const fresh = "../src/phones.ts?locator-test"
  const { Phones } = (await import(fresh)) as typeof import("../src/phones.ts")
  const keys: string[][] = []
  const brain: core.Brain = {
    actor: {
      id: "lab/strict",
      act: async () => {
        throw new Error("not asked")
      },
      locate: async (input) => {
        keys.push(Object.keys(input))
        if (Object.keys(input).join() !== "shot,text") throw new Error("unexpected keys: " + Object.keys(input).join())
        return { point: { x: input.shot.width * 0.083, y: input.shot.height * 0.067 }, on_screen: true, present_prob: 0.9 }
      },
    },
  }
  const receivers: unknown[] = []
  // A resolver written as a plain function that uses its receiver, as one could be on main.
  const phones = new Phones(function (this: unknown) {
    receivers.push(this)
    if (!(this instanceof Phones)) throw new Error("the resolver was called without its Phones")
    return brain
  })
  const held = phones.iphone() as unknown as StandIn
  expect(held).toBeInstanceOf(StandIn)
  expect(await held.locate!(png(390, 844, () => 0), "the back arrow")).toEqual([83, 67])
  expect(receivers).toEqual([phones])
  expect(keys).toEqual([["shot", "text"]])
  await phones.stop()
})

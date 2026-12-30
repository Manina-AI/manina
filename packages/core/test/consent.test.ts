import { expect, test } from "bun:test"
import { consentSheet } from "../src/consent.ts"
import type { Token } from "../src/device/view.ts"

const word = (text: string, top: number): Token => ({ text, left: 0.3, right: 0.7, top, bottom: top + 0.03 })

test("a first-launch Personalised Ads sheet is answered with Not Now; an account sheet is not answered", () => {
  const sheet = [word("Personalised Ads", 0.2), word("Turn On Personalised Ads", 0.7), word("Not Now", 0.78)]
  expect(consentSheet(sheet)).toMatchObject({ label: "Not Now" })
  expect(consentSheet([word("Personalised Ads", 0.2), word("Sign In", 0.5), word("Not Now", 0.78)])).toBeUndefined()
  expect(consentSheet([word("Settings", 0.1), word("Not Now", 0.8)])).toBeUndefined()
})

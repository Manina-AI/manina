import { expect, test } from "bun:test"
import { checksFolded, readRisks } from "../src/run.ts"
import { planLines } from "../src/act.ts"

const fold = (...lines: string[]) => planLines(checksFolded(readRisks(lines.map((l, i) => `${i + 1}. ${l}`).join("\n"))).plan)

test("a plan line that only checks the screen is the condition of the line after it, so the actor acts on every step", () => {
  expect(fold("Verify the profile shows @maninatest", 'Tap the "Edit profile" button below the avatar')).toEqual(['Tap the "Edit profile" button below the avatar (only if the profile shows @maninatest)'])
  expect(fold("确认当前账号是 @maninatest", "点击头像下方的编辑资料")).toEqual(["点击头像下方的编辑资料（仅当当前账号是 @maninatest）"])
  // The tag of the action line stays with it.
  const tagged = checksFolded(readRisks("1. Check that the draft reads Hello\n2. Tap Send [risk: send, asked]"))
  expect(tagged.risks).toEqual([{ kind: "send", asked: true }])
  // Kept as they are: a check that ends the plan, one followed by what to do when it fails, lines that act, and "make sure", which may mean turning it on.
  expect(fold("Tap General", "Verify the About row is shown")).toEqual(["Tap General", "Verify the About row is shown"])
  expect(fold("Verify the handle is @a", "If not, tap the account switcher at the top", "Tap Edit profile")).toEqual(["Verify the handle is @a", "If not, tap the account switcher at the top", "Tap Edit profile"])
  expect(fold("Check the box next to Terms", "Tap Next")).toEqual(["Check the box next to Terms", "Tap Next"])
  expect(fold("确认支付", "点击完成")).toEqual(["确认支付", "点击完成"])
  expect(fold("Make sure Wi-Fi is on", "Tap Wi-Fi")).toEqual(["Make sure Wi-Fi is on", "Tap Wi-Fi"])
})

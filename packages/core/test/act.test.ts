import { expect, test } from "bun:test"
import { appFromStep, chineseName, goalApp, appPackages, namedApp, pastedStep, sameApp, spotlightName, decide, formatPlan, historyLine, InvalidAnswerError, planLines, readAct, tapAction, textFromStep, typedText } from "../src/index.ts"

test("an answer is read and decided", () => {
  const r = readAct(
    `{"op":"TAP","op_prob":0.9,"step":"step 1","step_text":"Open Settings","point":{"x":100,"y":200},"present_prob":0.95,"confidence":0.9,"latency_ms":300,"plan":null}`,
  )
  expect(decide(r)).toEqual({ kind: "tap", x: 100, y: 200 })
  expect(decide({ ...r, opProb: 0.5 })).toEqual({ kind: "handback", reason: "unsure" })
  expect(() => readAct(`{"op":"JUMP","op_prob":0.9,"step":"x","latency_ms":1}`)).toThrow(InvalidAnswerError)
  expect(() => readAct("not json")).toThrow(InvalidAnswerError)
  expect(decide(readAct(`{"op":"DONE","op_prob":0.8,"step":"done","latency_ms":1}`)).kind).toBe("done")
  expect(decide(readAct(`{"op":"SWIPE_UP","op_prob":0.8,"step":"step 2","latency_ms":1}`))).toEqual({ kind: "swipe", direction: "up" })
})

test("history lines are what the model was trained on", () => {
  expect(historyLine(tapAction(270, 600, 540, 1200), true)).toBe(`{"action": "tap", "x": 500, "y": 500} -> screen changed`)
  expect(historyLine({ action: "type", text: "你好" })).toBe(`{"action": "type", "text": "你好"} -> unknown`)
})

test("a plan is renumbered", () => {
  expect(formatPlan(planLines("1. Open Settings\n\n2) Tap WLAN\n"))).toBe("1. Open Settings\n2. Tap WLAN")
})

test("steps name apps and text", () => {
  expect(appFromStep("3. 打开设置")).toBe("设置")
  expect(appFromStep("Open Settings")).toBe("Settings")
  expect(appFromStep("打开 某个不存在的应用")).toBe("")
  expect(appFromStep("打开备忘录")).toBe("备忘录")
  expect([appFromStep("打开钉钉"), spotlightName("微信"), spotlightName("淘宝"), spotlightName("Settings")]).toEqual(["钉钉", "WeChat", "淘宝", "Settings"])
  // iOS's own apps by the names it shows them under: for any phone, whose own `open` says when it has no such app.
  expect(appFromStep("打开 Safari")).toBe("Safari")
  expect(appFromStep("Open App Store")).toBe("App Store")
  // A goal with no plan written for it: the app is the first clause's.
  expect(appFromStep("打开时钟，用秒表开始计时，然后停止")).toBe("时钟")
  // A goal sent back as the step (no plan): reproduced on our test iPhone 13 Pro, it reopened Settings through Spotlight.
  expect(appFromStep("Open Settings and go to General, then Keyboard.")).toBe("Settings")
  expect(appFromStep("Open Settings then General")).toBe("Settings")
  expect(goalApp("Settings > General > Keyboard")).toBe("Settings")
  expect(goalApp("Open Settings › General")).toBe("Settings")
  expect(appFromStep("打开设置然后进入通用")).toBe("设置")
  // An app with no entry here is opened by the name the step gives it.
  expect([namedApp("Open TikTok"), namedApp("打开 Instagram"), namedApp("Open the camera roll and pick the newest video")]).toEqual(["TikTok", "Instagram", ""])
  expect(appPackages("微信")[0]).toBe("com.tencent.mm")
  expect(textFromStep(`输入"你好"`)).toBe("你好")
  expect(textFromStep("Type hello world")).toBe("hello world")
  expect(textFromStep("点输入框")).toBe("")
})

// The planner writes the iPhone's English name ("打开 Photos" for 打开相册), and
// on our test Android phone "Open Play Store" was opened by no package and by no name the phone shows.
test("Android apps by the names the planner writes", () => {
  expect([appPackages("Photos")[0], appPackages("Calendar")[0], appPackages("Play Store")[0]]).toEqual(["com.miui.gallery", "com.android.calendar", "com.android.vending"])
  expect([sameApp("相册", "Photos"), sameApp("设置", "Settings"), sameApp("Settings", "Calendar")]).toEqual([true, true, false])
})

test("the text a step of the person's own types: only a step that is just that", () => {
  expect(typedText('type "tea"')).toBe("tea")
  expect(typedText('  Type "  two spaces "  ')).toBe("  two spaces ")
  expect(typedText('type "a \\"quote\\" and \\\\"')).toBe('a "quote" and \\')
  expect(typedText("type: green tea ")).toBe("green tea")
  expect(typedText("type：茶")).toBe("茶")
  expect(typedText("输入：你好")).toBe("你好")
  expect(typedText("输入:你好")).toBe("你好")
  expect(typedText('输入"你好"')).toBe("你好")
  expect(typedText("输入“你好”")).toBe("你好")
  expect(typedText("输入「你好」")).toBe("你好")
  expect(typedText("type 你好")).toBe("你好")
  expect(typedText("Type  green tea ")).toBe("green tea")
  expect(typedText("type DELETE to confirm")).toBe("DELETE to confirm")
  expect(typedText("输入 你好，世界")).toBe("你好，世界")
  for (const step of ['type   "tea" then tap "Search"', '输入  “茶”后点搜索', 'Type "DELETE" to confirm', 'type "tea" then tap "Search"', 'type "unclosed', 'type "ends \\"', "typehello", "输入你好", "type “tea” now", "点输入框", "输入框", "在输入框输入：你好", "type:", 'type ""', "输入「」", "typed: x"]) {
    expect([step, typedText(step)]).toEqual([step, ""])
  }
})

test("KEY is an answer: a key of the keyboard is pressed", () => {
  expect(decide(readAct(`{"op":"KEY","op_prob":0.9,"step":"step 2","latency_ms":1}`))).toEqual({ kind: "key" })
})

test("a paste line of the person's own is shown to the model as the line that types its text", () => {
  expect(pastedStep('paste "CP-2015 吸锡带 2.0mm"')).toBe('type "CP-2015 吸锡带 2.0mm"')
  expect(pastedStep("粘贴 助焊膏")).toBe('type "助焊膏"')
  expect(pastedStep("paste: hello")).toBe('type "hello"')
  // What the clipboard holds is pasted as it is: no text of the line's own.
  expect(["Paste the link", "pastebin", "paste"].map(pastedStep)).toEqual([undefined, undefined, undefined])
})

test("an app asked for by its English name is also looked for under its Chinese one, but not Apple's own", () => {
  expect(chineseName("Taobao")).toBe("淘宝")
  expect(chineseName("Notes")).toBeUndefined()
})

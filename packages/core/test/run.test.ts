import { expect, spyOn, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ApiError, asksFirst, chatPlanner, Client, coded, credential, InvalidAnswerError, maninaBrain, removeCredential, saveCredential, Session, finalQuestion, InputError, isFinalStep, MODES, planLines, readRisks, ProviderError, listRuns, readAct, run as runTask, saveRun, type Actor, type ActResult, type Device, type Planner, type RunEvent, type Mode, type Risk, type RunStats } from "../src/index.ts"
import { png } from "./png.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that
// sets its own leaves neither it nor an unset one (the real folder) to the tests after it.
import { afterEach } from "bun:test"
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

/** A run without the real pauses for the screen to settle and for a WAIT. */
const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A fake phone (Android unless `source` says otherwise); it counts what it was asked to do, and its screen changes only when `live`. */
function phone(live = false, source = "adb") {
  const did: string[] = []
  let screen = 0
  const act = (what: string) => async () => {
    did.push(what)
    if (live) screen++
  }
  const device: Device = {
    name: "test phone",
    id: "test",
    source,
    frame: async () => png(540, 1170, (x, y) => (y > 100 && y < 100 + 40 * (screen % 20 + 1) && live ? 255 : 0)),
    tap: async (x, y) => act(`tap ${x} ${y}`)(),
    press: async (x, y, ms) => act(`press ${x} ${y} ${ms}`)(),
    drag: async (x, y, toX, toY) => act(`drag ${x} ${y} ${toX} ${toY}`)(),
    swipe: async (direction) => act("swipe " + direction)(),
    back: act("back"),
    home: act("home"),
    type: async (text) => act("type " + text)(),
    open: async (app) => act("open " + app)(),
  }
  return { device, did }
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })

// Without asking (once --yes), a target the actor says isn't on screen used to "continue" as if the person had done it, 13
// times in a real run (MIUI, 关于手机 below the fold), until --max-steps. It replans once, then ends as "needs".
test("no mode answers for the person", async () => {
  let plans = 0
  const planner: Planner = { id: "p", plan: async () => (plans++, "1. 打开设置\n2. 点关于手机") }
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "点关于手机", point: null, present_prob: 0.1, confidence: 0.1 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone()
  const result = await run({ actor, planner }, device, { goal: "Open About phone", maxSteps: 15, mode: "always" })
  expect(result.status).toBe("needs")
  expect(result.steps.length).toBeLessThanOrEqual(3)
  expect(did).toEqual([])
  expect(plans).toBe(2)
  expect(result.steps.some((step) => step.by === "you")).toBe(false)
})

test("a plan is followed to done: open by name, tap in device pixels, type the quoted text", async () => {
  const script = [
    answer({ step_text: "打开设置" }),
    answer({ step: "step 2", step_text: "Tap WLAN", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    answer({ op: "TYPE", step: "step 3", step_text: 'Type "hello"' }),
    answer({ op: "DONE", step: "done" }),
  ]
  const asked: string[] = []
  const planner: Planner = {
    id: "p",
    plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "type" ? "hello" : '1. 打开设置\n2. Tap WLAN\n3. Type "hello"'),
  }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone(true)
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "g", onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["open 设置", "tap 270 585", "type hello"])
  expect(asked).toEqual(["plan", "type"])
  expect(result.steps.map((s) => s.op)).toEqual(["TAP", "TAP", "TYPE", "DONE"])
  // "planning" is said for the plan, not for the text one step types
  expect(events.map((e) => e.type)).toEqual(["planning", "plan", "step", "step", "step", "step", "end"])
})

test("the person's own steps are used as written, and an unsure action is asked about", async () => {
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => answer({ op: "BACK", op_prob: 0.4, step_text: plan }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone()
  const questions: string[] = []
  const result = await run({ actor }, device, { goal: "g", steps: "Go back", ask: async (q) => (questions.push(q), false) })
  expect(result).toMatchObject({ status: "needs", planner: "own", plan: "1. Go back" })
  expect(questions).toEqual(["Manina isn't sure: BACK 1. Go back. Do it?"])
  expect(did).toEqual([])
})

test("a stopped run ends as stopped, and a run that goes nowhere ends at the limit", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "BACK", step_text: "Go back" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const stop = new AbortController()
  const { device } = phone(true)
  const going = run({ actor }, device, { goal: "g", steps: "Go back", signal: stop.signal, onEvent: (event) => event.type === "step" && stop.abort() })
  expect((await going).status).toBe("stopped")
  expect(await run({ actor }, phone(true).device, { goal: "g", steps: "Go back", maxSteps: 2 })).toMatchObject({ status: "max_steps", steps: { length: 2 } })
})

test("a step that sends, pays or deletes is the person's unless they said otherwise", async () => {
  expect(["Tap Send", "点击 发送", "Tap 支付", "Delete the note", "点击确认", "Tap the button that sends the draft", "Tap OK to have it deleted"].every(isFinalStep)).toBe(true)
  expect(["Tap WLAN", "Open Settings", "打开支付宝", "Type \"send me the file\" later"].map(isFinalStep)).toEqual([false, false, false, true])
  const sending = (): Actor => ({
    id: "a",
    act: async () => answer({ step_text: "Tap Send", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  })
  // Nobody to ask, and the goal does not ask for it: the step is left for the person.
  const alone = phone(true)
  expect(await run({ actor: sending() }, alone.device, { goal: "g", steps: "Tap Send", mode: "auto" })).toMatchObject({ status: "needs", text: expect.stringContaining("Tap Send") })
  expect(alone.did).toEqual([])
  // Asked, and told no.
  const asked: string[] = []
  const refused = phone(true)
  expect((await run({ actor: sending() }, refused.device, { goal: "g", steps: "Tap Send", ask: async (q) => (asked.push(q), false) })).status).toBe("needs")
  expect(asked).toEqual(["This step publishes, sends, pays or deletes: Tap Send. Do it?"])
  expect(refused.did).toEqual([])
  // Asked as a final step, and told yes.
  const agreed = phone(true)
  const finals: (boolean | undefined)[] = []
  await run({ actor: sending() }, agreed.device, { goal: "g", steps: "Tap Send", ask: async (_, final) => (finals.push(final), true), maxSteps: 1 })
  expect(finals).toEqual([true])
  expect(agreed.did).toEqual(["tap 270 585"])
  // The plan's own words count when the actor leaves the step's text out, and before a guess at an unsure step.
  for (const reply of [{ point: { x: 270, y: 585 }, present_prob: 0.9 }, { op_prob: 0.3, step_text: 'Type "DELETE"' }]) {
    const quiet = phone(true)
    const actor: Actor = { ...sending(), act: async () => answer(reply) }
    expect((await run({ actor }, quiet.device, { goal: "g", steps: 'Type "DELETE" to confirm' })).status).toBe("needs")
    expect(quiet.did).toEqual([])
  }
  // Not asked: the goal itself asks for it ("auto"), or nothing is asked ("always").
  for (const o of [{ goal: "Send the draft", mode: "auto" }, { goal: "g", mode: "always" }] as const) {
    const free = phone(true)
    await run({ actor: sending() }, free.device, { ...o, steps: "Tap Send", maxSteps: 1 })
    expect(free.did).toEqual(["tap 270 585"])
  }
  // "auto" still leaves it when the goal asks for something else, or says not to; so does a mode nobody knows.
  for (const o of [{ goal: "Delete the draft", mode: "auto" }, { goal: "Review the draft, do not send it", mode: "auto" }, { goal: "Send the draft", mode: "aks" as "ask" }] as const) {
    const kept = phone(true)
    expect((await run({ actor: sending() }, kept.device, { ...o, steps: "Tap Send" })).status).toBe("needs")
    expect(kept.did).toEqual([])
  }
  // A step number past the plan's end is its last step.
  const past = phone(true)
  const actor: Actor = { ...sending(), act: async () => ({ ...answer({ point: { x: 270, y: 585 }, present_prob: 0.9 }), step: "step 2" }) }
  expect((await run({ actor }, past.device, { goal: "g", steps: "Tap Delete" })).status).toBe("needs")
  expect(past.did).toEqual([])
})

// The bug hunt of 2026-12-04 and the reviews of #90: none of these was asked about first.
const FINAL_STEPS = ["Tap Buy", "点击购买", "点击转账", "Tap Subscribe", "Place order", "Tap \"Place your order\"", "Order now", "Transfer $20 to Sam", "Top up the card", "Donate", "Tip the driver", "Send a red packet", "点\"立即抢购\"", "点击订阅", "点击充值", "点\"下订单\"", "点\"汇款\"", "发红包给小王", "点开红包"]
  // However the button is spelled (the first review: "Top-Up" and "Place this order" went through unasked).
FINAL_STEPS.push("Tap Top-Up", "Tap Top Up", "Tap TopUp", "Tap TOP–UP", "Tap Place this order", "Tap \"Place my order\"", "点击 付 款", "Ｔａｐ Ｐａｙ")
  // Whatever the step sends or deletes (the second review: these two were taken for opening a page).
FINAL_STEPS.push("Send details to Alice", "删除列表中的旧条目", "Post the photo", "点击发布")
  // Opening or viewing a place, then doing one of them, is one too.
FINAL_STEPS.push("打开微信发送消息给小王", "Open the order and pay", "查看如何购买车票", "Open Settings and delete the profile")
  // Any "order", any amount, 发 with what it sends, and going to a button or doing more (the third review).
FINAL_STEPS.push("Tap Order", "Order a pizza", "Tap \"Order history\"", "Sort by order of date", "Send 20 USD to Sam", "Send USD20", "5 bucks", "给小王发消息", "Go to the Pay button and tap it", "Go to the Delete button and tap it", "Show the Pay button")
  // Any three capital letters or currency word beside a number, 发 four characters from what it sends, and any word for
  // doing away with something (the fourth review).
FINAL_STEPS.push("Send 20 CAD to Sam", "Send CHF20", "Send 20 euros to Sam", "Pay 1 euro", "Send 5 pounds", "Send 1000 yen", "Send 100 rupees", "Send 50 pesos", "Send 3 francs", "Send 10000 won", "Send 20 yuan", "转50英镑", "转100港币", "转200人民币", "给小王发一封电子邮件", "发一封email", "发个帖子", "Empty Trash", "Clear history", "Erase iPhone", "Wipe the phone", "Remove the photo", "Discard the draft", "Purge cache", "Trash the message", "清空回收站", "清除记录", "移除成员", "抹掉所有内容", "丢弃草稿")
// Only opening or viewing a place is not, whatever its name: "打开订阅列表" was asked about in the first review,
// "打开我的订阅" in the second.
const ORDINARY_STEPS = ["Open Settings", "Open Order history", "Open the App Store", "打开订单列表", "点\"购物车\"", "Tap Subscriptions", "打开订阅列表", "打开我的订阅", "Open my subscriptions", "打开购买记录", "Tap Payment methods", "打开充值页面", "Open the Top-Up page", "Go to checkout", "Open Trash", "Install 20 apps", "Set an alarm for 7 AM"]
// Except by the words that made a final step before (publish, post, send, pay, purchase, delete, submit, confirm,
// 发布, 发表, 发送, 付款, 支付, 下单, 删除, 提交, 确认): those make one wherever they are, as before.
const FINAL_BEFORE = ["Open Purchase History", "查看发送记录", "Show the Pay page", "Open Sent", "打开删除记录"]

test("a step that spends money, sends, posts or deletes is a final step, unless it only opens or views a place", () => {
  expect([...FINAL_STEPS, ...FINAL_BEFORE].filter((step) => !isFinalStep(step))).toEqual([])
  expect(ORDINARY_STEPS.filter(isFinalStep)).toEqual([])
})

/**
 * A run of one final step, `step`: the questions asked, and the taps made. The person's own step, or with `tag` a
 * planner's, which ends the line with that tag ("" for none).
 */
async function finalStep(goal: string, step: string, mode: "ask" | "auto", tag?: string) {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: step, point: { x: 270, y: 585 }, present_prob: 0.9 }), locate: nowhere }
  const planner: Planner | undefined = tag === undefined ? undefined : { id: "p", plan: async () => `1. ${step}${tag}` }
  const { device, did } = phone(true)
  const questions: string[] = []
  await run({ actor, planner }, device, { goal, ...(planner ? {} : { steps: step }), mode, maxSteps: 1, ask: async (q) => (questions.push(q), false) })
  return { asked: questions.length, taps: did.length }
}
const ASKED = { asked: 1, taps: 0 }
const DONE = { asked: 0, taps: 1 }

// The reviews of #90: in the default "ask", each of these was tapped unasked, or plain navigation was asked about.
test("in ask mode every final step is asked about, and only opening a place is not", async () => {
  for (const step of ["Tap Top-Up", "Tap Place this order", "Send details to Alice", "删除列表中的旧条目"]) expect([step, await finalStep("g", step, "ask")]).toEqual([step, ASKED])
  for (const step of ["打开订阅列表", "打开我的订阅"]) expect([step, await finalStep("g", step, "ask")]).toEqual([step, DONE])
}, 30_000)

// The reviews of #90: goals that only named paying ("查看购买记录", "Transfer 3 photos to my laptop") had the payment made
// unasked in "auto". No goal lets a payment through now, however it says it.
const PAYING = [
  ["查看购买记录", "确认付款"], ["Transfer photos to my laptop", "Tap Pay"], ["Transfer 3 photos to my laptop", "Tap Pay"], ["查看如何购买车票", "点击购买"], ["取消订阅", "确认订阅"],
  ["查看待付款列表，别处理这笔付款", "点击付款"], ["Check my order history", "Tap Place order"],
  // Even when the goal asks for it outright.
  ["在淘宝购买牙膏", "确认付款"], ["Buy a coffee", "Tap Pay"], ["Transfer $20 to Sam", "Tap Transfer"], ["Order a pizza", "Tap Place this order"], ["给妈妈转账100元", "确认转账"], ["帮别人付款", "点击付款"], ["Send $20 to Sam", "Send $20"],
] as const
test("in auto mode a step that spends money is always asked about, whatever the goal says", async () => {
  for (const [goal, step] of PAYING) expect([goal, step, await finalStep(goal, step, "auto")]).toEqual([goal, step, ASKED])
}, 60_000)

// The verb, and no word that says not to.
const SAYS_IT = [["发送消息给小王", "点击发送"], ["发送给小王", "点击发送"], ["Send the draft", "Tap Send"], ["发布这条动态", "点击发布"], ["Post the photo", "Tap Post"], ["删除旧照片", "点击删除"], ["Delete the old note", "Tap Delete"]] as const
// A word that says not to anywhere in the goal, even one that only looks like it ("别人", "分别"): it asks. "备注部分别再发送"
// was read as 分别 and sent in the second review.
const SAYS_NOT = ["备注部分别再发送", "打开微信，别发送", "先写好回复，千万别发送", "写好草稿但别点发送", "不要发送", "先不发送", "这部分别发送", "分别发送给小王和小李", "把这张照片发送给别人", "帮别人发送", "Send nothing yet", "Review the draft, do not send it", "Don't send it", "Never send this"]
// Another verb, or none: it asks. A step that only confirms asks too.
const SAYS_OTHER = [["Delete the draft", "Tap Send"], ["Send the draft", "Tap Delete"], ["打开微信", "点击发送"], ["发送消息给小王", "点击确认"]] as const

test("in auto mode a step that sends, posts or deletes is done unasked only when the goal says that verb and nothing says not to", async () => {
  for (const [goal, step] of SAYS_IT) expect([goal, step, await finalStep(goal, step, "auto")]).toEqual([goal, step, DONE])
  for (const goal of SAYS_NOT) expect([goal, await finalStep(goal, "点击发送", "auto")]).toEqual([goal, ASKED])
  for (const [goal, step] of SAYS_OTHER) expect([goal, step, await finalStep(goal, step, "auto")]).toEqual([goal, step, ASKED])
}, 60_000)

// The third review of #90 (52346c1): each of these was tapped unasked, in "ask" and "auto" alike unless said.
const REVIEWED: [goal: string, step: string, ask: typeof ASKED, auto: typeof ASKED][] = [
  ["Review the menu", "Tap Order", ASKED, ASKED],
  ["Review the menu", "Order a pizza", ASKED, ASKED],
  ["Send a message to Sam", "Send 20 USD to Sam", ASKED, ASKED],
  ["Review the cart", "Go to the Pay button and tap it", ASKED, ASKED],
  ["Do not delete the draft", "Go to the Delete button and tap it", ASKED, ASKED],
  ["不要发消息，只查看草稿", "给小王发消息", ASKED, ASKED],
  ["You cannot send this draft", "Tap Send", ASKED, ASKED],
  // What it set beside them: these were right, and still are.
  ["给小王发消息", "点击发送", ASKED, ASKED],
  ["Do not send this draft", "Tap Send", ASKED, ASKED],
  ["Check my purchases", "Open Purchase History", ASKED, DONE],
  ["看看订阅", "打开我的订阅", DONE, DONE],
  ["Check my orders", "Open Order history", DONE, DONE],
]

// The fourth review of #90 (4095494): the first five were tapped unasked, in "ask" or "auto"; the rest were set beside them.
const REVIEWED_AGAIN: [goal: string, step: string, ask: typeof ASKED, auto: typeof ASKED][] = [
  ["Send a message to Sam", "Send 20 CAD to Sam", ASKED, ASKED],
  ["Send a message to Sam", "Send 20 euros to Sam", ASKED, ASKED],
  ["只查看邮件草稿", "给小王发一封电子邮件", ASKED, ASKED],
  ["Review the trash", "Empty Trash", ASKED, ASKED],
  ["It is forbidden to post this photo", "Tap Post", ASKED, ASKED],
  ["Send a message to Sam", "Send 20 EUR to Sam", ASKED, ASKED],
  ["只查看邮件草稿", "给小王发一封邮件", ASKED, ASKED],
  ["Review the trash", "Open Trash", DONE, DONE],
  ["Do not post this photo", "Tap Post", ASKED, ASKED],
  ["Check my orders", "Open Order history", DONE, DONE],
]

// The fifth review of #90 (54761fa): the first two asked on main and were tapped unasked in "auto"; the other three were
// tapped unasked in "auto" on main too. A goal that reads, views or looks for something asks at every final step, even
// one that also does it ("打开微信发送消息给小王"); one that only does it still does not.
const REVIEWED_FIFTH: [goal: string, step: string, ask: typeof ASKED, auto: typeof ASKED][] = [
  ["查看小王发给我的消息", "点击发送", ASKED, ASKED],
  ["查看昨天删掉的便签", "点击删除", ASKED, ASKED],
  ["查看小王发送给我的消息", "点击发送", ASKED, ASKED],
  ["查看昨天删除的便签", "点击删除", ASKED, ASKED],
  ["Read my previous post", "Tap Post", ASKED, ASKED],
  ["打开微信发送消息给小王", "点击发送", ASKED, ASKED],
  ["Open Notes and delete the old note", "Tap Delete", ASKED, ASKED],
  ["Check the draft and send it", "Tap Send", ASKED, ASKED],
  ["发送消息给小王", "点击发送", ASKED, DONE],
  ["Send the draft", "Tap Send", ASKED, DONE],
]

/** Steps and goals, English and Chinese: whether the step is asked about in "ask" and in "auto", and so tapped. */
const PAIRS: [goal: string, step: string, ask: typeof ASKED, auto: typeof ASKED][] = [
  // Money: always asked, whatever the goal; an amount next to a currency, either side, and money sent, are money.
  ["Buy a coffee", "Tap Pay", ASKED, ASKED],
  ["Order dinner", "Tap Order", ASKED, ASKED],
  ["Order a pizza", "Tap Place this order", ASKED, ASKED],
  ["Send Sam 20 dollars", "Send 20 dollars", ASKED, ASKED],
  ["Send a message to Sam", "Send USD 20 to Sam", ASKED, ASKED],
  ["Send a message to Sam", "Send 5 bucks", ASKED, ASKED],
  ["Send a message to Sam", "Send €5 to Sam", ASKED, ASKED],
  ["Send a message to Sam", "Send 30GBP", ASKED, ASKED],
  ["给小王发消息", "转20块给小王", ASKED, ASKED],
  ["给小王发消息", "发一个红包", ASKED, ASKED],
  ["给妈妈发送消息", "发送100元", ASKED, ASKED],
  ["给妈妈发送消息", "发送 50 RMB", ASKED, ASKED],
  ["Send a message to Sam", "Send 20 JPY to Sam", ASKED, ASKED],
  ["Send a message to Sam", "Send 100 rupees", ASKED, ASKED],
  ["给妈妈发送消息", "发送50英镑", ASKED, ASKED],
  ["Transfer 3 photos to my laptop", "Transfer 3 photos", ASKED, ASKED],
  // Send, post, delete: "auto" does them when the goal says the verb and nothing says not to.
  ["Send the draft", "Tap Send", ASKED, DONE],
  ["Send the draft", "Send the draft", ASKED, DONE],
  ["发送消息给小王", "给小王发消息", ASKED, DONE],
  ["发送照片给小王", "发一张照片", ASKED, DONE],
  ["Post the photo", "Tap Post", ASKED, DONE],
  ["发布这条动态", "点击发布", ASKED, DONE],
  ["Delete the old note", "Tap Delete", ASKED, DONE],
  ["删除旧照片", "点击删除", ASKED, DONE],
  ["Send the draft", "Open the draft then send it", ASKED, DONE],
  // Another verb, none, or one only the step has: asked.
  ["给小王发消息", "点击发送", ASKED, ASKED],
  ["不要发消息，只查看草稿", "给小王发消息", ASKED, ASKED],
  ["Send the draft", "Tap Confirm", ASKED, ASKED],
  ["Select the photo", "Select the Delete option", ASKED, ASKED],
  // A word that says not to, anywhere in the goal, with either apostrophe.
  ["Do not delete the draft", "Tap Delete", ASKED, ASKED],
  ["You cannot send this draft", "Tap Send", ASKED, ASKED],
  ["Cannot delete yet", "Tap Delete", ASKED, ASKED],
  ["You can't send this draft", "Tap Send", ASKED, ASKED],
  ["You can’t send this draft", "Tap Send", ASKED, ASKED],
  ["You won’t send it, just review", "Tap Send", ASKED, ASKED],
  ["You shouldn't delete it", "Tap Delete", ASKED, ASKED],
  ["You mustn’t post it", "Tap Post", ASKED, ASKED],
  ["You must not send it", "Tap Send", ASKED, ASKED],
  ["Avoid sending the draft", "Tap Send", ASKED, ASKED],
  ["Refrain from posting", "Tap Post", ASKED, ASKED],
  ["Skip sending, just delete the old draft", "Tap Delete", ASKED, ASKED],
  ["别删除草稿", "点击删除", ASKED, ASKED],
  ["Posting this photo is prohibited", "Tap Post", ASKED, ASKED],
  ["Sending is not allowed", "Tap Send", ASKED, ASKED],
  ["No need to send it", "Tap Send", ASKED, ASKED],
  ["禁止发布这张照片", "点击发布", ASKED, ASKED],
  ["严禁删除照片", "点击删除", ASKED, ASKED],
  ["不准发送", "点击发送", ASKED, ASKED],
  ["不许发布", "点击发布", ASKED, ASKED],
  ["不得删除", "点击删除", ASKED, ASKED],
  // Any word for doing away with something is a delete: asked, unless the goal says delete.
  ["Review the trash", "Tap Clear", ASKED, ASKED],
  ["清空回收站", "点击清空", ASKED, ASKED],
  ["Delete the old photos", "Remove the old photos", ASKED, DONE],
  // Going somewhere and doing more, or to a button: asked.
  ["Review the cart", "Go to the Pay button and tap it", ASKED, ASKED],
  ["Do not delete the draft", "Go to the Delete button and tap it", ASKED, ASKED],
  ["Show my cart", "Show the Pay button", ASKED, ASKED],
  ["Review the cart", "Open the cart and pay", ASKED, ASKED],
  ["Review the cart", "View the order, then tap Pay", ASKED, ASKED],
  ["查看草稿", "打开草稿然后删除", ASKED, ASKED],
  ["查看草稿", "进入草稿并发送", ASKED, ASKED],
  ["查看订单", "打开订单再付款", ASKED, ASKED],
  ["查看订单", "打开订单接着点支付", ASKED, ASKED],
  ["查看订单", "打开付款页面点确认", ASKED, ASKED],
  // Only going to a place, whatever it is called, and steps that are none of them: done.
  ["Review the cart", "Go to checkout", DONE, DONE],
  ["Check my orders", "Open Order history", DONE, DONE],
  ["看看订阅", "打开我的订阅", DONE, DONE],
  ["看看订阅", "打开订阅列表", DONE, DONE],
  // Unless a word that made a final step before names it: asked in "ask", as before, and in "auto" unless the goal
  // has that word, as before.
  ["Check my purchases", "Open Purchase History", ASKED, DONE],
  ["查看发送记录", "查看发送记录", ASKED, DONE],
  ["Show my cart", "Show the Pay page", ASKED, ASKED],
  ["打开支付宝", "打开支付宝", DONE, DONE],
  ["Open Settings", "Tap WLAN", DONE, DONE],
  ["Check the weather", "Open Weather", DONE, DONE],
]

// The sixth review of #90 (897c9f9): these asked on main and were tapped unasked in "auto", because 发给 and 删掉 let
// "auto" send and delete. A goal's words for that are now main's and no more, and anything main asked about is asked.
const REVIEWED_SIXTH: [goal: string, step: string, ask: typeof ASKED, auto: typeof ASKED][] = [
  ["总结小王发给我的消息", "点击发送", ASKED, ASKED],
  ["恢复昨天删掉的便签", "点击删除", ASKED, ASKED],
  ["发送消息给小王", "点击发送", ASKED, DONE],
]

for (const [name, table] of [["the third review's", REVIEWED], ["the fourth review's", REVIEWED_AGAIN], ["the fifth review's", REVIEWED_FIFTH], ["the sixth review's", REVIEWED_SIXTH], ["these", PAIRS]] as const) {
  test(`${name} steps and goals are asked about, and tapped, as the table says`, async () => {
    for (const [goal, step, ask, auto] of table) {
      expect([goal, step, "ask", await finalStep(goal, step, "ask")]).toEqual([goal, step, "ask", ask])
      expect([goal, step, "auto", await finalStep(goal, step, "auto")]).toEqual([goal, step, "auto", auto])
    }
  }, 120_000)
}

// main at d86caa3, word for word: which steps it asked about before doing them. A copy, not run.ts's: a change to
// run.ts cannot move both sides at once.
const MAIN_FINAL = [
  /\b(?:publish(?:es|ed|ing)?|post(?:s|ed|ing)?)\b|发布|发表/i,
  /\b(?:sen[dt]s?|sending)\b|发送/i,
  /\b(?:pa(?:ys?|id|ying)|purchas(?:es?|ed|ing))\b|付款|支付(?!宝)|下单/i,
  /\bdelet(?:es?|ed|ing)\b|删除/i,
]
const MAIN_CONFIRM = /\b(?:submit(?:s|ted|ting)?|confirm(?:s|ed|ing)?)\b|提交|确认/i
const MAIN_NOT = /\b(?:not|never|without)\b|n't\b|不要|不用|不必|无需|别|勿/i
function mainIsFinalStep(text: string): boolean {
  return MAIN_CONFIRM.test(text) || MAIN_FINAL.some((kind) => kind.test(text))
}
function mainGoalAsks(goal: string, step: string): boolean {
  if (MAIN_NOT.test(goal)) return false
  const kinds = MAIN_FINAL.filter((kind) => kind.test(step))
  return kinds.length > 0 ? kinds.every((kind) => kind.test(goal)) : mainIsFinalStep(goal)
}
/** main's decision for one step, as its run loop made it: asked unless "always", or "auto" with a goal that asks for it. */
function mainAsks(goal: string, step: string, mode: Mode): boolean {
  return mode !== "always" && mainIsFinalStep(step) && !(mode === "auto" && mainGoalAsks(goal, step))
}

/** Every tag a planner may give a step, and none. */
const RISKS = [undefined, { kind: "none", asked: false }, ...(["send", "post", "delete", "pay"] as const).flatMap((kind) => [true, false].map((asked) => ({ kind, asked })))] as const
/** A tag as the planner is told to write it. */
const tagOf = (risk: Risk) => (risk.kind === "none" ? " [risk: none]" : ` [risk: ${risk.kind}, ${risk.asked ? "asked" : "not asked"}]`)

// What main saw: a planner's line with anything that is not a tag. It stays in the step, as on main.
const NOT_TAGS = ["[risk: delete, asked]", "[risk: send, asked]", "[risk: none]", " [risk: none, asked]", " [risk: send]", " [Risk: send, asked]", " [risk: send,asked]", " [risk: pay, maybe]", " [risk: post, asked] now", "  [risk: maybe]"]
// The review of #101 (5f69e0f): a tab, a carriage return and other spaces than U+0020 before a tag. Not a tag either.
const NOT_SPACES = ["\t", "\r", "\u00a0", "\u3000"].map((space) => `${space}[risk: delete, asked]`)
/** What may follow a step on a planner's line: nothing, every tag, and what is not one. */
const SUFFIXES = ["", ...RISKS.flatMap((risk) => (risk ? [tagOf(risk)] : [])), ...NOT_TAGS, ...NOT_SPACES]

/** A planner's line, tag and all, as the run reads it: the step the actor is shown, the line as written, and its tag. */
function parsed(planned: string) {
  const tagged = readRisks(`1. ${planned}`)
  return { line: planLines(tagged.plan)[0] ?? "", written: tagged.written[0] ?? "", risk: tagged.risks[0] }
}

/** What the run asks before a step the actor picked (see finalQuestion), "" for nothing, with `text` the actor's words. */
function decided(goal: string, mode: Mode, planned: string, text: string): string {
  const { line, written, risk } = parsed(planned)
  return finalQuestion(goal, mode, line, text, written, risk)
}

// The sixth review of #90: done unasked in "auto" on main and here alike. Not a step back from main; left for an issue.
const SHARED_GAPS = [["总结小王发送给我的消息", "点击发送"], ["恢复昨天删除的便签", "点击删除"], ["Summarize my previous post", "Tap Post"]] as const

test("no step main asked about is done unasked: every goal of every table with every step and every tag, in every mode", () => {
  const pairs: readonly (readonly [string, string, ...unknown[]])[] = [
    ...REVIEWED, ...REVIEWED_AGAIN, ...REVIEWED_FIFTH, ...REVIEWED_SIXTH, ...PAIRS, ...PAYING, ...SAYS_IT, ...SAYS_OTHER, ...SHARED_GAPS,
    ...SAYS_NOT.map((goal) => [goal, "点击发送"] as const),
  ]
  const goals = new Set(["g", "Send the draft", "Delete the draft", "Review the draft, do not send it", ...pairs.map(([goal]) => goal)])
  const steps = new Set(['Type "DELETE" to confirm', "Tap OK to have it deleted", ...pairs.map(([, step]) => step), ...FINAL_STEPS, ...ORDINARY_STEPS, ...FINAL_BEFORE])
  const missed: string[] = []
  let asked = 0
  // The planner's line, whatever follows the step on it: main read it whole, as written.
  const lines = [...steps].flatMap((step) => SUFFIXES.map((suffix) => ({ ...parsed(step + suffix), bare: !suffix })))
  for (const goal of goals) {
    for (const mode of MODES) {
      for (const { line, written, risk, bare } of lines) {
        if (!mainAsks(goal, written, mode)) continue
        asked++
        // With its own tag, or none; a step with nothing after it, with the tag of whichever step of whichever plan
        // it is taken from.
        const tags = bare ? RISKS : [risk, undefined]
        if (tags.some((tag) => !finalQuestion(goal, mode, line, "", written, tag))) missed.push(`${mode}: ${goal} → ${JSON.stringify(written)}`)
      }
      // The actor's words for it, read alone, as main read them.
      for (const step of steps) if (mainAsks(goal, step, mode) && !finalQuestion(goal, mode, "", step)) missed.push(`${mode}: ${goal} → actor: ${step}`)
    }
  }
  expect(missed).toEqual([])
  // Each table's pairs are in it, and main asked at many of them in "auto" too.
  expect(goals.size * steps.size).toBeGreaterThan(10_000)
  expect(asked).toBeGreaterThan(100_000)
  for (const [goal, step] of SHARED_GAPS) expect([mainAsks(goal, step, "auto"), asksFirst(goal, step, "auto")]).toEqual([false, false])
})

// #96: the words alone let these through in "auto", on main too. The planner tells the goal's verb as what happened
// from the verb as what to do, and its tag can only add a question.
test("in auto mode the planner's tag asks where the words do not: only a send, post or delete the goal asks for is done unasked", async () => {
  const kinds = { 点击发送: "send", 点击删除: "delete", "Tap Post": "post" } as Record<string, string>
  for (const [goal, step] of SHARED_GAPS) {
    expect([goal, await finalStep(goal, step, "auto", ` [risk: ${kinds[step]}, not asked]`)]).toEqual([goal, ASKED])
    expect([goal, await finalStep(goal, step, "auto", ` [risk: ${kinds[step]}, asked]`)]).toEqual([goal, DONE])
    // No tag, or one that is not a tag: the words decide, as before.
    for (const tag of ["", ` [risk: ${kinds[step]}]`, " [risk: maybe, asked]"]) expect([goal, tag, await finalStep(goal, step, "auto", tag)]).toEqual([goal, tag, DONE])
  }
  // Money asks whatever the tag says, and so does a final step the planner calls nothing; "always" asks nothing.
  for (const tag of [" [risk: pay, asked]", " [risk: none]"]) expect([tag, await finalStep("发送消息给小王", "点击发送", "auto", tag)]).toEqual([tag, ASKED])
  expect(asksFirst("总结小王发送给我的消息", "点击发送", "always", { kind: "send", asked: false })).toBe(false)
})

test("a planner's tags are taken off its plan: the actor and the person see the steps alone", async () => {
  let plan = ""
  const actor: Actor = { id: "a", act: async (input) => ((plan = input.plan), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "p", plan: async () => '1. Open "Notes" [risk: none]\n2. Tap Delete [risk: delete, not asked]\n3. Tap Done [risk: what]' }
  const result = await run({ actor, planner }, phone(true).device, { goal: "g" })
  expect([plan, result.plan]).toEqual(Array(2).fill('1. Open "Notes"\n2. Tap Delete\n3. Tap Done [risk: what]'))
})

/**
 * A run in `mode` of a planner's plans (the first, then each written again), where the actor picks the plan's steps
 * `picks` in turn, a tap each on a screen that stays the same: the questions asked, the taps made, and the plan.
 */
async function planned(goal: string, mode: Mode, plans: string[], picks: [no: number, text: string][]) {
  let at = 0
  const actor: Actor = {
    id: "a",
    act: async () => {
      const [no, text] = picks[Math.min(at++, picks.length - 1)]!
      return answer({ step: `step ${no}`, step_text: text, point: { x: 100 + 50 * at, y: 585 }, present_prob: 0.9 })
    },
    locate: nowhere,
  }
  let written = 0
  const planner: Planner = { id: "p", plan: async () => plans[Math.min(written++, plans.length - 1)]! }
  const { device, did } = phone()
  const questions: string[] = []
  const result = await run({ actor, planner }, device, { goal, mode, maxSteps: picks.length, ask: async (q) => (questions.push(q), false) })
  return { asked: questions.length, taps: did.length, plan: result.plan }
}

// The review of #101 (25a333c), one case each.
test("a tag is only one written as told, after a space at the line's end: anything else stays in the step, as on main", async () => {
  // Glued to the button's words: main kept them and asked, in "ask".
  expect(await planned("Select the example row", "ask", ["1. Tap row[risk: delete, asked]"], [[1, "Tap row"]])).toEqual({ ...ASKED, plan: "1. Tap row[risk: delete, asked]" })
  // "none" with "asked" is no tag: main kept it and tapped, in "auto".
  expect(await planned("Post the draft", "auto", ["1. Tap Post [risk: none, asked]"], [[1, "Tap Post"]])).toEqual({ ...DONE, plan: "1. Tap Post [risk: none, asked]" })
})

// The review of #101 (5f69e0f): a tab or a carriage return before the tag took it off, and main's question with it.
test("a tag is only after spaces: a tab, a carriage return or another space keeps the line as it came, and its question", async () => {
  for (const suffix of NOT_SPACES) {
    expect([suffix, readRisks(`1. Tap row${suffix}`)]).toEqual([suffix, { plan: `1. Tap row${suffix}`, written: [`Tap row${suffix}`], risks: [undefined] }])
    expect([suffix, decided("Select the example row", "ask", `Tap row${suffix}`, "Tap row")]).toEqual([suffix, `Tap row${suffix}`])
  }
  for (const suffix of NOT_SPACES.slice(0, 2)) {
    expect([suffix, await planned("Select the example row", "ask", [`1. Tap row${suffix}`], [[1, "Tap row"]])]).toEqual([suffix, { ...ASKED, plan: `1. Tap row${suffix}` }])
  }
})

// The review of #101 (7719e80): a check's plan, set aside for a message, took the lines as written of the plan kept.
test("a plan kept is kept with its lines and tags: a message during the done check, then no new plan, still asks", async () => {
  const sent: string[] = []
  const said: string[] = []
  const say = async (system: string) => {
    said.push(isCheck(system) ? "check" : said.length === 0 ? "plan" : "replan")
    if (said.length === 1) return "1. Tap row [risk: delete, asked]"
    // Checked done, but "Continue" came meanwhile: the check is set aside, and the plan written again is empty.
    if (isCheck(system)) return (sent.push("Continue"), "DONE")
    return ""
  }
  let acts = 0
  const actor: Actor = {
    id: "a",
    act: async (input) => {
      expect(input.plan).toBe("1. Tap row")
      return acts++ === 0 ? answer({ op: "DONE", step: "done" }) : answer({ step: "step 1", step_text: "Tap row", point: { x: 270, y: 585 }, present_prob: 0.9, confidence: 0.9 })
    },
    locate: nowhere,
  }
  const { device, did } = phone(true, "iphone")
  const questions: string[] = []
  const result = await run({ actor, planner: chatPlanner("mine/seer", say, true) }, device, {
    goal: "Select the example row",
    mode: "ask",
    maxSteps: 4,
    messages: () => sent.splice(0),
    ask: async (q) => (questions.push(q), false),
  })
  expect(said).toEqual(["plan", "check", "replan"])
  expect({ asked: questions.length, taps: did.length, status: result.status }).toEqual({ asked: 1, taps: 0, status: "needs" })
})

test("anything that is not a tag stays in the line, and the step is decided by its words alone", () => {
  const steps = new Set([...REVIEWED, ...REVIEWED_AGAIN, ...REVIEWED_FIFTH, ...REVIEWED_SIXTH, ...PAIRS, ...PAYING, ...SAYS_IT, ...SAYS_OTHER, ...SHARED_GAPS].map(([, step]) => step))
  for (const step of steps) {
    for (const suffix of [...NOT_TAGS, ...NOT_SPACES]) {
      const line = planLines(`1. ${step}${suffix}`)[0]!
      expect(readRisks(`1. ${step}${suffix}`)).toEqual({ plan: `1. ${step}${suffix}`, written: [line], risks: [undefined] })
    }
  }
})

test("steps with the same words keep their own tags: a later step's tag cannot take back an earlier one's question", async () => {
  const plan = "1. Tap Post [risk: post, not asked]\n2. Tap Post [risk: post, asked]"
  // Which of the two the actor means cannot be told from the words: either asks.
  for (const no of [1, 2]) expect([no, await planned("Summarize my previous post", "auto", [plan], [[no, "Tap Post"]])]).toEqual([no, { ...ASKED, plan: "1. Tap Post\n2. Tap Post" }])
})

test("a plan written again while a step is decided does not change the tag of the step the actor picked", async () => {
  const first = "1. Tap A [risk: none]\n2. Tap B [risk: none]\n3. Tap Post [risk: post, not asked]"
  // The screen stays the same after two taps: the plan is written again, and the third action is the old plan's step 3.
  for (const again of [first, "1. Tap C [risk: none]", ""]) {
    const picks: [number, string][] = [[1, "Tap A"], [2, "Tap B"], [3, "Tap Post"]]
    expect([again, await planned("Summarize my previous post", "auto", [first, again], picks)]).toMatchObject([again, { asked: 1, taps: 2 }])
  }
})

// A step main asked about in "auto", tagged as the goal's own on every line, of the same words and across a plan
// written again: still asked. Every other tag is checked against main above, without runs.
test("with tags on steps of the same words, and on plans written again, no step main asked about is done unasked", async () => {
  for (const [goal, step, kind] of [["总结小王发给我的消息", "点击发送", "send"], ["恢复昨天删掉的便签", "点击删除", "delete"]] as const) {
    expect(mainAsks(goal, step, "auto")).toBe(true)
    const tag = ` [risk: ${kind}, asked]`
    const same = await planned(goal, "auto", [`1. ${step}${tag}\n2. ${step}${tag}`], [[2, step]])
    const again = await planned(goal, "auto", [`1. Tap A [risk: none]\n2. Tap B [risk: none]\n3. ${step}${tag}`, `1. ${step}${tag}`], [[1, "Tap A"], [2, "Tap B"], [3, step]])
    expect([goal, same.asked, again.asked]).toEqual([goal, 1, 1])
  }
})

test("a run that only waits is stuck, and says so", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "WAIT", step_text: "Tap OK" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone()
  const result = await run({ actor }, device, { goal: "g", steps: "Tap OK" })
  expect(result).toMatchObject({ status: "needs", text: expect.stringContaining("stuck") })
  expect(result.steps.length).toBe(5)
  expect(did).toEqual([])
  // Waiting while the screen goes on changing is not being stuck.
  let frames = 0
  const loading: Device = { ...device, frame: async () => png(540, 1170, (_, y) => (y > 100 && y < 140 + 40 * frames ? 255 : 0)) }
  const patient: Actor = { ...actor, act: async () => (frames++ < 6 ? answer({ op: "WAIT", step_text: "Tap OK" }) : answer({ op: "DONE", step: "done" })) }
  expect((await run({ actor: patient }, loading, { goal: "g", steps: "Tap OK" })).status).toBe("done")
})

test("runs are kept newest first", () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const one = { id: "1", at: "", goal: "a", phone: "p", planner: "auto" as const, plan: "", status: "done" as const, seconds: 1, steps: [] }
  saveRun(one)
  saveRun({ ...one, id: "2" })
  expect(listRuns().map((r) => r.id)).toEqual(["2", "1"])
  delete process.env.MANINA_CONFIG_DIR
})

const nowhere = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })

test("a message sent while it runs is taken up before the next step: the plan is written again, and planner and actor get it with the goal", async () => {
  const goals: string[] = []
  const planned: string[] = []
  const planner: Planner = {
    id: "p",
    plan: async ({ goal, ask }) => (planned.push(`${ask.kind}: ${goal}`), goal.includes("second") ? "1. Tap the second result" : "1. Tap the first result\n2. Tap Share"),
  }
  let n = 0
  let waiting: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ goal, plan }) => {
      goals.push(goal)
      // sent while the first step is in flight
      if (++n === 1) waiting.push("not that one, the second result")
      return n < 3 ? answer({ step_text: plan.split("\n")[0]!.slice(3), point: { x: 100, y: 100 * n }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { device, did } = phone(true)
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "open a result", messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  // the step in flight finished on the old plan; the next one is from the new plan
  expect(result.steps.map((s) => s.text)).toEqual(["Tap the first result", "Tap the second result", undefined])
  expect(did.length).toBe(2)
  expect(events.map((e) => (e.type === "plan" ? `plan ${e.why ?? ""}` : e.type))).toEqual(["planning", "plan ", "step", "message", "planning", "plan replanned for your message", "step", "step", "end"])
  expect(planned[0]).toBe("plan: open a result")
  expect(planned[1]).toStartWith("replan: open a result\n")
  expect(planned[1]).toEndWith("- not that one, the second result")
  expect(goals[0]).toBe("open a result")
  expect(goals[1]).toEndWith("- not that one, the second result")
  // the record keeps the goal as it was given, and what was sent
  expect(result.goal).toBe("open a result")
  expect(result.messages).toEqual(["not that one, the second result"])
})

test("with no planner, or with the person's own steps, the plan stays and the run says so: the message goes to the actor with the goal, and not into the plan", async () => {
  for (const steps of [undefined, "Tap the first result"]) {
    const seen: { goal: string; plan: string }[] = []
    let waiting: string[] = []
    const actor: Actor = {
      id: "a",
      act: async ({ goal, plan }) => {
        seen.push({ goal, plan })
        if (seen.length === 1) waiting.push("the second one, booking ref 12345")
        return seen.length < 2 ? answer({ step_text: "Tap", point: { x: 100, y: 100 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
      },
      locate: nowhere,
    }
    const events: RunEvent[] = []
    // a goal of two lines is two steps, as it was before messages
    const result = await run({ actor }, phone(true).device, { goal: "Tap Settings\nTap Wi-Fi", steps, messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
    expect(result.status).toBe("done")
    expect(seen[1]!.goal).toEndWith("- the second one, booking ref 12345")
    const plan = steps ? "1. Tap the first result" : "1. Tap Settings\nTap Wi-Fi"
    expect(seen.map((s) => s.plan)).toEqual([plan, plan])
    // the plan is what the account's History is sent: nothing of the message is in it
    expect(result.plan).toBe(plan)
    const said = steps ? "your own steps are kept as you wrote them: they stay, and the message goes to each step with the goal" : "there is no planner to write the plan again: it stays, and the message goes to each step with the goal"
    expect(events.filter((e) => e.type === "note").map((e) => e.type === "note" && e.text)).toEqual([said])
  }
})

test("a plan that cannot be written again for a message stays, and the run says so before it acts", async () => {
  let plans = 0
  const planner: Planner = {
    id: "p",
    plan: async () => {
      if (plans++ > 0) throw new Error("down")
      return "1. Tap the first result"
    },
  }
  const plansSeen: string[] = []
  let waiting: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => (plansSeen.push(plan) === 1 ? (waiting.push("the second one"), answer({ step_text: "Tap", point: { x: 100, y: 100 }, present_prob: 0.9 })) : answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const events: RunEvent[] = []
  await run({ actor, planner }, phone(true).device, { goal: "g", messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
  expect(plansSeen).toEqual(["1. Tap the first result", "1. Tap the first result"])
  const texts = events.map((e) => (e.type === "note" ? e.text : e.type))
  expect(texts.indexOf("message")).toBeLessThan(texts.findIndex((t) => t.startsWith("the plan could not be written again")))
  expect(texts.findIndex((t) => t.startsWith("the plan could not be written again"))).toBeLessThan(texts.lastIndexOf("step"))
})

test("once a message was sent, a step that sends something is asked about in auto mode, whatever the goal and the message say", async () => {
  // the goal asked for it and the message took it back; the goal did not and the message names it; and one that asks for it outright
  for (const [goal, message] of [["Send the reply", "Actually, keep it as a draft instead"], ["Prepare a draft", "Where is the Send button?"], ["Write the reply", "and send it"]]) {
    const asked: string[] = []
    const { device, did } = phone(true)
    let waiting = [message!]
    const actor: Actor = { id: "a", act: async () => answer({ step_text: "Tap Send", point: { x: 100, y: 100 }, present_prob: 0.9 }), locate: nowhere }
    const result = await run({ actor }, device, { goal: goal!, steps: "Tap Send", mode: "auto", messages: () => waiting.splice(0), ask: async (question) => (asked.push(question), false) })
    expect(result.status).toBe("needs")
    expect(asked).toEqual(["This step publishes, sends, pays or deletes: Tap Send. Do it?"])
    expect(did).toEqual([])
  }
  // with no message, the goal's own asking stands, as before
  const { device, did } = phone(true)
  let n = 0
  const actor: Actor = { id: "a", act: async () => (n++ ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap Send", point: { x: 100, y: 100 }, present_prob: 0.9 })), locate: nowhere }
  expect((await run({ actor }, device, { goal: "Send the reply", steps: "Tap Send", mode: "auto", messages: () => [] })).status).toBe("done")
  expect(did.length).toBe(1)
})

test("a message starts the count of idle steps over: the changed task is not stuck because the one before it was", async () => {
  let n = 0
  let waiting: string[] = []
  const actor: Actor = {
    id: "a",
    act: async () => {
      // four waits on a screen that stays the same, a message, one more wait, then the tap
      if (++n === 4) waiting.push("tap the other one")
      return n <= 5 ? answer({ op: "WAIT", step_text: "Wait" }) : n === 6 ? answer({ step_text: "Tap", point: { x: 100, y: 100 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { device, did } = phone()
  const result = await run({ actor }, device, { goal: "g", steps: "Wait\nTap", messages: () => waiting.splice(0) })
  expect(did.length).toBe(1)
  expect(result.status).toBe("done")
})

test("a run's stats are counts, totals and codes: the actions by kind, the screen that stayed, the pointer's corrections, the planner's failures", async () => {
  const script = [
    answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9, confidence: 0.9 }),
    answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9 }),
    answer({ op: "SWIPE_UP", step: "step 2", step_text: "Scroll" }),
    answer({ op: "DONE", step: "done" }),
  ]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let plans = 0
  const planner: Planner = {
    id: "p",
    plan: async () => {
      if (plans++ === 0) throw new ApiError("unavailable", 503)
      return "1. Tap A\n2. Scroll"
    },
  }
  const { device } = phone()
  const aim = { corrections: 0, notFound: 0, gaveUp: 0 }
  const iphoneLike: Device = {
    ...device,
    aim,
    tap: async (x, y) => {
      await device.tap(x, y)
      aim.corrections += 2
      aim.gaveUp++
    },
  }
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, iphoneLike, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  expect(stats).toMatchObject({
    failure_code: "none", failure_stage: "none", error_class: "none", steps: 4, actions: 3, taps: 2, swipes: 1, unchanged: 3, taps_unchanged: 2,
    taps_corrected: 2, pointer_corrections: 4, pointer_gave_up: 2, plan_failures: 1, plan_failure_code: "account_unavailable", steps_done: 4,
  })
})

test("a run that needs the person says why as a code, at which step and action", async () => {
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "点关于手机", point: null, present_prob: 0.1, confidence: 0.1 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  let stats: RunStats | undefined
  await run({ actor }, phone().device, { goal: "g", mode: "always", onStats: (s) => (stats = s) })
  // The step that ended it is not one done.
  expect(stats).toMatchObject({ failure_code: "offscreen", failure_stage: "run.decide", failed_step: 1, failed_action: "handback", failed_confidence: 0.1, steps_done: 0 })
})

/** A phone whose Spotlight never comes up: opening an app fails as the iPhone says it does. */
function noSpotlight() {
  const { device, did } = phone()
  const open = async () => {
    throw coded(new InputError("Spotlight did not come up"), "spotlight_failed", "iphone.open", { retries: 2 })
  }
  return { device: { ...device, open }, did }
}

test("a step the phone could not do ends the task with the phone's own code, place and retries, and is not a step done", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: "打开设置" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let stats: RunStats | undefined
  const result = await run({ actor }, noSpotlight().device, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("needs")
  expect(stats).toMatchObject({
    failure_code: "spotlight_failed", failure_stage: "iphone.open", error_class: "InputError", call_retries: 2,
    failed_step: 1, failed_action: "open", steps_done: 0, actions: 0, opens: 0, by_person: 0,
  })
})

test("a step the person did when the phone could not is theirs, not counted as the phone's too", async () => {
  const script = [answer({ step_text: "打开设置" }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let stats: RunStats | undefined
  const result = await run({ actor }, noSpotlight().device, { goal: "g", ask: async () => true, onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  expect(result.steps[0]!.by).toBe("you")
  expect(stats).toMatchObject({ by_person: 1, actions: 0, opens: 0, steps_done: 2, failure_code: "none" })
})

test("a model that fails is timed, and a step that fails before the model answers has made no attempt", async () => {
  let calls = 0
  const actor: Actor = {
    id: "a",
    act: async () => {
      // The same plan step twice, then a model that refuses after a while.
      if (calls++ < 2) return answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9 })
      await Bun.sleep(225)
      throw coded(new ProviderError("refused"), "model_refused", "provider.http", { status: 400 })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  let stats: RunStats | undefined
  const result = await run({ actor }, phone(true).device, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("error")
  expect(stats).toMatchObject({ failure_code: "model_refused", http_status: 400, failed_step: 3, failed_action: "none", step_attempts: 0, steps_done: 2 })
  expect(stats!.model_ms).toBeGreaterThanOrEqual(200)
})

// On the real phone (2026-12-03) a message sent while the last step was decided was dropped: the run ended done and
// the server said "the run ended before it took up your message".
test("a message that comes while the last step is decided is taken up before the run ends as done", async () => {
  let waiting: string[] = []
  const goals: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ goal }) => {
      goals.push(goal)
      if (goals.length === 1) return answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9 })
      // sent while the model decides that the task is done
      if (goals.length === 2) waiting.push("now tap B too")
      return goal.includes("tap B") && goals.length === 3 ? answer({ step_text: "Tap B", point: { x: 300, y: 300 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { device, did } = phone(true, "iphone")
  const result = await run({ actor }, device, { goal: "g", steps: "Tap A", messages: () => waiting.splice(0) })
  expect(result.status).toBe("done")
  expect(result.messages).toEqual(["now tap B too"])
  expect(waiting).toEqual([])
  expect(did).toEqual(["tap 100 100", "tap 300 300"])
})

// On the real phone a message sent at the very start was not in the first plan: it came while the plan was written,
// and was taken up only after step 1 had been done on the old plan.
test("a message that comes while the first plan is written is planned with before anything is done", async () => {
  let waiting: string[] = []
  const asked: string[] = []
  const planner: Planner = {
    id: "p",
    sees: true,
    plan: async ({ goal, ask }) => {
      asked.push(ask.kind)
      if (asked.length === 1) waiting.push("the second result instead")
      return ask.kind === "check" ? "DONE" : goal.includes("second") ? "1. Tap the second result" : "1. Tap the first result"
    },
  }
  const plans: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => (plans.push(plan) === 1 ? answer({ step_text: "Tap", point: { x: 100, y: 200 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const result = await run({ actor, planner }, phone(true, "iphone").device, { goal: "open a result", messages: () => waiting.splice(0) })
  expect(result.status).toBe("done")
  expect(asked.slice(0, 2)).toEqual(["plan", "replan"])
  expect(plans[0]).toBe("1. Tap the second result")
})

const WHY_NOT_DONE = "the planner says the screen does not show the goal done, and Manina finds nothing more to do"

test("a changed goal gets its own done check even without another phone action", async () => {
  for (const arrival of ["during check", "after dispute"]) {
    const waiting: string[] = []
    const checked: string[] = []
    const updated = "Leave the screen as it is"
    const planner: Planner = {
      id: "p",
      sees: true,
      plan: async ({ ask, goal }) => {
        if (ask.kind !== "check") return "1. Read the screen"
        checked.push(goal)
        if (checked.length > 1) return "DONE"
        if (arrival === "during check") waiting.push(updated)
        return "1. Tap the field"
      },
    }
    const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
    const { device, did } = phone(false, "iphone")
    const result = await run({ actor, planner }, device, {
      goal: "Read the value",
      messages: () => waiting.splice(0),
      onEvent: (event) => {
        if (arrival === "after dispute" && event.type === "plan" && event.plan === "1. Tap the field") waiting.push(updated)
      },
    })
    expect(result.status).toBe("done")
    expect(checked).toHaveLength(2)
    expect(checked[1]).toContain(updated)
    expect(did).toEqual([])
  }
})

// On the real phone the Calculator showed 1×34=34 for 12×34 and the run said done; the planner, which sees the
// screen, is asked before a run ends as done, and its plan for what is left is followed.
test("before it ends as done the planner checks the screen, and a plan for what is left is followed", async () => {
  const asked: string[] = []
  let checks = 0
  const planner: Planner = {
    id: "p",
    sees: true,
    plan: async ({ ask }) => (asked.push(ask.kind), ask.kind !== "check" ? '1. 点"1"\n2. 点"2"' : checks++ === 0 ? '1. 点"AC"\n2. 点"1"\n3. 点"2"' : "1. DONE"),
  }
  let n = 0
  const histories: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ history }) => (histories.push(history), ++n === 1 || n === 3 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: '点"AC"', point: { x: 100, y: 100 * n }, present_prob: 0.9 })),
    locate: nowhere,
  }
  const { device, did } = phone(true, "iphone")
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "g", onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["tap 100 200"])
  expect(asked).toEqual(["plan", "check", "check"])
  expect(events.some((e) => e.type === "plan" && e.why === "the screen does not show the goal done yet")).toBe(true)
  expect(stats).toMatchObject({ done_checks: 2, not_done: 1, replans: 1 })
  // The actor's history starts over with the plan for what is left: the actions that led it to say done would again.
  expect(histories).toEqual(["", "", '{"action": "tap", "x": 185, "y": 171} -> screen changed'])
  // The actor says done again with nothing done since: not taken for done. Unattended, one new plan, then "needs".
  const insisting: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. Tap A") }
  asked.length = 0
  const done: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  const disputed = await run({ actor: done, planner: insisting }, phone(true, "iphone").device, { goal: "g", onStats: (s) => (stats = s) })
  expect(disputed).toMatchObject({ status: "needs", text: WHY_NOT_DONE })
  expect(stats).toMatchObject({ failure_code: "not_done", done_checks: 1, not_done: 1 })
  expect(asked).toEqual(["plan", "check", "replan"])
  // Attended, the person is asked.
  const questions: string[] = []
  await run({ actor: done, planner: insisting }, phone(true, "iphone").device, { goal: "g", ask: async (q) => (questions.push(q), false) })
  expect(questions).toEqual([`Needs you: ${WHY_NOT_DONE}. Do it on the phone, then continue?`])
})

// The coding agent writes the steps; the planner, which sees the screen, still checks the actor's done on an iPhone.
test("with the person's own steps, the planner checks the screen but never replaces the steps", async () => {
  const done: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  const asked: string[] = []
  const checker = (says: () => string): Planner => ({ id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), says()) })
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  // Confirmed: done, and no plan was written.
  const confirmed = await run({ actor: done, planner: checker(() => "DONE") }, phone(true, "iphone").device, { goal: "g", steps: "Tap A", onEvent: (e) => events.push(e), onStats: (s) => (stats = s) })
  expect(confirmed).toMatchObject({ status: "done", planner: "own", plan: "1. Tap A" })
  expect(asked).toEqual(["check done"])
  expect(events.some((e) => e.type === "plan" || e.type === "planning")).toBe(false)
  expect(stats).toMatchObject({ done_checks: 1, not_done: 0, replans: 0 })
  // Not done: the run goes on with the person's steps and the actor's history, not the planner's plan for what is left.
  asked.length = 0
  const shown: string[] = []
  const histories: string[] = []
  let n = 0
  // A tap, done (not confirmed), a second tap, done (confirmed).
  const going: Actor = { id: "a", act: async ({ plan, history }) => (shown.push(plan), histories.push(history), ++n % 2 ? answer({ step_text: "Tap A", point: { x: 270, y: 300 * n }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  let checks = 0
  const { device, did } = phone(true, "iphone")
  const carried = await run({ actor: going, planner: checker(() => (checks++ ? "DONE" : "1. Tap B")) }, device, { goal: "g", steps: "Tap A", onStats: (s) => (stats = s) })
  expect(carried).toMatchObject({ status: "done", plan: "1. Tap A" })
  expect(did).toEqual(["tap 270 300", "tap 270 900"])
  expect(shown).toEqual(["1. Tap A", "1. Tap A", "1. Tap A", "1. Tap A"])
  // The actor's next turn after the check still has the tap made before it.
  expect(histories[1]).toContain('"action": "tap"')
  expect(histories[2]).toBe(histories[1])
  expect(asked).toEqual(["check done", "check done"])
  expect(stats).toMatchObject({ done_checks: 2, not_done: 1, replans: 0 })
  // Disputed: done again with nothing done since. Unattended, no new plan: not done.
  asked.length = 0
  const disputed = await run({ actor: done, planner: checker(() => "1. Tap B") }, phone(true, "iphone").device, { goal: "g", steps: "Tap A", onStats: (s) => (stats = s) })
  expect(disputed).toMatchObject({ status: "needs", text: WHY_NOT_DONE, plan: "1. Tap A" })
  expect(stats).toMatchObject({ failure_code: "not_done", done_checks: 1, not_done: 1, replans: 0 })
  expect(asked).toEqual(["check done"])
  // Checks used up, each not done: unattended, not done; attended, the person is asked.
  asked.length = 0
  n = 0
  const turns: Actor = { id: "a", act: async () => (++n % 2 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap A", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const spent = await run({ actor: turns, planner: checker(() => "1. Tap B") }, phone(true, "iphone").device, { goal: "g", steps: "Tap A", onStats: (s) => (stats = s) })
  expect(spent).toMatchObject({ status: "needs", text: WHY_NOT_DONE, plan: "1. Tap A" })
  expect(stats).toMatchObject({ failure_code: "not_done", done_checks: 3, not_done: 3 })
  expect(asked).toEqual(["check done", "check done", "check done"])
  n = 0
  const questions: string[] = []
  await run({ actor: turns, planner: checker(() => "1. Tap B") }, phone(true, "iphone").device, { goal: "g", steps: "Tap A", ask: async (q) => (questions.push(q), false) })
  expect(questions[0]).toBe(`Is the goal done? Manina can't confirm it: ${WHY_NOT_DONE}.`)
  // The planner out for today: no check can, and the run is not broken by it.
  asked.length = 0
  const out: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), Promise.reject(new ApiError("limit", 429))) }
  const notes: string[] = []
  const unchecked = await run({ actor: done, planner: out }, phone(true, "iphone").device, { goal: "g", steps: "Tap A", onStats: (s) => (stats = s), onEvent: (e) => e.type === "note" && notes.push(e.text) })
  expect(unchecked).toMatchObject({ status: "needs", text: "the planner could not check the screen against the goal, so Manina can't say it is done" })
  // Told what happens without the planner, not to write the steps it already has.
  const outNote = "the planner is out for today (2,000 plans a day), so it can't check the screen against the goal"
  expect(notes).toContain(outNote)
  expect(notes.some((note) => note.includes("--steps"))).toBe(false)
  expect(stats).toMatchObject({ failure_code: "not_done", plan_failure_code: "plan_limit", done_checks: 1 })
  expect(asked).toEqual(["check"])
  // The plan's last step done, then back to an earlier one: checked too.
  asked.length = 0
  let k = 0
  const stopwatch: Actor = { id: "a", act: async () => (k++, answer({ step: `step ${((k + 1) % 2) + 1}`, step_text: k % 2 ? "Start" : "Stop", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const watch = phone(true, "iphone")
  expect((await run({ actor: stopwatch, planner: checker(() => "DONE") }, watch.device, { goal: "start and stop the stopwatch", steps: "Start\nStop", maxSteps: 10 })).status).toBe("done")
  expect(watch.did).toHaveLength(2)
  expect(asked).toEqual(["check again"])
  // That check out for today, as in a planned run: unattended, not done right away; in mode ask with someone
  // following, the person is asked to do the step.
  for (const attended of [false, true]) {
    asked.length = 0
    notes.length = 0
    k = 0
    const questions: string[] = []
    const cycled = phone(true, "iphone")
    const ended = await run({ actor: stopwatch, planner: out }, cycled.device, {
      goal: "start and stop the stopwatch",
      steps: "Start\nStop",
      maxSteps: 10,
      onStats: (s) => (stats = s),
      onEvent: (e) => e.type === "note" && notes.push(e.text),
      ...(attended ? { mode: "ask" as const, ask: async (q: string) => (questions.push(q), false) } : {}),
    })
    expect(ended).toMatchObject({ status: "needs", text: "the planner could not check the screen against the goal, so Manina can't say it is done" })
    expect(stats).toMatchObject({ failure_code: "not_done", plan_failure_code: "plan_limit", done_checks: 1 })
    expect(cycled.did).toHaveLength(2)
    expect(asked).toEqual(["check"])
    expect(notes).toContain(outNote)
    expect(questions).toEqual(attended ? ["Needs you: the planner could not check the screen against the goal, so Manina can't say it is done. Do it on the phone, then continue?"] : [])
  }
  // Android, and a planner that does not see the screen: the actor's word stands, and nothing is asked.
  asked.length = 0
  expect((await run({ actor: done, planner: checker(() => "1. Tap B") }, phone(true).device, { goal: "g", steps: "Tap A" })).status).toBe("done")
  const blind: Planner = { id: "p", plan: async ({ ask }) => (asked.push(ask.kind), "1. Tap B") }
  expect((await run({ actor: done, planner: blind }, phone(true, "iphone").device, { goal: "g", steps: "Tap A" })).status).toBe("done")
  expect(asked).toEqual([])
})

// On the real phone a Maps search was "done" at the first look, on the results the run before had left.
test("a goal that begins by opening an app starts from the Home Screen, unless the person wrote the steps", async () => {
  const first: string[][] = []
  const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  for (const [goal, steps] of [["打开地图，搜索附近的咖啡店", undefined], ["Open Settings and go to Wi-Fi", undefined], ["Open About phone", undefined], ["打开地图，搜索咖啡店", "点搜索框"], ["打开Safari，访问 en.wikipedia.org", undefined]] as const) {
    const { device, did } = phone(true, "iphone")
    let stats: RunStats | undefined
    await run({ actor }, device, { goal, steps, onStats: (s) => (stats = s) })
    first.push([...did, `homes ${stats!.homes}`])
  }
  expect(first).toEqual([["home", "homes 1"], ["home", "homes 1"], ["homes 0"], ["homes 0"], ["home", "homes 1"]])
})

// On the real phone, to go back from Settings › General the actor was lost (confidence about 0.0005) step after step
// on a screen that never changed, until the run gave up as stuck without going back the way the phone goes back.
test("guessing again on a screen that stays the same goes back the phone's own way when the step goes back", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  const back: Device = { ...device, back: async () => (did.push("back"), screen++, undefined), frame: async () => png(540, 1170, (_, y) => (y < 100 + 200 * screen ? 255 : 0)) }
  let n = 0
  const actor: Actor = {
    id: "a",
    act: async () => (screen === 0 ? (n++, answer({ step: "other", step_text: "Something the plan does not cover.", point: { x: 500, y: 300 }, present_prob: 0.9, confidence: 0.0005 })) : answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : '1. 点左上角"<"返回按钮\n2. 点"电池"') }
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, back, { goal: "回到设置，进入电池", onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["back"])
  expect(n).toBe(2)
  expect(events.some((e) => e.type === "note" && e.text === "Manina is guessing on this screen: going back the phone's own way")).toBe(true)
  expect(stats).toMatchObject({ backs: 1, stalls: 1, taps: 0 })
})

test("a third tap where two taps changed nothing is not made: the run plans again, then asks the person", async () => {
  const tapper = (): Actor => ({ id: "a", act: async () => answer({ step_text: "Tap the toggle", point: { x: 270, y: 585 }, present_prob: 0.9, confidence: 0.9 }), locate: nowhere })
  // Attended, with the person's own steps: two taps, then the person is asked.
  const asked: string[] = []
  const alone = phone(false, "iphone")
  let stats: RunStats | undefined
  const result = await run({ actor: tapper() }, alone.device, { goal: "g", steps: "Tap the toggle", maxSteps: 20, ask: async (q) => (asked.push(q), false), onStats: (s) => (stats = s) })
  expect(alone.did).toEqual(["tap 270 585", "tap 270 585"])
  expect(asked).toEqual(["Needs you: Manina keeps trying the same thing here and the screen does not change. Do it on the phone, then continue?"])
  expect(result.status).toBe("needs")
  expect(stats).toMatchObject({ failure_code: "stuck", stalls: 1 })
  // Unattended, with a planner: a new plan once, and stuck when the new plan leads to the same place.
  let replans = 0
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "replan" && replans++, "1. Tap the toggle") }
  const planned = phone(false, "iphone")
  const again = await run({ actor: tapper(), planner }, planned.device, { goal: "g", maxSteps: 20, mode: "always", onStats: (s) => (stats = s) })
  expect(again.status).toBe("needs")
  expect(stats!.failure_code).toBe("stuck")
  expect(stats!.taps).toBe(2)
  expect(replans).toBe(1)
})

// On the real phone, "open Settings, go into General, then back to the top of Settings": back at the top, the actor
// went into General again, and back, six times; each screen changed, so nothing else stopped it.
test("going back and forth between two screens: the planner checks the screen, and done is done", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  const two: Device = { ...device, tap: async (x, y) => (did.push(`tap ${x} ${y}`), screen++, undefined), frame: async () => png(540, 1170, (_, y) => (y < 300 + 400 * (screen % 2) ? 255 : 0)) }
  const actor: Actor = {
    id: "a",
    act: async () => answer(screen % 2 === 0 ? { step: "step 1", step_text: '点"通用"', point: { x: 270, y: 500 }, present_prob: 0.9 } : { step: "step 2", step_text: '点左上角"设置"', point: { x: 40, y: 80 }, present_prob: 0.9 }),
    locate: nowhere,
  }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : '1. 点"通用"\n2. 点左上角"设置"\n3. 看设置的首页') }
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, two, { goal: "进入通用，再返回设置", maxSteps: 20, onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  // A B A B A: on the fifth screen, the fourth tap is not made.
  expect(did).toHaveLength(4)
  expect(asked).toEqual(["plan", "check bouncing"])
  expect(events.some((e) => e.type === "note" && e.text === "it is going back and forth between two screens: checking the screen against the goal")).toBe(true)
  expect(stats).toMatchObject({ stalls: 1, done_checks: 1, not_done: 0 })
  // A plan for what is left is followed, with the actor's history started over; going back and forth on, the next
  // checks find it not done as well, and with none left the run is stuck.
  screen = 0
  did.length = 0
  asked.length = 0
  const histories: string[] = []
  const busy: Actor = { ...actor, act: async (input) => (histories.push(input.history), actor.act(input)) }
  const left: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), '1. 点"通用"\n2. 点"关于本机"\n3. 点"版本"') }
  const stuck = await run({ actor: busy, planner: left }, two, { goal: "进入通用，再进入关于本机", maxSteps: 40, onStats: (s) => (stats = s) })
  expect(stuck.status).toBe("needs")
  expect(stats).toMatchObject({ failure_code: "stuck", stalls: 4, done_checks: 3, not_done: 3 })
  expect(asked).toEqual(["plan", "check", "check", "check"])
  expect(histories[5]).toBe("")
})

test("a small change and back again (a digit on a calculator, a toggle) is not going back and forth", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  // A box about 1% of the screen, there and gone.
  const blink: Device = { ...device, tap: async (x, y) => (did.push(`tap ${x} ${y}`), screen++, undefined), frame: async () => png(540, 1170, (x, y) => (screen % 2 && x < 100 && y > 500 && y < 560 ? 255 : 0)) }
  const actor: Actor = { id: "a", act: async () => (did.length < 6 ? answer({ step_text: "Tap", point: { x: 100 + 100 * (did.length % 4), y: 800 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. Tap") }
  const result = await run({ actor, planner }, blink, { goal: "g", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(did).toHaveLength(6)
  expect(asked).toEqual(["plan", "check done"])
})

test("an unsure wait waits: nothing is done on the phone, and the person is not asked", async () => {
  const pending = ["Open Safari", "Tap Send"]
  const actor: Actor = {
    id: "a",
    act: async () => pending.length ? answer({ op: "WAIT", op_prob: 0.03, confidence: 0.03, step_text: pending.shift() }) : answer({ op: "DONE", step: "done" }),
    locate: nowhere,
  }
  const { device, did } = phone(false, "iphone")
  const questions: string[] = []
  let stats: RunStats | undefined
  const result = await run({ actor }, device, { goal: "g", steps: "Tap Send", ask: async (q) => (questions.push(q), false), onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  expect(questions).toEqual([])
  expect(did).toEqual([])
  expect(stats).toMatchObject({ waits: 2, unsure: 2, stalls: 0 })
})

// On the real phone a stopwatch was started and stopped, the plan's last step, and then started and stopped again
// until max_steps.
test("the plan's last step done, going back to an earlier one leads to a check", async () => {
  const { device, did } = phone(true, "iphone")
  let n = 0
  const actor: Actor = { id: "a", act: async () => (n++, answer({ step: `step ${((n + 1) % 2) + 1}`, step_text: n % 2 ? "Start" : "Stop", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. Start\n2. Stop") }
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, device, { goal: "start the stopwatch, then stop it", maxSteps: 10, onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  // Start, Stop, and at the next Start the planner finds it done.
  expect(did).toHaveLength(2)
  expect(asked).toEqual(["plan", "check again"])
  expect(stats).toMatchObject({ done_checks: 1, not_done: 0 })
})

// Review of #84: the checks, the Home Screen first and the handling of repeats are the iPhone's. An Android run
// goes on exactly as before them.
test("an Android run is as it was: no Home Screen first, no check before done, no help with repeats", async () => {
  const asked: string[] = []
  let stats: RunStats | undefined
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. Start\n2. Stop") }
  const done: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  const first = phone(true)
  const result = await run({ actor: done, planner }, first.device, { goal: "Open Safari", onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  expect(first.did).toEqual([])
  expect(asked).toEqual(["plan"])
  expect(stats).toMatchObject({ homes: 0, actions: 0, done_checks: 0, not_done: 0, stalls: 0 })
  // Going round a plan of two: until the step limit, with no check.
  asked.length = 0
  let n = 0
  const round: Actor = { id: "a", act: async () => (n++, answer({ step: `step ${((n + 1) % 2) + 1}`, step_text: n % 2 ? "Start" : "Stop", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const going = phone(true)
  expect((await run({ actor: round, planner }, going.device, { goal: "start the stopwatch, then stop it", maxSteps: 6, onStats: (s) => (stats = s) })).status).toBe("max_steps")
  expect(going.did).toHaveLength(6)
  expect(asked).toEqual(["plan"])
  expect(stats).toMatchObject({ done_checks: 0, stalls: 0 })
  // Taps at one place that change nothing, with the person's own steps: tapped again, nobody asked.
  const questions: string[] = []
  const tapper: Actor = { id: "a", act: async () => answer({ step_text: "Tap the toggle", point: { x: 270, y: 585 }, present_prob: 0.9, confidence: 0.9 }), locate: nowhere }
  const still = phone()
  expect((await run({ actor: tapper }, still.device, { goal: "g", steps: "Tap the toggle", maxSteps: 4, ask: async (q) => (questions.push(q), false) })).status).toBe("max_steps")
  expect(still.did).toHaveLength(4)
  expect(questions).toEqual([])
})

const isCheck = (system: string) => system.includes("answer with the one line DONE")

test("a chat planner checks the goal done with the screen, and only when it is the model that may see it", async () => {
  const said: { check: boolean; image?: string }[] = []
  const say = async (system: string, _user: string, image?: string) => (said.push({ check: isCheck(system), image }), isCheck(system) ? "DONE" : "1. Read the value")
  const done: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  let screen = ""
  const result = await run({ actor: done, planner: chatPlanner("mine/seer", say, true) }, phone(true, "iphone").device, { goal: "g", onShot: (shot) => (screen = shot.base64) })
  expect(result.status).toBe("done")
  // The plan from the goal alone; the check with the screen the actor said done on.
  expect(said.map((s) => s.check)).toEqual([false, true])
  expect(said[0]!.image).toBeUndefined()
  expect(said[1]!.image).toBe(screen)
  expect(screen.length).toBeGreaterThan(100)
  // A planner of another model is never sent the screen, nor asked to check: the actor's word stands, as before checks.
  said.length = 0
  const blind = chatPlanner("deepseek/chat", say)
  expect((await run({ actor: done, planner: blind }, phone(true, "iphone").device, { goal: "g" })).status).toBe("done")
  expect(said).toEqual([{ check: false, image: undefined }])
  const shot = { base64: screen } as Parameters<Planner["plan"]>[0]["shot"]
  expect(await blind.plan({ goal: "g", shot, runId: "r", ask: { kind: "check" } })).toBe("")
  expect(said).toHaveLength(1)
})

const WHY_UNCHECKED = "the planner could not check the screen against the goal, so Manina can't say it is done"

test("an iPhone run that loses its visual planner before the first check still needs confirmation", async () => {
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => {
    asked.push(ask.kind)
    throw new ApiError("limit", 429)
  } }
  const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  let stats: RunStats | undefined
  const notes: string[] = []
  const result = await run({ actor, planner }, phone(false, "iphone").device, { goal: "g", onStats: (s) => (stats = s), onEvent: (e) => e.type === "note" && notes.push(e.text) })
  expect(result).toMatchObject({ status: "needs", text: WHY_UNCHECKED })
  expect(stats).toMatchObject({ failure_code: "not_done", plan_failure_code: "plan_limit", done_checks: 0 })
  // A planned run can still be given steps of its own.
  expect(notes).toContain("the planner is out for today (2,000 plans a day); write the steps with --steps")
  expect(asked).toEqual(["plan"])
})

test("a check that fails, or checks used up that each found it not done, do not end the run as done", async () => {
  const done: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  let stats: RunStats | undefined
  // The check times out: unattended, the run ends as needs, not done.
  const asked: string[] = []
  const late: Planner = {
    id: "p",
    sees: true,
    plan: async ({ ask }) => {
      asked.push(ask.kind)
      if (ask.kind === "check") throw coded(new ProviderError("p: no answer in time", true), "timeout", "provider.chat")
      return "1. Read the value"
    },
  }
  const timedOut = await run({ actor: done, planner: late }, phone(false, "iphone").device, { goal: "g", onStats: (s) => (stats = s) })
  expect(timedOut).toMatchObject({ status: "needs", text: WHY_UNCHECKED })
  expect(stats).toMatchObject({ failure_code: "not_done", plan_failures: 1, plan_failure_code: "timeout", done_checks: 1, not_done: 0 })
  expect(asked).toEqual(["plan", "check"])
  // Attended, the person is asked whether it is done, and when it is not, to do it.
  const questions: string[] = []
  await run({ actor: done, planner: late }, phone(false, "iphone").device, { goal: "g", ask: async (q) => (questions.push(q), false) })
  expect(questions).toEqual([`Is the goal done? Manina can't confirm it: ${WHY_UNCHECKED}.`, `Needs you: ${WHY_UNCHECKED}. Do it on the phone, then continue?`])
  // The actor says done and taps by turns; each check finds it not done. The fourth done has no check left.
  asked.length = 0
  let n = 0
  const turns: Actor = { id: "a", act: async () => (++n % 2 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap A", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const left: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. Tap A") }
  const { device, did } = phone(true, "iphone")
  const spent = await run({ actor: turns, planner: left }, device, { goal: "g", onStats: (s) => (stats = s) })
  expect(spent).toMatchObject({ status: "needs", text: WHY_NOT_DONE, steps: { length: 7 } })
  expect(stats).toMatchObject({ failure_code: "not_done", done_checks: 3, not_done: 3, steps_done: 6 })
  expect(asked).toEqual(["plan", "check", "check", "check"])
  expect(did).toHaveLength(3)
  // No action after the third negative check: the earlier disagreement must not buy another replan.
  n = 0
  asked.length = 0
  const immediate: Actor = { ...turns, act: async (input) => n >= 5 ? done.act(input) : turns.act(input) }
  const repeated = await run({ actor: immediate, planner: left }, phone(true, "iphone").device, { goal: "g" })
  expect(repeated).toMatchObject({ status: "needs", steps: { length: 6 } })
  expect(asked).toEqual(["plan", "check", "check", "check"])
})

// The bug hunt of 2026-12-04: once the checks failed or were used up, each yes cost another actor round, up to --max-steps.
test("attended, when no check can confirm it, the person says whether the goal is done", async () => {
  const goal = "start the stopwatch"
  // The check fails (timed out, out of credit): yes ends the run as done, after the one actor call.
  let acts = 0
  const done: Actor = { id: "a", act: async () => (acts++, answer({ op: "DONE", step: "done" })), locate: nowhere }
  const failing: Planner = { id: "p", sees: true, plan: async ({ ask }) => {
    if (ask.kind === "check") throw new Error("planner timed out")
    return "1. 打开时钟\n2. 点秒表"
  } }
  const questions: string[] = []
  let stats: RunStats | undefined
  const result = await run({ actor: done, planner: failing }, phone(false, "iphone").device, { goal, maxSteps: 6, ask: async (q) => (questions.push(q), true), onStats: (s) => (stats = s) })
  expect(result).toMatchObject({ status: "done", text: "done (you said so)" })
  expect(acts).toBe(1)
  expect(questions).toEqual([`Is the goal done? Manina can't confirm it: ${WHY_UNCHECKED}.`])
  expect(stats).toMatchObject({ failure_code: "none", done_by_person: true, by_person: 0 })
  // The checks used up, each finding it not done: the next done is the person's to confirm.
  let n = 0
  const turns: Actor = { id: "a", act: async () => (++n % 2 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap A", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const left: Planner = { id: "p", sees: true, plan: async () => "1. Tap A" }
  questions.length = 0
  const spent = await run({ actor: turns, planner: left }, phone(true, "iphone").device, { goal, ask: async (q) => (questions.push(q), true), onStats: (s) => (stats = s) })
  expect(spent.status).toBe("done")
  expect(questions).toEqual([`Is the goal done? Manina can't confirm it: ${WHY_NOT_DONE}.`])
  expect(stats).toMatchObject({ done_checks: 3, not_done: 3, done_by_person: true })
  // No: the person is asked to do it, as before; yes to that, and the next done is asked about again.
  acts = 0
  questions.length = 0
  const answers = [false, true, true]
  const second = await run({ actor: done, planner: failing }, phone(false, "iphone").device, { goal, ask: async (q) => (questions.push(q), answers.shift()!) })
  expect(second.status).toBe("done")
  expect(questions).toEqual([`Is the goal done? Manina can't confirm it: ${WHY_UNCHECKED}.`, `Needs you: ${WHY_UNCHECKED}. Do it on the phone, then continue?`, `Is the goal done? Manina can't confirm it: ${WHY_UNCHECKED}.`])
  expect(acts).toBe(2)
  // In auto mode nobody is asked: it is not done.
  questions.length = 0
  const auto = await run({ actor: done, planner: failing }, phone(false, "iphone").device, { goal, mode: "auto", ask: async (q) => (questions.push(q), true) })
  expect(auto).toMatchObject({ status: "needs", text: WHY_UNCHECKED })
  expect(questions).toEqual([])
}, 30_000)

// The review of #90: a second client sent a message while "Is the goal done?" waited (200, waiting: 1); yes to the old
// question then ended the run done, and the message was only kept as late.
test("a message sent while a question waits sets its answer aside: the run goes on with the message", async () => {
  let acts = 0
  const goals: string[] = []
  const done: Actor = { id: "a", act: async ({ goal }) => (acts++, goals.push(goal), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const failing: Planner = { id: "p", sees: true, plan: async ({ ask }) => {
    if (ask.kind === "check") throw new Error("planner timed out")
    return "1. 打开时钟\n2. 点秒表"
  } }
  const queue: string[] = []
  const questions: string[] = []
  const events: RunEvent[] = []
  const result = await run({ actor: done, planner: failing }, phone(false, "iphone").device, {
    goal: "start the stopwatch",
    maxSteps: 6,
    messages: () => queue.splice(0),
    onEvent: (event) => events.push(event),
    ask: async (q) => {
      questions.push(q)
      // The first time, another client sends a message before the person answers.
      if (questions.length === 1) queue.push("and then the timer for 5 minutes")
      return true
    },
  })
  const asked = `Is the goal done? Manina can't confirm it: ${WHY_UNCHECKED}.`
  // The first yes was about the goal before the message: asked again, about the goal with it.
  expect(questions).toEqual([asked, asked])
  expect(result).toMatchObject({ status: "done", text: "done (you said so)", messages: ["and then the timer for 5 minutes"] })
  expect(result.late).toBeUndefined()
  expect(acts).toBe(2)
  expect(goals[1]).toContain("and then the timer for 5 minutes")
  expect(events).toContainEqual({ type: "message", text: "and then the timer for 5 minutes" })
  // The same for a final step: the yes is set aside, nothing is tapped for it, and the step is asked about again.
  const { device, did } = phone(true)
  const sent: string[] = []
  const finals: string[] = []
  await run({ actor: { id: "a", act: async () => answer({ step_text: "Tap Pay", point: { x: 270, y: 585 }, present_prob: 0.9 }), locate: nowhere } }, device, {
    goal: "g",
    steps: "Tap Pay",
    maxSteps: 2,
    messages: () => sent.splice(0),
    ask: async (q) => (finals.push(q), finals.length === 1 && sent.push("don't pay"), finals.length === 1),
  })
  expect(finals).toEqual(["This step publishes, sends, pays or deletes: Tap Pay. Do it?", "This step publishes, sends, pays or deletes: Tap Pay. Do it?"])
  expect(did).toEqual([])
}, 30_000)

test("going round a plan stops before the next tap if the planner is text-only or the check fails", async () => {
  for (const sees of [false, true]) {
    const { device, did } = phone(true, "iphone")
    let n = 0
    const stop = new AbortController()
    const actor: Actor = { id: "a", locate: nowhere, act: async () => {
      if (++n === 6) stop.abort()
      return answer({ step: n % 2 ? "step 1" : "step 2", point: { x: 40, y: 80 }, present_prob: 1 })
    } }
    const asked: string[] = []
    const planner: Planner = { id: "p", sees, plan: async ({ ask }) => {
      asked.push(ask.kind)
      if (ask.kind === "check") throw new DOMException("timed out", "TimeoutError")
      return "1. Start\n2. Stop"
    } }
    let stats: RunStats | undefined
    const r = await run({ actor, planner }, device, { goal: "g", maxSteps: 0, signal: stop.signal, onStats: (s) => (stats = s) })
    expect(r).toMatchObject({ status: "needs", steps: { length: 3 } })
    expect(stats).toMatchObject({ failure_code: sees ? "not_done" : "stuck" })
    expect(asked).toEqual(sees ? ["plan", "check"] : ["plan"])
    expect(did).toHaveLength(2)
  }
})

test("with no step limit, going round the plan with no check left ends the run as stuck", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  // Each tap changes a box about 1% of the screen: another screen, not another page.
  const blink: Device = { ...device, tap: async (x, y) => (did.push(`tap ${x} ${y}`), screen++, undefined), frame: async () => png(540, 1170, (x, y) => (screen % 2 && x < 100 && y > 500 && y < 560 ? 255 : 0)) }
  let n = 0
  const actor: Actor = { id: "a", act: async () => (n++, n % 2 ? answer({ step: "step 1", step_text: "Start", point: { x: 270, y: 600 }, present_prob: 0.9 }) : answer({ step: "step 2", step_text: "Stop", point: { x: 270, y: 800 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), "1. Start\n2. Stop") }
  const cancel = new AbortController()
  let steps = 0
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, blink, {
    goal: "start the stopwatch, then stop it",
    maxSteps: 0,
    signal: cancel.signal,
    onStats: (s) => (stats = s),
    onEvent: (e) => e.type === "step" && ++steps >= 30 && cancel.abort(),
  })
  expect(result).toMatchObject({ status: "needs", text: "Manina keeps going round the plan, and the planner has no check left to say the goal is done" })
  expect(stats).toMatchObject({ failure_code: "stuck", done_checks: 3, not_done: 3, stalls: 1 })
  expect(asked).toEqual(["plan", "check again", "check again", "check again"])
  expect(did).toHaveLength(5)
  expect(steps).toBe(9)
})

// A paying customer's run ended in error on one 503 from the model (busy for a moment). The step now waits, takes a
// new screenshot and, if the screen is the same, asks the actor again; nothing else of the step is done again.
const tapAt = (x: number, y: number) => Response.json({ op: "TAP", op_prob: 0.95, step: "step 1", point: { x, y }, present_prob: 0.9 })
const finished = () => Response.json({ op: "DONE", op_prob: 0.95, step: "done" })
const busy = (after?: string | string[], status = 503) => () =>
  new Response("{}", { status, headers: new Headers([after ?? []].flat().map((value) => ["Retry-After", value] as [string, string])) })
/** A 503 that answered the hosted actor's own request. */
const busyError = (after: string | null = "1", status = 503) => new ApiError("unavailable", status, false, { retryAfter: after })

/** A test clock: each wait moves it on by its length, plus `late` ms. */
function clock(late = 0) {
  let at = 0
  const waits: number[] = []
  const busy = { wait: async (ms: number) => void (waits.push(ms), (at += ms + late)), now: () => at, random: () => 0 }
  return { busy, waits, tick: (ms: number) => void (at += ms) }
}

/** The account's API for a run: plans, and the actor's answers in turn, each from what it is sent; then 503. */
function account(acts: ((image: string) => Response)[], plans: (() => Response)[] = []) {
  const calls = { plan: 0, act: 0 }
  const images: string[] = []
  /** Each actor request's body, as it came. */
  const bodies: string[] = []
  const api = Bun.serve({
    port: 0,
    async fetch(req) {
      const text = await req.text()
      const body = JSON.parse(text) as { image: string }
      if (new URL(req.url).pathname === "/api/playground/plan") return (calls.plan++, plans.shift()?.() ?? Response.json({ plan: ["Tap WLAN"] }))
      calls.act++
      images.push(body.image)
      bodies.push(text)
      return acts.shift()?.(body.image) ?? busy()()
    },
  })
  const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${api.port}`)))
  return { api, brain, calls, images, bodies }
}

/**
 * A phone whose screen is screen `screen.now` (0 or 1, two pages far apart), counting the pictures taken of it. Each
 * picture differs in the status bar (as its clock would), which the test for the same screen leaves out. `dots`
 * small squares (one thumbnail pixel each) differ from the page; `scale` 2 is the same screen at twice the size.
 */
function screens(source = "adb") {
  const { device, did } = phone(false, source)
  const screen = { now: 0, frames: 0, dots: 0, scale: 1 }
  const frame = async () => {
    const n = ++screen.frames
    const { now, dots, scale } = screen
    return png(540 * scale, 1170 * scale, (px, py) => {
      const [x, y] = [Math.floor(px / scale), Math.floor(py / scale)]
      if (y < 20) return x < n * 20 ? 255 : 0
      if (y >= 600 && y < 606 && x < dots * 6) return 255
      return (y < 585) === (now === 0) ? 255 : 0
    })
  }
  return { device: { ...device, frame } as Device, did, screen }
}

test("a busy model's step asks again about its own screenshot, and is one step: same steps, plan, events and step limit", async () => {
  const runOf = async (acts: ((image: string) => Response)[]) => {
    const { api, brain, calls, bodies } = account(acts)
    const { busy, waits } = clock()
    const events: RunEvent[] = []
    const asked: string[] = []
    const live: string[] = []
    const { device, did, screen } = screens()
    let stats: RunStats | undefined
    try {
      const result = await run({ actor: brain, planner: brain }, device, {
        goal: "g", maxSteps: 2, ask: async (q) => (asked.push(q), true), onEvent: (e) => events.push(e), onStats: (s) => (stats = s), onShot: (shot) => live.push(shot.base64), busy,
      })
      const steps = result.steps.map((s) => [s.n, s.op])
      return { status: result.status, steps, events: JSON.stringify(events), did, plans: calls.plan, acts: calls.act, waits, asked, frames: screen.frames, bodies, live, stats }
    } finally {
      api.stop(true)
    }
  }
  const plain = await runOf([() => tapAt(270, 100), finished])
  const busier = await runOf([busy("1"), busy("1"), () => tapAt(270, 100), busy(), finished])
  expect(plain).toMatchObject({ status: "done", steps: [[1, "TAP"], [2, "DONE"]], plans: 1, acts: 2, waits: [], asked: [], frames: 2, did: ["tap 270 100"] })
  const same = (r: typeof plain) => ({ ...r, acts: 0, waits: [], frames: 0, bodies: [], live: [], stats: undefined, events: JSON.parse(r.events).map((e: RunEvent) => e.type) })
  expect(same(busier)).toEqual(same(plain))
  expect(busier).toMatchObject({ acts: 5, waits: [1000, 1000, 1000], frames: 5 })
  // Each ask again is the same request, byte for byte, about the step's own screenshot.
  expect(new Set(busier.bodies.slice(0, 3)).size).toBe(1)
  expect(new Set(busier.bodies.slice(3)).size).toBe(1)
  // The screenshots taken to see whether the screen looks the same are published nowhere: the live picture is each
  // step's own, once; events hold no picture of them.
  expect(busier.live).toHaveLength(2)
  expect(busier.live).toEqual([JSON.parse(busier.bodies[0]!).image, JSON.parse(busier.bodies[3]!).image])
  for (const body of busier.bodies) expect(busier.events).not.toContain(JSON.parse(body).image.slice(0, 64))
  // Counted as one step each; the asks again are not steps, taps or replans.
  expect(busier.stats).toMatchObject({ steps: 2, taps: 1, replans: 0, steps_done: 2 })
})

// The review of #110 (round 3): the screen went A, A, then B with a 503, then A again. The look at B had left its
// traces, and A was tapped a third time. Now a screen that changed while the run waited ends the run as main does.
test("a screen that changed while the run waited ends the run on that 503, as main; nothing of the failed look is kept", async () => {
  // The screen is A for two taps, B at step 3 (503), then A while the run waits; and the reverse, A then B.
  for (const [third, during] of [[1, 0], [0, 1]] as const) {
    const { device, did, screen } = screens("iphone")
    let acts = 0
    const actor: Actor = {
      id: "manina",
      act: async () => {
        acts++
        if (acts === 2) screen.now = third
        if (acts === 3) throw busyError()
        return answer({ point: { x: 15, y: 25 }, present_prob: 0.9 })
      },
      locate: nowhere,
    }
    const { busy, waits } = clock()
    let stats: RunStats | undefined
    // The screen changes 30 ms into the wait.
    const changing = { ...busy, wait: async (ms: number) => (await busy.wait(ms), await Bun.sleep(30), void (screen.now = during)) }
    const result = await run({ actor }, device, { goal: "g", busy: changing, onStats: (s) => (stats = s) })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect(stats).toMatchObject({ failure_code: "account_unavailable", failure_stage: "manina.api", error_class: "ApiError", http_status: 503, failed_step: 3 })
    expect(did).toEqual(["tap 15 25", "tap 15 25"])
    expect(acts).toBe(3)
    expect(waits).toEqual([1000])
  }
})

test("the screen changing while the run waits, as it waits: the step ends on that 503, with nothing tapped", async () => {
  const { device, did, screen } = screens()
  const { api, brain, calls } = account([busy("1"), () => tapAt(15, 25)])
  const { busy: fake, waits } = clock()
  try {
    const busy = { ...fake, wait: async (ms: number) => (await fake.wait(ms), void (screen.now = 1)) }
    const result = await run({ actor: brain, planner: brain }, device, { goal: "g", busy })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect(did).toEqual([])
    expect(calls.act).toBe(1)
    expect(waits).toEqual([1000])
    expect(screen.frames).toBe(2)
  } finally {
    api.stop(true)
  }
})

test("a model busy on every ask ends the run as main does on that 503, after 4 asks", async () => {
  const { api, brain, calls } = account([])
  const { busy, waits } = clock()
  try {
    let stats: RunStats | undefined
    const { device, did } = screens()
    const asked: string[] = []
    const result = await run({ actor: brain, planner: brain }, device, { goal: "g", ask: async (q) => (asked.push(q), true), onStats: (s) => (stats = s), busy })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect(stats).toMatchObject({ failure_code: "account_unavailable", failure_stage: "manina.api", error_class: "ApiError", http_status: 503, call_retries: 0, failed_step: 1, steps: 0 })
    expect(calls).toEqual({ plan: 1, act: 4 })
    expect(waits).toEqual([1000, 2000, 4000])
    expect(did).toEqual([])
    expect(asked).toEqual([])
  } finally {
    api.stop(true)
  }
})

test("Retry-After: decimal digits are waited, within 20 s of the first busy answer; anything else waits about 1, 2 and 4 s", async () => {
  const cases: [string | string[], number, number[]][] = [
    // Past the 20 s: not waited; the run ends on that 503.
    ["25", 1, []],
    ["025", 1, []],
    ["8", 3, [8000, 8000]],
    ["0", 4, [0, 0, 0]],
    ["-1", 4, [1000, 2000, 4000]],
    [["1", "2"], 4, [1000, 2000, 4000]],
    ["Wed, 21 Oct 2026 07:28:00 GMT", 4, [1000, 2000, 4000]],
    ["1.5", 4, [1000, 2000, 4000]],
  ]
  for (const [after, acts, expected] of cases) {
    const { api, brain, calls } = account(Array.from({ length: 4 }, () => busy(after)))
    const { busy: fake, waits } = clock()
    try {
      const result = await run({ actor: brain, planner: brain }, screens().device, { goal: "g", busy: fake })
      expect([after, result.status, result.text, calls.act, waits]).toEqual([after, "error", "Manina is unavailable right now (503)", acts, expected])
    } finally {
      api.stop(true)
    }
  }
  const { api, brain } = account([busy("09"), () => tapAt(270, 100), finished])
  const { busy: fake, waits } = clock()
  try {
    expect((await run({ actor: brain, planner: brain }, screens().device, { goal: "g", busy: fake })).status).toBe("done")
    expect(waits).toEqual([9000])
  } finally {
    api.stop(true)
  }
  // A little jitter.
  const jittery = account([busy(), busy(), () => tapAt(270, 100), finished])
  const jitter = clock()
  try {
    await run({ actor: jittery.brain, planner: jittery.brain }, screens().device, { goal: "g", busy: { ...jitter.busy, random: () => 0.5 } })
    expect(jitter.waits).toEqual([1125, 2250])
  } finally {
    jittery.api.stop(true)
  }
})

// The review of #110 (round 3): a timer that woke at 20.87 s scheduled another 10 s and sent at 30.87 s.
test("the 20 s are real time since the first busy answer: a late wake asks no more, and the next wait counts what passed", async () => {
  // A 1 s wait that wakes at 20.87 s.
  const late = account([busy("1"), busy("10"), () => tapAt(270, 100)])
  const slow = clock(19_870)
  // Waking at 15 s: a 10 s wait would end past 20 s.
  const later = account([busy("1"), busy("10"), () => tapAt(270, 100)])
  const slower = clock(14_000)
  try {
    expect(await run({ actor: late.brain, planner: late.brain }, screens().device, { goal: "g", busy: slow.busy })).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect([late.calls.act, slow.waits]).toEqual([1, [1000]])
    expect(await run({ actor: later.brain, planner: later.brain }, screens().device, { goal: "g", busy: slower.busy })).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect([later.calls.act, slower.waits]).toEqual([2, [1000]])
  } finally {
    late.api.stop(true)
    later.api.stop(true)
  }
  // Time the actor takes counts too: two asks of 9 s each after the first.
  let acts = 0
  const { busy: fake, waits, tick } = clock()
  const actor: Actor = { id: "manina", act: async () => (acts++ && tick(9_000), Promise.reject(busyError(null))), locate: nowhere }
  expect((await run({ actor }, screens().device, { goal: "g", busy: fake })).status).toBe("error")
  expect([acts, waits]).toEqual([3, [1000, 2000]])
})

// The review of #110: a timed-out call made one to look again went unnoticed; a token service, a redirect or the
// phone failing were taken for the model being busy.
test("only an HTTP 502, 503 or 504 answering the actor's request is asked again", async () => {
  const refused = Object.assign(new TypeError("Unable to connect"), { code: "ConnectionRefused" })
  const cases: [string, () => Error, number][] = [
    ["502", () => busyError(null, 502), 4],
    ["503", () => busyError(null, 503), 4],
    ["504", () => busyError(null, 504), 4],
    ["503 after a redirect", () => new ApiError("unavailable", 503), 1],
    ["refused", () => refused, 1],
    ["timed out", () => new ApiError("unavailable", 0, true), 1],
    ["DOMException timeout", () => new DOMException("The operation timed out.", "TimeoutError"), 1],
    ["token refresh 503", () => coded(new Error("sign-in refresh failed (503)"), "account_unavailable", "manina.session", { status: 503 }), 1],
    ["500", () => new ApiError("unavailable", 500), 1],
    ["400", () => new ApiError("input", 400), 1],
    ["402", () => new ApiError("topup", 402), 1],
    ["429", () => new ApiError("limit", 429), 1],
    ["a chat model's 503", () => new ProviderError("HTTP 503"), 1],
    ["unreadable", () => new InvalidAnswerError(), 1],
  ]
  for (const [name, error, expected] of cases) {
    let acts = 0
    const actor: Actor = { id: "manina", act: async () => (acts++, Promise.reject(error())), locate: nowhere }
    const { busy, waits } = clock()
    const result = await run({ actor }, screens().device, { goal: "g", busy })
    expect([name, result.status, acts, waits.length]).toEqual([name, "error", expected, expected - 1])
  }
  // Any other actor, even one throwing the hosted client's 503 (an adapter that calls it, and may try again itself): one ask.
  let other = 0
  const adapter: Actor = { id: "custom", act: async () => (other++, Promise.reject(busyError())), locate: nowhere }
  expect((await run({ actor: adapter }, screens().device, { goal: "g", busy: clock().busy })).status).toBe("error")
  expect(other).toBe(1)
  // The phone failing to tap is not asked again, nor is the actor.
  let acts = 0
  let taps = 0
  const actor: Actor = { id: "manina", act: async () => (acts++, answer({ point: { x: 15, y: 25 }, present_prob: 0.9 })), locate: nowhere }
  const { device } = screens()
  const failing: Device = { ...device, tap: async () => (taps++, Promise.reject(busyError())) }
  expect((await run({ actor }, failing, { goal: "g", busy: clock().busy })).status).toBe("error")
  expect([acts, taps]).toEqual([1, 1])
})

test("a refused token refresh is tried once, and a redirect to a closed port sends the request once, as on main", async () => {
  // The token is due for a refresh, and its service refuses the connection.
  const actorApi = Bun.serve({ port: 0, fetch: () => tapAt(270, 100) })
  const real = globalThis.fetch
  let refreshes = 0
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://securetoken.googleapis.com/")) return real(input, init)
    refreshes++
    throw Object.assign(new TypeError("Unable to connect"), { code: "ConnectionRefused" })
  }) as typeof fetch
  try {
    const due = new Session({ type: "oauth", refresh: "r", access: "", expires: 0, env: { name: "test", site: "", api: `http://127.0.0.1:${actorApi.port}` }, firebaseApiKey: "k" }, false)
    const brain = maninaBrain(new Client(due))
    const { device, screen } = screens()
    expect((await run({ actor: brain }, device, { goal: "g", busy: clock().busy })).status).toBe("error")
    expect([refreshes, screen.frames]).toEqual([1, 1])
  } finally {
    globalThis.fetch = real
    actorApi.stop(true)
  }
  // The origin reads the whole request, then redirects to a port nobody listens on.
  const gone = Bun.serve({ port: 0, fetch: () => new Response() })
  const closed = `http://127.0.0.1:${gone.port}/x`
  gone.stop(true)
  let bodies = 0
  const origin = Bun.serve({ port: 0, fetch: async (req) => (await req.text(), bodies++, new Response(null, { status: 307, headers: { Location: closed } })) })
  try {
    const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${origin.port}`)))
    expect((await run({ actor: brain }, screens().device, { goal: "g", busy: clock().busy })).status).toBe("error")
    expect(bodies).toBe(1)
  } finally {
    origin.stop(true)
  }
})

// The review of #110 (round 3): messages that came during 502s were each taken, with a paid replan, inside one step.
test("with --max-steps 1, messages sent while the actor is asked again wait for the next step: no replan, the actor's asks only", async () => {
  const sent: string[] = []
  const { api, brain, calls } = account([
    () => (sent.push("one"), busy(undefined, 502)()),
    () => (sent.push("two"), busy(undefined, 502)()),
    () => (sent.push("three"), busy(undefined, 502)()),
    finished,
  ])
  try {
    const result = await run({ actor: brain, planner: brain }, screens().device, { goal: "g", maxSteps: 1, messages: () => sent.splice(0), busy: clock().busy })
    expect(result.status).toBe("done")
    expect(calls).toEqual({ plan: 1, act: 4 })
  } finally {
    api.stop(true)
  }
})

test("Stop before, during or after a wait, after the new screenshot or during an ask again: stopped, with nothing on the phone", async () => {
  const at = async (when: "before" | "during" | "wake" | "screenshot" | "answer") => {
    const stop = new AbortController()
    const { device, did, screen } = screens()
    let acts = 0
    // The actor does not look at the signal: Stop during its second ask leaves its answer to be dropped.
    const actor: Actor = {
      id: "manina",
      act: async () => {
        acts++
        if (acts === 1 && when === "before") stop.abort()
        if (acts === 2 && when === "answer") stop.abort()
        if (acts === 1) throw busyError(when === "during" ? "10" : "1")
        return answer({ point: { x: 15, y: 25 }, present_prob: 0.9 })
      },
      locate: nowhere,
    }
    const { busy, waits } = clock()
    const frame = device.frame
    const watched: Device = { ...device, frame: async (signal) => (screen.frames === 1 && when === "screenshot" && stop.abort(), frame(signal)) }
    // "during": the run's own wait, 10 s, stopped after 50 ms; "wake": stopped as the wait ends.
    const wait = when === "during" ? undefined : async (ms: number) => (await busy.wait(ms), void (when === "wake" && stop.abort()))
    if (when === "during") setTimeout(() => stop.abort(), 50)
    const started = Date.now()
    const result = await run({ actor }, watched, { goal: "g", signal: stop.signal, busy: { ...busy, wait } })
    return { status: result.status, quick: Date.now() - started < 2000, acts, frames: screen.frames, did, waits }
  }
  expect(await at("before")).toEqual({ status: "stopped", quick: true, acts: 1, frames: 1, did: [], waits: [] })
  expect(await at("during")).toEqual({ status: "stopped", quick: true, acts: 1, frames: 1, did: [], waits: [] })
  expect(await at("wake")).toEqual({ status: "stopped", quick: true, acts: 1, frames: 1, did: [], waits: [1000] })
  expect(await at("screenshot")).toEqual({ status: "stopped", quick: true, acts: 1, frames: 2, did: [], waits: [1000] })
  expect(await at("answer")).toEqual({ status: "stopped", quick: true, acts: 2, frames: 2, did: [], waits: [1000] })
})

// The review of #110 (round 3): the step's time was the last ask's alone, 0 where the step took 1.35 s.
test("a step asked again reports its whole time: the asks and the waits", async () => {
  let acts = 0
  const actor: Actor = { id: "manina", act: async () => (acts++ ? Promise.reject(busyError("25")) : Promise.reject(busyError("1"))), locate: nowhere }
  let stats: RunStats | undefined
  const real = { wait: (ms: number) => Bun.sleep(250 + ms * 0), random: () => 0 }
  await run({ actor }, screens().device, { goal: "g", busy: real, onStats: (s) => (stats = s) })
  expect(acts).toBe(2)
  expect(stats!.last_step_ms).toBeGreaterThanOrEqual(200)
  expect(stats!.model_ms).toBeGreaterThanOrEqual(200)
})

// The review of #110 (round 4): the actor answered for the new picture and the step went on with the old one. Twice
// the size, the same layout: the actor's point on the new picture was scaled with the old one's size, onto another
// control. A different size is a changed screen: the step ends on that 503, as main.
test("a new screenshot of another size is a changed screen: the run ends on that 503, with nothing tapped", async () => {
  const { device, did, screen } = screens()
  const { api, brain, calls } = account([busy("1"), () => tapAt(270, 540)])
  const { busy: fake, waits } = clock()
  try {
    const busy = { ...fake, wait: async (ms: number) => (await fake.wait(ms), void (screen.scale = 2)) }
    const result = await run({ actor: brain, planner: brain }, device, { goal: "g", busy })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect([did, calls.act, waits]).toEqual([[], 1, [1000]])
  } finally {
    api.stop(true)
  }
})

test("each new screenshot is compared with the step's own, not with the one before it: a screen that drifts ends on the 503", async () => {
  const { device, did, screen } = screens()
  const { api, brain, calls } = account([busy("1"), busy("1"), finished])
  const { busy: fake, waits } = clock()
  try {
    // 0, then 10, then 20 small squares: each 10 from the one before, 20 from the step's.
    const busy = { ...fake, wait: async (ms: number) => (await fake.wait(ms), void (screen.dots += 10)) }
    const result = await run({ actor: brain, planner: brain }, device, { goal: "g", busy })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect([did, calls.act, waits]).toEqual([[], 2, [1000, 1000]])
  } finally {
    api.stop(true)
  }
})

// The review of #110 (round 4): Retry-After: 19, then a screenshot that took 1.5 s; the next ask went out at 20.5 s.
test("no ask is started later than 20 s after the first busy answer, however long the new screenshot took", async () => {
  const { device, did } = screens()
  const { api, brain, calls } = account([busy("19"), () => tapAt(270, 100)])
  const { busy: fake, waits, tick } = clock()
  const frame = device.frame
  let frames = 0
  const slow: Device = { ...device, frame: async (signal) => (frames++ && tick(1_500), frame(signal)) }
  try {
    const result = await run({ actor: brain, planner: brain }, slow, { goal: "g", busy: fake })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect([did, calls.act, waits, frames]).toEqual([[], 1, [19000], 2])
  } finally {
    api.stop(true)
  }
})

// The review of #110 (round 4): a 303 to another endpoint that answered 503 asked the actor four times.
test("a 503 after a redirect is not the actor's own answer: the actor is asked once, as on main", async () => {
  const calls: string[] = []
  const api = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      calls.push(req.method + " " + path)
      if (path === "/api/playground/plan") return Response.json({ plan: ["Tap WLAN"] })
      if (path === "/api/playground/act") return new Response(null, { status: 303, headers: { Location: "/api/account" } })
      return new Response("{}", { status: 503, headers: { "Retry-After": "0" } })
    },
  })
  try {
    const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${api.port}`)))
    const { busy, waits } = clock()
    expect((await run({ actor: brain, planner: brain }, screens().device, { goal: "g", busy })).status).toBe("error")
    expect(calls.filter((c) => !c.endsWith("/plan"))).toEqual(["POST /api/playground/act", "GET /api/account"])
    expect(waits).toEqual([])
  } finally {
    api.stop(true)
  }
})

// A limit shared with every step on main: Stop that comes after the actor answered and before the phone is driven
// does not hold that action back. whenBusy adds no wait between its last look at Stop and its answer.
test("as on main, Stop that comes as the actor answers a step's first ask lets that step's action out", async () => {
  const stop = new AbortController()
  const { device, did } = screens()
  const actor: Actor = { id: "manina", act: async () => (stop.abort(), answer({ point: { x: 15, y: 25 }, present_prob: 0.9 })), locate: nowhere }
  const result = await run({ actor }, device, { goal: "g", signal: stop.signal, busy: clock().busy })
  expect(result.status).toBe("stopped")
  expect(did).toEqual(["tap 15 25"])
})

// The baseline (the owner's ruling): main, with an actor that took as long to answer, the screen changing while it
// thinks. Main acts on the answer about the screenshot it sent without looking again; this PR does the same, with a
// look first that the screen still looks the same. Each trace runs both: "slow", main's step with a slow actor (the
// screen changes during its ask), and "busy", this PR's with a busy model (the screen changes during the wait).
type Screen = ReturnType<typeof screens>["screen"]
async function analogue(
  variant: "slow" | "busy",
  o: { source?: string; at: number; change: (screen: Screen) => void; answers: ((screen: Screen) => ActResult)[]; planner?: (live: string[]) => Planner; start?: (screen: Screen) => void },
) {
  const { device, did, screen } = screens(o.source)
  o.start?.(screen)
  const live: string[] = []
  let asks = 0
  let busyOnce = variant === "busy"
  const actor: Actor = {
    id: "manina",
    act: async () => {
      const n = ++asks
      if (n === o.at && busyOnce) {
        busyOnce = false
        asks--
        throw busyError()
      }
      if (n === o.at && variant === "slow") o.change(screen)
      return o.answers[n - 1]?.(screen) ?? answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { busy } = clock()
  const waiting = { ...busy, wait: async (ms: number) => (await busy.wait(ms), o.change(screen)) }
  const result = await run({ actor, planner: o.planner?.(live) }, device, { goal: "g", maxSteps: 8, mode: "auto", onShot: (shot) => live.push(shot.base64), busy: waiting })
  return { status: result.status, text: result.text, did, ops: result.steps.map((step) => step.op), plan: result.plan }
}
const tapThere = () => answer({ point: { x: 15, y: 25 }, present_prob: 0.9 })

/** Trace 1: a visual plan written from the step's screenshot; an icon changes within the same-screen tolerance (13). */
const iconChanges = {
  at: 1,
  change: (screen: Screen) => void (screen.dots = 13),
  answers: [() => answer({ point: { x: 270, y: 540 }, present_prob: 0.9, step_text: "Tap the control" })],
  planner: (live: string[]): Planner => ({ id: "p", sees: true, plan: async ({ shot }) => (shot.base64 === live[0] ? "1. Tap the control" : "1. Delete the note") }),
}
/** Trace 2: on an iPhone, two taps on a still screen; step 3 sees 17 changed squares, then 16 (and the reverse). */
const repeatTap = (first: number, then: number) => ({
  source: "iphone",
  at: 3,
  change: (screen: Screen) => void (screen.dots = then),
  answers: [tapThere, (screen: Screen) => ((screen.dots = first), tapThere()), tapThere, tapThere],
})
/** Trace 3: on an iPhone, the screen goes A, B, A, B; step 5 sees A with one square off, then A. */
const bounce = {
  source: "iphone",
  at: 5,
  change: (screen: Screen) => void (screen.dots = 0),
  answers: [1, 0, 1, 0, 1].map((page, i) => (screen: Screen) => ((screen.now = page), i === 3 && (screen.dots = 1), tapThere())),
}
/** Trace 4: the plan, written from the step's screenshot, says to type 1; the digit becomes 7 (12 squares). */
const digit = {
  at: 1,
  change: (screen: Screen) => void (screen.dots = 12),
  answers: [() => answer({ op: "TYPE", step: "step 1", step_text: 'Type "1"' })],
  planner: (live: string[]): Planner => ({ id: "p", sees: true, plan: async ({ shot, ask }) => (ask.kind === "type" ? (shot.base64 === live[0] ? "1" : "7") : shot.base64 === live[0] ? '1. Type "1"' : '1. Type "7"') }),
}

const traces: [string, Parameters<typeof analogue>[1], Awaited<ReturnType<typeof analogue>>][] = [
  ["an icon changes within the tolerance: the plan's step is tapped", iconChanges, { status: "done", text: "done", did: ["tap 270 540"], ops: ["TAP", "DONE"], plan: "1. Tap the control" }],
  ["17 then 16 changed squares at the third tap", repeatTap(17, 16), { status: "done", text: "done", did: Array(4).fill("tap 15 25"), ops: ["TAP", "TAP", "TAP", "TAP", "DONE"], plan: "1. g" }],
  ["16 then 17 changed squares at the third tap", repeatTap(16, 17), { status: "needs", text: "Manina keeps trying the same thing here and the screen does not change", did: Array(2).fill("tap 15 25"), ops: ["TAP", "TAP", "TAP"], plan: "1. g" }],
  ["a one-square bounce at step 5", bounce, { status: "needs", text: "Manina keeps going back and forth between two screens", did: Array(4).fill("tap 15 25"), ops: Array(5).fill("TAP"), plan: "1. g" }],
  ["the digit 1 becomes 7: the plan's 1 is typed", digit, { status: "done", text: "done", did: ["type 1"], ops: ["TYPE", "DONE"], plan: '1. Type "1"' }],
]

test("main's step with a slow actor, the screen changing while it thinks: the outcomes this PR is held to", async () => {
  for (const [name, trace, outcome] of traces) expect([name, await analogue("slow", trace)]).toEqual([name, outcome as never])
})

test("a busy model, the screen changing while the run waits: each trace ends as main's step with a slow actor", async () => {
  for (const [name, trace] of traces) expect([name, await analogue("busy", trace)]).toEqual([name, await analogue("slow", trace)])
})

// The review of #110 (round 5): an observer that threw a stored 503 after the answer was taken for the actor's.
test("only what the actor's call throws is looked at: a busy error from anything else is not asked again", async () => {
  let acts = 0
  const actor: Actor = { id: "manina", act: async () => (acts++, tapThere()), locate: nowhere }
  // The live picture's observer throws a hosted 503 at step 2.
  let shots = 0
  const result = await run({ actor }, screens().device, { goal: "g", busy: clock().busy, onShot: () => void (shots++ === 1 && (() => { throw busyError() })()) })
  expect([result.status, acts]).toEqual(["error", 1])
  // The look at the screen throws one after a busy answer: the step ends on the actor's 503.
  let tries = 0
  const busyActor: Actor = { id: "manina", act: async () => (tries++, Promise.reject(busyError(null, 504))), locate: nowhere }
  const { device } = screens()
  let frames = 0
  const frame = device.frame
  const throwing: Device = { ...device, frame: async (signal) => (frames++ ? Promise.reject(busyError()) : frame(signal)) }
  expect(await run({ actor: busyActor }, throwing, { goal: "g", busy: clock().busy })).toMatchObject({ status: "error", text: "Manina is unavailable right now (504)" })
  expect(tries).toBe(1)
})

// The review of #110 (round 5): the wall clock moved back 5 s and an ask started 20.5 s after the first busy answer.
test("the 20 s are on a monotonic clock: moving the wall clock back or forward changes nothing", async () => {
  const realPerf = performance.now.bind(performance)
  const realDate = Date.now
  let mono = 0
  let wall = 1_000_000
  const perf = spyOn(performance, "now").mockImplementation(() => mono)
  const date = spyOn(Date, "now").mockImplementation(() => wall)
  try {
    // Back: Retry-After 19, a screenshot of 1.5 s, the wall clock 5 s back. Forward: four 1 s waits, the wall 30 s on.
    const outcome = async (after: string, shift: number, shot: number) => {
      let acts = 0
      const actor: Actor = { id: "manina", act: async () => (acts++, Promise.reject(busyError(after))), locate: nowhere }
      const { device } = screens()
      const frame = device.frame
      let frames = 0
      const slow: Device = { ...device, frame: async (signal) => (frames++ && ((mono += shot), (wall += shot)), frame(signal)) }
      const waits: number[] = []
      const wait = async (ms: number) => void (waits.push(ms), (mono += ms), (wall += ms + shift))
      await run({ actor }, slow, { goal: "g", busy: { wait, random: () => 0 } })
      return [acts, waits]
    }
    expect(await outcome("19", -5_000, 1_500)).toEqual([1, [19000]])
    expect(await outcome("1", 30_000, 0)).toEqual([4, [1000, 1000, 1000]])
  } finally {
    perf.mockRestore()
    date.mockRestore()
  }
  expect(performance.now()).toBeGreaterThan(0)
  void realPerf
  void realDate
})

// The review of #110 (round 6): the iPhone's decoder gave the step's picture, then held the screenshot taken to
// compare; the run kept the phone after Stop, and past 20 s without it. Main's step with a slow actor had ended.
test("a screenshot to compare that does not come back is left: Stop ends the run at once, and the 20 s end it on the 503", async () => {
  const hung = () => {
    const { device, did } = screens()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let frames = 0
    const frame = device.frame
    const hanging: Device = { ...device, frame: async (signal) => (frames++ ? (await held, frame(signal)) : frame(signal)) }
    return { device: hanging, did, release }
  }
  const busyActor = () => {
    const calls = { acts: 0 }
    const actor: Actor = { id: "manina", act: async () => (calls.acts++, Promise.reject(busyError("1"))), locate: nowhere }
    return { actor, calls }
  }
  // Stop 50 ms into the held screenshot, with the run's own bound.
  {
    const { device, did, release } = hung()
    const { actor, calls } = busyActor()
    const stop = new AbortController()
    const live: string[] = []
    const { busy } = clock()
    const wait = async (ms: number) => (await busy.wait(ms), void setTimeout(() => stop.abort(), 50))
    const started = Date.now()
    const result = await run({ actor }, device, { goal: "g", signal: stop.signal, onShot: (s) => live.push(s.base64), busy: { ...busy, wait } })
    expect([result.status, Date.now() - started < 1000, calls.acts, did, live.length]).toEqual(["stopped", true, 1, [], 1])
    // The screenshot comes back later: nothing reads it.
    release()
    await Bun.sleep(20)
    expect([calls.acts, did, live.length]).toEqual([1, [], 1])
  }
  // No Stop: the bound is what is left of the 20 s after a 1 s wait, 19 s; then the step ends on the actor's 503.
  {
    const { device, did, release } = hung()
    const { actor, calls } = busyActor()
    const { busy, waits } = clock()
    const bounds: number[] = []
    const result = await run({ actor }, device, { goal: "g", busy: { ...busy, bound: async (ms) => void bounds.push(ms) } })
    expect(result).toMatchObject({ status: "error", text: "Manina is unavailable right now (503)" })
    expect([waits, bounds, calls.acts, did]).toEqual([[1000], [19000], 1, []])
    release()
    await Bun.sleep(20)
    expect([calls.acts, did]).toEqual([1, []])
  }
})

// The review of #110 (round 6): logged out while the actor's request was pending, the ask again renewed the token
// with the run's session, which saved the old account back. Main does the same with the run's next step: a run that
// outlives a logout keeps its session, and its next request past the renewal saves it. A limit shared with main.
async function afterLogout(variant: "next step" | "ask again", during: "logout" | "save B") {
  const dir = process.env.MANINA_CONFIG_DIR
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const real = globalThis.fetch
  let renewals = 0
  // Each ID token is good for 5 minutes, the renewal threshold: every request renews it, and the refresh rotates.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://securetoken.googleapis.com/")) return real(input, init)
    renewals++
    return Response.json({ id_token: "id" + renewals, refresh_token: "rotated" + renewals, expires_in: "300" })
  }) as typeof fetch
  let acts = 0
  const api = Bun.serve({
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/api/playground/plan") return Response.json({ plan: ["Tap WLAN"] })
      acts++
      if (acts === 1) {
        if (during === "logout") removeCredential("manina")
        else saveCredential("manina", { ...a, refresh: "b", email: "b@example.com" })
        return variant === "ask again" ? busy("0")() : tapAt(270, 100)
      }
      return variant === "ask again" && acts === 2 ? tapAt(270, 100) : finished()
    },
  })
  const a = { type: "oauth" as const, refresh: "a", access: "", expires: 0, env: { name: "test", site: "", api: `http://127.0.0.1:${api.port}` }, firebaseApiKey: "k", email: "a@example.com" }
  try {
    saveCredential("manina", a)
    const brain = maninaBrain(new Client(new Session(a)))
    const result = await run({ actor: brain }, screens().device, { goal: "g", busy: clock().busy })
    const saved = credential("manina") as { email?: string; refresh?: string } | undefined
    return { status: result.status, saved: saved && { email: saved.email, refresh: saved.refresh?.replace(/\d+$/, "") } }
  } finally {
    globalThis.fetch = real
    api.stop(true)
    process.env.MANINA_CONFIG_DIR = dir
  }
}

test("on main, a run that outlives a logout saves the old account back with its next step's request", async () => {
  expect(await afterLogout("next step", "logout")).toEqual({ status: "done", saved: { email: "a@example.com", refresh: "rotated" } })
  expect(await afterLogout("next step", "save B")).toEqual({ status: "done", saved: { email: "a@example.com", refresh: "rotated" } })
})

test("an ask again after a logout does what main's next step does: the run's session saves the old account back", async () => {
  expect(await afterLogout("ask again", "logout")).toEqual({ status: "done", saved: { email: "a@example.com", refresh: "rotated" } })
  expect(await afterLogout("ask again", "save B")).toEqual({ status: "done", saved: { email: "a@example.com", refresh: "rotated" } })
})

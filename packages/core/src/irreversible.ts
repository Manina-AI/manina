// Buttons that cannot be taken back, as the run's taps see them: tapped twice, an order is placed or a message is sent
// twice. Narrow on purpose, unlike the words that make a step final in run.ts (which only ask, so a wide net costs a
// question): a tap refused here ends the run.

/** Money: an order placed or a payment made. At most one tap on such a button in a run. */
const MONEY =
  /(?:确认|立即|马上|去|提交)?(?:下单|下订单|支付(?!宝)|付款|购买)|提交订单|\b(?:pay(?: now)?|place (?:the |your |my )?order|buy(?: now)?|purchase|confirm (?:payment|order))\b/i
/** Sending: a second tap only after the screen changed (another message, another form). */
const SEND = /(?:确认)?(?:发送|提交)|\b(?:send|submit)\b/i

/** Adding: "+" standing alone (not "+86", not "C++"), or the words for it. */
const ADD = /(?:^|[\s(（\p{Script=Han}])(\+)(?=$|[\s)）.。,，\p{Script=Han}])|\b(add|save|create)\b|(添加|保存|新建|创建|新增)/iu

/** The text of a step's first quoted label: 点"下单", Tap “Pay”, 点击「提交订单」. */
const QUOTED = /["“「『'‘]([^"”」』'’]{1,24})["”」』'’]/

export type IrreversibleTap = {
  /** The button, as told apart from others in a run: the words that name it ("确认支付" is not "立即支付"). */
  key: string
  /** Money: once a run. Else only not again on the same screen. */
  money: boolean
}

/**
 * The irreversible button a tap step names, or undefined. A step that quotes a label is about that label alone
 * (点"支付宝" is not paying, 点"购买记录" is not buying unless the label is the button's words).
 */
export function irreversibleTap(step: string): IrreversibleTap | undefined {
  const text = step.normalize("NFKC").trim()
  const label = QUOTED.exec(text)?.[1]?.trim()
  const where = label ?? text
  const money = MONEY.exec(where)
  const send = money ? undefined : SEND.exec(where)
  const found = money ?? send
  if (!found) return undefined
  // A quoted label is a button only when it is the words for it and at most an amount ("确认支付", "Pay ¥12.00"),
  // not a page or a list that names them ("购买记录", "Payment methods").
  if (label && !/^[\s\d.,:：¥￥$€£元()（）]*$/.test(label.replace(found[0], ""))) return undefined
  // Unquoted, Chinese words that go on into a page's name are not the button either (点击购买记录, not 点击购买按钮).
  if (!label && /^(?![按键])\p{Script=Han}/u.test(where.slice(found.index + found[0].length))) return undefined
  return { key: found[0].toLowerCase(), money: Boolean(money) }
}

/**
 * Adding: a new alarm, event, note or contact made or saved ("+", Add, Save, 添加, 保存). Tapped again after it took,
 * the same thing is there twice. The button's word, normalized ("＋" is "+"), or undefined. A step that quotes a label
 * is about that label alone.
 */
export function addingTap(step: string): string | undefined {
  const text = step.normalize("NFKC").trim()
  const where = QUOTED.exec(text)?.[1]?.trim() ?? text
  return ADD.exec(where)?.slice(1).find(Boolean)?.toLowerCase()
}

/** When a saved intent runs: daily {time}, weekly {time, days 0-6 with 0 = Sunday}, or interval {minutes >= 5}. */
export interface Schedule {
  kind: "daily" | "weekly" | "interval"
  time?: string
  days?: number[]
  minutes?: number
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/
const whole = (n: unknown, min: number, max: number) => Number.isInteger(n) && (n as number) >= min && (n as number) <= max

/**
 * Whether a schedule has what its kind needs to run: daily an HH:MM time, weekly that and days 0-6, interval 5 to
 * 10,080 minutes (a week). PUT /intents takes no other; one saved by an older version or synced from the account
 * is kept and listed, but never runs.
 */
export function completeSchedule(s: unknown): s is Schedule {
  if (!s || typeof s !== "object") return false
  const { kind, time, days, minutes } = s as Record<string, unknown>
  if (kind === "interval") return whole(minutes, 5, 7 * 24 * 60)
  if (typeof time !== "string" || !CLOCK.test(time)) return false
  return kind === "daily" || (kind === "weekly" && Array.isArray(days) && days.length > 0 && days.every((day) => whole(day, 0, 6)))
}

/** A saved task, shared with the account. */
export interface Intent {
  id?: string
  title: string
  goal: string
  steps: string | null
  platform: string
  schedule: Schedule | null
  enabled: boolean
  updatedAt?: string
}

/** One phone this computer can reach. */
export interface DeviceInfo {
  id: string
  /**
   * An iPhone by its own name, as --phone, POST /runs and `manina remote setup --phone` take it ("iphone:fifteen"),
   * also when `id` is "iphone" for the only one.
   */
  phone?: string
  platform: "android" | "iphone" | "simulator"
  name?: string
  state?: string
  /** An iPhone's status, for the checks a client shows beside it. */
  iphone?: IPhoneStatus
}

export interface IPhoneStatus {
  /**
   * What the phone is called on this Mac (`--phone iphone:NAME`): "main" for the first one unless it was paired or
   * renamed under another name.
   */
  name: string
  /**
   * What the phone chooses under Screen Mirroring for it: "Manina", or "Manina NAME" for another phone; as the
   * network lists it, so "Manina (2)" when another computer there announced "Manina" first.
   */
  receiver: string
  /** The Bluetooth row for a first pairing. Absent on older servers. */
  keyboardName?: string
  /** Other receivers on the network listed under the same name or a renamed copy of it: not this computer's. */
  receiversAlike?: string[]
  /** This computer's own AirPlay Receiver (a Mac's, under its name), listed beside Manina's: not the one to choose. */
  computerReceiver?: string
  /**
   * `denied`: macOS (15 and later) keeps the server, and the receiver it started, off the local network, as the app
   * it was started from is not allowed under System Settings → Privacy & Security → Local Network: the receiver is
   * not announced, and the iPhone does not list it. Absent when it is let through, or not known.
   */
  localNetwork?: "denied"
  /**
   * Not paired now, and this computer was paired with an iPhone before (a phone forgotten, or another phone of its):
   * the iPhone may still list it under Accessibility → Touch → AssistiveTouch → Devices → Bluetooth Devices, which
   * hides it from Settings → Bluetooth until it is forgotten there.
   */
  pairedBefore?: boolean
  /** The Mac's Bluetooth: "powered on", "powered off", "permission denied", … */
  bluetooth: string
  /** macOS asks for Bluetooth for Manina itself, and lists it so in System Settings, not the app the server was started from. */
  bluetoothOwn?: boolean
  advertising: boolean
  /** A phone has paired with this computer. */
  paired: boolean
  /** The phone is listening to the keyboard and pointer now. */
  keyboard: boolean
  /** Touch input subscription and the remembered result of the first tap. */
  touch?: "available" | "fallback" | "unavailable"
  /** Input is paused until someone checks the physical display at 1×. */
  zoomPending?: boolean
  /** Connected, but what was sent did not move the pointer on the picture (a PC): not listening, though it says so. */
  inputLost?: boolean
  /** The last thing that happened while connecting or pairing. */
  stage: string
  /** The phone's screen is arriving. */
  mirroring: boolean
  /** The receiver has just accepted a sender during pairing and is waiting for its first picture. */
  receiverStarting?: boolean
  /**
   * Why it does not mirror, when that is known: `restart`, the server started again since it last mirrored, and
   * the receiver is to be chosen again on the phone; `stopped`, it mirrored and stopped (the phone was locked, or
   * mirroring was stopped on it); `no_picture`, the phone mirrors here but no picture arrives that can be shown (it
   * is to stop mirroring and choose the receiver again); `catching_up`, a server started again took over the receiver
   * and is still given the video kept since the phone began mirroring (its picture is coming back by itself).
   */
  mirroringLost?: "restart" | "stopped" | "no_picture" | "catching_up"
  /**
   * The server before this one kept its receiver running for this one (`manina serve --restart`): `taken`, it was
   * taken over and the mirroring went on; `replaced`, it was another build of the receiver (an update), so it was
   * ended and the phone chooses Screen Mirroring again. Absent otherwise.
   */
  receiverKept?: "taken" | "replaced"
  /**
   * This phone's pointer was seen moving its mirrored picture: AssistiveTouch is on. Until then, and while a new
   * device is being checked, false. Absent from an older server.
   */
  pointerSeen?: boolean
  model: string
  phoneIp: string | null
  /** Seconds left in which a new phone may pair and start mirroring; 0 when closed. */
  pairingSeconds: number
  /**
   * Another of this Mac's iPhones mirrors to this one's receiver now, by its name: the picture is not this phone's
   * (`mirroring` is false), and nothing was turned away for it.
   */
  otherPicture?: string
  /** The receiver that other iPhone mirrors to, to be chosen on it instead. */
  otherReceiver?: string
  /**
   * The pointer's travel on this phone ("x0 width height" in `move` units) and where it comes from: an environment
   * key, set by hand with `manina iphone pointer` (`saved`), measured by Manina on this phone, or the iPhone 15 Pro
   * Max's (`default`, until it is measured). `note`: what the last measurement here came to.
   */
  pointer?: { travel: readonly [number, number, number]; from: "env" | "saved" | "measured" | "default"; note?: string }
  /**
   * Minutes the phone is kept from locking by itself after it was last used, while it mirrors: the pointer is moved
   * one unit and back every 20 s (`manina iphone awake`); 0: never. Absent from a server before it.
   */
  awake?: number
}

export interface ProviderInfo {
  id: string
  name: string
  connected: boolean
  /** Where its key comes from: "stored credential", or the environment variable's name. */
  detail?: string
  /** How many models it has. */
  models: number
  /** It is connected by signing in through the browser, not with a key. */
  signIn?: boolean
}

export interface ModelInfo {
  /** "provider/model". */
  id: string
  name: string
  /** It takes pictures: it can be the actor. */
  vision: boolean
  /** It answers in words: it can be the planner. */
  chat: boolean
}

/** A provider of your own in manina.json: an API root and its models. */
export interface ProviderConfig {
  name?: string
  /** The API root: the one with /chat/completions under it, or for an Anthropic-style API the one with /v1/messages under it. */
  api: string
  /**
   * "@ai-sdk/anthropic" for an Anthropic-style API; "typesafe-system-one" for one that answers questions about
   * a screen the way Jev does (`api` is the root with /systemone under it); anything else is OpenAI-style chat
   * completions.
   */
  npm?: string
  /** Environment variables that hold its key when none is saved. */
  env?: string[]
  models?: Record<string, { name?: string; vision?: boolean }>
}

/** manina.json in the config dir: which model plans, which one looks at the screen, and providers of your own. */
export interface Config {
  /** "provider/model" that writes the plan, "manina", or "none". Default: the actor's own planner, else DeepSeek when connected. */
  planner?: string
  /** "provider/model" that picks each action from the screen, "manina" or "typesafe". Default: Manina when signed in, else TypeSafe when connected. */
  actor?: string
  /** How much a run does without asking. Default: "ask". */
  mode?: import("./run.ts").Mode
  /** Minutes unused after which a server that a command started ends itself; 0 is never. Default: 30, or 120 while an iPhone mirrors. */
  idle?: number
  /** false: an install made by the installer is not updated by its server after an hour with nothing asked of it. Default: on. */
  autoUpdate?: boolean
  /** Providers that are not in the catalogue: an API root and its models. */
  provider?: Record<string, ProviderConfig>
}

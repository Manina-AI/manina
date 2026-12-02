/** When a saved intent runs: daily {time}, weekly {time, days 0-6 with 0 = Sunday}, or interval {minutes >= 5}. */
export interface Schedule {
  kind: "daily" | "weekly" | "interval"
  time?: string
  days?: number[]
  minutes?: number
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
  platform: "android" | "iphone"
  name?: string
  state?: string
}

export interface IPhoneStatus {
  /** The Mac's Bluetooth: "powered on", "powered off", "permission denied", … */
  bluetooth: string
  advertising: boolean
  /** A phone has paired with this computer. */
  paired: boolean
  /** The phone is listening to the keyboard and pointer now. */
  keyboard: boolean
  /** The last thing that happened while connecting or pairing. */
  stage: string
  /** The phone's screen is arriving. */
  mirroring: boolean
  model: string
  phoneIp: string | null
  /** Seconds left in which a new phone may pair and start mirroring; 0 when closed. */
  pairingSeconds: number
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

/** A provider of your own in manina.json: an API root and its models, the way opencode's config takes one. */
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
  /** Providers that are not in the catalogue: an API root and its models. */
  provider?: Record<string, ProviderConfig>
}

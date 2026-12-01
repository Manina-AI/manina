import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { credential } from "./auth.ts"
import { Client, Session, type Intent } from "./manina/client.ts"
import { configDir } from "./paths.ts"

/** Where saved intents are kept. */
export interface IntentStore {
  /** "account": shared with the Manina account. "local": on this computer only. */
  readonly kind: "account" | "local"
  list(): Promise<Intent[]>
  /** Create (no id) or replace. */
  save(intent: Intent): Promise<Intent>
  remove(id: string): Promise<void>
}

const file = () => join(configDir(), "intents.json")

/** Intents in intents.json in the config dir, for a computer with no Manina account signed in. */
export const localIntents: IntentStore = {
  kind: "local",
  async list() {
    try {
      return JSON.parse(readFileSync(file(), "utf8"))
    } catch {
      return []
    }
  },
  async save(intent) {
    const saved: Intent = { ...intent, id: intent.id || crypto.randomUUID().replaceAll("-", ""), platform: intent.platform || "any", updatedAt: new Date().toISOString() }
    const rest = (await this.list()).filter((other) => other.id !== saved.id)
    writeFileSync(file(), JSON.stringify([...rest, saved], null, 2), { mode: 0o600 })
    return saved
  },
  async remove(id) {
    writeFileSync(file(), JSON.stringify((await this.list()).filter((intent) => intent.id !== id), null, 2), { mode: 0o600 })
  },
}

/** The account's intents when a Manina account is signed in, else this computer's own. */
export function intentStore(): IntentStore {
  if (credential("manina")?.type !== "account") return localIntents
  const client = new Client(Session.load())
  return {
    kind: "account",
    list: () => client.intents(),
    save: (intent) => client.saveIntent(intent),
    remove: (id) => client.deleteIntent(id),
  }
}

/** The intent with this id or title (any case); an error when none or several match. */
export function findIntent(list: Intent[], key: string): Intent {
  const hits = list.filter((intent) => intent.id === key || intent.title.toLowerCase() === key.toLowerCase())
  if (hits.length === 0) throw new Error(`no intent "${key}" (manina intents)`)
  if (hits.length > 1) throw new Error(`several intents are called "${key}": use the id`)
  return hits[0]!
}

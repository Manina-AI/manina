// Whose ChatGPT account a Skydive session runs on: the one Manina is signed in to (`manina login openai-codex`),
// else the one the Codex CLI on this computer is signed in to.

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { models } from "../models.ts"
import { coded } from "../stats.ts"

/** A ChatGPT account's access token, the account it is for, and whose sign-in it is. */
export interface CodexSignIn {
  token: string
  account: string
  from: "manina" | "codex"
}

export const NO_CODEX_SIGN_IN = "Skydive runs on a ChatGPT account, and none is signed in: `manina login openai-codex` signs in (the Codex CLI's own ChatGPT sign-in on this computer is used too)"

/** What a ChatGPT access token says about itself: the account it is for, and when it runs out (ms). */
function claims(token: string): { account?: string; expires?: number } {
  try {
    const body = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"))
    const account = body?.["https://api.openai.com/auth"]?.chatgpt_account_id
    return { account: typeof account === "string" && account ? account : undefined, expires: typeof body?.exp === "number" ? body.exp * 1000 : undefined }
  } catch {
    return {}
  }
}

/** The Codex CLI's sign-in, as it keeps it: read, never renewed (renewing it here would end the CLI's own). */
function fromCodex(): CodexSignIn | "expired" | undefined {
  try {
    const saved = JSON.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json"), "utf8"))
    const token = saved?.tokens?.access_token
    if (saved?.auth_mode !== "chatgpt" || typeof token !== "string" || !token) return undefined
    const told = claims(token)
    const account = typeof saved.tokens.account_id === "string" && saved.tokens.account_id ? saved.tokens.account_id : told.account
    if (!account) return undefined
    if (told.expires !== undefined && told.expires < Date.now() + 60_000) return "expired"
    return { token, account, from: "codex" }
  } catch {
    return undefined
  }
}

/** The sign-in a Skydive session is opened with; an error that says how to sign in when there is none. */
export async function codexSignIn(): Promise<CodexSignIn> {
  // Manina's own first: it is renewed here when it has run out.
  const own = await models()
    .getAuth("openai-codex")
    .catch(() => undefined)
  const token = own?.auth.apiKey
  const account = token ? claims(token).account : undefined
  if (token && account) return { token, account, from: "manina" }
  const codex = fromCodex()
  if (codex === "expired") {
    throw coded(new Error("the Codex CLI's ChatGPT sign-in on this computer has run out: run `codex` once to renew it, or sign in here with `manina login openai-codex`"), "model_not_connected", "skydive")
  }
  if (!codex) throw coded(new Error(NO_CODEX_SIGN_IN), "model_not_connected", "skydive")
  return codex
}

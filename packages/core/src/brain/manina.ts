import { account, type AccountCredential } from "../auth.ts"
import type { Client } from "../manina/client.ts"
import type { Actor, Planner } from "./types.ts"

/** Which account a saved credential is: where it lives and its email. */
const who = (saved: AccountCredential | undefined) => saved && `${saved.env.api} ${saved.email ?? ""}`

/** The Manina account: its planner and its /act, billed to the account. */
export function maninaBrain(client: Client): Actor & Planner {
  // The account saved on this computer when the brain was made, the one its session was loaded from.
  const from = who(account())
  return {
    id: "manina",
    sameAccount: () => who(account()) === from,
    // The account's planner is sent the screenshot with every question.
    sees: true,
    plan: ({ goal, shot, runId, ask, signal }) => client.plan(goal, shot.base64, runId, ask, signal),
    act: ({ goal, shot, plan, history, runId, signal }) => client.act(goal, shot.base64, plan, history, runId, signal),
    locate: ({ shot, text, runId, signal }) => client.locate(shot.base64, text, runId, signal),
  }
}

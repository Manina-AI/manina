import type { Client } from "../manina/client.ts"
import type { Actor, Planner } from "./types.ts"

/** The Manina account: its planner and its /act, billed to the account. */
export function maninaBrain(client: Client): Actor & Planner {
  return {
    id: "manina",
    // The account's planner is sent the screenshot with every question.
    sees: true,
    plan: ({ goal, shot, runId, ask, signal, spent }) => client.plan(goal, shot.base64, runId, ask, signal, spent),
    act: ({ goal, shot, plan, history, runId, signal, spent }) => client.act(goal, shot.base64, plan, history, runId, signal, spent),
    locate: ({ shot, text, runId, signal }) => client.locate(shot.base64, text, runId, signal),
  }
}

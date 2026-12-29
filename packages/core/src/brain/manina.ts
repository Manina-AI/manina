import { predictionMode } from "../manina/adaptive.ts"
import type { Client } from "../manina/client.ts"
import type { Actor, Planner } from "./types.ts"

/** The Manina account: its planner and its /act, billed to the account. */
export function maninaBrain(client: Client): Actor & Planner {
  return {
    id: "manina",
    // The account's planner is sent the screenshot with every question.
    sees: true,
    plansSeeing: true,
    plans: true,
    takesDone: true,
    get predicts() {
      return client.predicts()
    },
    get adaptive() {
      return predictionMode() === "adaptive"
    },
    plan: ({ goal, shot, runId, ask, signal, served }) => client.plan(goal, shot.base64, runId, ask, signal, served),
    act: ({ goal, shot, plan, history, runId, signal, wantPlan, done, single }) => client.act(goal, shot.base64, plan, history, runId, signal, wantPlan, done, single),
    locate: ({ shot, text, runId, signal }) => client.locate(shot.base64, text, runId, signal),
    locateMany: ({ shot, texts, runId, signal }) => client.locateMany(shot.base64, texts, runId, signal),
    warm: () => client.warm(),
    ready: async (signal) => void (await client.session.token(signal)),
  }
}

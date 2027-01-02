import { expect, test } from "bun:test"
import { feedbackUrl, Session, type Connection, type Ended, type FeedbackAbout } from "@manina/client"
import type { FeedbackAnswer, FeedbackSent, RunResult } from "@manina/contracts"
import { sendFeedback, type FeedbackBody } from "@manina/server"
import type { Session as AccountSession } from "@manina/core"

// Applications can still read answers saved by earlier versions.
function readPrevious(sent: FeedbackSent): string {
  return sent.via === "github" ? sent.why : sent.id
}

test("previous SDK callers can read all feedback variants", () => {
  const previous: FeedbackSent[] = [
    { via: "github", why: "unavailable" },
    { via: "report", id: "old report" },
    { via: "feedback", id: "old feedback" },
  ]
  expect(previous.map(readPrevious)).toEqual(["unavailable", "old report", "old feedback"])
  const ended: Pick<Ended, "feedback"> = { feedback: feedbackUrl(undefined, { version: "test", os: "test", words: "private" }) }
  expect(new URL(ended.feedback!).href).toBe("https://github.com/Manina-AI/manina/issues/new?labels=feedback")
})

// Compile the previous call signatures without sending anything.
async function previousCaller(api: Connection, ended: Ended, about: FeedbackAbout, body: FeedbackBody, run: RunResult, session: () => AccountSession) {
  const client = new Session(api, { version: about.version, os: about.os })
  const link: string | undefined = ended.feedback
  const { said, url } = await client.sendFeedback(ended.id, "sample")
  const sent: FeedbackSent = await sendFeedback(body, run, { session })
  const answer = await api.post<FeedbackAnswer>("/feedback", { run: run.id, send: true })
  return [said, url?.trim(), link?.trim(), feedbackUrl(run, about), readPrevious(sent), answer.sent && readPrevious(answer.sent)]
}

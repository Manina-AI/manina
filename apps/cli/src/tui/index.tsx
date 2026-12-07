// `manina` with no command, in a terminal: the interface to stay in. Loaded only then, so the one-shot commands
// do not carry it.

import type { Connection } from "@manina/client"
import { VERSION } from "@manina/core"
import { render, useApp } from "ink"
import { useEffect } from "react"
import { auth } from "../auth.ts"
import { Output } from "../output.ts"
import { App } from "./app.tsx"
import { Session } from "@manina/client"

/** Gives the session the way to hand the terminal over, which only a component can get. */
function Terminal({ session, plain }: { session: Session; plain: boolean }) {
  const { suspendTerminal } = useApp()
  useEffect(() => {
    session.suspend = (work) => suspendTerminal(work)
  }, [session, suspendTerminal])
  return <App session={session} plain={plain} />
}

/** Run the interface until the person leaves it. Tasks started in it go on in the server. */
/** `plain`: the interface without the splash, the cards and the full window (App). */
export async function tui(api: Connection, { plain = false } = {}): Promise<number> {
  const session = new Session(api, {
    version: VERSION,
    // The sign-in asks its own questions, in the terminal as the command does.
    login: (args) => auth(api, new Output(false), ["login", ...args]),
  })
  // Ctrl-C is the interface's to read: it stops the task first, and leaves only when nothing is going on.
  // It is opened only in a terminal, and is interactive there whatever the environment says (CI=true would
  // otherwise have Ink read the keys and draw nothing until the end).
  // The window to itself: what the shell had on it goes up into the scrollback, where it can still be read, and the
  // interface starts at the top of an empty window, with the slot at its foot.
  if (!plain) process.stdout.write("\n".repeat(process.stdout.rows || 24) + "\x1b[H\x1b[J")
  const app = render(<Terminal session={session} plain={plain} />, { exitOnCtrlC: false, interactive: true })
  await app.waitUntilExit()
  return 0
}

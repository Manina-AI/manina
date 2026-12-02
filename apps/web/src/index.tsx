import { Session } from "@manina/client"
import type { Health } from "@manina/contracts"
import { createRoot } from "react-dom/client"
import { browserApi, takeToken, tokenIn } from "./api.ts"
import { App, Closed } from "./app.tsx"

const root = createRoot(document.getElementById("root")!)
let api: ReturnType<typeof browserApi> | undefined
/** Which opening this is: an earlier one that is still finding its server has nothing to say any more. */
let opening = 0

/** Show the server the token is for, or that there is none to show. */
async function open(token: string | undefined): Promise<void> {
  const mine = ++opening
  api?.close()
  api = undefined
  const closed = () => mine === opening && root.render(<Closed />)
  if (!token) return void closed()
  const made = (api = browserApi(location.origin, token, closed))
  try {
    const { version } = await made.get<Health>("/health")
    // An answer that is not a Manina server's is no server to show, though it came.
    if (typeof version !== "string" || !version) throw new Error("not a Manina server")
    if (mine !== opening) return
    // Signing in asks its own questions in a terminal: here it is left to `manina auth login`.
    root.render(<App key={mine} session={new Session(made, { version })} api={made} version={version} frame={made.frame} />)
  } catch {
    made.close()
    closed()
  }
}

/** The token this tab is to use, with the address cleared of it: it can then be copied or shown without giving it away. */
const arrive = () => takeToken(location.hash, () => history.replaceState(null, "", location.pathname + location.search), () => sessionStorage)

// An address from `manina web` pasted into this tab changes only what follows the #, and the page stays: it is
// taken up like the address the page was opened with.
addEventListener("hashchange", () => tokenIn(location.hash) && void open(arrive()))
void open(arrive())

import { Session } from "@manina/client"
import { createRoot } from "react-dom/client"
import { browserApi, takeToken, tokenIn } from "./api.ts"
import { App, Closed } from "./app.tsx"
import { tab } from "./tab.ts"

const root = createRoot(document.getElementById("root")!)
const here = tab(
  (token, lost) => browserApi(location.origin, token, lost),
  (shown) =>
    root.render(
      // Signing in asks its own questions in a terminal: here it is left to `manina auth login`.
      shown.is === "open" ? <App key={shown.n} session={new Session(shown.api, { version: shown.version })} api={shown.api} version={shown.version} frame={shown.api.frame} /> : <Closed connecting={shown.is === "connecting"} />,
    ),
)

/** The token this tab is to use, with the address cleared of it: it can then be copied or shown without giving it away. */
const arrive = () => takeToken(location.hash, () => history.replaceState(null, "", location.pathname + location.search), () => sessionStorage)

// An address from `manina web` pasted into this tab changes only what follows the #, and the page stays: it is
// taken up like the address the page was opened with.
addEventListener("hashchange", () => tokenIn(location.hash) && here.arrive(arrive()))
void here.open(arrive())

import { Session } from "@manina/client"
import { createRoot } from "react-dom/client"
import { browserApi, takeToken, tokenIn } from "./api.ts"
import { App, Closed } from "./app.tsx"
import { Skydive } from "./skydive.tsx"
import { tab } from "./tab.ts"

const root = createRoot(document.getElementById("root")!)
const skydive = location.search === "?skydive" && location.hostname === "127.0.0.1"
const here = tab(
  (token, lost) => browserApi(location.origin, token, lost),
  (shown) =>
    root.render(
      // A provider's sign-in asks its own questions in a terminal (`manina login PROVIDER`); the Manina account's is here.
      shown.is === "open" && skydive ? <Skydive key={shown.n} api={shown.api} /> :
      shown.is === "open" ? <App key={shown.n} session={new Session(shown.api, { version: shown.version, os: navigator.platform || "unknown OS", open: openTab })} api={shown.api} version={shown.version} frame={shown.api.frame} /> : <Closed connecting={shown.is === "connecting"} />,
    ),
)

/** A new tab at `url`, unless the browser blocks it: then false, and the address is said instead. */
function openTab(url: string): boolean {
  const tab = window.open(url, "_blank")
  if (tab) tab.opener = null
  return Boolean(tab)
}

/** The token this tab is to use, with the address cleared of it: it can then be copied or shown without giving it away. */
const arrive = () => takeToken(location.hash, () => history.replaceState(null, "", location.pathname + location.search), () => sessionStorage)

// An address from `manina web` pasted into this tab changes only what follows the #, and the page stays: it is
// taken up like the address the page was opened with.
addEventListener("hashchange", () => tokenIn(location.hash) && here.arrive(arrive()))
void here.open(arrive())

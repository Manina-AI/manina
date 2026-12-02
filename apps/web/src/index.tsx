import { Session } from "@manina/client"
import type { Health } from "@manina/contracts"
import { createRoot } from "react-dom/client"
import { browserApi, takeToken } from "./api.ts"
import { App, Closed } from "./app.tsx"

const root = createRoot(document.getElementById("root")!)
const closed = () => root.render(<Closed />)

const token = takeToken(location.hash, sessionStorage)
// The token is out of the address bar from here on: the address can be copied or shown without giving it away.
if (location.hash) history.replaceState(null, "", location.pathname)

if (!token) closed()
else {
  const api = browserApi(location.origin, token, closed)
  try {
    const { version } = await api.get<Health>("/health")
    // Signing in asks its own questions in a terminal: here it is left to `manina auth login`.
    const session = new Session(api, { version })
    root.render(<App session={session} api={api} version={version} frame={api.frame} />)
  } catch {
    closed()
  }
}

import { Session } from "@manina/client"
import { createRoot } from "react-dom/client"
import type { Bridge } from "../bridge.ts"
import { bridgeApi } from "./api.ts"
import { App } from "./app.tsx"

declare global {
  interface Window {
    manina: Bridge
  }
}

const api = bridgeApi(window.manina)
const { version, platform } = await window.manina.info()
// On a Mac the top bar leaves room for the window's three buttons.
document.documentElement.dataset.platform = platform
// Signing in asks its own questions in a terminal: here it is left to `manina auth login`.
const session = new Session(api, { version })
createRoot(document.getElementById("root")!).render(<App session={session} api={api} version={version} frame={() => window.manina.frame()} />)

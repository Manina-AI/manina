// `manina iphone pair`'s page for the iPhone: the same four steps as the terminal block, opened with the iPhone's
// Camera from a QR code, served by this computer on its LAN address while the pairing window is open. That the page
// loads at all says the iPhone reaches this computer over Wi-Fi. It shows the two names to choose and nothing else.
import { randomBytes } from "node:crypto"
import type { IPhoneStatus, MacState } from "@manina/contracts"
import { connectSteps, macPicker } from "@manina/client"
import { encode } from "uqr"

/** What the page shows: the two names to choose, and which of its four steps are done. */
export interface PageState {
  bluetooth: string
  receiver: string
  /** This computer, as the page names it: "this Mac" or "this PC". */
  here: string
  pair: boolean
  assistive: boolean
  mirroring: boolean
}

/** The page's state from the phone's status, as the terminal block marks the same steps. */
export function pageState(s: IPhoneStatus, mac: MacState | undefined, bluetooth: string): PageState {
  const steps = connectSteps(s, mac)
  const done = (key: string) => steps.find((step) => step.key === key)?.mark === "done"
  return { bluetooth, receiver: s.receiver, here: mac?.windows ? "this PC" : "this Mac", pair: done("pair"), assistive: done("assistive"), mirroring: s.mirroring }
}

/**
 * The page and its state, at `/p/TOKEN` and `/p/TOKEN/state`. The token is 128 random bits, made for this pairing
 * window: once it is closed, and at every other path, the answer is 404.
 */
export class PairPage {
  readonly token = randomBytes(16).toString("base64url")
  /** The page was fetched once: the iPhone reached this computer. */
  opened = false
  private open = true

  constructor(private state: PageState, private onOpen: () => void = () => {}) {}

  get path(): string {
    return `/p/${this.token}`
  }

  show(state: PageState): void {
    this.state = state
  }

  /** The pairing window closed: the token no longer opens anything. */
  close(): void {
    this.open = false
  }

  handle(request: Request): Response {
    const path = new URL(request.url).pathname
    const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" }
    if (!this.open || request.method !== "GET") return new Response("not found", { status: 404, headers })
    if (path === this.path + "/state") return Response.json(this.state, { headers })
    if (path !== this.path) return new Response("not found", { status: 404, headers })
    if (!this.opened) {
      this.opened = true
      this.onOpen()
    }
    return new Response(pairPageHtml(this.state), { headers: { ...headers, "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:" } })
  }
}

/**
 * A QR code of `text` as terminal lines: two rows of modules to a line in half blocks, dark on white with a white
 * margin, so it reads on a dark terminal as on a light one.
 */
export function qrLines(text: string): string[] {
  const { data } = encode(text, { ecc: "L", border: 2 })
  const lines: string[] = []
  for (let y = 0; y < data.length; y += 2) {
    const top = data[y]!
    const bottom = data[y + 1]
    const row = top.map((dark, x) => {
      const under = bottom?.[x] ?? false
      return dark && under ? "█" : dark ? "▀" : under ? "▄" : " "
    })
    lines.push(`\x1b[30;107m${row.join("")}\x1b[39;49m`)
  }
  return lines
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/** Control Centre's Screen Mirroring tile: two screens, one before the other. */
const TILE = `<svg class="tile" viewBox="0 0 48 48" width="40" height="40" aria-hidden="true">
<rect width="48" height="48" rx="12" fill="#8e8e93" fill-opacity=".28"/>
<rect x="9" y="12" width="22" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2.4"/>
<rect x="17" y="20" width="22" height="16" rx="3" fill="currentColor"/>
</svg>`

/** The page: four steps, each ticked as it is done (it asks this computer every second). Nothing else is fetched. */
export function pairPageHtml(s: PageState): string {
  const step = (key: string, done: boolean, n: number, body: string) => `<li id="${key}"${done ? ' class="done"' : ""}><span class="mark" data-n="${n}"></span><div>${body}</div></li>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>Pair this iPhone · Manina</title>
<style>
:root { --face: #f2f2f7; --card: #fff; --ink: #1c1c1e; --ink3: #6c6c70; --line: #d1d1d6; --good: #248a3d; --act: #e8591a; }
@media (prefers-color-scheme: dark) {
  :root { --face: #000; --card: #1c1c1e; --ink: #f2f2f7; --ink3: #98989f; --line: #38383a; --good: #30d158; --act: #f26a2a; }
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body { background: var(--face); color: var(--ink); font: 17px/1.4 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; -webkit-font-smoothing: antialiased; padding: 28px 16px 40px; }
main { max-width: 440px; margin: 0 auto; }
h1 { font-size: 24px; margin: 0 0 4px; }
.sub { color: var(--ink3); margin: 0 0 20px; font-size: 15px; }
ol { list-style: none; margin: 0; padding: 0; background: var(--card); border-radius: 14px; border: 1px solid var(--line); }
li { display: flex; gap: 12px; padding: 14px; align-items: flex-start; }
li + li { border-top: 1px solid var(--line); }
li > div { flex: 1; overflow-wrap: anywhere; }
.mark { flex: none; width: 28px; height: 28px; border-radius: 50%; border: 2px solid var(--line); display: flex; align-items: center; justify-content: center; font-weight: 600; font-size: 15px; color: var(--ink3); }
.mark::before { content: attr(data-n); }
li.done .mark { background: var(--good); border-color: var(--good); color: #fff; }
li.done .mark::before { content: "✓"; }
li.done > div { color: var(--ink3); }
b { color: var(--ink); }
.note { font-size: 14px; color: var(--ink3); margin-top: 4px; }
.mirror { display: flex; align-items: center; gap: 10px; margin-top: 8px; color: var(--ink); }
.tile { color: var(--ink); flex: none; }
#status { margin: 18px 4px 0; font-size: 15px; color: var(--ink3); }
#status.good { color: var(--good); font-weight: 600; }
</style>
</head>
<body>
<main>
<h1>Pair this iPhone</h1>
<p class="sub">Do these on this iPhone. Each step is ticked here when <span class="here">${escapeHtml(s.here)}</span> sees it done.</p>
<ol>
${step("assistive", s.assistive, 1, `Settings → Accessibility → Zoom on at 1.0×<div class="note">Check the iPhone itself. If magnified, choose Zoom Out. For touch, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. For the pointer fallback, turn on AssistiveTouch under Accessibility → Touch. Do this before Bluetooth.</div>`)}
${step("wifi", true, 2, `Same Wi-Fi as <span class="here">${escapeHtml(s.here)}</span><div class="note">This page came from it over Wi-Fi.</div>`)}
${step("mirroring", s.mirroring, 3, `Control Centre → Screen Mirroring → <b class="receiver">${escapeHtml(s.receiver)}</b><div class="mirror">${TILE}<span class="note">Swipe down from the top-right corner; it is this tile.</span></div>`)}
${step("pair", s.pair, 4, `Settings → Bluetooth → tap <b class="bluetooth">${escapeHtml(s.bluetooth)}</b> → Pair${s.here === "this Mac" ? `<div class="note">${escapeHtml(macPicker)}</div>` : ""}`)}
</ol>
<p id="status"></p>
</main>
<script>
(function () {
  var status = document.getElementById("status")
  var url = location.pathname.replace(/\\/$/, "") + "/state"
  function set(cls, text) { document.querySelectorAll("." + cls).forEach(function (e) { e.textContent = text }) }
  function tick() {
    fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error()
      return r.json()
    }).then(function (s) {
      set("bluetooth", s.bluetooth); set("receiver", s.receiver); set("here", s.here)
      ;["pair", "assistive", "mirroring"].forEach(function (k) { document.getElementById(k).classList.toggle("done", !!s[k]) })
      var done = s.pair && s.assistive && s.mirroring
      status.className = done ? "good" : ""
      status.textContent = done ? "Paired and mirroring. You can close this page." : ""
      if (!done) setTimeout(tick, 1000)
    }).catch(function () {
      // Stopped, or out of reach for a moment: said, and asked again a little later.
      if (status.className === "good") return
      status.textContent = "manina iphone pair is not waiting any more: the terminal on " + document.querySelector(".here").textContent + " says how it went. You can close this page."
      setTimeout(tick, 3000)
    })
  }
  setTimeout(tick, 1000)
})()
</script>
</body>
</html>
`
}

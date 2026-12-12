/** A size in bytes as people read it: 512 B, 3.4 KB, 12 MB, 1.2 GB (powers of 1000, as the iPhone's Files shows them). */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  const units = ["KB", "MB", "GB", "TB"]
  let value = bytes / 1000
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/** The Manina face: a dark tilted tile with a silver rim and two warm, glowing eyes. */
const MASCOT = `<svg viewBox="0 0 120 120" width="96" height="96" aria-hidden="true">
<defs>
<linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d8d8d8"/><stop offset=".5" stop-color="#8a8a8a"/><stop offset="1" stop-color="#c4c4c4"/></linearGradient>
<linearGradient id="tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a2a2a"/><stop offset="1" stop-color="#050505"/></linearGradient>
<filter id="glow" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="2.2"/></filter>
</defs>
<g transform="rotate(-8 60 60)">
<rect x="12" y="12" width="96" height="96" rx="24" fill="url(#rim)"/>
<rect x="16.5" y="16.5" width="87" height="87" rx="20" fill="url(#tile)"/>
<g fill="#ffe9b8" filter="url(#glow)" opacity=".8"><rect x="34" y="40" width="17" height="30" rx="8.5"/><rect x="69" y="40" width="17" height="30" rx="8.5"/></g>
<g fill="#fff6dc"><rect x="34" y="40" width="17" height="30" rx="8.5"/><rect x="69" y="40" width="17" height="30" rx="8.5"/></g>
</g>
</svg>`

/**
 * The page the phone's browser opens first when a file is pushed to it: the Manina face, the file's name and size,
 * and one button, "Download", that fetches the file (served next to the page, as an attachment). Once pressed, the
 * button reads "Saving…", so the only "Download" left on the screen is the one in the browser's own prompt.
 * Everything is inline: the page makes no request but the file itself.
 */
export function pushPage(name: string, size: number): string {
  const shown = escapeHtml(name)
  const href = escapeHtml("./" + encodeURIComponent(name))
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${shown} · Manina</title>
<style>
:root { --face: #f2f0ea; --well: #fbfaf6; --ink: #1b1b19; --ink3: #68665e; --line: #d3cfc4; --act: #e8591a; --on-act: #fff; }
@media (prefers-color-scheme: dark) {
  :root { --face: #1f1f1d; --well: #141413; --ink: #e9e6dd; --ink3: #929086; --line: #353430; --act: #f26a2a; --on-act: #191917; }
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { background: var(--face); color: var(--ink); font: 16px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased; display: flex; justify-content: center; padding: 56px 16px 32px; }
main { width: 100%; max-width: 380px; display: flex; flex-direction: column; align-items: center; text-align: center; }
.brand { margin: 12px 0 32px; font-weight: 600; font-size: 15px; letter-spacing: 0.14em; text-transform: uppercase; }
.card { width: 100%; background: var(--well); border: 1px solid var(--line); border-radius: 16px; padding: 20px 16px; margin-bottom: 20px; }
.name { font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
.size { margin-top: 4px; color: var(--ink3); font-size: 15px; }
.go { display: block; width: 100%; padding: 16px; border-radius: 14px; background: var(--act); color: var(--on-act);
  font-size: 19px; font-weight: 600; text-decoration: none; }
.go:active { opacity: 0.85; }
.from { margin-top: 24px; color: var(--ink3); font-size: 14px; }
</style>
</head>
<body>
<main>
${MASCOT}
<div class="brand">Manina</div>
<div class="card"><div class="name">${shown}</div><div class="size">${formatSize(size)}</div></div>
<a class="go" href="${href}" onclick="this.textContent='Saving…'">Download</a>
<p class="from">Sent from your computer with Manina</p>
</main>
</body>
</html>
`
}

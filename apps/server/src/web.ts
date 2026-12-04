// The page a browser shows (apps/web), as the server sends it under /web/. The files are the compiled program's
// own: built into it as text. From source they are built when first asked for, so a change shows after the
// server is started again.

/** Whether this is the compiled program, and not Bun running the source. */
export const compiled = !/^bun(\.exe)?$/.test(process.execPath.split(/[\\/]/).pop() ?? "")

const TYPES: Record<string, string> = {
  "index.html": "text/html; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
  "index.js": "text/javascript; charset=utf-8",
}

/**
 * What a browser is told with each file. The page loads its own files and asks its own server, and nothing
 * else; no other page may put it in a frame; and a file is asked for again each time, so that the page is
 * always the one this server came with.
 */
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
}

async function load(): Promise<Record<string, string>> {
  if (!compiled) return (await (await import("@manina/web/build")).buildWeb()).files
  // Three files that are there only once `bun apps/web/build.ts` has run, which scripts/build.ts does first: the
  // compiler puts their text in the program, and stops when one is missing. None of them is a module to the type
  // checker, there or not (an .html file is one of Bun's own kind to it).
  const html = await import("../../web/dist/index.html", { with: { type: "text" } })
  // @ts-expect-error
  const css = await import("../../web/dist/app.css", { with: { type: "text" } })
  // @ts-expect-error
  const js = await import("../../web/dist/index.js", { with: { type: "text" } })
  return { "index.html": html.default as unknown as string, "app.css": css.default, "index.js": js.default }
}

let loading: Promise<Record<string, string>> | undefined

/** One of the page's files as an answer, or nothing when the page has no file of that name. */
export async function webFile(name: string): Promise<Response | undefined> {
  if (!Object.hasOwn(TYPES, name)) return undefined
  loading ??= load()
  loading.catch(() => (loading = undefined))
  return new Response((await loading)[name], { headers: { ...HEADERS, "Content-Type": TYPES[name]! } })
}

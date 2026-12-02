// The desktop app's main process: one more client of the server on this computer. It makes sure the server is
// running (through the manina program, which is what starts it for every client), holds the connection and its
// token, and answers the window's requests. The window is a page of this app's own files and nothing else.

import { execFile } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { app, BrowserWindow, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent, type WebContents } from "electron"
import { Connection, ServerError, type Endpoint } from "@manina/client"
import { CHANNEL, isApiPath, type Answer, type Followed, type Method } from "./bridge.ts"

// Where the built files are: beside this app's package.json, wherever the app was put (the bundler would write
// the directory of the source file into __dirname).
const here = join(app.getAppPath(), "dist")
const page = join(here, "renderer", "index.html")

/** The manina program: the one packed with the app, one named in MANINA_BIN, or from source beside this checkout. */
function program(): string[] {
  if (process.env.MANINA_BIN) return [process.env.MANINA_BIN]
  const packed = join(process.resourcesPath ?? "", process.platform === "win32" ? "manina.exe" : "manina")
  if (app.isPackaged && existsSync(packed)) return [packed]
  const source = resolve(app.getAppPath(), "..", "cli", "src", "index.ts")
  if (existsSync(source)) return ["bun", source]
  throw new Error("the manina program was not found: set MANINA_BIN to it")
}

/** Start the server when it is not running, and learn where it is: `manina serve --ensure` prints that as JSON. */
function ensureServer(): Promise<Endpoint> {
  const [command, ...args] = program()
  return new Promise((done, failed) => {
    execFile(command!, [...args, "serve", "--ensure"], { timeout: 30_000 }, (error, out, problems) => {
      try {
        if (error) throw new Error(String(problems).trim() || error.message)
        const { url, token } = JSON.parse(String(out).trim().split("\n").pop() ?? "")
        done({ url, token })
      } catch (problem) {
        failed(new Error("the manina server could not be reached: " + (problem as Error).message))
      }
    })
  })
}

let connection: Promise<Connection> | undefined
/** The connection to the server; found again after it was lost (the server was stopped, or replaced by a newer one). */
function server(again = false): Promise<Connection> {
  if (again || !connection) {
    connection = ensureServer().then((endpoint) => new Connection(endpoint))
    connection.catch(() => (connection = undefined))
  }
  return connection
}

/** Only this app's own page may ask: not a frame inside it, and not a page it was somehow sent to. */
function own(sender: WebContents, frame: IpcMainInvokeEvent["senderFrame"]): boolean {
  return Boolean(frame && frame === sender.mainFrame && frame.url === pathToFileURL(page).href)
}

async function request(method: Method, path: string, body: unknown): Promise<Answer> {
  if (!["GET", "POST", "PUT", "DELETE"].includes(method) || !isApiPath(path)) return { ok: false, error: "not a request this app makes", status: 400 }
  for (let attempt = 0; ; attempt++) {
    try {
      const api = await server(attempt > 0)
      const data = method === "GET" ? await api.get(path) : method === "DELETE" ? await api.delete(path) : method === "PUT" ? await api.put(path, body) : await api.post(path, body)
      return { ok: true, data }
    } catch (error) {
      if (error instanceof ServerError) return { ok: false, error: error.message, status: error.status }
      // Not answered at all: the server may have been stopped or replaced. Looked for once more.
      if (attempt > 0) return { ok: false, error: (error as Error).message, status: 0 }
    }
  }
}

/** The runs a window follows, by the number its page gave each. */
const following = new Map<string, AbortController>()

function open(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 790,
    minWidth: 760,
    minHeight: 560,
    title: "Manina",
    show: !process.env.MANINA_DESKTOP_SHOT,
    // On a Mac the window's own bar is the page's top bar, with the three buttons set into it.
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 15 } } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1F1F1D" : "#F2F0EA",
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  })
  // The window shows this app's page and never another: a link opens in the person's own browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url)
    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event) => event.preventDefault())
  const id = window.webContents.id
  window.on("closed", () => {
    for (const [key, stop] of following) {
      if (key.startsWith(id + ":")) {
        stop.abort()
        following.delete(key)
      }
    }
  })
  // What the page complains about is this program's to say: there is no console to look at in a packed app.
  window.webContents.on("console-message", (details) => details.level !== "info" && details.level !== "debug" && console.error(`page: ${details.message} (${details.sourceId}:${details.lineNumber})`))
  window.webContents.on("preload-error", (_event, path, error) => console.error(`preload ${path}: ${error.message}`))
  void window.loadFile(page)
  return window
}

ipcMain.handle(CHANNEL.request, (event, method: Method, path: string, body: unknown) => (own(event.sender, event.senderFrame) ? request(method, path, body) : { ok: false, error: "not this app's page", status: 403 }))
ipcMain.handle(CHANNEL.info, () => ({ version: app.getVersion(), platform: process.platform }))
// The iPhone's screen, for the window to show beside the task: read from the route that only looks. A server that
// holds no iPhone, or one that is not mirroring, answers that there is none, and nothing is started.
ipcMain.handle(CHANNEL.frame, async (event) => {
  if (!own(event.sender, event.senderFrame)) return undefined
  try {
    // Only normal client requests establish the connection. A preview poll must not start a replacement server.
    const api = await connection
    if (!api) return undefined
    const picture = await api.bytes("/iphone/screen")
    return "data:image/jpeg;base64," + Buffer.from(picture).toString("base64")
  } catch {
    return undefined
  }
})
ipcMain.on(CHANNEL.follow, (event, id: number, runId: string) => {
  if (!own(event.sender, event.senderFrame) || typeof runId !== "string" || !/^[A-Za-z0-9-]+$/.test(runId)) return
  const sender = event.sender
  const key = `${sender.id}:${id}`
  const stop = new AbortController()
  following.set(key, stop)
  const say = (said: Followed) => !sender.isDestroyed() && sender.send(CHANNEL.event, id, said)
  void (async () => {
    try {
      for await (const said of (await server()).events(runId, stop.signal)) say({ event: said })
      say({ done: true })
    } catch (error) {
      if (!stop.signal.aborted) say({ done: true, error: (error as Error).message })
    } finally {
      following.delete(key)
    }
  })()
})
ipcMain.on(CHANNEL.unfollow, (event, id: number) => {
  const key = `${event.sender.id}:${id}`
  following.get(key)?.abort()
  following.delete(key)
})

// One app at a time: a second start shows the window that is there.
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows()
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.on("window-all-closed", () => {
    // The tasks go on in the server, and so do its schedules: closing the window ends only this client.
    if (process.platform !== "darwin") app.quit()
  })
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && open())
  void app.whenReady().then(async () => {
    const window = open()
    // For a check that needs no person: the page as it is drawn, written as a picture, and the app ends.
    const shot = process.env.MANINA_DESKTOP_SHOT
    if (shot) {
      window.webContents.once("did-finish-load", async () => {
        await new Promise((wait) => setTimeout(wait, Number(process.env.MANINA_DESKTOP_SHOT_AFTER_MS) || 2500))
        const text = await window.webContents.executeJavaScript("document.body.innerText")
        writeFileSync(shot, (await window.webContents.capturePage()).toPNG())
        writeFileSync(join(dirname(shot), "page.txt"), String(text))
        app.quit()
      })
    }
  })
}

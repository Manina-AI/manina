// Runs in the window before its page, with the page kept apart from it: the page gets `window.manina` and no
// more of Electron than that.

import { contextBridge, ipcRenderer } from "electron"
import { CHANNEL, type Bridge, type Followed } from "./bridge.ts"

let follows = 0
const listeners = new Map<number, (said: Followed) => void>()
ipcRenderer.on(CHANNEL.event, (_event, id: number, said: Followed) => listeners.get(id)?.(said))

const bridge: Bridge = {
  request: (method, path, body) => ipcRenderer.invoke(CHANNEL.request, method, path, body),
  follow(runId, listener) {
    const id = ++follows
    listeners.set(id, listener)
    ipcRenderer.send(CHANNEL.follow, id, runId)
    return () => {
      listeners.delete(id)
      ipcRenderer.send(CHANNEL.unfollow, id)
    }
  },
  info: () => ipcRenderer.invoke(CHANNEL.info),
  frame: () => ipcRenderer.invoke(CHANNEL.frame),
}
contextBridge.exposeInMainWorld("manina", bridge)

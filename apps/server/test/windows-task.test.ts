import { expect, test } from "bun:test"
import { kind } from "../../../packages/core/src/device/iphone/others.ts"
import { serverTaskIn } from "../src/windows-task.ts"

test("the scheduled task that starts Manina's server is found, directly or through the script it runs", () => {
  const task = (name: string, state: string, text: string) => ({ name, state, text })
  const listing = (...tasks: ReturnType<typeof task>[]) => JSON.stringify(tasks)
  const shot = task("\\ManinaShot", "Ready", "powershell -File C:\\tasks\\shot.ps1\nmanina screen C:\\tasks\\shot.jpg")
  const script = task("\\ManinaServe", "Running", 'C:\\tasks\\serve.cmd \n@echo off\ncall powershell -Command "cd C:\\src\\manina; bun run apps/cli/src/index.ts serve *>> C:\\tasks\\serve.log"')
  expect(serverTaskIn(listing(shot, script))).toEqual({ name: "\\ManinaServe", running: true })
  expect(serverTaskIn(listing(task("\\Manina", "Ready", '"C:\\Users\\me\\.manina\\bin\\manina.exe" serve --schedules')))).toEqual({ name: "\\Manina", running: false })
  expect(serverTaskIn(listing(task("\\ManinaServe", "Ready", 'D:\\serve.cmd \n@echo off\ncall powershell -Command "& $env:USERPROFILE\\.manina\\bin\\manina.cmd serve *>> D:\\serve.log"')))).toEqual({ name: "\\ManinaServe", running: false })
  expect(serverTaskIn(listing(shot, task("\\Stop", "Ready", "manina serve --stop")))).toBeUndefined()
  expect(serverTaskIn("")).toBeUndefined()
})

test("a server run from a checkout is another Manina's server too", () => {
  expect(kind('"C:\\Users\\me\\bun.exe" run apps/cli/src/index.ts serve')).toBe("server")
  expect(kind('"C:\\Users\\me\\bun.exe" run apps/cli/src/index.ts serve --stop')).toBeUndefined()
  // The command that restarts the server waits for the new one: it is not a rival of it.
  expect(kind('"C:\\Users\\me\\bun.exe" run apps/cli/src/index.ts serve --restart')).toBeUndefined()
  expect(kind('"C:\\Users\\me\\.manina\\bin\\manina.exe" serve --schedules')).toBe("server")
})

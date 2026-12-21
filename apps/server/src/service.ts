import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, sep } from "node:path"
import { configDir, statsOffByEnv } from "@manina/core"

const LABEL = "ai.manina.server"
const plist = () => join(homedir(), "Library", "LaunchAgents", LABEL + ".plist")
const unit = () => join(homedir(), ".config", "systemd", "user", "manina.service")
/** The service 0.1 installed, replaced by this one. */
const OLD_PLIST = join(homedir(), "Library", "LaunchAgents", "ai.manina.schedule.plist")
const OLD_UNIT = join(homedir(), ".config", "systemd", "user", "manina-schedule.service")

const xml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function sh(command: string[]): { ok: boolean; output: string } {
  const done = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" })
  return { ok: done.exitCode === 0, output: (done.stdout.toString() + done.stderr.toString()).trim() }
}

/**
 * The environment of the background server: the PATH and config dir of this one, and usage stats off when they
 * are off here, by any of the switches (DO_NOT_TRACK, MANINA_TELEMETRY, CI), as the one switch the server reads.
 */
export function serviceEnv(from: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = { PATH: from.PATH ?? "" }
  if (from.MANINA_CONFIG_DIR) env.MANINA_CONFIG_DIR = from.MANINA_CONFIG_DIR
  if (statsOffByEnv(from)) env.MANINA_TELEMETRY = "0"
  return env
}

/**
 * What the service starts. In an install made by install.sh, this program is one of its versions, which a later
 * `manina update` removes (it may be gone already): the service starts the install's command (bin/manina) instead,
 * which runs the version current-version names. Anything else is started as it is.
 */
export function serviceProgram(command: string[], env: Record<string, string | undefined> = process.env, program: string = process.execPath): string[] {
  const root = env.MANINA_MANAGED_INSTALL_ROOT
  if (!root || command[0] !== program) return command
  const launcher = join(root, "bin", "manina")
  // A removed version's path is taken as it is: the launcher ran it by its real path.
  const real = (path: string) => (existsSync(path) ? realpathSync(path) : path)
  try {
    if (existsSync(launcher) && real(program).startsWith(real(join(root, "versions")) + sep)) return [launcher, ...command.slice(1)]
  } catch {}
  return command
}

/**
 * Keep the server running in the background with schedules on (launchd or systemd), starting at login.
 * `command` is what starts the server (`serviceProgram`). Returns the file that was written.
 */
export function installService(command: string[]): string {
  command = serviceProgram(command)
  const log = join(configDir(), "server.log")
  const env = serviceEnv()
  if (process.platform === "darwin") {
    sh(["launchctl", "unload", "-w", OLD_PLIST])
    rmSync(OLD_PLIST, { force: true })
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${command.map((part) => `<string>${xml(part)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`
    mkdirSync(dirname(plist()), { recursive: true })
    sh(["launchctl", "unload", plist()])
    writeFileSync(plist(), body, { mode: 0o644 })
    const loaded = sh(["launchctl", "load", "-w", plist()])
    if (!loaded.ok) throw new Error("launchctl load: " + loaded.output)
    return plist()
  }
  if (process.platform === "linux") {
    sh(["systemctl", "--user", "disable", "--now", "manina-schedule.service"])
    rmSync(OLD_UNIT, { force: true })
    const quoted = command.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ")
    const body = `[Unit]\nDescription=Manina AI\n\n[Service]\nExecStart=${quoted}\n${Object.entries(env).map(([k, v]) => `Environment=${k}=${v}\n`).join("")}Restart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n`
    mkdirSync(dirname(unit()), { recursive: true })
    writeFileSync(unit(), body, { mode: 0o644 })
    sh(["systemctl", "--user", "daemon-reload"])
    const enabled = sh(["systemctl", "--user", "enable", "--now", "manina.service"])
    if (!enabled.ok) throw new Error("systemctl: " + enabled.output)
    return unit()
  }
  throw new Error("background schedules need macOS or Linux; run `manina schedule run` in a terminal instead")
}

/** The pid of the server the installed service runs, when it runs one. */
export function servicePid(): number | undefined {
  const pid =
    process.platform === "darwin"
      ? /"PID" = (\d+)/.exec(sh(["launchctl", "list", LABEL]).output)?.[1]
      : process.platform === "linux" && Bun.which("systemctl")
        ? sh(["systemctl", "--user", "show", "--property", "MainPID", "--value", "manina.service"]).output
        : undefined
  return Number(pid) || undefined
}

export function uninstallService(): void {
  if (process.platform === "darwin") {
    sh(["launchctl", "unload", "-w", plist()])
    rmSync(plist(), { force: true })
  } else if (process.platform === "linux") {
    sh(["systemctl", "--user", "disable", "--now", "manina.service"])
    rmSync(unit(), { force: true })
  }
}

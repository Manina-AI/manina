import { existsSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "../../paths.ts"

/**
 * Google's Android SDK Platform-Tools, which `manina android setup` downloads when adb is not on the PATH: one
 * release, pinned by its SHA-256 (its SHA-1 is the one Google's repository2-3.xml lists for it).
 */
export const PLATFORM_TOOLS = {
  version: "37.0.3",
  url: "https://dl.google.com/android/repository/platform-tools_r37.0.3-{os}.zip",
  sha256: {
    win: "89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d",
    darwin: "df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6",
    linux: "214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1",
  },
  license: "https://developer.android.com/studio/terms",
} as const

/** Where `manina android setup` puts platform-tools: the folder holding adb. */
export const ownPlatformTools = () => join(configDir(), "platform-tools")

const ownAdb = () => join(ownPlatformTools(), process.platform === "win32" ? "adb.exe" : "adb")

/** The adb to run: the one on the PATH, else Manina's own (`manina android setup`); undefined when there is neither. */
export function adbProgram(): string | undefined {
  const onPath = Bun.which("adb")
  if (onPath) return onPath
  const own = ownAdb()
  return existsSync(own) ? own : undefined
}

/** How to install adb with this computer's own package manager; a server started before then still looks on the old PATH. */
export function adbInstall(platform: NodeJS.Platform = process.platform): string {
  const then = "then, in a new terminal, `manina serve --restart`"
  if (platform === "darwin") return `install it with Homebrew, \`brew install --cask android-platform-tools\`, ${then}`
  if (platform === "win32") return `install it with winget, \`winget install Google.PlatformTools\`, ${then}`
  return `install your distribution's adb (\`sudo apt install adb\` on Debian or Ubuntu, \`sudo dnf install android-tools\` on Fedora, \`sudo pacman -S android-tools\` on Arch), ${then}`
}

/** adb is neither on the PATH nor Manina's own: the two ways to get it on this computer. */
export const ADB_NOT_FOUND = `adb not found: run \`manina android setup\` to download Google's platform-tools for Manina, or ${adbInstall()}`

/** How to turn USB debugging on, on most Android phones. */
export const USB_DEBUGGING =
  "on the phone, Settings → About phone → tap Build number seven times, then Settings → Developer options (on some phones under System or Additional settings) → USB debugging on"

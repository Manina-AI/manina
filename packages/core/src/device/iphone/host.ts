import { existsSync } from "node:fs"
import type { SettingsPane } from "@manina/contracts"
import { dirname, join, resolve } from "node:path"
import { coded } from "../../stats.ts"
import { macos } from "./macos.ts"
import { windows } from "./windows.ts"

/**
 * What driving an iPhone needs from the computer it is driven from. Everything else in this directory is the
 * same on every computer: it talks to two native programs through pipes, and those programs are the computer's.
 *
 * Another operating system is one more file like macos.ts, a line in HOSTS, and its two programs in native/
 * speaking what radio.ts, video.ts, airplay.ts and `ocr` in view.ts read and write.
 */
export interface Host {
  /** The helper program, under the native directory. Its commands are `radio`, `video` and `ocr PICTURE`. */
  helper: string
  /** The AirPlay receiver, under the native directory. */
  receiver: string
  /**
   * How much later than the phone this computer's mirrored picture shows a change, at most, in ms: a picture taken
   * that soon after the pointer moved may still show it on its way. A Mac's comes within 100 ms.
   */
  pictureLag: number
  /**
   * A Windows PC: its text recognition misreads the keyboard's keys, and its pointer moves are less even. The ways
   * made for that (`readByPc`, and in phone.ts where `pc` is asked) are taken on it alone.
   */
  pc?: boolean
  /**
   * The helper takes `unpair`: it removes the computer's own Bluetooth pairing with a phone. Windows keeps one the
   * iPhone has lost, and then drops the iPhone's new pairing without a word, so it is removed as a window opens for
   * a phone that does not listen, and when the phone is forgotten. A Mac's keeps its keys too, and the phone's next
   * first pairing failed once on them: its helper removes them only when the phone is forgotten.
   */
  unpairs?: boolean
  /**
   * The Bluetooth helper stays between servers (`radio --pipe`): the keyboard and pointer stay published while the
   * server restarts, updates or ends when idle, and the next server reaches the helper there is. On Windows a
   * keyboard published again could leave the iPhone holding the link without listening on it, until Bluetooth was
   * turned off and on on the iPhone (reproduced on our test PC and iPhone 15). A Mac's helper ends with its server.
   */
  residentRadio?: boolean
  /** This computer's IPv4 address on the local network (Wi-Fi or Ethernet, not a VPN). */
  lanAddress(): string | undefined
  /**
   * Follow the operating system's own part in Bluetooth pairing, when it has one the helper cannot do from
   * inside. Returns what stops it.
   */
  followPairing?(pairing: Pairing): () => void
  /** Called as a pairing window opens: what on this computer would make the phone list it wrongly is put away. */
  beforePairing?(): void
  /**
   * Whether what follows the pairing may click the operating system's own prompt (on a Mac, Accessibility for the
   * app the server was started from); undefined when that cannot be told.
   */
  mayClick?(): Promise<boolean | undefined>
  /** Open the operating system's settings where the person allows or turns on something. */
  openSettings?(pane: SettingsPane): void
  /** Where the app this was started from is: the one to allow under Accessibility. */
  appPath?(): string | undefined
  /**
   * Put text on this computer's clipboard, for Universal Clipboard to carry to an iPhone signed in to the same Apple
   * ID (`manina paste`); returns what puts back the text it held before. A Mac only: no other computer's clipboard
   * reaches an iPhone.
   */
  clipboard?(text: string): () => void
  /** Whether this computer's clipboard still holds `text`: something else (a dictation app) may have replaced it. */
  clipboardHolds?(text: string): boolean
}

/** What a host's pairing follower may ask of the radio. */
export interface Pairing {
  /** The operating system knows the phone under this identity too: the helper attaches to it. */
  identity(id: string): void
  /**
   * Whether this computer's own pairing prompt may be answered now: a pairing window is open, or a phone paired
   * before has just asked to pair again (the helper let it through). Not merely because a phone is paired, nor once
   * the window's pairing completed, its phone linked again without pairing anew, or the request's prompt was clicked.
   */
  wanted(): boolean
  /** A prompt was clicked: the request of a paired phone asking again is answered. */
  clicked(): void
  /** Say what happened, for `manina iphone status`. */
  note(stage: string): void
}

/** What the person calls this computer, in what Manina says about the iPhone driven from it. */
export const THIS_COMPUTER = process.platform === "win32" ? "this PC" : "this Mac"

/** Windows supplies the PC name. Older Mac helpers advertised the same name on every Mac. */
export const BLUETOOTH_NAME = process.platform === "win32" ? (process.env.COMPUTERNAME || "this PC's name") : "Manina"

let computer: string | undefined
/** This Mac's computer name (System Settings > General > Sharing), read once; undefined on another system. */
export function macName(): string | undefined {
  if (process.platform !== "darwin") return undefined
  computer ??= Bun.spawnSync(["/usr/sbin/scutil", "--get", "ComputerName"], { stderr: "ignore" }).stdout.toString().trim()
  return computer || undefined
}

/**
 * All phones share one keyboard. On a Mac give it a short suffix from the first receiver's random identity,
 * stable across restarts and renames without putting the computer name into the advertisement.
 */
export function listedName(identity?: string, platform = process.platform): string {
  const suffix = platform === "darwin" && identity?.match(/:([a-f0-9]{2}):([a-f0-9]{2})$/i)
  return suffix ? `Manina-${(suffix[1]! + suffix[2]!).toUpperCase()}` : BLUETOOTH_NAME
}

const HOSTS: Partial<Record<NodeJS.Platform, Host>> = { darwin: macos, win32: windows }

/** This computer as an iPhone's host; undefined when an iPhone cannot be driven from it. */
export function iphoneHost(): Host | undefined {
  return HOSTS[process.platform]
}

/**
 * Where a native program is: MANINA_NATIVE, else `native` beside the installed program, else this checkout's
 * .build/native (./native/build.sh puts them there).
 */
export function nativePath(name: string): string {
  const places = [
    process.env.MANINA_NATIVE,
    join(dirname(process.execPath), "native"),
    resolve(import.meta.dir, "../../../../../.build/native"),
  ].filter((place): place is string => Boolean(place))
  for (const place of places) if (existsSync(join(place, name))) return join(place, name)
  throw coded(new Error(`the ${name.split("/").pop()} helper is missing (looked in ${places.join(", ")}): ${helperFix(join(dirname(process.execPath), "native"))}`), "helper_missing", "iphone.host")
}

/**
 * What brings a missing helper back. Run from source: building it. Installed, it came with the program and is gone
 * since (on Windows, security software can remove a program it does not know): installing again puts it back.
 */
export function helperFix(folder: string, program = process.execPath, platform = process.platform): string {
  if (/^bun(-debug)?(\.exe)?$/i.test(program.split(/[\\/]/).pop() ?? "")) return "build it with ./native/build.sh"
  const install = platform === "win32" ? "irm https://manina.ai/install.ps1 | iex" : "curl -fsSL https://manina.ai/install.sh | sh"
  const again = platform === "win32" ? ` If it is missing again after that, security software removed it: restore it from quarantine and allow the folder ${folder}.` : ""
  return `install Manina again (\`${install}\`), then run \`manina serve --stop\`.${again}`
}

export function hasNative(name: string): boolean {
  try {
    nativePath(name)
    return true
  } catch {
    return false
  }
}

// An action carried out on a phone, with what each kind of phone has for it.

import type { Direction } from "../act.ts"
import { UnsupportedError, type DirectDevice } from "../device/types.ts"
import type { Action } from "./actions.ts"

/** What Skydive is told about the phone it drives, before the task. */
export function deviceContext(device: Pick<DirectDevice, "source">): string {
  if (device.source === "iphone") {
    return (
      "You are controlling an iPhone via Bluetooth. To open an app that is not visible, " +
      "use the Spotlight hotkey (Command+Space) once, then click its suggested icon " +
      "or type the app name in English in Spotlight. Do not repeat a shortcut while the screen is changing. " +
      "Use Home to return to the Home Screen. " +
      "The pointer takes a second or two to reach a place: after a click, wait until the screen shows what came of it before the next action. "
    )
  }
  if (device.source === "simulator") {
    return (
      "You are controlling an iOS Simulator (an iPhone) through its touch screen: a click is a tap, exactly where it lands. " +
      "To open an app that is not visible, use the Spotlight hotkey (Command+Space) once, then type the app name in English and tap its icon. " +
      "Use Home to return to the Home Screen. iOS has no Back key: Back is a swipe from the left edge, and most screens also have a back button at the top left. " +
      "Do not repeat an action while the screen is changing. "
    )
  }
  return (
    "You are controlling an Android phone through its touch screen. A click is a tap. Use Home to return to the Home Screen and Back to go back. " +
    "To open an app that is not visible, go Home and swipe up for the list of apps. There is no Spotlight and no keyboard shortcut: Esc is Back. " +
    "A drag down from the top edge opens the notifications: to scroll, drag in the middle of the screen. " +
    "Do not repeat an action while the screen is changing. "
  )
}

/** Which way the finger went, for a phone that swipes one of four ways only. */
function direction(path: readonly (readonly [number, number])[]): Direction {
  const [[x, y], [toX, toY]] = [path[0]!, path.at(-1)!]
  return Math.abs(toX - x) > Math.abs(toY - y) ? (toX > x ? "right" : "left") : toY > y ? "down" : "up"
}

/**
 * Does `action` on the phone, whose frame is `size` pixels. An UnsupportedError when this phone has no way to do
 * it; whatever else the phone throws is the phone's.
 */
export async function act(device: DirectDevice, action: Action, size: readonly [number, number], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  switch (action.op) {
    case "tap":
      return device.tap(action.x, action.y, signal)
    case "double":
      if (device.doubleTap) return device.doubleTap(action.x, action.y, signal)
      await device.tap(action.x, action.y, signal)
      return device.tap(action.x, action.y, signal)
    case "hold":
      return device.press(action.x, action.y, action.ms, signal)
    case "drag":
    case "swipe": {
      if (device.stroke) return device.stroke(action.path, action.hold, action.duration, signal, action.op === "drag")
      const [[x, y], [toX, toY]] = [action.path[0]!, action.path.at(-1)!]
      if (action.op === "drag" && device.drag) return device.drag(x, y, toX, toY, action.hold, signal)
      return device.swipe(direction(action.path), size[0], size[1], signal)
    }
    case "home":
      return device.home(signal)
    case "back":
      return device.back(signal)
    case "apps":
      if (!device.switcher) throw new UnsupportedError()
      return device.switcher(signal)
    case "spotlight":
      // A phone with no keyboard has no Spotlight: its Home Screen is where an app is looked for.
      if (!device.chord) return device.home(signal)
      return device.chord("cmd+space", signal)
    case "key":
      if ((action.key === "enter" || action.key === "backspace") && device.pressKey) return device.pressKey(action.key, signal)
      // Esc closes what is open: on a phone with no keyboard, Back does.
      if (action.key === "esc" && !device.chord) return device.back(signal)
      if (!device.chord) throw new UnsupportedError()
      return device.chord(action.key, signal)
    case "combo":
      // One key alone (Esc sent as a hotkey, or as "close") is that key, as it is on a phone with no keyboard.
      if (action.keys.length === 1) return act(device, { op: "key", key: action.keys[0]! }, size, signal)
      if (!device.chord) throw new UnsupportedError()
      return device.chord(action.keys.join("+"), signal)
    case "type":
      return void (await device.type(action.text, signal))
    default:
      throw new UnsupportedError()
  }
}

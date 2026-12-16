import type { Host } from "./host.ts"

/**
 * A Windows PC as an iPhone's host: manina-helper.exe (native/windows, C#: the PC's own Bluetooth as the keyboard
 * and pointer, video decoding, OCR) and the AirPlay receiver (native/airplay, C) built for Windows.
 * Windows pairs from inside the helper, so there is no pairing prompt to follow here.
 */
export const windows: Host = {
  helper: "manina-helper.exe",
  receiver: "receiver.exe",
  /** Windows decodes and shows each picture up to 250 ms after a Mac would. */
  pictureLag: 250,
  pc: true,
  unpairs: true,
  residentRadio: true,

  /** None: the receiver's own mDNS responder (lib/mdnsd) chooses the interface on Windows. */
  lanAddress: () => undefined,

  /**
   * While Windows Settings is open (its Bluetooth page, or left in the background from it), the PC can be found over
   * classic Bluetooth too, under the same name: the iPhone lists it twice under Other Devices, and the classic
   * entry pairs the PC as a speaker and hands-free device, not as Manina's keyboard. Settings is closed as a window
   * opens, so the iPhone lists the PC once.
   */
  beforePairing() {
    try {
      Bun.spawnSync(["taskkill", "/IM", "SystemSettings.exe", "/F"], { stdout: "ignore", stderr: "ignore", windowsHide: true })
    } catch {}
  },
}

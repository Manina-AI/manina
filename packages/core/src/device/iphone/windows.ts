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

  /** None: the receiver's own mDNS responder (lib/mdnsd) chooses the interface on Windows. */
  lanAddress: () => undefined,
}

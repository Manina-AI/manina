import type { Host } from "./host.ts"

/**
 * A Windows PC as an iPhone's host: manina-helper.exe (native/windows, C#: the PC's own Bluetooth as the keyboard
 * and pointer, video decoding, OCR) and the AirPlay receiver (native/airplay, C) built for Windows.
 * Windows pairs from inside the helper, so there is no pairing prompt to follow here.
 */
export const windows: Host = {
  helper: "manina-helper.exe",
  receiver: "receiver.exe",

  /** The IPv4 address of the interface the default route uses: Wi-Fi or Ethernet, not a VPN or a virtual adapter. */
  lanAddress() {
    const script =
      "$r = Get-NetRoute -DestinationPrefix 0.0.0.0/0 -ErrorAction SilentlyContinue | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1; " +
      "if ($r) { (Get-NetIPAddress -InterfaceIndex $r.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress }"
    const found = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command", script])
    const address = found.stdout.toString().trim()
    return found.exitCode === 0 && /^\d+\.\d+\.\d+\.\d+$/.test(address) ? address : undefined
  },
}

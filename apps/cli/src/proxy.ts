import { spawnSync } from "node:child_process"

const SETTINGS = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"

/**
 * On Windows, the proxy set in Settings > Network & internet > Proxy (where proxy apps put theirs), for every request
 * this program and the ones it starts make: Bun's fetch reads only HTTPS_PROXY / HTTP_PROXY, so behind such a proxy
 * nothing would reach the account or the models. An HTTPS_PROXY of the person's own stays as it is. This computer's
 * own addresses never go through it.
 */
export function useSystemProxy(): void {
  if (process.platform !== "win32" || process.env.HTTPS_PROXY || process.env.https_proxy) return
  const proxy = systemProxy(spawnSync("reg", ["query", SETTINGS], { encoding: "utf8", windowsHide: true }).stdout ?? "")
  if (!proxy) return
  process.env.HTTPS_PROXY = process.env.HTTP_PROXY = proxy
  process.env.NO_PROXY = [process.env.NO_PROXY, "localhost,127.0.0.1,::1"].filter(Boolean).join(",")
}

/** The proxy URL in `reg query` output of Internet Settings, when one is on. */
export function systemProxy(reg: string): string | undefined {
  const value = (name: string) => reg.match(new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.*?)\\s*$`, "m"))?.[1]
  if (Number(value("ProxyEnable")) !== 1) return
  const server = value("ProxyServer")
  if (!server) return
  // One proxy for all ("host:port"), or one per scheme ("http=host:port;https=host:port;socks=host:port").
  const each = Object.fromEntries(server.split(";").map(part => part.includes("=") ? part.split("=", 2) : ["", part]))
  const address = each.https ?? each[""] ?? each.http
  if (!address) return
  return /^\w+:\/\//.test(address) ? address : "http://" + address
}

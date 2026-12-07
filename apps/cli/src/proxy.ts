import { spawnSync } from "node:child_process"
import { join } from "node:path"

const SETTINGS = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"
const LOCAL = "localhost,127.0.0.1,::1"

/**
 * On Windows, the proxy set in Settings > Network & internet > Proxy (where proxy apps put theirs), for every request
 * this program and the ones it starts make: Bun's fetch reads only HTTPS_PROXY / HTTP_PROXY, so behind such a proxy
 * nothing would reach the account or the models. A proxy of the person's own (HTTPS_PROXY, HTTP_PROXY) stays as it is.
 * This computer's own addresses, and what the setting says to reach directly, never go through it.
 */
export function useSystemProxy(): void {
  const env = process.env
  if (process.platform !== "win32" || env.HTTPS_PROXY || env.https_proxy) return
  const proxy = systemProxy(spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"), ["query", SETTINGS], { encoding: "utf8", windowsHide: true }).stdout ?? "")
  if (!proxy) return
  env.HTTPS_PROXY = proxy.https
  if (!env.HTTP_PROXY && !env.http_proxy) env.HTTP_PROXY = proxy.http
  env.NO_PROXY = env.no_proxy = [env.NO_PROXY ?? env.no_proxy, LOCAL, ...proxy.direct].filter(Boolean).join(",")
}

/** The proxy in `reg query` output of Internet Settings, when one is on: for https, for http, and the hosts reached directly. */
export function systemProxy(reg: string): { https: string; http: string; direct: string[] } | undefined {
  const value = (name: string) => reg.match(new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.*?)\\s*$`, "m"))?.[1]
  if (Number(value("ProxyEnable")) !== 1) return
  // One proxy for all ("host:port"), or one per scheme ("http=host:port;https=host:port;socks=host:port").
  const each: Record<string, string> = {}
  for (const part of (value("ProxyServer") ?? "").split(";").map((p) => p.trim()).filter(Boolean)) {
    const at = part.indexOf("=")
    if (at < 0) each[""] = part
    else each[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim()
  }
  const url = (address?: string) => address && (/^\w+:\/\//.test(address) ? address : "http://" + address)
  const https = url(each.https || each[""] || each.http)
  if (!https) return
  // ProxyOverride: "*.corp.example;10.1.2.3;<local>". A leading "*." is a domain; other wildcards NO_PROXY cannot say.
  const direct = (value("ProxyOverride") ?? "").split(";").map((h) => h.trim().replace(/^\*\./, ".")).filter((h) => h && !h.includes("*") && h !== "<local>")
  return { https, http: url(each.http || each[""]) || https, direct }
}

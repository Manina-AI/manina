import { expect, test } from "bun:test"
import { systemProxy } from "../src/proxy.ts"

const reg = (enable: string, server?: string, override?: string) =>
  `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnable    REG_DWORD    ${enable}\r\n` +
  (server ? `    ProxyServer    REG_SZ    ${server}\r\n` : "") +
  (override ? `    ProxyOverride    REG_SZ    ${override}\r\n` : "")

test("the Windows system proxy, as Bun's fetch takes it", () => {
  expect(systemProxy(reg("0x1", "127.0.0.1:7890"))).toEqual({ https: "http://127.0.0.1:7890", http: "http://127.0.0.1:7890", direct: [] })
  expect(systemProxy(reg("0x1", "http://127.0.0.1:12334"))?.https).toBe("http://127.0.0.1:12334")
  expect(systemProxy(reg("0x1", "http=127.0.0.1:1080;https=127.0.0.1:1081;socks=127.0.0.1:1082"))).toMatchObject({ https: "http://127.0.0.1:1081", http: "http://127.0.0.1:1080" })
  expect(systemProxy(reg("0x1", "HTTPS=127.0.0.1:1081; http=127.0.0.1:1080;"))).toMatchObject({ https: "http://127.0.0.1:1081", http: "http://127.0.0.1:1080" })
  expect(systemProxy(reg("0x1", "http=127.0.0.1:7890;"))?.https).toBe("http://127.0.0.1:7890")
  expect(systemProxy(reg("0x1", "127.0.0.1:7890", "*.corp.example;10.1.2.3;192.168.*;<local>"))?.direct).toEqual([".corp.example", "10.1.2.3"])
  expect(systemProxy(reg("0x1", "socks=127.0.0.1:1082"))).toBeUndefined()
  expect(systemProxy(reg("0x0", "127.0.0.1:7890"))).toBeUndefined()
  expect(systemProxy(reg("0x1"))).toBeUndefined()
})

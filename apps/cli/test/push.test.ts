import { expect, test } from "bun:test"
import type { NetworkInterfaceInfo } from "node:os"
import { lanAddress, photosNext, shellWord } from "../src/push.ts"
import { formatSize, pushPage } from "../src/push-page.ts"

test("the push page names the file escaped, shows its size and one Download button that links to the file", () => {
  const html = pushPage(`<b>"Tom's" & co</b>.pdf`, 2_500_000)
  expect(html).not.toContain("<b>")
  expect(html).toContain("&lt;b&gt;&quot;Tom&#39;s&quot; &amp; co&lt;/b&gt;.pdf")
  expect(html).toContain("2.5 MB")
  expect(html.match(/>Download</g)?.length).toBe(1)
  expect(html).toContain(`href="./${encodeURIComponent(`<b>"Tom's" & co</b>.pdf`).replaceAll("'", "&#39;")}"`)
  expect(html).toContain("Manina")
  // Nothing is fetched from elsewhere.
  expect(html).not.toMatch(/(src|href)="https?:/)
  expect(html.length).toBeLessThan(60_000)
})

test("sizes read in B, KB, MB and GB", () => {
  expect(formatSize(0)).toBe("0 B")
  expect(formatSize(999)).toBe("999 B")
  expect(formatSize(3_400)).toBe("3.4 KB")
  expect(formatSize(12_000_000)).toBe("12 MB")
  expect(formatSize(1_200_000_000)).toBe("1.2 GB")
})

const v4 = (address: string, internal = false) => ({ address, family: "IPv4", internal, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: null }) as NetworkInterfaceInfo

test("the LAN address is a private IPv4 one, 192.168. before 10. before 172.16-31., and none without one", () => {
  expect(lanAddress({ lo: [v4("127.0.0.1", true)], a: [v4("172.20.0.5")], b: [v4("10.0.0.7")], c: [v4("192.168.1.9")] })).toBe("192.168.1.9")
  expect(lanAddress({ a: [v4("172.20.0.5")], b: [v4("10.0.0.7")] })).toBe("10.0.0.7")
  expect(lanAddress({ a: [v4("172.32.0.1")], b: [v4("172.31.0.1")] })).toBe("172.31.0.1")
  expect(lanAddress({ lo: [v4("127.0.0.1", true)], pub: [v4("203.0.113.4")], v6: [{ ...v4("fe80::1"), family: "IPv6", scopeid: 1 } as NetworkInterfaceInfo] })).toBeUndefined()
})

test.skipIf(process.platform === "win32")("a file name for the phone's shell is one word, whatever it holds", () => {
  const name = "file:///sdcard/Download/IMG 1 (1) it's $(id); `id` \"x\".jpg"
  const said = Bun.spawnSync(["sh", "-c", `printf '%s|' ${shellWord(name)}`]).stdout.toString()
  expect(said).toBe(name + "|")
})

test("a photo pushed to an iPhone is said to need saving to Photos, with the run that does it; a document is not", () => {
  expect(photosNext("Tom's face.PNG", "iphone:main")).toContain(`manina run "In the Files app, find the file Tom's face.PNG, open it, tap the share button and save it to Photos" --phone "iphone:main"`)
  expect(photosNext("receipt.pdf", "iphone:main")).toBeUndefined()
})

import { expect, test } from "bun:test"
import { pairingScript, promptButtons } from "../src/device/iphone/macos.ts"

test("the pairing prompt's button is looked for by its name in the Mac's language too, as macOS's strings give it", () => {
  const script = pairingScript(promptButtons({ ja: { kBTUIServerPairButton: "接続" }, de: { kBTUIServerPairButton: "Verbinden", kBTUIServerAllowButton: "Erlauben" }, LocProvenance: undefined }))
  for (const name of ["接続", "Verbinden", "Erlauben", "Connect", "连接"]) expect(script).toContain(`"${name}"`)
})

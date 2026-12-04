import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { linked, receiverNotices, SOURCE_FILES, SOURCE_REPO, sourceNotice } from "./receiver.ts"

const airplay = resolve(import.meta.dir, "..", "native", "airplay")

describe("the receiver's notices in a release", () => {
  test("reads the versions native/build.sh wrote, and needs both", () => {
    expect(linked("libplist 2.8.1\nOpenSSL 4.1.0\n")).toEqual({ libplist: "2.8.1", OpenSSL: "4.1.0" })
    expect(() => linked("libplist 2.8.1\n")).toThrow("OpenSSL")
    expect(() => linked("")).toThrow("libplist")
  })

  test("SOURCE.receiver names the tag of this version and the files it holds", () => {
    const text = sourceNotice("0.2.1", { libplist: "2.8.1", OpenSSL: "4.1.0" }, "abc123")
    expect(text).toContain(`${SOURCE_REPO}/tree/v0.2.1`)
    expect(text).toContain(`git clone --branch v0.2.1 ${SOURCE_REPO}.git`)
    expect(text).toContain("Manina commit abc123")
    for (const file of SOURCE_FILES) {
      const sum = createHash("sha256").update(readFileSync(join(airplay, file))).digest("hex")
      expect(text).toContain(`  ${sum}  ${file}`)
    }
    expect(text).toMatch(/UxPlay at commit [0-9a-f]{40}/)
    expect(text).toContain("libplist 2.8.1 (LGPL-2.1-or-later)")
    expect(text).toContain("releases/tag/openssl-4.1.0")
  })

  test("the licences of libplist, OpenSSL and llhttp go into THIRD_PARTY_LICENSES.txt", () => {
    const text = receiverNotices({ libplist: "2.8.1", OpenSSL: "4.1.0" })
    expect(text).toContain("libplist 2.8.1 (LGPL-2.1-or-later), linked into native/receiver")
    expect(text).toContain("GNU LESSER GENERAL PUBLIC LICENSE")
    expect(text).toContain("OpenSSL 4.1.0 (Apache-2.0), linked into native/receiver")
    expect(text).toContain("Apache License")
    expect(text).toContain("llhttp (MIT), linked into native/receiver")
    expect(text).toContain("Copyright Fedor Indutny")
  })
})

import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { findOrigin, linked, receiverNotices, REPO, SOURCE_FILES, sourceNotice } from "./receiver.ts"

const airplay = resolve(import.meta.dir, "..", "native", "airplay")
const versions = { libplist: "2.8.1", OpenSSL: "4.1.0" }

describe("the receiver's notices in a package", () => {
  test("takes the versions read from the libraries linked, only when their headers agree", () => {
    expect(linked("libplist 2.8.1 2.8.1\nOpenSSL 4.1.0 4.1.0\n")).toEqual(versions)
    expect(() => linked("libplist 2.8.1 2.8.1\nOpenSSL 3.6.4 4.1.0\n")).toThrow("OpenSSL 3.6.4, but was compiled with the headers of 4.1.0")
    expect(() => linked("libplist 2.8.1 2.8.1\n")).toThrow("OpenSSL")
    expect(() => linked("")).toThrow("libplist")
  })

  test("packages no OpenSSL before 3.0, which is not under Apache-2.0", () => {
    expect(() => linked("libplist 2.8.1 2.8.1\nOpenSSL 1.1.1w 1.1.1w\n")).toThrow("a package needs OpenSSL 3.0 or later")
    expect(linked("libplist 2.8.1 2.8.1\nOpenSSL 3.0.0 3.0.0\n").OpenSSL).toBe("3.0.0")
  })

  test("SOURCE_FILES is every file Git tracks in native/airplay, in any folder", () => {
    // what is committed is the source (the release bundles it with git archive); a build directory is not
    const listed = Bun.spawnSync(["git", "ls-files", "-z", "--", "."], { cwd: airplay })
    expect(listed.exitCode).toBe(0)
    const files = listed.stdout.toString().split("\0").filter(Boolean)
    expect(files.sort()).toEqual([...SOURCE_FILES].sort())
  })

  test("a release's SOURCE.receiver names native/airplay at its tag, the files and how to build them", () => {
    const text = sourceNotice("0.2.1", versions, { release: true })
    expect(REPO).toBe("https://github.com/Manina-AI/manina")
    expect(text).toContain(`${REPO}/tree/v0.2.1/native/airplay`)
    expect(text).toContain(`${REPO}/archive/refs/tags/v0.2.1.tar.gz`)
    expect(text).toContain("manina-receiver-source-0.2.1.tar.gz")
    expect(text).toContain("native/receiver-source/")
    for (const file of SOURCE_FILES) {
      const sum = createHash("sha256").update(readFileSync(join(airplay, file))).digest("hex")
      expect(text).toContain(`  ${sum}  ${file}`)
    }
    expect(text).toMatch(/UxPlay at commit [0-9a-f]{40}/)
    expect(text).toContain("cmake -S native/receiver-source -B build")
    expect(text).toContain("-DLIBPLIST=/path/to/libplist-2.0.a -DLIBCRYPTO=/path/to/libcrypto.a")
    expect(text).toContain("libplist 2.8.1 (LGPL-2.1-or-later)")
    expect(text).toContain("releases/tag/openssl-4.1.0")
  })

  test("a build that is not a release names no tag, only its commit and the source beside it", () => {
    const text = sourceNotice("0.2.1", versions, { release: false, commit: "abc123", changed: true })
    expect(text).not.toContain("/tree/v")
    expect(text).not.toContain("refs/tags")
    expect(text).toContain("not from a release")
    expect(text).toContain("native/airplay of Manina commit abc123 with changes not committed")
    expect(text).toContain(`Manina is ${REPO}.`)
    expect(text).toContain("native/receiver-source/")
  })

  test("without Git the commit is unknown, and said to be", () => {
    const noGit = () => {
      throw new Error('Executable not found in $PATH: "git"')
    }
    expect(findOrigin(false, noGit)).toEqual({ release: false })
    expect(findOrigin(true, noGit)).toEqual({ release: true })
    expect(findOrigin(false, (...args) => (args[0] === "rev-parse" ? "abc123" : ""))).toEqual({ release: false, commit: "abc123", changed: false })
    expect(sourceNotice("0.2.1", versions, { release: false })).toContain("native/airplay of Manina commit unknown (Git could not say")
  })

  test("THIRD_PARTY_LICENSES.txt has UxPlay, csrp, llhttp, libplist and OpenSSL", () => {
    const text = receiverNotices(versions)
    expect(text).toContain("UxPlay (GPL-3.0-or-later and LGPL-2.1-or-later), compiled into native/receiver")
    expect(text).toContain("Copyright (C) 2011-2012  Juho Vähä-Herttua")
    expect(text).toContain("csrp (MIT), compiled into native/receiver")
    expect(text).toContain("Copyright (c) 2010 Tom Cocagne. All rights reserved.")
    expect(text).toContain("Copyright (c) 2013 Tom Cocagne")
    expect(text).toContain("Copyright (c) 2014 Tom Cocagne")
    expect(text).toContain("llhttp (MIT), compiled into native/receiver")
    expect(text).toContain("Copyright Fedor Indutny")
    expect(text).toContain("libplist 2.8.1 (LGPL-2.1-or-later), linked into native/receiver")
    expect(text).toContain("GNU LESSER GENERAL PUBLIC LICENSE")
    expect(text).toContain("OpenSSL 4.1.0 (Apache-2.0), linked into native/receiver")
    expect(text).toContain("Apache License")
  })

  test("a Windows package names receiver.exe, says how to build it there and adds the MinGW-w64 runtime", () => {
    const text = receiverNotices(versions, "windows")
    expect(text).toContain("The AirPlay receiver (native/receiver.exe, GPL-3.0")
    expect(text).toContain("OpenSSL 4.1.0 (Apache-2.0), linked into native/receiver.exe")
    expect(text).toContain("MinGW-w64 runtime (ZPL-2.1, MIT and BSD-3-Clause), linked into native/receiver.exe")
    expect(text).toContain("Copyright (c) 2011 mingw-w64 project")
    expect(receiverNotices(versions)).not.toContain("MinGW-w64")
    const source = sourceNotice("0.2.1", versions, { release: true }, undefined, "windows")
    expect(source).toContain("native/receiver.exe is free software")
    expect(source).toContain("in an MSYS2 UCRT64 shell")
    expect(source).not.toContain("brew install")
  })
})

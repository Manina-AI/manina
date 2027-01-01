import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto"

/**
 * End-to-end encryption between a viewer and this computer through a relay that only forwards bytes.
 *
 * Both sides hold a long-lived X25519 key (this computer's is in the pairing QR code, so a viewer knows it before it
 * connects). Each connection adds a fresh key on each side; the session keys come from three Diffie-Hellman results
 * (viewer fresh x host fresh, viewer fresh x host long-lived, viewer long-lived x host fresh), so only the real host can
 * read what the viewer sends and only the viewer that paired can read the answers. The relay sees sizes and timing only.
 * A first connection (pairing) also proves the one-time pairing secret from the QR code, so a relay cannot put a key of
 * its own in place of the viewer's; both sides then show the same 6-digit code for the owner to compare.
 */

export interface KeyPair {
  /** Raw 32-byte public key, base64url. */
  pub: string
  /** Raw 32-byte private key, base64url. */
  priv: string
}

const b64 = (b: Buffer) => b.toString("base64url")
const unb64 = (s: string) => Buffer.from(s, "base64url")

export function newKeyPair(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("x25519")
  const jwk = privateKey.export({ format: "jwk" }) as { x: string; d: string }
  void publicKey
  return { pub: jwk.x, priv: jwk.d }
}

function dh(priv: KeyPair, pub: string): Buffer {
  const privateKey = createPrivateKey({ key: { kty: "OKP", crv: "X25519", x: priv.pub, d: priv.priv }, format: "jwk" })
  const publicKey = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: pub }, format: "jwk" })
  return diffieHellman({ privateKey, publicKey })
}

/** The first message, from the viewer. Nothing in it is secret. */
export interface Hello {
  v: 1
  /** Viewer's fresh key for this connection. */
  e: string
  /** Viewer's long-lived key. */
  s: string
  name: string
  /** Set on a first connection: the pairing it answers, and its proof of that pairing's secret. */
  pair?: string
  mac?: string
}

/** The host's answer: its fresh key. Everything after it is encrypted. */
export interface HelloBack {
  v: 1
  e: string
}

function transcript(hello: Pick<Hello, "e" | "s">, hostPub: string, hostEphemeral: string): Buffer {
  return Buffer.from(["manina-relay-v1", hello.e, hello.s, hostPub, hostEphemeral].join("|"))
}

export function pairMac(secret: string, hello: Pick<Hello, "e" | "s" | "pair">, hostPub: string): string {
  return b64(createHmac("sha256", unb64(secret)).update(["pair", hello.pair, hello.e, hello.s, hostPub].join("|")).digest())
}

export function macMatches(given: string | undefined, wanted: string): boolean {
  const a = Buffer.from(given ?? "")
  const b = Buffer.from(wanted)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Keys of one connection, one per direction, and the short code both sides show. */
export interface SessionKeys {
  toHost: Buffer
  toViewer: Buffer
  /** 6 digits, the same on both sides only when no one sits in between. */
  code: string
}

function derive(secret: Buffer, info: Buffer): SessionKeys {
  const out = Buffer.from(hkdfSync("sha256", secret, Buffer.from("manina-relay-v1"), info, 68))
  const code = String(out.readUInt32BE(64) % 1_000_000).padStart(6, "0")
  return { toHost: out.subarray(0, 32), toViewer: out.subarray(32, 64), code }
}

/** Host side: answer a viewer's hello. */
export function hostAccept(host: KeyPair, hello: Hello): { back: HelloBack; keys: SessionKeys } {
  const mine = newKeyPair()
  const secret = Buffer.concat([dh(mine, hello.e), dh(host, hello.e), dh(mine, hello.s)])
  return { back: { v: 1, e: mine.pub }, keys: derive(secret, transcript(hello, host.pub, mine.pub)) }
}

/** Viewer side: a hello for the host whose long-lived key is `hostPub`, and how to finish once it answers. */
export function viewerHello(viewer: KeyPair, hostPub: string, name: string, pairing?: { id: string; secret: string }): { hello: Hello; finish: (back: HelloBack) => SessionKeys } {
  const mine = newKeyPair()
  const hello: Hello = { v: 1, e: mine.pub, s: viewer.pub, name }
  if (pairing) {
    hello.pair = pairing.id
    hello.mac = pairMac(pairing.secret, hello, hostPub)
  }
  const finish = (back: HelloBack) => {
    const secret = Buffer.concat([dh(mine, back.e), dh(mine, hostPub), dh(viewer, back.e)])
    return derive(secret, transcript(hello, hostPub, back.e))
  }
  return { hello, finish }
}

/** AES-256-GCM in one direction with a counter nonce: a message replayed, dropped or reordered fails to open. */
export class Sealer {
  private n = 0n
  constructor(private key: Buffer) {}
  private nonce(): Buffer {
    const iv = Buffer.alloc(12)
    iv.writeBigUInt64BE(this.n++, 4)
    return iv
  }
  seal(plain: Buffer): Buffer {
    const c = createCipheriv("aes-256-gcm", this.key, this.nonce())
    const body = Buffer.concat([c.update(plain), c.final()])
    return Buffer.concat([body, c.getAuthTag()])
  }
  open(box: Buffer): Buffer {
    const d = createDecipheriv("aes-256-gcm", this.key, this.nonce())
    d.setAuthTag(box.subarray(box.length - 16))
    return Buffer.concat([d.update(box.subarray(0, box.length - 16)), d.final()])
  }
}

export const randomId = (bytes = 16) => b64(randomBytes(bytes))

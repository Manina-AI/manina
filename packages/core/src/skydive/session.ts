// One Skydive session over WebRTC: the phone's screen goes up as video, text goes up and commands come down on a
// data channel. Skydive is ChatGPT's model that watches a screen and says what to do on it with a pointer and a
// keyboard; it is reached with a ChatGPT sign-in (auth.ts), and its interface is not a published one. Nothing here
// drives a phone: the caller gives the pictures and takes the commands.

import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket, useAbsSendTime, useNACK, usePLI, useREMB, useSdesMid, type RTCDataChannel } from "werift"
import { coded, codeOf } from "../stats.ts"
import { VERSION } from "../version.ts"
import { Halt, type Command } from "./actions.ts"
import type { CodexSignIn } from "./auth.ts"
import { Encoder, FPS, packets, timingSei, videoSize } from "./codec.ts"
import { OPUS, VoiceLink } from "./voice.ts"

const URL = "https://chatgpt.com/realtime/sd"
/** What the session is asked to be: commands as for a Mac's pointer and keyboard, each naming the frame it was made on. */
const CONFIG = {
  type: "skydive",
  computer: { platform: "macos", timing: { sleep_mode: "relative", client_monotonic: true, client_action_freshness: true } },
  frame_telemetry: true,
}

/**
 * How long a voice session goes on with no sound from a page's microphone: 10 s after one that was there (a page
 * loaded again is back well within that), a minute when none ever came.
 */
const PATIENCE = { gone: 10_000, none: 60_000 }

/** Why Skydive ended the session, from the code it gave: the code itself is said, so the person can look it up. */
function ended(code: unknown): string {
  if (typeof code !== "string" || !code) return "Skydive ended the session."
  const named = code.slice(0, 60)
  if (named === "limit_exceeded") return "Skydive ended the session at one of its limits (limit_exceeded): start it again, or give the task in smaller parts."
  if (named === "internal_error") return "Skydive failed on its side (internal_error)."
  return `Skydive ended the session (${named}).`
}

/** What comes down: a command with the time (NTP ms) of the frame it was made on, or word that a text was taken. */
export type SessionEvent =
  | { type: "cmd"; command: Command; ntp?: number }
  | { type: "accepted" }
  /** More came down than was taken (the phone was busy with an action): what waited was dropped, all of it. */
  | { type: "lost" }
  /** Skydive checks the next action for safety (`checking`), or is done with it, with how it came out ("allowed", "blocked"). */
  | { type: "safety"; checking: boolean; outcome?: string }

/** A frame that was sent: when it was taken (Unix seconds), and the picture. */
export interface Sent {
  at: number
  picture: Uint8Array
}

/** What a session is to its controller: tests give one of their own. */
export interface Media {
  /** The video's size, and the phone's frame's, once a frame was sent. */
  size?: readonly [number, number]
  original?: readonly [number, number]
  /** The frames of the last four seconds, oldest first. */
  readonly frames: Sent[]
  /** Why it ended, once it has. */
  readonly over: boolean
  error?: string
  open(): Promise<void>
  /** The next thing that came down; undefined when none did within `ms`. */
  next(ms: number): Promise<SessionEvent | undefined>
  text(text: string): void
  /**
   * A voice session: a browser's offer for its microphone and speaker, answered. From then on Skydive hears what the
   * microphone does and the browser plays what Skydive says. Absent when the session takes no voice.
   */
  hear?(offer: string): Promise<string>
  fail(why: string): void
  close(): Promise<void>
}

/** The answer to the offer: the session's id, and its side of the connection. */
type Answer = { id: string; sdp: string }

/** Whether an address is one of the public internet's: the media goes nowhere else. */
export function publicAddress(ip: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (v4.slice(1).some((part) => Number(part) > 255)) return false
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)))
  }
  if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(":")) return false
  const head = parseInt(ip.split(":")[0] || "0", 16)
  // Global unicast is 2000::/3; 2001:db8::/32 is for documentation.
  return head >= 0x2000 && head <= 0x3fff && !/^2001:0?db8:/i.test(ip)
}

/** The offer sent with the sign-in, and the answer; an error that says what the service refused. */
async function post(offer: string, signIn: CodexSignIn, log: (line: string) => void = () => {}, stop?: AbortSignal): Promise<Answer> {
  let response: Response | undefined
  // Asked again once when no answer came: on our test Mac, one request in a row of five got none in 15 s, and the
  // next was answered in a second. A request that did arrive leaves a session there that nobody joins, which ends.
  for (const wait of [8000, 15_000]) {
    try {
      response = await fetch(URL, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.any([AbortSignal.timeout(wait), ...(stop ? [stop] : [])]),
        headers: { Authorization: "Bearer " + signIn.token, "ChatGPT-Account-ID": signIn.account, Accept: "application/json", "Content-Type": "application/json", "User-Agent": `manina/${VERSION}` },
        body: JSON.stringify({ session: CONFIG, transport: { type: "webrtc", sdp: offer } }),
      })
      break
    } catch (error) {
      if (stop?.aborted) break
      log(`no answer from chatgpt.com in ${wait / 1000} s (${error instanceof Error ? error.name : "error"})`)
    }
  }
  if (!response) throw coded(new Halt("Skydive could not be reached (chatgpt.com): check the network."), "model_unreachable", "skydive")
  if (response.status !== 200 && response.status !== 201) {
    const status = response.status
    // What kind of answer it was, for server.log: never its body, which is the service's to word.
    const challenged = response.headers.get("cf-mitigated") === "challenge"
    log(`refused: HTTP ${status}, ${(response.headers.get("content-type") ?? "no content type").split(";")[0]}${challenged ? ", a browser check" : ""}`)
    void response.body?.cancel().catch(() => {})
    // chatgpt.com's front door asked for a browser (a check no program passes): not the account's doing.
    if (challenged) throw coded(new Halt(`chatgpt.com asked this computer for a browser check before Skydive was reached (HTTP ${status}): its network (a VPN, a data centre's address) is taken for a robot's. Try from another network.`), "model_refused", "skydive", { status })
    const again = signIn.from === "manina" ? "`manina login openai-codex`" : "the Codex CLI (`codex login`), or `manina login openai-codex`"
    if (status === 401) throw coded(new Halt(`Skydive refused the ChatGPT sign-in (HTTP 401): sign in again with ${again}.`), "model_auth", "skydive", { status })
    if (status === 429) throw coded(new Halt("Skydive is at its limit for this ChatGPT account now (HTTP 429): try again later."), "model_rate_limited", "skydive", { status })
    if (status === 403 || status === 404) throw coded(new Halt(`Skydive is not open to this ChatGPT account, or not where this computer is (HTTP ${status}).`), "model_refused", "skydive", { status })
    throw coded(new Halt(`Skydive answered HTTP ${status}.`), status >= 500 ? "model_unavailable" : "model_error", "skydive", { status })
  }
  const body = (await response.json().catch(() => undefined)) as { session?: { id?: unknown }; transport?: { sdp?: unknown } } | undefined
  const [id, sdp] = [body?.session?.id, body?.transport?.sdp]
  if (typeof id !== "string" || typeof sdp !== "string") throw coded(new Halt("Skydive's answer could not be read."), "model_output_unreadable", "skydive")
  return { id, sdp }
}

export interface SessionOptions {
  /** The phone's screen now, a JPEG or PNG. */
  source: () => Promise<Uint8Array>
  signIn: CodexSignIn
  /** How the session goes, a line at a time, for server.log: states, kinds of message, counts. Never what was said or shown. */
  log?: (line: string) => void
  /** Skydive listens (and its voice is played, should it speak): `hear` connects a microphone and a speaker. */
  voice?: boolean
  /** How long a voice session goes on with no sound from a page, in ms: once one was there and went, and when none ever came (tests give their own). */
  patience?: { gone: number; none: number }
  /** Tests give their own in place of the service, which may then be on this computer (`local`). */
  post?: (offer: string, signIn: CodexSignIn, log?: (line: string) => void, stop?: AbortSignal) => Promise<Answer>
  local?: boolean
}

export class Session implements Media {
  size?: readonly [number, number]
  original?: readonly [number, number]
  readonly frames: Sent[] = []
  over = false
  error?: string
  private pc: RTCPeerConnection
  private track = new MediaStreamTrack({ kind: "video" })
  private channel?: RTCDataChannel
  private expected?: string
  private isReady = false
  private sent = false
  /** Aborted when the session fails: a request to open it still on its way is let go. */
  private stopped = new AbortController()
  /** Called when the session is ready, a first frame was sent, something came down, or it ended. */
  private wake: (() => void)[] = []
  private queue: SessionEvent[] = []
  private batches: number[] = []
  private keyWanted = false
  private pumping?: Promise<void>
  /** The kinds of message that came down, each said once in the log. */
  private kinds = new Set<string>()
  private log: (line: string) => void
  /** A voice session: the person's voice on its way to Skydive, and the browser it comes from. */
  private mic?: MediaStreamTrack
  private link?: VoiceLink
  hear?: (offer: string) => Promise<string>
  /** When the page's microphone was last heard (ms of this program's clock): a page that is there sends sound all the time, silence too. */
  private heardAt?: number
  /** The page whose sound went up last: a page loaded again goes on from where the one before left off. */
  private speaking?: VoiceLink
  /** Packets of sound passed on: the page's up to Skydive, Skydive's down to the page. */
  private voiceUp = 0
  private voiceDown = 0

  constructor(private options: SessionOptions) {
    this.log = options.log ?? (() => {})
    const feedback = [useNACK(), usePLI(), useREMB()]
    const h264 = (payloadType: number, profile: string) => new RTCRtpCodecParameters({ mimeType: "video/H264", clockRate: 90_000, payloadType, rtcpFeedback: feedback, parameters: `level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=${profile}` })
    this.pc = new RTCPeerConnection({
      iceServers: [],
      iceUseDefaultStunServer: false,
      bundlePolicy: "max-bundle",
      codecs: { audio: [OPUS()], video: [h264(96, "42e01f"), h264(98, "42001f")] },
      headerExtensions: { audio: [useSdesMid()], video: [useSdesMid(), useAbsSendTime()] },
    })
    this.pc.connectionStateChange.subscribe((state) => {
      this.log(`connection ${state}`)
      if (state === "failed" || state === "closed" || state === "disconnected") this.fail("Connection ended.")
    })
    this.pc.iceConnectionStateChange.subscribe((state) => this.log(`ice ${state}`))
    this.pc.onDataChannel.subscribe((channel) => this.watch(channel))
    // What Skydive says aloud comes on the audio line: passed on to the browser of a voice session, else dropped.
    if (options.voice) {
      this.mic = new MediaStreamTrack({ kind: "audio" })
      this.pc.addTransceiver(this.mic, { direction: "sendrecv" })
      this.pc.onTrack.subscribe((track) => {
        if (track.kind !== "audio") return
        track.onReceiveRtp.subscribe((rtp) => {
          if (!this.voiceDown++) this.log("Skydive's voice is coming")
          this.link?.play(rtp)
        })
      })
      this.hear = async (offer) => {
        const link: VoiceLink = new VoiceLink(
          (rtp) => {
            if (this.link !== link) return
            this.heardAt = performance.now()
            if (!this.isReady || this.over) return
            // Skydive hears one voice: the sound of a new page continues the old one's numbering and clock.
            if (this.speaking && this.speaking !== link) this.mic!.notifySourceChanged(rtp.header, { timestampStep: 960 })
            if (this.speaking !== link) this.log("the page's sound goes to Skydive")
            this.speaking = link
            this.voiceUp++
            this.mic!.writeRtp(rtp)
          },
          (up) => this.link === link && this.log(up ? "the page's microphone and speaker are connected" : "the page's connection ended"),
        )
        const before = this.link
        this.link = link
        await before?.close()
        return link.answer(offer)
      }
    } else this.pc.addTransceiver("audio", { direction: "sendrecv" })
    const video = this.pc.addTransceiver(this.track, { direction: "sendonly" })
    video.sender.onKeyFrameRequest.subscribe(() => {
      if (!this.keyWanted) this.log("a key frame was asked for")
      this.keyWanted = true
    })
    this.watch(this.pc.createDataChannel("oai-events"))
  }

  private woke() {
    for (const done of this.wake.splice(0)) done()
  }

  fail(why: string): void {
    if (this.over) return
    this.error = why
    this.over = true
    this.stopped.abort()
    this.woke()
  }

  private watch(channel: RTCDataChannel) {
    channel.stateChanged.subscribe((state) => this.log(`channel ${channel.label} ${state}`))
    channel.onMessage.subscribe((raw) => {
      if (this.over) return
      try {
        const o = JSON.parse(String(raw)) as Record<string, any>
        const tag = o.type
        if (typeof tag === "string" && !this.kinds.has(tag) && this.kinds.size < 40) {
          this.kinds.add(tag)
          // An error's code says what the service refused; nothing else of a message is logged.
          this.log(`message ${tag.slice(0, 60)}${tag === "error" && typeof o.error?.code === "string" ? ` (${o.error.code.slice(0, 60)})` : ""}`)
        }
        if (tag === "session.created") {
          if (!this.expected || o.session?.id !== this.expected) return this.fail("Session mismatch.")
          this.channel = channel
          this.isReady = true
          return this.woke()
        }
        if (tag === "error" || tag === "session.closed") return this.fail(ended(o.error?.code))
        if (!this.isReady || channel !== this.channel) return
        if (tag === "computer.commands") {
          const batch = o.batch_seq
          if (Number.isInteger(batch)) {
            if (this.batches.includes(batch)) return
            this.batches.push(batch)
            if (this.batches.length > 512) this.batches.shift()
          }
          for (const update of o.updates ?? []) {
            if (update?.op === "ready" && update.command && typeof update.command === "object") this.put({ type: "cmd", command: update.command, ntp: Number.isInteger(update.input_video_capture_ntp_ms) ? update.input_video_capture_ntp_ms : undefined })
          }
        } else if (tag === "input.accepted") this.put({ type: "accepted" })
        // The service checks some actions before it lets them be made: the session waits for it, as Codex's does.
        else if (tag === "computer.safety.started") {
          this.log("safety check started")
          this.put({ type: "safety", checking: true })
        } else if (tag === "computer.safety.finished") {
          // How it came out is said: a word from the service's short list, and the names of the fields, nothing else.
          const outcome = [o.outcome, o.result, o.status, o.decision, o.safety?.outcome].find((word) => typeof word === "string" && /^[a-z_]{1,40}$/.test(word))
          this.log(`safety check done${outcome ? `: ${outcome}` : ""} (fields: ${Object.keys(o).slice(0, 12).map((key) => key.slice(0, 30)).join(", ")})`)
          this.put({ type: "safety", checking: false, ...(outcome ? { outcome } : {}) })
        } else if (typeof tag === "string" && (tag.includes("safety") || tag.includes("guardian"))) this.fail("Skydive stopped for a safety check: look at the phone.")
      } catch {
        this.fail("Skydive sent something that could not be read: stopped.")
      }
    })
  }

  private put(event: SessionEvent) {
    // Skydive goes on sending while the phone is busy with one action. What piled up was decided on screens long
    // past: it is dropped whole, and said, so that no half of a gesture is taken for one.
    if (this.queue.length >= 96) {
      this.queue.length = 0
      this.queue.push({ type: "lost" })
      this.log("more commands waited than are kept: dropped")
    }
    this.queue.push(event)
    this.woke()
  }

  /** Until `test` holds; a Halt when the session ended first, or `ms` went by. */
  private async until(test: () => boolean, ms: number): Promise<void> {
    const deadline = Date.now() + ms
    while (!test() && !this.over && Date.now() < deadline) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, Math.max(0, deadline - Date.now()))
        this.wake.push(() => (clearTimeout(timer), done()))
      })
    }
    if (this.over) throw new Halt(this.error ?? "Session closed.")
    if (!test()) throw new Halt("Skydive did not answer in time.")
  }

  async next(ms: number): Promise<SessionEvent | undefined> {
    if (!this.queue.length && !this.over) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, ms)
        this.wake.push(() => (clearTimeout(timer), done()))
      })
    }
    return this.queue.shift()
  }

  async open(): Promise<void> {
    const offer = await this.pc.createOffer()
    // The offer goes out as it is made, before any address of this computer is in it.
    if (offer.sdp.includes("a=candidate:")) throw new Halt("Local media check failed.")
    await this.pc.setLocalDescription(offer)
    this.log(`offer sent, with the ${this.options.signIn.from === "manina" ? "sign-in of Manina's" : "Codex CLI's sign-in"}`)
    const answer = await (this.options.post ?? post)(offer.sdp, this.options.signIn, this.log, this.stopped.signal)
    this.expected = answer.id
    this.log(`answered, ${answer.sdp.split("a=candidate:").length - 1} addresses`)
    for (const line of answer.sdp.split(/\r?\n/)) {
      if (line.startsWith("a=candidate:") && !this.options.local && !publicAddress(line.split(" ")[4] ?? "")) throw new Halt("Remote media check failed.")
    }
    await this.pc.setRemoteDescription({ type: "answer", sdp: answer.sdp })
    this.pumping = this.pump()
    await this.until(() => this.isReady, 11_000)
    await this.until(() => this.sent, 4000)
  }

  /** The screen, FPS times a second, from when the session is ready until it is over. */
  private async pump(): Promise<void> {
    try {
      await this.until(() => this.isReady, 60_000)
    } catch {
      return
    }
    let encoder: Encoder | undefined
    let sequence = Math.floor(Math.random() * 0x10000)
    let tick = performance.now()
    const began = tick
    for (let count = 0; !this.over; count++) {
      await Bun.sleep(Math.max(0, tick - performance.now()))
      tick = Math.max(performance.now(), tick) + 1000 / FPS
      // A voice session nobody speaks to ends: else the screen would go on being sent, and the phone kept, for good.
      // The page is told from its sound, which stops with it at once; its connection is seen to end only much later.
      if (this.mic) {
        const patience = this.options.patience ?? PATIENCE
        const quiet = performance.now() - (this.heardAt ?? began)
        if (quiet > (this.heardAt === undefined ? patience.none : patience.gone)) {
          return this.fail(this.heardAt === undefined ? "No page connected a microphone, so the voice session ended." : "The page with the microphone was closed, so the voice session ended.")
        }
      }
      try {
        const picture = await this.options.source()
        if (this.over) return
        const { width, height } = await new Bun.Image(picture).metadata()
        if (this.original && (this.original[0] !== width || this.original[1] !== height)) throw new Error("turned")
        this.original = [width, height]
        encoder ??= await Encoder.open(...videoSize(width, height))
        this.size = [encoder.width, encoder.height]
        const [at, monotonic] = [Date.now(), performance.now()]
        const payloads = packets(await encoder.encode(picture, this.keyWanted), timingSei(at, monotonic))
        this.keyWanted = false
        for (const [i, payload] of payloads.entries()) {
          sequence = (sequence + 1) & 0xffff
          const header = new RtpHeader({ payloadType: 96, sequenceNumber: sequence, timestamp: (count * (90_000 / FPS)) >>> 0, marker: i === payloads.length - 1 })
          this.track.writeRtp(new RtpPacket(header, Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)))
        }
        this.frames.push({ at: at / 1000, picture })
        if (this.frames.length > FPS * 4) this.frames.shift()
        if (!this.sent) {
          this.sent = true
          this.log(`video ${encoder.width} x ${encoder.height} of a ${width} x ${height} screen, first frame ${payloads.reduce((n, payload) => n + payload.length, 0)} bytes`)
          this.woke()
        }
        if (count > 0 && count % (FPS * 30) === 0) this.log(`${count} frames sent${this.mic ? `; sound: ${this.voiceUp} packets up, ${this.voiceDown} down` : ""}`)
      } catch (error) {
        // The phone's own words when it said why (mirroring ended, the stream stopped): they say what to do.
        return this.fail(codeOf(error) && error instanceof Error ? error.message : "The phone's screen was lost, or it turned.")
      }
    }
  }

  text(text: string): void {
    this.channel?.send(JSON.stringify({ type: "input.text.append", event_id: "evt_" + crypto.randomUUID().replaceAll("-", ""), source: "typed", text }))
  }

  async close(): Promise<void> {
    this.over = true
    this.woke()
    await this.pumping?.catch(() => {})
    await this.link?.close()
    this.mic?.stop()
    this.track.stop()
    await this.pc.close().catch(() => {})
    this.frames.length = 0
  }
}

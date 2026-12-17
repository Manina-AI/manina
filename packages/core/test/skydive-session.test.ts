import { expect, test } from "bun:test"
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket, useAbsSendTime, useNACK, usePLI, useREMB, useSdesMid, type RTCDataChannel } from "werift"
import { NTP_EPOCH } from "../src/skydive/codec.ts"
import { Session } from "../src/skydive/session.ts"
import { png } from "./png.ts"

const opus = () => new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48_000, channels: 2, payloadType: 111 })
const sound = (n: number) => new RtpPacket(new RtpHeader({ payloadType: 111, sequenceNumber: n & 0xffff, timestamp: n * 960 }), Buffer.alloc(40, 7))

/** The service's side of a session, on this computer: it answers the offer, says the session is made, and keeps what comes. */
function service() {
  const pc = new RTCPeerConnection({
    iceServers: [],
    iceUseDefaultStunServer: false,
    bundlePolicy: "max-bundle",
    codecs: { audio: [opus()], video: [new RTCRtpCodecParameters({ mimeType: "video/H264", clockRate: 90_000, payloadType: 96, rtcpFeedback: [useNACK(), usePLI(), useREMB()], parameters: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f" })] },
    headerExtensions: { audio: [useSdesMid()], video: [useSdesMid(), useAbsSendTime()] },
  })
  const got = { units: [] as number[], times: [] as number[], texts: [] as string[], heard: [] as number[] }
  const voice = new MediaStreamTrack({ kind: "audio" })
  pc.addTransceiver(voice, { direction: "sendrecv" })
  pc.onTrack.subscribe((track) => {
    track.onReceiveRtp.subscribe((packet) => {
      if (track.kind === "audio") return void got.heard.push(packet.header.sequenceNumber)
      const unit = packet.payload
      const type = unit[0]! & 0x1f
      // A fragment's first packet says which unit it is of.
      if (type === 28) return void (unit[1]! & 0x80 && got.units.push(unit[1]! & 0x1f))
      got.units.push(type)
      if (type === 6) {
        const plain: number[] = []
        for (let i = 0; i < unit.length; i++) if (!(i >= 2 && unit[i] === 3 && unit[i - 1] === 0 && unit[i - 2] === 0)) plain.push(unit[i]!)
        got.times.push(Number((new DataView(Uint8Array.from(plain).buffer).getBigUint64(19) * 1000n) >> 32n))
      }
    })
  })
  let channel: RTCDataChannel | undefined
  pc.onDataChannel.subscribe((opened) => {
    channel = opened
    opened.onMessage.subscribe((raw) => void got.texts.push(JSON.parse(String(raw)).text))
  })
  const say = async (message: object) => {
    while (channel?.readyState !== "open") await Bun.sleep(10)
    channel.send(JSON.stringify(message))
  }
  const post = async (offer: string) => {
    await pc.setRemoteDescription({ type: "offer", sdp: offer })
    await pc.setLocalDescription(await pc.createAnswer())
    for (let n = 0; n < 40 && pc.iceGatheringState !== "complete"; n++) await Bun.sleep(25)
    void say({ type: "session.created", session: { id: "sess_test" } })
    return { id: "sess_test", sdp: pc.localDescription!.sdp }
  }
  return { pc, got, post, say, voice }
}

test("a session sends the screen as H.264 with each frame's time, takes commands and text, passes a voice both ways (a page loaded again going on as one voice), and ends when the page goes", async () => {
  const there = service()
  const screen = png(360, 780, (x, y) => (x + y) & 255)
  const session = new Session({ source: async () => screen, signIn: { token: "t", account: "a", from: "manina" }, post: there.post, local: true, voice: true, patience: { gone: 300, none: 20_000 } })
  await session.open()
  expect(session.original).toEqual([360, 780])
  expect(session.size).toEqual([360, 780])
  for (let n = 0; n < 100 && there.got.times.length < 3; n++) await Bun.sleep(20)
  // Parameter sets, the frame's time, then the key frame; and the time is the one kept with the frame here.
  expect(there.got.units.slice(0, 4)).toEqual([7, 8, 6, 5])
  const first = there.got.times[0]!
  expect(session.frames.some((frame) => Math.abs((frame.at + NTP_EPOCH) * 1000 - first) < 2)).toBe(true)

  session.text("Open Settings")
  await there.say({ type: "computer.commands", batch_seq: 1, updates: [{ op: "ready", command: { type: "computer.click", x: 5, y: 6 }, input_video_capture_ntp_ms: first }] })
  // The same batch sent twice is taken once.
  await there.say({ type: "computer.commands", batch_seq: 1, updates: [{ op: "ready", command: { type: "computer.click", x: 5, y: 6 }, input_video_capture_ntp_ms: first }] })
  expect(await session.next(2000)).toEqual({ type: "cmd", command: { type: "computer.click", x: 5, y: 6 }, ntp: first })
  expect(await session.next(200)).toBeUndefined()
  expect(there.got.texts).toEqual(["Open Settings"])
  // A safety check on an action is waited for, as Codex does, not taken as the end.
  await there.say({ type: "computer.safety.started" })
  expect(await session.next(2000)).toEqual({ type: "safety", checking: true })
  await there.say({ type: "computer.safety.finished", outcome: "allowed" })
  expect(await session.next(2000)).toEqual({ type: "safety", checking: false, outcome: "allowed" })
  expect(session.over).toBe(false)

  // The page's side: a microphone and a speaker, as a browser offers them.
  const page = async () => {
    const browser = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, codecs: { audio: [opus()], video: [] } })
    const mic = new MediaStreamTrack({ kind: "audio" })
    browser.addTransceiver(mic, { direction: "sendrecv" })
    let played = 0
    browser.onTrack.subscribe((track) => track.onReceiveRtp.subscribe(() => void played++))
    await browser.setLocalDescription(await browser.createOffer())
    for (let n = 0; n < 40 && browser.iceGatheringState !== "complete"; n++) await Bun.sleep(25)
    await browser.setRemoteDescription({ type: "answer", sdp: await session.hear!(browser.localDescription!.sdp) })
    return { browser, mic, played: () => played }
  }
  const talk = async (one: Awaited<ReturnType<typeof page>>, from: number) => {
    const heard = there.got.heard.length
    for (let n = 0; n < 150 && (there.got.heard.length < heard + 5 || one.played() < 5); n++) {
      one.mic.writeRtp(sound(from + n))
      there.voice.writeRtp(sound(from + n))
      await Bun.sleep(20)
    }
    expect(there.got.heard.length).toBeGreaterThanOrEqual(heard + 5)
    expect(one.played()).toBeGreaterThanOrEqual(5)
  }
  const opened = await page()
  await talk(opened, 0)
  // Loaded again: a new connection, its own numbering; Skydive hears it go on from where the first left off.
  const again = await page()
  await opened.browser.close()
  await talk(again, 40_000)
  const steps = there.got.heard.slice(1).map((seq, i) => (seq - there.got.heard[i]! + 0x10000) % 0x10000)
  expect(Math.max(...steps)).toBeLessThan(20)

  // The page is closed: the session does not go on sending the screen to nobody.
  expect(session.over).toBe(false)
  await again.browser.close()
  for (let n = 0; n < 250 && !session.over; n++) await Bun.sleep(20)
  expect(session.error).toBe("The page with the microphone was closed, so the voice session ended.")

  await session.close()
  await there.pc.close()
}, 30_000)

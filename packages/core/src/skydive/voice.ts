// A person's microphone and speaker in a voice session: a browser on this computer (the page) opens a WebRTC
// connection of its own to the server, which passes the sound on between it and Skydive as it comes, packet by
// packet. Nothing is decoded here, and the browser does what it does for any call: echo cancelled, sound paced.

import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket } from "werift"

export const OPUS = () => new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48_000, channels: 2, payloadType: 111 })

/** A packet of sound as it is passed on: what it carries and when, and nothing of the connection it came over. */
export function passedOn(rtp: RtpPacket): RtpPacket {
  return new RtpPacket(new RtpHeader({ payloadType: rtp.header.payloadType, sequenceNumber: rtp.header.sequenceNumber, timestamp: rtp.header.timestamp, marker: rtp.header.marker }), rtp.payload)
}

export class VoiceLink {
  private pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, codecs: { audio: [OPUS()], video: [] } })
  /** What Skydive says, on its way to the browser. */
  private out = new MediaStreamTrack({ kind: "audio" })

  /** `said`: called with each packet of the person's voice; `linked`: with whether the browser is connected, as that changes. */
  constructor(said: (rtp: RtpPacket) => void, linked: (up: boolean) => void = () => {}) {
    this.pc.connectionStateChange.subscribe((state) => {
      if (state === "connected") linked(true)
      else if (state === "failed" || state === "closed" || state === "disconnected") linked(false)
    })
    this.pc.addTransceiver(this.out, { direction: "sendrecv" })
    this.pc.onTrack.subscribe((track) => {
      if (track.kind === "audio") track.onReceiveRtp.subscribe((rtp) => said(passedOn(rtp)))
    })
  }

  /** The browser's offer (with its addresses in it) answered, with this computer's addresses in the answer. */
  async answer(offer: string): Promise<string> {
    await this.pc.setRemoteDescription({ type: "offer", sdp: offer })
    await this.pc.setLocalDescription(await this.pc.createAnswer())
    for (let n = 0; n < 40 && this.pc.iceGatheringState !== "complete"; n++) await Bun.sleep(25)
    return this.pc.localDescription!.sdp
  }

  /** A packet of Skydive's voice, for the browser to play. */
  play(rtp: RtpPacket): void {
    this.out.writeRtp(passedOn(rtp))
  }

  async close(): Promise<void> {
    this.out.stop()
    await this.pc.close().catch(() => {})
  }
}

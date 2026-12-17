import type { Api } from "./api.ts"

/** One local audio call. Muting leaves the track running so the server still hears silence. */
export class Voice {
  private pc = new RTCPeerConnection({ iceServers: [] })
  private speaker = new Audio()
  private mic?: MediaStream

  async open() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    this.mic = stream
    if (this.pc.signalingState === "closed") return this.close()
    for (const track of stream.getTracks()) this.pc.addTrack(track, stream)
  }

  mute(muted: boolean) {
    for (const track of this.mic?.getTracks() ?? []) track.enabled = !muted
  }

  async connect(api: Api, path: string, ready: () => void, failed: () => void) {
    const pc = this.pc
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") ready()
      if (pc.connectionState === "failed") failed()
    }
    pc.ontrack = ({ track }) => {
      this.speaker.srcObject = new MediaStream([track])
      void this.speaker.play().catch(failed)
    }
    await pc.setLocalDescription(await pc.createOffer())
    // The server takes a single offer with all of the local candidates.
    for (let n = 0; n < 50 && pc.iceGatheringState !== "complete"; n++) await new Promise((done) => setTimeout(done, 50))
    if (pc.signalingState === "closed") return
    const { sdp } = await api.post<{ sdp: string }>(path + "/audio", { sdp: pc.localDescription!.sdp })
    await pc.setRemoteDescription({ type: "answer", sdp })
  }

  close() {
    this.pc.close()
    this.speaker.srcObject = null
    // Release the hardware only when the call ends, including cancellation during the permission prompt.
    for (const track of this.mic?.getTracks() ?? []) track.stop()
  }
}

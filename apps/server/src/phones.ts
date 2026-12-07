import { androidDevices, closeAndroid, closeSimulators, coded, openSimulator, simulators, IPhone, iphoneHost, iphonePaired, InputError, makeShot, meterOf, openAndroid, span, stat, type Brain, type Device, type DeviceInfo, type DirectDevice, type FailureCode, type IPhoneStatus, type Locator, type Missing } from "@manina/core"

/** Whether this computer can hold an iPhone, and one has paired with it. */
const hostsIphone = () => iphoneHost() !== undefined && iphonePaired()

/**
 * A --phone value as its kind and id. A phone reached over Wi-Fi has a serial with a colon in it
 * (192.168.1.5:5555): everything after the first colon is the id.
 */
export function phoneSpec(spec: string): [kind: string, id: string] {
  const at = spec.indexOf(":")
  return at < 0 ? [spec, ""] : [spec.slice(0, at), spec.slice(at + 1)]
}

/** More than one phone is reachable and none was named: a place on one phone's picture is never tried on another. */
export class SeveralError extends Error {
  constructor(phones: string[]) {
    super(`several phones: say which with --phone (${phones.join(", ")})`)
    coded(this, "several_phones", "phones.pick")
  }
}

/** The phone cannot be used yet, and why, as a kind. */
export class NotReadyError extends Error {
  constructor(why: FailureCode, message: string) {
    super(message)
    coded(this, why, "phones.ready")
  }
}

/** What an iPhone still lacked, as a kind. */
export function missing(s: IPhoneStatus): Missing {
  if (s.bluetooth !== "powered on") return s.bluetooth === "permission denied" ? "bluetooth_permission" : "bluetooth_off"
  if (!s.paired) return "not_paired"
  if (!s.keyboard) return s.stage.startsWith("turned away") ? "other_device" : "bluetooth_not_connected"
  if (!s.mirroring) return "not_mirroring"
  return "none"
}

/**
 * Follows the iPhone for the usage stats, from its status: its two links (the mirroring, and Bluetooth as its
 * keyboard and pointer) coming up and going down, and how a pairing ends. Nothing of the status is sent but kinds.
 */
export class IPhoneWatch {
  /** When each link came up; absent while it is down. */
  private up: { mirroring?: number; bluetooth?: number } = {}
  private seen = { mirroring: false, bluetooth: false }
  private pairing?: number
  private timer?: ReturnType<typeof setInterval>
  private stopped = false

  constructor(private status: () => IPhoneStatus, private now: () => number = Date.now) {}

  start(): void {
    this.timer ??= setInterval(() => this.check(), 1000)
    this.timer.unref?.()
  }

  /**
   * Stopped with the server: each link still up has lasted until now, and is said to have ended so (that it
   * goes down then is the server's doing, not lost).
   */
  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
    if (this.stopped) return
    this.stopped = true
    const now = this.now()
    for (const link of ["mirroring", "bluetooth"] as const) {
      const since = this.up[link]
      if (since === undefined) continue
      stat("iphone_disconnected", { link, lasted: span(now - since), ended: "server_stopped" })
      this.up[link] = undefined
    }
  }

  /** Pairing was opened. Opened again while it is open, it is the same pairing: one start, one end, timed from the first. */
  paired(): void {
    if (this.pairing !== undefined) return
    this.pairing = this.now()
    stat("pairing_started", {})
  }

  forgotten(): void {
    this.endPairing("forgotten", missing(this.status()))
  }

  private endPairing(result: "succeeded" | "timed_out" | "forgotten", lacking: Missing) {
    if (this.pairing === undefined) return
    stat("pairing_ended", { result, missing: lacking, took: span(this.now() - this.pairing) })
    this.pairing = undefined
  }

  check(): void {
    if (this.stopped) return
    const s = this.status()
    const now = this.now()
    for (const [link, on] of [["mirroring", s.mirroring], ["bluetooth", s.keyboard]] as const) {
      const since = this.up[link]
      if (on && since === undefined) {
        this.up[link] = now
        stat("iphone_connected", { link, first_since_start: !this.seen[link], while_pairing: this.pairing !== undefined })
        this.seen[link] = true
      } else if (!on && since !== undefined) {
        stat("iphone_disconnected", { link, lasted: span(now - since), ended: "lost" })
        this.up[link] = undefined
      }
    }
    if (s.paired && s.keyboard && s.mirroring) this.endPairing("succeeded", "none")
    else if (s.pairingSeconds === 0) this.endPairing("timed_out", missing(s))
  }
}

/**
 * How an iPhone finds apps' icons and back arrows: by whichever provider looks at the screen; the model is asked
 * exactly as before. The lookup belongs to the run that holds the phone when it starts, and is counted for that run
 * when the model is asked, if it still holds the phone then; otherwise for none.
 */
export function locator(phone: Device, resolveBrain: () => Brain | Promise<Brain>): Locator {
  return async (frame, text) => {
    const meter = meterOf(phone)
    const shot = await makeShot(frame)
    const actor = (await resolveBrain()).actor
    if (meter && meterOf(phone) === meter) meter.call()
    const hit = await actor.locate({ shot, text })
    if (!hit.on_screen || hit.present_prob < 0.5) return undefined
    return [Math.round((hit.point.x / shot.width) * 1000), Math.round((hit.point.y / shot.height) * 1000)]
  }
}

/** The phones this server reaches: Android phones over adb, and the iPhone it holds where this computer can host one. */
export class Phones {
  private held?: IPhone
  private watch?: IPhoneWatch

  constructor(private resolveBrain: () => Brain | Promise<Brain>) {}

  /** The iPhone, started when first wanted: its Bluetooth and its AirPlay receiver stay up with the server. */
  iphone(): IPhone {
    if (!this.held) {
      this.held = new IPhone()
      // Apps' icons and back arrows are found by whichever provider looks at the screen.
      this.held.locate = locator(this.held, () => this.resolveBrain())
      const phone = this.held
      this.watch = new IPhoneWatch(() => phone.status())
      this.watch.start()
    }
    return this.held
  }

  /** Let an iPhone pair for a few minutes. */
  pair(): IPhoneStatus {
    this.iphone().pair()
    this.watch?.paired()
    return this.iphone().status()
  }

  /** Forget the iPhone: none is let in until the next pairing. */
  forget(): IPhoneStatus {
    this.watch?.forgotten()
    this.iphone().forget()
    return this.iphone().status()
  }

  /**
   * The picture of the iPhone's screen now, for a client that only shows it; nothing unless this server already
   * holds an iPhone that is mirroring. Looking never starts one: no Bluetooth, no receiver.
   */
  async screen(): Promise<Uint8Array | undefined> {
    return this.held?.mirroredFrame()
  }

  /** Hold the iPhone from the start when one has paired: it reconnects by itself. */
  startPaired(): void {
    if (!hostsIphone()) return
    try {
      this.iphone()
    } catch (error) {
      console.error("iphone: " + (error as Error).message)
    }
  }

  async list(): Promise<{ devices: DeviceInfo[]; problems: string[] }> {
    const problems: string[] = []
    const devices = await androidDevices().catch((error) => {
      problems.push("android: " + (error as Error).message)
      return [] as DeviceInfo[]
    })
    devices.push(...(await simulators()))
    if (this.held || hostsIphone()) {
      try {
        const status = this.iphone().status()
        const state = !status.keyboard ? "not connected" : !status.mirroring ? "not mirroring" : "device"
        devices.push({ id: "iphone", platform: "iphone", name: status.model || undefined, state })
      } catch (error) {
        problems.push("iphone: " + (error as Error).message)
      }
    }
    return { devices, problems }
  }

  /**
   * Pick the phone: "android[:SERIAL]", "iphone", "simulator[:UDID]", or "" for the only Android phone, else the
   * paired iPhone, else the only booted iOS Simulator.
   */
  async pick(spec = ""): Promise<Device> {
    const [kind, id] = phoneSpec(spec)
    if (kind === "android") return openAndroid(id)
    if (kind === "iphone") return this.ready()
    if (kind === "simulator") return openSimulator(id)
    if (kind !== "") throw coded(new Error(`unknown phone "${spec}": use android[:SERIAL], iphone or simulator[:UDID]`), "no_phone", "phones.pick")
    const android = await androidDevices().catch(() => [] as DeviceInfo[])
    if (android.some((phone) => phone.state === "device")) return openAndroid("")
    if (!hostsIphone() && (await simulators()).length) return openSimulator("")
    if (!hostsIphone()) return openAndroid("")
    return this.ready()
  }

  /**
   * The phone to act on by hand, with its --phone value. With none named it is the only phone there is: between
   * several, none is guessed. The client chooses every action.
   */
  async one(spec?: string): Promise<{ phone: string; device: DirectDevice }> {
    let chosen = spec
    if (chosen === undefined) {
      const { devices, problems } = await this.list()
      const names = devices.filter((d) => d.platform !== "android" || d.state === "device").map((d) => (d.platform === "iphone" ? "iphone" : `${d.platform}:${d.id}`))
      if (names.length > 1) throw new SeveralError(names)
      if (!names.length) throw coded(new InputError(["no phone available: see `manina devices` and connect a phone", ...problems].join("; ")), "no_phone", "phones.pick")
      chosen = names[0]!
    }
    if (chosen === "iphone") {
      if (!this.held && !hostsIphone()) throw new NotReadyError("not_paired", "no paired iPhone: see `manina devices`")
      return { phone: chosen, device: this.ready().unaided() }
    }
    const kind = phoneSpec(chosen)[0]
    if (kind !== "android" && kind !== "simulator") throw coded(new InputError(`unknown phone "${chosen}": use android[:SERIAL], iphone or simulator[:UDID]`), "no_phone", "phones.pick")
    const device = await this.pick(chosen)
    return { phone: device.id.replace(/^(android|simulator)-/, `${kind}:`), device }
  }

  private ready(): IPhone {
    const phone = this.iphone()
    const status = phone.status()
    if (!status.paired) throw new NotReadyError("not_paired", "no iPhone has paired with this Mac: run `manina iphone pair`")
    if (!status.keyboard) throw new NotReadyError("bluetooth_not_connected", `the iPhone is not connected over Bluetooth (${status.stage}): unlock it near this Mac, or see \`manina iphone status\``)
    if (!status.mirroring) throw new NotReadyError("not_mirroring", "the iPhone is not mirroring: in Control Centre, choose Screen Mirroring > Manina")
    // Whether the keyboard reaches the phone that mirrors is checked once the phone is held (Runs.hold): the
    // check moves the pointer, which nothing else may do meanwhile.
    return phone
  }

  async stop(): Promise<void> {
    this.watch?.stop()
    await Promise.all([this.held?.stop(), closeAndroid(), closeSimulators()])
  }
}

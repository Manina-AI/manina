import { androidDevices, IPhone, iphoneHost, iphonePaired, InputError, makeShot, openAndroid, type Brain, type Device, type DeviceInfo } from "@manina/core"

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
  }
}

/** The phones this server reaches: Android phones over adb, and the iPhone it holds where this computer can host one. */
export class Phones {
  private held?: IPhone

  constructor(private resolveBrain: () => Brain | Promise<Brain>) {}

  /** The iPhone, started when first wanted: its Bluetooth and its AirPlay receiver stay up with the server. */
  iphone(): IPhone {
    if (!this.held) {
      this.held = new IPhone()
      // Apps' icons and back arrows are found by whichever provider looks at the screen.
      this.held.locate = async (frame, text) => {
        const shot = await makeShot(frame)
        const hit = await (await this.resolveBrain()).actor.locate({ shot, text })
        if (!hit.on_screen || hit.present_prob < 0.5) return undefined
        return [Math.round((hit.point.x / shot.width) * 1000), Math.round((hit.point.y / shot.height) * 1000)]
      }
    }
    return this.held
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

  /** Pick the phone: "android[:SERIAL]", "iphone", or "" for the only Android phone, else the paired iPhone. */
  async pick(spec = ""): Promise<Device> {
    const [kind, id] = phoneSpec(spec)
    if (kind === "android") return openAndroid(id)
    if (kind === "iphone") return this.ready()
    if (kind !== "") throw new Error(`unknown phone "${spec}": use android[:SERIAL] or iphone`)
    const android = await androidDevices().catch(() => [] as DeviceInfo[])
    if (android.some((phone) => phone.state === "device") || !hostsIphone()) return openAndroid("")
    return this.ready()
  }

  /**
   * The phone to act on by hand, with its --phone value. With none named it is the only phone there is: between
   * several, none is guessed. No model looks anything up on it (an iPhone's back arrow, an app's icon).
   */
  async one(spec?: string): Promise<{ phone: string; device: Device }> {
    let chosen = spec
    if (chosen === undefined) {
      const { devices, problems } = await this.list()
      const names = devices.filter((d) => d.platform !== "android" || d.state === "device").map((d) => (d.platform === "android" ? "android:" + d.id : "iphone"))
      if (names.length > 1) throw new SeveralError(names)
      if (!names.length) throw new InputError(["no phone available: see `manina devices` and connect a phone", ...problems].join("; "))
      chosen = names[0]!
    }
    if (chosen === "iphone") {
      if (!this.held && !hostsIphone()) throw new InputError("no paired iPhone: see `manina devices`")
      return { phone: chosen, device: this.ready().unaided() }
    }
    if (phoneSpec(chosen)[0] !== "android") throw new InputError(`unknown phone "${chosen}": use android[:SERIAL] or iphone`)
    const device = await this.pick(chosen)
    return { phone: device.source === "adb" ? "android:" + device.id.replace(/^android-/, "") : chosen, device }
  }

  private ready(): IPhone {
    const phone = this.iphone()
    const status = phone.status()
    if (!status.paired) throw new Error("no iPhone has paired with this Mac: run `manina iphone pair`")
    if (!status.keyboard) throw new Error(`the iPhone is not connected over Bluetooth (${status.stage}): unlock it near this Mac, or see \`manina iphone status\``)
    if (!status.mirroring) throw new Error("the iPhone is not mirroring: in Control Centre, choose Screen Mirroring > Manina")
    return phone
  }

  async stop(): Promise<void> {
    await this.held?.stop()
  }
}

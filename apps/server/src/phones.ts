import { androidDevices, IPhone, iphonePaired, makeShot, OTHER_DEVICE, openAndroid, type Brain, type Device, type DeviceInfo } from "@manina/core"

/** The phones this server reaches: Android phones over adb, and on a Mac the iPhone it holds. */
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

  /** Hold the iPhone from the start when one has paired: it reconnects by itself. */
  startPaired(): void {
    if (process.platform !== "darwin" || !iphonePaired()) return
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
    if (this.held || (process.platform === "darwin" && iphonePaired())) {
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
    const [kind, id = ""] = spec.split(":", 2)
    if (kind === "android") return openAndroid(id)
    if (kind === "iphone") return this.ready()
    if (kind !== "") throw new Error(`unknown phone "${spec}": use android[:SERIAL] or iphone`)
    const android = await androidDevices().catch(() => [] as DeviceInfo[])
    if (android.some((phone) => phone.state === "device") || process.platform !== "darwin" || !iphonePaired()) return openAndroid("")
    return this.ready()
  }

  private async ready(): Promise<IPhone> {
    const phone = this.iphone()
    const status = phone.status()
    if (!status.paired) throw new Error("no iPhone has paired with this Mac: run `manina iphone pair`")
    if (!status.keyboard) throw new Error(`the iPhone is not connected over Bluetooth (${status.stage}): unlock it near this Mac, or see \`manina iphone status\``)
    if (!status.mirroring) throw new Error("the iPhone is not mirroring: in Control Centre, choose Screen Mirroring > Manina")
    // the keyboard may be on another device than the phone that mirrors: nothing is tapped before it is checked
    if (!(await phone.verify())) throw new Error(OTHER_DEVICE)
    return phone
  }

  async stop(): Promise<void> {
    await this.held?.stop()
  }
}

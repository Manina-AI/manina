import { androidDevices, openAndroid } from "./android.ts"
import type { Device, DeviceInfo } from "./types.ts"

/** The phones this computer reaches, and what stopped it from looking. */
export async function listDevices(signal?: AbortSignal): Promise<{ devices: DeviceInfo[]; problems: string[] }> {
  const problems: string[] = []
  const devices = await androidDevices(undefined, signal).catch((error) => {
    problems.push("android: " + (error as Error).message)
    return [] as DeviceInfo[]
  })
  return { devices, problems }
}

/** Pick the phone: "android[:SERIAL]", or "" for the only Android phone. */
export async function pickDevice(spec = "", signal?: AbortSignal): Promise<Device> {
  const [kind, id = ""] = spec.split(":", 2)
  if (kind === "android" || kind === "") return openAndroid(id, undefined, signal)
  throw new Error(`unknown phone "${spec}": use android[:SERIAL]`)
}

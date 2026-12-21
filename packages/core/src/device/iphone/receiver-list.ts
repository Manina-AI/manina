// A USB phone with Developer Mode and pymobiledevice3 can report Control Centre's accessible buttons
// after the picture stops. No screenshot, device selection prompt or automatic choice of another phone.
export function receiverOrder(items: unknown, name: string): string | undefined {
  if (!name.trim() || !Array.isArray(items) || items.length < 3 || items.length > 16) return
  const labels: string[] = []
  const button = ", Button"
  for (const item of items) {
    const text = item?.caption
    if (typeof text !== "string" || !text.endsWith(button)) return
    const label = text.slice(0, -button.length).trim().normalize("NFC")
    if (!label || label.includes(",") || label === "Stop Mirroring") return
    labels.push(label)
  }
  // The inspector starts at the last focus, wraps around and ends on the previous item.
  const end = labels.indexOf("Dismiss context menu")
  if (end < 0 || new Set(labels.map((s) => s.toLowerCase().replace(/\s+/g, ""))).size !== labels.length) return
  const order = [...labels.slice(end + 1), ...labels.slice(0, end)]
  if (!order.includes(name.normalize("NFC"))) return
  return JSON.stringify(order)
}

export async function readOrder(udid: string, name: string, retry = true): Promise<string | undefined> {
  if (!/^(?:[0-9a-f]{8}-[0-9a-f]{16}|[0-9a-f]{40})$/i.test(udid)) return
  try {
    const child = Bun.spawn(["pymobiledevice3", "developer", "accessibility", "list-items", "--userspace", "--udid", udid], {
      stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 6500,
    })
    const [exit, text] = await Promise.all([child.exited, new Response(child.stdout).text()])
    if (exit !== 0) return
    const items = JSON.parse(text)
    const order = receiverOrder(items, name)
    // The first scan can start in Control Centre and end in the newly opened menu. Never splice the two.
    if (!order && retry && Array.isArray(items) && items.some((item) => item?.caption === "Dismiss context menu, Button")) {
      return readOrder(udid, name, false)
    }
    return order
  } catch {}
  return
}

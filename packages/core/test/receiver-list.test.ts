import { expect, test } from "bun:test"
import { receiverOrder } from "../src/device/iphone/receiver-list.ts"

const menu = (...labels: string[]) => labels.map((label) => ({ caption: label + ", Button" }))
const end = "Dismiss context menu"

test("the menu starts after Dismiss even when inspector focus wraps", () => {
  const order = receiverOrder(menu("TV", "Manina", "Manina work", end), "Manina")
  expect(order).toBeDefined()
  expect(receiverOrder(menu("Manina work", end, "TV", "Manina"), "Manina")).toBe(order)
  expect(receiverOrder(menu("Manina", "TV", "Manina work", end), "Manina")).not.toBe(order)
})

test("reject partial names, ambiguous lists, unrelated controls and an active session", () => {
  for (const items of [
    null, [], [{}], menu("Manina", end), menu("TV", "Manina work", end), menu("TV", "Manina", "Laptop"),
    menu("TV", "Manina", "MANINA", end), menu("TV", "Manina", "Stop Mirroring", end),
    [...menu("Manina", end), { caption: "TV, Button, Selected" }],
    [...menu("Manina", "TV", end), { caption: "Display, Toggle" }],
  ]) expect(receiverOrder(items, "Manina")).toBeUndefined()
})

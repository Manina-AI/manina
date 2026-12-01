#!/usr/bin/env bun
import { VERSION } from "@manina/core"

const [command] = process.argv.slice(2)
if (command === "version" || command === "--version") {
  console.log(VERSION)
} else {
  console.error("usage: manina version")
  process.exit(2)
}

# manina

English · [简体中文](README.zh-CN.md)

**opencode for phone use.** Sign in, say what you want done, and Manina does it on your phone from the terminal. No
extra hardware: log in and drive the phone directly.

<!-- Links (site, docs, demo video) are reserved and will be added at launch. -->

```sh
manina login
manina run "Open Settings and go to Wi-Fi"
```

Each step, the planner writes the plan, Manina picks the next action from the current screen, and the phone does it.
Saved intents and schedules follow your account, and schedules run in the background without a browser open.

## Phones

| Phone | How it connects | Hardware |
|---|---|---|
| Android | USB debugging over `adb` (platform-tools) | none |
| iPhone | hardware-free mode in progress; today through a paired ESP32 Agent board (`manina iphone pair`) | ESP32 Agent board for now |

Non-ASCII typing on Android needs [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard).

## Install

Release binaries and the npm package are coming with the launch. To build from source (Go 1.26+):

```sh
go build -ldflags "-X manina.ai/cli/internal/api.Version=0.1.0" -o manina ./cmd/manina
```

macOS (arm64, x86_64) and Linux (x86_64, arm64). No Windows build yet. `manina version` prints the version.

## Quick start

```sh
manina login                      # opens the sign-in page in your browser; allow this computer
manina devices
manina run "打开设置，进入 WLAN"
manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30
manina schedule install           # schedules now run in the background (launchd / systemd)
manina history
```

`--json` on any command prints JSON. `MANINA_CONFIG_DIR` moves the config (session, history, locks);
`MANINA_DEBUG=DIR` logs each step and saves the image sent to the model into DIR.

## Commands

| Command | |
|---|---|
| `login [--no-browser]`, `logout`, `whoami` | the account on this computer |
| `devices [--iphone]` | Android phones over adb; `--iphone` also lists ESP32 Agent boards |
| `run "GOAL" [--steps FILE\|-] [--phone android[:SERIAL]\|iphone[:BOARD]] [--yes] [--max-steps N] [--save NAME]` | one task; exit 0 only when it ends `done` |
| `find "WHAT" [--tap] [--phone P]` | where one thing is on the screen now; `--tap` taps it |
| `intents [list]`, `intents add NAME "GOAL" [--steps FILE] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`, `intents run NAME`, `intents rm NAME` | saved intents, shared with your account |
| `schedule [list]`, `schedule install\|uninstall`, `schedule run` | schedules from this computer |
| `history [list]`, `history show ID\|latest`, `history export [--output FILE]` | runs, kept on this computer only |
| `iphone ...` | every esp32agent command (pair, screenshot, io, net, ...) except `upgrade` |

A run ends as `done`, `needs` (Manina handed a step back: unsure, or the phone can't do it; in a terminal you are asked
instead), `error`, `stopped` (Ctrl-C) or `max_steps`. One run at a time per phone: a second one is refused.

## Limits

- `--max-steps` defaults to **100**: tasks take 3 to 10 steps in our tests, so 100 is 10x the longest. It only stops a
  run that goes nowhere (for example a model loop) before it spends much, and says so. `--max-steps 0` removes it.

## Sign-in

`manina login` starts a one-time server on `127.0.0.1` and opens the sign-in page. After you allow it, the page posts
the session (refresh token, the public web key, your email) to that server. The CLI keeps it in `session.json` (0600)
in the config dir and gets 1-hour ID tokens from it. `manina logout` deletes it.

## Development

Release: add a `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md), commit, then `scripts/release.sh X.Y.Z` on a Mac
(macOS needs cgo for Bluetooth). Tarballs and `SHA256SUMS` land in `dist/X.Y.Z/`.

`third_party/esp32agent` is the open-source esp32agent CLI (MIT, `cli/` of
[esp32-iphone-agent](https://github.com/onehumanbeing/esp32-iphone-agent)), copied by
`scripts/sync-esp32agent.sh [REPO] [COMMIT]` with its import paths rewritten. Don't edit it here: change it upstream
and sync. `UPSTREAM` records the commit.

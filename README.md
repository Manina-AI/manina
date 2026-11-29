# manina

English · [简体中文](README.zh-CN.md)

Private. The Manina AI command line: sign in with your manina.ai account, let Manina run tasks on your phone (Android
over adb, iPhone through an ESP32 Agent board), keep intents and schedules shared with [manina.ai/app](https://manina.ai/app),
and run schedules in the background without a browser open.

It runs the same loop as the web Playground's Run a task: the planner (`/api/playground/plan`) writes the steps, Manina
(`/api/playground/act`) picks each action from the screen, the phone does it. Calls are billed to the account like the
web app.

## Build

```sh
go build -ldflags "-X manina.ai/cli/internal/api.Version=0.1.0" -o manina ./cmd/manina
```

Release binaries: add a `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md), commit, then `scripts/release.sh X.Y.Z`
on a Mac. It builds macOS (arm64, x86_64) and Linux (x86_64, arm64) tarballs with `SHA256SUMS` into `dist/X.Y.Z/`
(macOS needs cgo for Bluetooth, so it does not run in CI). No Windows build yet. `manina version` prints the version.

Android needs `adb` (platform-tools) and USB debugging on the phone. Non-ASCII typing on Android needs
[ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard). iPhone needs a paired ESP32 Agent board (`manina iphone pair`).

## Quick start

```sh
manina login                      # opens manina.ai/cli/login; allow this computer
manina devices
manina run "打开设置，进入 WLAN"
manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30
manina schedule install           # schedules now run in the background (launchd / systemd)
manina history
```

`--env sandbox` on `login` uses the preview site and the Sandbox Worker. `--json` on any command prints JSON.
`MANINA_CONFIG_DIR` moves the config (session, history, locks); `MANINA_DEBUG=DIR` logs each step's history and saves
the image sent to the model into DIR.

## Commands

| Command | |
|---|---|
| `login [--env live\|sandbox] [--no-browser]`, `logout`, `whoami` | the account on this computer, its balance and free credit |
| `devices [--iphone]` | Android phones over adb; `--iphone` also lists ESP32 Agent boards |
| `run "GOAL" [--steps FILE\|-] [--phone android[:SERIAL]\|iphone[:BOARD]] [--yes] [--max-steps N] [--save NAME]` | one task; exit 0 only when it ends `done` |
| `find "WHAT" [--tap] [--phone P]` | where one thing is on the screen now (one Locate call, billed like the Playground's Find); `--tap` taps it |
| `intents [list]`, `intents add NAME "GOAL" [--steps FILE] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`, `intents run NAME`, `intents rm NAME` | saved intents, the same ones /app shows |
| `schedule [list]`, `schedule install\|uninstall`, `schedule run` | schedules from this computer |
| `history [list]`, `history show ID\|latest`, `history export [--output FILE]` | runs, kept on this computer only |
| `iphone ...` | every esp32agent command (pair, screenshot, io, net, ...) except `upgrade` |

A run ends as `done`, `needs` (Manina handed a step back: unsure, or the phone can't do it; in a terminal you are asked
instead), `error`, `stopped` (Ctrl-C) or `max_steps`. One run at a time per phone: a second one is refused.

iPhone specifics: Home is a flick up from the home bar; taps aim (the daemon finds the pointer and corrects); Open
searches Spotlight by the English name iOS shows (设置 → Settings) and taps the app only when Locate finds it in the
results, else it presses Esc and hands the step back (Enter would open a web search); a failed board command is
retried once; frozen mirroring is reported as such.

## Limits

- `--max-steps` defaults to **100**: tasks take 3 to 10 steps in our tests, so 100 is 10x the longest. It only stops a
  run that goes nowhere (for example a model loop) before it spends much, and says so. `--max-steps 0` removes it.

## Code reuse

`third_party/esp32agent` is the open-source esp32agent CLI (MIT, `cli/` of onehumanbeing/esp32-iphone-agent), copied
by `scripts/sync-esp32agent.sh [REPO] [COMMIT]` with its import paths rewritten. Don't edit it here: change it upstream
and sync. `UPSTREAM` records the commit. `manina iphone` is that CLI as is, and `manina run --phone iphone` drives the
board through its daemon (pairing and calibration are shared with `esp32agent`).

`internal/act` and `internal/run` port the Playground's `site/src/lib/locate/act.ts`, `adb-apps.ts` and
`site/src/scripts/playground-task.ts` (manina monorepo); keep them in step.

## Sign-in

`manina login` starts a one-time server on `127.0.0.1` and opens `/cli/login?port=&state=`. After you allow it, the
page posts the Firebase session (refresh token, the public web key, your email) to that server as a form. The CLI keeps
it in `session.json` (0600) in the config dir and gets 1-hour ID tokens from it. It calls the API Worker directly
(`api.manina.ai`), like the site's proxy. `manina logout` deletes it.

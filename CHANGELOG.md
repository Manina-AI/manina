# Changelog

## 0.1.0 · 2026-11-29 (not released yet)

First release of the Manina CLI, against the live manina.ai account.

- `manina login` signs in from the browser (manina.ai/cli/login) and keeps the session on this computer; `logout`, `whoami`
  (balance and free credit).
- `manina run "GOAL"` runs a task on an Android phone (adb) or an iPhone (ESP32 Agent board): the planner writes the
  steps, Manina picks each action from the screen. Billed to the account like the web Playground.
- `manina find "WHAT" [--tap]`: one Locate call on the current screen.
- Intents shared with manina.ai/app (`manina intents`), background schedules (`manina schedule install`, launchd /
  systemd), local history; every run is also listed in /account History.
- `manina iphone ...`: the esp32agent commands (pair, screenshot, ...), except `upgrade`.
- When the planner is out for the day or the wallet can't pay for it, the run carries on with the goal as its one step
  and stops asking the planner.
- `--yes` only goes ahead with steps the model is unsure of; a step only a person can do replans once from the
  screen, then ends as "needs" (it used to carry on as if the person had done it).
- Install: `npm i -g manina`.
- Builds: macOS (arm64, x86_64) and Linux (x86_64, arm64). No Windows build yet.

# manina

English · [简体中文](README.zh-CN.md)

**opencode for phone use.** Say what you want done, and Manina does it on your phone from the terminal. No extra
hardware: connect a model, and drive the phone directly.

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Android](https://img.shields.io/badge/Android-adb-3DDC84?logo=android&logoColor=white)](https://developer.android.com/tools/adb)
[![iPhone](https://img.shields.io/badge/iPhone-AirPlay-000000?logo=apple&logoColor=white)](#phones)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)

<!-- Links (site, docs, demo video) are reserved and will be added at launch. -->

```sh
manina auth login
manina run "Open Settings and go to Wi-Fi"
```

Each step, a planner writes the plan, an actor picks the next action from the current screen, and the phone does
it. Sign in to Manina and both are your account's; or connect models of your own with an API key.

## Phones

| Phone | From | How it connects |
|---|---|---|
| Android | macOS, Linux, Windows | USB debugging over `adb` (platform-tools) |
| iPhone | macOS | the phone mirrors its screen to the Mac over AirPlay, and the Mac is its Bluetooth keyboard and pointer |

Non-ASCII typing on Android needs [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard).

## Install

```sh
npm i -g manina
```

This needs Node.js 18 or later. You can also take an archive from
[the releases](https://github.com/Manina-AI/manina/releases) yourself: unpack it and put `manina` on your `PATH` (on a
Mac, keep `native/` beside it: that is what drives an iPhone).

From source, with [Bun](https://bun.sh) 1.4 or later:

```sh
bun install
bun run dev version            # run from source: bun run dev <command>
bun run build                  # or build the programs into dist/VERSION/
```

From source, an iPhone also needs the Mac helpers built: `native/build.sh` (Xcode Command Line Tools, and
`brew install cmake pkg-config openssl libplist`). On a Mac, `bun run build` builds them too, so it needs the same.

## Quick start

```sh
manina auth login                 # choose Manina (opens the browser) or a provider of your own
manina devices
manina run "打开设置，进入 WLAN"
manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30
manina schedule install           # schedules now run in the background (launchd / systemd)
manina history
```

`--json` on any command prints JSON. `MANINA_CONFIG_DIR` moves the config (credentials, history, intents);
`MANINA_DEBUG=DIR` saves the picture sent to the model at each step into DIR.

## Providers

`manina auth login` lists what can be connected, and `manina auth login NAME` goes straight to one. Which providers
are offered is decided in `packages/core/src/models.ts`; each built-in chat provider's models and how it is reached come from
[pi-ai](https://github.com/earendil-works/pi), and TypeSafe is defined in that file.

| Provider | Does | Connect with |
|---|---|---|
| `manina` | plans and acts, billed to your account | the sign-in page in your browser |
| `typesafe` | acts (Jev) | an API key, or `TYPESAFE_API_KEY` |
| any other provider (`openai`, `anthropic`, `google`, `deepseek`, `openrouter`, ...) | plans; acts with a model that takes pictures | an API key, or the provider's own variable (`OPENAI_API_KEY`, ...) when no key is saved |
| an API of your own | the same | `manina auth login ID --api URL --model MODEL [--vision]` |

A model is named `provider/model`. `manina models [PROVIDER]` lists them and marks the ones that take pictures.

```sh
manina auth login deepseek
manina auth login openrouter
manina auth use --actor openrouter/qwen/qwen3-vl-235b-a22b-instruct --planner deepseek/deepseek-chat
```

With nothing chosen, the actor is Manina when signed in, else TypeSafe when connected; the planner is the Manina
account's when it is the actor, else DeepSeek's when it is connected. `--planner none` plans nothing: the goal is the one
step, unless you give the steps with `--steps`. The choice is kept in `manina.json` in the config dir, where a
provider of your own is written the way opencode's config takes one:

```json
{
  "actor": "lab/qwen-vl",
  "provider": { "lab": { "api": "https://lab.example/v1", "models": { "qwen-vl": { "vision": true } } } }
}
```

An API of your own speaks OpenAI's chat completions (`api` is the root with `/chat/completions` under it), or
Anthropic's messages (`"npm": "@ai-sdk/anthropic"`, and `api` is the root with `/v1/messages` under it). A model
that answers questions about a screen the way Jev does is added with `"npm": "typesafe-system-one"` (`api` is the root
with `/systemone` under it), and is then an actor like `typesafe`. Pictures of
the screen go to the actor, and the goal goes to the planner. How well a general vision model taps depends on how well
it points at things on a picture.

Without a Manina account everything stays on this computer. Signed in, intents are the account's and each run is
also listed in its History.

A run's record is its goal, its plan and each step, with the text a step typed. It is kept in `runs.jsonl` in the
config dir. Signed in, the account's History gets the goal, the plan and what each step did, without the field of
typed text; the plan and a step's own words may still quote what was to be typed. Pictures of the screen are kept
only when `MANINA_DEBUG` names a directory for them.

## iPhone

On a Mac on the same Wi-Fi as the phone:

```sh
manina iphone pair
```

For three minutes a phone may pair, and the first one that starts mirroring becomes the only one let in:

1. On the iPhone, Settings > Bluetooth: choose **Manina** (it may show as the Mac's name) and tap Pair. The Mac's
   own prompt is confirmed for you when the terminal has Accessibility permission; otherwise click Connect.
2. Control Centre > Screen Mirroring > **Manina**.
3. Settings > Accessibility > Touch > AssistiveTouch: on, so the pointer shows.

Pairing is once. After that the phone reconnects by itself, and `manina run "..." --phone iphone` works whenever
it is mirroring. `manina iphone status` says what is missing; `manina iphone shot FILE` saves the screen;
`manina iphone forget` lets no phone in until the next `pair`.

- Taps are closed-loop: the pointer is found in the mirrored picture and the aim corrected before the click. Its
  travel was measured on an iPhone 15 Pro Max at the default tracking speed; for another phone or speed set
  `MANINA_POINTER="x0 width height"` (in pointer units).
- Open goes home with a swipe up from the home bar, brings up Spotlight with Cmd+Space, types the app's name and
  taps its icon.
- Text is typed in English, and in Chinese through the Simplified Pinyin keyboard, which has to be among the
  iPhone's keyboards: the candidate bar is read with the Mac's own text recognition and the right candidate taken.
- The phone is let in by its address on the network. When that changes, run `manina iphone pair` again and start
  mirroring.
- Pairing uses a class of CoreBluetooth that is not public, so a macOS update may need a change here.

## Commands

| Command | |
|---|---|
| `auth login [PROVIDER]`, `auth list`, `auth logout [PROVIDER]`, `auth use` | what is connected on this computer |
| `models [PROVIDER]` | the models of a provider, or of every connected one |
| `devices` | phones this computer reaches |
| `run "GOAL" [--steps FILE\|-] [--phone android[:SERIAL]\|iphone] [--mode ask\|auto\|always] [--max-steps N] [--save NAME]` | one task; exit 0 only when it ends `done` |
| `send [RUN] "MESSAGE"`, `runs` | change what a running task is doing; the runs going on now |
| `find "WHAT" [--tap] [--phone P]` | where one thing is on the screen now; `--tap` taps it |
| `intents [list]`, `intents add NAME "GOAL" [--steps FILE] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`, `intents run NAME`, `intents rm NAME` | saved intents |
| `schedule [list]`, `schedule install\|uninstall`, `schedule run` | schedules from this computer |
| `history [list]`, `history show ID\|latest`, `history export [--output FILE]` | runs on this computer |
| `iphone pair\|status\|forget`, `iphone shot FILE`, `iphone input COMMAND` | the iPhone, from a Mac |
| `serve [--schedules] [--stop]` | the server (started when needed) |

A run ends as `done`, `needs` (a step was handed back: the actor is unsure, or the phone can't do it; in a terminal
you are asked instead), `error`, `stopped` (Ctrl-C) or `max_steps`. One run at a time per phone: a second one is
refused.

A task can be changed while it runs: in the terminal of `manina run`, type the message and press Enter ("not that
one, the second result"), or from another terminal `manina send "MESSAGE"` (`manina send RUN "MESSAGE"` when several
run; `manina runs` lists them). The step in flight finishes first. From its next step on the message counts with the
goal: the plan is written again, and when it cannot be (your own `--steps`, or no planner) the run says so and the
model that looks at the screen still gets the message. A message is never an answer to a question the run asked:
those take `y` or `n`. Messages are kept with the run in the history on this computer; the account's History does
not show them.

How much a run does without asking is its mode, set with `manina mode ask|auto|always` (or `--mode` on one run):

| Mode | A step Manina is unsure of | A step that publishes, sends, pays or deletes |
|---|---|---|
| `ask` (default) | asks you | asks you |
| `auto` | does it | does it when the goal itself asks for one; else asks you |
| `always` | does it | does it |

Such a step is known by the words of the plan step. With nobody to ask (a schedule, a pipe, `--json`), a step that
would be asked about is left for you and the run ends as `needs`. A run that does nothing on the phone for five
steps in a row, on a screen that stays the same, ends as `needs` too, saying it is stuck.

`--max-steps` defaults to **100**: tasks take 3 to 10 steps in our tests, so 100 is 10x the longest. It only stops
a run that goes nowhere before it spends much, and says so. `--max-steps 0` removes it.

## How it works

A server on this computer holds the phones and does the runs; every command is its client and starts it when it is
not running. It listens on `127.0.0.1` only, and each request carries the token in `server.json` (0600) in the
config dir. A run goes on when the terminal that started it closes, and its events (plan, steps, questions, end)
are a server-sent event stream, so another client can follow and answer it. `manina serve --stop` ends the server.

`manina auth login manina` opens the sign-in page; after you allow this computer, the page posts the session to a
one-time port on `127.0.0.1`. Credentials are kept in `auth.json` (0600) in the config dir.

## Usage stats

Release builds send anonymous usage stats to PostHog: the command run (`run`, `iphone pair`, …) and whether it
worked, and how each run ends (status, number of steps, seconds, Android or iPhone, planned or your own steps), with
the version and the OS. Never goals, steps, screens, apps, accounts, keys, devices or error messages; the id is a
random one made on this computer. The first command that sends says so. `manina telemetry off`, `DO_NOT_TRACK=1` or
`MANINA_TELEMETRY=0` turns them off; `manina telemetry` says whether they are on. Builds from source have no key and
send nothing.

## Development

```
apps/cli             the command line
apps/server          the HTTP API and event stream, the scheduler, the background service
packages/core        the run loop, providers, phones (Android, iPhone), intents, schedules, history
packages/contracts   what the server and its clients say to each other: the requests' schemas and the answers' types
packages/client      a client of the server with nothing but fetch, for a terminal, a browser or a desktop app
native/helper        Swift: Bluetooth keyboard and pointer, video decoding, text recognition (macOS)
native/airplay       C: the AirPlay receiver, built from UxPlay (macOS)
```

`bun test` and `bun run typecheck` check everything; the tests of the Mac helpers run when `native/build.sh` has
built them.

Release: add a `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md), set the version in every `package.json`, merge,
then push the tag `vX.Y.Z`. [The release workflow](.github/workflows/release.yml) builds each platform on its own
runner (the two Mac archives carry the helpers in `native/`), runs the program it built there, publishes the
archives and `SHA256SUMS` as a GitHub release, and publishes the npm package: a launcher that fetches its version's
archive from the release and checks it against `SHA256SUMS`. A pull request that touches the workflow, `scripts/`,
`native/` or `npm/` runs the same builds and publishes nothing. `bun run build [TARGET...]` builds the archives here.
A published build gets the PostHog project key of the usage stats from the repository variable
`MANINA_TELEMETRY_KEY` (PostHog project "Manina CLI"); see `apps/cli/src/telemetry.ts`.

## Licence

MIT, see [LICENSE](LICENSE). The AirPlay receiver in `native/airplay` links
[UxPlay](https://github.com/FDH2/UxPlay) and is under GPL-3.0, see [its licence](native/airplay/LICENSE): it is
built and shipped as its own program, which the server starts and talks to over a pipe.

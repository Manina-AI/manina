<p align="center"><img src="assets/logo.png" width="96" alt="Manina"></p>

<div align="center">

<h1>manina</h1>

**Use a real phone from your terminal.**

Manina is a command line tool that uses your phone for you: say what to do, and Manina's own model taps, types and swipes until it is done.<br>
An iPhone mirrors its screen to your Mac over AirPlay, and the Mac is its Bluetooth keyboard and pointer. Android phones connect over adb.<br>
Coding agents (Claude Code, Codex) can use it too: `manina skill install` teaches them the commands.

<p>
  <a href="https://github.com/Manina-AI/manina/stargazers"><img src="https://img.shields.io/github/stars/Manina-AI/manina?style=flat-square&color=111111&logo=github" alt="GitHub stars"></a>
  <a href="https://www.npmjs.com/package/manina"><img src="https://img.shields.io/npm/v/manina?style=flat-square&color=111111&logo=npm" alt="npm"></a>
  <a href="https://huggingface.co/manina-ai/Manina-4B-HD-1.0?utm_source=github&utm_medium=readme_badge&utm_campaign=manina-cli"><img src="https://img.shields.io/badge/%F0%9F%A4%97%20HF-Manina--4B--HD--1.0-111111?style=flat-square" alt="Hugging Face model: Manina-4B-HD-1.0"></a>
  <a href="https://arxiv.org/abs/2612.00985"><img src="https://img.shields.io/badge/arXiv-2612.00985-111111?style=flat-square" alt="arXiv: 2612.00985"></a>
  <a href="https://paperswithcode.co/api/v1/papers/2612.00985/leaderboard-badge-link?eval=51835"><img src="https://img.shields.io/badge/ScreenSpot--v2%20mobile-96.81%25-111111?style=flat-square" alt="ScreenSpot-v2 mobile: 96.81%"></a>
  <img src="https://img.shields.io/badge/iPhone-AirPlay-111111?style=flat-square&logo=apple" alt="iPhone over AirPlay">
  <img src="https://img.shields.io/badge/Android-adb-111111?style=flat-square&logo=android" alt="Android over adb">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-BUSL--1.1-111111?style=flat-square" alt="License: BUSL-1.1"></a>
</p>

[manina.ai](https://manina.ai) · English · [简体中文](README.zh-CN.md)

</div>

<p align="center">
  <img src="assets/terminal.gif" width="100%" alt="A real run, sped up three times: the terminal interface opens on its rainbow Manina title with the version and the phone, the goal “Work out 12 × 34 on the calculator” is typed in the input box at the bottom, the plan appears, each tap comes as a card, and the run ends DONE after 7 steps, while the iPhone's mirrored screen beside it shows 12×34 = 408">
</p>
<p align="center"><sub>A real run on an iPhone 15 Pro Max, sped up three times.</sub></p>

## Why Manina

Manina looks at a live video of the phone's screen, not at screenshots, and acts with a model trained for phones.

| | **Manina** | Screenshot-based phone agents<br><sub>adb screencap, WebDriverAgent / XCUITest</sub> |
|---|---|---|
| **Android screen** | **H.264 video stream** ([scrcpy](https://github.com/Genymobile/scrcpy)'s server): **about 40 ms a frame** | `adb screencap`: 400 to 1400 ms a screenshot |
| **Android taps** | **A touch screen of its own** (UHID): taps arrive like a finger's, no injected events | Injected `input tap` events |
| **iPhone screen** | **Live AirPlay mirroring** straight to your Mac | Screenshots from a signed debug helper (WebDriverAgent) |
| **iPhone setup** | **Pair once** over Bluetooth, mirror from Control Centre | Xcode, Developer Mode, a signed helper app |
| **Model** | **Manina's own phone model**, trained to locate and act on phone screens | A general-purpose vision model |
| **Coding agents** | `manina skill install` for Claude Code and Codex | Varies |

<sub>Android frame times: the same task four times on a Redmi Note 11, ABBA ([how it is measured](docs/phones.md)).</sub>

## The model

| Model | What it is | Links |
|---|---|---|
| **Manina&#8209;4B&#8209;Lite&#8209;1.0** | The model your tasks run on: Locate & Act for live phone steps, served by your Manina account. | [Prices](https://manina.ai/docs/models?ref=github-manina) · [Playground](https://manina.ai/llm?ref=github-manina) |
| **Manina&#8209;4B&#8209;HD&#8209;1.0** | Open-weight 4B grounding model, single pass at a 1,280-token visual budget: **96.81%** on ScreenSpot-v2 mobile. | [🤗&nbsp;Weights](https://huggingface.co/manina-ai/Manina-4B-HD-1.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-1.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [📄&nbsp;arXiv](https://arxiv.org/abs/2612.00985) |

## Install

On macOS or Linux:

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

Or from npm, on any system with Node.js 18 or later: `npm i -g manina`. `manina update` brings it to the newest
release later.

## Connect a phone

### iPhone

An iPhone needs a Mac. On the Mac, on the same Wi-Fi as the phone:

```sh
manina iphone pair
```

Then, on the iPhone:

1. **Settings > Bluetooth**: choose **Manina** (it may show as the Mac's name) and tap Pair.
2. **Control Centre > Screen Mirroring > Manina**.
3. **Settings > Accessibility > Touch > AssistiveTouch**: on, so the pointer shows; under **Pointer Devices**, turn
   **Always Show Menu** off.

Pairing is once; after that, Manina can use the phone whenever it is mirroring.
It works with an iPhone without a Home button (iPhone X or later). To add another iPhone, run
`manina iphone pair NAME`, then use `--phone iphone:NAME` ([more](docs/cli.md#pairing-an-iphone)).

### Android

From a Mac (tested; the screen comes as a video stream), or from Windows or Linux (screenshots; not tried yet).
Install [platform-tools](https://developer.android.com/tools/adb), turn on USB debugging and plug the phone in. Or
over Wi-Fi (Android 11 and later), with the code from **Wireless debugging**:

```sh
manina android pair HOST:PORT CODE
manina android connect HOST:PORT
```

### iOS Simulator

On a Mac with Xcode, a booted simulator is a phone too: add `--phone simulator` to a command.

`manina devices` lists the phones this computer reaches, and `manina doctor` says what is in the way, with the next
step for each.

## Sign in

```sh
manina login              # opens the sign-in page in your browser
```

Tasks run on Manina's own model, billed to your Manina account ([prices](https://manina.ai/docs/models)). `manina auth` shows what is connected.

## Your first task

```sh
manina
```

opens the interface: type what to do, in a sentence, and watch the plan and each step come. While it runs, type to
change it; Esc stops it; `/help` lists the rest. Or in one line:

```sh
manina run "Open Settings and go to Wi-Fi"
```

`manina web` shows the same in a browser, with the phone's screen beside the task.

## Use it from a coding agent

```sh
manina skill install      # for Claude Code and Codex; `manina skill install claude` for one
```

Then start a new Claude Code or Codex session and ask, “Open Settings on my iPhone and tell me the iOS version.”

## More

- [Using Manina](docs/cli.md): installing and updating, pairing in detail, the two ways an agent uses the phone,
  [what a run asks before doing](docs/cli.md#what-it-asks-before-doing), [limits](docs/cli.md#limits), every
  [command](docs/cli.md#commands), and [models of your own](docs/cli.md#advanced-models-of-your-own)
- [Your data](docs/data.md): what Manina keeps and sends, the anonymous usage stats, and how its local server works
- [CONTRIBUTING.md](CONTRIBUTING.md): run it from source, build, test, release; [docs/](docs/README.md) for the rest
- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- Something wrong, or missing? [Open an issue](https://github.com/Manina-AI/manina/issues) with `manina version`,
  the failing check from `manina doctor`, what you expected and what happened. Remove account and device details
  before posting.

## Manina family

- **[ESP32 iPhone Agent](https://github.com/onehumanbeing/esp32-iphone-agent)**: the same agent on the iPhone itself, with a $7 ESP32-S3 board as its eyes (AirPlay) and hands (USB or Bluetooth HID), and an iPhone and Android app.
- **[Playground](https://manina.ai/llm?ref=github-manina)**: run a task on an Android phone from the browser, over USB.
- **[Manina API](https://manina.ai/docs?ref=github-manina)**: the model behind Manina, for your own agent.

## Licence

**Source-available, [BUSL-1.1](LICENSE).** Use it, change it and run it in production, including inside your
organization. **Competitors may not use it commercially**: offering Manina to third parties, hosted or embedded, as
a paid product that competes with Manina AI's own needs a separate licence. Four years after a version is first
published under BUSL, it becomes open source under the [Apache License 2.0](LICENSES/Apache-2.0.txt).

Version 0.2.0 and the 0.2.1-rc.1 through 0.2.1-rc.4 tags retain their [MIT licence](LICENSES/MIT.txt).

<details>
<summary>The AirPlay receiver (GPL-3.0) and third-party licences</summary>

The AirPlay receiver in `native/airplay` links [UxPlay](https://github.com/FDH2/UxPlay) and is under GPL-3.0, see
[its licence](native/airplay/LICENSE): it is built and shipped as its own program, which the server starts and talks
to over a pipe. The Mac archives carry it as `native/receiver`, with its source in `native/receiver-source/` and
`native/SOURCE.receiver`, which says how to build it. In a release that source is also `native/airplay/` of this
repository at the tag `vX.Y.Z` (its [README](native/airplay/README.md) says how to build it), and the release's page
has it with UxPlay's source; a build that is not a release names no tag, only the commit it was built from. It is built from
UxPlay's library, which includes csrp (MIT) and llhttp (MIT), and links libplist (LGPL-2.1-or-later) and OpenSSL
(Apache-2.0) statically; their notices are in the archive's `THIRD_PARTY_LICENSES.txt`.

</details>

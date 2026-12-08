<p align="center"><img src="assets/logo.png" width="96" alt="Manina"></p>

<div align="center">

<h1>manina</h1>

**Use a real phone from your terminal.**

Coding agents (Claude Code, Codex) can use it too: `manina skill install` teaches them the commands.

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![iPhone](https://img.shields.io/badge/iPhone-AirPlay-000000?logo=apple&logoColor=white)](#iphone)
[![Android](https://img.shields.io/badge/Android-adb-3DDC84?logo=android&logoColor=white)](#android)

[manina.ai](https://manina.ai) · English · [简体中文](README.zh-CN.md)

</div>

<p align="center">
  <img src="assets/terminal.gif" width="100%" alt="A real run, sped up three times: the terminal interface opens on its rainbow Manina title with the version and the phone, the goal “Work out 12 × 34 on the calculator” is typed in the input box at the bottom, the plan appears, each tap comes as a card, and the run ends DONE after 7 steps, while the iPhone's mirrored screen beside it shows 12×34 = 408">
</p>
<p align="center"><sub>A real run on an iPhone 15 Pro Max, sped up three times.</sub></p>

## Install

On macOS or Linux:

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

On Windows 10 or 11 (x64), in PowerShell:

```powershell
irm https://manina.ai/install.ps1 | iex
```

Windows then asks once for an administrator, to let the iPhone's screen in through the firewall.

Or from npm, on any system with Node.js 18 or later: `npm i -g manina`. `manina update` brings it to the newest
release later.

## Connect a phone

### iPhone

An iPhone needs a Mac, or a Windows PC with Bluetooth (most laptops have it; nothing to add, and no Developer Mode on
the phone). Open `manina` on the computer: with no phone ready, it shows the steps to connect one, and each step
ticks by itself when it is done (`/connect` shows them again; `manina iphone pair` shows the same steps outside it):

```
Connect your iPhone
    ✓ Mac: Bluetooth on, permission given
    ⠋ iPhone: Settings → Bluetooth → Manina → Pair
    · iPhone: Settings → Accessibility → Touch → AssistiveTouch on, before mirroring
    · iPhone: Control Centre → Screen Mirroring → Manina
```

Where something on a Mac has to be turned on or allowed (Bluetooth, or Accessibility for your terminal so the Mac's
own prompt is clicked for you), System Settings opens at that place. A Windows PC is listed on the iPhone under its own
name, and confirms the pairing by itself. The phone and the computer are on the same Wi-Fi.
Pairing is once; after that, Manina can use the phone whenever it is mirroring, and the line under the box says
`iPhone ready`, or what it lacks and what to do next.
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
change it; Esc twice stops it; `/help` lists the rest. Or in one line:

```sh
manina run "Open Settings and go to Wi-Fi"
```

`manina web` shows the same in a browser, with the phone's screen beside the task.

## Use it from a coding agent

```sh
manina skill install      # for Claude Code and Codex; `manina skill install claude` for one
```

Then start a new Claude Code or Codex session and ask, “Open Settings on my iPhone and tell me the iOS version.”

<details>
<summary>Or add it as a Claude Code plugin</summary>

Type this in Claude Code, not your shell, after installing Manina above. The plugin updates with this repository.

```text
/plugin install manina --marketplace Manina-AI/manina
```

On an older Claude Code: `/plugin marketplace add Manina-AI/manina`, then `/plugin install manina@manina-ai` ([more](docs/claude-plugin.md)).

</details>

## More

- [Using Manina](docs/cli.md): installing and updating, pairing in detail, the two ways an agent uses the phone,
  [what a run asks before doing](docs/cli.md#what-it-asks-before-doing), [limits](docs/cli.md#limits), every
  [command](docs/cli.md#commands), and [models of your own](docs/cli.md#advanced-models-of-your-own)
- [Your data](docs/data.md): what Manina keeps and sends, the anonymous usage stats, and how its local server works
- [CONTRIBUTING.md](CONTRIBUTING.md): run it from source, build, test, release; [docs/](docs/README.md) for the rest
- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- Something wrong, or missing? `manina feedback ["what went wrong"]` opens a new issue in your browser, filled in
  with the last run (`manina feedback RUN_ID` for another), Manina's version and your OS: read it, delete anything
  private, and submit it. Or [open an issue](https://github.com/Manina-AI/manina/issues) yourself with
  `manina version`, the failing check from `manina doctor`, what you expected and what happened.

## Licence

Manina uses the [Business Source License 1.1](LICENSE) for versions after 0.2.0, including development snapshots
distributed with this licence. You can copy, modify and redistribute Manina. Production use is allowed, including
within your organization. Offering Manina to third parties, hosted or embedded, as a paid product that competes
with Manina AI’s own requires a separate licence. BUSL is source-available. Four years after Manina AI first
publishes a version under BUSL, that version becomes open source under the [Apache License 2.0](LICENSES/Apache-2.0.txt).

Version 0.2.0 and the 0.2.1-rc.1 through 0.2.1-rc.4 tags retain their [MIT licence](LICENSES/MIT.txt).

The AirPlay receiver in `native/airplay` links [UxPlay](https://github.com/FDH2/UxPlay) and is under GPL-3.0, see
[its licence](native/airplay/LICENSE): it is built and shipped as its own program, which the server starts and talks
to over a pipe. The Mac archives carry it as `native/receiver`, with its source in `native/receiver-source/` and
`native/SOURCE.receiver`, which says how to build it. In a release that source is also `native/airplay/` of this
repository at the tag `vX.Y.Z` (its [README](native/airplay/README.md) says how to build it), and the release's page
has it with UxPlay's source; a build that is not a release names no tag, only the commit it was built from. It is built from
UxPlay's library, which includes csrp (MIT) and llhttp (MIT), and links libplist (LGPL-2.1-or-later) and OpenSSL
(Apache-2.0) statically; their notices are in the archive's `THIRD_PARTY_LICENSES.txt`.

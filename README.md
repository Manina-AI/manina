<p align="center"><img src="assets/logo.png" width="96" alt="Manina"></p>

<div align="center">

<h1>manina</h1>

**Let Claude Code, Codex or any AI agent control a real iPhone or Android phone.**

No Mac required, no jailbreak, no board: Manina CLI runs on Windows or macOS and drives one real phone or many with Manina's own phone-use model. Use it yourself, or hand it to your agent with `manina skill install` or `manina mcp`.

**[Hosted API & pricing → manina.ai/llm](https://manina.ai/llm?utm_source=github&utm_medium=readme&utm_content=manina-en-top-api)**: send a phone screenshot and a sentence, get where to tap in 100~300 ms. $0.30 per 1,000 calls, $0.10 signup credit if eligible. [Try it in your browser](https://manina.ai/llm?utm_source=github&utm_medium=readme&utm_content=manina-en-intro).

<p>
  <a href="https://github.com/Manina-AI/manina/stargazers"><img src="https://img.shields.io/github/stars/Manina-AI/manina?style=flat-square&color=111111&logo=github" alt="GitHub stars"></a>
  <a href="https://manina.ai/llm?utm_source=github&amp;utm_medium=readme&amp;utm_content=manina-en-badge"><img src="https://img.shields.io/badge/Try%20in%20Browser-manina.ai%2Fllm-111111?style=flat-square" alt="Try Manina-4B in Browser"></a>
  <a href="https://www.npmjs.com/package/manina"><img src="https://img.shields.io/npm/v/manina?style=flat-square&color=111111&logo=npm" alt="npm"></a>
  <a href="https://huggingface.co/manina-ai/Manina-4B-HD-2.0?utm_source=github&utm_medium=readme_badge&utm_campaign=manina-cli"><img src="https://img.shields.io/badge/%F0%9F%A4%97%20HF-Manina--4B--HD--2.0-111111?style=flat-square" alt="Hugging Face model: Manina-4B-HD-2.0"></a>
  <a href="https://arxiv.org/abs/2612.00985"><img src="https://img.shields.io/badge/arXiv-2612.00985-111111?style=flat-square" alt="arXiv: 2612.00985"></a>
  <a href="https://paperswithcode.co/api/v1/papers/2612.00985/leaderboard-badge-link?eval=51835"><img src="https://img.shields.io/badge/ScreenSpot--v2%20mobile%20%C2%B7%20HD--1.0-96.81%25-111111?style=flat-square" alt="ScreenSpot-v2 mobile, Manina-4B-HD-1.0: 96.81%"></a>
  <img src="https://img.shields.io/badge/iPhone-AirPlay-111111?style=flat-square&logo=apple" alt="iPhone over AirPlay">
  <img src="https://img.shields.io/badge/Android-adb-111111?style=flat-square&logo=android" alt="Android over adb">
</p>

[manina.ai](https://manina.ai) · English · [简体中文](README.zh-CN.md) · [Tiếng Việt](README.vi.md)

</div>

**[Skydive for phones](#skydive)** — Run `manina skydive` on your computer. Type or say “Open Settings” and check that Settings opens on your iPhone or Android phone. Manina’s independent experiment requires a ChatGPT account with Skydive access.

<p align="center">
  <img src="assets/promo-demo.gif" width="100%" alt="Real runs on an iPhone 15 with Manina-4B-Lite: comparing AirTag 4-pack prices across Amazon, Walmart, Target and Best Buy, picking Walmart for next-day delivery, and adding it to the cart">
</p>
<p align="center"><sub>Real runs on an iPhone 15 driven by Manina-4B-Lite (sped up): comparing prices across four stores and adding the fastest-delivery pick to cart.</sub></p>

## Quickstart: locate an element in 5 lines

Get an API key at [manina.ai/llm](https://manina.ai/llm?utm_source=github&utm_medium=readme&utm_content=manina-en-quickstart), then send a screenshot and a plain-language target to `POST /v1/locate`:

```python
import base64, requests
img = base64.b64encode(open("screenshot.png", "rb").read()).decode()
r = requests.post("https://llm.manina.ai/v1/locate", json={"image": img, "text": "blue Login button"},
                  headers={"Authorization": "Bearer hsk_live_..."}).json()
print(r["point"] if r["on_screen"] else "not on screen")  # {'x': 1203, 'y': 330}
```

`point` is the tap point in the pixels of the screenshot you sent; don't tap when `on_screen` is `false`. $0.0003 per answered call, errors free, $0.10 signup credit for eligible new accounts. Full reference: [Locate API](https://manina.ai/docs/api-locate).

Official testing plugins · [Appium](https://github.com/Manina-AI/appium-manina-plugin) · [uiautomator2](https://github.com/Manina-AI/uiautomator2-manina) · [WebdriverIO](https://github.com/Manina-AI/wdio-manina-service) · [Robot Framework](https://github.com/Manina-AI/robotframework-maninalibrary)

## Why Manina

Manina looks at a live video of the phone's screen, not at screenshots, and acts with a model trained for phones.

| | **Manina** | Screenshot-based phone agents<br><sub>adb screencap, WebDriverAgent / XCUITest</sub> |
|---|---|---|
| **Android screen** | **H.264 video stream** ([scrcpy](https://github.com/Genymobile/scrcpy)'s server): **about 40 ms a frame** | `adb screencap`: 400 to 1400 ms a screenshot |
| **Android taps** | **A touch screen of its own** (UHID): taps arrive like a finger's, no injected events | Injected `input tap` events |
| **iPhone screen** | **Live AirPlay mirroring** straight to your Mac or Windows PC | Screenshots from a signed debug helper (WebDriverAgent) |
| **iPhone setup** | **Pair once** over Bluetooth, mirror from Control Centre | Xcode, Developer Mode, a signed helper app |
| **Model** | **Manina's own phone model**, trained to locate and act on phone screens | A general-purpose vision model |
| **Coding agents** | `manina skill install` for Claude Code and Codex, or the MCP server `manina mcp` | Varies |

<sub>Android frame times: the same task four times on a Redmi Note 11, ABBA ([how it is measured](docs/phones.md)).</sub>

## The model

| Model | What it is | Links |
|---|---|---|
| **Manina&#8209;4B&#8209;Lite&#8209;1.0** | The model your tasks run on: Locate & Act for live phone steps, served by your Manina account. | [Prices](https://manina.ai/docs/models?ref=github-manina) · [Playground](https://manina.ai/llm?ref=github-manina&utm_source=github&utm_medium=readme&utm_content=manina-en-models) |
| **Manina&#8209;4B&#8209;HD&#8209;2.0** | Open-weight 4B grounding model on Qwen3.5-4B, for phone, web and 4K desktop screens. Runs in `transformers`, vLLM, llama.cpp, Ollama and LM Studio. With AutoZoom (two passes): **95.21%** on ScreenSpot-v2 mobile, **76.60%** on OSWorld-G-Refined, **70.46%** on ScreenSpot-Pro. Official GGUF Q4_K_M (2.7 GB): 94.34% on all 1,272 ScreenSpot-v2 items. | [🤗&nbsp;Weights](https://huggingface.co/manina-ai/Manina-4B-HD-2.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;GGUF](https://huggingface.co/manina-ai/Manina-4B-HD-2.0-GGUF?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-2.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) |
| **Manina&#8209;4B&#8209;HD&#8209;1.0** | Open-weight 4B grounding model, single pass at a 1,280-token visual budget: **96.81%** on ScreenSpot-v2 mobile (the numbers in the arXiv report). | [🤗&nbsp;Weights](https://huggingface.co/manina-ai/Manina-4B-HD-1.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-1.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [📄&nbsp;arXiv](https://arxiv.org/abs/2612.00985) |

## Install

On macOS (13 Ventura or later) or Linux:

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

Or with [Homebrew](https://brew.sh), on macOS or Linux (`brew upgrade manina` updates it):

```sh
brew install Manina-AI/tap/manina
```

On Windows 10 or 11 (x64), in PowerShell:

```powershell
irm https://manina.ai/install.ps1 | iex
```

Windows then asks once for an administrator, to let the iPhone's screen in through the firewall.

Or from npm, on any system with Node.js 18 or later: `npm i -g manina`, and later
`npm i -g manina@latest` to update it.

## Start

```sh
manina
```

The first time, it leads you through three steps in one list, and each gives way to the next by itself: Enter opens
the sign-in page, then the phone guide shows what to do next, then you type a goal.

```
Welcome to Manina   step 2 of 3

    ✓ 1  Sign in               you@example.com
    ⠋ 2  Connect your iPhone   advances automatically
         ! iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring  (check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback)
         ⠋ iPhone: Control Centre → Screen Mirroring → Manina  (on the same Wi-Fi as this Mac)
         No phone at hand? Boot an iOS Simulator in Xcode: it is used by itself, no pairing. Or try the Phone-Use LLM on a screenshot at https://manina.ai/llm/screenshot-to-coordinates
    · 3  Give it a goal        in a sentence: “Open Settings and go to Wi-Fi”
```

Tasks run on Manina's own model, billed to your Manina account ([prices](https://manina.ai/docs/models)). Eligible new
accounts get $0.10 signup credit. Manina uses it first. Sign in with `manina login` and check your balance with
`manina auth`. Before [adding credit](https://manina.ai/account/billing?amount=10) ($10 minimum), make sure the
browser account matches `manina auth`. After payment, check the balance with `manina auth`, inspect the current
phone screen and retry only the remaining steps.

No phone at hand yet? On a Mac with Xcode, boot an iOS Simulator (from Xcode, or `open -a Simulator`): Manina
uses it by itself, with no pairing ([iOS Simulator](#ios-simulator)). On any computer, try the Phone-Use LLM on a
screenshot of your own at [manina.ai/llm/screenshot-to-coordinates](https://manina.ai/llm/screenshot-to-coordinates?utm_source=github&utm_medium=readme&utm_content=manina-en-no-phone).

## Connect a phone

### iPhone

Step-by-step setup guide for iPhone and Android: [manina.ai/docs/manina-cli#set-up-your-phone](https://manina.ai/docs/manina-cli#set-up-your-phone).

An iPhone needs a Mac, or a Windows PC with Bluetooth (most laptops have it; nothing to add, and no Developer Mode on
the phone). In `manina` on the computer, once you are signed in and no phone is ready, the guide shows the current step.
Use `/connect` to see it again or `manina iphone pair` for the full checklist.

```
Connect your iPhone
    ! iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring  (check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback)
    ⠋ iPhone: Control Centre → Screen Mirroring → Manina  (on the same Wi-Fi as this Mac)
```

The first time, do three things on the iPhone in this order: turn on Zoom, start Screen Mirroring, then pair under
**Settings → Bluetooth**. Bluetooth is last because Manina checks its touch as soon as it connects, and an iPhone
without Zoom or AssistiveTouch can be turned away.

For touch, open **Settings → Accessibility → Zoom** on the iPhone. Use the lowest **Maximum Zoom Level**,
enable **Show While Mirroring** where available and hide **Zoom Controller**. Turn on Zoom and check **1.0×**
on the iPhone itself before and after starting Screen Mirroring. If magnified, choose **Zoom Out**.
The mirror can look normal while the phone is magnified. Manina never turns Zoom on for you.
If input pauses for a [Zoom check](docs/cli.md#pairing-an-iphone), confirm the scale on the phone first.
If the first tap has no visible effect after a second, Manina remembers the pointer for subsequent actions
and stops without repeating the tap. Check what happened on the phone before continuing.
Turn on **Accessibility → Touch → AssistiveTouch** for the pointer. If `manina doctor` reports an old pairing,
forget the computer in Bluetooth settings and pair again to enable touch.

If Bluetooth is off or not allowed on a Mac, System Settings opens to that pane. In Settings → Bluetooth,
tap the exact name shown by the pairing guide. On Windows this is the PC name. On a Mac look for a name like
`Manina-ABCD`. Tap Pair on the iPhone. On Windows, leave Settings closed. Then on the same Wi-Fi, choose the
receiver shown under Screen Mirroring in the guide.
Pairing is once; after that, Manina can use the phone whenever it is mirroring, and the line under the box says
`iPhone ready`, or what it lacks and what to do next. Once paired, the iPhone links again over Bluetooth by itself:
on later days only start Screen Mirroring, and leave Settings → Bluetooth alone (the computer may still be listed
there under Other Devices; tapping it only says "Pairing took too long", and the pairing still works). Manina's
receiver ("Manina NAME") is listed under Screen Mirroring only once `manina iphone pair` has started (before the first
pairing) or while Manina's server runs; the Mac's own name there is macOS's receiver, not Manina's.
It works with an iPhone without a Home button (iPhone X or later). To add another iPhone, run
`manina iphone pair NAME`, then use `--phone iphone:NAME` ([more](docs/cli.md#pairing-an-iphone)).

### Android

From a Mac or a Windows PC (the screen comes as a video stream), or from Linux (screenshots; not tried yet).
No adb yet? `manina android setup` downloads Google's [platform-tools](https://developer.android.com/tools/adb) for
Manina. Turn on USB debugging, plug the phone in and tap Allow on its prompt (`manina doctor` says what is missing). Or
over Wi-Fi (Android 11 and later), with the code from **Wireless debugging**:

```sh
manina android pair HOST:PORT CODE
manina android connect HOST:PORT
```

### iOS Simulator

On a Mac with Xcode, a booted simulator is a phone too: add `--phone simulator` to a command. When it is the only
phone here, a command or a run without `--phone` goes to it. The Xcode in /Applications is used even when
`xcode-select` points at the Command Line Tools.

`manina push FILE` puts a file from this computer onto the phone: on Android into Download, on an iPhone into
Files through its default browser (Safari: Downloads; Chrome: On My iPhone → Chrome) (the phone and the computer on the same Wi-Fi). On a simulator, a photo or a video goes into Photos; another file, drag it onto its window.

To copy a file back over USB, put it in the top level of an app's shared folder on the iPhone.
On the Mac the iPhone already trusts, run [`manina receive NAME --usb UDID --app BUNDLE --into DIR`](docs/cli.md#receive-one-file-on-a-mac).
It keeps the original and refuses to replace an existing file.

`manina devices` lists the phones this computer reaches, and `manina doctor` says what is in the way, with the next
step for each.

## Your first task

In `manina`, type what to do, in a sentence, and watch the plan and each step come. While it runs, type to
change it; Esc twice stops it; `/help` lists the rest. Or in one line:

```sh
manina run "Open Settings and go to Wi-Fi"
```

`manina web` shows the same in a browser, with the phone's screen beside the task.

## Skydive

First, [install Manina](#install) on your computer. This experimental Manina integration uses an unpublished interface
that can change or close without notice. Access depends on your ChatGPT plan, account and region.
Manina includes the video and audio support. You don't need Python or uv.
Only the Skydive command uses this connection. The defaults for `run`, `find`, `find --tap` and MCP stay the same.

1. For [Android](#android), enable USB debugging and connect the phone. For iPhone,
   run `manina iphone pair` once and follow the [iPhone setup](#iphone). Turn on AssistiveTouch and choose the
   Manina receiver in Control Center → Screen Mirroring. Check the connection with `manina devices`.
2. Run `manina login openai-codex` and sign in with ChatGPT, if you haven't already (a Codex CLI sign-in on this
   computer works too). Run `manina skydive check` to see which sign-in Manina will use.
3. Run `manina skydive`. On the local page at `127.0.0.1`, select your phone if prompted. Type **Open Settings**
   and press Enter. Watch the actions beside the screen. You can also run `manina skydive "Open Settings" --phone iphone`.
4. For voice, click **Voice**, allow microphone access and wait for **Listening**. Speak a request. Use **Mute**
   to pause the microphone or **Stop** to end the session.

**During a session, OpenAI receives the live screen, instructions and, in voice mode, microphone audio.**
Skydive acts without asking for confirmation. Keep sensitive information off the screen and supervise it.

If the screen is missing, reconnect Bluetooth and reselect the receiver on the same Wi-Fi. Run `manina doctor` for
help. For an expired Codex CLI sign-in, run `codex` once to renew it. A successful check cannot guarantee access. HTTP 403
or 404 at startup can mean Skydive is unavailable for your account or region. If audio fails, check microphone
permissions and whether the network allows WebRTC over UDP. [More about Skydive](docs/skydive.md).

## Use it from a coding agent

```sh
manina skill install      # for Claude Code and Codex; `manina skill install claude` for one
```

Then start a new Claude Code or Codex session and ask, “Open Settings on my iPhone and tell me the iOS version.”

Codex runs commands in a sandbox without network, and `manina` talks to its local server: add
`network_access = true` under `[sandbox_workspace_write]` in `~/.codex/config.toml`, or use the MCP server below.

Another agent that reads skills (Cursor, Gemini CLI, OpenClaw and others) gets the same skill with `npx skills add Manina-AI/manina`.

After a task of two steps or more, the skill shows one replay picture of the steps side by side, made with
`manina storyboard` (each step's screenshot, with its tap or drag marked; English or Chinese labels). Say “no
storyboard” to skip it. For a picker wheel or a list that scrolls inside a page, it drags with `manina drag … --scroll`.

In an ADE or agent workbench (Claude Code desktop, Codex app, Cursor, Cline, Roo Code, Orca, Conductor), with several
agents in parallel worktrees: setup for each, and how agents share phones, in [Use Manina in your ADE](docs/ade.md).

<details>
<summary>Or add it as a Claude Code plugin (the skill and the MCP server in one)</summary>

Type these in Claude Code, not your shell, after installing Manina above. The plugin brings the `phone` skill and the
`manina mcp` server, and updates with this repository.

```text
/plugin marketplace add Manina-AI/manina
/plugin install manina@manina-ai
```

On Claude Code 2.1.275 or later, one line does both: `/plugin install manina --marketplace Manina-AI/manina` ([more](docs/claude-plugin.md)).

</details>

<details>
<summary>Or add it as an MCP server (Claude Code, Codex, Cursor and others)</summary>

`manina mcp` gives the same commands as MCP tools, Manina's model first: `run` a task, `find_tap` a thing described
in words, read the `screen` as text, then type, swipe, back, home, wait, put a file on the phone and list the phones. Use it or the skill; both together work but say the same twice.

```sh
claude mcp add manina -- manina mcp      # Claude Code
```

Codex, in `~/.codex/config.toml` (a run takes minutes, and Codex stops waiting for a tool after 60 s by default):

```toml
[mcp_servers.manina]
command = "manina"
args = ["mcp"]
tool_timeout_sec = 600
```

Cursor: [![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=manina&config=eyJjb21tYW5kIjoibWFuaW5hIiwiYXJncyI6WyJtY3AiXX0%3D), or in `.cursor/mcp.json`; other clients take the same JSON:
`{"mcpServers": {"manina": {"command": "manina", "args": ["mcp"]}}}`. Pair the phone and sign in from a terminal first. More, with every tool: [docs/mcp.md](docs/mcp.md).

</details>

## Use it from a remote agent (Tailscale)

<p align="center">
  <a href="https://www.youtube.com/watch?v=YK6IoZD-XiA"><img src="assets/remote-agent.gif" width="100%" alt="Grok, as a remote agent, connects to an iPhone 15 Pro through manina remote, opens Messages and reads back a verification code with a screenshot"></a>
  <br><sub>Grok reads a verification code from a real iPhone (sped up; <a href="https://www.youtube.com/watch?v=YK6IoZD-XiA">watch on YouTube</a>)</sub>
</p>

Let a remote personal agent — such as **Grok, Muse, OpenClaw, Claude Code, Codex**, or any bot running on a VPS or another machine on your Tailscale network — control a phone attached to this computer:

1. On the computer connected to your phone, run:

```sh
manina remote setup   # exposes this server over Tailscale Serve and prints a short-lived link
```

2. Paste the one-line link it prints into your remote agent:

```text
Read https://manina.ai/r/<code> to control my phone via Manina.
```

3. Once the agent confirms it is connected, give it a task (for example: *"Open Messages and tell me the latest 6-digit verification code. Send me a screenshot when done."*). The agent uses **Planner mode (`POST /runs`)** by default so multi-step tasks run locally without per-step network latency, and sends back a final screenshot when finished.

- The agent has to run on a machine in your tailnet (a VPS or a computer with Tailscale): Tailscale Serve is not open to the internet, so an agent in a browser chat, whose requests come from its provider's servers, cannot reach it.
- Each agent that opens a link gets a token of its own and starts **read-only** (it sees the phones and the screen). Compare the fingerprint it shows with `manina remote list`, then `manina remote allow CLIENT` to let it tap, type and run tasks; `manina remote revoke CLIENT` cuts it off at its next request. A client never gets what is yours alone (history, pairing, sign-ins, settings, stopping the server); `manina remote setup --phone NAME` limits every client to that phone.
- `manina remote link` mints a fresh one-time link; `manina remote status` and `off` manage access; `manina remote connect URL TOKEN` points another machine's CLI at this server.
- Upgrading from a version with one shared token: it keeps working, with a warning; `manina remote rotate` turns it off and prints a link for each agent to get its own ([details](docs/cli.md#clients-scopes-and-approval)).
- **Your data stays on your own tailnet**: `manina remote` does **not** relay traffic, screenshots, or bearer tokens through Manina AI's servers. The temporary `manina.ai/r/<code>` link stores only a short-lived redirect (never your token) and expires automatically; pass `--direct` to skip the redirect altogether ([details](docs/cli.md#remote-access-over-tailscale)).

## More

- [Using Manina](docs/cli.md): installing and updating, pairing in detail, the two ways an agent uses the phone,
  [what a run asks before doing](docs/cli.md#what-it-asks-before-doing), [limits](docs/cli.md#limits), every
  [command](docs/cli.md#commands), and [models of your own](docs/cli.md#advanced-models-of-your-own)
- [Your data](docs/data.md): what Manina keeps and sends, the anonymous usage stats, and how its local server works
- [CONTRIBUTING.md](CONTRIBUTING.md): run it from source, build, test, release; [docs/](docs/README.md) for the rest
- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- [n8n template](https://n8n.io/workflows/25207-post-instagram-reels-and-tiktok-videos-from-iphone-with-manina-ai/): post a video to Instagram Reels or TikTok from your iPhone ([Setup guide](https://manina.ai/docs/n8n))
- Something wrong, or missing? `manina feedback ["what went wrong"]` sends it to the developers with the last run
  (`manina feedback RUN_ID` for another), Manina's version and your OS, once you have seen what goes and pressed
  Enter; no account is needed (`--github` opens a GitHub issue instead). Or [open an issue](https://github.com/Manina-AI/manina/issues) yourself with
  `manina version`, the failing check from `manina doctor`, what you expected and what happened. Remove account and device details before posting.

## Manina family

- **[ESP32 iPhone Agent](https://github.com/onehumanbeing/esp32-iphone-agent)**: the same agent on the iPhone itself, with a $7 ESP32-S3 board as its eyes (AirPlay) and hands (USB or Bluetooth HID), and an iPhone and Android app.
- **[Playground](https://manina.ai/llm?ref=github-manina&utm_source=github&utm_medium=readme&utm_content=manina-en-playground)**: run a task on an Android phone from the browser, over USB.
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

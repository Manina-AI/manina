<p align="center"><img src="assets/logo.png" width="96" alt="Manina"></p>

<div align="center">

<h1>manina</h1>

**让 Claude Code、Codex 或任何 AI Agent 控制真实的 iPhone 或安卓手机。**

不需要 Mac，不越狱，不用板子：Manina CLI 在 Windows 或 macOS 上运行，用 Manina 自研手机模型控制一台或多台真实手机。可以自己用，也能通过 `manina skill install` 或 `manina mcp` 交给你的 AI Agent。

**[托管 API 与价格 → manina.ai/llm](https://manina.ai/zh/llm?utm_source=github&utm_medium=readme&utm_content=manina-zh-top-api)**：发一张手机截图和一句话，100~300 ms 返回该点哪里。每 1,000 次调用 $0.30，符合条件的新账号送 $0.10 额度。[浏览器在线试玩](https://manina.ai/zh/llm?utm_source=github&utm_medium=readme&utm_content=manina-zh-intro)。

<p>
  <a href="https://github.com/Manina-AI/manina/stargazers"><img src="https://img.shields.io/github/stars/Manina-AI/manina?style=flat-square&color=111111&logo=github" alt="GitHub stars"></a>
  <a href="https://manina.ai/zh/llm?utm_source=github&amp;utm_medium=readme&amp;utm_content=manina-zh-badge"><img src="https://img.shields.io/badge/%E5%9C%A8%E7%BA%BF%E8%AF%95%E7%8E%A9-manina.ai%2Fllm-111111?style=flat-square" alt="浏览器在线试玩 Manina-4B"></a>
  <a href="https://www.npmjs.com/package/manina"><img src="https://img.shields.io/npm/v/manina?style=flat-square&color=111111&logo=npm" alt="npm"></a>
  <a href="https://huggingface.co/manina-ai/Manina-4B-HD-2.0?utm_source=github&utm_medium=readme_badge&utm_campaign=manina-cli"><img src="https://img.shields.io/badge/%F0%9F%A4%97%20HF-Manina--4B--HD--2.0-111111?style=flat-square" alt="Hugging Face model: Manina-4B-HD-2.0"></a>
  <a href="https://arxiv.org/abs/2612.00985"><img src="https://img.shields.io/badge/arXiv-2612.00985-111111?style=flat-square" alt="arXiv: 2612.00985"></a>
  <a href="https://paperswithcode.co/api/v1/papers/2612.00985/leaderboard-badge-link?eval=51835"><img src="https://img.shields.io/badge/ScreenSpot--v2%20mobile%20%C2%B7%20HD--1.0-96.81%25-111111?style=flat-square" alt="ScreenSpot-v2 mobile, Manina-4B-HD-1.0: 96.81%"></a>
  <img src="https://img.shields.io/badge/iPhone-AirPlay-111111?style=flat-square&logo=apple" alt="iPhone over AirPlay">
  <img src="https://img.shields.io/badge/Android-adb-111111?style=flat-square&logo=android" alt="Android over adb">
</p>

[manina.ai](https://manina.ai) · [English](README.md) · 简体中文 · [Tiếng Việt](README.vi.md)

</div>

**[Skydive for phones](#skydive)** — 在电脑上运行 `manina skydive`，输入或说出「打开设置」，确认 iPhone 或安卓手机上出现「设置」页面。这个实验功能由 Manina 独立开发，需要有 Skydive 访问权限的 ChatGPT 账号。

<p align="center">
  <img src="assets/promo-demo.gif" width="100%" alt="iPhone 15 真机实跑（Manina-4B-Lite 驱动）：在 Amazon、Walmart、Target 和 Best Buy 四家商店同步对比 AirTag 四件装价格，选出支持次日达的 Walmart 并加入购物车">
</p>
<p align="center"><sub>iPhone 15 真机实跑（Manina-4B-Lite 驱动，加速播放）：四家商店同步比价，并将次日达最低价加入购物车。</sub></p>

## 快速上手：5 行代码定位一个元素

先在 [manina.ai/llm](https://manina.ai/zh/llm?utm_source=github&utm_medium=readme&utm_content=manina-zh-quickstart) 拿一个 API key，再把截图和一句话描述的目标发给 `POST /v1/locate`：

```python
import base64, requests
img = base64.b64encode(open("screenshot.png", "rb").read()).decode()
r = requests.post("https://llm.manina.ai/v1/locate", json={"image": img, "text": "蓝色的登录按钮"},
                  headers={"Authorization": "Bearer hsk_live_..."}).json()
print(r["point"] if r["on_screen"] else "不在屏幕上")  # {'x': 1203, 'y': 330}
```

`point` 是点击位置，单位是你发送的截图的像素；`on_screen` 为 `false` 时不要点。每次成功应答 $0.0003，出错不收费，符合条件的新账号可获 $0.10 注册额度。完整说明：[Locate API](https://manina.ai/zh/docs/api-locate)。

官方测试插件 · [Appium](https://github.com/Manina-AI/appium-manina-plugin) · [uiautomator2](https://github.com/Manina-AI/uiautomator2-manina) · [WebdriverIO](https://github.com/Manina-AI/wdio-manina-service) · [Robot Framework](https://github.com/Manina-AI/robotframework-maninalibrary)

## 为什么用 Manina

Manina 看的是手机屏幕的实时视频，不是截图；动手的是专门为手机训练的模型。

| | **Manina** | 基于截图的手机 agent<br><sub>adb screencap、WebDriverAgent / XCUITest</sub> |
|---|---|---|
| **Android 画面** | **H.264 视频流**（[scrcpy](https://github.com/Genymobile/scrcpy) 的服务端）：**每帧约 40 ms** | `adb screencap`：每张截图 400 到 1400 ms |
| **Android 点击** | **自带一块触摸屏**（UHID）：点击像手指一样到达，没有注入事件 | 注入的 `input tap` 事件 |
| **iPhone 画面** | **AirPlay 实时镜像**，直接投到你的 Mac 或 Windows 电脑 | 由签名的调试辅助程序（WebDriverAgent）截图 |
| **iPhone 准备** | 蓝牙**配对一次**，从控制中心镜像 | Xcode、开发者模式、签名的辅助 App |
| **模型** | **Manina 自己的手机模型**，专为在手机屏幕上定位和操作训练 | 通用视觉模型 |
| **Coding agent** | `manina skill install`，支持 Claude Code 和 Codex；或 MCP server `manina mcp` | 不一定 |

<sub>Android 帧耗时：同一任务在 Redmi Note 11 上跑四次，ABBA 交替（[测量方法](docs/phones.md)）。</sub>

## 模型

| 模型 | 是什么 | 链接 |
|---|---|---|
| **Manina&#8209;4B&#8209;Lite&#8209;1.0** | 任务实际运行的模型：实时手机操作的 Locate & Act，由你的 Manina 账号调用。 | [价格](https://manina.ai/docs/models?ref=github-manina) · [Playground](https://manina.ai/zh/llm?ref=github-manina&utm_source=github&utm_medium=readme&utm_content=manina-zh-models) |
| **Manina&#8209;4B&#8209;HD&#8209;2.0** | 基于 Qwen3.5-4B 的开源权重 4B grounding 模型，覆盖手机、网页和 4K 桌面屏幕，可直接在 `transformers`、vLLM、llama.cpp、Ollama 和 LM Studio 中运行。开启 AutoZoom（两次推理）：ScreenSpot-v2 mobile **95.21%**、OSWorld-G-Refined **76.60%**、ScreenSpot-Pro **70.46%**。官方 GGUF Q4_K_M（2.7 GB）：ScreenSpot-v2 全部 1,272 题 94.34%。 | [🤗&nbsp;权重](https://huggingface.co/manina-ai/Manina-4B-HD-2.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;GGUF](https://huggingface.co/manina-ai/Manina-4B-HD-2.0-GGUF?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-2.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) |
| **Manina&#8209;4B&#8209;HD&#8209;1.0** | 开源权重的 4B grounding 模型，1,280 视觉 token 单次推理：ScreenSpot-v2 mobile **96.81%**（arXiv 报告中的数字）。 | [🤗&nbsp;权重](https://huggingface.co/manina-ai/Manina-4B-HD-1.0?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [🤗&nbsp;Demo](https://huggingface.co/spaces/henryht11111/Manina-4B-HD-1.0-Demo?utm_source=github&utm_medium=readme&utm_campaign=manina-cli) · [📄&nbsp;arXiv](https://arxiv.org/abs/2612.00985) |

## 安装

在 macOS（13 Ventura 及以上）或 Linux 上：

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

或者用 [Homebrew](https://brew.sh)（macOS 或 Linux；用 `brew upgrade manina` 更新）：

```sh
brew install Manina-AI/tap/manina
```

在 Windows 10 或 11（x64）上，在 PowerShell 里：

```powershell
irm https://manina.ai/install.ps1 | iex
```

随后 Windows 会请求一次管理员权限，让 iPhone 的画面能通过防火墙。

也可以在装有 Node.js 18 或更新版本的任何系统上用 npm 安装：`npm i -g manina`，以后用 `npm i -g manina@latest` 更新。

## 开始

```sh
manina
```

第一次打开时，它用一张清单带你走完三步，每一步做完自动进入下一步：按回车打开登录页，接着按当前提示连接手机，然后输入目标。

```
Welcome to Manina   step 2 of 3

    ✓ 1  Sign in               you@example.com
    ⠋ 2  Connect your iPhone   advances automatically
         ! iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring  (check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback)
         ⠋ iPhone: Control Centre → Screen Mirroring → Manina  (on the same Wi-Fi as this Mac)
         No phone at hand? Boot an iOS Simulator in Xcode: it is used by itself, no pairing. Or try the Phone-Use LLM on a screenshot at https://manina.ai/llm/screenshot-to-coordinates
    · 3  Give it a goal        in a sentence: “Open Settings and go to Wi-Fi”
```

任务用 Manina 自己的模型运行，费用记在你的 Manina 账号上（[价格](https://manina.ai/docs/models)）。符合条件的新账号可获 $0.10 注册额度，优先使用。用 `manina login` 登录，`manina auth` 查看余额。[充值](https://manina.ai/account/billing?amount=10)（最低 $10）前，先核对浏览器账号与 `manina auth` 显示的账号是否一致。付款后用 `manina auth` 确认余额，再查看手机当前画面，只重试尚未完成的步骤。

手边还没有手机？在装了 Xcode 的 Mac 上启动一台 iOS 模拟器（在 Xcode 里，或 `open -a Simulator`），Manina 会自动用它，不用配对（[iOS 模拟器](#ios-模拟器)）。在任何电脑上，都可以先在 [manina.ai/llm/screenshot-to-coordinates](https://manina.ai/llm/screenshot-to-coordinates?utm_source=github&utm_medium=readme&utm_content=manina-zh-no-phone) 用自己的截图试 the Phone-Use LLM。

## 连接手机

### iPhone

手机设置分步教程（iPhone 和安卓）：[manina.ai/zh/docs/manina-cli#设置手机](https://manina.ai/zh/docs/manina-cli#设置手机)。

iPhone 需要一台 Mac，或者一台带蓝牙的 Windows 电脑（大多数笔记本都有；不用加任何硬件，手机也不用开开发者模式）。在电脑上的 `manina` 里，登录之后如果还没有可用的手机，它会显示当前操作。用 `/connect` 再次显示提示，或用 `manina iphone pair` 查看完整清单。

```
Connect your iPhone
    ! iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring  (check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback)
    ⠋ iPhone: Control Centre → Screen Mirroring → Manina  (on the same Wi-Fi as this Mac)
```

首次配对时，在 iPhone 上按这个顺序操作：先打开缩放，再开启屏幕镜像，最后到 **设置 → 蓝牙** 配对。蓝牙放在最后，是因为一连上 Manina 就会检查触控，没开缩放或辅助触控的手机可能被拒绝。

使用触控时，请打开 **设置 → 辅助功能 → 缩放**，将最大缩放级别调至最低，打开“镜像时显示”（如有），隐藏缩放控制器。在开启屏幕镜像前后，都请确认真屏为 **1.0×**。Manina 会把模型决定的操作作为触控发送，无需辅助触控悬浮按钮。请直接在手机上确认画面没有放大，镜像画面可能始终显示正常大小。

若手机画面已放大，请在手机上选择“缩小”。若输入暂停，关闭缩放菜单，在手机上确认已恢复 **1.0×** 后再运行 `manina iphone confirm-zoom`。Manina 不会替你开启缩放。

首次轻点后约一秒内画面没有变化，Manina 会为这台手机记住指针模式。不会自动重试这次轻点。请在手机上核对结果后再继续。使用指针时请打开 **辅助功能 → 触控 → 辅助触控**。若 `manina doctor` 提示仍在使用旧配对，请在蓝牙设置中忽略这台电脑，再重新配对以启用触控。

Mac 上蓝牙未打开或未授权时，系统设置会直接打开到对应页面。iPhone 的蓝牙列表里，电脑以它自己的名字出现（Mac 或 PC 的名字，不是“Manina”），步骤里会写明要点哪个名字、屏幕镜像里选哪个接收器。Windows 电脑上：在 iPhone 上点配对即可，电脑上不用点任何东西。手机和电脑要在同一个 Wi-Fi。
配对只需一次；之后只要手机在镜像，Manina 就能使用它，输入框下面那一行会显示 `iPhone ready`，或者缺什么、下一步做什么。配对之后 iPhone 会自己重新连上蓝牙：之后只需开启屏幕镜像，不要再去 设置 → 蓝牙 里点这台电脑（它可能仍列在“其他设备”下，点它只会提示“配对时间过长”，配对本身不受影响）。Manina 的接收端（“Manina NAME”）在首次配对前要等 `manina iphone pair` 开始后、之后在 Manina 的服务运行时才会出现在屏幕镜像列表里；列表里 Mac 自己的名字是 macOS 的接收端，不是 Manina 的。
支持没有 Home 键的 iPhone（iPhone X 及以后）。再加一部 iPhone：`manina iphone pair 名字`，之后用 `--phone iphone:名字`（[详见](docs/cli.md#pairing-an-iphone)）。

### Android

可以从 Mac 或 Windows 电脑使用（屏幕以视频流传回），也可以从 Linux 使用（截图方式，尚未测试）。
还没有 adb？`manina android setup` 会为 Manina 下载 Google 的 [platform-tools](https://developer.android.com/tools/adb)。
打开 USB 调试，插上手机，在手机弹出的提示上点「允许」（`manina doctor` 会说还缺哪一步）。或者通过 Wi-Fi（Android 11
及以上），用 **无线调试** 里的配对码：

```sh
manina android pair HOST:PORT CODE
manina android connect HOST:PORT
```

### iOS 模拟器

在装有 Xcode 的 Mac 上，已启动的模拟器也是一部手机：命令后加 `--phone simulator`。它是这里唯一的手机时，不加 `--phone` 的命令和任务都会用它。`xcode-select` 指向 Command Line Tools 时，也会用 /Applications 里的 Xcode。

`manina push FILE` 把这台电脑上的文件放到手机上：Android 放进 Download，iPhone 由默认浏览器存进“文件”（Safari：“下载”；Chrome：“我的 iPhone”→“Chrome”）（手机和电脑要连同一个 Wi-Fi）。模拟器上，照片或视频会放进“照片”；其他文件请拖到模拟器窗口上。

`manina devices` 列出这台电脑能连到的手机，`manina doctor` 说明哪里有问题，以及每一项下一步怎么做。

## 第一个任务

在 `manina` 里用一句话输入要做的事，计划和每一步会一条条出现。任务执行中，输入的内容会修改它；连按两次 Esc 停止；`/help` 列出其余命令。也可以一行完成：

```sh
manina run "打开设置，进入 WLAN"
```

`manina web` 在浏览器里显示同样的内容，旁边是手机画面。

## Skydive

先在电脑上[安装 Manina](#安装)。此实验功能使用未公开的接口，随时可能变更或停用。能否使用取决于你的 ChatGPT 套餐、账号和所在地区。
Manina 内置音视频支持，无需安装 Python 或 uv。只有 Skydive 命令会使用这条连接，`run`、`find`、`find --tap` 和 MCP 的默认模型保持不变。

1. [安卓手机](#android)请开启 USB 调试并连接电脑。iPhone 首次运行 `manina iphone pair`，按 [iPhone 设置步骤](#iphone)配对。打开辅助触控，在「控制中心 → 屏幕镜像」选择 Manina 接收端。运行 `manina devices` 检查连接。
2. 如果尚未登录，运行 `manina login openai-codex` 并用 ChatGPT 登录（本机 Codex CLI 的登录也可以用）。运行 `manina skydive check` 查看会使用哪个登录。
3. 运行 `manina skydive`，在 `127.0.0.1` 的本地页面按提示选择手机。输入**打开设置**并按回车，在屏幕旁查看操作记录。也可以直接运行 `manina skydive "打开设置" --phone iphone`。
4. 点击**语音**，允许使用麦克风，看到**正在听**后说出指令。点击**静音**暂停麦克风，点击**停止**结束会话。

**会话期间，OpenAI 会收到实时屏幕、指令以及语音模式下的麦克风音频。**
Skydive 会直接操作，无需逐步确认。请全程留意操作，避免屏幕显示敏感信息。

如果没有画面，请重新连接蓝牙，确认手机和电脑在同一 Wi-Fi 下，重新选择屏幕镜像接收端，并运行 `manina doctor` 排查。
Codex CLI 的登录过期时运行一次 `codex` 续上。检查通过仅表示已登录，启动时报 HTTP 403 或 404 可能表示账号或地区尚未开放。
语音连接失败时，请检查麦克风权限及网络是否允许 WebRTC 使用 UDP。[了解更多](docs/skydive.md)。

## 在 coding agent 里使用

```sh
manina skill install      # 给 Claude Code 和 Codex 安装；只给一个用 `manina skill install claude`
```

然后新开一个 Claude Code 或 Codex 会话，告诉它：“打开我 iPhone 上的设置，告诉我 iOS 版本。”

Codex 默认在不能联网的沙箱里跑命令，而 `manina` 要连它在本机的服务：在 `~/.codex/config.toml` 的
`[sandbox_workspace_write]` 下加 `network_access = true`，或者改用下面的 MCP server。

其他能读 skill 的 Agent（Cursor、Gemini CLI、OpenClaw 等）用 `npx skills add Manina-AI/manina` 装同一个 skill。

两步以上的任务做完后，skill 会用 `manina storyboard` 把每一步的截图并排拼成一张回放图（标出点击和拖动的位置，中英文标签自动选择）。
说“不要拼图”就不拼。滚动选择器（滚轮）或页面里单独滚动的列表时，它用 `manina drag … --scroll` 拖动。

在 ADE / Agent 工作台里用（Claude Code 桌面版、Codex app、Cursor、Cline、Roo Code、Orca、Conductor），包括多个 Agent 在并行 worktree 里时怎么分手机：见 [在 ADE 里使用 Manina](docs/ade.md)（英文）。

<details>
<summary>或者装成 Claude Code 插件（skill 和 MCP server 一起装）</summary>

先装好上面的 Manina，再在 Claude Code 里输入这两条（不是终端）。插件带 `phone` skill 和 `manina mcp` 这个 MCP server，会跟着本仓库自动更新。

```text
/plugin marketplace add Manina-AI/manina
/plugin install manina@manina-ai
```

Claude Code 2.1.275 及以上一条就够：`/plugin install manina --marketplace Manina-AI/manina`（[详见](docs/claude-plugin.md)，英文）。

</details>

<details>
<summary>或者作为 MCP server 接入（Claude Code、Codex、Cursor 等）</summary>

`manina mcp` 把同样的命令作为 MCP 工具提供，Manina 的模型优先：`run` 一个任务，`find_tap` 点一个用文字描述的东西，`screen` 以文字读屏幕，以及输入、滑动、返回、回主屏、等待文字、把文件放到手机上、列出手机。skill 和 MCP 用一个就够；两个一起也能用，只是同样的话说两遍。

```sh
claude mcp add manina -- manina mcp      # Claude Code
```

Codex 写进 `~/.codex/config.toml`（一个任务要跑几分钟，Codex 默认等一个工具 60 秒就不等了）：

```toml
[mcp_servers.manina]
command = "manina"
args = ["mcp"]
tool_timeout_sec = 600
```

Cursor：[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=manina&config=eyJjb21tYW5kIjoibWFuaW5hIiwiYXJncyI6WyJtY3AiXX0%3D)，或写进 `.cursor/mcp.json`；其他客户端用同样的 JSON：`{"mcpServers": {"manina": {"command": "manina", "args": ["mcp"]}}}`。先在终端里配对手机、登录。全部工具见 [docs/mcp.md](docs/mcp.md)（英文）。

</details>

## 从远程 Agent 控制（Tailscale）

<p align="center">
  <a href="https://www.youtube.com/watch?v=YK6IoZD-XiA"><img src="assets/remote-agent.gif" width="100%" alt="Grok 作为远程 Agent，通过 manina remote 连上 iPhone 15 Pro，打开信息并读回验证码和截图"></a>
  <br><sub>Grok 读取真机 iPhone 上的验证码（已加速；<a href="https://www.youtube.com/watch?v=YK6IoZD-XiA">YouTube 观看</a>）</sub>
</p>

让跑在另一台机器或云端上的个人 Agent —— 例如 **Grok、Muse、OpenClaw、Claude Code、Codex**，或同一 Tailscale 内网里的任意 Bot —— 直接操控连在这台电脑上的真机：

1. 在连着手机的电脑上运行：

```sh
manina remote setup   # 通过 Tailscale Serve 暴露本机服务并生成短期接入短链
```

2. 把输出的一句话短链直接粘给远程 Agent：

```text
Read https://manina.ai/r/<code> to control my phone via Manina.
```

3. Agent 确认连上后，直接派任务即可（例如：“打开短信告诉我最新的 6 位验证码，完成后发一张截图给我”）。Agent 默认走 **Planner 模式（`POST /runs`）**，多步操作在本机高速执行，完成后自动回传终态截图。

- Agent 必须跑在你 Tailscale 内网里的机器上（装了 Tailscale 的 VPS 或电脑）：Tailscale Serve 不对公网开放，浏览器里的聊天 Agent 从它服务商的服务器发请求，连不到。
- 每个打开链接的 Agent 拿到自己的 Token，默认**只读**（能看手机和屏幕）。把它显示的指纹和 `manina remote list` 对一下，再 `manina remote allow CLIENT` 允许它点按、输入、跑任务；`manina remote revoke CLIENT` 从它的下一个请求起断开。客户端永远拿不到只属于你的权限（历史、配对、登录、设置、关掉服务）；`manina remote setup --phone NAME` 把所有客户端限制在那台手机上。
- 常用命令：`manina remote link` 重新生成一次性短链；`manina remote status` / `off` 查看或关闭；`manina remote connect URL TOKEN` 让另一台电脑的 CLI 直接连过来。
- 从只有一个共享 Token 的旧版本升级：旧 Token 继续可用并提示一次；`manina remote rotate` 关掉它并生成新链接，让每个 Agent 换成自己的 Token（[详见](docs/cli.md#clients-scopes-and-approval)）。
- **隐私与数据声明**：`manina remote` **不会**通过 Manina AI 的服务器中转你的任何远程流量、截图或 Bearer Token。临时短链 `manina.ai/r/<code>` 仅暂存几分钟过期的跳转地址（**从不存储你的 Token**），到期自动清除；加 `--direct` 可完全跳过短链跳转（[详见](docs/cli.md#remote-access-over-tailscale)）。

## 更多

以下文档为英文：

- [Using Manina](docs/cli.md)：安装和更新、配对的细节、agent 使用手机的两种方式、[做之前会问什么](docs/cli.md#what-it-asks-before-doing)、[限制](docs/cli.md#limits)、全部[命令](docs/cli.md#commands)、[自己的模型服务](docs/cli.md#advanced-models-of-your-own)
- [Your data](docs/data.md)：Manina 保存和发送什么、匿名使用统计、本地服务进程如何工作
- [CONTRIBUTING.md](CONTRIBUTING.md)：从源码运行、构建、测试、发布；其余见 [docs/](docs/README.md)
- [CHANGELOG.md](CHANGELOG.md)：每个版本的改动
- [n8n template](https://n8n.io/workflows/25207-post-instagram-reels-and-tiktok-videos-from-iphone-with-manina-ai/)：从你的 iPhone 发布视频到 Instagram Reels 或 TikTok（[Setup guide](https://manina.ai/docs/n8n)）
- 有问题或缺什么？`manina feedback ["哪里出了问题"]` 把它连同最近一次运行（另一次用 `manina feedback RUN_ID`）、Manina 版本和你的系统发给开发者，你先看到要发什么、按 Enter 才发；不需要账号（`--github` 改为打开一个 GitHub issue）。也可以自己[提一个 issue](https://github.com/Manina-AI/manina/issues)，附上 `manina version`、`manina doctor` 中失败的那项检查、你预期的结果和实际发生的情况。发布前请删掉账号和设备信息。

## Manina 全家

- **[ESP32 iPhone Agent](https://github.com/onehumanbeing/esp32-iphone-agent)**：同一个 agent 跑在 iPhone 自己身上，一块 $7 的 ESP32-S3 板子当它的眼睛（AirPlay）和手（USB 或蓝牙 HID），配 iPhone 和 Android App。
- **[Playground](https://manina.ai/zh/llm?ref=github-manina&utm_source=github&utm_medium=readme&utm_content=manina-zh-playground)**：在浏览器里通过 USB 让 Android 手机跑任务。
- **[Manina API](https://manina.ai/docs?ref=github-manina)**：Manina 背后的模型，接进你自己的 agent。

## 许可证

**源码公开，[BUSL-1.1](LICENSE)。** 可以使用、修改，也可以用于生产，包括在组织内部使用。**竞品不可商用**：以托管或嵌入的方式向第三方提供
Manina，作为与 Manina AI 自身付费产品竞争的付费产品，需要另行取得许可。某个版本首次按 BUSL 发布满四年后，按
[Apache License 2.0](LICENSES/Apache-2.0.txt) 开源。

0.2.0 版以及 0.2.1-rc.1 至 0.2.1-rc.4 这四个标签下的代码仍适用 [MIT 许可证](LICENSES/MIT.txt)。

<details>
<summary>AirPlay 接收端（GPL-3.0）与第三方许可证</summary>

`native/airplay` 里的 AirPlay 接收端链接了 [UxPlay](https://github.com/FDH2/UxPlay)，采用 GPL-3.0，见[它的许可证](native/airplay/LICENSE)：它作为独立的程序构建和分发，由服务进程启动并通过管道通信。Mac 压缩包里它是 `native/receiver`，源码在旁边的 `native/receiver-source/`，`native/SOURCE.receiver` 写明怎么构建。正式发布的版本里，这份源码也是本仓库 tag `vX.Y.Z` 下的 `native/airplay/`（怎么构建见它的 [README](native/airplay/README.md)），release 页面附带它和 UxPlay 的源码；不是正式发布的构建不写 tag，只写构建所用的 commit。它由 UxPlay 的库构建，其中包含 csrp（MIT）和 llhttp（MIT），并静态链接 libplist（LGPL-2.1-or-later）和 OpenSSL（Apache-2.0）；它们的许可声明在压缩包的 `THIRD_PARTY_LICENSES.txt` 里。

</details>

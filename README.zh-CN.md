# manina

[English](README.md) · 简体中文

**手机版 opencode。** 说一句要做什么，Manina 就在终端里替你操作手机。不需要额外硬件：接上一个模型，直接控制手机。

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Android](https://img.shields.io/badge/Android-adb-3DDC84?logo=android&logoColor=white)](https://developer.android.com/tools/adb)
[![iPhone](https://img.shields.io/badge/iPhone-AirPlay-000000?logo=apple&logoColor=white)](#支持的手机)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)

<!-- 官网、文档、演示视频链接预留，发布时补上。 -->

```sh
manina auth login
manina run "打开设置，进入 WLAN"
```

每一步由规划器写计划，执行器根据当前屏幕选下一个动作，手机执行。登录 Manina 账号后两者都由账号提供；也可以用 API key 接入自己的模型。

## 支持的手机

| 手机 | 运行环境 | 连接方式 |
|---|---|---|
| Android | macOS、Linux、Windows | USB 调试，通过 `adb`（platform-tools） |
| iPhone | macOS | 手机通过 AirPlay 把屏幕镜像到 Mac，Mac 作为它的蓝牙键盘和指针 |

Android 输入中文等非 ASCII 字符需要 [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard)。

## 安装

```sh
npm i -g manina
```

需要 Node.js 18 或更新版本。也可以自己从 [release](https://github.com/Manina-AI/manina/releases) 下载压缩包：解压后把 `manina` 放进 `PATH`（在 Mac 上要把 `native/` 留在它旁边，驱动 iPhone 靠的就是它）。

从源码运行需要 [Bun](https://bun.sh) 1.4 或更新版本：

```sh
bun install
bun run dev version            # 从源码运行：bun run dev <命令>
bun run build                  # 或者把程序构建到 dist/版本号/
```

从源码使用 iPhone 还要构建 Mac 上的辅助程序：`native/build.sh`（需要 Xcode Command Line Tools，以及
`brew install cmake pkg-config openssl libplist`）。在 Mac 上 `bun run build` 也会构建它们，所以需要同样的工具。

## 快速上手

```sh
manina auth login                 # 选择 Manina（打开浏览器）或自己的模型服务
manina devices
manina run "打开设置，进入 WLAN"
manina intents add "Wi-Fi 检查" "打开设置，进入 WLAN" --daily 08:30
manina schedule install           # 定时任务从此在后台运行（launchd / systemd）
manina history
```

任何命令加 `--json` 都输出 JSON。`MANINA_CONFIG_DIR` 指定配置目录（凭据、历史、意图）；`MANINA_DEBUG=目录` 把每一步发给模型的图片存到该目录。

## 模型服务

`manina auth login` 列出可以接入的服务，`manina auth login 名称` 直接接入某一个。提供哪些服务由 `packages/core/src/models.ts` 决定；每个内置聊天服务有哪些模型、怎么调用，来自 [pi-ai](https://github.com/earendil-works/pi)，TypeSafe 则在该文件里定义。

| 服务 | 作用 | 接入方式 |
|---|---|---|
| `manina` | 规划和执行，从账号扣费 | 浏览器里的登录页 |
| `typesafe` | 执行（Jev） | API key，或环境变量 `TYPESAFE_API_KEY` |
| 其他任意服务（`openai`、`anthropic`、`google`、`deepseek`、`openrouter` 等） | 规划；用能看图的模型执行 | API key；没有保存 key 时用该服务自己的环境变量（`OPENAI_API_KEY` 等） |
| 自己的接口 | 同上 | `manina auth login ID --api 地址 --model 模型 [--vision]` |

模型写成 `服务/模型`。`manina models [服务]` 列出模型，并标出能看图的。

```sh
manina auth login deepseek
manina auth login openrouter
manina auth use --actor openrouter/qwen/qwen3-vl-235b-a22b-instruct --planner deepseek/deepseek-chat
```

没有指定时，执行器在已登录的情况下是 Manina，否则是已接入的 TypeSafe；规划器在执行器是 Manina 时用账号的，否则用已接入的 DeepSeek。`--planner none` 表示不规划：目标本身就是唯一的一步，除非用 `--steps` 给出步骤。选择保存在配置目录的 `manina.json`，自己的服务也写在这里，格式与 opencode 的配置一致：

```json
{
  "actor": "lab/qwen-vl",
  "provider": { "lab": { "api": "https://lab.example/v1", "models": { "qwen-vl": { "vision": true } } } }
}
```

自己的服务使用 OpenAI 的 chat completions 接口（`api` 是下面有 `/chat/completions` 的那一级地址），或 Anthropic 的 messages 接口（`"npm": "@ai-sdk/anthropic"`，`api` 是下面有 `/v1/messages` 的那一级地址）。像 Jev 那样回答屏幕问题的模型用 `"npm": "typesafe-system-one"` 添加（`api` 是下面有 `/systemone` 的那一级地址），之后和 `typesafe` 一样可以作为执行器。屏幕截图会发送给执行器，目标文字会发送给规划器。通用视觉模型点得准不准，取决于它在图片上定位的能力。

没有 Manina 账号时，所有数据只留在这台电脑上。登录后，意图由账号保存，每次运行也会出现在账号的历史记录里。

一次运行的记录包括目标、计划和每一步，以及某一步键入的文字。它保存在配置目录的 `runs.jsonl` 里；登录后，账号的历史记录里有目标、计划和每一步做了什么，不含单独记录的键入文字，但计划和步骤的说明里仍可能引用要键入的内容。只有 `MANINA_DEBUG` 指定了目录时，屏幕截图才会保存到那里。

## iPhone

在与手机同一 Wi-Fi 的 Mac 上：

```sh
manina iphone pair
```

接下来三分钟内允许一部手机配对，第一个开始镜像的手机成为唯一被接受的那一部：

1. iPhone「设置 → 蓝牙」：选择 **Manina**（可能显示为这台 Mac 的名称），点「配对」。运行命令的终端有「辅助功能」权限时，Mac 自己弹出的请求会自动确认；否则请手动点「连接」。
2.「控制中心 → 屏幕镜像」选择 **Manina**。
3.「设置 → 辅助功能 → 触控 → 辅助触控」：打开，这样指针才会显示。

配对只需一次。之后手机会自行重连，只要它在镜像，`manina run "..." --phone iphone` 就能用。`manina iphone status` 说明还缺什么；`manina iphone shot 文件` 保存当前屏幕；`manina iphone forget` 之后不再接受任何手机，直到下一次 `pair`。

- 点击是闭环的：先在镜像画面里找到指针的实际位置，修正后再点。指针行程按 iPhone 15 Pro Max 的默认跟踪速度测得；其他机型或速度可设置 `MANINA_POINTER="x0 宽 高"`（指针单位）。
- 打开 App：从底部横条上滑回主屏幕，用 Cmd+Space 调出搜索，键入名称，再点搜索结果里的图标。
- 文字可以输入英文，也可以通过简体拼音键盘输入中文（iPhone 的键盘列表里要有它）：候选栏由 Mac 自带的文字识别读出，再选中对应的候选。
- 手机按它在局域网里的地址被接受。地址变了之后，重新运行 `manina iphone pair` 并开始镜像。
- 配对用到了 CoreBluetooth 的一个非公开类，macOS 更新后这里可能需要调整。

## 命令

| 命令 | |
|---|---|
| `auth login [服务]`、`auth list`、`auth logout [服务]`、`auth use` | 这台电脑接入了什么 |
| `models [服务]` | 某个服务的模型，或所有已接入服务的模型 |
| `devices` | 这台电脑能连到的手机 |
| `run "目标" [--steps 文件\|-] [--phone android[:序列号]\|iphone] [--mode ask\|auto\|always] [--max-steps N] [--save 名称]` | 执行一个任务；只有以 `done` 结束时退出码为 0 |
| `send [运行] "消息"`、`runs` | 修改正在执行的任务；列出正在进行的运行 |
| `find "找什么" [--tap] [--phone P]` | 某样东西现在在屏幕的什么位置；`--tap` 会点它 |
| `intents [list]`、`intents add 名称 "目标" [--steps 文件] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`、`intents run 名称`、`intents rm 名称` | 保存的意图 |
| `schedule [list]`、`schedule install\|uninstall`、`schedule run` | 这台电脑上的定时任务 |
| `history [list]`、`history show ID\|latest`、`history export [--output 文件]` | 这台电脑上的运行记录 |
| `iphone pair\|status\|forget`、`iphone shot 文件`、`iphone input 命令` | iPhone（在 Mac 上） |
| `serve [--schedules] [--stop]` | 服务进程（需要时自动启动） |

一次运行以 `done`、`needs`（某一步交还给人：执行器没把握，或手机做不了；在终端里会直接问你）、`error`、`stopped`（Ctrl-C）或 `max_steps` 结束。每部手机同时只能有一次运行，第二次会被拒绝。

任务执行中可以修改：在 `manina run` 的终端里直接输入消息并回车（比如“不是这个，第二个结果”），或在另一个终端执行 `manina send "消息"`（同时有多个运行时用 `manina send 运行 "消息"`，`manina runs` 列出它们）。正在做的那一步会先做完，从下一步起消息和目标一起生效：计划会重写；无法重写时（你自己给的 `--steps`，或没有规划器）运行会说明，看屏幕的模型仍然会收到这条消息。消息不会被当作对运行提问的回答，提问只接受 `y` 或 `n`。消息和运行一起保存在这台电脑的历史里，账号的 History 不显示它们。

一次运行不问你能做多少，由模式决定，用 `manina mode ask|auto|always` 设置（或在一次运行上加 `--mode`）：

| 模式 | Manina 不确定的步骤 | 会发布、发送、付款或删除的步骤 |
|---|---|---|
| `ask`（默认） | 问你 | 问你 |
| `auto` | 直接做 | 目标本身要求这类操作时直接做，否则问你 |
| `always` | 直接做 | 直接做 |

这类步骤按计划步骤的用词识别。没有人可问时（定时任务、管道、`--json`），本该问你的步骤会留给你，运行以 `needs` 结束。连续五步没有在手机上做任何操作、屏幕也没有变化的运行也会以 `needs` 结束，并说明卡住了。

`--max-steps` 默认 **100**：我们测试中的任务需要 3 到 10 步，100 是最长任务的 10 倍。它只用来在花费变多之前停掉原地打转的运行，并说明原因。`--max-steps 0` 取消限制。

## 工作方式

这台电脑上的一个服务进程持有手机并执行任务；每条命令都是它的客户端，它没在运行时会被自动启动。它只监听 `127.0.0.1`，每个请求都要带配置目录里 `server.json`（权限 0600）中的令牌。发起任务的终端关闭后任务继续执行；任务的事件（计划、步骤、提问、结束）是一条 server-sent events 流，其他客户端也可以跟随并回答。`manina serve --stop` 结束服务进程。

`manina auth login manina` 打开登录页；你允许这台电脑之后，页面把会话发到 `127.0.0.1` 上一个一次性端口。凭据保存在配置目录的 `auth.json`（权限 0600）。

## 使用统计

正式发布的版本会向 PostHog 发送匿名使用统计：运行了哪条命令（`run`、`iphone pair` 等）、是否成功，以及每次任务怎么结束（状态、步数、秒数、Android 还是 iPhone、自动规划还是你自己的步骤），附带版本号和操作系统。从不发送任务目标、步骤内容、屏幕、App、账号、密钥、设备或错误信息；标识是本机随机生成的。第一次发送时会提示。`manina telemetry off`、`DO_NOT_TRACK=1` 或 `MANINA_TELEMETRY=0` 可关闭；`manina telemetry` 查看是否开启。从源码构建的版本没有 key，不发送任何东西。

## 开发

```
apps/cli             命令行
apps/server          HTTP 接口和事件流、调度器、后台服务
packages/core        运行循环、模型服务、手机（Android、iPhone）、意图、定时、历史
packages/contracts   服务端和各客户端之间的约定：请求的 schema 和返回的类型
packages/client      只用 fetch 的服务端客户端，终端、浏览器、桌面应用都能用
native/helper        Swift：蓝牙键盘和指针、视频解码、文字识别（macOS）
native/airplay       C：AirPlay 接收端，基于 UxPlay 构建（macOS）
```

`bun test` 和 `bun run typecheck` 检查全部代码；Mac 辅助程序的测试在 `native/build.sh` 构建出它们之后才会运行。

发布：在 [CHANGELOG.md](CHANGELOG.md) 加一节 `## X.Y.Z`，把每个 `package.json` 的版本号改好并合并，然后推送 tag `vX.Y.Z`。[发布流程](.github/workflows/release.yml)在各平台自己的 runner 上构建（两个 Mac 压缩包在 `native/` 里带辅助程序），就地运行构建出的程序，把压缩包和 `SHA256SUMS` 发布为 GitHub release，并发布 npm 包：它是一个启动器，从 release 下载对应版本的压缩包并用 `SHA256SUMS` 校验。改动了流程文件、`scripts/`、`native/` 或 `npm/` 的 PR 会跑同样的构建，但不发布。`bun run build [目标...]` 在本机构建压缩包。发布的版本从仓库变量 `MANINA_TELEMETRY_KEY`（PostHog 项目 “Manina CLI”）拿到使用统计的 key，见 `apps/cli/src/telemetry.ts`。

## 许可证

MIT，见 [LICENSE](LICENSE)。`native/airplay` 里的 AirPlay 接收端链接了 [UxPlay](https://github.com/FDH2/UxPlay)，采用 GPL-3.0，见[它的许可证](native/airplay/LICENSE)：它作为独立的程序构建和分发，由服务进程启动并通过管道通信。

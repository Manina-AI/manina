<div align="center">

<h1>manina</h1>

**让你的 coding agent 用上你的 iPhone。**

Manina 是给 coding agent（Claude Code、Codex）用的插件，让它们在你的 Mac 上使用一部真实的 iPhone。<br>
手机通过 AirPlay 把屏幕镜像到 Mac，Mac 作为它的蓝牙键盘和指针：不需要额外硬件。<br>
agent 可以自己一步步操作手机，也可以把整个任务交给 Manina 自己的模型。

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![iPhone](https://img.shields.io/badge/iPhone-AirPlay-000000?logo=apple&logoColor=white)](#2-配对-iphone)
[![License](https://img.shields.io/badge/license-BUSL--1.1-22c55e)](LICENSE)

[manina.ai](https://manina.ai) · [English](README.md) · 简体中文

</div>

先在 Mac 上[安装 Manina](#1-安装)，然后运行：

```sh
manina iphone pair             # 按提示在 iPhone 上配对并开启屏幕镜像
manina skill install           # 给 Claude Code 和 Codex 安装 skill
manina login                   # 可选：把整个任务交给 Manina 自己的模型
```

在这个终端里新开一个 Claude Code 或 Codex 会话，告诉它：“打开我 iPhone 上的设置，告诉我 iOS 版本。”

**目录：** [快速上手](#快速上手) · [使用手机的两种方式](#使用手机的两种方式) · [做之前会问什么](#做之前会问什么) ·
[限制](#限制) · [命令](#命令) · [你的数据](#你的数据) · [工作方式](#工作方式) · [高级：自己的模型服务](#高级自己的模型服务) ·
[反馈](#反馈) · [开发](#开发)

## 快速上手

### 1. 安装

在 macOS 或 Linux 上，一行即可，不需要 Node.js 或 npm：

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

它把最新的正式版装到 `~/.manina`，并把命令链接到 `~/.local/bin`（`MANINA_VERSION=X` 则安装 vX 这个发布版）。以后用
`manina update` 更新到最新的正式版。官网是 [manina.ai](https://manina.ai)。

同样的发布版也可以从 npm 安装（`npm i -g manina`，Node.js 18 或更新版本；用 `npm i -g manina@latest` 更新），或解压
[发布页](https://github.com/Manina-AI/manina/releases)上的压缩包；Windows 上请用这两种之一。解压出的目录请保持完整并放在
`PATH` 中，让 `manina` 和 `native/` 里驱动 iPhone 的辅助程序保持相邻。

0.2.1 之前的 Manina 服务进程无法告知自己是否有任务在进行，所以请在没有任务运行时更新到 0.2.1：否则新版本的命令会替换掉那个服务进程，
其中的任务也随之结束。

用 `manina help` 可查看已安装版本支持的命令。要从源码运行，见[开发](#开发)。

### 2. 配对 iPhone

在与手机同一 Wi-Fi 的 Mac 上：

```sh
manina iphone pair
```

接下来三分钟内允许一部手机配对，第一个开始镜像的手机成为唯一被接受的那一部：

1. iPhone **「设置 → 蓝牙」**：选择 **Manina**（可能显示为这台 Mac 的名称），点「配对」。运行命令的终端有「辅助功能」权限时，Mac 自己弹出的请求会自动确认；否则请手动点「连接」。
2. **「控制中心 → 屏幕镜像」**：选择 **Manina**。
3. **「设置 → 辅助功能 → 触控 → 辅助触控」**：打开，这样指针才会显示。Manina 看不到蓝牙指针并因此拒绝这部手机时，`manina doctor` 会说明，并列出要查的：先查辅助触控，再看屏幕是否静止，再查同一 Apple 账户的其他设备。要让手机重新连上：依次运行 `manina iphone forget`、`manina serve --stop`、`manina iphone pair`。只有正在配对的手机会被拒绝：之前已配对的手机，指针被挡住时（屏幕上盖着菜单或面板、画面在动）配对会保留，命令会说明看到了什么、要关掉什么。
4. 同一页的「指针设备」下，关掉 **「始终显示菜单」**（推荐）。这样连着 Manina 时辅助触控的悬浮按钮会隐藏，不会挡住 App 里的按钮，指针照常可用；没连 Manina 时按钮会重新显示。

配对只需一次。之后手机会自行重连，只要它在镜像，Manina 就能用它。

**不止一部 iPhone：** `manina iphone pair 名字` 用同样的步骤再配对一部，叫这个名字（最多 20 个字母、数字和 `-`），只是镜像时选 **Manina 名字**。之后每部都用 `--phone iphone:名字` 指定（第一部是 `iphone:main`；还没有配对任何 iPhone 时，`manina iphone pair 名字` 会把第一部叫这个名字，镜像时仍选 **Manina**）。`manina iphone rename 旧名 新名` 给一部改名，第一部也可以：配对和设置都保留，镜像的接收端也不变（`manina iphone status` 会说明选哪个），不用在手机上重新选；这部 iPhone 正在执行任务或命令时会被拒绝。各自可以同时执行任务。配对了多部时，只写 `--phone iphone` 会被拒绝并列出名字。`manina run "目标" --phone iphone:any` 按配对的先后，取第一部已连接、正在镜像、没在忙的 iPhone，并说出取的是哪一部（`iphone:名字`，`--json` 里是 `chosen`）；一部都没有时会被拒绝，并说明每部在做什么。`any` 和 `all` 不能用作名字。同一时间只能有一部在配对，一台 Mac 最多四部。每部 iPhone 的指针行程由 Manina 在第一个移动指针的命令之前自己测量（见下）。已在 iPhone 15 Pro Max（iOS 26）和 iPhone X（iOS 16.7）上一起试过：每个按键和指针报告只到达它的那部手机，两个同时用 `--phone iphone:any` 的任务各取一部且都以 `done` 结束；两个账号之间的测试（一部发消息、另一部收到）还没有试过。技能会教 coding agent 怎样用两部手机测试，比如一部发出的消息在另一部上收到。

| 命令 | |
|---|---|
| `manina devices` | 这台电脑能连到的手机 |
| `manina doctor` | 检查服务进程、蓝牙、镜像、读屏文字和账户，手机因看不到指针而被拒绝时也会说明，每项失败都给出下一步 |
| `manina iphone status [名字]` | 说明每部 iPhone 还缺什么 |
| `manina iphone shot 文件` | 保存当前屏幕 |
| `manina iphone forget [名字]` | 之后不再接受这部手机，直到它重新 `pair` |
| `manina iphone rename 旧名 新名` | 之后叫它新名（`--phone iphone:新名`）；配对、设置和接收端都保留 |
| `manina iphone pointer [名字] [measure]` | 每部 iPhone 的指针行程和来源；`measure` 重新测量 |

<details>
<summary>iPhone 是怎么被操作的</summary>

- **点击**是闭环的：先在镜像画面里找到指针的实际位置，修正后再点。`tap X Y` 和任务里的点击在没看到指针时仍会点；`tap --text` 不会，并说明原因。指针行程因机型和跟踪速度而不同：Manina 在每部 iPhone 上第一个移动指针的命令之前自己测量（约十二秒，`screen` 和 `wait` 不会触发；只移动指针，不点也不打字），并为那部 iPhone 记住；画面在动或指针被挡住时，保留原来的数值，之后的命令再试。`manina iphone pointer` 显示每部的数值和来源；`manina iphone pointer 名字 measure` 重新测量（比如改了跟踪速度之后），`manina iphone pointer 名字 X0 宽 高` 手动设置（优先于测得的），`default` 恢复为测量。环境变量 `MANINA_POINTER="x0 宽 高"`，或只给多台中的一台用的 `MANINA_POINTER_名字`（`iphone:work` 就是 `MANINA_POINTER_WORK`），优先于两者。
- **打开 App：** 在 `manina run` 里，从底部横条上滑回主屏幕，用 Cmd+Space 调出搜索，键入名称；能定位到图标就点它，否则按回车。
- **文字**可以输入英文，也可以通过简体拼音键盘输入中文（iPhone 的键盘列表里要有它）：候选栏由 Mac 自带的文字识别读出，再选中对应的候选。
- **网络：** 手机按它在局域网里的地址被接受。地址变了之后，重新运行 `manina iphone pair` 并开始镜像。
- **macOS 更新：** 配对用到了 CoreBluetooth 的一个非公开类，macOS 更新后这里可能需要调整。

</details>

### 3. 把手机交给 coding agent

```sh
manina skill install      # 同时装给 Claude Code 和 Codex；只装一个：manina skill install claude
```

它把一个 skill 放到 agent 读取 skill 的位置，教 agent 下面两种方式。skill 会要求 agent 在发送、发布、付款、删除你没有要求的东西之前，以及遇到锁屏密码时，停下来问你。用 `manina skill show` 可以查看主要说明，`manina skill uninstall` 可以再取出来。

### 4. 登录 Manina

```sh
manina login              # 在浏览器里打开登录页
```

首次配置后，`manina run` 默认使用 Manina 自己的模型规划和执行，从你的账号扣费。`manina auth` 显示已连接的账号和模型配置。直接操作手机无需 Manina 账号。

## 使用手机的两种方式

### agent 自己操作

agent 自己看屏幕、自己决定每一步；`manina` 负责把屏幕给它看、替它动手。

```sh
manina screen /tmp/phone.jpg --text   # 一张屏幕截图，以及图上的文字和各自的位置
manina tap 211 405                    # 那张图上的一个位置
```

其余命令是 `tap --text "标签"`、`press`、`drag`、`swipe`、`back`、`home`、`type` 和 `wait "文字"`。不经过 Manina 的任何模型，不写入运行记录；agent 看到的屏幕内容会发给 agent 自己用的模型，和它读到的其它东西一样。你自己或脚本也可以这样用这些命令。

### agent 把整个任务交出去

```sh
manina run "打开设置，进入 WLAN"
```

之后由 Manina 自己的模型接手：**规划器**写计划，**执行器**根据当前屏幕选下一个动作，手机执行。运行结束时，它打印结束状态（`done`、`needs` 等）、用了多少步和多长时间；`--json` 打印完整结果，供 agent 读取。这些步骤不占用 agent 自己的轮次。这种方式用的是 [Manina 账号](#4-登录-manina)。skill 会让 agent 交出去之前先规划：每次运行一个具体的目标，大任务拆成几次运行，知道路径时用自己的步骤（`--steps`），运行结束后自己看屏幕。

<p align="center">
  <img src="assets/terminal.png" alt="终端界面：发送前等待输入确认码" width="38%">
  &nbsp;
  <img src="assets/web.png" alt="浏览器页面里的同一个任务，旁边是手机画面" width="59%">
</p>
<p align="center"><sub>终端界面（<code>manina</code>）和浏览器页面（<code>manina web</code>）里的同一个任务：目标、计划、每个动作一行，发送前要输入四位确认码。图中的任务和手机画面是示意。</sub></p>

你自己也可以发起和跟随运行。在终端里单独执行 `manina`，会打开一个带输入框的界面。输入目标就开始任务，计划和步骤会一条条出现。任务执行中，输入的内容是修改它的消息，`? 问题` 是问它的情况，它自己的提问也在同一个输入框里回答；Esc 停止任务。`/help` 列出其余命令：`/phone`、`/mode`、`/model`、`/login`、`/intents`、`/run 名称`、`/schedule`、`/runs`、`/follow ID`、`/history`、`/quit`。它只是同一个服务进程的又一个客户端：在里面发起的任务，退出后会继续；打开时如果只有一个任务在运行，它会自动跟上。任务正在等你回答时，如果最后一个跟随它的客户端退出，就当作回答了“否”。

也可以用浏览器：`manina web` 打开一个页面，同一个任务以窗口的形式展开；任务在 iPhone 上执行时，旁边显示手机画面。不用另外安装：页面是 `manina` 的一部分，由这台电脑上的服务进程发出。它同样只是又一个客户端，终端和页面可以跟随同一个任务。

| 想做的事 | 命令 |
|---|---|
| 执行一个任务 | `manina run "打开设置，进入 WLAN"` |
| 在浏览器里发起、跟随、回答任务，旁边看手机画面 | `manina web` |
| 按自己写的步骤执行（每行一步） | `manina run "Wi-Fi 检查" --steps steps.txt` |
| 任务执行中修改它 | 在 `manina run` 的终端里输入消息，或 `manina send "不是这个，第二个结果"` |
| 问正在执行的任务做到哪了 | `manina ask` |
| 停止正在执行的任务 | 在任意终端执行 `manina stop`；在 `manina run` 的终端里按 Ctrl-C；在 `manina` 里按 Esc 或输入 `/stop`；在 `manina web` 的页面上点 Stop 或按 Esc |
| 在屏幕上找一样东西并点它 | `manina find "搜索框" --tap` |
| 把任务存成意图，并定时执行 | `manina intents add "Wi-Fi 检查" "打开设置，进入 WLAN" --daily 08:30` |
| 让定时任务在后台运行（launchd / systemd） | `manina schedule install` |
| 查看运行记录 | `manina history` |

命令加 `--json`，结果以 JSON 输出。选项和其他命令见[命令参考](#命令)。

用自己的步骤时，运行可以输入这样写的一行：`type`（大小写不限）或 `输入`，后面跟冒号（`:` 或 `：`）和文字，或者跟带引号的文字：`type "文字"`、`输入"文字"`、`输入“文字”` 或 `输入「文字」`。冒号或引号前可以有空格，冒号的写法取该行余下的部分并去掉首尾空白，这一行不能有别的内容。别的写法，例如 `Type 文字` 或只写文字，和以前一样。运行为这样的一行输入时，同时满足以下条件，文字就取自这一行：

- 看屏幕的模型回答 TYPE，`op_prob` 不低于 0.7（这个门槛只用于从你的这一行取文字）；
- 步号是模型自己指明的（用 TypeSafe 的 Jev 时，是 Jev 选的那一步，而不是 Manina 认为轮到的那一步），而且就是这一行的步号；
- 到这时为止，Manina 没有尝试替没把握的一步输入它的文字，从你的行输入的文字也没有失败过，没有这样输入过同样文字的一行，也没有问过你任何问题。

文字输入到有焦点的输入框，和 Manina 输入任何文字一样：不检查输入框里已有什么；少数字符不会按原样输入（在 iPhone 上，Tab 会跳到下一个输入框，有些全角标点会变成半角）；输入失败时，文字可能只输入了一部分。点输入框请单独写成前面的一步。其他情况都和没有这个功能时一样。

消息从运行的下一步起生效，正在做的那一步会先做完。由规划器写出的计划会带着消息重写；没有重写时（你自己给的 `--steps`、没有规划器，或规划器答不上来）计划保持不变，运行会说明，看屏幕的模型仍然会连同目标收到这条消息。同时有多个运行时用 `manina send "消息" --run ID`（`manina ask` 和 `manina stop` 也一样）指定其中一个（`manina runs` 列出它们和各自的 id）。一次运行最多接收 50 条消息，同时等待的不超过 10 条。模型拿到的是目标加上迄今发出的所有消息，Manina 账号最多接受其中 1000 个字符（去掉首尾空白后，按 JavaScript 的方式计数：😀 这样的表情算两个）。超过的目标在运行开始时就会被拒绝（`POST /runs` 和 `PUT /intents` 返回 400，`manina run` 和 `manina intents add` 在发送前就拒绝）；在这条规则之前保存的定时 intent 到点时被拒绝，不会占用手机。会让总长超过的消息，不论多长，都在发送时被拒绝（422），运行照常用已有的内容继续。

消息不会被当作对运行提问的回答，但它改变了问题所针对的任务：问题等待回答时来了消息，回答一到运行就先处理这条消息，把这次回答（是或否）作废，按带上消息的目标从下一屏重新决定。所以来了消息之后对“目标完成了吗”或某个付款步骤答“是”，既不会结束运行，也不会执行那一步。Manina 没把握的步骤，提问接受在问题出现之后输入的 `y`、`n` 或回车。会发布、发送、付款或删除的步骤，提问时会给出一个四位数字的代码，只有输入这个代码才算同意：提前敲下的任何内容都不可能是它。另外，运行一旦收到过消息，`auto` 模式下每个这样的步骤都会先问你：消息可能已经收回了目标原本的要求，光看字面判断不了。

`manina ask` 打印目标、计划、已决定的步骤和运行现在在做什么，不会暂停或改变运行。Manina 自己的模型不用文字回答问题，所以只连接了 Manina 账号时，`manina ask "问题"` 会返回错误，并提示用不带问题的 `manina ask` 查看进度（见[高级](#高级自己的模型服务)）。

## 做之前会问什么

一次运行不问你能做多少，由**模式**决定。用 `manina mode ask|auto|always` 设置，或在一次运行上加 `--mode`。

| 模式 | Manina 不确定的步骤 | 会发送、发布或删除的步骤 | 会花钱的步骤 |
|---|---|---|---|
| `ask`（默认） | 问你 | 问你 | 问你 |
| `auto` | 直接做 | 目标里有这个动词、没有任何否定词或查看类的词，以前的版本也会直接做，且会给步骤打标签的规划器说目标要求这么做时直接做，否则问你 | 问你 |
| `always` | 直接做 | 直接做 | 直接做 |

- **在 `ask` 和 `auto` 模式下，花钱的步骤一律先问你。** 目标怎么写都不能让付款不经询问就执行，只有 `always` 会直接付款。
- 会花钱、发送、发布或删除的步骤，按步骤里任何位置的用词识别，不论空格和连字符怎么写（"Top-Up"、"TopUp"、"点击 付款"）。花钱包括付款、购买、下单（任何 "order"，如 "Tap Order"）、订阅、转账、充值、捐款、打赏、红包和任何金额，即数字前后紧挨着货币：货币符号、货币名称（单复数都算），或任意三个大写字母（"Buy"、"Send $20"、"Send 20 USD"、"Send 20 CAD"、"20 euros"、"5 bucks"、"购买"、"转账"、"订阅"、"充值"、"红包"、"100元"、"50英镑"、"20块"）。转钱的发送步骤算花钱。"发"后面四个字以内跟着发的东西（"给小王发消息"、"发一封电子邮件"）算发送。删除包括任何清掉东西的说法（"Empty Trash"、"Clear history"、"Remove"、"清空"、"清除"、"移除"），所以 "Clear search" 也会问。唯一不算的是只打开或查看某处的步骤：以打开、查看、进入、open、view、go to、show 开头，不点任何东西（没有 tap、click、press、hit、select、choose、button、点、按、选），不接别的动作（没有 and、then、然后、并、再、接着），并且这类词只能出现在它打开的地方的名字里（"打开订阅列表"、"Open Order history"、"打开我的订阅"）。"打开微信发送消息"、"Open the order and pay"、"Go to the Pay button and tap it" 仍算。以前的版本就认作这类步骤的词，出现在任何位置（包括地方的名字里）仍然算：publish、post、send、pay、purchase、delete、submit、confirm（各种词形）、发布、发表、发送、付款、支付（支付宝除外）、下单、删除、提交、确认（"Open Purchase History"、"查看发送记录" 在 `ask` 下照旧会问）。
- `auto` 模式下，发送、发布或删除的步骤只有同时满足两点才不问你直接做：目标里有对应的动词（send、sent、sending、发送；post、publish、发布、发表；delete、deleted、删除；"发给"、"删掉" 不算，所以 "总结小王发给我的消息"、"恢复昨天删掉的便签" 会问），并且目标里任何位置都没有否定词（not、cannot、n't、no、never、without、avoid、refrain、skip、stop、cancel、forbidden、prohibited、别、不、没、勿、莫、无需、禁、取消等）。只是包含这些字的词（"帮别人发送"、"分别发送"）也会问你：宁可多问一次，也不漏掉一个“不要”。目标里有阅读、查看或查找的词（查看、看看、看一下、浏览、阅读、读、检查、打开、找、搜索、view、read、check、review、look at、see、show、open、find、search）时也会问你："查看小王发给我的消息"、"查看昨天删掉的便签"、"Read my previous post" 里的动词说的是要看的东西，不是要做的事。目标同时要做这件事时（"打开微信发送消息给小王"）同样会问；"发送消息给小王" 不会。只是确认的步骤（"点击确认"、"Tap Submit"）也会问你。
- 除此之外，以前的版本会问的地方，`auto` 也一定问：步骤里有上面那些以前就算数的词时，只有目标里有同一类的词、并且没有 not、never、without、n't、不要、不用、不必、无需、别、勿，才不问直接做。所以以前的版本会问的步骤，现在不会不问就做；有一项测试拿测试里的每个目标和每个步骤，对照以前规则的副本逐一检查这一点。
- 你自己的模型做规划器时，还会给它写的每一步打上标签：属于哪一类（none、send、post、delete、pay），以及目标是否要求这么做。`auto` 模式下，被标为目标没有要求、标为 none 或标为 pay 的步骤都会问你，即使按上面的字面规则可以直接做："总结小王发送给我的消息"、"恢复昨天删除的便签"、"Summarize my previous post" 里的动词说的是已经发生的事，不是要做的事，只有规划器分得清。标签只会多问，不会少问：上面的字面规则对带标签和去掉标签的步骤都判断一次，而且只有行尾、前面是空格的才算标签。没有标签的步骤（你自己写的步骤、不打标签的规划器、目前的 Manina 账号规划器）仍只按字面规则判断。
- 没有人可问时（定时任务、管道、`--json`），本该问你的步骤会留给你，运行以 `needs` 结束。

一次运行有这几种结束状态：

| 状态 | 含义 |
|---|---|
| `done` | 任务完成；只有它的退出码为 0 |
| `needs` | 执行器需要帮助、手机做不了某一步，或连续五步没有操作且屏幕没有变化。iPhone 上重复操作或无法核实任务完成时也会交还给人（见下文）。在 `ask` 模式下，有人可问时会直接求助。 |
| `error` | 出错了 |
| `stopped` | 任务被停止：`manina stop`、在 `manina run` 的终端里按 Ctrl-C、在 `manina` 里按 Esc 或输入 `/stop`、在 `manina web` 的页面上点 Stop 或按 Esc，或 `manina serve --stop`（停止所有运行） |
| `max_steps` | 在 `--max-steps` 步之内没有做完 |

用 Manina 自己的执行器时，模型一时繁忙不会让运行立刻以 `error` 结束。Manina 对某一步的执行器请求回复 502、503 或 504 时，运行会等待；只要画面看起来没变（它重新截图只用于比较），就拿同一张截图再问执行器一次，最多三次。等待时间按回复的 `Retry-After` 秒数，没有就大约 1、2、4 秒；从第一次繁忙回复起超过 20 秒就不再发起新的询问，会在这之后才结束的 `Retry-After` 不等。这一步的其他部分不会重做，仍然只算 `--max-steps` 里的一步。模型仍然繁忙，或者画面看起来变了，运行和以前一样以 `error` 结束。停止运行会立刻结束等待，也不再发起询问。连不上、超时没有回复或被拒绝（比如 402 余额不足）的调用不会再问。每次再问都是一次新的执行器调用，和其他调用一样收费。Manina 接口返回的 503 不收费；但如果 Manina 已经扣费、回复却在路上丢了，下一次再问也会收费：一步最多多扣三次执行器的费用。

在 iPhone 上（Android 的运行不做以下任何一项）：

- 目标以打开 Manina 识别的应用开头时，先回主屏幕。用 `--steps` 指定步骤时从当前画面开始。
- 首次规划后和执行器报告完成时都会检查待处理的消息。规划器能看屏幕时，每次运行最多核对三次，自动规划和用 `--steps` 自定步骤都一样。Manina 账号的规划器会收到截图。聊天规划器只有在它就是执行器所用的模型且能看图时，才会在核对时收到截图。没有规划器（`manina model planner none`）、或聊天规划器不能看图或与执行器使用不同模型时，以执行器的完成判断为准。
- 配置了完成核对的运行有两种方式以 `done` 结束：规划器核对确认；或者没有核对能确认时（规划器不可用，包括首次核对前配额耗尽；核对出错或超时；连续三次判定未完成后执行器又报告完成）由你确认。后者只在 `ask` 模式且有人跟随运行时才有：运行会问你目标是否已经完成，答是就以 `done` 结束，答否就请你在手机上做完再继续。`auto`、`always` 模式或无人可问时，以 `needs` 结束，原因是 `not_done`。规划器给出剩余步骤时，执行器从空的动作历史重新开始，规划器仍能看到最近五次动作。你自己的步骤不会被替换：核对判定未完成时，运行按你的步骤和原有的动作历史继续，规划器给出的剩余步骤不用。如果执行器没有再操作就又报告完成，也会交还给人。
- 同一位置点两次无变化后又要再点，或执行器在同一屏连续两次给出的动作把握极低时，返回步骤会先尝试系统返回，随后可以重写计划并求助。反复往返两个页面、做完最后一步又回到较早步骤，也会触发完成检查。如果没有可看图的规划器或核对次数已用完，运行会求助，无人可问则以 `needs/stuck` 结束。如果核对出错，原因是 `not_done`。`--max-steps 0` 时同样生效。低把握的等待动作会继续等待。

`--max-steps` 默认 **100**：我们测试中的任务需要 3 到 10 步，100 是最长任务的 10 倍。它是为了在花费变多之前停掉原地打转的运行：在这么多步之内没有做完的运行会结束，并说明原因。`--max-steps 0` 取消限制。它只接受数字：空的 `--max-steps=` 会被拒绝，而不是当作 0；大到无法精确表示的数也会被拒绝。

## 限制

手机和 Mac 需要满足：

- iPhone 没有 Home 键（iPhone X 及以后、面容 ID 的机型）：带 Home 键的 iPhone 不支持。
- iPhone 和 Mac 连接同一个 Wi-Fi。Apple 芯片 Mac 已用真机验证；Intel Mac 的发布包也包含相同的辅助程序，尚未用真 iPhone 验证。
- iPhone 正在镜像到 Mac（**屏幕镜像 → Manina**）。每次 Manina 服务进程重启后都要重新选一次；没在镜像时 `manina doctor` 会说明。
- 打开辅助触控，这样指针才会显示；并在辅助触控设置里关掉「始终显示菜单」，这样连着 Manina 时悬浮按钮会隐藏。这个开关开着时，悬浮按钮可能挡住某个按钮，agent 会用 `manina drag` 把它拖开。
- 输入中文时，iPhone 的键盘列表里要有简体拼音。
- 手机已解锁：Manina 过不了锁屏密码。

使用时请注意：

- 没有给 agent 打开 App 的命令：它回到主屏幕点 App 的图标（点图标下的名字没有反应），或者把任务交给 `manina run`。
- `tap --text` 和 `wait` 依据 Mac 本机的文字识别，小字或花体字可能认错；它们需要 macOS 辅助程序。标签不在、出现不止一处、还在移动、点之前最后一次读屏时已经不见，或在 iPhone 上屏幕转了方向、或同一张画面里指针不在这个标签的框内时，`tap --text` 什么也不点。iPhone 上的 `drag` 以固定速度移动。
- iPhone 上，`type` 参数中的每个实际换行都会按下回车，可能立即发送消息。起草消息时请保持单行。在普通 shell 引号中，`\n` 会输入反斜杠和字母 n。
- 在主屏幕上执行 `home` 可能会打开多任务界面；点一下空白处就关掉。
- 锁屏密码、密码、面容 ID 和验证码界面由你自己处理：skill 要求 agent 停在那里问你。
- 同一部 iPhone 请交给一个服务进程。客户端通过同一配置目录找到服务。一个任务或 agent 的直接命令占用手机期间，同一服务会拒绝第二个任务或直接命令。不同服务之间不共享这把锁。

**Android** 通过 macOS、Linux 或 Windows 上的 `adb` 连接。安装 [platform-tools](https://developer.android.com/tools/adb)，打开 USB 调试，插上手机（Wi-Fi：先 `manina android pair 地址:端口 配对码`，再 `manina android connect 地址:端口`）。在 Mac 上屏幕以视频流传回（[scrcpy](https://github.com/Genymobile/scrcpy) 的服务端，经 adb 在手机上运行），每帧约 40 ms，截图则要 400 到 1400 ms；其他系统用截图。手机允许时，点按来自手机自己的触摸屏（UHID），而不是注入事件。Android 7 及以上任何语言的文字都用粘贴输入；Android 6 及以下输入中文需要 [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard)。小米手机还要打开 开发者选项 > USB 调试（安全设置）；`manina android` 会说明手机怎么被驱动、缺什么。Android 模拟器用法相同。

**iOS 模拟器**：Mac 上装了 Xcode 时，已启动的模拟器也算一台手机（`--phone simulator[:UDID]`），没有手机也能试 Manina。连着多种手机时，用 `--phone android[:序列号]`、`--phone iphone` 或 `--phone simulator[:UDID]` 指定（有多部 iPhone 时用 `iphone:名字`）。

## 命令

| 命令 | |
|---|---|
| `login [服务]`<br>`auth`<br>`logout [服务]` | 登录 Manina 账号（`login`）、这台电脑接入了什么、退出登录。`manina` 以外的服务用于[自己的模型服务](#高级自己的模型服务) |
| `model`<br>`model actor [模型]`<br>`model planner [模型\|none]`<br>`model list [服务]` | 由哪个模型看屏幕并操作（执行器）、哪个模型写计划（规划器）。在终端里，`model` 依次让你选这两个，`model actor` 或 `model planner` 只选其中一个：可选的是 Manina（已登录时）和已接入服务的模型。带上名字就直接设置，不再询问；没有接入的服务会被拒绝。`model list` 列出可选的模型，或某个服务的模型 |
| `devices` | 这台电脑能连到的手机 |
| `run "目标"`<br>`[--steps 文件\|-]`<br>`[--phone android[:序列号]\|iphone[:名字]\|iphone:any\|simulator[:UDID]]`<br>`[--mode ask\|auto\|always]`<br>`[--max-steps N]`<br>`[--save 名称]` | 执行一个任务；只有以 `done` 结束时退出码为 0。`iphone:any`：第一部准备好且空闲的 iPhone（`intents run` 和意图的 `--platform` 也可用），开始和结束时都会说出是哪一部（`--json` 里是 `chosen`） |
| `send "消息" [--run ID]`<br>`ask ["问题"] [--run ID]`<br>`stop [--run ID]`<br>`runs` | 修改正在执行的任务；它做到哪了，或回答关于它的问题；停止它（它已经结束或已在停止时退出码为 1，什么都没停）；正在进行的运行及其 id |
| `find "找什么" [--tap] [--phone P]` | 某样东西现在在屏幕的什么位置；`--tap` 会点它 |
| `screen [文件] [--text]`<br>`tap X Y`<br>`tap --text "标签"`<br>`press X Y [--for 毫秒]`<br>`drag X Y 终点X 终点Y [--hold 毫秒]`<br>`swipe up\|down\|left\|right`<br>`back`、`home`<br>`type "文字"`<br>`wait "文字" [--gone] [--timeout 秒]` | 给自己看屏幕、自己做决定的人或程序（coding agent、脚本、你）用：一张屏幕截图（长边最多 1560 像素；`--text` 列出图上的文字和位置，在本机识别），以及在手机上做一件事。坐标是这张图的像素。`tap --text` 点屏幕上唯一一处写着该标签的文字：服务端读屏直到标签不再移动，点之前再读一次，在 iPhone 上要同一张画面里再认出这个标签、且测得的指针在它的框内才点，整个过程都占着这部手机；iPhone 上的 `drag` 按下、停留（300 毫秒）、移动再松开；`wait` 等到文字出现，加 `--gone` 则等到它消失（默认 10 秒，`--timeout` 可改）。不调用任何模型，不写入运行记录，任务正在使用的手机不会被动到。都可以加 `--phone`；连着多部手机时必须写，`iphone:any` 会被拒绝（屏幕上的位置只属于一部手机）。输入以 `--` 开头的文字可用 `manina type -- "--example"`。`screen --text`、`tap --text` 和 `wait` 需要 macOS 辅助程序 |
| `doctor [--phone iphone[:名字]\|iphone:any\|android:SERIAL\|simulator:UDID]` | 什么挡着用手机：服务进程、蓝牙、iPhone 连接、镜像、iPhone 因看不到指针被拒绝（先查辅助触控）、Android 手机拒绝输入或只能截图、读屏文字、Manina 账户；每项失败都给出下一步；`iphone:any` 检查每一部 iPhone。手机用不了时退出码为 1 |
| `intents [list]`<br>`intents add 名称 "目标" [--steps 文件] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--off]`<br>`intents run 名称`<br>`intents rm 名称` | 保存的意图 |
| `schedule [list]`<br>`schedule install\|uninstall`<br>`schedule run` | 这台电脑上的定时任务 |
| `history [list]`<br>`history show ID\|latest`<br>`history export [--output 文件]` | 这台电脑上的运行记录；列表每行以运行的 ID 开头，`show` 只需给出 ID 的开头 |
| `mode [ask\|auto\|always]` | [一次运行不问你能做多少](#做之前会问什么) |
| `iphone pair\|status\|forget [名字]`<br>`iphone rename 旧名 新名`<br>`iphone shot 文件 [--phone iphone:名字]`<br>`iphone input [--phone iphone:名字] 命令` | iPhone（在 Mac 上）；有多部时用名字指定。任务或其他命令正在使用这部 iPhone 时，`iphone input` 会因手机忙而被拒绝 |
| `skill install\|uninstall [claude] [codex] [--force]`<br>`skill install\|uninstall --to 目录 [--force]`<br>`skill show` | [把手机交给 coding agent](#3-把手机交给-coding-agent)：把 skill 放到 agent 读取 skill 的位置（设了 `CLAUDE_CONFIG_DIR`、`CODEX_HOME` 就放到那里），或者再取出来；打印它。指定目录时，用 `--to 目录` 代替 agent 名称。强制安装可以覆盖已有的 skill；卸载只移除 Manina 安装的文件 |
| `telemetry [on\|off]` | [使用统计](#使用统计)：查看是否发送，或打开、关闭 |
| `web [--no-open]` | 浏览器页面：服务进程没在运行就启动它，并打开页面；`--no-open` 只打印地址 |
| `serve [--schedules] [--stop]` | 服务进程（需要时自动启动）；`serve --ensure` 打印供客户端使用的地址和访问令牌 |
| `update [VERSION] [--check]` | 用于安装脚本装的 Manina：下载最新的正式版（或 VERSION 这个发布版，可以是预发布版或旧版本），用该发布版的 SHA256SUMS 校验，在正在使用的版本旁边试运行，确认无误后才让 `manina` 改用它；中途任何一步失败，正在使用的版本保持不变。它保留新版本和更新前的那个版本；对每个由 Manina 把 skill 装在 agent 自己 skill 目录里的 agent，装上新版本的 skill（用 `skill install --to 目录` 装到别处的找不到）。它不停任何服务进程：正在运行的那个，会在下一个用到服务进程、且发现其中没有任务在进行的命令运行时，被换成新版本的。`--check` 只说最新的正式版是哪个，任何安装方式都可以用。从 npm 装的（`npm i -g manina@latest`）、解压的发布包和源码不会更新，只说该怎么做 |
| `help`<br>`version` | 命令列表（文本）；版本号 |

| 设置 | |
|---|---|
| `--json` | 让命令把结果以 JSON 输出（`help` 始终是文本，`serve` 运行时的提示也是） |
| `MANINA_CONFIG_DIR` | 指定配置目录（凭据、历史、意图） |
| `MANINA_DEBUG=目录` | 把每一步发给模型的图片存到该目录 |
| `MANINA_NO_UPDATE_CHECK=1` | 不再每天检查有没有新的发布版，也不提示 |

## 你的数据

- **用 Manina 账号执行 `manina run` 时**，目标和屏幕截图会发给 Manina 的服务，由它规划并选择动作。登录后，意图属于该账号。
- **没有 Manina 账号时**，意图和运行记录只保存在这台电脑上；哪些内容会发给你自己的模型服务，见[高级](#高级自己的模型服务)。
- **一次运行的记录**包括目标、计划和每一步，某一步键入的文字，以及运行中你发的消息（包括来得太晚、运行没来得及处理的）。它保存在配置目录的 `runs.jsonl` 里。
- **运行记录还在 `calls` 下记下模型调用**：调用执行器的次数（`act`）、调用模型在 iPhone 屏幕上找东西的次数（`locate`）、按类别分的规划器调用次数（`plan`、`replan`、`check`、`type`、`open`）。对于这次运行自己拿回的 Manina 账号 act 回答，还按顺序记下其中有效的 id（`act_ids`），以及账号余额和免费额度各自第一次和最后一次有效的读数（`balance_micro_usd`、`free_credit_micro_usd`），单位是百万分之一美元的整数，范围 0 到 2^53 − 1；其它的不记录。`calls` 里不含任何模型或服务商的名字，也不含规划器或你自己的模型的费用。`manina history show ID` 会显示它们。这些只留在这台电脑上，账号的历史记录和使用统计都不会收到。
- `balance_micro_usd` 的 `first` 减 `last` 只是这两次读数之间账号现金余额的变化：不含第一次 act、这段时间之前和之后的花费，也不含免费额度付的部分；却包含其间的规划器调用、找东西的调用和账号的任何其它花费。要知道一次运行花了 Manina 账号多少钱，在它前后各用 `manina auth list --json` 读一次 `data.account.balanceMicroUsd` 和 `data.account.freeCredit.remainingMicroUsd`，并确保期间没有别的东西在用这个账号；你自己的模型服务另外收费。
- **登录后**，CLI 也会尝试把运行同步到账号的历史记录。发送的内容包括目标、计划和每一步做了什么，不含单独记录的键入文字和消息（为消息重写的计划仍可能体现它的内容），但计划和步骤的说明里仍可能引用要键入的内容。
- 将 `MANINA_DEBUG` 设为本地目录，可以保存运行时的调试截图。
- **新的发布版：** 正式发布的版本在终端里运行命令后，大约每天一次在后台问 github.com 最新的发布版是哪个
  （github.com/Manina-AI/manina/releases/latest 指向的那个），有新的时提示一行；`manina update` 也会问，并从 GitHub
  下载。请求里没有任何关于你的内容：没有账号、设备或使用情况，user agent 只写 `manina`。设 `MANINA_NO_UPDATE_CHECK=1`
  可关闭，在 CI 中也不会检查。
- **`manina screen`** 把截图写到你指定的位置，否则写到临时目录里的同一个文件（下一次 `screen` 会覆盖它），只有你能读。它和其它直接操作手机的命令不会把内容发给 Manina 的模型或写入运行历史，包括用 `type` 输入的文字。

### 使用统计

正式发布的版本会向 PostHog 发送匿名使用统计。

| | |
|---|---|
| 发送 | 命令和已识别的子命令（如 `run`、`tap` 或 `skill install`；自动启动的服务进程不算）、是否成功，失败时的原因代码（任务的原因代码与服务进程记的相同）、出错在 Manina 的哪一处、错误的种类（固定列表里的类名）和 HTTP 状态码；从哪个编程 agent 运行（Claude Code、Codex、其他、无），只看它设置的环境变量的名字，不看值 |
| | 每次使用手机，以及从哪里进来：`manina run` 的任务、终端界面、网页、定时任务、直接操作手机的命令（以及它执行了操作还是只看了屏幕），或别的程序。配对和投屏脚本也会调用底层的 `iphone input`，它只计入命令次数 |
| | 没能开始的任务：从哪里进来、错误种类、出错阶段，以及原因代码（手机正忙、没有模型、没配对、没在镜像等） |
| | 每次任务怎么结束（状态、秒数、Android 还是 iPhone、自动规划还是你自己的步骤、模式、有没有人能回答它的提问）；没有完成时，结束它的原因代码、出错在 Manina 的哪一处、错误的种类、模型返回的 HTTP 状态码、停在第几步、那一步的动作类型、重试次数、同一步试了几次、模型自己给出的把握、那一步用了多久，以及已完成的步数 |
| | 每次任务各步的次数和耗时：各类动作的次数、你代做的步数、是否由你确认目标已完成、屏幕没变的次数、指针校正、重新规划和规划失败、任务完成检查及其中判定未完成的次数、因重复操作而介入的次数、你发的消息数；读屏幕、规划、等模型和操作手机各用的时间（精确到 100 毫秒）；模型是 Manina 账号的还是你自己的服务商（内置服务商给出名字，否则为 "custom"） |
| | 你停止任务、改变任务或对提问说“否”，以及在第几步 |
| | iPhone 的配对和连接：开始、完成或还缺什么，镜像和蓝牙的连上与断开，以及持续了多久（按区间：不到 1 分钟、1–5 分钟……超过一周）；服务进程停止时仍连着的，单独标明 |
| | 上手过程中每一步第一次发生，以及每天第一次使用，带上距第一次运行的时间，以及这台电脑是不是从会计数的版本开始用的（新安装） |
| | 版本号、操作系统和处理器（arm64、x64） |
| | 每个事件都带：随机标识，以及精确到小时的时间 |
| 从不发送 | 任务目标、步骤内容、屏幕、App、账号、密钥、设备或错误信息 |
| 怎样保证 | 每个值只能是是或否、数字，或 `packages/core/src/stats.ts` 里固定列表中的词；发出其他任何东西，测试就会失败，发送前还会把每一批再检查一遍 |
| PostHog | 固定的库名（`$lib` 为 `manina-cli`）。让它不建个人档案（`$process_person_profile`），也不按发来的 IP 地址查位置（`$geoip_disable`）；和任何服务器一样，它仍能看到这个地址，并记下收到的时间 |
| 标识 | 本机随机生成，存在配置目录的 `telemetry.json` 里 |
| 关闭 | `manina telemetry off`、`DO_NOT_TRACK=1` 或 `MANINA_TELEMETRY=0`；在 CI 里默认关闭 |

CLI 会在允许发送统计之前把提示写入标准错误输出；统计内容有变化时会再次提示。`manina telemetry` 查看是否开启。从源码构建的版本没有 key，不发送任何东西。

关闭之后就不再发出任何东西：还没发的会被丢掉，正在发的那一批发出前会再检查一次，不再发送。关闭之前记下的，即使到发送时统计又打开了，也不会发送。统计关闭（任何一种方式，或从源码构建）的命令会告诉它连上的服务进程，服务进程在重新启动之前不再发送；`manina schedule install` 会把环境里的关闭设置带给后台服务进程。`telemetry.json` 读不出来时按关闭处理，直到 `manina telemetry on`。

## 工作方式

本机服务进程持有手机并执行任务，需要它的命令会自动启动它。`help`、`version` 和 `skill install` 等命令可以独立在本机运行。

- 它只监听 `127.0.0.1`，每个 API 请求都要带配置目录里 `server.json`（权限 0600）中的令牌。
- 发起任务的终端关闭后，任务继续执行。
- 任务的事件（计划、步骤、提问、结束）是一条 server-sent events 流，其他客户端也可以跟随并回答。
- `manina serve --stop` 结束服务进程。
- 同一个服务进程在 `/web/` 下提供页面及其文件，读取它们无需令牌。`manina web` 打开的地址在 `#` 后带着令牌。浏览器请求页面时会省略这部分。页面在当前标签页里保存令牌，用它发起 API 请求。拿到这个地址的人可以使用服务进程，直到它重启。
- `manina web` 不把这个地址交给启动浏览器的程序（程序的参数可能被这台电脑上的其他账号读到）：它让浏览器打开配置目录里的 `web.html`（权限 0600），再由这个文件跳转过去。服务进程结束时删除该文件。服务进程的所有响应都不允许浏览器缓存。
- 请求里对这台电脑的称呼不是 `127.0.0.1` 或 `localhost` 的，一律拒绝：别处的网页没法把自己的域名指向这台电脑来访问服务进程。

`manina login` 打开登录页；你允许这台电脑之后，页面把会话发到 `127.0.0.1` 上一个一次性端口。凭据保存在配置目录的 `auth.json`（权限 0600）。

## 高级：自己的模型服务

`manina run` 是为 Manina 账号做的。它也可以用你自己的模型服务（API key）运行。已有的服务商保留供开发使用，不再添加新的服务商。

`manina login 名称` 接入某一个服务，`manina login --other` 列出可以接入的服务。

| 服务 | 作用 | 接入方式 |
|---|---|---|
| `manina` | 规划和执行，从账号扣费 | 浏览器里的登录页 |
| `typesafe` | 执行（Jev） | API key，或环境变量 `TYPESAFE_API_KEY` |
| `openai-codex` | 规划和执行，使用 ChatGPT 套餐里的 Codex 额度 | 浏览器里的 ChatGPT 登录页（`--device`：在任意设备上输入一个代码） |
| 其他任意服务（`openai`、`anthropic`、`google`、`deepseek`、`openrouter` 等） | 规划；用能看图的模型执行 | API key；没有保存 key 时用该服务自己的环境变量（`OPENAI_API_KEY` 等） |
| 自己的接口 | 同上 | `manina login ID --api 地址 --model 模型 [--vision]` |

模型写成 `服务/模型`。`manina model list [服务]` 列出模型，并标出能看图的。

```sh
manina login deepseek
manina login openrouter
manina model actor openrouter/qwen/qwen3-vl-235b-a22b-instruct
manina model planner deepseek/deepseek-flash
```

没有指定时：

- **执行器**在已登录的情况下是 Manina，否则是已接入的 TypeSafe；
- **规划器**在执行器是 Manina 时用账号的，否则用已接入的 DeepSeek。

`manina model planner none` 表示不规划：目标本身就是唯一的一步，除非用 `--steps` 给出步骤。

执行器会收到截图和任务上下文。聊天模型担任规划器时会收到目标，重新规划时还会收到计划和近期动作。在 iPhone 上，如果聊天规划器就是执行器所用的模型且能看图，它在核对任务是否完成时也会收到截图；其他聊天规划器不会收到屏幕。

`manina login openai-codex` 用 ChatGPT 账号登录（和 Codex CLI 的登录方式一样），它的模型走这个套餐的 Codex 额度，而不是按 API key 计费。登录拿到的凭据保存在 `auth.json` 里并自动续期。这是一次独立的登录：不会动 Codex CLI 自己的登录，两边可以各自退出。登录页会让浏览器回到这台电脑的 1455 端口（Codex CLI 用的也是它）：端口被占用，或浏览器在另一台电脑上时，用 `--device` 改为输入代码登录。它的模型都能看图，所以都可以当执行器：

```sh
manina login openai-codex
manina model actor openai-codex/gpt-6.2-sol
manina model planner openai-codex/gpt-5.6-luna
```

向正在执行的任务提问（`manina ask "价格显示的是多少？"`，或在 `manina run` 的终端里输入 `? 问题`）时，由这次运行开始时就确定的那套模型用文字回答：执行器是聊天模型时由它回答，否则是规划器，再否则是已接入的 DeepSeek。（开始时这些都没有的运行，由之后接入的模型只根据步骤回答。）只有执行器会看到运行最近一次截取的屏幕，而且走的是这次运行自己每一步所用的同一个连接（地址和 key）：无论之后接入或改选了什么，提问都不会把一次运行的屏幕发到它原本不会去的地方。Manina 自己的模型和 Jev 不用文字回答。问题和回答不会保存。

<details>
<summary>自己的接口，以及 <code>manina.json</code></summary>

选择保存在配置目录的 `manina.json`，自己的服务也写在这里，格式如下：

```json
{
  "actor": "lab/qwen-vl",
  "provider": { "lab": { "api": "https://lab.example/v1", "models": { "qwen-vl": { "vision": true } } } }
}
```

| 你的接口是 | `"npm"` | `api` 是下面有这个路径的那一级地址 |
|---|---|---|
| OpenAI 的 chat completions | （不填） | `/chat/completions` |
| Anthropic 的 messages | `"@ai-sdk/anthropic"` | `/v1/messages` |
| 像 Jev 那样回答屏幕问题 | `"typesafe-system-one"` | `/systemone` |

最后一种之后和 `typesafe` 一样可以作为执行器。

</details>

## 反馈

遇到问题，或缺了什么？请在 [github.com/Manina-AI/manina/issues](https://github.com/Manina-AI/manina/issues) 提 issue。请附上 `manina version`、`manina doctor` 中失败的检查项，以及预期与实际结果。发布前请去掉账户和设备信息。

## 开发

需要 [Bun](https://bun.sh) 1.4 或更新版本：

```sh
bun install
bun run dev version            # 从源码运行：bun run dev <命令>
bun run web                    # 从源码打开浏览器页面（首次请求页面文件时构建）
bun run build                  # 或者把程序构建到 dist/版本号/
bun test && bun run typecheck  # 检查全部代码
```

从源码使用 iPhone 还要构建 Mac 上的辅助程序：`native/build.sh`（需要 Xcode Command Line Tools，以及
`brew install cmake pkg-config openssl libplist`）。在 Mac 上 `bun run build` 也会构建它们，所以需要同样的工具；
只有接收端链接的 OpenSSL 是 3.0 或更新版本（Homebrew 的就是）时才会打包它。Mac
辅助程序的测试在 `native/build.sh` 构建出它们之后才会运行。

```
apps/cli             命令行，以及不带命令时打开的界面（`src/tui`，基于 Ink）
apps/server          HTTP 接口和事件流、调度器、后台服务
packages/core        运行循环、模型服务、手机（Android、iPhone）、意图、定时、历史
packages/contracts   服务端和各客户端之间的约定：请求的 schema 和返回的类型
apps/web             `manina web` 打开的页面（React）：和终端界面共用同一个会话；由服务进程发出，编译后的程序里自带
packages/client      各客户端共用的部分：连接（只用 fetch）、回答的判定规则，以及界面所依据的会话
native/macos         Swift：Mac 上的蓝牙键盘和指针、视频解码、文字识别
native/airplay       C：AirPlay 接收端，基于 UxPlay 构建（目前为 macOS 构建）
skills/phone         `manina skill install` 放到 coding agent 读取 skill 位置的那个 skill
docs                 给改动 Manina 的人和 Agent：手机与电脑的代码布局、开发计划、原生程序的协议
```

更多见 [CONTRIBUTING.md](CONTRIBUTING.md)。

<details>
<summary>发布</summary>

1. 在 [CHANGELOG.md](CHANGELOG.md) 加一节 `## X.Y.Z`。
2. 把每个 `package.json` 的版本号改好并合并。
3. 推送 tag `vX.Y.Z`。Mac 压缩包里的 `native/SOURCE.receiver` 写明接收端的源码是这个 tag 下的 `native/airplay/`。

之后[发布流程](.github/workflows/release.yml)会：

- 在各平台自己的 runner 上构建（两个 Mac 压缩包在 `native/` 里带辅助程序，以及接收端的许可证、`SOURCE.receiver`、
  `receiver-source/` 里的源码和编进它的组件的许可声明），并就地运行构建出的程序；
- 把压缩包和 `SHA256SUMS` 发布为 GitHub release，附上接收端的源码（`manina-receiver-source-X.Y.Z.tar.gz`：tag
  下的 `native/airplay/` 和它构建用的 UxPlay 压缩包），并在 release 页面写明源码在哪、每个 Mac 压缩包链接的 libplist 和 OpenSSL 版本；
- 发布 npm 包：它是一个启动器，从 release 下载对应版本的压缩包并用 `SHA256SUMS` 校验。

用安装脚本安装的人都从 `main` 读取 [`install.sh`](install.sh)（https://manina.ai/install.sh 提供的就是这个文件），它下载最新的发布版（或指定的那个）：它必须一直能安装 0.2.1 及以后的每个发布版。

CI 在 PR 上跑类型检查和测试，合并到 `main` 后不会重复跑。改动了发布流程文件、`scripts/`、`native/`、`npm/`、`install.sh` 或
`third-party-licenses/` 的 PR 还会构建并运行 Linux x64 程序。改了 `native/` 或 `scripts/` 时，再加上 Apple Silicon Mac。PR 不会发布。

`gh workflow run release --ref 分支` 会在全部平台上构建和测试，不会发布。手动选择版本 tag 则沿用推送 tag 的发布规则。
`bun run build [目标...]` 在本机构建压缩包。发布的版本从仓库变量
`MANINA_TELEMETRY_KEY`（PostHog 项目 “Manina CLI”）拿到使用统计的 key，见 `apps/cli/src/telemetry.ts`；可以发送什么见 `packages/core/src/stats.ts`。

</details>

## 许可证

0.2.0 之后的 Manina 版本采用 [Business Source License 1.1](LICENSE)，包括随附此许可证的开发快照。你可以复制、修改和再分发 Manina，也可以用于生产，包括在组织内部使用。如果以托管或嵌入的方式向第三方提供 Manina，作为与 Manina AI 自身付费产品竞争的付费产品，则需另行取得许可。BUSL 允许获取源代码。Manina AI 首次按 BUSL 发布某个版本满四年后，该版本按 [Apache License 2.0](LICENSES/Apache-2.0.txt) 开源。

0.2.0 版以及 0.2.1-rc.1 至 0.2.1-rc.4 这四个标签下的代码仍适用 [MIT 许可证](LICENSES/MIT.txt)。

`native/airplay` 里的 AirPlay 接收端链接了 [UxPlay](https://github.com/FDH2/UxPlay)，采用 GPL-3.0，见[它的许可证](native/airplay/LICENSE)：它作为独立的程序构建和分发，由服务进程启动并通过管道通信。Mac 压缩包里它是 `native/receiver`，源码在旁边的
`native/receiver-source/`，`native/SOURCE.receiver` 写明怎么构建。正式发布的版本里，这份源码也是本仓库 tag `vX.Y.Z`
下的 `native/airplay/`（怎么构建见它的 [README](native/airplay/README.md)），release 页面附带它和 UxPlay 的源码；不是正式发布的构建不写 tag，只写构建所用的 commit。它由 UxPlay 的库构建，其中包含 csrp（MIT）和
llhttp（MIT），并静态链接 libplist（LGPL-2.1-or-later）和 OpenSSL（Apache-2.0）；它们的许可声明在压缩包的
`THIRD_PARTY_LICENSES.txt` 里。

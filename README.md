<div align="center">

<h1>manina</h1>

**Let your coding agent use your iPhone.**

Manina is a plugin for coding agents (Claude Code, Codex) that lets them use a real iPhone from your Mac.<br>
The phone mirrors its screen to the Mac over AirPlay, and the Mac is its Bluetooth keyboard and pointer: no extra hardware.<br>
The agent can act on the phone itself, step by step, or hand the whole task to Manina's own model.

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![iPhone](https://img.shields.io/badge/iPhone-AirPlay-000000?logo=apple&logoColor=white)](#2-pair-the-iphone)
[![License](https://img.shields.io/badge/license-BUSL--1.1-22c55e)](LICENSE)

[manina.ai](https://manina.ai) · English · [简体中文](README.zh-CN.md)

</div>

[Install Manina](#1-install) on your Mac, then run these commands.

```sh
manina iphone pair             # follow the pairing and Screen Mirroring prompts on the iPhone
manina skill install           # installs the skill for Claude Code and Codex
manina login                   # optional: delegate whole tasks to Manina's model
```

Start a new Claude Code or Codex session from that shell and ask, “Open Settings on my iPhone and tell me the iOS version.”

**Contents:** [Get started](#get-started) · [Two ways to use the phone](#two-ways-to-use-the-phone) ·
[What it asks before doing](#what-it-asks-before-doing) · [Limits](#limits) · [Commands](#commands) ·
[Your data](#your-data) · [How it works](#how-it-works) · [Advanced: models of your own](#advanced-models-of-your-own) ·
[Feedback](#feedback) · [Development](#development)

## Get started

### 1. Install

On macOS or Linux, one line, with no Node.js or npm needed:

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

It installs the newest release into `~/.manina` and links the command into `~/.local/bin` (`MANINA_VERSION=X` installs
release vX instead). Later, `manina update` brings it to the newest release. The website is
[manina.ai](https://manina.ai).

The same releases are on npm (`npm i -g manina`, Node.js 18+; `npm i -g manina@latest` updates it) and as archives on
the [releases page](https://github.com/Manina-AI/manina/releases); on Windows, use one of those two. Keep an unpacked
archive's directory whole and on your `PATH`, so `manina` stays beside its iPhone helpers in `native/`.

A Manina server from before 0.2.1 cannot say it is busy, so update to 0.2.1 when no task is running: a newer command
would replace that server and end its task.

`manina help` lists the commands in your installed version. To run Manina from source, see
[Development](#development).

### 2. Pair the iPhone

On the Mac, on the same Wi-Fi as the phone:

```sh
manina iphone pair
```

For three minutes a phone may pair, and the first one that starts mirroring becomes the only one let in:

1. On the iPhone, **Settings > Bluetooth**: choose **Manina** (it may show as the Mac's name) and tap Pair. The
   Mac's own prompt is confirmed for you when the terminal has Accessibility permission; otherwise click Connect.
2. **Control Centre > Screen Mirroring > Manina**.
3. **Settings > Accessibility > Touch > AssistiveTouch**: on, so the pointer shows. When Manina cannot see the
   Bluetooth pointer and turns the phone away, `manina doctor` says so and lists what to check: AssistiveTouch
   first, then a still screen, then another device on the same Apple Account. To let the phone in again:
   `manina iphone forget`, `manina serve --stop`, then `manina iphone pair`. Only a phone pairing now can be turned
   away: one paired before keeps its pairing when its pointer is hidden (a menu or sheet over the screen, a moving
   picture), and the command says what it saw and what to close.
4. On the same page, under **Pointer Devices**, turn **Always Show Menu** off (recommended). The floating
   AssistiveTouch button then stays hidden while Manina is connected, so it cannot cover a control in an app, and
   the pointer still works. It shows again while Manina is not connected.

Pairing is once. After that the phone reconnects by itself, and Manina can use it whenever it is mirroring.

**More than one iPhone:** `manina iphone pair NAME` pairs another one, called NAME (up to 20 letters, digits and
`-`), the same way, except that it mirrors to **Manina NAME**. Each is then `--phone iphone:NAME` (the first is
`iphone:main`, unless it was paired under a name: with no iPhone paired yet, `manina iphone pair NAME` calls the
first one NAME, and it still mirrors to **Manina**), and each can run a task at the same time as the others.
`manina iphone rename OLD NEW` gives one another name, the first one too: it keeps its pairing and settings, and
mirrors to the receiver it had (`manina iphone status` says which), so nothing is chosen again on the phone; it is
refused while a run or a command has that iPhone. With several paired, `--phone iphone`
is refused and the names are listed. `manina run "GOAL" --phone iphone:any` takes the first iPhone, in the order
they were paired, that is connected, mirroring and not busy, and says which (`iphone:NAME`, and `chosen` in
`--json`; a run on an iPhone named with `--phone` says its name the same way); when none is, it is refused with
what each one is doing. `any` and `all` cannot name a phone. One iPhone
pairs at a time, four at most on one Mac. Manina measures each iPhone's pointer travel by itself before the first
command that moves the pointer (see below). Tried on an iPhone 15 Pro Max (iOS 26) and an iPhone X (iOS 16.7) together: each report reached
only its phone, and two runs at once with `--phone iphone:any` took one phone each and both ended `done`; a test
across two accounts (a message sent on one, received on the other) is not yet tried. The skill
tells a coding agent how to test with two phones, such as a message sent on one arriving on the other.

| Command | |
|---|---|
| `manina devices` | the phones this computer reaches |
| `manina doctor` | checks the server, Bluetooth, mirroring, text reading and the account, and says when the phone was turned away because its pointer could not be seen, with the next step for each failure |
| `manina iphone status [NAME]` | says what is missing, for each iPhone |
| `manina iphone shot FILE` | saves the screen |
| `manina iphone forget [NAME]` | lets that phone in no more until it pairs again |
| `manina iphone rename OLD NEW` | calls that phone NEW from now on (`--phone iphone:NEW`); it keeps its pairing, settings and receiver |
| `manina iphone pointer [NAME] [measure]` | each iPhone's pointer travel and where it comes from; `measure` measures it again |

<details>
<summary>How the iPhone is driven</summary>

- **Taps** are closed-loop: the pointer is found in the mirrored picture and the aim corrected before the click.
  A `tap X Y` and a run's taps click even when the pointer was not seen there; `tap --text` does not, and says so.
  How far the pointer travels differs by model and tracking speed. Manina measures it on each iPhone before the
  first command there that moves the pointer (about twelve seconds; never for `screen` or `wait`; only the pointer moves, nothing is tapped or typed) and keeps it for that
  iPhone; where the screen moves or something hides the pointer it keeps what it had and tries again at a later
  command. `manina iphone pointer` shows each iPhone's numbers and where they come from; `manina iphone pointer
  NAME measure` measures again (after the tracking speed was changed, say), `manina iphone pointer NAME X0 WIDTH
  HEIGHT` sets them by hand (they come before what is measured), and `default` goes back to measuring.
  `MANINA_POINTER="x0 width height"`, or for one of several iPhones `MANINA_POINTER_NAME` (`MANINA_POINTER_WORK`
  for `iphone:work`), comes before both.
- **Home and back** are checked on the mirrored picture. `home` sends the keyboard's Menu key, which iOS takes for
  the Home button (tried on iOS 26 and iOS 16), and the swipe up from the home bar where that changed nothing;
  `back` swipes from the left edge, and where that changed nothing taps the back button read at the top left (a
  chevron, Back or 返回; never a word alone such as New), then
  tries Cmd+[ (iOS 16 takes no swipe from a screen edge from a pointer). The way that worked is kept for each iPhone.
  When the screen did not change, the command says so instead of `ok`; `home` on the Home Screen already is `ok`.
- **Opening an app**, in a `manina run`, goes home, brings up Spotlight with Cmd+Space (or the Home Screen's
  Search button when that does nothing), clears what it kept from the last search, types the app's name (for
  an app it knows in English and Chinese, in the language the Home Screen is in: Settings, or 设置 as pinyin) and
  taps the icon if it can locate it, otherwise pressing Return.
- **Text** is typed in English, and in Chinese through the Simplified Pinyin keyboard, which has to be among the
  iPhone's keyboards: the candidate bar is read with the Mac's own text recognition and the right candidate taken.
  Other characters, such as accented letters and emoji, cannot be typed: text with them is refused before anything
  is typed, with the characters named.
- **The network:** the phone is let in by its address on the network. When that changes, run `manina iphone pair`
  again and start mirroring.
- **macOS updates:** pairing uses a class of CoreBluetooth that is not public, so a macOS update may need a change
  here.

</details>

### 3. Give the phone to your coding agent

```sh
manina skill install      # for Claude Code and for Codex; `manina skill install claude` for one
```

This puts a skill where the agent reads skills: it teaches the agent both ways below. The skill tells the agent to
stop and ask you before it sends, posts, pays or deletes anything you did not ask for, and at a passcode.
`manina skill show` prints the main instructions, and `manina skill uninstall` removes the skill.

### 4. Sign in to Manina

```sh
manina login              # opens the sign-in page in your browser
```

On a fresh setup, `manina run` now uses Manina's own model, billed to your account. `manina auth` shows
the connected account and model settings. Direct commands need no Manina account.

## Two ways to use the phone

### The agent acts itself

The agent looks at the screen and decides each step; `manina` shows it the screen and does what it says.

```sh
manina screen /tmp/phone.jpg --text   # a picture of the screen, and the text on it with where each piece is
manina tap 211 405                    # a place on that picture
```

The rest are `tap --text "LABEL"`, `press`, `drag`, `swipe`, `back`, `home`, `type` and `wait "TEXT"`. No model of Manina's is involved, nothing is written to
the history, and what the agent sees of your screen goes to the agent's own model, like anything else it reads.
You can use these commands yourself, or from a script, the same way.

### The agent hands over the whole task

```sh
manina run "Open Settings and go to Wi-Fi"
```

Manina's own model takes it from there: a **planner** writes the plan, an **actor** picks each next action from
the current screen, and the phone does it. When the run ends, it prints its status (`done`, `needs`, ...), how
many steps it took and how long; `--json` prints the whole result for the agent to read. The agent spends none of
its own turns on the steps. This way runs on the [Manina account](#4-sign-in-to-manina). The skill has the agent
plan before it hands over: one specific goal per run, a bigger task split into several runs, its own steps
(`--steps`) when it knows the way, and a look at the screen when a run ends.

<p align="center">
  <img src="assets/terminal.png" alt="The terminal interface, waiting for a code before a step that sends" width="38%">
  &nbsp;
  <img src="assets/web.png" alt="The page in a browser on the same task, with the phone's screen beside it" width="59%">
</p>
<p align="center"><sub>The terminal interface (<code>manina</code>) and the page in a browser (<code>manina web</code>), on the same task: goal, plan, one line per action, and a four-digit code before a step that sends. The task and the phone screen in these two pictures are made up.</sub></p>

You can start and follow a run yourself as well. `manina` alone, in a terminal, opens an interface with an input
box. Type a goal to start a task and watch its plan and steps come. While it runs, what you type is a message that
changes it, `? QUESTION` asks about it, and its own questions are answered in the same box; Esc stops it. `/help`
lists the rest: `/phone`, `/mode`, `/model`, `/login`, `/intents`, `/run NAME`, `/schedule`, `/runs`,
`/follow ID`, `/history`, `/quit`. It is one more client of the same server: a task started in it goes on when you
leave, and it follows an existing task automatically when exactly one is running. A task that is waiting on a
question when the last client following it leaves takes that as a no.

Or in a browser: `manina web` opens a page with the same task set out in a window, and the phone's screen beside
it while a task runs on an iPhone. Nothing more is installed for it: the page is part of `manina`, and the server
on this computer sends it. It is one more client too, so the terminal and the page can follow the same task.

| To | Run |
|---|---|
| Do one task | `manina run "Open Settings and go to Wi-Fi"` |
| Start, follow and answer tasks in a browser, with the phone's screen beside them | `manina web` |
| Do it with your own steps, one per line | `manina run "Wi-Fi check" --steps steps.txt` |
| Change a task while it runs | type the message in the terminal of `manina run`, or `manina send "not that one, the second result"` |
| Ask a running task how far it is | `manina ask` |
| Stop a running task | `manina stop` from any terminal; Ctrl-C in the terminal of `manina run`; Esc or `/stop` in `manina`; Stop or Esc on the page of `manina web` |
| Find one thing on the screen, and tap it | `manina find "the search box" --tap` |
| Save a task as an intent, with a schedule | `manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30` |
| Run schedules in the background (launchd / systemd) | `manina schedule install` |
| See what was run | `manina history` |

`--json` makes a command print its result as JSON. See the [command reference](#commands) for flags and other commands.

With your own steps, the run can type a line that is `type` (in any case) or `输入`, then either a colon (`:` or
`：`) and the text, or the text in quotes: `type "TEXT"`, `输入"TEXT"`, `输入“TEXT”` or `输入「TEXT」`. Spaces before
the colon or the quote are allowed, the colon form takes the rest of the line, trimmed, and nothing else may be on
the line. Other forms, such as `Type TEXT` or the text alone, go as before. When the run types for such a line, it
takes the text from the line if all of these hold:

- the model reading the screen answers TYPE with an `op_prob` of 0.7 or more (this bar is only for taking the text
  from your line);
- it names the step by its number itself (with TypeSafe's Jev, a step Jev picked, not the one Manina took to be due),
  and that number is the line's;
- so far in the run, Manina has not tried to type the text of a step it was unsure of, no typing from your lines has
  failed, no line with the same text was typed this way, and you have not been asked anything.

The text goes into the field that has the focus, as any text Manina types: the field's contents are not checked, a
few characters do not come out as written (on an iPhone a Tab moves to the next field and some full-width marks
become their ASCII ones), and a text can be left partly typed when typing fails. Put the tap on the field in a step
of its own before it. Everything else is as without this feature.

A message changes the task from the run's next step on; the step in flight finishes first. A plan that a planner
wrote is written again with it. When it is not (your own `--steps`, no planner, or a planner that cannot answer) the
plan stays, the run says so, and the model that looks at the screen still gets the message with the goal.
`manina send "MESSAGE" --run ID` (and `manina ask` and `manina stop`) names one run when several are going on (`manina runs` lists them with their ids).
A run takes up to 50 messages, 10 waiting at a time. The models get the goal with every message sent so far, and
the Manina account takes 1,000 characters of that at most, trimmed and counted as JavaScript counts them (an emoji
such as 😀 is two). A goal longer than that is refused when the run starts (400 from `POST /runs` and
`PUT /intents`, and by `manina run` and `manina intents add` before anything is sent); a scheduled intent saved
before this rule is refused when its time comes, before the phone is taken. A message that would take it past that,
however long, is refused when it is sent (422), so the run goes on with what it has.

A message is never an answer to a question the run asked, but it changes what the question was about: when one
comes while a question waits, the run takes it up as soon as the question is answered, sets the answer aside (yes
or no), and decides again from the next screen for the goal with the message. So a yes to "Is the goal done?" or
to a step that pays, given after a message came, ends nothing and does nothing.
A question about a step Manina is unsure of takes `y`,
`n` or Enter, typed after it appears. A question before a step that publishes, sends, pays or deletes shows a
four-digit code and is a yes only for that code: nothing typed ahead of it can be one. And once a run was sent a
message, mode `auto` asks before every such step: the message may have taken back what the goal asked for, and
words alone do not tell.

`manina ask` prints the goal, the plan, the steps decided and what the run is doing now, without pausing or
changing it. Manina's own models do not answer questions in words, so with only the Manina account connected,
`manina ask "QUESTION"` returns an error directing you to `manina ask` (see [Advanced](#advanced-models-of-your-own)).

## What it asks before doing

How much a run does without asking is its **mode**. Set it with `manina mode ask|auto|always`, or `--mode` on one run.

| Mode | A step Manina is unsure of | A step that sends, publishes or deletes | A step that spends money |
|---|---|---|---|
| `ask` (default) | asks you | asks you | asks you |
| `auto` | does it | does it when the goal says that verb and nothing in it says not to or reads, views or looks for something, earlier versions did it too, and a planner that tags its steps says the goal asks for it; else asks you | asks you |
| `always` | does it | does it | does it |

- **In `ask` and `auto`, money steps always ask.** No goal, however it is worded, lets a payment through unasked.
  Only `always` pays without asking.
- A step that spends money, sends, publishes or deletes is known by its words, anywhere in the step, however they
  are spaced or hyphenated ("Top-Up", "TopUp", "点击 付款"). Spending money includes paying, buying, ordering
  (any "order": "Tap Order"), subscribing, transferring, topping up, donating, tipping, red packets and any amount, a
  number next to a currency either side: a sign, a currency word, singular or plural, or any three capital letters
  ("Buy", "Send $20", "Send 20 USD", "Send 20 CAD", "20 euros", "5 bucks", "购买", "转账", "订阅", "充值", "红包",
  "100元", "50英镑", "20块"). A step that sends money is a money step. "发" followed within four characters by what is
  sent ("给小王发消息", "发一封电子邮件") sends. Deleting includes any word for doing away with something ("Empty Trash",
  "Clear history", "Remove", "清空", "清除", "移除"), so "Clear search" asks too.
  The one step that is not one only opens or views a place: it starts with open, view, go to, show, 打开, 查看 or
  进入, taps nothing (no tap, click, press, hit, select, choose, button, 点, 按, 选), adds no other action (no and,
  then, 然后, 并, 再, 接着), and only the place it opens may be named by such a word ("打开订阅列表", "Open Order
  history", "打开我的订阅"). "打开微信发送消息", "Open the order and pay" and "Go to the Pay button and tap it" are final
  steps. The words that made a final step in earlier versions still make one wherever they are, a place's name too:
  publish, post, send, pay, purchase, delete, submit, confirm (in any form), 发布, 发表, 发送, 付款, 支付 (not 支付宝),
  下单, 删除, 提交 and 确认 ("Open Purchase History" and "查看发送记录" are asked about in `ask`, as before).
- In `auto`, a step that sends, publishes or deletes is done unasked only when both hold: the goal has the verb (send,
  sent, sending or 发送; post, publish, 发布 or 发表; delete, deleted or 删除; but not 发给 or 删掉, so "总结小王发给我的消息"
  and "恢复昨天删掉的便签" ask), and the goal has no word that says not to anywhere
  in it (not, cannot, n't, no, never, without, avoid, refrain, skip, stop, cancel, forbidden, prohibited, 别, 不, 没,
  勿, 莫, 无需, 禁, 取消 and the like). Words that only
  contain one ("帮别人发送", "分别发送") ask too: Manina would rather ask once too often than miss a "don't". A goal
  that reads, views or looks for something (view, read, check, review, look at, see, show, open, find, search, 查看,
  看看, 看一下, 浏览, 阅读, 读, 检查, 打开, 找, 搜索) asks as well: in "查看小王发给我的消息", "查看昨天删掉的便签" or
  "Read my previous post" the verb names what is looked at, not what to do. So does a goal that also does it
  ("打开微信发送消息给小王"); "发送消息给小王" does not. A step that only confirms ("点击确认", "Tap Submit") asks.
- On top of that, `auto` asks wherever earlier versions asked: a step with one of their words above is done unasked
  only if the goal has the same kind of word and none of not, never, without, n't, 不要, 不用, 不必, 无需, 别 or 勿. So no
  step is done unasked that an earlier version asked about; a test checks it for every goal and step in the tests,
  against a copy of the earlier rules.
- A planner of your own model also tags each step it writes with its kind (none, send, post, delete or pay) and
  whether the goal asks for it. In `auto`, a step it tags as not asked for, as none or as pay asks, even where the
  words above let it through: in "总结小王发送给我的消息", "恢复昨天删除的便签" and "Summarize my previous post" the
  verb is what happened, not what to do, and only the planner can tell. A tag only adds questions, never takes one
  away: the words above are read on the step both with its tag and without, and a tag is one only at the line's end
  after a space. A step with no tag (your own steps, a planner that answers without tags, the Manina account's planner
  for now) is decided by the words alone.
- With nobody to ask (a schedule, a pipe, `--json`), a step that would be asked about is left for you, and the run
  ends as `needs`.

A run ends as one of:

| Ends as | Means |
|---|---|
| `done` | the task is finished; the only one that exits 0 |
| `needs` | the actor needs help, the phone can't do a step, or five consecutive steps do nothing on an unchanged screen. An iPhone run can also hand back repeated actions or a task whose completion it couldn't confirm (see below). In `ask` mode, the run asks for help when someone can answer. |
| `error` | something failed |
| `stopped` | it was stopped: `manina stop`, Ctrl-C in the terminal of `manina run`, Esc or `/stop` in `manina`, Stop or Esc on the page of `manina web`, or `manina serve --stop` (every run) |
| `max_steps` | it was not done within `--max-steps` steps |

With Manina's own actor, a busy model does not end the run as `error` at once. When Manina answers the actor's
request for a step with 502, 503 or 504, the run waits, then asks the actor again about the same screenshot,
provided the screen still looks the same (it takes a new screenshot only to compare), up to three times. It waits the
seconds of the answer's `Retry-After`, or else about 1, 2 and 4 seconds, and starts no ask later than 20 seconds
after the first busy answer; a `Retry-After` that would end past that is not waited. Nothing else of the step is
done again, and it is still one step toward `--max-steps`. If the model is still busy, or the screen no longer looks
the same, the run ends as `error` as before. Stopping the run ends a wait at once, and no further ask is made. A
call that cannot connect, gets no answer in time or is refused (such as 402, out of credit) is not asked again. Each
ask again is a new actor call, charged like any other. A 503 from Manina's API is not charged, but if an answer was
lost on its way back after Manina had charged for it, the next ask is charged too: up to three extra actor charges
for one step.

On an iPhone (an Android run does none of what follows):

- The run takes up pending messages after the first plan and before accepting the actor's `done`.
  With a planner that sees the screen, it asks the planner to check completion up to three times per run,
  including the checks for repeated steps below, with automatic planning and with your own steps (`--steps`)
  alike. The Manina account planner receives the screenshot. A chat planner receives the screenshot for a check
  only when it is the actor's own model and takes pictures. With no planner (`manina model planner none`), or a different or
  text-only chat planner, the actor's `done` stands. When the planner returns remaining steps, the actor starts
  those steps with fresh history. The planner can still see the five most recent actions across that reset. Your
  own steps are never replaced: when a check finds the goal not done, the run goes on with your steps and the
  actor's history as they were, and the remaining steps the planner returned are not used. A run configured to check completion ends as `done`
  in one of two ways: the planner's check confirms it, or, when no check can (the planner becomes unavailable,
  including a quota error before the first check; a check fails or times out; or the actor reports completion
  again after three negative checks), you say so. Only in mode `ask` with someone following the run: it asks you
  whether the goal is done; yes ends it as `done`, no asks you to do it on the phone and continue. In mode `auto`
  or `always`, or with nobody to ask, it ends as `needs` with failure code `not_done`.
  Reporting completion again without acting on a disputed result leads to a hand-back.
- A goal that begins by opening an app Manina recognizes ("打开地图，…", "Open Settings and …", "打开 Safari, …")
  starts from the Home Screen, so what the last run left on the screen is not taken for this one's work. Your own
  steps (`--steps`) start where the phone is.
- Where two taps at the same place changed nothing, or the actor is guessing twice on a screen that stays the
  same, the run does not go on repeating: when the step goes back it goes back the phone's own way (on an iPhone,
  `back` as above), else it plans again from the screen, else it asks you (with nobody to ask it ends as
  `needs`, stuck).
- Where it alternates between two pages over five screens (A → B → A → B → A), or
  it has done the plan's last step and goes back to an earlier one, the planner is asked whether the screen shows
  the goal done. A confirmed check ends the run. Otherwise the actor follows the remaining plan (or goes on with
  your own steps). If a cycle is detected with no visual planner or no checks left, the run asks you or ends as
  `needs` with failure code `stuck`. If the check fails, the code is `not_done`. This also applies with
  `--max-steps 0`.
- A wait the actor is unsure of is waited, not asked about: it does nothing on the phone.

`--max-steps` defaults to **100**: tasks take 3 to 10 steps in our tests, so 100 is 10x the longest. It is there
to stop a run that goes nowhere before it spends much: a run that is not done within that many steps ends, and
says so. `--max-steps 0` removes it. The value is digits only: an empty `--max-steps=` is refused, not taken for 0, and so is a number too large to be exact.

## Limits

What the phone and the Mac must be:

- An iPhone without a Home button (iPhone X or later, Face ID): one with a Home button is not supported.
- An iPhone and a Mac on the same Wi-Fi. The iPhone path has been tested on Apple silicon. The Intel
  Mac package includes the same helpers, but control of a real iPhone on Intel is untested.
- The iPhone mirroring to the Mac (**Screen Mirroring > Manina**). It has to be chosen again each time the Manina
  server restarts, and `manina doctor` says when it is not.
- AssistiveTouch on, so the pointer shows, and **Always Show Menu** off in its settings, so its floating button
  stays hidden while Manina is connected. With that switch on, the button can sit on a control, and the agent drags
  it aside (`manina drag`).
- For Chinese text, the Simplified Pinyin keyboard among the iPhone's keyboards.
- The phone unlocked: Manina does not get past the Lock Screen's passcode.

When using the phone:

- There is no command for an agent to open an app: it goes Home and taps the app's icon (a tap on its label does
  nothing), or hands the task to `manina run`.
- `tap --text` and `wait` match what the Mac's text recognition reads, which can misread small or stylised text;
  they need the macOS helper. `tap --text` taps nothing when the label is missing, there twice, still moving, gone
  in the last look before the tap, or, on iPhone, when the screen turns or the pointer is not seen inside the
  label on the picture that shows both. On iPhone, `drag` moves at one fixed speed.
- On iPhone every actual newline in `type` presses Return and can send a message. Keep drafts on one line. In ordinary shell quotes, `\n` types the two characters.
- On iOS 16, `back` has no gesture: it taps the back button it reads at the top left. Where there is none with
  text (an icon alone), it says nothing went back; tap the way back you see.
- Passcode, password, Face ID and verification-code screens are yours to get past: the skill tells the agent to
  stop there and ask you.
- Use one server for a given iPhone. Clients find their server in the same config directory. Each server
  refuses a second run or direct agent command on a busy phone. Separate servers do not share that lock.

**Android** goes through `adb` on macOS, Linux or Windows. Install
[platform-tools](https://developer.android.com/tools/adb), turn on USB debugging and plug the phone in (Wi-Fi:
`manina android pair HOST:PORT CODE`, then `manina android connect HOST:PORT`). On a Mac the screen arrives as a
video stream ([scrcpy](https://github.com/Genymobile/scrcpy)'s server, run on the phone through adb), about 40 ms a
frame instead of 400 to 1400 ms for a screenshot; elsewhere it is screenshots. Where the phone allows it, taps
come from a touch screen of the phone's own (UHID), not injected events. Text in any language is pasted on
Android 7 and later; Android 6 and earlier need [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard) for it.
Xiaomi phones also need Developer options > USB debugging (Security settings); `manina android` says how the phone
is driven and what is missing. The Android emulator works the same way.

**iOS Simulator**: on a Mac with Xcode, a booted simulator is a phone too (`--phone simulator[:UDID]`), for
trying Manina without one. With several kinds connected, `--phone android[:SERIAL]`, `--phone iphone` or
`--phone simulator[:UDID]` says which one (`iphone:NAME` among several iPhones).

## Commands

| Command | |
|---|---|
| `login [PROVIDER]`<br>`auth`<br>`logout [PROVIDER]` | sign in to the Manina account (`login`), what is connected on this computer, sign out. A `PROVIDER` other than `manina` is for [models of your own](#advanced-models-of-your-own) |
| `model`<br>`model actor [MODEL]`<br>`model planner [MODEL\|none]`<br>`model list [PROVIDER]` | which model looks at the screen and acts (the actor) and which one plans (the planner). In a terminal, `model` asks for each in turn, and `model actor` or `model planner` for that one: the list is Manina, when signed in, and the models of the providers you connected. With a name, it is set without asking; a provider that is not connected is refused. `model list` prints what there is to choose from, or one provider's models |
| `devices` | phones this computer reaches |
| `run "GOAL"`<br>`[--steps FILE\|-]`<br>`[--phone android[:SERIAL]\|iphone[:NAME]\|iphone:any\|simulator[:UDID]]`<br>`[--mode ask\|auto\|always]`<br>`[--max-steps N]`<br>`[--save NAME]` | one task; exit 0 only when it ends `done`. `iphone:any`: the first paired iPhone that is ready and free (also for `intents run`, and an intent's `--platform`), named at the start and the end (`chosen` in `--json`), as a named iPhone is when several are paired |
| `send "MESSAGE" [--run ID]`<br>`ask ["QUESTION"] [--run ID]`<br>`stop [--run ID]`<br>`runs` | change what a running task is doing; how far it is, or an answer about it; stop it (exit 1 when it had already ended or was already stopping: nothing was stopped); the runs going on now, with their ids |
| `find "WHAT" [--tap] [--phone P]` | where one thing is on the screen now; `--tap` taps it |
| `screen [FILE] [--text]`<br>`tap X Y`<br>`tap --text "LABEL"`<br>`press X Y [--for MS]`<br>`drag X Y TO_X TO_Y [--hold MS]`<br>`swipe up\|down\|left\|right`<br>`back`, `home`<br>`type "TEXT"`<br>`wait "TEXT" [--gone] [--timeout S]` | the phone for whoever looks at its screen and decides themselves (a coding agent, a script, you): a picture of the screen (at most 1560 pixels on its long side; `--text` lists the text on it with where each piece is, read on this computer), and one thing done on it. Places are that picture's pixels. `tap --text` taps the one piece of text that reads LABEL: the server reads the screen until the label stands still, reads it once more right before the tap, and on iPhone clicks only once one picture shows the pointer inside the label's box, the label read again on it, all while it holds the phone; on iPhone, `drag` presses, holds (300 ms), moves and lets go; `wait` looks until TEXT is on the screen, or with `--gone` until it is not (10 s unless `--timeout`). No model is asked, nothing is written to the history, and a phone a run is driving is left alone. All take `--phone`; with several phones it has to be said, and `iphone:any` is refused (a place on the screen is one phone's). To type text starting with `--`, use `manina type -- "--example"`. `screen --text`, `tap --text` and `wait` need the macOS helper |
| `doctor [--phone iphone[:NAME]\|iphone:any\|android:SERIAL\|simulator:UDID]` | what is in the way of using the phone: the server, Bluetooth, the iPhone's connection, mirroring, an iPhone turned away because its pointer could not be seen (AssistiveTouch first), an Android phone refusing input or giving screenshots instead of video, reading the screen's text, the Manina account; each failure with the next step; `iphone:any` checks every iPhone. Exit 1 when the phone cannot be used |
| `intents [list]`<br>`intents add NAME "GOAL" [--steps FILE] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--platform any\|android[:SERIAL]\|iphone[:NAME]] [--off]`<br>`intents run NAME`<br>`intents rm NAME` | saved intents |
| `schedule [list]`<br>`schedule install\|uninstall`<br>`schedule run` | schedules from this computer |
| `history [list]`<br>`history show ID\|latest`<br>`history export [--output FILE]` | runs on this computer; the list starts each with its id, and `show` takes its start |
| `mode [ask\|auto\|always]` | [how much a run does without asking](#what-it-asks-before-doing) |
| `android [status] [--phone android:SERIAL]`<br>`android pair HOST:PORT CODE`<br>`android connect HOST:PORT` | an Android phone: whether it takes input, video or screenshots, how taps arrive; pairing and connecting over Wi-Fi (a wrapper over `adb pair` and `adb connect`) |
| `iphone pair\|status\|forget [NAME]`<br>`iphone rename OLD NEW`<br>`iphone shot FILE [--phone iphone:NAME]`<br>`iphone input [--phone iphone:NAME] COMMAND` | the iPhones, from a Mac; NAME is one of several (`pair NAME` with none paired yet names the first). `rename` keeps the receiver it mirrors to, and is refused while a run or a command has the phone. `iphone input` waits for no one: while a run or another command has that iPhone it is refused as busy |
| `skill install\|uninstall [claude] [codex] [--force]`<br>`skill install\|uninstall --to DIR [--force]`<br>`skill show` | [give the phone to your coding agent](#3-give-the-phone-to-your-coding-agent): puts the skill where the agent reads skills (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` move it), or takes it out again; prints it. Use `--to DIR` instead of naming agents for a custom destination. A forced install can overwrite an existing skill. Uninstall only removes files Manina installed |
| `telemetry [on\|off]` | [usage stats](#usage-stats): whether they are sent, or turn them on or off |
| `web [--no-open]` | the page in a browser: starts the server when it is not running and opens the page; `--no-open` only prints its address |
| `serve [--schedules] [--stop]` | the server (started when needed). `serve --ensure` prints its address and access token for a client |
| `update [VERSION] [--check]` | for an install made by the installer: fetches the newest release (or release VERSION, a prerelease or an older one), checks it against the release's SHA256SUMS, tries it beside the version in use, and only then makes it the one `manina` runs; a failure on the way leaves the version in use as it was. It keeps that version and the one before, and for each agent whose skill Manina installed in the agent's own skill folder, installs the new version's skill (one put elsewhere with `skill install --to DIR` is not found). It stops no server: one that is running is replaced by the next command that uses the server and finds no task going on in it. `--check` only says which release is the newest, for any install. An install from npm (`npm i -g manina@latest`), an unpacked archive or a checkout is not updated: it says how |
| `help`<br>`version` | the commands, as text; the version |

| Setting | |
|---|---|
| `--json` | makes a command print its result as JSON (`help` is always text, and so is the startup message from `serve`) |
| `MANINA_CONFIG_DIR` | moves the config (credentials, history, intents) |
| `MANINA_DEBUG=DIR` | saves the picture sent to the model at each step into DIR |
| `MANINA_NO_UPDATE_CHECK=1` | no daily check for a newer release, and no line about one |

## Your data

- **`manina run` with the Manina account** sends the goal and pictures of the screen to Manina's service, which
  plans and picks actions. Signed-in intents belong to the account.
- **Without a Manina account** intents and the record of runs are kept on this computer only; what goes to a
  provider of your own is said under [Advanced](#advanced-models-of-your-own).
- **A run's record** is its goal, its plan and each step, with the text a step typed and the messages you sent
  while it ran (those that came too late for it to act on too). It is kept in `runs.jsonl` in the config dir.
- **A run's record also counts its model calls** under `calls`: calls to the actor (`act`), to a model to find
  something on an iPhone's screen (`locate`), and to the planner by kind (`plan`, `replan`, `check`, `type`, `open`).
  For the act answers of the Manina account that the run itself was given back, it also keeps each valid id, in order
  (`act_ids`), and the first and the last valid reading of the account's balance and of its free credit
  (`balance_micro_usd`, `free_credit_micro_usd`), in whole millionths of a dollar from 0 to 2^53 − 1; anything else is
  left out. `calls` holds no model's or provider's name, and no cost of the planner or of a model of your own.
  `manina history show ID` prints them. They stay on this computer: the account's History and the usage stats do not
  get them.
- `balance_micro_usd.first` minus `last` is only the change in the account's cash balance between those two
  readings: it leaves out the first act, anything before or after, and what free credit paid, and it takes in the
  planner calls, lookups and any other use of the account in between. For what one run cost the Manina account,
  read `data.account.balanceMicroUsd` and `data.account.freeCredit.remainingMicroUsd` from `manina auth list --json`
  before and after it while nothing else uses the account; a provider of your own is paid apart.
- **Signed in,** the CLI also tries to sync the run to the account's History. It sends the goal, the plan and what each
  step did, without the field of typed text and without the messages. The plan and a step's own words may still quote what was to be typed, and a plan
  written again for a message may reflect it.
- Set `MANINA_DEBUG` to save a run's debug screenshots to a local directory.
- **A newer release:** about once a day, after a command in a terminal, a release build asks github.com which
  release is the newest (where github.com/Manina-AI/manina/releases/latest leads), in the background, and says so
  when one is out; `manina update` asks it too, and downloads from GitHub. The request carries nothing about you: no
  account, device or use, and a user agent that says only `manina`. Off with `MANINA_NO_UPDATE_CHECK=1`, and in CI.
- **`manina screen`** writes the picture where you say, or to one file in the temporary directory that the next
  `screen` writes over, readable by you only. It and the commands that act on the phone directly send nothing to
  Manina's models or run history, including the text passed to `type`.

### Usage stats

Release builds send anonymous usage stats to PostHog.

| | |
|---|---|
| Sent | the command and recognized subcommand (such as `run`, `tap` or `skill install`; excludes automatically started servers), whether it worked and, when it did not, a code for why (for a task, the one the server counts), where in Manina, the kind of error (one of a fixed list of class names) and the HTTP status; the coding agent it was run from (Claude Code, Codex, another, none), told by the names of the variables it sets, never their values |
| | each use of the phone and the way in: a task from `manina run`, the terminal interface, the page, a schedule, a direct phone command (whether it acted or only looked), or another program. Raw `iphone input` calls count only in command totals because setup scripts also use them |
| | a task that could not start: the way in, the error class, where it failed, and a code for why (busy, no model, not paired, not mirroring, …) |
| | how each task ends (status, seconds, Android or iPhone, planned or your own steps, the mode, whether someone could answer its questions) and, when it is not done, a code for what ended it, where in Manina, the kind of error, the HTTP status a model answered with, the step it was at, its kind of action, retries, how often that step was tried, the model's own confidence, how long the step took and the steps done |
| | counts and times for each task's steps: actions by kind, steps you did, whether you said the goal was done, how often the screen stayed the same, pointer corrections, new plans and planner failures, completion checks and how many found the goal unfinished, times the run intervened in repeated actions or back-and-forth navigation, your messages; time reading the screen, planning, waiting on the model and acting on the phone, to 100 ms; whether the model is the Manina account's or a provider of your own (the provider's name when it is built in, else "custom") |
| | when you stop a task, change it or say no to a question, and at which step |
| | pairing an iPhone and its connection: started, done or what was missing, mirroring and Bluetooth coming and going, and how long they lasted (in spans: under a minute, 1–5 minutes, … over a week), told apart when the server stopped with them still up |
| | the first time each step of getting started happens, and the first use of each day, with the time since the first run and whether this computer started on a version that counted it (a new install) |
| | the version, the OS, the processor (arm64, x64) and the fixed library name (`$lib` is `manina-cli`) |
| | with each event: the random id, and the time to the hour |
| Never sent | goals, steps, screens, apps, accounts, keys, devices or error messages |
| How | every value is yes or no, a number, or a word from a fixed list in `packages/core/src/stats.ts`; a test fails if anything else would be sent, and the sender checks each batch once more before it sends it |
| PostHog | told to make no person profile (`$process_person_profile`) and to look up no place from the address the stats come from (`$geoip_disable`); it still sees that address, as any server does, and notes when it got them |
| The id | a random one made on this computer, in `telemetry.json` in the config dir |
| Turn off | `manina telemetry off`, `DO_NOT_TRACK=1` or `MANINA_TELEMETRY=0`; they are off in CI |

The CLI writes a notice to stderr before stats can be sent and repeats it when what is sent changes.
`manina telemetry` says whether they are on. Builds from source have no key and send nothing.

Off means nothing more goes out: what was waiting to be sent is dropped, and a batch on its way is checked again
and not sent. Nothing noted before stats were turned off is sent, even when they are on again by then. A command whose stats are off (by any switch, or a build from source) tells the server it talks to,
which sends nothing more until it is started again; `manina schedule install` keeps the environment's switches
for the background server. An unreadable `telemetry.json` counts as off until `manina telemetry on`.

## How it works

A local server holds the phones and does the runs. Commands that need it start it on demand. Commands such as
`help`, `version` and `skill install` run locally on their own.

- It listens on `127.0.0.1` only. Each API request carries the token from `server.json` (0600) in the config dir.
- A run goes on when the terminal that started it closes.
- A run's events (plan, steps, questions, end) are a server-sent event stream, so another client can follow and
  answer it.
- `manina serve --stop` ends the server.
- The same server serves the page and its files under `/web/` without a token. The address `manina web` opens
  carries the token after the `#`. The browser omits this part when it requests the page. The page keeps the token
  for the tab and uses it for API requests. Whoever has that address can use the server until it restarts.
- `manina web` does not give that address to the program that starts the browser, whose arguments other accounts
  on the computer could read: it sends the browser to `web.html` (0600) in the config dir, which sends it on. The
  file is removed when the server ends. Nothing the server answers is kept in a browser's cache.
- A request that names this computer anything but `127.0.0.1` or `localhost` is refused, so a page elsewhere
  cannot reach the server by pointing a name of its own at this computer.

`manina login` opens the sign-in page; after you allow this computer, the page posts the session to a
one-time port on `127.0.0.1`. Credentials are kept in `auth.json` (0600) in the config dir.

## Advanced: models of your own

`manina run` is built for the Manina account. It can also run on a model provider of your own, with an API key.
Existing providers are kept for development. No new providers will be added.

`manina login NAME` connects one, and `manina login --other` lists what can be connected.

| Provider | Does | Connect with |
|---|---|---|
| `manina` | plans and acts, billed to your account | the sign-in page in your browser |
| `typesafe` | acts (Jev) | an API key, or `TYPESAFE_API_KEY` |
| `openai-codex` | plans and acts, on the Codex allowance of a ChatGPT plan | ChatGPT's sign-in page in your browser (`--device`: a code typed on any device) |
| any other provider (`openai`, `anthropic`, `google`, `deepseek`, `openrouter`, ...) | plans; acts with a model that takes pictures | an API key, or the provider's own variable (`OPENAI_API_KEY`, ...) when no key is saved |
| an API of your own | the same | `manina login ID --api URL --model MODEL [--vision]` |

A model is named `provider/model`. `manina model list [PROVIDER]` lists them and marks the ones that take pictures.

```sh
manina login deepseek
manina login openrouter
manina model actor openrouter/qwen/qwen3-vl-235b-a22b-instruct
manina model planner deepseek/deepseek-flash
```

With nothing chosen:

- **the actor** is Manina when signed in, else TypeSafe when connected;
- **the planner** is the Manina account's when it is the actor, else DeepSeek's when it is connected.

`manina model planner none` plans nothing: the goal is the one step, unless you give the steps with `--steps`.

The actor receives screenshots and task context. A chat planner receives the goal and, when replanning, the plan
and recent actions. On an iPhone, a chat planner that is the actor's own model and takes pictures also receives the
screenshot when it checks whether the goal is done; no other chat planner is sent the screen.

`manina login openai-codex` signs in with a ChatGPT account, the way the Codex CLI does, and its models run on
that plan's Codex allowance instead of an API key's bill. What the sign-in hands back is kept in `auth.json` and
renewed by itself. It is a sign-in of its own: the Codex CLI's is not touched, and each can be signed out without
the other. The page sends the browser back to port 1455 on this computer, the one the Codex CLI uses: when that port
is taken, or the browser is on another computer, `--device` signs in with a code instead. All its models take
pictures, so any can be the actor:

```sh
manina login openai-codex
manina model actor openai-codex/gpt-6.2-sol
manina model planner openai-codex/gpt-5.6-luna
```

A question to a running task (`manina ask "what did the price say?"`, or `? QUESTION` in the terminal of
`manina run`) is answered in words by a model that is part of what the run thinks with, settled when it starts: the
actor when it is a chat model, else the planner, else DeepSeek when connected. (A run that started with none of
these is answered by one connected since, from the steps alone.) Only the actor is shown the last picture of the
screen the run took, over the same connection (address and key) the run's own steps use: a question never sends a
run's screen anywhere it was not already going, whatever is connected or chosen later. Manina's own models and Jev
do not answer in words. A question and its answer are not kept.

<details>
<summary>An API of your own, and <code>manina.json</code></summary>

The choice is kept in `manina.json` in the config dir, where a provider of your own is written like this:

```json
{
  "actor": "lab/qwen-vl",
  "provider": { "lab": { "api": "https://lab.example/v1", "models": { "qwen-vl": { "vision": true } } } }
}
```

| Your API speaks | `"npm"` | `api` is the root with this under it |
|---|---|---|
| OpenAI's chat completions | (none) | `/chat/completions` |
| Anthropic's messages | `"@ai-sdk/anthropic"` | `/v1/messages` |
| answers about a screen, the way Jev does | `"typesafe-system-one"` | `/systemone` |

The last is then an actor like `typesafe`.

</details>

## Feedback

Something wrong, or missing? Open an issue at [github.com/Manina-AI/manina/issues](https://github.com/Manina-AI/manina/issues).
Include `manina version`, the failing check from `manina doctor`, what you expected and what happened. Remove account and device details before posting.

## Development

With [Bun](https://bun.sh) 1.4 or later:

```sh
bun install
bun run dev version            # run from source: bun run dev <command>
bun run web                    # open the page from source (built on the first request for a page file)
bun run build                  # or build the programs into dist/VERSION/
bun test && bun run typecheck  # check everything
```

From source, an iPhone also needs the Mac helpers built: `native/build.sh` (Xcode Command Line Tools, and
`brew install cmake pkg-config openssl libplist`). On a Mac, `bun run build` builds them too, so it needs the same,
and packages the receiver only when the OpenSSL linked into it is 3.0 or later (Homebrew's is).
The tests of the Mac helpers run when `native/build.sh` has built them.

```
apps/cli             the command line, and the interface it opens with no command (`src/tui`, on Ink)
apps/server          the HTTP API and event stream, the scheduler, the background service
packages/core        the run loop, providers, phones (Android, iPhone), intents, schedules, history
packages/contracts   what the server and its clients say to each other: the requests' schemas and the answers' types
apps/web             the page `manina web` opens (React): a view of the same session the terminal interface draws; the server sends it, and the compiled program carries it
packages/client      what every client shares: the connection (nothing but fetch), how answers are read, the session an interface is a view of
native/macos         Swift: a Mac's Bluetooth keyboard and pointer, video decoding, text recognition
native/airplay       C: the AirPlay receiver, built from UxPlay (built for macOS)
skills/phone         the skill `manina skill install` puts where a coding agent reads skills
docs                 for whoever changes Manina: the layout for phones and computers, the plan, the native programs
```

More in [CONTRIBUTING.md](CONTRIBUTING.md).

<details>
<summary>Releasing</summary>

1. Add a `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md).
2. Set the version in every `package.json`, and merge.
3. Push the tag `vX.Y.Z`. The Mac archives' `native/SOURCE.receiver` names `native/airplay/` at that tag as the
   receiver's source.

[The release workflow](.github/workflows/release.yml) then:

- builds each platform on its own runner (the two Mac archives carry the helpers in `native/`, with the receiver's
  licence, `SOURCE.receiver`, its source in `receiver-source/` and the notices of what is built into it), and runs
  the program it built there;
- publishes the archives and `SHA256SUMS` as a GitHub release, with the receiver's source
  (`manina-receiver-source-X.Y.Z.tar.gz`: `native/airplay/` at the tag and the UxPlay archive it builds) and, on the release's
  page, where that source is and which libplist and OpenSSL each Mac archive links;
- publishes the npm package: a launcher that fetches its version's archive from the release and checks it against
  `SHA256SUMS`.

[`install.sh`](install.sh) is read from `main` by everyone who installs with it (https://manina.ai/install.sh serves
that file), and fetches the newest release (or
the one asked for): it has to keep installing every release from 0.2.1 on.

CI runs typecheck and tests on pull requests. Merging to `main` does not run them again. A pull request that touches
the release workflow, `scripts/`, `native/`, `npm/`, `install.sh` or `third-party-licenses/` also builds and runs the Linux x64
program. Changes to `native/` or `scripts/` add the Apple Silicon build. Pull requests publish nothing.

`gh workflow run release --ref BRANCH` tests every platform without publishing. Selecting a version tag for a
manual run follows the same publishing rules as a tag push. `bun run build [TARGET...]` builds the archives here.
A published build gets the PostHog project key for usage stats from the repository variable `MANINA_TELEMETRY_KEY`
(PostHog project "Manina CLI"). See `apps/cli/src/telemetry.ts`, and `packages/core/src/stats.ts` for what may be sent.

</details>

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

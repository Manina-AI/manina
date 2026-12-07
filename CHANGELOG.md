# Changelog

## Unreleased

- An iPhone can be named when it pairs and renamed later. With no iPhone paired yet, `manina iphone pair kitchen`
  pairs it as `iphone:kitchen` (it mirrors to **Manina**, as the first one always did); with no name it is `main`, as
  before, and an iphone.json from before keeps its phone as `main`. `manina iphone rename OLD NEW` renames any of
  them, the first one too: its pairing, address, pointer travel, ways and remembered devices go with it, and it
  keeps the receiver it mirrors to (`manina iphone status` names it when it is not "Manina NEW"), so nothing is
  chosen again on the phone and mirroring goes on. A name taken by another phone, or by the receiver a renamed one
  kept, `any` and `all` are refused, and so is a rename while a run or a command has the phone.
- Opening an app on an iPhone clears what Spotlight kept from the last search before typing the name: on iOS 16 a
  second open of the same app typed it twice and searched the web instead.
- One Mac can hold several iPhones, each with a name, each used on its own and at the same time as the others:
  `manina iphone pair work` pairs a second iPhone called `work`, which mirrors to its own receiver
  (**Screen Mirroring > Manina work**), and `--phone iphone:work` uses it (`run`, `screen`, `tap` and the rest,
  `iphone shot`, `iphone input`, `doctor`). A run or a command on one iPhone does not wait for one on another. All
  share this Mac's one Bluetooth keyboard and pointer, and each report goes to its own phone. With several paired,
  `--phone iphone` is refused and names them; `manina iphone status` shows each, `manina devices` lists each as
  `iphone:NAME`, and `manina iphone forget NAME` forgets one. One iPhone pairs at a time. With one iPhone nothing
  changes: it is still `--phone iphone` and **Manina**, and iphone.json keeps the shape an older Manina reads.
  After a second iPhone is added, an older Manina still drives the first one and leaves the others alone. Four
  iPhones at most on one Mac. Not yet tried with two phones.
  A picture on one phone's receiver that comes from another of them (chosen under the wrong name) is not taken
  for that phone's and never costs it its pairing: `manina iphone status` and `manina doctor` say which name to
  choose. Each iPhone has its own pointer travel, which Manina measures on it by itself at the first command
  there (only the pointer moves; nothing is saved from a moving or covered screen, and it tries again later), and
  measures again when the first aim keeps landing far off. `manina iphone pointer` shows where each iPhone's
  numbers come from; `manina iphone pointer NAME measure` measures now, `NAME X0 WIDTH HEIGHT` sets them by hand
  (before what is measured; `MANINA_POINTER_WORK="x0 width height"` for `iphone:work` before both), and `default`
  goes back to measuring; swipes follow it. A forgotten iPhone leaves Screen
  Mirroring at once and its Bluetooth device is never taken as another iPhone's; a name nothing paired as is let
  go when its three minutes end. `manina runs` and `manina history` show which iPhone, by its name here (never
  sent to the account). A Bluetooth helper from before this drives one iPhone as before, and with more says to
  build it again.
- `manina iphone pair` on an iPhone that is already paired and working no longer costs it its pairing: the
  device it has keeps its place while it listens, mirroring from its own address is not cut off, and the pointer
  check during pairing looks only at a device that is new, twice before turning it away, and waits for any task or
  command on the phone. The phone's own device is checked at its first use, and is never turned away by a check:
  only a device that paired in a window opened while the server runs can be. Before, a check after a server
  restart with the Screen Mirroring list still open on the iPhone took its pairing away; now the command says the
  pointer was hidden, what it saw and what to close, and the pairing stays. The check also finds the pointer
  anywhere on the picture, so another model's pointer travel no longer fails it.
- `manina run "GOAL" --phone iphone:any` runs on the first paired iPhone, in the order they were paired, that is
  connected, mirroring and not busy, and says which: `iphone:work · iPhone (…) · GOAL` when it starts, `… · on
  iphone:work` when it ends, and `chosen` in `--json`. Two runs asking at the same moment never get the same phone.
  When none is free it is refused at once with what each is doing (running "…", in use by a command, not
  mirroring); nothing waits. `intents run --phone iphone:any` and an intent saved with `--platform iphone:any` take
  it the same way. The direct commands (`screen`, `tap`, `wait` and the rest) and `find` refuse it: a place on the
  screen belongs to one phone. `doctor --phone iphone:any` checks every iPhone. `any` and `all` can no longer name an
  iPhone.
- The phone skill says how to test with two phones (a message, an invitation or a call from one to the other): one
  command per phone, `wait` on the second for what should arrive, a place on one phone's picture never used on the
  other, and a banner caught as it shows or found afterwards.
- `manina login` with no provider signs in to the Manina account straight away, instead of asking which provider to
  connect; `/login` in the terminal interface does the same. `manina login manina` still works. The list of
  providers is now `manina login --other`, and comes up too when `--key`, `--api`, `--model`, `--vision`,
  `--anthropic` or `--device` is given without a provider.
- The provider `openai` is listed as "OpenAI API key" instead of "OpenAI", beside "OpenAI Codex" (the ChatGPT plan):
  the two names now say how each is connected. Its id is still `openai`.
- `manina login [PROVIDER]` and `manina logout [PROVIDER]` take the place of `manina auth login` and `manina auth
  logout`, which are gone; `manina auth` (or `manina auth list`) still says what is connected.
- `manina model` is how the models are chosen, in place of `manina auth use` and `manina models`, which are gone.
  In a terminal, `manina model` asks for the actor (the model that looks at the screen and acts) and then the
  planner, each from Manina, when signed in, and the models of the providers you connected; `manina model actor`
  and `manina model planner` ask for one. With a name (`manina model actor openrouter/…`, `manina model planner
  none`) it is set without asking, and a provider that is not connected is refused instead of saved. `manina model
  list [PROVIDER]` lists the models. In the terminal interface, `/model` takes the place of `/models` and `/use`.
- In a terminal, what `manina` writes beside its result is no longer all red: the page to sign in at, "Waiting for
  the browser…", the server's first line and `manina doctor`'s report are plain. An error has only its `manina:`
  red. `manina doctor` colors the mark of each check (`ok` green, `note` yellow, `FAIL` red) and breaks a long next
  step between words at the terminal's width. `NO_COLOR` and `TERM=dumb` turn the colors off; piped output has none,
  as before.
- `manina history` starts each run with the start of its id, for `manina history show ID`; a start that several
  runs share is refused instead of showing one of them.
- `manina intents add` refuses two kinds of schedule at once (`--daily 08:30 --every 30m`); before, one was kept
  and the other dropped without a word.
- An unknown command (`manina stauts`) is said at once, without starting the server first.
- `manina iphone shot FILE` creates a new file 0600, and tries to set an existing regular file you own to 0600
  after writing. It still writes where it is told (through a link, into a pipe).
- `manina doctor` that finds something in the way prints its report as it is, without `manina: ` before the first
  check.
- On an iPhone, a run with your own steps (`--steps`) now has the actor's `done` checked against the screen by a
  planner that sees it, as a planned run does: up to three checks, also when the run goes back and forth or goes
  back after the last step. When the actor says done and no check can confirm it (a check fails, or the actor says
  done again after three that found it not done), you are asked (mode `ask`) or it ends as `needs` (`not_done`);
  going back and forth or back after the last step once the three checks are used asks you too, or ends as `needs`
  (`stuck`), also with `--max-steps 0`. Your steps are still never replaced: no plan is written or rewritten, and
  a check that finds the goal not done lets the run go on with them. With today's planner quota used, a check
  fails as it does in a planned run, and the run says the planner can't check the screen; it no longer says to
  write the steps with `--steps`. Before, the actor's `done` stood. Android, `--planner none` and chat planners that do not see the screen are unchanged.
- `--steps` can type: the run can type a line of your own steps that is `type` (in any case) or `输入`, then a colon
  (`:` or `：`) and the text, or the text in quotes (`type "TEXT"`, `输入"TEXT"`, `输入“TEXT”`, `输入「TEXT」`), with
  nothing else on the line. When it types for
  such a line, it takes the text from the line if the model answers TYPE with an `op_prob` of 0.7 or more (a bar
  for this alone) and names the line's number itself; and if, so far in the run, Manina has not tried to type the
  text of a step it was unsure of, no typing from your lines has failed, no line with the same text was typed this
  way, and you have not been asked anything. The text goes into the field that has the focus, as any text
  Manina types: the field's contents are not checked, a few characters do not come out as written (on an iPhone a
  Tab moves to the next field and some full-width marks become their ASCII ones), and a text can be left partly
  typed when typing fails. Other forms, such as `Type TEXT` or the text alone, and everything else are as before.
- The phone skill now has the coding agent plan before `manina run`: one specific goal per run (app, what to do,
  what the end screen shows), a bigger task split into several runs, its own `--steps` when it knows the way, and
  a look at the screen instead of the same goal again when a run is not `done` (`references/runs.md`).
- When Manina cannot see the iPhone's Bluetooth pointer and turns the phone away, `manina doctor` says so and lists
  what to check: AssistiveTouch on (Settings > Accessibility > Touch > AssistiveTouch) first, then a still screen,
  then another device on the same Apple Account; then how to let the phone in again (`manina iphone forget`,
  `manina serve --stop`, `manina iphone pair`). Before, it said the phone was not paired, or that the keyboard
  reached another device. Pairing now recommends turning AssistiveTouch's **Always Show Menu** off,
  so its floating button stays hidden while Manina is connected (the pointer still works).
- iPhone mixed Chinese and English: the last English letter before Chinese is no longer lost (`walk一下` typed
  `wal`): Ctrl+Space waits until the field shows that letter, a second at most.
- iPhone typing no longer leaves out characters it cannot type and reports success: `manina type "café 😀"` and a
  run's typing now type nothing and name those characters (accented letters, emoji, control characters, a Chinese
  character with no known pinyin); one that cannot be seen is named by its code point (`U+200B`). The same holds
  for `manina iphone input type`, which no longer drops a no-break space, vertical tab or form feed at the end of its
  text and types the rest. A tab is typed as Tab anywhere in the text, and Windows line ends as one Return.
  Reading the iPhone's screen while typing Chinese no longer holds up the server: other requests and the live
  picture go on while the text is read, and the read stops after 30 seconds.
- `manina stop [--run ID]` stops a running task from any terminal: the only one going on, or the one `--run`
  names. Before, a run was stopped from where it was followed (Ctrl-C in the terminal of `manina run`, Esc or
  `/stop` in `manina`, Stop or Esc on the page of `manina web`) or with every other run by `manina serve --stop`.
  A run that ended on its own before the stop came, or that an earlier stop is already ending, is not reported
  as stopped: `manina stop` says so and exits 1.
- The server API: `POST /runs/:id/stop` answers `{ "stopped": true }`, or `{ "stopped": false, "status": … }` with
  how the run ended when it had already ended (a run is kept for ten minutes after it ends), or `"stopping"` when
  an earlier stop is already ending it, instead of `{ "ok": true }` either way.
- The server API: `GET /account` signed out of Manina is a 409 with code `signed_out`, not a 500; an answer to a
  run that does not exist is a 404, as for the other run routes, not a 409.
- A goal is at most 1,000 characters, trimmed and counted as the Manina account's /act and /plan count them
  (JavaScript's length: an emoji such as 😀 is two), checked the same way everywhere: `POST /runs` and
  `PUT /intents` (400), `manina run` and `manina intents add` before anything is sent or saved, and a scheduled
  intent saved before this rule, refused when its time comes before the phone is taken. A message that would take
  the goal with the messages sent past that is refused when it is sent (422, however long the message: it has no
  limit of its own any more), instead of every later step being refused and the run ending in error. A record of a
  longer goal kept from before is cut to 1,000 characters for the account's History, never in the middle of an emoji.
- On an iPhone, in mode `ask` with someone following the run, when no check can confirm a run done (the check
  failed, or all three found it not done), the run asks you whether the goal is done: yes ends it as `done`.
  Before, each yes to "do it on the phone, then continue?" cost another round, up to `--max-steps`. In `auto` and
  `always`, and unattended, it still ends as `needs`. The usage stats say whether you said a run was done.
- A message that comes while a run's question waits for an answer sets that answer aside: the run takes the message
  up when the question is answered and decides again for the changed goal. Before, a yes to "Is the goal done?" or
  to a final step was acted on for the goal as it was, and the message was kept only as late.
- **Money steps always ask, in `ask` and `auto` alike**: paying, buying, any "order", subscribing, transferring,
  topping up, donating, tipping, red packets, any amount, by sign, currency word or three capital letters ("Tap Buy",
  "Tap Order", "Top-Up", "Send 20 USD to Sam", "Send 20 CAD to Sam", "Send 20 euros", "点击购买", "点击转账",
  "Tap Subscribe"), however they are spaced or hyphenated. Before, `auto` paid unasked when the goal
  seemed to ask for it, and read goals such as "查看购买记录" or "Transfer photos to my laptop" that way; no goal
  lets a payment through now. `always` still asks nothing.
- In `auto`, a step that sends, publishes or deletes is done unasked only when the goal has that verb (send/发送,
  post/发布/发表, delete/删除: the same words as before, so "发给" and "删掉" are not one and "总结小王发给我的消息" or
  "恢复昨天删掉的便签" asks) and no word that says not to anywhere in it (not, cannot, never, without, avoid, 别, 不,
  勿, 莫, 取消, forbidden, prohibited, 禁止...).
  This asks more often than before ("帮别人发送", "分别发送" ask): before, "备注部分别再发送" was taken as a yes.
  A goal that reads, views or looks for something (view, read, check, open, find, search, 查看, 看看, 浏览, 读, 检查,
  打开, 找, 搜索...) asks too: "查看小王发送给我的消息" no longer sends and "Read my previous post" no longer posts
  unasked. A goal that also does it asks as well ("打开微信发送消息给小王").
  A step that only confirms asks.
  And `auto` asks wherever it asked before: a step is done unasked only when the rules before this release would
  have done it too, so none is done unasked that was asked about before. A test checks it for every goal and step
  in the tests, in every mode, against a copy of the rules before.
- In `auto`, a planner of your own model tags each step it writes with its kind (none, send, post, delete, pay) and
  whether the goal asks for it, and a step it tags as not asked for asks even where the words let it through:
  "总结小王发送给我的消息", "恢复昨天删除的便签" and "Summarize my previous post" no longer send, delete or post unasked.
  A tag only adds questions; a step with no tag (the Manina account's planner tags none yet) is decided as before.
- Any step that spends money, sends, publishes or deletes is a final step ("Send details to Alice",
  "删除列表中的旧条目", "给小王发消息", "给小王发一封电子邮件", "Empty Trash" were not; any word for doing away with
  something, "clear", "remove", "清空" and the like, now deletes), except one that only opens or views a place and taps nothing and does
  nothing more ("打开订阅列表", "打开我的订阅"; "Go to the Pay button and tap it" was taken for one). The words that made a
  final step before still make one wherever they are ("Open Purchase History" and "查看发送记录" ask in `ask`, as before).
- A scheduled intent saved with a goal of only spaces is refused when its time comes, before the phone is taken, as
  `POST /runs` refuses it.
- `--max-steps` takes digits only: an empty `--max-steps=` is refused instead of meaning no limit, and so is a number
  too large to be exact (310 digits were Infinity), before an intent is saved with `--save`.

- New direct commands for coding agents: `manina drag X Y TO_X TO_Y` on iPhone presses, holds, moves and lets go (a slider,
  or the floating AssistiveTouch button when it covers a control); `manina tap --text "LABEL"` taps the one piece of
  text on the screen that reads LABEL, read and tapped by the server while it holds the phone, and refuses (tapping
  nothing) when the label goes or moves before the tap or, on iPhone, the screen turns, or the pointer is not seen
  inside the label on the picture that shows both; `manina wait "TEXT"` waits until TEXT is on the screen (`--gone`: until it
  is not); `manina doctor` checks the server, Bluetooth, mirroring, reading the screen's text and the account, with
  the next step for each failure. Errors from typing, a busy phone and a lost Bluetooth link say what to do next.
  `manina iphone input` is refused as busy while a run or another command has the iPhone.
  The phone skill is shorter, starts from `doctor`, has notes on what went wrong in real sessions (AssistiveTouch
  covering a control, `home` opening the app switcher), and asks the agent to suggest an issue on GitHub when the
  person says something went wrong.
- The Mac archives carry the AirPlay receiver's source in `native/receiver-source/`, with a `README.md` that says how
  to build it, and `native/SOURCE.receiver` says how to build it too, with the SHA-256 of the files it was built from
  and the libplist and OpenSSL versions read from the libraries linked in. In a release it also names the receiver's
  source in this repository, `native/airplay/` at the release's tag, and the release's page has that source with
  UxPlay's. `THIRD_PARTY_LICENSES.txt` in those archives also carries the notices of UxPlay,
  csrp (MIT), llhttp (MIT), libplist (LGPL-2.1-or-later) and OpenSSL (Apache-2.0). The
  receiver is no longer compiled for the building CPU (`-march=native`), so the Intel Mac one runs on older Intel Macs
  too.
- On an iPhone (Android runs are unchanged): a run takes up a message that comes while its last step is decided,
  instead of ending without it, and one that comes while the first plan is written goes into that plan. The run asks
  its planner to check completion against the screen. The Manina account planner receives the screenshot; a chat
  planner receives it for the check only when it is the actor's own model and takes pictures, and any other chat
  planner is not asked to check. Remaining steps become the plan (at most three checks a run), and the actor's record
  of its steps starts over from that screen. Runs configured for a visual check require confirmation even if the
  planner runs out of quota before its first check. An unconfirmed completion leads to help or `needs/not_done`.
  Other runs accept the actor's completion. Going round the plan without a visual check available leads to help or
  `needs/stuck`, including with `--max-steps 0`. A goal that begins by opening a recognized app
  starts from the Home Screen. Two taps at the same place that
  change nothing, or the actor guessing twice on an unchanged screen, lead to the phone's own Back (when the step
  goes back), then a new plan, then a question to you, instead of more of the same. Alternating between two pages
  (A → B → A → B → A), or going back to an earlier step after the plan's last one, has the planner check
  the screen against the goal, and done is done. An unsure wait waits instead of asking you. On an iPhone, a step
  or goal that opens one of iOS's own apps by its English name ("打开 Safari", "Open App Store") goes through
  Spotlight, and an app name ends at the first clause ("打开时钟，用秒表…" opens 时钟). The usage stats count the
  checks, the checks that found it not done, and the times a task stopped repeating. The CLI shows the updated
  stats notice before sending these counts.
- The README starts from what Manina is now: a plugin that lets Claude Code and Codex use an iPhone from a Mac,
  either step by step themselves or by handing the whole task to `manina run` on the Manina account. It says
  what the phone must be and what does not work (Limits), and where to report problems. Model providers of your
  own for `manina run` moved to an advanced section: they still work, but are kept for development and get no new
  providers.
- `manina skill install` lets Claude Code and Codex use the phone themselves: it puts a skill where each reads
  skills, which tells the agent how to look at the screen and act on it with `screen`, `tap`, `type` and the
  rest, and to stop and ask before it sends, pays or deletes, and at a passcode. It follows `CLAUDE_CONFIG_DIR` and
  `CODEX_HOME`, does not write over a `phone` skill it did not write or one changed since (`--force` does), never
  writes through a symbolic link, checks every place before writing any and puts back the very files that were
  there (their mode and owner too) when a write fails. `manina skill uninstall` takes out only what it wrote, from
  every place or from none. Agents set to keep their skills in the same folder share one install. The usage stats
  count `skill` as a command, by its subcommand.
- `manina screen`, `tap`, `press`, `swipe`, `back`, `home` and `type` act on the phone for whoever looks at its
  screen and decides themselves: a script, a coding agent, you. `screen` writes a picture (and with `--text` lists
  the text on it with where each piece is); the others take places on that picture. No model is asked and nothing
  is written to the history. With several phones, `--phone` has to be said (409, `several_phones`, otherwise).
  The usage stats count them as commands, and as the phone used from a direct command, acting or (`screen`) only
  looking: never a place, a picture or what was typed.
- Usage stats say more, still as numbers, yes or no, and words from a fixed list (`packages/core/src/stats.ts`), never
  goals, screens, apps or error messages: the way in to the phone (a task, the terminal interface, the page, a
  schedule, a direct phone command) and the coding agent a command came from; how each task ends, with a code for
  what failed and where, the step and its kind of action, and counts and times for its steps; the kind of model;
  when a task is stopped or changed; pairing and the iPhone's connection; the first time each step of getting
  started happens, and the first use of each day. Runs started from the page and from schedules are counted too.
  The notice is shown once more, and nothing is sent before it. Each event's time is sent to the hour, and PostHog
  is told to look up no place from the address. `cli_run_ended` is now `run_ended`, sent by the server for every
  task. Off stops everything: what is waiting is dropped, the sender checks each batch again before it sends, and
  nothing noted before an off is sent even if stats are on again by then; a
  command whose stats are off (any switch, or a build from source) turns off the stats of a server already running,
  and `manina schedule install` keeps the switches (CI too) for the background server.
- The server answers a request it refuses for something the person can see to (another task has the phone, no
  model connected, no phone or one not ready) with 409 and a code for why, no longer 500.
- **Licence**: Business Source License 1.1 (production use allowed, except as a competing paid offering), turning into
  Apache-2.0 four years after each version is first published under BUSL. The AirPlay receiver stays GPL-3.0.
  Version 0.2.0 and the 0.2.1-rc.1 through 0.2.1-rc.4 tags retain their MIT licence.
- `manina web` opens Manina in a browser: phones, saved intents and the last tasks on the left; the goal, the plan,
  one line per action and how it ended in the middle; one strip along the bottom for the goal, a message, an
  answer, the code and Stop; and on the right the iPhone's screen while a task runs there. It has the look of the
  terminal interface, in the system's own fonts, light or dark with the system, and the mode switch explains what
  the next task may do without asking. The page is part of `manina` and nothing more is installed for it. This
  takes the place of the desktop app, which ran from source only and is gone. If you used `MANINA_BIN` to select
  its executable, run that executable with the `web` command.
- The server refuses a request that names this computer anything but `127.0.0.1` or `localhost`, and tells a
  browser to keep nothing it answers.
- The terminal interface has a new look: the plan as numbered rows, one line per action with its verb, target and
  time, each ending with a mark of its own (`■ DONE`, `◆ NEEDS`, `✕ ERROR`, `□ STOPPED`, `▲ MAX_STEPS`), the input as
  a slot between two rules, and under it the mode, the phone, the models and the keys that work now. Orange means
  Manina is acting, yellow that it is your turn.
- `manina` with no command, in a terminal, opens an interface to stay in: type a goal, follow the task, change it,
  ask about it, answer its questions, and reach phones, models, intents and history with `/` commands. In a pipe it
  prints the commands as before.
- `manina ask` says how far a running task is; `manina ask "QUESTION"` (or `? QUESTION` in the terminal of
  `manina run`) gets an answer in words from a connected chat model, beside the run, which is not changed.
- A task can be changed while it runs: type a message in the terminal of `manina run`, or `manina send "MESSAGE"` from
  another one. The run takes it up before its next step, and a plan that a planner wrote is written again.
  `manina runs` lists the runs going on. After a message, mode `auto` asks before every step that publishes, sends,
  pays or deletes.
- A question before a step that publishes, sends, pays or deletes shows a four-digit code, and the step is done only
  when that code is typed: a `y` typed ahead can no longer approve it. Other questions take only `y`, `n` or Enter,
  typed after they appear; they used to take any line that did not start with `n` as a yes.
- `manina auth login openai-codex` signs in with a ChatGPT account and runs its models on that plan's Codex allowance,
  as planner and as actor. `--device` signs in with a code typed on any device.
- `--phone android:IP:PORT` picks an Android phone reached over Wi-Fi: the port was cut off the serial before.
- `manina mode ask|auto|always` (or `--mode` on one run) says how much a run does without asking. `ask`, the default,
  asks before a step Manina is unsure of and before one that publishes, sends, pays or deletes; `auto` asks only before
  such a step that the goal did not ask for; `always` asks nothing (`--yes` is `--mode always`). With nobody to ask,
  the step is left for you.
- A run that does nothing on the phone for five steps in a row, on a screen that stays the same, ends as `needs`,
  saying it is stuck.
- The providers offered are chosen by Manina (twenty that one API key reaches, and TypeSafe), instead of everything
  pi-ai lists. A model that looks at a screen the way Jev does can be added in `manina.json` and used as the actor.
- After an upgrade, the server that ran schedules in the background is started again with schedules on. It was
  started without them, so scheduled intents stopped until the next login.
- iPhone: the keyboard and pointer come back by themselves when the server starts, also while the phone is locked.
  The Mac asks for the link to its phone instead of waiting for the phone, which does not come back to a Mac that
  advertises a keyboard. Keys that have gone out of date (every link then ended on an encryption timeout, and the
  phone had to be paired again by hand) are removed here, and a phone on the Mac's Apple Account is paired again at
  once. A phone that has forgotten the Mac can pair again from Settings > Bluetooth: it used to fail with
  "Unknown error".
- iPhone: with the phone on a cable to the Mac, Manina is listed under Screen Mirroring on a network that filters
  Bonjour between its devices (a university's, for one). The picture still comes over the network.
- Anonymous usage stats from release builds (PostHog): commands and how runs end, never goals, screens or apps.
  `manina telemetry [on | off]`, `DO_NOT_TRACK=1`. Sent from a background process: no command waits for it.
- iPhone: the keyboard and pointer go only to the phone that mirrors. A phone on the Mac's Apple Account bonded by
  itself and took the pointer while another phone mirrored; every device is now checked against the mirrored
  picture before anything is tapped, and one that fails is turned away. A phone on a cable to the Mac mirrors again.
- The npm package no longer lists the 0.2.0 platform packages: the launcher fetches the release's archive.
- A saved intent's schedule must have what its kind needs (an interval its minutes, 5 to 10080; daily its HH:MM;
  weekly its HH:MM and at least one day). An interval with no minutes used to be saved, run on every check (30 s)
  and show as "Every undefined min". One saved by an older version or from the account that misses them, or has a
  value out of range (an interval of 10^12 minutes ran every 30 s and broke `manina schedule list`), stays listed
  as "Incomplete schedule", with "never runs" for its next run, and does not run.
- A Manina account request that has to refresh the sign-in first counts that refresh in its own time limit (15 s for
  an action, 30 s otherwise): a sign-in service that did not answer used to hold the run until you stopped it. A
  request that runs out of time, before its answer or while the answer is still coming, says "Manina did not answer
  in time" instead of "Manina is unavailable right now (0)" or "The operation timed out".
- `manina intents add --platform` takes only `any`, `android`, `android:SERIAL` or `iphone`: `--platform ios` was
  saved, and a scheduled intent then failed at every run. `manina history show latest` with no runs says there are
  none instead of printing the usage.

## 0.2.0 · 2026-12-01

Manina rewritten in TypeScript, with a server on this computer that holds the phone, and an iPhone driven from a Mac
with no extra hardware.

- **iPhone from a Mac.** The phone mirrors its screen over AirPlay and the Mac is its Bluetooth keyboard and pointer:
  `manina iphone pair`, `status`, `shot`, `input`, `forget`, and `--phone iphone`. Taps correct their aim from the
  mirrored picture; apps open through Spotlight; text is typed in English and, through the pinyin keyboard, in Chinese.
  It replaces the iPhone support of 0.1 and its `manina iphone` commands.
- **Providers**, the way opencode has them. `manina auth login` connects Manina (the browser sign-in), TypeSafe (Jev), or
  any provider pi-ai knows with an API key, or an API of your own; a model is named `provider/model`
  (`manina models`, `manina auth use --actor ... --planner ...`). `auth list`, `auth logout` and `auth use` replace
  `login`, `logout` and `whoami`. Without a Manina account, runs and intents stay on this computer.
- **A server.** Commands are clients of a server on `127.0.0.1` that they start when needed (`manina serve`). A run goes
  on when its terminal closes, and its events are a stream any client can follow.
- **Schedules** are run by the server: `manina schedule install` keeps it running from login and replaces the service
  0.1 installed.
- The account 0.1 kept in `session.json` is still signed in.
- Builds: macOS and Linux (arm64, x64), and Windows (x64, Android phones).
- npm: `manina` holds the launcher; each platform's program is its own package (`manina-<os>-<arch>`), installed only
  where it runs.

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

# Your data

What Manina keeps on this computer, what it sends and to whom, and how its local server is reached. The commands
themselves are in [cli.md](cli.md).

- **[`manina receive`](cli.md#receive-one-file-on-a-mac)** reads one shared file over USB into a private
  folder. It opens no network listener and skips account, usage and update checks. The command line
  can appear in shell history. The JSON result includes the local path, byte count, SHA-256 and what was checked.
- **iPhone Zoom** keeps a pending physical display check in `iphone.json` until you confirm the scale.
- **Restoring iPhone mirroring** stores the positions of the Screen Mirroring control and receiver row, and
  whether it was the only receiver, in `iphone.json` on this computer. Manina finds them locally. If you set
  a WebDriverAgent port for a phone, Manina requests pictures from that local port to check the receiver row
  during recovery. The local OCR helper uses temporary files. These pictures do not go to a model.
- **Scripted connection checks** keep a marker in the config directory for `doctor` and one for `android status`.
  A marker holds only the failure code. If a check finds the same issue again within five seconds (no phone,
  several phones or a missing Bluetooth link), the CLI waits two seconds before exiting. A successful check
  or a change of failure returns immediately.
- **`manina run` with the Manina account** sends the goal and pictures of the screen to Manina's service, which
  plans and picks actions. Signed-in intents belong to the account. An intent saved as steps (`--flow`) is kept
  on this computer only, in `flows.json` in the config dir, with when its approval phase was last done on each
  phone, and when a person approved it, in `flow-approvals.json`. Its steps send the screen to Manina's service as a
  run does: to locate what a step taps, and to ask the planner whether the screen is the page a step names.
- **`manina skydive`** sends the phone's screen to OpenAI (chatgpt.com) as video for as long as the session lasts,
  with the task, on the ChatGPT account signed in. Nothing of it goes to Manina's service or into the record of
  runs: [skydive.md](skydive.md#what-goes-where).
- **Without a Manina account** intents and the record of runs are kept on this computer only; what goes to a
  provider of your own is said under [Advanced](cli.md#advanced-models-of-your-own).
- **A run's record** is its goal, its plan and each step, with the text a step typed and the messages you sent
  while it ran (those that came too late for it to act on too), and for a run that did not finish what ended it
  (`failure`, a word from the usage stats' list). It is kept in `runs.jsonl` in the config dir, with where each tap
  went on the picture of the screen and what the run said while it went (`notes`). Each step says how long its parts
  took, in ms: reading the screen (`capture_ms`), the first plan or one for a message (`plan_ms`), the model choosing
  the action (`act_ms`, and of it what the model's server says it spent itself, `act_server_ms`), and where measured, an iPhone's pointer brought to the place and looked for (`aim_ms`), the
  action itself (`do_ms`; all of it on a phone with no pointer), the wait after it for the screen to settle
  (`settle_ms`), the planner checking the screen or writing the plan again (`check_ms`, `replan_ms`), and of the
  planner's time what its server says it spent itself, when it says so (`planner_server_ms`). A part not measured,
  or that took no time, is left out.
- **How long runs are kept:** once `runs.jsonl` passes 4 MB it keeps the last 1,000 runs (fewer, when they take
  more than 2 MB), and nothing older. Deleting the file deletes them all: it is
  `~/Library/Application Support/manina/runs.jsonl` on a Mac, `%AppData%\manina\runs.jsonl` on Windows and
  `~/.config/manina/runs.jsonl` on Linux (or in `MANINA_CONFIG_DIR`). `manina history export` copies them first.
- **The program itself** is kept in `~/.manina/versions` (`%USERPROFILE%\.manina` on Windows), about 70 MB a
  version: `manina update` keeps the new one and those still running, and removes the rest; the npm package
  removes those not run for 14 days. `manina android setup` puts Google's `platform-tools` (adb) in the
  config dir, beside `runs.jsonl`; delete the folder to remove it.
- **The server** writes its log to `server.log` in the config dir; a line written during a run starts with the
  run's short id, and a run that ends in an error writes the error there. It says each step (op, what it was for,
  where it went; a typed text only by its length, except its Chinese on an iPhone: each part, the candidates read
  for it, the one taken, and what the screen reads of it after) and each aim of an iPhone's pointer. It says why the
  server ended (a signal, unused for a while, an error nothing caught, or a command that stopped it: that command's
  pid and name and the program that started it), and the next server says when the one before ended without a
  line, killed (SIGKILL) or crashed. Past 5 MB the
  file is turned over to `server.log.1` (to `.3`, older ones deleted). It keeps the last screen of the last run,
  one picture in `last-screen.json` in the config dir, readable by you only, which the next run replaces. For
  `manina storyboard --runs N` it keeps the picture each step of a run was chosen on, in `replay/RUN_ID/` in the
  config dir, readable by you only, for 3 days (`MANINA_NO_REPLAY=1` keeps none). Only `manina share` and the optional compiler below send saved pictures.
- **[Learning navigation](cli.md#learning-a-navigation-task)** is on by default for Android phones (`MANINA_FLOWS=0` turns it off; `MANINA_FLOWS=1` turns it on for other phones). For a checked task that is a saved intent or a repeat, it sends the goal,
  app, action labels, tap positions, typed text and corresponding saved pictures to Manina for compilation. The last 100 compiled
  paths, including goals and labels, are stored in the private file `learned-intents.json` in the config directory.
  Remove that file to forget all paths. Replay sends a current picture, step, goal and action history to Manina.
  `MANINA_NO_REPLAY=1` disables learning and reuse.
- **`manina share`** sends nothing until you say yes: it lists the steps, writes the pictures it would send into a
  folder on this computer for you to look at, and asks. What it publishes at manina.ai/runs/NAME is the run's title,
  its goal, the app, the phone's kind (and that it was a simulator or an emulator), how it ended, how long it took, each
  step's picture (at most 720 px wide, with the manina.ai mark; a serial number, IMEI, phone number or the phone's name
  on it blurred, found by reading the screen on this computer) and what the step did; for a step that typed, only that
  it typed, never the text. Not your account, your email, the phone's name or the run's id. A page is link-only (not
  listed, not for search engines) unless you add `--index`. `manina share delete NAME` takes it down at once, and
  deleting your account deletes all your pages.
- **`manina feedback`** sends nothing until you send it: it shows what goes first. Feedback holds your words, the
  address you give with `--contact`, Manina's version, the OS, the phone's model, the actor and planner, the run's
  record as kept here (without the name you gave the iPhone or the text each step typed), the lines of `server.log` of that run, the picture of
  its last screen when it is the one kept (not with `--no-screenshot`), the state of the phones while Manina's server runs (as `manina doctor --ask` sends it below: kind, state and an iPhone's links, no name, serial or address), and the usage stats' random id when the stats
  are on. It goes to Manina's service, and `manina feedback --delete ID` deletes it there. Only a matching receipt
  confirms delivery. On failure Manina keeps the endpoint name and status locally. `manina feedback --export`
  writes the last failure and the version, platform and architecture to a new file in the current directory.
  Review the file and attach it to an email to support@manina.ai. Only `--github` opens a blank public issue.
- **`manina doctor --ask` and `/diagnose`** send Manina's service what you say is wrong and the result of each
  check its model asks for, eight at most, and nothing before you run them: what `manina doctor` prints (which can
  name the phone as it is listed), each phone's kind, state and an iPhone's links (not its name, serial or address),
  this computer's network interfaces with their addresses and the iPhone's address while it mirrors, the OS,
  Manina's version and the terminal. No picture of the screen, no run and no log goes. Each turn is billed like a
  plan, the free credit first.
- **A run's record also counts its model calls** under `calls`: calls to the actor (`act`), to a model to find
  something on the screen (`locate`: an iPhone's lookups, and the plan's next taps found ahead on one screen), and
  to the planner by kind (`plan`, `replan`, `check`, `type`, `open`).
  For the act answers of the Manina account that the run itself was given back, it also keeps each valid id, in order
  (`act_ids`), and the first and the last valid reading of the account's balance and of its free credit
  (`balance_micro_usd`, `free_credit_micro_usd`), in whole millionths of a dollar from 0 to 2^53 − 1; anything else is
  left out. `calls` holds no model's or provider's name, and no cost of the planner or of a model of your own.
  `manina history show ID --json` prints them. They stay on this computer: the account's History and the usage stats do not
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
- **A newer release:** about every four hours, after a command in a terminal or in `manina`, a release build asks
  github.com which release is the newest (where github.com/Manina-AI/manina/releases/latest leads), in the
  background, and while one is out says so after each command (to an agent: at most once an hour in `--json` output or in
  its shell, once in an MCP session, and in the server's `GET /devices`); a newer release that
  Manina's API names with its answers (`X-Manina-CLI-Latest`) is taken as well, with nothing more sent; `manina doctor`
  and `manina update` ask it too, and
  `manina update` downloads from GitHub (the server runs it by itself after an hour unused, for an install made by
  the installer, unless `manina update --auto off`). The request carries nothing about you: no
  account, device or use, and a user agent that says only `manina`. Off with `MANINA_NO_UPDATE_CHECK=1`, and in CI.
- **`manina screen`** writes the picture where you say, or to one file in the temporary directory that the next
  `screen` writes over, readable by you only. It and the commands that act on the phone directly send nothing to
  Manina's models or run history, including the text passed to `type`.

## Usage stats

Release builds send anonymous usage stats to PostHog.

| | |
|---|---|
| Sent | the command and recognized subcommand (such as `run`, `tap` or `skill install`; excludes automatically started servers), the form of a command that has several, by its options alone (`find` or `find --tap`, `run` with or without `--steps`, `tap` at a place or `--text`, `screen` with or without `--text`, `wait` with or without `--gone`, `doctor` with or without `--ask`), how long it took (ms), whether it was typed or a tool call of `manina mcp` (each call counted as the command it is), whether it worked and, when it did not, a code for why (for a task, the one the server counts; on an iPhone, such as its pointer travel not measured; on Android, such as adb missing, the computer not allowed, the phone offline, a screenshot that failed or input refused, and which adb command failed, such as `devices`, `input` or `screencap`, never its arguments; on this computer, such as the server not starting in time, the config folder that cannot be made or written, a full disk or another system error, never a path), where in Manina, the kind of error (one of a fixed list of class names) and the HTTP status; the coding agent it was run from (Claude Code, Codex, another, none), told by the names of the variables it sets, never their values |
| | with each command: whether a Manina account is signed in, whether it had credit for a call when `doctor`, `auth` or a refused command last showed it (never the amount; nothing is asked for the stats), whether the skill in the coding agent's own skills folder is this version's, an older one, not Manina's or not there, and which of Manina's own hints the command's answer carried (that the skill is missing, that a newer release is out, that nobody is signed in, or none). With `tap X Y`: whether the help, `doctor`, or `find` or `run` came earlier in the same stretch of use (no half-hour pause), which `telemetry.json` keeps on this computer |
| | each use of the phone and the way in: a task from `manina run`, the terminal interface, the page, a schedule, a direct phone command (whether it acted or only looked), or another program. Raw `iphone input` calls count only in command totals because setup scripts also use them |
| | a task that could not start: the way in, the error class, where it failed, and a code for why (busy, no model, not paired, not mirroring, …) |
| | for scripted `doctor` and `android status` without a phone selector, identical connection failures less than ten seconds apart count once. The first failure, changed results and successes are sent as usual. Extra checks count separately for each command and for the doctor report. Pending counts in the config directory go with the next change, after a pause, or once a minute during continuous checks. Turning stats off discards them |
| | when Bluetooth blocks phone readiness, the first failed command and the first refused task start per config directory. Further attempts count separately as command and task retries. Those totals, with how long the failure lasted, go with the next Bluetooth connection, task start or action on a phone (reading its screen does not count), different readiness failure, or the next failure after half an hour without one. Turning stats off discards pending counts |
| | how each task ends (status, seconds, Android or iPhone, planned or your own steps, the mode, whether someone could answer its questions, whether its goal is written in Chinese, English or other script, and whether what it typed was plain ASCII, Chinese, both or nothing, with the type steps the phone could not do, and for a stop whether a client asked or the server shut down and the last phase reached) and, when it is not done, a code for what ended it, where in Manina, the kind of error, the HTTP status a model answered with, the step it was at, its kind of action, retries, how often that step was tried, the model's own confidence, how long the step took and the steps done |
| | counts and times for each task's steps: actions by kind, steps you did, whether you said the goal was done, how often the screen stayed the same, how often Manina made the model's action another before doing it (an unsure tap made the opening of the app the step names, say), pointer corrections and times the pointer was not seen (and of them, times it was nowhere on the picture), on an iPhone whether its pointer travel was its own and how (measured by Manina, measured approximately, set by hand, measuring failed, never measured), new plans and planner failures, completion checks and how many found the goal unfinished, times the run intervened in repeated actions or back-and-forth navigation, your messages; time reading the screen, planning, waiting on the model and acting on the phone, and the median time of a step, to 100 ms; how many calls went to the Manina account's model that looks at the screen (Manina-4B-Lite), retries included; whether the model is the Manina account's or a provider of your own (the provider's name when it is built in, else "custom") |
| | when you stop a task, change it or say no to a question, and at which step |
| | on an iPhone: a task or a direct command that moves the pointer starting with its travel not measured (never measured, or measuring failed); and measuring it failing: when (before a task, by itself at a tap, asked for, or right after pairing), why (it took too long, the screen moved, the pointer was not seen at enough places, not on a line, no iPhone's travel, aims still off, another error), how many tries, and whether the phone had a travel before; a direct tap refused because the pointer could not be confirmed on the place: not seen, nowhere on the picture, or still off after the last correction, and whether the travel was the phone's own (never where it aimed) |
| | pairing an iPhone and its connection: started, done or what was missing, and of why, as fixed words only: with no mirroring, whether this computer's own Bonjour look found the receiver, the firewall in front of it (allowed, blocked, no rule, blocking all, off, unknown) and whether any AirPlay sender reached the receiver in the window; with nothing paired, whether any Bluetooth device connected or asked to pair in the window; with Bluetooth not usable, what the helper said of it from a fixed list (such as no adapter, cannot act as a keyboard, helper stopped, other); paired but not connected, whether the iPhone held a link it did not use, this computer held a pairing the iPhone no longer had, or else how far it got (the keyboard connected and dropped, a Bluetooth device came and never took the keyboard, none came); never the helper's text, a name, an address or a network's name; whether `manina iphone pair` drew its QR code and whether the iPhone opened the page behind it (not shown, shown and not opened, opened); a pairing the server's stop cut short; the Bluetooth helper ending by itself, once per server for each way: how (macOS ended it over its privacy rules, crashed, killed, exited, not started, unknown), how long it had run, whether it had said the state of Bluetooth, and whether it asked for Bluetooth as Manina itself; mirroring and Bluetooth coming and going, and how long they lasted (in spans: under a minute, 1–5 minutes, … over a week), told apart when the server stopped with them still up; a link lost: what was missing then, whether the phone had been idle a minute, and how many short drops it came back from; a link back: whether Manina chose the receiver again itself or it came back without Manina, whether Manina's try worked and, when not, the step it stopped at as a fixed word (not learned yet, receiver not listed, list changed, row unverified, phone held, not chosen, not let in, error), the seconds it took or the link was down, the try in a row and how often Bluetooth came back since the server started |
| | `install_ended` from `install.sh` and `install.ps1`: new, update requested by Manina, or another install over an existing one, which script, success or a failure stage (download, checksum, unpack, startup or install). Both scripts announce this before downloading. Only a working CLI from 0.2.14 on can report it, with the same opt-outs below. A failed first download has no CLI to report it. Updates requested by older versions count as reinstalls. An install alone counts as neither a first run nor a day of use |
| | the first time each step of getting started happens (the first run, the first `manina help`, the first `manina doctor`, signing in to the Manina account, pairing, mirroring, the first phone reached, the first action, the first task done) and the first time a command or task was stopped by each of: no phone, adb not installed, the computer not allowed on the Android phone, nobody signed in, no paired iPhone, and the first use of each day, with the time since the first run, whether this computer started on a version that counted it (a new install), and how this program came here (install.sh or install.ps1, npm, Homebrew, an archive unpacked by hand) |
| | each `manina doctor`: whether everything was ready, and each check's result (ok, a warning, failed, or not run) |
| | `manina telemetry internal on` marks one of Manina's own test machines: its events then say so, to be left out of the counts |
| | the version, the OS, the processor (arm64, x64) and the fixed library name (`$lib` is `manina-cli`) |
| | with each event: the random id, and the time to the hour |
| Never sent | goals, steps, screens, apps, accounts, keys, devices or error messages |
| How | every value is yes or no, a number, or a word from a fixed list in `packages/core/src/stats.ts`; a test fails if anything else would be sent, and the sender checks each batch once more before it sends it |
| PostHog | told to make no person profile (`$process_person_profile`) and to look up no place from the address the stats come from (`$geoip_disable`); it still sees that address, as any server does, and notes when it got them |
| The id | a random one made on this computer, in `telemetry.json` in the config dir |
| Turn off | `manina telemetry off`, `DO_NOT_TRACK=1` or `MANINA_TELEMETRY=0`; they are off in CI |

The installer explains install and usage stats before downloading. If the installer has not shown the current
notice, the CLI prints it to stderr before sending stats. A change to what is sent requires a new notice.
`manina telemetry` says whether they are on. Builds from source have no key and send nothing.
`MANINA_STATS_LOG=1` writes each event as it would be sent to stderr (the server's to `server.log`), on this computer only.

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
- `manina serve --stop` ends the server, and `manina serve --restart` starts it again (the receiver of an
  iPhone that mirrors stays, for the new server: see [the receiver](native-programs.md#the-receiver)). One a command started ends itself when unused: 30 minutes, or 2 hours
  while an iPhone mirrors ([`serve`](cli.md#commands)).
- The same server serves the page and its files under `/web/` without a token. The address `manina web` opens
  carries the token after the `#`. The browser omits this part when it requests the page. The page keeps the token
  for the tab and uses it for API requests. Whoever has that address can use the server until it restarts.
- `manina web` does not give that address to the program that starts the browser, whose arguments other accounts
  on the computer could read: it sends the browser to `web.html` (0600) in the config dir, which sends it on. The
  file is removed when the server ends. Nothing the server answers is kept in a browser's cache.
- A request that names this computer anything but `127.0.0.1` or `localhost` is refused, so a page elsewhere
  cannot reach the server by pointing a name of its own at this computer.
- **Remote access (`manina remote`)** keeps its clients (each one's id, name, scope and the SHA-256 of its token, never
  the token), the shared token of an older version while it is on, allowed hostnames, optional phone allowlist, and
  the one-time onboarding link in `remote.json` (0600) in the config dir — separate from `manina.json` and never
  exposed by `GET /auth`. When each client was last seen is in `remote-seen.json` (0600). Requests carrying any unconfigured `Host` header are still refused with `403`, and every API
  request still requires the bearer token. **Manina AI does not relay remote traffic, screenshots, or tokens**: all
  remote requests travel directly between your remote agent and this computer over your own Tailscale network
  (`*.ts.net`). The temporary `/onboard/<code>` link is served by your own computer and expires automatically.
  Tailscale Serve forwards to the port the server had at setup, whoever listens there: a server that finds that
  port held by another program does not start (stop the program, or `manina remote off` and `manina remote setup`
  for another port), and `manina remote status` says when the server is on another port.

`manina login` opens the sign-in page; after you allow this computer, the page posts the session to a
one-time port on `127.0.0.1`. Credentials are kept in `auth.json` (0600) in the config dir.

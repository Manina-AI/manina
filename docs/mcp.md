# The MCP server

`manina mcp` is an MCP server on stdin and stdout. It gives an agent that takes MCP servers (Claude Code, Codex,
Cursor and others) the commands the [skill](agents.md) teaches. Its main path is Manina's own phone model: `run`
for a task, `find_tap` to tap one thing described in words, and `screen` to read where the phone is, as text. It
also has the direct commands: type, swipe, go back or home, wait for text, tap at x, y as a fallback, put a file on
the phone and list the phones. Each tool call runs the command of the same name (`apps/cli/src/mcp.ts` calls `main` in
`apps/cli/src/main.ts`), so it takes the same checks and fails with the same message. The skill and the MCP server are two ways to the
same commands: use the one your agent takes; both together work but say the same twice.

## Before you add it

Install the command line and connect a phone, as in the [README](../README.md#install): pairing an iPhone
(`manina iphone pair`) and signing in (`manina login`) happen in a terminal, not through MCP. `manina doctor` says
what is missing. The server starts and lists its tools with no phone: each call then says what is missing (for
example `no phone available: see manina devices and connect a phone`).

## Add it

Claude Code:

```sh
claude mcp add manina -- manina mcp              # this project
claude mcp add -s user manina -- manina mcp      # every project
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.manina]
command = "manina"
args = ["mcp"]
tool_timeout_sec = 600   # a run can take minutes; Codex stops waiting after 60 s by default
```

`codex mcp add manina -- manina mcp` adds the same server without the timeout (it has no flag for it): add
`tool_timeout_sec = 600` under `[mcp_servers.manina]` after it, or a run is cut off at 60 s.

Hermes Agent, as a plugin with the MCP server and the [skill](agents.md) together
([integrations/hermes](../integrations/hermes/README.md)):

```sh
hermes plugins install Manina-AI/manina/integrations/hermes --enable
```

Claude Code, as a plugin with the [skill](agents.md) and this server together ([claude-plugin.md](claude-plugin.md)):
`/plugin marketplace add Manina-AI/manina`, then `/plugin install manina@manina-ai`.

Cursor, with one click on this link: it opens Cursor, which prompts to install the server below (Cursor's
documentation says so; checked here only as far as Cursor opening on the link):

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=manina&config=eyJjb21tYW5kIjoibWFuaW5hIiwiYXJncyI6WyJtY3AiXX0%3D)

The link is Cursor's install link (`cursor://anysphere.cursor-deeplink/mcp/install?name=manina&config=…`, read in
Cursor's documentation on 2026-12-17), where `config` is `{"command":"manina","args":["mcp"]}` in base64. Or by
hand, in `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), and any client that takes the same JSON:

```json
{
  "mcpServers": {
    "manina": { "command": "manina", "args": ["mcp"] }
  }
}
```

Without installing it first, the command is `npx -y manina mcp`: the npm package fetches its program on the first
start (see [cli.md](cli.md)), which takes a moment.

## Tools

They are listed in this order, the model first.

| Tool | The command | Arguments |
|---|---|---|
| `run` | `manina run [--steps FILE] [--mode M] [--max-steps N] -- GOAL` | `goal`, `steps` (text, one step a line), `mode`: `ask`, `auto` or `always`, `max_steps` (0: no limit) |
| `find_tap` | `manina find --tap -- WHAT`, once per line of `what` | `what` (one thing, or several one per line, tapped in order), `scroll` (boolean): look further down the page when it is not on the screen |
| `screen` | `manina screen FILE --text` | `picture` (boolean): also the picture, with each piece of text's place; `text` (boolean): each piece of text's place without the picture. By default the result is a line with the width, height and phone and the text on the screen, top to bottom; the picture comes too when no text could be read. The file is deleted once read |
| `tap` | `manina tap X Y`, or `tap --text LABEL` | `x`, `y` (whole numbers, pixels of the last picture), or `text` |
| `press` | `manina press X Y [--for MS]` | `x`, `y`, `ms` |
| `drag` | `manina drag X Y TO_X TO_Y [--hold MS] [--slider \| --scroll]` | `x`, `y`, `to_x`, `to_y`, `hold`, `slider`, `scroll` |
| `swipe` | `manina swipe DIRECTION` | `direction`: `up`, `down`, `left` or `right` |
| `type` | `manina type -- TEXT` | `text` |
| `back`, `home` | `manina back`, `manina home` | none |
| `wait` | `manina wait [--gone] [--timeout S] -- TEXT` | `text`, `gone` (boolean), `timeout` (1 to 120 seconds, default 10) |
| `find` | `manina find [--tap] -- WHAT` | `what`, `tap` (boolean) |
| `push` | `manina push -- PATH` | `path`: the file on this computer, best given as an absolute path (a relative one is taken from where the server started). Android: into Download; iPhone: Files (Safari: Downloads; Chrome: On My iPhone → Chrome), over the local Wi-Fi; Simulator: a photo or video into Photos |
| `devices` | `manina devices` | none |
| `runs` | `manina runs` | none |
| `stop` | `manina stop [--run ID]` | `run`: the start of a run's id |

Every tool but `devices`, `runs` and `stop` also takes `phone`: `iphone`, `iphone:NAME`, `android`,
`android:SERIAL` or `simulator:UDID`. A call without it goes to the last phone explicitly named in a successful call.
Otherwise, with several phones, `run`, `find`, `find_tap` and `tap` with text announce the default and alternatives.
They prefer Android, then iPhone, then a booted simulator. A tie in the preferred kind or another tool with
several phones needs a choice. In that case the text starts with `several_phones:` and lists each phone (as `phone` takes it, its platform and
name), and `structuredContent` is `{"code":"several_phones","phones":[{"phone","platform","name"}]}`. With one phone
connected, a call without it goes to that phone, and the session is not held to it: the default is not remembered either. An argument a tool does not take, or of the wrong type, is refused
before anything reaches the phone.

To hold a session to one phone, start the server with it: `manina mcp --phone P` (`"args": ["mcp", "--phone", "P"]`;
or `MANINA_PHONE=P` in its environment; one phone, not `iphone:any` or `iphone:all`). Every call without `phone`
goes to P, a call naming another phone is refused with a text starting `pinned:`, and `stop` stops only a run on P
(one on another phone, named or not, is refused the same way). This is how agents side by side ([ade.md](ade.md))
each keep to their own phone. Without a pin, the session keeps the list of phones for a few seconds, so a one-phone
agent's taps do not each ask for it again.

A result is the text the command prints; a refusal is an error result with the command's message, and nothing was
done on the phone. `run` waits for the run to end and gives its plan and steps, then how it ended. Nobody can
answer a run's question through MCP, so a question is answered no, as with `manina run` when nothing types: `mode`
says how much it does without asking. A client that sends a progress token gets each line of the run as progress.
Cancelling a call in the client does not stop a run: call `stop`.

## What each tool says

Each tool's title, description and argument descriptions, as `tools/list` gives them to the agent, and the hints
that are true (the others are false). `phone` is left out: it is the same for every tool, as above.

### `run`: Run a whole task on the phone

The way to do a task on the phone: Manina's own phone model reads the screen, decides and does each step, opening the app included, and the call waits for it to end (its progress lines come as progress notifications when the client asks for them). Give steps, one action per line, when you know the route ("Open Settings", "Tap General", "Tap About"); give only the goal for a route you cannot know, and Manina plans it. One app or outcome per run: a long task is several runs, each ended on a screen you check with screen. For one tap on a screen you are looking at, use find_tap. Needs a signed-in Manina account (`manina login`), billed per step. It never answers for the person: a question, or what mode does not allow, ends the run as needs. Its answer also has the text it saw on the way: to read or count a list, add the step "Scroll down to the end of the list", or the run may stop at what the first screen shows. Write one action per line: "Tap 1", "Tap 2", not "Tap 1, 2, then =". Returns the steps done, how it ended (done, needs: left to you or the person, error, stopped by stop, or max_steps) and the text on the screen at the end (with its picture when it ended short), so no screen call is needed to check it. See runs while it goes.

- `goal` (string, required): The task in plain words with its end state, e.g. "Turn on Wi-Fi and see it connected" (at most 1000 characters).
- `steps` (string): Your own steps, one action per line (e.g. "Open Settings", "tap Wi-Fi", type "hello"), done instead of Manina's plan. Omit to let Manina plan.
- `mode` (`ask`, `auto`, `always`): How much it does without asking. ask (default): nothing unsure, nothing that publishes, sends, pays or deletes; auto: also sends, posts and deletes what the goal names; always: all of it.
- `max_steps` (integer): Stop a run that goes nowhere after this many steps (default 100; 0: no limit).

Hints: `destructiveHint`, `openWorldHint`.

### `find_tap`: Tap a thing described in words

The way to tap: describe one thing on the phone's screen (a button, a field, a row, an app icon, icons without a label included) and Manina-4B-Lite finds it on the screen as it is now and taps it, only when it is there. It aims more exactly than x, y read off a picture, and no picture enters your context. Say which one when there are several ("the second result", "Send next to the message field"). Several things, one per line, are tapped in order in one call (the keys of a number on a keypad: "1", "2", "×"...), stopping at the first one not found. Returns `(x, y) on screen true|false, present P` (P: 0-1, how sure it is the thing is there) and `tapped` when it tapped, then the text on the screen after the tap; on screen false: call it again with scroll: true for a thing further down a list or page, or go back. Needs a signed-in Manina account and uses its credit; if signed out, ask the person to run `manina login`. If credit is insufficient, stop and show them the billing instructions.

- `what` (string, required): The thing, in words that pick it out (several, one per line, are tapped in order): label, kind, colour or place, e.g. "the search field at the top", "the blue Continue button", "the Settings app icon".
- `scroll` (boolean): true: when it is not on the screen, scroll down and look again, until it is found or the page ends (default false). For a list or a page, not the Home Screen.

Hints: `destructiveHint`, `openWorldHint`.

### `screen`: See what is on the phone's screen

Read the phone's screen as it is now. Returns a line `WIDTH x HEIGHT PHONE` and the text on the screen, top to bottom (the picture itself when no text could be read). Call it to see where the phone is before a step (run and find_tap already end with the screen's text). Then act through Manina's model: find_tap with a description to tap one thing, run for a task of several steps. picture: true adds the picture, for an icon, a photo or a switch's state that text cannot show; text: true lists each piece's x y, for tap x, y when find_tap cannot be used. To wait for text to appear use wait. Nothing is touched. Fails when no phone is connected (see devices).

- `picture` (boolean): true: also return the picture of the screen, with the x y of each piece of text (default false: text only).
- `text` (boolean): true: list the x y of each piece of text, for tap x, y (default false).

Hints: `readOnlyHint`, `idempotentHint`.

### `type`: Type text into the focused field

Type text into the field that has the keyboard. Tap the field first (find_tap; its answer shows whether the keyboard came): with no field focused the text goes nowhere. On iPhone each newline presses Return, which can submit a form or send a message. Returns `ok PHONE`, or `not confirmed PHONE` with what the field reads when the text was typed but not read back in it, then the text on the screen after typing; correct only what is missing or wrong, as some of it is already in the field.

- `text` (string, required): The text to type, as is. Each newline presses Return.

Hints: `destructiveHint`, `openWorldHint`.

### `swipe`: Swipe to scroll

Scroll the content on the screen one way: up shows what is below, down what is above, left the next page (of the Home Screen, a carousel), right the previous one. To read a whole list, give run the step "Scroll down to the end of the list" instead: its answer has all the text it passed; to find a thing further down and tap it, find_tap with scroll: true. Use swipe for one move of your own, then screen to see what came; to move one item use drag, to go back a page use back. Returns `ok PHONE`. It touches no control, but a swipe down at the top of some lists refreshes them.

- `direction` (`up`, `down`, `left`, `right`, required): Which way the content moves: up (see below), down (see above), left (next page), right (previous page).

Hints: none.

### `back`: Go back one screen

Go back one screen in the app: the Back button on Android, the back action on iPhone. Use it for one move of your own, to leave a page or close a sheet; inside a task, a step "Go back" in run does it. To leave the app use home. Returns `ok PHONE`. Some apps ask before dropping an unsent draft: check with screen.

Hints: none.

### `home`: Go to the Home Screen

Go to the phone's Home Screen. The app on the screen stays open in the background; nothing is closed or lost. Use it before opening another app (then run with the step "Open APP", or find_tap its icon); to go back one page inside an app use back. Returns `ok PHONE`.

Hints: `idempotentHint`.

### `wait`: Wait for text to appear or go

Wait until text is on the phone's screen, or with gone: true until it is not, reading the screen about once a second (case and spaces ignored; longer text containing it also counts). Use it after an action whose result takes time (a page loading, a message sending) instead of calling screen again and again; it reads text only, so for an icon or a picture use screen or find. Returns the text found and its x y with the seconds waited, or that it is gone. Fails after timeout seconds without the change. Touches nothing.

- `text` (string, required): The text to wait for, as it reads on the screen, e.g. "Sent".
- `gone` (boolean): true: wait until the text is no longer on the screen (default false: until it is).
- `timeout` (integer): Seconds to wait before failing (default 10, at most 120).

Hints: `readOnlyHint`, `idempotentHint`.

### `find`: Find where a described thing is on screen

Locate one thing described in words on the phone's screen as it is now, found by Manina-4B-Lite, without tapping it; with tap: true it also taps it, as find_tap does. Use it to check whether something is there; to tap it, call find_tap. Returns `(x, y) on screen true|false, present P` (P: 0-1, how sure it is the thing is there) and `tapped` when it tapped; on screen false: swipe or go back, then try again. Needs a signed-in Manina account and uses its credit; if signed out, ask the person to run `manina login`. If credit is insufficient, stop and show them the billing instructions.

- `what` (string, required): The one thing, in words that pick it out: label, kind, colour or place, e.g. "the search field at the top", "Send next to the message box".
- `tap` (boolean): true: tap it when it is found on the screen (default false: only say where it is).

Hints: `destructiveHint`, `openWorldHint`.

### `tap`: Tap at x, y or on a label (fallback)

Fallback for find_tap: use find_tap to tap, and this only when the person chose to go on without Manina's model (signed out or out of credit), or find_tap has missed twice on a target described exactly. Taps once, either at x, y or, with text, on the piece of text on the screen now that reads it. x, y are pixels of the screen from its top left, as screen gives them with picture: true or text: true; it fails, doing nothing, if the screen's size changed since (call screen again). With text and a signed-in account, Manina-4B-Lite finds the label, as find_tap does; otherwise, or when the model does not find it, it matches the text read on the screen ignoring case and spaces (whole text first, else text containing it), waits for the label to stand still and taps its middle; when the text is not there, is there several times or keeps moving, it taps nothing and says why. To hold use press. Returns `ok PHONE` (with the text it tapped and where). The tap does whatever that control does in the app: check with screen.

- `x` (integer): Pixels from the left edge of the last screen picture.
- `y` (integer): Pixels from the top edge of the last screen picture.
- `text` (string): A label on the screen to tap instead of x, y, e.g. "Wi-Fi". Give either text or both x and y.

Hints: `destructiveHint`, `openWorldHint`.

### `press`: Long press (touch and hold)

Touch and hold at x, y, then let go. x, y are pixels of the screen from its top left, as screen gives them with picture: true or text: true; it fails, doing nothing, if the screen's size changed since (call screen again). Use it to open a context menu, start moving Home Screen icons, or select text; for a short touch use tap, to hold and move use drag. Returns `ok PHONE`. What the hold opens depends on the app: check with screen.

- `x` (integer, required): Pixels from the left edge of the last screen picture.
- `y` (integer, required): Pixels from the top edge of the last screen picture.
- `ms` (integer): How long to hold, in milliseconds (default 800).

Hints: `destructiveHint`, `openWorldHint`.

### `drag`: Drag from one point to another

Press at x, y, hold, move to to_x, to_y and let go (on an Android phone with no live picture of its own, a slow swipe from one to the other). x, y are pixels of the screen from its top left, as screen gives them with picture: true or text: true; it fails, doing nothing, if the screen's size changed since (call screen again). Use it to move one thing (a slider, a list row, an app icon, a floating button); to scroll the content use swipe. Returns `ok PHONE`.

- `x` (integer, required): Pixels from the left edge of the last screen picture.
- `y` (integer, required): Pixels from the top edge of the last screen picture.
- `to_x` (integer, required): Where to let go: pixels from the left edge of the last screen picture.
- `to_y` (integer, required): Where to let go: pixels from the top edge of the last screen picture.
- `hold` (integer): How long to hold before moving, in milliseconds (default 300; 800 picks up an app icon or a list row).
- `slider` (boolean): Set it when dragging a system slider's knob (iPhone): the drag lets go where it went. Without it, a drag whose pressed thing is not seen to follow goes back before letting go (default false).
- `scroll` (boolean): Set it when scrolling a picker wheel or inner scrollable list (iPhone): paced vertical drag with end brake and settle, without patch snap-back or retry (default false).

Hints: `destructiveHint`, `openWorldHint`.

### `push`: Put a file on the phone

Copy a file from this computer onto the phone, for an app there to open (a photo, a document). Android: saved into Download. iPhone: served once on the local Wi-Fi and saved by its default browser in Files (Safari: Downloads; Chrome: On My iPhone → Chrome); the phone and the computer must be on the same Wi-Fi. iOS Simulator: a photo or a video goes into Photos; other files are refused. Returns `ok PHONE NAME is in ...` with where it went. Fails, copying nothing, when there is no file at path.

- `path` (string, required): The file on this computer: an absolute path.

Hints: `openWorldHint`.

### `devices`: List connected phones

List the phones this computer can drive now: Android phones and emulators over adb, paired iPhones, booted iOS Simulators. Returns one line per phone (platform, id, state, name), then any problem found (adb missing, an iPhone not reachable), or how to connect one when there is none. Call it first, or when another tool says no phone is available or several are connected; pass an id from it as phone to the other tools. Touches no phone.

Hints: `readOnlyHint`, `idempotentHint`.

### `runs`: List runs going on

List the tasks that run (or the manina command line) started and that are still going on this computer: each one's id start, phone, steps so far, goal, and the question it waits on, if any. Finished runs are not listed. Use it to see whether a run still goes, or to get the id stop takes. Returns `No run is going on.` when there is none. Touches no phone.

Hints: `readOnlyHint`, `idempotentHint`.

### `stop`: Stop a run going on

Stop a task that run started and that still goes: the only one going, or with run, the one whose id starts with it. Steps already done on the phone are not undone, and the run ends as stopped. Fails, stopping nothing, when no run goes, when several go and none is named, or when it has already ended. Returns `Stopped ID (goal)`.

- `run` (string): The start of the run's id as runs shows it (4 characters or more). Omit when one run is going.

Hints: `destructiveHint`.

The server tells the client, when it starts, what the skill says first: do a task with `run` and a tap with
`find_tap`, look again after each action, and stop and ask before sending, paying, deleting or going past a passcode.

## What it sends

The same as the commands: the direct tools (`screen`, `tap` and the rest) talk to the phone from this computer and
send nothing to Manina's models. A picture `screen` returns goes to your agent and its model, like any file it
reads. `run`, `find_tap` and `find` use Manina's service, as `manina run` and `manina find` do. Release builds count
`manina mcp` in the usage stats as a command when it ends, and each call that uses the phone as a direct phone
command does ([data.md](data.md#usage-stats)).

## Registry files

`server.json` (the [MCP Registry](https://github.com/modelcontextprotocol/registry)'s description of this server:
the npm package `manina`, started as `manina mcp` over stdio), `glama.json` and `smithery.yaml` are at the root of
the repository. The npm package's `mcpName` is the name in `server.json`, `io.github.Manina-AI/manina`, which is how
the registry checks that the package is this server's. `server.json` carries the release's version, like every
`package.json` (`apps/cli/test/mcp-registry.test.ts` checks). Each release publishes it to the registry
([registry.yml](../.github/workflows/registry.yml)).

# The MCP server

`manina mcp` is an MCP server on stdin and stdout. It gives an agent that takes MCP servers (Claude Code, Codex,
Cursor and others) the commands the [skill](agents.md) teaches. Its main path is Manina's own phone model: `run`
for a task, `find_tap` to tap one thing described in words, and `screen` to read where the phone is, as text. It
also has the direct commands: type, swipe, go back or home, wait for text, manual tap at x, y, put a file on
the phone and list the phones. Each tool call runs the command of the same name (`apps/cli/src/mcp.ts` calls `main` in
`apps/cli/src/main.ts`), with the same checks. Account errors omit purchase links. The skill and the MCP server are two ways to the
same commands: use the one your agent takes; both together work but say the same twice.

## Before you add it

Install the command line and connect a phone, as in the [README](../README.md#install): pairing an iPhone
(`manina iphone pair`) and signing in (`manina login`) happen in a terminal, not through MCP. `manina doctor` says
what is missing. The server starts and lists its tools with no phone: each call then says what is missing (for
example `no phone available: see manina devices and connect a phone`). A phone that is there but not ready yet (Bluetooth
not linked, not mirroring) ends its answer with `Next: the wait tool with ready: true`, one call that waits for it.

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
| `wait` | `manina wait [--gone] [--timeout S] -- TEXT`, or `manina wait --ready [--timeout S]` | `text`, `gone` (boolean), `ready` (boolean), `timeout` (1 to 120 seconds, default 10; with `ready`, up to 600, default 60) |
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

The result includes command output. Errors can follow partially completed actions. Every answer steers toward the model: an
action at pixels (`tap` at x, y, `press`, `drag`, `swipe`) ends with a line naming `run` and `find_tap` for the next
step, `screen` with places ends with one saying the x y are for reading, and a `run` that stopped short (and that the
agent can go on from) says to run again from that screen, with `steps` when the way is known. `run` waits for the run to end and gives its plan and steps, then how it ended. Nobody can
answer a run's question through MCP, so a question is answered no, as with `manina run` when nothing types: `mode`
says how much it does without asking. A client that sends a progress token gets each line of the run as progress.
Cancelling a call in the client does not stop a run: call `stop`.

## What each tool says

Each tool's title, description and argument descriptions, as `tools/list` gives them to the agent, and the hints
that are true (the others are false). `phone` is left out: it is the same for every tool, as above.

### `run`: Run a task in phone apps

The first choice for any goal on the phone, in one call: Manina's model opens the app, goes through pages, scrolls, taps, types and moves sliders until the end state, e.g. "Open Settings > General > About", "Set Display brightness to about 40%". It receives the goal and screen images and can change data or send messages; mode says how much it does without asking. Requires sign-in. Optional steps specify one action per line. Waits for completion, a decision, a stop, a step limit or an error. Returns progress and available screen text. Repeating a run can repeat actions.

- `goal` (string, required): The task in plain words with its end state, e.g. "Turn on Wi-Fi and see it connected" (at most 1000 characters).
- `steps` (string): Your own steps, one action per line (e.g. "Open Settings", "tap Wi-Fi", type "hello"), done instead of Manina's plan. Omit to let Manina plan.
- `mode` (`ask`, `auto`, `always`): How much it does without asking. auto (default, safety on): everything but paying, placing an order or deleting what the goal does not ask to delete; ask: also asks when unsure and before it sends, publishes or confirms; always (safety off): all of it.
- `max_steps` (integer): Total step limit, including progress and checks. Leave room to verify the result. Use find_tap for one tap. Defaults to 100. Zero removes the limit.

Hints: `destructiveHint`, `openWorldHint`.

### `find_tap`: Find and tap a phone control

Tap a button, field, row or icon described by its label, appearance or location: the way to tap one thing, instead of tap at x, y. Manina's model receives screen images and target descriptions. Requires sign-in. One target per line, tapped in order until a miss. Optional scrolling searches below. Returns matches, taps and available screen text. A tap can submit a form even if a later target fails.

- `what` (string, required): The thing, in words that pick it out (several, one per line, are tapped in order): label, kind, colour or place, e.g. "the search field at the top", "the blue Continue button", "the Settings app icon".
- `scroll` (boolean): true: when it is not on the screen, scroll down and look again, until it is found or the page ends (default false). For a list or a page, not the Home Screen.

Hints: `destructiveHint`, `openWorldHint`.

### `screen`: Read the phone screen

Read visible text or check how an app or web page looks on a connected phone. Returns screen dimensions and recognized text. The picture option adds a screenshot, also returned when no text is readable. Either picture or text adds pixel coordinates. Does not touch the screen.

- `picture` (boolean): true: also return the picture of the screen, with the x y of each piece of text (default false: text only).
- `text` (boolean): true: list the x y of each piece of text, for reading the layout (default false). To tap something, give its words to find_tap.

Hints: `readOnlyHint`, `idempotentHint`.

### `type`: Type in the active phone field

Enter text in the focused field, such as a search box. On iPhone a newline can submit a form or send a message. Returns confirmation status and available screen text. Unconfirmed input may already be in the field.

- `text` (string, required): The text to type, as is. A newline at its end presses Return; on an iPhone driven from a Mac, emoji and newlines inside it go in through the Mac's clipboard, elsewhere each newline presses Return.

Hints: `destructiveHint`, `openWorldHint`.

### `swipe`: Scroll a page or swipe between screens

Swipe once in the given direction. Swiping up reveals content below. To reach something further down, find_tap with scroll or run looks for it with Manina's model. A horizontal swipe can switch pages or delete an item in some apps. Returns the gesture status.

- `direction` (`up`, `down`, `left`, `right`, required): Which way the content moves: up (see below), down (see above), left (next page), right (previous page).

Hints: `destructiveHint`, `openWorldHint`.

### `back`: Go back in the current app

Leave a page or dismiss a sheet using the phone's back action. This can discard unsaved edits. Returns the action status.

Hints: `destructiveHint`, `openWorldHint`.

### `home`: Return to the Home Screen

Leave the current app and show the phone's Home Screen, for example to open another app. Returns the action status. The app may keep running in the background.

Hints: `idempotentHint`.

### `wait`: Wait for text on the phone screen

Check whether text appears or disappears as a page loads. Reads the screen about once a second and matches substrings ignoring case and spaces. Returns the match and position or confirms disappearance. Fails on timeout. Cannot detect an unlabeled icon. With ready: true, waits instead until the phone can be used, after a call said it is not ready.

- `text` (string): The text to wait for, as it reads on the screen, e.g. "Sent".
- `gone` (boolean): true: wait until the text is no longer on the screen (default false: until it is).
- `ready` (boolean): true, with no text: wait until the phone can be used (paired, linked over Bluetooth, mirroring), after a call said it is not ready. Default timeout 60, at most 600.
- `timeout` (integer): Seconds to wait before failing (default 10, at most 120; with ready, 60 and 600).

Hints: `readOnlyHint`, `idempotentHint`.

### `find`: Locate a phone control and optionally tap it

Check whether a button, field or icon is visible and where it is. Manina's model receives the current screen image and target description. Requires sign-in. Returns coordinates, visibility and confidence. By default it only locates the target. With tap: true it also taps a match, which can submit a form or delete content, and reports whether it tapped.

- `what` (string, required): The one thing, in words that pick it out: label, kind, colour or place, e.g. "the search field at the top", "Send next to the message box".
- `tap` (boolean): true: tap it when it is found on the screen (default false: only say where it is).

Hints: `destructiveHint`, `openWorldHint`.

### `tap`: Tap a label or screen position

Use find_tap or run for a control on the current screen. This tool accepts a label or manual pixel input. Never infer x, y from a screenshot. A label lookup may send the screen and label to Manina's model when signed in. Local text matching requires a stable, unambiguous match. Coordinates are pixels from the top left of the last screen image. A change in screen size blocks the gesture. Returns the tap status. A tap can send or delete content.

- `x` (integer): Pixels from the left edge of the last screen picture.
- `y` (integer): Pixels from the top edge of the last screen picture.
- `text` (string): A label on the screen to tap instead of x, y, e.g. "Wi-Fi". Give either text or both x and y.

Hints: `destructiveHint`, `openWorldHint`.

### `press`: Touch and hold a phone control

Press and release at x, y to open a menu or select text. The app can also trigger an action on a long press. Coordinates are pixels from the top left of the last screen image. A change in screen size blocks the gesture. Returns the gesture status.

- `x` (integer, required): Pixels from the left edge of the last screen picture.
- `y` (integer, required): Pixels from the top edge of the last screen picture.
- `ms` (integer): How long to hold, in milliseconds (default 800).

Hints: `destructiveHint`, `openWorldHint`.

### `drag`: Move a slider, row or app icon

Hold at x, y, move to to_x, to_y and release. This can change a setting or reorder items. To set a slider to a value, run with the goal (e.g. "set brightness to about 40%") does it with Manina's model; this is the fallback. Android without live video uses a slow swipe. Coordinates are pixels from the top left of the last screen image. A change in screen size blocks the gesture. Returns the gesture status.

- `x` (integer, required): Pixels from the left edge of the last screen picture.
- `y` (integer, required): Pixels from the top edge of the last screen picture.
- `to_x` (integer, required): Where to let go: pixels from the left edge of the last screen picture.
- `to_y` (integer, required): Where to let go: pixels from the top edge of the last screen picture.
- `hold` (integer): How long to hold before moving, in milliseconds (default 300; 800 picks up an app icon or a list row).
- `slider` (boolean): Set it when dragging a system slider's knob (iPhone): the drag lets go where it went. Without it, a drag whose pressed thing is not seen to follow goes back before letting go (default false).
- `scroll` (boolean): Set it when scrolling a picker wheel or inner scrollable list (iPhone): paced vertical drag with end brake and settle, without patch snap-back or retry (default false).

Hints: `destructiveHint`, `openWorldHint`.

### `push`: Copy a local file to the phone

Transfer a photo or document from this computer. Android saves it in Download and may overwrite a file of the same name. An iPhone downloads it through its browser from a one-time server on the same Wi-Fi. The iOS Simulator accepts only photos and videos. Returns the destination.

- `path` (string, required): The file on this computer: an absolute path.

Hints: `destructiveHint`, `openWorldHint`.

### `devices`: List available phones and simulators

Identify the phone to use or diagnose a missing connection. Lists paired iPhones, Android devices and emulators over adb, and booted iOS Simulators with IDs, connection states and setup problems.

Hints: `readOnlyHint`, `idempotentHint`.

### `runs`: Check active phone tasks

See which tasks are still running on this computer, including their ID prefixes, phones, goals, steps and pending questions. Excludes finished tasks.

Hints: `readOnlyHint`, `idempotentHint`.

### `stop`: Cancel an active phone task

Stop the only active run or select one by ID prefix. Returns the stopped task. An ambiguous or missing match cancels nothing. Completed actions remain in effect.

- `run` (string): The start of the run's id as runs shows it (4 characters or more). Omit when one run is going.

Hints: `destructiveHint`.

## What it sends

A screen the agent reads goes to its model. `run`, `find_tap`, `find` and signed-in label taps can send screen
images and the goal or target to Manina's service. Coordinate taps and other direct gestures stay local.
See [usage stats](data.md#usage-stats) for release builds.

## Registry files

`server.json` (the [MCP Registry](https://github.com/modelcontextprotocol/registry)'s description of this server:
the npm package `manina`, started as `manina mcp` over stdio), `glama.json` and `smithery.yaml` are at the root of
the repository. The npm package's `mcpName` is the name in `server.json`, `io.github.Manina-AI/manina`, which is how
the registry checks that the package is this server's. `server.json` carries the release's version, like every
`package.json` (`apps/cli/test/mcp-registry.test.ts` checks). Each release publishes it to the registry
([registry.yml](../.github/workflows/registry.yml)).

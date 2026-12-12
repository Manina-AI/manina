# The MCP server

`manina mcp` is an MCP server on stdin and stdout. It gives an agent that takes MCP servers (Claude Code, Codex,
Cursor and others) the commands the [skill](agents.md) teaches: look at the screen, tap, type, swipe, go back or
home, wait for text, put a file on the phone, list the phones, and hand a whole goal to Manina's own model with
`run`. Each tool call runs the command of the same name (`apps/cli/src/mcp.ts` calls `main` in
`apps/cli/src/main.ts`), so it picks the same phone, takes the same checks and fails with the same message. The skill and the MCP server are two ways to the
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

Codex:

```sh
codex mcp add manina -- manina mcp
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.manina]
command = "manina"
args = ["mcp"]
tool_timeout_sec = 600   # a run can take minutes; Codex stops waiting after 60 s by default
```

Hermes Agent, as a plugin with the MCP server and the [skill](agents.md) together
([integrations/hermes](../integrations/hermes/README.md)):

```sh
hermes plugins install Manina-AI/manina/integrations/hermes --enable
```

Cursor, in `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), and any client that takes the same JSON:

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

| Tool | The command | Arguments |
|---|---|---|
| `devices` | `manina devices` | none |
| `screen` | `manina screen FILE [--text]` | `text` (boolean): also each piece of text with its place. The result is the picture itself and a line with its width, height and phone; the file is deleted once read |
| `tap` | `manina tap X Y`, or `tap --text LABEL` | `x`, `y` (whole numbers, pixels of the last picture), or `text` |
| `press` | `manina press X Y [--for MS]` | `x`, `y`, `ms` |
| `drag` | `manina drag X Y TO_X TO_Y [--hold MS]` | `x`, `y`, `to_x`, `to_y`, `hold` (iPhone only) |
| `swipe` | `manina swipe DIRECTION` | `direction`: `up`, `down`, `left` or `right` |
| `type` | `manina type -- TEXT` | `text` |
| `back`, `home` | `manina back`, `manina home` | none |
| `wait` | `manina wait [--gone] [--timeout S] -- TEXT` | `text`, `gone` (boolean), `timeout` (1 to 120 seconds, default 10) |
| `find` | `manina find [--tap] -- WHAT` | `what`, `tap` (boolean) |
| `push` | `manina push -- PATH` | `path`: the file on this computer, best given as an absolute path (a relative one is taken from where the server started). Android: into Download; iPhone: Files (Safari: Downloads; Chrome: On My iPhone → Chrome), over the local Wi-Fi |
| `run` | `manina run [--steps FILE] [--mode M] [--max-steps N] -- GOAL` | `goal`, `steps` (text, one step a line), `mode`: `ask`, `auto` or `always`, `max_steps` (0: no limit) |
| `runs` | `manina runs` | none |
| `stop` | `manina stop [--run ID]` | `run`: the start of a run's id |

Every tool but `devices`, `runs` and `stop` also takes `phone`: `iphone`, `iphone:NAME`, `android`,
`android:SERIAL` or `simulator:UDID`, needed only when several phones are connected. An argument a tool does not
take, or of the wrong type, is refused before anything reaches the phone.

A result is the text the command prints; a refusal is an error result with the command's message, and nothing was
done on the phone. `run` waits for the run to end and gives its plan and steps, then how it ended. Nobody can
answer a run's question through MCP, so a question is answered no, as with `manina run` when nothing types: `mode`
says how much it does without asking. A client that sends a progress token gets each line of the run as progress.
Cancelling a call in the client does not stop a run: call `stop`.

The server tells the client, when it starts, what the skill says first: look again after each action, how to open
an app, and to stop and ask before sending, paying, deleting or going past a passcode.

## What it sends

The same as the commands: the direct tools (`screen`, `tap` and the rest) talk to the phone from this computer and
send nothing to Manina's models. A picture `screen` returns goes to your agent and its model, like any file it
reads. `run` and `find` use Manina's service, as `manina run` and `manina find` do. Release builds count
`manina mcp` in the usage stats as a command when it ends, and each call that uses the phone as a direct phone
command does ([data.md](data.md#usage-stats)).

## Registry files

`server.json` (the [MCP Registry](https://github.com/modelcontextprotocol/registry)'s description of this server:
the npm package `manina`, started as `manina mcp` over stdio), `glama.json` and `smithery.yaml` are at the root of
the repository. The npm package's `mcpName` is the name in `server.json`, `io.github.Manina-AI/manina`, which is how
the registry checks that the package is this server's. `server.json` carries the release's version, like every
`package.json` (`apps/cli/test/mcp-registry.test.ts` checks). Each release publishes it to the registry
([registry.yml](../.github/workflows/registry.yml)).

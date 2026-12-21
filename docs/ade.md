# Use Manina in your ADE

An agent development environment (ADE) or agent workbench runs a coding agent for you: Claude Code, Codex, Cursor,
Cline and Roo directly, Orca and Conductor as many agents side by side in git worktrees. Each of them reaches the
phone the same two ways: the `manina` command line with the `phone` skill (or a rules file) that tells the agent how
to use it, or the MCP server `manina mcp`. This page gives one setup for each, an example task and what goes wrong.

Whatever the ADE, the agent should hand the phone's steps to Manina's own model: `run` for a task, `find --tap`
(`find_tap` over MCP) for one tap described in words. A tap at x, y read off a screenshot is the fallback for an
account that is not signed in, not the way to work: it misses more often and costs the agent a picture each time.

## First, on the computer the phone is connected to

1. Install the command line ([README](../README.md#install)): `npm i -g manina`, `brew install Manina-AI/tap/manina`,
   or the install script.
2. Sign in and connect the phone, in a terminal: `manina login`, then `manina iphone pair` (iPhone: Bluetooth once,
   then Screen Mirroring) or USB debugging for Android ([Connect a phone](../README.md#connect-a-phone)). An agent
   cannot do these for you.
3. Check, in the same terminal:

   ```sh
   manina doctor      # what is in the way, with the next step for each
   manina devices     # the phones this computer reaches, with the name --phone takes
   ```

4. Give the agent the skill or the MCP server (or both; they say the same thing twice, which works):

   | | Where it goes |
   |---|---|
   | Skill for Claude Code | `manina skill install claude` → `~/.claude/skills/phone/`, and the same in each `~/.claude-*` profile folder |
   | Skill for Codex, Cursor and others that read `~/.agents/skills` | `manina skill install codex` → `~/.agents/skills/phone/` |
   | Skill anywhere else | `manina skill install --to DIR` → `DIR/phone/` (a project's `.claude/skills`, `.cline/skills`, ...) |
   | MCP server | the command `manina` with the argument `mcp`, in the ADE's MCP settings ([mcp.md](mcp.md)) |

   The skill drives the command line in the agent's shell; the MCP server gives the same commands as tools. An agent
   without either still has `manina --help`, which starts with how an agent should use it.

## Claude Code (CLI and desktop app)

One plugin brings the skill and the MCP server. Type this in Claude Code:

```text
/plugin marketplace add Manina-AI/manina
/plugin install manina@manina-ai
```

or, without the plugin, `manina skill install claude` and `claude mcp add -s user manina -- manina mcp`. The desktop
app's Code tab runs the same Claude Code and reads the same plugins, skills and `claude mcp` servers ([plugin
details](claude-plugin.md)).

Example task: *"Use the phone skill. On my iPhone, open Settings, go to General → About and tell me the iOS
version."* Claude runs `manina doctor`, then `manina run "Show the iOS version in Settings" --steps -` with its own
steps, and reads the version off the run's answer.

To skip the permission prompt for every phone command, allow them in `.claude/settings.json`:

```json
{ "permissions": { "allow": ["Bash(manina *)", "mcp__manina"] } }
```

(`mcp__plugin_manina_manina` when the server came with the plugin.) The first `manina` command still asks once
unless you add this; approve it, or the agent stops there.

## Codex (CLI, IDE extension and app)

The skill, and the MCP server with a longer tool timeout (a run takes minutes; Codex stops waiting after 60 s by
default). The CLI, the IDE extension and the ChatGPT desktop app share `~/.codex/config.toml`:

```sh
manina skill install codex
```

```toml
# ~/.codex/config.toml
[mcp_servers.manina]
command = "manina"
args = ["mcp"]
tool_timeout_sec = 600

# Only for the skill: `manina` talks to its local server, which the default
# workspace-write sandbox blocks (no network).
[sandbox_workspace_write]
network_access = true
```

`codex mcp add manina -- manina mcp` adds the same server without the timeout (it has no flag for it): add
`tool_timeout_sec = 600` under `[mcp_servers.manina]` after it, or a run is cut off at 60 s. Codex reads `AGENTS.md`;
to make it reach for the phone in one repository, add a line there:

```markdown
## Phone
To check something on the phone, use the `phone` skill (`manina run`, `manina find "..." --tap`); never tap x, y.
```

Example task: *"On my Android phone, open Chrome, load http://localhost:3000 and tell me whether the login button is
visible above the fold."* Codex asks before each `run` call over MCP: Manina marks `run` as a tool that acts on the
phone.

## Cursor

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=manina&config=eyJjb21tYW5kIjoibWFuaW5hIiwiYXJncyI6WyJtY3AiXX0%3D)

The button adds the MCP server; by hand it is `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one):

```json
{
  "mcpServers": {
    "manina": { "type": "stdio", "command": "manina", "args": ["mcp"] }
  }
}
```

Cursor also reads skills from `~/.agents/skills` (`manina skill install codex` puts the skill there) and project
rules from `.cursor/rules/*.mdc`. A rule that keeps its agent on Manina's model, `.cursor/rules/phone.mdc`:

```markdown
---
description: Using the real phone through Manina
alwaysApply: false
---
For anything on the phone, use the manina MCP tools: `run` for a task (give your own steps when you know the
route), `find_tap` to tap one thing described in words, `screen` to read the screen as text. Never use `tap` with
x, y unless find_tap is not available. Ask before sending, paying or deleting.
```

Example task: *"Open the Notes app on my phone and read me the title of the newest note."*

## Cline and Roo Code

Both take the MCP server in a JSON file; give it a longer timeout, as a run takes minutes.

Cline: in the Cline panel, **MCP Servers → Configure → Configure MCP Servers**, with `timeout` in seconds (60 by
default, at most 3600):

```json
{
  "mcpServers": {
    "manina": { "command": "manina", "args": ["mcp"], "timeout": 600, "disabled": false, "autoApprove": [] }
  }
}
```

The Cline CLI's `cline mcp add manina --yes -- manina mcp` adds it without the timeout: add `"timeout": 600` to its
entry in the same settings file after it. Cline's skills live in `.cline/skills/` or
`~/.cline/skills/`: `manina skill install --to ~/.cline/skills`.

Roo Code: `.roo/mcp.json` in the project, or its global MCP settings, with `timeout` in seconds (1 to 3600, 60 by
default):

```json
{
  "mcpServers": {
    "manina": { "command": "manina", "args": ["mcp"], "timeout": 600 }
  }
}
```

Keep `run` out of `autoApprove` / `alwaysAllow` unless you want the agent to act on the phone without asking.
Example task: *"Use the manina tools: on my phone, turn on Wi-Fi in Settings and tell me which network it joined."*

## Orca and Conductor (many agents in worktrees)

Orca and Conductor run Claude Code, Codex and other agents, each in its own git worktree. Set the phone up for the
agent underneath, as in its section above: the plugin or skill and MCP server for Claude Code, `config.toml` for
Codex.

- Orca: the agent's own configuration, or once for every agent in **Settings → MCP servers → Custom server**:
  paste `claude mcp add manina -- manina mcp`. Codex agents still need the `[mcp_servers.manina]` entry with
  `tool_timeout_sec = 600` in `~/.codex/config.toml`, or a run is cut off at 60 s. Leave **Advanced → Share one
  process across agents** off: with one shared process, agents share the phone the server last used.
- Conductor: in each agent's own configuration (`claude mcp add -s user manina -- manina mcp`, Codex's
  `config.toml` above with the timeout). Conductor's own MCP settings take servers over HTTP only, and
  `manina mcp` is a command on stdin and stdout.

The phone is the one thing the worktrees do not copy. **One phone is driven by one agent at a time**:

- While a run has a phone, any other command or run on it is refused with `busy` (and who has it). It is not
  queued: the other agent has to wait or stop.
- So give each parallel agent its own phone, and say which in its task: *"Use only the phone `android:R58N...`;
  pass it as --phone (or `phone` in MCP calls)."* `manina devices` lists the names. With one phone, run the phone
  tasks one after another, not side by side.
- Over MCP, hold each agent to its phone: start its server with `--phone`. In Claude Code, in that agent's worktree
  (the default scope is that folder only):

  ```sh
  claude mcp add manina -- manina mcp --phone android:R58N...
  ```

  in a JSON config, `"args": ["mcp", "--phone", "android:R58N..."]`; or `MANINA_PHONE=android:R58N...` in the
  server's environment. Every call without `phone` then goes to that phone, a call naming another phone is
  refused, and its `stop` stops only a run on that phone, so the agent cannot drift to a phone another agent is
  using, even while it is the only one connected. Pin one phone: `iphone:any` is refused there.
- With several phones connected and none named, a command is refused: on MCP the result starts with
  `several_phones:` and lists each phone, and the CLI says `several phones: say which with --phone`. Over MCP, a
  call without `phone` goes to the phone that agent's session named last; with one phone connected it goes to that
  phone, but the session is not held to it.
- Several iPhones: `manina run --phone iphone:any` takes the first paired iPhone that is ready and free, and says
  which.

Example task, two agents: agent A *"Run the sign-up flow of our app on `iphone:15pro` and report each screen"*, agent
B *"Check the same build's settings page on `android:emulator-5554`"*. To test two phones talking to each other in one
task (a message sent from one, seen on the other), give both to one agent
([two phones](../skills/phone/references/two-phones.md)).

## When something goes wrong

- **The agent stops at its first `manina` command**: the ADE is waiting for you to approve it (Claude Code, Codex,
  Cursor, Cline all ask before a new command or MCP tool). Approve, or allow `manina` as above. Cursor also asks
  once before it loads a new MCP server at all: until then the tools are missing.
- **`signed out` or no credit**: run `manina login` yourself; the agent cannot. `run` and `find --tap` need the account.
- **iPhone not connected over Bluetooth, or not mirroring**: with Bluetooth connected, Manina chooses the mirroring
  again on the phone itself before it fails ([cli.md](cli.md#pairing-an-iphone)); when that does not work, the error
  says which step did not and when Manina tries again. Otherwise only you can fix it on the phone (Control Centre →
  Screen Mirroring → this computer; Settings → Bluetooth). `manina doctor` says which. The agent should stop and ask,
  not retry.
- **Android: no phone, `unauthorized`**: plug it in and tap Allow on the phone's USB debugging prompt; `manina
  doctor` again.
- **`busy`**: another run or agent has that phone. `manina runs` lists what is going on.
- **To stop a run**: `manina stop` (`--run ID` when several are going on; the `stop` tool over MCP), or Ctrl-C in the
  terminal that runs `manina run`. Cancelling an MCP call in the ADE does not stop the run on the phone: call
  `stop`. Steps already done stay done.
- **MCP tool call timed out while the phone kept going**: raise the ADE's tool timeout (Codex `tool_timeout_sec`,
  Roo and Cline `timeout`). The run goes on; `manina runs` shows it.
- **The server does not start in the ADE**: the ADE could not find `manina` on its PATH (common for desktop apps
  started from the Dock). Put the full path from `which manina` in `command`.

## Checked

Configuration formats read on 2026-12-17 in each product's own documentation: Claude Code (plugins, MCP,
permissions), Codex (MCP, `AGENTS.md`, sandbox), Cursor (MCP, install links, rules, skills), Cline (MCP, skills),
Roo Code (MCP), Orca (MCP servers), Conductor (MCP). Tried on that day, with a phone connected:

- Claude Code 2.1.322: the plugin from this repository installs, `claude mcp list` shows its server connected, and
  a session lists the skill and the tools.
- Codex CLI 0.178: the `config.toml` above; `codex mcp get manina` shows it with `tool_timeout_sec: 600`, and
  `codex exec` called the `devices` tool and got the phones.
- Cursor CLI (`cursor-agent`): the project `.cursor/mcp.json` above; once approved (`cursor-agent mcp enable manina`,
  or the prompt in the editor) it lists the 16 tools. The Add to Cursor link opens Cursor.

Not tried in the product: Cline, Roo Code, Orca and Conductor beyond their documentation, and the Cursor editor's
install prompt (it comes after Cursor's sign-in).

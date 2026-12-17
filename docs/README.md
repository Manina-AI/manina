# Docs

The [README](../README.md) is the quick start for people who use Manina; the rest of using it is in the first three
documents below. The others are what a person or an agent working on Manina reads before changing it, and
[CONTRIBUTING.md](../CONTRIBUTING.md) is how to run, test and send a change.

| Read | When |
|---|---|
| [cli.md](cli.md) | Using Manina from the command line beyond the quick start: installing and updating, pairing, the two ways to use the phone, what a run asks before doing, the limits, every command and setting, models of your own. |
| [data.md](data.md) | What Manina keeps and sends: a run's record, the account's History, the usage stats, and how the local server is reached. |
| [ade.md](ade.md) | Using Manina from an ADE or agent workbench (Claude Code, Codex, Cursor, Cline, Roo Code, Orca, Conductor): one setup for each, an example task, the pitfalls, and one phone per agent when agents run in parallel. |
| [phones.md](phones.md) | Anything about which phones are driven from which computers: how the code is laid out for it, what works today, and the plan for what does not. |
| [native-programs.md](native-programs.md) | Writing or changing a native program (`native/`): exactly what each one reads and writes. This is what a helper for another operating system has to speak. |
| [skydive.md](skydive.md) | `manina skydive`: a task given to ChatGPT's Skydive, which watches the screen as video and acts on it itself. The sign-in it runs on, what goes to OpenAI, how its commands become actions on each kind of phone, and what was tried. |
| [agents.md](agents.md) | The commands a coding agent drives the phone with, or the skill in `skills/` that tells it how. |
| [mcp.md](mcp.md) | The same commands as an MCP server (`manina mcp`): adding it to Claude Code, Codex or Cursor, its tools, and the registry files. |
| [references.md](references.md) | Looking for prior work: the open-source projects and vendor documents the plan rests on, with what each one is good for and its licence. |

## Keeping these true

- A change that makes a line here wrong changes the line in the same pull request.
- [phones.md](phones.md) says for each claim whether it was tried on a real device or only read about. Keep that
  distinction: move a line from "read" to "tried" only after trying it, and say on what.
- A new document goes in this directory and gets a row in the table above.

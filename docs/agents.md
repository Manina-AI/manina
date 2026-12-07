# Coding agents and the phone

A coding agent (Claude Code, Codex) has two ways to use the phone. It can hand the whole task to `manina run`
on the Manina account, where Manina's own model plans and carries it out. Or it can use the phone itself: it looks at
the screen and decides, and `manina` shows it the screen and does what it says, with no model of Manina's
involved. This document is about the second way, which two things make up:

- **The commands** `screen`, `tap`, `press`, `drag`, `swipe`, `back`, `home`, `type` and `wait`
  (`apps/cli/src/phone.ts`, `GET /phones/screen` and `POST /phones/act` in `apps/server/src/app.ts`,
  `packages/core/src/device/view.ts`). They call the `Device` and nothing else. `tap --text` is one
  `POST /phones/act` with `text`: inside one hold of the phone the server reads the screen until the label stands
  still, reads it once more right before the tap, and taps; on iPhone through `tapConfirmed`, which clicks only
  on one picture that shows both: the label read again on it, still the only one, and the pointer measured on it
  inside the label's box (no margin: the click lands where the pointer is, not at the place asked for). Every frame
  from the first read to that picture must be the same size, or nothing is clicked (`text_moving`). A plain `tap`
  and `manina run` click as before. A cancelled request clicks nothing. Refusals tap nothing: 422 with
  code `text_not_found`, `text_ambiguous` (more than one, also when a second one shows up in a last look),
  `text_moving` or `pointer_unseen`; 409 `busy` while a run or another command has the phone. Raw
  `POST /iphone/input` (`manina iphone input`) takes the iPhone the same way and gets the same 409. `wait` is the CLI
  reading `screen --text` again; `manina doctor` (`apps/cli/src/doctor.ts`) asks the
  server what is in the way. On an iPhone it names AssistiveTouch only when the status shows the phone turned
  away for a failed pointer check: `pointerRefused` in `doctor.ts`; when the check runs and what it remembers is
  `verify`/`check` in `packages/core/src/device/iphone/phone.ts`. `doctor --phone iphone` limits its checks to that phone. Text recognition and account access are optional for coordinate-based control.
- **iPhone with the screen sideways** (`phone.ts`, the functions named `side…`). The pointer moves in the phone's
  upright frame whichever way the screen is, and iOS keeps it inside the screen as it was when it connected.
  Main's code stays as it is; each of its functions that would go wrong sideways (`point`, `check`, `drag`,
  `swipe`, `home`, `goBack`) has one line at its top that sends it to its sideways counterpart on evidence of
  sideways: the newest picture taken is wider than tall (its header), or the pointer is known to have connected
  sideways. The counterpart goes by a picture it takes as it starts (1 s at most, `LOOK_MS`): none in time, or
  upright on a connection not known sideways, and main's own function runs whole (`asMain`). Which way the pointer
  connected is known only from pictures, never one taken for the connection: the newest before it and the first
  after it the same way, or the one a reconnect made here takes as the phone connects; otherwise (it connected
  before mirroring) it is not known, and that is no reason to connect again. Sideways, which way the phone is
  turned is seen each time from the pointer following moves in three directions (`follows` in `pointing.ts`, by
  motion, also on an animated screen), and a pointer known to have connected the other way is connected again
  first: the Bluetooth helper alone is started again, mirroring stays up (10 s at most each time, twice at most;
  `bluetooth_turned` when the phone keeps turning). Every line the counterparts send goes out through `send`,
  which refuses when another device than the one checked listens, the picture changed size, or the pointer
  connected again the other way since the action was worked out. The check passes sideways on main's probes or on
  the pointer seen following moves and then leaving its place; begun on a sideways picture it turns nothing away,
  begun on an upright one (or none) it is main's. `apps/server/test/differential.main.test.ts` (`MANINA_DIFF=1`)
  runs main's driver and this one through the same routes and simulated scenes and compares the effect on the
  phone; its round 16 test runs each reviewed sequence upright on main beside it sideways here.
- **The skill** in `skills/phone/`: one `SKILL.md` and what it links to under `references/`. It tells the agent
  how to use those commands, when to hand the task to `manina run` instead and how to plan what it hands over
  (`references/runs.md`: one specific goal per run, several runs for a bigger task, its own `--steps`, what to do
  when a run is not `done`), what each state of the phone means, and when to stop and ask the person.

## The skill's format

One folder serves both agents. It keeps to what both read:

- `SKILL.md` starts with frontmatter that has `name` and `description` and nothing else. `name` is the folder's
  name. (Claude Code takes more fields; Codex's documentation names these two; the open format at agentskills.io
  limits `name` to 64 lower-case letters, digits and hyphens and `description` to 1024 characters.)
- Other files are linked from `SKILL.md` with relative links, and read by the agent only when it follows one.

Read on 2026-12-02: Claude Code's skills at code.claude.com/docs/en/skills, Codex's at
learn.chatgpt.com/docs/build-skills, and agentskills.io/specification.

## How it gets to the agent

The skill's files are part of the program (`apps/cli/src/skill.ts` imports them as text), so the skill installed
is the one written for that version's commands.

| `manina skill install` | writes to |
|---|---|
| `claude` | `$CLAUDE_CONFIG_DIR/skills/phone/` when that is set, else `~/.claude/skills/phone/` |
| `codex` | `$CODEX_HOME/skills/phone/` when that is set, else `~/.agents/skills/phone/` |
| neither named | both |
| `--to DIR` | `DIR/phone/` (a project's `.claude/skills` or `.agents/skills`) |

Claude Code reads its user skills from `skills/` in its configuration directory, which `CLAUDE_CONFIG_DIR` moves
(tried: a session started with it set lists the skills there). Codex reads `~/.agents/skills` and
`$CODEX_HOME/skills`; its own skill installer writes to the second (read in Codex 0.173.0), so that is where the
skill goes for a person who set `CODEX_HOME`.

Beside the skill, `install` writes `.manina-skill.json`: each file it wrote, with its SHA-256. A `phone` directory
without it (or with one that names anything but plain relative paths inside the skill) is someone else's skill, a
file whose hash no longer matches was changed by someone, and a file this version adds that is already there and
not in the note is the person's: `install` writes over none of these unless given `--force`. Even with `--force`
it writes nothing through a symbolic link, and puts no folder where a file is or file where a folder is. Every
place named is checked before anything is written; then each file is written beside its place and renamed into
it, the note last, and a failure part way puts back what was there, in every place. `skill uninstall` (same places,
same `--to`) takes out only the plain files that note lists and the directories they leave empty, refuses a changed
one unless given `--force`, never takes out someone else's skill, a link or a file named `phone`, and says nothing
when nothing is there.

## Keeping it true

`apps/cli/test/skill.test.ts` fails when: the frontmatter has another field or `name` is not the folder's; a file
of the skill is not in the program, or a link in it goes nowhere; a `manina` command the skill shows is not
taken, as written, by this program's own argument parsing (each is run with a stand-in for the server, and has to
reach it without a usage error); `install` and `uninstall` miss the places above, write over a
skill that is not Manina's or one changed since, or take out more than they wrote (each run in a home of its own).

What a test cannot tell is whether an agent does the right thing with it. After changing the skill, run it:

```sh
manina skill install --to /tmp/try/.claude/skills      # or .agents/skills for Codex
cd /tmp/try && claude -p "Open Settings on my phone and tell me which iOS version it runs" --allowedTools "Bash(manina:*)" Read Skill
```

and add what went wrong to `skills/phone/references/pitfalls.md` in words an agent can act on.

## Tried

On 2026-12-02, an iPhone 15 Pro Max (iOS 26.7.3, set to Chinese) from a Mac, no provider connected:

- Claude Code 2.1.322, the skill in the project's `.claude/skills`: asked for the iOS version, it loaded the
  earlier skill, reached Settings > General > About, answered 26.7.3 and went Home in 15 turns (65 s).
  Searching for the English app name on the Chinese phone led to a web result.
- Codex 0.173.0, the skill in the project's `.agents/skills`, `-s workspace-write` with network access on: the
  same task, the same answer.

In December 2026, ten fresh sessions ran against a real iPhone from a Mac. The last used the new skill for a Maps task, ran `doctor`, moved through the app and closed the place card. The first nine used the earlier skill. The review changes to label matching, timeouts and phone selection were checked with simulated devices.

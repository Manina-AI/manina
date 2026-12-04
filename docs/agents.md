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
  server what is in the way. On an iPhone its look at the screen holds the phone, and holding it checks that the
  pointer shows on the picture (`verify`; one that passed holds for the same Bluetooth device and mirroring session). When the phone was turned
  away for a failed check (`iphone status`: not paired, `stage` "turned away …"; read right after an `other_device`
  refusal too), doctor names AssistiveTouch first, then a screen that hides the pointer, then another device on the
  Apple Account, since the picture alone cannot tell these apart, and then `iphone forget`, `serve --stop` and
  `iphone pair`. When doctor's own screen read is refused with `other_device` and the status read right after
  shows no phone turned away (the Bluetooth device changed or left during the check), it keeps the plain next step:
  run it again in ten seconds. A failed check of an earlier command that turned nothing away is not reported: when
  doctor's own check passes, it says nothing of it. The status keeps a refusal until the server
  restarts or `iphone pair` or `forget` runs. A check that passed for the same Bluetooth device and mirroring session is not made again, so
  doctor does not see the pointer then. `doctor --phone iphone` limits its checks to that phone. Text recognition and account access are optional for coordinate-based control.
- **The skill** in `skills/phone/`: one `SKILL.md` and what it links to under `references/`. It tells the agent
  how to use those commands, when to hand the task to `manina run` instead, what each state of the phone means,
  and when to stop and ask the person.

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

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
  from the first read to that picture must be the same size, or nothing is clicked (`text_moving`). On iPhone every
  click, press and drag goes through one gate (`ready` in `phone.ts`). Upright it is main's aim and click, also
  where the pointer was not seen at the end (it may melt into the control under it), with the same reports; it
  refuses only when the screen turned (`text_moving`: a picture up to the last one the aim takes is not the size
  the place was taken on, which `tap X Y`, `press` and `drag` pass from the screen they read) or the last picture
  changed as a whole since the place was taken (more than half its pixels: `text_moving`). The size, that change
  and the label's check are decided on that last picture, and no newer one is waited for, so the button goes down
  no later than on main. The abort signal, where the caller passes one (`tap --text`, a run's taps), is checked
  right before the click report goes out (`input` in `phone.ts`); `POST /phones/act` passes none for a coordinate
  `tap`, `press` or `drag`, so those are not cancelled that way. iOS keeps a Bluetooth pointer inside the screen
  as it was when the pointer connected, unrotated (connected upright, sideways reaches only the 46% at the phone's
  top; connected sideways, upright only its top 46%). So before an action on a screen turned the other way, the
  server starts the Bluetooth helper (`manina-helper radio`) again, alone: mirroring stays up, and the phone
  connects again as it is now, in 1.6 to 2.9 s (`reach` in `phone.ts`; 10 s at most, or `bluetooth_not_connected`).
  A connection made before mirroring, with no picture to say which way, counts as upright: upright stays as on
  main, and a phone that connected sideways before mirroring and is upright now is not caught. Which way the
  screen was is noted only by the connect callback, from the picture then. Nothing is clicked, pressed or dragged
  while that way is known to differ from the screen's, checked on the final picture too: it connects again first,
  also while a phone may pair (the new helper is told so), and only when the phone kept turning through two
  reconnects is the action refused (`bluetooth_turned`).
  This guards the pointer only: typing and keys are never refused for it and never make it connect again. The
  rule behind it: this may refuse, or do other than main, only on a sign that main's action would go wrong (a
  pointer connected the other way, a sideways picture for main's upright moves, a screen that turned or changed
  as a whole); the pointer not being seen is no such sign.
  With the screen sideways the pointer still moves in the phone's upright frame: before each tap, swipe, `back`,
  `home`, press or drag, which way the phone is turned is seen in that picture by the pointer following moves in
  three directions (`follows` in `pointing.ts`, 25 degrees at most off each). It is found by its motion: a
  pointer-sized patch that leaves where the last move put it and arrives where the next one should, and changes
  nowhere else; whatever else changes (an animated game, a video) is left aside. Without it nothing is done
  (`pointer_unseen`, naming an animated screen); the tap is then aimed from where those moves left the pointer.
  `home` there flicks twice at most, a second apart, from the bottom middle, and fails when the screen still shows
  sideways. While nothing says the screen is sideways (the newest picture taken was upright, or none was) and the
  pointer did not connect sideways, every command runs main's own code, with nothing added before it: no picture
  main does not take, no reconnect. The way of the screen is read from the pictures already taken (their header),
  and the newest wins; the way the pointer connected, from the picture the connect callback takes. The check that
  the pointer reaches the phone (`verify`) is main's own, once per Bluetooth device and mirroring session, kept
  when another device fails it, made by `GET /phones/screen` and `POST /find` too, as on main; it never turns a
  device away, looking is never refused when it fails, and a check during which another device took the keyboard
  does not pass. When main's check fails on a sideways picture, the pointer seen following moves passes it too.
  Before a button goes down sideways, a connect callback still running is waited for (a second at most), and a
  connection known to be the other way connects again and aims again before anything is refused.
  `packages/core/test/differential.main.test.ts` (`MANINA_DIFF=1`) runs main's driver and this one through the
  same simulated scenes and compares the effect on the phone (text each device took, where taps, presses, drags
  and flicks went).
  Refusals tap nothing: 422 with
  code `text_not_found`, `text_ambiguous` (more than one, also when a second one shows up in a last look),
  `text_moving` or `pointer_unseen`; 409 `busy` while a run or another command has the phone. Raw
  `POST /iphone/input` (`manina iphone input`) takes the iPhone the same way and gets the same 409. `wait` is the CLI
  reading `screen --text` again; `manina doctor` (`apps/cli/src/doctor.ts`) asks the
  server what is in the way. On an iPhone it names AssistiveTouch only when the status shows the phone turned
  away for a failed pointer check: `pointerRefused` in `doctor.ts`; when the check runs and what it remembers is
  `verify`/`check` in `packages/core/src/device/iphone/phone.ts`, which no longer turns a phone away (a failed
  check refuses that command only), so that status is not reached now. `doctor --phone iphone` limits its checks to that phone. Text recognition and account access are optional for coordinate-based control.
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

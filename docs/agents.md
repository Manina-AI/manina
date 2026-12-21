# Coding agents and the phone

A coding agent (Claude Code, Codex) has two ways to use the phone. The one the skill and `manina --help` give it
first: it plans the route itself and hands its steps to `manina run --steps` on the Manina account, where Manina's
own model decides and does each step (or only the goal, when it cannot know the route). Or it uses the phone
itself: it looks at the screen and decides, and `manina` does what it says; signed in, a tap goes through
`find --tap` (Manina-4B-Lite finds the target). If you choose to continue without the model,
the agent reads places off `screen` itself. This document covers the second way.

- **The commands** `screen`, `tap`, `press`, `drag`, `swipe`, `back`, `home`, `type`, `paste` and `wait`
  (`apps/cli/src/phone.ts`, `GET /phones/screen` and `POST /phones/act` in `apps/server/src/app.ts`,
  `packages/core/src/device/view.ts`). They call the `Device` and nothing else. `tap --text` is one
  `POST /phones/act` with `text`: inside one hold of the phone the server reads the screen until the label stands
  still, reads it once more right before the tap, and taps; on iPhone through `tapConfirmed`, which clicks only
  on one picture that shows both: the label read again on it, still the only one, and the pointer measured on it
  inside the label's box (no margin: the click lands where the pointer is, not at the place asked for). Every frame
  from the first read to that picture must be the same size, or nothing is clicked (`text_moving`). A plain `tap`
  and `manina run` click as before. A coordinate tap can return `ok: true` with a `note` about
  unverified aim. Read the screen before retrying. A cancelled request clicks nothing. Refusals tap nothing: 422 with
  code `text_not_found`, `text_ambiguous` (more than one, also when a second one shows up in a last look),
  `text_moving` or `pointer_unseen`; 409 `busy` while a run or another command has the phone. Raw
  `POST /iphone/input` (`manina iphone input`) takes the iPhone the same way and gets the same 409. Each iPhone of
several is held on its own (`Device.id` is `iphone` for the first, `iphone:NAME` for another), so a command or a
run on one does not wait for one on another. `iphone:any` is refused here (`oneMeant` in `apps/server/src/phones.ts`):
a place on a picture is one phone's; only a run takes it. `wait` is the CLI
  reading `screen --text` again; `manina doctor` (`apps/cli/src/doctor.ts`) asks the
  server what is in the way. On an iPhone it names AssistiveTouch only when the status shows the phone turned
  away for a failed pointer check (`turnedAway`, read in `doctor.ts`), and a phone paired before whose pointer was
  hidden (`pointer_unseen`: nothing was turned away) as what to close on the screen; when the check runs and what it remembers is
  `verify`/`check` in `packages/core/src/device/iphone/phone.ts`. `doctor --phone iphone` (or `iphone:NAME` among several) limits its checks to that phone. Text recognition is optional for coordinate-based control; not being signed in to the Manina account fails doctor, as no task can run, though the direct commands work without it. A phone a task is driving shows as `busy` (the task and how to end it), not as a failure.
  `push FILE` (`apps/cli/src/push.ts`) puts a file from this computer onto the phone:
  on Android `adb push` into Download and a media scan; on iPhone the CLI serves the file once on the local
  network at an unguessable address and opens it in the phone's default browser, which saves it in Files (Safari: Downloads; Chrome: On My iPhone → Chrome).
- **The skill** in `skills/phone/`: one `SKILL.md` and what it links to under `references/`. It tells the agent
  how to use those commands, when to hand the task to `manina run` instead and how to plan what it hands over
  (`references/runs.md`: one specific goal per run, several runs for a bigger task, its own `--steps`, what to do
  when a run is not `done`), what each state of the phone means, when to stop and ask the person, and how to test
  with two phones (`references/two-phones.md`: act on one, `wait` on the other, a banner caught or found later).

## The skill's format

One folder serves both agents. It keeps to what both read:

- `SKILL.md` starts with frontmatter that has `name`, `description` and `metadata` and nothing else. `name` is the
  folder's name. (Claude Code takes more fields; Codex's documentation names the first two; the open format at
  agentskills.io limits `name` to 64 lower-case letters, digits and hyphens and `description` to 1024 characters,
  and allows `metadata`.) `metadata` is one line of JSON for OpenClaw and ClawHub: the skill needs the `manina`
  program, which `npm i -g manina` installs. See [Skill directories](#skill-directories).
- Other files are linked from `SKILL.md` with relative links, and read by the agent only when it follows one.

Read on 2026-12-02: Claude Code's skills at code.claude.com/docs/en/skills, Codex's at
learn.chatgpt.com/docs/build-skills, and agentskills.io/specification.

## How it gets to the agent

The skill's files are part of the program (`apps/cli/src/skill.ts` imports them as text), so the skill installed
is the one written for that version's commands.

| `manina skill install` | writes to |
|---|---|
| `claude` | `$CLAUDE_CONFIG_DIR/skills/phone/` when that is set, else `~/.claude/skills/phone/` and the same in each other Claude Code profile folder `~/.claude-*` (`~/.claude-work/skills/phone/`, ...) |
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

## Skill directories

The same folder is what the public skill directories list. None of them needs a file of its own:

| Directory | How the skill gets there |
|---|---|
| skills.sh | Lists a repository once someone installs from it with `npx skills add Manina-AI/manina` (the `skills` command finds `skills/phone/`); installs counted that way rank it. |
| SkillsMP | Finds `SKILL.md` files in public GitHub repositories on its own, from two stars up. Nothing to submit. |
| ClawHub | Published from the folder by the Manina account: `clawhub skill publish skills/phone --slug manina-phone --name "Manina phone use" --version <release> --categories automation,development`, again at each release. ClawHub releases what it hosts under MIT-0. It reads `metadata` for the program the skill needs. |
| Claude Marketplaces | Lists skills from skills.sh and GitHub, and plugin marketplaces from `.claude-plugin/marketplace.json` (see [claude-plugin.md](claude-plugin.md)). |

Each copies `skills/phone/` as it is, so a change to the skill reaches them as it reaches `manina skill install`:
skills.sh and SkillsMP from `main`, ClawHub at the next publish.

## Keeping it true

`apps/cli/test/skill.test.ts` fails when: the frontmatter has another field, `metadata` does not name `manina` as
the program the skill needs, or `name` is not the folder's; a file of the skill is not in the program, or a link in it goes nowhere; a `manina` command the skill shows is not
taken, as written, by this program's own argument parsing (each is run with a stand-in for the server, and has to
reach it without a usage error); `install` writes over a skill that is not Manina's, or `uninstall` takes out more
than it wrote (each run in a home of its own).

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

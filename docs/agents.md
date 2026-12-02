# Coding agents and the phone

A coding agent (Claude Code, Codex) can use the phone itself: it looks at the screen and decides, and `manina`
shows it the screen and does what it says. No model of Manina's is involved. Two things make that up:

- **The commands** `screen`, `tap`, `press`, `swipe`, `back`, `home`, `type`, `open` (`apps/cli/src/phone.ts`,
  `GET /phones/screen` and `POST /phones/act` in `apps/server/src/app.ts`, `packages/core/src/device/view.ts`).
  They call the `Device` and nothing else.
- **The skill** in `skills/phone/`: one `SKILL.md` and what it links to under `references/`. It tells the agent
  how to use those commands, what each state of the phone means, and when to stop and ask the person.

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
| `claude` | `~/.claude/skills/phone/` |
| `codex` | `~/.agents/skills/phone/` |
| neither named | both |
| `--to DIR` | `DIR/phone/` (a project's `.claude/skills` or `.agents/skills`) |

## Keeping it true

`apps/cli/test/skill.test.ts` fails when: the frontmatter has another field or `name` is not the folder's; a file
of the skill is not in the program, or a link in it goes nowhere; the skill names a `manina` command the usage
does not have.

What a test cannot tell is whether an agent does the right thing with it. After changing the skill, run it:

```sh
manina skill install --to /tmp/try/.claude/skills      # or .agents/skills for Codex
cd /tmp/try && claude -p "Open Settings on my phone and tell me which iOS version it runs" --allowedTools "Bash(manina:*)" Read Skill
```

and add what went wrong to `skills/phone/references/pitfalls.md` in words an agent can act on.

## Tried

On 2026-12-02, an iPhone 15 Pro Max (iOS 26.7.3, set to Chinese) from a Mac, no provider connected:

- Claude Code 2.1.322, the skill in the project's `.claude/skills`: asked for the iOS version, it loaded the
  skill, opened Settings > General > About, answered 26.7.3 and went Home. 15 turns, 65 s. Its first `open
  Settings` found nothing (the app is 设置) and a tap on the first search result opened a web search; the skill
  now says to use the phone's language.
- Codex 0.173.0, the skill in the project's `.agents/skills`, `-s workspace-write` with network access on: the
  same task, the same answer.

Not tried: an Android phone; an agent meeting a passcode screen; the skill installed in the personal directories
rather than a project's.

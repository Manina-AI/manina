# For agents

- Before changing how phones are driven, or anything in `native/`, read [docs/README.md](docs/README.md): it says
  which document covers what (the layout for phones and computers, the plan, the native programs, references).
- [CONTRIBUTING.md](CONTRIBUTING.md) is how to run, test and send a change. `bun run typecheck` and `bun test`
  must pass.
- A change that makes a line in `docs/` wrong changes that line too.
- The plan for the day, when there is one, is in `.agent/plans/` of the main checkout (`git worktree list` names
  it first): read the file named for today's date before starting. The folder is not committed. What the owner
  says to do the next day is written there, not in an issue.

## Reviews

A reviewer that reports everything it can think of makes the author fix all of it, and a change of 500 lines
becomes 5,000, most of them tests of cases nobody meets. So:

- A change is reviewed once. The fix of a finding is not sent back for another round: the author checks its
  own diff and merges.
- The reviewer gives at most five findings, the worst first, each as a scene: what someone does, what happens,
  what should happen. What has no such scene (a case that needs three unlikely things at once, a style, a
  "could") is left out, not listed as minor.
- The author fixes what a user would plainly meet, the simplest way, and says in the pull request in one line
  each which findings were left and why.
- A finding gets at most one test, and only when it is about behaviour a user sees. No test of a message's
  wording, of a case nobody met, or of how the code is written inside.
- If the fixes would make the change half as large again, stop and tell the owner instead of going on.
- Small changes (wording, a rename, one function, a fix found on the real phone and checked there) are not
  reviewed at all.

Whoever sends a change to a reviewer, or findings to an author, puts these rules in the brief itself: not every
agent reads this file.

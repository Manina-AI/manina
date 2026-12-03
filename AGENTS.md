# For agents

- Before changing how phones are driven, or anything in `native/`, read [docs/README.md](docs/README.md): it says
  which document covers what (the layout for phones and computers, the plan, the native programs, references).
- [CONTRIBUTING.md](CONTRIBUTING.md) is how to run, test and send a change. `bun run typecheck` and `bun test`
  must pass.
- A change that makes a line in `docs/` wrong changes that line too.
- The plan for the day, when there is one, is in `.agent/plans/` of the main checkout (`git worktree list` names
  it first): read the file named for today's date before starting. The folder is not committed. What the owner
  says to do the next day is written there, not in an issue.

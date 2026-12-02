# Docs

What a person or an agent working on Manina reads before changing it. Everything of that kind is here, and only
here: the README is for people who use Manina, and [CONTRIBUTING.md](../CONTRIBUTING.md) is how to run, test and
send a change.

| Read | When |
|---|---|
| [phones.md](phones.md) | Anything about which phones are driven from which computers: how the code is laid out for it, what works today, and the plan for what does not. |
| [native-programs.md](native-programs.md) | Writing or changing a native program (`native/`): exactly what each one reads and writes. This is what a helper for another operating system has to speak. |
| [agents.md](agents.md) | The commands a coding agent drives the phone with, or the skill in `skills/` that tells it how. |
| [references.md](references.md) | Looking for prior work: the open-source projects and vendor documents the plan rests on, with what each one is good for and its licence. |

## Keeping these true

- A change that makes a line here wrong changes the line in the same pull request.
- [phones.md](phones.md) says for each claim whether it was tried on a real device or only read about. Keep that
  distinction: move a line from "read" to "tried" only after trying it, and say on what.
- A new document goes in this directory and gets a row in the table above.

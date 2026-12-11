# The Claude Code plugin

`skills/` is a Claude Code plugin as well as the folder `manina skill install` copies from. The plugin holds the
`phone` skill and nothing else (no MCP server, hooks or commands), so it does the same as `manina skill install
claude`, but Claude Code installs and updates it. The command line has an MCP server of its own, `manina mcp`, added
with `claude mcp add` rather than through the plugin ([mcp.md](mcp.md)).

## Install

```sh
/plugin install manina --marketplace Manina-AI/manina
```

or, on an older Claude Code, `/plugin marketplace add Manina-AI/manina` and then `/plugin install manina@manina-ai`.
The skill runs the `manina` command line, which the plugin does not install: see the [README](../README.md#install).
Use either the plugin or `manina skill install claude`, not both, or Claude Code sees the skill twice.

## Files

| File | What it is |
|---|---|
| `.claude-plugin/marketplace.json` | this repository as a marketplace named `manina-ai` with one plugin, `manina`, from `./skills` (the name `manina` is taken by the ESP32 iPhone Agent's marketplace) |
| `skills/.claude-plugin/plugin.json` | the plugin's manifest: name, version, description, links the directory lists |
| `skills/README.md` | the listing's description in Anthropic's directory: what the plugin runs, sends and fetches |
| `skills/.claude-plugin/icon.png` | the listing's icon (a copy of `assets/logo.png`), where the directory looks for it |

## Versions and updates

The manifest's `version` is the release's: set it with every `package.json` (`apps/cli/test/plugin.test.ts`
checks). Claude Code updates a plugin from a marketplace when that version changes, so a change to the skill
reaches plugin users at the next release, not at each commit. A new npm or install.sh release updates the command
line; the plugin changes only when this repository's manifest does.

## Anthropic's directory

The plugin is submitted from https://claude.ai/directory/manage with a paid claude.ai account, from the repository
`Manina-AI/manina`, plugin folder `skills`, following `main`. Before submitting or after changing the manifest:

```sh
claude plugin validate ./skills --strict
claude plugin validate .claude-plugin/marketplace.json
```

then **Validate** in the portal. Each new commit on `main` is scanned again before the directory serves it.

The portal's checks are stricter than `claude plugin validate`: give it the `skills` folder, not the repository
root (the root holds code, `AGENTS.md` and `package.json` files, which only verified organizations may ship), and
keep download-and-run lines such as `curl … | sh` out of `skills/README.md` (they are shown to reviewers and users as
an install-time risk; link to the README's install section instead).

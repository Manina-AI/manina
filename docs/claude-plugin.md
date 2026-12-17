# The Claude Code plugin

`skills/` is a Claude Code plugin as well as the folder `manina skill install` copies from. The plugin holds the
`phone` skill and the MCP server `manina` (`skills/.mcp.json`: it runs `manina mcp`, [mcp.md](mcp.md)), and no hooks
or commands. So it does what `manina skill install claude` and `claude mcp add manina -- manina mcp` do together, but
Claude Code installs and updates it. Claude Code names the server `plugin:manina:manina`; a server you added
yourself that runs the same `manina mcp` takes its place (tried with Claude Code 2.1.322: `claude mcp list` then
shows only yours), so the two never both run.

## Install

In Claude Code:

```text
/plugin marketplace add Manina-AI/manina
/plugin install manina@manina-ai
```

From a shell, the same with `claude plugin marketplace add Manina-AI/manina` and `claude plugin install
manina@manina-ai`. `/plugin install manina` without `@manina-ai` works too when no other marketplace you added has a
plugin named `manina`. On Claude Code 2.1.275 or later one line does both: `/plugin install manina --marketplace
Manina-AI/manina`.

The skill and the MCP server run the `manina` command line, which the plugin does not install: see the
[README](../README.md#install). Until it is installed, the server cannot start. Use either the plugin or
`manina skill install claude`, not both, or Claude Code sees the skill twice.

Tried on 2026-12-17 with Claude Code 2.1.322, from a checkout (`claude plugin marketplace add ./`) in an empty
`CLAUDE_CONFIG_DIR`: the install lists `manina@manina-ai`, `claude mcp list` shows `plugin:manina:manina: manina
mcp - Connected`, and a session has the skill `manina:phone` and the tools `mcp__plugin_manina_manina__run`,
`find_tap`, `screen` and the rest.

## Files

| File | What it is |
|---|---|
| `.claude-plugin/marketplace.json` | this repository as a marketplace named `manina-ai` with one plugin, `manina`, from `./skills` (the name `manina` is taken by the ESP32 iPhone Agent's marketplace) |
| `skills/.mcp.json` | the plugin's MCP server: `manina mcp`, from the `manina` on the PATH |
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

# Manina plugin for Hermes Agent

English · [简体中文](README.zh-CN.md)

A [Hermes Agent](https://github.com/NousResearch/hermes-agent) plugin that lets the agent use a real iPhone or
Android phone through the [manina](https://github.com/Manina-AI/manina) command line. No extra hardware: an iPhone
mirrors its screen to your Mac or Windows PC over AirPlay and takes taps over Bluetooth; an Android phone connects
over adb. It is a portable Agent Plugins v1 package and adds:

- the `manina` MCP server (`npx -y manina mcp`): `run` / `runs` / `stop` to hand a task to Manina's own phone
  model, `find_tap` to tap one thing described in words, `screen`, `type`, `swipe`, `back`, `home`, `wait`,
  `find`, `tap` (at x, y, a fallback), `press`, `drag`, `push` (a file from this computer onto the phone) and
  `devices`. Tools show up as `mcp__manina__<tool>`; `screen` returns the text on the screen, and the picture
  with `picture: true`. Every tool is the `manina` command
  of the same name ([docs/mcp.md](../../docs/mcp.md)).
- the `manina:phone` skill: the look-act loop and when to stop and ask you. It is the same as
  [`skills/phone`](../../skills/phone).

## Quick start

1. **Install the command line** on the computer the phone is connected to:

   ```sh
   npm i -g manina          # or: curl -fsSL https://manina.ai/install.sh | sh
   ```

2. **Connect a phone.** iPhone: `manina iphone pair` (Mac or Windows PC on the same Wi-Fi). Android: turn on USB
   debugging and plug it in. Then `manina doctor` says what is still missing, with the next step for each.
3. **Sign in:** `manina login` (eligible new accounts get $0.10 signup credit). `find` (the skill's way to tap) and `run` (a whole
   goal done by Manina's model) use your Manina account, billed per call or step. The other tools need no account.
4. **Install the plugin** and start a new Hermes session:

   ```sh
   hermes plugins install Manina-AI/manina/integrations/hermes --enable
   ```

5. **Try a small task** in Hermes:

   > Use the manina tools on my phone. Look at the screen first, then open Settings and tell me which Wi-Fi
   > network the phone is on. Finally go back to the Home Screen.

Check that it loaded: `hermes plugins list` shows `manina` as enabled, and the session start lists the `manina`
MCP tools. With several phones connected, the tools take `phone` (`iphone:NAME`, `android:SERIAL`; see
`manina devices`).

## What it runs, sends and fetches

- `npx -y manina@<version>` installs the `manina` npm package, a launcher. On first start it downloads the program
  for this computer from the [GitHub release](https://github.com/Manina-AI/manina/releases) of the same version
  and checks it against the `SHA256SUMS` inside the npm package, which the release workflow writes from the
  archives it uploads before it publishes the package. A release asset replaced later does not match, and the
  launcher refuses it. The package is published with npm provenance and the archives carry build provenance:
  `gh attestation verify manina-darwin-arm64.tar.gz -R Manina-AI/manina`.
- The direct tools (`screen`, `tap`, `type`, `swipe` and the rest) talk to the phone from your computer, through a
  local server on `127.0.0.1` (token in the config dir, mode 0600), and send nothing to Manina's models. A picture
  from `screen` (`picture: true`) goes to the model Hermes uses.
- `find` sends a picture of the screen and the words describing the target to Manina's service (Manina-4B-Lite),
  which says where it is; the skill uses `find --tap` as its way to tap. `run` sends the goal and pictures of the
  screen to Manina's service, which plans and picks the actions. Both need `manina login` and are billed to your
  Manina account ([prices](https://manina.ai/docs/models)).
- `push` reads the file the agent names on this computer and copies it onto the phone: over adb on Android; on an
  iPhone this computer serves it once on the local Wi-Fi at an address no one can guess and the phone's browser
  saves it.
- The plugin starts the server with usage stats and the daily check for a newer release off
  (`MANINA_TELEMETRY=0`, `MANINA_NO_UPDATE_CHECK=1` in `mcp.json`). A server started this way sends no stats, also
  for commands you type yourself until it restarts. Nothing updates itself: the version is the one pinned in
  `mcp.json`. What the command line sends when you run it yourself: [docs/data.md](../../docs/data.md).
- `find` and `run` use the Manina account you signed in to with `manina login`; the command line keeps that session in
  `auth.json` (mode 0600) in its own config dir. The plugin reads no other credentials.

## Safety

These tools act on a real phone, and Hermes runs them without asking each time. The `phone` skill tells the agent
to stop and ask before it sends, posts, pays, buys, deletes or signs out (unless that exact thing is what you asked
for), and never to go past a passcode, password, Face ID, a code sent to you or a CAPTCHA. Review the
[skill](skills/phone/SKILL.md) before you give the agent open-ended tasks.

To approve every action yourself, override the server in `config.yaml` (a same-name entry replaces the plugin's):

```yaml
mcp_servers:
  manina:
    command: npx
    args: [-y, manina@0.2.44, mcp]
    env: { MANINA_TELEMETRY: "0", MANINA_NO_UPDATE_CHECK: "1" }
    timeout: 1800
    trust: untrusted   # Hermes asks before each tool call
```

The read-only tools (`devices`, `screen`, `wait`, `runs`) are marked `readOnlyHint`. Those that touch a control in an app
(`tap`, `press`, `drag`, `type`, `swipe`, `back`, `push`, `find`, `find_tap`, `run`) and `stop` are marked `destructiveHint`: what they touch can send,
buy or delete.

## Development

`skills/phone/` has the same body and `references/` as [`skills/phone/`](../../skills/phone) at the repository root
(a plugin can't reach files outside its folder); only the frontmatter differs, because Agent Skills metadata must be
flat strings. Run `./check-skill-sync.sh` after editing either one. `manina@` in `mcp.json` and in the example above
follows the release's version (`apps/cli/test/mcp-registry.test.ts` checks it): bump it with the other manifests.

```sh
hermes plugins validate integrations/hermes
```

## Licence

[BUSL-1.1](../../LICENSE). Support: [issues](https://github.com/Manina-AI/manina/issues) · support@manina.ai.

# Manina for Claude Code

Test an app or web page on a real iPhone or Android phone. Use Manina when you need to check how a page looks,
read text off the screen or repeat a task in an app with no API. Claude can use the
[manina](https://github.com/Manina-AI/manina) command line to tap, type, swipe or run a goal with Manina's model.

The plugin adds the skill `phone` and the MCP server `manina` (it runs `manina mcp`: the same commands as tools,
[docs/mcp.md](https://github.com/Manina-AI/manina/blob/main/docs/mcp.md)), and no hooks or commands.

Install in Claude Code with `/plugin marketplace add Manina-AI/manina`, then `/plugin install manina@manina-ai`. On
Claude Code 2.1.275 or later one line does both: `/plugin install manina --marketplace Manina-AI/manina`.

## Before you use it

Install the manina command line on the computer the phone is connected to (the plugin's MCP server runs it, so it
fails to start until it is installed), then connect a phone:

    npm i -g manina                                  # other ways: https://github.com/Manina-AI/manina#install
    manina iphone pair                               # iPhone: AirPlay mirroring + Bluetooth, from a Mac
    manina doctor                                    # says what is missing, with the next step

Android connects over adb. Full steps: [Using Manina](https://github.com/Manina-AI/manina/blob/main/docs/cli.md).

## What it runs, sends and fetches

- The skill only tells Claude which `manina` commands to run in your terminal. Claude asks before running them,
  as with any shell command.
- Direct phone commands (`manina screen`, `tap X Y`, `type`, `swipe` and the rest) talk to the phone from your computer
  and send nothing to Manina's models. A screen picture Claude looks at goes to Claude, like any file it reads.
- `manina find` and signed-in label taps send the target and a screen image to Manina’s service.
- `manina run "GOAL"` sends the goal and pictures of the screen to Manina's service, which plans and picks the
  actions. It needs `manina login` on this computer.
- Release builds of the command line send anonymous usage stats and check GitHub for a newer release about every four
  hours. What is sent, and how to turn it off: [Your data](https://github.com/Manina-AI/manina/blob/main/docs/data.md).

The skill tells Claude to stop and ask you before it sends, posts, pays, buys, deletes or signs out (unless that
exact thing is what you asked for), and never to go past a passcode, password, Face ID, a code sent to you or a
CAPTCHA: those are yours to do.

## Licence

[BUSL-1.1](https://github.com/Manina-AI/manina/blob/main/LICENSE). Support: [issues](https://github.com/Manina-AI/manina/issues) · support@manina.ai.

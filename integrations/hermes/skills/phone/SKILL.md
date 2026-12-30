---
name: phone
description: Test an app or web page on a real iPhone or Android phone. Use Manina when you need to check the layout, read a message off the screen or tap through an app with no API. The manina CLI can open apps, type and swipe on a connected phone.
license: BUSL-1.1
compatibility: Needs the manina command line (npm i -g manina, or npx -y manina) on the computer the phone is connected to; an iPhone pairs from a Mac or Windows PC with manina iphone pair, an Android phone connects over adb.
metadata:
  homepage: https://manina.ai/?ref=skill
---

# Using a phone

Check [When to stop](#when-to-stop) before the first tap.

## Before anything

```sh
manina doctor
```

It checks the server, Bluetooth, mirroring, text reading and the account, and gives the next step for each
failure. Anything left over: [references/iphone.md](references/iphone.md), [references/android.md](references/android.md).
When manina says a newer version is out (a line on stderr, `update` in `--json`, the end of an MCP result), tell the
person right away, with the command it gives: older versions lack fixes for driving the phone. Run it only with
their OK; after it, restart the Manina MCP server if you use one.
With several phones, name one: `--phone iphone:NAME`, `android:SERIAL`, `simulator:UDID` (see `manina devices`;
`--phone iphone` is the only iPhone). Two at once: [references/two-phones.md](references/two-phones.md).

## Sign in first

If `manina doctor` says the account is signed out, stop. Ask the person to run `manina login` and end your turn.
The same when a command ends with "nobody is signed in to Manina" (`login` in `--json`). Wait for them to sign in. If they decline, leave the phone as it is.

## How to work

Do the phone's steps through Manina's model (Manina-4B-Lite): `manina run "GOAL"` for a task, `manina find "WHAT" --tap`
for one tap. Plan the route yourself and start with `manina run "GOAL" --steps -`: Manina's model decides and does
each step, including opening the app. Both answers (and `type`'s) end with the text on the screen after them and
the file of its picture, so you need no `manina screen` after them, and never need to work out where to tap.

1. **Plan.** Settle what the person means (which app, which name, what counts as done), then
   write the steps, one per line, from where the phone is now (`manina home` first when they start on the Home
   Screen). Put the end state in the goal. Read [references/runs.md](references/runs.md) before a first run.
   - Start the run with `Open Settings` (just the app name), even if the icon is out of sight. Let Manina find it.
   - Focus the field in a separate step. Write exactly `type "TEXT"` on its own line, e.g. `type "测试 manina"`.
   - Before the first run of a session, look once with `manina screen --text`: a passcode pad or a black screen
     means the phone is locked. Stop and ask the person to unlock it.
2. **Hand the steps to Manina**:

   ```sh
   manina home
   manina run "Show the iOS version in Settings" --steps - --json <<'EOF'
   Open Settings
   Tap General
   Tap About
   EOF
   ```

   A run can take minutes, longer than a shell call's default limit (Claude Code cuts one at 2 minutes). Give the
   call a 10-minute timeout (Claude Code: `timeout: 600000`) or run it in the background. Cut off, the run goes on
   and holds the phone: `manina runs` shows it while it goes, `manina history show latest` how it ended.

   Manina's model looks at the screen, decides and does each step, and checks the end. One app or outcome per
   run; carry values from one run to the next yourself. A long task is several milestone runs (open the app and
   find a city, open its forecast, read the temperature), each ended on a screen you check before the next one.
3. **Read the end in run's answer**: it ends with the text on the screen (`screen` in `--json`) and the file of
   its picture (`picture`). Open that file only when text cannot tell (an icon, a switch's state). Not done: write new
   steps from where the phone is and run again, or tap one thing with `manina find "WHAT" --tap`. If an app resumed on a subpage, check the heading and navigate from there.
   Do not repeat the same steps. After a typing failure, check what landed and enter only missing text.
   A value on a slider goes in the goal or a step too (`Set the Brightness slider to about 40%`): the model moves
   sliders. Use `find --tap` for a single target, even when the picture shows its position.
4. **Only the goal**, when you cannot know the route (an app you have never seen): `manina run "GOAL"` lets
   Manina plan it too. To stop a run you started: `manina stop` (`--run ID` when several are going on).

Go step by step yourself (below) for the parts where you must read things off the screen and judge what you see,
or be careful (anything near [When to stop](#when-to-stop)). Even then, each tap goes through the model.

## Step by step

1. **Look**, only when the last `run`, `find --tap` or `type` answer did not already show the screen: `manina screen
   /tmp/phone.jpg --text` writes the picture and prints its text. Open the picture for a new screen, an icon
   without a label, a switch's state, or when two pieces could be your target. OCR misreads small text: trust the
   picture. It prints the text only; `--places` adds where each piece is, for reading the layout, not for tapping.
2. **Do one thing.** To tap something, use `find --tap` (see [Tapping](#tapping)): its answer ends with the
   screen's text after the tap, so you see what it opened without another `screen`.

   | Command | |
   |---|---|
   | `manina find "WHAT" --tap` | **the way to tap.** Manina-4B-Lite finds the one thing WHAT describes on the screen now and taps it, then prints the screen's text |
   | `manina run "GOAL" --steps -` | several steps (tap, type, scroll, go back) in one call, each done by the model |
   | `manina tap --text "Label"` | May fall back to local text matching. Agents use `find --tap` to require the model. |
   | `manina press X Y --for 800` | a long press (milliseconds) |
   | `manina drag X Y TO_X TO_Y` | fallback, iPhone only (a slider's value goes to `run` first). Press, move, let go: a slider, a floating button (`--hold 800` first for icons, rows). Use `--slider` for a system slider, `--scroll` for a picker wheel or inner scrollable list (no snap-back/retry, paced with end brake) |
   | `manina storyboard --steps steps.json` | one replay picture of the steps, from screenshots you kept ([below](#step-replay-storyboard-on-by-default)); no phone needed |
   | `manina swipe up` | moves the content up, showing what is below; `down`, `left`, `right` |
   | `manina type "text"` | into the field that has the keyboard: tap the field and see the keyboard first. On iPhone a newline at the end presses Return and can send the message. From a Mac, emoji and line breaks inside the text go in through the Mac's clipboard by themselves (same Apple ID); from Windows every newline presses Return and emoji are refused, so keep drafts on one line there. In ordinary shell quotes, `\n` types the two characters. `manina type -- "--x"` for text starting with `--`. If it fails, check the field and keyboard before retrying only the missing text; if it says `not confirmed`, look at the field and correct it if it is not the text. Never tap keys one by one |
   | `manina paste "text"` | iPhone from a Mac, when `type` fails on a character it cannot find: paste only the part `type` did not put in (look at the field first), or clear the field and paste all of it. The text goes on the Mac's clipboard, and after 6 s Cmd+V pastes it into the field that has the keyboard (iOS's Allow Paste is tapped for you), read back as `type` is; the Mac's clipboard is then put back. Needs the same Apple ID on both. Never tap the app's own Paste instead: what the clipboard holds is unknown |
   | `manina back`, `manina home` | |
   | `manina wait "Text"` | until Text is on the screen (`--gone`: until it is not), 10 s unless `--timeout 30` |

3. **Look again**, or `wait` for what should appear. Never assume it worked. A place is only good for the
   picture it came from.

### Tapping

Describe what to tap and let `find` tap it:

```sh
manina find "the search field at the top" --tap
manina find "the blue Continue button" --tap
```

Manina-4B-Lite finds the target on the current screen. Describe its label, kind and position when there
are several matches. If the target is missing, check the page and use `run` to reach it. If a tap
misses, check what changed before refining the description. Never turn a screenshot, OCR result or a prior
step's position into a tap. If the model is unavailable, stop and tell the person.

To open an app, give `run` the step `Open Settings` or the corresponding app name. Check which page
resumed before continuing. A refusal exits with code 1 and says what to do next on stderr. Use `--json`
for a structured answer.

**Put a file on the phone** (a photo, PDF or document the task needs there): `manina push FILE`. On Android
it lands in Download. On iPhone the computer serves it once on the local Wi-Fi and the phone's default browser
(Safari or Chrome) saves it in Files (Safari: Downloads; Chrome: On My iPhone → Chrome): the phone and the computer must be on the same Wi-Fi (on Windows the firewall must
allow manina on private networks). It is done when the phone has fetched all of it. An app that asks for a picture
or a video (a profile photo, a post) shows Photos, not Files: after the push, save it there with
`manina run "In the Files app, find the file NAME, open it, tap the share button and save it to Photos"`. On a Simulator a photo or a
video goes into Photos; for another file, ask the person to drag it onto the Simulator's window.

**Copy a file back to a Mac** only when the person has selected one file, its sharing app and the USB iPhone
that already trusts this Mac. Use `manina receive NAME --usb UDID --app BUNDLE --into DIR --json` with the exact
filename in the app's shared Documents root, the app's bundle ID and a private local folder. Ask for missing
details. Never search Photos or other apps. Keep the original. Use `--sha256 HEX` when the source digest is known.

Before your first task on an iPhone, read [references/pitfalls.md](references/pitfalls.md): what has gone
wrong before.

## Step replay storyboard (on by default)

For any task of 2 or more steps, save each step's screenshot and its action (`tap` with `x`/`y`, `drag` with `x`/`y`/`toX`/`toY`, `stop`, or `done`) into a small JSON manifest, then build and show **one** side-by-side replay image at the end (it auto-selects English or Chinese labels from your titles/notes; pass `--lang en` or `--lang zh` to force one). Do **not** paste multiple tall vertical phone screenshots one per line. Skip the storyboard only when the user asks to turn it off (e.g. "no storyboard", "skip storyboard", "不要拼图").

Keep the pictures as you go: each `run`, `find --tap` and `type` answer names the file of the screen after it
(`picture`), so the storyboard needs no extra `manina screen` and no tapping by hand: a step done by `run` or
`find --tap` is an `info` step with its note (the last one `done`); `x`/`y` are only for a tap you made at a place
yourself. Then:

```sh
cat > steps.json <<'EOF'
{"title": "Turn on Dark Mode", "steps": [
  {"image": "step1.png", "title": "Settings", "note": "Tap Display & Brightness", "action": "tap", "x": 360, "y": 980},
  {"image": "step2.png", "title": "Dark", "action": "done"}
]}
EOF
manina storyboard --steps steps.json --out replay.png
```

When every step was done by runs, `manina storyboard --runs 3 --out replay.png` builds it from the last 3 runs
alone (any number), with each step's screen and tap kept by Manina: no manifest.

Image paths are from the folder `steps.json` is in. Without `rsvg-convert` on the computer it writes `replay.svg`
instead and says so: show that.

## When to stop

Stop and ask the person, saying what is on the screen, before you:

- **send, post, publish, pay, buy, order, delete, remove, unsubscribe or sign out**, unless that exact thing is
  what they asked for. For a draft, leave it in the field without pressing Return or Send. Submitting an order is
  separate from paying: when the person explicitly asks to submit/place an order (even if they also say "don't
  pay"), proceed to the submit step and stop only at the actual payment / checkout-confirm / prescription screen.
- give an app a permission the task does not need, or change a setting that was not the task. A system permission
  the task itself needs (photo access to upload an avatar, the camera to scan a code) is no reason to stop or to
  warn the person ahead of time: let the run (or `find --tap`) tap Allow, and ask the person only when it ends
  `needs you` with failure code `needs_person` because iOS did not take the tap on the alert.
- go on past **a passcode, a password, Face ID, a code sent by SMS or email, or a CAPTCHA**. Those are theirs to
  do. Never type a passcode or password, even one you have seen.

A run that ends `needs you` with failure code `final_step` met Manina's safety stop (a step that pays, places an
order or deletes): say which step to the person. When they want runs to do such steps, `--no-safety` on the run lets
it through, and `manina safety off` for every run; use either only on their word.

Also stop when the same action has not changed the screen twice (say what you see instead of a third try), when
another run or command is using the phone, when a command says the iPhone is not connected over Bluetooth or not
mirroring (only the person can fix that: ask them, then run `manina wait --ready`, which waits until the phone can
be used, instead of trying the command again), or when the
screen shows private content unrelated to the task (leave it out of your reply).

When done, say what you did and what the screen showed at the end, and leave the phone on its Home Screen (skip `home` if already there) unless
the person wants it left where it is. When the person says something went wrong while you drove the phone or in a
run, suggest `manina feedback "what went wrong"`: it shows what it sends and sends only on their Enter, with no
account (send it for them only when they say so). Or they can open an issue at https://github.com/Manina-AI/manina/issues.

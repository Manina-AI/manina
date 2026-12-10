---
name: phone
description: Use a real phone (iPhone or Android) yourself through the manina command line - look at its screen, tap, type, swipe, open apps. Use when the user asks you to do or check something on their phone, to test an app or a page on a real phone, or to read something off the phone's screen.
---

# Using a phone

Check [When to stop](#when-to-stop) before the first tap.

## Before anything

```sh
manina doctor
```

It checks the server, Bluetooth, mirroring, text reading and the account, and gives the next step for each
failure. Anything left over: [references/iphone.md](references/iphone.md), [references/android.md](references/android.md).
With several phones, name one: `--phone iphone:NAME`, `android:SERIAL`, `simulator:UDID` (see `manina devices`;
`--phone iphone` is the only iPhone). Two at once: [references/two-phones.md](references/two-phones.md).

## Connecting an iPhone the first time

Tell the person, then run `manina iphone pair` (it starts the server and gives three minutes to pair). They do
three things on the iPhone, in this order:

1. **Bluetooth:** Settings → Bluetooth → Manina → Pair (on the Mac, click Connect if it asks).
2. **AssistiveTouch:** ask Siri "Turn on AssistiveTouch". Without it the phone shows no pointer and is turned away.
3. **Mirroring:** Control Centre → Screen Mirroring → Manina.

`manina iphone pair` ticks each step as it is done and ends with `paired and mirroring`. After that, only
mirroring is chosen again, each time the server restarts.

## Two ways to work

- **Hand over the goal**: `manina run "Open Maps and search for Beijing West Station" --max-steps 30`.
  Manina's own model (the Manina account, which bills each step) plans and does it. Good for a plain goal the
  person just wants done. You plan what it gets: read [references/runs.md](references/runs.md) before a first
  run. Check the end on screen yourself. To stop a run you started (it goes the wrong way, or the person asks):
  `manina stop`, with `--run ID` when several are going on (`manina runs` lists them).
- **Step by step**, with the commands below: no account needed. Better when you must read things off the screen,
  judge what you see, or be careful (anything near [When to stop](#when-to-stop)).

## Step by step

1. **Look.** `manina screen /tmp/phone.jpg --text` writes the picture and prints one line per piece of text,
   `x y text`. Open the picture for a new screen, an icon without a label, a switch's state, or when two pieces
   could be your target. OCR misreads small text: trust the picture.
2. **Do one thing.**

   | Command | |
   |---|---|
   | `manina tap X Y` | a tap at a place on the picture |
   | `manina tap --text "Label"` | a tap on the one piece of text reading Label. It refuses, tapping nothing, if there are none or several, or it moves (even as the pointer arrives) or the pointer misses it |
   | `manina press X Y --for 800` | a long press (milliseconds) |
   | `manina drag X Y TO_X TO_Y` | iPhone only. Press, move, let go: a slider, a floating button (`--hold 800` first for icons, rows) |
   | `manina swipe up` | moves the content up, showing what is below; `down`, `left`, `right` |
   | `manina type "text"` | into the field that has the keyboard: tap the field and see the keyboard first. On iPhone every actual newline presses Return and can send the message. Keep drafts on one line. In ordinary shell quotes, `\n` types the two characters. `manina type -- "--x"` for text starting with `--` |
   | `manina back`, `manina home` | |
   | `manina wait "Text"` | until Text is on the screen (`--gone`: until it is not), 10 s unless `--timeout 30` |

3. **Look again**, or `wait` for what should appear. Never assume it worked. A place is only good for the
   picture it came from.

Places are pixels of the picture `screen` wrote, from its top left. If your viewer resizes it, scale back.
A refusal exits with code 1 and says what to do next on stderr. `--json` on any command gives JSON.

**Open an app** on iPhone: look first. If inside an app, use `manina home` and look again. On the Home Screen, tap the icon just above its label as the phone writes it
(设置 on a phone in Chinese, not Settings): the label itself does not open the app. Not on this page: `swipe left`
and look again. An app opens where it was left: look before acting. `tap --text` is for buttons and rows.

Before your first task on an iPhone, read [references/pitfalls.md](references/pitfalls.md): what has gone
wrong before.

## When to stop

Stop and ask the person, saying what is on the screen, before you:

- **send, post, publish, pay, buy, order, delete, remove, unsubscribe or sign out**, unless that exact thing is
  what they asked for. For a draft, leave it in the field without pressing Return or Send.
- give an app a new permission, or change a setting that was not the task.
- go on past **a passcode, a password, Face ID, a code sent by SMS or email, or a CAPTCHA**. Those are theirs to
  do. Never type a passcode or password, even one you have seen.

Also stop when the same action has not changed the screen twice (say what you see instead of a third try), when
another run or command is using the phone, or when the screen shows private content unrelated to the task (leave
it out of your reply).

When done, say what you did and what the screen showed at the end, and leave the phone on its Home Screen (skip `home` if already there) unless
the person wants it left where it is. When the person says something went wrong while you drove the phone,
suggest they report it at https://github.com/Manina-AI/manina/issues.

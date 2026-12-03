---
name: phone
description: Use a real phone (iPhone or Android) yourself through the manina command line - look at its screen, tap, type, swipe, open apps. Use when the user asks you to do or check something on their phone, to test an app or a page on a real phone, or to read something off the phone's screen.
---

# Using a phone

You drive the phone the way a person does: look at the screen, do one thing, look again. `manina` gives you the
picture and does the thing; you decide. No other model is involved, and nothing here needs a key or an account.

The phone is someone's real phone, with their messages, money and accounts on it. Read
[When to stop](#when-to-stop) before the first tap.

## Before anything

```sh
manina devices --json
```

- An Android phone must say `device`. `unauthorized`: ask the person to unlock it and tap Allow.
- An iPhone must say `device`. `not connected` or `not mirroring`: read [references/iphone.md](references/iphone.md).
- No `manina`, or a command below is unknown: this manina is older than these commands. `manina help` lists the
  ones it has.

With one phone, `--phone` can be left out. If more than one phone is listed, the first look names the one to use,
as `devices` lists it (`iphone`, or `android:SERIAL`):

```sh
manina screen /tmp/phone.jpg --text --json --phone iphone
```

and every command after it takes `--phone` with the `data.phone` that `screen` gave back, so a place seen on one
phone is never tapped on another.

## The loop

1. **Look.** `manina screen FILE --text --json` writes a picture to FILE and prints
   `{"status":"ok","data":{"file":…,"phone":…,"width":…,"height":…,"text":[{"text":…,"x":…,"y":…},…]}}`:
   `data.file` is the picture, `data.phone` the phone it shows, and `data.text` every piece of text on the screen
   with its middle `x`,`y`. Open `data.file` and look at it. The text list is quick and exact for what is
   written; icons, switches and layout are only in the picture.
2. **Do one thing.**

   | Command | |
   |---|---|
   | `manina tap X Y` | a tap |
   | `manina press X Y --for 800` | a long press (milliseconds) |
   | `manina swipe up` | moves the content up, showing what is below; `down`, `left`, `right` |
   | `manina type "text"` | into the field that has the keyboard. Tap the field first. Chinese works |
   | `manina open 设置` | an app, by the name under its icon **as this phone shows it**: 设置 on a phone set to Chinese, Settings on one set to English. Look at the screen's language first. On an iPhone it taps only an app Spotlight lists, with its icon, under exactly that name |
   | `manina back`, `manina home` | |

   A refusal exits with code 1, its reason on stderr, or with `--json` as `{"status":"error","error":"…"}` (and
   `{"status":"ok",…}` when done). Read the reason: it says what was wrong.
3. **Look again.** Never assume it worked: take a new `screen` and check that it shows what you meant. A place
   is only good for the picture it came from.

**Places are pixels of the picture `screen` wrote**, from its top left corner, within `width` x `height`. If your
viewer shows the picture at another size, scale back to those numbers before you tap. Prefer the `x`,`y` from
`--text` when the thing has text on it.

## Getting around

- Start a task from a known place: `manina home`, then `manina open APP`.
- An app opens where it was left, not on its first page. Look before you act.
- Something not on the screen: `swipe up` and look again, a few times, before deciding it is not there.
- A text field: tap it, look (the keyboard should be up), then `type`.
- When `open` fails, its error says whether it tapped:
  - *was not opened … Nothing was tapped*: it could not be sure which app is meant. The error names the apps the
    search shows (on an iPhone, `"Settings" was not opened: the apps Spotlight shows are "设置". Nothing was
    tapped`), and the search is left open. If one of those is the app you meant, `open` it by that name. Do not
    tap the first result instead: it may be a web search, an app's shortcut (New Note, Directions) or another app.
  - *Nothing was typed or tapped*: the search did not come up empty, so nothing was typed (`open` never sends a
    key that deletes text); what came up was closed with Esc. Look at the screen.
  - *was tapped once on its icon … but the app was not seen to open* (or *may not have arrived*): it tapped once,
    and the screen after was still the search, the Home Screen, kept changing, or could not be read. Look before
    anything else, and do not `open` again: the app may have opened late.

Phone-specific ways (Control Centre, the app switcher, what `back` is): [references/iphone.md](references/iphone.md),
[references/android.md](references/android.md). Things that have gone wrong before:
[references/pitfalls.md](references/pitfalls.md).

## When to stop

Stop and ask the person, saying what is on the screen, before you:

- **send, post, publish, pay, buy, order, delete, remove, unsubscribe or sign out**, unless that exact thing is
  what they asked for. A draft typed into a field is fine; the button that sends it is not.
- give an app a new permission, or change a setting that was not the task.
- go on past **a passcode, a password, Face ID, a code sent by SMS or email, or a CAPTCHA**. Those are theirs to
  do. Never type a passcode or password, even one you have seen.

Also stop when:

- the same action has not changed the screen twice. Say what you see instead of trying a third time.
- a command is refused because *another manina run is using this phone*: something else is driving it.
- the screen shows something private that has nothing to do with the task. Go back; do not read it out.

When you are done, say what you did and what the screen showed at the end, and leave the phone on its Home Screen
unless the person wants it left where it is.

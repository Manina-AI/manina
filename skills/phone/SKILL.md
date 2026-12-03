---
name: phone
description: Use a real phone (iPhone or Android) yourself through the manina command line - look at its screen, tap, type, swipe, open apps. Use when the user asks you to do or check something on their phone, to test an app or a page on a real phone, or to read something off the phone's screen.
---

# Using a phone

The direct commands need no Manina account or model. Check [When to stop](#when-to-stop) before the first tap.

## Before anything

```sh
manina devices --json
```

- An Android phone must say `device`. `unauthorized`: ask the person to unlock it and tap Allow.
- An iPhone must say `device`. `not connected` or `not mirroring`: read [references/iphone.md](references/iphone.md).
- If a command is unknown, `manina help` lists the commands in this installation.

With several phones, select the one the user meant (`iphone` or `android:SERIAL`) on the first screenshot.

```sh
manina screen /tmp/phone.jpg --text --json --phone iphone
```

Use `--phone` with the returned `data.phone` on subsequent commands, including `run`.

## The loop

1. **Look.** `manina screen FILE --text --json` writes a picture to FILE and prints
   `{"status":"ok","data":{"file":…,"phone":…,"width":…,"height":…,"text":[{"text":…,"x":…,"y":…},…]}}`:
   Open `data.file`. OCR can miss or misread labels. Confirm each target in the picture before using its
   `x`,`y`. If the OCR helper is unavailable, omit `--text` and use the picture.
2. **Do one thing.**

   | Command | |
   |---|---|
   | `manina tap X Y` | a tap |
   | `manina press X Y --for 800` | a long press (milliseconds) |
   | `manina swipe up` | moves the content up, showing what is below; `down`, `left`, `right` |
   | `manina type "text"` | tap the intended field, look for focus and the keyboard, then type. Use `manina type -- "--json"` for literal text beginning with `--` |
   | `manina back`, `manina home` | |

   A refusal exits with code 1. Read stderr or the JSON response `{"status":"error","error":"…"}`.
3. **Look again.** Never assume it worked: take a new `screen` and check that it shows what you meant. A place
   is only good for the picture it came from.

**Places are pixels of the picture `screen` wrote**, from its top left corner, within `width` x `height`. If your
viewer resizes the picture, scale back to those dimensions before tapping.

## Getting around

- To delegate the task, use `manina run "Open Settings and read the iOS version under General > About"`.
  With the Manina account selected, Manina's own model plans and carries it out. `manina auth list` shows
  the account and model settings. Check the result on screen.
- To enter an app yourself on iPhone, use `manina home`, look with `screen --text`, and tap the icon whose
  label matches the app in the phone's language (for example, 设置). Swipe left through pages to the App
  Library if needed. Only type into a search field when the picture shows that field focused with the keyboard up.
- An app opens where it was left, not on its first page. Look before you act.
- Something not on the screen: `swipe up` and look again, a few times, before deciding it is not there.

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
- a command reports that another run or command is using this phone.
- the screen shows private content unrelated to the task. Stop interacting and leave those details out of your reply.

When you are done, say what you did and what the screen showed at the end, and leave the phone on its Home Screen
unless the person wants it left where it is.

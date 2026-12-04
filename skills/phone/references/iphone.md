# An iPhone

The phone mirrors its screen to the Mac over AirPlay, and the Mac is its Bluetooth keyboard and pointer. Both
have to be up before anything works. `manina doctor` says which is not, and `manina iphone status` shows the same.

| `status` says | What to do |
|---|---|
| `paired: false` | It has never been paired with this Mac. The person runs `manina iphone pair` and follows it on the phone. Do not start it for them without saying so: it opens three minutes in which a phone may pair. |
| `keyboard: false` | Wait ten seconds and ask again: the Mac reaches for its phone by itself, also while the phone is locked. Still false: ask the person to bring the phone near and unlock it. If `stage` speaks of pairing, they pair again from Settings > Bluetooth while `manina iphone pair` is open. |
| `keyboard: true`, `mirroring: false` | There is no picture, so `screen` fails. Ask the person to open Control Centre and choose Screen Mirroring > Manina. It has to be chosen again each time the manina server restarts. |
| all three true | Go on. |

Do not try to choose Screen Mirroring yourself: without a picture you cannot see where the row is.

When `doctor` fails on `pointer`, Manina could not see the Bluetooth pointer and turned the phone away. Ask the
person to check, in this order: AssistiveTouch on (Settings > Accessibility > Touch > AssistiveTouch: an iPhone
shows no pointer without it); a still screen (a playing video or a game can hide the pointer); no other device on
their Apple Account holding the Manina keyboard. Then follow the rest of what `doctor` says (pairing again needs the
person, as above) and run it again. When taps land nowhere and no pointer shows in the picture, ask the person
whether AssistiveTouch is on, whatever `doctor` says.

## What the screen may be when you first look

- **Black screen:** the phone may be asleep. Try `manina home` once and look again; if it
  is still black, ask the person to wake it.
- **A passcode pad** (输入密码, Enter Passcode): stop. The person unlocks it.
- **The Lock Screen** with no passcode asked: `manina home`.

## Ways around

- **`home`** leaves an app. It does **not** close Control Centre or Notification Centre: tap an empty place.
- **Sideways** (a video full screen, a game): `tap`, `swipe` and `back` follow the picture as it shows. The first
  action after the phone turns takes a few seconds more: the Bluetooth pointer connects again to reach all of the
  screen. An animated screen or a playing video can hide the pointer (`pointer_unseen`): pause a video with
  `manina iphone input key space`, or try again. `home` may need two flicks there, and fails when the screen still
  shows sideways: look, then `home` again. A tap, press or drag after the screen turned is refused (`text_moving`):
  look again first.
- **`back`** is a swipe from the left edge. Where a page turns instead (photos), tap the back arrow you see at the
  top left.
- **An app** is opened by tapping its icon on the Home Screen. `swipe left` turns the page; past the last page is
  the App Library. Only type after you see the intended field focused and the keyboard up.
- **Control Centre:** there is no command for it. If the task needs it, say so and ask the person.
- **A sheet or a menu** you did not want: tap an empty place outside it, and look.
- The picture shows a grey round button near an edge (AssistiveTouch) and, while a command runs, a small round
  pointer. Neither is part of the app. Do not tap the grey button; when it covers a control, `drag` it aside
  ([pitfalls.md](pitfalls.md)). If it shows while you drive the phone, suggest that the person hide it: Settings >
  Accessibility > Touch > AssistiveTouch, under Pointer Devices, Always Show Menu off. The button then stays hidden
  while Manina is connected, and the pointer still works.

## Typing

- English uses the English keyboard. Chinese uses Simplified Pinyin. Enable the keyboards needed for your
  text. Check the field after typing. Plain ASCII returns without reading it back. On iPhone an actual newline anywhere in the argument presses Return. In a messaging field this can send immediately. In Bash and zsh, `$'query\n'` ends with Return, while `'query\n'` types a literal backslash and n. Keep drafts on one line.
- Full-width punctuation is typed as its half-width mark. Anything else outside ASCII and Chinese (an accented
  letter, an emoji) cannot be typed: `type` then types nothing and names those characters. Type the text without
  them (`cafe` for `café`), or ask the person to add them.
- A dozen mixed characters take up to a minute. Do not send a second `type` before the first returns.

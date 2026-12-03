# An iPhone

The phone mirrors its screen to the Mac over AirPlay, and the Mac is its Bluetooth keyboard and pointer. Both
have to be up before anything works. `manina iphone status --json` says which is not.

| `status` says | What to do |
|---|---|
| `paired: false` | It has never been paired with this Mac. The person runs `manina iphone pair` and follows it on the phone. Do not start it for them without saying so: it opens three minutes in which a phone may pair. |
| `keyboard: false` | Wait ten seconds and ask again: the Mac reaches for its phone by itself, also while the phone is locked. Still false: ask the person to bring the phone near and unlock it. If `stage` speaks of pairing, they pair again from Settings > Bluetooth while `manina iphone pair` is open. |
| `keyboard: true`, `mirroring: false` | There is no picture, so `screen` fails. Ask the person to open Control Centre and choose Screen Mirroring > Manina. It has to be chosen again each time the manina server restarts. |
| all three true | Go on. |

Do not try to choose Screen Mirroring yourself: without a picture you cannot see where the row is.

## What the screen may be when you first look

- **Black, or `screen` says there is no picture:** the phone sleeps. Try `manina home` once and look again; if it
  is still black, ask the person to wake it.
- **A passcode pad** (输入密码, Enter Passcode): stop. The person unlocks it.
- **The Lock Screen** with no passcode asked: `manina home`.

## Ways around

- **`home`** leaves an app. It does **not** close Control Centre or Notification Centre: tap an empty place.
- **`back`** is a swipe from the left edge. Where a page turns instead (photos), tap the back arrow you see at the
  top left.
- **`open`** goes to the Home Screen, searches with Spotlight, and taps the app only when Spotlight lists it as an
  app, with its icon, under exactly the name given, as the phone shows it. Otherwise it fails, naming the apps it
  saw, and taps nothing. It types only into Spotlight's field come up empty, and never deletes text; when it is
  not sure the search came up, it closes it with Esc and types nothing. When it did tap, once, and the app was not
  seen to open after (or the screen could not be read), its error says so: look at the screen.
- **Control Centre:** there is no command for it. If the task needs it, say so and ask the person.
- **A sheet or a menu** you did not want: tap an empty place outside it, and look.
- The picture shows a grey round button near the right edge (AssistiveTouch) and, while a command runs, a small
  round pointer. Neither is part of the app. Do not tap the grey button.

## Typing

- `type` writes English through the English keyboard and Chinese through the system pinyin keyboard, and checks
  what it wrote. Both keyboards must be among the phone's keyboards; if not, it says so.
- Full-width punctuation is typed as its half-width mark, and emoji are left out.
- A dozen mixed characters take up to a minute. Do not send a second `type` before the first returns.

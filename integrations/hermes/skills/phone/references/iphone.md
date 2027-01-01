# An iPhone

The phone mirrors its screen to the Mac over AirPlay, and the Mac is its Bluetooth keyboard and pointer. Both
have to be up before anything works. `manina doctor` says which is not, and `manina iphone status` shows the same.
`doctor` words each next step for whoever reads it: one on the iPhone or the Mac is the person's to do, so pass it on.
A `busy` screen is a run driving the phone, not a failure.

| `status` says | What to do |
|---|---|
| `paired: false` | It has never been paired with this Mac. The person runs `manina iphone pair` and follows it on the phone. Do not start it for them without saying so: it opens 15 minutes in which a phone may pair, and the phone it pairs is still checked against the mirrored picture. If this computer does not show under Settings > Bluetooth on the iPhone, ask them to check Settings > Accessibility > Touch > AssistiveTouch > Devices > Bluetooth Devices and forget any entry for it there (iOS hides a device from Settings > Bluetooth once added there). |
| `keyboard: false` | Wait ten seconds and ask again: the Mac reaches for its phone by itself, also while the phone is locked. Still false: ask the person to bring the phone near and unlock it. If `stage` speaks of pairing, they pair again from Settings > Bluetooth while `manina iphone pair` is open. |
| `keyboard: true`, `mirroring: false` | There is no picture, so `screen` fails. Ask the person to open Control Centre and choose Screen Mirroring > Manina (for another iPhone of several, the `receiver` in its status: Manina NAME). It has to be chosen again each time the manina server starts again (not after a `serve --restart`). |
| all three true | Go on. |

Do not try to choose Screen Mirroring yourself: without a picture you cannot see where the row is.

When `doctor` fails on `pointer`, Manina could not see the Bluetooth pointer and turned the phone away. Ask the
person to check, in this order: AssistiveTouch on (Settings > Accessibility > Touch > AssistiveTouch: an iPhone
shows no pointer without it); a still screen (a playing video or a game can hide the pointer); no other device on
their Apple Account holding this computer's keyboard (listed under the computer's own name, not Manina). Then follow the rest of what `doctor` says (pairing again needs the
person, as above) and run it again. A command that says `the pointer of iphone:NAME did not show ... the pairing
is kept` turned nothing away: look with `manina iphone shot FILE`, close what is over the screen (a menu, a sheet,
Control Centre) or wait for a still screen, and try again.

The first command on an iPhone that moves the pointer (a tap, a swipe) may take about twelve seconds longer: Manina measures how far its pointer travels
(the pointer moves around; nothing is tapped). You never type pointer numbers. If taps keep needing corrections
after the person changed the pointer's tracking speed, `manina iphone pointer NAME measure`. When taps land nowhere and no pointer shows in the picture, ask the person
whether AssistiveTouch is on, whatever `doctor` says.

## What the screen may be when you first look

- **Black screen:** the phone may be asleep. Try `manina home` once and look again; if it
  is still black, ask the person to wake it.
- **A passcode pad** (输入密码, Enter Passcode): stop. The person unlocks it.
- **The Lock Screen** with no passcode asked: `manina home`.

## Ways around

- **`home`** leaves an app, and closes Spotlight. It does **not** close Control Centre or Notification Centre: tap
  an empty place. When it says the screen did not change, look: something is in the way.
- **`back`** is a swipe from the left edge, or on a phone that takes none (iOS 16) a tap on the back button read at
  the top left: a chevron, Back or 返回, never a word alone such as New. When it says nothing went back, or where a page turns instead (photos), tap the back arrow or
  Close you see.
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
  text. Check the field after typing. On iPhone a newline at the end of the argument presses Return; in a messaging field this can send immediately. From a Mac, a newline inside the text goes in as a line break through the Mac's clipboard; from Windows it presses Return too. In Bash and zsh, `$'query\n'` ends with Return, while `'query\n'` types a literal backslash and n. Keep drafts on one line.
- Full-width punctuation is typed as its half-width mark. Anything else outside ASCII and Chinese (an accented
  letter, an emoji) is pasted through the Mac's clipboard from a Mac; from Windows it cannot be typed: `type` then types nothing and names those characters. Type the text without
  them (`cafe` for `café`), or ask the person to add them.
- A dozen mixed characters take up to a minute. Do not send a second `type` before the first returns.
- From a Mac, `manina paste "TEXT"` puts the text in through the clipboard when `type` cannot (a rare character not
  among the candidates). Paste only what `type` did not put in, or clear the field and paste the whole text: what
  was typed stays in the field. It needs the Mac and the iPhone on the same Apple ID, and waits 6 s
  for the phone to have the Mac's clipboard. Text already on the screen before the paste is not confirmed by it.

An iOS Simulator on a Mac (`--phone simulator:UDID`) has no pointer: taps go to exact places, and `back` swipes
from the left edge, which goes back in most apps.

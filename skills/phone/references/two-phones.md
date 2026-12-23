# Two phones at once

For a feature that needs two phones: one account does something and the other must see it (a message, an
invitation, a call, a transfer, a move in a game). For example, testing the chat of an app you just changed: test
account Alice signed in on one iPhone, test account Bob on the other.

Tried on two real phones (an iPhone 15 Pro Max and an iPhone X): each command reached only the phone it named, and
two runs at once each took its own. A test across two accounts has not been tried yet: look after every step, and
tell the person what turned out different.

## Which phone

`manina devices` lists the phones, each iPhone as `iphone:NAME`. Every command names its phone with `--phone`; one
that names none is refused. Note which account is on which phone before you start. Names that say it help: ask the
person before renaming (`manina iphone rename OLD NEW`, e.g. `alice`, `bob`), since their own commands use the
names; the phone keeps its pairing and its receiver.

A place belongs to the phone whose picture it came from: the two screens differ, often in size too. Never use a
place read on one phone in a command for the other. `wait` and `tap --text` find their place on the phone named.

Each phone does one thing at a time: while a run drives a phone, every command that acts on it (`tap`, `type`,
another run, …) is refused as busy; `screen` and `wait` still look. What happens on one phone never waits for the other.

## One side acts, the other receives

1. Get both to the start. The receiving phone on its Home Screen or in another app: an app that is open usually
   shows no banner for its own message. `manina home --phone iphone:bob`
2. Act on the sending phone, step by step, and look: `manina tap --text "Send" --phone iphone:alice`. Sending
   from a test account is the task when the person asked for this test; anything else, see When to stop.
3. Wait on the receiving phone for what should arrive: `manina wait "Alice" --timeout 60 --phone iphone:bob`. It
   prints the text and the place it saw it.
4. Act on the receiving phone (open it, answer, accept), then look at both:
   `manina screen /tmp/alice.jpg --phone iphone:alice` and `manina screen /tmp/bob.jpg --phone iphone:bob`.

## A banner

`wait` reads the whole screen's text (one picture, read on this computer), then 0.7 s after each read ends reads
it again, until the text is there or its time is up (10 s, `--timeout` up to 120). A banner shows for about five
seconds: it is seen, and still there for the tap below, while one read takes under about 1.5 s. One look at the
screen took about 0.3 s on the two phones tried (0.4 s with both at once); reading its text comes on top of that.
A push can take many seconds to arrive: give `--timeout 60`.

- Wait for a short part of the banner: the sender's name, or the app's name as the phone writes it. The message
  itself is often cut off.
- Open it at once with a plain tap at the place `wait` printed: `manina tap X Y --phone iphone:bob`. Not
  `tap --text`: it reads the screen several times first, and the banner may be gone by then. Look: the app should
  be open where the banner points.
- Missed (gone before the tap): it is kept in Notification Centre, which opens with a drag down from the top
  edge, left of the middle: `manina drag 150 2 150 900 --phone iphone:bob` (not yet tried: look). Then tap the
  notification. If that does not open it, open the app from the Home Screen, check the message is there, and say
  the banner was not caught.
- Locked phone: the notification stays on the Lock Screen, so `wait` sees it later too; but a locked iPhone
  usually shows only the app's name, not the message, so wait for the app's name. Opening it asks for Face ID or the
  passcode: stop and ask the person. A black screen is a phone asleep: `manina home` once on it, and look.
- Nothing came: look at the receiving phone. The app open on that chat, a Focus (an icon such as a moon at the
  top) or the app's notifications turned off all hide the banner. Say which; do not change the setting yourself.

For many such tests, suggest the person keeps the receiving phone unlocked (Settings > Display & Brightness >
Auto-Lock) and sets the app's banners to stay until dealt with (Settings > Notifications > the app > Banner Style
> Persistent). Both are their settings to change.

## Two runs at once

A run on each phone goes at the same time. Start each one as a command of its own in the background (your
shell tool's background option, or `&` in a shell) and wait for both to end; each prints its own last line.
`manina runs` lists them, and `manina stop --run ID` stops one. A run in the background has nobody to ask: a step
that sends or pays is answered no. So give runs the way there (sign in, open the chat) and do the step that sends
yourself.

`manina run "Open the app and go to the chat with Bob" --phone iphone:any` takes the first iPhone that is
connected, mirroring and free. Its first line names the one it took, as `iphone:NAME` (with `--json`, only the
result at the end has it, as `chosen`): use that name in every command for it afterwards. A run
given `--phone iphone:NAME` names its phone the same way. When none is free it is refused at once, saying what each is
doing. The direct commands refuse `iphone:any`.

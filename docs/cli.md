# Using Manina

The [README](../README.md) is the quick start: install, open `manina`, sign in, connect a phone, a first task. This is the rest of
using Manina from the command line: pairing in detail, the two ways to use the phone, what a run asks before doing,
the limits, every command, and models of your own. What Manina keeps and sends is in [data.md](data.md).

## Installing and updating

On macOS or Linux, one line, with no Node.js or npm needed:

```sh
curl -fsSL https://manina.ai/install.sh | sh
```

It installs the newest release into `~/.manina` and links the command into `~/.local/bin` (`MANINA_VERSION=X` installs
release vX instead). Run again over an install, it puts back any of the version's files that went missing (a
helper removed by security software, say), leaving the rest as they are. When `~/.local/bin` is not on your PATH, it adds it in your shell's startup file (`~/.zshrc`,
`~/.bash_profile` or `~/.bashrc`, or fish's `conf.d`), so `manina` is found in a new terminal window;
`MANINA_NO_MODIFY_PATH=1` leaves the file alone and prints the line to add. Run from a terminal, it then asks
`Start manina now? [Y/n]` and starts it right there; with no terminal (CI, an agent) or `MANINA_NO_START=1` it does
not ask. Later, `manina update` brings it to the newest release. While a newer release is out, a command says so on
stderr with the command that gets it (``manina X is out (you have Y): run `manina update` ``): at most once a day at a
terminal, at most once an hour in a script or an agent's shell (where it also tells the agent to tell you), never instead of the command's own output. An install made by the installer is also
updated by its server once nothing was asked of it for an hour, no task runs and no agent's `manina mcp` is open
(`manina update --auto off` or `MANINA_AUTO_UPDATE=0` stops that). While nobody is signed in to Manina (and you set
no model of your own), commands say that too, as often, with `manina login`. In an agent's shell only, a phone
command with no phone skill where that agent reads skills says once an hour that `manina skill install` adds it and
that `manina run` / `manina find --tap` do the phone's steps (`"skill"` in `--json`). The website is
[manina.ai](https://manina.ai).

On Linux, Manina drives Android phones (over USB or wireless ADB). An iPhone pairs only with a Mac or a Windows PC: run
Manina there and reach it from Linux ([Remote access over Tailscale](#remote-access-over-tailscale): `manina remote setup`
there, `manina remote connect URL TOKEN` here). `manina`, `manina help` and `manina doctor` say so on their first line
on Linux, until a remote server is connected.

On Windows 10 or 11 (x64), the same in PowerShell:

```powershell
irm https://manina.ai/install.ps1 | iex
```

It installs into `%USERPROFILE%\.manina`, puts `%USERPROFILE%\.manina\bin` on your `PATH` (this window's too), and
asks once for an administrator to add a Windows Firewall rule that lets the iPhone's screen in. Turned down (or
installed from npm, which makes none for each new version), Manina asks for it as an iPhone pairs or connects
without mirroring, from `manina iphone pair`, /connect or the page alike. Typed in a PowerShell window, it
then offers to start `manina` as on a Mac (`MANINA_NO_START=1` skips that). `manina update` works as on a Mac.

The same releases are in Homebrew (`brew install Manina-AI/tap/manina` on macOS or Linux; `brew upgrade manina` updates
it), on npm (`npm i -g manina`, Node.js 18+; `npm i -g manina@latest` updates it; the program of each version it runs is
kept in `~/.manina/versions`, and one not run for 14 days is removed) and as archives on
the [releases page](https://github.com/Manina-AI/manina/releases). Keep an unpacked archive's directory whole and on
your `PATH`, so `manina` stays beside its iPhone helpers in `native/`.

The npm package downloads that version's archive for this computer the first time it runs, saying how far it has
come. A download that receives nothing for 30 s, or fails, is tried again (three tries in all); the last failure
names the address and `MANINA_RELEASE_URL`, which fetches the same files from a mirror instead (`{version}` in it is
replaced by the version). The archive is checked against the release's SHA256SUMS (the copy the package carries) either way.

A Manina server from before 0.2.1 cannot say it is busy, so update to 0.2.1 when no task is running: a newer command
would replace that server and end its task.

`manina help` shows the commands used most, and `manina help --all` every command in your installed version (an
agent's shell, a pipe and a file get all of them from `manina help` too); `manina COMMAND --help` is about one. To run
Manina from source, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Signing in by email

For Manina sign-in, the terminal checks the site's preference and whether it can reach Google and Firebase.
It sends no sign-in details with these checks. If the site prefers email or the providers do not respond
within 1.5 seconds, the email form opens automatically. You can switch back to Google on the page.

Run `manina login --email` to open the email form. In the welcome screen, type `/login --email` even while
waiting for the browser. This reuses the same sign-in attempt. If the site shows its usual choices, select
email there. Enter your details only on the site and choose Allow. Check the result in Manina.

If the browser stays closed, open the private link in a browser on the computer running the Manina server.
`manina login --no-browser` shows it in a terminal without launching a browser. Never forward the link.
A browser on another computer cannot reach the local callback. If the page is unavailable, check your
connection and reload it. Email still needs the site, its verification checks and email delivery.
After ten minutes without a callback, start again. Esc in the welcome screen or Ctrl-C in the command stops the wait.

## Pairing an iPhone

On the Mac or the Windows PC, on the same Wi-Fi as the phone, open `manina`. While nothing can run a task (no Manina
sign-in and no actor set with `manina model`; a key of another provider in the environment does not count) it shows
the step to sign in first (Enter opens the page in your browser; Esc stops waiting for it, a second Esc hides it,
`/login` brings it back), and a goal typed then leads there too. Signed in, with no phone ready, it shows the steps
to connect an iPhone one stage at a time (Esc hides them, `/connect` shows them again; `manina web` shows the same steps, and
`manina iphone pair` draws them as one block redrawn in place, with the pairing window counting down; piped,
with NO_COLOR or TERM=dumb it says each line once instead). Above the block, on a Mac, `manina iphone pair` draws a QR code:
scanned with the iPhone's Camera, it opens the same four steps in Safari, ticked on the phone as they are done. This
computer serves that page itself, on its local network address, at an address made for this pairing that stops
working when the command ends; nothing goes through Manina's servers, and the page shows only the two names to
choose. That the page opens says the iPhone is on this computer's Wi-Fi, and the terminal says so; a QR code up for
a minute with no mirroring and the page never opened says the iPhone is likely on another network. With
`--json`, piped, NO_COLOR or TERM=dumb, or in a window too short for the code and the block together, it prints the
page's address as one line instead (on stderr); with a server on another computer, or on Windows, neither. The page is served on
the address the receiver is announced on. Each step says
where (Mac, PC or iPhone) and the exact menu path. The guide advances automatically. The first time, the
iPhone's steps are Zoom, Screen Mirroring, then Bluetooth, so that a Wi-Fi or firewall problem shows before anything
is paired; done in another order they work too, as long as Zoom or AssistiveTouch is on before both are connected.
An iPhone paired before links again over Bluetooth by itself and only has to mirror. The guide shows the Zoom setting
beside mirroring and Bluetooth until touch was checked. A hint appears after 20 seconds on a step, or 5 seconds
waiting for a paired iPhone to mirror. `manina iphone pair` names exactly what to choose: the name the iPhone shows
under Bluetooth, and the receiver as the local network lists it now (Bonjour renames it "Manina (2)" when another
computer there announced "Manina" first), with the names beside it not to choose (this Mac's own AirPlay, another
computer running Manina, this computer's other phones). It refuses to pair while another Manina (another version or
config directory) runs on this computer, and says what to stop; `manina doctor` says the same. Run by an agent (no
terminal, or `--json`), it stops after 10 seconds with this computer's Bluetooth off or not allowed for Manina (for an iPhone paired
before and not connected too), and says what the person has to do (with `--json`, as an error with its code), instead of waiting for
the window to close. When no iPhone has
paired, the window to pair opens with them: for 15 minutes a phone may pair (while `manina iphone pair` keeps
waiting, the window stays open up to 30 minutes, and closes 15 seconds after the command stops, or 15 minutes
after it opened when that is later), and the first
one that starts mirroring becomes the only one let in. A phone that pairs over Bluetooth late still has two minutes from then to be
mirrored, and one that starts mirroring late has two minutes to pair: after the window, a phone not yet mirrored is not let in. While the steps are shown in `manina`, a window that ran out is opened again
by itself for as long as they are shown, and a phone that was turned away is let in again with Enter. From an opening with
nobody signed in to the first goal, the three steps (sign in, connect, a goal) stay as one list, with these under
the second.

1. **Mac: Bluetooth on**, and allowed for the terminal (System Settings > Privacy & Security > Bluetooth). When it is
   off or not allowed, System Settings opens at that place.
2. **Mac: Accessibility for the terminal** (System Settings > Privacy & Security > Accessibility), so that the Mac's
   own prompt when the phone pairs is clicked for you. It is clicked only while a pairing window is open and its
   phone has neither paired in it nor linked again with the pairing it had, or once within 30 s after an iPhone paired before asks to pair again (until a prompt is
   clicked, or that pairing completes or fails); a prompt at any other time (another device asking to pair with the
   Mac) is left for you. Without it, click Connect on the prompt: `manina iphone pair`
   says so (with a bell) the moment the iPhone begins to pair, before the prompt shows, since the iPhone gives up
   when it is not clicked soon ("pairing took too long"). With it, the same is said without the bell, as the click
   can miss (System Events not allowed; the button's name in each language is read from macOS's own strings). Only the standalone
   `manina iphone pair` command opens the optional Accessibility pane.
3. For touch, open **Settings > Accessibility > Zoom**. Set **Maximum Zoom Level** to its lowest,
   turn on **Show While Mirroring** if available and hide **Zoom Controller**. Turn on Zoom.
   Check **1.0×** on the iPhone itself before and after starting mirroring. If magnified, choose **Zoom Out**.
   A full picture in the mirror can hide magnification on the physical display.
   Model actions use touch without AssistiveTouch. If the phone still has an older Bluetooth
   report map, forget the computer under Bluetooth and pair again. `manina doctor` reports the input mode.
   Do this before Bluetooth: the check that follows it can turn away an iPhone with neither Zoom nor AssistiveTouch on.
4. **iPhone: Control Centre > Screen Mirroring > Manina** (or the name `manina iphone pair` prints), on the same Wi-Fi
   as the computer. Bluetooth pairing does not start Screen Mirroring. Open Control Centre by swiping down from the
   top right (up from the bottom with a Home button), tap the two overlapping rectangles and select the receiver.
   Once it accepts the connection, the guide waits briefly for the first picture before suggesting network checks.
5. **iPhone: Settings > Bluetooth**: tap the exact name in the guide, then Pair. Windows uses the PC name.
   Skip other entries such as "Manina" even if that is the receiver in Screen Mirroring. On a Mac the keyboard
   advertises a name like "Manina-ABCD". Some iPhones show only "Mac". If several appear, pause the other nearby
   copies of Manina and reopen Bluetooth before choosing. An iPhone that
   reached Manina on this Mac before lists it under the Mac's computer name instead, and the Mac's own Bluetooth may
   be listed under that name too. If the name appears twice, before tapping either row go to Settings >
   Accessibility > Touch > AssistiveTouch > Devices > Bluetooth Devices. On our test iPhone only the keyboard
   appeared there. Choose it only if you can identify one match. The order in the ordinary list can change.
   Skip entries for ESP32 boards. Not listed? Go back and
   open Settings > Bluetooth again: a page opened before Manina started may not list it (reproduced on our test
   iPhone). On Windows, if tapping it fails at once ("Connection Unsuccessful"),
   go back, open Settings > Bluetooth again and tap it again: the PC takes a new Bluetooth address each time Manina
   starts, and an entry the iPhone kept from before no longer works. Not listed at all? If this computer is under
   Settings > Accessibility > Touch > AssistiveTouch > Devices > Bluetooth Devices from an earlier pairing, forget it
   there: the iPhone leaves it out of Settings > Bluetooth until then (reproduced on our test iPhone). When this
   computer was paired with an iPhone before, `manina iphone pair` says this beside the step from the start.
   On Mac, once paired, unlock the iPhone nearby and let it reconnect: the Mac reaches for it by itself. Do not
   tap the Mac's name under Settings > Bluetooth then: iOS answers that this Mac is **not supported** and forgets
   the pairing (reproduced on our test iPhone). If the Mac is no longer under My Devices, pair again while
   `manina iphone pair` is running. When pairing, the first attempt
   may clear an old pairing on the Mac. Retry using the picker above if the name appears twice. Confirm only a request from your Mac.

On a Mac, two things on the Mac itself can keep the picture away, and the steps (and `manina doctor`) say which:
macOS 15 and later keep an app that was not allowed under System Settings > Privacy & Security > Local Network,
with what it started, off the Wi-Fi, so the receiver is not announced and the iPhone does not list it (Terminal
needs nothing; iTerm, an editor or a coding agent's app does, and System Settings opens at that place); and a firewall
that is on, where the receiver (a program called "receiver") was denied on macOS's own prompt and is listed as
blocked. Manina then asks for your password once (macOS's prompt) to let it in; each version's receiver is new to the
firewall. A firewall that blocks all incoming connections is left as it is, and said.

For a new touch pairing Manina checks for the system Zoom menu before opening Spotlight to match the
keyboard to the picture. It checks again at the start of a task or command, on the first touch gesture and
when checking the first tap's response. A subscription, an ordinary picture and an app's zoom controls
cannot establish the iPhone's magnification. Two-finger pinches still zoom content inside apps.

On a verified connection, two readings of the system menu offering **Zoom Out** allow one
Option-Command-Minus. Manina looks for the menu to change to **Zoom In**. If the result is uncertain,
input pauses even if the menu disappears. Manina also blocks Option-Command-8 and Option-Command-Equal
on the iPhone keyboard, including in raw input. It never changes Zoom settings for you.

If input pauses for a Zoom check, look at the iPhone itself. Choose **Zoom Out** if magnified and close
the menu. Only after a person confirms **1.0×** on the phone, run `manina iphone confirm-zoom [NAME]`
on the computer. This clears the pause without sending input. Check the current screen before continuing.

If the first model tap produces no visible change for about a second, Manina stops without repeating it.
Check the result and scale on the phone. Lack of a response alone does not establish magnification.
Subsequent actions use the pointer.
The pointer needs **Settings > Accessibility > Touch > AssistiveTouch**. Pair again to retry touch.
Raw pointer commands still use the pointer. AirPlay reports the frame size but not which side faces up.
If a pointer measurement detects that the phone is resting on its side while the Home Screen is
upright, Manina uses that side for landscape touch in this mirroring session. After moving the phone,
run `manina iphone pointer NAME default` and measure again. Without a measurement the top of the
phone should face left. Set `MANINA_IPHONE_LANDSCAPE=right` or `left` on the server to override
the side for touch, including on a phone without AssistiveTouch.

When pairing by pointer, if Manina cannot see the Bluetooth pointer on the picture, it turns the phone away, and the steps say so:
`/connect` (or `manina iphone pair`) then lets it in again by itself (it forgets the phone, starts its Bluetooth
helper again and opens the window to pair), and Screen Mirroring is chosen again on the phone before it pairs.
`manina doctor` lists what to check first: AssistiveTouch, then a still screen, then another device on the same Apple
Account. Only a phone pairing now can be turned away: one paired before keeps its pairing when its pointer is hidden
(a menu or sheet over the screen, a moving picture), and the command says what it saw and what to close.

From Windows the PC is listed on the iPhone under its own name (the steps and `manina iphone status` say which),
and Manina confirms the pairing on the PC by itself. Wait for the keyboard to start advertising and keep
Windows Settings closed, or the iPhone may list the PC twice. If the phone is already paired, unlock it nearby
and wait for it to reconnect. If Screen Mirroring starts without a picture, stop mirroring and choose the receiver again.

Once the phone mirrors, `manina iphone pair` measures its pointer's travel when it is new to this computer (the iPhone
stays as it is for 10 to 60 s, longer when its picture comes late) and reads where Screen Mirroring is in Control Centre, while you are still at the phone,
so taps land from the first command and a dropped mirroring can be chosen again without you (below).

Pairing is once. After that the phone reconnects by itself, and Manina can use it whenever it is mirroring. Mirroring
is chosen again on the phone after the server starts again; the line under the box says `iPhone: not mirroring`, and
`/phone` shows the three checks (Bluetooth, keyboard & pointer, mirroring) with the one thing to do next, here that.

If the receiver exits, Manina starts it again. If mirroring stops while Bluetooth stays connected, the next
command that needs the screen tries to reconnect. When the first command uses a calibrated phone, Manina opens
Control Centre for a few seconds, finds Screen Mirroring and the receiver on the picture locally, and closes it.
If the phone's list showed that receiver alone, and the network still lists the same receivers that can show a
screen (a speaker that only plays sound is not counted, nor is one the phone did not list, such as another Apple
Account's Mac, as long as the set stays the same), it uses the saved positions to choose it again. If the controls
move or the phone is locked, you may have to unlock it and select the receiver yourself. Manina never enters a
passcode. A failed attempt tells you why. Commands within 30 seconds of a failure skip the attempt. This delay
doubles after each failure up to ten minutes. Drops, returns and attempts appear in `server.log`.

With several receivers the order on the iPhone can change even when the names stay the same. Choose the receiver
yourself in that case. On a test phone with WebDriverAgent already running, you can set `MANINA_WDA_PORT_WORK`
for `iphone:work` where the server starts (uppercase the phone name and replace hyphens with underscores).
Use the local port forwarded to that phone only. Manina reads `/screenshot` on that port on the loopback interface
to check the name and the pointer on the current row before clicking. If the adjacent row lights up, Manina
aims once more and repeats the check. All input still uses Bluetooth. If verification fails, select the receiver yourself.

While a phone is in use, Manina keeps it from locking by itself, which would stop the mirroring: for 10 minutes after
the last command, look or run, while it mirrors, the pointer moves one unit and back every 20 s. Left alone longer,
it locks as set on the iPhone (Auto-Lock). `manina iphone awake [NAME] MINUTES` changes the 10 minutes (up to 240),
`manina iphone awake [NAME] off` turns it off, and `manina iphone awake [NAME]` says what is set.

A phone that mirrors with no picture coming (a session whose first keyframe never arrived) is said to be off, "the
iPhone mirrors here, but no picture arrives", with Stop Mirroring and the receiver again as the step, instead of on.

`manina serve --restart` starts the server again without that: the iPhone goes on mirroring (below). So does the first
command after `manina update`, when the update did not change the AirPlay receiver. The new server first goes through
the video the receiver kept since the phone began mirroring: until then `doctor` says the picture is coming back, and
`manina wait --ready` waits for it (on our test Mac, 47-60 s after nine minutes of runs).

**More than one iPhone:** `manina iphone pair NAME` pairs another one, called NAME (up to 20 letters, digits and
`-`), the same way, except that it mirrors to **Manina NAME**. Each is then `--phone iphone:NAME` (the first is
`iphone:main`, unless it was paired under a name: with no iPhone paired yet, `manina iphone pair NAME` calls the
first one NAME, and it still mirrors to **Manina**), and each can run a task at the same time as the others.
`manina iphone rename OLD NEW` gives one another name, the first one too: it keeps its pairing and settings, and
mirrors to the receiver it had (`manina iphone status` says which), so nothing is chosen again on the phone; it is
refused while a run or a command has that iPhone. With several paired, `--phone iphone`
is refused and the names are listed. `manina run "GOAL" --phone iphone:any` takes the first iPhone, in the order
they were paired, that is connected, mirroring and not busy, and says which (`iphone:NAME`, and `chosen` in
`--json`; a run on an iPhone named with `--phone` says its name the same way); when none is, it is refused with
what each one is doing. `any` and `all` cannot name a phone. One iPhone
pairs at a time. Manina measures each iPhone's pointer travel by itself before the first
command that moves the pointer (see below). Tried on an iPhone 15 Pro Max (iOS 26) and an iPhone X (iOS 16.7) together: each report reached
only its phone, and two runs at once with `--phone iphone:any` took one phone each and both ended `done`. The skill
tells a coding agent how to test with two phones, such as a message sent on one arriving on the other.

| Command | |
|---|---|
| `manina devices` | the phones this computer reaches |
| `manina doctor` | checks the server, Bluetooth, mirroring, text reading and the account, and says when the phone was turned away because its pointer could not be seen, with the next step for each failure |
| `manina doctor --ask ["WHAT IS WRONG"]` | Manina's model finds out why the phone does not connect: it asks for checks (those of `manina doctor`, the phones, the network, the system; it may open the window to pair), Manina runs them here and tells it what they found, and it answers with what is wrong and the steps to fix it. Signed in to the Manina account; `/diagnose` in `manina` is the same. What it sends is in [data.md](data.md) |
| `manina iphone status [NAME]` | says what is missing, for each iPhone |
| `manina iphone shot FILE` | saves the screen |
| `manina iphone record OUT.mp4 --usb UDID [--seconds N] [--pause-mirroring]` | on a Mac: records with iOS's own Screen Recording (started from Control Centre, which must have the button; the red indicator must be seen) and copies the original video out of Photos over the USB cable, read-only: nothing on the phone is deleted. Seen on our test phones: iOS 27 records while the screen is mirrored; iOS 16.7 refuses ("Not available when AirPlay, CarPlay, Restrictions, or screen mirroring is active"), and `record` says so and stops. `--pause-mirroring` is the explicit way round it: the mirroring is ended from Control Centre, the button is tapped by the place read before (nothing can be looked at while it records), and when it is stopped the phone is asked to mirror again (said as a warning when that does not work). While it does, the command takes pictures of the phone's screen over the cable for the server (one iPhone on the cable; `MANINA_USBSHOT` can name a program that takes `UDID OUT` when several are, on a test bench), and the receiver's row is read and checked on them before it is clicked; with no picture, the row is tapped by its place and tried once more. Control Centre itself is checked on a picture each time it is opened: where the pull from the top right opens nothing (an iPhone with a Home button on iOS 16), AssistiveTouch's button and then its menu's Control Center are clicked instead (AssistiveTouch must be on, as for the pointer) `--capture` writes the mirrored picture at about 5 frames a second instead (needs ffmpeg). The modes are never swapped: a native recording that fails says why and stops |
| `manina iphone forget [NAME]` | requires a matching CLI and server. The server rejects old name-only requests. Upgrade the server first and pause forget scripts until both sides are updated. Scripts and `--json` must specify a unique NAME. With one paired phone, a terminal can instead ask you to type `forget NAME` within 60 seconds. Press Enter to cancel. If the pairing changes, check it again. This command asks Windows or macOS to remove its Bluetooth pairing too. On a Mac this can also disconnect other Bluetooth services on that iPhone. Forget the computer on the iPhone too |
| `manina iphone rename OLD NEW` | calls that phone NEW from now on (`--phone iphone:NEW`); it keeps its pairing, settings and receiver |
| `manina iphone pointer [NAME] [measure]` | each iPhone's pointer travel and where it comes from; `measure` goes to the Home Screen and measures it again (three tries) |
| `manina iphone awake [NAME] [MINUTES\|off]` | how long the iPhone is kept from locking after its last use while it mirrors (10 minutes unless set; `off`: never) |

### How the iPhone is driven

- **Taps** are closed-loop: the pointer is found in the mirrored picture and the aim corrected before the click.
  If the pointer is lost, a coordinate tap or a run's tap aims again from home. If the picture still cannot
  confirm the target, nothing is clicked. Check the resulting screen even on success: `ok` does not verify what the app did.
  How far the pointer travels differs by model and tracking speed. Manina measures it on each iPhone before its
  first task or tap there (about twelve seconds; never for `screen` or `wait`; only the pointer moves, nothing is tapped or typed) and keeps it for that
  iPhone. Measured at a tap on a screen that was moving, it is tried once more 2 s later. A task does not aim with another iPhone's numbers: where the screen moves or something hides the pointer,
  it goes to the Home Screen (on a PC, Settings) and measures there once more. When neither works, the task ends
  before its first step, with no model asked, and says the command to measure it (`manina iphone pointer NAME
  measure`); the next task tries again. `manina iphone status` and
  `manina doctor` say when an iPhone is not measured yet. `manina iphone pointer` shows each iPhone's numbers and where they come from; `manina iphone pointer
  NAME measure` measures again (after the tracking speed was changed, say), `manina iphone pointer NAME X0 WIDTH
  HEIGHT` sets them by hand (they come before what is measured), and `default` goes back to measuring.
  `MANINA_POINTER="x0 width height"`, or for one of several iPhones `MANINA_POINTER_NAME` (`MANINA_POINTER_WORK`
  for `iphone:work`), comes before both.
- **Home and back** are checked on the mirrored picture. `home` sends the keyboard's Menu key, which iOS takes for
  the Home button (tried on iOS 26 and iOS 16), and the swipe up from the home bar where that changed nothing;
  `back` swipes from the left edge, and where that changed nothing taps the back button read at the top left (a
  chevron, Back or 返回; never a word alone such as New), then
  tries Cmd+[ (iOS 16 takes no swipe from a screen edge from a pointer). The way that worked is kept for each iPhone.
  When the screen did not change, the command says so instead of `ok`; `home` on the Home Screen already is `ok`.
- **Opening an app**, in a `manina run`, goes home (not again when the run has just gone there and nothing was
  sent since: the Home Screen is used as it is, and Spotlight, which iOS 26 brings back on the way home after an
  app opened from it, is typed into), brings up Spotlight with Cmd+Space (or the Home Screen's
  Search button when that does nothing), clears what it kept from the last search, types the app's name (for
  an app it knows in English and Chinese, in the language the Home Screen is in: Settings, or 设置 as pinyin; for an
  app not Apple's with an English name that is not its pinyin, that name in either language: WeChat for 微信, Alipay,
  DingTalk, WeCom, bilibili, and the Chinese name as pinyin only when that finds no app) and
  taps the app itself in the results: its row under "Apps", or the Top Hit shown as a tile, or else its icon as
  located, never the one under "Settings" (the app's page in Settings has the same name and icon). With no such icon there (looked for twice), the app is taken as not
  installed: the run hands the step back (failure code `app_not_found`) and opens nothing else. Return, which opens
  the first result whatever it is, is pressed only when the Top Hit is the app's own tile and the keyboard is the
  English one (on pinyin, Return puts the letters into the field), or where nothing can locate an icon (no model
  that locates). Where
  going home leaves a keyboard up and no Home Screen, it is Spotlight left from the last app opened (iOS 26 comes
  back to it) or a text field of the app still in front: Escape first, which closes Spotlight, then the swipe up
  from the bottom edge. When the run's first plan only opens the goal's app, all this up to the last Return or tap
  is done while the model is asked about the Home Screen; the app is opened when the step opens it, and when the
  model answers anything else, Escape closes Spotlight before that is done.
- **An app that opens on a page it was left on** may not look opened to the model, which then asks to open it
  again. The second ask within two actions is not carried out: the planner is told the app is open (once a run)
  and plans from the page shown. With your own steps, the screen is checked against the goal once instead, and an
  ask after that hands the run back.
- **A key of the keyboard** a step names (换行, Return, the field's search or send key; delete) is pressed on the
  computer's keyboard link, not looked for on the screen: Return, or Backspace when the step says delete.
- **A permission alert of iOS** ("TikTok" would like to access the Camera, with Allow and Don't Allow) is tapped
  like any other button: the model taps Allow when the task needs the permission, and the run goes on. Some alerts
  take only a finger, and the pointer's click does nothing on them: when a tap leaves the same alert on the same
  page, the run stops and says so (`needs you`, failure code `needs_person`), with the alert's question, in place
  of planning again. One stuck after more taps ends the same way with failure code `person_only`.
- **The Lock Screen or its passcode** is for the person only: where a run is stuck or checks the screen, it reads it,
  and on "Enter Passcode" or the Lock Screen's swipe-up line it ends as `needs` with failure code `person_only` ("the
  phone is locked: unlock it, then give the task again"). Auto-Lock set to Never keeps a test phone from locking during runs.
  An Android phone is asked the same there (`dumpsys window`: its keyguard shown, not occluded and `secure`, so the
  camera opened from the lock screen or a call is not locked), after one asleep is woken; a lock screen with no PIN,
  pattern or password is swiped away, and a phone woken and not locked goes on from a fresh picture. Manina keeps no Android phone awake: it locks on its own schedule.
- **Text** is typed in English, and in Chinese through the Simplified Pinyin keyboard, which has to be among the
  iPhone's keyboards: the candidate bar is read with the computer's own text recognition (the Mac's, or Windows OCR) and the right
  candidate taken. If a Mac misses the candidates on the whole screen, it reads the bar alone at a larger size
  before treating the pinyin as literal letters. It taps the candidate it finds that way, as Space can move the highlight.
  A space between a Chinese word and an English word is typed on the English keyboard.
  Other characters, such as accented letters and emoji, cannot be typed: text with them is refused before anything
  is typed, with the characters named.
- **The network:** the phone is let in by its address on the network. When that changes (another Wi-Fi, or a new
  address on the same one), a phone that was used once is known again by the id it mirrors with: choose Screen
  Mirroring > Manina on it as ever. A phone that is not known that way is not let in, and `manina iphone status`
  says so: run `manina iphone pair` again and start mirroring.
- **macOS updates:** pairing uses a class of CoreBluetooth that is not public, so a macOS update may need a change
  here.


## Two ways to use the phone

A coding agent gets both once `manina skill install` has put the skill where it reads skills, or through the MCP
server `manina mcp` ([mcp.md](mcp.md)). The skill tells the
agent to stop and ask you before it sends, posts, pays or deletes anything you did not ask for, and at a passcode.
In a terminal of your own, commands leave out what is there for an agent: the screen's text after `run`, `find --tap` and
`type`, and the advice on what to run next. An agent's shell, a pipe and `--json` get both.

`manina skill show` prints the main instructions, and `manina skill uninstall` removes the skill.

### The agent acts itself

Without the Manina account (or for a part where it must read the screen and judge), the agent looks at the screen
and decides each step itself:

```sh
manina find "the search field at the top" --tap   # signed in: Manina-4B-Lite finds it on the screen now and taps it, then prints the screen's text
manina screen /tmp/phone.jpg --text               # a picture of the screen, and the text on it with where each piece is
manina tap 211 405                                # without the account: a place on that picture
```

The rest are `tap --text "LABEL"`, `press`, `drag`, `swipe`, `back`, `home`, `type`, `paste` and `wait "TEXT"`. `find`
(and `tap --text` when signed in) is billed on the Manina account and sends the screen to Manina's model; with `screen` and `tap X Y` no model of
Manina's is involved, and what the agent sees of your screen goes to the agent's own model, like anything else it
reads. Nothing is written to the history either way. You can use these commands yourself, or from a script.

### The agent hands over the whole task

```sh
manina run "Open Settings and go to Wi-Fi"
```

Manina's own model takes it from there: a **planner** writes the plan, an **actor** picks each next action from
the current screen, and the phone does it. With `MANINA_ACT_PLAN=1`, for a goal of one line of 100 characters at
most, the actor writes the plan itself together with its first action, and the planner is asked only when it gives
none. Each step says what was done on the phone (`tapped`, `swiped up`, `opened Settings`) and the plan
line it was for. When the run ends, it prints how it ended (`done`, `needs you`, ...), how many steps it took, how
long and the run's id, when it was not done, what to do next, and the text on the screen at the end; `--json` prints the whole result for the agent to read
(`"status":"error"` with a `code` when it was not done, as the exit code says; the run's own ending in `data.status`). The agent spends none of
its own turns on the steps. This way runs on the [Manina account](../README.md#start). It is the way the skill and
`manina --help` give a coding agent first: the agent asks you to sign in when you are not (`manina login`; eligible new accounts
get $0.10 signup credit) and waits for sign-in or your choice to continue without the account. Signed in, it plans
the route and writes it as its own steps (`--steps -`, one per line), one specific goal per
run and a bigger task split into several runs; Manina's model decides and does each step; the agent reads the
screen's text at the end of the run's answer, and writes new steps or fixes one thing with `find --tap` when it is not done.

On an iPhone, when your goal or your own steps start with Open Settings and a tap on Bluetooth, Wi-Fi, Battery or General,
Manina can back out of About or General if Settings reopened there. It checks the page title before going back.

You can start and follow a run yourself as well. `manina` alone, in a terminal, opens an interface with an input
box. It takes the whole terminal window: what has happened is at the top, where the mouse wheel, PageUp and PageDown
scroll it (Ctrl+Home and Ctrl+End go to its start and end), and the box and the line under it stay at the bottom.
Text picked with the mouse is copied. When you leave, what happened is printed into the terminal. Type a goal to start
a task and watch its plan and steps come.
While it runs, what you type is a message that changes it, `?` alone says how far it is, `? QUESTION` asks about it
(answered by a chat model of your own only), and its own questions are answered in the same box. A message shows
at once as waiting until the task takes it before its next step; one it ended before taking is said to be not done.
Esc clears what is typed; with nothing typed, Esc twice stops the task (the line under the box says so after the
first). `/` at the start of the box lists the commands, and after a command's name, what it takes (`/mode `,
`/phone `, `/model `, `/login `): Enter on such a command opens its choices, Tab or Enter puts a choice in, and Enter
runs it. They are `/phone`,
`/connect`, `/diagnose`, `/mode`, `/model`, `/login`, `/auth`, `/stop`, `/intents`, `/run NAME`, `/schedule`, `/runs`, `/follow ID`, `/history`, `/feedback`, `/help`,
`/quit`. Shift+Enter or Ctrl+J starts a new line, Up brings back what was entered before, Ctrl+C clears the box,
and on an empty box Ctrl+C twice (within a second and a half) or Ctrl+D leaves. It is one more client of the same server: a task started in it
goes on when you leave (the line under the box says so after the first Ctrl+C, and a line after the printout says `manina stop` stops it), and it follows a task started elsewhere automatically when exactly one is running, on opening or, with one phone ready, while it has none (one it already followed, as after `/stop`, is not followed again by itself). The line under
the box says the phone is ready in green, or in yellow what it lacks (`iPhone: not mirroring`), and follows the
phone without a command typed. With no phone ready when it opens on a Mac or a Windows PC, the steps to connect an iPhone are shown under
the box ([Pairing an iPhone](#pairing-an-iphone)), and close once any phone is ready; with an Android phone plugged
in but not yet allowed, its step is said instead. A task that is waiting on a
question when the last client following it leaves takes that as a no, unless one follows it again within 10 seconds (a page
reloaded still shows the question).

Or in a browser: `manina web` opens a page with the same task set out in a window, and the phone's screen beside
it while a task runs on an iPhone. Nothing more is installed for it: the page is part of `manina`, and the server
on this computer sends it. It is one more client too, so the terminal and the page can follow the same task.

| To | Run |
|---|---|
| Do one task | `manina run "Open Settings and go to Wi-Fi"` |
| Start, follow and answer tasks in a browser, with the phone's screen beside them | `manina web` |
| Do it with your own steps, one per line | `manina run "Wi-Fi check" --steps steps.txt` |
| Change a task while it runs | type the message in the terminal of `manina run`, or `manina send "not that one, the second result"` |
| Ask a running task how far it is | `manina ask` |
| Stop a running task | `manina stop` from any terminal; Ctrl-C in the terminal of `manina run`; Esc twice or `/stop` in `manina`; Stop or Esc twice on the page of `manina web` |
| Find one thing on the screen, and tap it | `manina find "the search box" --tap` |
| Save a task as an intent, with a schedule | `manina intents add "Wi-Fi check" "Open Settings, go to Wi-Fi" --daily 08:30` |
| Run schedules in the background (launchd / systemd) | `manina schedule install` |
| Put a photo or a document on the phone | `manina push ~/Desktop/receipt.pdf` |
| See what was run | `manina history` |
| Tell the developers a run went wrong, or said done wrongly | `manina feedback "it kept opening the wrong chat"` |

`--json` makes a command print its result as JSON. See the [command reference](#commands) for flags and other commands.

With your own steps, a line can carry the text it types. The line starts with `type` (in any case) or `输入`, then
one of:

| Form | Types |
|---|---|
| `type 你好`, `输入 你好` (a space after the word) | the rest of the line, trimmed |
| `type: TEXT`, `输入：TEXT` (`:` or `：`) | the rest of the line, trimmed |
| `type "TEXT"`, `输入"TEXT"`, `输入“TEXT”`, `输入「TEXT」` | what is inside the quotes, as written (`\"` and `\\` inside `"..."` for a quote and a backslash) |

A line can paste its text instead: `paste "TEXT"`, `paste: TEXT`, `粘贴"TEXT"` or `粘贴 TEXT` (not `paste TEXT`,
which may mean the clipboard as it is). On an iPhone from a Mac it goes in through this Mac's clipboard, as `manina
paste` does; elsewhere it is typed.

Nothing else may be on a quoted line (`type "tea" then tap "Search"` is not one), the rest of an unquoted line is all
typed (`type the city name` types those words), and `输入你好` with no space or colon is not one (it could be
`输入框`). Other lines, such as the text alone, go as before: the text comes from the planner, which your own steps
turn off, so such a step is handed back to you. For example:

```text
tap the search field
type 今天天气很好
```

The run follows which of your lines it is at: the one after the last line something was done for, once the screen
changed after it (an app opened counts though the screen stayed: it was in front already). It types a line's text only when it is at that line, whatever the model reading the screen chose
for it (TYPE however unsure, or an unsure action on that line), and only if all of these hold:

- the step is the model's own (with TypeSafe's Jev, a step and an action Jev picked, not the ones Manina took to be
  due);
- so far in the run, Manina has not tried to type the text of a step it was unsure of, no typing from your lines has
  failed, no line with the same text was typed this way, and you have not been asked anything.

The model choosing a line past a line to type that the run is at, not typed yet, types that line first. A TYPE, or
an unsure action, for a line to type that the run has not reached does the line it is at. A TYPE for a line that
taps, presses a key (`Press Enter`, `按回车`) or opens an app does that line: its target is looked for on the screen
and tapped, the key pressed, the app opened; so does an OPEN for a line that names no app, and a KEY for one that
names no key. When the phone says no field had the focus, the line before (the tap on the field) is done once more
and the text typed again, before the step is handed back.

The text goes into the field that has the focus, as any text Manina types (on an iPhone, only once a keyboard is seen
up on a screen that holds still; with none, nothing is typed and the phone says no field had the focus): the field's contents are not checked, a
few characters do not come out as written (on an iPhone a Tab moves to the next field and some full-width marks
become their ASCII ones), and a text can be left partly typed when typing fails. Put the tap on the field in a step
of its own before it. Everything else is as without this feature.

A message changes the task from the run's next step on; the step in flight finishes first. A plan that a planner
wrote is written again with it. When it is not (your own `--steps`, no planner, or a planner that cannot answer) the
plan stays, the run says so, and the model that looks at the screen still gets the message with the goal.
`manina send "MESSAGE" --run ID` (and `manina ask` and `manina stop`) names one run when several are going on (`manina runs` lists them with their ids).
A run takes up to 50 messages, 10 waiting at a time. The models get the goal with every message sent so far, and
the Manina account takes 1,000 characters of that at most, trimmed and counted as JavaScript counts them (an emoji
such as 😀 is two). A goal longer than that is refused when the run starts (400 from `POST /runs` and
`PUT /intents`, and by `manina run` and `manina intents add` before anything is sent); a scheduled intent saved
before this rule is refused when its time comes, before the phone is taken. A message that would take it past that,
however long, is refused when it is sent (422), so the run goes on with what it has.

A message is never an answer to a question the run asked, but it changes what the question was about: when one
comes while a question waits, the run takes it up as soon as the question is answered, sets the answer aside (yes
or no), and decides again from the next screen for the goal with the message. So a yes to "Is the goal done?" or
to a step that pays, given after a message came, ends nothing and does nothing.
A question about a step Manina is unsure of takes `y`,
`n` or Enter, typed after it appears. A question before a step that publishes, sends, pays or deletes shows a
four-digit code and is a yes only for that code: nothing typed ahead of it can be one. And once a run was sent a
message, mode `auto` asks before every such step: the message may have taken back what the goal asked for, and
words alone do not tell.

`manina ask` prints the goal, the plan, the steps decided and what the run is doing now, without pausing or
changing it. Manina's own models do not answer questions in words, so with only the Manina account connected,
`manina ask "QUESTION"` returns an error directing you to `manina ask` (see [Advanced](#advanced-models-of-your-own)).

## What it asks before doing

A run stops before a step that pays, places an order or deletes something: the **safety stop**, on by default.
`manina safety off` turns it off for every run (`manina safety on` back on), and `--no-safety` for one run
(`--safety` turns it on for one run). When it stops, the run ends as `needs` with failure code `final_step`, and says
it was a safety stop and how to turn it off. In a terminal it asks instead, and goes on when you say yes.

The safety stop is one of three **modes**: `manina mode ask|auto|always`, or `--mode` on one run.

| Mode | A step Manina is unsure of | A step that sends, posts or confirms | A step that deletes | A step that pays or places an order |
|---|---|---|---|---|
| `auto` (default, safety on) | does it | does it | does it when the goal says to delete and nothing in it says not to, and a planner that tags its steps does not say the goal does not ask for it; else asks you | asks you |
| `ask` | asks you | asks you | asks you | asks you |
| `always` (safety off) | does it | does it | does it | does it |

- **Paying or ordering asks, except in `always`.** 立即购买, 结算, 提交订单, 确认订单, 付款, 支付 (not 支付宝), 转账,
  充值, 红包, Buy, Buy now, Checkout, Place order, Pay, Purchase, Subscribe, Top up, and money sent ("Send 20 USD").
  A price named in a step ("加入购物车（¥12.80）") is not paying. Only `always` pays without asking.
- **Read-only goals leave switches alone in every mode.** When a step describes changing a switch and the goal
  only asks a question or asks to view something, the run stops with `needs` and `final_step` before the tap.
  Ask for the change explicitly if you want it. This check uses the step and target descriptions, so it can miss
  a switch the model describes as an ordinary button.
- **What one tap undoes never asks**: adding to a cart or favourites, a search, choosing a spec or a quantity, clearing
  a field.
- **In every mode, an irreversible button is not tapped twice.** A button that places an order or pays (下单, 提交订单,
  支付 but not 支付宝, 付款, 购买, Pay, Place order, Buy, Purchase, with 确认/立即 before them or an amount after them)
  is tapped at most once a run; a send or submit button (发送, 提交, Send, Submit) is not tapped again while the
  screen has not changed since. The run then ends as `needs` and says to check on the phone whether it went through.
- **In every mode, nothing is added twice.** A button that adds or saves ("+" on its own, Add, Save, Create, 添加,
  保存, 新建, 创建, 新增), once tapped with the screen changed after it, is not tapped again at the same place on that
  page (the list it added to) unless the plan names it in more steps than it was tapped for. A step named with those
  words but tapped elsewhere, or on another page (the form "+" opened), is tapped, and a step named by the goal itself
  takes its button from its plan line; a plan written again starts the count again (a plan of keys done in order,
  such as a sum on the calculator, is not held to this). When every adding step of the plan took, the screen is
  checked against the goal, and the run ends as done when it is (with no planner that sees the screen: when the plan
  ends on an adding step). Else it ends as `needs` and says to check on the phone what was added.
- **Adding to a cart or to favourites never asks** (加入购物车, 加购, 收藏, Add to cart, Add to bag, favorite, wish list):
  it is undone in the cart or the list. That holds with a price in the step, its spec sheet's 确认, or what not to
  tap ("点击加入购物车，不要立即购买"). A step that also checks out, pays or deletes still asks (立即购买, 结算,
  提交订单, 付款, Buy now, Checkout, Place order).
- **In every mode, nothing goes into the cart twice from one page.** With a goal about a cart, the screen is read after
  each tap for the shop saying the item went in (加购成功, 已加入购物车, Added to cart). A tap to add to the cart again
  on that page is not made: the screen is checked against the goal, and the run ends as done when it is. Asked once
  more on that page, it ends as `needs`: a quantity is changed in the cart.
- **A sort, a filter or a switch is not tapped twice for its step.** Once its tap changed the screen, a second tap at
  the same place for the same step (销量, 排序, 筛选, Sort, Filter, a switch) is not made: the screen is checked against
  the goal instead.
- In `ask`, a step that spends money, sends, publishes or deletes is known by its words, anywhere in the step, however they
  are spaced or hyphenated ("Top-Up", "TopUp", "点击 付款"). Spending money includes paying, buying, ordering
  (any "order": "Tap Order"), subscribing, transferring, topping up, donating, tipping, red packets and any amount, a
  number next to a currency either side: a sign, a currency word, singular or plural, or any three capital letters
  ("Buy", "Send $20", "Send 20 USD", "Send 20 CAD", "20 euros", "5 bucks", "购买", "转账", "订阅", "充值", "红包",
  "100元", "50英镑", "20块"). A step that sends money is a money step. "发" followed within four characters by what is
  sent ("给小王发消息", "发一封电子邮件") sends. Deleting includes any word for doing away with something ("Empty Trash",
  "Clear history", "Remove", "清空", "清除", "移除"), so "Clear search" asks too.
  A step can simply open or view a place without asking. In that case it starts with open, view, go to, show, 打开, 查看 or
  进入, taps nothing (no tap, click, press, hit, select, choose, button, 点, 按, 选), adds no other action (no and,
  then, 然后, 并, 再, 接着), and only the place it opens may be named by such a word ("打开订阅列表", "Open Order
  history", "打开我的订阅"). "打开微信发送消息", "Open the order and pay" and "Go to the Pay button and tap it" are final
  steps. The words that made a final step in earlier versions still make one wherever they are, a place's name too:
  publish, post, send, pay, purchase, delete, submit, confirm (in any form), 发布, 发表, 发送, 付款, 支付 (not 支付宝),
  下单, 删除, 提交 and 确认 ("Open Purchase History" and "查看发送记录" are asked about in `ask`, as before).
  The exception is submitting a search ("Tap search or press Return to submit", "提交搜索"). "Tap Submit",
  "Submit the search feedback form" and "Search the cart and tap Checkout to submit" still ask.
- In `auto`, a step that sends, publishes or deletes is done unasked only when both hold: the goal has the verb (send,
  sent, sending or 发送; post, publish, 发布 or 发表; delete, deleted or 删除; but not 发给 or 删掉, so "总结小王发给我的消息"
  and "恢复昨天删掉的便签" ask), and the goal has no word that says not to anywhere
  in it (not, cannot, n't, no, never, without, avoid, refrain, skip, stop, cancel, forbidden, prohibited, 别, 不, 没,
  勿, 莫, 无需, 禁, 取消 and the like). Words that only
  contain one ("帮别人发送", "分别发送") ask too: Manina would rather ask once too often than miss a "don't". A goal
  that reads, views or looks for something (view, read, check, review, look at, see, show, open, find, search, 查看,
  看看, 看一下, 浏览, 阅读, 读, 检查, 打开, 找, 搜索) asks as well: in "查看小王发给我的消息", "查看昨天删掉的便签" or
  "Read my previous post" the verb names what is looked at, not what to do. So does a goal that also does it
  ("打开微信发送消息给小王"); "发送消息给小王" does not. A step that only confirms ("点击确认", "Tap Submit") asks.
- On top of that, `auto` asks wherever earlier versions asked: a step with one of their words above is done unasked
  only if the goal has the same kind of word and none of not, never, without, n't, 不要, 不用, 不必, 无需, 别 or 勿. So no
  step is done unasked that an earlier version asked about; a test checks it for every goal and step in the tests,
  against a copy of the earlier rules.
- A planner of your own model also tags each step it writes with its kind (none, send, post, delete or pay) and
  whether the goal asks for it. In `auto`, a step it tags as not asked for, as none or as pay asks, even where the
  words above let it through: in "总结小王发送给我的消息", "恢复昨天删除的便签" and "Summarize my previous post" the
  verb is what happened, not what to do, and only the planner can tell. A tag only adds questions, never takes one
  away: the words above are read on the step both with its tag and without, and a tag is one only at the line's end
  after a space. A step with no tag (your own steps, a planner that answers without tags, the Manina account's planner
  for now) is decided by the words alone.
- With nobody to ask (a schedule, a pipe, `--json`), a step that would be asked about is left for you, and the run
  ends as `needs`.

A run ends as one of:

| Ends as | Means |
|---|---|
| `done` | the task is finished; the only one that exits 0 |
| `needs` | the actor needs help, the phone can't do a step, or five consecutive steps do nothing on an unchanged screen. A run can also hand back repeated actions or a task whose completion it couldn't confirm (see below). In `ask` mode, the run asks for help when someone can answer. |
| `error` | something failed |
| `stopped` | it was stopped: `manina stop`, Ctrl-C in the terminal of `manina run`, Esc twice or `/stop` in `manina`, Stop or Esc twice on the page of `manina web`, or `manina serve --stop` (every run) |
| `max_steps` | it was not done within `--max-steps` steps (said as `step limit`) |

With Manina's own actor, a busy model does not end the run as `error` at once. When Manina answers the actor's
request for a step with 502, 503 or 504, the run waits, then asks the actor again about the same screenshot,
provided the screen still looks the same (it takes a new screenshot only to compare), up to three times. It waits the
seconds of the answer's `Retry-After`, or else about 1, 2 and 4 seconds, and starts no ask later than 20 seconds
after the first busy answer; a `Retry-After` that would end past that is not waited. Nothing else of the step is
done again, and it is still one step toward `--max-steps`. If the model is still busy, or the screen no longer looks
the same, the run ends as `error` as before. Stopping the run ends a wait at once, and no further ask is made. A
call refused is not asked again. A call that gets no answer in its 25 s, or loses its connection, is sent once more
by the client before anything is done on the phone, with the same Idempotency-Key: the API gives the answer it made
for the first try again, billed once. The model's calls (find, act, plan) go straight to the nearer of Manina's two
regional gateways, `sg.llm.manina.ai` or `us.llm.manina.ai`, not through `api.manina.ai`: when a command or the
server starts, and again after ten minutes without a call, both are asked for `/v1/status` at once (2.5 s at most)
and the first to answer is used for the whole run; when neither answers, the calls go through `api.manina.ai` as
before. A screenshot goes gzipped. A find or a step's act still unanswered after 4.5 s is sent to the other region
alongside it, with the same Idempotency-Key, and billed once. A locate or act that a gateway's `/v1` route refuses for
credit (402) is asked through that gateway's `/api/playground` passthrough instead, where a new account's free credit
can pay it without leaving the regional route; a 402 from the passthrough itself (including plan) is final and
returned at once. Each model call carries the timings of the
one before it (`X-Manina-Prev-Step-Net`: its milliseconds here and at the gateway, timeouts, retries, host and route;
nothing of the screen or the task). `MANINA_API_ROUTE=edge` keeps every call on `api.manina.ai`. On insufficient credit (402),
check that the browser account matches `manina auth` before [adding credit](https://manina.ai/account/billing?amount=10)
($10 minimum). Check the balance with `manina auth` or `/auth`, inspect the current phone screen and retry only the
remaining steps. Each
ask again is a new actor call, charged like any other. A 503 from Manina's API is not charged, but if an answer was
lost on its way back after Manina had charged for it, the next ask is charged too: up to three extra actor charges
for one step.

On every phone (an iPhone, an Android phone, a simulator) a run does the same:

- The run takes up pending messages after the first plan and before accepting the actor's `done`.
  For a simple integer calculation on an iPhone, Manina also reads the large number on the portrait Calculator
  display. A different or unreadable value ends the run as `needs`, even if the planner says the task is done.
  With a planner that sees the screen, it asks the planner to check completion when the actor says `done` (up to 30
  times per run, so a task of many pages gets a plan for each, and never twice with nothing done in between), and
  for the repeated steps below (up to three times per run), with automatic planning and with your own steps
  (`--steps`) alike. The Manina account planner receives the screenshot. A chat planner receives the screenshot for a check
  only when it is the actor's own model and takes pictures. With no planner (`manina model planner none`), or a different or
  text-only chat planner, the actor's `done` stands. When the planner returns remaining steps, the actor starts
  those steps with fresh history. The planner can still see the five most recent actions across that reset. Your
  own steps are never replaced: when a check finds the goal not done, the run goes on with your steps and the
  actor's history as they were, and the remaining steps the planner returned are not used. When the goal asks to
  find something out (a number, a name, a rating), the check says it with its answer, and the run ends with it: a
  line under `done`, and `text` with `--json`. A run configured to check completion ends as `done`
  in one of two ways: the planner's check confirms it, or, when no check can (the planner becomes unavailable,
  including a quota error before the first check; a check fails or times out; or the actor reports completion
  again after the checks are used up), you say so. Only in mode `ask` with someone following the run: it asks you
  whether the goal is done; yes ends it as `done`, no asks you to do it on the phone and continue. In mode `auto`
  or `always`, or with nobody to ask, it ends as `needs` with failure code `not_done`.
  Reporting completion again without acting on a disputed result leads to a hand-back.
- A goal that begins by opening an app Manina recognizes ("打开地图，…", "Open Settings and …", "打开 Safari, …")
  starts from the Home Screen, so what the last run left on the screen is not taken for this one's work. Manina's
  model opens the app first, and the first plan is written once, from the app's own screen (by the actor, as above, or
  else the planner). If a different goal
  gets a plan that only opens an app, the planner writes the rest as soon as the app opens. Your own steps (`--steps`)
  start where the phone is.
- With automatic planning, if the next action would open the same app again or press Home for a third
  time in a row, Manina checks the current screen against the goal first. It follows the remaining plan
  or hands back when no check is left. With your own steps (`--steps`), an app asked for again just after it was
  opened is checked once, then the run is handed back.
- Where two taps at the same place changed nothing, or the actor is guessing twice on a screen that stays the
  same, the run does not go on repeating: when the step goes back it goes back the phone's own way (on an iPhone,
  `back` as above), else it plans again from the screen, else it asks you (with nobody to ask it ends as
  `needs`, stuck).
- Where it alternates between two pages over five screens (A → B → A → B → A), or
  it has done the plan's last step and goes back to an earlier one, the planner is asked whether the screen shows
  the goal done. A confirmed check ends the run. Otherwise the actor follows the remaining plan (or goes on with
  your own steps). If a cycle is detected with no visual planner or no checks left, the run asks you or ends as
  `needs` with failure code `stuck`. If the check fails, the code is `not_done`. This also applies with
  `--max-steps 0`.
- A plan with the same key twice (the keys of a sum on a calculator, a number with a digit twice) is done
  in order, one step at a time: the actor is shown only the step that is due, and the next is due once the screen
  changed after it. Clearing an empty calculator with AC or C can leave the screen unchanged, so the next key
  is due after one tap. When every step is done, the planner looks at the screen and writes the steps that come after,
  or says the goal is done: this is how a task longer than one plan (12 steps) goes on, and these looks are not
  among the three checks. Such a plan is also written again once, when the app it opens is in front: the first plan
  is written on the Home Screen, so what the app still holds from before is seen only then: it is kept when the goal
  goes on from it ("multiply that by 2"), and cleared first only when it would spoil the result (an unfinished sum
  under a new calculation). While the planner looks, the actor is already asked about the plan as it stands: its
  answer is used when the plan stays as it was, and set aside when the plan changes (one more ask of the actor, counted
  in the run's calls). Not when Manina's model wrote the plan, which gives its first action with it.
- On an iPhone, when the plan spells out a calculation one key at a time, the run tries consecutive digits and
  arithmetic signs on the keyboard together. It checks the screen before advancing the plan. If two settled pictures
  show no change, the run taps the first key in that same step and uses taps for the rest of the run. For a
  right-hand operator, it can tap the exposed left side to avoid the floating AssistiveTouch button. A plan of
  digits alone stays on taps. The same display check applies to keyboard and tap input.
- Lines of a plan that each only tap one thing by its name ("Tap 7", `Tap "Wi-Fi"`), each another thing, and none
  that sends, pays, deletes or posts, are found ahead: tapping a key of a keypad, or on a page the tap before left as
  it was, the run finds each such line after it on that same screen while the tap is made: in one call where the API
  takes several targets, else one locate per line, three at a time in the plan's order. Each is then tapped where it was found, without asking the actor, for as long as each tap changes the
  screen only as a key's press does; a new page or a sheet over it ends it, and the actor is asked about the screen
  as it is.
- Where the actor goes back a second time to an earlier step of a plan than the one it was at, the planner is asked
  the same way before anything more is done, and writes what is left from the screen.
- The planner is asked the same way before a fifth tap in a row at one place for one step of the plan, whether or
  not the screen changed in between (a button that opens and closes a menu), and before a ninth action in a row for
  one step (a swipe on a page that has no more). Not for flips: taps at one place on the same page that each leave
  new text on the screen (Next on a stack of cards), read on this computer, count as changing it, up to 40 in a row.
- A wait the actor is unsure of is waited, not asked about: it does nothing on the phone. The same unsure wait again,
  at the same confidence on a screen that did not change, is handed back as any unsure step is.
- A step that names an app ("Open Settings") is opened through the phone's search whatever op the actor gave with
  it, except for an app the run opened already, unless the Home Screen shows. An unsure step on the Home Screen, for
  a goal that starts in an app ("Settings > General > Keyboard", "Open Notes and …"), opens that app instead of
  ending the run. A step text that is the goal itself is no step of a plan. Each such change of the model's op is
  one `rewrote OP→OP (why)` line in `server.log`.
- With your own steps, a tap the actor is unsure of (confidence under 0.5) for a line that taps is made where the
  model finds that line's target on the screen, not where the actor pointed; when the model does not find it there,
  the step is handed back as one Manina is unsure of. Without your own steps such a tap is made where it was chosen.
- With your own steps, an actor that finds nothing to tap (lost, or a tap with no place for it), at whichever line,
  has a planner that sees the screen check it against the goal: found done, the run ends as done.
- With your own steps, the last line, a tap that changed the screen, chosen again on the page it opened is not tapped
  again: the screen is checked against the goal, and found not done, looked at once more and checked again before
  the run hands back.
- With an automatic one-line plan for a single swipe ("swipe up once") or a bookmark ("add this video to
  favourites"), Manina checks the result after the first action. If it cannot confirm the change it ends as
  `needs` with `not_done`. For a video swipe, where the computer can read the screen, unchanged text also
  prevents a moving picture from counting as a new video.
- A swipe after which only what plays on the screen changed (a video), its text reading as before the swipe, moved
  nothing, and counts as a screen that did not change: two in a row and the planner writes the plan again. After
  two such swipes in a row, a check that finds the goal done is not taken: the planner writes the plan once more
  from the screen, and with nothing more to do the run hands back. This needs the computer's text recognition
  (Mac or Windows) and a phone whose screen it sees at once (an Android stream, an iPhone).
- A swipe the planner wrote as a step with this very screen in front of it is made, the way the step says, once a
  screen, however unsure the actor is of it: the planner saw the screen. (A planner that is only shown the screen
  when it checks counts only for the plan it writes then.)
- On the iPhone Home Screen, drag one app onto another to create a folder. A stack of apps can go into
  an existing folder but cannot create one.
- The actor's own gestures and keys are made as it gives them (`MANINA_ACT_V2=0` asks it for the older set only): a
  drag with both of its ends on the screen goes from one to the other with no further look (a slider, a progress bar
  or a map pressed a moment and moved; a row or an icon held a second to pick it up, then let go over its place soon
  after, or after 3 s over another icon to make a folder; a slide to a time or a percent the plan or the
  goal names is read back on this computer and, short of it, slid again, up to three times while each slide brings it
  closer); a scroll at a place (a
  time wheel, a half sheet) is a slow stroke from there, a few rows at a time; a double tap, a long press and a right
  click (made as a long press) where it points; keys pressed together (`cmd+space` for Spotlight) on an iPhone or the
  Simulator; and the text it gives to type and the app to open, without asking the planner for them (as before with
  `MANINA_ACT_PLAN=0`). An answer of the older set is taken exactly as before. On an
  iPhone with touch, a step of the plan written as "Pinch out on X to zoom in" or "Pinch in on X to zoom out" is made
  with two fingers around X, once per step. A hover, and anything else the phone cannot make (keys on Android), goes
  to the planner, which writes that step another way.
- Where the actor stops before a step that pays, sends, deletes or signs in, the run does not take it for an unsure
  step to guess again. A send or a delete the goal itself asks for is found and tapped under the rules above; anything
  else, and every payment and sign-in, is left to you with the actor's reason: never confirmed for you.
- Single-finger prediction defaults to `adaptive`. The model can predict follow-up actions for text entry,
  consecutive keys, form controls and dismissing several dialogs. Ordinary page navigation still asks for
  one action at a time. A recent zero balance also selects one action at a time.
  Start the server with `manina serve --act-predict off` or `MANINA_ACT_PREDICT=0` to turn prediction off.
  Use `on` or `MANINA_ACT_PREDICT=1` to request predictions whenever available. Restart a running server
  with `--act-predict adaptive` or `MANINA_ACT_PREDICT=adaptive` to restore the default.
- Before typing a predicted value, Manina checks for matching text in the focused field. After a predicted
  action reaches the target, the visual planner can check the result directly. On a tour of named pages,
  Manina tracks the titles it has seen. A link on a parent page does not verify a visit to the child page.
  When Manina can read a predicted target row, it checks the row again just before tapping. If the row
  moved while the page loaded, the model gets a fresh look at the screen.
- A test switch for Manina's beta model: `MANINA_ACT_MODEL=beta` asks it in place of the actor (the plan as
  before), `MANINA_ACT_MODEL=beta-goal` with no plan at all (no first plan is written; the model plans for itself).
  Its one line of thinking, on the steps it thinks on, is kept with the step (`think`). An op of its that this client
  cannot make hands back as an unsure step. Unset, nothing changes.

`--max-steps` defaults to **100**. It caps the whole run, even while the phone is making progress.
Opening an app can use a step before the model checks the result. At the limit, inspect the returned screen
before repeating an action. For an explicit cap reached by `run`, `--json` includes the limit in `data.maxSteps`.
For a single tap, use `manina find "WHAT" --tap`. `--max-steps 0` removes it. The value is digits only: an empty `--max-steps=` is refused, not taken for 0, and so is a number too large to be exact.

## Limits

What the phone and the computer must be:

- An iPhone without a Home button (iPhone X or later, Face ID): one with a Home button is not supported.
- An iPhone and a Mac or Windows PC on the same Wi-Fi (the same network name: a phone on another network of the same
  router does not see the receiver). The iPhone path has been tested on Apple silicon and on Windows 11 (x64) with the
  PC's built-in Bluetooth. The Intel Mac package includes the same helpers.
- On Windows: Bluetooth that can be a peripheral (Bluetooth LE; nearly every PC from the last years; `install.ps1`
  says it at the end of the install when this PC's cannot, and `manina iphone pair` ends at once). A PC without it
  can use an Android phone over USB, or an iPhone held by another Mac or PC
  ([Remote access over Tailscale](#remote-access-over-tailscale)); a USB Bluetooth adapter with the LE peripheral role
  may work too: the ASUS USB-BT500 is
  [reported to](https://github.com/abhishek-raj/windows-ble-hid#adapter-compatibility), generic CSR 4.0 ones are not
  (neither tried by us).
- On Windows: one computer called Manina on the network. Two receivers of the same name (a Mac and a PC both running
  Manina) are told apart by neither the phone nor Manina.
- The iPhone mirroring to the computer (**Screen Mirroring > Manina**). It has to be chosen again each time the Manina
  server restarts (not after `manina serve --restart`, or after an update that did not change the receiver), and `manina doctor` says when it is not.
- For touch, check Zoom at 1.0× on the iPhone, Maximum Zoom Level at its lowest, Show While Mirroring on where available and the controller hidden. For the pointer, turn on AssistiveTouch and turn off
  **Always Show Menu** to hide its floating button while connected.
- For Chinese text, the Simplified Pinyin keyboard among the iPhone's keyboards.
- The phone unlocked: Manina does not get past the Lock Screen's passcode.

When using the phone:

- There is no command for an agent to open an app: it goes Home and taps the app's icon (a tap on its label does
  nothing), or hands the task to `manina run`.
- Signed in, `tap --text` is found by Manina-4B-Lite, as `find --tap` is. Without the account, or when the model
  does not find it, `tap --text` and `wait` match what the computer's text recognition reads (the Mac's, or Windows OCR), which can
  misread small or stylised text; they need the computer's helper. On Windows, Chinese text needs the Chinese
  (Simplified) language added in Windows' settings. `tap --text` taps nothing when the label is missing, there
  twice, still moving, gone in the last look before the tap, or, on iPhone, when the screen turns or the pointer
  is not seen inside the label on the picture that shows both. On iPhone, `drag` lets go where it pressed when what
  it pressed on did not come along (a long-press menu that took the press), so it never lets go over a menu's button.
  A system slider's knob is never seen to come along, so that check would undo the slide: drag a system slider with
  `--slider`, which lets go where it went. A picker wheel (a date or time picker) or a list that scrolls inside the
  page is scrolled, not carried: drag it with `--scroll`, a vertical drag paced to the distance and slowed at its end
  so the wheel does not fling past, with no check that something came along and no second try. `--slider` and
  `--scroll` go one at a time.
- On iPhone a newline at the end of `type`'s text presses Return and can send a message. From a Mac, text with a
  newline inside it or a character no key makes (an emoji, an accented letter) goes in through the Mac's clipboard
  as `paste` does, line breaks and emoji kept; when that paste does not show and the keys can make the text, it is
  typed instead. From Windows every newline presses Return and an emoji is refused: keep drafts on one line there. In ordinary shell quotes, `\n` types the two characters.
- `paste "TEXT"` is for an iPhone driven from a Mac, when `type` cannot get the text in (a character not among the
  candidates, a field the keyboard does not reach; `type` already pastes emoji and line breaks itself): it puts TEXT on this Mac's clipboard, waits 6 s for Universal
  Clipboard to carry it to the phone, presses Cmd+V, taps Allow Paste when iOS asks ("… would like to paste from
  …", which it does for a paste from another device), reads the field back as `type` does (text the screen showed
  before the paste is not confirmed by it), and puts back the text the Mac's clipboard held. A picture there is not
  put back: it is replaced. When `type` fails, paste only the part it did not put in.
  The Mac and the iPhone need the same Apple ID (with Handoff off on the iPhone, our test 13 Pro still had the Mac's
  clipboard). From Windows, and on Android, it is refused (on Android `type` already puts any text in).
- On iOS 16, `back` has no gesture: it taps the back button it reads at the top left. Where there is none with
  text (an icon alone), it says nothing went back; tap the way back with `manina find "the back arrow" --tap`.
- Passcode, password, Face ID and verification-code screens are yours to get past: the skill tells the agent to
  stop there and ask you.
- Use one server for a given iPhone. Clients find their server in the same config directory. Each server
  refuses a second run or direct agent command on a busy phone. Separate servers do not share that lock.

**Android** goes through `adb`. From a Mac or a Windows PC the screen arrives as a video stream
([scrcpy](https://github.com/Genymobile/scrcpy)'s server, run on the phone through adb, decoded by Manina's helper on
the computer), about 40 ms a frame instead of 400 to 1400 ms for a screenshot. From Linux the same code uses
screenshots, and is not tried yet. Without adb, `manina android setup` downloads Google's
[platform-tools](https://developer.android.com/tools/adb) (one release, checked against the SHA-256 Manina carries)
into Manina's config directory, where every command finds it; adb already on the PATH is used first. Then turn on USB
debugging, plug the phone in and tap Allow on its prompt; `manina doctor` says which of these is still missing
(Wi-Fi: `manina android pair HOST:PORT CODE`, then `manina android connect HOST:PORT`). Where the phone allows it, taps
come from a touch screen of the phone's own (UHID), not injected events. With
[ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard) on the phone (installed; it need not be the keyboard in use),
text is typed by it and the phone's own keyboard put back afterwards, which works whatever keyboard the phone has.
Without it, text in any language is pasted on Android 7 and later, and Android 6 and earlier type only ASCII, and
only with an English keyboard (a pinyin keyboard such as Sogou keeps the letters in its candidate bar).
Xiaomi phones also need Developer options > USB debugging (Security settings); `manina android` says how the phone
is driven and what is missing. The Android emulator works the same way.

**iOS Simulator**: on a Mac with Xcode, a booted simulator is a phone too (`--phone simulator[:UDID]`), for
trying Manina without one. With several kinds connected, `--phone android[:SERIAL]`, `--phone iphone` or
`--phone simulator[:UDID]` says which one (`iphone:NAME` among several iPhones).

## Learning a navigation task

Manina can learn the way through a task it has finished and checked, and reuse it the next time the same task runs on
the same phone. It is **on by default for Android phones**; `MANINA_FLOWS=1` turns it on for iPhones and other phones
as well (not yet the default there), and `MANINA_FLOWS=0` turns it off everywhere. Set these in the **local
server's** environment before starting it. `MANINA_FLOW_EXACT=0` keeps saved intents only (no free-form repeats).

**Saved intents.** Run one with `manina intents run NAME`. A successful run with a checked DONE compiles in the
background, and the next run of that intent can use the saved steps. To learn from an earlier checked run instead,
first save its exact goal, with the same steps if the run had any, then run `manina intents learn RUN_ID NAME` on
the same computer. Use the full ID from history. The learn command waits for compilation. Schedules do not learn or
replay.

**Repeated tasks.** CLI and MCP runs also learn and reuse a path on the same phone for the exact goal (trimmed and
Unicode NFC), supplied steps and app. A goal is learned when it runs again (it is in this computer's history for that
phone); that run's DONE is checked by the planner even when the model is sure, and the run after it can use the
saved steps. A task run once is never learned. A goal that names no app uses the app the learned run opened. A
similar goal (another contact, another order of places) never matches. At least half of the taps must pass
compilation's self-check, and the rest are left to the model on each run. Learned steps can be taps, typing, swipes
in any direction and Back. A typed step replays only the exact text the learned run typed. Goals and steps that pay,
send, post or delete, edits during a task, unverified endings and runs whose screen was read again before an action
are excluded. See [data sent for compilation](data.md).

The service looks at a fresh picture for each step, and every step that is not replayed is chosen by the model as
usual. A step the screen moved under before it was made is asked again. One inline recovery goes on with the saved
steps; a second in a row hands the run to the ordinary loop. After a saved app launch, the next step waits until the
app is on the screen. A tap on a found row lands where the learned run tapped across it (a label, or a switch at the
right). A step that pays, sends, posts or deletes, or is marked as sensitive, stops for the person before anything
is asked, and so does a request for approval, even with safety off. To forget every learned path, remove
`learned-intents.json` from the config dir.
Finishing the saved steps still requires a visual check. Each replayed step records its time as `flow_ms`.
Two further switches allow local shortcuts on a matching flow. With
`MANINA_FLOW_KEYPAD=1`, calculator digits 1–9 can use a grid anchored by two model lookups and
checked against visible digits. With `MANINA_FLOW_SCROLL=1`, repeated upward swipes in Settings
can stop when the target appears. Its tap still needs a model lookup. Both stay off by default.

For the offline regression gate, run these separately. A failure returns a nonzero exit status.
Use the development split to change the policy. Use the blind split only for evaluation.

```sh
MANINA_REPLAY_BENCH=1 manina replay-bench dev
MANINA_REPLAY_BENCH=1 manina replay-bench blind
```

## Intents as steps

An intent can be a list of steps instead of one goal: `manina intents add NAME --flow FILE` saves a JSON file of
them, kept on this computer only (not shared with the account), and `manina intents run NAME` does them one by one.
A flow names the inputs it takes, the app it starts in, and phases of steps:

```json
{
  "version": 1,
  "inputs": { "text": { "type": "text", "max": 500 } },
  "start": { "app": "Notes", "home": "the Notes title above the list of notes" },
  "phases": {
    "write": [
      { "do": "tap", "what": "the new note button at the bottom right", "check": "an empty note" },
      { "do": "type", "text": "{{text}}" }
    ]
  }
}
```

```sh
manina intents add "Quick note" --flow note.json
manina intents run "Quick note" --set text="Buy milk" --json
```

- **Steps.** `run` (`goal`, `steps`, `maxSteps`, 12 by default) is a run as `manina run --mode auto` does it
  (`--mode` sets another). `tap` and `see` find `what` with Manina's model (as `manina find` does) and look again
  up to 3 times, 1.5 s apart. An `optional` tap is made only when the model is sure (0.9) the thing is there, and
  else skipped. `type` types `text`; `paste` puts it in as `manina paste` does. `use` does a phase of another flow
  on this computer (`{ "do": "use", "intent": "Save video", "phase": "save" }`), from that flow's start.
- **Pages are judged by the planner.** `home` and `check` name a page ("the notes list"), and Manina's planner is
  asked whether the screen shows it, the way it judges a run's goal done (`POST /check`, one planner call). Locate
  alone would find the nearest look-alike: inside a note, "the notes list" is the back button, at 0.98. With no
  planner that sees the screen, a page counts as seen only when locate is sure (0.9) and what it found is not the
  back or close button.
- **check** is what the screen shows after a step. It is looked for 1.5 s after it, and when it is not seen a tap
  is done again, up to `tries` (3) times. `once` is never done again; `then` is a whole step done right after the tap
  (for a control that shows for a few seconds), checked by its own `check`.
- **Inputs** are filled into `{{name}}`. A missing one, one longer than its `max`, a key the flow does not take,
  and `{{name}}` with no input are refused before anything is done; so is a flow with a field it does not know.
- **start**: the app is opened first, on whatever page it was left. When `home` is not seen, one run tries to get
  there; when it is still not seen, nothing more is done.
- **Phases and approval.** `--phase` names the phase (the first by default). After the phase named by `approval`
  ends done, a person says yes with `manina intents approve NAME [--phone P]` within 15 minutes (this is what an
  approval step in n8n calls), and the phases after it run only in the 15 minutes after that yes, on this computer,
  for this flow and `--phone`. A later phase does not open the app again: it goes on from the screen the person
  approved. A `final` tap (a publish, send or payment) goes only in a phase after the approval phase: the target is
  looked for once more right before it is tapped, it is never tapped again, and it uses up the yes. Before the
  approval, a tap of the flow's own (not one of a flow it uses) whose target the model places on a later `final`
  step's target, found there at 0.9 or more, is not made when the planner also says the screen shows that target
  (or no planner can say), and the phase ends as `needs`.
- **Result**: each step with `n`, `do`, `ok` and `why`, and `status` `done`, `needs` (the phone did not show what a
  step needed) or `error`. The exit code is 0 only for `done`. The usage stats count the command alone.
- **n8n.** The [n8n template](https://n8n.io/workflows/25207-post-instagram-reels-and-tiktok-videos-from-iphone-with-manina-ai/) posts a video to Instagram Reels or TikTok from your iPhone with a flow like this ([Setup guide](https://manina.ai/docs/n8n)).

## Live steps

Some screens need fingers kept down and moving: a video's timeline, a slider, a map, a drag onto a folder, a game's
joystick and its fire button. `manina live` runs such a screen from a recipe. Manina's model is asked where the
recipe's things are several times a second, and between its answers two pointers stay on them. Nothing in the CLI
knows an app: a recipe names things in words and says what each pointer does with them. Live steps are off unless
you run one: no other command, flow or run uses them. iPhone only (Bluetooth touch, see
[How the iPhone is driven](#how-the-iphone-is-driven)).

**Experimental.** Live steps are new: a recipe's fields and the rules below may change between releases, and a
session is only as good as the model's answers on that screen. Try a recipe with a short `--seconds` first.

```sh
manina live check recipe.json                    # check a recipe's form; the phone is not touched
manina live learn "Scrub video" draft.json       # look at 6 pictures, keep what stays put, save as an intent
manina live learn "Scrub video" draft.json --seconds 30 --replace   # a recipe with no `until`; over an intent of that name
manina live run "Scrub video" --seconds 20       # run it; Ctrl-C lifts both pointers
manina live run recipe.json --seconds 60 --side left
```

| Option | |
|---|---|
| `--seconds N` | how long a session runs at most. With none, it runs until the screen shows the recipe's `until`, or Ctrl-C |
| `--side left\|right` | which side of a landscape picture the top of the phone is on. The mirrored picture does not say, and the same app can come up on either side: a wrong side lands every touch mirrored through the middle |
| `--phone P` | the phone, as for every other command |
| `--json` | one line per tick and one for the end, instead of the three lines redrawn in place |

A recipe:

```json
{
  "version": 1,
  "app": "Maps",
  "targets": { "pin": "the red pin" },
  "at": { "centre": [0.5, 0.45] },
  "pointers": [ { "id": 1, "drag": { "anchor": "pin", "to": "centre", "stop": 0.03 } } ],
  "until": "the red pin is in the middle of the map",
  "rate": 4
}
```

- **`targets`** (1 to 8): things the model is asked for on every look, each in up to 200 characters. A recipe always
  has one: it does nothing without the model.
- **`at`**: places of things that do not move, 0..1 of the picture. `manina live learn` writes them: it takes 6
  pictures 0.3 s apart with nothing done, and a target found at the same place in most of them is kept here and no
  longer asked for. A target the model does not find is said, so its words can be changed before anything is
  touched.
- **`ask`** (up to 4): questions for the planner, which sees the picture and is asked beside the looks, one call at
  a time. It answers a direction (`up`, `down`, `left`, `right`, `up-left`, `up-right`, `down-left`, `down-right`),
  a point, the name of one of the targets (the model then follows that thing look by look), or `none`; it may add a
  one-line note to itself, which it gets back with the next question. The planner says where to go; the model and
  the pointers do the moving. It is asked only when there is a reason, since each question is a planner call:
  it has not answered yet; no rule has anything to act on; a lever pushes and the view does not move; what the model
  sees has changed (a thing came into sight or went); or its last answer is `askEvery` seconds old. An answer stands
  until the next one, twice `askEvery` (and at least 20 s) at most.
- **`askEvery`** (1 to 600, 10 by default): seconds after which the planner is asked again although nothing called
  for it. Lower for a screen that changes fast, higher where the way seldom changes.
- **`pointers`**: rules for pointer `1` and `2`. For each pointer, the first rule whose things are in sight is done.

  | Rule | Does |
  |---|---|
  | `{ "id": 1, "hold": T, "when": U }` | stays down on T and moves with it. `when` (optional): only while U is in sight too |
  | `{ "id": 1, "drag": { "anchor": A, "to": T, "stop": 0.03 } }` | picks A up, carries it to T and lets go within `stop` of it |
  | `{ "id": 1, "drag": { "anchor": A, "from": F, "to": T } }` | a lever: down on A, pushed in the direction from F to T. `gain` (`1` or `-1`: the other way), `reach` (how far it is pushed, 0.06 of the width by default), `stop` (rests while F and T are this near), `clear` (keeps this far from where the ground under F ends, judged from the picture) |
  | `{ "id": 2, "tap": T, "every": 800, "when": U }` | taps T when it comes into sight, or every `every` ms while it is there |
  | `{ "pinch": T, "scale": 1.5 }` | both pointers on T, moved apart (`scale` over 1) or together |
- **`until`**: what ends the session, in words. The planner is asked beside the looks, every `untilEvery` seconds.
  A picture that stands still is judged once as it stands and then not again until it changes.
- **`untilEvery`** (1 to 600, 5 by default): seconds between two looks for `until`. Each is a planner call.
- **`rate`**: looks a second asked for (0.5 to 15, as fast as answers come by default).
- **`ttl`** (0.3 to 30): seconds the pointers stay down after the model's last answer when no newer one comes. When
  not said: 1 s, or three times as long as its answers have been taking when that is longer, 3 s at most (a model
  that answers every 0.6 s is not late after 1 s; one that slows to 3 s an answer does not leave a lever pushed for
  9 s). A screen that is that slow and still wants its pointers held says so with `ttl`.
- **`side`**: `left` or `right`, as `--side`.
- **`goal`**, **`app`**: said to the planner with each question.

What keeps a session safe:
- Pointers lift when the model is late with its answer (`ttl` above), and at once when a session ends: at `until`,
  after `--seconds`, on Ctrl-C, on any error, and when the picture turns between portrait and landscape (the app was
  left). The lift does not wait for a look or a planner call that is still on its way; those are given up.
- A touch that cannot be sent ends the session, and nothing of it goes on behind: no look, no planner call.
- With none of the recipe's `targets` in sight on a look, no rule acts: nothing is pressed at a place that was only
  learned (`at`) on a screen that shows none of the recipe's things (another app, a window over it, a call).
- A session ends when the screen is no longer the recipe's: the planner says so twice in a row, or answers three
  times in a row with something that is no answer to the recipe's question (a window came up over the app). Each
  `ask` question is counted on its own.
- A session ends with the reason when the account refuses a call (out of credit, signed out, a limit).
- A lever that moves nothing is not pushed on: after three looks with the view at the same place, that direction is
  left alone for 2.5 s and the push goes round.
- A planner call that has not answered after 25 s is given up and asked again.
- On the server, a finger with no update for 3 s is lifted. That lift needs no picture and waits for no check, so it
  goes out when mirroring was lost. A lift that did not get through is sent again after 1 s, then after twice as long
  each time, up to every 30 s, until one does: it is never given up. While the phone is not listening no lift is
  queued, so other commands for the phone do not wait behind one, and these lifts do not count the phone as used.
  A server that stops lifts first and tries no more.
- A session touches only what its rules name, where the model finds it. It has no step of its own for a sign-in, a
  purchase or a permission window: word the targets so that such a window does not match them, and give the recipe
  an `ask` so that the session ends when one comes up.

```
$ manina live run recipe.json --seconds 40
●  Live mode: Maps. Pointers stay down while the model keeps answering.
LIVE 00:12  5.1 looks/s  model 162 ms  61 calls
     pointer 1  drag  pin (0.48, 0.44)
     pointer 2  up
■  Live ended: the screen shows what it ran until. 12.4 s, 63 model calls.
```

Endings: `the screen shows what it ran until`, `time is up`, `stopped`, `the screen is no longer the one this began
on` (the picture turned, or what the planner said of the screen), or the error. The exit code is 0 unless it ended
with an error.

**In a flow** ([Intents as steps](#intents-as-steps)): `{ "do": "live", "seconds": 40, "recipe": { ... } }` is one
step, between ordinary `tap`, `see` and `run` steps. A flow runs with no one watching, so a live step in it needs an
end of its own: `seconds`, or an `until` in its recipe; a flow with neither is refused. `manina live learn NAME FILE`
saves a flow with that one step (`--seconds N` when the recipe has no `until`), and does not write over an intent
of that name that already has a flow unless `--replace` is given. `manina live run` by hand may have neither: it then
runs until Ctrl-C.
A flow without a live step reads and runs exactly as before; a Manina from before live steps refuses a flow that has
one when it loads it, it does not run half of it. A server that is still running from before them answers
`manina live run`, `manina live learn` and `manina iphone touch` with "the server is older than this command: run
`manina serve --restart`"; everything else goes on as before with it.

**Cost**: nothing new is billed. Each look is one locate call per target and each planner question (`ask`, `until`)
one planner call, billed as those calls are today. For the looks: targets × looks a second × 60 is the locate calls a
minute, so three targets at 2 looks a second are 360 calls, $0.11 a minute at $0.0003 a call. A planner call is a
call of its own beside the looks, which is why the planner is asked only for a reason (see `ask` above) and `until`
is checked every `untilEvery` seconds. Measured on our test
phone with a recipe of three targets, one `ask` and an `until`, `askEvery` 5 and `untilEvery` 10: about 7 planner
questions and 6 `until` checks a minute, and about 2 looks a second answered from our test network. Set `--seconds`,
`rate`, `askEvery` and `untilEvery` with that in mind. An account's daily planner allowance counts these calls too,
and a session ends with the reason when the account refuses one.

**Two fingers by hand**: `manina iphone touch 1 0.2 0.8 2 0.9 0.8` puts pointer 1 and 2 down (places are 0..1 of
the mirrored picture), `manina iphone touch 1 0.3 0.8` moves pointer 1 while 2 stays, `manina iphone touch 1 up 2 up`
lifts them. A pointer with no update for 3 s is lifted.

## Receive one file on a Mac

`manina receive` copies a named document over USB without opening a server. The Mac packages include the
reader on Apple Silicon and Intel. It uses the Mac's private MobileDevice framework, which can change
between system updates. Use macOS 13 or newer and an unlocked iPhone that already trusts this Mac.

1. Choose one file in Files. Save a copy directly under **On My iPhone → the app** for an app that
   supports File Sharing. For a photo or video, select just that item in Photos and choose **Export
   Unmodified Original** to the same folder. If that option is missing, stop if you need the original.
2. Connect by USB. Use the full device identifier (UDID) from Finder and the app's bundle identifier
   from its developer. Stop if asked to establish trust. Use the exact filename including its extension.
3. In a local folder outside cloud storage, set `NAME`, `UDID` and `BUNDLE` to those values, then run

```sh
dest=$(mktemp -d ./received.XXXXXXXX)
manina receive "$NAME" --usb "$UDID" --app "$BUNDLE" --into "$dest" --json
shasum -a 256 "$dest/$NAME"
```

The destination must be a private directory you own (mode 700). One visible regular file up to 16 GiB,
no paths or subfolders. Manina keeps the source, rejects existing names and verifies the USB byte count
and SHA-256 against the saved bytes before making the file visible. Add `--bytes N` for an exact length
or `--sha256 HEX` for an independent comparison with a known source digest. Without that digest the check
covers the transfer only. Manina cannot verify how the app exported the file.

The transfer stops on a disconnect, a changed size or modification time, a failed check or a 15-minute
timeout. Retry after checking the file and the cable. A forced shutdown can leave a hidden `.part` file.
If the reader is missing, reinstall the complete Mac package using the same installation method.

## Commands

| Command | |
|---|---|
| `login [PROVIDER]`<br>`auth`<br>`logout [PROVIDER]` | sign in to the Manina account (`login`), what is connected on this computer, sign out (an actor or planner that named the provider goes back to the default). A `PROVIDER` other than `manina` is for [models of your own](#advanced-models-of-your-own) |
| `model`<br>`model actor [MODEL]`<br>`model planner [MODEL\|none]`<br>`model list [PROVIDER]` | which model looks at the screen and acts (the actor) and which one plans (the planner). In a terminal, `model` asks for each in turn, and `model actor` or `model planner` for that one: the list is Manina, when signed in, and the models of the providers you connected. With a name, it is set without asking; a provider that is not connected is refused, and so is an actor that does not take pictures. `model list` prints what there is to choose from, or one provider's models |
| `devices` | phones this computer reaches; at a person's terminal a table of each one's name, whether it is ready or what it lacks, and what `--phone` takes for it |
| `run "GOAL"`<br>`[--steps FILE\|-]`<br>`[--phone android[:SERIAL]\|iphone[:NAME]\|iphone:any\|simulator[:UDID]]`<br>`[--no-safety\|--safety\|--mode ask\|auto\|always]`<br>`[--max-steps N]`<br>`[--save NAME]` | one task; exit 0 only when it ends `done`. It ends with the text on the screen and the file of its picture (`screen`, `picture` in `--json`). `iphone:any`: the first paired iPhone that is ready and free (also for `intents run`, and an intent's `--platform`), named at the start and the end (`chosen` in `--json`), as a named iPhone is when several are paired. With several phones connected, `run`, `find` and `tap --text` announce the default and the other choices. They prefer Android, then a paired iPhone, then a booted simulator. A tie in the preferred kind needs `--phone`. An iPhone away from this computer does not count beside a phone that can be used |
| `send "MESSAGE" [--run ID]`<br>`ask ["QUESTION"] [--run ID]`<br>`stop [--run ID]`<br>`runs` | change what a running task is doing; how far it is, or an answer about it; stop it (exit 1 when it had already ended or was already stopping: nothing was stopped); the runs going on now, with their ids |
| `skydive [--no-open]` | open the local [Skydive page](skydive.md#the-phone-page) for text and voice control of an iPhone or Android phone. With `--no-open`, give the private file to open in a browser |
| `skydive "TASK" [--phone P] [--most N]`<br>`skydive send "TEXT" [--phone P]`<br>`skydive stop [--phone P]`<br>`skydive check` | the task given to ChatGPT's Skydive, which watches the screen as video and acts on it itself, with no plan and no model of Manina's; say more to the session going on; stop it; say whose ChatGPT sign-in a session would use, starting nothing. Experimental, on a ChatGPT account (`manina login openai-codex`, or the Codex CLI's sign-in): [skydive.md](skydive.md). Exit 0 when it ends `finished` or `idle` |
| `live check FILE`<br>`live learn NAME FILE [--seconds N] [--replace] [--phone P]`<br>`live run NAME\|FILE [--seconds N] [--side left\|right] [--phone P]` | [live steps](#live-steps): a recipe run on a screen that needs fingers kept down and moving. `check` reads a recipe's form, `learn` finds what stays put and saves the recipe as an intent, `run` keeps two pointers on what the model finds until the recipe's `until`, N seconds or Ctrl-C. iPhone only |
| `find "WHAT" [--tap] [--phone P]` | where one thing is on the screen now; `--tap` taps it, then prints the text on the screen after the tap and the file of its picture (`screen`, `picture` in `--json`) |
| `screen [FILE] [--text [--places]]`<br>`tap X Y`<br>`tap --text "LABEL"`<br>`press X Y [--for MS]`<br>`drag X Y TO_X TO_Y [--hold MS] [--slider\|--scroll]`<br>`swipe up\|down\|left\|right`<br>`back`, `home`<br>`type "TEXT" [--hid]`<br>`paste "TEXT"`<br>`wait "TEXT" [--gone] [--timeout S]`<br>`wait --ready [--timeout S]` | the phone for whoever looks at its screen and decides themselves (a coding agent, a script, you): a picture of the screen (at most 1560 pixels on its long side; `--text` lists the text on it, read on this computer, after a line on acting through `find --tap` or `run` (in the 30 minutes after a command found the model could not be used, signed out or out of credit, a line on the account and `manina auth` instead); `--places` adds where each piece is, and `--json` always has it; on an iPhone `--json` also has `frameAgeMs`, the ms since the phone last sent a new picture, which grows while the screen stands still: a picture whose age is longer than the time since your last action is from before it. When the phone has sent neither a picture nor its heartbeat for 8 s while mirroring, the picture may be old: `stale: true` and `warning` in `--json`, a `warning:` line otherwise), and one thing done on it. `tap X Y`, `press`, `drag` and `swipe` end with a line naming `run` and `find --tap` for the next step (`next` in `--json`). On an iPhone, `tap X Y` returns `sent: true` with `pointerConfirmed: true` in `--json` on success. If it cannot confirm the aim, it fails with `pointer_unseen` without clicking. Places are that picture's pixels. `tap --text` taps the piece of text that reads LABEL: signed in, Manina-4B-Lite finds it (as `find --tap`, billed as one); without the account, or when the model does not find it, the server reads the screen until the label stands still; on Android it reads it once more right before the tap, and on iPhone it clicks only once one picture shows the pointer inside the label's box, the label read again on it, all while it holds the phone; on iPhone, `drag` presses, holds (300 ms), moves, finds what it carries on the screen and brings it onto TO_X TO_Y, and lets go; `wait` looks until TEXT is on the screen, or with `--gone` until it is not (10 s unless `--timeout`); `wait --ready` waits until the phone can be used (paired, linked over Bluetooth, mirroring: 60 s unless `--timeout`, at most 600), making it ready as any command that uses it does (Bluetooth reached for, mirroring chosen again) and saying once each thing it still lacks. A command refused because the phone is not ready says `manina wait --ready` as `next` in `--json` (not paired: `manina iphone pair` first). No model is asked (but by `tap --text` when signed in), nothing is written to the history, and a phone a run is driving is left alone. All take `--phone`; with several phones it has to be said except for `tap --text`, and `iphone:any` is refused (a place on the screen is one phone's). To type text starting with `--`, use `manina type -- "--example"`. On an iPhone, `type` first checks that a keyboard is on the screen; a password or verification-code field is masked from the mirrored picture, keyboard included, so when the screen shows such a field and no keyboard, `type` sends the keys through the keyboard link as they are, ASCII only and not read back (iOS hides the text), and the text is never written to the log or the answer. `--hid` sends the keys that way for any field, with no check at all: the field must already have the focus. `screen --text`, `tap --text` and `wait` need the computer's helper (Mac or Windows) |
| `storyboard --steps FILE.json [--out OUT.png\|OUT.svg] [--title TEXT] [--cols N] [--lang auto\|en\|zh]`<br>`storyboard IMG1 IMG2 ... [--out ...]`<br>`storyboard --runs N [--out ...]` | one picture of a task's steps side by side, for a person to look back at: each step's screenshot in a card, with its tap (a red circle) or drag (an amber arrow) drawn on it, its title and note under it. Made on this computer from files only: no phone, server or model. FILE.json is `{"title": "...", "steps": [{"image": "1.png", "title": "...", "note": "...", "action": "tap", "x": 360, "y": 820}, ...]}`; `action` is `tap` (`x`, `y`), `drag` (`x`, `y`, `toX`, `toY`), `stop`, `done` or `info`; places are pixels of that step's screenshot (as `screen` gives them); image paths are from the folder FILE.json is in. Labels are in Chinese when the titles or notes have Chinese, else English (`--lang` decides). Written to `storyboard.png` unless `--out`; a PNG needs `rsvg-convert` (`brew install librsvg`), else the SVG is written next to it and the command says so. `--runs N` makes it from the last N runs on this computer, oldest first, with no file to write: each step on the picture of the screen it was chosen on (kept for 3 days, see [data.md](data.md)), its tap where it went, and the goal under each run's first step; a typed text is not shown |
| `share [RUN_ID] [--runs N] [--title TEXT] [--app NAME] [--skip 2,5] [--lang en\|zh] [--index] [--yes]`<br>`share list`<br>`share delete NAME`<br>`share index NAME on\|off` | the last run (or RUN_ID, the start of its id, or the last N runs as one) as a public replay page at `manina.ai/runs/NAME`: each step's screen (kept 3 days, as for `storyboard --runs`) with its tap, what it did, and how to install Manina. It lists the steps, writes the pictures into a folder to look at first and asks `Type yes to publish` (`--yes` for a script; with no terminal and no `--yes`, nothing is sent). A step that typed says only that it typed; a serial number, IMEI, phone number or the phone's name on a screen is blurred (on a computer that cannot read the screen's text, it says so: look for them yourself). A tap whose plan said nothing of its own is named by the words read where it went, on this computer. `--skip` leaves steps out; `--title` and `--app` replace what it takes from the goal and the first app opened. Link-only unless `--index` (search engines and manina.ai/runs list it). Needs `manina login`: `list` shows your pages, `delete` takes one down at once, `index` lists it or not. What goes: [data.md](data.md) |
| `receive NAME --usb UDID --app BUNDLE --into DIR [--bytes N] [--sha256 HEX]` | [Copy one shared document from an iPhone to a Mac](#receive-one-file-on-a-mac) |
| `push FILE [--phone P]` | a file from this computer onto the phone (a photo, PDF or document a task needs there). Android: `adb push` into `/sdcard/Download`, then the media scanner is asked to index it, so the gallery and file apps see it. iPhone, from a Mac or a Windows PC: this computer serves the file once on the local network at an address no one can guess, opens it in the phone's default browser over the keyboard (a small Manina page names the file) and taps through its download; it is done when the phone has fetched every byte and the browser has saved it, in Files (Safari: Downloads; Chrome: On My iPhone → Chrome). An app's photo picker shows Photos, not Files: for a photo or a video the answer ends with the `manina run` that saves it there (`next` in `--json`). The phone and the computer must be on the same Wi-Fi; on Windows the firewall must allow manina on private networks. iOS Simulator: a photo or a video goes into Photos (`simctl addmedia`); another file, drag it onto its window. Not to a remote server's phone (`manina remote connect`): run it on the computer the phone is attached to |
| `doctor [--phone iphone[:NAME]\|iphone:any\|android:SERIAL\|simulator:UDID]` | what is in the way of using the phone: the server, Bluetooth, the iPhone's connection, mirroring, an iPhone turned away because its pointer could not be seen (AssistiveTouch first), adb missing, unable to start its server (another program holding its port) or stopped again and again by another adb of a different version, an Android phone refusing input or giving screenshots instead of video, reading the screen's text, the Manina account; each failure with the next step, said to you (`on the iPhone: Control Centre → Screen Mirroring → Manina`); a phone a task is driving shows as `busy`, with the task and that `manina stop` ends it, and is not a failure; `iphone:any` checks every iPhone. Exit 1 when the phone or selected model fails a check. JSON reports phone checks separately in `data.phoneReady` |
| `intents [list]`<br>`intents add NAME "GOAL" [--steps FILE] [--every 30m\|--daily 08:30\|--weekly mon,wed@09:00] [--platform any\|android[:SERIAL]\|iphone[:NAME]] [--off]`<br>`intents add NAME --flow FILE`<br>`intents run NAME [--phase P] [--set KEY=VALUE ...]`<br>`intents rm NAME` | saved intents (in a Manina account an intent keeps only the phone's kind: `iphone:NAME` is saved as `iphone`); a flow is [an intent as steps](#intents-as-steps) |
| `schedule [list]`<br>`schedule install\|uninstall`<br>`schedule run` | schedules from this computer. A schedule new, given another time, or turned on again counts from then: its first run is at its next time, nothing is caught up. A phone busy or not there at that time is tried again every 3 minutes for an hour |
| `history [list]`<br>`history show ID\|latest`<br>`history export [--output FILE]` | runs on this computer, at this computer's time (the last 1,000 or so: [data.md](data.md)); the list shows the last 30 (`--json` too), starting each with its id and, for a run that did not finish, ends with how it ended and why; `show` takes the start of an id and tells the run in words (`--json`: the record as kept) |
| `feedback [RUN_ID] ["WORDS"]` | tell the developers about a run (the last one unless RUN_ID, the start of its id; something shaped like an id that names no run is refused, not taken as words). It first shows what goes, in short, and sends it on Enter (Esc does not): your words, Manina's version, the OS, the phone's model, the actor and planner, the run as `runs.jsonl` keeps it (without the name you gave the iPhone or the text each step typed), the lines of `server.log` written during that run, and a picture of its last screen when it was the last run; and, while Manina's server is running, the state of the phones (each one's kind and state, and an iPhone's Bluetooth, pairing and mirroring; not its name, serial or address). No GitHub account or sign-in is needed. `--show` prints all of it and sends nothing; `--yes` sends without asking (with `--json` or not in a terminal, only `--yes` sends); `--no-screenshot` leaves the picture out; `--contact EMAIL` adds where the developers may answer. It prints the feedback's id: `manina feedback --delete ID` deletes it. `--github` opens a new issue on github.com/Manina-AI/manina in your browser instead, filled in, for you to read and submit (`--no-open` prints its address). Until Manina's service takes feedback, it goes as a report of your Manina account when you are signed in, else as that GitHub issue, and it says so. A run that ends (not one you stopped) says how: `Wrong result? Tell the developers: manina feedback ID` under a done, `Not what you expected? Tell the developers: manina feedback ID` otherwise; in the interface it says `/feedback`, about the task that just ended, and `/feedback [ID] [WORDS]` shows what goes and Enter sends it (anything else typed lets it go; `/feedback send` also sends it); on the page a link under the ended task opens a line to write in and Send, which sends the same, with no account |
| `mode [ask\|auto\|always]` | [how much a run does without asking](#what-it-asks-before-doing) |
| `safety [on\|off]` | the [safety stop](#what-it-asks-before-doing): on (the default), a run stops before it pays, places an order or deletes what the goal does not ask to delete; off, it stops for nothing |
| `android [status] [--phone android:SERIAL]`<br>`android setup`<br>`android pair HOST:PORT CODE`<br>`android connect HOST:PORT`<br>`android disconnect [HOST:PORT]` | an Android phone: whether it takes input, video or screenshots, how taps arrive; adb downloaded for Manina when there is none; pairing, connecting and disconnecting over Wi-Fi (a wrapper over `adb pair`, `adb connect` and `adb disconnect`) |
| `iphone pair\|status\|forget [NAME]`<br>`iphone rename OLD NEW`<br>`iphone shot FILE [--phone iphone:NAME]`<br>`iphone input [--phone iphone:NAME] COMMAND` | the iPhones, from a Mac or a Windows PC; NAME is one of several (`pair NAME` with none paired yet names the first). `rename` keeps the receiver it mirrors to, and is refused while a run or a command has the phone. `iphone input` waits for no one: while a run or another command has that iPhone it is refused as busy |
| `iphone touch [--phone iphone:NAME] [--side left\|right] FINGER X Y \| FINGER up ...` | two fingers moved on their own (`FINGER` is `1` or `2`; `X Y` are 0..1 of the mirrored picture): one can stay down and drag while the other taps. `-` reads JSON lines from standard input. A finger with no update for 3 s is lifted. See [live steps](#live-steps) |
| `skill install\|uninstall [claude] [codex] [--force]`<br>`skill install\|uninstall --to DIR [--force]`<br>`skill show` | [give the phone to your coding agent](../README.md#use-it-from-a-coding-agent): puts the skill where the agent reads skills (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` move it; with no `CLAUDE_CONFIG_DIR`, Claude Code's goes into `~/.claude` and each `~/.claude-*` profile folder), or takes it out again; prints it. Use `--to DIR` instead of naming agents for a custom destination. A forced install can overwrite an existing skill. Uninstall only removes files Manina installed |
| `mcp` | the commands above as an MCP server on stdin and stdout, for an agent that takes one (`claude mcp add manina -- manina mcp`); `--phone P` (or `MANINA_PHONE=P`) holds the session to that phone: see [mcp.md](mcp.md) |
| `telemetry [on\|off]` | [usage stats](data.md#usage-stats): whether they are sent, or turn them on or off |
| `web [--no-open]` | the page in a browser: starts the server when it is not running and opens the page; `--no-open` only prints its address |
| `serve --act-predict off\|on\|adaptive` | choose whether the model predicts follow-up actions when the server starts (default adaptive) |
| `serve [--schedules] [--stop]`<br>`serve --idle [MINUTES\|default]` | the server (started when needed; on Windows a scheduled task that runs `manina serve` is started in its place, and a command run over ssh with no terminal starts none unless `MANINA_START_SERVER=1`, since a server started there would run outside the desktop session). One that a command started ends itself after 30 minutes in which no command, interface or page asked it anything and no task ran (2 hours while an iPhone still mirrors, since mirroring has to be chosen again on the phone after it); the next command starts it again. `serve --idle MINUTES` changes that for both, also for a server that is running, and `0` keeps it; `--idle default` goes back, `--idle` alone says what is set. `MANINA_IDLE=MINUTES` where the server starts comes before the setting. One you start yourself with `manina serve`, and the one that runs schedules, stay. `manina doctor` says how long it has been running and when it would end. `serve --ensure` prints its address and access token for a client. `serve --restart` starts it again now, whatever its version, the same way it runs (the login service, the scheduled task, or in the background): an iPhone that mirrors goes on mirroring, as the new server takes over its receiver, and it says for each how soon its picture was back; when it could not (the receiver was replaced by an update), it names the row to choose under Screen Mirroring, and ends with 1. On Windows the Bluetooth helper stays between servers while an iPhone is paired, so the iPhone keeps its keyboard and pointer through a restart, an update or an idle end; `serve --stop` ends it too |
| `update [VERSION] [--check] [--install]`<br>`update --auto on\|off` | for an install made by the installer: fetches the newest release (or release VERSION, a prerelease or an older one), checks it against the release's SHA256SUMS, tries it beside the version in use, and only then makes it the one `manina` runs; a failure on the way leaves the version in use as it was. It keeps that version, the one before and any version still running (a server, an agent's `manina mcp`), and in each agent's skill folder (each Claude Code profile's too) where Manina installed the skill, and only there, installs the new version's skill (one put elsewhere with `skill install --to DIR` is not found). A version folder already there gets back the files it lacks, as the installer does. The download is one line with a bar in a terminal (a single line of text elsewhere), and one that receives nothing for a minute stops with `the connection stalled`; an install folder this account cannot write says the `chown` that fixes it. A server running with no task going on is started again as the new version (an iPhone links again over Bluetooth, and goes on mirroring when the receiver did not change); one with a task goes on, and `manina serve --restart` starts the new version after it. Otherwise an older server with no task is replaced only by a command typed at a terminal: an agent's command, an MCP server's call, a script, or a command that needs no phone (`auth`, `login`, `model`, `history`, `mode`, `runs`) uses it as it is and says once that `manina serve --restart` starts this version, so the iPhone is not dropped in the middle of the agent's work. A command that needs no phone never starts a server either: with none running it is answered inside the command itself, with no Bluetooth or receiver, so it cannot start a second one beside a server it does not see (one of another config dir). An older `manina` (an MCP server pinned to an older version, say) never replaces a newer server: it uses it as it is, so two versions on one computer do not take turns restarting the server, and the iPhone's Bluetooth with it; after going back to an older version on purpose, `manina serve --restart` starts it. On Windows, where a scheduled task starts the server, a command that started the task and got another version's server back uses that server from then on, rather than starting the task again at every call: to change it, make the task run the manina wanted, then `manina serve --restart`. `--check` only says which release is the newest, for any install. `--install`, run by a manina unpacked from an archive, installs it the official way in one step (it runs the installer, without its question to start `manina`, which links `~/.local/bin/manina` to the new install in place of a link to the unpacked one). An install from npm (`npm i -g manina@latest`), Homebrew (`brew upgrade manina`), an unpacked archive or a checkout is not updated: it says how. The server of an install made by the installer runs `manina update` by itself once a newer release is out and nothing was asked of it for an hour (no command, interface, page or task), while no agent's `manina mcp` is open and no iPhone mirrors on it (the new version's receiver would have to be chosen again on the phone; an iPhone stops mirroring when it locks, 10 minutes after its last use unless `manina iphone awake` says otherwise); a server you run yourself in a terminal does not. It tries each release once every six hours at most, and says so in its log. `update --auto off` turns that off (kept in manina.json), `--auto on` back on |
| `help [--all]`<br>`version` | the commands, as text (at a person's terminal the ones used most, and all with `--all`); the version |

| Setting | |
|---|---|
| `--json` | makes a command print its result as JSON (`help` is always text, and so is the startup message from `serve`): `{"status":"ok","data":…}`, or `{"status":"error","error":…}` with the server's failure `code` when it gave one (`no_phone`, `busy`, …). At most once an hour, while a newer release is out, either also carries `"update":{"latest","current","command","message"}` and, while nobody is signed in, `"login":{"command","message"}` (and an agent with no phone skill gets `"skill":{"command","message"}`, on its own hour) (the same lines end an MCP tool's result, once each in a session, and the server's `GET /devices` has the `update` field while one is out) |
| `MANINA_CONFIG_DIR` | moves the config (credentials, history, intents) |
| `MANINA_DEBUG=DIR` | saves the picture sent to the model at each step into DIR, and `manina run` prints how long each step took to look and to act; on an iPhone also the two pictures behind each "the pointer could not be seen" (`pointer-TIME-home.jpg`, `pointer-TIME-after-N.jpg`), set where the server runs. They stay on this computer |
| `MANINA_API_ROUTE=edge\|sg\|us` | `edge`: the model's calls go through `api.manina.ai`, as before (set where the server runs); `sg` or `us`: always that regional gateway, no pick. Unset: the nearer region |
| `MANINA_NO_REPLAY=1` | no picture of each step is kept for `storyboard --runs` (set where the server runs) |
| `MANINA_AUTO_UPDATE=0` | the server does not update the install by itself after an hour unused (as `manina update --auto off`) |
| `MANINA_NO_UPDATE_CHECK=1` | no check for a newer release (made about every four hours), and no line or `update` field about one |
| `MANINA_SETTLE_DHASH=1`, `MANINA_PREAIM=1`, `MANINA_ACTION_CHUNK=1`, `MANINA_SLIDER_ENDS=1` | experiments, off by default, set where the server runs: after an action, two pictures 80 ms apart whose hashes differ in 2 bits at most are taken as a still screen (350 ms at most) instead of the phone's own settle; the API is told the client takes `preaim` (an iPhone's pointer moved to where the next tap is likely while the model is asked) and `action-chunk-v1` (up to two actions after an answer's own, each made only while a new picture's hash is within the answer's guard of the screen sent); a slide to a percent finds the knob and both ends of the track in one call and goes straight there, corrected once at most |

## Advanced: models of your own

`manina run` is built for the Manina account. It can also run on a model provider of your own, with an API key.
Existing providers are kept for development. No new providers will be added.

`manina login NAME` connects one, and `manina login --other` lists what can be connected.

| Provider | Does | Connect with |
|---|---|---|
| `manina` | plans and acts, billed to your account | the sign-in page in your browser |
| `typesafe` | acts (Jev) | an API key, or `TYPESAFE_API_KEY` |
| `openai-codex` | plans and acts, on the Codex allowance of a ChatGPT plan | ChatGPT's sign-in page in your browser (`--device`: a code typed on any device) |
| any other provider (`openai`, `anthropic`, `google`, `deepseek`, `openrouter`, ...) | plans; acts with a model that takes pictures | an API key, or the provider's own variable (`OPENAI_API_KEY`, ...) when no key is saved |
| an API of your own | the same | `manina login ID --api URL --model MODEL [--vision] [--key KEY]` (no key needed on this computer) |

A model is named `provider/model`. `manina model list [PROVIDER]` lists them and marks the ones that take pictures.

```sh
manina login deepseek
manina login openrouter
manina model actor openrouter/qwen/qwen3-vl-235b-a22b-instruct
manina model planner deepseek/deepseek-flash
```

With nothing chosen:

- **the actor** is Manina when signed in, else TypeSafe when connected;
- **the planner** is the Manina account's when it is the actor, else DeepSeek's when it is connected.

An API of your own on this computer (`localhost`, `127.x`, `::1`: llama.cpp's `llama-server`, Ollama, LM Studio)
needs no key: `manina login local --api http://127.0.0.1:8080/v1 --model MODEL --vision` connects it without one, and
a provider written into `manina.json` by hand at such an address counts as connected (`manina doctor`, `manina auth`).
A key given with `--key` is still sent, for a server started with one. If you run Manina-4B-HD on llama.cpp, the 1.1 GGUF writes its box as JSON
(`{"bbox_2d": [x1, y1, x2, y2]}`, 0-1000); GGUF conversions of 1.0 give no coordinates.

`manina model planner none` plans nothing: the goal is the one step, unless you give the steps with `--steps`.

The actor receives screenshots and task context. A chat planner receives the goal and, when replanning, the plan
and recent actions. A chat planner that is the actor's own model and takes pictures also receives the
screenshot when it checks whether the goal is done; no other chat planner is sent the screen.

`manina login openai-codex` signs in with a ChatGPT account, the way the Codex CLI does, and its models run on
that plan's Codex allowance instead of an API key's bill. What the sign-in hands back is kept in `auth.json` and
renewed by itself. It is a sign-in of its own: the Codex CLI's is not touched, and each can be signed out without
the other. The page sends the browser back to port 1455 on this computer, the one the Codex CLI uses: when that port
is taken, or the browser is on another computer, `--device` signs in with a code instead. All its models take
pictures, so any can be the actor:

```sh
manina login openai-codex
manina model actor openai-codex/gpt-6.2-sol
manina model planner openai-codex/gpt-5.6-luna
```

A question to a running task (`manina ask "what did the price say?"`, or `? QUESTION` in the terminal of
`manina run`) is answered in words by a model that is part of what the run thinks with, settled when it starts: the
actor when it is a chat model, else the planner, else DeepSeek when connected. (A run that started with none of
these is answered by one connected since, from the steps alone.) Only the actor is shown the last picture of the
screen the run took, over the same connection (address and key) the run's own steps use: a question never sends a
run's screen anywhere it was not already going, whatever is connected or chosen later. Manina's own models and
TypeSafe's do not answer in words. `manina run` offers `? QUESTION` only when the actor or the planner is a chat
model, or DeepSeek is connected. A question and its answer are not kept.

<details>
<summary>An API of your own, and <code>manina.json</code></summary>

The choice is kept in `manina.json` in the config dir, where a provider of your own is written like this:

```json
{
  "actor": "lab/qwen-vl",
  "provider": { "lab": { "api": "https://lab.example/v1", "models": { "qwen-vl": { "vision": true } } } }
}
```

| Your API speaks | `"npm"` | `api` is the root with this under it |
|---|---|---|
| OpenAI's chat completions | (none) | `/chat/completions` |
| Anthropic's messages | `"@ai-sdk/anthropic"` | `/v1/messages` |
| answers about a screen, the way Jev does | `"typesafe-system-one"` | `/systemone` |

The last is then an actor like `typesafe`.

</details>

## Remote access over Tailscale

By default, the Manina server listens on `127.0.0.1` only and rejects requests carrying any other `Host` header. To let
a remote agent or another machine on your Tailscale network control the phones attached to this computer:

```sh
manina remote setup
```

`manina remote setup` starts the local server if needed, exposes it over HTTPS on your tailnet with
`tailscale serve --bg`, and prints a short-lived onboarding link (`https://manina.ai/r/<code>`, which redirects to your
own `/onboard/<code>` and expires in 10 minutes by default; pass `--direct` to skip the redirect) so you never have to
paste a raw bearer token into chat.

### Clients, scopes and approval

Each agent that opens a link becomes a **client** with a token of its own: `remote.json` (`0600`) keeps only its
SHA-256. A link works **once**; the next agent needs a new one (`manina remote link`).

- A new client is **read-only** (`read`): `GET /devices`, the screen (`GET /phones/screen`, `/iphone/screen`,
  `/iphone/frame`), `GET /runs` and `GET /runs/:id`, `GET /docs`. Anything else (a tap, typing, opening an app,
  starting or answering a run) answers `403` with `"code": "read_only"`. Read-only still sees what is on the screen
  (messages, codes).
- `control` adds taps, typing, apps, `/find`, `/check` and runs. It never has what is the owner's: the history,
  feedback, saved tasks and their schedule, pairing, renaming or forgetting an iPhone, this computer's sign-ins, models
  or settings, and stopping the server (`403`, `"code": "owner_only"`). `--phone` at setup limits every client to
  those phones.
- **Approve on this computer.** The onboarding page shows the agent its client id and a six-character
  **fingerprint** (`3FA-9C1`); `manina remote list` shows the same one here. Compare them, then
  `manina remote allow CLIENT` (or `manina remote allow` in a terminal, which asks about each read-only client).
  `manina remote connect URL TOKEN` on another computer prints the fingerprint of its token too.
- `manina remote allow`, `revoke` and `rotate` change `remote.json`, which the server reads on every request: the
  client's next request already has the new rights, or gets `401`.

**Upgrading from a version with one shared token.** The shared token in `remote.json` keeps working, with the rights
it had, so nothing connected is cut off; `manina remote` says once that it is still on, the server answers its
requests with a `Manina-Warning` header and notes its first use in `server.log`. To move over: `manina remote rotate`
(turns the shared token off and prints a link), open the link in each agent, compare fingerprints, and
`manina remote allow` the ones that need control.
The onboarding page (and `GET /docs`) documents the HTTP API and guides remote agents to prefer **Planner mode**
(`POST /runs`) by default to avoid per-step network latency and to send a final screenshot when done.

| Command | |
|---|---|
| `manina remote setup [--phone P] [--ttl MIN] [--name NAME]` | expose this computer's Manina server over Tailscale Serve and print a temporary onboarding link (`--https-port PORT`; `--host HOST --url URL` for a custom reverse proxy; `--name` names the client the link makes; `--phone` restricts remote access to specific phone(s), named as `manina devices` lists them; a bare name is that iPhone, and a phone this computer does not have is refused. A client then reaches and sees the runs of those phones only, and names one when it allows several. A remote agent's `GET /devices` says when an allowed phone is not connected now). Running it again keeps the clients there are |
| `manina remote link [--ttl MIN] [--name NAME]` | mint a fresh one-time `/onboard/<code>` link for a new read-only client, starting the local server if it is not running (after a restart nothing else starts it unless `manina schedule install` was run) |
| `manina remote status` | show host-side remote access status (and whether the local server is running: when it is not, the agent gets no answer), its clients, and client-side remote connection |
| `manina remote list` | the clients: id, name, scope, fingerprint, when each was last seen (the server notes it at most once a minute) |
| `manina remote allow [CLIENT] [--read]` | give a client control (`--read`: back to read-only); `CLIENT` is its id, name or fingerprint. Without one, in a terminal, asks about each read-only client |
| `manina remote revoke CLIENT` | remove a client: its next request gets `401` |
| `manina remote add [--name NAME] [--scope read\|control]` | make a client here and print its token once, for a machine you set up yourself (`manina remote connect URL TOKEN` there); read-only unless `--scope control` |
| `manina remote rotate [--ttl MIN]` | turn off the shared token of an older version (its clients get `401` from their next request) and mint a fresh onboarding link |
| `manina remote off` | turn off remote access, remove every client and the `tailscale serve` mapping |
| `manina remote connect URL TOKEN` | verify and save a remote Manina server for the CLI commands on this machine, and print the token's fingerprint (`push` and `receive` move files on the local computer) |
| `manina remote disconnect` | clear the saved remote server and return to the local `127.0.0.1` server |

On a remote machine or agent container, you can either save the connection with `manina remote connect URL TOKEN` or
pass `MANINA_URL` and `MANINA_TOKEN` per command (`MANINA_LOCAL=1` forces the local server). Every request still
requires the bearer token, and requests with an unconfigured `Host` header are refused with `403`.

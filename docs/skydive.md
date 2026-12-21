# Skydive

`manina skydive "TASK"` gives a task to Skydive, the model of ChatGPT that watches a screen as live video and says
what to do on it with a pointer and a keyboard. Manina sends it the phone's screen and carries out what it says on
the phone. No plan is written and no model of Manina's is asked: it is another way to have the phone used, beside
[`manina run`](cli.md#the-agent-hands-over-the-whole-task).

**Experimental.** Skydive's interface is not a published one: it can change or close without notice, and it is
open only to some ChatGPT accounts. It is a command of its own: nothing else in Manina uses it, and `manina run`,
`find` and the MCP tools go on with Manina's own models whether a ChatGPT account is signed in or not.

## The phone page

Run `manina skydive` without a task to open the phone page on this computer. With `--no-open` the command gives
the path to a private file to open in a browser. Keep the file private as it lets the browser use Manina.
Choose your iPhone or Android phone if there is more than one. A dot marks where Skydive aims.
The preview stays on this computer until you send a task or start
Voice. Enter sends a task or adds an instruction to the current session. Shift+Enter inserts a line break.
Voice needs microphone permission. Wait for Listening, speak, and use Mute to pause the microphone. Stop or Esc ends
either kind of session. Check the screen before starting another task.

## Using it

```sh
manina login openai-codex            # once: a ChatGPT account (or leave it to the Codex CLI's sign-in, below)
manina skydive "Open Settings and turn on Low Power Mode"
manina skydive "Open Calculator" --phone iphone:work --most 20
manina skydive send "Now go back to the Home Screen"   # say more to the session going on
manina skydive stop                                     # or Ctrl-C where it runs
```

- It prints each action as it is made (`3. Tap (412, 980)`, then whether the screen showed a change and how long
  the phone took), and ends with how the session ended, the text on the screen and the file of its picture, as a
  run does. `--json` prints one answer at the end: `reason`, `actions`, `seconds`, `events`, `screen`, `picture`.
- How it ends (`reason`): `finished` (Skydive said the task is done), `idle` (it stopped acting after it had acted:
  it does not always say when it is done, so the screen is what tells), `nothing` (it never acted in 18 s), `stopped`,
  `failed` (with the error; when Skydive ended the session itself, the code it gave, such as `limit_exceeded` for
  one of its limits, after which a new session starts again). The command exits 0 for `finished` and `idle`, 1
  otherwise.
- `--most N` ends the session after N actions, as `idle`, with a notice that says so. The task is 600 characters at most.
- The phone is the session's until it ends: a run or a direct command on it meanwhile is refused as busy, and
  told that `manina skydive stop` ends the session. With sessions on several phones, `send` and `stop` take
  `--phone` to say which.
- Nothing is asked before an action. Skydive acts at once on what it sees; there is no `--mode`, and the checks a
  run makes [before something that cannot be undone](cli.md#what-it-asks-before-doing) are not made. Do not give it
  a task whose mistakes cost something.

## The sign-in

Skydive is reached with a ChatGPT account's sign-in, the same one the Codex CLI uses:

1. Manina's own, when there is one: `manina login openai-codex` ([cli.md](cli.md#advanced-models-of-your-own)).
   It is renewed by itself.
2. Else the Codex CLI's on this computer (`~/.codex/auth.json`, or `$CODEX_HOME/auth.json`), when it was signed in
   with ChatGPT. It is only read, never renewed or written: when it has run out, run `codex` once.

Neither sign-in is printed, written to `server.log` or sent anywhere but to chatgpt.com with the request that opens
the session.

`manina skydive check` says which of the two a session would use, or how to sign in when there is neither, and
starts nothing. An account Skydive is not open to is refused only when a session starts (HTTP 403 or 404), and the
command says so then.

## What goes where

- The phone's screen goes to OpenAI (chatgpt.com) as video, 12 pictures a second, for as long as the session
  lasts, with the task and what `skydive send` says. Whatever is on the screen in that time is in it. A
  [voice](#voice) session sends what its microphone hears as well.
- Nothing of a session goes to Manina's service, and none is kept in the history of runs. `server.log` gets the
  task, one line per action (what it was and where, a typed text included), and how the connection went: its states, the
  kinds of message that came, the video's size. Never a sign-in, a picture or what Skydive said.
- The session is opened by one HTTPS request to chatgpt.com, which carries the sign-in. The video and the commands
  then go over WebRTC (UDP), straight to the address that request was answered with, which must be a public one. A
  proxy set in the environment carries the first request only: where chatgpt.com is reached through a proxy alone,
  the video does not get out.

## How it works

Skydive is told the phone is a computer: it moves a pointer, clicks, drags, presses keys. Each command names the
frame of the video it was decided on (every frame carries its time). A command is carried out only when the screen
is still as it was on that frame where it matters: nothing changed to speak of; or, for keys, the page is the same;
or, for a place, what is around the place looks the same. Otherwise it is dropped, and once a newer frame has gone
up Skydive is normally told to look again. So nothing lands on a page that has moved on, and nothing is done twice.

After an action, the screen is looked at until it shows a change: up to 0.78 s after Home, Back and the like, and up
to 0.35 s after the input is over for the rest, since the phone's picture shows it a moment later (an Android phone's
stream, an iPhone's mirroring). When a new page came of it, what Skydive decided before the input was over is
outdated; a new page that only shows later makes it so as well, once a command decided before then comes. A tap
decided before the last input was over waits until 0.6 s after it, so that an app or a page it opened shows before
the tap is judged against the screen.

What a command comes to on the phone:

| Skydive says | iPhone | Android |
|---|---|---|
| click, double click | the pointer brought to the place and clicked ([cli.md](cli.md#how-the-iphone-is-driven)) | a tap |
| right click, long press, a press held still | a long press | a long press |
| press, move, release | the button held along the path, stopping before release on vertical drags | a finger along the path's ends |
| scroll, swipe | a swipe from the pointer, with slower travel and a stop before release for vertical swipes | a swipe |
| type | typed as `manina type` types it (Chinese through Pinyin) | as `manina type` |
| Enter, Backspace; Esc, Tab, arrows, shortcuts (Cmd+C) | the Bluetooth keyboard's keys | Enter and Backspace; Esc is Back; the rest left out |
| Cmd+Space | Home, then Spotlight there (iOS 26 opens it on the Home Screen only); when that shows no change, a pull down on the Home Screen | Home |
| Cmd+H, Cmd+[, Cmd+Tab | Home, Back, the App Switcher | Home, Back, Recents |
| a swipe up from the bottom bar | Home | Home |
| a drawing, a window of the computer's | left out | left out |

Skydive checks some actions for safety before it sends them. The session waits for the check (a notice says so)
and goes on once the action is allowed; when it is not, a notice says how the check came out, and Skydive goes on
or ends as it decides. A check that lasts more than a minute stops the session.

If the screen changes and the allowed action is dropped, a text session includes the latest request when asking
Skydive to look again. Voice carries audio without a transcript. To avoid replacing a spoken correction with
an older instruction, the page asks you to repeat the request if needed and keeps listening.

An iPhone's pointer takes a second or two to reach a place, where Skydive expects a computer's to be there at once.
It is told so with the task, and a command it sent meanwhile on the old screen is dropped as above. When Skydive
moves the pointer and nothing follows within 60 ms, the iPhone's pointer is taken there meanwhile, so the click
that comes after is made at once, the pointer seen there or not, and however long Skydive watched it get there.
What Skydive sends while the pointer is on its way is taken as it comes (so it is not outdated by the wait), and
the action after it waits for the pointer to arrive. A
click whose place was decided more than 3.2 s before, with no pointer taken there, is not made: Skydive is told to
look again, where the session ended ("No recent target").

The video is H.264 (Constrained Baseline, 1 Mbit/s), of the screen's own size up to 1280 x 720 and else scaled to
as many pixels as 480 x 1040. It is encoded in the server itself by [minih264](https://github.com/lieff/minih264)
(CC0), built as WebAssembly: `packages/core/src/skydive/codec/build.sh` builds `h264.wasm` from `h264.c` (zig), and
the file is kept in the repository. WebRTC is [werift](https://github.com/shinyoshiaki/werift-webrtc), in
TypeScript. Nothing has to be installed for either, on any system Manina runs on.

For a client other than the CLI: `POST /skydive` (`text`, `phone`, `most`, `confirm`) starts a session and answers
its `id`; `GET /skydive/ID?after=N&wait=SECONDS` gives the events from the Nth on (waiting when there are none yet)
and `end` once it has ended; `GET /skydive/ID/frame` is the frame last sent, as a picture; `POST /skydive/ID/message`
(`text`) and `POST /skydive/ID/stop`; `GET /skydive` lists the sessions going on. The shapes are in
`packages/contracts/src/skydive.ts`. For a page that shows the session on the phone's picture, the events say, in
the pixels of the phone's frame: where Skydive put its pointer (`move`), the way a drag or a swipe is about to take
(`path`), and the marks Skydive draws for the person to see (`drawing`: a circle, a box, a line, a label; `clear`
takes them all away), which a phone has no place for itself. With `confirm`, each action waits until the person
confirms it: a `confirm` event names its step, what it is and a `code`, and `POST /skydive/ID/confirm` (`code`) lets
that action be made, and no other. Not confirmed
within 14 s, a task's session stops there, and a voice session leaves that action out and listens on.

Each action's line in `server.log` says when the frame it was decided on was taken: so many seconds after the action
before it was over, or before (then the frame did not show what that action did yet).

## Voice

A session started with `voice: true` listens. It needs no task: Skydive waits for what is said, does it, and goes on
to the next thing said until the session is stopped (it may say `listening` when it is done, and often does not).
What it cannot do on a phone it leaves out with a notice; a task's session does too, and tells Skydive why (a
typed text of more than one line or 256 characters, a command a phone has no way to do). A text can still be sent to
it. Skydive answers in words it draws on the screen: `drawing` events with a label (`text`), which a page shows. It
does not speak: asked to, it said "I can't speak aloud in this session", and no sound came down. The line for its
voice is kept, so that sound would be played if it came.

The microphone and the speaker are a browser's, since a terminal has neither. The page makes a WebRTC connection of
its own to the server for them, and the server passes the sound on between the page and Skydive packet by packet
(Opus, as both speak it), decoding nothing. So the browser does for it what it does for any call: the echo of
Skydive's voice is cancelled from the microphone, and its sound is paced. In the page:

```js
const pc = new RTCPeerConnection()
const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
for (const track of mic.getTracks()) pc.addTrack(track, mic)
pc.ontrack = (event) => (audioElement.srcObject = event.streams[0])
await pc.setLocalDescription(await pc.createOffer())
await new Promise((done) => (pc.iceGatheringState === "complete" ? done() : (pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && done())))
const { sdp } = await post(`/skydive/${id}/audio`, { sdp: pc.localDescription.sdp })   // 409: not a voice session
await pc.setRemoteDescription({ type: "answer", sdp })
```

The offer is sent once the browser's addresses are in it, and answered with the server's: nothing is added later.
A second offer for the same session replaces the first (the page was loaded again), and its sound goes on to Skydive
as one voice with the first's, numbered and timed on from where that one stopped. `server.log` says when the page's
sound first goes to Skydive and when Skydive's voice first comes, and every 30 s how many packets went each way.
The voice goes to OpenAI with the screen, for as long as the session lasts.

A voice session nobody speaks to ends by itself, so the screen is not sent on and the phone is not kept: 10 s
after the last sound from its page (a page that is there sends sound all the time, silence too; one loaded again
is back well within that), after a minute when no page ever connected, and after 5 minutes in which Skydive did
nothing (no action, no drawing, no `listening`) when the page is left open. So the page keeps its microphone's
track going while the session lasts: to mute, it turns the track off (`track.enabled = false`), and does not stop it.

## Tried, and not

- Tried on our test Mac with an iPhone 13 Pro, against the service, on the Codex CLI's sign-in. Five tasks, all
  done: "Open Settings" (2 actions, 17 s); "Open Calculator and compute 12+34" (11 actions, 34 s: it typed the
  digits on the keyboard, tapped one wrong place and deleted what that put in); a search in Safari (8 actions, 32 s:
  it searched a second time by typing the search's whole address); Settings scrolled down to Privacy & Security (3
  actions, 19 s); and a task stopped half-way from another terminal (stopped in about 0.5 s, and `manina screen` and
  a run had the phone at once). A tap took 1 to 1.4 s. Every session opened and every click landed on its place; a
  command was dropped for a screen that had moved on 0 to 2 times a task, and none was made twice. One request in six
  to open a session got no answer in 15 s through that Mac's proxy, and the next one did at once: it is now sent
  again once.
- Tried on a Mac against a stand-in for the service (an answering WebRTC peer on the same computer), which the
  tests still do: the session opens, the video arrives there as H.264 that decodes, each frame with its time, a
  click sent down is tapped at the right place of the phone's frame, and the session ends when told.
- Voice, tried on our test iPhone 13 Pro against the service, with the page in Chrome and a recorded voice for its
  microphone: "Open Settings" was done with one tap, and "Open Calculator" 21 s later as well. About 50 packets of the
  page's sound a second went up, and none came down. A page loaded again ends the session (it stops it as it goes);
  a second page connected to the same session went on being heard.
- Tried on our test Android phone over wireless adb (a 474 x 1054 video of its 1080 x 2400 screen), against the
  service, on the Codex CLI's sign-in: "Open Settings", done; a one-minute timer in Clock, done (10 actions, Skydive
  told to look again 3 times); a search in Chrome, which was not on the phone: after 27 actions Skydive ended the
  session with `limit_exceeded`, which the command then said only as "Skydive ended the session" and now names; the
  same search in the phone's own browser, done in 4 actions. Skydive pressed Esc three times there, which the phone
  did not have: Esc is Back on Android now. Every effect was judged 0.07 to 0.11 s after the tap, before the picture
  showed it, so each was said as no change: the screen is now looked at for up to 0.35 s. Tried again with both:
  Settings (1 tap), the timer (4 actions, 15 s), the search, and a menu closed with Esc, all done; 12 taps of 13 were
  seen to have done something, and the one left had done nothing; no command was made on a page that had moved on.
- Tried on our test iPhone 13 Pro again after that: Settings, a sum in Calculator by its keys (1, 2, +, 3, 4, =, no
  key pressed twice, 16 s), a task changed half-way with `skydive send` (straight into Notes), and a search in Maps
  (5 actions, 23 s), all done. Three things it showed are mended since: the pointer taken ahead was aimed at the
  place again when it had not been seen there (2 s lost); every Calculator key was said to have done nothing, looked
  at before the mirroring showed it; and Cmd+Space, which opens Spotlight on the Home Screen only, cost 5.4 s each
  time before the pull down.
- Not yet tried: an iPhone from a Windows PC, and Manina's own `openai-codex` sign-in in place of the Codex CLI's.

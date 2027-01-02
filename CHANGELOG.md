# Changelog

## Unreleased

- Android: `manina android status` now checks input after the stream starts or reconnects, so it reports
  permission changes during startup. A failed check with no error message now reports input as unavailable.

## 0.2.67 · 2027-01-02

- iPhone first pairing: the pairing window stays open 15 minutes whoever opened it, and 30 while `manina iphone pair`
  holds it, instead of 3. An agent's `manina iphone pair` cut off by its own time limit, or a person reading the guide
  slowly, no longer finds the receiver gone halfway ("no response from user"). The guide opens the window again for
  as long as its steps are shown. A phone that pairs in the window is still checked against the mirrored picture.
- Mac: when the iPhone is paired but not connected, the guide and `manina iphone pair` no longer say to tap the Mac's
  name in Settings → Bluetooth (on iOS that tap says "not supported" and drops the pairing). It says to keep the
  iPhone unlocked near the Mac, which reconnects by itself, and to pair again only if the Mac is gone from My Devices.
  Windows is unchanged.
- On a Mac, `manina iphone forget` asks macOS to remove the matching local pairing. This requires
  the updated helper and can disconnect other Bluetooth services on that iPhone. Forget the Mac on
  the iPhone too. If the Mac appears twice, use Settings → Accessibility → Touch → AssistiveTouch →
  Devices → Bluetooth Devices and choose the keyboard only if there is one identifiable match.
  Pairing can still take a retry.
- A connection that only checks for a mirroring receiver no longer holds it indefinitely during pairing.
- On Windows, when a narrow image of a row yields no words, Manina checks a taller area of the same
  picture before deciding whether the row is still safe to tap.
- Usage stats: an iPhone that paired and connected but mirrored only after the pairing window ran out was counted as
  `not_mirroring` a minute later, though since 0.2.66 it is let in and works. `pairing_ended` now waits for it (up to an
  hour) and says `succeeded` with `after_window`, how long after the window ran out it mirrored.
- Usage stats: `phone_used` and `run_ended` say which kind of phone it was, in `device_kind`: `iphone`,
  `ios_simulator`, `android`, `android_emulator` or `unknown`. It is told from what Manina already has (a Simulator
  is driven through simctl; an Android emulator has an `emulator-*` serial or an emulator's model), so nothing more
  is asked of the phone, and only the word is sent. Tests in `packages/core/test/stats.test.ts`.
- Downloads are one line: `manina update`, `install.sh`, the npm launcher, `manina android setup` and `manina receive`
  draw a bar with the percent, the megabytes and the speed over itself in a terminal, and take it away when they are done.
  `manina update` printed a line for each tenth. In a script or a log, one line says what is being downloaded.
- Fewer lines at a person's terminal. What is only waited for ("planning…", "working on step 3…", "waiting: …", the
  sign-in) is one line drawn over itself. The advice for a coding agent and the dump of the screen's text after `run`,
  `find --tap`, `tap`, `swipe`, `type` and `screen` are left out; an agent's shell, a pipe and `--json` get them as before.
  The lines about a newer release and a missing sign-in are short and come once a day, not after every command.
  `find` says "Not on the screen now" instead of a place and a probability. Tests in `apps/cli/test/progress.test.ts`,
  `update.test.ts` and `follow.test.ts`.
- At a person's terminal, `manina help` is one screen with the commands used most (`manina help --all` has them all),
  `manina doctor` gives one short line for each check that is fine, and `manina devices` is a table with a heading: the
  phone, whether it is ready or what it lacks, and what `--phone` takes for it. Long lines of `help`, `doctor` and
  `history show` break between words and stand under their text, and each run in `manina history` is one line. An
  agent's shell, a pipe and `--json` get the same as before. Tests in `apps/cli/test/fold.test.ts`.
- `manina auth` and `manina model` end with the models a run uses now ("Model: Manina (acts and plans)") instead of
  the rule that picks them. A run that ended as done no longer ends with a line about feedback, in the terminal and
  the interface; one that did not still does, and the page keeps its form.
- The name is in the site's rainbow in the download line, "Updated manina", "Installed manina" and `manina version`,
  in a terminal that takes colors. The installers' notice about the usage stats is three short lines, with a link to
  the whole list; what is sent has not changed.

## 0.2.66 · 2027-01-01

- iPhone: opening an app through Spotlight works on an iPhone whose Spotlight keyboard is translucent, so that its
  letter keys are not read on the mirrored picture. Spotlight was never taken as up there, and every open waited
  30-100 s before falling back to the Home Screen icon. A keyboard's bottom row (space with 123 or the return key),
  a heading read as two words, and Spotlight's "Search in App" now count too. On our test iPhone 8 Plus (iOS 16), 5 of
  5 opens found Spotlight in 4-19 s, where 0 of 6 did before. Test in `packages/core/test/hid.test.ts`.
- iPhone pointer: a re-measure that lands only approximately (the pointer not seen on the picture) no longer replaces
  a travel that was measured exactly; before, every later tap said the pointer could not be seen on the target
  (reproduced on our test iPhone 8 Plus). The exact travel stays in use, and a re-measure that lands still replaces it.
  Test in `packages/core/test/travel.test.ts`.
- A goal that names a chain of pages ("Open Settings, then Accessibility, then Touch") is checked on its last page.
  It was checked on the first page after "then", so a run that reached Touch ended as "needs: could not verify the
  requested page titles" (reproduced on our test iPhone 15). Test in `packages/core/test/arrival.test.ts`.
- Remote access (`manina remote`): each agent that opens an onboarding link now gets a token of its own, and starts
  read-only: it can list the phones, read the screen and follow runs, and a tap, typing or a run answers 403
  `read_only`. The owner compares the six-character fingerprint the agent shows with `manina remote list` and gives it
  control with `manina remote allow CLIENT`; `manina remote revoke CLIENT` cuts one client off from its next request.
  A client never has what is the owner's (history, pairing, sign-ins, settings, stopping the server), with or without
  `--phone`. A link now works once. `manina remote add` makes a client by hand and prints its token once. The shared
  token of earlier versions keeps working with the rights it had, with a warning: `manina remote rotate` now turns it
  off and prints a link, instead of making a new shared token. `remote setup --json` no longer prints a token. Tests in
  `apps/server/test/remote.test.ts` and `apps/cli/test/remote.test.ts`.
- iPhone: a tap on a list row that stands still is no longer refused as "The target row could not be confirmed before the
  tap". The row is read again on a narrow strip before the tap, and that reading placed the label a little lower than
  the whole screen's (on our test iPhone 15, "Touch" in Settings > Accessibility), so every try was refused and the run
  ended stuck; saved steps were also left at that tap. A row that scrolled away is still refused. Test in
  `packages/core/test/arrival.test.ts`.
- Usage stats: a script or agent that asks again for a missing phone (no Bluetooth link, several Android phones) about
  once a minute or slower was one event per ask, because repeats were grouped only within 42 s of each other. Repeats
  of the same failure within half an hour are now one event and a count, sent every ten minutes instead of every
  minute. No command waits or stops differently. Tests in `apps/cli/test/telemetry.test.ts`.
- A sign-in that manina.ai has refused to renew (ended or revoked) is no longer asked about again for 15 minutes in the
  same process: the server renewed the token every few minutes whether or not anyone was using it, and each time sent
  a request the site had answered 401 or 403 already. `manina login` is still what to run, and a new sign-in is asked
  at once. Test in `packages/core/test/client-401.test.ts`.
- A task that ends with "then stop ..." (for example "Open Calculator and work out 17 times 23, then stop with the answer
  on the screen") is no longer ended as "needs: could not verify the requested page titles": "stop ..." was read as the
  name of a page to find. The page-name check is also skipped when the phone's screen is in another script than the
  English name in the goal (a Chinese phone never shows "Display"); the model's verdict decides then. On our test Redmi
  (Chinese interface), 11 ordinary tasks ended done 11 of 11 where 4 of 7 of the same tasks ended as needs before.
- No phone at hand on the first run: the first steps in `manina` and the end of `manina help` now say that a booted
  iOS Simulator on a Mac is used by itself with no pairing, and where to try the Phone-Use LLM on a screenshot.
  `/phone simulator[:UDID]` picks a simulator in `manina`, and `/phone` completes simulators too.
- Pairing an iPhone for the first time now goes Zoom, Screen Mirroring, then Bluetooth, in `manina`, on the web page, in
  `manina iphone pair` and on the page its QR code opens. A Wi-Fi or firewall problem shows before anything is paired.
  An iPhone that starts mirroring late in the window has two minutes to pair. Paired iPhones reconnect as before.
- An iPhone paired over Bluetooth that had not mirrored yet could not mirror once the pairing window had closed: the
  iPhone said "Unable to Connect" and nothing reached Manina, while `manina iphone status` said to choose the receiver
  under Screen Mirroring. The first phone that chooses it is now let in, after the window as in it, until it has
  mirrored once (reproduced on our test iPhone 15 from a Mac: 0 of 5 got a picture before, 5 of 5 after).
- Windows: opening a pairing window turns Bluetooth on when it is turned off, instead of `manina iphone pair` stopping
  at once (not when Bluetooth is disabled in Device Manager). Reproduced on our test PC.
- Windows: an iPhone whose Bluetooth device the pointer check had turned away could not pair again: its taps on Pair
  did nothing, because Windows kept that device's pairing after the iPhone forgot the PC. Forgetting the phone, and the
  next pairing window, now remove Windows' pairing of a device that was turned away too (reproduced on our test PC and
  iPhone 15).
- `manina iphone pair` that ended with the iPhone paired but not mirroring said the iPhone was not let in until the
  window opened again, and to pair again. Since a paired iPhone that never mirrored is let in after the window, it
  now says there is no need to pair again, and what to choose under Screen Mirroring.
- Pairing over Bluetooth: "not listed? go back and open Bluetooth again" is shown under the step from the start
  instead of after a wait; on Windows also "nothing happens when you tap it? tap it again". On our test PC and iPhone
  the first page opened missed the PC in 3 of 21 runs (2 listed it on the next page), and the first tap went
  unanswered in 6 of 20; in the 8 runs that went back and tapped again as these lines now say, all 8 paired.
  Paired but not connected now says to tap the computer's name under Settings → Bluetooth if it says Not Connected.
- A new Bluetooth device whose pointer did not show on the picture was turned away at its second miss, a few seconds
  after it paired: on our test PC the iPhone that mirrored was turned away 19 s after its keyboard subscribed, and
  could not pair again until it was forgotten. A miss now turns a new device away only once its pointer has been
  missing for 20 s, and each miss is logged with what the picture did.
- Usage stats: `pairing_ended` for a phone paired but not connected says how far it got when the helper said nothing
  more (`link`: "dropped", "no_keyboard" or "no_contact").
- Usage stats: a pairing window the guide opens again within a minute is the same pairing, sent once with what any of
  its windows saw. `pairing_ended` adds `windows`, `first` and `mirrored`, and sends `bluetooth_seen` and `contacted`
  whatever was missing.

## 0.2.65 · 2026-12-31

- Usage stats: repeated missing-phone failures were grouped only when they came less than 10 s apart, shorter than the waits a scripted check itself makes between tries (up to 30 s), so a check that had backed off was reported again on every try. They are now grouped up to 41 s apart, and an agent's tool calls (`via: "mcp"`) that fail on the same missing phone again are grouped as redirected commands are (one event and a count). Nothing a command returns or waits changed.
- Signed-in API calls: a 401 now renews the access token once and sends the call again, instead of failing a call whose token was merely stale. A sign-in the site no longer knows still signs the CLI out; a second 401 is the answer. Reproduced in tests against a stand-in API.
- Flows on an iPhone: three reasons a task was never learned, fixed with no flag or default changed (reproduced on our test PC with an iPhone 15). (1) A run that only opened the app (Settings opens on the page it was left on, which was already the goal) counted as the shortest known run of the task and was saved as a flow of one step, so every real run after it looked "clearly longer" and was never learned: such a run is now neither learned nor the bar, and a flow that only opens an app is not saved. (2) A run being learned pressed a keypad's keys together on the keyboard, and #843 rightly stopped learning such a run, so a calculator sum was never learned: a run being learned now taps the keys one by one. (3) A run being learned always had its DONE checked by the planner, a few seconds each time, even after it had already detoured and could not be learned: the check is now kept for runs that can still be learned.
- Saved steps (flows) were slower than no flow on an iPhone driven from a Windows PC (reproduced on our test PC and iPhone 15). Three causes, fixed with no flag or default changed: (1) a saved step's ask went through the API's edge (2-13 s a call from that PC, 25 s when a connection stalled, then the model took over) while an act goes to a regional gateway (0.4-0.7 s); it now goes to the gateway like an act, one try of at most 10 s, and a gateway that does not know the route sends it to the edge as before; (2) a calculator run whose keys were pressed together on the keyboard was learned from its first taps only (the keys pressed with them are no steps), so the replay ended early, failed the check and planned the whole sum again; such a run is no longer learned; (3) Windows' text reader gave the U of "Software Update" as "IJ" at times, so the arrival check ended `needs` ("Could not verify the requested page titles") on a page that was reached; "IJ" is now read as U in titles.
- Learned navigation now learns only from clean runs: a run that went into a page and back out (a tap then BACK), launched the app twice, or took clearly more actions than the shortest known run of the same task on that phone is not learned (reproduced on our test iPhone 15: a 9-action warm-up of a 4-action task was saved and replayed, so the flow was slower than no flow). A saved flow is replaced by a shorter one from a later clean run and never by a longer one, and `manina intents learn` cuts the in-and-out detours before saving. A swipe straight undone by the opposite swipe (up, up, down, down inside a page, what the 9-action warm-up did) counts as a detour too. The flags and defaults are unchanged.
- Windows: two Bluetooth helpers advertising under the PC's name no longer cost the iPhone its pairing (reproduced on our test PC: a server stopped with `keep` left its helper, a server of another config dir started a second, the iPhone's links dropped without listening and the helper removed Windows' pairing as "unbonded", so the iPhone had to forget the PC). A server now takes over a helper of its own build that is already advertising, ends one of another build, and says how to stop one it cannot take, instead of starting a second. The unpairing rule keeps the pairing, and says why in the log, while another helper runs or ran in the last 2 minutes, or this helper started less than 2 minutes ago.
- Experimental: [live steps](docs/cli.md#live-steps) (`manina live check|learn|run`, and `{ "do": "live" }` as a
  step of an intent's flow): for a screen that needs fingers kept down and moving (a video's timeline, a slider, a map, a drag,
  a game's joystick with its fire button). A recipe names things in words and says what each of two pointers does
  with them (`hold`, `drag`, `tap`, `pinch`); Manina's model is asked where they are several times a second, the
  planner may be asked where to go, and the pointers stay down in between. Pointers lift when the model is late
  with its answer (1 s, or three times its usual pace up to 3 s; a recipe's `ttl` sets it), and at once at the recipe's
  `until`, after `--seconds`, on Ctrl-C, on any error and when the app is left; with none of the recipe's targets in
  sight nothing is pressed. A live step saved in a flow needs `seconds` or an `until`. iPhone only, over Bluetooth
  touch. Off unless a live step is run: every other command, flow and run is unchanged. The
  planner is asked only when there is a reason (nothing to act on, a lever that gets nowhere, a new sight, an answer
  `askEvery` seconds old) and `until` is looked for every `untilEvery` seconds, since each is a planner call. A
  recipe's fields may still change. On our test iPhone 15 a recipe walked a game's character from room to room and
  held fire while it moved.
- `manina iphone touch FINGER X Y | FINGER up ...`: two fingers moved on their own, so one can stay down and drag
  while the other taps (`POST /iphone/touch`).
- `manina iphone record --pause-mirroring` on a phone where the pull from the top right corner opens no Control Centre (reproduced on our test iPhone 8 Plus, iOS 16.7: the way back to mirroring could not be read, so nothing was changed). Every time Control Centre is opened with a picture to look at (the mirrored one, or, while the mirroring is paused, one over USB), it is now checked on the picture; when it did not open, AssistiveTouch's floating button is clicked, then its menu's Control Center, each click aimed after a picture, and the way that worked is kept for the next time. The command that holds the USB cable now sends pictures from the start (before: only while stopping). The Screen Mirroring list is drawn up when the receiver is not in the rows shown while the way back is read, and the pointer is looked for over USB with the small step uncompressed pictures allow (it shows by only a few levels on that phone's dark list, so the row was never confirmed and mirroring did not come back). Checked on that phone: a 10 s recording was copied out of Photos (about 60 frames a second by ffprobe, longest gap between frames 33 ms) and mirroring came back by itself.
- `manina iphone record`: the red recording indicator is now also looked for right of the Dynamic Island (on our test iPhone 15 it was never seen there, so a started recording was reported as not started and a stop as "not running"). With `--pause-mirroring`: the way back to mirroring is read again just before the pause, and its row is trusted beside other receivers for that one return (before, mirroring did not come back and said `list_changed`); "Manina x3" read as "Manina ×3" by the text reader is the same name; and a stop tap that missed is noticed when the picture is back (the red indicator still on) and the button is tapped again, up to three times. Choosing the receiver blind can still miss on our iPhone X (iOS 16.7): it is then said as a warning, as before.
- `manina iphone record --pause-mirroring` on iOS 16: the receiver's row was tapped blind and iOS took the tap as the pointer arriving (`not_chosen`, mirroring did not come back). Now the command that holds the USB cable (`--usb`) takes pictures of the phone's screen while the server chooses the receiver again (the server asks for each one, so the server may be on another computer), Screen Mirroring's button is looked for on the picture (the place learned while mirroring is another, wider button), the receiver list is drawn up until the row shows, and the pointer is checked on the row before the click. Where no picture can be had, the row is tapped by the place learned after the pointer has settled for 1.5 s, and a miss is tried once more with the mirroring read back each time. Every click on iOS 16 now waits for the pointer to settle first (a click right after a move only made the pointer arrive). `native/macos` gets `manina-helper usbshot OUT.jpg` for the picture (one iPhone on the cable; with several it takes none).

## 0.2.64 · 2026-12-30

- [Learned navigation](docs/cli.md#learning-a-navigation-task): on Android phones, a saved intent or a task run
  again is learned once it ends with a checked DONE, and its next run replays the saved steps with a fresh look at
  each screen (in about half the time, on our test Redmi). Steps that pay, send, post or delete always stop for the
  person. On by default for Android only; `MANINA_FLOWS=1` turns it on for iPhones, `MANINA_FLOWS=0` turns it off.
  An offline command tests replay decisions.

- `manina iphone record OUT.mp4 --usb UDID`: records the iPhone with iOS's own Screen Recording (full frame rate, original file copied from Photos over USB, nothing deleted on the phone). `--capture` writes the mirrored picture at 5 frames a second instead; a failed native recording is never replaced by it.
- `manina iphone record OUT.mp4 --usb UDID`: records the iPhone with iOS's own Screen Recording (original file copied from Photos over USB, nothing deleted on the phone). On our test iPhone 15 (iOS 27) it records at 60 frames a second while the screen is mirrored; iOS 16.7 refuses to record while mirrored, and the command says so (`--pause-mirroring` ends the mirroring for the recording and starts it again). `--capture` writes the mirrored picture at about 5 frames a second instead; a failed native recording is never replaced by it.
- `manina run` no longer stops for a known first-launch consent sheet, such as the App Store's "Personalised Ads" or the analytics question: it taps the button that shares least ("Not Now", "Don't Share") and goes on. A screen that also asks to sign in, for a password, a payment method or terms, is never answered this way, and the iOS permission alerts (location and the like) still wait for a person.
- `manina type` on an iPhone: when the keyboard is gone because a sheet closed right after the field was tapped (App Store's "Save Password for Free Items?"), the place last tapped is tapped once more and the keyboard must be seen before anything is typed. If it still is not, the refusal says the field was tapped again.
- `manina type` on an iPhone password or verification-code field: AirPlay masks such a field and its keyboard, so `type` refused with "no keyboard is on the screen". When the screen shows such a field, the keys now go through the keyboard link without a keyboard in view (ASCII only; the text is never logged). `manina type --hid` sends the keys that way for any field, with no check. `manina iphone input` is listed in `manina --help`.
- A flow now starts with a single goal such as “Open Settings” or “打开设置”. If the flow requires a specific page, it still checks for that page separately.

## 0.2.63 · 2026-12-30

- A script that runs the same command again and again while the phone is missing (no phone, several phones, Bluetooth
  not connected, not mirroring) now waits 0.5 s, 1, 2, 4... up to 30 s before each command exits (with up to a quarter
  more, so scripts started together do not ask together), instead of a flat 2 s. The first check is never delayed, every
  check still runs, and `manina` says once on stderr when the waits begin and once when they end. `manina wait --ready`
  asks again after 0.5 s, 1, 2, 4... up to 15 s. Usage stats: the same failure repeated by any redirected command is
  sent once, with a count, as the `android` and `doctor` checks already were. Checked on our test computer with no
  phone: ten runs in a row took 19 s before (2.1 s each) and 75 s after (0.2, 0.7, 1.1, 2.5, 4.6, 8.9, 17.8, 30 s...).

- After Bluetooth pairing, `manina iphone pair` points straight to the receiver to select in Control Centre.
  It distinguishes a new keyboard connecting from an old pairing reconnecting, and waits for the first picture
  once the receiver accepts a connection.
- iPhone input pauses when system Zoom may still be magnifying the display. Check 1.0× on the phone
  before using `manina iphone confirm-zoom`. Manina blocks shortcuts that toggle or increase system Zoom
  and no longer repeats an unresponsive first tap with the pointer.

- On a Mac, `manina receive` copies one file by name from an iPhone app that supports File Sharing.
  It uses an existing USB trust relationship, checks the saved bytes and keeps both the original
  and any existing file of the same name.

- For a first iPhone pairing, Windows names the PC in Bluetooth and explains why to skip nearby “Manina” entries.
  On a Mac the keyboard advertises a short suffix such as “Manina-ABCD” so nearby keyboards can be told apart.
  The guide also covers iPhones that display “Mac” or the computer name instead.
- Mac: Bluetooth starts when a coding agent starts Manina. macOS asks for Bluetooth on behalf of the app a program was
  started from; where that app does not say what it uses Bluetooth for (Claude Code's own program does not), macOS
  ended Manina's Bluetooth helper each time instead of asking, and no iPhone could pair ("the Bluetooth helper
  stopped"). The helper is now started again as Manina itself: macOS asks once whether "Manina" may use Bluetooth, and
  the steps name Manina in System Settings. A terminal that was allowed before is not asked about again.
- Usage stats: how the Bluetooth helper ended by itself (one of six words), and a pairing the server's stop cut short.
- On iPhone, steps such as “Pinch out on the map to zoom in” now make a two-finger pinch, once per step.
  Before, Manina double-tapped instead or stopped without zooming.
- iPhone: `manina push` of a photo or a video says how to put it in Photos too. It lands in Files, and an app that asks
  for a picture (a profile photo, a post) shows only Photos: the answer now ends with the `manina run` that saves it
  there (`next` in `--json`), and the phone skill says the same.
- npm: the launcher no longer keeps every version it ever unpacked in `~/.manina/versions` (about 70 MB each).
  Each run marks its own version as used, and removes the versions not run for 14 days, but never the one the
  installer named current or the one Manina's server is running. Nothing changes with `MANINA_INSTALL_DIR`.
- The record of runs (`runs.jsonl`) no longer grows for good: past 4 MB it keeps the last 1,000 runs. The page,
  `manina history` and `history show latest` ask the server for the few runs they show, not the whole record;
  `history --json` lists the last 30, and `history export` still writes all that are kept. docs/data.md says how
  long runs are kept, where the file is to delete it, and where the program's versions and adb take room.
- iPhone pointer calibration waits for a delayed first move and detects a phone resting sideways.
  Landscape touch can use the measured side, and Calculator checks the result above the scientific keys.
- Mac: reading the screen's text keeps working in a long session. On an Intel Mac with macOS 26 the text reader
  that stays running could stop recognising after about 500 pictures, with no error, and return a few Latin guesses
  instead, so typing stopped with "no keyboard is on the screen" while the keyboard was showing. A new reader now
  takes over after 400 pictures, once the old one has answered what it was sent.

- The planner is no longer dropped from a run when its request was too large or had a field it refuses. Each field
  stays within the planner's limits, and a refused request is asked again once without the optional parts and with a
  smaller picture. Before, the run carried on without a plan.
- A step that taps where its text repeats the goal ("Open Settings, go to General…") stays a tap. Before, it was
  turned into opening the app through Spotlight, which fails while that app is already open.

## 0.2.62 · 2026-12-29

- On iPhone, Bluetooth drags keep their final coordinates through release. When the Zoom menu
  shows magnification, Manina asks iOS to zoom out instead of toggling magnification (#811).

## 0.2.61 · 2026-12-29

- On iPhone, a time zone query no longer finishes while the Date & Time row is still loading (#802).
- An AirPlay & Handoff goal recognizes the AirPlay & Continuity page on newer iPhones (#803).
- On Intel Macs, the CLI and AirPlay receiver now pass `codesign --verify` with ad hoc signatures.
  These signatures do not establish developer identity or grant Gatekeeper approval (#801).
- If the iPhone pointer cannot be seen over the Back button, Manina tries the phone’s own
  Back action after checking that the same page is still open. If the pointer is still missing
  over the located arrow, Back checks the screen again before trying the keyboard shortcut (#800, #807).
- Manina can replace a search query when the plan describes the clear button by its position
  in the field or by naming the current query. After clearing the query, it can refocus the field
  without repeating the clear step. Clearing search history still requires confirmation (#798, #804, #805, #806).

## 0.2.60 · 2026-12-29

- On Windows, the iPhone pairing guide waits for the Bluetooth keyboard to appear. After Bluetooth
  comes back on, Manina retries a stalled keyboard advertisement and reconnects to the paired iPhone
  (#789, #791).
- On Mac, the guide explains how to recover when iOS rejects a saved pairing and what to try when
  two Bluetooth entries have the same name (#796).
- The CLI, MCP and phone skill direct agents to locate tap targets with Manina and pause if the model
  is unavailable. The CLI and MCP also explain when a step limit cuts a task short (#790, #792).
- Chat providers can report a refusal or rate limit even when the error message contains only JSON (#794).
- Repeated scripted Android status checks slow down when several phones are connected. Identical
  connection failures in scripted checks are counted separately from the first failure. The version
  check in a doctor report no longer conflicts with the CLI version (#793, #795).

## 0.2.59 · 2026-12-29

- iPhone model actions use Bluetooth touch with Accessibility > Zoom at 1.0× and the controller hidden.
  Manina keeps the AssistiveTouch pointer available for older pairings and phones that ignore touch (#785).
- Manina now predicts follow-up actions selectively by default. To disable prediction, start the server
  with `manina serve --act-predict off` or `MANINA_ACT_PREDICT=0`.
- Manina checks the focused field before repeating text and verifies page titles on navigation tours (#786).

## 0.2.58 · 2026-12-29

- If Manina loses sight of the iPhone pointer, it moves the pointer back to its starting position and
  aims again at normal speed. It clicks only after confirming where the pointer landed (#779).
- On a dark key, the iPhone pointer can match the background. Manina now checks which part of the digit
  the pointer dims to confirm where it landed (#783).
- For simple integer calculations on iPhone, Manina checks the Calculator display against the expected
  answer before reporting success. If the number is missing, unreadable or wrong, the run stops for help (#780).
- In iPhone Calculator, Manina tries the keyboard for consecutive digits and operators. If the screen
  stays unchanged, it taps the first key in the same step and continues with taps (#781).
- On macOS 27 and later, if Vision fails to read a screen, `screen --text` tries another accurate reader
  that understands Chinese and English before falling back to Latin text only (#768).
- On Windows, the iPhone pointer check now ignores small changes away from the pointer, such as the Clock
  icon’s moving second hand. On our test PC, median Home Screen tap time fell from 12.7 to 1.85 seconds (#763).
- On Windows, if two attempts to aim leave the iPhone pointer still, status stops reporting that the phone
  is listening. The next command checks the connection, restarts the Bluetooth helper once if necessary,
  and suggests how to reconnect if input still fails (#764).

## 0.2.57 · 2026-12-28

- Runs use `/act` by default again. To try single-finger action prediction, set `MANINA_ACT_PREDICT=1` when starting
  the server (#769).
- Read-only goals stop before a switch change. On portrait iPhones, Manina also checks for a switch at the
  tap point on the right side of the screen (#771, #774, #776).
- On iPhones without a Dynamic Island, the pointer can reach controls at the top of the screen (#771).
- On Windows, iPhone taps on the dock and tab bars aim from the pointer's home position. If lifting the pointer
  fails to reveal it, Manina moves it back down before clicking (#759, #761).
- iPhone pointer calibration now accepts measurements from screens with square corners (#760). Pairing an iPhone
  also works while the server is driving an Android phone (#758).
- On Mac, text recognition retries in fast mode if the accurate pass fails. If an iOS permission dialog blocks
  the Home action, Manina identifies the dialog (#762).
- Model connections over WebSocket now follow `HTTPS_PROXY` and honor `NO_PROXY` (#766). Runs reuse text already
  read from a screenshot when checking for repeated taps (#767).
- For a single swipe or bookmark, Manina checks the result after the first action and stops if it cannot confirm
  the change (#772).

## 0.2.56 · 2026-12-28

- Step actions use `/api/playground/act-predict` (`/v1/act-predict` on the regional gateways, single-finger) with a
  `< 2 ms` local screen check (`36×64` grayscale dHash, center-alert and commit-safety guards): same-screen keypad or
  tap bursts (`SAME_SCREEN_CHUNK`) and tap-to-focus followed by typing (`FOCUS_THEN_TYPE`) run without another round
  trip to the model, and drop the remaining predicted steps with zero side effects whenever the screen diverges.
  Older servers, free-credit-only accounts (`402 paid_account_required`) and keys at their spend limit (`409`) fall
  back automatically to `/api/playground/act` (`MANINA_ACT_PREDICT=0` turns predictions off). Home Screen icon jiggle
  settles without waiting out the full settle timer.
- The model's calls (find, act, plan) go straight to the nearer of Manina's regional gateways, `sg.llm.manina.ai` or
  `us.llm.manina.ai`, picked at start by asking both for `/v1/status` and kept for the run; `api.manina.ai` when
  neither answers, or with `MANINA_API_ROUTE=edge`. From our test PC on a home line in China, `/v1/status` of the
  Singapore gateway answered in 0.27-0.35 s, while `api.manina.ai` took 3.5-3.7 s or did not connect in 20 s (3 of 5).
  A screenshot is sent gzipped; a find or act unanswered after 4.5 s is sent to the other region with the same
  Idempotency-Key, billed once. A `402` on `/v1/locate` or `/v1/act` switches to that regional gateway's
  `/api/playground` passthrough so a new account's free credit pays it without falling back to `api.manina.ai`, while
  a `402` from the passthrough itself (`plan` included) is returned at once.

## 0.2.55 · 2026-12-28

- Out of credit, `find --tap`, `run` and a `tap --text` that also misses by the screen's text now say that the
  Manina credit is used up and how to top up, instead of a not-found error. Through MCP they say it without the
  purchase link, and point to `manina auth`.
- An agent with no phone skill hears of `manina skill install` once an hour even while it is also told to sign in
  or that a newer release is out: before, either of those left the skill hint out every time.
- A command's usage stats (when they are on) say which of Manina's own hints its answer carried: that the phone
  skill is missing, that a newer release is out, that nobody is signed in, or none. Nothing else is added
  (docs/data.md).
- On a slow network a step no longer ends "Manina did not answer in time" after 15 s: each try of a call to Manina's
  model (a step's act, a find) may take 25 s, and one with no answer in that time, or whose connection was lost, is
  sent once more with the same Idempotency-Key, so the API gives the answer it made for the first try and bills it
  once. Only the question is asked again, before anything is done on the phone. An act waits at most 50 s in all, a
  find 33 s (a find still unanswered after 8 s is sent again alongside the first, which is no longer cut off), a plan
  30 s as before. On our test simulator, with 10 to 16 s added before each request reached the API, "Open Settings
  and go to General" was done 5 times in 5 (0 in 5 before: each run ended at its first step after 15 s).
- A run that swipes one way on a page that no longer moves stops looking there: after two such swipes the planner is
  told the page ends there and what it looks for is not on it, and the second time the run ends as needs with "Manina
  scrolled to the end of the page again and did not find what it looks for", no longer at the step limit. A swipe that
  only shows the list's scroll bar counts as moving nothing. On our test iPhone Simulator, "turn on 24-Hour Time" (no
  Date & Time page there) ended after 10 steps, not 100; looking for iPhone Storage, after 12.
- iPhone Simulator: text with lowercase letters is pasted, no longer typed key by key, so the simulator's hardware
  keyboard no longer capitalizes or corrects it ("tomsmith" came out "Tomsmith" in a login form, and the sign-in
  failed). A step that taps the keyboard's go, search or return key right after typing presses Return: the simulator
  shows no keyboard while its hardware keyboard types, and the tap landed on the page instead (on our test simulator,
  Safari went round the address bar for 40-50 steps; now the page opens on the first go).
- A run no longer stops right after "+", Add, Save or Create opened a form: such a button counts as tapped again only
  at the same place on the page where it took (the list it added to), and a step the model names by the goal ("add a
  contact ...") takes its button from its plan line, not from the goal's words. On our test iPhone Simulator, adding
  a contact, a reminder, a photo album, a Files folder or a Safari bookmark ended as needs at the first tap on the new
  form or menu: 9 of 21 runs before, none after.

- `manina share` publishes a run as a replay page at manina.ai/runs: each step's screen, its tap and what it did (the
  last run, one by id, or the last N as one). It lists the steps, writes the pictures to a folder here to look at
  first, and asks before sending anything; a step that typed says only that it typed. Pages are link-only unless
  `--index`; `share list`, `share delete` and `share index` manage them. Each picture is read on this computer before
  it is published, and the serial number, IMEI, phone number, Model Number and the phone's name are blurred. A tap is
  named by the words where it went ("Location Services", "Display & Text Size"), and called a switch only at the right
  end of a settings row.
- The smallest one-off top-up on manina.ai is now $10, and the docs say so.
- `manina help` in a terminal ends with two lines on where to start; piped or with `--json` it is unchanged. `manina
  devices` with no phone and `manina doctor`'s failed checks (no phone, adb missing, Android phone not allowed) each
  name the one command that gets past it. Usage stats (when they are on) count the first `help`, the first `doctor`,
  the first phone reached and the first time each of those stopped a command (docs/data.md).
- iOS Simulator: input works with Xcode 27, whose SimulatorKit moved to `Contents/SharedFrameworks`.
- When the computer's text reader started failing every picture (on our test Mac, after a long-running Simulator
  server), each later step that needed the screen's text failed until the server restarted. Now a failed picture is
  read again by a fresh reader, and the next picture starts a new one; the error carries the reader's own message.
- `manina iphone pair` on a Mac running other Manina servers (separate config dirs) that only drive simulators or
  Android phones no longer refuses to start. Only another Manina's Bluetooth radio, video helper or receiver blocks it,
  each named with the server that started it, and the stop command ends that server.

## 0.2.54 · 2026-12-27

- While nobody is signed in to Manina and no model of your own is set, commands say so, with `manina login`: after every
  command at a terminal, at most once an hour to an agent or a script (on stderr, or `login` in `--json`), and once in
  each MCP session. A newer release is said to an agent as often: once an hour by commands in all, no longer once for
  `--json` and once for plain output, and once in an MCP session, no longer every hour.

- A model of your own on this computer (`localhost`, `127.x`, `::1`, such as llama.cpp's `llama-server`) needs no key:
  `manina login ID --api URL --model MODEL --vision` connects it without `--key` from a script too, and one written into
  `manina.json` by hand counts as connected. Before, `manina doctor` said "local is not connected" until a made-up key
  was saved, and a login without a terminal stopped at "Pass --key".
- The npm package's first run says how far the download of its archive has come, tries again when nothing comes for
  30 s or the download fails (three tries in all), and its last error names the address and `MANINA_RELEASE_URL` for a
  mirror (`{version}` in it is now replaced, as by the installer). Before, it said one "fetching" line and could wait
  with nothing said on a stalled network.
- `manina iphone pair` with an iPhone already paired but not mirroring says, under the Bluetooth step, that there is
  nothing to tap in Bluetooth: it links again by itself, and tapping the computer under Other Devices only says
  "Pairing took too long". The README says the same for later days, and that Manina's receiver is listed only once
  `manina iphone pair` has started or while Manina's server runs.
- iPhone: `manina tap X Y --json` says `sent: true` and `pointerConfirmed` (whether the pointer was seen on the place
  before the click). When it was not, the note now says the tap may have landed and to look before tapping again.
- iPhone: a tap on a Home Screen icon is confirmed. The pointer melts into the icon it hovers and the icon grows, a
  box larger than a lit control could be: on our test 13 Pro, every tap on the Settings icon opened Settings and said
  "not confirmed" (4 of 4); now 6 of 6 are confirmed.
- `manina screen --text`, `manina doctor` and every look with text: when the computer's text reader fails on one
  picture, it reads a new picture again (three tries, 0.5 s and 1 s apart). Its error now says the picture was taken
  and only its text could not be read, so it is not taken for a mirroring problem.
- iPhone: `manina screen --json` has `frameAgeMs`, the ms since the phone last sent a new picture, so a script can
  tell a picture from before its last action. When the phone has sent neither a picture nor its heartbeat for 8 s
  while mirroring, `screen` warns that the picture may be old (`stale` and `warning` in `--json`).
- Opening an app no longer fails at once when Spotlight is not read as up. Spotlight counts as up from its headings
  when its keyboard is not read as one, and when it is up on every look while its suggestions still come in. When it
  never comes up, the app's icon on the Home Screen page shown is tapped above its label, read there, before the run
  fails with `spotlight_failed` (no icon is guessed).
- `manina tap --text` on text that is nowhere on the screen taps nothing and says it was not found. Before, the model
  could still find a place for it: on our test 13 Pro, a made-up label on the Home Screen was tapped between two
  folders.
- iPhone: `manina screen` without `--text`, `manina iphone shot` and `manina iphone input` end with the way through
  Manina's model (`find --tap` and `run`, `next` in `--json`), and so do the refusals of a tap or a back (a back that
  changed nothing, text not found or found twice, a tap the pointer missed): `find --tap` first, `tap X Y` only
  without it.
- An agent that uses the phone with no phone skill installed where it reads skills hears, at most once an hour, that
  `manina skill install` adds the guide and that `manina run` and `manina find --tap` do the phone's steps. Only off a
  terminal (or with `--json`), only when no newer-release or sign-in hint is said, and not in CI.
- Server: every way it ends is written in `server.log` with its cause (a signal, unused for a while, or the command
  that stopped it, with its pid and version), and the next server says when the one before was killed or crashed.
- Android: with several phones ready and none named, commands and `manina doctor` give each one's exact `--phone`.

## 0.2.53 · 2026-12-27

- iPhone: a still screen is no longer taken for a dead picture. Before a command, a picture with no video for 8 s
  was probed with a pointer move and the receiver restarted when nothing followed in 2 s, which ended the mirroring
  until the receiver was chosen again. The receiver now passes on the phone's heartbeat (every 2 s while it mirrors),
  and the picture is checked only once that has stopped too. On our test Mac and 13 Pro the old check ended a healthy
  mirroring three times in four days; on this build a 2-hour run on that pair and one on our test PC and iPhone 15
  had no mirroring drop (501 looks, 59 of 59 commands done), and a receiver made silent was still found and
  restarted. The receiver program changed: this update starts a new one, so the iPhone has to be mirrored again
  once.
- Pairing: a pairing opened from the page or by an agent says, in the usage stats, what the server found of the
  firewall when it ends not mirroring (`manina iphone pair` already did).

## 0.2.52 · 2026-12-26

- The safety stop is lighter and on by default: a run stops only before it pays, places an order (立即购买, 结算,
  提交订单, Buy now, Checkout, Pay) or deletes what the goal does not ask to delete. Sending, posting, a form's
  Submit or 确认, adding to a cart, choosing a spec or a quantity and searching never stop. This is the `auto` mode,
  now the default (before, `ask`, which also asks when unsure and before sending). `manina safety off` turns the stop
  off for every run (`manina safety on` back on), `--no-safety` for one run. When a run stops for it, it says it was
  a safety stop and how to turn it off. `manina mode ask` keeps the careful mode.
- `--steps`: the lines already done are no longer shown to the model, so it does not choose one of them again
  (it tapped a field again after its text was in). The last line is always shown.

## 0.2.51 · 2026-12-26

- Shopping runs: adding to a cart, favourites or a wish list is no longer a step the run stops to ask about in
  `--mode auto` (a price or 确认 on the spec sheet made it one). Checking out, buying now, submitting an order,
  paying, sending and deleting still ask. After the shop says the item went in (加购成功, Added to cart), the run
  does not add it again from the same page. A sort, filter or switch step is not tapped a second time once its tap
  changed the screen. Reproduced on our test 13 Pro with a test shop page: added once with the chosen spec, done in
  22 steps; 立即购买 still stopped as `needs you`; 点销量排序 tapped once.
- iPhone from a Mac: Chinese mixed with Latin letters or digits (`CP-2015 吸锡带 2.0mm`) goes in through the
  clipboard, and a paste checks the Mac's clipboard still holds the text right before Cmd+V (set again twice at
  most). On our test 13 Pro the mixed text went in exactly, and a clipboard overwritten mid-paste was set again and
  the right text pasted.
- `--steps`: `paste "TEXT"` and `粘贴 TEXT` lines are done, through the phone's paste. A run no longer goes back and
  forth between tapping a field and its clear button without typing (on our test 13 Pro, 14 steps before; 6 after).
- iPhone: the pointer goes around the Dynamic Island instead of under it, nothing is tapped on the island, and a
  tap near the top is not made while Screen Mirroring's capsule shows Stop Mirroring.
- iPhone: `Open Taobao` also looks for the icon under 淘宝.
- `manina run` stops its run when its terminal hangs up, as on Ctrl-C.
- `manina storyboard --runs N`: one replay picture of the last N runs, from step pictures kept on this computer for
  3 days (`MANINA_NO_REPLAY=1` keeps none). Typed text is not shown.

## 0.2.50 · 2026-12-26

- iPhone: a run taps an iOS permission alert (Allow / Don't Allow) as it would any button, and the phone skill
  and the MCP instructions say that a permission the task needs (photo access to upload an avatar, the camera to
  scan a code) is no reason to stop or to warn the person first. Only when the tap leaves the same alert on the
  same page (iOS did not take the pointer's click) does the run stop as `needs you`, failure code `needs_person`,
  without planning again. A permission the task does not need is still the person's to give.
- iPhone: a click holds 140 ms (before 60 ms), short of the hold that opens a preview, so photo thumbnails and the
  buttons of a sheet at the bottom open on the first tap. Reproduced on our test 13 Pro: Photos thumbnails opened
  7 times in 10 before and 10 in 10 after, with no preview menu. A tap on Save, Done or Submit waits up to 2.2 s for
  the screen to settle (others 0.7 s). The phone is kept awake while a run or `wait` waits for the person. Pairing
  and `doctor` say how to hide the AssistiveTouch button, and how to add a second iPhone.
- A task stopped while its planner is writing no longer says "planner unavailable, carrying on", and the task is
  no longer marked as one whose planning failed: the stop cut the request off, the planner did not fail.
  Reproduced on our test Android phone with a planner of one's own, on 0.2.47 and 0.2.49 alike; after, the same
  stop ended as stopped with no planning failure, 2 times in 2.
- iPhone from a Mac: `type` (and a run's typing) puts in text with emoji, accented letters or line breaks inside it
  through the Mac's clipboard, as `manina paste` does. Before, an emoji was refused with nothing typed, and each
  line break pressed Return (in a web page's text box the two lines ran together). A line break at the end is still
  Return. Text the keys can make is typed as before when the paste does not show (the phone on another Apple ID).
  From Windows nothing changes: no clipboard of a PC reaches an iPhone. Reproduced on our test 13 Pro: "Coffee ☕️"
  in a web page's text box was refused before and went in after (13 s); two lines with emoji and a Return at the end
  went into a note 3 times in 3, line breaks and emoji kept (13 to 16 s).
- iPhone on Windows: a tap waits for a picture that comes late, as a measurement does since 0.2.49. A phone whose
  pointer travel was measured before does not measure again, so its taps went on assuming the 250 ms the PC's
  picture usually comes in: their first look, about 0.3 s after the move, saw the picture from before it, with the
  pointer nowhere or where the last tap left it, and the click went unconfirmed or a correction moved it off. The
  first look now waits for the picture to change, which also says how late it comes, and once it is late the look
  after each correction waits so too. Reproduced on our test PC and iPhone 15 with the picture made to come later
  on purpose, 12 taps each: 600 ms later, 5 confirmed before and 10 after; 1200 ms later, 0 before and 11 after
  (3.2 s a tap); unmade, 12 and 12 (1.6 and 1.2 s a tap). Every tap after the change opened the row it aimed at.
- iPhone: an update keeps the iPhone mirroring when it did not change the AirPlay receiver. Each release built the
  receiver anew, with its link time in it on Windows and its build folder on a Mac, so every update found another
  build, ended it and stopped the mirroring, and the receiver had to be chosen again on the iPhone. Reproduced on our
  test PC and iPhone 15: two builds of the same source are now the same bytes, and a server started from the other
  build took the receiver over (picture back in 6.4 s) where before the mirroring stopped.

## 0.2.49 · 2026-12-25

- iPhone on Windows: measuring the pointer waits for a picture that comes late. A measurement now sees how late the
  mirrored picture comes after the pointer moves, and when it is clearly later than the 250 ms it assumed, its looks
  (and every wait for the picture after) wait that long; a round that saw the pointer nowhere is made once more with
  every wait doubled. The pointer check before it waits for the picture too. On our test PC and iPhone 15 with the
  picture made to come 1200 ms later, 0 of 4 measurements worked before and 4 of 4 after (22 to 66 s); 600 ms
  later, 42 to 54 s before (most only approximate) and 18 to 39 s after; unmade, no slower (12.1 to 12.7 s).
- iPhone: a measurement that fails says what to look at (`manina iphone shot` shows whether the picture is this
  phone's screen now) and that AssistiveTouch is on when the pointer showed at the check, says on a PC that it
  measures in Settings, and no longer offers numbers to set by hand. `manina iphone pointer NAME measure` and a run
  that measures first say that they are measuring. The server log of a failed measurement says at how many places
  the pointer showed, how late the picture came, and whether Settings opened.
- Windows: a scheduled task that starts the server with the installed `manina.cmd serve` is found as the server's
  task. `manina serve --restart` over ssh said no server was running (on our test PC), and a command at a terminal
  would have started a second server next to the task's.

## 0.2.48 · 2026-12-25

- Windows: three of 0.2.46's Mac-first changes come to Windows, after a run on our test PC and iPhone 15: keeping
  the iPhone from locking for 10 minutes after its last use (`manina iphone awake` changes it), the update by
  itself after an hour unused, and the step said when the iPhone holds the Bluetooth link but does not use it
  (turn Bluetooth off and on on the iPhone), which until now was "reaching the iPhone" with no end. The QR code during
  pairing stays Mac only: Windows Firewall lets in only the AirPlay receiver, so the iPhone could not open the page.
- Windows: the iPhone keeps its keyboard and pointer when the Bluetooth helper ends by itself (it crashed, or was
  ended from Task Manager). Started again within a second, the new helper found the iPhone still on the old link,
  never using it, until Bluetooth was turned off and on in the iPhone's Settings. It now waits 15 s, so the link
  drops first and the iPhone connects again by itself: on our test PC and iPhone 15, 2 such ends of 2 left it so
  before, and 3 of 3 came back by themselves after (17 to 26 s).
- iPhone: measuring the pointer no longer fails with "the pointer showed at 1 of 12 places" when the picture comes
  late. Two looks that both missed the pointer were taken as the pointer having stopped there; now it is looked at
  again (up to four more looks). On our test PC 2 measurements in 6 failed that way, and 5 in 5 measured after the
  change.
- Android: a phone that was ready a moment ago and is gone from adb's list is waited for up to 8 s, as an iPhone's
  dropped link is, instead of the command failing at once with "no Android phone". Not back by then, it is said to
  be lost, with what brings it back: on our Mi Note, `adb reconnect` left it out of adb's list while it stayed
  plugged in, and "no Android phone" told the person to turn on USB debugging, which was on.

## 0.2.47 · 2026-12-24

- `manina wait --ready --phone iphone:NAME` against an older server (one still running from before an update) finds
  that iPhone. It waited the whole timeout and said the phone was not ready, though it mirrored and listened: on our
  test Mac, after `manina update` from 0.2.45, whose update leaves the 0.2.45 server running (#692).
- Updating from 0.2.45: its `manina update` leaves the 0.2.45 server running. Run `manina serve --restart` once
  after it, then on the iPhone choose “Manina” again under Control Centre → Screen Mirroring (this release's AirPlay
  receiver is new). From 0.2.46 on, `manina update` restarts an idle server itself.

## 0.2.46 · 2026-12-24

- Windows: four of this release's changes are Mac first, and come to Windows once they have been run there on a
  phone: keeping the iPhone from locking (`manina iphone awake` sets it), the update by itself after an hour unused
  (`MANINA_AUTO_UPDATE=1` turns it on), the QR code during pairing, and the step said when the iPhone holds the
  Bluetooth link but does not use it (`MANINA_WIN_UNUSED=1`). On Windows each works as in 0.2.45 until then.
- iPhone: `manina serve --restart` brings the picture back by itself after any length of mirroring. The receiver
  kept for the new server the video since mirroring started (an iPhone sends a picture to start from only then) in
  at most 24 MB of memory, which on our test 13 Pro was gone after about eight minutes of runs: every restart after
  that left the phone mirroring with no picture until someone chose the receiver again on it. It is now kept in a
  temporary file, up to 2 GB. While the new server catches up with it the phone is said to be catching up, and
  `manina wait --ready` waits for it (47-60 s after nine minutes of runs, 5 restarts of 5).
- iPhone: an app is opened when Spotlight comes up with the last search still in its field. Spotlight was taken as
  up only with its suggestions on the screen, and with that search's results in their place every open failed with
  "Spotlight did not come up" (on our test 13 Pro). Now a keyboard up after Cmd+Space on the Home Screen is
  Spotlight's; the field is cleared and the name typed.
- `screen --text` after a command found Manina's model could not be used (signed out, out of credit) leads with the
  account and `manina auth` for 30 minutes, instead of with `find --tap`, which would fail the same way.
- A command that needs no phone (`history`, `runs`, `auth`, `login`, `model`, `mode`) never starts or replaces a
  server: it uses the one running, whatever its version, and with none it is answered inside the command, with no
  Bluetooth or receiver. Before, on our test Mac, `manina history` from an install whose config dir did not name the
  running server started a second server beside it, and the iPhone stopped mirroring.
- Windows: a PC with no Bluetooth is told to look in Device Manager first (turned off, or without its driver, it is
  not found), and one whose Bluetooth cannot be a keyboard is told what works instead: an Android phone over USB, or
  the iPhone on another computer through `manina remote`. Of USB adapters, it names one a public compatibility
  table lists as working and the kind it lists as not. Before, both were told only that some adapter may work.
- On a Mac in a language other than English or Chinese, Manina now clicks Connect on the Mac's Bluetooth pairing
  prompt too: the button's name in each language (接続, Verbinden, Connecter, 連線, …) is read from macOS's own
  strings. Before, it knew only the English and Simplified Chinese names, and the prompt was left for the person.
- An install made by the installer updates itself: once a newer release is out and nothing was asked of the server
  for an hour, with no task going on, no agent's `manina mcp` open and no iPhone mirroring on it, the server runs
  `manina update`, which starts it again as the new version (whose receiver the phone would have to choose again).
  A server run by hand in a terminal does not. `manina update --auto off` or `MANINA_AUTO_UPDATE=0` turns it off.
- iPhone: measuring the pointer at a tap, on a screen that was still moving (an app opening), is tried once more 2 s
  later instead of 10 minutes later.
- An Android phone that went to sleep is woken where a run is stuck or checks the screen, and goes on from a fresh
  picture; a locked one ends the run as `needs` with "the phone is locked: unlock it, then give the task again", as an
  iPhone does. A lock screen with no PIN, pattern or password is swiped away, and the camera opened from the lock
  screen, or a call, is not taken for locked (#617).
- iPhone: while a phone is in use, Manina keeps it from locking by itself, which stopped the mirroring: for 10
  minutes after the last command, look or run, while it mirrors, the pointer moves one unit and back every 20 s. Left
  alone longer, it locks as set on the iPhone. `manina iphone awake [NAME] MINUTES|off` changes or turns it off.
- iPhone pairing: once the phone mirrors, `manina iphone pair` measures its pointer when it is new to this computer and
  reads where Screen Mirroring is in Control Centre, while the person is still at the phone. Before, both waited for
  the first command that moved the pointer, so a mirroring lost before it could not be chosen again by Manina.
- iPhone: a dropped mirroring is chosen again by Manina where the phone's own list showed its receiver alone and the
  network still lists the same receivers that can show a screen (speakers that only play sound are not counted).
  Before, any other AirPlay device on the network, also one the phone never listed, stopped it. With several rows on
  the phone it is still never chosen blind: their order changes.
- iPhone: a phone that mirrors with no picture coming is said to be off ("the iPhone mirrors here, but no picture
  arrives"), with Stop Mirroring and the receiver again as the step, instead of "on" (#495, status part).
- iPhone pairing: `manina iphone pair` draws a QR code above its steps. Scanned with the iPhone's Camera, it opens the
  same steps in Safari on the phone (the Bluetooth name and the Screen Mirroring name in bold), each ticked as it is
  done, so there is no looking back and forth between the terminal and the phone. The page is served by this computer
  on the local network, only while the command waits, at an address no one can guess; nothing goes through Manina's
  servers. When it opens, the terminal says the iPhone reached this computer over Wi-Fi; when Bluetooth has connected
  and the page was never opened in a minute, it says the iPhone is likely not on this computer's Wi-Fi. With `--json`,
  piped, NO_COLOR or TERM=dumb, or in a window too short for the code, the page's address is printed as one line
  instead (#420).
- iPhone pairing: when this computer was paired with an iPhone before, the step to tap it under Settings > Bluetooth
  says from the start to forget it first under Accessibility > Touch > AssistiveTouch > Devices > Bluetooth Devices if
  it is not listed (before, only after 20 s of waiting).
- Windows: a phone seen and gone while the pairing window is open no longer uses up its pairing tries, so a tap on
  the PC's name after two minutes still pairs (#620).
- Windows: an iPhone that holds the Bluetooth link to the PC without listening to the keyboard is said so after 20 s,
  with the one step that brings it back (Settings > Bluetooth off and on, on the iPhone), instead of "reaching the
  iPhone" for as long as it lasts. On our test PC with an iPhone 15, the iPhone held such a link across six server
  restarts; nothing on the PC drops it short of removing the pairing (#440).
- Windows: `install.ps1` says at the end of the install when this PC's Bluetooth cannot act as a keyboard (no adapter,
  or no LE peripheral role), so an iPhone cannot be connected, and that an Android phone over USB works.
- iPhone from a Mac: connected over Bluetooth with no picture, the steps say when the Mac itself keeps the picture away.
  macOS 15 and later keep an app not allowed under Privacy & Security > Local Network off the Wi-Fi, so started from
  iTerm, an editor or a coding agent's app the receiver is not listed on the iPhone: the step names that app and opens
  Local Network. With the Mac's firewall on and the receiver denied on macOS's prompt, Manina asks for your password
  once to let it in, and `manina iphone pair` and `manina doctor` say so (#410).
- `manina wait --ready [--timeout S]` (and the MCP `wait` tool with `ready: true`) waits until the phone can be used:
  paired, linked over Bluetooth and mirroring, making it ready as any command does and saying once what it still
  lacks. A command refused because the phone is not ready names it as `next` in `--json`, and an MCP answer ends
  with it, so an agent has one call to make instead of retries to write. The skill says to use it.
- An older server with no task going on is replaced only by a command typed at a terminal. An agent's command, an
  MCP call, a script, or a command that needs no phone (`auth`, `login`, `model`, `history`, `mode`, `runs`) uses it
  as it is and says once that `manina serve --restart` starts the newer version: each replacement restarts
  Bluetooth, and the iPhone dropped off in the middle of the agent's work. `manina update` now starts an idle
  server again as the new version itself.
- A server that does not start says the last lines of its log for a Windows scheduled task too, and a server
  started on Windows has 20 s to answer (10 s elsewhere).
- Experiments, off by default: `MANINA_SETTLE_DHASH=1` (a still screen told by two pictures' hashes, 350 ms at
  most), `MANINA_PREAIM=1` and `MANINA_ACTION_CHUNK=1` (the capabilities `preaim` and `action-chunk-v1`: the
  pointer moved ahead, and up to two actions queued with an answer, each guarded by a hash of the screen),
  `MANINA_SLIDER_ENDS=1` (a slide to a percent straight to its place on the track). docs/cli.md lists them.
- iPhone pairing: `manina doctor` (not paired) and the Windows helper's "drops the link without listening" stage now
  also say to forget this computer under Settings > Accessibility > Touch > AssistiveTouch > Devices > Bluetooth
  Devices, as `manina iphone pair` already did after a while and docs/cli.md now does. On our test iPhone, an old
  entry there kept a Windows PC out of Settings > Bluetooth even with nothing under My Devices; once it was
  forgotten there, the PC was listed at once and paired.
- On a Mac with an iPhone paired, Manina clicks Connect on the Mac's Bluetooth pairing prompt only while a pairing
  window is open and its phone has not paired or linked again yet, or once just after the paired iPhone asks to pair
  again. Before, it clicked it every 1.5 s whenever an iPhone was paired, whatever device asked: a nearby keyboard
  asking to pair with the Mac was let in without a word (#618).
- `find` and `tap --text`: a request to Manina's model that finds with no answer after 8 s is sent once more,
  within the same 30 s, and both tries are in the server's log. On our test PC one `find` in six had its answer
  lost, and waited the whole 30 s; such an answer normally comes in about 1.5 s. A run's step (act, 15 s) keeps its
  single try: there an answer often came after more than 8 s.
- The first look at an Android phone with the video stream (`manina screen`, a run's first step) no longer waits
  for the phone's own touch screen to be made and for the phone to be asked whether it refuses input: the picture
  comes as soon as the stream is connected, and only the first tap, key or text waits for both, which now run
  together. The server is also copied to the phone while its port is forwarded. About 0.5 to 1.5 s sooner on
  older phones (#637).
- A run's plan with no answer after 10 s is sent once more within its 30 s. Every try of one call to Manina's model
  (act, plan, find) now carries one Idempotency-Key, so an API that answered the first try can answer the second with
  the same answer, billed once. A newer release Manina's API names with its answers (`X-Manina-CLI-Latest`) is
  announced as one GitHub names is.
- A run whose step names an app it opened already no longer goes back through the phone's search for it: on our test
  phone, the goal "Open Settings and go to General, then Keyboard", named back as the step on General's page, turned
  two swipes into opening Settings again, back at its first page. A step naming an app is still opened as before
  when the app was not opened yet, or the Home Screen shows. A step text that is the goal itself is no longer read
  for an app to open.
- On the Home Screen, an unsure step of a goal that starts in an app ("Settings > General > Keyboard") opens that
  app, where the run ended unsure before. The same unsure WAIT twice, on a screen that did not change, is handed back
  at once instead of after five. Each change the run makes to the model's op is a `rewrote OP→OP (why)` line in
  `server.log`, and counted in the anonymous run stats as a number.
- A slide to a percent or a time read back short of it is slid again up to three times, each while the one before
  brought it closer; before, once. On our test phone a slide to 37% had ended at 36.
- Keypad keys found ahead on one screen are found three at a time, in the plan's order, or in one call where the API
  takes several targets (it says when it does not, and they go one by one).

## 0.2.45 · 2026-12-23

- The command line leads an agent to Manina's model as the MCP server does: `tap X Y`, `press`, `drag` and `swipe`
  end with a line naming `run` and `find --tap` for the next step, and `screen --text` leads with that line and lists
  the text without places (`--places` adds them; `--json` keeps them as before). The line is in `--json` as `next`
  too (before, only a terminal's stderr had it). The phone skill puts a slider's value in the run's goal, keeps
  `drag` as the fallback, and builds the step storyboard from the pictures `run` and `find --tap` already give,
  instead of a `screen` before each action. `tap X Y` and every other command work as before (#670).

- Windows: a server restart no longer removes a good Bluetooth pairing with the iPhone. The helper took three
  links dropped without listening as a sign that the iPhone had lost the pairing and removed Windows' half, but
  an iPhone that still has it can drop the link a few times right after a start: on our test PC, three drops
  1.3 s apart within 4 s of a restart removed it, and the iPhone stayed "not connected" until it forgot the PC
  and paired again. The drops must now go on for a minute (three at least) before the pairing is removed and
  `manina iphone status` says to forget the PC; an iPhone that really lost it keeps dropping, so that case works
  as before (#667).

- `find` without `--tap` that found the thing ends with the same `find` with `--tap` as the way to tap it (`next` in
  `--json`), and the MCP `find` tool without `tap` names `find_tap`: on our test iPhone, agents tapped the place
  found at x y instead (#671).

- A newer release is said to an agent once an hour off a terminal and in `--json`, and in an MCP session's first
  result and then hourly, with what to do: tell the person, update with their OK, restart the MCP server. GitHub is
  asked every four hours, in the background (#668).

- Anonymous usage stats: a Bluetooth readiness failure is sent once until it changes. Reading the screen between
  failed taps no longer starts it over; a tap that reaches the phone, Bluetooth linking again, another readiness
  failure or half an hour without attempts does. The retry count now says how long the failure lasted (#669).

## 0.2.44 · 2026-12-23

- In a run, a drag the model gives with both ends is now made as it asked: before, its end point was dropped and a
  drag to a time or a percent usually ended stuck. A slide (slider, progress bar) is let go quickly, and a row moved
  among others is held and carried; a drop onto another thing keeps its long hold (#659).

- After a slide to a value the goal names (a progress bar to 1:17, a slider to 37%), the run reads the value reached
  and, if it stopped short, slides once more by the rest. A done after such a drag is always checked (#660).

- Tapping one button again and again to flip through cards (Next on a quiz or a photo viewer) is no longer taken for
  taps that change nothing: on our test 13 Pro, “tap Next until the card shows Kai” now finishes, about 1.5–1.8 s a
  step (#661).

- The MCP server leads an agent to Manina's model: its instructions and tool descriptions put `run` first for a goal
  and `find_tap` for one control, and `tap` at x, y, `press`, `drag` and `swipe` end with a line naming them for the
  next step. `screen` with places says the x y are for reading, and a `run` that stopped short says how to go on with
  the model. No tool or argument changed (#664).

- Typing on iPhone no longer says no keyboard is up when the screen's text reads its keys several to a box
  (`QWERT`, `ASDFGH`, `XCVBNM`): on our test 13 Pro in Notes, `type` and a run's typed step failed that way (#665).

- MCP tool descriptions explain which actions can change data, including the optional tap in `find` (#658).

## 0.2.43 · 2026-12-23

- `manina drag … --scroll` (MCP `drag` with `scroll: true`) scrolls a picker wheel or a list that scrolls inside the
  page on iPhone: a vertical drag paced to its distance and slowed at its end, with no snap-back and no retry.
  `--slider` and `--scroll` go one at a time (#655).

- `manina storyboard` puts a task's step screenshots side by side in one replay picture (PNG with `rsvg-convert`,
  else SVG), with each tap and drag drawn on and English or Chinese labels. The phone skill now ends a task of two
  steps or more with one; say “no storyboard” to skip it (#655, #657).

- Settled vertical scrolls on iPhone (in runs and Skydive) are quicker: about 120 ms plus 900 ms per screen height
  of travel, and 100 ms still before letting go, down from 200 ms plus 1,750 ms and 180 ms (#655).

- The phone skill says submitting an order is not paying: when asked to place an order, the agent goes on to submit
  it and stops at the payment, checkout confirmation or prescription screen (#655).

## 0.2.42 · 2026-12-22

- Manina no longer asks for confirmation just to submit a search. A bare “Tap Submit” still asks (#652).

- Anonymous usage stats now say with each command whether an account is signed in, whether it had credit when last
  read, and whether the installed skill is this version's; and with `tap X Y`, whether the help, `doctor`, `find` or
  `run` came before it. Yes, no and fixed words only. The notice is shown once more, and `manina telemetry off` or
  `DO_NOT_TRACK=1` turns stats off as before (#653).

- On Windows, the Bluetooth helper and the screen mirroring receiver now start without opening console windows (#650).

- Windows gives a paired iPhone time to connect before replacing a closed Bluetooth session. While the phone
  is away, Manina now retries at most once every ten seconds. A working link that drops is retried immediately (#651).

- Repeated attempts while the iPhone is waiting for Bluetooth now count as retries in anonymous usage stats.
  They no longer start a separate stats sender for each identical failure (#649).

## 0.2.41 · 2026-12-22

- If the iPhone receiver exits, Manina starts it again. When Bluetooth still works but the picture stops, the
  next command checks for a fresh frame and can reconnect through Control Centre. If several receivers are
  listed, Manina needs a live view to check which row to select or asks you to choose it yourself (#639).

## 0.2.40 · 2026-12-22

- Saving an intent to the account (`manina run … --save NAME`, `manina intents add`) now waits 15 s and, when no
  answer comes or the connection is lost, tries once more with the same id. Before, a save that timed out after 30 s
  and was tried again could leave two intents of that name, which `manina intents run NAME` then refused.

- `manina feedback` no longer sends the text each step of the run typed, which its summary did not show; the
  account's History already left it out. A run synced to the account's History no longer sends this computer's name.
  On an iPhone, a typed text not read back in order is logged in `server.log` by its length, and a Latin word not
  seen by its length, as `docs/data.md` says, where they were logged as they were.
- With remote access on, a server that finds the port remote requests go to held by another program no longer moves
  to another port, which left those requests and their token going to that program: it does not start, and says to
  stop that program, or to run `manina remote off` and `manina remote setup` for another port and a new token.
  `manina remote status` says when the server is on another port than the one remote requests go to.

- `manina push` to an Android phone: a file whose name has a space, brackets, an apostrophe or a `;` (`IMG_1234
  (1).jpg`, say) now shows in the gallery and file apps at once. Before, the name went to the phone's shell as it
  was, so such a file was not indexed, and a name made for it could run a command on the phone.

- `manina remote setup --phone …`: a token limited to some phones now reaches only those phones. Typing on, looking
  at or listing another iPhone, the Android routes for another phone, and a run on another phone get a 403, and
  `GET /runs` and `GET /iphones` leave them out. With several phones allowed and none named, the server asks which.
  Such a token can no longer read the history, send feedback, pair, rename or forget iPhones, stop the server, read
  or change the saved intents and their schedule, or change this computer's sign-ins, providers or settings. A
  token with no list, and the local token, work as before (#583, #594).

- With several phones connected, `run`, `find`, `tap --text` and their MCP tools now say which phone they use,
  list the others and show how to choose one. Existing scripts keep the default order of Android, iPhone, then
  booted simulator. A tie in the preferred kind needs `--phone`. A paired iPhone away from this computer does
  not count beside a phone that can be used. One that just locked still counts (#591, #616, #625).

- `manina run "GOAL" --save NAME` under a name already saved now replaces that intent, keeping its schedule and
  whether it is on. Before, it made a second intent of that name (after which `manina intents run NAME` was
  refused). `--phone` is saved as the intent's phone, where it was dropped; signed in to a Manina account, the
  account keeps only the phone's kind (`--phone iphone:NAME` is saved as `iphone`). A save that fails now says so and
  the task runs anyway, where nothing ran. `manina intents run NAME` for an intent saved for any phone
  uses the same default as `run` (#601, #624).

- `manina mcp --phone P` (or `MANINA_PHONE=P`) holds an agent's MCP session to one phone: every call without a phone
  goes to it, a call naming another phone is refused, and its `stop` stops only a run on that phone. Without it, a
  session no longer holds itself to the phone that was the only one connected at its first call (it could be another
  agent's): a later call can use the current default (#628).

- iOS Simulator: with `xcode-select` pointing at the Command Line Tools, the Xcode in /Applications is used, so a
  booted simulator is listed; when simctl still does not run, `manina devices`, `--phone simulator` and `manina
  doctor` show its error and what fixes it (open Xcode once to accept its license, for one). A step that presses
  Search or Return on the keyboard presses it, where it was handed back. Skydive on a simulator is told it drives an
  iPhone (Spotlight, Back from the left edge), not an Android phone (#625).

- Installing again (install.sh, install.ps1) or `manina update` to a version already there puts back the files missing
  from it, such as a helper removed by security software; before, it said "Installed" and left them missing. The
  update refreshes the phone skill only in the skill folders where Manina installed it, so someone else's `phone`
  skill in another Claude Code profile no longer holds it back. An install folder this account cannot write says
  the command that fixes it; `manina update --install` no longer asks to start Manina in the middle; the download
  shows how far it has come and stops with "the connection stalled" after a minute with nothing received (#631).
- iOS Simulator: `manina push` of a photo or a video puts it in the simulator's Photos (`simctl addmedia`), where it
  was refused (#626).

- Android with the video stream: a run's first look, and every look after an action, is now a picture taken after
  the run started and after that action. When the stream sent none since (some phones send nothing while the screen
  stands still), it is asked for one. Before, a run started a few seconds after another could be given the page that
  one ended on, from before the Home key pressed in between, and end as done at once (reproduced on a test phone).

- `manina logout PROVIDER` now puts an actor or planner that named that provider back to the default, and says so
  (`unset` in `--json`). Before, a planner left on a provider signed out of made every `run` and `find --tap` fail
  with "… is not connected" (#602).

- Schedules: a schedule turned back on, or saved again with another time, waits for its next time. Before, it
  counted from its last run, was already due, and ran within 30 s. A schedule turned off or deleted just before its
  time is not run. A phone that is busy or not connected at a schedule's time is tried again every 3 minutes for up
  to an hour, with one "Waiting for the phone" notification, instead of the run being skipped until the next time.
  After the update, each schedule counts from when it is first seen, so nothing runs at once (#604).

- When security software or Task Manager ends a helper, the server stays up. Before, a radio helper that could not
  be started again ended the server and every phone with it; now the radio status says the helper is missing and to
  reinstall. A video helper that ended is started again on the next look, so `manina screen` on an iPhone works again
  without `manina serve --restart`, and an Android phone looks through screencap meanwhile (#593).

- Windows: after `manina update` while an iPhone mirrors, the old receiver is ended instead of a second "Manina"
  being started beside it, which dropped the mirroring 30 s later. Starting a receiver no longer pauses the other
  phones' commands for about a second (#590).

- Pairing an iPhone with a Windows PC: a PC whose Bluetooth cannot act as a keyboard for an iPhone (or that has no
  Bluetooth) is said at once by `manina iphone pair` and `manina doctor` (`bluetooth_unsupported`), with a USB
  Bluetooth adapter as what may work. The steps no longer ask to accept the pairing on the PC: tap Pair on the
  iPhone, nothing is to be clicked on the PC. When security software keeps the Bluetooth helper from starting, the
  server stays up and the error says to allow the helper's folder (#619).

- `manina update` no longer removes a version that is still running (a server, an agent's `manina mcp`): its helpers
  stayed missing until it ended, and its next daily check for a release could end it (and the run it was doing). On
  Windows a version whose program is in use is left whole for the next update, not half removed (#629).

- An agent session (`manina mcp`) left open through two `manina update`s no longer fails on every tool once the
  server has stopped: the server is started through the install's `manina`, which runs the version in use (#576).

- With two iPhones paired, the iPhone clicked on the page of `manina web` is now the one highlighted, the one the
  task runs on and the one whose screen is shown. Before, the first was always highlighted, the next task was refused
  for not saying which iPhone, and the picture failed (#587).

- A page of `manina web` or the `manina` terminal left open now follows a task started elsewhere (by `manina run`,
  an agent, a schedule or another tab) when it is the only one going. Before, it was seen only when the page opened,
  and typing a goal got "busy". Reloading the page while a task asks a question no longer answers it "no": the
  question waits 10 seconds for the page to come back (#608).

- On the Skydive page with an Android phone, Start (and `manina run` or `manina tap` typed meanwhile) is no longer
  refused as busy because the preview was looking at the phone at that moment (#586).

- Skydive: Stop, Esc or `manina skydive stop` while Skydive pauses (`sleep` up to 10 s, `wait` up to 8 s) ends the
  session at once, instead of keeping the phone until the pause is over (#580).

- Skydive: a voice session left open ends after 5 minutes in which Skydive did nothing, with a notice, and lets the
  phone go. Stop while "Connecting to ChatGPT…" stops at once. In a task, something a phone cannot take (two lines of
  text, a command Manina has no way to do) is left out with a notice and the task goes on, instead of ending
  `failed`. Reaching `--most N` says "Stopped after N actions, the most allowed." Without a sign-in, the page shows
  the server's message, which names `manina login openai-codex` (#611).

- `manina remote`: `link` and `rotate` start the local server when it is not running (after a restart, a link
  pointed at a server that was not there), and `status` says when it is not. `setup` no longer waits forever when
  Serve is not enabled on the tailnet: after 15 s it prints the link that enables it. The remote agent's guide shows
  the error a refused request answers (its examples hid it), says `POST /runs/:id/ask` needs a chat model of the
  owner's, that an ended run stays readable for 10 minutes, and to wait for a busy phone rather than stop a run it
  did not start. `setup` without `--phone` says the agent can do all the owner can here (#622).

- Models of your own: a model that does not take pictures is refused as the actor (`model_misconfigured`, with the
  `--vision` sign-in that fixes it) by the run, `find` and `manina model actor`, instead of being sent every step
  without the screenshot. A rate limit or a server error from the provider is asked again twice, waiting as long as
  the provider says (at most 30 s), and a run that still fails says the model is rate-limited in the provider's own
  words, not "sign in again". With TypeSafe as the actor, `find --tap` taps only when the model is as sure as a run
  requires (#600).

- `manina find "Continue" --tap` and MCP `find_tap` with a bare name now check the name against the screen's text, as
  "the Continue button" already was, so a row below the fold is reported as not on the screen instead of tapped
  where the model guessed. Only a leading article or verb (the, a, tap, click, press…) is dropped from the
  description. MCP `find_tap` also no longer reads the whole screen before each tap: one read fewer per target (#603).

- A tap on an iPhone at the bottom edge (Safari's address bar) whose pointer went on to the Home indicator is no
  longer clicked there: the pointer is lifted, found again and put on the place. On a test phone the click on the
  indicator did nothing, and a run took the bar for one under the page and scrolled the page up (#612).

- A tap near the bottom edge whose page opens a moment late (on a test phone, Settings > Wallpaper) is no longer
  taken for one that changed nothing: a tap that left the screen as it was gets one more look about a second later,
  and the page is not scrolled up when the model says done on a screen that has changed since. Before, such a run
  made one extra scroll on the page it had already reached.

- Commands say what really happened. `manina push` with `manina remote connect` is refused at once, saying to run it
  on the computer the phone is attached to (before, an iPhone was driven for two minutes before failing). With
  `--json`, the failures of `android status`, `remote setup`, `serve --restart` and `skydive send` print
  `"status":"error"`, not `"ok"`. MCP `screen` refuses `picture` or `text` given as a string instead of ignoring it
  (#579).

- The page of `manina web` works at a phone's width (through `manina remote`, or a window narrower than 560 px): one
  column, with the phones, intents and recent tasks above the task, and the input box, the sign-in steps and the
  confirm code no longer cut off. Esc twice stops a task after a click on the page too. When the credit runs out, the
  top-up address is a link. A screen reader reads a task's question out when it appears (#607).

- A run no longer waits for the screen to settle after a CHECK or a new plan, where nothing was done on the phone:
  0.5-0.7 s less per such step (#588).

- Once an app is open, the actor is asked while the planner checks what the app holds, instead of after: about a
  second less in a run that opens an app. When the check writes a new plan, the actor is asked again for it, one
  extra call (#589).

- A tap that changed nothing now watches for the screen to start changing instead of sleeping 0.7 s first, so a page
  that opens late is read up to 0.7 s sooner. A swipe whose page came to rest no longer takes another picture to look
  for a playing video: 0.3 s less (#592).

- Fewer wasted model calls per step: on a page with a banner that keeps sliding, once a picture moved after an early
  settle, the rest of the run waits for the whole settle instead of throwing away the answer about every other step.
  A plain flow `tap` asks `/find` once instead of twice (#578).

- Android: Enter, Backspace and the App Switcher go over the video stream when it is up, as Back and Home already
  did, instead of through `adb shell input keyevent`, about a second each on an older phone (#582).

- `manina type` on an iPhone reads the screen once before the keys, not twice: the keyboard's language is taken from
  the picture the field's focus was just seen on (#577).

- What a coding agent is told around a run: `manina run`'s usage and the phone skill say to give the shell call a
  10-minute timeout or run it in the background, and that a run cut off by the shell goes on (`manina runs`, then
  `manina history show latest`). A run that ends on a locked iPhone, an iOS alert only a finger answers, or lost
  mirroring now says only the person can do this, instead of "go on through Manina's model"; the locked iPhone and
  the alert end `needs` with failure code `person_only` (before: `needs_person`, the code of a run that is lost or
  keeps trying the same thing), so an agent can tell from the code alone to wait for the person. A run that reaches
  its step limit says to decide from the screen rather than to run it again with a higher `--max-steps` (#595,
  #597).

- Pairing an iPhone from a Mac says more of what to do. The note to click Connect on the Mac's prompt now shows even
  with Accessibility given (without the bell), since the click knows only English and Chinese buttons. `manina iphone
  pair` with no name, while an iPhone is paired, says a phone paired now takes its place and to run `manina iphone
  pair NAME` to add another. `manina doctor`, `manina iphone status` and the "no iPhone paired" error name the Mac's
  computer name to tap under Bluetooth, not "Manina". With no picture, the check now also says when the Mac's firewall
  blocks the receiver, when the Mac's own look at the network got no answer (Local Network permission on macOS 15 or
  later), and when a VPN is on. While Bluetooth is still being checked, the step says to click Allow if the Mac asks
  whether the terminal may use Bluetooth (#621).

- Android: a phone used over Wi-Fi and not seen now says to turn Wireless debugging on again and run `manina android
  connect IP:PORT` with the address and port it shows now (they change after a restart or on another network; no
  new pairing), instead of to unplug it. The USB debugging steps say where Build number is on Samsung (under Software
  information) and Xiaomi (MIUI or OS version), and on Windows a phone not seen names the maker's USB driver. A
  failed `manina android pair` says to open Pair device with pairing code again and use the new code and port (#614).

- In `manina` (the session), the first Ctrl-C while a task runs now says `ctrl+c again leaves; the task goes on ·
  esc twice stops it`, and leaving says `the task goes on: manina stop stops it`. An Android phone waiting on "Allow
  USB debugging?" gets its own step instead of the iPhone pairing steps, and steps that opened by themselves close as
  soon as any phone is ready (#596).

## 0.2.39 · 2026-12-21

- `manina iphone forget` and `manina iphone pair` with several iPhones and no name now say what each one is doing
  (connected over Bluetooth, mirroring, its model) beside the command for it, so the iPhone in hand can be told from
  the others. Before, only the names were listed.

- `manina iphone pair` on a Mac now takes back an iPhone that was forgotten under another name. An iPhone on the Mac's
  Apple Account keeps its Bluetooth pairing whatever is forgotten (it lists the Mac under Other Devices only, and
  tapping the Mac there only says "Pairing took too long"), and that pairing was refused with a step that could not be
  done on the iPhone. It is now checked against the mirrored picture like any new device, and a device that listens
  only now and then (a watch on the same account) no longer keeps the iPhone from being checked. On our test 13 Pro: 0
  of 3 pairings before, 3 of 3 after.

- Pairing an iPhone with a Mac no longer asks for steps an iPhone on the Mac's Apple Account cannot do. Such an iPhone
  lists the Mac under Other Devices only, connects by itself with no tap, and tapping the Mac there only says "Pairing
  took too long": `manina iphone pair` now says so, and `manina iphone forget` no longer tells it to forget the Mac
  under My Devices.

- While `manina iphone pair NAME` waits, an iPhone that connects as another of the computer's iPhones is now said to
  need no new pairing, with how to use or rename it, or to pair it under NAME (`forget`, then `pair`). The old advice
  asked to forget the computer under the iPhone's My Devices, which an iPhone on a Mac's Apple Account cannot do.

- `manina doctor` with an iPhone paired but not connected over Bluetooth no longer says to run it again in ten
  seconds. The link comes back by itself once the iPhone is unlocked near the computer, so it now says to ask the
  person to unlock it and then run `manina doctor` once more. A script or agent that followed the old advice ran
  the check every ten seconds, too far apart for the slowdown of repeated checks to apply, and nothing changed.

- `manina drag --slider` (and `slider` on the MCP `drag` tool) moves a system slider on an iPhone. A drag that does
  not see what it pressed come along goes back before it lets go, so it never lets go over a long-press menu's
  button; a slider's knob is never seen to come along, so every slide was undone. On our test iPhone 15, Idle
  Opacity in AssistiveTouch moved 0 of 10 times, and 10 of 10 with `--slider`. Without it, drag does as before.

## 0.2.38 · 2026-12-21

- Opening an app on an iPhone no longer stalls when Cmd+Space does nothing: on iOS 26 it is ignored for about 1.3 s
  after Spotlight was closed. A miss is now seen within 0.6 s and Cmd+Space pressed again, instead of a 1.2 s wait and
  a tap on the Search button (on our test iPhone 13 Pro, at most 1.7 s from the miss to Spotlight instead of up to
  2.5 s). A screen still moving after Home, read as neither the Home Screen nor Spotlight, is looked at again once
  still rather than sent Home.
- An iPhone never types where no text field has the focus. The focus is checked on the screen right before typing:
  for an app's name, Spotlight up with its keyboard; for `type`, a keyboard up. If the screen changed while it was
  read, it is read again. With no focus seen, nothing is typed: `type` says `no_focus` where it used to send the
  keys and then read whether they landed.
- The search results of an app being opened are read back to back, without a pause in between.
- A tap right after a swipe lands where the screen shows it. After a flick, a list can still be moving 0.7 s later,
  and the screen was read then: the next tap landed a row off and the run went back to try again. Now the run waits
  up to 2.5 s for the screen to stop moving after a swipe, and goes on as soon as it does. On our test 13 Pro, in
  Settings, the long swipes settled at 1.8-2.1 s, no tap after a swipe missed in 4 runs (2 of 4 missed before),
  and a run took 10 steps in place of 11.5 (median).

## 0.2.37 · 2026-12-21

- Android with ADBKeyBoard: typing is faster. On our test Mi Note (Android 6), a text took 5.3 s with Sogou as the
  keyboard and now 1.7 s; with ADBKeyBoard as the keyboard, 2.6 s and now 0.17 s. The keyboard in use is read in a
  tenth of a second, ADBKeyBoard is chosen only when it is not already, the text goes as keys through it, and the
  phone's own keyboard is put back without the step waiting for it.

## 0.2.36 · 2026-12-21

- Android: text is typed right whatever keyboard the phone uses. With a pinyin keyboard such as Sogou, typed letters
  stayed in its candidate bar and the field stayed empty, and the run went round tapping candidates. Now, with
  ADBKeyBoard on the phone, Manina types with it and puts the phone's own keyboard back after each text; without it,
  such a keyboard gets the text pasted (Android 7 and later), and Android 6 says what is needed instead of typing.
  On our test Mi Note with Sogou, a Notes task went from 0 of 3 done (20 steps each) to 3 of 3 (6 to 8 steps).

## 0.2.35 · 2026-12-21

- On an Android phone whose video encoder is stuck (the stream starts but sends no picture), each look takes a
  screenshot at once instead of waiting 3 s for the stream first: on our test Mi Note, 0.8 s a look instead of 3.9 s.
  `manina android` and the server's log say so; restarting the phone brings the stream back.

## 0.2.34 · 2026-12-21

- An iPhone run that starts by opening an app opens it about 0.7 s sooner: the app is searched for in Spotlight while
  Manina's model is asked about the first step, and opened once the answer says to open it (any other answer closes
  Spotlight first). On our test iPhone 13 Pro, the first step took 2.3 s instead of 3.0 s. When the keyboard was not
  read as Spotlight came up, it is read again on the results, so Return opens the app instead of a slower tap.

## 0.2.33 · 2026-12-21

- On a Mac, an iPhone's pointer moves across in fewer, larger steps, and an aim takes about 0.2 s less. On our test
  iPhone 13 Pro, a Calculator key took 0.54 s to aim at instead of 0.88 s, and a tap step about 1.0 s instead of 1.4 s.
  What the mirrored screen shows is still corrected in small steps, as before.
- An iPhone's pointer travel is no longer measured again (about 24 s) when taps land only a little off: three in a
  row must be off by a tenth of their move too.

## 0.2.32 · 2026-12-21

- An iPhone's pointer gets to the place to tap about 0.3 s sooner: each look at the mirrored screen while aiming
  takes 5 ms instead of about 80. On our test iPhone 13 Pro over a Mac, an aim took 0.7 s instead of 1.0 s, just as
  often on the place.

## 0.2.31 · 2026-12-20

- On Android with its video stream, the next step starts 0.15 s after the screen has changed and held still, instead
  of 0.25 s. If the screen moves again before the model's answer is acted on, the answer is dropped and the screen is
  read again after the full wait. `MANINA_EARLY_SETTLE=0` turns this off; `MANINA_EARLY_SETTLE=1` also turns it on for
  an iPhone (about 0.13 s on a Mac instead of 0.5 s or more), which is not yet the default.

## 0.2.30 · 2026-12-20

- On macOS, repeated screen reads reuse the Vision helper to open iPhone apps faster.
- On a Mac, a mouse move or press waiting for room on the Bluetooth link is discarded when its iPhone suspends
  input. A queued release is kept.
- When an iPhone Home Screen read fails before opening an app, Manina stops and reports the error.
- Cancelling iPhone calibration or losing the mirroring session stops it from saving a late result or retrying on another screen.
- iPhone pointer calibration checks once more for a still screen if an animation is ending. This can keep
  a task in the current app instead of sending it to the Home Screen.
- Stopping an iPhone app search prevents further Spotlight keystrokes from being queued or sent to the helper.
- If saving iPhone settings fails, the next task uses the last saved pointer travel and Home gesture.
- The browser now sends you back to Manina to check the result of signing in. Verification waits up to 20 seconds.
- Manina sign-in opens the email form automatically when the site recommends it or Google is unreachable.
  Use `manina login --email` or type `/login --email` on the welcome screen to open the email form.
  The private Manina sign-in link is shown only in a terminal.
- Sign-in stops waiting and offers a way to check the account when the Manina server stops answering.

## 0.2.29 · 2026-12-19

- `manina doctor` checks the selected model separately from the phone. Sign-in and `manina auth` show
  balances smaller than one cent and distinguish declined signup credit from unavailable information.
- When Manina reports insufficient credit, check the browser account against `manina auth` before adding
  credit. After payment, check the balance with `manina auth`, inspect the phone and retry only the remaining steps.
- Both READMEs introduce Skydive for phones (#530) and clarify signup credit eligibility.

## 0.2.28 · 2026-12-19

- Long replans keep the latest actions and the final check within the planner's history limit (#526).
- Android selection errors identify the adb command that failed, without its arguments (#527).
- When a script repeats `doctor` or `android status` within five seconds and the phone or Bluetooth link
  is still missing, the command reports the result and waits two seconds before exiting. A successful
  check returns immediately (#528).
- The README links to the official testing plugins. Release notes link to the Locate and Act APIs (#525).

## 0.2.27 · 2026-12-19

- Windows keeps the Bluetooth keyboard and pointer connected across server restarts, updates with the same
  helper and idle exits while an iPhone is paired. `manina serve --stop` ends the helper too. A scheduled server
  can now restart while the iPhone keeps mirroring (#460).
- iPhone: after pointer measurement fails, repeating a coordinate tap checks the pointer again. A pointer moved
  by another input could otherwise click the wrong control (#523).

## 0.2.26 · 2026-12-18

- Opening an app is faster. On the iPhone, a run that just went Home goes straight to Spotlight instead of going Home
  again, and the app's own Top Hit is opened with Return (tapped with pinyin). With a live stream (the iPhone's
  mirroring on a Mac, Android), the page after an open is looked at every 250 ms instead of 500 ms until it stands
  still; a page that keeps moving is still waited for up to 3 s. On our test 13 Pro, opening an app went from 6.6 s to
  2.9 s (median of 12), and on our Mi Note from 1.9 s to 1.4 s (#517).
- iPhone: the pointer check runs as soon as the phone mirrors, not at the first command, so that command no longer
  waits several seconds for it. A command that comes during the check still waits for it to pass (#518).
- The server keeps its sign-in token renewed ahead of time, and its connection to the model open, for as long as it
  runs. Before, the token was renewed only when a call needed it, on that call's way, and the connection closed after
  30 minutes without a call. On our test iPhone, with the token made due every 90 s to try it, the first `find` after
  a pause took 0.74-0.87 s in the server before and 0.44-0.49 s now. In normal use the token falls due once an hour,
  and a renewal over a new connection took 0.9-1.4 s on our test Mac (#520).
- Android: the video stream is kept through 30 idle minutes instead of 2, so the first command after a pause no longer
  restarts it (about 1.5 s on our test phone, now about 0.35 s) (#521).
- Agents: a `run` from `manina mcp` that ends because the computer is signed out or out of credit now says to stop and
  tell the person, as `find_tap` does since 0.2.25, instead of "run again ... or find_tap" (#516).

## 0.2.25 · 2026-12-18

- Agents: when Manina's model cannot be used because the computer is signed out or the account has no credit left,
  `manina mcp` tells the agent to stop and tell the person (sign in, or top up), and to tap at x, y only if the person
  chooses to go on without the model. `manina doctor` says the same. Before, `doctor` said only that "the direct
  commands still work", and the MCP instructions named a signed-out account as the time to tap at x, y (#511).
- iPhone: with this computer's Bluetooth turned off (or not allowed for Manina), a command says so and what turns it
  on, as `bluetooth_off` (or `bluetooth_permission`). It used to say the iPhone was not connected and to unlock it
  near the computer, which does not help. A command asked again soon after waits longer each time (8, 16, 32 s) in
  this case too, as it already did while the phone was away: a script that asks in a loop is slowed, not answered at
  once each time (#512).
- iPhone: when one of Manina's own helper programs is missing from an installed Manina, the message gives the install
  command that puts it back and `manina serve --stop`, and on Windows where to look when security software removed it.
  It used to say to build it with `./native/build.sh`, which only works in a checkout of the source (#513).
- Usage stats: a task's `run_ended` says how long the iPhone spent measuring its pointer's travel (`calibrate_ms`) and
  waiting for Bluetooth to link again after a drop (`link_wait_ms`), so a slow step can be told apart from a slow
  model or phone. Times only, as the other `_ms` fields (#513).

## 0.2.24 · 2026-12-18

- `manina` in a terminal takes the whole window again: what has happened is at the top, scrolled with the mouse wheel
  or PageUp and PageDown, and the box and the line under it stay at the bottom. Text picked with the mouse is copied.
  When you leave, what happened is printed into the terminal. Since 0.2.3 it opened under the shell's last line (#509).
- `manina` in a terminal: leaving it prints all of what happened, not only the box and the line under it. A
  `/login PROVIDER` cancelled with Esc or Ctrl+C comes back to the interface; it used to end `manina` there (#510).
- iPhone on Windows: when the PC's Bluetooth cannot show Manina to phones ("could not advertise: Aborted"), pairing
  says to turn Bluetooth off and on in Settings → Bluetooth & devices, and to restart the PC if it says so again.
  It used to say to run `manina serve --stop` and pair again, which starts the same helper and fails the same way (#507).
- Run: a step that says where something should be ("Scroll down a little so General is clear of the Search bar")
  is no longer held as one that deletes. "clear of" and "is clear" read as a place, not as clearing (#503).
- Run with your own steps: an app asked for again right after it was opened is checked against the goal once, and
  asked for again after that, the run hands back. It used to open the app again until the step limit (#505).
- Run on the iPhone: a row under a bar at the bottom of the screen (General under the Search bar in iOS Settings)
  is scrolled clear with a quarter-screen scroll that is held still before it is let go. A whole swipe sent the
  row past the top. On our test 13 Pro, Settings > General > About took 6 steps in 4 of 4 runs, against 6 to 10 (#504).
- A test switch for Manina's beta act model: `MANINA_ACT_MODEL=beta` (or `beta-goal`) asks the beta model. Unset,
  every call goes exactly as before (#506).

## 0.2.23 · 2026-12-18

- Skydive on the iPhone: vertical swipes and drags slow down at the end and hold still for 180 ms before the pointer
  is released, so the page stops where the stroke ends instead of coasting several screens past it (#500). On our test
  iPhone a one-screen scroll in Safari had moved about 3,900 px with 1,600 px of coast; it now moves about 790 px
  with none. Horizontal strokes, runs and Android keep their timing.
- Skydive: after a safety check, a request to look again carries the latest typed request, so Skydive goes on with it
  instead of asking what is left to do (#502). In a voice session it keeps listening and says the request can be
  repeated.

## 0.2.22 · 2026-12-17

- iPhone: a command that finds the iPhone not connected over Bluetooth again and again waits longer each time (8, 16,
  then 32 s), and the error says the computer keeps reaching for the phone and when to retry. The server's answer
  carries `retry_after` and a `Retry-After` header. An agent looping `screen --text` got about 7 failures a minute.
- The Claude Code plugin carries the MCP server with the phone skill (`/plugin marketplace add Manina-AI/manina`),
  and the READMEs have an Add to Cursor link. [docs/ade.md](docs/ade.md) shows how to use Manina in Claude Code,
  Codex, Cursor, Cline, Roo Code, Orca and Conductor.
- Android: on a phone where the live picture does not start, a drag is a slow `input swipe`, where it failed as not
  supported (a timer's wheel on our Android 6 test phone).
- Runs take the model's newer actions (gestures and keys) and make them on the phone directly, where they cost extra
  lookups or a planner call. A server that does not send them answers as before; `MANINA_ACT_V2=0` asks for the
  older set only.
- `manina run`: the planner writes every plan again, as in 0.2.21. A plan written by Manina's own model with its
  first action (#477) is off by default until the model plans better; `MANINA_ACT_PLAN=1` turns it on. The
  model's own gestures and keys are still taken. On our test iPhone, with the model's plans, 6 of 10 goals ended done
  against 7 of 10 and several took longer ("Turn on dark mode" went round for 82 steps).

- `manina run`: an app opened from a plan Manina's model wrote ("Open the Calculator app") is not opened a second time
  when the model's plan from the app's screen only opens it again ("Open Calculator"): the planner writes the plan
  from that screen then, as before the model wrote plans. On our test iPhone each such second open took 7 to 9 s.

- Skydive on Android: an icon Skydive tapped twice on the same picture is tapped once when the first tap opens an app:
  the second waits until the app can show (0.6 s after the first) and is left out once it does, where it landed in
  the app. Skydive is told that a drag down from the top edge opens the notifications, which it did once to scroll.

- `manina run` checks the screen before opening the same app twice in a row or pressing Home a third
  time under automatic planning. On our test phone a full-screen picture led to repeated launches.

- Skydive on iPhone: a click Skydive sends while the pointer is still on its way to where it moved it is made once
  the pointer gets there. It was looked at only after the pointer's second or two of travel, taken as outdated, and
  left out: on our test iPhone 13 Pro, a task changed half-way to "open Calculator" stopped in Spotlight with the
  pointer on the icon.
- Skydive: a safety check Skydive makes on an action is waited for, and the session goes on once it is allowed. It
  ended the session at once: on our test Android phone, a search in a map app stopped before anything was typed.

- `manina iphone pair` run by an agent also stops after 10 s, with the setting to turn on, when the iPhone was
  paired before and is not connected while this computer's Bluetooth is off or not allowed for Manina. It waited out
  the whole window (up to ten minutes) with nothing said.
- `manina iphone pair --json` that ends without the phone mirroring answers `"status":"error"` with a code
  (`bluetooth_permission`, `bluetooth_off`, `not_paired`, ...) and the words that say what to do, as the text does.
  It answered `"status":"ok"` with nothing to read, so an agent took it as paired.
- Skydive on Android: Esc is Back, where it was refused as not on the phone; whether a tap showed a change is judged
  once the phone's picture can show it (up to 0.35 s after the input), where every tap was said to have done nothing;
  and a new page that comes only after the tap still keeps what Skydive decided on the old one from being done on it.
  When Skydive ends a session itself, the code it gave is said (`limit_exceeded`, one of its limits: a new session
  starts again), where it was only "Skydive ended the session". Found on our test Android phone against the service,
  and checked there: 12 taps of 13 seen to have done something (the one left did nothing indeed), and Esc closed a
  menu.
- Skydive, for a page that shows a session: the way of a drag or a swipe (`path`) and the marks Skydive draws for
  the person (`drawing`) come as events, on the phone's frame; with `confirm`, each action waits until the person
  confirms it (`POST /skydive/ID/confirm`). Each action's line in `server.log` says whether the frame it was decided
  on showed the action before it. A voice session's page loaded again is heard by Skydive as the same voice going on,
  where its sound came numbered anew; `server.log` says how much sound went each way. A click Skydive makes after
  it watched the iPhone's pointer reach the place is made, where the session ended with "No recent target" once the
  move was 3.2 s old (found on our test iPhone 13 Pro).
- Skydive on iPhone: when Skydive moves the pointer and has not clicked yet, the iPhone's pointer goes there
  meanwhile, so the click is made at once instead of after the pointer's second or so of travel, the pointer seen
  there or not. Cmd+Space goes Home first, where iOS 26 opens Spotlight, where it took 5.4 s each time on our test
  iPhone 13 Pro; and a key that changes little (Calculator's) is looked at until the mirroring shows it, where it was
  said to have done nothing. Tried there: Calculator by its keys, a task changed half-way, and Maps, done.
- `manina skydive` opens a local page for iPhone and Android with a live preview, a dot where Skydive aims,
  text and voice instructions, and an action transcript. Switch between English and Chinese or light and dark
  mode. [Setup](README.md#skydive).

- iPhone: after a tap on an icon that hides the pointer, the next tap can skip the trip back to the corner
  when the mirrored picture confirms the new aim.

- `manina iphone pair` on a Mac without Accessibility for the terminal says, the moment the iPhone begins to pair
  and with a bell, that the Mac is about to ask to connect it and that Connect must be clicked at once. A prompt
  clicked late made the iPhone give up ("pairing took too long").

- `manina iphone pair` run by an agent (no terminal, or `--json`) stops after 10 s when this computer's Bluetooth
  is off or not allowed for Manina, and says what the person has to do, instead of waiting out the three-minute window
  that only the person can make work, which an agent would then run again.

- iPhone: once measuring the pointer has failed and the phone has only the default travel, `manina tap` clicks only
  where a look shows the pointer on the place, on a Mac and a PC alike; else it taps nothing and gives the command to
  measure it (`manina iphone pointer NAME measure`). Another iPhone's travel could put the tap far off. A task does
  not get there: it does not start unmeasured.

- iPhone pairing: only the newest pairing counts. A pairing made now on the iPhone is taken in place of an old
  pairing of this computer's that only listens, and even when the device was another phone's before that phone was
  forgotten; it was ignored or refused, and the wrong phone could be taken. An old pairing that only listens takes
  no part, and the note says how to pair that iPhone afresh. The Bluetooth helpers say which pairing was made now.

## 0.2.21 · 2026-12-17

- A new step after a change of plan no longer inherits the previous step's repeat count just because
  both steps have the same number.

- On an Android phone with no live picture of its own (an older Android), a drag is made as a slow swipe from one place to
  the other instead of failing, so a time wheel or an icon can be moved there too.
- After starting a timer, a run checks the countdown before repeating the last step on another play button.

- When tapping Search at the bottom of the screen leaves the page unchanged, a run no longer scrolls up
  to uncover it. A keyboard key or a Search tab stays in place when the page scrolls.

- First steps say what comes next: with no phone yet and adb not installed, a task says to run `manina android
  setup` for an Android phone, instead of only to plug one in with USB debugging on; no iPhone paired says what
  `manina iphone pair` will ask on the iPhone (Settings > Bluetooth, then Screen Mirroring, about a minute); not
  mirroring says where on the iPhone to choose the receiver, on the same Wi-Fi, and that `manina doctor` says why
  when it is not listed.
- Usage stats: a direct command that finds no phone because of adb or the Android phone is counted by why (adb not
  installed, its server not started, another adb version in the way, the computer not allowed, the phone offline)
  instead of as no phone; and an iPhone tap that clicked without seeing its pointer says whether the phone's pointer
  travel failed to measure or was never measured. Still only words and numbers from the fixed lists.
- Runs take the model's newer gestures and keys as it gives them: a drag goes straight to the end the model points at
  with no further look, a scroll moves only the wheel or sheet it points at, double taps and key combinations such as
  Cmd+Space are made directly, and a pinch or a hover goes to the planner. Where the model stops before a payment,
  a send, a delete or a sign-in, the run hands that step to you with its reason, unless the goal asked for that
  send or delete.
- For a short goal, the model writes the plan together with its first action, and gives the text to type and the app
  to open itself: fewer planner calls per run.
- `find --tap` and MCP `find_tap` read the screen as soon as it settles on phones with a live picture, saving
  part of the 800 ms wait after a tap.
- MCP: with several phones connected, a tool call that names no `phone` no longer goes to the Android phone. It goes
  to the phone the session used last, or, when none was used yet, fails with `several_phones` and the list of phones.
- When tapping a search field opens it, the model sees the query to type next so it can go on without tapping the field again.
- Runs save a model call when the first plan only opens an app. The planner writes the rest from the app's screen.
- In a calculation, Manina taps AC or C once and goes on to the next key even when the display was already clear.
- Skydive by voice, for a page to use: a session started with `voice` on the server's API listens, and goes on from
  one thing said to the next until it is stopped. Skydive answers in words drawn on the screen (`drawing` events
  with a label), not aloud: asked to speak, it said it cannot in this session. The page connects its microphone and speaker to the
  server over WebRTC (`POST /skydive/ID/audio`), and the server passes the sound on to Skydive and back, so the
  browser cancels the echo as in any call. A voice session nobody speaks to ends by itself: 10 s after its page's
  sound stopped, or after a minute when no page ever connected. `GET /skydive/ID/frame` is the frame Skydive last
  saw, for the page to show ([skydive.md](docs/skydive.md#voice)). Tried on our test iPhone 13 Pro against the service,
  with a recorded voice in Chrome: "Open Settings", then "Open Calculator", both done.
- `manina skydive "TASK"`: the task is given to Skydive, the model of ChatGPT that watches a screen as live video
  and says what to do on it, and Manina carries that out on the phone: iPhone from a Mac or a Windows PC, or
  Android. No plan and no model of Manina's; the phone's screen goes to OpenAI as video while the session lasts. It
  runs on a ChatGPT account: `manina login openai-codex`, else the Codex CLI's own sign-in on this computer.
  `skydive send "TEXT"` says more to the session, `skydive stop` (or Ctrl-C) stops it. Experimental: Skydive's
  interface is not a published one and is open only to some accounts. It is a command of its own: `run`, `find`
  and the MCP tools use Manina's models as before. Nothing has to be installed for it: the video is encoded and
  sent by the server itself. `skydive check` says whose sign-in a session would use, and starts nothing. On our
  test Mac + iPhone 13 Pro, five tasks of five were done (Settings, a sum in Calculator, a search in Safari, a page
  found by scrolling, a stop half-way), in 17 to 34 s, a tap taking 1 to 1.4 s; Android and Windows are not tried
  yet ([skydive.md](docs/skydive.md)).
- Android ends a run at once with "<app> is not on the phone" when the stream finds neither a package nor a
  matching app name. Without a stream, Manina can try another plan because the phone maker may use a different
  package for the same app. The iOS Simulator now ends the run when no installed app matches the name, as an
  iPhone already does.
- Android: a goal that only opens an app ("打开相册", "Open Settings") ends done again. After Manina opened the app,
  the plan written from its screen could ask to open it once more, by its iPhone name ("打开 Photos" for 相册); the
  phone had no app by that name, and the run ended as needs. A plan that only opens the app just opened is now
  checked against the screen instead, and an app is the same app by any of its names. Android also knows the Play
  Store ("Open Play Store" failed every time on our test phone), Calendar, Photos, Mail, Maps, the Xiaomi app store,
  Feishu, DingTalk, Tencent Meeting, WeCom, WhatsApp, Telegram, Discord and TikTok by name, and an English name is
  also looked for under the Chinese names it stands for on a phone in Chinese.
- Runs: the plan's next taps on one screen (the keys of a calculation) are found at once while the tap before them is
  made, and tapped without asking the model for each: one locate for each instead of one act. Only lines that tap one
  thing by its name, each another, none that sends, pays, deletes or posts, while each tap changes the screen only as
  a key's press does. On our test Android phone, 37 × 48 took 21.8 s instead of 24.6 s (median of 5), each key after
  the first 0 s of waiting for the model instead of 0.65 s.
- iPhone: a run's aim starts where the last aim saw the pointer instead of going home first, and a tap at the same
  place again needs no move. On our test 13 Pro an aim took 1.38 s instead of 1.88 s over the same 8 tasks, and the
  8 taps of a calculation 8.6 s instead of 16.7 s.
- iPhone: opening an app is faster. It waits for the screen instead of fixed times: Spotlight is taken as up once
  it shows, the results are read as they come (the app's place read the same twice), and the Home key's "nothing
  changed" is decided after 0.6 s instead of 1.2 s. On our test 13 Pro an open took 5.1 s instead of 8.4 s over the
  same 8 tasks.
- MCP: a run that ended needs or max_steps is answered as a run, not as an error, so its picture reaches the agent.
  Claude Code drops the pictures of an error: the answer said the picture followed, none came, and the agent asked
  `screen` for it and went on tapping at x, y. On our test iPhone 13 Pro and Android phone, a Claude Code agent with
  only the Manina MCP server did this after most runs that ended needs.
- iPhone: each aim's line in server.log says where its time went: measuring the pointer's travel, going home, the
  move, and each round of looks with its correction ("in 2067 ms: home 610, move 120, looks 450 + 520").
- The model's calls (find, tap by text, a run's steps and plans) are faster. The server keeps one connection to
  Manina open (a WebSocket, opened when it starts and kept while it is used), so no call waits for a new connection:
  from our test Mac a new one took 0.7-3.4 s, once 15.7 s, before the model's 0.25 s. Where the socket is not
  there or fails, the call goes over HTTP as before (`MANINA_MODEL_SOCKET=0` keeps it off). The screen is sent as a
  JPEG of quality 75 (80 for a landscape screen) instead of 85, 23% smaller, and found the same element for 24 of 24
  targets on our test screens; a landscape screen (a computer, a phone turned) is sent at up to 960 x 540 instead of
  540 wide. On our test Mac a find took 1.57 s in the middle of 15 against 2.53 s, 3.2 s at most against 11 s.
- iPhone: a run is faster. After an action it waits until the mirrored picture holds still, and for a change to
  start at least about as long as the fixed 0.7 s before (0.5 s at 30 pictures a second): a page that slides in a
  little late was caught halfway at 0.4 s on our test 13 Pro, and the step was tapped again. A Mac now mirrors the
  phone at 30 pictures a second, not 5 (a Windows PC stays at 5; `MANINA_AIRPLAY` sets it): on our test 13 Pro a
  tap by text took 1.86 s against 2.11 s, none missed, the receiver's CPU no higher. A run that taps one place at
  every other tap for one step of the plan, with other places between (the screen going back and forth), now has
  its plan written again after the third, as with two places in turn; on our test phone such a round went on for 7
  steps. Each step in `runs.jsonl` and `--json` also says where its time went: `aim_ms`, `do_ms`, `settle_ms`,
  `check_ms`, `replan_ms` ([data.md](docs/data.md)).
- Agents can read the screen text after `run`, `find --tap` and `type`. Over MCP, a run ending in `needs` or
  `max_steps` also returns the picture. When signed in, `tap --text` uses the model to find the label. Text
  recognition is used when signed out. The phone skill, Hermes copy and command help describe the changes.
- A plan can long press an icon or drag it onto another icon. The model locates the targets, Manina makes the
  gesture once and the actor sees the steps that follow.
- On iPhone a drag follows the item being moved and waits three seconds over its destination. If nothing moved,
  Manina releases where it pressed.
- A run follows the swipe direction in the plan and presses Home when the step calls for Home.
- When the planner says it cannot continue, the run ends with `needs` and gives the reason. When a tap at the
  bottom edge changes nothing, Manina scrolls to uncover the target once per plan step.
- For navigation alone, a confident model answer can finish the run. Changes and questions still get a planner
  check. Tapping empty space to close a menu no longer counts as a final action. After opening an app, Manina
  waits for the page to settle before reading it.
- Android reports refused input in `tap` and `manina doctor`, including on Android 6 and with a screen stream.
  When adb finds no phone the error code is `no_phone`.
- Runs: a plan line that says to go to the Home Screen ("Press Home") is made Home when the actor answers it with a
  tap, a press, a swipe or Back. On our test phone it was answered with taps at three places in a row, and the run
  went round for 40 seconds before Home was pressed; on our test 13 Pro it was answered with Back.
- A command sent while the server is being replaced (`manina serve --restart`, an update, or another version's
  command starting its own) waits for the new server, 15 s at most, instead of failing with the connection refused.
  It had found the old server still answering, and by the time it sent its request that server had gone. On our
  test Mac + iPhone 13 Pro, `manina screen --text` in a loop across 5 server restarts: 3 refused before (4 and 3 in
  earlier rounds), none in two rounds after (99 and 93 calls, all answered).
- iPhone: a command that finds the phone not connected over Bluetooth again within a minute of the last one waits
  for it before it fails, 8 s the first time and twice as long each time after, up to 32 s, and the error says only
  the person can fix it (unlock the iPhone near the computer), that the computer keeps reaching for it meanwhile, and
  to retry after that many seconds (`retry_after` in the server's answer, and its `Retry-After`); the phone skill
  says to stop and ask. Each failure
  came back in about 0.1 s, so a script or an agent that tried again at once failed hundreds of times a minute. On
  our test Mac, `manina screen --text` in a loop against a paired iPhone that is not connected: 405 failures in a
  minute before, 9 after.
- iPhone: a command sent right after the server started (`manina serve --restart`, an update, or a command that
  started it) waits for the phone's Bluetooth link, which comes back by itself within seconds, instead of failing at
  once with `bluetooth_not_connected`. A script or an agent that tried again at once got the same failure until the
  phone was back. On our test Mac + iPhone 13 Pro, `manina screen --text` in a loop across 5 server restarts: 29
  `bluetooth_not_connected` before, none after.
- Windows: `manina iphone pair` no longer removes Windows' pairing with an iPhone whose Bluetooth link is up. The
  iPhone itself keeps that link, encrypted with the pairing, so it still has it; removed, the link dropped and the
  iPhone was left with a pairing Windows no longer had, so it could neither come back nor pair again until it forgot
  the PC. Reproduced on our test PC with an iPhone 15 that held the link without listening to the keyboard: `pair`
  removed the pairing, the link dropped at once and the iPhone still listed the PC under My Devices. A phone that has
  lost the pairing links and drops without listening, and that pairing is still removed as before.

- The planner checks the screen against the goal only once the page holds still, as for an app just opened: up to
  six looks half a second apart (3 s at most; a still page costs 1 s). On our test iPhone 13 Pro, a Calendar day
  opened from the month grid was still fading in at the check, its all-day row empty, and a day with an event was
  answered as having none.
- A goal that begins by opening an app ("Open Calculator and …") asks the planner once to start, not twice. Its first
  plan was written on the Home Screen, where it could only say to open the app, and the planner was asked again as
  soon as the app was open. Now Manina's model opens the app first and the planner writes the plan from the app's own
  screen. On our test iPhone 13 Pro, 3 rounds each, the planner's cost per run fell from 7,606 to 5,823 millionths of
  a dollar on a calculator task and from 10,601 to 4,277 on a page that does not load, with every run ending as before.
- iPhone: a task stops at its next look once the phone's screen no longer comes to this computer. When the receiver
  ended, the last picture it decoded was still handed out, so the task went on asking the model about a screen that
  never changed and tapping blind. On our test PC with an iPhone 15, the receiver ended 25 s into a task: 11 more
  steps, each a model call, before it ended in needs; now it ends in needs at that look, with no model asked.
- Windows: an iPhone's pointer travel is measured within the time a task gives it. From a PC the pointer goes about
  half as far as from a Mac, so the default travel sent every first look to the screen's edge and the round was made
  again at half the travel. On our test PC with an iPhone 15, measuring from the default took 36.7–50.6 s (four of
  four over the 30 s a task allows) before, 11.7–28.5 s after; a PC now also allows 60 s.
- A task on an iPhone whose pointer travel is still the default measures it before its first step, then once more
  from a still screen, before every task. When neither works, the task ends in needs before any model is asked, with
  the command to measure it or set it by hand. It went on with the default travel, so its taps could land off and
  each step still cost a model call.
- A newer release is said in a script or an agent's shell too: off a terminal and without `--json`, a command adds
  ``manina X is out (you have Y): run `…` `` on stderr once a day, after its own output. Before, only a terminal (each
  command), `--json` and MCP (once a day) said it, so a script or an agent that ran plain commands never heard of one.

## 0.2.20 · 2026-12-15

- Two Manina versions on one computer no longer restart each other's server. With an MCP server pinned to (or cached
  by `npx` at) one version beside a command line updated to the next, every call of one replaced the other's server,
  and the iPhone dropped off Bluetooth each time. An older `manina` now uses a newer server as it is and says so once;
  a newer one still replaces an older server, so an update applies as before. On our test Mac + iPhone 13 Pro, 12
  calls alternating 0.2.18 and 0.2.19: 13 server starts and 11 drops before, none after.
- Windows: a server started by a scheduled task of another version is used as it is (noted in `task-version.json`),
  with a note on how to make the task run this manina. A command of another version stopped the server, started the
  task, waited a minute for a server of its own version that never came, and failed; each call did it again.
- Android: two troubles of adb itself get their own codes, a step to take, and a check in `manina doctor`:
  `adb_server_failed` (adb could not start or reach its server: close the program holding port 5037, `adb
  kill-server`) and `adb_version_mismatch` (another adb of a different version stops this one's server, and the
  phone's link drops each time: use one adb). A server failure is asked again once, a second later.
- A run with no phone named, on a Mac or PC with no iPhone paired and no Android phone plugged in, now says to pair
  an iPhone (`manina iphone pair`) or plug in an Android phone, code `not_paired`. It said "adb not found" and to set
  up Android.
- iPhone: a tap given up because the pointer was not seen there says whether the phone's pointer travel was never
  measured (`uncalibrated`) or measuring failed (`calibration_failed`); `pointer_unseen` stays for a phone with a
  travel of its own.
- n8n: a template that publishes a video to Instagram Reels or TikTok from your own iPhone with `manina run`, `find
  --tap` and `type`, and stops before the publish button for a person to publish, save a draft or cancel
  (`integrations/n8n`).
- Hermes plugin: the phone skill is the same as `skills/phone` again (with `manina paste`).

- iPhone: while `manina iphone pair` is waiting for the phone, the pairing window stays open up to ten minutes, not
  three, and the countdown says so; it closes within 15 seconds once the command stops (Ctrl-C, the terminal closed).
  The steps on the phone can take longer than three minutes, and a window that closed in the middle of them meant
  starting again. A pairing that ends without the phone mirroring now also tells the
  anonymous stats why, in fixed words: whether the receiver was found on the network, the firewall, and whether the
  iPhone reached the receiver at all; or whether any Bluetooth device came; or what the Bluetooth helper said.

- Intents as steps: `manina intents add NAME --flow FILE` saves a list of steps (tap, see, type, paste, run, use) in
  phases, on this computer only, and `manina intents run NAME --phase P --set key=value` does them one by one, with
  Manina's model finding each target. A tap whose check is not seen is done again, up to 3 times; inputs are checked
  before anything is done; a `final` tap runs only within 15 minutes after a person approved the phase before it
  (`manina intents approve NAME`), and only once, and no tap before that approval may land on its target. Whether
  the screen is the page a step names is asked of Manina's planner (`POST /check`), as it judges a run's goal done.
- Runs with your own steps: when the model finds nothing to tap, at any line, the screen is checked against the
  goal, and the run ends as done when it is. On our test iPhone 15 on a PC, `Open Instagram` then `Tap the Home tab
  at the bottom left` ended "Manina is lost on this screen" right after the Open, on the Home feed, in 2 of 5 runs.
- Runs with your own steps: when the last line was tapped and the model chooses it again, a check that says the goal
  is not done is made once more, on a new look at the screen, before the run ends as needs (the tap is still not
  made twice). The same Instagram run ended "the page it opened asks for the same step again" with the Home feed on
  the screen in 2 of 5 runs.
- Runs with your own steps: once every line is done and the model finds nothing more to tap, the screen is checked
  against the goal, and the run ends as done when it is. On our test iPhone 15 on a PC, Instagram's editor with
  `Tap "Next" at the bottom right`: the caption page came up (with its own Next), the model then gave a tap with no
  place, and the run ended "Manina is lost on this screen" with the goal showing.
- Runs with your own steps: a tap the model is unsure of (confidence under 0.5) for a line that taps goes where the
  model finds the line's target on the screen, and the step is handed back when it is not there. On our test iPhone
  15 on a PC, TikTok's editor with `Tap "Next" at the bottom right`: twice at 0.25-0.29 the tap landed 80-140 px above
  Next, on the row of Text, Voice and Captions, and the run ended as needs.
- Runs: a key of a calculator's keypad on its bottom row (0, =) is not taken for a row under a floating bar, and the
  page is not scrolled up after it. The digit it adds changes so little of the screen that the press looked like one
  that did nothing. On our test iPhone, "Calculate 1250 / 25" scrolled up 7 times in 3 runs; now 0 in 6.
- iPhone: `manina paste "TEXT"` puts text into the focused field through the clipboard, for when `type` cannot get it
  in (a rare name whose character is not among the candidates). From a Mac signed in to the same Apple ID as the
  phone, it sets the Mac's clipboard, waits 6 s for Universal Clipboard to carry it (a paste sooner failed on our
  test phone), presses Cmd+V, taps Allow Paste when iOS asks whether to paste from the Mac, reads the field
  back as `type` does, and puts back the text the Mac's clipboard held. From Windows, and on Android, it is refused.
  On a Mac, a `type` that fails says to paste the part it did not put in this way.
- Runs: a button that adds or saves ("+", Add, Save, 添加, 保存), once tapped with the screen changed after it, is not
  tapped again unless the plan names it in more steps, or the plan is written again. Where everything the plan adds
  was added, the run ends as done when the screen shows the goal; else as needs, saying to check what was added. On
  our test iPhone 13 Pro, steps to set one 6:45 alarm in Clock went round "+" and Save for 53 steps and saved 7
  alarms: each round changed the screen, so no check for a step that changes nothing saw it.
- Runs with your own steps: a line that types (`type "hummingbird"`) is typed when the run has reached it, however
  unsure the model is, and a TYPE, OPEN or key the model gives for a line that taps or presses a key does that tap or
  key. On our test iPhone 13 Pro, "Tap General" in Settings got a TYPE at 0.04 and the run ended with "type the text
  (Tap General)"; Safari and Maps searches ended the same way, Maps after passing over its type line. A line to type
  is never typed before the run is at it (something done for the line before it changed the screen), one the model
  passes over is typed first, and one that finds no field focused taps the field once more and types again. An app
  already in front counts as opened.
- iPhone `manina push` when the link opens in Chrome: a tap on the download bar's "Save…" that opened nothing (the
  pointer stopped just below it) ended the push with 'its "Save in" sheet did not show Files'. "Save…" is now found
  and tapped again, up to 4 times, until Chrome's sheet comes.
- iPhone from a Windows PC: an iPhone that had lost its pairing with the PC could not pair again while Windows kept
  its own half (the iPhone's Pair did nothing, with no prompt on the PC). `manina iphone pair` now removes that old
  pairing for a phone that does not listen, and so does the helper when the phone keeps linking and dropping;
  `manina iphone forget` removes it too, and `manina doctor` says when one was found.

## 0.2.19 · 2026-12-15

- Runs: a step that opens an app Manina has no list of ("Open TikTok", in steps of your own or the planner's) opens
  it by the name the step gives. It asked the planner for the name again, and handed the step back whenever the
  planner gave none: on our test iPhone, "Open TikTok" as a step of one's own ended as needs 3 times in 3; now 3 in 3
  open it.
- Android without the video stream (an old phone, or a computer with no decoder): a run that opens an app the table of
  known apps does not have looks for it among the phone's package names ("Test Feed" is ai.test.feed, "Instagram"
  com.instagram.android) instead of saying "not supported on this phone". Seen on a Mi Note on Android 6.
- Linux: `manina` opens when the computer has a proxy set (`http_proxy`, as a desktop's or a company network's proxy
  setting puts there for every program). The command reached its own server on 127.0.0.1 through the proxy, which
  could not reach it, and every first `manina`, `manina devices` or `manina doctor` ended after 10 seconds with "the
  manina server did not start". This computer's own addresses now never go through a proxy, on every system.
- Runs with your own steps: the last step, a tap that opened a new page, is not tapped again on that page when it
  has a button of the same name; the screen is checked against the goal, and the run ends done or hands back. On our
  test iPhone a plan of the one line `Tap "Next"` tapped Next in a video editor and then Next on the caption page,
  which opened the sheet to publish (2 runs in 2); now 3 in 3 stop on the caption page, done.
- iPhone taps from a Mac: buttons and tabs at the bottom of the screen are hit again. The aim was corrected from a
  picture that still showed the pointer on its way, which sent it past a bottom tab and half off the screen, where it
  was not seen and the click went there; a pointer stopped just above a tab bar was also taken for not seen. On our
  test 13 Pro: Clock's Alarms tab 11 of 18 before, 10 of 10 now; Phone's Contacts tab 6 of 10, now 10; Notes' new-note
  button 8 of 10, now 10; Settings rows as before, a little faster.
- Mac: Manina runs on macOS 13 Ventura and later. Each release's Mac helpers (Manina.app, the AirPlay receiver and the
  OpenSSL and libplist in it) were built for the macOS of the Mac that built them (15), though nothing in them needs
  it; the program itself, built with Bun, already ran on 13. They are now built for 13, a release fails if one of its
  Mac programs asks for more, and a job tries both Mac archives on macOS 14. On an older Mac, the installer, `npm i -g
  manina`, Homebrew and `manina doctor` say that Manina needs macOS 13 or later and which macOS the Mac has, before
  anything is downloaded.
- iPhone taps: a pointer that stopped beside a button iOS lit up is no longer taken for on it. iOS lights a button while
  the pointer is still just outside it, and the lit area with the pointer's own disc counted as the button, so the
  click went in beside it. On our test 13 Pro, Notes' new-note button was missed 3 times in 10 this way (a run tapped
  it four times and ended as needs); the pointer is now moved onto it first: 9 in 10 with the same pointer travel.
- Runs: a plan's keys are pressed one at a time in order when the planner writes several on one line ("Tap 1, 2, 3,
  ×, 4, 5, then =") or writes them bare ("Tap 1"), not only quoted. On our test phone the actor, free to pick among
  such lines, pressed "2" then "1" and the calculator showed 21 for 123 × 45.
- When the Manina server does not start within 10 seconds, the error now shows the last lines it wrote to
  `server.log`, not just the file's path. The usage stats tell a command that failed this way, or because the
  config folder could not be made or written, the disk was full, or another system error, apart from other failures
  (codes only, never a path or a message).
- MCP: scrolling and going back go through Manina's model too. `run` returns the text it passed on the way (a step
  "Scroll down to the end of the alarm list" brings back the whole list), and `find_tap` takes `scroll: true`: when
  the thing is not on the screen it scrolls down and looks again, up to 10 times. On our test 13 Pro an agent with
  only the Manina MCP server counted the alarms right (it had said 4 of about 83) without swiping by itself.
- Runs and `find_tap`: a row under a bar that floats at the bottom of the screen (Settings' General row under the
  Search bar) is scrolled up a little and tapped again when the first tap changes nothing. On our test 13 Pro, "Tap
  General" from the top of Settings: 0 of 2 before, 2 of 2 now; `find_tap "General row"` 0 of 2, now 3 of 3.
- Runs: a tap that opened a page the check found not the goal is not made again from the same screen. The planner is
  asked once for another way; if the run comes back to it, it ends as needs ("Manina keeps opening the same thing")
  instead of running to `--max-steps`. On our test phone, Settings left on a search for Bluetooth no longer reopens
  Privacy & Security > Bluetooth.
- Runs: clearing a search field ("the clear (x) button") or a calculator's entry ("Tap AC to clear", "Clear the
  display") is no longer refused as a delete. "Clear History", "Empty Trash" and the like are still left to you.
- `manina iphone pair`: when the pairing window closes because Manina may not use this computer's Bluetooth, or it is
  off or not started, the last line says so and where to turn it on, instead of saying to tap the computer on the
  iPhone again.
- Usage stats (`docs/data.md`): a `manina wait` that ran out counts as `timeout`, and an `iphone input` line the
  keyboard and pointer do not take as `input_invalid`, not as `other`; a pairing window closed for Bluetooth counts
  as the reason it closed, not `not_paired`.

## 0.2.18 · 2026-12-14

- MCP: Manina's own model comes first. `run` and a new `find_tap` (tap one thing described in words) lead the tool
  list and end with the screen's text, `screen` answers with the text on the screen (the picture when asked for, or
  when no text could be read), and `tap` at x, y is the fallback. An agent given only a goal acts through Manina's
  model instead of tapping places it read off a picture.
- Android: when adb is missing, the message gives the one command that installs it on this computer (Homebrew on a Mac, winget on Windows, the distribution's package on Linux) beside `manina android setup`, and says to restart the server after.
- Sign-in: Google and Apple sign-ins renew through manina.ai only, as email and GitHub sign-ins already do, so a
  computer that cannot reach `securetoken.googleapis.com` stays signed in. A sign-in saved by an older version
  switches once, on its next renewal that still reaches Google; if the switch fails, the Google sign-in goes on
  working and the next renewal tries again. One that can no longer reach Google says to run `manina login` once.
- README: a link to the page for language models (`/llm`) and a five-line `locate` quick start.
- The sign-in renewal check asks manina.ai's home page whether it can be reached. It asked a route that takes POST
  only, so every check came back 404.
- Usage stats (`docs/data.md`): a pairing that ends with this computer's Bluetooth unusable or still starting is no
  longer counted as Bluetooth turned off (`bluetooth_starting`, `bluetooth_error`); a direct tap on an iPhone that
  clicked without its pointer seen is counted (`tap_unconfirmed`), and a run's count of pointers not seen says how
  many had no pointer anywhere on the picture (`pointer_nowhere`).
- Runs: a goal that says not to go to the Home Screen ("do not go Home", "without going to the Home Screen", 不要回主屏幕) no longer starts from it, and the actor's Home is not pressed: the planner writes another way.
- `find`: a row, tab or item whose label is read nowhere on the screen is said to be off it (`on screen false`), and `--tap` taps nothing. On our test phone the model placed rows below the fold at present 1.00 on another row or at the bottom edge, and `find --tap` tapped there.
- Runs: a tap that left the page as it was is not made again at the same place. At an app's back button the phone's own way back is tried, then the planner writes another way from the screen, told that nothing there answers a tap; the run goes on. On our test phone, from Settings' search results (no back button there), runs tapped the top left five to eight times.
- Runs: the check before a run ends as done takes a page of the name the goal says for it only when it is the page the goal means. On our test phone, Settings' search led to Privacy & Security > Bluetooth, and "open the Bluetooth page" ended there as done.
- iPhone typing on a PC: 玥, which the PC reads as 明 or 圳 (neither is a "yue" candidate), is confirmed when the field reads the text in place, so `type` says ok instead of "not confirmed" or an error; and a run does not type again a text the screen already shows.
- `tap --text` on an iPhone: a pointer stopped within a quarter of the label's height above or below it is on it (it stopped 1.5 pixels below "Bluetooth" and nothing was tapped).
- `manina doctor`: when an older Google or Apple sign-in cannot reach Google, the hint says to run `manina login`, not to check the network.
- Mac: `manina serve --restart` starts the server again while an iPhone goes on mirroring. The old server leaves the
  iPhone's AirPlay receiver running, and the new one takes it over with the picture so far, so nothing is chosen
  again on the phone and nothing is tapped on it. On our test Mac and iPhone 13 Pro, 20 restarts of 20 kept
  mirroring, the picture back 0.6–1.8 s after the command. When the receiver itself was replaced (an update), or the
  new server does not come within 30 s, the receiver ends and the command names the one row to choose under Screen
  Mirroring. Before the new server starts, the old one is gone with its Bluetooth and video helpers.
- Windows: `manina serve --restart` keeps an iPhone mirroring too. The receiver waits on a named pipe only this user
  can open, from this PC only, and the new server takes it over. On our test PC and iPhone 15, 10 restarts of 10
  kept mirroring, the picture back 4.9–5.8 s after the command (the scheduled task starts the new server); before,
  0 of 10. A restart run from the PC is no longer taken by the new server for a rival server.
- `manina update` keeps an iPhone mirroring when the new version's receiver is the same build: the receiver is told
  apart by what its file holds, not where it is.

## 0.2.17 · 2026-12-13

- iPhone on Windows: the PC pairs with the iPhone by itself. Tapping the PC under the iPhone's Bluetooth devices
  often ended in "Connection Unsuccessful", or the link dropped after about 30 s, because Windows waited for someone
  at the PC to allow the pairing. The setup reads no longer need encryption, the helper starts and accepts the
  pairing itself, runs one pairing at a time, sees a pairing removed in Windows' settings, and never asks a nearby
  computer to pair. The pairing step says to open Settings → Bluetooth again when the PC is listed twice. On our test
  PC and iPhone 15, paired and listening to the keyboard and pointer 15–21 s after the tap.
- iPhone on Windows: the server sees to the receiver's firewall rule every second for an iPhone connected over
  Bluetooth and not mirroring, so it is made with no page, `manina` or pair command open (an agent's run alone left
  the iPhone at "Unable to Connect").
- iPhone on Windows: a first advertising of the keyboard that Windows aborted is tried again by itself (in 5 s, then
  twice as long each time up to a minute), instead of staying at "could not advertise: Aborted" until the server
  restarted.
- iPhone on Windows: each line of the helper in `server.log` starts with the time, and each pairing stage (requested,
  accepted, failed and why, complete) is logged.
- Mac: `server.log` says what the link to the iPhone did (made, ended and why, which phones are listening, suspend
  and exit suspend from the phone), each line starting with the time, as on Windows. No screen or input content is
  written.
- `server.log` says each step of typing Chinese on an iPhone: how the keyboard was reached, what the candidate bar
  read, the candidate taken and how, and what the screen read after. The start and an error give only the length,
  as a password is typed here too (`docs/data.md`).
- Remote: a bare phone name is that iPhone (`fifteen` = `iphone:fifteen`) in a remote token's allowlist and in its
  requests. `manina remote setup --phone` refuses a phone this computer does not have, saying which it has, and a
  remote agent's `GET /devices` says under `problems` when an allowed phone is not connected now.
- A sign-in that cannot be renewed from this computer is said up front: `manina doctor`, `GET /account` (`renewal`)
  and `GET /devices` `problems` name the host it could not reach (`securetoken.googleapis.com` for a Google or Apple
  sign-in) and what to do, instead of every run failing with `model_unreachable` within the hour. Checked on our
  Windows test PC with no proxy.
- n8n template: one overview sticky note, a note around each group of nodes and Title Case node names, as the n8n
  template library asks. The requests and branches are unchanged.
- An agent hears of a newer release too: the line after a command was for a terminal only, so `--json`, `manina mcp`
  and the server's API never said one was out. Once a day, `--json` output carries an `update` field
  (`latest`, `current`, `command`, `message`) and an MCP tool's result ends with the line; `GET /devices` has the
  `update` field while one is out. All of it comes from the daily check: nothing waits for it.
- iPhone on Windows: the firewall rule that lets the iPhone's screen in to the receiver is made by the server as an
  iPhone pairs, or connects over Bluetooth without mirroring, whichever way it is connected: /connect in `manina`,
  the page and agents got none before, only `manina iphone pair` did, so a PC set up from npm (a new receiver for each
  version) stayed on "Connecting…" under Screen Mirroring. The steps and `manina doctor` say when Windows' prompt is
  up, or when no rule was made.
- When the server stops, or an iPhone is let go, the iPhone gets one report with nothing held (pointer, keyboard,
  consumer keys) before its Bluetooth helper ends, also when the server ended without stopping it. The Mac's link to
  the iPhone can outlive the helper, and a button left down stayed down. Reported in #307.
- On a Mac, a report that comes while an earlier one of the same kind waits for room on the iPhone's Bluetooth link
  takes its place instead of being refused. A release that came while a press waited was refused, and the press went
  out later: the button stayed down. Reported in #307.
- A coordinate tap on an iPhone (`tap X Y`, `POST /phones/act`) whose pointer was not seen, or still off after the
  last correction, comes back with a `note` saying the click was sent without a confirmed place (`not confirmed` in
  the CLI): look at the screen before trying again. The click is still sent, once. From #307.
- An Android phone plugged in but not allowed yet (or offline), with no phone named, refuses a run as `unauthorized`
  (or `offline`) with what to do, not as "no Android phone: plug it in".
- Android without adb: `manina android setup` downloads Google's platform-tools (one release, checked against its
  SHA-256) into Manina's config directory, and every Manina command uses that adb when none is on the PATH.
  `manina doctor`, the first steps in `manina` and the page say the next step for an Android phone: get adb, turn on
  USB debugging, tap Allow on the phone's prompt, or plug it in again.
- On an iPhone, a click, press or key whose first report the phone refused or did not acknowledge is let go at once
  (one report with nothing held) before the error comes back. The next move carried the button down, a drag the
  phone could keep after Manina had stopped. Reported in #307.
- On Android, a swipe is a flick that goes over half the screen and lifts still moving, so a full-screen video
  feed turns to the next video (it sprang back from every swipe on our test phone), and a list moves about one screen
  per swipe instead of under half of one.
- A swipe after which only the video playing on the screen changed, its title and channel reading as before, counts
  as a screen that did not change: the run plans again instead of going on swiping, and a check that finds the goal
  done right after such swipes is not taken. On our test phone, a full-screen feed that sprang back from every
  swipe ended as done.
- A DONE that the planner checked against the screen says so in the run's steps (`checked`, and in `did`): a check
  that agrees adds no CHECK step, so a DONE right after a tap looked unchecked.
- A run on an iPhone that is on its Lock Screen or passcode ends as "needs" with "the iPhone is locked: unlock it on
  the phone, then give the task again", instead of swiping and tapping Cancel on it until it runs out of checks.
- A step that became a CHECK (nothing was done on the phone) no longer says a place it tapped (`at`).
- A TYPE step whose text the iPhone could not read back on the screen says so in the run's steps (`unconfirmed`,
  with what the field reads when it could tell), not only in the run's notes.
- A tap Manina made though it was unsure of it says where it went (`at` in the run's steps), as other taps do.
- Clearing what is typed in a text or search field (its × button, "Clear the text field", "清空搜索框") is not asked
  about as a step that deletes. Clearing a search history, a cache or a chat is still asked about.
- The remote guide says that a goal ends on the screen that shows it done (a goal that types and then goes Home can
  never be seen done, and the run goes round), and that turning on Airplane Mode or off Wi-Fi ends an iPhone's
  mirroring.
- A run that ends because Manina's model did not answer in time says which call and how long it waited
  (`/v1/act, waited 30 s`), that the answer was slow or lost rather than a problem of the task, and has
  `"retryable": true`, as a moment of Manina's service being unavailable does too.
- A run's step where Manina said done but the screen did not show the goal done is shown as `CHECK`, as the check it
  was, not as `DONE`: a run's steps showed a DONE before the step that did the task, and two DONEs in one run.
- A run whose phone stops showing its screen partway (an iPhone's mirroring ended) ends as `needs`, not `error`, and
  says that the screen stopped coming to this computer and that an iPhone's mirroring ends when its Wi-Fi goes off
  (Airplane Mode). On our test iPhone 15, a task that turned on Airplane Mode ended in an error.
- `GET /devices` gives each iPhone `phone`: its name as `--phone` and `POST /runs` take it (`iphone:fifteen`), also when
  its `id` is `iphone` because it is the only one.
- `GET /runs/:id` gives each step `did`, the action in words of its own (`swipe down`, `tap at 276,168`,
  `type "About"`). A step's `text` is the plan's step it was for, so a swipe made for "Tap General" read as a tap.
- Chinese typed on an iPhone goes in as Chinese more often: a run's first candidate before an English word is taken
  with Space (a tap on the bar that missed put "wangyue" in for 王玥), a 王 just taken is no longer deleted when its
  next letters are read late, a PC no longer types the 月 emoji for 玥, and Spotlight's results are no longer taken
  for the keyboard. "王玥 hello 北京" in Spotlight on our test phones: 8/10 to 10/10 on the 13 Pro from a Mac,
  6/10 to 10/10 on the iPhone 15 from a PC.
- A run that ends because this computer could not reach a server says which host and why (`could not reach
  securetoken.googleapis.com (ECONNREFUSED)`, never the address's query) and has `"retryable": true` in its result and in
  `GET /runs/:id`. `POST /runs` checks the sign-in first and answers 503 with `host` and `"retryable": true` instead of
  starting a run that would end in an error at once. Seen on our Windows test PC with its proxy not running.
- The first-run guide shows the current connection step and waits for Bluetooth before showing AssistiveTouch
  and Screen Mirroring. If mirroring does not start, a hint appears after 5 seconds instead of 20.
- The shell and PowerShell installers explain anonymous install and usage stats once before downloading.
  Starting Manina immediately afterwards no longer repeats the notice.

## 0.2.16 · 2026-12-12

- A run unsure of going to the Home Screen asks "Manina isn't sure: HOME ... Do it?" as it does for a tap, and presses
  Home itself on a yes. Before, it asked the person to do it on the phone, a yes did nothing there, and the run chose
  Home again: 21 times in one run on our test iPhone, driven through the remote API.
- A run that asked the person to do a step on the phone, was told it was done, and finds the same step left on a
  screen that has not changed ends as `needs` ("said done, but the screen did not change") instead of asking again.
  On our test iPhone, through the remote API, an agent that answered yes each time was asked 21 times in one run.
- `GET /devices` through `manina remote` lists the iPhone the remote token allows when it is the only one paired.
  It is listed as `iphone` and was allowed by its name (`iphone:thirteen`), so the list came back empty while runs on
  that phone worked.
- A run's question that only someone at the phone can answer ("Needs you: ... Do it on the phone, then continue?") says
  so with `"onPhone": true` in `GET /runs/:id` and in the `ask` event. The remote guide says what an agent that cannot
  touch the phone does with it: answer no, or send what to do instead with `POST /runs/:id/message` and then answer.
- The remote guide (`manina remote setup`'s link, `GET /docs`) writes the token once, in an `export MANINA_TOKEN=...`
  line, and every example reads it from `$MANINA_TOKEN` instead of carrying it. It suggests `"mode": "auto"` with
  `"attended": true` for fewer questions, says to check the screen before reporting a run's `done`, and says that a
  step's `text` is the plan step it worked on while `op` and `at` are what it did.
- An n8n workflow template (`integrations/n8n`: screenshot to `/v1/act` and `/v1/locate`, branching on `op` and
  `on_screen`) and a Postman collection with an environment and saved examples (`integrations/postman`) for the
  Manina AI API.
- Homebrew: `brew install Manina-AI/tap/manina` on macOS or Linux, from the same release archives with their helpers in
  `native/`. Each stable release updates the formula in Manina-AI/homebrew-tap. `manina update` in a Homebrew install
  says `brew upgrade manina`, and the usage stats count it as installed by `brew`.
- `manina mcp`: each tool now says when to use it rather than its neighbours (tap, find and press; swipe and drag;
  wait and screen; run and the single actions), what it returns, its defaults and limits, and how it fails; every
  argument has a description, every tool a title of its own and all four hints (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`). Names, arguments and behaviour are unchanged.
- `manina find --tap` (and `POST /find`) makes the sign-in and the connection to Manina ready while it reads the
  screen, instead of after: the first one after a pause took about 1 s less on our test Android phone (3.6 s where it
  took 4.7 s). A request on a connection closed meanwhile (`ECONNRESET`) is sent again once instead of failing.
- The usage stats count a direct iPhone tap, press, drag or swipe that starts with the pointer's travel not measured
  (`uncalibrated`, `when: tap`): it was never sent, the phone held for a direct command not being taken for an iPhone.
- A run whose plan scrolls a list to a row it then taps by name (`Swipe up` three times, then `Tap "System Services"`)
  leaves the swipes to the actor, shown the whole plan: it swipes until the row shows and taps it. Done one swipe per
  line, it swiped on past the row once it showed, and tapped the back button when the swipes ran out short of it,
  round and round until the step limit.
- iPhone taps find the pointer on a round button it lights up (the back button at the top left), near the top left
  right after going home or back, and stopped at the right edge with part of its disc showing. On our test 13 Pro
  over a Mac, 16 of 34 aims in a round of Settings taps ended with the pointer "not seen" while it stood on the
  place; 0 of 35 and 1 of 34 in two rounds after.
- `manina type` (and the `type` tool) looks for the whole text in order on the field's line, not its parts anywhere
  on the screen. `北京 Beijing` typed as `beijing Beijing`, with 北京 shown in a Spotlight result, and `王玥月` for
  `王玥` both said ok on our test iPhones. Now text not found in order is reported as typed but `not confirmed`, with
  what the field reads when one line clearly is the field.
- `manina mcp` is published to the MCP Registry as `io.github.Manina-AI/manina` with each release.
- The usage stats say which form of a command ran (`find` or `find --tap`, `run` or `run --steps`, ...), how long it
  took and whether it came from `manina mcp`, and for a run how many calls went to Manina's screen model and its
  median step time. `docs/data.md` lists them.

## 0.2.15 · 2026-12-12

- iPhone typing tells the pinyin keyboard from the English one by the shape of the space bar's mark, wherever it
  stands. On a phone with a larger screen pinyin could be read as English, and Chinese text was given up on after
  switching keyboards back and forth.
- iPhone typing from a PC no longer types a character twice (今天天气很很好 for 今天天气很好) when the picture read
  after a candidate is taken is a late one: it is read again.
- iPhone typing from a PC types 玥 again. Since 0.2.14 it could stop with `candidate_not_found` when the bar read at
  twice its size showed a cell more than the bar has.
- The remote guide and the phone skill recommend milestone runs with a screen check between them, and say that a
  run's `steps[].at` is 0-1000 of the screen while `/phones/screen` boxes and `/phones/act` take pixels.
- After an iPhone pairs, `GET /devices` (`iphone.stage`) no longer keeps showing an earlier failed attempt
  ("Bluetooth pairing failed: ...").
- A plan step that does nothing ("停留在确认页面，任务完成", "Stay on this screen", "Do not tap Send") is no
  longer acted on: the screen is checked against the goal instead. The guard before a step that publishes, sends,
  pays or deletes no longer fires on what a step says not to do ("Do not tap Send, go back").
- A run started with `attended` keeps its question open for a client that only polls `GET /runs/:id` (up to 30
  minutes, then it is a no). The answer has `question` (`id`, `prompt`, `action`) and `answerable`; a run that ended
  as `needs` has `answerable: false`.
- A run that taps two places in turn (A B A B) for one step, or whose actor is unsure of three taps in a row
  (confidence under 0.5), has the planner look at the screen at once, instead of going on until another check
  noticed.
- A step's `capture_ms` is the time to read the screen. The first step's also counted the writing of the first plan
  (often many seconds), which looked like a slow first frame; that time is now in `plan_ms`.
- `GET /runs/:id` always has `status`: `running` until the run ends, then how it ended. It used to be missing
  while the run went on. The remote guide (`GET /docs`) lists the real values (`done`, `needs`, `error`, `stopped`,
  `max_steps`).
- `GET /phones/screen` no longer answers `busy` while a run drives the phone: a look moves nothing, so it reads the
  latest frame (and its text with `?text=1`). `GET /runs/:id?include_screen=1` adds the last frame the run read.
- The phone is free as soon as a run ends. It stayed held until the run was synced to the account's History (up to
  15 s), and `POST /phones/act` right after a run could be refused as `busy`.
- Windows: a receiver that stops (its pairing window closed with nothing paired, a phone forgotten, the server
  stopped) leaves the iPhone's Screen Mirroring list within a second or two. Its goodbye could be lost on Wi-Fi, or
  undone by an answer to a query sent between two goodbyes, and the name then stayed listed for up to 75 minutes.
- Windows: a receiver ended by force (no goodbye sent) leaves the iPhone's Screen Mirroring list within about two
  minutes; its services were announced for 75 minutes.
- Windows: the PC keeps to one Manina server, the one its scheduled task starts. A command that finds no server starts
  that task instead of a server of its own; over ssh without a terminal and with no such task it starts none
  (`MANINA_START_SERVER=1` allows it). A second `manina serve` is refused.
- A task of several pages goes on page by page: a run whose plan is written one page at a time no longer ends after
  three "done" checks, which it shared with a run that is stuck. The remote guide says to give such a task as one run
  per milestone and check each on the screen.

## 0.2.14 · 2026-12-12

- In `run --steps`, a line like `type 你好` or `输入 你好` types its text. Extra spaces before a quote no
  longer make a quoted instruction followed by another action count as literal text.
- On an iPhone, a goal or steps opening Settings to tap Bluetooth or Battery can leave General > About first. The Bluetooth address
  shown on About used to be tapped instead.
- iPhone typing can read suggestions joined in one box and keeps the space in text like `测试 manina`.
  On a Mac it also looks again at a larger picture of the suggestion bar before giving up.
- iPhone Bluetooth retries back off when a link drops immediately. On Mac a series of short drops must
  last at least a minute before Manina tries removing a stale pairing.
- The phone skill and command help guide coding agents through sign-in and giving Manina explicit steps.
- The installers announce anonymous install stats before downloading. Set `DO_NOT_TRACK=1` before installing to opt out.
- Usage stats distinguish approximate and missing pointer measurements, calibration and adb errors, client
  stops and server shutdowns. They also count sign-in, install method, doctor's checks, goal language
  and typing outcomes without sending goals or typed text. `manina telemetry internal on` marks a test computer.

- `manina iphone pair` says when the iPhone's Bluetooth device belonged to a phone that was forgotten (and the
  command that pairs it again), instead of asking to tap the computer under Settings > Bluetooth again.
- Windows: `manina iphone pair` makes the receiver's firewall rule as it starts when there is none (installed from
  npm, or the prompt turned down): Windows asks for an administrator once. Without it the iPhone stayed on
  "Connecting…" and the pairing ended as not mirroring.
- `manina iphone pair`: a phone that pairs over Bluetooth late in the window still has two minutes to start mirroring;
  after the window it was refused ("Unable to Connect"), and the closing line now says to run the command again first.
- The iPhone receiver stops after the first pairing window closes with no phone paired.

## 0.2.13 · 2026-12-12

- iPhone taps from a Mac: a pointer that lands far from the place is looked for anywhere on the picture and
  corrected from there, as on Windows. A move had gone about two thirds as far as the travel measured minutes before
  said, the pointer was taken for not seen, and `tap --text` tapped nothing (0 of 10 on our test phone; 8 of 10 now).
- `manina home` and the HOME step try the Home key first. A flick up from the bottom edge, kept for a phone where the
  key once did nothing, opened the App Switcher when made on the Home Screen, and counted as home. `manina iphone
  pointer NAME measure`, which goes home first, then measured on moving app cards and failed every time.
- Measuring an iPhone's pointer travel: two places seen are enough when every look lies on one line, and when the
  last aims still miss, that line is kept as an approximate travel (said so in `manina iphone pointer`) that each tap
  corrects on the picture, instead of staying on another model's travel.
- iPhone `type`: Space takes the first candidate (Right then Return put in the letters keyed in Spotlight's field:
  "zhangwei" for 张伟); the panel of all candidates is read one strip at a time, where a rare character such as 玥 is
  found; the keyboard change presses once more from where it is (from pinyin, one Ctrl+Space went to the emoji
  keyboard, and English was never reached).
- Windows: measuring and aiming tolerate the PC's picture (hover highlights, a later picture), and the pinyin
  keyboard is confirmed without reading its key labels, which Windows' text recognition often misses.
- iPhone taps from a Mac: a third correction where two left the pointer off, each scaled by how far the one before
  went. On our test 13 Pro the pointer speeds up with the speed of a move: the same move landed up to 17 thousandths
  apart, and a short correction went less far than the travel says.
- Several iPhones on one computer: a phone that chooses its own receiver ("Manina NAME") is let in even when its
  AirPlay id is filed under another phone. Two of our test phones came with the same id, and the second one's picture
  was closed as the first one's; now the pointer check says whose picture it is, and the id moves to that phone.
- iPhone Bluetooth: a short drop of the link (a phone left idle or locked) is no longer a disconnect, and a command
  that comes during one waits up to 8 s for it to come back. The phone skill makes `manina find "WHAT" --tap` the
  first way to tap, and `find` keeps the Manina access token for the process instead of asking for it again each
  time.
- Known: after the server restarts, the iPhone still has to choose Screen Mirroring > Manina again by hand.

## 0.2.12 · 2026-12-11

- npm: the launcher checks the program it downloads against the `SHA256SUMS` inside the npm package, which the
  release workflow writes from the archives it uploads before it publishes the package, instead of the release's
  own `SHA256SUMS`: an archive replaced on the release later is refused. The release archives also get a build
  provenance attestation (`gh attestation verify manina-<target>.tar.gz -R Manina-AI/manina`).
- A Hermes Agent plugin in `integrations/hermes`: the `manina` MCP server and the `phone` skill
  (`hermes plugins install Manina-AI/manina/integrations/hermes --enable`).
- `manina doctor`: when an iPhone is not mirroring, the next step says the iPhone must be on the same Wi-Fi as this
  computer, with this computer's address on its local network to compare in the iPhone's Settings → Wi-Fi. When the
  server runs here and this computer is on no Wi-Fi or local network at all, that is said as the reason.
- `manina iphone pair`: when the iPhone is connected over Bluetooth and no picture has come for 10 seconds, the
  pair screen checks this computer and lists what it found, the first thing that is wrong first: its address on
  the Wi-Fi, whether the receiver is announced on the network (Bonjour, UDP 5353), and on Windows whether Windows
  Firewall lets the receiver in on the network it is on (with the command that adds the rule), or on a Mac whether
  its firewall blocks all incoming connections.
- `server.log` says each step of a run (its op, what it was for and where on the screen it went; a typed text only
  by its number of characters), each aim of an iPhone's pointer (the place, the travel in use and what the
  corrections came to) and each measurement of the travel, each line after the time. The server's first line says
  its version and OS. The file is turned over past 5 MB: `server.log.1` to `.3` keep the lines before.
- An iPhone not measured yet (its pointer travel still the default one, another model's) is measured before a task's
  first step too, not only before its first tap, on the screen as it is. A measurement Manina makes by itself gives up
  after about 30 s and is not tried again for 10 minutes: the command goes on with the default travel, as before (a
  first tap that could not see the pointer took minutes).
  `manina iphone pointer NAME measure` now goes to the Home Screen first and tries three times, and a measurement
  that fails says that command instead of waiting for the server to restart. `manina iphone status` and
  `manina doctor` (as a note, not a FAIL) say when an iPhone is not measured, with that command. Usage stats: a
  task's end says whether the iPhone's travel was measured, set by hand, failed or never measured (a word, nothing
  else).
- iPhone `type`: a rare character not on the candidate bar (玥) is looked for in the bar's words and in the panel of
  all candidates, and each character taken by itself is checked in the text before going on. The pinyin keyboard is
  confirmed by its own keys or by keying "ni", and letters that went in as letters are deleted and keyed again once.
  ASCII is read back after it is typed: `no_focus` when no keyboard was seen and nothing showed, `typed_not_seen`
  when keys were lost. A failed text says not to paste instead.
- An iPhone's pointer check looks for the pointer once more, a second later, before it refuses a command with
  `pointer_unseen`: the first pictures right after mirroring starts may not show it yet.
- iPhone: automatic pointer calibration can measure short travel at fast tracking speeds, including on an iPhone 14 Pro.
- `manina update` in a manina unpacked from an archive names `manina update --install`, which installs it the official
  way in one step; from then on `manina update` keeps it up to date. `install.sh` replaces a `~/.local/bin/manina`
  link to another manina program (one unpacked by hand) instead of only printing the `ln -sf` line; a link to
  anything else is still left as it is.
- iPhone: when the pointer of a phone paired before does not show and nothing on the mirrored picture changed while
  it moved (no AssistiveTouch button lit up), the error and `manina doctor` say to turn AssistiveTouch on first
  (Settings → Accessibility → Touch → AssistiveTouch), before closing what is over the screen.
- On Linux, `manina`, `manina help` and `manina doctor` start with one line on what works there: Android phones over
  USB or wireless ADB, and an iPhone through a Mac or Windows PC running Manina (`manina remote connect`). It is not
  shown once a remote server is connected, nor in `--json`.
- `install.sh` and `install.ps1` ask `Start manina now? [Y/n]` at the end and start it in the same terminal, instead
  of saying to open a new one. The question is asked only at a terminal (`install.sh` reads the answer from
  `/dev/tty`, so `curl | sh` works); with no terminal (CI, agents), stdin from `/dev/null`, or `MANINA_NO_START=1`,
  the installers end as before.
- Windows: while an iPhone pairs, the iPhone lists the PC once under Other Devices. With Windows Settings open,
  the PC was listed twice under the same name, and the second entry paired it as a speaker, not as Manina's
  keyboard and pointer: Manina now closes Windows Settings when a pairing window opens. Once paired, the iPhone also
  lists the PC once under My Devices: Windows' own classic pairing with that iPhone is removed.
- Windows: looking for Android phones no longer flashes a terminal window every few seconds. `adb` (and `tailscale`)
  now run without a console window of their own, like the other helpers since 0.2.5.
- Android: what fails in adb or on the phone carries a code (`adb_not_found`, `unauthorized`, `offline`,
  `screencap_failed`, `ui_dump_failed`, `inject_refused`, `adb_failed`, and `no_phone`, `several_phones`,
  `app_not_found`, `helper_missing` where they fit), in `--json` errors and the usage stats, where it was
  `other` or `phone_error` before. A phone that cannot be opened (adb missing, the computer not allowed, offline)
  is still refused with 409; its code is the one that says why, where it was `no_phone`.
- Windows: an iPhone that no longer has the PC as a paired device (it shows under Other Devices) is no longer
  "reaching the iPhone" forever. After it drops the Bluetooth link three times without listening, `manina iphone
  status` says to forget the PC on the iPhone if it is still listed, then run `manina iphone pair` and tap the PC.
- `manina run`, in every mode (also `--mode always`): an order or pay button (下单, 支付, Pay, Place order, Buy ...)
  is tapped at most once a run, and a send or submit button not again on a screen that did not change since it was
  tapped. A step that asks for it once more ends the run as `needs`. On our test phone, an order button had been
  tapped a second time right after the first.
- iPhone: `open` searches Spotlight by an app's English name where it is not the pinyin of its Chinese one (WeChat for
  微信, Alipay for 支付宝, also 钉钉, 企业微信, 哔哩哔哩, QQ音乐, 谷歌地图, 谷歌浏览器), and by the Chinese name as pinyin only
  when the English one finds no app.

## 0.2.11 · 2026-12-11

- `manina mcp`: the phone commands as an MCP server on stdin and stdout, for Claude Code (`claude mcp add manina --
  manina mcp`), Codex, Cursor and other MCP clients: `screen` (the picture itself), `tap`, `press`, `drag`, `swipe`,
  `type`, `back`, `home`, `wait`, `find`, `devices`, `run`, `runs` and `stop`, each running the command of the same
  name. `server.json`, `glama.json` and `smithery.yaml` describe it for MCP directories; the npm package names it
  `io.github.Manina-AI/manina` (`mcpName`).
- The `phone` skill declares the `manina` program it needs (`metadata` in its frontmatter, for ClawHub and OpenClaw),
  and the README names `npx skills add Manina-AI/manina` for other agents.

## 0.2.10 · 2026-12-11

- `manina find` returns picture coordinates matching `manina screen` and `manina tap` on screens whose longer side is
  over 1560 pixels (`--tap` still taps device pixels).
- `manina doctor` and `manina iphone pair` no longer treat a shell, task-scheduler or `bun run` wrapper that started
  `manina serve` as another running Manina.
- On newer macOS releases, Bluetooth pairing confirmation clicks `Connect` / `Pair` on `BluetoothUIServer` reliably
  without a System Events type-specifier error, and opening a new pairing window resets the Bluetooth helper's retry
  counter. On Windows, forgetting an iPhone also disposes its `BluetoothLEDevice` handle.
- `manina skill install` and `uninstall` include existing `~/.claude-*` configuration folders alongside `~/.claude`
  when `CLAUDE_CONFIG_DIR` is unset, and CLI flag parsing accepts an unsplit `"--flag value"` argument token passed
  from a shell variable.
- `manina history` prints the final answer text of a `done` run, `manina android disconnect [HOST:PORT]` disconnects
  wireless ADB, `manina doctor` skips suggesting `manina doctor --ask` while signed out, and the iPhone pairing and
  phone-skill guides cover `AssistiveTouch → Devices → Bluetooth Devices` and read-answer run goals.

## 0.2.9 · 2026-12-11

- iPhone pointer travel is measured on a Home Screen full of icons too. Over an icon the pointer is no disc, so on
  such a screen it showed at too few of the test places and the phone went on with the default travel (taps landed
  off on phones of another size). More places are looked at, the rounds after aim at where the pointer showed, and
  one look that is off no longer ends the measurement.
- docs: Windows drives several iPhones at once, each mirroring to its own receiver (**Manina** for the first,
  **Manina NAME** for the others).
- While a newer release is out, `manina` says so after every command at a terminal (not once a day any more), in a
  line under the box of the interface, and in `manina doctor` as a `version` note with the step that updates it;
  `manina doctor --json` adds `update: { latest, current, command }` for agents. `MANINA_NO_UPDATE_CHECK=1`, CI and
  `--json` still turn the line off.

## 0.2.8 · 2026-12-10

0.2.7 was tagged but never published; 0.2.8 carries its changes too (below).

- `manina iphone pair` names exactly what to choose on the phone: the name it shows under Bluetooth (the Mac's or the
  PC's own name, not "Manina") and the receiver to pick under Screen Mirroring, and which entry not to pick (the
  Mac's own AirPlay). The four steps stay on screen as one block redrawn in place, each ticked when it is done, with
  the pairing window counting down from 3 minutes. Piped, or with `NO_COLOR` or `TERM=dumb`, it says each line once.
- When pairing is blocked it says why and what to do next: Accessibility not allowed for the terminal app,
  another Manina already running, the phone paired before, nothing paired yet, or
  Screen Mirroring sent to the Mac's own AirPlay. It no longer starts pairing beside another running Manina.
- On Windows, pairing says the PC asks too (accept the code on the PC within about 30 seconds) and that the iPhone may
  list the PC twice; the mirroring hint names the firewall. `install.ps1` says when an older `manina` comes first on
  the PATH.
- Pairing a second phone no longer blames the phone that is already connected.
- `manina iphone forget` stops that phone's receiver, and a receiver that starts ends a stale one of the same phone,
  so the receiver is not renamed "Manina (2)" against itself.

## 0.2.7 · 2026-12-10

- Remote access over Tailscale: `manina remote setup` exposes the local server on your tailnet via `tailscale serve`
  with a persistent bearer token, optional `--phone` allowlist, `GET /docs` API guide (Planner mode by default, with
  final screenshot reporting), and a short-lived `https://manina.ai/r/<code>` onboarding link (`manina remote link`,
  `status`, `rotate`, `off`, `connect`, `disconnect`, plus `MANINA_URL` / `MANINA_TOKEN`).
- iPhone pointer calibration: hovering a large Home Screen widget during calibration now skips that stop instead of
  aborting the whole sweep as a moving screen.

## 0.2.6 · 2026-12-10

- The interface's top no longer says "no phone: /connect" while the steps connect it: it stayed there, above the
  steps, after the phone was ready. It names the phone only when it is ready; the bar at the bottom says how it goes.
  The bar no longer says "default → default" when no model was chosen, and the line under an ending says `/feedback`
  alone, the task that just ended, without its id.
- A step is said once: its plan line ("Tap Wi-Fi  0.7s"), in the interface, on the page and in `manina run`. What
  was done is added only when the line does not say it, as with a swipe made for "tap Like" ("tap Like · swiped
  up"), a step that failed or one you did yourself. Before, every step said both: "tapped  for: Tap Wi-Fi".
- `/feedback` shows what goes to the developers, and Enter sends it, as `manina feedback` does; anything else typed
  lets it go. Before, it took a second command, `/feedback send` (which still works).
- Once signed in, the email and the free credit (or the balance) stand on the ticked sign-in step, not again on a
  line of their own above it; on the page, at the foot of the side bar.
- The installer for macOS and Linux puts `~/.local/bin` on your PATH itself, in `~/.zshrc` (`~/.bash_profile` or
  `~/.bashrc` for bash, a file in fish's `conf.d` for fish), as the one for Windows does: in a new terminal window
  `manina` is found, with no line to copy and run first. `MANINA_NO_MODIFY_PATH=1` leaves the file alone and says
  the line instead. Its last lines are shorter: no folder, no `manina update` (manina says when there is a newer one).

- Opening `manina` for the first time now leads you through it: the step to sign in comes first (Enter opens the page
  in your browser, and the interface waits there, with no `manina login` to know of), then the steps to connect a
  phone come by themselves, then you type a goal. Before, the steps to pair an iPhone came at once and the pairing
  window ran out while you were still signing in. A goal typed while nobody is signed in leads to the sign-in in
  place of the server's refusal. `/login` alone signs in from the interface, and `manina web` has a Sign in button.
- The three steps stay as one list until the first goal: the signed-in account is ticked, the steps to connect the
  phone tick under the second, and the third says to type the goal.
- The window to pair no longer runs out while you read the steps: it is opened again by itself, three times at most.
  A phone that was turned away (AssistiveTouch was off) is let in again with Enter, without `/connect`.
- The step to mirror says at once that the iPhone is to be on the same Wi-Fi as the computer, not after half a minute.
- Over ssh, or on a Linux with no display, the sign-in says to open its page on this computer instead of waiting for
  a browser that never opened.
- `manina doctor --ask ["what is wrong"]`, and `/diagnose` in the interface: Manina's model finds out why the phone
  does not connect. It names a check, Manina runs it on this computer and tells it what was found, and it answers
  with what is wrong and the steps to fix it. The checks are fixed (those of `manina doctor`, the phones, the
  network, the system, opening the window to pair): it runs no command of its own. Each turn is billed like a plan.
- The step to sign in is no longer skipped because a key of another provider (a `GEMINI_API_KEY`, say) is in the
  environment: it is shown until the Manina account, or an actor set with `manina model`, can run a task. Before,
  the first goal ended in "run `manina login`, then `manina model`".
- Esc while the sign-in waits for the browser stops the wait and keeps the steps; the header no longer says "Not
  signed in yet" after you signed in; the line after signing in names the account and its balance once the free
  credit is spent.
- `/diagnose` and `manina doctor --ask` with two phones say which one the question is about: the model took the
  other phone's state for it.
- An iPhone that comes back from another address (the computer and the phone moved to another Wi-Fi, or the phone
  got a new address) mirrors again when Screen Mirroring > Manina is chosen on it. Before, nothing happened on the
  phone and `manina doctor` only said to choose it again; `manina iphone pair` was needed, and nothing said so.
- The installers end by naming the one command to run next, `manina`.
- From source, `bun run demo` plays a new user's first run in the real interface, with a scripted server behind it:
  nothing is downloaded, started or opened, and no phone is touched.
- A run does the same on every phone. An Android phone now gets what an iPhone had: before a run ends as `done` the
  planner checks the screen against the goal; an app just opened is looked at before the plan goes on in it; a goal
  that begins by opening an app starts from the Home Screen; a plan of keys (a sum on a calculator) is done in
  order; and a run that repeats itself (the same tap, two pages back and forth, one step eight times) plans again
  or hands back instead of going on to the step limit.
- A swipe the planner wrote as a step with the screen in front of it is made even when the actor is unsure of it:
  such a run ended as `needs`, stuck, without one swipe made.
- On an Android phone the planner is no longer told how an iPhone's time wheel is set (tap the middle row, type the
  digits): there it tapped the wheel in vain.

## 0.2.5 · 2026-12-10

- Windows: `manina` no longer opens an empty console window for each of the server's helpers (`manina-helper` and
  `receiver`) in front of the terminal.
- Windows: `irm https://manina.ai/install.ps1 | iex` installs from a new Windows PowerShell 5.1 window too: it stopped
  there with "there is a build of Manina for Windows on x64 only" on x64 PCs.

## 0.2.4 · 2026-12-10

- `manina feedback --delete ID` deletes the feedback again: in 0.2.3 Manina refused it (`Manina did not take the
  feedback (400)`).
- The new Manina logo in the README.

## 0.2.3 · 2026-12-10

### The server

- A server that a command started no longer runs until you remember `manina serve --stop`: it ends itself after 30
  minutes with no command, interface, page or task (2 hours while an iPhone still mirrors), and the next command
  starts it again. `manina serve --idle MINUTES` sets the minutes, 0 keeps it
  (`MANINA_IDLE` where it starts comes first). `manina serve` in a terminal and the server that
  runs schedules stay. `manina doctor` says how long the server has been running and when it would end.

### The terminal interface

- The interface `manina` opens is drawn again from the ground up. What happens goes into the terminal's own
  scrollback, and only the box and the line under it are redrawn, so it no longer breaks when the window is resized
  or clears the window when it opens. `/` lists the commands, filtered as you type, and offers what each takes:
  the modes, the phones, the models, the providers. The box takes several lines (Shift+Enter or Ctrl+J), keeps
  line breaks in what is pasted, brings back earlier lines with Up, and has the usual editing keys (Ctrl+A, E, W,
  K, U, Y). Ctrl+C clears the box; on an empty box it says `press ctrl+c again to quit`, and a second within a second
  and a half leaves, as Ctrl+D does. A command is shown as typed
  above its answer, and one that only sets something (`/mode auto`) shows the new setting in the line under the
  box. `--plain` and `MANINA_PLAIN` are gone.
- Esc no longer stops a task at once: with something typed it clears it, and with nothing typed the first Esc says
  `press esc again to stop the task` and a second within two seconds stops it; the same on the page of `manina web`.
  Before, Esc pressed to clear a draft stopped the task, even one started elsewhere that the interface only followed.
- A message typed while a task runs shows at once as waiting for the next step, in `manina` and on the page; one the
  task ended before taking is said at the end (`too late, the task had ended: not done "…"`) instead of dropped.
- At 80 columns the keys stay on the line under the box: the phone is called `iPhone` and the models lose their
  provider, or are left out, first. While the `/` menu is open it says its keys. The empty box says dim what typing
  does now, and the line with the four-digit code says `or n to refuse`.
- In the `/` menu, Enter on a command with choices after it (`/mode`, `/model`, `/phone`, `/login`, `/run`,
  `/follow`) opens them instead of running it bare. `/model actor`, `/model planner` and `/model list` offer `manina`
  first when the account is signed in, and long model names are no longer cut in the menu.
- Commands typed quickly each answer under their own line, in the order typed. `/help`, `/model list` and `/auth`
  are set to the width of the terminal, and a question shown again after a `?` answer wraps instead of being cut.
  `/auth` shows the Manina account's balance, as `manina auth` does.
- A step's time is never cut off: a long step wraps inside its card, and on a narrow terminal its text is cut
  before the time. Notes no longer start three spaces in.
- The interface, the page, `manina run` and `manina history` say how a task ended in the same words (`done`,
  `needs you`, `step limit`, `stopped`, `error`); the interface and the page no longer point at `--max-steps`, which
  they do not have. When the phone could not do a step, what it says no longer tells you to run `manina screen`.
- The page hides `One line per action` once a task has started, and its `/help` leaves out `/login` and `/quit`,
  which do nothing in a browser.
- Connecting an iPhone is guided. With no phone ready on a Mac, `manina` shows the steps under the box, one line
  each with where (Mac or iPhone) and the exact menu path, and each ticks by itself when it is done; Esc hides
  them, `/connect` brings them back, `manina web` shows the same steps, and `manina iphone pair` prints them. It
  opens System Settings where Bluetooth or Accessibility for the terminal is missing (Accessibility lets the Mac's
  pairing prompt be clicked for you), says the same Wi-Fi and Always Show Menu where they matter, and after half a
  minute on one step says its most common cause. A phone turned away because its pointer did not show is let in
  again by `/connect` or `manina iphone pair` alone: no `forget` or `serve --stop` first.
- The line under the box follows the phone without a command typed: green `iPhone ready`, or in yellow what it
  lacks (`iPhone: not mirroring`, `iPhone: Bluetooth off`); it no longer shows a green dot for a phone that is not
  ready. `/phone` and the page's phone list show an iPhone's three checks (Bluetooth, keyboard & pointer, mirroring)
  with the one thing to do next, which says when the server started again and mirroring is to be chosen again.

### What a run says while it goes

- Each step says first what was done on the phone, in plain words (`tapped`, `swiped up`, `opened 抖音`,
  `typed "…"`, `waited`), then the plan line it was for, after `for:`. Before, `4 SWIPE_UP  点右侧"点赞"按钮` read as
  if it had tapped Like. The same in `manina`, `manina web` and `manina ask`.
- The times after each step (`before model 7158 ms, act 2261 ms`) are gone unless `MANINA_DEBUG` is set: a number
  in them was taken for the code to type.
- When a plan ends and the task goes on, it says `not done yet, next steps:` or `new plan:`, and its notes say what
  it is doing (`checking whether the goal is done`) without the names of its checks or errors such as
  `planner unavailable, carrying on: The operation was aborted.`
- `manina run` in a terminal says `working on step N…` after three seconds with nothing said, instead of staying
  silent until the step is done.
- The last line of a run gives its id (`run 1a2b3c4d`, for `manina history show`), and a run that was not done says
  what happened and what to do next on a second line: what is left for you on the phone, or a higher `--max-steps`.
  `max_steps` is said as `step limit`, and `needs` as `needs you`.
- Ctrl-C in `manina run` is taken as soon as the command starts: one pressed before the run is under way stops it
  once it is. It prints `stopping…` until the run ends, and when the stop cannot be sent it says so, with
  `manina stop --run ID` and `manina ask --run ID` for that run.
- A run that ended in error because the model gave no usable answer says so in words, with the step and
  `manina history show ID`, instead of `invalid_answer`.
- `? QUESTION` is offered while a run goes only when a chat model of your own can answer it; otherwise `?` alone,
  for how far it is. The error for a question nobody can answer no longer names an internal model.

### Commands

- `manina login` also works for accounts that sign in on the site with email or GitHub, not only Google or Apple.
- Long output piped to another program (`manina history --json | jq`) is no longer cut at 64 KB.
- A wrong value or option says which one: `--mode takes ask, auto or always, not "fast"`, `--max-steps takes a
  whole number`, `unknown option --x`, `iphone shot needs the FILE to write the picture to`. A mistyped command
  or iPhone command suggests the nearest (`unknown command "rnu": did you mean run?`), and `manina COMMAND --help`
  prints that command's usage and exits 0.
- An option given an empty value (`--phone=`, `--steps=`, or a script's empty `"$VAR"`) is refused, naming the
  option, and nothing is sent: before, `run --phone=` ran on the default phone and `--steps=` let the planner plan.
- `manina run --json` for a run that was not done prints `"status":"error"`, as its exit code 1 says, with the
  ending line as `error`, what ended it as `code`, and the run's own ending still in `data.status`. Any refusal
  from the server carries its code in `--json` (`"code":"no_phone"` for a phone that does not exist).

### Checking and looking back

- `manina doctor` speaks to you: each next step is what to do, with the same menu paths as the guided connect
  (`on the iPhone: Control Centre → Screen Mirroring → Manina`), and when all is well it says to run `manina` and
  type a goal. Not being signed in is a failure with `manina login` as the next step: no task runs without it.
  Signed in but offline, or with the account service down, it says the balance is unknown and to check the
  network; with nothing left, that no task can run and to top up at manina.ai/account. A
  phone a task is driving is shown as `busy`, with the task's id and goal and that `manina stop` ends it from any
  terminal, and doctor no longer fails for it; the message a busy phone gives elsewhere says `manina stop` too.
- `manina feedback ["what went wrong"]` tells the developers about a run, with no GitHub account and without
  signing in: it shows what goes (your words, the run as kept here, its lines of the server's log, a picture of its
  last screen, Manina's version, the OS and the phone's model) and sends it on Enter; `--show` prints all of it,
  `--no-screenshot` leaves the picture out, `manina feedback --delete ID` deletes it, `--github` opens a GitHub issue
  instead. A run that ends, done or not (not one you stopped), says how: `Wrong result? Tell the developers: manina
  feedback ID`; the interface has `/feedback` and `/feedback send`, and the page a link. A run's record now keeps
  where each tap went and what the run said while it went, and an id that names no run is said to be one.
- `manina iphone status` with a paired phone's mirroring off says why and what to do on the phone, as doctor does,
  instead of `off (waiting for 192.168.1.9)`.
- `manina history` and `/history` show times on this computer's clock and the start of each id, and a run that
  did not finish says how it ended (handed back, max steps, stopped, error) and why. `manina history show ID` tells
  the run in words (goal, when, plan, each step, how it ended); `--json` still gives the record as kept.

### Runs on an iPhone

- Chinese is typed where the keyboard's space bar says nothing (TikTok's comment field): pinyin was taken for
  English there and never found. A keyboard read as English is now asked, with two letters keyed and taken out.
  A keyboard with nothing to read on it (an app's own emoji keyboard) no longer ends the change of keyboard.
- An app is opened when the keyboard left up is Japanese (its name came out as kana), and one whose name is two
  words when the keyboard is pinyin ("App Store": the space took a pinyin candidate): both "may not be installed"
  before.
- A step that taps the keyboard's search, go or return key presses that key (the App Store's search: twelve taps
  on "Search" to the step limit; now 6 steps to the rating).
- A step that opens an app is not taken for a guess: "open Notes" from the calculator, at a low confidence twice,
  ended the run with the sum done and the note not begun.
- Candidates of one character read as one word ("折者这着遮") are told apart, so the first is taken.
- A time on a wheel (an alarm, a reminder) is set: the plan taps the time in the wheel's middle row, which brings up
  a number pad, and types it as four digits. Before, it swiped the columns, which a swipe at the middle of the
  screen does not turn (a reminder's time, 30 steps to no end).
- An app the phone's search lists only by its contents (Reminders: a reminder as the Top Hit, then "Reminders ·
  Search in App") is opened through that, and its search closed again. Before, it was said not to be installed.
- A task that takes something from one app into another ("read the iOS version in Settings and write it in a
  note") types the value itself: before the first app is left, the planner looks at its screen and writes the value
  into the steps that follow. Before, the note got a description ("Tokyo weather tomorrow") or a made-up number.
- The check at the end of a run is shown as `checked if done`, not at times as a nameless `tapped`.
- A plan that is only keys ("1", "2", "×", "3", "4", "=") is done line by line: left to the model, it tapped "×"
  before the "2" and the sum was entered twice over (17 steps for 12 × 34, now 8).
- A plan with no line that opens the app the goal begins with gets that line first (a swipe meant for the first
  video was made on the Home Screen, and the like landed on the wrong one).
- A swipe that is a guess is checked by the planner before it is made, not after three of them.
- "Swipe through five videos and like the third": a plan whose swipe lines repeat is done line by line, one swipe
  each, as a plan of keys is. Left to the model, which sees no difference between one video and the next, it liked
  the third, the fifth and the sixth and ended done.
- An app whose search results came in late is no longer said to be missing: they are read again before giving up.
- The look at what an app shows right after it is opened is made for every plan, not only one of keys: an app left
  on an inner page is backed out of first (Settings inside General > About, asked for Battery: 5 to 12 steps, where
  it swiped about the wrong page before).
- A run of Chinese whose first character no candidate begins with is no longer given up on (折得真漂亮: the bar
  offered 这得真漂亮): that character is keyed by itself and taken, then the rest.
- A step the phone could not do (text not typed, an app not opened) is said first and as not done (`9 could not
  type "…"`), then why, then any new plan. Before, the reason and the new plan came first and `9 typed "…"` after
  them. A step for nothing in the plan no longer shows `for: Something the plan does not cover.`
- Chinese is typed on a phone with three keyboards or more (a Japanese one, the emoji one): the change to pinyin
  went back and forth between the two last used and gave up, and the emoji keyboard, whose key back says "拼音",
  was taken for the pinyin one (on the real phone, WeChat got the letters "huiguice" and an emoji).
- A task that asks for something to be found out ("how many followers do I have", "what is its rating") ends with
  the answer, under the `done` line and as `text` with `--json`: the planner that checks the screen says it with
  its DONE. Before, such a run ended `done` and said nothing.
- "Open Settings" no longer ends as `no app named "Settings"` about every second time: the heading "Top Hit" of
  the phone's search is read as two words, and the app under it was not recognised.
- Three swipes in a row that are guesses make the planner look at the screen and say which way to go. Before, the
  run swiped past the row it looked for and on, to the step limit.
- An app that opens on a page it was left on (Settings inside General, when the task starts from its first page):
  the look at what the app holds from before now also writes the steps that leave that page first. Before, the
  plan written for the first page was followed on the wrong one (15 swipes without reaching Battery).
- An app the phone does not have, or text with characters its keyboard cannot type, ends the run there: no other
  plan is written (one had opened another app in its place and ended done).
- A step that presses a key of the keyboard (a new line, the field's search or send key, delete) is carried out.
  Manina's model answers such a step with `KEY`, which this program did not know: the run ended at once as an
  error, "the model's answer could not be read" (on the real phone, adding a line to a note, twice, at step 0).
- An app opened just now is not opened again and again when it shows a page it was left on (on the real phone,
  TikTok on its photo picker was opened six times, to the step limit): the planner is told it is open and writes
  the way on from that page.
- Opening an app taps the app itself in Spotlight's results, read off them (its row under "Apps", or the Top Hit
  shown as a tile), and never the one under "Settings": the app's page in Settings has the same name and icon, and
  was opened instead.
- Opening an app no longer ends in the app switcher with "Spotlight did not come up". After an app opened from
  Spotlight, iOS 26 comes back to Spotlight when going home, and the swipe meant for a text field of an app was
  made on it. Escape is tried first now.
- A permission alert of iOS (Allow / Don't Allow), which the pointer cannot answer, ends the run as `needs you` with
  the alert's question after two taps, in place of seven taps and "the screen does not change".
- A step where the planner was asked in place of acting is recorded as `CHECK`, not as the tap or swipe that was
  not made. A step handed back because the phone could not type or open keeps the phone's reason in the run's last
  line (before: only `type "…"`). Too many asks of the model that acts (429) no longer reads as the planner being out
  for the day.
- The end of a plan done in order, from which a long task goes on, is no longer a step of the run: it showed as a
  `DONE` step each time and counted toward `--max-steps` (a sum of twenty numbers ran out at 60).
- When the planner writes a plan again (the run is stuck, or a check found the goal not done), it is told the last
  fifteen actions with the step each was for, and the plans that did not work, not to write them again. Before, it
  saw five bare actions and wrote the same plan again: a setting that is inside a post was looked for three times in
  the post's "..." menu in the list, until the run was handed back.
- Chinese is typed in apps whose keyboard does not say it is pinyin (a comment field with its own send key): the
  keyboard is told by its bar of Chinese words, and the bar is found when the top row of keys is read as words.
  Before, a comment in Chinese ended with "the keyboard could not be brought to Simplified Pinyin".
- Opening an app from a text field of an app that plays video no longer types the app's name into that field (it
  was sent as a comment once): the keyboard still up with no Home Screen read means the app was not left, and the
  swipe home is made before anything is typed.
- An answer of the model that cannot be read is asked for once more, and the run says what was wrong with it.
- What an app holds from before is not cleared by default: the planner keeps it when the goal goes on from it, and
  clears it only when it has nothing to do with the goal and would change the result.
- An app that is not on the iPhone is said to be missing, and the run stops there. Before, Return was pressed in the
  phone's search, which opened a web search in Safari, and the task went on in the web page and could end as done.
- A run that taps one place again and again, or stays on one step of the plan, is stopped: before the fifth tap in a
  row at one place for one step, and before the ninth action in a row for one step, the planner looks at the screen,
  and the run ends or is handed back when that does not help. Before, a menu button was tapped 55 times and a page
  with nothing below was swiped 45 times, until `--max-steps`.
- A plan with the same step twice (the keys of a sum on a calculator) is done in order, one step at a time, and a
  task longer than one plan goes on from where the plan ended. Before, the actor chose among steps it could not tell
  apart: a sum of twenty numbers tapped "3" and "2" in turn until `--max-steps`.
  Once the app is open, the planner looks at it and clears what it holds from before: a sum entered on top of one
  left unfinished ended as done with the wrong number.
- A run that keeps going back to steps of the plan it has done is stopped at the second time: the planner looks at
  the screen and writes what is left, and with no check left the run ends as `needs`, stuck.

## 0.2.2 · 2026-12-07

### Install

- The one-line installer is now `curl -fsSL https://manina.ai/install.sh | sh`: the same `install.sh`, from `main`.

### Several iPhones

- An iPhone can be named when it pairs and renamed later. With no iPhone paired yet, `manina iphone pair kitchen`
  pairs it as `iphone:kitchen` (it mirrors to **Manina**, as the first one always did); with no name it is `main`, as
  before, and an iphone.json from before keeps its phone as `main`. `manina iphone rename OLD NEW` renames any of
  them, the first one too: its pairing, address, pointer travel, ways and remembered devices go with it, and it
  keeps the receiver it mirrors to (`manina iphone status` names it when it is not "Manina NEW"), so nothing is
  chosen again on the phone and mirroring goes on. A name taken by another phone, or by the receiver a renamed one
  kept, `any` and `all` are refused, and so is a rename while a run or a command has the phone.
- Opening an app on an iPhone clears what Spotlight kept from the last search before typing the name: on iOS 16 a
  second open of the same app typed it twice and searched the web instead.
- One Mac can hold several iPhones, each with a name, each used on its own and at the same time as the others:
  `manina iphone pair work` pairs a second iPhone called `work`, which mirrors to its own receiver
  (**Screen Mirroring > Manina work**), and `--phone iphone:work` uses it (`run`, `screen`, `tap` and the rest,
  `iphone shot`, `iphone input`, `doctor`). A run or a command on one iPhone does not wait for one on another. All
  share this Mac's one Bluetooth keyboard and pointer, and each report goes to its own phone. With several paired,
  `--phone iphone` is refused and names them; `manina iphone status` shows each, `manina devices` lists each as
  `iphone:NAME`, and `manina iphone forget NAME` forgets one. One iPhone pairs at a time. With one iPhone nothing
  changes: it is still `--phone iphone` and **Manina**, and iphone.json keeps the shape an older Manina reads.
  After a second iPhone is added, an older Manina still drives the first one and leaves the others alone. Four
  iPhones at most on one Mac. Tried with an iPhone 15 Pro Max (iOS 26) and an iPhone X (iOS 16.7): each report
  reached only its phone, and two runs at once with `--phone iphone:any` took one each and both ended `done`.
  A picture on one phone's receiver that comes from another of them (chosen under the wrong name) is not taken
  for that phone's and never costs it its pairing: `manina iphone status` and `manina doctor` say which name to
  choose. Each iPhone has its own pointer travel, which Manina measures on it by itself before the first command
  there that moves the pointer, never for one that only looks (only the pointer moves; nothing is saved from a moving or covered screen, and it tries again later), and
  measures again when the first aim keeps landing far off. `manina iphone pointer` shows where each iPhone's
  numbers come from; `manina iphone pointer NAME measure` measures now, `NAME X0 WIDTH HEIGHT` sets them by hand
  (before what is measured; `MANINA_POINTER_WORK="x0 width height"` for `iphone:work` before both), and `default`
  goes back to measuring; swipes follow it. A forgotten iPhone leaves Screen
  Mirroring at once and its Bluetooth device is never taken as another iPhone's; a name nothing paired as is let
  go when its three minutes end. `manina runs` and `manina history` show which iPhone, by its name here (never
  sent to the account). A Bluetooth helper from before this drives one iPhone as before, and with more says to
  build it again.
- `manina iphone pair` on an iPhone that is already paired and working no longer costs it its pairing: the
  device it has keeps its place while it listens, mirroring from its own address is not cut off, and the pointer
  check during pairing looks only at a device that is new, twice before turning it away, and waits for any task or
  command on the phone. The phone's own device is checked at its first use, and is never turned away by a check:
  a device that pairs again is kept beside it until its pointer is seen, and only that one can be turned away (also
  after the window closed or the server restarted). Pairing again, forgetting and renaming an iPhone that a run or a
  command is using are refused, naming the run. Before, a check after a server
  restart with the Screen Mirroring list still open on the iPhone took its pairing away; now the command says the
  pointer was hidden, what it saw and what to close, and the pairing stays. The check also finds the pointer
  anywhere on the picture, so another model's pointer travel no longer fails it.
- A Manina server of the same version from before several iPhones is replaced like one of another version; while
  its task goes on it is used, and a command that names an iPhone is refused instead of reaching its one phone.
- `manina run "GOAL" --phone iphone:any` runs on the first paired iPhone, in the order they were paired, that is
  connected, mirroring and not busy, and says which: `iphone:work · iPhone (…) · GOAL` when it starts, `… · on
  iphone:work` when it ends, and `chosen` in `--json`. Two runs asking at the same moment never get the same phone.
  When none is free it is refused at once with what each is doing (running "…", in use by a command, not
  mirroring); nothing waits. `intents run --phone iphone:any` and an intent saved with `--platform iphone:any` take
  it the same way. The direct commands (`screen`, `tap`, `wait` and the rest) and `find` refuse it: a place on the
  screen belongs to one phone. `doctor --phone iphone:any` checks every iPhone. `any` and `all` can no longer name an
  iPhone.
- The phone skill says how to test with two phones (a message, an invitation or a call from one to the other): one
  command per phone, `wait` on the second for what should arrive, a place on one phone's picture never used on the
  other, and a banner caught as it shows or found afterwards.

### Android

- Android phones work, tried on a Redmi Note 11 (Android 13), a Mi Note (Android 6) and the emulator. On a Mac the
  screen comes as a video stream from scrcpy's server, run on the phone through adb and decoded by the helper:
  a frame takes about 40 ms where a screenshot took 400 to 1400 ms on the Note 11 and about 3 s on the Mi Note.
  Without the helper (Windows, Linux) or with `MANINA_ANDROID_STREAM=0` it is screenshots, as before.
- Where the phone lets adb's shell use `/dev/uhid`, taps, swipes, Back and Home come from a touch screen and keys
  of the phone's own, timed like a finger's, instead of injected events.
- Text in any language is pasted on Android 7 and later, and the clipboard put back; ADBKeyBoard is needed only on
  Android 6 and earlier, and typing through it takes one adb round trip instead of five.
- Apps are opened by package or by the name the phone shows; a step waits for the screen to settle instead of a
  fixed pause.
- `manina android` says whether the phone takes input, video or screenshots and how taps arrive; `manina android
  pair` and `connect` set up Wi-Fi. `manina doctor` checks the same, and says how to allow input on Xiaomi phones
  (USB debugging (Security settings)).
- `screen --text`, `tap --text` and `wait` read an Android phone's text from its accessibility tree where there is
  no helper to read the picture.

### iOS Simulator

- A booted iOS Simulator on a Mac is a phone: `--phone simulator[:UDID]`, listed by `manina devices`. Touches,
  Home and keys go through the helper's new `sim` command; no Simulator window is needed.

## 0.2.1 · 2026-12-07

Manina becomes a plugin that lets Claude Code and Codex use an iPhone from a Mac, with a one-line installer and
`manina update`.

### Install and update

- A one-line installer for macOS and Linux, with no Node.js or npm: `curl -fsSL
  https://raw.githubusercontent.com/Manina-AI/manina/main/install.sh | sh` puts the newest release (or
  `MANINA_VERSION`) in `~/.manina`, checked against the release's `SHA256SUMS`, and links `~/.local/bin/manina`.
- `manina update [VERSION]` brings an installer's install to the newest release (or VERSION): fetched, checked and
  tried beside the version in use before it replaces it, so a failure leaves that version as it was; it keeps the
  one before, and updates the phone skill it installed. `--check` only says which release is the newest.
- About once a day, after a command in a terminal, a line says when a newer release is out; GitHub is asked with
  nothing about you. Off with `MANINA_NO_UPDATE_CHECK=1`, in CI and with `--json`.
- A command no longer ends a task going on in a server of another version: it uses that server, says so on stderr,
  and the first command that finds no task in it replaces it. A server from before 0.2.1 cannot say it is busy, so
  update from 0.2.0 or a 0.2.1 prerelease when no task is running.
- The npm package is a launcher that fetches its version's archive from the GitHub release and checks it against
  `SHA256SUMS`; it no longer lists the 0.2.0 platform packages.

### Coding agents use the phone

- `manina skill install [claude] [codex]` puts the phone skill where Claude Code and Codex read skills (following
  `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, or `--to DIR`); `manina skill uninstall` removes only what it wrote.
- Direct commands for whoever decides each step (a coding agent, a script, you): `screen [--text]`, `tap X Y`,
  `tap --text "LABEL"`, `press`, `drag` (iPhone), `swipe`, `back`, `home`, `type` and `wait "TEXT" [--gone]`. No
  model is asked and nothing goes into the history.
- `manina doctor` checks the server, Bluetooth, mirroring, reading the screen's text and the account, and gives the
  next step for each failure, including an iPhone turned away because its pointer could not be seen.
- The skill has the agent plan one specific goal per `manina run`, split bigger tasks, and look at the screen
  instead of repeating a goal that did not end `done`.

### Commands

- `manina login` signs in to the Manina account straight away; `manina login --other` lists the other providers.
  `manina login` and `manina logout` replace `manina auth login` and `manina auth logout`; `manina auth` still says
  what is connected.
- `manina model` chooses the actor and the planner (asking in a terminal, or `manina model actor NAME`), and
  `manina model list` lists the models; it replaces `manina auth use` and `manina models`.
- `manina` with no command, in a terminal, opens an interface to stay in: type a goal, follow and change the task,
  answer its questions, and reach phones, models, intents and history with `/` commands.
- `manina web` opens the same in a browser, with the iPhone's screen beside the task. It replaces the desktop app.
- `manina send "MESSAGE"` changes a running task, `manina ask ["QUESTION"]` says how far it is or answers about it,
  `manina stop [--run ID]` stops it from any terminal, and `manina runs` lists the tasks going on.
- `manina mode ask|auto|always` (or `--mode`) sets how much a run does without asking; `--yes` is `--mode always`.
- `manina login openai-codex` signs in with a ChatGPT account and uses that plan's Codex allowance.
- The provider `openai` is listed as "OpenAI API key", beside "OpenAI Codex" (the ChatGPT plan).
- The providers offered for models of your own are a list Manina chooses, and a model that looks at a screen can be
  added in `manina.json` as the actor.
- `manina history` starts each run with the start of its id, which `manina history show` takes.
- An unknown command is refused at once, without starting the server first.
- In a terminal, only errors are red; `manina doctor` colors each check's mark. `NO_COLOR` and `TERM=dumb` turn
  colors off.
- `--phone android:IP:PORT` picks an Android phone reached over Wi-Fi.

### Runs

- Steps that pay or buy always ask, in `ask` and `auto` alike. In `auto`, a step that sends, publishes or deletes is
  done unasked only when the goal asks for it in so many words; a goal that only reads or looks asks.
- A question before a step that publishes, sends, pays or deletes shows a four-digit code, and the step is done only
  when that code is typed. Other questions take only `y`, `n` or Enter.
- On an iPhone, when the actor says the goal is done, a planner that sees the screen checks it, also with your own
  `--steps`; when no check confirms it, `ask` asks you whether the goal is done. Going back and forth has the
  planner check the screen, and two taps that change nothing lead to Back, a new plan, then a question.
- A run that does nothing on the phone for five steps on a screen that stays the same ends as `needs` (stuck).
- A message sent while a run's question waits is taken up once the question is answered; on an iPhone, one sent
  while the last step or the first plan is decided is no longer lost.
- With the Manina account, a busy model (502, 503 or 504) is asked again up to three times while the screen stays
  the same, instead of ending the run as `error`; each try can be charged as an actor call.
- `--steps` can type: a line such as `type: TEXT` or `输入：TEXT` gives the text to type.
- A goal is at most 1,000 characters, checked everywhere it is given.
- A run's record counts its model calls under `calls`.
- `--max-steps` takes digits only, and `manina intents add` refuses two schedules at once and `--platform` values
  other than `any`, `android[:SERIAL]` and `iphone`.
- A saved intent's schedule must be complete; one that is not is listed as "Incomplete schedule" and never runs.
- A Manina account request that refreshes the sign-in counts that in its time limit, and one that runs out of time
  says "Manina did not answer in time".

### iPhone

- Typing no longer drops characters it cannot type and reports success: it types nothing and names them. The last
  English letter before Chinese is no longer lost.
- The keyboard and pointer reconnect by themselves when the server starts, go only to the phone that mirrors, and
  out-of-date pairing keys are removed; a phone that forgot the Mac can pair again.
- Pairing recommends turning AssistiveTouch's **Always Show Menu** off, so its button cannot cover a control.
- With the phone on a cable, Manina is listed under Screen Mirroring on a network that filters Bonjour.
- After an upgrade, the background server that ran schedules starts again with schedules on.
- `manina iphone shot FILE` creates the file readable only by you.

### Server and privacy

- The server refuses requests that name this computer other than `127.0.0.1` or `localhost`, and answers what the
  person can fix (phone busy, no model, no phone) with 409 and a code.
- `POST /runs/:id/stop` says whether the run was stopped, and `GET /account` signed out is a 409 `signed_out`.
- Anonymous usage stats (PostHog) from release builds: numbers and words from a fixed list, never goals, screens,
  apps or what was typed. The notice is shown before anything is sent; `manina telemetry off` or `DO_NOT_TRACK=1`
  stops them.

### Licence and source

- **Licence**: Business Source License 1.1, which becomes Apache-2.0 four years after each version is first
  published under it. The AirPlay receiver stays GPL-3.0. Version 0.2.0 and the 0.2.1-rc.1 through 0.2.1-rc.4 tags
  keep their MIT licence.
- The Mac archives carry the AirPlay receiver's source and how to build it (`native/receiver-source/`,
  `native/SOURCE.receiver`), and the release's page has that source with UxPlay's. The receiver is no longer built
  for the building CPU only, so the Intel Mac one runs on older Intel Macs.

## 0.2.0 · 2026-12-01

Manina rewritten in TypeScript, with a server on this computer that holds the phone, and an iPhone driven from a Mac
with no extra hardware.

- **iPhone from a Mac.** The phone mirrors its screen over AirPlay and the Mac is its Bluetooth keyboard and pointer:
  `manina iphone pair`, `status`, `shot`, `input`, `forget`, and `--phone iphone`. Taps correct their aim from the
  mirrored picture; apps open through Spotlight; text is typed in English and, through the pinyin keyboard, in Chinese.
  It replaces the iPhone support of 0.1 and its `manina iphone` commands.
- **Providers.** `manina auth login` connects Manina (the browser sign-in), TypeSafe (Jev), or
  any provider pi-ai knows with an API key, or an API of your own; a model is named `provider/model`
  (`manina models`, `manina auth use --actor ... --planner ...`). `auth list`, `auth logout` and `auth use` replace
  `login`, `logout` and `whoami`. Without a Manina account, runs and intents stay on this computer.
- **A server.** Commands are clients of a server on `127.0.0.1` that they start when needed (`manina serve`). A run goes
  on when its terminal closes, and its events are a stream any client can follow.
- **Schedules** are run by the server: `manina schedule install` keeps it running from login and replaces the service
  0.1 installed.
- The account 0.1 kept in `session.json` is still signed in.
- Builds: macOS and Linux (arm64, x64), and Windows (x64, Android phones).
- npm: `manina` holds the launcher; each platform's program is its own package (`manina-<os>-<arch>`), installed only
  where it runs.

## 0.1.0 · 2026-11-29 (not released yet)

First release of the Manina CLI, against the live manina.ai account.

- `manina login` signs in from the browser (manina.ai/cli/login) and keeps the session on this computer; `logout`, `whoami`
  (balance and free credit).
- `manina run "GOAL"` runs a task on an Android phone (adb) or an iPhone (ESP32 Agent board): the planner writes the
  steps, Manina picks each action from the screen. Billed to the account like the web Playground.
- `manina find "WHAT" [--tap]`: one Locate call on the current screen.
- Intents shared with manina.ai/app (`manina intents`), background schedules (`manina schedule install`, launchd /
  systemd), local history; every run is also listed in /account History.
- `manina iphone ...`: the esp32agent commands (pair, screenshot, ...), except `upgrade`.
- When the planner is out for the day or the wallet can't pay for it, the run carries on with the goal as its one step
  and stops asking the planner.
- `--yes` only goes ahead with steps the model is unsure of; a step only a person can do replans once from the
  screen, then ends as "needs" (it used to carry on as if the person had done it).
- Install: `npm i -g manina`.
- Builds: macOS (arm64, x86_64) and Linux (x86_64, arm64). No Windows build yet.

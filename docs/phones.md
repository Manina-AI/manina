# Phones and computers

Manina drives a phone from a computer. There are two kinds of phone and two computers that matter, so
four routes:

| Route | State | What is left |
|---|---|---|
| Mac → iPhone | Works. Tried on an iPhone 15 Pro Max. | — |
| Mac → several iPhones at once | Works. Tried on an iPhone 15 Pro Max (iOS 26) and an iPhone X (iOS 16.7) together. | [Details](#several-iphones-from-one-mac) |
| Mac → Android | Works. Tried on a Redmi Note 11 (Android 13), a Mi Note (Android 6) and the Android emulator. | — |
| Windows → Android | Works. The same code; the screen comes as the video stream, decoded by the Windows helper's `video` (Media Foundation). | [How](#1-android-from-windows) |
| Windows → iPhone | Works. Tried on Windows 11 (x64) with the PC's built-in Bluetooth. | [How it was built](#2-iphone-from-windows) |
| Windows → several iPhones at once | Works, the same way as from a Mac. Tried on Windows 11 (x64) with an iPhone 15 and an iPhone 13 Pro together: two runs at once, one phone each, both ended `done`. Each phone mirrors to its own receiver (**Manina** for the first, **Manina NAME** for the others; `manina iphone pair NAME` and `manina iphone status` say which). | [Details](#several-iphones-from-one-mac) |

An **iOS Simulator** on a Mac is a fifth, smaller route (`--phone simulator`): for trying Manina without a phone.
Linux drives Android with the same code, with screenshots (no helper there to decode the stream); not tried. An
iPhone from Linux is the Windows plan with BlueZ in place of WinRT; nobody has asked for it.

## How the code is laid out for this

The four routes are **not** four implementations. A phone is one `Device`
(`packages/core/src/device/types.ts`): a picture of the screen, and tap, press, swipe, back, home, type, open, plus an optional drag and a tap that clicks only once the pointer is seen on its place on iPhone (an
iPhone also counts how often its pointer's aim was corrected, for the usage stats). The run loop, the server and the
command line know nothing else about a phone.

```
packages/core/src/device/
  types.ts        Device: what every phone does
  view.ts         the screen for whoever looks at it themselves (`manina screen`, `tap`, ...): the picture
                  shown, places on it as places on the frame, and the text on it (`ocr`, which the iPhone's
                  typing reads the keyboard with too)
  android.ts      an Android phone, through adb: the video stream when there is one, screenshots when not
  android/
    scrcpy.ts     scrcpy's server on the phone (native/android): its video socket and control messages
    touch.ts      the phone's own touch screen (UHID) and gestures timed like a finger's
    texts.ts      the screen's text from the phone's accessibility tree, where no helper reads the picture
  simulator.ts    an iOS Simulator: simctl for the screen, the helper's `sim` for touches and keys
  iphone/
    phone.ts      the iPhone as a Device: pointing, typing (English and pinyin), opening apps, checking that
                  the keyboard reaches the phone that mirrors
    hid.ts        keyboard and pointer reports
    pinyin.ts     which keys make which characters, and reading the candidate bar
    pointing.ts   finding the pointer on the mirrored picture
    ways.ts       what iOS does its own way that a planner is told (Device.ways)
    radio.ts      ┐
    video.ts      ├ talk to the native programs through pipes (docs/native-programs.md)
    airplay.ts    ┘
    host.ts       Host: the few things that differ by computer, and which computer this is
    macos.ts      the Mac's Host
    windows.ts    the Windows PC's Host
native/
  airplay/        C: the AirPlay receiver, from UxPlay. Portable source; built for macOS and Windows.
  android/        scrcpy-server, run on an Android phone through adb (Apache-2.0; README says which and why)
  macos/          Swift: the Mac's helper (Bluetooth keyboard and pointer, video decoding, text recognition,
                  a simulator's input)
  windows/        C#: the Windows helper, manina-helper.exe (Bluetooth keyboard and pointer, video decoding,
                  Windows OCR)
  build.sh        builds both for a Mac
apps/server/src/phones.ts   which phones this server reaches, and which one a run gets
```

The rules that keep it this way:

1. **Nothing about a computer in `android.ts`.** It runs `adb`, and `adb` is the same everywhere. The one thing
   it borrows is the host's video decoder (the helper's `video`, as the iPhone's mirroring uses): where there is
   none, the phone gives screenshots instead.
2. **Nothing about a computer in `device/iphone/` outside `host.ts` and the per-system files** (`macos.ts`,
   `windows.ts`). If
   `phone.ts` needs something that differs by computer, it becomes a member of `Host`.
3. **No `process.platform` to decide about phones anywhere else.** The server asks `iphoneHost()`: it is
   undefined where an iPhone cannot be driven.
4. **A native program is replaced, not branched.** Another operating system gets its own program that speaks the
   same pipes; the TypeScript above it does not change.
5. **The run loop never asks which phone it drives.** `packages/core/src/run.ts` has no `device.source` and no
   "on an iPhone": the checks against the goal, the look into an app just opened, the handling of repeats, plans
   done in order and the Home Screen first are one logic for every phone. What a phone cannot do, or does its own
   way, is a member of `Device` that the loop asks for by what it does (`pressKey`, `settle`, `change`, `blocked`, `locked`,
   `tapConfirmed`), or is inside that phone's own `open`, `back` or `home`. What a planner has to be told about a
   phone (an iPhone's time wheel is set by typing, not by swiping) is that phone's `ways`: the loop passes it on with
   each check and does not read it. A fix found on one phone is then a fix
   on all of them, and is tried on both an iPhone and an Android phone before it is merged. (Until 2026-12-10 most
   of this was for an iPhone only: on a real Android phone a run swiped an alarm's wheel to the step limit and saved
   wrong alarms, with nothing checking.)

So a new route costs: for Android, nothing; for an iPhone from another system, its native programs, one file
beside `macos.ts`, and one line in `HOSTS` in `host.ts`.

## Home and back on an iPhone

A pointer cannot press the Home button, and gestures from a screen edge depend on the iOS version. What `home` and
`back` do (`home`, `goBack` in `phone.ts`): each way in turn until the mirrored picture changes (more than 3% of a
thumbnail: the pointer and the AssistiveTouch button lighting up are about 1%), and the way that worked is kept per
phone (`ways` in iphone.json) and tried first next time. Nothing changed: `NoEffectError` (`no_effect`), which a
direct command reports instead of ok and a run hands back; a `home` that changed nothing on the Home Screen (its
Search button read above the Dock), or on a phone where the Home key was seen to work before, is not a failure.

- `home`: the consumer key Menu (usage 0x40, `consumer 64` in `manina iphone input`), then the flick up from the
  home bar. *Tried* 2026-12-07 on an iPhone 15 Pro Max (iOS 26.7.3) and an iPhone X (iOS 16.7.16): the key goes
  home from an app on both and closes Spotlight with its keyboard up; on the Home Screen it does nothing. Did
  nothing: AC Home (0x223), AC Back (0x224), the pointer's buttons 2 to 5 (iOS 26 only), Cmd+H (iOS 16). The flick
  works on iOS 26 only; on iOS 16 no gesture from a screen edge does anything from the pointer, whatever its shape.
  The AssistiveTouch menu's Home also works on iOS 16 when its button shows; not used.
- `back`: the swipe from the left edge (iOS 26), then a tap on the back button read at the top left (below the
  status bar, whose "◀ App" goes to another app), only when it looks like one: text that begins with a chevron, Back
  or 返回, or a word with a chevron drawn left of it (`chevronLeft`), never "New" or "Edit"; then Cmd+[ (*tried*: goes back in Settings on both; other apps
  not tried). A run's own `locate` finds an arrow first, as before.
- `open` types the app's name in the language the Home Screen is in when Manina knows it in both (`IOS_APPS`): on
  the English iPhone X, Spotlight did not find 设置 from "shezhi" and offered a Siri shortcut first. When Cmd+Space
  brings no Spotlight up within 0.6 s, it is pressed again, up to three times, then the Home Screen's Search button
  is tapped. *Tried* on the iOS 26 13 Pro: just after Home closed Spotlight, Cmd+Space did nothing for about 1.3 s,
  every time, and the next one opened it; it never closes Spotlight, and typing on the Home Screen does not open it.
  A screen read as neither the Home Screen nor Spotlight right after the run's Home, and seen moving, is looked at
  again once it stands still, so Spotlight coming back is not closed by another Home. Nothing is typed before the focus is seen
  (`focusSeen`): Spotlight up with its keyboard (after Cmd+Space or the Search button on the Home Screen, any keyboard
  up: Spotlight that came back with the last search kept in its field shows that search's results, not suggestions),
  or for `type` a keyboard up, read on the screen, and a picture taken
  right after shows the same screen; one that changed is read again, and with no focus seen nothing is typed (`open`:
  Home and Spotlight again; `type`: `no_focus`). Before typing it clears the field with Cmd+A and Backspace
  (*tried* on the iPhone X): iOS 16 keeps the last query when Spotlight comes up again soon after, so a second
  `open Calculator` typed "CalculatorCalculator", found no app, and Return searched the web.

## The plan

In the order it should be done. Each step says how to know it is finished.

### 1. Android, from Windows

How an Android phone is driven, on any computer:

- **Screen.** scrcpy's server (`native/android`) is pushed to the phone and started with `app_process`; its H.264
  stream comes back over an `adb forward` and is decoded by the helper's `video`. A frame then takes about 40 ms
  where `screencap` took 400 to 1400 ms (Redmi Note 11, the same task four times, ABBA). Without a decoder, or
  with `MANINA_ANDROID_STREAM=0`, it is `screencap`. A look is always a picture taken after the last action sent and
  after the run started, by its PTS put on this computer's clock (*tried*: on our Mi Note, a run started 3 s after
  another was given that one's last page, from before the Home key, and was taken as done). The Mi Note repeats its
  picture 10 times a second while the screen stands still, so a newer one comes by itself; when none comes in 0.3 s,
  the stream is asked for a keyframe (scrcpy's reset video message; asked at once, the Mi Note's encoder stopped now
  and then). A stream that gives no picture in 3 s, or none when asked in 1.5 s, is let go and `screencap`
  used for a minute (*tried*: our Mi Note's video encoder got stuck after days up, even its own `screenrecord` hung,
  and every look took 3.9 s; now 0.8 s, and a restart of the phone brought the stream back).
- **Touches.** Where `/dev/uhid` is writable by adb's shell (the Note 11 and the emulator; not the Mi Note), the phone gets a touch screen and a
  Home/Back key device of its own, through scrcpy's UHID messages: taps arrive from a touch screen, like a
  finger's, with no injected events. Otherwise scrcpy injects them; without a stream, `input`. Enter, Backspace and
  Recents are injected over the stream on every phone (that device has only Home and Back); without one, `input keyevent`.
  The touch screen is made, and the phone asked whether it refuses input, while the stream's first picture is given:
  a look does not wait for them, every action does.
- **Gone a moment.** A phone adb had ready in the last minute that it no longer lists, or lists offline (a cable
  plugged out and in again, adb listing its phones again), is waited for up to 8 s (`adb wait-for-device`), as an
  iPhone's dropped link is; an adb command that failed for it is then given again once, since it never reached the
  phone. Not back in 8 s, it is said to be lost and to be plugged in again (*tried*: on our Mi Note, `adb reconnect`
  left it out of adb's list for good while it stayed on USB).
- **Text.** With ADBKeyBoard on the phone, through it: it is made the keyboard for that moment only when another
  is in use (read with `dumpsys`, 0.1 s, where `settings` takes a second on Android 6), and enabled only if it cannot
  be chosen as it is. ASCII then goes as keys over the stream, which ADBKeyBoard passes on; anything else is pasted
  (Android 7+) or broadcast. The phone's own keyboard is put back afterwards without the step waiting for it, before
  the next text or when the phone is let go (*tried* on the Mi Note with Sogou, whose candidate bar kept letters sent
  as keys and left the field empty: a text takes 1.7 s there with Sogou in use, 0.17 s with ADBKeyBoard in use). Without it, ASCII goes
  through scrcpy's text message unless the keyboard is one that composes (Sogou, Baidu, Gboard, ...); anything else,
  or anything with such a keyboard, is pasted (Android 7+) and the clipboard put back (*read*, not tried with a
  pinyin keyboard on Android 7+). Android 6 and earlier without ADBKeyBoard type ASCII only, and refuse to with such
  a keyboard.
- **Refused input.** MIUI refuses injected input until Developer options > USB debugging (Security settings) is on;
  `manina android` and `manina doctor` say so.
- **Wi-Fi.** `manina android pair HOST:PORT CODE` (Android 11+, Wireless debugging), then `manina android connect
  HOST:PORT`; Android 10 and earlier: `adb tcpip 5555` over a cable once, then `connect`.

On Windows, the helper's `video` is Media Foundation's H.264 decoder (`native/windows/Video.cs`), so the stream
works there as on a Mac.

### 2. iPhone, from Windows

Same method as the Mac: the phone mirrors its screen to the computer over AirPlay, and the computer is its
Bluetooth keyboard and pointer. All of `device/iphone/` is reused. What is new is in `native/` and one file.

**Done:** `native/windows/` (`manina-helper.exe`: `radio`, `video`, `ocr`), the receiver built for Windows, and
`windows.ts`, shipped in the Windows release; tried on Windows 11 (x64) with the PC's built-in Bluetooth. The plan
below is kept as it was written, for its reasons; its boxes were not ticked one by one.

Everything below marked **read** comes from documentation and other projects' source, not from a Windows
computer. The first job on a Windows computer is to turn each into **tried** or strike it out.

#### 2a. Find out whether it can work at all (before writing anything to keep)

- [ ] **Bluetooth.** *Read:* Windows used to refuse an app that published the HID service (`0x1812`); Microsoft's
      list of reserved services no longer names it, and `windows-ipad-control` publishes it with
      `GattServiceProvider.CreateAsync` on Windows 11 build 26200 and pairs with an iPad. Build that project,
      pair an **iPhone** with it, and move its pointer. Record the Windows build, and whether the adapter says
      `IsPeripheralRoleSupported`. If an iPhone will not pair where an iPad does, stop and go to
      [the fallbacks](#if-2a-fails).
- [ ] **AirPlay.** *Read:* UxPlay builds on Windows under MSYS2 (UCRT64), and from 1.74 answers mDNS itself, so
      Apple's Bonjour is not needed. Build stock `uxplay.exe`, let it through the firewall on a Private network,
      and mirror the iPhone to it.
- [ ] **Both at once**, the phone mirroring while it listens to the keyboard: the Mac needed a check that the
      two are the same phone (`verify` in `phone.ts`); expect the same.

#### 2b. The Windows helper: `native/windows/`

One program, `manina-helper.exe`, with the three commands in [native-programs.md](native-programs.md). C# on
.NET with the WinRT projections is the likely choice (it is what the reference projects use); decide after 2a.

| Command | On the Mac | On Windows (*read*) |
|---|---|---|
| `radio` | CoreBluetooth peripheral | `Windows.Devices.Bluetooth.GenericAttributeProfile.GattServiceProvider`. Same report map and report numbers as `native/macos/Radio.swift`. |
| `video` | VideoToolbox | Media Foundation's H.264 decoder (in Windows), JPEG out through WIC. Not looked into further. |
| `ocr PICTURE` | Vision | `Windows.Media.Ocr`. Needs the Chinese (Simplified) language pack for pinyin typing; say so when it is missing. Not looked into further. |

- [ ] `radio` first, alone: `manina iphone input "move 100 100"` moving the phone's pointer is the milestone.
- [ ] `video`: `packages/core/test/video.test.ts` already tests any helper through the pipe. It must pass
      unchanged on Windows.
- [ ] `ocr`: the candidate bar of the pinyin keyboard needs one box per candidate (`OCR.swift` splits a line at
      spaces for this). Check `Windows.Media.Ocr` gives word boxes that do the same.

#### 2c. The receiver for Windows

`native/airplay/receiver.c` is a small `main` over UxPlay's library. It uses `poll`, `pthread`, `ifaddrs`,
`/dev/null` and Apple's `dns_sd.h`.

- [ ] Build it under MSYS2. Port what does not compile: sockets to Winsock, `/dev/null` to `NUL`. Use UxPlay's
      own mDNS (≥ 1.74) rather than Bonjour, which means moving the pinned UxPlay commit in `CMakeLists.txt`
      forward and re-making `peer.patch` against it. That bump affects the Mac build too: do it as its own
      change, on the Mac first.
- [ ] `publish_address` (the receiver announced on one interface only) uses `DNSServiceRegisterRecord`; find what
      UxPlay's mDNS offers for it, or drop the LAN address argument on Windows and see whether a VPN gets in the way.
- [ ] `packages/core/test/airplay.test.ts` must pass unchanged on Windows.
- [ ] The receiver stays its own program under GPL-3.0, started and spoken to over a pipe, as on the Mac.

#### 2d. `windows.ts` and the rest

- [ ] `packages/core/src/device/iphone/windows.ts`: `helper: "manina-helper.exe"`, `receiver: "receiver.exe"`,
      `lanAddress()` (from `os.networkInterfaces()`, skipping virtual adapters), and `followPairing` only if
      Windows shows a prompt of its own that has to be answered. Add `win32: windows` to `HOSTS`.
- [ ] Words. `phone.ts`, `radio.ts`, `apps/cli/src/iphone.ts` and `apps/server/src/phones.ts` say "this Mac" in
      what people read, and the pairing steps the command line prints are the Mac's. Give `Host` a name
      ("this Mac", "this PC") and its own pairing steps, and use them.
- [ ] `native/build.ps1` beside `build.sh`; `scripts/build.ts` puts `native/` in the Windows archive as it does
      for the Mac (`withHelpers`); the release workflow builds it on the Windows runner; the firewall rule is
      explained or added at first run.
- [ ] [cli.md](cli.md): "Pairing an iPhone" and "Limits", which say a Mac.

#### If 2a fails

In order of preference:

1. **A USB Bluetooth dongle with a stack of our own.** Google's Bumble (Python) or BTstack drive a dongle
   directly through WinUSB (set with Zadig) and can be an HID device. Works whatever Windows allows, but it is
   extra hardware and a driver change, which the product promises not to need.
2. **iOS's developer services instead of AirPlay and Bluetooth** (what `iphone-control-windows` and go-ios do):
   screen and real touches over USB or Wi-Fi, iOS 17.4 or later with Developer Mode on. A different `Device`
   altogether (`device/iphone-dev/`?), not a `Host`. More setup for the person, exact taps, and no AirPlay or
   Bluetooth to keep alive. `iphone-control-windows` is GPL-3.0: read it for the method, do not copy from it.
3. **WebDriverAgent.** Needs an app signed and installed on the phone, renewed every seven days without a paid
   developer account. Last resort.

### Several iPhones from one Mac

*Tried* with two phones, an iPhone 15 Pro Max (iOS 26) and an iPhone X (iOS 16.7): pointer reports reached only the
phone named, 6 of 6 each way, and typing went into each one's own field; one look at the screen took about 0.3 s per
phone, 0.4 s with both at once; two runs at once with `--phone iphone:any` took one phone each and both ended `done`,
and a third was refused at once with what each was doing; pairings were kept across server restarts, and renames
kept mirroring. One
Mac holds several iPhones, each with a name (`manina iphone pair NAME`, then
`--phone iphone:NAME`; the first is `main` unless it was paired or renamed under another, still plain `iphone` while
it is the only one), each held on its own (`Device.id`: `iphone` for the first whatever its name, `iphone:NAME`), so
runs on two phones go at once and two on one phone do not.

- **Bluetooth: one helper for all.** A Mac has one Bluetooth address and one GATT database, so two `radio`
  processes cannot both be a keyboard. The one helper serves every phone that paired (`owners`), and each report
  names the phone it goes to (`"to"`); `hid` says which phones listen. `radio.ts` is one `Radio` for the computer
  and a `RadioView` for each phone. What a phone reads back of a report is what was sent to it, never another's.
- **Old and new side by side**, for while an update leaves one of them behind: a server from before (it sends
  `owner`, no `owners`) gets from the new helper what it knew, one phone, and its reports, which name none, go to
  that phone. The new server meets a helper from before only in a checkout built before it (each installed
  version has its own `native/`): that helper drives no phone and is said to be out of date (rebuild it, restart
  the server).
- **Names**: 1 to 20 letters, digits and `-`, beginning with a letter or a digit (never taken for an option, and
  one `MANINA_POINTER_NAME` each: `_` is not taken), kept in lower case. Up to four iPhones on one computer
  is what is recommended (`RECOMMENDED_IPHONES`), not a limit: pairing a fifth or more goes on, and the pairing says
  once that it is past the number recommended (`advice` in the answer to `POST /iphone/pair`). Nothing else in the code
  counts phones: each has a receiver of its own (ports are chosen by the system), a decoder of its own (480×1040 at
  30 frames a second each on a Mac, 5 on a Windows PC), and a Bluetooth link to the one helper, which keeps a set of phones with no number in it.
  Four is a guess at what a Mac's Bluetooth controller holds beside its own keyboard, mouse and headphones, and at
  the decoding one computer does with ease; past it, links that drop or pictures that come late are what to expect,
  from the hardware, not from Manina.
- **Mirroring: a receiver for each.** The first phone's is `Manina` (`airplay.pem`, the identity it had), another
  phone's `Manina NAME` (`airplay-NAME.pem`, an identity of its own). Each admits its own phone's IPv4 address;
  once the phone's AirPlay id is known (`mirrors`), a receiver that is not mirroring admits the next sender on the
  local network instead (`admitKnown`), keeps it only when the session it begins has that id, and takes its address as
  the phone's: a phone on another Wi-Fi, or with a new lease, mirrors again with nothing done on the computer. A
  sender from another address that begins no session in 5 seconds, or one with an id no phone here has, is put out
  and the next waited for; the status says to pair again in case it was this phone. An id filed under another of this
  Mac's phones is let in: two phones can come with one id (two of our test iPhones did, 2026-12-12), and the pointer
  check says whose picture it is. Another phone's remembered address is no reason to refuse a phone whose
  id is known: addresses change hands. (Tried on a 15 Pro Max, 2026-12-10: with
  the address of another network remembered, choosing Manina mirrored at once and the new address was saved. It
  rests on the id staying the same from one network to the next, see the list below.)
- **Naming and renaming.** With no phone paired, `pair NAME` makes NAME the first phone (in an empty file it is
  made so; an unpaired first phone `iphone status` left there, `main`, is renamed to it); `pair` alone still gives
  `main`. `rename OLD NEW` (`IPhone.rename`, `POST /iphone/rename`) changes the name and nothing else: pairing,
  address, pointer travel and its source, `ways`, `mirrors` and the `former` entries under OLD go with it, and the
  phone is reached as `iphone:NEW` (the first, still as plain `iphone`). It is held for it, so a run or a command on
  it refuses it (409 `busy`, saying the phone is not renamed). The receiver keeps its name and key: another phone's
  `Manina OLD` and `airplay-OLD.pem` are kept as `receiver` and `key` in its entry (dropped again when it is named
  OLD again), so its mirroring goes on and nothing is chosen on the phone; `iphone status` names the receiver when
  it is not `Manina NAME`. While it is kept, OLD is taken for a new phone (`iphoneNameTaken`). The first phone's
  receiver is `Manina` whatever its name. `MANINA_POINTER_NAME` follows the name: one set for OLD is not read for NEW.
- **iphone.json** keeps the first phone as the file's own fields, exactly the one-phone file from before
  (`{identity, owner, phoneIp, denied}`), with `name` beside them only when it is not `main`, so that an older
  Manina reads it (it ignores `name` and takes that phone for `main`); the other phones are beside them in
  `phones` (`[{name, identity, owner, ...}]`), and `former` keeps the Bluetooth device of each phone forgotten
  under the name it had. Only the newest pairing counts: an old device that only listens never takes the place of
  the one a phone has while that one listens, nor of a pairing made now on the iPhone. A device in `former` is taken
  for another name like any other (and leaves `former`), and checked against the picture: an iPhone on the Mac's
  Apple Account keeps its pairing whatever is forgotten, so it can come back on no other (tried on our test 13 Pro).
  The old devices that listen in one window are checked in turn: one that never listens (a watch on the same
  account) does not keep the next from being checked. With one phone the file is the old one. **Going back** to an older Manina after a second
  phone was added: it reads and drives the first phone alone, as `main`, keeps the rest of the file as it found it
  (this version reads back whatever it changed in the first phone), and the other phones are not driven until this
  version runs again. If the first phone was forgotten, the older one finds `main` unpaired. The list an earlier build of this branch wrote
  (`{"phones": [{"name": "main", ...}]}`) is read too.
- **Leftovers and forgetting**: a name nothing paired as is let go when its window closes (a mistyped `pair wrok`
  leaves nothing behind); one not paired is never among the phones `--phone iphone` or `pair`/`forget` without a
  name choose from. `forget` stops that phone's receiver at once (it leaves Screen Mirroring); a phone not paired has
  no receiver until its window opens, nor after it closes with nothing paired, and a receiver of the same identity left by an earlier server is ended before
  one starts (else Bonjour lists this one as "Manina (2)"; on Windows, where a receiver ends with its server, only one
  kept for another build is looked for). Beside other paired phones, `forget NAME` also takes it out
  of the file (the first phone keeps its identity there); its Bluetooth device, still bonded with
  the Mac, goes to `former` and is checked against the picture if a later pairing offers it (above).
- **Pairing another phone** is what nothing tells apart by itself: Bluetooth and mirroring arrive separately. While
  NAME's window is open (one window at a time), the new Bluetooth device that pairs is NAME's, unless it is already
  another phone's; the first new IPv4 sender on NAME's receiver is NAME's address, unless it is another phone's
  (that one is dropped and the next waited for); and `verify` (the pointer moved on that device, looked for on
  NAME's picture) turns the device away if they are not one phone, as with one phone. A device turned away gives
  way to the one that paired before it in the same window.
- **Pairing a phone that is already paired** (`pair NAME` again, `pair` with one phone) changes nothing that works,
  and here this version differs from the one before on purpose: the device the phone has keeps its place while it
  listens (before, any device that paired in the window took it); a phone mirroring from its own address keeps it
  (before, the receiver was opened to any sender, which also cut off the picture); the timed check every two seconds
  looks only at a device new in this window, never at the one the phone had (that one is checked as it mirrors or at
  its first use, as always), and takes the phone as a task does, so it waits for a task or a command and never moves the pointer
  under it; and a pointer it does not see on a new device is only "not yet" until it has been missing for 20 s, turned away
  at the next miss after that (the first frames after a device bonds may not show it; on our test PC two quick misses
  turned away the iPhone that mirrored, 19 s after its keyboard subscribed). A new device turned away gives the phone back the device
  it had. A check at first use turns a new device away at once. A new device is kept as `pending` beside the
  `owner`, in iphone.json too, until its pointer is seen: only then is it the owner. Reports go to it only for its own
  check (or when the phone has no other), so what a run holds never starts going to it. Only a pending device is
  ever turned away by a check, also after the window closed or a restart; the owner keeps its place whatever a
  check sees. The window is three minutes; while `manina iphone pair` waits it asks `POST /iphone/pair/hold` every
  second, which keeps the window open 15 seconds past each ask, up to ten minutes from its opening
  (`IPhone.holdPairing`), and changes nothing else of it: who is let in stays as `pair` set it, and `pair` is not
  called again. `POST /iphone/pair` for a phone that was turned away lets it in again first (`Phones.openPairing`): it
  forgets the phone and starts the Bluetooth helper again with what iphone.json says now (`Radio.restart`), since a
  running helper keeps refusing a device it was told to deny; its receivers keep going (read, not tried on a phone). Pairing again, forgetting and renaming a phone that a run or a command holds are refused, naming it. Its
  pointer not showing (a sheet over the screen, a screen that moves, mirroring just started) is looked for once
  more, a second later, at both places (not in the timed check, which looks again by itself); still not seen, it refuses the command
  with `pointer_unseen`, saying what was seen and what to do, and the next command checks again. (Before, a check
  after a restart turned the phone's own device away, with its pairing, when a Screen Mirroring list was still
  open.) The check finds the pointer near the place aimed at, or as the one pointer-sized disc anywhere on the
  picture (`pointerAnywhere`), so a travel that is another model's does not fail it.
  The check of the device the phone has starts as soon as the phone mirrors with it listening and nothing holds the
  phone (`IPhone.checkAhead`, from the phone's watch every second), once per mirroring session, so the first command
  does not wait the seconds it takes; a command that comes meanwhile waits for that same check (`verify` gives the one
  going on), and one after a miss checks again. Not while the pairing window is open, nor for a `pending` device.
- **Which phone a picture is.** Bluetooth knows a phone by its CoreBluetooth id (`owner`), a receiver by the sender's
  IPv4 address (`phoneIp`) and by the AirPlay id the receiver reports as a session
  begins (`D`; kept as `mirrors` once that phone's pointer was seen on that picture, and taken off any other phone's
  then). Nothing ties the two but `verify`: an AirPlay id does not always tell two phones apart (two on one Apple
  Account came with the same one), so a session from another phone's id is let in, and when this phone's pointer does
  not show on it the person is told to choose this phone's name on it and the right one on the other. The keyboard is turned away for the pointer not showing only when the
  session is surely this phone's: the only phone, or its own AirPlay id, or (pairing for the first time) every other
  phone's id is known and this is none of them. Otherwise the person is told, and nothing is turned away.
- **Pointer travel per phone**: `MANINA_POINTER_NAME="x0 width height"` (the name in capitals, `-` as `_`), else
  `MANINA_POINTER`, else what was set by hand with `manina iphone pointer NAME X0 WIDTH HEIGHT` (`pointer` in
  iphone.json), else what Manina measured on that phone (`measured`), else the 15 Pro Max's (`POINTER`; from a PC, half of it,
  `POINTER_PC`: there the pointer goes about half as far for the same units, *tried* on our test PC with an iPhone 15,
  `-34 246 540`). Swipes (`FLICKS`),
  the edge swipe back and drags scale with it. `manina iphone pointer` shows each phone's and where it comes from.
- **Measuring the travel** (`measure` in `phone.ts`, the arithmetic in `travel.ts`): before the first move that aims
  with it (`point`: a tap, a swipe, a drag) on a phone that is mirroring with nothing set, measured or in the
  environment, once its check passed. Never for a command that only looks (`screen`, `wait`). Only
  the pointer moves. Each look sends the pointer from home to one of four places (`AIM`: a quarter in from each
  side) in one move, as a tap's first aim does, and finds it anywhere on the picture (`pointerAnywhere`, once two
  looks 150 ms apart agree: the picture comes up to 370 ms after the move ends). The first round aims with the
  travel in use. If too few places are seen or the fitted travel is implausible, it retries that round with half
  the travel while the smaller width is at least 100 units. If three or more samples instead fit
  a quarter turn on both axes, Manina rotates relative moves in portrait and starts a fresh measurement.
  On our test iPhone X, moving the mouse right moved the pointer up on the portrait Home Screen.
  A successful measurement also tells landscape touch which way the phone faces until mirroring ends.
  Only the need to check again is saved with the travel. A straight line through the samples (x0, width,
  height; y through home; `fitAmong` leaves out the look farthest off while more than four are left) gives the
  next travel. The next round aims with it at three of the places seen (two across, one down). A round with at least
  three places seen, all within 6 units, is saved (`landed`: over an icon the pointer is no disc). It takes about
  12 s (*tried*: 12.0–12.3 s on the 15 Pro Max and the iPhone X, seven places at ~1.7 s each: `home` ~0.33 s, the
  rest, a move of 0.3–0.9 s at the speed the travel holds for, and two looks once the picture caught up). It came
  to `-72 552 1189` / `-71 551 1189` on the 15 Pro Max (first aim 2–3 units off; with the default 4–10) and
  `-50 480 1036` on the iPhone X (1–3 units; with the default 39–119; by hand `-50 481 1034`). The pointer rests 100 ms at home before each move
  (`HOME_REST`, in `point` too): sent at once, the move after `home` lost up to 8 units now and then on the iPhone X
  (*tried*). (*Tried*: four moves one after another from home, the first way written, failed three times on the 15
  Pro Max as "not on a line"; the single move from home is how the travel was measured by hand on both phones.)
  If the first two pictures differ by more than 1.5% at the same size, the pointer stays at home while Manina
  checks a fresh pair once. A change in picture size or running out of time before the first aim ends that
  attempt. Cancellation or a change of mirroring session stops the measurement.
  Nothing is saved from a screen that moves by itself (two looks before must agree, and no look may change more
  than 2% of the picture), looks off the line by more than 5 units, a travel no iPhone has (`plausible`), or an aim
  still off. Before a task's first step (`calibrate`), a phone whose travel is still the default measures it on the
  screen as it is, then once more from a still screen (the Home Screen; on a PC, Settings), before every task; not
  measured, the run ends in needs before its first step, with no model asked, and says what to look at and the command
  to measure it again (`calibration_failed`; the usage stats count `uncalibrated` and `calibration_failed`, with why;
  the server log says at how many places the pointer showed, how late the picture came, and whether Settings
  opened). The run says first that it is measuring. `manina iphone pointer NAME measure` goes to the Home Screen first, three tries
  (`CALIBRATE_TRIES`).
- **A picture that comes late.** A measurement waits for the picture to show the pointer going home before it
  pictures home. When the pointer is already there, the first move can reveal the delay instead.
  Manina waits up to three seconds for a disc if the first look misses it. A clock tick alone does
  not establish that the pointer moved. The pointer check also measures the delay
  (`checkNow`), as does each aim on a PC (`steer`): its first look
  waits for the picture to change from home, and once the picture is late, so does the look after each correction.
  Clearly later than the host's own lag (250 ms on a PC; by two pictures' time and more), the longest seen in the mirroring session is the lag from then on
  (`pictureLag`): the looks after each move, the check's looks and every wait for the picture wait that much longer,
  and a picture that still shows the pointer where the move before left it is not taken for this one. A round that
  saw the pointer nowhere is made once more with every wait twice as long. On our test PC and iPhone 15, with the
  picture made to come 600 ms later, 4 measurements of 4 took 42 to 54 s before (most only approximate) and 18 to
  39 s after; 1200 ms later, 0 of 4 before (the pointer check failed too, after a restart) and 4 of 4 after (22 to
  66 s); unmade, 12.6 to 13.0 s before and 12.1 to 12.7 s after. A phone whose travel was measured before never
  measures in the session, so it is its taps that see the lag: with the picture made to come 600 ms later, 5 taps
  of 12 at a place were confirmed before and 10 of 12 after; 1200 ms later, 0 of 12 before and 11 of 12 after
  (about 3.2 s a tap); unmade, 12 of 12 both, 1.6 and 1.2 s a tap.
  A measurement made by itself gives up after `MEASURE_BUDGET` (30 s; on a PC 60 s, where each place looked at takes about 2 s; longer by 40 looks' worth of the lag above the host's, with another budget for a repeated round or a detected quarter turn) and, failed, is not tried
  again for `MEASURE_AGAIN` (10 min). A tap or a move measures it when due and goes on with what it had when that
  fails, trying again at a later command, three times at most while the server runs (the note is in `manina iphone pointer`);
  once measuring failed, with the default travel still, a `tap` clicks only where a look shows the pointer on the
  place, on a Mac and a PC alike, and else taps nothing (`pointer_unseen`, with the command to measure it). `manina iphone pointer
  NAME default` drops what was set and measured, so it is measured again; `manina iphone pointer NAME measure`
  measures now and says the first-aim error at the four places before and after. Three first aims in a row 20 units
  or more off, and a tenth of their move or more (the tracking speed changed), measure a measured or default travel
  again at the next command; less is the pointer's own spread, which a correction takes up (on a Mac, a long
  first move goes fast, see below, and counts only when it lands more than a quarter off what its reports did before). A model
  table was not enough: the iPhone X's travel from its size in points was `-62 474 1026`, by hand `-50 481 1034`.
- **Aiming the next tap.** A recent position can guide a move to a different target. Typing invalidates it.
  A repeat tap aims from home. A coordinate tap that loses the pointer tries again from home once at the measured speed, and clicks
  only after the picture confirms the aim, including after the last correction. On a dark key the disc can blend into
  the background. On this retry a settled picture can also show the pointer by the part of a bright stroke it dims
  near the target. The stroke must still be bright beyond the disc. The same distance check applies.
- **Fast long moves (Mac).** A first move of 250 units or more goes in reports of 40 instead of 10, 8 ms apart as
  always: about 40 ms instead of 400 across a keypad. How far a report of 40 goes (about 3 units of 10; the pointer
  speeds up with its speed) is learned per phone while the server runs, from where each such move lands; the look
  after it waits 0.15 s more, for the controls it passed over to stop lighting up. Corrections, the check that the
  pointer reaches the phone, and measuring stay in reports of 10, and a tap clicks on the same looks as before. Not
  on a PC.
- **The name is local.** `manina runs` and `manina history` show `iphone:NAME` when there are several; the record
  synced to the account has no phone at all, the usage stats have only the kind of phone, and what a model is told
  of a run says the model of phone, not its name.
- **The web page** lists each iPhone by its --phone value (`iphone:NAME` when there are several): the one clicked is
  the phone for the next task, and its screen is the one shown (`/iphone/screen?phone=iphone:NAME`). Without a name,
  `/iphone/screen` is refused with several (409, `several_phones`), not said to be missing. A run does not yet say
  on the page which iPhone it is on.
- **`--phone iphone:any`**, for a run only: `Phones.anyIphones` offers the paired iPhones in the order they were
  added (connected and mirroring, or why not), and `Runs.holdAny` takes the first one nothing holds, holding it in
  the same step it sees it free, so two runs asking at once get two phones. None free: refused with what each is
  doing; nothing waits. The run says which it took (`chosen`); a run on
  an iPhone named with `--phone` says its name too, when several are paired. `any` and `all` cannot name a phone (`iphoneName`). It offers only paired phones (a name being paired, left over or forgotten is none of them).

To do, with two phones in hand:

- [ ] One phone alone, on the changed helper: pairing, a run, `screen`/`tap`, reconnecting after the server starts
      again, as before.
- [ ] `manina iphone pair work` with the first phone connected and mirroring: the second pairs and mirrors to
      **Manina work**; the first is not disturbed.
- [ ] A run on each at once (`--phone iphone:main`, `--phone iphone:work`): each pointer moves its own phone only.
- [ ] The first phone choosing **Manina work** by mistake, after each has mirrored once: `work`'s pointer does not
      show on it, the status says which name to choose on which phone, and nothing is turned away.
- [ ] The AirPlay id (`D`) is the same for a phone from one session to the next, on Wi-Fi and on a cable, and from one
      Wi-Fi network to another (a phone coming back from another address is let in by it).
- [ ] Both on one Apple Account (each bonds with the Mac by itself).
- [ ] `manina iphone pair` on the first phone while it works: nothing about it changes, and it is not turned away.
- [ ] `manina iphone forget work`: **Manina work** leaves Screen Mirroring at once; then `pair third` with work still
      in range: work's device is checked against the picture before it is taken.
- [ ] Both dragging or swiping at once: does one phone's traffic change how far the other's pointer goes (iOS
      accelerates by the pace of the reports)? Cut one phone's Bluetooth mid-drag: is a button left down after it
      comes back?
- [ ] A server from main with this helper, and this server with main's helper, one phone each: as on main.
- [ ] The skill's two-phone test (`skills/phone/references/two-phones.md`): a message from one test account shows a
      banner on the other phone, `wait` sees it (note how long one read takes) and a tap at its place opens it;
      a missed banner is found by the drag down from the top edge; the same with the receiving phone locked.
- [ ] Two `run --phone iphone:any` at once on two free phones: each takes its own and says which.

### 3. Touch input

The Mac and Windows helpers advertise a Touch Screen alongside the pointer. See [the report layout](native-programs.md)
and [iOSBleDigitizer](references.md) for the Zoom setting. `touch.ts` encodes a gesture after the model has
chosen it. In `phone.ts` an unsubscribed phone keeps using the pointer. A subscribed phone falls back on
a silent first tap, starting with the next action. The tap is never replayed. Pairing and a subscription alone do not prove that iOS accepts touches.

## Out of scope here

A browser as a client of the server (`apps/web`, the page `manina web` opens) is a different axis (which program
the person uses, not which phone is driven): `packages/client` and `packages/contracts` are for that. There is no
desktop app: the page does what one would.

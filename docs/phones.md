# Phones and computers

Manina drives a phone from a computer. There are two kinds of phone and (for now) two computers that matter, so
four routes:

| Route | State | What is left |
|---|---|---|
| Mac → iPhone | Works. Tried on an iPhone 15 Pro Max. | — |
| Mac → several iPhones at once | Written. **Not tried** on two phones, nor the one phone on the changed helper. | [Try it](#several-iphones-from-one-mac) |
| Mac → Android | Written, the same code as below. **Not tried on a phone** by the current maintainers. | [Try it](#1-android-from-a-mac-and-from-windows) |
| Windows → Android | Written, the same code. **Not tried.** | [Try it](#1-android-from-a-mac-and-from-windows) |
| Windows → iPhone | Not written. | [Two native programs and one file](#2-iphone-from-windows) |

Linux drives Android with the same code and is in the same state as Windows → Android. An iPhone from Linux is
the Windows plan with BlueZ in place of WinRT; nobody has asked for it.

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
  android.ts      an Android phone, through adb. Nothing in it depends on the computer.
  iphone/
    phone.ts      the iPhone as a Device: pointing, typing (English and pinyin), opening apps, checking that
                  the keyboard reaches the phone that mirrors
    hid.ts        keyboard and pointer reports
    pinyin.ts     which keys make which characters, and reading the candidate bar
    pointing.ts   finding the pointer on the mirrored picture
    radio.ts      ┐
    video.ts      ├ talk to the native programs through pipes (docs/native-programs.md)
    airplay.ts    ┘
    host.ts       Host: the few things that differ by computer, and which computer this is
    macos.ts      the Mac's Host
native/
  airplay/        C: the AirPlay receiver, from UxPlay. Portable source; built for macOS today.
  macos/          Swift: the Mac's helper (Bluetooth keyboard and pointer, video decoding, text recognition)
  build.sh        builds both for a Mac
apps/server/src/phones.ts   which phones this server reaches, and which one a run gets
```

The rules that keep it this way:

1. **Nothing about a computer in `android.ts`.** It runs `adb`, and `adb` is the same everywhere.
2. **Nothing about a computer in `device/iphone/` outside `host.ts` and the per-system file** (`macos.ts`). If
   `phone.ts` needs something that differs by computer, it becomes a member of `Host`.
3. **No `process.platform` to decide about phones anywhere else.** The server asks `iphoneHost()`: it is
   undefined where an iPhone cannot be driven.
4. **A native program is replaced, not branched.** Another operating system gets its own program that speaks the
   same pipes; the TypeScript above it does not change.

So a new route costs: for Android, nothing; for an iPhone from another system, its native programs, one file
beside `macos.ts`, and one line in `HOSTS` in `host.ts`.

## The plan

In the order it should be done. Each step says how to know it is finished.

### 1. Android, from a Mac and from Windows

No new design. What is needed is a phone, and then small things found by using it.

**Over a cable:** turn on USB debugging, plug in, `manina devices`, `manina run "..."`.

**Over Wi-Fi** (phone and computer on the same network; this is `adb`, not keyboard-and-mouse emulation, and
needs nothing installed on the phone):

- Android 11 or later: Settings > Developer options > Wireless debugging > Pair device with pairing code, then
  `adb pair IP:PORT` with the code, once. `adb` then finds the phone by itself (mDNS), or `adb connect IP:PORT`.
- Android 10 or earlier: once over a cable `adb tcpip 5555`, then `adb connect IP:5555`.
- The phone then appears in `manina devices` with the serial `IP:PORT`, and `--phone android:IP:PORT` picks it.

To do, with a phone in hand:

- [ ] Run the README's first task over a cable from a Mac. Then from Windows.
- [ ] The same over Wi-Fi. Note how long one `frame()` takes: `screencap` over Wi-Fi may be slow enough to
      matter (see scrcpy below).
- [ ] Type Chinese: this needs ADBKeyBoard on the phone (`android.ts`, `type`). Confirm the keyboard the person
      had comes back afterwards.
- [ ] `open`: `packages/core/src/apps.ts` maps app names to packages. Check the ones the README's examples use.
- [ ] Decide whether `manina android pair IP:PORT CODE` (a wrapper over `adb pair`) is worth having, so the
      README's Wi-Fi setup is one command like `manina iphone pair`.
- [ ] On Windows: confirm `adb.exe` is found on the PATH, and the message when it is not.

Only if `screencap` proves too slow: scrcpy's server gives a video stream and input injection over the same
`adb` connection. It would replace `frame()` and the `input` calls inside `android.ts`, nothing outside it.
Do not start here.

Not needed: Android also accepts a Bluetooth keyboard and mouse, so the iPhone's method would work on it. `adb`
is simpler, exact (taps go to coordinates, no pointer to aim) and already written.

### 2. iPhone, from Windows

Same method as the Mac: the phone mirrors its screen to the computer over AirPlay, and the computer is its
Bluetooth keyboard and pointer. All of `device/iphone/` is reused. What is new is in `native/` and one file.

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
- [ ] README: "Pair the iPhone" and "Limits", which say a Mac.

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

Written, **not tried**. One Mac holds several iPhones, each with a name (`manina iphone pair NAME`, then
`--phone iphone:NAME`; the first is `main`, still plain `iphone` while it is the only one), each held on its own
(`Device.id`: `iphone`, `iphone:NAME`), so runs on two phones go at once and two on one phone do not.

- **Bluetooth: one helper for all.** A Mac has one Bluetooth address and one GATT database, so two `radio`
  processes cannot both be a keyboard. The one helper serves every phone that paired (`owners`), and each report
  names the phone it goes to (`"to"`); `hid` says which phones listen. `radio.ts` is one `Radio` for the computer
  and a `RadioView` for each phone.
- **Mirroring: a receiver for each.** The first phone's is `Manina` (`airplay.pem`, the identity it had), another
  phone's `Manina NAME` (`airplay-NAME.pem`, an identity of its own). Each admits its own phone's IPv4 address.
- **iphone.json** is `{"phones": [{name, identity, owner, phoneIp, denied}]}`. The one-phone file from before is
  read as the phone `main`, and written in the new shape when something in it changes.
- **Pairing another phone** is what nothing tells apart by itself: Bluetooth and mirroring arrive separately. While
  NAME's window is open (one window at a time), the new Bluetooth device that pairs is NAME's, unless it is already
  another phone's; the first new IPv4 sender on NAME's receiver is NAME's address, unless it is another phone's
  (that one is dropped and the next waited for); and `verify` (the pointer moved on that device, looked for on
  NAME's picture) turns the device away if they are not one phone, as with one phone. A device turned away gives
  way to the one that paired before it in the same window.
- **Which phone a picture is.** Bluetooth knows a phone by its CoreBluetooth id (`owner`), a receiver by the sender's
  IPv4 address (`phoneIp`, admitted alone outside pairing) and by the AirPlay id the receiver reports as a session
  begins (`D`; kept as `mirrors` once that phone's pointer was seen on that picture). Nothing ties the two but
  `verify`. A session from another phone's AirPlay id is not this phone's picture: it is not mirroring, and the
  person is told which name to choose. The keyboard is turned away for the pointer not showing only when the
  session is surely this phone's: the only phone, or its own AirPlay id, or (pairing for the first time) every other
  phone's id is known and this is none of them. Otherwise the person is told, and nothing is turned away.
- **Pointer travel per phone**: `MANINA_POINTER_NAME="x0 width height"` (the name in capitals, `-` as `_`), else
  `MANINA_POINTER`, else the 15 Pro Max's.
- **`--phone iphone:any`**, for a run only: `Phones.anyIphones` offers the paired iPhones in the order they were
  added (connected and mirroring, or why not), and `Runs.holdAny` takes the first one nothing holds, holding it in
  the same step it sees it free, so two runs asking at once get two phones. None free: refused with what each is
  doing; nothing waits. The run says which it took (`chosen`). `any` and `all` cannot name a phone (`iphoneOf`).

To do, with two phones in hand:

- [ ] One phone alone, on the changed helper: pairing, a run, `screen`/`tap`, reconnecting after the server starts
      again, as before.
- [ ] `manina iphone pair work` with the first phone connected and mirroring: the second pairs and mirrors to
      **Manina work**; the first is not disturbed.
- [ ] A run on each at once (`--phone iphone:main`, `--phone iphone:work`): each pointer moves its own phone only.
- [ ] The first phone choosing **Manina work** by mistake, after each has mirrored once: `work` says the picture is
      `main`'s, and nothing is turned away.
- [ ] The AirPlay id (`D`) is the same for a phone from one session to the next, and on Wi-Fi and on a cable.
- [ ] Both on one Apple Account (each bonds with the Mac by itself).
- [ ] The skill's two-phone test (`skills/phone/references/two-phones.md`): a message from one test account shows a
      banner on the other phone, `wait` sees it (note how long one read takes) and a tap at its place opens it;
      a missed banner is found by the drag down from the top edge; the same with the receiving phone locked.
- [ ] Two `run --phone iphone:any` at once on two free phones: each takes its own and says which.

### 3. Worth trying on the Mac first: touches instead of a pointer

`iOSBleDigitizer` presents the computer as a Bluetooth **touch screen** (a digitizer) rather than a mouse:
touches at absolute coordinates, several at once, no pointer on the screen and no AssistiveTouch. *Read:* it
needs Accessibility > Zoom switched on (at 1×), because that is what makes iOS accept digitizer reports.

If it holds, most of the hard part of `phone.ts` goes away on every computer: no calibration (`POINTER`,
`MANINA_POINTER`), no correcting the aim from the picture (`point`, `pointing.ts`), and swipes and home become
real gestures. It is a change to the report map in the helper (`Radio.swift`) and to `hid.ts` and `phone.ts`.

- [ ] On the Mac: add a digitizer report to the map in `Radio.swift`, turn Zoom on, send one touch. Does iOS
      take it from a CoreBluetooth peripheral as it does from WinRT and BlueZ?
- [ ] If yes, decide before writing the Windows helper: its `radio` would then only need the digitizer.

## Out of scope here

A browser as a client of the server (`apps/web`, the page `manina web` opens) is a different axis (which program
the person uses, not which phone is driven): `packages/client` and `packages/contracts` are for that. There is no
desktop app: the page does what one would.

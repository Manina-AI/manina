# Phones and computers

Manina drives a phone from a computer. There are two kinds of phone and (for now) two computers that matter, so
four routes:

| Route | State | What is left |
|---|---|---|
| Mac → iPhone | Works. Tried on an iPhone 15 Pro Max. | — |
| Mac → Android | Works. Tried on a Redmi Note 11 (Android 13), a Mi Note (Android 6) and the Android emulator. | — |
| Windows → Android | The same code; the screen comes as screenshots (no video decoder there yet). **Not tried.** | [Try it](#1-android-from-windows) |
| Windows → iPhone | Not written. | [Two native programs and one file](#2-iphone-from-windows) |

An **iOS Simulator** on a Mac is a fifth, smaller route (`--phone simulator`): for trying Manina without a phone.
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
    radio.ts      ┐
    video.ts      ├ talk to the native programs through pipes (docs/native-programs.md)
    airplay.ts    ┘
    host.ts       Host: the few things that differ by computer, and which computer this is
    macos.ts      the Mac's Host
native/
  airplay/        C: the AirPlay receiver, from UxPlay. Portable source; built for macOS today.
  android/        scrcpy-server, run on an Android phone through adb (Apache-2.0; README says which and why)
  macos/          Swift: the Mac's helper (Bluetooth keyboard and pointer, video decoding, text recognition,
                  a simulator's input)
  build.sh        builds both for a Mac
apps/server/src/phones.ts   which phones this server reaches, and which one a run gets
```

The rules that keep it this way:

1. **Nothing about a computer in `android.ts`.** It runs `adb`, and `adb` is the same everywhere. The one thing
   it borrows is the host's video decoder (the helper's `video`, as the iPhone's mirroring uses): where there is
   none, the phone gives screenshots instead.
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

### 1. Android, from Windows

How an Android phone is driven, on any computer:

- **Screen.** scrcpy's server (`native/android`) is pushed to the phone and started with `app_process`; its H.264
  stream comes back over an `adb forward` and is decoded by the helper's `video`. A frame then takes about 40 ms
  where `screencap` took 400 to 1400 ms (Redmi Note 11, the same task four times, ABBA). Without a decoder, or
  with `MANINA_ANDROID_STREAM=0`, it is `screencap`.
- **Touches.** Where `/dev/uhid` is writable by adb's shell (the Note 11 and the emulator; not the Mi Note), the phone gets a touch screen and a
  Home/Back key device of its own, through scrcpy's UHID messages: taps arrive from a touch screen, like a
  finger's, with no injected events. Otherwise scrcpy injects them; without a stream, `input`.
- **Text.** ASCII through scrcpy's text message; anything else is pasted (Android 7+) and the clipboard put back.
  Android 6 and earlier need ADBKeyBoard for Chinese.
- **Refused input.** MIUI refuses injected input until Developer options > USB debugging (Security settings) is on;
  `manina android` and `manina doctor` say so.
- **Wi-Fi.** `manina android pair HOST:PORT CODE` (Android 11+, Wireless debugging), then `manina android connect
  HOST:PORT`; Android 10 and earlier: `adb tcpip 5555` over a cable once, then `connect`.

To do, on Windows:

- [ ] Run the README's first task over a cable. Confirm `adb.exe` is found on the PATH, and the message when not.
- [ ] A video decoder for Windows (Media Foundation) speaking the helper's `video` pipe, so the stream works there.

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

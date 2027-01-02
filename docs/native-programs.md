# The native programs

An iPhone is driven through two programs the server starts and talks to over their stdin and stdout. The
TypeScript side is the same on every computer; the programs are the computer's own. A helper for another
operating system has to speak exactly what is below. `Host` in `packages/core/src/device/iphone/host.ts` says
where they are, under the native directory (`MANINA_NATIVE`, else `native/` beside the installed program, else
`.build/native` in a checkout).

| Program | Mac | Windows | Source | Spoken to by |
|---|---|---|---|---|
| the helper | `Manina.app/Contents/MacOS/manina-helper` | `manina-helper.exe` | `native/macos/` (Swift), `native/windows/` (C#, .NET 8) | `radio.ts`, `video.ts`, `phone.ts`, `view.ts`, `android.ts` (its `video`), `simulator.ts` |
| the receiver | `receiver` | `receiver.exe` | `native/airplay/` (C, GPL-3.0) | `airplay.ts` |
| the [USB reader](#usb-document-reader) | `manina-receive-usb` | — | `native/macos/receive-usb.m` (Objective-C) | `receive.ts` |

`./native/build.sh` builds the programs for the current computer: on a Mac with the Xcode tools and Homebrew, on Windows in
an MSYS2 UCRT64 shell with the .NET 8 SDK (the script's header lists what to install).

Both write diagnostics to stderr, which the server passes through. The receiver and the helper's long-running
commands (`radio`, `video`, `sim`, `ocr-serve`) end when their stdin closes; `ocr` reads one file and exits.

The source files' own header comments are the authority; when this page and they disagree, fix this page.

## The helper

One program with several commands. Each is started as its own process.

### `manina-helper radio`

The computer as a Bluetooth LE keyboard and pointer (HID over GATT) for its iPhones. One process serves them all
(a computer has one Bluetooth address, so two could not both advertise), and each report is addressed to one
phone. Runs for as long as the server holds an iPhone. One JSON object per line each way.

**`radio --pipe NAME`** (Windows, `Host.residentRadio`): the same lines on the named pipe `\\.\pipe\NAME` instead
of stdin and stdout, which only this user can open, from this computer only, one server at a time. The helper stays
between servers while a phone is paired: the server that goes (a restart, an update that did not change the helper,
an idle end, a crash) lets go of the pipe, the keyboard and pointer stay published, and the next server connects and
says `init` again, which publishes nothing anew and is answered with `radio`, `advertising` and `hid` as they are.
Published again, the keyboard could leave the iPhone holding the link without listening on it until Bluetooth was
turned off and on on the iPhone (reproduced on our test PC and iPhone 15). With no owner when its server goes, it
ends; a pairing window does not stay open between servers. Nobody connecting within a minute of its start, it ends.
Its log lines come as `log` events (those said between servers, the latest 500, to the next one). The server starts
it through WMI (`launchOutside` in `keep.ts`): a process the server starts is in the job of the scheduled task that
started the server, and the task stays "running" while any process of its job does, so `schtasks /Run` would start
no next server. `radio.json` in the config dir says its pid, pipe and the SHA-256 of its program; a server of another
build sends it `stop` and starts its own, and `manina serve --stop` ends it.

**`radio --own`** (macOS): the same, asking for Bluetooth as Manina.app. macOS puts the question for the app a process
was started from (its responsible process). A terminal says what it uses Bluetooth for; a coding agent's own program
may not, and macOS then ends the helper (SIGABRT, before it says anything) instead of asking. The server starts it
again at once with `--own`, for as long as the server lives: the helper replaces itself (same pid, stdin and stdout)
as a process that answers for itself (`responsibility_spawnattrs_setdisclaim`), and macOS asks for "Manina", with the
words of its `Info.plist`. Not so from the start: a person who allowed their terminal would be asked again. The
iPhone's status then has `bluetoothOwn`, and the steps name Manina in System Settings.

**In:**

| Line | Meaning |
|---|---|
| `{"op":"init","name":S,"owners":[ID],"accepting":B,"denied":[ID]}` | Start advertising as `name`. `owners` are the phones that paired before; `denied` are devices that must never get reports. Sent once, first. An `init` without `owners` comes from a server from before: see below. |
| `{"op":"owners","ids":[ID]}` | The phones that are paired from now on (one was forgotten, or another took its place). |
| `{"op":"accept","on":B}` | Open or close the window in which a phone that is not an owner may pair. On Windows, opening it turns Bluetooth on when it is turned off (not when it is disabled in Device Manager). |
| `{"op":"identity","id":ID}` | The operating system knows the phone under this identity too (macOS: from bluetoothd's log). May be ignored where it means nothing (Windows: the helper pairs from inside). |
| `{"op":"deny","id":ID}` | This device is not a phone that mirrors: no more reports to it, and it is no owner. |
| `{"op":"hid","ticket":N,"to":ID,"report":1\|2\|3\|4,"data":BASE64}` | Send one input report to the device `to` alone. Answer with `ack` for the same ticket. A report waiting for room to be sent holds up no other phone's. |
| `{"op":"state"}` | Say `hid` again. Sent every second; also the moment to ask each connected, unbonded phone to pair (every one seen, not only the last). |
| `{"op":"unpair","ids":[ID],"why":"pair"\|"forget"}` | Windows and Mac (`Host.unpairs`): remove the computer's own pairing with these devices, before reading the next line. A Mac's helper takes only `forget` and skips a device turned away (`deny`). For an owner that macOS also identifies as the same local phone, it requests removal through IOBluetooth as well. CoreBluetooth alone can leave the pairing intact. If the device identity or cloud pairing status cannot be checked, it skips the IOBluetooth request. `pair` (a window opens for a phone that does not listen) leaves one that listens, and one whose link is up without having dropped unheard (the iPhone keeps that link with the pairing, so it still has it); `forget` removes it all the same. Answer with `bond` for `pair`. |
| `{"op":"stop"}` | Stop advertising and exit. |

The helper keeps the link to each owner itself: one that ends while the phone listened is made again at once (an
idle phone's Bluetooth may pause); one that ends before the phone listened (most likely it no longer has this
computer's bond) is made again 1 s later, doubling to 30 s, until the phone listens. A helper that ends by itself
is started again by the server 1 s later, doubling to 30 s; one that ran a minute first counts as working, and the
next wait is 1 s again. One whose program is gone (security software took it away) is said in the radio's status,
with what brings it back, and tried again on the same waits.

`ID` is whatever string names a Bluetooth device stably on this system (macOS: CoreBluetooth's UUID; Windows: the
device's `BluetoothLE#BluetoothLE…` id). The server only stores and compares it.

On Windows the helper is a GATT server of WinRT (`GattServiceProvider`): it pairs the phone itself
(`DeviceInformationCustomPairing`), sends each report to one subscribed client, and advertises under the PC's own name,
which it cannot change. What the keyboard and pointer are (HID Information, the report map, report references, protocol
mode) is readable without encryption, so the phone's first read reaches the helper before any pairing; while the window
is open the helper then pairs that phone, holding the read's answer (up to 20 s) until the pairing is done. Were those
reads encrypted, the iPhone would start the pairing itself, and Windows would wait for someone at the PC to allow it.
A device whose Bluetooth appearance is not unknown or a phone (a computer nearby) is never asked to pair. Windows does not let an app publish the Device Information service (0x180A); iOS takes the
keyboard and pointer without it.

The Windows helper keeps a GATT session for each paired phone with `MaintainConnection` enabled. While it waits for
the phone, a new session can report `Closed`. The helper gives it ten seconds before replacing it, even though
`state` arrives every second. A phone that was listening and disconnects can be reached again immediately.
Turning the adapter off resets the count of links dropped without listening. If advertising fails to resume,
the helper retries after five seconds, doubling the delay up to a minute, keeping the published services.

**Reports**, by the server's numbers (`hid.ts` builds reports 1–3 and `touch.ts` builds report 4):

| `report` | What | Bytes |
|---|---|---|
| 1 | keyboard | 8: modifiers, 0, six key usages |
| 2 | relative mouse | 5: buttons, dx, dy, wheel, pan (signed 8-bit) |
| 3 | consumer key | 2: usage, little-endian |
| 4 | touch screen | 13 bytes. Two slots of flags, contact ID, little-endian X and Y (0–10000), then contact count (0–2). |

Feature 5 returns the maximum of two contacts. The fingers use IDs 1 and 2. An active finger has flags 03.
With one finger down, the idle slot has its own ID, flags 00 and the same coordinates as the active finger.
Lift changes active flags to 02. About 12 ms later both flags and the count become zero. Both frames
keep the last coordinates and IDs. The system owns GATT Service
Changed (0x2A05) on both hosts. If an old bond keeps the previous report map, forget the computer and pair again.

The report map (the HID descriptor) is in `native/macos/Radio.swift` (`mouseMap`, `keyboardMap`, `consumerMap`, `touchMap`), and
the same bytes in `native/windows/Radio.cs`;
note its ids on the wire are not the server's numbers (`reportShapes`). Use the same map: iOS's pointer speed, on
which `POINTER` in `phone.ts` was measured, depends on it.

**Out:**

| Line | Meaning |
|---|---|
| `{"event":"radio","state":N}` | The Bluetooth adapter's state: 0 unknown, 1 resetting, 2 unsupported, 3 permission denied, 4 powered off, 5 powered on. |
| `{"event":"advertising"}` | Visible to phones now. |
| `{"event":"error","message":S}` | Could not start or advertise; shown as the Bluetooth state. |
| `{"event":"setup","stage":S}` | The last thing that happened while connecting or pairing, in words, for `manina iphone status`. With `"id":ID`, it is about that phone alone, and stays its stage until it listens (the Windows helper says so when a paired phone keeps dropping the link without listening). |
| `{"event":"hid","ready":[ID],"touch":[ID]}` | The phones listening now: owners (and, while the window is open, any device not denied) subscribed to the keyboard report and not suspended. `touch` lists those also subscribed to report 4. On every change, and after `state`. |
| `{"event":"unused","id":ID}` | Windows only: an owner has held its link 20 s, with the keyboard published, without reading, writing or subscribing anything on it. The iPhone keeps such a link by itself and its keyboard host never uses it; nothing on the PC drops it short of removing the pairing. Said once per link; the server makes it that phone's stage until it listens, with the step that brings it back. |
| `{"event":"bond","id":ID,"removed":B,"status":S}` | Windows only: the PC held its own pairing with a phone that did not listen, and removed it (or could not: `status` says why). Windows keeps a pairing the iPhone has lost, and then drops the iPhone's new pairing request without a word, so the phone could never pair again. Said after `unpair` with `pair`, and by the helper itself when an owner links and drops without listening at least three times and for at least a minute (a quick burst of drops while the helper starts is not a lost pairing). |
| `{"event":"paired","id":ID}` | While the window is open, a device that is not an owner paired, or began to listen: it is an owner from now on (once per window), and the server gives it to the phone whose window it is, or says `owners` without it. An owner is never replaced. With `"fresh":true`, the pairing was made now on the iPhone (not a device bonded before that began to listen): the newest pairing, which the phone takes in place of an old device that only listens, and whatever was remembered of it when another phone was forgotten. |
| `{"event":"ack","ticket":N,"ok":B}` | The report with this ticket was sent, or was not. The server waits four seconds. |
| `{"event":"log","line":S}` | `radio --pipe` only: a line for the server's log (its stderr is the server's otherwise). |

What it must enforce itself: a report goes only to the device it is addressed to, and only when that device is
bonded, listening, an owner (or any, while accepting) and not denied. A phone that reads a report characteristic
gets what was last sent to it (nothing held, once it stopped listening), never what was sent to another phone.

**A server from before there could be several phones** sends `init` with `owner` and no `owners`, and `hid` with no
`to`. The helper then behaves as that server's helper did: one owner, replaced by the device that pairs or listens
while the window is open; `hid` out as `{"event":"hid","ready":B,"id":ID|null,"detail":S}` for the device listening
that subscribed last; and each report to that device. The other way round, a server that gets `ready` as true or
false drives no phone with that helper, and says to build it again.

### `manina-helper video`

Decodes the mirrored screen as it arrives and keeps the current picture, so a screenshot is one request.
Binary. Runs as long as `radio`. An Android phone's video stream (scrcpy's, `android/scrcpy.ts`) is decoded by
its own `video` the same way. Android's encoders do not declare that frames are not reordered, so after each
access unit the decoder is told to give out what it holds; without that the picture lags one or two frames.

**In:** a type byte, the payload's length (4 bytes, little-endian), the payload.

| Type | Payload | Meaning |
|---|---|---|
| `V` | one H.264 access unit, Annex B | Decode it. Parameter sets come in the stream. A stream joined after its keyframe shows nothing until the next one. |
| `P` / `L` | none | Begin replay / return to live video. Every replay unit feeds the decoder, but no replay picture is available to a reader. A reset ends replay too. |
| `F` | none | Answer on stdout: a length (4 bytes, little-endian), then that many bytes of JPEG. Length 0 when there is no picture. |
| `F` | one byte `01` | Probe after replay. The same length prefix, followed by one byte `01` if a live picture is available, length zero otherwise. A JPEG identifies an older helper and cannot confirm a live picture. |
| `R` | none | Forget the picture and the decoder: mirroring started or stopped. |

**Out:** only the answers to `F`, in order.

`packages/core/test/video.test.ts` tests exactly this against whatever helper is built. On Windows the decoder is
Windows' own (Media Foundation's H.264 decoder, in low-latency mode, in the helper's process). That decoder holds
pictures back for reordering unless the stream's SPS says there is none, which an iPhone's does not, so the helper
rewrites each SPS to say so (`native/windows/H264.cs`): no frame of a mirrored screen is shown out of order.

A `video` that ends while the server runs (a crash, security software, Task Manager) is started again at the next request,
and is first sent the video since the last unit with parameter sets, which the server keeps as the receiver does for
a takeover (up to 24 MB in memory; an iPhone sends them only when mirroring starts, turns or resumes): at once, then after 1 s,
doubling to 30 s while it keeps ending within a minute of its start. Meanwhile asking for a picture fails with "the video helper stopped" (`video.ts`).

### `manina-helper sim UDID`

Mac only. One booted iOS Simulator's touch screen, Home and lock buttons and keyboard, sent as Simulator.app sends them
(Xcode's SimulatorKit, message layout from idb, MIT). No Simulator window is needed. Runs until stdin closes. It finds SimulatorKit under `DEVELOPER_DIR`, else
`xcode-select -p`; the server sets `DEVELOPER_DIR` to the Xcode in /Applications when `xcode-select` points at the
Command Line Tools.

**In:** one JSON object per line: `{"op":"touch","x":0.5,"y":0.5,"down":true}` (0..1 of the screen from the top
left; a down at a new place moves the finger), `{"op":"button","name":"home","down":true}`,
`{"op":"key","usage":4,"down":true}` (a HID keyboard usage).

**Out:** a first line `{"ok":true,"ready":true}`, or `{"ok":false,"error":"..."}` and exit when the simulator cannot
be reached; then `{"ok":true}` or `{"ok":false,"error":"..."}` per command, in order.

### `manina-helper ocr PICTURE`

The text on one picture (a JPEG file), for reading the keyboard's language and the pinyin candidate bar, and for
`manina screen --text`. Runs once and exits; the server waits for it without holding up anything else (`ocr` in
`view.ts`). Two kinds of reading stop it differently:

- A request for the screen's text (`manina screen --text`, `tap --text`, `wait`) stops it after 30 seconds or as
  soon as the request is cancelled.
- A read inside typing (the keyboard's language, the candidate bar, the read-back) stops only after 30 seconds. It
  does not take the run's stop: a stop lets the text being typed finish, so a pinyin candidate is taken and no
  half-typed letters are left in the field.

**Out:** one JSON array on stdout, exit 0:

```json
[{"text": "备忘录", "left": 0.12, "top": 0.61, "right": 0.24, "bottom": 0.64}]
```

- Boxes are 0..1 of the picture, origin at the top left.
- One entry per run of characters between spaces, so each candidate of the keyboard's bar has its own box
  (`pinyin.ts`, `candidates`).
- Simplified Chinese and English, without language correction: a corrected word is a wrong candidate.
- On macOS 27 and later, if the accurate reader fails (for example, `TextRecognition.CRImageReaderError 1`),
  Vision tries the same picture at the accurate level with revision 2, which also reads Chinese and English.
  If both fail in `ocr-serve`, the server retries the picture with a fresh `ocr` process.
  On all macOS versions the last fallback is the fast reader, which reads Latin text only.
- On failure: a line on stderr, exit 1.

On Windows it is Windows.Media.Ocr, with the Simplified Chinese recognizer when it is installed (Settings > Time &
language > Language & region: add Chinese (Simplified)), else the user's languages. Windows returns each Chinese
character as a word of its own: neighbours in a line are joined when one side is Chinese, so a run without spaces is
one entry as on a Mac. The picture is read at twice its size, which reads a mirrored screen's small text better.

### `manina-helper ocr-serve` (Windows and macOS)

`ocr` for one picture after another in one process. Starting a process and Windows' OCR for each picture takes
about half the time of a read. On macOS this keeps Vision warm with the same recognition settings.
The server starts it at its first read and keeps it running (`ocr` in `view.ts`). On a Mac, after 400 pictures
it closes that helper's input, so the helper answers what it was sent and ends, and the next picture starts a new
one: on an Intel Mac with macOS 26 one process read a test picture fully 532 times and then returned two Latin
guesses for every picture, with no error.
A cancelled read returns immediately. Its reply is discarded, but its deadline still applies. A read that takes
over 30 seconds stops the helper, and the next read starts another. One that ended before it answered
(a helper built before this command) is not started again: each picture is read by `ocr` as before.

**In:** one line per picture, `{"path": "C:\\...\\screen.jpg"}`.

**Out:** one line per picture, in order: `{"words": [...]}`, the array `ocr` prints, or `{"error": "..."}`.

## The receiver

`receiver [--pipe PATH] NAME IDENTITY KEYFILE WIDTH HEIGHT FPS [LAN_IPV4]`

The AirPlay mirroring receiver, one for each iPhone: the first is `Manina` with `airplay.pem`, another `Manina
NAME` with `airplay-NAME.pem`, each with its own identity. `NAME` is shown under Screen Mirroring; `IDENTITY` is a
MAC-like `02:xx:xx:xx:xx:xx` stable for that phone on this computer; `KEYFILE` is where it keeps its key; with
`LAN_IPV4` it is announced on that interface only (on a Mac; on Windows the responder chooses). Among IPv4 senders
it admits one, its owner, and none from the network until told; senders with a link-local IPv6 address are admitted
apart from that (see the end of this section). H.264 only; audio is dropped.

On a Mac it is announced through Bonjour. On Windows it uses UxPlay's own mDNS responder (`lib/mdnsd`), so nothing
has to be installed; it listens on a port derived from `IDENTITY` (7100 to 7999), the same each time, because a
receiver that is ended by force cannot take back what its responder announced (for 2 minutes, the announcement's
TTL, which `peer.patch` lowers from UxPlay's 75 so that phones drop a receiver ended by force soon). Its input closed, it sends goodbyes before anything else, three times, so the phones on the network stop
listing it within a second or two. Windows Firewall has to let it in
(`install.ps1` and `manina update` make the rule; when there is none, the server asks Windows for an administrator to
make it as an iPhone pairs, or connects over Bluetooth without mirroring). On a Mac it listens on a port the system
chooses, so it never takes the Mac's own AirPlay Receiver's (7000), and is announced under its own name and device
id. A Mac's firewall, when on, must not block it: it is signed ad hoc, so "automatically allow signed software" does
not cover it, and when it is listed as blocked (macOS's prompt answered Deny) the server asks macOS for an
administrator to let it in (`socketfilterfw --add --unblockapp`). Not in the list, it was let in on a real Mac. Its Bonjour announcement needs the Local Network permission of the
app the server was started from (macOS 15 and later; Terminal has it by itself).

**In:** lines.

| Line | Meaning |
|---|---|
| `owner IP` | The only IPv4 sender admitted is this address (`0.0.0.0` is `any`, below). Existing connections are dropped when the owner changes. |
| `owner any` | The next IPv4 sender from a private (10, 172.16–31, 192.168) or link-local (169.254) address becomes the owner, the only IPv4 sender admitted from then on, and `P` reports it. A link-local IPv6 sender that connects meanwhile does not become the owner. |
| `owner 127.0.0.1` | Admit no IPv4 sender but this computer itself. A sender with a link-local IPv6 address is still admitted (below). |
| `display W H FPS` | The size and rate offered to the next mirroring session. |
| `keep SECONDS PATH` | When the input closes, do not end; wait up to `SECONDS` (1 to 120) for the next server on `PATH` (the rest of the line): on a Mac a Unix socket made only for this user, on Windows a named pipe `\\.\pipe\NAME` that only this user can open, from this computer only. Nobody comes, and it ends as if its input closed. On a Mac it also leaves the server's process group. |

**Out:** binary events: a type byte, the payload's length (4 bytes, little-endian), a number (4 bytes,
little-endian), the payload.

| Type | Number | Payload | Meaning |
|---|---|---|---|
| `R` | port | — | Listening. |
| `C` | — | — | A sender opened a connection. |
| `P` | — | IPv4, ASCII | While the owner was `any`, this IPv4 sender became the owner. |
| `D` | — | id, ASCII | A session begins from the sender with this id (its AirPlay `deviceID`), the same on every receiver it chooses. Sent before `M`. |
| `M` | — | model, ASCII | The sender's model (`iPhone16,2`). |
| `B` / `E` | — | — | Mirroring began / ended. |
| `V` | — | one H.264 access unit, Annex B | Passed on to `video` unchanged. |
| `F` | — | — | The sender's heartbeat (its `POST /feedback`, every two seconds while it mirrors, whether or not the screen changes). The server takes a picture with no video for 8 s for possibly dead only once this has stopped for 8 s too; from a receiver that does not send it, no video for 8 s is enough. Not sent again to a server that takes the receiver over: the next one comes within two seconds. |

**Taken over** (after `keep`): a server connects to `PATH`, and the connection is the receiver's input and output
from then on (the same lines and events); the socket or pipe is removed, and the next end of the input ends the receiver
(`keep` is said again for each restart). First comes what the new server missed, as a new session would bring it: `P`
with the owner, `D` and `M` of the last sender, then, while a phone mirrors, `B` and the access units since the last
one with a sequence parameter set, and last `R` with the port it has listened on all along. An iPhone sends parameter
sets and a keyframe only when mirroring starts or turns (*tried* on our test 13 Pro: one in ten minutes of runs), so
those units are the whole session: kept in a temporary file of the receiver's own, deleted when it ends, up to 2 GB
(80-100 KB a second while runs go on: about six hours; past it none is kept, and the phone is said to have no
picture). The server reports `mirroringLost` as `catching_up` until its decoder has consumed the replay and
produced a picture from a live unit after `R`. After five minutes without a live picture it reports `no_picture`, and a later
change can still recover it. Until then previews are empty and screenshot requests fail without writing a picture.
A helper that returns a JPEG to the probe needs a fresh mirroring session. An older server never sends replay
markers, so upgrading the helper alone does not protect its reads. Windows filters delayed output by sample time. On macOS the decoder processes
the replay asynchronously with display output disabled and waits for all submitted units before live decoding.

The server that went writes `kept-IDENTITY.json` in the
config dir (pid, socket, and the receiver program's path and SHA-256 when it started); the next one takes the
receiver over only when its own receiver program is the same build (so also after an update that did not change it),
and ends it otherwise (`packages/core/src/device/iphone/keep.ts`). The same source links to the same bytes: on
Windows no link time is written into it (`--no-insert-timestamp`), and on a Mac no debug map (`-S`), which named the
temporary folder its libraries were built in (`native/airplay/CMakeLists.txt`). Before, each release's receiver was
another build, and every update stopped the mirroring.

**`--pipe PATH`** (Windows): started outside the server, through WMI as the helper's `radio --pipe` is, so that a
receiver kept through `manina serve --restart` is not in the job of the scheduled task that started the server (the
task would stay "running", and start no next server). It has no input or output of the server's: it waits up to a
minute on the named pipe `PATH` for the server, as if kept, and is taken over by it. When that fails, the server
starts it as its own child, as before.

The owner is an IPv4 address and is checked for IPv4 senders only. A sender whose source address is link-local
IPv6 is admitted whatever the owner is (`manina_peer_allowed`): that is how a phone on a cable to the computer
mirrors, but the check looks at neither the owner nor the interface, so any device on the same link that connects
over link-local IPv6 passes it too. (The RTSP port listens on IPv4 only, and a session's other connections follow
its address family, so read from the code a session cannot start over IPv6; whether a phone on a cable ever does
is not tried.) With several receivers, the server ties a session to a phone by `D`: the id is kept for a phone once
its pointer was seen on its picture (`mirrors` in iphone.json), and a session from another phone's id is no
picture of this one (`phone.ts`, `senderIs`). A phone's keyboard is turned away for its pointer not showing only
when the session is surely its own (`surelyMine`). `packages/core/test/airplay.test.ts` tests the handshake and the admission against
whatever receiver is built, on a Mac and on Windows.

## USB document reader

Mac archives include `native/manina-receive-usb`. Only `manina receive` starts it. The reader takes the full USB
device identifier, app bundle identifier and one filename. It checks for a unique USB match and existing pairing,
requests `VendDocuments` for that app, and opens just that regular file under `/Documents` for reading.
It never requests a directory listing. It writes an unsigned 64-bit big-endian length followed by the file bytes
to stdout. The CLI checks that length, the reader's exit status and the digest of the saved bytes.

The reader links the system's private MobileDevice framework. No Apple framework ships in the archive.
Its interfaces may change. A missing framework or unsupported device affects this command alone.
To test the packaged command without a phone, set `MANINA_TEST_RECEIVE_CLI` to the absolute path of the
unpacked Mac executable and run `bun test apps/cli/test/receive.test.ts`. The test copies only the executable
and supplies a reader linked to a fixture in place of MobileDevice.

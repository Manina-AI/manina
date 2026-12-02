# References

The outside work [phones.md](phones.md) rests on. Looked up on 2026-12-02 by reading each project's README and
documentation; **none was run**. Stars and dates are as of then. A licence matters here: MIT and Apache code may
be studied and adapted under the redistribution terms of each licence; GPL code may be read for the method but not copied into the
parts of this repository under the Business Source License (the AirPlay receiver is the one GPL program, on its own).

## Android

| What | Use it for | Licence |
|---|---|---|
| [Android Debug Bridge](https://developer.android.com/tools/adb) (Google) | The authority on `adb`. Sections "Connect to a device over Wi-Fi" (Android 11+: `adb pair`, mDNS) and "Connect wirelessly with a device after an initial USB connection" (Android 10 and lower: `adb tcpip 5555`). Troubleshooting mDNS: `adb mdns track-services`. | docs |
| [scrcpy](https://github.com/Genymobile/scrcpy), [doc/connection.md](https://github.com/Genymobile/scrcpy/blob/master/doc/connection.md) | A fast screen stream and input injection over an `adb` connection, cable or TCP/IP. Only if `screencap` is too slow. | Apache-2.0 |
| [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard) | Already used: typing non-ASCII text by broadcast. | GPL-2.0 (an app on the phone, not linked) |

## iPhone from Windows: Bluetooth keyboard and pointer

| What | Use it for | Licence |
|---|---|---|
| [Bluetooth GATT Server](https://learn.microsoft.com/en-us/windows/uwp/devices-sensors/gatt-server) (Microsoft) | `GattServiceProvider`. Its "Restricted Services" list (as updated 2026-05) names Device Information, GATT, GAP and Scan Parameters, and **not** HID. Older copies of the page did name HID. Creating a blocked service returns `BluetoothError.DisabledByPolicy`: that is the error to look for. | docs |
| [windows-ipad-control](https://github.com/ManojReddy999/windows-ipad-control) (★0, 2026-07) | The closest thing to our `radio` on Windows: C#, .NET 8, WinRT, a BLE keyboard and mouse for an iPad with no driver changes. Its README says the HID restriction is lifted on Windows 11 (tested on build 26200). `src/BleHidPeripheral.cs`. iPad only: an iPhone is unproven. | MIT |
| [WinPeripheralEmu](https://github.com/SavYT711/WinPeripheralEmu) (★0) | A second independent C# implementation of the same (keyboard and mouse to an iPad, with Device Information and Battery services). Confirms the first is not a fluke. | check before use |
| [iOSBleDigitizer](https://github.com/sakx7/iOSBleDigitizer) (★4, 2026-11) | A BLE **multitouch digitizer** for iPhone and iPad: absolute coordinates, no pointer, no AssistiveTouch. Windows (.NET/WinRT) and Linux (BlueZ). Needs Accessibility > Zoom on, at 1×: its README says Zoom's event processor is what lets digitizer reports through. See phones.md, step 3. | MIT |
| [Bumble](https://github.com/google/bumble) (Google), [Windows notes](https://github.com/google/bumble/blob/main/docs/mkdocs/src/platforms/windows.md) | A whole Bluetooth stack in Python that drives a USB dongle directly (WinUSB, set with Zadig), with HID device examples (`examples/run_hid_device.py`, `keyboard.py`). The fallback when Windows's own stack will not do it. Alpha by its own description. | Apache-2.0 |

## iPhone from Windows: the screen

| What | Use it for | Licence |
|---|---|---|
| [UxPlay](https://github.com/FDH2/UxPlay) | Already the receiver's library. Its README has "Building UxPlay on Windows": MSYS2 (UCRT64 on x86-64, CLANGARM64 on ARM), tested on Windows 10 and 11. From 1.74 it has its own mDNS, so the Bonjour SDK is optional (`-DUSE_DNS_SD=1` to use Bonjour). Its firewall notes apply to us: allow the program, network profile Private, no client isolation on the Wi-Fi. | GPL-3.0 |

Not yet looked up (step 2b of the plan): Media Foundation's H.264 decoder and `Windows.Media.Ocr`. Add them here
with what was found.

## iPhone without AirPlay and Bluetooth (fallbacks)

| What | Use it for | Licence |
|---|---|---|
| [iphone-control-windows](https://github.com/Ashmeet-21/iphone-control-windows) (★1, 2026-11) | Proof that iOS's developer services give a live screen and real touches from Windows over USB or Wi-Fi with no app on the phone: iOS 17.4+, Developer Mode on, Apple's USB driver (Apple Devices app), phone unlocked when connecting. Python and C#. Tested by its author on one phone. | GPL-3.0: read, do not copy |
| [go-ios](https://github.com/danielpaulus/go-ios) | Talking to an iPhone from Windows, Linux and macOS in one Go binary: the iOS 17+ tunnel (`ios tunnel start`, needs `wintun.dll` on Windows), developer images (`ios image auto`), running WebDriverAgent (`ios runwda`), signing. | MIT |
| [pymobiledevice3](https://github.com/doronz88/pymobiledevice3) | The Python equivalent, and what most such tools are built on. Not read for this plan. | GPL-3.0 |
| [WebDriverAgent](https://github.com/appium/WebDriverAgent) | Taps and screenshots through an app on the phone. Needs signing and installing; seven-day renewals without a paid account. | BSD-3-Clause |

## In this repository

- `native/macos/Radio.swift`: the working HID-over-GATT peripheral, with why each odd thing is there (the
  pairing agent, the second identity). Read it before writing another.
- `packages/core/test/airplay.test.ts`, `video.test.ts`: tests that run against any built native program.

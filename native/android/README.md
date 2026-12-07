# scrcpy-server

`scrcpy-server-v3.3.3` is the server half of [scrcpy](https://github.com/Genymobile/scrcpy) 3.3.3, unchanged,
from its release page (SHA-256 `7e70323ba7f259649dd4acce97ac4fefbae8102b2c6d91e2e7be613fd5354be0`, as in the
release's `SHA256SUMS.txt`). Apache-2.0, licence in `LICENSE.scrcpy`:

    Copyright (C) 2018 Genymobile
    Copyright (C) 2018-2025 Romain Vimont

Manina copies it to an Android phone over `adb` while it drives the phone and runs it with the rights `adb shell`
already has: the phone's video encoder sends the screen as H.264, and the same server takes touches, keys, text,
the clipboard and app launches (`packages/core/src/device/android/scrcpy.ts`). Nothing is installed; the server
deletes its own file when it starts and stops when Manina lets the phone go. The program carries this file inside
itself (Bun's `with { type: "file" }`), so it is the same on every computer.

To move to another scrcpy version: replace the file, change `VERSION` in `scrcpy.ts` (the server refuses a client
that names another version), and check the control messages in `scrcpy.ts` against that version's
`ControlMessageReader.java`.

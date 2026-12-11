# An Android phone

Reached over `adb`, by cable or Wi-Fi. Taps go to exact places; there is no pointer. An Android emulator is the same.

- `manina devices` must show the phone as `device`. `unauthorized`: the person unlocks it and taps Allow on the
  USB debugging prompt. Nothing listed: USB debugging is off, or `adb` is not installed.
- `manina android` says how the phone is driven. `Input refused` (Xiaomi): the person turns on Developer options >
  USB debugging (Security settings); nothing works until then. `Screen screenshots` only makes each look slower.
- An app is opened from the launcher: `home`, look on the Home Screen or `swipe left` across pages first (many
  Chinese launchers open global search on `swipe up`), or `swipe up` for the app drawer on Pixel/stock launchers,
  then tap.
- `type` takes any text on Android 7 and later. On Android 6 and earlier, anything but plain ASCII needs
  ADBKeyBoard on the phone, and says so when it is missing.
- `back` and `home` are the system's own keys.
- A screen that apps mark secure (banking, passwords) comes back black or is refused. Stop there.
- `screen --text` reads the text with manina's Mac helper; without it, from the phone's accessibility tree, which
  misses text drawn as pictures and games.
- A phone on Wi-Fi has the serial `HOST:PORT`: `--phone android:HOST:PORT`. Pairing it is the person's to do
  (the README's Android section).

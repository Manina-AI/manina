# An Android phone

Reached over `adb`, by cable or Wi-Fi. Taps go to exact places; there is no pointer.

**None of this has been tried on a phone by the people who wrote this skill.** It follows from how the commands
are built. Look after every action, and tell the person when something here turns out wrong.

- `manina devices` must show the phone as `device`. `unauthorized`: the person unlocks it and taps Allow on the
  USB debugging prompt. Nothing listed: USB debugging is off, or `adb` is not installed.
- An app is opened from the launcher: `home`, `swipe up` for the app drawer, look, tap.
- `type` with anything but plain ASCII needs ADBKeyBoard on the phone, and says so when it is missing.
- `back` and `home` are the system's own keys.
- A screen that apps mark secure (banking, passwords) comes back black or is refused. Stop there.
- `screen --text` reads the text on this computer and needs manina's Mac helper. Without it the command says
  so: use the picture alone.

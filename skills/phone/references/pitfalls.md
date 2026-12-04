# Agent notes: what has gone wrong before

Seen on an iPhone 15 Pro Max (iOS 26) driven this way in December 2026.

- **The floating AssistiveTouch button** (a grey round button, near an edge) comes with the pointer and can sit
  on top of a control, such as Maps' close button. A tap there opens its menu, or nothing happens where the
  control should react. Close the menu by tapping an empty place, then move the button aside:
  `manina drag X Y 360 1000` from the button's middle (it settles at the nearest edge), look, and tap the
  control. Or tap the part of the control it does not cover.
- **`home` on the Home Screen** can open the app switcher (big app cards). Tap an empty place below the cards.
- **A tap on an app's label** on the Home Screen does nothing: tap the icon above it.
- **A tap took no notice** (a dialog button, a list button). Look again; if nothing changed, tap once more.
  Twice is the limit: then try another way (a swipe down closes a card or a sheet) or stop and say so.
- **A list moved between the picture and the tap** and the tap hit the row below. Look again right before
  tapping. A visible row may still be moving. Let the list settle and check the picture again.
- **An app opened in the middle of something** (a settings page three levels down, an old card). Look first;
  `back` to where the task starts.
- **The phone's language**: on a phone set to Chinese, Settings is 设置 and Maps 地图. Search results may
  open a web search for the word instead of the app.
- **`type` with no field in focus** typed nothing, or said the keyboard could not be brought to English. Tap the
  field, see the keyboard, then type.
- **`type` that fails part way** (it could not switch to Pinyin) leaves what it typed so far in the field. Look
  at the field before any Send button; clear it rather than sending a part. Then tap the field and type again.
- **Several taps in one shell line**: give X and Y as separate words. zsh does not split `"$p"` into two.
- **A `run` on an app that opens in the middle of something** (a chat, a card) may act right there. Go to
  where the task starts first, or say where in the goal.
- **`home` left Control Centre open.** A tap on an empty place closed it.
- **A long press on a Home Screen icon** brings up a menu that has Remove App in it. Close it by tapping an
  empty place far from the menu.
- **The phone had been locked for a while** and showed its passcode pad. Nothing to do but ask.
- **The person was using the phone.** If the screen is somewhere the task never went (a chat, a call), stop and
  ask before touching anything.
- **Text recognition can misread small labels**, such as 设直 for 设置. For `tap --text`, copy the whole label
  with its case and internal spaces. When it refuses, nothing was tapped: inspect the picture before choosing a coordinate.

# Before a run: what to hand over

In a run, Manina's model plans the taps and plans again when the screen surprises it; with a planner
that sees the screen, it also checks the screen before the run ends `done` (otherwise the actor's `done` stands).
It is fast and sees the phone, but knows only the goal you give it. The rest of the planning is yours.

- **One specific goal.** Settle the person's vague words first: which app, which name, which result, what counts
  as done. Then write one sentence with the app, what to find or do, and what the end screen shows.
  - Not "check the weather for my trip" but "Open Weather, add Lisbon, and show its 10-day forecast".
  - Not "alarm for tomorrow" but, with the time the person confirmed, "Open Clock and add an alarm for tomorrow at
    6:30 AM, ending on the Alarms list".
- **Leave room to verify.** The step limit counts progress as well as checks. A tiny limit can stop a run
  immediately after it opens the app. Keep the default unless the person requests a cap. For a single tap,
  use `manina find "WHAT" --tap`. At the limit, check the returned screen before deciding what remains.
- **One run per app or outcome.** Split a bigger task into milestone runs (each ends on a screen that shows one
  thing done: the item found, the cart filled, the checkout screen reached), and look at the screen after each
  before you start the next. Inside one app too: for an order in a shopping or delivery app, one run that finds and
  opens the shop, one that adds the item with its options to the cart, one that goes to checkout. Say in each goal
  where it starts ("In this shop's menu, ...") and what the end screen shows.
  Carry values across yourself: `manina screen`, read the picture at the path it prints (add `--text` where
  text reading is available), put the value into the next goal. When a goal asks to read information off a screen,
  let the run end on that screen rather than adding "then go back to the Home Screen" to the same run (`manina home`
  afterward yourself), because the run's final check reads the screen where the plan ended.
- **Your own steps**, when you already know the path: one per line in a file, then
  `manina run "Show the iOS version in Settings" --steps FILE` (`--steps -` reads them from stdin). They are a
  plan the actor gets: it may still pick another step or finish early, and a message sent to it does not rewrite
  them. Such a run starts where the phone is, so get it to where your first step begins (`manina home` when
  that is the Home Screen). Its end is checked as any run's
  is (above), and your steps are never rewritten. A line that is only `type TEXT`, `type "TEXT"` (or `输入 TEXT`,
  `输入「TEXT」`) is typed from the line itself: the rest of the line, or what is in the quotes. Put the tap on the
  field in the step before it. The text alone, or `输入TEXT` with no space, is not; nothing else goes on a quoted line.
- **When it ends other than `done`**, read the line it prints (with `--json`: `"status":"error"`, as exit code 1
  says; the run's own ending in `data.status`, what ended it in `code`). `stopped` that the person asked for (Ctrl-C, their
  `manina stop`) means they cancelled it: leave it stopped. On `needs`, `max_steps` or a stop of your own, for a
  task the person still wants, decide from the screen: take over step by step, or start a new run with a sharper
  goal or your own steps. Do not run the same goal again.
- **If its steps repeat**, it still holds the phone (a tap or another run gets `409 busy`; `manina screen`,
  `manina runs` and `manina stop` still work): `manina stop` it and wait until the run command prints `stopped` before you look
  at the screen, take over or start another run.

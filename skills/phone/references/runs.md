# Before a run: what to hand over

In a run, Manina's model plans the taps and plans again when the screen surprises it; on an iPhone, its planner
also checks the screen before the run ends `done` (on Android the actor's `done` stands). It is fast and sees the
phone, but knows only the goal you give it. The rest of the planning is yours.

- **One specific goal.** Settle the person's vague words first: which app, which name, which result, what counts
  as done. Then write one sentence with the app, what to find or do, and what the end screen shows.
  - Not "check the weather for my trip" but "Open Weather, add Lisbon, and show its 10-day forecast".
  - Not "alarm for tomorrow" but, with the time the person confirmed, "Open Clock and add an alarm for tomorrow at
    6:30 AM, ending on the Alarms list".
- **One run per app or outcome.** Split a bigger task into several runs, and look at the screen after each.
  Carry values across yourself: `manina screen /tmp/phone.jpg`, read the picture (add `--text` where text
  reading is available), put the value into the next goal.
- **Your own steps**, when you already know the path: one per line in a file, then
  `manina run "Show the iOS version in Settings" --steps FILE` (`--steps -` reads them from stdin). They are a
  plan the actor gets: it may still pick another step or finish early, and a message sent to it does not rewrite
  them. Such a run starts where the phone is, so get it to where your first step begins (`manina home` only when
  that is the Home Screen: on an iPhone already there it can open the app switcher). Nothing checks the end for
  it today: its `done` is its own word.
- **When it ends other than `done`**, read the line it prints. `stopped` after Ctrl-C or `manina stop` means the
  person cancelled it: leave it stopped. On `needs` or `max_steps`, for a task the person still wants, decide
  from the screen: take over step by step, or start a new run with a sharper goal or your own steps. Do not run
  the same goal again.
- **If its steps repeat**, it still holds the phone (anything else gets `409 busy`): `manina stop` it and wait
  for it to end (its `manina run` prints `stopped`) before you look at the screen, take over or start another run.

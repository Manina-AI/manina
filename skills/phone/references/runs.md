# Before a run: what to hand over

In a run, Manina's model plans the taps, plans again when the screen surprises it, and checks the screen for the
end. It is fast and sees the phone, but knows only the goal you give it. The rest of the planning is yours.

- **One specific goal.** Settle the person's vague words first: which app, which name, which result, what counts
  as done. Then write one sentence with the app, what to find or do, and what the end screen shows.
  - Not "check the weather for my trip" but "Open Weather, add Lisbon, and show its 10-day forecast".
  - Not "alarm for tomorrow" but "Open Clock and add an alarm at 6:30 AM, ending on the Alarms list".
- **One run per app or outcome.** Split a bigger task into several runs, and look at the screen after each.
  Carry values across yourself: read one with `manina screen /tmp/phone.jpg --text`, put it into the next goal.
- **Your own steps**, when you already know the path: one per line in a file, then
  `manina run "Show the iOS version in Settings" --steps FILE` (`--steps -` reads them from stdin). Such a run
  starts where the phone is, so get it there first (`manina home`). It follows your steps as written, and a
  message sent to it does not rewrite them. Nothing checks the end for it today: its `done` is its own word.
- **When it ends other than `done`** (`needs`, `max_steps`; the line it prints says why), or its steps repeat,
  decide from the screen: take over step by step, or start a new run with a sharper goal or your own steps.
  Do not run the same goal again.

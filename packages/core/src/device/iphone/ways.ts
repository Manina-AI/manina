/**
 * What iOS does its own way that a planner cannot tell from the screen (`Device.ways`), for an iPhone and an iOS
 * Simulator. A time wheel: swipes do not set it.
 */
export const IOS_WAYS =
  ' To set a time shown as a wheel (hours and minutes in columns that roll), do not swipe the columns: one line taps the time in the middle row of the wheel, which brings up a number pad, and the next types the time as four digits, hours first, 24-hour when the wheel is (输入"0900" or type "0900" for 9:00).'

/**
 * A recorded moment in the fewest words that still place it: "2:11 PM" today,
 * "Yesterday 9:04 AM", "Thu 9:00 AM" within the week, "Nov 14" this year, and
 * "Nov 14, 2025" before that. The whole date and time belong in a `title` —
 * `fullWhen` — so the short form never has to be cut to fit a rail.
 *
 * Days are counted on the calendar, not in 24-hour steps: a day is 23 or 25
 * hours long where the clocks change, and a fixed step would call an hour of
 * the day before "Yesterday". A moment after today — a clock that disagrees —
 * is said by its date.
 */
export const shortWhen = (at: number, now: number): string => {
  const date = new Date(at), today = new Date(now)
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  /* Local midnight `days` calendar days from today; the Date constructor carries month and year. */
  const midnight = (days: number): number => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime()
  if (at >= midnight(0) && at < midnight(1)) return time
  if (at >= midnight(-1) && at < midnight(0)) return `Yesterday ${time}`
  if (at >= midnight(-6) && at < midnight(-1)) return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return dayOf(at, now)
}

/** The day alone, wherever it falls: "Nov 14" this year, "Nov 14, 2025" before that. */
export const dayOf = (at: number, now: number): string => {
  const date = new Date(at)
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) })
}

export const fullWhen = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })

/**
 * A recorded moment in the fewest words that still place it: "2:11 PM" today,
 * "Yesterday 9:04 AM", "Thu 9:00 AM" within the week, "Nov 14" this year, and
 * "Nov 14, 2025" before that. The whole date and time belong in a `title` —
 * `fullWhen` — so the short form never has to be cut to fit a rail.
 */
const DAY = 24 * 60 * 60 * 1000

export const shortWhen = (at: number, now: number): string => {
  const date = new Date(at), today = new Date(now)
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (at >= midnight && at < midnight + DAY) return time
  if (at >= midnight - DAY && at < midnight) return `Yesterday ${time}`
  if (at >= midnight - 6 * DAY && at < midnight) return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return date.getFullYear() === today.getFullYear()
    ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export const fullWhen = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })

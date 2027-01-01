/**
 * When a usage limit resets, as the refusal itself says it.
 *
 * A runtime that runs out often says when it comes back in the failure's own
 * words — "resets in 1h 54m", "try again at 4:19 PM", a `retry-after` header
 * or a `retryAfterMs` field in the provider's JSON — while its meter, when it
 * has one at all, may not be read in time. Without this the usage-limit card
 * said "No reset time known" beside a message that named the time (#2331).
 *
 * The text is agent output and untrusted: it is read for one timestamp and
 * never shown. Only a moment after `now` and within a month of it is
 * believed; anything else is no reset time at all, which the card already
 * says honestly.
 */

/** The furthest a stated reset is believed: past a month it is a misread, not a window. */
const HORIZON_MS = 31 * 24 * 60 * 60_000

const UNIT_MS: Readonly<Record<string, number>> = {
  d: 86_400_000, day: 86_400_000, days: 86_400_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
}

/**
 * "1h 54m", "2 hours and 5 minutes", "45 seconds", "1h54m", "1d3h". A unit ends where no letter follows it — not at
 * a word boundary, which never falls between a unit's letter and the next part's digit — so "5 months" stays unread.
 */
const DURATION = String.raw`(?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])[\s,]*(?:and\s+)?)+`
/** The words that introduce when a limit comes back. */
const LEAD = String.raw`(?:resets?|try(?:ing)?\s+again|retry|available\s+again|back|refreshes|renews)`

const RELATIVE = new RegExp(String.raw`${LEAD}\s+in\s+(?:about\s+|approximately\s+|~\s*)?(${DURATION})`, 'i')
const ISO = String.raw`\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?`
const ABSOLUTE_ISO = new RegExp(String.raw`${LEAD}\s+(?:at|on|after)\s+(${ISO})`, 'i')
const CLOCK = new RegExp(String.raw`${LEAD}\s+(?:at|after)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d:])`, 'i')
/** "try again at Jan 2nd, 2027 3:15 PM": a clock time on a named day, as Codex writes one that is not today's. */
const DATED = new RegExp(String.raw`${LEAD}\s+(?:at|on)\s+([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,\s*(\d{4})(?:,|\s+at)?\s+(\d{1,2}):(\d{2})\s*(am|pm)`, 'i')
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** `"retryAfterMs": 6840000`, the shape a provider error's JSON names it in milliseconds. */
const FIELD_MS = /["']?retry_?after_?ms["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)(?=["'\s,;)}\]]|$)/i
/**
 * `retry-after: 3600`, `"retry_after": 3600` — seconds, as the HTTP header counts them.
 * The number must end the value (a quote, whitespace, comma, semicolon, closing bracket or the end): a date there (`"2026-11-23T12:00:00Z"`) is not 2026 seconds (#2546).
 */
const FIELD_SECONDS = /["']?retry[-_]?after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)(?=["'\s,;)}\]]|$)/i
/** `"resetsAt": 1764000000`, `"reset_at": "2026-11-21T16:19:00Z"`. */
const FIELD_AT = /["']?resets?_?at["']?\s*[:=]\s*["']?([^"',}\s]+)/i

const durationMs = (text: string): number | undefined => {
  let total = 0
  for (const part of text.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
    const unit = UNIT_MS[part[2]!.toLowerCase()]
    if (unit === undefined) return undefined
    total += Number(part[1]) * unit
  }
  return total > 0 ? total : undefined
}

/** An epoch in seconds or milliseconds, or an ISO time. */
const instantOf = (raw: string): number | undefined => {
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw)
    return n > 1e12 ? n : n * 1000
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return undefined
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Minutes east of UTC; null means local, undefined is an unresolved or invalid zone. */
const clockOffset = (tail: string): number | null | undefined => {
  const zone = /^\s*(?:\(\s*)?([a-z+-][a-z0-9_+/:\-]*)/i.exec(tail)?.[1]
  if (!zone || /^(?:today|tomorrow|local|and|on|in|then|please)$/i.test(zone)) return null
  if (/^(?:UTC|GMT)$/i.test(zone)) return 0
  // One or two hour digits: `UTC-5` and `GMT+05:30` both name an offset (#2545).
  const offset = /^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(zone)
  if (!offset) return undefined
  const hours = Number(offset[2]), minutes = Number(offset[3] ?? 0)
  if (hours > 23 || minutes > 59) return undefined
  return (offset[1] === '-' ? -1 : 1) * (hours * 60 + minutes)
}

/** The next occurrence in the stated zone, or on the local clock when none was stated. */
const nextClock = (hour: number, minute: number, meridiem: string | undefined, now: number, tail: string): number | undefined => {
  if (minute > 59) return undefined
  let h = hour
  if (meridiem) {
    if (h < 1 || h > 12) return undefined
    h = (h % 12) + (meridiem.toLowerCase().startsWith('p') ? 12 : 0)
  } else if (h > 23) return undefined
  const offset = clockOffset(tail)
  if (offset === undefined) return undefined
  if (offset !== null) {
    const at = new Date(now + offset * 60_000)
    at.setUTCHours(h, minute, 0, 0)
    if (at.getTime() - offset * 60_000 <= now) at.setUTCDate(at.getUTCDate() + 1)
    return at.getTime() - offset * 60_000
  }
  const at = new Date(now)
  at.setHours(h, minute, 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.getTime()
}

const believable = (at: number | undefined, now: number): number | undefined =>
  at !== undefined && Number.isFinite(at) && at > now && at - now <= HORIZON_MS ? Math.round(at) : undefined

/**
 * The reset a failure's words state, as an epoch in milliseconds, or nothing
 * when they state none that can be believed. A sentence wins over a field in
 * an attached record, which is read only when the sentences say nothing.
 */
export const statedResetOf = (text: string | null | undefined, now: number): number | undefined => {
  if (!text) return undefined
  const said = text.slice(0, 4000)
  const relative = RELATIVE.exec(said)
  const span = relative ? durationMs(relative[1]!) : undefined
  const candidates: (() => number | undefined)[] = [
    () => span === undefined ? undefined : now + span,
    () => { const iso = ABSOLUTE_ISO.exec(said); return iso ? instantOf(iso[1]!.replace(' ', 'T')) : undefined },
    () => {
      const dated = DATED.exec(said), month = dated ? MONTHS.indexOf(dated[1]!.toLowerCase()) : -1
      return dated && month >= 0 ? new Date(Number(dated[3]), month, Number(dated[2]), Number(dated[4]) % 12 + (dated[6]!.toLowerCase() === 'pm' ? 12 : 0), Number(dated[5])).getTime() : undefined
    },
    () => {
      const clock = CLOCK.exec(said)
      // A bare number ("resets at 5") could be anything; a clock time has minutes or a meridiem.
      return clock && (clock[2] !== undefined || clock[3] !== undefined)
        ? nextClock(Number(clock[1]), Number(clock[2] ?? 0), clock[3], now, said.slice(clock.index + clock[0].length)) : undefined
    },
    () => { const at = FIELD_AT.exec(said); return at ? instantOf(at[1]!) : undefined },
    () => { const ms = FIELD_MS.exec(said); return ms ? now + Number(ms[1]) : undefined },
    () => { const seconds = FIELD_SECONDS.exec(said); return seconds ? now + Number(seconds[1]) * 1000 : undefined },
  ]
  for (const candidate of candidates) {
    const found = believable(candidate(), now)
    if (found !== undefined) return found
  }
  return undefined
}

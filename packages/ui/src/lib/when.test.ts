import { describe, expect, it } from 'vitest'
import { fullWhen, shortWhen } from './when'

/* Local-time moments, so the assertions hold in whatever zone the suite runs. */
const local = (year: number, month: number, day: number, hour = 0, minute = 0): number => new Date(year, month - 1, day, hour, minute).getTime()
const time = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const weekday = (at: number): string => new Date(at).toLocaleDateString(undefined, { weekday: 'short' })
const day = (at: number, year = false): string => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })

describe('shortWhen', () => {
  const now = local(2026, 11, 21, 15, 30)

  it('says a moment today by its time alone, from midnight to the last minute', () => {
    for (const at of [local(2026, 11, 21, 0, 0), local(2026, 11, 21, 9, 4), local(2026, 11, 21, 23, 59)]) expect(shortWhen(at, now)).toBe(time(at))
  })

  it('says yesterday by name', () => {
    for (const at of [local(2026, 11, 20, 0, 0), local(2026, 11, 20, 23, 59)]) expect(shortWhen(at, now)).toBe(`Yesterday ${time(at)}`)
  })

  it('says the two to six days before by weekday and time', () => {
    for (const at of [local(2026, 11, 19, 23, 59), local(2026, 11, 15, 0, 0)]) expect(shortWhen(at, now)).toBe(`${weekday(at)} ${time(at)}`)
  })

  it('says anything a week back or more by its date, with no time to misplace', () => {
    const at = local(2026, 11, 14, 23, 59)
    expect(shortWhen(at, now)).toBe(day(at))
    expect(shortWhen(local(2026, 1, 2, 8), now)).toBe(day(local(2026, 1, 2, 8)))
  })

  it('adds the year once the moment is in another one', () => {
    const at = local(2025, 12, 31, 23, 59)
    expect(shortWhen(at, now)).toBe(day(at, true))
    // Across the new year the recent days are still named, not dated.
    expect(shortWhen(at, local(2026, 1, 1, 8))).toBe(`Yesterday ${time(at)}`)
    expect(shortWhen(local(2025, 12, 29, 10), local(2026, 1, 1, 8))).toBe(`${weekday(local(2025, 12, 29, 10))} ${time(local(2025, 12, 29, 10))}`)
  })

  it('says a moment after today by its date, never as today', () => {
    const at = local(2026, 11, 22, 0, 30)
    expect(shortWhen(at, now)).toBe(day(at))
  })

  it('counts calendar days, so a day of 23 or 25 hours moves no boundary', () => {
    // Whatever the zone, the last minute of the day before yesterday is a weekday and
    // the first minute of yesterday is "Yesterday" — on every date of the year.
    for (let month = 1; month <= 12; month++) for (const date of [1, 8, 15, 28]) {
      const noon = local(2026, month, date, 12)
      const yesterday = new Date(2026, month - 1, date - 1, 0, 0).getTime()
      const before = new Date(2026, month - 1, date - 2, 23, 59).getTime()
      const tomorrow = new Date(2026, month - 1, date + 1, 0, 0).getTime()
      expect(shortWhen(yesterday, noon)).toBe(`Yesterday ${time(yesterday)}`)
      expect(shortWhen(before, noon)).toBe(`${weekday(before)} ${time(before)}`)
      expect(shortWhen(tomorrow, noon)).not.toBe(time(tomorrow))
    }
  })
})

describe('fullWhen', () => {
  it('says the whole date and the time', () => {
    const at = local(2026, 11, 21, 17, 33)
    expect(fullWhen(at)).toBe(new Date(at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' }))
    expect(fullWhen(at)).toContain('2026')
  })
})

import { describe, expect, it } from 'vitest'

import { wrapContext, type QueuedMessage } from '@harnessdesk/protocol'

import { describeQueued, pickedSendAt, queuedLabel, sendAtLabel, sendLaterTimes } from './queue'

/**
 * Reading a queued message back into something a person recognises. The rule
 * is that nothing is invented and nothing is hidden: what the user typed is
 * what they see, and whatever else rides along is counted.
 */

const message = (input: QueuedMessage['input']): QueuedMessage => ({
  id: 'q0',
  input,
  queuedAt: 0,
  state: 'queued',
})

describe('describeQueued', () => {
  it('gives back the words that were typed', () => {
    expect(describeQueued([{ type: 'text', text: 'run the tests' }])).toEqual({
      text: 'run the tests',
      attachments: [],
      context: [],
    })
  })

  it('separates resolved context from the words, and keeps it whole', () => {
    const view = describeQueued([
      { type: 'text', text: `${wrapContext('Issue 12', 'the body')}\nfix this` },
    ])
    expect(view.text).toBe('fix this')
    // Whole, because editing this message has to hand it back: a count could
    // only be reported, and the message would go out missing what it carried.
    expect(view.context).toEqual([{ label: 'Issue 12', text: 'the body' }])
  })

  it('names the files and images that ride along', () => {
    const view = describeQueued([
      { type: 'text', text: 'look' },
      { type: 'image', url: 'data:image/png;base64,AA', name: 'shot.png' },
      { type: 'localImage', path: '/w/pics/diagram.png' },
      { type: 'mention', name: 'a.ts', path: '/w/a.ts' },
      { type: 'skill', name: 'review', path: '/w/.skills/review' },
    ])
    expect(view.attachments).toEqual([
      { kind: 'image', name: 'shot.png', path: 'data:image/png;base64,AA' },
      { kind: 'image', name: 'diagram.png', path: '/w/pics/diagram.png' },
      { kind: 'mention', name: 'a.ts', path: '/w/a.ts' },
      { kind: 'skill', name: 'review', path: '/w/.skills/review' },
    ])
  })

  it('keeps typed lookalikes beside a recorded context part', () => {
    const prefix = wrapContext('Git', 'On branch main')
    const typed = `${wrapContext('Other', 'typed words')}\n\nExplain it`
    expect(describeQueued([
      { type: 'text', text: prefix, deskContext: { prefixLength: prefix.length } },
      { type: 'text', text: typed },
    ])).toEqual({ text: typed, context: [{ label: 'Git', text: 'On branch main' }], attachments: [] })
  })
})

describe('queuedLabel', () => {
  it('is the first line with anything in it', () => {
    expect(queuedLabel(message([{ type: 'text', text: '\n\n  the point  \nthe detail' }]))).toBe('the point')
  })

  it('falls back to what the message carries when it has no words', () => {
    expect(queuedLabel(message([{ type: 'mention', name: 'a.ts', path: '/w/a.ts' }]))).toBe('a.ts')
    expect(
      queuedLabel(message([{ type: 'text', text: wrapContext('Issue 12', 'body') }])),
    ).toBe('Context only')
    expect(queuedLabel(message([]))).toBe('Empty message')
  })
})

describe('send later', () => {
  // Local wall-clock times, so the expectations read the way a person would.
  const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime()
  const plain = (text: string): string => text.replace(/\s/g, ' ')

  it('names the choices by the time they land on', () => {
    const now = at(15, 23, 10)
    expect(sendLaterTimes(now)).toEqual({ inAnHour: at(16, 0, 10), tomorrowAtNine: at(16, 9) })
    // Just after midnight "tomorrow" is still the next calendar day.
    expect(sendLaterTimes(at(16, 0, 5)).tomorrowAtNine).toBe(at(17, 9))
  })

  it('says when a timed row goes: today by its time, tomorrow by name, this week by its weekday, then by date', () => {
    const now = at(15, 23)
    expect(plain(sendAtLabel(at(15, 23, 30), now))).toBe('Sends at 11:30 PM')
    expect(plain(sendAtLabel(at(16, 2), now))).toBe('Sends tomorrow, 2:00 AM')
    expect(plain(sendAtLabel(at(16, 9), now))).toBe('Sends tomorrow, 9:00 AM')
    expect(plain(sendAtLabel(at(18, 9), now))).toBe('Sends Fri, 9:00 AM')
    expect(plain(sendAtLabel(at(20, 9), now))).toBe('Sends Sun, 9:00 AM')
    // A week out on a Tuesday is not "Tue": from six days out the row names the date.
    expect(plain(sendAtLabel(at(22, 9), now))).toBe('Sends Dec 22, 9:00 AM')
    expect(sendAtLabel(at(15, 22), now)).toBe('Due now')
  })

  it('reads a picked local date and time, and refuses one in the past or too far out', () => {
    const now = at(15, 23)
    expect(pickedSendAt('2026-12-16T02:00', now)).toEqual({ sendAt: at(16, 2) })
    expect(pickedSendAt('2026-12-15T22:00', now)).toEqual({ problem: 'That time has already passed. Pick a later one.' })
    expect(pickedSendAt('2026-12-23T23:01', now)).toEqual({ problem: 'A message can be scheduled at most 7 days ahead.' })
    expect(pickedSendAt('', now)).toEqual({ problem: 'Pick a date and time.' })
  })
})

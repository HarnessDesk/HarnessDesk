import { sendAtProblem, type QueuedMessage, type UserContent } from '@harnessdesk/protocol'

import { clockFormat } from './limits'

import { noteKey, splitContextContent, wrapContext, type ContextBlock } from './context-envelope'

/**
 * Reading a queued message back.
 *
 * A queued message is `UserContent[]` — the same array that would have gone to
 * the agent — so the row that shows it and the composer that takes it back for
 * editing both need it turned into something a person recognises: the words
 * they typed, and what rode along with them.
 */

/** A waiting message being changed in its row, not saved yet. */
export interface QueueEdit {
  readonly id: string
  readonly text: string
  /** What it carried when the edit began: another now means another window changed it. */
  readonly input: readonly UserContent[]
  /** Which edit of this window it is. */
  readonly attempt: number
  readonly saving?: boolean
}

export interface QueuedAttachment {
  readonly kind: 'image' | 'mention' | 'skill'
  readonly name: string
  readonly path: string
}

export interface QueuedView {
  /** What the user actually typed, with any context envelopes taken out. */
  readonly text: string
  readonly attachments: readonly QueuedAttachment[]
  /**
   * The blocks of context riding along — a plugin chip's resolved output, or
   * marks made on a page. Counted rather than shown in a row, which is one
   * line; kept whole so that editing the message can hand them back as the
   * chips they were, instead of losing what the message promised to carry.
   */
  readonly context: readonly ContextBlock[]
}

export const describeQueued = (input: readonly UserContent[]): QueuedView => {
  const { text, injections: context } = splitContextContent(input)
  const attachments: QueuedAttachment[] = []

  for (const part of input) {
    if (part.type === 'text') {
      continue
    }
    if (part.type === 'image') {
      attachments.push({ kind: 'image', name: part.name ?? 'Image', path: part.url })
      continue
    }
    if (part.type === 'localImage') {
      attachments.push({
        kind: 'image',
        name: part.path.split('/').pop() ?? part.path,
        path: part.path,
      })
      continue
    }
    if (part.type === 'skill' || part.type === 'mention') {
      attachments.push({ kind: part.type, name: part.name, path: part.path })
    }
  }

  return { text, attachments, context }
}

/** The chips that carry a message's attachments and context back into a composer. */
export const queuedChips = ({ attachments, context }: QueuedView) => [
  ...attachments.map(({ kind, name, path }) => ({ name, path, kind: kind === 'mention' ? 'file' as const : kind })),
  ...context.map((block) => ({ name: block.label, path: noteKey(block.label, block.text), kind: 'note' as const, text: wrapContext(block.label, block.text) })),
]

/** One line for a list row: the first line of what was typed, or what it carries. */
export const queuedLabel = (message: QueuedMessage): string => {
  const view = describeQueued(message.input)
  const first = view.text.split('\n').find((line) => line.trim().length > 0)?.trim()
  if (first) return first
  if (view.attachments.length > 0) {
    return view.attachments.map((attachment) => attachment.name).join(', ')
  }
  return view.context.length > 0 ? 'Context only' : 'Empty message'
}

/** The two times Send later offers without asking: an hour from now, and 9:00 tomorrow, local time. */
export const sendLaterTimes = (now: number): { readonly inAnHour: number; readonly tomorrowAtNine: number } => {
  const today = new Date(now)
  return {
    inAnHour: now + 60 * 60_000,
    tomorrowAtNine: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 9, 0, 0, 0).getTime(),
  }
}

/**
 * When a timed row goes, in the fewest words: "Sends at 2:00 AM" today,
 * "Sends tomorrow, 9:00 AM", "Sends Fri, 9:00 AM" later in the week, and
 * "Sends Dec 22, 9:00 AM" from six days out. Days are
 * counted on the calendar, as `shortWhen` does. A time already reached is a
 * message waiting for the turn to end, so it says that instead.
 */
export const sendAtLabel = (sendAt: number, now: number): string => {
  if (sendAt <= now) return 'Due now'
  const date = new Date(sendAt), today = new Date(now)
  const midnight = (days: number): number => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days).getTime()
  const time = clockFormat('time', date)
  if (sendAt < midnight(1)) return `Sends at ${time}`
  if (sendAt < midnight(2)) return `Sends tomorrow, ${time}`
  // A weekday names one day only within the week: six days out, today's own name would read as today.
  if (sendAt < midnight(6)) return `Sends ${clockFormat('weekday', date)}, ${time}`
  return `Sends ${clockFormat('day', date)}, ${time}`
}

/** A `datetime-local` value read as local time, checked by the same rule the host applies. */
export const pickedSendAt = (value: string, now: number): { readonly sendAt: number } | { readonly problem: string } => {
  if (!value) return { problem: 'Pick a date and time.' }
  const sendAt = new Date(value).getTime()
  const problem = sendAtProblem(sendAt, now)
  return problem ? { problem } : { sendAt }
}

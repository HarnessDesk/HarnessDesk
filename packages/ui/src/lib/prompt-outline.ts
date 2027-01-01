import { typedUserText, type Turn } from '@harnessdesk/protocol'

import { sanitizeText } from './sanitize'
import { splitTurn } from './turn-view'

/**
 * The person's own messages in a conversation, as a list to jump along.
 *
 * Read from the turns, never from the DOM: a message the transcript has not
 * rendered, or has folded, is still one the person wrote. The component owns
 * the menu and the scrolling; what counts as an entry, when the list is worth
 * offering and which message a step lands on live here as functions over data.
 */

export interface OutlineEntry {
  readonly turnId: string
  readonly firstLine: string
  readonly at: number | undefined
}

/** Fewer messages than this and scrolling is as quick as a list. */
export const OUTLINE_MIN = 6

/** A first line longer than this is cut at a word and ends in an ellipsis. */
export const LINE_MAX = 100

const cut = (line: string): string => {
  if (line.length <= LINE_MAX) return line
  const head = line.slice(0, LINE_MAX)
  const space = head.lastIndexOf(' ')
  return `${(space > LINE_MAX / 2 ? head.slice(0, space) : head).trimEnd()}…`
}

/** Within this many pixels of the top, a message is the one the reader is on. */
const SLACK = 8

const firstLineOf = (turn: Turn): string => {
  // Only what the transcript renders as the turn's prompt carries the anchor a
  // jump scrolls to, so only that can be listed.
  for (const item of splitTurn(turn).prompt) {
    if (item.type !== 'userMessage') continue
    const words = item.content
      .map(part => part.type === 'text' ? typedUserText([part]) : part.type === 'mention' || part.type === 'skill' ? part.name : '')
      .filter(Boolean)
      .join(' ')
    const line = sanitizeText(words).split('\n').map(one => one.trim()).find(Boolean)
    if (line) return cut(line)
  }
  return ''
}

/** A turn is never changed in place, so a streamed word reads one turn again and not the whole chat. */
const read = new WeakMap<Turn, readonly OutlineEntry[]>()
const entryOf = (turn: Turn): readonly OutlineEntry[] => {
  const known = read.get(turn)
  if (known) return known
  const firstLine = firstLineOf(turn)
  const user = firstLine ? splitTurn(turn).prompt.find(item => item.type === 'userMessage') : undefined
  const entry = firstLine ? [{ turnId: turn.id, firstLine, at: turn.startedAt ?? user?.startedAt ?? undefined }] : []
  read.set(turn, entry)
  return entry
}

export const promptOutline = (turns: readonly Turn[]): readonly OutlineEntry[] => turns.flatMap(entryOf)

export const showsOutline = (entries: readonly OutlineEntry[]): boolean => entries.length >= OUTLINE_MIN

/**
 * The message a step lands on. `top` is each message's distance from the top
 * of the viewport, in reading order: the current one is the last that has
 * reached the top, previous is the one before it, next is the first below.
 */
export const neighbourPrompt = (
  tops: readonly { readonly turnId: string; readonly top: number }[],
  direction: 'previous' | 'next',
): string | null => {
  if (direction === 'next') return tops.find(one => one.top > SLACK)?.turnId ?? null
  const above = tops.filter(one => one.top < -SLACK)
  return above[above.length - 1]?.turnId ?? null
}

/** What the two step shortcuts raise; the conversation the keyboard is in answers it. */
export const PROMPT_STEP_EVENT = 'harnessdesk:prompt-step'

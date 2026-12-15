import { typedUserText, type Turn } from '@harnessdesk/protocol'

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

/** A first line is truncated on screen; this only keeps a pasted wall of text from being carried. */
const LINE_MAX = 200

/** Within this many pixels of the top, a message is the one the reader is on. */
const SLACK = 8

const firstLineOf = (turn: Turn): string => {
  for (const item of turn.items) {
    if (item.type !== 'userMessage') continue
    const words = item.content
      .map(part => part.type === 'text' ? typedUserText([part]) : part.type === 'mention' || part.type === 'skill' ? part.name : '')
      .filter(Boolean)
      .join(' ')
    const line = words.split('\n').map(one => one.trim()).find(Boolean)
    if (line) return line.slice(0, LINE_MAX)
  }
  return ''
}

export const promptOutline = (turns: readonly Turn[]): readonly OutlineEntry[] =>
  turns.flatMap(turn => {
    const firstLine = firstLineOf(turn)
    if (!firstLine) return []
    const user = turn.items.find(item => item.type === 'userMessage')
    return [{ turnId: turn.id, firstLine, at: turn.startedAt ?? user?.startedAt ?? undefined }]
  })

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

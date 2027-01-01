import { typedUserText, type Turn } from '@harnessdesk/protocol'

/**
 * What a conversation looks like from the side.
 *
 * A long transcript has no shape a reader can see. The scrollbar says how far
 * down you are and nothing about what is down there, so finding the turn where
 * something went wrong means scrolling until you recognise it. A mark per
 * message gives the column a shape — where you asked, where it answered, how
 * long each ran — and makes "the bit about the retries" a place rather than a
 * search.
 *
 * Every decision about the rail is here, as a function over data. The
 * component that draws it owns pixels and events and nothing else, so what
 * counts as a mark, when the rail is worth showing and how much of a message
 * is worth previewing can all be tested without a browser.
 */

export type ConversationMark = {
  /** The turn this mark scrolls to. */
  readonly turn: string
  readonly kind: 'prompt' | 'answer'
  /** The first words of it, for the preview a pointer summons. */
  readonly preview: string
}

/**
 * How much of a message the preview carries.
 *
 * Long enough to recognise a turn by, short enough that the card stays a card:
 * roughly three lines at the reading size. The cut is on characters rather
 * than words because a preview is scanned, not read, and a half-word at the
 * end is a cheaper lie than a card that changes height as you move along the
 * rail.
 */
export const PREVIEW_MAX = 280

/**
 * Whether the rail is worth drawing at all.
 *
 * Two conditions, and both matter. A transcript that fits on one screen has
 * nothing to navigate, so the rail would be decoration. A transcript with one
 * exchange in it has nowhere to go but where you already are. Either way the
 * column is better without a thing to move the pointer past.
 */
export const shouldRenderMap = ({
  marks,
  overflows,
}: {
  readonly marks: number
  readonly overflows: boolean
}): boolean => marks >= 2 && overflows

const trim = (text: string): string => text.replace(/\s+/gu, ' ').trim()

/**
 * A code span's — or a fenced block's — content, pulled out before anything
 * else runs and put back untouched at the end. Nothing inside is a marker:
 * a `**` in a glob quoted as code, or a `_` in an identifier, is text, not
 * emphasis, and the only way to be sure is never to look at it.
 */
const CODE_PLACEHOLDER = '\u0000'

const withoutCode = (text: string): { readonly text: string; readonly spans: readonly string[] } => {
  const spans: string[] = []
  const keep = (code: string): string => {
    spans.push(code)
    return `${CODE_PLACEHOLDER}${spans.length - 1}${CODE_PLACEHOLDER}`
  }
  // Fenced first — its own backticks would otherwise be read as inline spans
  // — dropping the fence line and the language tag, keeping the body.
  const unfenced = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, body: string) => keep(body))
  const unspanned = unfenced.replace(/`([^`\n]+)`/g, (_, code: string) => keep(code))
  return { text: unspanned, spans }
}

const restoreCode = (text: string, spans: readonly string[]): string =>
  text.replace(new RegExp(`${CODE_PLACEHOLDER}(\\d+)${CODE_PLACEHOLDER}`, 'g'), (_, index: string) => spans[Number(index)] ?? '')

/** A line's own heading, list or quote marker — every line carries one, not only the message's first. */
const stripLineMarkers = (line: string): string =>
  line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s{0,3}(?:>|[-*+]|\d+[.)])\s+/, '')

/**
 * What may sit just outside an emphasis delimiter and still let it count as
 * one. A letter, a digit, a dot or a slash means the delimiter opened or
 * closed inside a word rather than around one — `__init__.py`, where the
 * `.` right after the closing `__` says this was never emphasis, and
 * `packages/**\/*.css`, where the `/` on both sides of `**` says the same
 * for a glob. `firstSentence` in `group-items.ts` draws the identical line
 * for the same reason: a lone `*` or `_` is left alone entirely, since there
 * is nothing to check it against.
 */
const NOT_WORD = String.raw`[\p{L}\p{N}./]`
const emphasis = (mark: string): RegExp =>
  new RegExp(`(?<!${NOT_WORD})${mark}(\\S(?:[\\s\\S]*?\\S)?)${mark}(?!${NOT_WORD})`, 'gu')

const BOLD_STAR = emphasis('\\*\\*')
const BOLD_UNDERSCORE = emphasis('__')
const STRIKE = emphasis('~~')
/** A link (or image), kept for its own words: the target may itself hold a
 *  balanced pair of parentheses — a wiki URL's `(disambiguation)` — without
 *  leaving a stray `)` in the preview. */
const LINK = /!?\[([^\]]*)\]\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g

/**
 * A message's markdown, gone — what is left is what the words say, not how
 * they are marked up.
 *
 * A hover preview is scanned, not rendered, so the punctuation a renderer
 * would have turned into emphasis is just noise here: `**caution**` reads as
 * a title missing its warning, not as one. Run before the transcript's own
 * whitespace collapse (see `trim` above), on the message's own newlines, so
 * a heading or a list marker is caught on every line it opens, not only the
 * one that happened to survive to the front of the flattened string.
 */
export const stripMarkdown = (text: string): string => {
  const { text: hidden, spans } = withoutCode(text)
  const delined = hidden.split('\n').map(stripLineMarkers).join('\n')
  const unlinked = delined.replace(LINK, '$1')
  const plain = unlinked.replace(BOLD_STAR, '$1').replace(BOLD_UNDERSCORE, '$1').replace(STRIKE, '$1')
  return trim(restoreCode(plain, spans))
}

const promptText = (turn: Turn): string => {
  for (const item of turn.items) {
    if (item.type !== 'userMessage') continue
    const words = item.content
      .map((part) => part.type === 'text'
        ? typedUserText([part])
        : part.type === 'mention' || part.type === 'skill' ? part.name : '')
      .filter(Boolean)
      .join(' ')
    const said = stripMarkdown(words)
    if (said) return said.slice(0, PREVIEW_MAX)
  }
  return ''
}

const longFencePreview = (text: string): string | undefined => {
  const budget = PREVIEW_MAX * 4
  if (text.length < budget) return
  const opening = /(?:^|\n)((?: {0,3}> ?)? {0,32})(?:```|~~~)[\w+#.-]*\n/.exec(text.slice(0, budget))
  if (!opening) return
  const start = opening.index + opening[0].length
  // Transcripts commonly introduce a file before its fence. Both the
  // introduction and the first lines of code fit in a bounded preview.
  const sample = text.slice(start, start + budget)
  if (/[`~]{3}/.test(sample)) return
  const quoted = opening[1]?.includes('>')
  const code = quoted ? sample.replace(/^ {0,3}> ?/gm, '') : sample
  const intro = text.slice(0, opening.index).replace(/^ {0,3}> *$/gm, '')
  const words = trim(stripMarkdown(intro) + ' ' + code)
  if (words.length >= PREVIEW_MAX) return words.slice(0, PREVIEW_MAX)
}

const answerText = (turn: Turn): string => {
  const said: string[] = []
  for (const item of turn.items) {
    if (item.type !== 'assistantMessage' || item.phase === 'commentary') continue
    const words = longFencePreview(item.text) ?? stripMarkdown(item.text)
    if (words) said.push(words)
    if (said.join(' ').length >= PREVIEW_MAX) break
  }
  return said.join(' ').slice(0, PREVIEW_MAX)
}

/**
 * One mark for what was asked and one for what came back.
 *
 * Not one per item: a turn that read nine files would take nine marks and
 * bury the two that a reader is actually looking for. Not one per turn
 * either — the question and the answer are the two things anybody scrolls
 * back to, and they are usually far enough apart on screen to want separate
 * places.
 *
 * A turn with no words on one side contributes no mark for that side, so a
 * turn that only ran a command does not leave a mark that previews nothing.
 */
export const buildMarks = (turns: readonly Turn[]): readonly ConversationMark[] => turns.flatMap(marksOf)

/** A turn is never changed in place, so a streamed word reads one turn again and not the whole chat. */
const read = new WeakMap<Turn, readonly ConversationMark[]>()
const marksOf = (turn: Turn): readonly ConversationMark[] => {
  const known = read.get(turn)
  if (known) return known
  const marks: ConversationMark[] = []
  const asked = promptText(turn)
  if (asked) marks.push({ turn: turn.id, kind: 'prompt', preview: asked })
  const answered = answerText(turn)
  if (answered) marks.push({ turn: turn.id, kind: 'answer', preview: answered })
  read.set(turn, marks)
  return marks
}

/**
 * The dashes that fit the rail, from the first thing said to the last.
 *
 * A dash and its gap are 8px, so a pane holds some ninety of them: a chat of
 * fifty turns. A longer one ran out of the rail at both ends, and what stood in
 * it was the middle of the chat, with no way to its beginning or its end. Past
 * that a dash stands for the stretch around it, spread evenly, so the rail is
 * still the whole conversation seen from the side.
 */
export const spreadMarks = (marks: readonly ConversationMark[], room: number): readonly ConversationMark[] => {
  if (marks.length <= room || room < 2) return marks
  return Array.from({ length: room }, (_, index) => marks[Math.round(index * (marks.length - 1) / (room - 1))]!)
}

/**
 * How far the rail may reach before it touches what it is a picture of.
 *
 * The rail lives in the gutter the reading column leaves, and that gutter is
 * wide in a full window and a few dozen pixels in a narrow pane — a 1440
 * window with the sidebar and the dock open leaves about the same as a 640
 * one. A dash at rest is two steps long for a prompt, and the pointer pushes
 * the nearest one out by as much again; unmeasured, that push drew the dash
 * across the first letters of the transcript.
 *
 * So the rail asks, in the pane's own tokens:
 *
 *   roomy   the dashes start where they always have — the rail's inset, the
 *           mark's inset and the mark's own padding in from the pane's edge —
 *           and there is room for the full push and a gap before the text.
 *   tight   not enough room for that, so the rail moves to the pane's edge
 *           (the dash still starts inside its 24px target), and the push is
 *           cut to what fits, with `cap` holding even a resting dash short of
 *           the gap.
 *   none    not even a resting answer-dash fits; the rail is not drawn,
 *           because a map written over the text it maps helps nobody.
 */
export type RailFit =
  | { readonly fit: 'roomy'; readonly reach: number; readonly cap: null }
  | { readonly fit: 'tight'; readonly reach: number; readonly cap: number }
  | null

/**
 * How far past the hide threshold the gutter must move before the rail
 * appears or goes. The inset is read off a drawn mark, so a rail that is not
 * drawn has to guess it; the guess is the drawn value, and this band means a
 * pixel of disagreement (a hairline the theme thickens, a rounding) still
 * cannot flip the rail on and off at every measure.
 */
export const RAIL_HYSTERESIS = 2

export const railFit = ({
  gutter,
  gap,
  step,
  stroke,
  hairline = 0,
  inset = step + hairline,
  shown = false,
}: {
  /** From the pane's left edge to the reading column's first letter. */
  readonly gutter: number
  /** The least air between the longest dash and the text (`--hd-space-1`). */
  readonly gap: number
  /** The rail's inset and the mark's inset (`--hd-space-2`); also a resting answer. */
  readonly step: number
  /** A resting prompt, and the full push (`--hd-space-3`). */
  readonly stroke: number
  /** A mark's hairline (`--hd-border-width`), for the guess below. */
  readonly hairline?: number
  /** From a mark's edge to its dash: its padding and hairline, as drawn. Guessed as one step and a hairline until the rail is drawn and can say. */
  readonly inset?: number
  /** Whether the rail is drawn now: it stays until the room falls a band below the threshold, and comes back only a band above it. */
  readonly shown?: boolean
}): RailFit => {
  const roomy = gutter - 2 * step - inset - gap
  if (roomy >= stroke + stroke) return { fit: 'roomy', reach: stroke, cap: null }
  const tight = gutter - inset - gap
  if (tight < (shown ? step - RAIL_HYSTERESIS : step + RAIL_HYSTERESIS)) return null
  return { fit: 'tight', reach: Math.max(0, Math.min(stroke, tight - stroke)), cap: tight }
}

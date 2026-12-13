import { openingOf, openingOfContent, opensEnvelope, splitContextContent } from './context-envelope.js'
import type { UserContent } from './items.js'
import type { Session } from './session.js'

/**
 * A conversation's display name. Titles win; otherwise the preview — the
 * first thing the user wrote — with any context block HarnessDesk prepended
 * (a hand-off packet, a referenced conversation) stripped, since that block
 * was written for the model, not for the list. A message that is only blocks —
 * a hand-off sent with nothing typed — is called by its first block's label,
 * the hand-off's, which is how the host, the adapters and the Cursor bridge
 * name it too (`openingOf`, #186).
 */
/**
 * A message that is only a command — `/compact`, `/pence-check`, `/review:pr` — says what to run, not what the
 * conversation is about, so it names nothing (#2416). A command with words after it, or a path, is not bare.
 */
export const isBareCommand = (line: string | null | undefined): boolean =>
  line != null && /^\/[A-Za-z0-9][\w:.-]*$/.test(line.trim())

/**
 * `openingOfContent`, for naming: a message that is only a command names nothing, and the next one may. Judged on the
 * whole typed message, not its first line: `/review` with instructions under it says something.
 */
export const namingOpeningOf = (content: readonly UserContent[]): string => {
  const opening = openingOfContent(content)
  if (!isBareCommand(opening)) return opening
  const typed = splitContextContent(content).text.trim()
  return isBareCommand(typed) ? '' : opening
}

export const sessionLabel = (
  title: string | null | undefined,
  preview: string | null | undefined,
  fallback = 'Untitled session',
): string => {
  const firstLine = (raw: string): string => {
    const text = openingOf(raw)
    // An agent's own title may be a truncated block with no closing tag —
    // the splitter leaves it whole: all envelope, no name. What counts as an
    // envelope is the protocol's to say, not a fourth copy of the pattern
    // here: words that only start with it, `<context-free grammars`, are a
    // name (review of #207, round 1; #224).
    const candidate = opensEnvelope(text) ? '' : text
    return candidate.split('\n').find((line) => line.trim() !== '')?.trim() ?? ''
  }
  const titled = firstLine(title?.trim() ?? '')
  if (titled) return titled
  return firstLine(preview?.trim() ?? '') || fallback
}

/**
 * How the opening message is called, for a row with no name yet, by the rule
 * every adapter's preview follows (`openingOf`): the person's first line, or
 * for a message that's only blocks, the block that says what the
 * conversation is. It reads every text block of a message, because the
 * composer puts attached context in blocks of its own before the typed words.
 * The first message that says anything answers (review of #231).
 */
export const firstAsk = (session: Session): string | null => {
  for (const turn of session.turns) {
    for (const item of turn.items) {
      if (item.type !== 'userMessage') continue
      const opening = namingOpeningOf(item.content)
      if (opening) return opening
    }
  }
  return null
}

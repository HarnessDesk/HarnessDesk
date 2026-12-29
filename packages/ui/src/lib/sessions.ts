import { sessionKey, sessionLabel, type ConversationLineage, type Session, type SessionKey, type SessionSummary } from '@harnessdesk/protocol'

export { firstAsk, sessionLabel } from '@harnessdesk/protocol'

/**
 * Indexed titles keep the person's name when live runtime metadata is older.
 * Live titles fill a missing indexed title; live previews fill out a row whose
 * first ask has not reached the index yet.
 */
export const indexedSessionLabel = (
  indexed: Pick<Session, 'title' | 'preview'>,
  live?: Pick<Session, 'title' | 'preview'>,
  fallback?: string,
): string => sessionLabel(indexed.title ?? live?.title, live?.preview ?? indexed.preview, fallback)

/**
 * What this window calls a conversation, open in it or not; undefined for one it does not know, or that has no words
 * yet. One that changed agents has a part per agent, and goes by its row's name in the list: its first part's.
 */
export const labelInWindow = (
  { history, historyIdentity, sessions, conversationLineages }: {
    readonly history: readonly SessionSummary[]
    readonly historyIdentity: readonly SessionSummary[]
    readonly sessions: ReadonlyMap<SessionKey, Session>
    readonly conversationLineages: ReadonlyMap<SessionKey, ConversationLineage>
  },
  runtime: string,
  id: string,
): string | undefined => {
  const first = conversationLineages.get(sessionKey(runtime, id))?.segments[0] ?? { runtime, sessionId: id }
  const live = sessions.get(sessionKey(first.runtime, first.sessionId))
  const matches = (row: SessionSummary): boolean => row.runtime === first.runtime && row.id === first.sessionId
  const row = history.find(matches) ?? historyIdentity.find(matches) ?? live
  return row && (indexedSessionLabel(row, live, '') || undefined)
}

/** Where the agents and the host cut a conversation's first ask for its preview. */
export const OPENING_CAP = 120

/**
 * A label cut at the preview's cap ends mid-word with nothing to say so
 * ("…starting fr"): a list that draws it on one line hides that behind its
 * own ellipsis, but a heading that wraps it whole shows the cut as if it were
 * the end (kenji-45). This ends such a label at its last whole word, with an
 * ellipsis; a shorter one is left as it is.
 */
export const markOpeningCut = (label: string): string => {
  if (label.length < OPENING_CAP) return label
  const space = label.lastIndexOf(' ')
  const kept = space > OPENING_CAP / 2 ? label.slice(0, space) : label
  return `${kept.replace(/[\s,.;:–—-]+$/u, '')}…`
}

/**
 * Numbers for conversations in one list whose label repeats an earlier one's.
 *
 * Two conversations started side by side on the same ask are named alike by
 * their agent ("Sleep 20 seconds test" twice, blind test round 25), and the
 * list could not tell them apart. The first to start keeps its name; each
 * later one is numbered from 2 in the order they started. Only the list's
 * drawing changes: the agent's name for the conversation is left as it is.
 */
export const repeatedLabelNumbers = (
  rows: readonly { readonly key: string; readonly label: string; readonly createdAt: number }[],
): ReadonlyMap<string, number> => {
  const byLabel = new Map<string, { readonly key: string; readonly createdAt: number }[]>()
  for (const row of rows) {
    const same = row.label.trim().toLocaleLowerCase()
    if (!same) continue
    byLabel.set(same, [...(byLabel.get(same) ?? []), row])
  }
  const numbers = new Map<string, number>()
  for (const alike of byLabel.values()) {
    if (alike.length < 2) continue
    alike.sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key))
    alike.forEach((row, index) => { if (index > 0) numbers.set(row.key, index + 1) })
  }
  return numbers
}

/**
 * How long a name may be where nothing can elide it for us. 60 keeps the
 * Window menu and the Dock's window list readable at their usual widths.
 */
const TITLE_LIMIT = 60

/** Below this a leading sentence is an interjection ("OK.", "Hi."), not a name. */
const MIN_SENTENCE = 16

/** Trailing punctuation that ends a sentence but should not end a name. */
const tidy = (text: string): string => text.replace(/[.:]$/, '').trim()

/**
 * A name short enough for somewhere that cannot shorten it itself.
 *
 * Lists let CSS truncate, so they keep the whole label and stay searchable.
 * A window title has no such luxury, and an untitled conversation is named by
 * whatever the user typed first — routinely a paragraph. Cutting at the first
 * sentence end usually leaves a real phrase, which is the thing a hard slice
 * at the character limit can never do.
 *
 * A dot inside `index.html` or `v1.2` does not end a sentence; only one
 * followed by a space or the end of the line does.
 */
export const shortLabel = (label: string, max = TITLE_LIMIT): string => {
  const trimmed = label.trim()
  const sentence = tidy(trimmed.match(/^[\s\S]*?[.!?:](?=\s|$)/)?.[0] ?? '')
  const candidate = sentence.length >= MIN_SENTENCE && sentence.length <= max ? sentence : trimmed
  if (candidate.length <= max) return tidy(candidate)
  // Land the ellipsis on a word boundary — unless the opening word runs past
  // the limit on its own and there is no boundary to land on.
  const cut = candidate.slice(0, max)
  const space = cut.lastIndexOf(' ')
  const body = space > max / 2 ? cut.slice(0, space) : cut
  return `${body.replace(/[\s,;:.!?—-]+$/, '')}…`
}

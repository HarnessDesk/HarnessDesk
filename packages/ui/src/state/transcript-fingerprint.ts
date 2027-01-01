import { hash } from 'fast-sha256'
import { titledAs, type Session } from '@harnessdesk/protocol'

/** Private, bounded equality key. Never log event bytes or their digest. */
export const transcriptFingerprint = (text: string): string =>
  Array.from(hash(new TextEncoder().encode(text)), byte => byte.toString(16).padStart(2, '0')).join('')

/** An equality fence for all renderer-held session fields, separate from the wire turns identity. */
export const transcriptSessionFingerprint = (value: unknown): string => transcriptFingerprint(JSON.stringify(value, (_key, entry: unknown) => {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
  return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}))

/**
 * The same without what the list says of a conversation, for comparing a held body with the host's snapshot of it. Its
 * name, its archive mark and since when it is quiet change nothing in a body, and the snapshot may not carry them.
 */
export const transcriptBodyFingerprint = ({ title: _title, named: _named, archived: _mark, quietSince: _quiet, ...body }: Session): string => transcriptSessionFingerprint(body)

/** A body, with what the list says of it as `known` has it: a name or an archive mark it is silent about stays as it was. */
export const withListFactsOf = ({ quietSince: _quiet, ...body }: Session, known: Session): Session => ({
  ...(known.title === undefined ? body : titledAs(body, known)),
  ...(known.archived === undefined ? {} : { archived: known.archived }),
  ...(known.quietSince === undefined ? {} : { quietSince: known.quietSince }),
})

/** What a conversation told without its messages says of it. How much of the body is there comes only with a body. */
export const factsOf = ({ turns: _turns, itemsLoaded: _loaded, partialHistory: _partial, historyPending: _pending, ...facts }: Session): Omit<Session, 'turns' | 'itemsLoaded' | 'partialHistory' | 'historyPending'> => facts

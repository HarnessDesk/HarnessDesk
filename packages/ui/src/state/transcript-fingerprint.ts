import { hash } from 'fast-sha256'
import type { Session } from '@harnessdesk/protocol'

/** Private, bounded equality key. Never log event bytes or their digest. */
export const transcriptFingerprint = (text: string): string =>
  Array.from(hash(new TextEncoder().encode(text)), byte => byte.toString(16).padStart(2, '0')).join('')

/** An equality fence for all renderer-held session fields, separate from the wire turns identity. */
export const transcriptSessionFingerprint = (value: unknown): string => transcriptFingerprint(JSON.stringify(value, (_key, entry: unknown) => {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
  return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}))

/**
 * The same without the archive mark, for comparing a held body with the host's snapshot of it. The mark is the list's:
 * archiving changes nothing in a body, and the snapshot does not carry it.
 */
export const transcriptBodyFingerprint = ({ archived: _mark, ...body }: Session): string => transcriptSessionFingerprint(body)

/** A body put back from a snapshot stays archived, or not, as this window knew it. */
export const withArchiveOf = (snapshot: Session, known: Session): Session =>
  known.archived === undefined || known.archived === snapshot.archived ? snapshot : { ...snapshot, archived: known.archived }

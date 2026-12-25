import type { Library, LibraryCopy, LibraryEntry, RuntimeId } from '@harnessdesk/protocol'

/**
 * The copy an install reads from: loadable, and preferably one some agent
 * actually loads — a stranded copy can still be the source when it is the
 * only one, which is exactly the rescue the `.agents` strays need.
 */
export const installSource = (entry: LibraryEntry): LibraryCopy | null => {
  const loadable = entry.copies.filter((copy) => !copy.hollow)
  return loadable.find((copy) => copy.readBy.length> 0) ?? loadable[0] ?? null
}

/**
 * The copy an import *from this agent* carries: the one that agent reads.
 * "Import from Codex" taking some other agent's copy of the same name would
 * be a quiet substitution, however similar the two look.
 */
export const sourceCopy = (entry: LibraryEntry, source: RuntimeId): LibraryCopy | null =>
  entry.copies.find((copy) => !copy.hollow && copy.readBy.includes(source)) ??
  installSource(entry)

/** What one runtime loads that another does not and could be given. The import lists these; the card that leads there waits for one. */
export const importable = (library: Library, source: RuntimeId, target: RuntimeId): readonly LibraryEntry[] => {
  if (source === target) return []
  const sourceIndex = library.runtimes.indexOf(source)
  const targetIndex = library.runtimes.indexOf(target)
  if (sourceIndex === -1 || targetIndex === -1) return []
  return library.entries.filter((entry) => {
    if (entry.reach[sourceIndex]?.state !== 'reaches') return false
    const at = entry.reach[targetIndex]?.state
    if (at !== 'absent' && at !== 'unscanned') return false
    // Anything can only land where the agent has somewhere of its own that it
    // reads and the desk may write — a skills directory, or a config file for
    // its servers. The plan would refuse each of these with a reason, but a
    // list that needs its preview to walk it back was offering too much.
    if (!library.locations.some((one) => one.runtime === target && one.kind === entry.kind && one.scope === 'user' && one.scanned && !one.readOnly)) {
      return false
    }
    if (entry.kind === 'skill') {
      const loadable = entry.copies.filter((copy) => !copy.hollow)
      // Disagreeing copies have no one truth to carry; the row's Resolve
      // flow settles that first, so the bulk import never picks silently.
      if (new Set(loadable.map((copy) => copy.digest)).size> 1) return false
      const copy = sourceCopy(entry, source)
      return copy !== null && !copy.readOnly
    }
    return entry.copies.some((copy) => copy.readBy.includes(source))
  })
}

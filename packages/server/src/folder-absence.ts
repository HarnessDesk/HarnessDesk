/**
 * A project folder that is not where the desk recorded it, said as what it is.
 *
 * Looking at a folder can fail for reasons that have nothing to do with Git: the
 * folder is gone (`ENOENT`, or a file where a folder was: `ENOTDIR`), or this
 * account may not enter it (`EACCES`, `EPERM`), which is what a person who moved
 * to a new macOS account meets at every path under the old home. Those used to
 * reach the person as "Git could not confirm which repository this folder
 * belongs to", which blamed Git for a folder Git never saw. This is the one
 * reading of that failure; `workspace/locate` and the refusals both use it.
 *
 * No imports on purpose: `git-ops` and `workspace` both read it.
 */

export type FolderAbsence = 'missing' | 'unreachable'

/** Gone, not this account's to enter, or neither (null): any other failure is a real one, raised as it was. */
export const folderAbsence = (error: unknown): FolderAbsence | null => {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
  if (code === 'EACCES' || code === 'EPERM') return 'unreachable'
  return null
}

/** The same reading, through an error the host wrapped around the disk's own. */
export const folderAbsenceIn = (error: unknown): FolderAbsence | null =>
  folderAbsence(error) ?? folderAbsence((error as { cause?: unknown } | null)?.cause)

export const folderAbsentMessage = (absence: FolderAbsence, name: string, path: string): string =>
  absence === 'missing'
    ? `${name} isn't at ${path} anymore.`
    : `${name} at ${path} can't be opened from this account.`

/** A refusal a surface can offer the way back from without reading English (`folderAbsent`). */
export class FolderAbsentError extends Error {
  readonly wireCode = 'folderAbsent'
  constructor(readonly absence: FolderAbsence, readonly path: string, name: string, options?: ErrorOptions) {
    super(folderAbsentMessage(absence, name, path), options)
  }
}

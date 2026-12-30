import { folderAbsence } from './folder-absence.js'
import { canonicalDestination } from './git-worktree.js'
import { measureWorkspaceFolder } from './workspace.js'

/**
 * Where a folder is now. `gone` is only said when the disk said so. A disk that does not answer in time is `silent`,
 * and a folder this account may not enter, or whose look failed some other way, is still there: what it is used for
 * refuses it in its own words.
 */
export interface FolderPlace {
  readonly state: 'there' | 'gone' | 'silent'
  /** The folder with its links resolved. As it was spelled while the disk is silent. */
  readonly path: string
}

/** Looks at a folder, and never waits longer than the deadline of `measureWorkspaceFolder`. */
export const folderPlace = async (path: string, measure: typeof measureWorkspaceFolder = measureWorkspaceFolder): Promise<FolderPlace> => {
  const read = await measure(path)
  if (read.settled === 'value') return { state: 'there', path: read.value.path }
  if (read.settled === 'late') return { state: 'silent', path }
  // The disk answered, so the folder above it can be asked where it is.
  return folderAbsence(read.error) === 'missing' ? { state: 'gone', path: await canonicalDestination(path) } : { state: 'there', path }
}

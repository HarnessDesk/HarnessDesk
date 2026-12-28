import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

import { sameWorkspaceFolderIdentity, type FolderWhereabouts, type WorkspaceFolderBinding } from '@harnessdesk/protocol'

import { folderAbsence, folderAbsentMessage } from './folder-absence.js'
import { measureWorkspaceFolder, readWorkspaceFolder, WORKSPACE_FOLDER_TIMEOUT_MS } from './workspace.js'

/**
 * Where a known folder is now (`workspace/locate`). Reads the disk only: no Git
 * runs against a folder that may not be there, and nothing is opened, moved or
 * rewritten — a person chooses the folder found, or locates it themselves.
 */

/** A folder the desk already knows of: a saved workspace, at its chosen spelling and its physical folder. */
export interface KnownFolder {
  readonly path: string
  readonly realPath?: string
  readonly name?: string
  readonly identity?: string
}

const inside = (base: string, path: string): boolean => {
  const step = relative(base, path)
  return step === '' || (step !== '..' && !step.startsWith(`..${sep}`) && !isAbsolute(step))
}

/**
 * The same place under the current home: `/Users/user/code/app` is `/Users/user2/code/app`
 * when the home is `/Users/user2`. Only for a path in a sibling of the home — another
 * account's home beside this one — and never for one already under this home.
 */
export const samePlaceUnderHome = (path: string, home: string): string | null => {
  if (!isAbsolute(path) || !isAbsolute(home)) return null
  if (inside(home, path)) return null
  const parent = dirname(home)
  if (parent === home || !inside(parent, path)) return null
  const rest = relative(parent, path).split(sep).slice(1)
  return rest.length > 0 && rest.every(Boolean) ? join(home, ...rest) : null
}

interface LocateOptions {
  readonly home: string
  readonly known?: readonly KnownFolder[]
  readonly reader?: (path: string) => Promise<WorkspaceFolderBinding>
  readonly deadlineMs?: number
}

/** Each path, in order. The known folders are measured once, and only when one path is gone. */
export const locateFolders = async (paths: readonly string[], options: LocateOptions): Promise<FolderWhereabouts[]> => {
  const { home, known = [], reader = readWorkspaceFolder, deadlineMs = WORKSPACE_FOLDER_TIMEOUT_MS } = options
  const measure = (path: string) => measureWorkspaceFolder(path, reader, deadlineMs)
  let present: Promise<readonly WorkspaceFolderBinding[]> | undefined
  // A known folder still on disk, as measured now: a moved folder keeps its recorded identity.
  const knownPresent = () => present ??= Promise.all(known.map(async entry => {
    const checked = await measure(entry.realPath ?? entry.path)
    return checked.settled === 'value' ? [{ ...checked.value, path: entry.path }] : []
  })).then(found => found.flat())
  const recordFor = (path: string) => known.find(entry => entry.path === path || entry.realPath === path)

  return Promise.all(paths.map(async (path): Promise<FolderWhereabouts> => {
    if (!isAbsolute(path)) return { path, state: 'unknown' }
    const checked = await measure(path)
    if (checked.settled === 'value') return { path, state: 'present' }
    if (checked.settled === 'late') return { path, state: 'unknown' }
    const absence = folderAbsence(checked.error)
    if (!absence) return { path, state: 'unknown' }
    const record = recordFor(path)
    const name = record?.name || basename(path) || path
    let found: string | null = null
    if (record?.identity) {
      const matches = (await knownPresent()).filter(folder => folder.path !== path && sameWorkspaceFolderIdentity(folder.identity, record.identity))
      // A copy of the disk matches too. The recorded disk wins; between two others, neither is offered.
      const moved = matches.find(folder => folder.identity === record.identity)
        ?? (new Set(matches.map(folder => folder.identity)).size === 1 ? matches[0] : undefined)
      if (moved) found = moved.path
    }
    const samePlace = found ? null : samePlaceUnderHome(path, home)
    if (samePlace) {
      const there = await measure(samePlace)
      if (there.settled === 'value') found = samePlace
    }
    return { path, state: absence, message: folderAbsentMessage(absence, name, path), found }
  }))
}

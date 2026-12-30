import type { FolderWhereabouts, WorkspaceEntry } from '@harnessdesk/protocol'

import { shortPath } from './paths'

/** A folder the desk cannot use as it stands: gone, not this account's to enter, or another folder than the one opened. */
export type AbsentFolder = Extract<FolderWhereabouts, { readonly message: string }>

export const absentFolder = (where: FolderWhereabouts | undefined): AbsentFolder | null =>
  where && 'message' in where ? where : null

/** The state, in the word a chip carries on the label's own line (rule 9). */
export const absentFolderChip = (where: AbsentFolder): string =>
  where.state === 'missing' ? 'Folder not found' : where.state === 'changed' ? 'Folder changed' : 'No access'

/**
 * The way back, one click away: the folder found, when the host found one, or the folder picker.
 * `Use …` opens the folder found, exactly as opening it from Settings › Workspaces does. A folder that changed is
 * opened where it is: only the person can say that it is the one they mean.
 */
export const folderWayBack = (where: AbsentFolder, home: string): { readonly kind: 'use'; readonly label: string; readonly path: string; readonly from: string } | { readonly kind: 'locate'; readonly label: string } =>
  where.state === 'changed' ? { kind: 'use', label: 'Open again', path: where.found, from: where.path }
    : where.found ? { kind: 'use', label: `Use ${shortPath(where.found, home)}`, path: where.found, from: where.path } : { kind: 'locate', label: 'Locate folder…' }

/**
 * Takes the way back: opens the folder found, or raises the folder picker every Open Folder uses. A project the person
 * added is still one they added where it is found.
 */
export const takeFolderWayBack = (store: {
  getSnapshot: () => { readonly workspaces: readonly WorkspaceEntry[] }
  openWorkspace: (path: string, how: { readonly chosen: true; readonly added?: true }) => Promise<boolean>
  requestFolderPicker: () => void
}, way: ReturnType<typeof folderWayBack>): void => {
  if (way.kind === 'locate') return store.requestFolderPicker()
  const added = store.getSnapshot().workspaces.some(entry => entry.added && (entry.path === way.from || entry.realPath === way.from))
  void store.openWorkspace(way.path, { chosen: true, ...(added ? { added } : {}) })
}

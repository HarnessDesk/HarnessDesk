import type { FolderWhereabouts } from '@harnessdesk/protocol'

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
export const folderWayBack = (where: AbsentFolder, home: string): { readonly kind: 'use'; readonly label: string; readonly path: string } | { readonly kind: 'locate'; readonly label: string } =>
  where.state === 'changed' ? { kind: 'use', label: 'Open again', path: where.found }
    : where.found ? { kind: 'use', label: `Use ${shortPath(where.found, home)}`, path: where.found } : { kind: 'locate', label: 'Locate folder…' }

/** Takes the way back: opens the folder found, or raises the folder picker every Open Folder uses. */
export const takeFolderWayBack = (store: { openWorkspace: (path: string, how: { readonly chosen: true }) => Promise<boolean>; requestFolderPicker: () => void }, way: ReturnType<typeof folderWayBack>): void => {
  if (way.kind === 'use') void store.openWorkspace(way.path, { chosen: true })
  else store.requestFolderPicker()
}

import type { FolderWhereabouts } from '@harnessdesk/protocol'

import { shortPath } from './paths'

/** A folder the host says is gone or not this account's to enter; anything else is not absent. */
export type AbsentFolder = Extract<FolderWhereabouts, { readonly state: 'missing' | 'unreachable' }>

export const absentFolder = (where: FolderWhereabouts | undefined): AbsentFolder | null =>
  where && (where.state === 'missing' || where.state === 'unreachable') ? where : null

/** The state, in the word a chip carries on the label's own line (rule 9). */
export const absentFolderChip = (where: AbsentFolder): string =>
  where.state === 'missing' ? 'Folder not found' : 'No access'

/**
 * The way back, one click away: the folder found, when the host found one, or the folder picker.
 * `Use …` opens the folder found, exactly as opening it from Settings › Workspaces does.
 */
export const folderWayBack = (where: AbsentFolder, home: string): { readonly kind: 'use'; readonly label: string; readonly path: string } | { readonly kind: 'locate'; readonly label: string } =>
  where.found ? { kind: 'use', label: `Use ${shortPath(where.found, home)}`, path: where.found } : { kind: 'locate', label: 'Locate folder…' }

/** Takes the way back: opens the folder found, or raises the folder picker every Open Folder uses. */
export const takeFolderWayBack = (store: { openWorkspace: (path: string) => Promise<boolean>; requestFolderPicker: () => void }, way: ReturnType<typeof folderWayBack>): void => {
  if (way.kind === 'use') void store.openWorkspace(way.path)
  else store.requestFolderPicker()
}

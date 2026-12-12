import type { WorkspaceFolderBinding } from '@harnessdesk/protocol'
import { savedWorkspaceFolder, type StateStore, type WorkspaceRecord } from './state.js'
import { directFolderPath, sameWorkspaceFolder } from './workspace.js'

export const expectedRecentFolderPath = (entry: WorkspaceRecord): string => savedWorkspaceFolder(entry) ?? directFolderPath(entry.path)

/** Recover the same latest directly named directory, without changing its recency or shell grant. */
export async function recoverRecentWorkspaceFolder(
  state: StateStore, latest: WorkspaceRecord, observed: WorkspaceFolderBinding,
): Promise<WorkspaceRecord | undefined> {
  // A project a backup listed was never measured here; only an explicit open can bind it.
  if (state.state.workspaces[0] !== latest || latest.folderIdentity || latest.fromBackup || !observed.identity) return undefined
  if (!sameWorkspaceFolder(observed, { path: expectedRecentFolderPath(latest) })) return undefined
  return state.rememberWorkspaceFolder(latest, observed.path, observed.identity)
}

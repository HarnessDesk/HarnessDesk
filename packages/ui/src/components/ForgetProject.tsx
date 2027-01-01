import { useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceEntry } from '@harnessdesk/protocol'

import { ConfirmDialog } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'

/**
 * Forgetting a project folder, asked the same way from its row in Settings ›
 * Workspaces and from its own page.
 */
export const FORGET_HINT = 'Drop it from the list. The folder is untouched.'

/** The project in use: the open folder, and from one of the desk's worktrees the checkout it was cut from. It has no Forget. */
export const isProjectInUse = (here: WorkspaceEntry | null, folder: WorkspaceEntry): boolean => here !== null && (
  folder.path === here.path || folder.path === here.realPath ||
  (here.realPath !== undefined && folder.realPath === here.realPath) ||
  (here.deskWorktree === true && here.repo != null && (folder.path === here.repo.root || folder.realPath === here.repo.root)))

/**
 * `forget` drops a folder at once, and asks first only where something goes
 * with it; `question` is that dialog, to be rendered. A change of `page` puts
 * an unanswered one away.
 */
export const useForgetProject = (page: string | null, forgotten?: () => void): {
  readonly forget: (folder: WorkspaceEntry) => void
  readonly question: ReactNode
} => {
  const store = useStore()
  const snapshot = useSnapshot()
  const active = useDestinationActive()
  const [asked, setAsked] = useState<WorkspaceEntry | null>(null)
  useEffect(() => setAsked(null), [active, page])
  const drop = (folder: WorkspaceEntry): void => {
    void store.forgetWorkspace(folder.path)
    forgotten?.()
  }
  return {
    forget: folder => {
      // The one thing kept with a folder that forgetting it drops.
      if (snapshot.approvalsAllowFolders.has(folder.path)) setAsked(folder)
      else drop(folder)
    },
    question: active && asked && <ConfirmDialog
      title={`Forget ${asked.name}?`}
      confirmLabel="Forget"
      tone="destructive"
      onCancel={() => setAsked(null)}
      onConfirm={() => {
        setAsked(null)
        drop(asked)
      }}
    >
      Its Approvals choice, Allow without asking, goes too. The folder and its files stay.
    </ConfirmDialog>,
  }
}

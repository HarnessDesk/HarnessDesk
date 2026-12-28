import { useEffect, useState } from 'react'

import { isBusy, sessionKey, workspaceFolderIdentityKey, type SessionSummary } from '@harnessdesk/protocol'

import { migratedRoots, newSessionRootOf, projectGroupRootOf, workspaceToReopen, type ProjectGroup } from '../lib/projects'
import { projectMenuGit } from '../lib/project-menu-git'
import { isPathInside } from '../lib/paths'
import { teamKeysOf } from '../lib/seat-names'
import { projectActionFolder, requiresWorkspaceOpen } from '../lib/chats'
import { captureForRoot, captureWords } from '../lib/provenance'
import { isDesktop } from '../lib/desktop'
import { absentFolder, folderWayBack, takeFolderWayBack } from '../lib/folder-whereabouts'
import { useFolderWhereabouts } from './useFolderWhereabouts'
import { useSnapshot, useStore } from '../state/context'
import {
  ArchiveIcon,
  BranchIcon,
  ChevronIcon,
  CopyIcon,
  FolderOpenIcon,
  HistoryIcon,
  MoveFolderIcon,
  MoveDownIcon,
  MoveUpIcon,
  PinIcon,
  PlusIcon,
  RetryIcon,
  ResetIcon,
  SettingsIcon,
  TerminalIcon,
  TrashIcon,
  UnpinIcon,
} from './Icons'
import {
  Button,
  Row,
  ContextMenu,
  MenuItem,
  MiddleTruncate,
  MenuNote,
  MenuSeparator,
  PopoverGroupLabel,
  SortableAnnouncer,
  Submenu,
  useMenuClose,
  useSortable,
  type MenuPoint,
} from '../design'
import styles from './WorkspaceMenu.module.css'

/**
 * What can be done to a project, from its row in the sidebar.
 *
 * Grouped the way the verbs group: start something here; get to the folder
 * from outside the app; arrange the list; and, last and in red, the two
 * things that take sessions away. The row itself already opens and closes
 * the group, so the menu does not repeat that.
 *
 * A project is a set of sessions the runtime remembers, not a record of
 * HarnessDesk's own, so "remove" cannot simply delete it: it archives the
 * sessions (the runtime keeps them, out of sight) and forgets the folder.
 * Both destructive rows confirm in place — a second click in the same
 * spot, with the consequence spelled out — rather than in a dialog.
 */

export const WorkspaceMenu = ({
  group,
  current,
  actualRoot,
  at,
  onClose,
  onNewWorktree,
}: {
  group: ProjectGroup
  /** Whether `group` is the folder the app has open right now. */
  current: boolean
  /** Where work starts for this row, including the current folder's opened spelling. */
  actualRoot: string
  at: MenuPoint | null
  onClose: () => void
  /** Raises the new-worktree dialog; it belongs to the list, not to a row. */
  onNewWorktree: (root: string) => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const order = migratedRoots(snapshot.listPrefs.pinned, null, [group])
  /* The arranged run is a sortable order, and this menu's Move rows are its
     keyboard route: a move is the sortable part's request, answered by the
     store and then said out loud in the part's own words, the way a drag or
     ⌥↑/⌥↓ on a sortable row is. The announcer sits beside the menu rather
     than in it: a menu holds menu items, and the sentence has to outlive the
     menu closing. */
  const sortable = useSortable({
    ids: order,
    onMove: (root, to) => {
      const stored = store.getSnapshot().listPrefs.pinned
      if (stored.some(one => one !== root && group.folders.includes(one))) {
        const rest = migratedRoots(stored, null, [group]).filter(one => one !== root)
        store.setListPrefs({ pinned: to < 0 || to > rest.length ? [...rest] : [...rest.slice(0, to), root, ...rest.slice(to)] })
      } else store.moveProject(root, to)
    },
    name: (root) => (root === group.root ? group.name : root),
    left: (root) => `${root === group.root ? group.name : root} is back in automatic order`,
  })
  return (
    <>
      <ContextMenu icons="all" at={at} label={`Actions for ${group.name}`} onClose={onClose}>
        <WorkspaceRows
          group={group}
          current={current}
          actualRoot={actualRoot}
          onNewWorktree={onNewWorktree}
          onMove={sortable.move}
        />
      </ContextMenu>
      <SortableAnnouncer message={sortable.announcement} />
    </>
  )
}

const WorkspaceRows = ({
  group,
  current,
  actualRoot,
  onNewWorktree,
  onMove,
}: {
  group: ProjectGroup
  current: boolean
  actualRoot: string
  onNewWorktree: (root: string) => void
  onMove: (root: string, to: number) => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const close = useMenuClose()
  const [confirming, setConfirming] = useState<'archive' | 'remove' | null>(null)
  const [busy, setBusy] = useState(false)
  // What the question names is what goes, though the rows leave the list one by one meanwhile.
  const [asked, setAsked] = useState<readonly SessionSummary[]>([])
  const unresolved = requiresWorkspaceOpen(snapshot, actualRoot)
  const folder = projectActionFolder(snapshot, actualRoot)
  const path = folder?.path, identity = workspaceFolderIdentityKey(folder?.identity)
  const [failedRead, setFailedRead] = useState<{
    root: string; path?: string; identity?: string; folderAvailable: boolean
  } | null>(null)
  // A folder that is gone is said as gone, with the way back, and Git is never asked about it.
  const located = useFolderWhereabouts([actualRoot])(actualRoot)
  const absent = absentFolder(located)
  const answered = located !== undefined
  const wayBack = absent && folderWayBack(absent, snapshot.home)
  const gitUnavailable = !absent && failedRead?.root === actualRoot && failedRead.path === path && failedRead.identity === identity
  const needsOpen = Boolean(absent) || unresolved || (gitUnavailable && !failedRead.folderAvailable)
  useEffect(() => {
    // Git is asked only once the disk has said the folder is there (or could not say).
    if (unresolved || !answered || absent) return
    let current = true
    void Promise.resolve(store.refreshWorkspaceGit(actualRoot)).then(async ok => {
      if (!current) return
      if (ok !== false) {
        setFailedRead(null)
        return
      }
      // Git can fail in a directory that is still open. Only the folder
      // check decides whether actions such as New session need a reopen.
      const available = path ? await store.transport.request('workspace/verifyFolder', { folder: { path, identity } }).catch(() => null) : true
      if (current) setFailedRead({ root: actualRoot, path, identity, folderAvailable: available === true })
    })
    return () => { current = false }
  }, [store, actualRoot, unresolved, answered, absent, path, identity])

  // Canonical, like `group.root` itself — a workspace opened through an
  // alias (a symlink, or a non-git folder the host now resolves too, #907)
  // never matches `group.root` by its own raw `path`, current or not. Kept
  // as the entry itself, not only whether one exists: forgetting a project
  // has to name the same raw spelling `workspace/open` recorded it under,
  // which for an alias is not `group.root` either.
  const openEntry = snapshot.workspaces.find((workspace) => projectGroupRootOf(workspace) === group.root)
  const opened = openEntry !== undefined
  // The arranged run, and where this project sits in it. -1 means it is not
  // in the run at all: the sort is still deciding where it goes.
  const order = migratedRoots(snapshot.listPrefs.pinned, null, [group])
  const place = order.indexOf(group.root)
  const pinned = place !== -1
  const ready = snapshot.health?.state === 'ready' || snapshot.health?.state === 'idle'
  // A repository is a precondition for a worktree. The group itself does not
  // know; its sessions do, and the open workspace knows for certain. Saved
  // repository metadata also covers projects with no sessions and detached
  // checkouts.
  const { isRepo: hasGit, git } = projectMenuGit(snapshot, actualRoot, current, openEntry, group)
  const isRepo = !needsOpen && !gitUnavailable && (hasGit || Boolean((current ? snapshot.workspace : openEntry)?.repo) ||
    group.sessions.some((summary) => Boolean(summary.repo)))
  const all = group.hiddenSessions ? [...group.sessions, ...group.hiddenSessions] : group.sessions
  // A Team keeps its conversations until it is wrapped, and one that is working finishes first.
  const inTeam = teamKeysOf({ ...snapshot, teams: new Map([...snapshot.teams].filter(([id]) => snapshot.goals.get(id)?.goal.state !== 'wrapped')) })
  const goes = ({ runtime, id, status }: SessionSummary): boolean => {
    const key = sessionKey(runtime, id), live = snapshot.sessions.get(key)
    return !inTeam.has(String(key)) && !(live ? isBusy(live) : status.type === 'active')
  }
  const sessions = all.filter(goes)
  const staying = all.length - sessions.length
  const count = sessions.length
  const wordFor = (rows: readonly SessionSummary[]): string => rows.length === 1 ? '1 session' : `${rows.length} sessions`
  const ask = (question: 'archive' | 'remove'): void => { setAsked(sessions); setConfirming(question) }
  /* How capture is going, for the repository this project is homed in. It is
     said here, in one item, and not on the project's row: the row says which
     project it is. A clone's capture is a different repository's, so only the
     folders that contain the home are asked; a healthy capture says nothing. */
  const capture = group.folders
    .filter((folder) => isPathInside(group.root, folder))
    .map((folder) => captureForRoot(folder, snapshot.captureHealth, snapshot.workspaces))
    .find((health) => health !== undefined && health.state !== 'healthy')

  /* Past the end of the arranged run is back into the sort (the store
     unpins it); anywhere in it is a place in the run. */
  const move = (to: number): void => onMove(group.root, to)

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try {
      await work()
    } finally {
      setBusy(false)
      close()
    }
  }

  if (confirming) {
    const remove = confirming === 'remove'
    // One that began to work while the question was open stays too.
    const now = busy ? asked : asked.filter(goes)
    const going = wordFor(now)
    return (
      <div className={styles.confirm} role="group" aria-label={remove ? 'Remove project' : 'Archive sessions'}>
        <PopoverGroupLabel>
          {remove ? `Remove ${group.name}?` : `Archive ${going}?`}
        </PopoverGroupLabel>
        <MenuNote>
          {[remove
            ? now.length === 0 ? 'The folder leaves this list. Its files stay.' : `The folder leaves this list and its files stay. ${going} ${now.length === 1 ? 'moves' : 'move'} to Archive.`
            : now.length === 0 ? '' : now.length === 1 ? 'It moves to Archive.' : 'They move to Archive.',
          staying > 0 && `${staying} in a Team or still working ${staying === 1 ? 'stays' : 'stay'}.`,
          now.some((summary) => summary.worktree?.state === 'present') && 'Their worktrees go as Settings › Archive says.'].filter(Boolean).join(' ')}
        </MenuNote>
        <div className={styles.confirmActions}>
          <Button
            variant="ghost" size="sm"
            disabled={busy}
            onClick={() => setConfirming(null)}
          >
            Cancel
          </Button>
          <Button
            variant="destructive" size="sm"
            disabled={busy || (remove ? staying > 0 : now.length === 0)}
            onClick={() =>
              void run(async () => {
                setAsked(now)
                await store.archiveSessions(now)
                if (remove && openEntry) await store.forgetWorkspace(openEntry.path)
              })
            }
          >
            {busy ? 'Working…' : remove ? 'Remove' : 'Archive'}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <>
      {absent ? <MenuNote>{absent.message}</MenuNote>
        : needsOpen && <MenuNote>Open the workspace to confirm which folder to use.</MenuNote>}
      {wayBack && (
        <MenuItem
          icon={<FolderOpenIcon size={14} />}
          label={wayBack.label}
          title={wayBack.kind === 'use' ? wayBack.path : 'Choose where this project is now.'}
          onSelect={() => takeFolderWayBack(store, wayBack)}
        />
      )}
      <MenuItem
        icon={<PlusIcon size={14} />}
        label="New session"
        hint={current || needsOpen ? undefined : 'Switches to this folder first.'}
        disabled={needsOpen || !ready}
        onSelect={() => void store.startSessionIn(current ? newSessionRootOf(snapshot.workspace, actualRoot) : actualRoot)}
      />
      {!isRepo ? (
        <MenuItem
          icon={<BranchIcon size={14} />}
          label="New worktree…"
          title={needsOpen ? undefined : 'Its own checkout on its own branch.'}
          disabled={needsOpen || (gitUnavailable ? 'Git status could not be read.' : 'Requires a Git repository.')}
          onSelect={() => onNewWorktree(actualRoot)}
        />
      ) : git?.branch && git.sha === null ? (
        <Row title="Make a first commit to work in a worktree" control={
          <Button variant="quiet" size="sm" onClick={() => { close(); store.askCommit(actualRoot) }}>Commit</Button>
        } />
      ) : <MenuItem
          icon={<BranchIcon size={14} />}
          label="New worktree…"
          title="Its own checkout on its own branch."
          disabled={!ready ? 'Connect a runtime first.' : false}
          onSelect={() => onNewWorktree(actualRoot)}
        />}
      <MenuSeparator />

      {(!current || needsOpen) && !absent && (
        <MenuItem
          icon={<FolderOpenIcon size={14} />}
          label="Open workspace"
          title="Make this the folder the app works in."
          onSelect={() => void store.openWorkspace(workspaceToReopen(group.root, snapshot.workspaces))}
        />
      )}
      {isDesktop() && (
        <MenuItem
          icon={<FolderOpenIcon size={14} />}
          label="Reveal in Finder"
          disabled={needsOpen || (!(opened || current) && 'Open the workspace first.')}
          onSelect={() => void store.revealWorkspace(actualRoot)}
        />
      )}
      <MenuItem
        icon={<TerminalIcon size={14} />}
        label="Open terminal"
        disabled={needsOpen || !ready}
        onSelect={() => void store.openTerminal({ cwd: actualRoot })}
      />
      {isRepo && (
        <MenuItem
          icon={<HistoryIcon size={14} />}
          label="History"
          title="Commits, branches and tags, in a pane."
          onSelect={() => store.openGitHistory(actualRoot)}
        />
      )}
      <MenuItem
        icon={<CopyIcon size={14} />}
        label="Copy path"
        hint={<MiddleTruncate>{actualRoot}</MiddleTruncate>}
        title={actualRoot}
        onSelect={() => void navigator.clipboard?.writeText(actualRoot)}
      />
      <MenuItem
        icon={<SettingsIcon size={14} />}
        label="Project settings"
        title={needsOpen ? undefined : 'Its own Agents, on a page of its own.'}
        disabled={needsOpen && !absent}
        onSelect={() => store.askSettings('workspaces', group.root)}
      />
      {/* The control is the one the project's page offers beside this state:
          retry while capture is on, turn it on while it is off. The host's own
          reason and next step are on hover — a fact that varies, in the host's
          words, which the row has not earned a line for. */}
      {!needsOpen && capture && (
        <MenuItem
          icon={<RetryIcon size={14} />}
          label={`Capture ${captureWords(capture).label.toLowerCase()}`}
          value={capture.enabled ? 'Retry' : 'Turn on'}
          title={`${capture.reason} ${capture.nextStep}`}
          onSelect={() => {
            void (capture.enabled ? store.retryCapture(capture.project) : store.setCapture(capture.project, true)).catch(() =>
              store.notice('warning', capture.enabled ? 'Capture could not be retried.' : 'The capture preference could not be saved.'),
            )
          }}
        />
      )}

      <MenuSeparator />

      {/* The same move the drag makes, for a keyboard. A project that is not
          in the arranged run yet joins it at the end, which is still above
          everything the sort is ordering — so one press does something, and
          the next two are the ordinary step. */}
      <MenuItem
        icon={pinned ? <UnpinIcon size={14} /> : <PinIcon size={14} />}
        label={pinned ? 'Unpin' : 'Pin'}
        onSelect={() => {
          const stored = store.getSnapshot().listPrefs.pinned
          if (stored.some(root => root !== group.root && group.folders.includes(root))) {
            store.setListPrefs({ pinned: stored.filter(root => !group.folders.includes(root)) })
          } else store.togglePinned(group.root)
        }}
      />
      <Submenu icons="all" icon={<MoveFolderIcon size={14} />} label="Move" wide>
        <MenuItem
          icon={<MoveUpIcon size={14} />}
          label="Move up"
          keepOpen
          disabled={place === 0 ? 'Already first.' : false}
          onSelect={() => move(place === -1 ? order.length : place - 1)}
        />
        <MenuItem
          icon={<MoveDownIcon size={14} />}
          label="Move down"
          keepOpen
          disabled={place === order.length - 1 ? 'Already last.' : false}
          onSelect={() => move(place === -1 ? order.length : place + 1)}
        />
        <MenuItem
          icon={<ResetIcon size={14} />}
          label="Restore automatic order"
          keepOpen
          disabled={!pinned ? 'Already in automatic order.' : false}
          onSelect={() => move(-1)}
        />
      </Submenu>

      <MenuSeparator />

      <MenuItem
        icon={<ArchiveIcon size={14} />}
        label={`Archive ${wordFor(sessions)}…`}
        disabled={count === 0}
        keepOpen
        onSelect={() => ask('archive')}
      />
      <MenuItem
        icon={<TrashIcon size={14} />}
        label="Remove project…"
        danger
        keepOpen
        disabled={staying > 0 && (all.some(one => inTeam.has(String(sessionKey(one.runtime, one.id)))) ? 'Wrap its Team first.' : 'A session here is still working.')}
        onSelect={() => ask('remove')}
      />
    </>
  )
}

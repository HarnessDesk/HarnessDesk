import { useEffect, useRef, useState } from 'react'

import { isBusy, sessionKey, workspaceFolderIdentityKey, type SessionSummary } from '@harnessdesk/protocol'

import { groupHolding, migratedRoots, newSessionRootOf, projectGroupRootOf, workspaceToReopen, type ProjectGroup } from '../lib/projects'
import { projectMenuGit } from '../lib/project-menu-git'
import { isPathInside } from '../lib/paths'
import { teamKeysOf } from '../lib/seat-names'
import { projectActionFolder, requiresWorkspaceOpen } from '../lib/chats'
import { captureForRoot, captureWords } from '../lib/provenance'
import { isDesktop } from '../lib/desktop'
import { absentFolder, folderWayBack, takeFolderWayBack } from '../lib/folder-whereabouts'
import { folderToOpenAgain, missingSessionFolder } from '../lib/session-folders'
import { recreatableWorktree } from '../lib/session-worktree'
import { presentWorktree, worktreesAsked } from '../lib/worktree-words'
import { useFolderWhereabouts } from './useFolderWhereabouts'
import type { AppSnapshot } from '../state/store'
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
 * A chat that changed agents cannot be archived, so it stays, and the
 * question says where it is found. Both destructive rows confirm in place — a
 * second click in the same spot, with the consequence spelled out — rather
 * than in a dialog.
 */

export const WorkspaceMenu = ({
  group,
  current,
  actualRoot,
  teamHere = false,
  at,
  onClose,
  onNewWorktree,
  onTaking,
}: {
  group: ProjectGroup
  /** Whether `group` is the folder the app has open right now. */
  current: boolean
  /** Where work starts for this row, including the current folder's opened spelling. */
  actualRoot: string
  /** A Team draws a row in this project. */
  teamHere?: boolean
  at: MenuPoint | null
  onClose: () => void
  /** Raises the new-worktree dialog; it belongs to the list, not to a row. */
  onNewWorktree: (root: string) => void
  /** Rows are about to leave the list, on this project's question; what it answers is called once they have. */
  onTaking?: (root: string) => () => void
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
          teamHere={teamHere}
          onNewWorktree={onNewWorktree}
          onTaking={onTaking}
          onMove={sortable.move}
        />
      </ContextMenu>
      <SortableAnnouncer message={sortable.announcement} />
    </>
  )
}

const linkedProjectSession = (snapshot: AppSnapshot, row: SessionSummary): boolean =>
  row.conversation !== undefined || snapshot.conversationLineages.has(sessionKey(row.runtime, row.id))

/** Whether a Team or a running turn holds a conversation, in whichever of its parts. */
const heldProjectSession = (snapshot: AppSnapshot) => {
  const inTeam = teamKeysOf({ ...snapshot, teams: new Map([...snapshot.teams].filter(([id]) => snapshot.goals.get(id)?.goal.state !== 'wrapped')) })
  return (row: SessionSummary): boolean => {
    if (row.status.type === 'active' || (row.teamId && snapshot.goals.get(row.teamId)?.goal.state !== 'wrapped')) return true
    const own = sessionKey(row.runtime, row.id)
    const parts = (row.conversation ?? snapshot.conversationLineages.get(own))?.segments ?? []
    return [own, ...parts.map(part => sessionKey(part.runtime, part.sessionId))].some(key => {
      const live = snapshot.sessions.get(key)
      return inTeam.has(key) || (live !== undefined && isBusy(live))
    })
  }
}

const canArchiveProjectSession = (snapshot: AppSnapshot) => {
  const held = heldProjectSession(snapshot)
  return (row: SessionSummary): boolean => !linkedProjectSession(snapshot, row) && !held(row)
}

/**
 * What the Remove question says of the chats that changed agents: how many
 * stay, and where the list has them afterwards. A pinned one is under Pinned,
 * and one whose folder is gone is listed only while searching.
 */
const stayingChats = (snapshot: AppSnapshot, rows: readonly SessionSummary[]): string => {
  const one = rows.length === 1
  const pinned = rows.filter(row => snapshot.listPrefs.pinnedSessions.includes(sessionKey(row.runtime, row.id))).length
  const listed = rows.every(row => row.folderReplaced !== undefined || recreatableWorktree(row) || !missingSessionFolder(row, snapshot))
  const where = !listed ? `; search finds ${one ? 'it' : 'them'}`
    : pinned === rows.length ? ', under Pinned' : pinned > 0 ? ', under Pinned and Other projects' : ', under Other projects'
  return `${one ? '1 conversation that changed agents stays' : `${rows.length} conversations that changed agents stay`}${where}.`
}

const WorkspaceRows = ({
  group,
  current,
  actualRoot,
  teamHere,
  onNewWorktree,
  onTaking,
  onMove,
}: {
  group: ProjectGroup
  current: boolean
  actualRoot: string
  teamHere: boolean
  onNewWorktree: (root: string) => void
  onTaking: ((root: string) => () => void) | undefined
  onMove: (root: string, to: number) => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const close = useMenuClose()
  const [confirming, setConfirming] = useState<'archive' | 'remove' | null>(null)
  const [archiving, setArchiving] = useState<readonly SessionSummary[] | null>(null)
  // What the question names is what goes, though the rows leave the list one by one meanwhile.
  const [asked, setAsked] = useState<readonly SessionSummary[] | null>(null)
  // What the desk knows of their worktrees, read with them.
  const [facts, setFacts] = useState<Awaited<ReturnType<typeof store.readWorktreeFacts>> | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const reading = useRef<AbortController | null>(null)
  useEffect(() => () => reading.current?.abort(), [])
  const unresolved = requiresWorkspaceOpen(snapshot, actualRoot)
  const folder = projectActionFolder(snapshot, actualRoot)
  const path = folder?.path, identity = workspaceFolderIdentityKey(folder?.identity)
  const [failedRead, setFailedRead] = useState<{
    root: string; path?: string; identity?: string; folderAvailable: boolean
  } | null>(null)
  /* New session and Copy path take the project's folder, not the checkout the
     open chat happens to work in. Any other opened folder is kept as it was
     captured: a row's recorded spelling can lead elsewhere since. */
  const projectFolder = current ? newSessionRootOf(snapshot.workspace, actualRoot) : actualRoot
  // A folder that is gone is said as gone, with the way back, and Git is never asked about it.
  const whereabouts = useFolderWhereabouts([actualRoot, projectFolder])
  const located = whereabouts(actualRoot)
  /* Where the host found a project folder that moved, that is the path worth
     copying. A folder that is gone with nowhere found leaves no path to give. */
  const projectGone = absentFolder(whereabouts(projectFolder))
  const copiedPath = projectGone ? projectGone.found : projectFolder
  const absent = absentFolder(located)
  const replaced = absent ? undefined : group.sessions.find(row => row.folderReplaced && !row.repo?.worktree)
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
  const wordFor = (count: number): string => count === 1 ? '1 conversation' : `${count} conversations`
  const ask = (question: 'archive' | 'remove'): void => {
    reading.current?.abort()
    const request = new AbortController()
    reading.current = request
    setAsked(null)
    setReadFailed(false)
    setConfirming(question)
    void store.readProjectSessions(group, request.signal).then(async rows => {
      const paths = [...new Set(rows.flatMap(row => presentWorktree(row)?.path ?? []))]
      const found = paths.length ? await store.readWorktreeFacts(paths) : null
      if (request.signal.aborted) return
      setFacts(found)
      setAsked(rows)
    }).catch(() => {
      if (!request.signal.aborted) setReadFailed(true)
    })
  }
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

  if (confirming) {
    const remove = confirming === 'remove'
    const busy = archiving !== null
    const now = archiving ?? asked?.filter(canArchiveProjectSession(snapshot)) ?? []
    const goingRows = new Set(now)
    const staying = asked?.filter(row => !goingRows.has(row)) ?? []
    const linked = staying.filter(row => linkedProjectSession(snapshot, row)).length
    const held = staying.length - linked
    /* Remove goes ahead past a chat that changed agents, which stays; it waits for what a Team or a running turn holds,
       and for a Team's row, which would keep the project where it is. */
    const isHeld = heldProjectSession(snapshot)
    const kept = remove ? staying.filter(row => linkedProjectSession(snapshot, row) && !isHeld(row)) : []
    const waiting = staying.length - kept.length
    const blocked = waiting > 0 || (teamHere && kept.length > 0)
    const going = wordFor(now.length)
    // A pin says "keep this where I see it", so a question that takes pinned ones says that it does.
    const goingPinned = now.filter(row => snapshot.listPrefs.pinnedSessions.includes(sessionKey(row.runtime, row.id))).length
    const worktrees = facts && !(remove && blocked) && worktreesAsked({ going: now, staying, ...facts })
    return (
      <div className={styles.confirm} role="group" aria-label={remove ? 'Remove project' : 'Archive conversations'}>
        <PopoverGroupLabel>
          {remove ? `Remove ${group.name}?` : now.length === 0 ? 'Archive conversations' : `Archive ${going}?`}
        </PopoverGroupLabel>
        {asked === null ? <MenuNote><span role="status">
          {readFailed ? 'The project’s conversations could not be counted.' : 'Counting project conversations…'}
        </span></MenuNote> : <MenuNote>
          {[remove
            ? blocked ? 'Finish the work in this project before removing it.'
              : kept.length > 0 ? ['Files stay.', now.length > 0 && `${going} ${now.length === 1 ? 'moves' : 'move'} to Archive.`].filter(Boolean).join(' ')
                : now.length === 0 ? 'The folder leaves this list. Its files stay.'
                  : `The folder leaves this list and its files stay. ${going} ${now.length === 1 ? 'moves' : 'move'} to Archive.`
            : now.length === 0 ? 'No conversations are available to archive.' : now.length === 1 ? 'It moves to Archive.' : 'They move to Archive.',
          goingPinned > 0 && (now.length === 1 ? 'It is pinned.' : `${goingPinned} of them ${goingPinned === 1 ? 'is' : 'are'} pinned.`),
          remove ? waiting > 0 && `${waiting} in a Team or still working ${waiting === 1 ? 'stays' : 'stay'}.`
            : held > 0 && `${held} in a Team or still working ${held === 1 ? 'stays' : 'stay'}.`,
          !remove && linked > 0 && (linked === 1 ? '1 conversation that changed agents stays.' : `${linked} conversations that changed agents stay.`),
          worktrees,
          !blocked && kept.length > 0 && stayingChats(snapshot, kept),
          remove && !blocked && snapshot.workspaces.some(entry => snapshot.approvalsAllowFolders.has(entry.path) && groupHolding([group], entry)) && 'Its Approvals choice goes too.'].filter(Boolean).join(' ')}
        </MenuNote>}
        <div className={styles.confirmActions}>
          <Button
            variant="ghost" size="sm"
            disabled={busy}
            onClick={() => {
              reading.current?.abort()
              setConfirming(null)
            }}
          >
            Cancel
          </Button>
          <Button
            variant={readFailed ? 'quiet' : 'destructive'} size="sm"
            disabled={!readFailed && (asked === null || busy || (remove ? blocked : now.length === 0))}
            onClick={() => {
              if (readFailed) {
                ask(confirming)
                return
              }
              setArchiving(now)
              const taken = onTaking?.(group.root)
              const opened = store.getSnapshot().workspace
              const stillCan = (row: SessionSummary): boolean => canArchiveProjectSession(store.getSnapshot())(row)
              void (remove ? store.archiveSessions(now, stillCan, { forgetting: true }) : store.archiveSessions(now, stillCan)).then(async complete => {
                if (!remove || !complete) return
                // Every saved folder that names the project, the open one too: one left behind still names it.
                const { workspace, workspaces } = store.getSnapshot()
                const saved = new Set([workspace, ...workspaces].flatMap(entry => entry && groupHolding([group], entry) ? [entry.path] : []))
                for (const path of saved) await store.forgetWorkspace(path)
                const pinned = store.getSnapshot().listPrefs.pinned
                const left = pinned.filter(root => migratedRoots([root], opened, [group])[0] !== group.root)
                if (left.length !== pinned.length) store.setListPrefs({ pinned: left })
              }).finally(() => {
                setArchiving(null)
                close()
                taken?.()
              })
            }}
          >
            {readFailed ? 'Retry' : busy ? 'Working…' : remove ? 'Remove' : 'Archive'}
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
        onSelect={() => void store.startSessionIn(projectFolder)}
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

      {((!current || needsOpen) && !absent || replaced) && (
        <MenuItem
          icon={<FolderOpenIcon size={14} />}
          label={replaced ? 'Open again' : 'Open workspace'}
          title={replaced ? 'Folder changed. Open it again to use it.' : 'Make this the folder the app works in.'}
          onSelect={() => void store.openWorkspace(replaced ? folderToOpenAgain(replaced, snapshot.workspaces) : workspaceToReopen(group.root, snapshot.workspaces), { chosen: true })}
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
        hint={copiedPath === null ? undefined : <MiddleTruncate>{copiedPath}</MiddleTruncate>}
        title={copiedPath ?? undefined}
        disabled={copiedPath === null}
        onSelect={() => { if (copiedPath !== null) void navigator.clipboard?.writeText(copiedPath) }}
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
        label="Archive conversations…"
        keepOpen
        onSelect={() => ask('archive')}
      />
      <MenuItem
        icon={<TrashIcon size={14} />}
        label="Remove project…"
        danger
        keepOpen
        onSelect={() => ask('remove')}
      />
    </>
  )
}

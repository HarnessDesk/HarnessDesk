import { activeSegmentKey, conversationRows, newestSegmentFinished, rowSegmentKey, segmentKey } from '../state/conversation'
import { draftIdOf, type DraftStart } from '../state/snapshot'
import { sessionVisible } from '../state/session-visible'
import { isChatFolder, requiresWorkspaceOpen } from '../lib/chats'
import { conversationOrder, type ConversationAttention } from '../lib/conversation-order'
import { useHeldOrder } from '../lib/held-order'
import { useRevealOpened } from '../lib/reveal-opened'
import { onWindowReturn } from '../lib/window-return'
import { useRowRoom, type FoldedList } from '../lib/row-room'
import { stayingProjects, useKeepStaying } from '../lib/staying-projects'
import { selectOnFocus } from '../lib/select-on-focus'
import { teamsInput } from '../lib/teams-snapshot'
import { goneProjectFolders, roomsByProjectFor } from '../lib/room-folders'
import { MiddleTruncate, ROW_STATE_TITLE, SidebarMenuState } from '../design'
import { teamInSidebar, teamListRow, type TeamListRow, type TeamListState } from '../lib/teams-list'
import {
  Button,
  ConfirmDialog,
  Note,
  NoteList,
  LeftColumnBulkBar,
  Chip,
  ContextMenu,
  Dot,
  FRAME,
  LeftColumnList,
  LeftColumnRename,
  LeftColumnGroup,
  LeftColumnSectionHead,
  LeftColumnListOptions,
  LeftColumnRow,
  type LeftColumnTrail,
  Input,
  Menu,
  MenuItem,
  MenuLabel,
  MenuNote,
  MenuSeparator,
  Popover,
  Separator,
  Spinner,
  LeftColumnSeats,
  Submenu,
  Text,
  buttonVariants,
  useContextMenu,
} from '../design'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type MouseEvent as ReactMouseEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'

import { asksQuestion, isBusy, sessionKey, sessionId, runtimeId, seatModelWords, sessionModel, type RuntimeInfo, type Session, type SessionId, type SessionKey, type SessionSummary, type TeamState, type WorkspaceEntry, type Titled } from '@harnessdesk/protocol'
import { childrenOfSession } from '../lib/subagent-flow'

import { agentGroups, agentKey, agentKeyOf } from '../lib/accounts'
import { measuredSessionFolder, missingSessionFolder, sessionFolderRecord } from '../lib/session-folders'
import { currentIsWorktree, folderName, groupByProject, groupHolding, isWorktreeSession, migratedRoots, newSessionRootOf, onlyChangedAgentsHold, projectGroupRootOf, projectRootOf, repositoryOf, roomGroupRootOf, seatProjectsOf, type ProjectGroup } from '../lib/projects'
import { backgroundFailureLabel } from '../lib/tasks'
import { countOf, wentWithPackages } from '../lib/archived'
import { whereNamesDiffer } from '../lib/name-cut'
import { firstAsk, indexedSessionLabel, indexedSessionOpening, repeatedLabelNumbers, sessionLabel } from '../lib/sessions'
import { recreatableWorktree } from '../lib/session-worktree'
import { seatLabelsOf, teamKeysOf } from '../lib/seat-names'
import { captureForRoot } from '../lib/provenance'
import { teamSeats, hasConversation, seatDisplayName, numberRepeatedSeatLabels } from '../lib/team-seats'
import { goalRunOf } from '../lib/goal-run'
import { goalName } from '../lib/goals'
import { selectedProjectRowIndex } from '../lib/sidebar-project-selection'
import { quietDuration, quietSinceOf } from '../lib/quiet-runs'
import { ACTIVE_STATES, TRACE_LABEL, traceOf } from '../lib/trace'
import { limitWords } from '../lib/turn-error'
import { findPane, panes } from '../state/layout'
import { sanitizeText } from '../lib/sanitize'

import { useSnapshot, useSnapshotSelector, useStore } from '../state/context'
import type { AppSnapshot, AppStore } from '../state/store'
import {
  ArchiveIcon,
  AgentIcon,
  BulletIcon,
  ClockIcon,
  CollapseAllIcon,
  CopyIcon,
  CrossIcon,
  EveryoneIcon,
  ExpandAllIcon,
  FolderGoneIcon,
  ForkIcon,
  PencilIcon,
  PanelIcon,
  PinIcon,
  SlidersIcon,
  SortNameIcon,
  SubagentIcon,
  TeamIcon,
  TrashIcon,
  UnpinIcon,
} from './Icons'
import { SessionHoverCard } from './AgentCards'
import { RuntimeMark } from './RuntimeBrandIcons'
import { DeleteSession } from './DeleteSession'
import { WorkspaceMenu } from './WorkspaceMenu'
import { EmptyProject } from './EmptyProject'
import { useTeamActions } from './TeamActions'
import { useProjectRepositories } from './useProjectRepositories'
import { useFolderWhereabouts } from './useFolderWhereabouts'
import { absentFolder, absentFolderChip } from '../lib/folder-whereabouts'
import { tellApart } from '../lib/session-branches'

/**
 * The session list, grouped by the folder each session belongs to.
 *
 * Grouping by workspace rather than by date because that is how the work is
 * actually divided: someone with four projects wants their sessions separated by
 * project, and "yesterday" spanning three codebases is not a useful grouping.
 * Recency still orders both the groups and the sessions inside them.
 */


const quietMark = (since: number, now: number, prefix?: string): LeftColumnTrail => ({
  kind: 'mark', label: 'Quiet', icon: <ClockIcon size={16} />, prefix,
  title: `${quietDuration(since, now)} It may still be working. Open it to check.`,
})

const relativeTime = (timestamp: number, now: number): string => {
  const seconds = Math.max(1, Math.round((now - timestamp) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

type SessionRowSlice = {
  runtime: AppSnapshot['runtimes'][number] | undefined
  pinned: boolean
  liveTitle: string | null | undefined
  liveNamed: true | undefined
  livePreview: string | null | undefined
  deskCopy: boolean
  trace: ReturnType<typeof traceOf> | null
  backgrounded: number
  backgroundFailure: string | null
  error: string | null
  folderGone: string | null
  active: boolean
  visible: boolean
  needsYou: boolean
  mergeStopped: boolean
  /** An approval is what it waits on, or the answer to a question; false for a paused queue. */
  approval: 'approval' | 'answer' | false
  running: boolean
  quietSince: number | undefined
  /** What a seat nobody typed to is called: its job and its Team. */
  seatLabel: string | null
  /** The sub-agents still working under it, as `id\tname\topenable` lines; empty when none. */
  workingChildren: string
}

const sameSessionRowSlice = (left: SessionRowSlice, right: SessionRowSlice): boolean =>
  left.runtime === right.runtime &&
  left.pinned === right.pinned &&
  left.liveTitle === right.liveTitle && left.liveNamed === right.liveNamed && left.livePreview === right.livePreview &&
  left.deskCopy === right.deskCopy && left.trace === right.trace &&
  left.backgrounded === right.backgrounded && left.backgroundFailure === right.backgroundFailure && left.error === right.error && left.folderGone === right.folderGone &&
  left.visible === right.visible && left.active === right.active && left.needsYou === right.needsYou && left.mergeStopped === right.mergeStopped && left.approval === right.approval && left.running === right.running && left.quietSince === right.quietSince &&
  left.seatLabel === right.seatLabel && left.workingChildren === right.workingChildren

/** How many working sub-agents a row shows before it says how many more. */
const CHILD_ROWS = 3

/**
 * The sub-agents still working under a conversation, nested beneath its row
 * the way a Team's seats are under the Team. Only working ones: a finished
 * child is in the transcript's card and the Agents panel, and a row that
 * stays for ever is a cost every screen pays.
 */
const WorkingChildren = ({ lines, summary }: { lines: string; summary: SessionSummary }) => {
  const store = useStore()
  const children = lines.split('\n').map(line => {
    const [id = '', name = '', openable = '0'] = line.split('\t')
    return { id, name, openable: openable === '1' }
  })
  const shown = children.slice(0, CHILD_ROWS)
  const more = children.length - shown.length
  const working: LeftColumnTrail = { kind: 'mark', label: 'Working', title: ROW_STATE_TITLE.working, icon: <Spinner size="sm" aria-hidden /> }
  return <LeftColumnSeats>
    {shown.map(child => <li key={child.id} data-region="subagent-row"><LeftColumnRow nested label={child.name}
      icon={<SubagentIcon size={16} />}
      title={`Sub-agent · Working${child.openable ? '' : ' · Ran inside this conversation'}`}
      trailing={working}
      onClick={() => {
        if (child.openable) void store.openSession(child.id as SessionId, { runtime: summary.runtime })
        else { void store.openSession(summary.id, { runtime: summary.runtime }); store.openDetailsTab('agents') }
      }} /></li>)}
    {more > 0 && <li data-region="subagent-row"><LeftColumnRow nested label={`${more} more working`}
      title="Show every sub-agent of this conversation"
      onClick={() => { void store.openSession(summary.id, { runtime: summary.runtime }); store.openDetailsTab('agents') }} /></li>}
  </LeftColumnSeats>
}

/** Why a row failed. A spent limit is said as the conversation says it, not in the provider's words. */
const failedWords = (snapshot: AppSnapshot, runtime: string | undefined, message: string | undefined): string =>
  message ? limitWords(message, snapshot.runtimes.find(one => String(one.id) === runtime)?.presentation.name ?? 'The agent') : 'Failed'

const sessionActivity = (snapshot: AppSnapshot, rowKey: SessionKey, summary?: SessionSummary) => {
  const key = activeSegmentKey(snapshot.conversationLineages, rowKey)
  const live = snapshot.sessions.get(key)
  const asked = snapshot.approvals.filter(entry => entry.key === key)
  // With both, the approval: it is what holds the work.
  const approval: SessionRowSlice['approval'] = asked.length === 0 ? false : asked.every(entry => asksQuestion(entry.approval)) ? 'answer' : 'approval'
  const waiting = approval !== false || snapshot.queues.get(key)?.status === 'paused'
  const trace = live ? traceOf(live, waiting) : null
  const tasks = snapshot.tasks.get(key) ?? []
  const backgrounded = tasks.filter(task => task.state === 'running').length
  const backgroundFailure = backgroundFailureLabel(tasks, live?.turns)
  const busy = live ? isBusy(live) : summary?.status.type === 'active'
  // One the host could not make waits for the person. A turn that runs may be what mends it.
  // Optional, for the preview pages that draw this list from a state of their own.
  const mergeStopped = !busy && snapshot.merges?.get(key)?.phase === 'stopped'
  const needsYou = waiting || mergeStopped || (backgroundFailure === null && trace === 'waiting')
  const running = !needsYou && (snapshot.firstSends.has(key) || backgrounded > 0 || (trace !== null && ACTIVE_STATES.has(trace)) || busy)
  const status = live?.status ?? summary?.status
  const error = status?.type === 'error' ? failedWords(snapshot, live?.runtime ?? summary?.runtime, status.message) : null
  const folderGone = summary ? missingSessionFolder(summary, snapshot) : null
  const quietSince = needsYou || error !== null || trace === 'failed' || backgroundFailure || folderGone
    ? undefined : quietSinceOf(live, summary)
  return { key, live, approval, trace, backgrounded, backgroundFailure, needsYou, mergeStopped, running, error, folderGone, quietSince }
}

const replyUnread = (summary: Pick<SessionSummary, 'lastCompletedAt' | 'lastOpenedAt'>): boolean =>
  (summary.lastCompletedAt ?? 0) > (summary.lastOpenedAt ?? 0)

const SessionRow = memo(({
  summary,
  now,
  onDelete,
  suppressSelection = false,
  multiSelected,
  onPick,
  onSelectionMenu,
  virtualKey,
  virtualIndex,
  virtualCount,
  repeat,
  tell,
  differsAt,
}: {
  summary: SessionSummary
  now: number
  /** This row's number among siblings named alike (`repeatedLabelNumbers`), from 2. */
  repeat?: number
  /**
   * What tells this row apart from siblings named alike — its agent, else its
   * branch's end (`tellApart`). Said as a word on the label's own line, where
   * a clipped name cannot take it with it; the number is then not needed.
   */
  tell?: string
  differsAt?: number
  multiSelected?: boolean
  onSelectionMenu?: (event: ReactMouseEvent) => void
  onPick?: (summary: SessionSummary, event: ReactMouseEvent<HTMLButtonElement>) => void
  suppressSelection?: boolean
  /** Raises the confirmation; the dialog belongs to the list, not to a row. */
  onDelete: (summary: SessionSummary) => void
  virtualKey?: string
  virtualIndex?: number
  virtualCount?: number
}) => {
  const store = useStore()
  const menu = useContextMenu()
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const key = sessionKey(summary.runtime, summary.id)
  const {
    runtime, pinned, liveTitle, liveNamed, livePreview, deskCopy, trace, backgrounded, backgroundFailure, error,
    folderGone, active, visible, needsYou, mergeStopped, approval, running, quietSince, seatLabel, workingChildren,
  } = useSnapshotSelector((snapshot): SessionRowSlice => {
    const { key: currentKey, live, approval, trace, backgrounded, backgroundFailure, running, needsYou, mergeStopped, error, folderGone, quietSince } = sessionActivity(snapshot, key, summary)
    return {
      runtime: snapshot.runtimes.find((entry) => entry.id === (summary.conversation?.segments.at(-1)?.runtime ?? summary.runtime)),
      pinned: snapshot.listPrefs.pinnedSessions.includes(String(key)),
      liveTitle: live?.title,
      liveNamed: live?.named,
      livePreview: live?.preview || (live ? firstAsk(live) : undefined) || snapshot.firstSends.get(currentKey)?.text,
      deskCopy: live?.deskCopy === true,
      trace,
      error,
      backgrounded,
      backgroundFailure,
      folderGone,
      quietSince,
      active: snapshot.activeSessionKey === currentKey,
      visible: sessionVisible(snapshot, currentKey),
      needsYou,
      mergeStopped,
      approval,
      running,
      seatLabel: seatLabelsOf(snapshot).get(String(key)) ?? null,
      // A background child can outlive its conversation's turn, so this is
      // read whether or not the conversation has settled. The fold is cached
      // per conversation (and empty at once where there are no sub-agent
      // calls), so a row redraws only when a sub-agent call moved.
      workingChildren: live
        ? childrenOfSession(live).filter(child => child.phase === 'working')
          .map(child => `${child.id}\t${child.name}\t${child.openable ? 1 : 0}`).join('\n')
        : '',
    }
  }, sameSessionRowSlice, summary)
  const current = summary.conversation?.segments.at(-1)
  const deleteRefusal = deletionRefusal(summary, runtime)
  const currentSummary = current ? { ...summary, id: current.sessionId, runtime: current.runtime } : summary
  const agentName = runtime?.presentation.name ?? 'This conversation’s runtime'
  const onlyCopy = deskCopy || runtime?.capabilities.readableHistory === false
  /* The index carries names chosen for runtimes that cannot store them. A live
     read can still carry that runtime's older title, so an indexed title wins;
     live titles fill in only before the index has one. */
  /* A Seat without a person's first message is named by its job and Team. */
  const named = indexedSessionLabel(summary, { title: liveTitle, named: liveNamed, preview: livePreview }, seatLabel ?? undefined)
  const shown = (name: string): string => `${summary.fromPhone ? 'Phone · ' : ''}${name}${repeat && !tell ? ` (${repeat})` : ''}`
  const label = shown(named)
  // A name the desk made short says the person's whole line on hover.
  const opening = indexedSessionOpening(summary, { title: liveTitle, named: liveNamed, preview: livePreview })
  const traceShown = trace !== null && (ACTIVE_STATES.has(trace) || trace === 'waiting' || trace === 'failed')
  const worktree = isWorktreeSession(summary)
  const rowRef = useRef<HTMLButtonElement>(null)
  /* The box starts with the name the row shows, selected, so typing replaces
     it and a small fix is an edit (#2352). A conversation with no title of
     its own is shown by its first message; that is the name a person sees and
     means to change, so it is the one offered. Left as offered, nothing is
     renamed: the row keeps following its first message. */
  const offered = useRef('')
  const startRename = useCallback(() => {
    // The name without the "(2)" a sibling's repeat adds: the number is the
    // list's, not part of the name, and editing around it must not save it.
    offered.current = named
    setDraft(offered.current)
    setRenaming(true)
  }, [named])
  /* Selected once the menu that asked for it has finished closing: the
     menu's own focus return lands after the box's autofocus and leaves the
     caret at the end, so typing appended to the name instead of replacing it. */
  const renameBox = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!renaming) return
    const frame = requestAnimationFrame(() => { const box = renameBox.current; if (box) { box.focus({ preventScroll: true }); box.select() } })
    return () => cancelAnimationFrame(frame)
  }, [renaming])
  const commitRename = useCallback(() => {
    const title = draft.trim()
    setRenaming(false)
    // Against the name it shows, not the title it has: a title can be the first message again, which is shown shorter.
    if (title.length === 0 || title === offered.current.trim()) return
    void store.renameSession(title, key)
  }, [draft, key, store])

  /* An approval is said as one (M25): the orange dot alone named no reason,
     and "Needs you" did not say what for. */
  const waitingWords = approval === 'answer' ? 'Waiting for your answer' : approval ? 'Waiting for your approval' : mergeStopped ? 'The merge you asked for stopped' : 'Needs you'
  const waitingTitle = approval ? ROW_STATE_TITLE[approval] : mergeStopped ? ROW_STATE_TITLE.merge : ROW_STATE_TITLE.needsYou
  const quiet = quietSince === undefined ? undefined : quietMark(quietSince, now)
  const facts = [
    opening ? shown(opening) : label, agentName,
    needsYou ? waitingWords : error ?? (trace === 'failed' ? 'Failed' : backgroundFailure) ?? (folderGone ? null : quiet ? 'Quiet' : traceShown ? TRACE_LABEL[trace] : running ? 'Running' : 'Idle'),
    relativeTime(summary.updatedAt, now),
    summary.git?.branch,
    worktree ? `Worktree ${folderName(summary.cwd)}` : null,
    folderGone ? `${folderGone}. The transcript can be read; nothing more can be sent.` : null,
    pinned ? 'Pinned' : null,
    backgrounded > 0 ? `${backgrounded} running in the background` : null,
  ].filter(Boolean).join(' · ')
  const unread = !visible && replyUnread(summary)
  // Only a conversation that has finished a turn, and is not already new, has a mark to keep.
  const canMarkUnread = summary.lastCompletedAt !== undefined && summary.lastCompletedAt <= (summary.lastOpenedAt ?? 0)
  const trailing: LeftColumnTrail | undefined = needsYou
    ? { kind: 'mark', icon: <SidebarMenuState label={waitingWords} title={waitingTitle} tone="warning" state="limit" compact />, label: waitingWords, title: waitingTitle }
    : error !== null || trace === 'failed'
      ? { kind: 'mark', icon: <Dot state="broken" variant="navigation" />, label: error ?? 'Failed', title: error === null ? ROW_STATE_TITLE.failed : `Failed: ${error}` }
      : backgroundFailure && !running
        ? { kind: 'mark', icon: <Dot state="broken" variant="navigation" />, label: backgroundFailure, title: `${backgroundFailure}. Open Background tasks for details.` }
        : folderGone
          ? { kind: 'mark', icon: <FolderGoneIcon size={16} />, label: `${folderGone}. The transcript can be read; nothing more can be sent.`, title: `${folderGone}. ${ROW_STATE_TITLE.folderGone}` }
          : quiet ?? (running ? { kind: 'mark', icon: <Spinner size="sm" aria-hidden />, label: 'Working', title: ROW_STATE_TITLE.working }
            : unread ? { kind: 'mark', icon: <SidebarMenuState label="New" title={ROW_STATE_TITLE.new} tone="info" state="new" compact />, label: 'New', title: ROW_STATE_TITLE.new } : undefined)

  return <div data-region="session-row" data-virtual-key={virtualKey} data-virtual-index={virtualIndex}
    data-session-key={String(key)} data-virtual-count={virtualCount} onContextMenu={multiSelected && onSelectionMenu ? onSelectionMenu : menu.open}>
    {renaming ? <LeftColumnRename input={<Input ref={renameBox} variant="quiet" controlSize="row"
      value={draft} autoFocus onFocus={selectOnFocus} onChange={event => setDraft(event.target.value)} onBlur={commitRename}
      onKeyDown={event => {
        if (event.key === 'Enter') commitRename()
        if (event.key === 'Escape') { event.preventDefault(); setRenaming(false) }
      }} />} /> : <LeftColumnRow ref={rowRef} label={label} title={facts} differsAt={differsAt} selected={active && !suppressSelection} multiSelected={multiSelected}
      onClick={event => { if (onPick) onPick(summary, event); else void store.openSession(summary.id, { runtime: summary.runtime, browsing: true }) }}
      {...(tell ? { badge: <Chip tone="neutral" variant="quiet" size="sm" label={tell === agentName ? tell : <MiddleTruncate at="word">{tell}</MiddleTruncate>} /> } : {})}
      icon={<SessionHoverCard session={currentSummary}><span aria-label={agentName}>{runtime ? <RuntimeMark runtime={runtime} size={16} /> : <AgentIcon size={16} />}</span></SessionHoverCard>}
      trailing={trailing} action={{ label: `Actions for ${label}`, expanded: menu.at !== null,
        onClick: event => { rowRef.current?.focus({ preventScroll: true }); if (multiSelected && onSelectionMenu) onSelectionMenu(event); else menu.open(event) } }} />}
      {workingChildren && <WorkingChildren lines={workingChildren} summary={currentSummary} />}
      <ContextMenu at={menu.at} label={`Actions for ${label}`} onClose={menu.close} icons="all">
        <MenuItem
          icon={<PencilIcon size={13} />}
          label="Rename"
          onSelect={startRename}
        />
        <MenuItem
          icon={pinned ? <UnpinIcon size={13} /> : <PinIcon size={13} />}
          label={pinned ? 'Unpin' : 'Pin'}
          onSelect={() => store.toggleSessionPinned(String(key))}
        />
        {canMarkUnread && newestSegmentFinished(store.getSnapshot(), key) && <MenuItem icon={<BulletIcon size={13} />} label="Mark as unread" onSelect={() => store.markSessionUnread(String(key))} />}
        <MenuSeparator />
        {/* The way to get a second transcript on screen. Reading what another
            harness is doing while you work with this one is the case the
            one-conversation rule could never serve, and it is deliberate
            rather than accidental — which is the distinction that rule was
            really drawing. */}
        <MenuItem
          icon={<PanelIcon size={13} />}
          label="Open on the right"
          title="Read this beside the conversation you are in."
          onSelect={() => {
            void store.openAdjacentSession(currentSummary.id, currentSummary.runtime)
          }}
        />
        <MenuItem
          icon={<ForkIcon size={13} />}
          label="Branch from here"
          title={runtime && !runtime.capabilities.fork ? 'This agent cannot branch a conversation, so Branch from here starts a new one that carries the full transcript.' : undefined}
          onSelect={() => {
            void store
              .openSession(summary.id, { runtime: summary.runtime })
              .then(() => store.forkSession(activeSegmentKey(store.getSnapshot().conversationLineages, key)))
          }}
        />
        <MenuItem
          icon={<CopyIcon size={13} />}
          label="Copy title"
          shortcut="⌘C"
          onSelect={() => void navigator.clipboard?.writeText(label).catch(() => {})}
        />
        <MenuSeparator />
        <MenuItem
          icon={<ArchiveIcon size={13} />}
          label="Archive"
          disabled={Boolean(summary.conversation)}
          title={summary.conversation ? 'A chat that changed agents can’t be archived yet.' : 'Hide it from the sidebar; restore it from Archive'}
          onSelect={() => void store.archiveSession(summary.id, summary.runtime, label)}
        />
        {/* Only Delete everywhere wears the bin: Remove leaves the agent's own
            copy, so it must not look like the deletion below it (blind test
            round 9, G14). */}
        <MenuItem
          icon={<CrossIcon size={13} />}
          label="Remove from HarnessDesk"
          disabled={Boolean(summary.conversation)}
          // Its consequence is what tells it apart from Archive and Delete
          // everywhere, so it is said under the label, not on hover (blind
          // test round 23; AGENTS.md rule 9).
          hint={summary.conversation ? undefined : onlyCopy ? 'This is the only copy.' : runtime ? `${agentName} keeps its copy.` : undefined}
          title={summary.conversation ? 'A chat that changed agents can’t be removed yet.' : undefined}
          onSelect={() => void store.removeSession(summary.id, summary.runtime)}
        />
        <MenuSeparator />
        <MenuItem
          icon={<TrashIcon size={13} />}
          label="Delete everywhere…"
          danger
          disabled={Boolean(deleteRefusal)}
          hint={deleteRefusal ? undefined : 'Moves it to the Trash'}
          title={deleteRefusal}
          onSelect={() => onDelete(summary)}
        />
      </ContextMenu>
    </div>
})

/**
 * The list's display controls, in one place the way Claude Code desktop and
 * Codex keep theirs: density, an agent filter, and group order, behind one
 * sliders button on the section header. When the filter hides sessions the
 * button wears a dot — a filtered list must never read as missing data.
 */
export const SessionListControls = ({ searching = false }: { searching?: boolean } = {}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const prefs = snapshot.listPrefs
  const filtered = prefs.agent !== null
  const groups = useProjectGroups({ searching })
  const roots = groups.map((group) => group.root)
  const collapsedRoots = migratedRoots(prefs.collapsed, snapshot.workspace, groups)
  const openCount = roots.filter((root) => !collapsedRoots.includes(root)).length

  return (
    <LeftColumnListOptions filtered={filtered}>
      <Popover
        title="How this list is shown"
        drop="down"
        align="left"
        triggerClassName={buttonVariants({ variant: 'muted', size: 'icon-xs' })}
        label={<SlidersIcon />}
       icons="none">
        {(close) => (
          <Menu close={close}>
            {/* Folding is first because it is the one row here that answers
                "I cannot see the list for the list" — the state everything
                below is a refinement of. ⌥-click on any project's chevron
                does the same thing without opening this. */}
            <MenuLabel>{roots.length === 1 ? '1 project' : `${roots.length} projects`}</MenuLabel>
            <Submenu label="Sort by" value={prefs.sort === 'recency' ? 'Recency' : 'Name'} wide icons="none">
              <MenuItem
                icon={<ClockIcon size={14} />}
                selected={prefs.sort === 'recency'}
                label="Recency"
                onSelect={() => store.setListPrefs({ sort: 'recency' })}
              />
              <MenuItem
                icon={<SortNameIcon size={14} />}
                selected={prefs.sort === 'name'}
                label="Name"
                onSelect={() => store.setListPrefs({ sort: 'name' })}
              />
            </Submenu>
            <Submenu label="Runtime" value={prefs.agent === null ? 'All' : agentGroups(snapshot.runtimes).find(({ info }) => agentKey(info) === prefs.agent)?.info.presentation.name ?? 'All'} wide icons="none">
              <MenuItem
                icon={<EveryoneIcon size={14} />}
                selected={prefs.agent === null}
                label="All runtimes"
                onSelect={() => store.setListPrefs({ agent: null })}
              />
              {/* One row per agent, not per account. Codex's accounts share one
                  session store, so "sessions from this account" is not a thing
                  the list could honour — the agent is the real distinction. */}
              {agentGroups(snapshot.runtimes).map(({ info }) => (
              <MenuItem
                key={info.id}
                icon={<RuntimeMark runtime={info} />}
                selected={prefs.agent === agentKey(info)}
                label={info.presentation.name}
                onSelect={() => store.setListPrefs({ agent: agentKey(info) })}
              />
            ))}
            </Submenu>
            <MenuSeparator />
            <MenuItem
              icon={<CollapseAllIcon size={14} />}
              label="Collapse all"
              disabled={!roots.length ? 'No projects.' : openCount === 0 ? 'Already collapsed.' : false}
              onSelect={() => store.setProjectsCollapsed(roots, true)}
            />
            <MenuItem
              icon={<ExpandAllIcon size={14} />}
              label="Expand all"
              disabled={!roots.length ? 'No projects.' : openCount === roots.length ? 'Already expanded.' : false}
              onSelect={() => store.setProjectsCollapsed(groups.flatMap((group) => group.folders), false)}
            />
          </Menu>
        )}
      </Popover>
      {filtered && <Dot state="signin" aria-hidden="true" />}
    </LeftColumnListOptions>
  )
}

/**
 * A project's row. Click folds it; New session appears on hover.
 * A right-click anywhere on the row opens its remaining actions,
 * because the row is a thing, and things have context menus.
 *
 * The row can also be picked up and dropped somewhere else in the list. That
 * is the only way to say "this one goes here", so a drop is taken as exactly
 * that: see `SessionTree`'s `drop` for what it writes.
 */
const GroupHead = ({
  group,
  open,
  waits,
  pinned,
  holdsOpen,
  teamHere,
  onToggle,
  onToggleAll,
  onNewWorktree,
  onTaking,
  drag,
}: {
  group: ProjectGroup
  open: boolean
  /** It is folded, and something in it waits for the person. */
  waits: boolean
  /** Read through the groups, so a pin recorded under a clone is the project's. */
  pinned: boolean
  /** The folder the app has open is this project's: its home, or a clone of it. */
  holdsOpen: boolean
  /** A Team draws a row in this project. */
  teamHere: boolean
  onToggle: () => void
  /** ⌥-click on the chevron: the whole list, not this one folder. */
  onToggleAll: () => void
  onNewWorktree: (root: string) => void
  onTaking: (root: string) => () => void
  drag: DragHandlers
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const menu = useContextMenu()
  /* Whether the folder the app is working in *is* this row's home. It used to
     be marked only by leading the list, which says nothing once you have
     arranged the list yourself — and "which project is this about" is the
     question every worktree, every ⌘N and every terminal here is answered
     by. The row lights when the open folder is the project's (`holdsOpen`),
     a clone of it included; where an action takes place is only ever the
     home, or the folder that was opened, and that is this. */
  const current = projectGroupRootOf(snapshot.workspace) === group.root
  const actualRoot = current ? snapshot.workspace?.realPath ?? projectRootOf(snapshot.workspace) ?? group.root : group.root
  const verified = knownProject(group)
  const displayedRoot = current ? snapshot.workspace?.path ?? actualRoot : actualRoot
  const stopped = projectRoots(group)
    .map((root) => captureForRoot(root, snapshot.captureHealth, snapshot.workspaces))
    .find((health) => health?.state === 'stopped')
  const edge = drag.over?.root === group.root ? drag.over.edge : null
  /* A folder that links several repositories says so on its own line. Asked of
     the folder the row's menu opens the project page with (`group.root`), and
     only of one that is verified: the others have no folder to read. Only the
     linked ones are counted, so the host is asked not to search the folder:
     that is a walk of every child, for every project in the list. A read that
     fails is a row without the word, as it was before there was one. */
  /* A folder that is not where the desk recorded it says so on the label's line, and its
     menu offers the way back (`WorkspaceMenu`). After a move to a new home the same project
     can be listed twice, once per path: this is how the two tell apart. Nothing asks Git
     about a folder that is gone. */
  const located = useFolderWhereabouts([actualRoot])(actualRoot)
  const gone = snapshot.foldersGone.get(actualRoot)
  const absent = absentFolder(located) ?? (gone && (!located || located.state === 'unknown')
    ? { state: 'missing' as const, path: actualRoot, found: null, message: gone } : null)
  // The desk may already hold the folder that is there now, while conversations are still of the one before it.
  // A worktree that took a conversation's place is not this project's folder: its own row says so.
  const replaced = !absent && group.sessions.some(row => row.folderReplaced && !row.repo?.worktree)
  const linked = useProjectRepositories(verified && located && !absent ? group.root : null, { discover: false }).repositories?.members.length ?? 0
  return (
    <div
      {...(menu.at ? { 'data-menu-open': '' } : {})}
      {...(edge ? { 'data-insert': edge } : {})}
      {...(drag.dragging === group.root ? { 'data-dragging': '' } : {})}
      draggable
      onDragStart={(event) => drag.onStart(event, group.root)}
      onDragOver={(event) => drag.onOver(event, group.root)}
      onDragLeave={drag.onLeave}
      onDrop={(event) => drag.onDrop(event, group.root)}
      onDragEnd={drag.onEnd}
      onContextMenu={verified || absent ? menu.open : undefined}
    >
      <LeftColumnRow project current={holdsOpen} dragging={drag.dragging === group.root} insertion={edge ?? undefined} label={group.name}
        expanded={open} title={`${holdsOpen ? (current ? 'The folder this app is working in.\n' : 'Holds the folder this app is working in.\n') : ''}${displayedRoot}${absent ? `\n${absent.message}` : !verified ? '\nThe original folder could not be verified.' : ''}${pinned ? '\nPinned' : ''}\n⌥-click to ${open ? 'collapse' : 'expand'} every project.${verified || absent ? '\n⌘. or ⇧F10 opens its menu.' : ''}${stopped ? `\n${stopped.reason} ${stopped.nextStep}` : ''}`}
        onClick={event => event.altKey ? onToggleAll() : onToggle()}
        badge={absent || replaced ? <Chip tone="warning" variant="quiet" size="sm" label={absent ? absentFolderChip(absent) : 'Folder changed'} />
          : linked > 1 ? <Chip tone="neutral" variant="quiet" size="sm" count={linked} label="repos" /> : undefined}
        trailing={waits ? WAITS_INSIDE
          : stopped ? { kind: 'mark', icon: <Dot variant="navigation" />, label: `${stopped.reason} ${stopped.nextStep}` } : undefined}
        action={verified && !absent && !requiresWorkspaceOpen(snapshot, actualRoot) ? { kind: 'new', label: `New session in ${group.name}`,
          onClick: () => { void store.startSessionIn(current ? newSessionRootOf(snapshot.workspace, actualRoot) : actualRoot) } } : undefined} />
      <WorkspaceMenu
        group={group}
        current={current}
        actualRoot={actualRoot}
        teamHere={teamHere}
        at={menu.at}
        onClose={menu.close}
        onNewWorktree={onNewWorktree}
        onTaking={onTaking}
      />
    </div>
  )
}

/**
 * Resolve a Team's member data for agent-filter matching and external activation.
 * History, live conversations and durable Seats all remain sources of ownership;
 * the sidebar nests retained Seats under their owning Team.
 */
const roomMembers = (
  room: TeamState,
  sessions: readonly SessionSummary[],
  snapshot: AppSnapshot,
  hiddenKeys: ReadonlySet<string>,
  historyByKey: ReadonlyMap<string, SessionSummary>,
  options: { readonly keepGone?: boolean } = {},
): SessionSummary[] => {
  const shown = new Map(sessions.map(summary => [String(sessionKey(summary.runtime, summary.id)), summary]))
  const filtered = snapshot.listPrefs.agent !== null
  return teamSeats(snapshot.goals.get(room.id), room, goalRunOf(room.id, snapshot.goals.get(room.id), snapshot.flowExecutions))
    .filter(hasConversation)
    .map(({key, record}) => {
      const recorded = historyByKey.get(String(key))
      const listed = shown.get(String(key)) ?? (recorded && (options.keepGone || !missingSessionFolder(recorded, snapshot)) ? recorded : undefined)
      if (listed) return listed
      const live = snapshot.sessions.get(key)
      // A search already put its matches in `shown`. Outside that list, a
      // hidden gone-folder member must not be recreated from its Seat record.
      const member = recorded ?? (live && sessionFolderRecord(snapshot, live))
      if (!options.keepGone && (member ? missingSessionFolder(member, snapshot) : snapshot.foldersGone.has(room.cwd ?? room.root))) return undefined
      return live ?? ((record.openedAt > 0 || snapshot.goals.get(room.id)?.receipt) ? {
        id: record.session.sessionId as SessionSummary['id'], runtime: record.session.runtime as SessionSummary['runtime'],
        // The Seat's job is the fallback; its agent's name is not a title.
        title: null, cwd: room.cwd ?? room.root, status: { type: 'idle' as const },
        createdAt: record.openedAt, updatedAt: room.updatedAt,
      } : undefined)
    })
    .filter((one): one is SessionSummary => one !== undefined)
    .filter((one) => !hiddenKeys.has(String(sessionKey(one.runtime, one.id))))
    .filter(
      (one) => !filtered || agentKeyOf(one.runtime, snapshot.runtimes) === snapshot.listPrefs.agent,
    )
}

const RoomRow = ({ room, state, news, now, open, onToggle, overview, historyByKey, members, suppressSelection = false, virtualKey, virtualIndex, virtualCount }: {
  readonly room: TeamState
  readonly state: TeamListState
  readonly news: boolean
  readonly now: number
  readonly open: boolean
  readonly onToggle: () => void
  readonly overview: ReturnType<typeof teamsInput>[number]['overview']
  readonly historyByKey: ReadonlyMap<string, SessionSummary>
  readonly members: readonly string[] | null
  readonly suppressSelection?: boolean
  readonly virtualKey?: string
  readonly virtualIndex?: number
  readonly virtualCount?: number
}) => {
  const store = useStore(), snapshot = useSnapshot()
  const menu = useContextMenu()
  const rowRef = useRef<HTMLButtonElement>(null)
  const actions = useTeamActions(room.id, { readRun: menu.at !== null, onRunStarted: () => { store.openTeamRoom(room.id); store.setTeamFramePage(room.id, 'run') } })
  const goal = snapshot.goals.get(room.id)
  const name = goal ? goalName(goal.goal) : room.name
  const execution = goalRunOf(room.id, goal, snapshot.flowExecutions)
  const seats = teamSeats(goal, room, execution)
  const records = new Map([...(goal?.members ?? []), ...(goal?.pastMembers ?? [])].map(record => [record.id, record]))
  const seatRows = new Map(overview.seats.map(row => [row.seat, row]))
  const approvalMember = snapshot.approvals.find(({ key }) => seats.some(seat => seat.key === key && !seat.record.closed))?.key
  // Right after a start the Run has not been read here, and the Team's activity still says "working" for any open Team
  // that is not ready to wrap. The desk has judged both already: its stage says whether anything is going.
  const ended = execution ? execution.state === 'stopped' : goal?.stageReason === 'stopped'
  const active = goal?.activity === 'working' && (goal.stage === undefined || goal.stage === 'working' || goal.stage === 'queued')
  const waiting = state === 'needs-you' || seats.some(({ key }) => key &&
    (snapshot.approvals.some(one => one.key === key) || snapshot.queues.get(key)?.status === 'paused'
      || (snapshot.sessions.get(key) && traceOf(snapshot.sessions.get(key)!, false) === 'waiting')))
  const running = !ended && !waiting && (state === 'working' || active || seats.some(({ key }) => {
    const live = key ? snapshot.sessions.get(key) : undefined
    return live !== undefined && isBusy(live) || Boolean(key && snapshot.tasks.get(key)?.some(task => task.state === 'running'))
  }))
  const claimed = room.intents.filter(entry => entry.state === 'claimed').length
  const unread = state === 'unread'
  const held = room.channel.filter(entry => entry.kind === 'message' && entry.state === 'held').length
  const selected = panes(snapshot.layout.root).some(pane => pane.view.kind === 'room' && pane.view.room === room.id)
  const ready = state === 'settled'
  const attention = waiting ? 'Needs you' : news && !selected ? 'New' : null
  const trailing: LeftColumnTrail | undefined = attention
    ? { kind: 'mark', icon: <SidebarMenuState label={attention} title={waiting ? ROW_STATE_TITLE.needsYou : ROW_STATE_TITLE.new} tone={waiting ? 'warning' : 'info'} state={waiting ? 'limit' : 'new'} compact />, label: attention, title: waiting ? ROW_STATE_TITLE.needsYou : ROW_STATE_TITLE.new }
    : running && !open ? { kind: 'mark', icon: <Spinner size="sm" aria-hidden />, label: 'Working', title: ROW_STATE_TITLE.working } : undefined
  const displayMembers = seats.filter(hasConversation).map(seat => ({ record: records.get(seat.record.id), nickname: seat.name, runtimeName: snapshot.runtimes.find(one => one.id === seat.record.session.runtime)?.presentation.name }))
  const labelOf = new Map(seats.flatMap(seat => {
    const row = seatRows.get(seat.record.id)
    if (!row) return []
    const runtime = seat.record.session ? snapshot.runtimes.find(one => one.id === seat.record.session!.runtime) : undefined
    return [[seat.record.id, { label: seatDisplayName(records.get(seat.record.id), row.name, runtime?.presentation.name, displayMembers), openedAt: seat.record.openedAt }] as const]
  }))
  const labels = numberRepeatedSeatLabels([...labelOf].map(([id, one]) => ({ id, ...one })))
  return <div data-region="team-row" data-virtual-key={virtualKey} data-virtual-index={virtualIndex} data-virtual-count={virtualCount}>
    <LeftColumnRow ref={rowRef} label={name} icon={<TeamIcon size={16} />} selected={selected && !suppressSelection}
      onContextMenu={event => { rowRef.current?.focus({ preventScroll: true }); menu.open(event) }}
      action={{ label: `Actions for ${name}`, expanded: menu.at !== null, onClick: event => { rowRef.current?.focus({ preventScroll: true }); menu.open(event) } }}
      title={`${name}${state === 'stopping' ? ' · Stopping' : state === 'stopped' ? ' · Stopped' : ''}${attention ? ` · ${attention}` : ''}${ready ? ' · Ready to wrap' : ''}${unread ? ' · Unread activity' : ''}${running ? ' · Working' : ''}${held > 0 ? ` · ${held} held messages` : ''}${claimed > 0 ? ` · ${claimed} claimed jobs` : ''}`}
      disclosure={{ open, onToggle }} buttonProps={{ 'aria-label': `Room ${name}`, onKeyDown: event => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          if (event.key === 'ArrowRight' && !open || event.key === 'ArrowLeft' && open) {
            event.preventDefault(); event.stopPropagation(); onToggle()
          }
        }
      } }} trailing={trailing}
      onClick={() => {
        if (approvalMember) store.openTeamRoom(room.id, approvalMember)
        else store.openTeamRoom(room.id)
      }} />
    <ContextMenu at={menu.at} label={`Actions for ${name}`} onClose={menu.close} icons="all">{actions.items(menu.close)}</ContextMenu>
    {actions.dialogs}
    {open && <LeftColumnSeats>{seats.map(seat => {
      const row = seatRows.get(seat.record.id)
      if (!row || members !== null && !members.includes(row.seat)) return null
      const runtime = seat.record.session ? snapshot.runtimes.find(one => one.id === seat.record.session!.runtime) : undefined
      const live = seat.key ? snapshot.sessions.get(seat.key) : undefined
      const summary = seat.key ? historyByKey.get(String(seat.key)) : undefined
      const canOpen = hasConversation(seat) && Boolean(live || summary || seat.record.openedAt > 0)
      const record = records.get(seat.record.id)
      const label = labels.get(seat.record.id) ?? row.name
      const status = live?.status ?? summary?.status
      const error = status?.type === 'error' ? failedWords(snapshot, seat.record.session?.runtime, status.message) : live && traceOf(live, false) === 'failed' ? 'Failed' : null
      const working = row.state === 'working' || Boolean(seat.key && snapshot.tasks.get(seat.key)?.some(task => task.state === 'running'))
      const quietSince = quietSinceOf(live, summary)
      const quiet = quietSince === undefined ? undefined : quietMark(quietSince, now, row.card ? `#${row.card.id}` : undefined)
      const stateLabel = row.state === 'needs-you' ? 'Needs you' : row.state === 'unread' ? 'New' : error ?? (quiet ? 'Quiet' : working ? 'Working' : 'Idle')
      const mark: LeftColumnTrail | undefined = row.state === 'needs-you' || row.state === 'unread'
        ? { kind: 'mark', label: stateLabel, title: row.state === 'needs-you' ? ROW_STATE_TITLE.needsYou : ROW_STATE_TITLE.new, icon: <SidebarMenuState label={stateLabel} title={row.state === 'needs-you' ? ROW_STATE_TITLE.needsYou : ROW_STATE_TITLE.new} tone={row.state === 'needs-you' ? 'warning' : 'info'} state={row.state === 'needs-you' ? 'limit' : 'new'} compact /> }
        : error ? { kind: 'mark', label: error, title: error === 'Failed' ? ROW_STATE_TITLE.failed : `Failed: ${error}`, icon: <Dot state="broken" variant="navigation" /> }
          : quiet ?? (working ? { kind: 'mark', label: 'Working', title: ROW_STATE_TITLE.working, prefix: row.card ? `#${row.card.id}` : undefined, icon: <Spinner size="sm" aria-hidden /> } : undefined)
      return <li key={row.seat} data-region="seat-row" data-seat-session={seat.key ? String(seat.key) : undefined}><LeftColumnRow nested label={label}
        icon={runtime ? <RuntimeMark runtime={runtime} size={16} /> : <AgentIcon size={16} />}
        title={[runtime?.presentation.name, record?.seatLabel ? seatModelWords(record, runtime?.presentation.name) : live ? sessionModel(live) : null, row.card?.title, stateLabel, canOpen ? null : 'Not open'].filter(Boolean).join(' · ')}
        selected={seat.key === snapshot.activeSessionKey && !suppressSelection} trailing={mark}
        onClick={() => { if (canOpen && hasConversation(seat)) void store.openSession(sessionId(seat.record.session.sessionId), { runtime: runtimeId(seat.record.session.runtime) }); else { store.openTeamRoom(room.id); store.setTeamFramePage(room.id, 'overview') } }} /></li>
    })}</LeftColumnSeats>}
  </div>
}

/**
 * The folders that no longer exist, said once.
 *
 * A folder that is gone is not a project, and nothing that ran in it is listed
 * under one: a Team's deleted clone and a deleted worktree were most of a busy
 * desk's "Other projects". Nothing is lost — the conversations are still in
 * the history, which search and the archive read — so this is a line, not a
 * place: quiet text and one menu. The menu forgets them, which stops this
 * counting them and forgets any that were opened as a workspace; it touches no
 * conversation.
 */
const GoneFolders = ({ folders }: { folders: readonly string[] }) => {
  const store = useStore()
  const menu = useContextMenu()
  const count = folders.length === 1 ? '1 folder' : `${folders.length} folders`
  const label = folders.length === 1 ? `1 folder is gone · ${sanitizeText(folderName(folders[0]!))}` : `${count} are gone`
  const paths = folders.map(folder => sanitizeText(folder))
  const shown = paths.slice(0, 5)
  const more = paths.length - shown.length
  return (
    <div data-region="gone-folders" onContextMenu={menu.open}>
      <LeftColumnRow label={label} icon={<FolderGoneIcon size={16} />} title={[label, ...paths, 'Conversations are kept. Search and the archive still find them.'].join('\n')}
        onClick={menu.open} action={{ label: 'Actions for gone folders', expanded: menu.at !== null, onClick: menu.open }} />
      <ContextMenu at={menu.at} label="Actions for gone folders" onClose={menu.close} icons="all">
        <MenuNote>
          {shown.map((path, index) => <div key={folders[index]}><MiddleTruncate title={path}>{path}</MiddleTruncate></div>)}
          {more > 0 && <div>and {more} more</div>}
        </MenuNote>
        <MenuItem
          icon={<FolderGoneIcon size={13} />}
          label={`Forget ${count}`}
          hint="Their conversations are kept."
          onSelect={() => void store.forgetFolders(folders)}
        />
      </ContextMenu>
    </div>
  )
}

/** How many rows a project shows before "Show more" when the column has no room for more (`useRowRoom`). */
const COLLAPSED_LIMIT = 5

type StartingRow = { kind: 'starting'; id: number; start: DraftStart; updatedAt: number; pinnedIndex: null }

type ProjectRow =
  | { kind: 'room'; room: TeamState; updatedAt: number; pinnedIndex: null }
  | { kind: 'session'; summary: SessionSummary; updatedAt: number; pinnedIndex: number | null }
  | StartingRow

const projectRowKey = (row: ProjectRow): string => row.kind === 'room' ? `room:${row.room.id}`
  : row.kind === 'session' ? `session:${row.summary.runtime}:${row.summary.id}` : `draft:${row.id}`

const startingLabel = (start: DraftStart): string => sanitizeText(sessionLabel({ preview: start.text }, 'New session'))

/** Why a chat can't be deleted from here; undefined when it can go to the Trash. */
const deletionRefusal = (summary: SessionSummary, runtime: RuntimeInfo | undefined): string | undefined => {
  if (summary.conversation) return 'A chat that changed agents can’t be deleted yet.'
  if (!runtime) return 'This conversation’s runtime is unavailable.'
  const { deleteHistory } = runtime.capabilities
  if (deleteHistory === 'erase') return `${runtime.presentation.name} erases it for good, so delete it there.`
  return deleteHistory === 'trash' ? undefined : `${runtime.presentation.name} doesn’t support deletion.`
}

/** What an open chat is called by, its first message read from the transcript where no preview came with it. */
const calledLive = (live: Session): Titled => ({ ...live, preview: live.preview ?? firstAsk(live) })

/** Where each drawn name stops being like another in the same project, so that a cut keeps what tells them apart. */
const titleDifferences = (snapshot: AppSnapshot, summaries: readonly SessionSummary[], repeats?: ReadonlyMap<string, number>): ReadonlyMap<SessionKey, number> => {
  const seatLabels = seatLabelsOf(snapshot)
  const rows = new Map(summaries.map(summary => {
    const key = sessionKey(summary.runtime, summary.id)
    const live = snapshot.sessions.get(activeSegmentKey(snapshot.conversationLineages, key))
    const label = indexedSessionLabel(summary, live && calledLive(live), seatLabels.get(String(key)))
    const repeat = repeats?.get(String(key))
    return [key, `${summary.fromPhone ? 'Phone · ' : ''}${label}${repeat ? ` (${repeat})` : ''}`] as const
  }))
  const differs = whereNamesDiffer([...rows.values()])
  return new Map([...rows.keys()].map((key, index) => [key, differs[index]!] as const))
}

interface RowNavigation {
  readonly root: string
  readonly index: number
  readonly from: HTMLButtonElement
  readonly list: HTMLElement
}

const WindowedProjectRows = ({
  rows,
  enabled,
  targetIndex,
  reveal,
  navigation,
  finishNavigation,
  footer,
  renderRow,
}: {
  rows: readonly ProjectRow[]
  enabled: boolean
  targetIndex: number
  /** The opened conversation is still to be brought into view: draw its row, wherever the window is. */
  reveal: boolean
  navigation: RowNavigation | null
  finishNavigation: (navigation: RowNavigation) => void
  footer?: ReactNode
  renderRow: (row: ProjectRow, index: number) => ReactNode
}) => {
  const root = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ top: 0, height: 0, origin: 0 })
  const [heights, setHeights] = useState<ReadonlyMap<number, number>>(() => new Map())
  const scroller = useRef<HTMLElement | null>(null)
  const keyIndexes = useRef(new Map<string, number>())
  const snapshot = useSnapshot()
  keyIndexes.current = new Map(rows.map((row, index) => [projectRowKey(row), index]))
  const estimate = FRAME.rail.rowPitch
  const navigationIndex = navigation?.index ?? null
  const virtualLabels = JSON.stringify(rows.map((row) => {
    if (row.kind === 'starting') return startingLabel(row.start)
    if (row.kind === 'room') {
      const goal = snapshot.goals.get(row.room.id)
      return goal ? goalName(goal.goal) : row.room.name
    }
    const key = sessionKey(row.summary.runtime, row.summary.id)
    const live = snapshot.sessions.get(key)
    return indexedSessionLabel(row.summary, live && calledLive(live), seatLabelsOf(snapshot).get(String(key)))
  }))

  useEffect(() => {
    if (!enabled || !root.current) return
    let parent = root.current.parentElement
    while (parent && parent !== document.body) {
      const overflow = getComputedStyle(parent).overflowY
      if (overflow === 'auto' || overflow === 'scroll') break
      parent = parent.parentElement
    }
    const scrollElement = parent ?? document.scrollingElement
    if (!scrollElement) return
    scroller.current = scrollElement as HTMLElement

    const refresh = () => {
      const element = root.current
      const scroll = scroller.current
      if (!element || !scroll) return
      const rootRect = element.getBoundingClientRect()
      const scrollRect = scroll === document.scrollingElement
        ? { top: 0, height: window.innerHeight }
        : scroll.getBoundingClientRect()
      setViewport({
        top: scroll.scrollTop,
        height: scroll.clientHeight || scrollRect.height,
        origin: rootRect.top - scrollRect.top + scroll.scrollTop,
      })
    }
    const observer = new ResizeObserver((entries) => {
      setHeights((current) => {
        const next = new Map(current)
        let changed = false
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.virtualKey
        const index = key === undefined ? NaN : keyIndexes.current.get(key) ?? NaN
        // A row that left the window, or a hidden list, reports no height: the row keeps the one it had,
        // or the space above folds up and the list moves under the person.
        if (!Number.isInteger(index) || entry.contentRect.height === 0) continue
        const row = entry.target as HTMLElement
        const gap = Number.parseFloat(getComputedStyle(row).marginTop) || 0
          const height = entry.contentRect.height + gap
          if (next.get(index) !== height) {
            next.set(index, height)
            changed = true
          }
        }
        return changed ? next : current
      })
    })
    for (const child of [...root.current.children]) {
      if ((child as HTMLElement).dataset.virtualKey !== undefined) observer.observe(child)
    }
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of [...record.addedNodes]) {
          if (node instanceof HTMLElement && node.dataset.virtualKey !== undefined) observer.observe(node)
        }
      }
    })
    mutations.observe(root.current, { childList: true })
    scrollElement.addEventListener('scroll', refresh, { passive: true })
    const resize = new ResizeObserver(refresh)
    resize.observe(scrollElement)
    resize.observe(root.current)
    refresh()
    return () => {
      observer.disconnect()
      mutations.disconnect()
      resize.disconnect()
      scrollElement.removeEventListener('scroll', refresh)
      scroller.current = null
    }
  }, [enabled])

  const itemHeight = (index: number) => heights.get(index) ?? estimate
  let start = 0
  let beforeHeight = 0
  const minY = Math.max(0, viewport.top - viewport.origin - 500)
  while (start < rows.length && beforeHeight + itemHeight(start) < minY) {
    beforeHeight += itemHeight(start++)
  }
  let end = start
  let throughHeight = beforeHeight
  const maxY = viewport.top + viewport.height - viewport.origin + 500
  while (end < rows.length && throughHeight < maxY) throughHeight += itemHeight(end++)
  const soughtIndex = navigationIndex ?? (reveal && targetIndex >= 0 ? targetIndex : null)
  const outsideWindow = soughtIndex !== null && (soughtIndex < start || soughtIndex >= end)
  const keyboardOutsideWindow = navigationIndex !== null && outsideWindow
  const renderStart = outsideWindow ? Math.max(0, soughtIndex - 5) : start
  const renderEnd = outsideWindow ? Math.min(rows.length, soughtIndex + 20) : end
  const renderBeforeHeight = rows.slice(0, renderStart).reduce((total, _row, index) => total + itemHeight(index), 0)
  const renderAfterHeight = rows.slice(renderEnd).reduce((total, _row, index) => total + itemHeight(renderEnd + index), 0)

  useEffect(() => {
    if (!navigation) return
    finishNavigation(navigation)
    const { from, index, list } = navigation
    const active = document.activeElement
    // Jumping outside the rendered window can unmount the focused row.
    if (root.current !== list || (active !== from && (from.isConnected || active !== document.body))) return
    const row = list.querySelector<HTMLButtonElement>(`[data-virtual-index="${index}"] [data-slot="sidebar-menu-button"]`)
    if (!row) return
    const scroll = scroller.current
    if (scroll && keyboardOutsideWindow) {
      const offset = rows.slice(0, index).reduce((total, _row, at) => total + (heights.get(at) ?? estimate), 0)
      scroll.scrollTop = viewport.origin + offset
      scroll.dispatchEvent(new Event('scroll'))
    }
    const tree = row.closest<HTMLElement>('[data-region="session-tree"]')
    if (tree) setTreeTabStop(tree, row)
    row.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: 'nearest' })
  }, [navigation, finishNavigation, keyboardOutsideWindow, rows, heights, estimate, viewport.origin])

  if (!enabled) return <LeftColumnList ref={root} footer={footer}>{rows.map(renderRow)}</LeftColumnList>
  return <LeftColumnList ref={root} labels={virtualLabels} before={renderBeforeHeight} after={renderAfterHeight} footer={footer}>
    {rows.slice(renderStart, renderEnd).map((row, index) => renderRow(row, renderStart + index))}
  </LeftColumnList>
}

/** Where a dragged project would land: above or below the row under the pointer. */
interface DropTarget {
  readonly root: string
  readonly edge: 'before' | 'after'
}

interface DragHandlers {
  readonly dragging: string | null
  readonly over: DropTarget | null
  onStart(event: ReactDragEvent, root: string): void
  onOver(event: ReactDragEvent, root: string): void
  onLeave(): void
  onDrop(event: ReactDragEvent, root: string): void
  onEnd(): void
}

/**
 * Every spelling of one project's folder that a room might be keyed by.
 *
 * `homeOf` deliberately homes a project at the subfolder you have open —
 * `projects.test.ts` pins it, and a second opinion there is a duplicate row.
 * The host keys a room at the *repository*: `Team.createRoom` overwrites
 * whatever root it was handed with `#boardRootOf`'s answer. So opening
 * `<repo>/packages/ui` and making a room there produces a room rooted at
 * `<repo>` and a project row homed at `packages/ui`, and comparing the two
 * as strings drew the project twice — once holding your conversations and
 * once holding your room.
 *
 * Neither side is wrong, and nothing here overrules either: the row's own
 * conversations already carry the repository they came from, so the row can
 * answer to both names without changing what it is called.
 *
 * This is the one disagreement left. The others a room's root could once
 * have carried were the host spelling one folder two ways, and the host
 * resolves both halves through `repositoryOf` now, so a symlinked path or
 * an open parent folder standing in for the repository under it cannot
 * produce one. What survives is structural rather than accidental: the tree
 * homes a project where you are standing and the host names the repository,
 * on purpose, and both go on being right. If that ever stops being true,
 * this can go — a fallback nobody can name a live case for is a liability.
 */
export const projectRoots = (group: ProjectGroup): string[] => [
  ...new Set([
    group.root,
    // Every clone of the repository answers to the project too: a room made
    // in one is filed under the project, not under a row of its own.
    ...group.folders,
    ...group.sessions.map((one) => one.repo?.root).filter((root): root is string => !!root),
  ]),
]

/** Our own drag, not a file from the desktop. */
const PROJECT_MIME = 'application/x-harnessdesk-project'

/**
 * The projects the list is showing, in the order it shows them.
 *
 * A hook rather than a value computed in `SessionTree`, because the controls
 * on the section header act on the same projects — "collapse all" has to
 * know which folders "all" means — and two answers to that question is one
 * too many.
 */
/**
 * A history row for a conversation that is open here and listed nowhere.
 *
 * The history is the agents' own stores read through them, and an agent with
 * no `session/list` — Gemini CLI — lists nothing at all, so the conversation
 * being typed into had no row anywhere in the tree. The same gap opens for a
 * beat after any conversation starts, before the history catches up. The
 * live map is the desk's own knowledge of what is open, and a row drawn from
 * it says what the session says about itself. The repository is left unknown
 * rather than guessed: the grouping already folds a worktree path onto its
 * checkout, which is the case this was found in.
 */
const rowOf = (session: Session): SessionSummary => ({
  id: session.id,
  runtime: session.runtime,
  title: session.title ?? null,
  preview: session.preview ?? firstAsk(session),
  cwd: session.cwd,
  ...(session.folderBinding ? { folderBinding: session.folderBinding } : {}),
  status: session.status,
  quietSince: session.quietSince,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  git: session.git ?? null,
  repo: null,
})

/**
 * What the list is made of.
 *
 * The projects, in the order they are shown; the pinned conversations that
 * ran in a folder that is gone, which no project holds but Pinned still does;
 * and the folders that are gone, which are not listed at all.
 */
// An unresolved historical spelling is not another verified project. Its presence
// must not move the user's project into a different sidebar band mid-interaction.
const knownProject = (group: ProjectGroup) => group.sessions.length === 0 || group.sessions.some(row => row.folderBinding !== null)

/**
 * The projects shown without opening "Other projects": the one you are in, the
 * pinned ones, and every verified one while there are two or fewer. A project
 * that only chats that changed agents hold, with no Team row, is not one of the
 * two: it waits under "Other projects" however few there are. Nor is one you
 * added that holds nothing yet, which folds no project with work in it. The
 * list and the keys that walk it both ask here, and add those where something
 * waits for you (`projectWaits`) and those that stay (`stayingProjects`).
 */
const nearProjects = (
  groups: readonly ProjectGroup[],
  { current, pinnedRoots, saved, hasTeam }: {
    readonly current: ProjectGroup | undefined
    readonly pinnedRoots: readonly string[]
    readonly saved: readonly (WorkspaceEntry | null)[]
    readonly hasTeam: (group: ProjectGroup) => boolean
  },
): ReadonlySet<ProjectGroup> => {
  const left = new Set(groups.filter(group => onlyChangedAgentsHold(group, saved) && !hasTeam(group)))
  const counted = groups.filter(group => knownProject(group) && !left.has(group))
  const bare = (group: ProjectGroup): boolean => group !== current && group.sessions.length === 0 && !group.hiddenSessions?.length && !hasTeam(group)
  const working = counted.filter(group => !bare(group))
  const few = new Set(counted.length <= 2 ? counted : working.length <= 2 ? working : [])
  return new Set(groups.filter(group => group === current || pinnedRoots.includes(group.root) || few.has(group)))
}

/**
 * Whether something in a project waits for the person: a conversation of its
 * own, or a Team. One in Pinned is in sight there. Read from what waits, never
 * from every row.
 */
const projectWaits = (snapshot: AppSnapshot, { teamKeys, lifted, roomsOf, teamRows }: {
  readonly teamKeys: ReadonlySet<string>
  readonly lifted: ReadonlySet<string>
  readonly roomsOf: (group: ProjectGroup) => readonly TeamState[]
  readonly teamRows: ReadonlyMap<string, TeamListRow>
}): (group: ProjectGroup) => boolean => {
  const waiting = new Set([...snapshot.approvals.map(one => one.key), ...snapshot.queues.keys(), ...snapshot.merges?.keys() ?? [], ...snapshot.sessions.keys()]
    .map(key => rowSegmentKey(snapshot.conversationLineages, key)).filter(key => sessionActivity(snapshot, key).needsYou).map(String))
  const teamWaits = (room: TeamState): boolean => {
    const row = teamRows.get(room.id), goal = snapshot.goals.get(room.id)
    return teamInSidebar(row) && (row?.state === 'needs-you' || (waiting.size > 0 &&
      teamSeats(goal, room, goalRunOf(room.id, goal, snapshot.flowExecutions)).some(seat => seat.key && waiting.has(String(seat.key)))))
  }
  return group => (waiting.size > 0 && group.sessions.some(summary => {
    const key = String(sessionKey(summary.runtime, summary.id))
    return waiting.has(key) && !teamKeys.has(key) && !lifted.has(key)
  })) || roomsOf(group).some(teamWaits)
}

/** What a closed group's row says when something in it waits. */
const WAITS_INSIDE = { kind: 'mark', label: 'Needs you', title: ROW_STATE_TITLE.needsYou,
  icon: <SidebarMenuState label="Needs you" title={ROW_STATE_TITLE.needsYou} tone="warning" state="limit" compact /> } as const satisfies LeftColumnTrail

export interface ProjectList {
  readonly groups: ProjectGroup[]
  readonly noFolder: SessionSummary[]
  readonly chatFolders: string[]
  readonly hiddenPinned: SessionSummary[]
  /** Folders that no longer exist and have not been forgotten, each once. */
  readonly gone: readonly string[]
}

export const useProjectList = ({ searching = false, query = '', hideStarting = false }: {
  searching?: boolean; query?: string; hideStarting?: boolean
} = {}): ProjectList => {
  const snapshot = useSnapshot()
  /* Open conversations the history does not list, as rows. Recomputed
     whenever a session changes — cheap, a handful of entries — but the
     grouping below is keyed on the facts a row is drawn from, so a token
     streaming into one of them does not regroup a thousand rows. */
  const liveRows = useMemo(() => {
    const listed = new Set(snapshot.history.map((summary) => String(sessionKey(summary.runtime, summary.id))))
    // While searching, the history holds only what matched, and an open conversation is held to the same title match
    // by the name its row shows: without it, every open conversation stayed listed under any query, even one nothing
    // could match (blind test, 2026-12-12).
    const needle = searching ? query.trim().toLocaleLowerCase() : ''
    return [...snapshot.sessions.entries()]
      .filter(([key, session]) => !snapshot.previewSessions.has(key) && !session.archived && !listed.has(String(key)))
      .map(([, session]) => rowOf(session))
      .filter(row => !needle || (row.title?.trim() || row.preview?.trim() || '').toLocaleLowerCase().includes(needle))
  }, [snapshot.history, snapshot.sessions, snapshot.previewSessions, searching, query])
  /* The facts a live row is drawn from, as one string. The first ask is one
     of them: a conversation opened empty is "Untitled session" until the
     person types, and the row has to learn its name then — a key without
     the preview kept the old label for as long as nothing else about the
     row changed. Assistant tokens never move it, because `firstAsk` reads
     the person's messages only. */
  const liveKey = useMemo(
    () =>
      liveRows
        .map(
          (row) =>
            `${row.runtime}\u0000${row.id}\u0000${row.title ?? ''}\u0000${row.named ?? ''}\u0000${row.preview ?? ''}\u0000${row.cwd}\u0000${row.folderBinding?.path ?? ''}\u0000${row.status.type}\u0000${row.quietSince ?? ''}`,
        )
        .join('\u0001'),
    [liveRows],
  )
  const linkedStarts = hideStarting ? [...snapshot.draftsStarting.values()].flatMap(start => start.session ?? []).join('\u0001') : ''
  const agent = snapshot.listPrefs.agent
  const startingProjects = hideStarting && agent !== null
    ? [...new Set([...snapshot.draftsStarting.values()].flatMap(start => start.project && start.runtime &&
        agentKeyOf(start.runtime, snapshot.runtimes) === agent ? [start.project] : []))].sort().join('\u0000') : ''
  const startingKeys = useMemo(() => new Set(linkedStarts.split('\u0001')), [linkedStarts])
  const liveRef = useRef(liveRows)
  liveRef.current = liveRows
  /* The roots the rooms declare, and not `teams` itself, because that map is
     replaced on every board mutation — a chat post, a claim, a rename — and
     re-grouping the whole history for a message nobody asked this list about
     is work for nothing. Only the set of roots changes what comes out.
     Joined on NUL, the one byte a path cannot hold. */
  const roomRoots = useMemo(
    () => [...new Set([...snapshot.teams.values()].map((team) => roomGroupRootOf(team, [snapshot.workspace, ...snapshot.workspaces])))]
      .sort().join('\u0000'),
    [snapshot.teams, snapshot.workspace, snapshot.workspaces],
  )
  // Wrapped Teams remain in the gone-folder accounting, but only open
  // Teams can earn a project row without independent conversation history.
  const openRoomRoots = useMemo(
    () => [...new Set([...snapshot.teams.values()]
      .filter(team => snapshot.goals.get(team.id)?.goal.state !== 'wrapped')
      .map(team => roomGroupRootOf(team, [snapshot.workspace, ...snapshot.workspaces])))].sort().join('\u0000'),
    [snapshot.teams, snapshot.goals, snapshot.workspace, snapshot.workspaces],
  )
  /* The folders the person added, each a project with or without conversations.
     A worktree is a checkout of one, and a folder the desk has not measured yet
     may be another's alias. Only the disk says which of them are still there. */
  const added = useMemo(() => snapshot.workspaces.filter(workspace => workspace.added && !workspace.requiresOpen && !currentIsWorktree(workspace)
    && !isChatFolder(workspace.path, snapshot.chatsFolderRoots)), [snapshot.workspaces, snapshot.chatsFolderRoots])
  const whereabouts = useFolderWhereabouts(added.map(workspace => workspace.path))
  return useMemo(() => {
    const listed = conversationRows([...liveRef.current, ...snapshot.history], snapshot.historyIdentity, snapshot.conversationLineages)
      .filter(row => !startingKeys.has(sessionKey(row.runtime, row.id)))
    const historyIdentityKeys = new Set(
      snapshot.historyIdentity.map((summary) => String(sessionKey(summary.runtime, summary.id))),
    )
    const identityHistory = [...snapshot.historyIdentity]
    // Visible history can still be search results for a beat after its field
    // is cleared. Only the store's separately maintained full-history identity
    // is authoritative for project homes; live rows can add their own facts.
    for (const summary of liveRef.current) {
      const key = String(sessionKey(summary.runtime, summary.id))
      if (historyIdentityKeys.has(key)) continue
      historyIdentityKeys.add(key)
      identityHistory.push(summary)
    }
    const filtered = snapshot.listPrefs.agent
      ? listed.filter(
          (summary) => agentKeyOf(summary.conversation?.segments.at(-1)?.runtime ?? summary.runtime, snapshot.runtimes) === snapshot.listPrefs.agent,
        )
      : listed
    /* A folder that no longer exists is not a project, and nothing in it is
       listed under one — a deleted clone, a deleted worktree. The
       conversations are not touched: they are still in the history, which
       search and the archive read, and a person who is searching is asking
       for them, so they are drawn then. The one exception is a conversation
       somebody pinned, which they put at the top on purpose: it stays in
       Pinned, where the row says its folder is gone. */
    const pinnedKeys = new Set(snapshot.listPrefs.pinnedSessions.map(String))
    const shown: SessionSummary[] = []
    const hidden: SessionSummary[] = []
    // A conversation's own removed worktree can be put back from its branch (#2443).
    // One whose folder is another one now stays listed: it is not gone, and opening the folder again is the way on.
    const visible = (summary: SessionSummary) => searching || summary.folderReplaced !== undefined || !missingSessionFolder(summary, snapshot) || recreatableWorktree(summary)
    for (const summary of filtered) {
      if (visible(summary)) shown.push(summary)
      else hidden.push(summary)
    }
    const forgotten = new Set(snapshot.listPrefs.forgottenFolders ?? [])
    // Losing the opened alias hides its conversation. A separately verified
    // physical directory still earns the project its row and folder actions.
    const projectOnly = hidden.filter(summary => summary.folderBinding !== null && summary.availableProjectFolder && !forgotten.has(summary.cwd))
    const gone = goneProjectFolders(snapshot.foldersGone, forgotten, hidden.map(measuredSessionFolder), roomRoots, searching)
    const hiddenPinned = hidden.filter((summary) => pinnedKeys.has(String(sessionKey(summary.runtime, summary.id))))
    // The open workspace leads, then what the user pinned in the order they
    // pinned it, then the rest by the chosen order. A worktree you have open
    // is the project it is a checkout of, so the row it leads is that one.
    const projectWorkspace = snapshot.workspace && !isChatFolder(snapshot.workspace.path, snapshot.chatsFolderRoots) ? snapshot.workspace : null
    const list = groupByProject(
      [...shown, ...projectOnly].filter((summary) => !isChatFolder(summary.cwd, snapshot.chatsFolderRoots)),
      snapshot.workspaces.filter(workspace => !isChatFolder(workspace.path, snapshot.chatsFolderRoots)),
      projectWorkspace,
      { identityHistory: identityHistory.filter(summary => !isChatFolder(summary.cwd, snapshot.chatsFolderRoots)), goneFolders: searching ? undefined : new Set(snapshot.foldersGone.keys()),
        seatProjects: seatProjectsOf(snapshot.goals) },
    ).map(group => {
      if (!projectOnly.length) return group
      const hiddenSessions = group.sessions.filter(summary => !visible(summary))
      return hiddenSessions.length ? { ...group, hiddenSessions, sessions: group.sessions.filter(visible) } : group
    })
    // A legacy conversation may know only a reused spelling. Its workspace's
    // separately verified physical folder still has its own project actions.
    for (const summary of filtered) {
      const folder = summary.availableProjectFolder
      if (summary.folderBinding !== null || !folder || forgotten.has(summary.cwd) || list.some(group => group.folders.includes(folder))) continue
      list.push({ root: folder, name: folderName(folder), sessions: [], updatedAt: summary.updatedAt, folders: [folder] })
    }
    // In an agent-filtered list, a matching first send can be the project's
    // only row until its conversation is listed.
    for (const root of startingProjects ? startingProjects.split('\u0000') : []) {
      if (!list.some(group => group.root === root || group.folders.includes(root))) {
        list.push({ root, name: folderName(root), sessions: [], updatedAt: 0, folders: [root] })
      }
    }
    const pinned = migratedRoots(snapshot.listPrefs.pinned, snapshot.workspace, list)
    // A folder just opened has no sessions to be grouped by, and a list that
    // does not mention the folder you are in leaves "where am I" to the branch
    // chip. It gets its row — empty — until the first conversation fills it,
    // unless it is a copy of a project the list already has.
    const current = projectGroupRootOf(projectWorkspace)
    const holding = groupHolding(list, projectWorkspace)
    const currentGone = projectWorkspace?.realPath
      ? snapshot.unavailableWorkspaceFolder === projectWorkspace.realPath
      : projectWorkspace !== null && snapshot.foldersGone.has(projectWorkspace.path)
    const emptyAt = new Map<string, number>()
    if (current && projectWorkspace && !snapshot.listPrefs.agent && !holding && (searching || !currentGone)) {
      emptyAt.set(repositoryOf(projectWorkspace, current), list.length)
      list.push({ root: current, name: folderName(current), sessions: [], updatedAt: 0, folders: [current] })
    }
    // An added folder keeps its row, with no conversation in it, until the person
    // removes it. One the disk no longer has is counted with the other gone ones.
    const lost: string[] = []
    if (!searching && !snapshot.listPrefs.agent) for (const workspace of added) {
      const own = projectGroupRootOf(workspace), found = whereabouts(workspace.path)
      if (own === null || own === current || !found || groupHolding(list, workspace)) continue
      if (found.state === 'missing' || snapshot.foldersGone.has(workspace.path) || snapshot.foldersGone.has(own)) {
        if (!forgotten.has(workspace.path)) lost.push(workspace.path)
        continue
      }
      // Two folders of one repository, or two clones of it, are one project, as they are once it has conversations.
      const repository = repositoryOf(workspace, own), at = emptyAt.get(repository), row = at === undefined ? undefined : list[at]
      if (at !== undefined && row) {
        list[at] = { ...row, folders: [...row.folders, own] }
        continue
      }
      emptyAt.set(repository, list.length)
      list.push({ root: own, name: folderName(own), sessions: [], updatedAt: workspace.lastOpenedAt, folders: [own] })
    }
    /* And a room earns its project a row for the same reason, with more of a
       claim to one: nothing creates a room implicitly — somebody made it and
       gave it a name, and it is a place the list is meant to reach.
       The groups above are keyed by what the *sessions* said about their
       checkout; a room is keyed by the root the *host* resolved when it was
       made. Those agree in the ordinary case and part company in real ones —
       a project nothing has reached `history` from yet (a session lands in
       `sessions` a beat before `history`, so a room's own members do not
       make its project a group), and a folder the host can no longer
       resolve at all, whose room keeps the root it was recorded with.
       A room whose root is merely a different *spelling* of a folder the
       tree already draws is not this loop's business: `projectRoots` above
       matches those onto the row that is already there.
       Either way a room with no group was drawn nowhere at all: it is
       only ever rendered from inside a project, so the tree held thirteen
       rooms and showed one, and the five for the folder being worked in were
       the ones missing while a room from another project stayed. Reaching a
       room is the whole point of the row, so the row comes first and the
       disagreement shows as an extra folder rather than as nothing. That
       folder is never the current one — the fallback above would already have
       made that row — so past two projects it waits inside "Other projects"
       with everything else you are not standing in. */
    const claimed = new Set(list.flatMap((group) => projectRoots(group)))
    for (const root of openRoomRoots.split('\u0000')) {
      // The empty string is "no rooms at all", and a room with no folder has
      // none to be filed under either — the same answer serves both.
      if (isChatFolder(root, snapshot.chatsFolderRoots) || claimed.has(root) || !searching && snapshot.foldersGone.has(root)) continue
      list.push({ root, name: folderName(root), sessions: [], updatedAt: 0, folders: [root] })
      claimed.add(root)
    }
    // The folder you have open leads — unless you have put it somewhere
    // yourself, in which case the place you put it wins. Nothing else in the
    // list may quietly overrule an arrangement someone made by hand.
    const lead = holding ?? list.find((group) => group.root === current)
    const rank = (group: ProjectGroup): number => {
      const index = pinned.indexOf(group.root)
      if (index !== -1) return index
      if (group === lead) return -1
      return pinned.length
    }
    const pinnedSessions = snapshot.listPrefs.pinnedSessions
    for (const group of list) {
      group.sessions.sort((a, b) => {
        const aKey = String(sessionKey(a.runtime, a.id))
        const bKey = String(sessionKey(b.runtime, b.id))
        const aPin = pinnedSessions.indexOf(aKey)
        const bPin = pinnedSessions.indexOf(bKey)
        if (aPin !== -1 && bPin !== -1) return aPin - bPin
        if (aPin !== -1) return -1
        if (bPin !== -1) return 1
        return 0
      })
    }
    const groups = list.sort((a, b) => {
      const byRank = rank(a) - rank(b)
      if (byRank !== 0) return byRank
      if (snapshot.listPrefs.sort === 'name') return a.name.localeCompare(b.name)
      return b.updatedAt - a.updatedAt
    })
    const noFolder = shown.filter((summary) => isChatFolder(summary.cwd, snapshot.chatsFolderRoots)).sort((a, b) => b.updatedAt - a.updatedAt)
    const chatFolders = [...new Set([...noFolder.map(summary => summary.cwd),
      ...openRoomRoots.split('\u0000').filter(root => root !== '' && isChatFolder(root, snapshot.chatsFolderRoots))])]
    return { groups, noFolder, chatFolders, hiddenPinned, gone: lost.length ? [...new Set([...gone, ...lost])].sort() : gone }
  }, [added, whereabouts, snapshot.history, snapshot.historyIdentity, snapshot.conversationLineages, snapshot.runtimes, snapshot.goals, snapshot.chatsFolderRoots, liveKey, startingKeys, startingProjects, snapshot.listPrefs.agent, snapshot.listPrefs.pinned, snapshot.listPrefs.pinnedSessions, snapshot.listPrefs.sort, snapshot.listPrefs.forgottenFolders, snapshot.foldersGone, snapshot.boundFolderStates, snapshot.workspace, snapshot.unavailableWorkspaceFolder, snapshot.workspaces, roomRoots, openRoomRoots, searching])
}

const useTeamKeys = (): ReadonlySet<string> => {
  const { teams, goals, flowExecutions } = useSnapshot()
  return useMemo(() => teamKeysOf({ teams, goals, flowExecutions }), [teams, goals, flowExecutions])
}

/** The Pinned band: the pinned conversations, in the order they were pinned, wherever they live. */
const pinnedRowsOf = (
  { groups, noFolder, hiddenPinned }: Pick<ProjectList, 'noFolder' | 'hiddenPinned'> & { readonly groups: readonly ProjectGroup[] },
  pinnedSessions: readonly string[],
  teamKeys: ReadonlySet<string>,
): SessionSummary[] => {
  const byKey = new Map([...groups.flatMap((group) => group.sessions), ...noFolder, ...hiddenPinned].map((summary) => [String(sessionKey(summary.runtime, summary.id)), summary]))
  return pinnedSessions
    .filter(key => !teamKeys.has(String(key)))
    .map((key) => byKey.get(String(key)))
    .filter((summary): summary is SessionSummary => summary !== undefined)
}

/**
 * The conversations in the order the sidebar lists them, for the keys that
 * walk it (#2352). Read from the same model the sidebar is drawn from, so it
 * holds with the sidebar folded away: a project the list has folded is
 * skipped, the Teams' seats stay under their Teams, and a pinned conversation
 * is named once, in Pinned.
 */
export const useConversationOrder = (): readonly string[] => {
  const store = useStore()
  const snapshot = useSnapshot()
  const { groups, noFolder, hiddenPinned, chatFolders } = useProjectList()
  const teamKeys = useTeamKeys()
  const { pinnedSessions, collapsed: folded, pinned: pinnedProjects, othersOpen } = snapshot.listPrefs
  return useMemo(() => {
    const pinned = pinnedRowsOf({ groups, noFolder, hiddenPinned }, pinnedSessions, teamKeys)
    const lifted = new Set(pinned.map((summary) => String(sessionKey(summary.runtime, summary.id))))
    const loose = (summary: SessionSummary): boolean => {
      const key = String(sessionKey(summary.runtime, summary.id))
      return !teamKeys.has(key) && !lifted.has(key)
    }
    const closed = new Set(migratedRoots(folded, snapshot.workspace, groups))
    const pinnedRoots = migratedRoots(pinnedProjects, snapshot.workspace, groups)
    const current = groupHolding(groups, snapshot.workspace)
    const historyByKey = new Map(snapshot.history.map(summary => [String(sessionKey(summary.runtime, summary.id)), summary]))
    const roomsByProject = roomsByProjectFor(snapshot.teams, snapshot.foldersGone, [snapshot.workspace, ...snapshot.workspaces], false)
    const teamRows = new Map(teamsInput(snapshot).map(input => [input.team.id, teamListRow(input)]))
    const shownTeams = new Set([...teamRows].filter(([, row]) => teamInSidebar(row)).map(([id]) => id))
    const teamsIn = (roots: readonly string[]) => roots.flatMap(root => roomsByProject.get(root) ?? [])
      .filter(room => shownTeams.has(room.id))
      .map(room => ({ updatedAt: room.updatedAt, sessions: roomMembers(room, [], snapshot, lifted, historyByKey, {
        // Unfiltered RoomRow keeps a Seat openable from its retained history,
        // even when that Seat’s separate checkout has since disappeared.
        keepGone: snapshot.listPrefs.agent === null,
      }) }))
    const near = nearProjects(groups, { current, pinnedRoots, saved: [snapshot.workspace, ...snapshot.workspaces],
      hasTeam: group => projectRoots(group).some(root => roomsByProject.get(root)?.some(room => shownTeams.has(room.id))) })
    const waits = projectWaits(snapshot, { teamKeys, lifted, teamRows, roomsOf: group => projectRoots(group).flatMap(root => roomsByProject.get(root) ?? []) })
    const { stay } = stayingProjects(store, current?.root ?? null)
    const inSight = (group: ProjectGroup): boolean => near.has(group) || stay.has(group.root) || waits(group)
    return conversationOrder({
      pinned,
      // As drawn: the near ones first, then what "Other projects" holds.
      projects: [...groups.filter(inSight), ...groups.filter(group => !inSight(group))].map((group) => {
        return { open: !closed.has(group.root) && (inSight(group) || othersOpen), sessions: group.sessions.filter(loose), teams: teamsIn(projectRoots(group)) }
      }),
      chats: noFolder.filter(loose),
      chatTeams: teamsIn(chatFolders),
    })
  }, [groups, noFolder, hiddenPinned, chatFolders, teamKeys, pinnedSessions, folded, pinnedProjects, othersOpen, snapshot, store])
}

/**
 * Which of the listed conversations wait on you, read when the key is pressed
 * rather than on every change. The same two tests the rows' marks use: an
 * approval, a paused queue, a merge that stopped or a waiting turn needs you; a finished turn you
 * have not opened and are not looking at is unread. A Team's seat is judged
 * as the conversation it is, so it counts exactly when it is in `order`.
 */
export const conversationAttention = (snapshot: AppSnapshot, order: readonly string[]): ReadonlyMap<string, ConversationAttention> => {
  const historyByKey = new Map([...snapshot.historyIdentity, ...snapshot.history].map(summary => [String(sessionKey(summary.runtime, summary.id)), summary]))
  const states = new Map<string, ConversationAttention>()
  for (const key of order) {
    const { key: current, live, needsYou } = sessionActivity(snapshot, key as SessionKey)
    if (needsYou) {
      states.set(key, 'needs-you')
      continue
    }
    // After a switch of agent the row keeps its first segment's name, and the newest one's times (`conversationRows`).
    const first = historyByKey.get(key), newest = historyByKey.get(current)
    if (quietSinceOf(live, newest) !== undefined) continue
    const completed = newest?.lastCompletedAt ?? first?.lastCompletedAt ?? 0, opened = newest?.lastOpenedAt ?? first?.lastOpenedAt ?? 0
    if (!sessionVisible(snapshot, current) && completed > opened) states.set(key, 'unread')
  }
  return states
}

/** The projects alone: what the section's own controls act on. */
export const useProjectGroups = (options: { searching?: boolean } = {}): ProjectGroup[] =>
  useProjectList(options).groups

// Project folders are enough to resolve aliases; session summaries must not
// be retained by a long-lived action.
const projectToggleAction = (store: Pick<AppStore, 'getSnapshot' | 'setListPrefs' | 'toggleCollapsed'>, projects: readonly { root: string; folders: readonly string[] }[]): ((key: string) => void) => key => {
  const project = projects.find(one => one.root === key)
  const stored = store.getSnapshot().listPrefs.collapsed
  // Resolve aliases even when filtering or pending history prevents migration.
  if (project && stored.some(root => root !== key && project.folders.includes(root))) {
    store.setListPrefs({ collapsed: stored.filter(root => !project.folders.includes(root)) })
  } else store.toggleCollapsed(key)
}

/** A bound action carries only the store and folder names, not a render's snapshot. */
const foldProjects = (store: Pick<AppStore, 'setProjectsCollapsed'>, roots: readonly string[], collapsed: boolean): void =>
  store.setProjectsCollapsed(roots, collapsed)
const projectFoldAction = (store: Pick<AppStore, 'setProjectsCollapsed'>, roots: readonly string[], collapsed: boolean): (() => void) =>
  foldProjects.bind(null, store, roots, collapsed)

// Keep stable row handlers independent of the surrounding render snapshot.
const useClearSessionSelection = (setSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>, anchor: { current: string | null }) =>
  useCallback(() => { setSelection(new Set()); anchor.current = null }, [])

const usePickSession = (
  store: AppStore,
  clearSelection: () => void,
  picks: { current: { rows: SessionSummary[]; activeKey: string | null } },
  anchor: { current: string | null },
  setSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
) => {
  return useCallback((summary: SessionSummary, event: Pick<ReactMouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>) => {
    const key = String(sessionKey(summary.runtime, summary.id))
    const { rows, activeKey } = picks.current
    if (event.shiftKey) {
      const keys = rows.map(row => String(sessionKey(row.runtime, row.id)))
      const from = keys.indexOf(anchor.current ?? activeKey ?? key), to = keys.indexOf(key)
      const range = from < 0 ? [key] : keys.slice(Math.min(from, to), Math.max(from, to) + 1)
      setSelection(current => new Set([...(event.metaKey || event.ctrlKey ? current : []), ...range]))
      anchor.current ??= activeKey ?? key
    } else if (event.metaKey || event.ctrlKey) {
      setSelection(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
      anchor.current = key
    } else {
      clearSelection()
      anchor.current = key
      void store.openSession(summary.id, { runtime: summary.runtime, browsing: true })
    }
  }, [store, clearSelection])
}

/* A row's New session (+) is a Tab stop beside the row that holds the tree's one stop, so a keyboard reaches it
   from the row it acts on (#2397); the stylesheet shows it while that row has keyboard focus. Menu actions stay
   off the Tab order: the row's menu key opens them. */
const NEW_IN_ROW = '[data-slot="sidebar-menu-action"]:not([aria-haspopup])'
const setTreeTabStop = (tree: HTMLElement, entry?: HTMLButtonElement) => {
  const row = entry?.closest('[data-left-row]')
  tree.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
    if (button.closest('[role="toolbar"], [data-left-projects-head]')) return
    const tabIndex = button === entry || (row != null && button.matches(NEW_IN_ROW) && button.closest('[data-left-row]') === row) ? 0 : -1
    if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex
  })
}

/** What a row of the list is, whichever element draws it: a project that leaves a fold is drawn anew. */
const rowIdentity = (row: Element): string => row.closest<HTMLElement>('[data-session-key]')?.dataset.sessionKey
  ?? `${row.closest<HTMLElement>('[data-project-root]')?.dataset.projectRoot ?? ''}\u0000${row.querySelector('[data-slot="sidebar-menu-label-content"]')?.textContent ?? ''}`

/**
 * Where the keyboard goes when a project's question takes rows from the list: to the project's row if it stayed, else
 * to the next row that did, which is now in its place, or else the one before it. Without this the focus is left on the
 * page. Asked before the rows go, answered after. Whether that row wears a ring is the document's to say: it does not
 * after a mouse.
 */
const useRowTakesItsPlace = (treeRef: { current: HTMLElement | null }) => useCallback((root: string): (() => void) => {
  const rows = () => [...(treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]') ?? [])]
  const head = () => [...(treeRef.current?.querySelectorAll<HTMLElement>('[data-project-root]') ?? [])]
    .find(one => one.dataset.projectRoot === root)?.querySelector<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')
  const before = rows()
  const at = before.indexOf(head()!)
  const neighbours = [...before.slice(at + 1), ...before.slice(0, Math.max(at, 0)).reverse()].map(rowIdentity)
  const move = () => {
    const tree = treeRef.current
    const active = document.activeElement
    // Only a focus nothing holds: the person may have gone elsewhere while a long list was archived.
    if (!tree || at < 0 || active && active !== document.body && !active.closest('[role="menu"][data-closed]')) return
    const now = rows()
    const identities = now.map(rowIdentity)
    const row = head() ?? now[neighbours.map(one => identities.indexOf(one)).find(index => index >= 0) ?? 0]
    if (!row) return
    setTreeTabStop(tree, row)
    row.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: 'nearest' })
  }
  // The store tells its listeners a frame after the change, and a project may come up the list in the one after.
  return () => { window.requestAnimationFrame(() => window.requestAnimationFrame(move)) }
}, [treeRef])

const useSessionTreeKeyDown = (
  setSelection: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
  anchor: { current: string | null },
  picks: { current: { rows: SessionSummary[]; activeKey: string | null } },
  pickSession: ReturnType<typeof usePickSession>,
  treeRef: { current: HTMLElement | null },
  typeahead: { current: { text: string; timer: number } },
  setNavigationTarget: React.Dispatch<React.SetStateAction<RowNavigation | null>>,
) => {
  return useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target
    if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest('[data-left-projects-head]')) return
    if (event.key === 'Escape') { setSelection(new Set()); anchor.current = null; return }
    if (!(target instanceof HTMLButtonElement) || !target.matches('[data-slot="sidebar-menu-button"]')) return
    if (event.key === ' ' && (event.shiftKey || event.metaKey || event.ctrlKey)) {
      const key = target.closest<HTMLElement>('[data-session-key]')?.dataset.sessionKey
      const row = picks.current.rows.find(row => String(sessionKey(row.runtime, row.id)) === key)
      if (row) { event.preventDefault(); pickSession(row, { metaKey: true, ctrlKey: false, shiftKey: false }) }
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey && event.key !== '.') return
    const rows = [...(treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]') ?? [])]
    const index = rows.indexOf(target)
    if (index < 0) return
    const focus = (row: HTMLButtonElement | undefined) => {
      if (!row) return false
      if (treeRef.current) setTreeTabStop(treeRef.current, row)
      row.focus()
      row.scrollIntoView?.({ block: 'nearest' })
      return true
    }
    const focusInProject = (project: HTMLElement, index: number) => {
      const mounted = project.querySelector<HTMLButtonElement>(`[data-virtual-index="${index}"] [data-slot="sidebar-menu-button"]`)
      if (focus(mounted ?? undefined)) return
      const root = project.parentElement?.dataset.navigationRoot
      if (root && document.activeElement === target) setNavigationTarget({ root, index, from: target, list: project })
    }
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey || event.key === '.' && event.metaKey) {
      event.preventDefault()
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }))
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      target.click()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      const nested = target.closest('[data-nested="true"]')
      const leavingSeats = nested && direction > 0 && rows[index + direction]?.closest('[data-nested="true"]') !== nested
      const virtual = nested && !leavingSeats ? null : target.closest<HTMLElement>('[data-virtual-index][data-virtual-count]')
      const project = target.closest<HTMLElement>('[data-virtual-project="true"]')
      const current = Number(virtual?.dataset.virtualIndex)
      const count = Number(virtual?.dataset.virtualCount)
      if (virtual && project?.hasAttribute('data-virtual-labels') && !rows[index + direction]?.closest('[data-nested="true"]') && Number.isInteger(current) && Number.isInteger(count)) {
        const nextIndex = current + direction
        if (nextIndex >= 0 && nextIndex < count) {
          focusInProject(project, nextIndex)
          return
        }
      }
      const next = rows[index + direction]
      if (focus(next)) return
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const virtual = target.closest('[data-nested="true"]') ? null : target.closest<HTMLElement>('[data-virtual-index][data-virtual-count]')
      const project = target.closest<HTMLElement>('[data-virtual-project="true"]')
      const windowedProject = project?.hasAttribute('data-virtual-labels') ? project : null
      if (virtual && windowedProject) {
        const count = Number(virtual.dataset.virtualCount)
        const targetIndex = event.key === 'Home' ? 0 : count - 1
        if (Number.isInteger(targetIndex) && targetIndex >= 0) focusInProject(windowedProject, targetIndex)
        return
      }
      const row = event.key === 'Home' ? rows[0] : rows[rows.length - 1]
      if (row) focus(row)
      return
    }
    if (event.key === 'ArrowRight' && target.hasAttribute('aria-expanded')) {
      event.preventDefault()
      if (target.getAttribute('aria-expanded') !== 'true') {
        target.click()
        window.requestAnimationFrame(() => {
          if (document.activeElement !== target) return
          const next = treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')[index + 1]
          focus(next)
        })
      }
      else focus(rows[index + 1])
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (target.getAttribute('aria-expanded') === 'true') target.click()
      else {
        const parent = target.closest('[data-nested="true"]')?.parentElement?.querySelector<HTMLButtonElement>(':scope > [data-left-row] > [data-slot="sidebar-menu-button"]') ?? target.closest('[data-project-root], [data-no-folder]')?.querySelector<HTMLButtonElement>('[data-slot="sidebar-menu-button"][aria-expanded]') ?? rows.slice(0, index).reverse().find((row) => row.getAttribute('aria-expanded') === 'true')
        focus(parent)
      }
      return
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      typeahead.current.text += event.key.toLocaleLowerCase()
      window.clearTimeout(typeahead.current.timer)
      typeahead.current.timer = window.setTimeout(() => { typeahead.current.text = '' }, 500)
      const query = typeahead.current.text
      const virtual = target.closest('[data-nested="true"]') ? null : target.closest<HTMLElement>('[data-virtual-index][data-virtual-count]')
      const project = target.closest<HTMLElement>('[data-virtual-project="true"]')
      const windowedProject = project?.hasAttribute('data-virtual-labels') ? project : null
      const labels: string[] = virtual && windowedProject
        ? JSON.parse(windowedProject.dataset.virtualLabels ?? '[]') as string[]
        : rows.map((candidate) => candidate.querySelector('[data-slot="sidebar-menu-label"]')?.textContent?.trim() ?? candidate.textContent?.trim() ?? '')
      const current = windowedProject && virtual ? Number(virtual.dataset.virtualIndex) : index
      for (let offset = 1; offset <= labels.length; offset += 1) {
        const nextIndex = (current + offset) % labels.length
        if (!labels[nextIndex]?.toLocaleLowerCase().startsWith(query)) continue
        event.preventDefault()
        if (virtual && windowedProject) focusInProject(windowedProject, nextIndex)
        else focus(rows[nextIndex])
        break
      }
    }
  }, [])
}

const useArrangeProjects = (
  groups: readonly ProjectGroup[], near: readonly ProjectGroup[], pinned: AppSnapshot['listPrefs']['pinned'],
  workspace: AppSnapshot['workspace'], store: AppStore, setAnnouncement: React.Dispatch<React.SetStateAction<string>>,
) => {
  return useCallback(
    (root: string, beforeRoot: string | null) => {
      const order = near.map((group) => group.root).filter((entry) => entry !== root)
      const at = beforeRoot === null ? order.length : order.indexOf(beforeRoot)
      const index = at === -1 ? order.length : at
      const arranged = [...order.slice(0, index), root, ...order.slice(index)]
      // Only the project you dragged joins the run: moving one thing must not
      // quietly arrange the others, and the folder you happen to have open is
      // in this list for a different reason than the ones you put here.
      const existingPinned = migratedRoots(pinned, workspace, groups)
      const keep = new Set([...existingPinned, root])
      const shown = arranged.filter((entry) => keep.has(entry))
      // A pinned project whose sessions have all been archived has no row to
      // be arranged among. It keeps its pin rather than losing it to a drag
      // that was never about it.
      const offscreen = existingPinned.filter((entry) => !shown.includes(entry))
      store.setListPrefs({ pinned: [...shown, ...offscreen] })
      setAnnouncement(`Moved to position ${shown.indexOf(root) + 1} of ${shown.length}`)
    },
    [groups, near, pinned, workspace, store],
  )
}

const projectDragHandlers = (
  dragging: string | null, over: DropTarget | null, near: readonly ProjectGroup[],
  arrange: ReturnType<typeof useArrangeProjects>, setDragging: React.Dispatch<React.SetStateAction<string | null>>,
  setOver: React.Dispatch<React.SetStateAction<DropTarget | null>>,
): DragHandlers => {


  return {
    dragging,
    over,
    onStart: (event, root) => {
      event.dataTransfer.setData(PROJECT_MIME, root)
      event.dataTransfer.effectAllowed = 'move'
      setDragging(root)
    },
    onOver: (event, root) => {
      if (!dragging || dragging === root) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const box = event.currentTarget.getBoundingClientRect()
      setOver({ root, edge: event.clientY < box.top + box.height / 2 ? 'before' : 'after' })
    },
    onLeave: () => setOver(null),
    onDrop: (event, root) => {
      if (!dragging || dragging === root) return
      event.preventDefault()
      const edge = over?.root === root ? over.edge : 'before'
      const after = near[near.findIndex((group) => group.root === root) + 1]
      arrange(dragging, edge === 'before' ? root : (after?.root ?? null))
      setDragging(null)
      setOver(null)
    },
    onEnd: () => {
      setDragging(null)
      setOver(null)
    },
  }
}

const useSetOthersOpen = (store: AppStore) => useCallback((open: boolean) => store.setOthersOpen(open), [store])

export const SessionTree = ({ now, searching = false, filter = '', searchEmptyState = null, suppressSelection = false, projectsHead }: {
  projectsHead?: ReactNode
  now: number
  searching?: boolean
  filter?: string
  searchEmptyState?: ReactNode
  suppressSelection?: boolean
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const treeRef = useRef<HTMLElement>(null)
  const typeahead = useRef({ text: '', timer: 0 })
  const [navigationTarget, setNavigationTarget] = useState<RowNavigation | null>(null)
  const finishNavigation = useCallback((navigation: RowNavigation) => {
    setNavigationTarget(current => current === navigation ? null : current)
  }, [])
  const lastReveal = useRef<string | null>(null)
  const [expandedTeams, setExpandedTeams] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const openRoomIds = useMemo(() => new Set(panes(snapshot.layout.root)
    .flatMap(pane => pane.view.kind === 'room' ? [pane.view.room] : [])), [snapshot.layout.root])
  const compactTeams = projectsHead != null
  // In the project list the room stays compact until its members are opened.
  useEffect(() => {
    if (compactTeams) return
    setExpandedTeams(current => {
      const missing = [...openRoomIds].filter(id => !current.has(id))
      return missing.length > 0 ? new Map([...current, ...missing.map(id => [id, true] as const)]) : current
    })
  }, [compactTeams, openRoomIds])
  const filterKey = JSON.stringify([searching ? filter.trim() : null, snapshot.listPrefs.agent])
  const [filterExpansion, setFilterExpansion] = useState<{ key: string; teams: ReadonlyMap<string, boolean> }>(() => ({ key: filterKey, teams: new Map() }))
  useEffect(() => {
    setFilterExpansion(current => current.key === filterKey ? current : { key: filterKey, teams: new Map() })
  }, [filterKey])
  const historyByKey = useMemo(() => new Map(snapshot.history.map(one => [String(sessionKey(one.runtime, one.id)), one])), [snapshot.history])
  const { groups: allGroups, noFolder, chatFolders, hiddenPinned, gone } = useProjectList({ searching, query: filter, hideStarting: !searching })
  const activeKey = snapshot.activeSessionKey && rowSegmentKey(snapshot.conversationLineages, snapshot.activeSessionKey)
  const focusedDraft = draftIdOf(snapshot)
  const focusedView = findPane(snapshot.layout, snapshot.layout.focused)?.view
  const pendingDraft = focusedView?.kind === 'conversation' && focusedView.session === null
    && snapshot.draftsStarting.has(focusedDraft) ? focusedDraft : undefined
  const linkedDraft = activeKey ? [...snapshot.draftsStarting].find(([, start]) => start.session === activeKey)?.[0] : undefined
  const activeDraft = pendingDraft ?? linkedDraft ?? (activeKey ? snapshot.startedDraftRows.get(activeKey)?.draft : undefined)
  const activePlace = activeDraft === undefined ? activeKey : `draft:${activeDraft}`
  const workspace = snapshot.workspace
  const project = workspace && !isChatFolder(workspace.path, snapshot.chatsFolderRoots) ? projectGroupRootOf(workspace) : null
  // Sending is an explicit change. The same chat becoming live keeps its identity and its place.
  const hold = useHeldOrder(JSON.stringify([activePlace, snapshot.listPrefs, filterKey, project, snapshot.historyPages, snapshot.broughtBack.length]), searching)
  // Before anything is told from how many projects there are: a new one would move the others.
  const groups = hold.order('projects', allGroups, group => group.root)
  const noFolderGroup = useMemo<ProjectGroup>(() => ({ root: 'no-folder', name: 'Chats', sessions: noFolder, folders: chatFolders, updatedAt: 0 }), [noFolder, chatFolders])
  const [noFolderOpen, setNoFolderOpen] = useState(false)
  const collapsed = useMemo(
    () => new Set(migratedRoots(snapshot.listPrefs.collapsed, snapshot.workspace, groups)),
    [snapshot.listPrefs.collapsed, snapshot.workspace, groups],
  )

  /* A pin or a fold recorded under a folder that has since been folded into a
     project — a clone, say, that was a row of its own — is the project's, and
     is read that way above. It is rewritten under the project's home as well,
     once, so a toggle or a move works on what is stored and a stale spelling
     cannot bring the pin back after it is undone. Only from the whole list: a
     filtered or searched one is a part of it, and a part must not decide. */
  const listIsWhole = !searching && snapshot.listPrefs.agent === null && !snapshot.historyLoading && snapshot.historyCursor === null
  useEffect(() => {
    if (!listIsWhole) return
    const pinned = migratedRoots(snapshot.listPrefs.pinned, null, groups)
    const folded = migratedRoots(snapshot.listPrefs.collapsed, null, groups)
    const same = (left: readonly string[], right: readonly string[]) =>
      left.length === right.length && left.every((entry, index) => entry === right[index])
    if (same(pinned, snapshot.listPrefs.pinned) && same(folded, snapshot.listPrefs.collapsed)) return
    store.setListPrefs({ pinned: [...pinned], collapsed: [...folded] })
  }, [groups, listIsWhole, snapshot.listPrefs.collapsed, snapshot.listPrefs.pinned, store])

  const expandedProjects = useMemo(
    () => new Set(migratedRoots(snapshot.listPrefs.expandedProjects ?? [], snapshot.workspace, groups)),
    [snapshot.listPrefs.expandedProjects, snapshot.workspace, groups],
  )

  const toggle = useMemo(
    () => projectToggleAction(store, groups.map(({ root, folders }) => ({ root, folders: [...folders] }))),
    [groups, store],
  )

  const teamKeys = useTeamKeys()
  const pinnedRows = useMemo(
    () => pinnedRowsOf({ groups, noFolder, hiddenPinned }, snapshot.listPrefs.pinnedSessions, teamKeys),
    [groups, noFolder, hiddenPinned, snapshot.listPrefs.pinnedSessions, teamKeys],
  )
  const liftedKeys = useMemo(
    () => new Set(pinnedRows.map((summary) => String(sessionKey(summary.runtime, summary.id)))),
    [pinnedRows],
  )


  /* The rooms in each project, so a room can be drawn where it belongs.
     There used to be one line above the whole tree reading "Room · 2 open · 1
     claimed" for whichever folder was open, which is not a place in a tree:
     it named one project's room while standing over all of them, it could
     only ever name *one*, and a project can hold several. Rooms are rows in
     the tree now, beside the sessions, which is where the things you open
     live. */
  const roomsByProject = useMemo(() => {
    const all = roomsByProjectFor(snapshot.teams, snapshot.foldersGone, [snapshot.workspace, ...snapshot.workspaces], searching)
    const needle = searching ? filter.trim().toLocaleLowerCase() : ''
    if (!needle) return all
    /* A Team is held to the same match as a conversation: its name, a Seat's
       name, or a Seat conversation the search returned. Without it every Team
       stayed listed under a query nothing could match, and the list never said
       so (blind test, 2026-12-12). */
    const matches = (room: TeamState): boolean => {
      if (room.name.toLocaleLowerCase().includes(needle)) return true
      const goal = snapshot.goals.get(room.id)
      return teamSeats(goal, room, goalRunOf(room.id, goal, snapshot.flowExecutions)).some(seat =>
        seat.name.toLocaleLowerCase().includes(needle) || (seat.key !== null && seat.key !== undefined && historyByKey.has(String(seat.key))))
    }
    return new Map([...all].map(([root, rooms]) => [root, rooms.filter(matches)] as const))
  }, [snapshot.teams, snapshot.foldersGone, snapshot.workspace, snapshot.workspaces, searching, filter, snapshot.goals, snapshot.flowExecutions, historyByKey])

  // The current project stays open; the rest fold under "Other projects"
  // once there are enough of them for the fold to save anything. The fold's
  // state lives in preferences rather than in localStorage: the renderer is
  // served from a fresh origin on every launch, so anything written there is
  // gone by the next one.
  const othersOpen = snapshot.listPrefs.othersOpen
  const setOthersOpen = useSetOthersOpen(store)
  // One dialog for the whole list rather than one per row: it is modal, only
  // one can be open, and a row that unmounts while its own dialog was open —
  // which is exactly what a delete does — would take the dialog with it.
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set())
  const anchor = useRef<string | null>(null)
  // The question as it was asked: what goes, and what stays with its reason.
  const [bulkDelete, setBulkDelete] = useState<{
    readonly go: readonly SessionSummary[]
    readonly stay: readonly { readonly key: SessionKey; readonly name: string; readonly why: string }[]
  } | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkError, setBulkError] = useState<string | null>(null)
  const selectionOrder: SessionSummary[] = [...pinnedRows]
  const clearSelection = useClearSessionSelection(setSelection, anchor)
  const picks = useRef({ rows: selectionOrder, activeKey: activeKey as string | null })
  picks.current = { rows: selectionOrder, activeKey }
  const selectionMenu = useContextMenu()
  const pickSession = usePickSession(store, clearSelection, picks, anchor, setSelection)

  // The project the folder you have open belongs to — its home, or a clone of
  // it — read from the groups, never by comparing the folder with a home.
  const currentGroup = groupHolding(groups, snapshot.workspace)
  const pinnedRoots = migratedRoots(snapshot.listPrefs.pinned, snapshot.workspace, groups)

  useEffect(() => {
    const tree = treeRef.current
    if (!tree) return
    const rows = [...tree.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')]
    // Focus on a row's + still holds that row.
    const held = rows.find((row) => row === document.activeElement || row.closest('[data-left-row]')?.contains(document.activeElement))
    const active = rows.find((row) => row.hasAttribute('aria-current'))
    setTreeTabStop(tree, held ?? active ?? rows[0])
  })

  const rowTakesItsPlace = useRowTakesItsPlace(treeRef)
  const onTreeKeyDown = useSessionTreeKeyDown(setSelection, anchor, picks, pickSession, treeRef, typeahead, setNavigationTarget)
  const teamInputs = teamsInput(snapshot)
  const teamInputsById = new Map(teamInputs.map(input => [input.team.id, input]))
  const teamRows = new Map(teamInputs.map(input => [input.team.id, teamListRow(input)]))
  const waits = projectWaits(snapshot, { teamKeys, lifted: liftedKeys, teamRows,
    roomsOf: group => (group === noFolderGroup ? chatFolders : projectRoots(group)).flatMap(root => roomsByProject.get(root) ?? []) })
  const nearSet = nearProjects(groups, { current: currentGroup, pinnedRoots, saved: [snapshot.workspace, ...snapshot.workspaces],
    hasTeam: group => projectRoots(group).some(root => roomsByProject.get(root)?.some(room => teamInSidebar(teamRows.get(room.id)))) })
  // Under the pointer a project stays where it is; its fold says that something in it waits.
  // So does one the keyboard is in: coming up draws it anew, without what was being typed there.
  const currentRoot = currentGroup?.root ?? null, { stay, changed: cameHere } = stayingProjects(store, currentRoot)
  const focusedProject = treeRef.current?.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>('[data-project-root]')?.dataset.projectRoot : undefined
  const near = hold.fold('projects', groups, group => group.root, group => nearSet.has(group) || stay.has(group.root)
    || waits(group) && (cameHere || group.root !== focusedProject))
  useKeepStaying(store, currentRoot, stay, near.filter(waits).map(group => group.root))
  const far = groups.filter((group) => !near.includes(group))
  // A fold hides matches without removing them from the search results.
  const hasChatRooms = chatFolders.some(root => (roomsByProject.get(root) ?? []).some(room => teamInSidebar(teamRows.get(room.id))))
  const hasSearchRows = hasChatRooms || pinnedRows.length > 0 || noFolder.some(summary => !teamKeys.has(String(sessionKey(summary.runtime, summary.id)))) || groups.some((group) =>
    group.sessions.some((summary) => !teamKeys.has(String(sessionKey(summary.runtime, summary.id))))
    || projectRoots(group).some((root) => (roomsByProject.get(root) ?? []).some((room) => teamInSidebar(teamRows.get(room.id)))),
  )
  // A Seat's own checkout can differ from the project that holds its Team.
  const activeTeam = activeKey === null ? null : [...snapshot.teams.values()].find(room =>
    teamInSidebar(teamRows.get(room.id)) && teamSeats(snapshot.goals.get(room.id), room, goalRunOf(room.id, snapshot.goals.get(room.id), snapshot.flowExecutions))
      .some(seat => String(seat.key) === activeKey) && roomMembers(room, [], snapshot, liftedKeys, historyByKey)
      .some(summary => String(sessionKey(summary.runtime, summary.id)) === activeKey)) ?? null
  const activeTeamRoot = activeTeam ? roomGroupRootOf(activeTeam, [snapshot.workspace, ...snapshot.workspaces]) : null
  const activeGroup = useMemo(
    () =>
      activeKey === null
        ? null
        : [...groups, noFolderGroup].find((group) => activeTeamRoot !== null
            ? (group === noFolderGroup ? chatFolders : projectRoots(group)).includes(activeTeamRoot)
            : group.sessions.some((summary) => String(sessionKey(summary.runtime, summary.id)) === activeKey),
          ) ?? null,
    [activeKey, activeTeamRoot, groups, noFolderGroup, chatFolders],
  )

  const startingByProject = new Map<string, StartingRow[]>()
  const startingOutsideProjects: StartingRow[] = []
  let startingGroup: ProjectGroup | undefined
  if (!searching) for (const [id, start] of snapshot.draftsStarting) {
    if (snapshot.listPrefs.agent !== null && (!start.runtime || agentKeyOf(start.runtime, snapshot.runtimes) !== snapshot.listPrefs.agent)) continue
    const project = start.project
    const group = project === undefined ? noFolderGroup
      : groups.find(group => group.root === project || group.folders.includes(project))
    const row: StartingRow = { kind: 'starting', id, start, updatedAt: start.pressedAt ?? now, pinnedIndex: null }
    if (group) {
      startingByProject.set(group.root, [...(startingByProject.get(group.root) ?? []), row])
      if (id === focusedDraft && focusedView?.kind === 'conversation' && focusedView.session === null) startingGroup = group
    } else startingOutsideProjects.push(row)
  }
  const startingKey = startingGroup ? `draft:${focusedDraft}` : null

  useLayoutEffect(() => {
    const group = startingGroup ?? activeGroup
    const key = startingKey ?? activeKey
    if (!key || !group || liftedKeys.has(key)) { lastReveal.current = null; return }
    // Reveal once at Send or activation, then let the person fold it.
    const reveal = JSON.stringify([activePlace, group.root, activeTeam?.id ?? null])
    if (lastReveal.current === reveal) return
    lastReveal.current = reveal
    if (activeTeam && !startingGroup) setExpandedTeams(current => new Map(current).set(activeTeam.id, true))
    setNavigationTarget(null)
    if (group === noFolderGroup) setNoFolderOpen(true)
    else if (collapsed.has(group.root)) toggle(group.root)
    if (!othersOpen && far.some(one => one.root === group.root)) store.setOthersOpen(true)
  }, [activeGroup, activeKey, activeTeam, startingGroup, startingKey, activePlace, collapsed, far, liftedKeys, noFolderGroup, othersOpen, store, toggle])

  /* A project leaves the list with its last conversation. When an Undo puts
     that one back, the project may return folded, or under a closed "Other
     projects", and the conversation looks lost: what holds it opens, once. */
  useEffect(() => {
    if (snapshot.broughtBack.length === 0) return
    const arrived = snapshot.broughtBack.flatMap(key => {
      const group = [...groups, noFolderGroup].find(one => one.sessions.some(summary => sessionKey(summary.runtime, summary.id) === key))
      return group ? [{ key, group }] : []
    })
    if (arrived.length === 0) return
    const holders = [...new Set(arrived.map(({ group }) => group))]
    if (holders.includes(noFolderGroup)) setNoFolderOpen(true)
    for (const group of holders) if (group !== noFolderGroup && collapsed.has(group.root)) toggle(group.root)
    if (!othersOpen && holders.some(group => far.includes(group))) store.setOthersOpen(true)
    store.broughtBackShown(arrived.map(({ key }) => key))
  }, [collapsed, far, groups, noFolderGroup, othersOpen, snapshot.broughtBack, store, toggle])

  const anyOpen = groups.some((group) => !collapsed.has(group.root))
  const toggleAll = useMemo(
    () => projectFoldAction(store, groups.flatMap(group => anyOpen ? [group.root] : group.folders), anyOpen),
    [anyOpen, groups, store],
  )

  /**
   * Where a drop puts a project.
   *
   * There is exactly one manual order in this list and it is the pinned run,
   * so arranging by hand and pinning are the same act: the projects you have
   * dropped somewhere keep the order you dropped them in, and they wear the
   * pin that says so. Dropping onto "Other projects" hands one back to the
   * sort. Everything else in the list is still ordered by recency or name,
   * and nothing you did not touch changes place.
   */
  const [, keyboardLeft] = useReducer((count: number) => count + 1, 0)
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<DropTarget | null>(null)
  const [announcement, setAnnouncement] = useState('')
  // Chats stays folded, so its heading is what has to be seen when something in it waits.
  const cameUp = [...near.filter(group => group !== currentGroup && (waits(group) || !nearSet.has(group))), ...(waits(noFolderGroup) ? [noFolderGroup] : [])]
  const rowRoom = useRowRoom(treeRef, hold.held, cameUp.map(group => group.root).join('\0'))
  const opening = useRevealOpened(treeRef, startingKey ?? activeKey)

  // A worktree's work keeps its conversation in sight until it is known to be done: the one it was made for, else those that came later.
  const listed = useMemo(() => new Set(groups.flatMap(group => group.sessions.map(one => sessionKey(one.runtime, one.id)))), [groups])
  const unfinished = ({ worktree }: SessionSummary): boolean => worktree !== undefined && worktree.state !== 'removed' && !worktree.done
    && !(worktree.madeFor && listed.has(sessionKey(worktree.madeFor.runtime, worktree.madeFor.sessionId)))

  /* What was merged outside a turn is heard of when somebody looks: at the
     window again, or at the whole list. One listing of the open project says
     it for every chat in it. */
  useEffect(() => {
    let asking = false
    return onWindowReturn(() => {
      if (asking) return
      asking = true
      void store.loadWorktrees().finally(() => { asking = false })
    })
  }, [store])

  const arrange = useArrangeProjects(groups, near, snapshot.listPrefs.pinned, snapshot.workspace, store, setAnnouncement)
  const drag = projectDragHandlers(dragging, over, near, arrange, setDragging, setOver)

  /* The folders that are gone, in one quiet line where the list ends: at the
     end of "Other projects" when that fold is drawn, and under the projects
     when there is no fold. Not a project, and not a row to open. */
  const goneLine = gone.length > 0 ? <GoneFolders folders={gone} /> : null
  const pinnedIn = new Map<ProjectGroup, readonly SessionSummary[]>()
  if (pinnedRows.length > 0) for (const group of [...groups, noFolderGroup]) {
    const pins = [...group.sessions, ...(group.hiddenSessions ?? [])]
      .filter(summary => liftedKeys.has(String(sessionKey(summary.runtime, summary.id))))
    if (pins.length > 0) pinnedIn.set(group, pins)
  }
  const differencesIn = new Map<ProjectGroup, ReadonlyMap<SessionKey, number>>()
  const toldApart = new Map<SessionKey, string>()
  const foldedLists: FoldedList[] = []
  const focusedButton = treeRef.current?.contains(document.activeElement) ? document.activeElement : null
  const focusedRow = focusedButton?.closest<HTMLElement>('[data-virtual-key]')?.dataset.virtualKey
  const fromDraft = focusedButton?.closest<HTMLElement>('[data-starting-row]')?.dataset.startingRow
  const focusHandoff = fromDraft && [...snapshot.startedDraftRows].find(([, row]) =>
    fromDraft === `draft:${row.draft}` && !snapshot.draftsStarting.has(row.draft))?.[0]
  useLayoutEffect(() => {
    const tree = treeRef.current
    if (!focusHandoff || !focusedButton || !tree) return
    // The replacement may have unmounted its predecessor. Respect any other focus taken meanwhile.
    if (document.activeElement !== focusedButton && (focusedButton.isConnected || document.activeElement !== document.body)) return
    const target = [...tree.querySelectorAll<HTMLElement>('[data-session-key]')].find(row => row.dataset.sessionKey === focusHandoff)
      ?.querySelector<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')
    if (!target) return
    setTreeTabStop(tree, target)
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: 'nearest' })
    tree.closest('[data-region="sidebar-content"]')?.dispatchEvent(new Event('scroll'))
  }, [focusHandoff, focusedButton])
  const renderStartingRow = ({ id, start }: StartingRow, index?: number, count?: number) => {
    const key = `draft:${id}`
    const runtime = snapshot.runtimes.find(entry => entry.id === start.runtime)
    const pane = start.pane && findPane(snapshot.layout, start.pane)
    const canFocus = Boolean(pane && pane.view.kind === 'conversation' &&
      (pane.view.session === null ? draftIdOf(snapshot, pane.id) === id : pane.view.session === start.session))
    return <div key={key} data-starting-row={key} data-virtual-key={key} data-virtual-index={index} data-virtual-count={count}>
      <LeftColumnRow label={startingLabel(start)} selected={canFocus && !suppressSelection && snapshot.layout.focused === start.pane}
        icon={runtime ? <RuntimeMark runtime={runtime} size={16} /> : <AgentIcon size={16} />}
        disabled={!canFocus} onClick={pane ? () => store.focusPane(pane.id) : undefined}
        trailing={{ kind: 'mark', label: 'Working', icon: <Spinner size="sm" aria-hidden /> }} />
    </div>
  }
  const renderGroup = (group: ProjectGroup, folderless = false) => {
    const starting = startingByProject.get(group.root) ?? []
    const open = folderless ? noFolderOpen : !collapsed.has(group.root)
    const allRooms = (folderless ? chatFolders : projectRoots(group))
      .flatMap((root) => roomsByProject.get(root) ?? [])
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const rooms = allRooms.filter((room) => teamInSidebar(teamRows.get(room.id)))
    /* A conversation is listed once: under its room if it is in one, under
       the project if it is not. Two rows for one session — the room's copy
       and a loose copy — would make the tree's own count disagree with
       itself, and there would be no way to tell which of them was the one
       that could be dragged, pinned or deleted. */
    const loose = group.sessions.filter(
      (summary) => {
        const key = String(sessionKey(summary.runtime, summary.id))
        return !teamKeys.has(key) && !liftedKeys.has(key)
      },
    )
    const pinnedIndexes = new Map(
      snapshot.listPrefs.pinnedSessions.map((key, index) => [String(key), index]),
    )
    const sortedRows: ProjectRow[] = [
      ...rooms.map((room) => ({
        kind: 'room' as const,
        room,
        updatedAt: room.updatedAt,
        pinnedIndex: null,
      })),
      ...starting,
      ...loose.map((summary) => {
        const key = sessionKey(summary.runtime, summary.id)
        const started = snapshot.startedDraftRows.get(key)
        const updatedAt = started ? Math.max(summary.updatedAt, snapshot.sessions.get(key)?.updatedAt ?? 0) : summary.updatedAt
        return {
          kind: 'session' as const,
          summary,
          updatedAt: started && updatedAt <= started.updatedAt ? started.pressedAt : updatedAt,
          pinnedIndex: pinnedIndexes.get(key) ?? null,
        }
      }),
    ].sort((a, b) => {
      const aPinned = a.pinnedIndex !== null
      const bPinned = b.pinnedIndex !== null
      if (aPinned !== bPinned) return aPinned ? -1 : 1
      if (a.pinnedIndex !== null && b.pinnedIndex !== null) {
        if (a.pinnedIndex !== b.pinnedIndex) return a.pinnedIndex - b.pinnedIndex
      }
      return b.updatedAt - a.updatedAt
    })
    // Under the pointer, rows keep their places, and a new one waits.
    const scope = folderless ? 'chats' : group.root
    const heldKeyOf = (row: ProjectRow): string => {
      const started = row.kind === 'session' ? snapshot.startedDraftRows.get(sessionKey(row.summary.runtime, row.summary.id)) : undefined
      return started ? `draft:${started.draft}` : projectRowKey(row)
    }
    const allRows = hold.order(scope, sortedRows, heldKeyOf)
    const repeats = repeatedLabelNumbers(loose.map((summary) => {
      const key = sessionKey(summary.runtime, summary.id)
      const live = snapshot.sessions.get(key)
      return {
        key: String(key),
        // Only a name the conversation earned counts: an untitled one, or one
        // called by its seat, is not "named alike" (an empty label is skipped).
        label: indexedSessionLabel(summary, live && calledLive(live), ''),
        createdAt: summary.createdAt,
      }
    }))
    // A race: one prompt, several agents, each in its own worktree. Its rows
    // read the same and the name is what clips, so each says what tells it
    // apart on its own line.
    const tells = new Map([...tellApart(loose.map((summary) => {
      const key = sessionKey(summary.runtime, summary.id)
      const live = snapshot.sessions.get(key)
      const runtime = summary.conversation?.segments.at(-1)?.runtime ?? summary.runtime
      return {
        key: String(key),
        label: indexedSessionLabel(summary, live && calledLive(live), '').trim().toLocaleLowerCase(),
        agent: snapshot.runtimes.find((entry) => entry.id === runtime)?.presentation.name ?? null,
        branch: summary.worktree?.branch ?? summary.git?.branch ?? null,
      }
    }).filter((row) => row.label !== ''))].map(([row, word]) => [row.key, word] as const))
    const selectedIndex = selectedProjectRowIndex(allRows, startingKey ?? activeKey, activeTeam?.id ?? null, snapshot.layout.root)
    const expanded = expandedProjects.has(group.root)
    // Keep the existing order, reserving space for running work, replies to read and the selected row.
    const quietRows = new Set<SessionSummary>()
    const kept = new Set(allRows.filter((row, index) => {
      if (index === selectedIndex || row.kind === 'starting') return true
      if (row.kind === 'session' && sessionKey(row.summary.runtime, row.summary.id) === focusHandoff) return true
      if (row.kind === 'room') {
        const team = teamRows.get(row.room.id)
        return team?.state === 'needs-you' || team?.seats.some(seat => seat.state === 'working' || seat.state === 'unread')
          || roomMembers(row.room, group.sessions, snapshot, liftedKeys, historyByKey).some(unfinished)
      }
      const key = sessionKey(row.summary.runtime, row.summary.id)
      const activity = sessionActivity(snapshot, key, row.summary)
      if (activity.quietSince !== undefined) quietRows.add(row.summary)
      return activity.needsYou || activity.running || unfinished(row.summary) || (replyUnread(row.summary) && !sessionVisible(snapshot, activity.key))
    }))
    const few = Math.max(COLLAPSED_LIMIT, kept.size)
    const extra = Math.min(rowRoom.extra.get(group.root) ?? 0, Math.max(0, allRows.length - few))
    // One left over takes the place of the row that would say so.
    let spare = (few + extra >= allRows.length - 1 ? allRows.length : few + extra) - kept.size
    const foldedRows = hold.fold(scope, allRows, heldKeyOf, row => {
      if (kept.has(row)) return true
      spare -= 1
      // The row the keyboard is on stays under it.
      return spare >= 0 || projectRowKey(row) === focusedRow
    })
    for (const row of foldedRows) if (row.kind === 'session') quietRows.delete(row.summary)
    if (open && !expanded) foldedLists.push({ id: group.root, hidden: allRows.length - foldedRows.length, extra })
    const rows = expanded ? allRows : foldedRows
    // A lifted pin is still visible and belongs to this project.
    const shown = open ? rows.flatMap(row => row.kind === 'session' ? [row.summary] : []) : []
    const differences = titleDifferences(snapshot, [...(pinnedIn.get(group) ?? []), ...shown], new Map([...repeats].filter(([key]) => !tells.has(key))))
    differencesIn.set(group, differences)
    selectionOrder.push(...shown)
    for (const summary of shown) {
      const key = sessionKey(summary.runtime, summary.id)
      const tell = tells.get(String(key)), repeat = repeats.get(String(key))
      if (tell || repeat) toldApart.set(key, tell ? ` · ${tell}` : ` (${repeat})`)
    }
    const activeRowIndex = rows.findIndex(row => row === allRows[selectedIndex])
    const handoffIndex = focusHandoff ? rows.findIndex(row => row.kind === 'session' && sessionKey(row.summary.runtime, row.summary.id) === focusHandoff) : -1
    const hiddenQuiet = expanded ? 0 : quietRows.size
    const firstHiddenIndex = expanded ? -1 : allRows.findIndex(row => !foldedRows.includes(row))
    const overflowTitle = `${allRows.length - rows.length} more ${rooms.length > 0 ? 'rows' : 'conversations'}`
    return (
      <div key={group.root} data-navigation-root={group.root} data-project-root={folderless ? undefined : group.root} data-no-folder={folderless ? '' : undefined}>
        {folderless ? <LeftColumnRow label="Chats"
          expanded={open} trailing={!open && waits(group) ? WAITS_INSIDE : undefined} onClick={() => setNoFolderOpen(value => !value)} /> : <GroupHead
          group={group}
          open={open}
          waits={!open && waits(group)}
          pinned={pinnedRoots.includes(group.root)}
          holdsOpen={group === currentGroup}
          teamHere={rooms.length > 0}
          onToggle={() => toggle(group.root)}
          onToggleAll={toggleAll}
          onNewWorktree={(root) => store.askNewWorktree(root)}
          onTaking={rowTakesItsPlace}
          drag={drag}
        />}
        {open && !starting.length && group === currentGroup && !searching && allRooms.length === 0 && group.sessions.length === 0 && !group.hiddenSessions?.length && (
          <EmptyProject group={group} />
        )}
        {open && (starting.length > 0 || allRooms.length > 0 || loose.length > 0) && (
          <WindowedProjectRows
            rows={rows}
            enabled={rows.length > 50}
            targetIndex={handoffIndex < 0 ? activeRowIndex : handoffIndex}
            reveal={handoffIndex >= 0 || opening !== null && group === (startingGroup ?? activeGroup)}
            navigation={navigationTarget?.root === group.root ? navigationTarget : null}
            finishNavigation={finishNavigation}
            footer={allRows.length > foldedRows.length ? <LeftColumnRow label={expanded ? 'Show less' : 'Show more'} title={expanded ? 'Show fewer rows' : overflowTitle}
              trailing={hiddenQuiet > 0 ? { kind: 'mark', label: 'Quiet', icon: <ClockIcon size={16} />, title: `${hiddenQuiet} quiet ${hiddenQuiet === 1 ? 'conversation' : 'conversations'}` } : undefined}
              onClick={event => {
                const firstNewIndex = expanded ? null : firstHiddenIndex
                const list = event.currentTarget.closest<HTMLElement>('[data-virtual-project="true"]')
                if (firstNewIndex !== null && list && event.currentTarget === document.activeElement) {
                  setNavigationTarget({ root: group.root, index: firstNewIndex, from: event.currentTarget, list })
                }
                store.setProjectExpanded([group.root, ...group.folders], !expanded)
                if (!expanded && group === currentGroup) void store.loadWorktrees()
              }} /> : undefined}
            renderRow={(row, index) => {
              if (row.kind === 'starting') return renderStartingRow(row, index, rows.length)
              if (row.kind === 'session') return <SessionRow key={row.summary.id} summary={row.summary} now={now} onDelete={setDeleting} suppressSelection={suppressSelection} multiSelected={selection.size ? selection.has(String(sessionKey(row.summary.runtime, row.summary.id))) : undefined} onSelectionMenu={selection.size > 1 ? selectionMenu.open : undefined} onPick={pickSession} virtualKey={`session:${row.summary.runtime}:${row.summary.id}`} virtualIndex={index} virtualCount={rows.length} repeat={repeats.get(String(sessionKey(row.summary.runtime, row.summary.id)))} tell={tells.get(String(sessionKey(row.summary.runtime, row.summary.id)))}
                differsAt={differences.get(sessionKey(row.summary.runtime, row.summary.id))} />
              const selected = activeTeam?.id === row.room.id || panes(snapshot.layout.root).some(pane => pane.view.kind === 'room' && pane.view.room === row.room.id)
              const matchingMembers = searching || snapshot.listPrefs.agent !== null
                ? roomMembers(row.room, group.sessions, snapshot, liftedKeys, historyByKey)
                  .filter(one => !searching || historyByKey.has(String(sessionKey(one.runtime, one.id)))) : []
              const needle = filter.trim().toLocaleLowerCase()
              const goal = snapshot.goals.get(row.room.id)
              let matching = searching || snapshot.listPrefs.agent !== null
                ? teamSeats(goal, row.room, goalRunOf(row.room.id, goal, snapshot.flowExecutions)).filter(seat => {
                  if (!seat.key || liftedKeys.has(String(seat.key))) return false
                  if (snapshot.listPrefs.agent !== null && agentKeyOf(runtimeId(seat.record.session.runtime), snapshot.runtimes) !== snapshot.listPrefs.agent) return false
                  return matchingMembers.some(one => sessionKey(one.runtime, one.id) === seat.key)
                    || searching && needle.length > 0 && seat.name.toLocaleLowerCase().includes(needle)
                }).map(seat => seat.record.id) : null
              if (searching && needle.length > 0 && row.room.name.toLocaleLowerCase().includes(needle) && matching?.length === 0) {
                matching = snapshot.listPrefs.agent === null ? null
                  : teamSeats(goal, row.room, goalRunOf(row.room.id, goal, snapshot.flowExecutions))
                    .filter(seat => seat.key && !liftedKeys.has(String(seat.key))
                      && agentKeyOf(runtimeId(seat.record.session.runtime), snapshot.runtimes) === snapshot.listPrefs.agent)
                    .map(seat => seat.record.id)
              }
              const revealing = Boolean(matching?.length)
              const storedOpen = expandedTeams.get(row.room.id) ?? (compactTeams ? activeTeam?.id === row.room.id : selected)
              const open = revealing ? (filterExpansion.key === filterKey ? filterExpansion.teams.get(row.room.id) : undefined) ?? true : storedOpen
              return <RoomRow
                key={row.room.id}
                room={row.room}
                overview={teamInputsById.get(row.room.id)!.overview}
                historyByKey={historyByKey}
                now={now}
                members={matching}
                open={open}
                onToggle={() => {
                  if (revealing) setFilterExpansion(current => ({ key: filterKey,
                    teams: new Map(current.key === filterKey ? current.teams : []).set(row.room.id, !open) }))
                  else setExpandedTeams(current => new Map(current).set(row.room.id, !storedOpen))
                }}
                state={teamRows.get(row.room.id)!.state}
                news={teamRows.get(row.room.id)!.unread}
                suppressSelection={suppressSelection}
                virtualKey={`room:${row.room.id}`}
                virtualIndex={index}
                virtualCount={rows.length}
              />
            }}
          />
        )}

      </div>
    )
  }

  const nearContent = near.map(group => renderGroup(group))
  const farContent = othersOpen ? far.map(group => renderGroup(group)) : null

  const noFolderContent = (startingByProject.has(noFolderGroup.root) || hasChatRooms || noFolder.some(summary => !teamKeys.has(String(sessionKey(summary.runtime, summary.id))) && !liftedKeys.has(String(sessionKey(summary.runtime, summary.id))))) ? renderGroup(noFolderGroup, true) : null
  rowRoom.lists.current = foldedLists
  const selectedRows = selectionOrder.filter(row => selection.has(String(sessionKey(row.runtime, row.id))))
  const linkedSelection = selectedRows.some(row => Boolean(row.conversation))
  const archiveTitle = linkedSelection ? 'A chosen chat changed agents and can’t be archived yet.' : 'Hide them from the sidebar; restore them from Archive'
  const runtimeOf = (row: SessionSummary) => snapshot.runtimes.find(runtime => runtime.id === row.runtime)
  const refusalOf = (row: SessionSummary) => deletionRefusal(row, runtimeOf(row))
  const deletable = selectedRows.filter(row => !refusalOf(row))
  // With nothing to delete, the line says why and what works instead.
  const deleteTitle = deletable.length || !selectedRows.length ? undefined
    : selectedRows.every(row => row.conversation) ? 'Chats that changed agents can’t be deleted yet.'
      : linkedSelection ? 'None can be deleted. To Archive the rest, unselect chats that changed agents.'
        : selectedRows.every(row => !runtimeOf(row)) ? 'Their agents are unavailable. Archive them instead.'
          : 'Their agents can’t move them to the Trash. Archive them instead.'
  const rowName = (row: SessionSummary): string => {
    const key = sessionKey(row.runtime, row.id)
    const live = snapshot.sessions.get(activeSegmentKey(snapshot.conversationLineages, key))
    const label = indexedSessionLabel(row, live && calledLive(live), seatLabelsOf(snapshot).get(String(key)))
    return `${row.fromPhone ? 'Phone · ' : ''}${label}${toldApart.get(key) ?? ''}`
  }
  const allPinned = selectedRows.every(row => snapshot.listPrefs.pinnedSessions.includes(String(sessionKey(row.runtime, row.id))))
  const pinSelected = () => {
    for (const row of selectedRows) if (allPinned || !snapshot.listPrefs.pinnedSessions.includes(String(sessionKey(row.runtime, row.id)))) store.toggleSessionPinned(String(sessionKey(row.runtime, row.id)))
    clearSelection()
  }
  const archiveSelected = () => { void store.archiveSessions(selectedRows); clearSelection() }
  const confirmDeleteSelected = () => {
    setBulkError(null)
    setBulkDelete({
      go: deletable,
      stay: selectedRows.flatMap(row => {
        const why = refusalOf(row)
        return why ? [{ key: sessionKey(row.runtime, row.id), name: rowName(row), why }] : []
      }),
    })
  }
  const deleteSelected = async () => {
    if (!bulkDelete?.go.length || bulkDelete.go.some(refusalOf) || bulkBusy) return
    setBulkBusy(true); setBulkError(null)
    let kept = 0, went = 0, reports = 0
    try {
      for (const row of bulkDelete.go) {
        const outcome = await store.deleteSession(row.id, row.runtime)
        if (outcome?.warning) kept++
        if (outcome?.went) went++
        reports += outcome?.reports?.length ?? 0
        const key = String(sessionKey(row.runtime, row.id))
        setBulkDelete(current => current && { ...current, go: current.go.filter(one => String(sessionKey(one.runtime, one.id)) !== key) })
        setSelection(current => { const next = new Set(current); next.delete(key); return next })
      }
      setBulkDelete(null)
      // What stayed is still chosen, ready for Archive.
      if (bulkDelete.stay.length) anchor.current = null
      else clearSelection()
    } catch (error) { setBulkError(error instanceof Error ? error.message : String(error)) }
    finally {
      if (kept > 0 || went > 0) store.resultNotice('info', [wentWithPackages(went, reports), kept > 0 && `${countOf(kept)} stayed. Review ${kept === 1 ? 'it' : 'them'} in Archive.`].filter(Boolean).join(' '))
      setBulkBusy(false)
    }
  }

  const pinnedDifferences = new Map<SessionKey, number>()
  for (const [group, pins] of pinnedIn) {
    // Pins stay visible even when Other projects or the Chats group is hidden.
    const differences = differencesIn.get(group) ?? titleDifferences(snapshot, pins)
    for (const summary of pins) {
      const key = sessionKey(summary.runtime, summary.id)
      pinnedDifferences.set(key, differences.get(key) ?? 0)
    }
  }
  const pinnedBand = pinnedRows.length > 0 && (
    <div data-sidebar-band="pinned">
      <LeftColumnGroup heading={!compactTeams} label={compactTeams ? 'Pinned' : `Pinned · ${pinnedRows.length}`}>
        {compactTeams && <LeftColumnSectionHead label="Pinned" />}
        {pinnedRows.map(summary => <SessionRow key={`p-${summary.runtime}-${summary.id}`} summary={summary} now={now} onDelete={setDeleting} suppressSelection={suppressSelection} multiSelected={selection.size ? selection.has(String(sessionKey(summary.runtime, summary.id))) : undefined} onSelectionMenu={selection.size > 1 ? selectionMenu.open : undefined} onPick={pickSession}
          differsAt={pinnedDifferences.get(sessionKey(summary.runtime, summary.id))} />)}
        {!compactTeams && <Separator />}
      </LeftColumnGroup>
    </div>
  )

  const tree = (
    <LeftColumnGroup label="Conversations" heading={false} ref={treeRef} onKeyDown={onTreeKeyDown} {...hold.handlers}
      onBlurCapture={event => {
        hold.handlers.onBlurCapture(event)
        const from = event.target.closest('[data-project-root]')
        // What waited for the keyboard to leave this project comes up now.
        if (from && !(event.relatedTarget instanceof Node && from.contains(event.relatedTarget))) keyboardLeft()
      }}
      role="group" aria-label="Conversations" data-region="session-tree">
      {pinnedBand}
      {projectsHead}
      {startingOutsideProjects.length > 0 && <LeftColumnList>{startingOutsideProjects.map(row => renderStartingRow(row))}</LeftColumnList>}
      {nearContent}
      {far.length > 0 && (
        <div>
          <LeftColumnRow label="Other projects" expanded={othersOpen}
            onClick={() => setOthersOpen(!othersOpen)} title={dragging ? 'Drop here to let this project sort itself again' : 'Other projects'}
            insertion={dragging && !far.some(group => group.root === dragging) ? 'into' : undefined}
            trailing={!othersOpen && far.some(waits) ? { ...WAITS_INSIDE, prefix: far.length }
              : { kind: 'count', value: far.length, label: `${far.length} other ${far.length === 1 ? 'project' : 'projects'}` }}
            buttonProps={{ onDragOver: event => {
              if (!dragging) return
              event.preventDefault(); event.dataTransfer.dropEffect = 'move'
            }, onDrop: event => {
              if (!dragging) return
              event.preventDefault(); store.moveProject(dragging, -1)
              setAnnouncement('Back in automatic order'); setDragging(null); setOver(null)
            } }} />
          {othersOpen && <div>{farContent}{goneLine}</div>}
        </div>
      )}
      {far.length === 0 && goneLine}
      {noFolderContent}
      {selectedRows.length > 1 && <LeftColumnBulkBar count={selectedRows.length} onCancel={clearSelection}>
        <Button variant="ghost" size="sm" onClick={pinSelected}>{allPinned ? 'Unpin' : 'Pin'}</Button>
        {/* A greyed button takes no pointer, so its reason hovers from around it. */}
        <span title={archiveTitle}><Button variant="ghost" size="sm" disabled={linkedSelection} aria-description={linkedSelection ? archiveTitle : undefined} onClick={archiveSelected}>Archive</Button></span>
        <span title={deleteTitle}><Button variant="ghost" size="sm" disabled={!deletable.length} aria-description={deleteTitle} onClick={confirmDeleteSelected}>Delete</Button></span>
      </LeftColumnBulkBar>}
      <ContextMenu at={selectionMenu.at} label="Actions for selected conversations" onClose={selectionMenu.close} icons="all">
        <MenuItem icon={allPinned ? <UnpinIcon size={13} /> : <PinIcon size={13} />} label={allPinned ? 'Unpin' : 'Pin'} onSelect={pinSelected} />
        <MenuItem icon={<ArchiveIcon size={13} />} label="Archive" disabled={linkedSelection} title={archiveTitle} onSelect={archiveSelected} />
        <MenuItem icon={<TrashIcon size={13} />} label="Delete" disabled={!deletable.length} title={deleteTitle} onSelect={confirmDeleteSelected} />
      </ContextMenu>
      {bulkDelete && <ConfirmDialog title={bulkDelete.stay.length
        ? `Delete ${bulkDelete.go.length} of ${bulkDelete.go.length + bulkDelete.stay.length} conversations everywhere?`
        : `Delete ${bulkDelete.go.length} ${bulkDelete.go.length === 1 ? 'conversation' : 'conversations'} everywhere?`}
        confirmLabel="Move to Trash" tone="destructive"
        busy={bulkBusy} pending={!bulkDelete.go.length || bulkDelete.go.some(refusalOf)} onConfirm={() => void deleteSelected()} onCancel={() => setBulkDelete(null)}>
        <p>{bulkDelete.stay.length ? `${bulkDelete.go.length} ${bulkDelete.go.length === 1 ? 'moves' : 'move'}` : 'They move'} to the Trash. Running conversations stop first.</p>
        {bulkDelete.stay.length > 0 && <>
          <p>{bulkDelete.stay.length} {bulkDelete.stay.length === 1 ? 'stays' : 'stay'}:</p>
          <NoteList>{bulkDelete.stay.map(one => <li key={one.key}>{one.name} · {one.why}</li>)}</NoteList>
        </>}
        {bulkError && <Note tone="bad">{bulkError}</Note>}
      </ConfirmDialog>}
      {deleting && <DeleteSession summary={deleting} onClose={() => setDeleting(null)} />}
      {/* Reordering by hand is silent by nature; this is the same move said
          out loud, so the keyboard rows and the drag land in the same place
          for someone who cannot see the list move. */}
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </LeftColumnGroup>
  )
  return <>{tree}{searching && !hasSearchRows && searchEmptyState}</>
}

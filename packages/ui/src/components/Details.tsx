import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { allItems, COUNTED_COMMITS, type GitFileStatus, type GitStatus, type ProjectRepositories, type ProjectRepository, type SessionKey } from '@harnessdesk/protocol'

import { folderRefusal, latestTurnHere } from '../lib/session-folders'
import { handOverToComposer } from '../lib/compose'
import { LineNotes, useLineNoteTarget } from './LineNotes'
import { landedEdits, useSlowRead, useWorkingTree } from '../lib/tree-refresh'
import { branchFailed, branchFiles, committedStatus, committedTitle, COMMITTED_FAILED, COMMITTED_TITLE, mergeOf, noChangesTitle, notMergedTitle, useBranchChanges, wholeBranch } from '../lib/branch-changes'
import { changesFocusReturn, takeChangesFocus, takeChangesReveal, useChangesFocus, useChangesReveal, type ChangesReveal } from '../lib/changes-reveal'
import { projectRootOf } from '../lib/projects'
import { countChanges, isBinaryDiff, splitByFile, DiffView, DiffFilesView, type FileDiff } from '../editor'
import { isPathInside, knownOpenRoots, reportedAbsolutePath, reportedPathsLocation } from '../lib/paths'
import { useActiveSession, usePane, useSessionKey, useSnapshot, useStore } from '../state/context'
import { useMount } from '../panels/mount'
import { changesRoot } from '../state/layout'
import { downloadMarkdown, exportFilename, sessionToMarkdown } from '../lib/export-session'
import { distinctFiles, GIT_NOT_INSTALLED_TITLE, inView } from '../lib/git-view'
import { Activity } from './Activity'
import { ConflictView } from './ConflictView'
import { Agents, hasSessionAgents } from './Agents'
import { SeatRecordBlock } from './SeatRecordBlock'
import { FileIcon, ReviewIcon } from './Icons'
import { Button, Chip, ConfirmDialog, Dialog, DisclosureChevron, FileChangeChip, InlineParts, ListRowDetail, Note, Row, Rows, Text, Textarea, ToolBodyControls, ToolBodySections, ToolFooterSuppressed, ToolSection, Tabs, TabsList, TabsTrigger } from '../design'
import {
  Counts,
  GroupLine,
  PanelBody,
  PanelEmpty,
  PanelFilter,
  PanelFooter,
  PanelFrame,
  PanelRow,
} from './Panel'
import { Trajectory, trajectoryElapsed, trajectorySpend, trajectorySummary } from './Trajectory'
import { useProjectRepositories } from './useProjectRepositories'
import styles from './Details.module.css'

/**
 * The inspectors: what changed, where the time went, which sub-agents ran,
 * what the repository has been doing.
 *
 * They share a frame — a filter row, a scrolling body, a footer of two strings
 * — and nothing else. The strip above them, their labels, their icons and
 * every door that opens one belong to the panel system: they are registered in
 * `panels/builtins.tsx` like any other view, and this file has no opinion about
 * where they are drawn.
 *
 * It used to have one. A `VIEWS` table here named the four, and the conversation
 * header and the command palette built their entries from it — a second
 * registry beside the real one, which is a thing that can only drift and did:
 * the labels went on being maintained here after both consumers had moved to
 * `summonable()`, and its `find` strings were being copied by hand into the
 * call sites below. Both are the registry's now, and this file is four lists
 * of rows.
 *
 * Changes has three sources, deliberately kept apart: what this turn changed
 * (the runtime's aggregated turn diff), what the conversation has committed
 * since it started (git, base..HEAD, while HEAD is after the start), and what is not committed
 * (the working tree). They answer different questions — "what did the agent
 * just do", "what has been committed since", "what would I be committing" — and
 * conflating them hides uncommitted work the agent did not make.
 */

/** What a tab reports about its own list, for the one footer they share. */
export type ReportFoot = (left: string, right: string) => void

const basename = (path: string): string => path.split('/').pop() || path

const dirname = (path: string): string => {
  const cut = path.lastIndexOf('/')
  return cut > 0 ? path.slice(0, cut) : ''
}

/**
 * A file row's face, on one line: its folder in secondary ink before the
 * name, and what happened to it as a chip beside the name (rule 9: a state
 * that fits in a word belongs on the label's line). A second line is earned
 * only by a rename's origin, the one fact that varies per file: unstaged, a
 * renamed file's entry is the edit made after the move, and "modified" alone
 * read as a file that had always been there (#2455).
 */
const fileFace = (path: string, status: string, origin?: string): { title: string; prefix?: string; chip: ReactNode; sub?: string } => {
  const dir = dirname(path)
  return {
    title: basename(path),
    ...(dir !== '' ? { prefix: `${dir}/` } : {}),
    chip: <FileChangeChip status={status} />,
    ...(origin ? { sub: `renamed from ${origin}` } : {}),
  }
}

/** The row's hover: the whole path, and for a rename both of its ends. */
const pathTitle = (file: GitFileStatus): string => (file.origin ? `${file.origin} → ${file.path}` : file.path)

/** A file's `+N −M`, or that it is binary, read from its patch. */
interface FileCount { readonly added: number; readonly removed: number; readonly binary?: true }
const countOf = (diff: string): FileCount => (isBinaryDiff(diff) ? { added: 0, removed: 0, binary: true } : countChanges(diff))

/**
 * The trail a file row shows: its counts, "binary" for a binary file (#2453),
 * and nothing for a pure rename, whose `+0 −0` read as though the move were
 * no change at all (#2455).
 */
const countTrail = (count: FileCount | undefined, status: GitFileStatus['status']): { trail?: ReactNode } =>
  !count || (status === 'renamed' && !count.binary && count.added + count.removed === 0)
    ? {}
    : { trail: <Counts added={count.added} removed={count.removed} binary={count.binary} /> }

/**
 * The frame the four inspectors share.
 *
 * It used to be the *panel*: one component that drew a tab strip, chose which
 * of four bodies to render, and owned the filter, the footer and the close
 * button for all of them. That made the four inseparable from the right-hand
 * column — the Team surface had to be written a second time as a pane to
 * appear anywhere else.
 *
 * What is left here is only what the four actually share: a filter row, a
 * scrolling body, and a footer they each report two strings into. The strip
 * above them, the close button and the expand controls belong to whatever
 * panel they are docked in, which is why each of these is now a view the
 * workbench can put in the right panel, the bottom panel, or a pane.
 */
const InspectorFrame = ({
  find,
  query,
  onQuery,
  tools,
  foot,
  showControls = true,
  exportable = true,
  children,
}: {
  find: string
  query: string
  onQuery: (next: string) => void
  tools?: ReactNode
  foot: readonly [string, string]
  showControls?: boolean
  /** False inside the Conversation card, whose "…" menu already exports the session: one action, one place. */
  exportable?: boolean
  children: ReactNode
}) => {
  const store = useStore()
  const session = useActiveSession()
  return (
    <PanelFrame>
      {showControls && <ToolBodyControls>
          <PanelFilter value={query} placeholder={find} onChange={onQuery} />
          {tools}
          {exportable && <Button variant="ghost" size="icon-sm" edge="end"
            disabled={!session}
            aria-label="Export this session as Markdown"
            title="Export this session as Markdown"
            onClick={() => {
              if (!session) return
              downloadMarkdown(exportFilename(session), sessionToMarkdown(session))
              store.notice('info', 'Session exported as Markdown.')
            }}
          >
            <FileIcon />
          </Button>}
        </ToolBodyControls>}

      <PanelBody>{children}</PanelBody>

      <PanelFooter left={foot[0]} right={foot[1]} />
    </PanelFrame>
  )
}

/** The two strings an inspector's list reports into the footer it shares. */
const useFoot = (): readonly [readonly [string, string], ReportFoot] => {
  const [foot, setFoot] = useState<readonly [string, string]>(['', ''])
  const onFoot: ReportFoot = useCallback((left, right) => {
    setFoot((current) => (current[0] === left && current[1] === right ? current : [left, right]))
  }, [])
  return [foot, onFoot]
}

/**
 * The folder the Changes view reads: the one it was pointed at, else the
 * conversation's, else the open workspace's.
 *
 * A Changes History opened on its own repository shows that folder; the
 * conversation's turn is about its own folder, and stays out of it (#2442).
 */
const useChangesRoot = (): { readonly root: string | null; readonly pinned: string | undefined } => {
  const snapshot = useSnapshot()
  const session = useActiveSession()
  const pinned = changesRoot(useMount()?.view)
  return { root: pinned ?? session?.cwd ?? snapshot.workspace?.path ?? null, pinned }
}

const NO_REPOSITORIES: readonly ProjectRepository[] = []
const NO_FILES: readonly FileDiff[] = []

/** Where a committed file is listed: this conversation's, all a merge would bring, or an earlier turn's. */
type CommitGroup = 'committed' | 'whole' | 'earlier'

/** These commits' patches, each file once with all of them in the order they were made. */
const byFile = (patches: readonly string[]): readonly FileDiff[] => {
  const files = new Map<string, FileDiff>()
  for (const file of patches.flatMap(splitByFile)) {
    if (!file.path) continue
    const before = files.get(file.path)
    files.set(file.path, before ? { ...before, diff: `${before.diff.replace(/\n$/, '')}\n${file.diff}` } : file)
  }
  return [...files.values()]
}

const sameFolder = (a: string, b: string): boolean => isPathInside(a, b) && isPathInside(b, a)

/**
 * The linked repositories this view is grouped by, or none when it reads one folder as it always has.
 *
 * They are the project's — the folder that was opened, not the conversation's, which can be a repository inside it —
 * and they group the view only when the folder it reads is that project's own folder or one of its repositories. A
 * conversation working in some other folder, and a view pointed at one checkout by History, keep what they show.
 */
const groupedBy = (
  repositories: ProjectRepositories | null,
  project: string | null,
  root: string | null,
  pinned: string | undefined,
): readonly ProjectRepository[] => {
  if (!repositories || repositories.kind !== 'folder' || repositories.members.length === 0 || !root || pinned !== undefined) return NO_REPOSITORIES
  const homes = [project, repositories.anchor, ...repositories.members.map(member => member.path)]
  return homes.some(home => home !== null && sameFolder(root, home)) ? repositories.members : NO_REPOSITORIES
}

const useSessionFolderRefusal = (pinned: string | undefined): string | null => {
  const snapshot = useSnapshot()
  const session = useActiveSession()
  return pinned === undefined ? folderRefusal(snapshot, session) : null
}

export const ChangesView = ({ turnReveal = 0 }: { turnReveal?: number }) => {
  const [query, setQuery] = useState('')
  const [empty, setEmpty] = useState(false)
  const reviewed = useSessionKey()
  const review = useChangesReveal(reviewed)
  /** All that is not merged yet is open below, so Open review opens on it too. */
  const whole = useRef(false)
  useEffect(() => { if (turnReveal > 0 || review) setQuery('') }, [turnReveal, review])
  // Staged and unstaged answer different questions — "what have I decided to
  // commit" versus "what else is there" — so the panel shows one at a time
  // rather than a merged diff that hides which is which.
  const [staged, setStaged] = useState(false)
  useEffect(() => { if (review) setStaged(false) }, [review])
  const [foot, onFoot] = useFoot()
  const snapshot = useSnapshot()
  const { root, pinned } = useChangesRoot()
  // The review reads the conversation's folder, unless History pointed this view at another.
  const gone = useSessionFolderRefusal(pinned)
  const project = projectRootOf(snapshot.workspace)
  // The count is all this needs of the project's repositories, so the folder is not searched for more.
  const { repositories } = useProjectRepositories(project, { discover: false })
  const members = groupedBy(repositories, project, root, pinned)
  return (
    <InspectorFrame
      find="Filter files"
      query={query}
      onQuery={setQuery}
      foot={foot}
      showControls={members.length > 0 || !empty}
      tools={
        <>
          {/* Both views are named: a switch called Staged left the other one — everything not committed — without a word (K4). */}
          <Tabs value={staged ? 'staged' : 'all'} onValueChange={value => setStaged(value === 'staged')}><TabsList aria-label="Which changes">
            <TabsTrigger value="all" title="Everything not committed, staged or not">All</TabsTrigger>
            <TabsTrigger value="staged" title="Only what is staged for the next commit">Staged</TabsTrigger>
          </TabsList></Tabs>
          {/* Not the panel's expand glyph, which sits directly above this one
              in the panel's own strip. That one gives this panel the room; this
              one leaves the layout entirely for the review workspace. Two ⤢ an
              inch apart, doing different things, is the reader's problem. */}
          <Button variant="ghost" size="icon-sm"
            aria-label="Open review"
            title={gone ?? 'Open review'}
            disabled={gone !== null}
            onClick={() => window.dispatchEvent(new CustomEvent('harnessdesk:review', { detail: { key: reviewed, whole: whole.current } }))}
          >
            <ReviewIcon />
          </Button>
        </>
      }
    >
      {members.length > 0
        ? <RepositoryChanges members={members} query={review ? '' : query} staged={!review && staged} onFoot={onFoot} turnReveal={turnReveal} />
        : <Changes query={review ? '' : query} staged={!review && staged} onFoot={onFoot} onEmptyChange={setEmpty} onWhole={open => { whole.current = open }} turnReveal={turnReveal} />}
    </InspectorFrame>
  )
}

type TrajectoryFilter = 'all' | 'timed' | 'events'
const useTrajectoryFilter = (initialFilter: TrajectoryFilter) => {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(initialFilter)
  return { query, setQuery, filter, setFilter }
}

/** `chosen`: the filter of a card that puts this away when it folds, so it is as it was when the card opens again. */
export const TrajectoryView = ({ initialFilter = 'all', embedded = false, chosen }: { initialFilter?: TrajectoryFilter; embedded?: boolean; chosen?: ReturnType<typeof useTrajectoryFilter> }) => {
  const own = useTrajectoryFilter(initialFilter)
  const { query, setQuery, filter, setFilter } = chosen ?? own
  const [foot, onFoot] = useFoot()
  const key = useSessionKey()
  const keys = useMemo(() => key ? [key] : [], [key])
  return (
    <InspectorFrame
      find={filter === 'events' ? 'Filter events' : 'Filter steps'}
      query={query}
      onQuery={setQuery}
      foot={foot}
      exportable={!embedded}
      tools={
        <Tabs value={filter} onValueChange={value => setFilter(value as typeof filter)}><TabsList aria-label="Trajectory filter">
          <TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="timed" title="Show only steps the runtime timed">Timed</TabsTrigger><TabsTrigger value="events">Events</TabsTrigger>
        </TabsList></Tabs>
      }
    >
      {filter === 'events' ? <Activity query={query} sessionKeys={keys} onFoot={onFoot} hideEmpty />
        : <Trajectory query={query} timedOnly={filter === 'timed'} onFoot={onFoot} />}
    </InspectorFrame>
  )
}

/**
 * `embedded`: drawn under the Conversation card, whose menu already exports.
 * Anywhere else — the Activity tool, a Team seat — this card is the only place
 * to export from, so it keeps its own button.
 */
export const TrajectoryCard = ({ hideEmpty = false, embedded = false }: { hideEmpty?: boolean; embedded?: boolean }) => {
  const session = useActiveSession()
  const chosen = useTrajectoryFilter('all')
  if (hideEmpty && session?.itemsLoaded && !session.turns.some(turn => turn.items.length > 0 || turn.durationMs != null || turn.status !== 'completed')) return null
  const turns = session?.turns ?? [], elapsed = trajectoryElapsed(turns), spend = trajectorySpend(session)
  // Time and what it cost, side by side: the cost fits the narrow head; tokens,
  // or the words that say neither was reported, ride on the hover.
  return <ToolSection label="Trajectory" value={elapsed ? (spend.short ? `${elapsed} · ${spend.short}` : elapsed) : undefined}
    valueTitle={elapsed ? `${trajectorySummary(turns)} · ${spend.words}` : undefined} fold defaultOpen={false}>
    {() => <ToolBodySections><ToolFooterSuppressed><TrajectoryView embedded={embedded} chosen={chosen} /></ToolFooterSuppressed></ToolBodySections>}
  </ToolSection>
}

/** Past this many sub-agents a list is worth filtering; below it the filter only takes a row. */
const FILTER_FROM = 6

export const AgentsView = ({ includeSeat = true }: { readonly includeSeat?: boolean }) => {
  const session = useActiveSession()
  const hasAgents = hasSessionAgents(session)
  const count = session ? new Set(allItems(session).flatMap(item => item.type === 'subagent' ? item.members.map(member => member.sessionId) : [])).size : 0
  const [query, setQuery] = useState('')
  const [foot, onFoot] = useFoot()
  /* Without its seat this is the Conversation card's Sub-agents section: that
     card's menu exports, and a short list needs no filter. */
  const embedded = !includeSeat
  return (
    <InspectorFrame find="Filter sub-agents" query={query} onQuery={setQuery} foot={foot}
      showControls={hasAgents && (!embedded || count >= FILTER_FROM || query !== '')} exportable={!embedded}>
      {includeSeat && <SeatRecordBlock />}
      <Agents query={query} onFoot={onFoot} />
    </InspectorFrame>
  )
}

/** Kept imports and old routes reach the Events filter of the same ledger. */
export const ActivityView = () => <TrajectoryView initialFilter="events" />

interface ChangesProps {
  turnReveal: number
  query: string
  staged: boolean
  onFoot: ReportFoot
  onEmptyChange: (empty: boolean) => void
  /** Hears whether all that is not merged yet is open, where that is more than this conversation's own. */
  onWhole?: (open: boolean) => void
}

/** What a group of a project's repositories adds to the one Changes list it is made of. */
interface RepositoryGroupProps {
  /** The linked repository this list is of: its own header and Commit…, read at its own root. */
  repository?: ProjectRepository
  /** The conversation's turn and its notes are one thing, shown once, in the first group. */
  showTurn?: boolean
  /** The list starts folded: a clean repository, or one past the eighth with changes. */
  folded?: boolean
  /** How many files the working tree holds whatever the view and filter, or `null` when git could not read it. */
  onCount?: (count: number | null) => void
  onReviewMiss?: (path: string, review: ChangesReveal, unreadable: boolean) => void
  /** Moves when something outside this list committed, so the tree is read again at once. */
  refresh?: number
}

const reviewUnavailable = (unreadable: boolean): string => unreadable
  ? 'The agent reported these edits, but the checkout could not be read completely.'
  : 'The agent reported these edits, but no patch is available for those files.'

/** Past this many files a Review of a commit lists them all and opens none: their diffs would bury the list. */
const OPEN_AT_ONCE = 20

/** What this conversation edited, and what the tree looks like now. */
const Changes = ({
  query,
  staged,
  onFoot,
  onEmptyChange,
  onWhole,
  turnReveal,
  repository,
  showTurn = true,
  folded = false,
  onCount,
  onReviewMiss,
  refresh = 0,
}: ChangesProps & RepositoryGroupProps) => {
  const store = useStore()
  const pane = usePane()
  const snapshot = useSnapshot()
  const session = useActiveSession()
  const sessionKey = useSessionKey()
  /*
   * Three states, not two: `undefined` is "nobody has answered yet", `null` is
   * "asked, and it is not a repository".
   *
   * One `null` for both meant the panel opened saying *This folder is not a
   * git repository* — every time, for as long as the round trip took, about a
   * folder that plainly was one — and said it permanently whenever the request
   * failed. A panel that states something false while it waits is worse than
   * one that says nothing, because the reader has no way to know which of the
   * two they are looking at.
   */
  const [selected, setSelected] = useState<string | null>(null)
  // Follow the default fold until a click on the header or a Review opens the group.
  const [repositoryOpen, setRepositoryOpen] = useState<boolean | null>(null)
  const [fileDiff, setFileDiff] = useState<string>('')
  // Moves when this pane itself changed the index or the tree, so the status
  // is read again at once rather than at the next poll.
  const [moved, setMoved] = useState(0)
  const [discarding, setDiscarding] = useState<readonly GitFileStatus[] | null>(null)
  const [working, setWorking] = useState(false)

  // A linked repository is read at its own root; otherwise see `useChangesRoot`.
  const { root: viewRoot, pinned } = useChangesRoot()
  const root = repository?.path ?? viewRoot
  // History names a checkout by its top level, so a conversation in one of
  // its subfolders is still at home there.
  const cwd = session?.cwd
  const ownTurn = pinned === undefined || (cwd != null && isPathInside(cwd, pinned))
  const turn = ownTurn ? latestTurnHere(snapshot, session) : undefined
  const turnDiff = turn?.diff ?? null
  // The folders the conversation was given beyond its own count too: an edit in a repository its project links is the
  // work it was sent to do, wherever that repository sits.
  const knownRoots = knownOpenRoots(snapshot.workspaces, snapshot.workspace, [...snapshot.sessions.values()].map(item => item.cwd), session?.cwd, session?.settings?.workspaceRoots)

  // Refresh git whenever the agent stops working, since that is when the tree
  // has just changed and the user is most likely to look — and, without a turn,
  // when the window comes back from the person's own editor or a quiet interval
  // passes while it is in front (#2338). Nothing polls during a running turn.
  // The whole tree's diff is what makes a per-file count possible without a
  // request for every row.
  const busy = session?.status.type === 'active'
  // The turn itself is a reason too, not only the busy flag: an agent that
  // amends its commit leaves the tree and the file list as they were and
  // reports no diff of its own, and when busy and idle reach the window in
  // one update nothing else moved — Changes kept the first commit's lines
  // (blind test round 6, G4).
  // And each edit the turn lands: nothing polls while it runs, and an agent
  // asked to revise a line it already changed leaves the file list and the
  // counts as they were, so the old lines stayed up until the turn ended or the
  // person did something else (blind test round 19, G4).
  const edits = landedEdits(turn)
  // What is committed from the commit dialog is read again when it closes, rather than at the next poll.
  const committing = repository !== undefined && snapshot.commitFor === repository.path
  const read = useWorkingTree(root, staged, true, [busy, turn?.id, turn?.status, turnDiff, edits, moved, refresh, committing, turnReveal], !busy)
  const git = read.git
  /* The last list stays up while git is read again, marked once that takes a
     moment: blanking it lost the person's place at every edit a turn landed,
     and leaving it unmarked offered to stage files a commit had already taken
     (kenji-75). */
  const updating = useSlowRead(read.statusPending && git !== undefined)
  const frozen = working || updating
  const { treeDiff, sweep } = read

  // The group above reads how much each repository holds: all of it, not the part this view and filter show.
  const held = git === undefined ? undefined : git === null ? null : distinctFiles(git.files)
  const report = useRef(onCount)
  report.current = onCount
  useEffect(() => { if (held !== undefined) report.current?.(held) }, [held])

  /* What the conversation committed since it started. Only for its own
     folder: a Changes pinned to another checkout shows that checkout's tree. */
  const ownKey = session && ownTurn ? sessionKey : null
  /* The start it is read from is a commit of the checkout the conversation works in, and no other repository of a
     project has it: a linked repository answers for the committed work only when that checkout is inside it, rather
     than reading every other one against a commit it does not hold. */
  const branchKey = repository && !(cwd != null && isPathInside(cwd, repository.path)) ? null : ownKey
  const branch = useBranchChanges(branchKey, root, git?.headSha, false, sweep)
  /** The committed files that are open, each by its group and its path: one file can be in more than one. */
  const [committedOpen, setCommittedOpen] = useState<ReadonlySet<string>>(new Set())
  const [wholeOpen, setWholeOpen] = useState(false)
  /** What an earlier turn committed, asked for by its Review and listed nowhere else, since it is merged. `files` is null while it is read. */
  const [earlier, setEarlier] = useState<{ readonly key: SessionKey; readonly sequence: number; readonly title: string; readonly files: readonly FileDiff[] | null } | null>(null)

  /*
   * Mid-merge, git stages every file the merge settled by itself and leaves
   * only the conflicts in the working tree, so the working-tree view read
   * "Working tree · 1" in the middle of a six-file merge (#2340). While a
   * merge is underway those staged files are listed beside the conflicts,
   * without turning Staged on. Named for what status can tell — staged for
   * the merge — since a conflict settled and staged by hand looks the same
   * as one git merged by itself. A file changed again since is already in
   * the working-tree list, once.
   *
   * Outside a merge it is the same gap: a change that is only staged — an
   * agent's `git rm`, a `git add` — is as uncommitted as any other, and the
   * view said "No uncommitted changes." over it (#2384). Those files are
   * listed the same way, as Staged.
   */
  const merging = !staged && git?.concluding === 'merge'
  const stagedPaths = useMemo(() => {
    if (staged || !git) return new Set<string>()
    const inTree = new Set(git.files.filter((file) => inView(file, false)).map((file) => file.path))
    return new Set(git.files.filter((file) => file.staged && file.status !== 'conflicted' && !inTree.has(file.path)).map((file) => file.path))
  }, [staged, git])
  // A staged-aside row shows what is staged; every other row, the view it is in.
  const aside = !staged && selected !== null && stagedPaths.has(selected)
  const diffStaged = staged || aside
  /* The tree's diff is the unstaged one, so it does not move when an aside
     row's staged patch does: re-staging a new edit left the old patch up. Such
     a row is read again whenever the tree's diff would be, and after this
     pane writes to the index (#2639 review). */
  const asideSweep = aside ? `${sweep}:${moved}` : null

  /* What git will offer as the merge's message, which names the branch that
     came in when the markers carry only its commit id. */
  const [mergeMessage, setMergeMessage] = useState<string | null>(null)
  const conflictedCount = git?.files.filter((file) => file.status === 'conflicted').length ?? 0
  useEffect(() => {
    if (!root || !git?.concluding || conflictedCount === 0) { setMergeMessage(null); return }
    let cancelled = false
    void store.transport.request('git/concludingMessage', { root })
      .then((waiting) => { if (!cancelled) setMergeMessage(typeof waiting?.message === 'string' ? waiting.message : null) }, () => {})
    return () => { cancelled = true }
  }, [root, git?.concluding, conflictedCount, store])

  // One file's diff, re-read when the tree's diff moved under it.
  const shown = useRef('')
  useEffect(() => {
    if (!root || !selected) {
      setFileDiff('')
      return
    }
    let cancelled = false
    const key = JSON.stringify([root, selected, diffStaged])
    // A refresh of the same file keeps what is drawn; another file (or the other view) must not
    // leave the previous diff on screen, where its lines would be quotable under the new path.
    if (shown.current !== key) setFileDiff('')
    void store.transport
      .request('git/diff', { root, path: selected, ...(diffStaged ? { staged: true } : {}) })
      .then((result) => {
        if (cancelled) return
        shown.current = key
        setFileDiff(result.diff)
      })
      .catch(() => { if (!cancelled && shown.current !== key) setFileDiff('') })
    return () => {
      cancelled = true
    }
  }, [root, selected, diffStaged, store, treeDiff, asideSweep])

  /** How many lines each path gained and lost, read once from the tree diff. */
  const counts = useMemo(() => {
    const map = new Map<string, FileCount>()
    for (const file of splitByFile(treeDiff)) {
      if (file.path) map.set(file.path, countOf(file.diff))
    }
    return map
  }, [treeDiff])

  const needle = query.trim().toLowerCase()
  const files = useMemo(
    () =>
      (git?.files ?? [])
        .filter((file) => inView(file, staged))
        .filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [git, staged, needle],
  )
  const stagedFiles = useMemo(
    () => (git?.files ?? []).filter((file) => file.staged && stagedPaths.has(file.path))
      .filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [git, stagedPaths, needle],
  )
  const turnFiles = useMemo(
    () =>
      (turnDiff ? splitByFile(turnDiff) : []).filter(
        (file) => needle.length === 0 || file.path.toLowerCase().includes(needle),
      ),
    [turnDiff, needle],
  )
  const committedFiles = useMemo(
    () => branchFiles(branch).filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [branch, needle],
  )
  /* What a merge would bring beyond this conversation's own: another one committed here before it began. */
  const wholeFiles = useMemo(
    () => wholeBranch(branch).filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [branch, needle],
  )
  const earlierFiles = earlier !== null && earlier.key === ownKey ? earlier.files ?? NO_FILES : NO_FILES
  const wholeShown = wholeOpen && wholeFiles.length > 0
  useEffect(() => { onWhole?.(wholeShown) }, [onWhole, wholeShown])
  const turnHeading = useRef<HTMLSpanElement>(null), revealed = useRef(0)
  useEffect(() => {
    if (turnReveal === revealed.current || query || !turnHeading.current) return
    revealed.current = turnReveal
    turnHeading.current.scrollIntoView?.({ block: 'nearest' })
    turnHeading.current.focus({ preventScroll: true })
  }, [turnReveal, query, turnFiles.length])
  const locationForTurnPath = (path: string) => {
    const absolute = reportedAbsolutePath(path, session?.cwd)
    const endpoints = (turn?.items ?? []).flatMap(item => item.type === 'fileChange' ? item.changes.flatMap(change => {
      if (change.kind.type !== 'update' || !change.kind.movePath) return []
      const paths = [change.path, change.kind.movePath]
      return absolute && paths.some(value => {
        const candidate = reportedAbsolutePath(value, session?.cwd)
        // Containment in both directions is equality under the path helper's
        // Windows-aware rules, without matching a parent to its descendant.
        return candidate !== null && isPathInside(candidate, absolute) && isPathInside(absolute, candidate)
      }) ? paths : []
    }) : [])
    return reportedPathsLocation([path, ...endpoints], session?.cwd, knownRoots)
  }
  const outsideCount = turnFiles.filter(file => locationForTurnPath(file.path) === 'outside').length

  const total = files.reduce(
    (sum, file) => {
      const count = counts.get(file.path)
      return { added: sum.added + (count?.added ?? 0), removed: sum.removed + (count?.removed ?? 0) }
    },
    { added: 0, removed: 0 },
  )

  /* Never empty while the branch read is out: "No changes yet" over work the
     agent already committed is the claim this panel exists to not make. */
  const empty = git !== undefined && git !== null && git.files.length === 0 && turnFiles.length === 0 &&
    branch !== undefined && !branchFailed(branch) && branchFiles(branch).length === 0 && wholeBranch(branch).length === 0 && earlierFiles.length === 0

  /*
   * A turn's Review lands here: on this turn's patch when the runtime gave
   * one, else on the first file the turn edited wherever it is now — still in
   * the tree, or committed on the branch. Acted on once both reads are in.
   */
  const review = useChangesReveal(ownKey)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  /** Each group's heading, which says what its files are counted against. */
  const groupHeads = useRef(new Map<CommitGroup | 'tree', HTMLSpanElement>())
  const [reviewProblem, setReviewProblem] = useState<{ key: SessionKey; text: string } | null>(null)
  const groupOpen = repositoryOpen ?? !folded
  useEffect(() => {
    if (!review || query || git === undefined || branch === undefined) return
    setReviewProblem(null)
    const wanted = new Set(review.paths)
    const found = earlier?.sequence === review.sequence ? earlier : null
    if (earlier && !found) setEarlier(null)
    /** Opens these where they are listed, and goes there. The rows come with the next render, so it is asked until they are. */
    const landOn = (group: CommitGroup, listed: readonly FileDiff[]): void => {
      if (repository && !groupOpen) setRepositoryOpen(true)
      const opening = listed.length > OPEN_AT_ONCE ? [] : listed.map(file => `${group}:${file.path}`)
      if (committedOpen.size !== opening.length || opening.some(id => !committedOpen.has(id))) { setCommittedOpen(new Set(opening)); return }
      const row = rowRefs.current.get(`${group}:${listed[0]!.path}`)
      if (!row) return
      takeChangesReveal(review)
      groupHeads.current.get(group)?.scrollIntoView?.({ block: 'start' })
      row.scrollIntoView?.({ block: 'nearest' })
      row.querySelector<HTMLElement>('button, [tabindex]')?.focus({ preventScroll: true })
    }
    const readEarlier = (title: string, read: () => Promise<readonly FileDiff[]>): void => {
      const { key, sequence } = review
      setEarlier({ key, sequence, title, files: null })
      void read().catch(() => NO_FILES).then(files => setEarlier(now => now?.sequence === sequence ? { ...now, files } : now))
    }
    const merge = mergeOf(branch), commits = review.commits
    /* A turn's commits can be merged by now, and what is not merged yet does not have them. They are the turn's all the
       same, so they are read by name. Not merged, they are found where they are listed, as before. */
    if (merge && root && commits) {
      if (!found) {
        const listed = committedFiles.some(file => wanted.has(file.path))
        readEarlier('This turn’s commits', async () => {
          const { ancestor } = await store.transport.request('git/isAncestor', { root, ancestor: commits[0]!, descendant: merge.base })
          if (!ancestor && listed) return NO_FILES
          return byFile((await store.transport.request('git/commitPatches', { root, shas: commits.slice(0, COUNTED_COMMITS) })).commits.map(one => one.diff))
        })
        return
      }
      if (found.files === null) return
      if (found.files.length > 0) { landOn('earlier', found.files); return }
    }
    // See changes is about the merge, which takes the whole branch.
    if (review.part === 'commits' && wholeFiles.length > 0) {
      if (wholeOpen) landOn('whole', wholeFiles)
      else setWholeOpen(true)
      return
    }
    /* The files of a turn's commits: every one opens where the committed files are listed, whatever this turn's
       patch or the tree also holds of them. */
    const ofCommits = review.part === 'commits' ? committedFiles : review.committed ? committedFiles.filter(file => wanted.has(file.path)) : []
    if (ofCommits.length > 0) { landOn('committed', ofCommits); return }
    // What is not committed, asked for whole: its heading, with the list under it. No file is a miss, since none was named.
    if (review.part) {
      if (!showTurn) return // Of several repositories the first answers, once.
      takeChangesReveal(review)
      groupHeads.current.get('tree')?.scrollIntoView?.({ block: 'start' })
      return
    }
    // The commits are in the conversation's own repository: another one's file of the same name is not theirs.
    if (review.committed && repository && ownKey !== null && branchKey === null && onReviewMiss) {
      onReviewMiss(repository.path, review, !git)
      return
    }
    if (showTurn && turnFiles.some(file => wanted.has(file.path))) {
      takeChangesReveal(review)
      turnHeading.current?.scrollIntoView?.({ block: 'nearest' })
      turnHeading.current?.focus({ preventScroll: true })
      return
    }
    const inTree = files.find(file => wanted.has(file.path))
    const aside = stagedFiles.find(file => wanted.has(file.path))
    const committed = committedFiles.find(file => wanted.has(file.path))
    const tree = inTree ?? aside
    const file = tree ?? committed
    if (file) {
      if (repository && !groupOpen) setRepositoryOpen(true)
      if (tree && selected !== file.path) { setSelected(file.path); return }
      if (!tree && !committedOpen.has(`committed:${file.path}`)) { setCommittedOpen(new Set([`committed:${file.path}`])); return }
      const row = rowRefs.current.get(`${inTree ? 'tree' : aside ? 'merged' : 'committed'}:${file.path}`)
      if (!row) return
      takeChangesReveal(review)
      // Keep the heading that explains what the file's changes are measured against in view.
      const head = groupHeads.current.get(tree ? 'tree' : 'committed')
      head?.scrollIntoView?.({ block: 'start' })
      row.scrollIntoView?.({ block: head ? 'nearest' : 'start' })
      row.querySelector<HTMLElement>('button, [tabindex]')?.focus({ preventScroll: true })
      return
    }
    // Listed nowhere, and nobody can name its commits: they are among what was committed since the conversation started.
    const start = merge && !branchFailed(branch) ? branch?.start : null
    if (start && root && git?.headSha && !commits) {
      const head = git.headSha
      if (!found) {
        readEarlier('Committed earlier in this conversation', async () =>
          splitByFile((await store.transport.request('git/diffRange', { root, from: start, to: head })).diff).filter(one => wanted.has(one.path)))
        return
      }
      if (found.files === null) return
      if (found.files.length > 0) { landOn('earlier', found.files); return }
    }
    const unreadable = !git || branchFailed(branch)
    if (repository && onReviewMiss) onReviewMiss(repository.path, review, unreadable)
    else {
      takeChangesReveal(review)
      setReviewProblem({ key: review.key, text: reviewUnavailable(unreadable) })
    }
  }, [review, query, git, branch, turnFiles, files, stagedFiles, committedFiles, showTurn, repository, onReviewMiss, groupOpen, selected, committedOpen, ownKey, branchKey, wholeFiles, wholeOpen, earlier, root, store])
  const groupHead = (group: CommitGroup | 'tree') => (element: HTMLSpanElement | null): void => {
    if (element) groupHeads.current.set(group, element)
    else groupHeads.current.delete(group)
  }
  const rowRef = (id: string) => (element: HTMLDivElement | null): void => {
    if (element) rowRefs.current.set(id, element)
    else rowRefs.current.delete(id)
  }

  /*
   * ⇧⌘D lands the keyboard on the file list (#2398): the open file, else the
   * first one, so the list can be read at once instead of after Tabbing out of
   * the composer and through the panel's header. Acted on once the tree is read;
   * a list with no file leaves the focus where it was.
   */
  const focusAsk = useChangesFocus(sessionKey)
  useEffect(() => {
    if (!focusAsk || git === undefined) return
    const rows = [...rowRefs.current.entries()].filter(([, row]) => row.isConnected && !row.closest('[hidden], [inert], [data-hidden]'))
    const chosen = rows.find(([id]) => id === `tree:${selected}` || id === `merged:${selected}` || committedOpen.has(id))?.[1]
      ?? rows.map(([, row]) => row).sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)[0]
    const target = chosen?.querySelector<HTMLElement>('button, [tabindex]') ?? (turnFiles.length > 0 ? turnHeading.current : null)
    if (!target) {
      /* Nothing to land on here. A lone list says so once both reads are in; a linked repository leaves that to
         `RepositoryChanges`, which answers for the whole panel once every repository has, so a clean one that
         reads first cannot spend the press another repository's files are waiting for. A folded list tries again
         as it unfolds: its rows mount in the same commit that lets `RepositoryChanges` spend the press, and a
         child's effect runs before its parent's, so the files are offered the press first. */
      if (!repository && branch !== undefined) takeChangesFocus(focusAsk)
      return
    }
    takeChangesFocus(focusAsk)
    target.scrollIntoView?.({ block: 'nearest' })
    target.focus({ preventScroll: true })
  }, [focusAsk, git, branch, files, stagedFiles, committedFiles, turnFiles.length, selected, committedOpen, repository, folded])
  /** Escape from a row gives the keyboard back to what held it when ⇧⌘D was pressed. */
  const backToComposer = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    const target = changesFocusReturn(sessionKey)
    if (!target) return
    event.preventDefault()
    target.focus({ preventScroll: true })
  }

  /** One file at a time, as in the lists below it, until a Review opened several: then each opens and closes by itself. */
  const toggleCommitted = (id: string): void => setCommittedOpen(open => {
    const next = new Set(open.size > 1 || open.has(id) ? open : [])
    if (!next.delete(id)) next.add(id)
    return next
  })

  const hideControls = empty || (read.gitNotInstalled && turnFiles.length === 0)
  useEffect(() => { onEmptyChange(hideControls) }, [hideControls, onEmptyChange])

  const footCount = distinctFiles(staged ? files : [...files, ...stagedFiles])
  useEffect(() => {
    onFoot(
      footCount > 0 ? `${footCount} ${staged ? 'staged' : 'working tree'} file${footCount === 1 ? '' : 's'}` : '',
      footCount > 0 && git?.branch ? `against ${git.branch}` : '',
    )
  }, [footCount, git?.branch, onFoot, staged])

  /** Puts text into the focused composer — a review comment the agent will act on. */
  const toComposer = (text: string): void => {
    if (pane) store.focusPane(pane.paneId.split(':')[0]!)
    void handOverToComposer({ paneId: pane?.paneId, text }).then(received => {
      if (!received) store.notice('warning', 'The message box did not take it — click into the conversation and try again.')
    })
  }
  /** Notes go to this conversation's agent, and only for its own folder's diff. */
  const noteKey = session && ownTurn ? sessionKey : null
  const noteTo = useLineNoteTarget(noteKey)
  const revise = (path: string): void => toComposer(`Please revise your change to ${path}: `)
  const absolute = (path: string): string => (path.startsWith('/') || !root ? path : `${root}/${path}`)
  /** A status path is relative to the repository's top, which the session's folder may be below. */
  const fromTop = (path: string): string => (git?.root ? `${git.root}/${path}` : absolute(path))

  /** A conflict is resolved in the editor and concluded by a commit; neither staging nor discarding is the way. */
  const shapeable = files.filter((file) => file.status !== 'conflicted')
  /** What Discard is offered on: not a new folder shown as one row, nor a submodule, which are never discarded from here. */
  const discardable = (file: GitFileStatus): boolean => file.status !== 'conflicted' && !file.submodule && !(file.status === 'untracked' && file.path.endsWith('/'))
  const discardableFiles = files.filter(discardable)
  /** One write to the index or the tree, then a fresh read; a refusal is said, never swallowed. */
  const shape = async (write: (root: string) => Promise<unknown>): Promise<void> => {
    if (!root) return
    setWorking(true)
    try {
      await write(root)
    } catch (error) {
      store.notice('error', error instanceof Error ? error.message : String(error))
    } finally {
      setWorking(false)
      setMoved((count) => count + 1)
    }
  }
  const stage = (paths: readonly string[]) => shape((at) => store.transport.request('git/stage', { root: at, paths }))
  const unstage = (paths: readonly string[]) => shape((at) => store.transport.request('git/unstage', { root: at, paths }))
  const discard = (paths: readonly string[]) => shape((at) => store.transport.request('git/discard', { root: at, paths }))

  /** One list of committed files under its name. */
  const commitGroup = (group: CommitGroup, title: string, listed: readonly FileDiff[], actions?: ReactNode, open = true): ReactNode => {
    const sum = listed.reduce((so, file) => {
      const count = countChanges(file.diff)
      return { added: so.added + count.added, removed: so.removed + count.removed }
    }, { added: 0, removed: 0 })
    return (
      <>
        <GroupLine
          left={<span ref={groupHead(group)}>{`${title} · ${listed.length}`}</span>}
          right={sum.added + sum.removed > 0 ? `+${sum.added} −${sum.removed}` : undefined}
          {...(actions ? { actions } : {})}
        />
        {open && listed.map((file) => {
          const count = countOf(file.diff), status = committedStatus(file.diff), id = `${group}:${file.path}`
          return (
            <div key={file.path} ref={rowRef(id)} onKeyDown={backToComposer}>
              <PanelRow
                mark={<FileIcon size={13} />}
                {...fileFace(file.path, status)}
                tooltip={file.path}
                selected={committedOpen.has(id)}
                onClick={() => toggleCommitted(id)}
                {...countTrail(count, status)}
              />
              {committedOpen.has(id) && (
                <ListRowDetail>
                  <DiffView diff={file.diff} quote={{ path: file.path, send: toComposer, ...noteTo }} actions={<>
                    {status !== 'deleted' && <Button type="button" variant="ghost" size="sm" onClick={() => store.openFile(fromTop(file.path))}>Open</Button>}
                    <Button
                      type="button"
                      variant="ghost" size="sm"
                      onClick={() => revise(file.path)}
                      title="Start a message asking the agent to change this whole file. For particular lines, click their line numbers in the diff below to quote them or add a note."
                    >
                      Revise…
                    </Button>
                  </>} />
                </ListRowDetail>
              )}
            </div>
          )
        })}
      </>
    )
  }

  const workingTree = read.gitNotInstalled ? <PanelEmpty>{GIT_NOT_INSTALLED_TITLE}</PanelEmpty> : (
    <>
      {!staged && branchFailed(branch) && (
        <>
          <GroupLine left={COMMITTED_TITLE} />
          <PanelEmpty>{COMMITTED_FAILED}</PanelEmpty>
        </>
      )}
      {!staged && earlierFiles.length > 0 && commitGroup('earlier', earlier!.title, earlierFiles)}
      {!staged && committedFiles.length > 0 && commitGroup('committed', committedTitle(branch), committedFiles)}
      {/* The rest of the branch is another conversation's: it is said, and listed when it is asked for. */}
      {!staged && wholeFiles.length > 0 && commitGroup('whole', notMergedTitle(mergeOf(branch)!.into), wholeFiles,
        <Button type="button" variant="ghost" size="xs" aria-expanded={wholeOpen} title="Everything a merge would bring, whoever committed it here"
          onClick={() => setWholeOpen(open => !open)}>{wholeOpen ? 'Hide' : 'Show'}</Button>, wholeOpen)}

      <GroupLine
        left={<span ref={groupHead('tree')}>{`${staged ? 'Staged' : 'Not committed'} · ${updating ? 'Updating…' : files.length}`}</span>}
        right={total.added + total.removed > 0 ? `+${total.added} −${total.removed}` : undefined}
        actions={shapeable.length > 0 ? (
          <>
            {staged ? (
              <Button type="button" variant="ghost" size="xs" disabled={frozen} title="Take every file out of the next commit; the work stays in the tree" onClick={() => void unstage(shapeable.map((file) => file.path))}>Unstage all</Button>
            ) : (
              <>
                <Button type="button" variant="ghost" size="xs" disabled={frozen} title="Put every file in the next commit" onClick={() => void stage(shapeable.map((file) => file.path))}>Stage all</Button>
                {discardableFiles.length > 0 && <Button type="button" variant="ghost" size="xs" disabled={frozen} title="Put every file back to what is staged" onClick={() => setDiscarding(discardableFiles)}>Discard all…</Button>}
              </>
            )}
          </>
        ) : undefined}
      />
      {files.length === 0 ? (
        // A filter that matches only the merge's staged files is answered by them.
        needle.length > 0 && stagedFiles.length > 0 ? null : <PanelEmpty>
          {git === undefined
            ? 'Reading the working tree…'
            : git
              ? needle.length > 0
                ? 'No files match that filter.'
                : staged
                  ? 'Nothing staged.'
                  : merging
                    ? 'No conflicts left. Commit to conclude the merge.'
                    : stagedFiles.length > 0
                      ? 'Nothing unstaged.'
                      : 'No uncommitted changes.'
              : 'This folder is not a git repository, so there is nothing to compare against.'}
        </PanelEmpty>
      ) : (
        files.map((file) => {
          const count = counts.get(file.path)
          return (
            <div key={file.path} ref={rowRef(`tree:${file.path}`)} onKeyDown={backToComposer}>
              <PanelRow
                mark={<FileIcon size={13} />}
                {...fileFace(file.path, file.status, file.origin)}
                tooltip={pathTitle(file)}
                selected={selected === file.path}
                onClick={() => setSelected(selected === file.path ? null : file.path)}
                {...countTrail(count, file.status)}
              />
              {selected === file.path && (() => {
                  // With a diff, the file's actions share the diff's one tool strip (V2); a conflict or a file with no diff keeps them as their own row.
                  const actions = <>
                      <Button
                        type="button"
                        variant="ghost" size="sm"
                        onClick={() => store.openFile(absolute(file.path))}
                      >
                        Open
                      </Button>
                      <Button
                        type="button"
                        variant="ghost" size="sm"
                        onClick={() => revise(file.path)}
                        title="Start a message asking the agent to change this whole file. For particular lines, click their line numbers in the diff below to quote them or add a note."
                      >
                        Revise…
                      </Button>
                      {file.status !== 'conflicted' && (staged ? (
                        <Button type="button" variant="ghost" size="sm" disabled={frozen} title="Take this file out of the next commit; the work stays in the tree" onClick={() => void unstage([file.path])}>Unstage</Button>
                      ) : (
                        <>
                          <Button type="button" variant="ghost" size="sm" disabled={frozen} title="Put this file in the next commit" onClick={() => void stage([file.path])}>Stage</Button>
                          {discardable(file) && <Button type="button" variant="ghost" size="sm" disabled={frozen} title="Put this file back to what is staged" onClick={() => setDiscarding([file])}>Discard changes…</Button>}
                        </>
                      ))}
                  </>
                  return (
                    <ListRowDetail>
                      {(file.status === 'conflicted' || !fileDiff) && <div className={styles.fileActions}>{actions}</div>}
                      {file.status === 'conflicted' ? (
                        <ConflictView
                          path={fromTop(file.path)}
                          repository={{ root: root ?? git?.root ?? '', path: file.path }}
                          // Another checkout's files are the host's, never a conversation runtime's view.
                          {...(session?.runtime && ownTurn ? { runtime: session.runtime } : {})}
                          branch={git?.branch ?? null}
                          mergeMessage={mergeMessage}
                          revision={treeDiff}
                          busy={working}
                          onResolved={() => void stage([file.path])}
                          onWritten={() => setMoved((count) => count + 1)}
                        />
                      ) : fileDiff ? (
                        <DiffView diff={fileDiff} quote={{ path: file.path, send: toComposer, ...noteTo }} actions={actions} />
                      ) : (
                        <PanelEmpty>
                          {file.status === 'untracked'
                            ? 'New file — open it to read it.'
                            : 'No diff to show.'}
                        </PanelEmpty>
                      )}
                    </ListRowDetail>
                  )
                })()}
            </div>
          )
        })
      )}
      {stagedFiles.length > 0 && (
        <>
          <GroupLine left={`${merging ? 'Staged for the merge' : 'Staged'} · ${stagedFiles.length}`} />
          {stagedFiles.map((file) => (
            <div key={file.path} ref={rowRef(`merged:${file.path}`)} onKeyDown={backToComposer}>
              <PanelRow
                mark={<FileIcon size={13} />}
                {...fileFace(file.path, file.status, file.origin)}
                tooltip={pathTitle(file)}
                selected={selected === file.path}
                onClick={() => setSelected(selected === file.path ? null : file.path)}
              />
              {selected === file.path && (
                <ListRowDetail>
                  {(() => {
                    const actions = <>
                      {file.status !== 'deleted' && <Button type="button" variant="ghost" size="sm" onClick={() => store.openFile(fromTop(file.path))}>Open</Button>}
                      {/* A merge's staged files are the merge's to conclude; any other staged file can be taken back out here. */}
                      {!merging && <Button type="button" variant="ghost" size="sm" disabled={frozen} title="Take this file out of the next commit; the work stays in the tree" onClick={() => void unstage([file.path])}>Unstage</Button>}
                    </>
                    return fileDiff
                      ? <DiffView diff={fileDiff} quote={{ path: file.path, send: toComposer, ...noteTo }} actions={actions} />
                      : <><div className={styles.fileActions}>{actions}</div><PanelEmpty>No diff to show.</PanelEmpty></>
                  })()}
                </ListRowDetail>
              )}
            </div>
          ))}
        </>
      )}
    </>
  )

  const reviewMessage = reviewProblem && reviewProblem.key === ownKey ? <Note role="status" inset="row">{reviewProblem.text}</Note> : null
  if (empty && !repository) return reviewMessage ?? <PanelEmpty>{noChangesTitle(branch)}</PanelEmpty>
  return (
    <>
      {reviewMessage}
      {showTurn && <LineNotes sessionKey={noteKey} />}
      {showTurn && turnFiles.length > 0 && (
        <>
          <GroupLine left={<span ref={turnHeading} tabIndex={-1} onKeyDown={backToComposer}>{`This turn · ${turnFiles.length} file${turnFiles.length === 1 ? '' : 's'}`}</span>} right={outsideCount > 0 ? <Chip tone="neutral" size="sm" title="Reported path is outside the known open workspace and conversation roots.">{outsideCount} outside</Chip> : undefined} />
          <DiffFilesView files={turnFiles} locationForPath={locationForTurnPath} />
        </>
      )}
      {repository
        ? <RepositoryGroup repository={repository} git={git} open={groupOpen} onToggle={() => setRepositoryOpen(!groupOpen)}>{workingTree}</RepositoryGroup>
        : workingTree}
      {discarding && (
        <ConfirmDialog
          title={discarding.length === 1 ? 'Discard changes?' : `Discard changes to ${discarding.length} files?`}
          confirmLabel="Discard changes"
          tone="destructive"
          busy={working}
          onCancel={() => setDiscarding(null)}
          onConfirm={() => {
            const paths = discarding.map((file) => file.path)
            void discard(paths).then(() => setDiscarding(null))
          }}
        >
          <DiscardBody files={discarding} />
        </ConfirmDialog>
      )}
    </>
  )
}

/**
 * One linked repository's part of the Changes view: its own header — name, branch, how much has changed and how far
 * it is from its upstream, all on the header's own line — and Commit…, over its list, which folds.
 */
const RepositoryGroup = ({
  repository,
  git,
  open,
  onToggle,
  children,
}: {
  repository: ProjectRepository
  git: GitStatus | null | undefined
  open: boolean
  onToggle: () => void
  children: ReactNode
}) => {
  const store = useStore()
  const bodyId = useId()
  const changed = git ? distinctFiles(git.files) : 0
  // A merge whose last conflict was settled to what is already committed lists no file, and still waits for its commit.
  const committable = changed > 0 || (git?.concluding ?? null) !== null
  const apart = git ? [git.ahead > 0 ? `↑${git.ahead}` : null, git.behind > 0 ? `↓${git.behind}` : null].filter((part) => part !== null) : []
  return (
    <div role="group" aria-label={repository.folder} data-slot="repository-group">
      <Row
        tooltip={repository.path}
        title={
          /* The `row` variant, because an open fold is not a lit button: the chevron already says open. */
          <Button variant="row" size="content-min" bordered={false} aria-expanded={open} aria-controls={bodyId}
            onClick={onToggle}>
            <Text role="row" ink="primary" truncate>{repository.folder}</Text><DisclosureChevron open={open} size="sm" />
          </Button>
        }
        titleChip={
          <InlineParts>
            {git === null && <Chip tone="warning" size="sm" label="Unavailable" title="Git could not read this folder" />}
            {git?.branch ? <Chip tone="neutral" size="sm" label={git.branch} title={`On ${git.branch}`} /> : null}
            {changed > 0 && <Chip tone="neutral" size="sm" label={`${changed} changed`} title={`${changed} changed file${changed === 1 ? '' : 's'}`} />}
            {apart.length > 0 && git && <Chip tone="neutral" size="sm" label={apart.join(' ')}
              title={`${git.ahead} ahead of and ${git.behind} behind what ${git.branch ?? 'this branch'} tracks`} />}
          </InlineParts>
        }
        control={
          <Button variant="outline" size="sm" disabled={!committable} aria-label={`Commit ${repository.folder}…`}
            onClick={() => store.askCommit(repository.path)}>Commit…</Button>
        }
      />
      <div id={bodyId} hidden={!open}>{open && children}</div>
    </div>
  )
}

/** Past this many repositories with changes, the rest start folded: a header each, and a click for the files. */
const FOLD_AFTER = 8

const ignore = (): void => {}

/** The Changes view of a project that links several repositories: one list for each, and Commit all… above them. */
const RepositoryChanges = ({
  members,
  query,
  staged,
  onFoot,
  turnReveal,
}: { members: readonly ProjectRepository[] } & Omit<ChangesProps, 'onEmptyChange' | 'onWhole'>) => {
  /* How much each working tree holds, by repository: `undefined` until read, `null` when git could not read it. */
  const [held, setHeld] = useState<Readonly<Record<string, number | null>>>({})
  // Moves when Commit all… has run, so every list reads its tree again at once.
  const [committed, setCommitted] = useState(0)
  const changed = members.filter((member) => (held[member.path] ?? 0) > 0)
  const total = changed.reduce((sum, member) => sum + (held[member.path] ?? 0), 0)
  /* ⇧⌘D across linked repositories (#2398): a list with a file takes the press itself; once every repository has
     been read and none did, the press is spent here, so it cannot land on a file that turns up later. */
  const focusAsk = useChangesFocus(useSessionKey())
  const allRead = members.every((member) => held[member.path] !== undefined)
  useEffect(() => { if (focusAsk && allRead) takeChangesFocus(focusAsk) }, [focusAsk, allRead])
  const key = useSessionKey()
  const review = useChangesReveal(key)
  const [misses, setMisses] = useState<{ sequence: number; paths: ReadonlyMap<string, boolean> } | null>(null)
  const [reviewProblem, setReviewProblem] = useState<{ key: SessionKey; text: string } | null>(null)
  const onReviewMiss = useCallback((path: string, request: ChangesReveal, unreadable: boolean) => {
    setMisses(previous => {
      const paths = previous?.sequence === request.sequence ? previous.paths : new Map()
      return paths.get(path) === unreadable ? previous : { sequence: request.sequence, paths: new Map(paths).set(path, unreadable) }
    })
  }, [])
  useEffect(() => {
    if (!review) return
    setReviewProblem(null)
    if (misses?.sequence !== review.sequence || !members.every(member => misses.paths.has(member.path))) return
    takeChangesReveal(review)
    setReviewProblem({ key: review.key, text: reviewUnavailable(members.some(member => misses.paths.get(member.path))) })
  }, [review, misses, members])
  useEffect(() => {
    onFoot(total > 0 ? `${total} ${staged ? 'staged' : 'working tree'} file${total === 1 ? '' : 's'}` : '', `${members.length} ${members.length === 1 ? 'repository' : 'repositories'}`)
  }, [total, members.length, onFoot, staged])
  return (
    <>
      {reviewProblem && reviewProblem.key === key && <Note role="status" inset="row">{reviewProblem.text}</Note>}
      <CommitAll members={members} changed={changed} onRan={() => setCommitted((count) => count + 1)} />
      {members.map((member, index) => {
        const count = held[member.path]
        return (
          <Changes
            key={member.path}
            query={query}
            staged={staged}
            onFoot={ignore}
            onEmptyChange={ignore}
            turnReveal={turnReveal}
            repository={member}
            showTurn={index === 0}
            folded={count === undefined || count === 0 || changed.indexOf(member) >= FOLD_AFTER}
            refresh={committed}
            onCount={(next) => setHeld((current) => (current[member.path] === next ? current : { ...current, [member.path]: next }))}
            onReviewMiss={onReviewMiss}
          />
        )
      })}
    </>
  )
}

/** What one repository answered to Commit all…: committed, or why not. */
interface CommitResult {
  readonly path: string
  readonly folder: string
  readonly error: string | null
}

/**
 * Commits the whole working tree of every repository that has changes, with one message, one after another. There is
 * no undoing it, and each repository's commit stands on its own: one that is refused is reported and the rest go on.
 *
 * It commits the repositories the dialog counted when it opened, and only those: one that has changes since was not
 * agreed to, and a repository that was clean then is left alone however it looks now. Each of them is read again as
 * its turn comes. One committed meanwhile has nothing left to commit, and an empty commit is an error nobody asked
 * for. One with files in conflict is not committed, and neither is one with a merge, cherry-pick or revert waiting for
 * its commit, whatever files it lists: that commit has a message of its own, which one shared message would replace.
 * Both are reported rather than finished here, and are the person's to settle from the repository's own Commit….
 */
const CommitAll = ({ members, changed, onRan }: { members: readonly ProjectRepository[]; changed: readonly ProjectRepository[]; onRan: () => void }) => {
  const store = useStore()
  // The dialog keeps the repositories it opened with: once the run is over there are none with changes left to count.
  const [opened, setOpened] = useState<readonly ProjectRepository[] | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [results, setResults] = useState<readonly CommitResult[] | null>(null)

  const run = async (): Promise<void> => {
    const text = message.trim()
    if (running.current || text.length === 0) return
    running.current = true
    setBusy(true)
    const done: CommitResult[] = []
    try {
      for (const member of opened ?? []) {
        try {
          const status = await store.transport.request('git/status', { root: member.path })
          if (!status) throw new Error('This folder is not a git repository.')
          const conflicted = distinctFiles(status.files.filter((file) => file.status === 'conflicted'))
          if (conflicted > 0) throw new Error(`${conflicted} file${conflicted === 1 ? '' : 's'} in conflict. Resolve ${conflicted === 1 ? 'it' : 'them'} first.`)
          // A merge, cherry-pick or revert is finished by one commit that starts from git's own message, which the
          // shared message here would replace: so it is refused whatever files it lists, or none.
          if (status.concluding) throw new Error(`A ${status.concluding} waits for its commit, with a message of its own. Finish it from this repository's Commit… instead.`)
          if (status.files.length === 0) continue
          await store.transport.request('git/commitAll', { root: member.path, message: text })
          done.push({ ...member, error: null })
        } catch (thrown) {
          done.push({ ...member, error: thrown instanceof Error ? thrown.message : String(thrown) })
        }
        setResults([...done])
      }
    } finally {
      running.current = false
      setResults([...done])
      setBusy(false)
      onRan()
    }
  }

  return (
    <>
      <GroupLine
        left={`Repositories · ${members.length}`}
        actions={
          <Button type="button" variant="ghost" size="xs" disabled={changed.length === 0 || busy}
            title="Commit every repository that has changes, with one message"
            onClick={() => { setMessage(''); setResults(null); setOpened(changed) }}>Commit all…</Button>
        }
      />
      {opened !== null && (
        <Dialog
          title={results ? 'Commit results' : `Commit ${opened.length} ${opened.length === 1 ? 'repository' : 'repositories'}`}
          {...(results ? {} : { description: 'Each repository gets its own commit with this message.' })}
          onClose={() => { if (!busy) setOpened(null) }}
          footer={results && !busy
            ? <Button autoFocus onClick={() => setOpened(null)}>Done</Button>
            : <>
              <Button disabled={busy || message.trim().length === 0} onClick={() => void run()}>{busy ? 'Committing…' : 'Commit all'}</Button>
              <Button variant="secondary" disabled={busy} onClick={() => setOpened(null)}>Cancel</Button>
            </>}
        >
          {!results && (
            <Textarea
              variant="editor" controlSize="compact" rows={3}
              aria-label="Commit message"
              placeholder="What these commits do"
              autoFocus
              disabled={busy}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />
          )}
          {results && results.length === 0 && <Note>Nothing was left to commit.</Note>}
          {results && results.length > 0 && (
            <Rows>
              {results.map((result) => (
                <Row
                  key={result.path}
                  tooltip={result.path}
                  title={result.folder}
                  titleChip={<Chip size="sm" tone={result.error ? 'danger' : 'success'} label={result.error ? 'Not committed' : 'Committed'} />}
                  {...(result.error ? { desc: result.error } : {})}
                />
              ))}
            </Rows>
          )}
        </Dialog>
      )}
    </>
  )
}

/** What is lost and where it goes — the file by name, and the one thing the desk cannot give back. */
const DiscardBody = ({ files }: { files: readonly GitFileStatus[] }) => {
  // A file added with `git add -N` is `added` with nothing staged: the host trashes it like an untracked one.
  const isNew = (file: GitFileStatus) => file.status === 'untracked' || (file.status === 'added' && !file.staged)
  const fresh = files.filter(isNew)
  const tracked = files.filter((file) => !isNew(file))
  const one = files.length === 1 ? files[0]!.path : null
  return (
    <>
      {tracked.length > 0 && (
        <p>
          {tracked.length === 1 ? <strong>{tracked[0]!.path}</strong> : `${tracked.length} files`} {tracked.length === 1 ? 'goes' : 'go'} back to what is staged.
          The changes made to {tracked.length === 1 ? 'it' : 'them'} are lost, and HarnessDesk cannot bring them back.
        </p>
      )}
      {fresh.length > 0 && (
        <p>
          {one ? <strong>{one}</strong> : fresh.length === 1 ? <strong>{fresh[0]!.path}</strong> : `${fresh.length} new files`}
          {fresh.length === 1 ? ' is a new file' : ' are new'} and moves to the Trash, where {fresh.length === 1 ? 'it' : 'they'} can be put back.
        </p>
      )}
    </>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { allItems, currentTurn, type GitFileStatus, type GitStatus } from '@harnessdesk/protocol'

import { handOverToComposer } from '../lib/compose'
import { lineNotes } from '../lib/line-notes'
import { LineNotes } from './LineNotes'
import { landedEdits, useWorkingTree } from '../lib/tree-refresh'
import { branchFailed, branchFiles, committedStatus, COMMITTED_FAILED, COMMITTED_TITLE, useBranchChanges } from '../lib/branch-changes'
import { takeChangesReveal, useChangesReveal } from '../lib/changes-reveal'
import { countChanges, splitByFile, DiffView, DiffFilesView } from '../editor'
import { isPathInside, knownOpenRoots, reportedAbsolutePath, reportedPathsLocation } from '../lib/paths'
import { useActiveSession, usePane, useSessionKey, useSnapshot, useStore } from '../state/context'
import { useMount } from '../panels/mount'
import { changesRoot } from '../state/layout'
import { downloadMarkdown, exportFilename, sessionToMarkdown } from '../lib/export-session'
import { inView } from '../lib/git-view'
import { Activity } from './Activity'
import { ConflictView } from './ConflictView'
import { Agents, hasSessionAgents } from './Agents'
import { SeatRecordBlock } from './SeatRecordBlock'
import { FileIcon, ReviewIcon } from './Icons'
import { Button, Chip, ConfirmDialog, ListRowDetail, ToolBodyControls, ToolBodySections, ToolFooterSuppressed, ToolSection, Switch, Tabs, TabsList, TabsTrigger } from '../design'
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
import { Trajectory, trajectoryElapsed, trajectorySummary } from './Trajectory'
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

/** Where the file is and what happened to it, on the row's one quiet line. */
const where = (path: string, word: string): string => {
  const dir = dirname(path)
  return dir === '' ? word : `${dir} · ${word}`
}

const STATUS_WORD: Record<string, string> = {
  modified: 'modified',
  added: 'added',
  deleted: 'deleted',
  renamed: 'renamed',
  untracked: 'new file, not tracked yet',
  conflicted: 'conflicted',
}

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
          {exportable && <Button variant="ghost" size="icon-sm" edge="end" edgeGlyph={14}
            disabled={!session}
            aria-label="Export this session as Markdown"
            title="Export this session as Markdown"
            onClick={() => {
              if (!session) return
              downloadMarkdown(exportFilename(session), sessionToMarkdown(session))
              store.notice('info', 'Session exported as Markdown.')
            }}
          >
            <FileIcon size={14} />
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

export const ChangesView = ({ turnReveal = 0 }: { turnReveal?: number }) => {
  const [query, setQuery] = useState('')
  const [empty, setEmpty] = useState(false)
  const review = useChangesReveal(useSessionKey())
  useEffect(() => { if (turnReveal > 0 || review) setQuery('') }, [turnReveal, review])
  // Staged and unstaged answer different questions — "what have I decided to
  // commit" versus "what else is there" — so the panel shows one at a time
  // rather than a merged diff that hides which is which.
  const [staged, setStaged] = useState(false)
  const [foot, onFoot] = useFoot()
  return (
    <InspectorFrame
      find="Filter files"
      query={query}
      onQuery={setQuery}
      foot={foot}
      showControls={!empty}
      tools={
        <>
          <label className="inline-flex items-center gap-2"><Switch aria-label="Staged" checked={staged} onCheckedChange={setStaged} title="Show what is staged instead of what is not" />Staged</label>
          {/* Not the panel's expand glyph, which sits directly above this one
              in the panel's own strip. That one gives this panel the room; this
              one leaves the layout entirely for the review workspace. Two ⤢ an
              inch apart, doing different things, is the reader's problem. */}
          <Button variant="ghost" size="icon-sm"
            aria-label="Open review"
            title="Open review"
            onClick={() => window.dispatchEvent(new CustomEvent('harnessdesk:review'))}
          >
            <ReviewIcon size={14} />
          </Button>
        </>
      }
    >
      <Changes query={query} staged={staged} onFoot={onFoot} onEmptyChange={setEmpty} turnReveal={turnReveal} />
    </InspectorFrame>
  )
}

export const TrajectoryView = ({ initialFilter = 'all', embedded = false }: { initialFilter?: 'all' | 'timed' | 'events'; embedded?: boolean }) => {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(initialFilter)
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
  if (hideEmpty && session?.itemsLoaded && !session.turns.some(turn => turn.items.length > 0 || turn.durationMs != null || turn.status !== 'completed')) return null
  const turns = session?.turns ?? [], elapsed = trajectoryElapsed(turns)
  return <ToolSection label="Trajectory" value={elapsed || undefined} valueTitle={elapsed ? trajectorySummary(turns) : undefined} fold defaultOpen={false}>
    <ToolBodySections><ToolFooterSuppressed><TrajectoryView embedded={embedded} /></ToolFooterSuppressed></ToolBodySections>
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

/** What this conversation edited, and what the tree looks like now. */
const Changes = ({
  query,
  staged,
  onFoot,
  onEmptyChange,
  turnReveal,
}: {
  turnReveal: number
  query: string
  staged: boolean
  onFoot: ReportFoot
  onEmptyChange: (empty: boolean) => void
}) => {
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
  const [fileDiff, setFileDiff] = useState<string>('')
  // Moves when this pane itself changed the index or the tree, so the status
  // is read again at once rather than at the next poll.
  const [moved, setMoved] = useState(0)
  const [discarding, setDiscarding] = useState<readonly GitFileStatus[] | null>(null)
  const [working, setWorking] = useState(false)

  // A Changes History opened on its own repository shows that folder; the
  // conversation's turn is about its own folder, and stays out of it (#2442).
  const pinned = changesRoot(useMount()?.view)
  const root = pinned ?? session?.cwd ?? snapshot.workspace?.path ?? null
  // History names a checkout by its top level, so a conversation in one of
  // its subfolders is still at home there.
  const cwd = session?.cwd
  const ownTurn = pinned === undefined || (cwd != null && (cwd === pinned || cwd.startsWith(`${pinned.replace(/\/$/, '')}/`)))
  const turn = session && ownTurn ? currentTurn(session) : undefined
  const turnDiff = turn?.diff ?? null
  const knownRoots = knownOpenRoots(snapshot.workspaces, snapshot.workspace, [...snapshot.sessions.values()].map(item => item.cwd), session?.cwd)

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
  const { git, treeDiff } = useWorkingTree(root, staged, true, [busy, turn?.id, turn?.status, turnDiff, edits, moved], !busy)
  /* What the conversation committed since it started. Only for its own
     folder: a Changes pinned to another checkout shows that checkout's tree. */
  const ownKey = session && ownTurn ? sessionKey : null
  const branch = useBranchChanges(ownKey, root, git?.headSha)
  const [committedOpen, setCommittedOpen] = useState<string | null>(null)

  /*
   * Mid-merge, git stages every file the merge settled by itself and leaves
   * only the conflicts in the working tree, so the working-tree view read
   * "Working tree · 1" in the middle of a six-file merge (#2340). While a
   * merge is underway those staged files are listed beside the conflicts,
   * without turning Staged on. Named for what status can tell — staged for
   * the merge — since a conflict settled and staged by hand looks the same
   * as one git merged by itself. A file changed again since is already in
   * the working-tree list, once.
   */
  const merging = !staged && git?.concluding === 'merge'
  const mergedPaths = useMemo(() => {
    if (!merging || !git) return new Set<string>()
    const inTree = new Set(git.files.filter((file) => inView(file, false)).map((file) => file.path))
    return new Set(git.files.filter((file) => file.staged && file.status !== 'conflicted' && !inTree.has(file.path)).map((file) => file.path))
  }, [merging, git])
  // A merged row shows what the merge staged; every other row, the view it is in.
  const diffStaged = staged || (selected !== null && mergedPaths.has(selected))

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
  }, [root, selected, diffStaged, store, treeDiff])

  /** How many lines each path gained and lost, read once from the tree diff. */
  const counts = useMemo(() => {
    const map = new Map<string, { added: number; removed: number }>()
    for (const file of splitByFile(treeDiff)) {
      if (file.path) map.set(file.path, countChanges(file.diff))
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
  const mergedFiles = useMemo(
    () => (git?.files ?? []).filter((file) => file.staged && mergedPaths.has(file.path))
      .filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [git, mergedPaths, needle],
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
  const committedTotal = useMemo(
    () => committedFiles.reduce((sum, file) => {
      const count = countChanges(file.diff)
      return { added: sum.added + count.added, removed: sum.removed + count.removed }
    }, { added: 0, removed: 0 }),
    [committedFiles],
  )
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
    branch !== undefined && !branchFailed(branch) && branchFiles(branch).length === 0

  /*
   * A turn's Review lands here: on this turn's patch when the runtime gave
   * one, else on the first file the turn edited wherever it is now — still in
   * the tree, or committed on the branch. Acted on once both reads are in.
   */
  const review = useChangesReveal(ownKey)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  const [landOn, setLandOn] = useState<string | null>(null)
  useEffect(() => {
    if (!review || git === undefined || branch === undefined) return
    takeChangesReveal(review)
    if (turnFiles.length > 0) {
      turnHeading.current?.scrollIntoView?.({ block: 'nearest' })
      turnHeading.current?.focus({ preventScroll: true })
      return
    }
    const wanted = new Set(review.paths)
    const inTree = staged ? undefined : (git?.files ?? []).find((file) => inView(file, false) && wanted.has(file.path))
    if (inTree) { setSelected(inTree.path); setLandOn(`tree:${inTree.path}`); return }
    const committed = branchFiles(branch).find((file) => wanted.has(file.path)) ?? branchFiles(branch)[0]
    if (committed) { setCommittedOpen(committed.path); setLandOn(`committed:${committed.path}`) }
  }, [review, git, branch, turnFiles.length, staged])
  useEffect(() => {
    if (!landOn) return
    const row = rowRefs.current.get(landOn)
    if (!row) return
    row.scrollIntoView?.({ block: 'start' })
    row.querySelector<HTMLElement>('button, [tabindex]')?.focus({ preventScroll: true })
    setLandOn(null)
  }, [landOn, committedOpen, selected])
  const rowRef = (id: string) => (element: HTMLDivElement | null): void => {
    if (element) rowRefs.current.set(id, element)
    else rowRefs.current.delete(id)
  }

  useEffect(() => { onEmptyChange(empty) }, [empty, onEmptyChange])

  useEffect(() => {
    onFoot(
      files.length > 0 ? `${files.length} file${files.length === 1 ? '' : 's'}` : '',
      files.length > 0 && git?.branch ? `against ${git.branch}` : '',
    )
  }, [files.length, git?.branch, snapshot.workspace?.name, onFoot])

  /** Puts text into the focused composer — a review comment the agent will act on. */
  const toComposer = (text: string): void => {
    if (pane) store.focusPane(pane.paneId.split(':')[0]!)
    void handOverToComposer({ paneId: pane?.paneId, text }).then(received => {
      if (!received) store.notice('warning', 'The message box did not take it — click into the conversation and try again.')
    })
  }
  /** Notes go to this conversation's agent, and only for its own folder's diff. */
  const noteKey = session && ownTurn ? sessionKey : null
  const noteTo = noteKey ? { addNote: (quoted: string, note: string) => lineNotes.add(noteKey, quoted, note) } : {}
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

  return empty ? <PanelEmpty>No changes yet</PanelEmpty> : (
    <>
      <LineNotes sessionKey={noteKey} />
      {turnFiles.length > 0 && (
        <>
          <GroupLine left={<span ref={turnHeading} tabIndex={-1}>{`This turn · ${turnFiles.length} file${turnFiles.length === 1 ? '' : 's'}`}</span>} right={outsideCount > 0 ? <Chip tone="neutral" size="sm" title="Reported path is outside the known open workspace and conversation roots.">{outsideCount} outside</Chip> : undefined} />
          <DiffFilesView files={turnFiles} locationForPath={locationForTurnPath} />
        </>
      )}

      {!staged && branchFailed(branch) && (
        <>
          <GroupLine left={COMMITTED_TITLE} />
          <PanelEmpty>{COMMITTED_FAILED}</PanelEmpty>
        </>
      )}
      {!staged && committedFiles.length > 0 && (
        <>
          <GroupLine
            left={`${COMMITTED_TITLE} · ${committedFiles.length}`}
            right={committedTotal.added + committedTotal.removed > 0 ? `+${committedTotal.added} −${committedTotal.removed}` : undefined}
          />
          {committedFiles.map((file) => {
            const count = countChanges(file.diff)
            const status = committedStatus(file.diff)
            return (
              <div key={file.path} ref={rowRef(`committed:${file.path}`)}>
                <PanelRow
                  mark={<FileIcon size={13} />}
                  title={basename(file.path)}
                  sub={where(file.path, STATUS_WORD[status] ?? status)}
                  subPath={dirname(file.path) !== ''}
                  tooltip={file.path}
                  selected={committedOpen === file.path}
                  onClick={() => setCommittedOpen(committedOpen === file.path ? null : file.path)}
                  trail={<Counts added={count.added} removed={count.removed} />}
                />
                {committedOpen === file.path && (
                  <ListRowDetail>
                    <div className={styles.fileActions}>
                      {status !== 'deleted' && <Button type="button" variant="ghost" size="sm" onClick={() => store.openFile(fromTop(file.path))}>Open</Button>}
                      <Button
                        type="button"
                        variant="ghost" size="sm"
                        onClick={() => revise(file.path)}
                        title="Start a message asking the agent to change this whole file. For particular lines, click their line numbers in the diff below to quote them or add a note."
                      >
                        Revise…
                      </Button>
                    </div>
                    <DiffView diff={file.diff} quote={{ path: file.path, send: toComposer, ...noteTo }} />
                  </ListRowDetail>
                )}
              </div>
            )
          })}
        </>
      )}

      <GroupLine
        left={`${staged ? 'Staged' : 'Not committed'} · ${files.length}`}
        right={total.added + total.removed > 0 ? `+${total.added} −${total.removed}` : undefined}
        actions={shapeable.length > 0 ? (
          <>
            {staged ? (
              <Button type="button" variant="ghost" size="xs" disabled={working} title="Take every file out of the next commit; the work stays in the tree" onClick={() => void unstage(shapeable.map((file) => file.path))}>Unstage all</Button>
            ) : (
              <>
                <Button type="button" variant="ghost" size="xs" disabled={working} title="Put every file in the next commit" onClick={() => void stage(shapeable.map((file) => file.path))}>Stage all</Button>
                {discardableFiles.length > 0 && <Button type="button" variant="ghost" size="xs" disabled={working} title="Put every file back to what is staged" onClick={() => setDiscarding(discardableFiles)}>Discard all…</Button>}
              </>
            )}
          </>
        ) : undefined}
      />
      {files.length === 0 ? (
        // A filter that matches only the merge's staged files is answered by them.
        needle.length > 0 && mergedFiles.length > 0 ? null : <PanelEmpty>
          {git === undefined
            ? 'Reading the working tree…'
            : git
              ? needle.length > 0
                ? 'No files match that filter.'
                : staged
                  ? 'Nothing staged.'
                  : merging
                    ? 'No conflicts left. Commit to conclude the merge.'
                    : 'No uncommitted changes.'
              : 'This folder is not a git repository, so there is nothing to compare against.'}
        </PanelEmpty>
      ) : (
        files.map((file) => {
          const count = counts.get(file.path)
          return (
            <div key={file.path} ref={rowRef(`tree:${file.path}`)}>
              <PanelRow
                mark={<FileIcon size={13} />}
                title={basename(file.path)}
                sub={where(file.path, STATUS_WORD[file.status] ?? file.status)}
                subPath={dirname(file.path) !== ''}
                tooltip={file.path}
                selected={selected === file.path}
                onClick={() => setSelected(selected === file.path ? null : file.path)}
                {...(count ? { trail: <Counts added={count.added} removed={count.removed} /> } : {})}
              />
              {selected === file.path && (
                <ListRowDetail>
                  <div className={styles.fileActions}>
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
                      <Button type="button" variant="ghost" size="sm" disabled={working} title="Take this file out of the next commit; the work stays in the tree" onClick={() => void unstage([file.path])}>Unstage</Button>
                    ) : (
                      <>
                        <Button type="button" variant="ghost" size="sm" disabled={working} title="Put this file in the next commit" onClick={() => void stage([file.path])}>Stage</Button>
                        {discardable(file) && <Button type="button" variant="ghost" size="sm" disabled={working} title="Put this file back to what is staged" onClick={() => setDiscarding([file])}>Discard changes…</Button>}
                      </>
                    ))}
                  </div>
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
                    <DiffView diff={fileDiff} quote={{ path: file.path, send: toComposer, ...noteTo }} />
                  ) : (
                    <PanelEmpty>
                      {file.status === 'untracked'
                        ? 'New file — open it to read it.'
                        : 'No diff to show.'}
                    </PanelEmpty>
                  )}
                </ListRowDetail>
              )}
            </div>
          )
        })
      )}
      {mergedFiles.length > 0 && (
        <>
          <GroupLine left={`Staged for the merge · ${mergedFiles.length}`} />
          {mergedFiles.map((file) => (
            <div key={file.path}>
              <PanelRow
                mark={<FileIcon size={13} />}
                title={basename(file.path)}
                sub={where(file.path, STATUS_WORD[file.status] ?? file.status)}
                subPath={dirname(file.path) !== ''}
                tooltip={file.path}
                selected={selected === file.path}
                onClick={() => setSelected(selected === file.path ? null : file.path)}
              />
              {selected === file.path && (
                <ListRowDetail>
                  <div className={styles.fileActions}>
                    <Button type="button" variant="ghost" size="sm" onClick={() => store.openFile(fromTop(file.path))}>Open</Button>
                  </div>
                  {fileDiff ? <DiffView diff={fileDiff} quote={{ path: file.path, send: toComposer, ...noteTo }} /> : <PanelEmpty>No diff to show.</PanelEmpty>}
                </ListRowDetail>
              )}
            </div>
          ))}
        </>
      )}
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

import { useEffect, useMemo, useRef, useState } from 'react'

import { currentTurn, splitSessionKey, type GitFileStatus, type WalkthroughRange } from '@harnessdesk/protocol'

import { latestTurnHere } from '../lib/session-folders'
import { COLLAPSE_AFTER, countChanges, DiffOptions, isBinaryDiff, splitByFile, splitHunks, type DiffHunk, DiffView, useDiffPreferences } from '../editor'
import { GIT_NOT_INSTALLED_TITLE, inView } from '../lib/git-view'
import { Banner, Button, Card, ChangeStats, CodeText, EmptyState, Note, Page, PageColumns, PageOptions, PageStack, PatchHeader, Section, Separator, SummaryList, SummaryItem, MiddleTruncate, Text, ToolbarGap } from '../design'
import { useActiveSession, useSessionKey, useSnapshot, useStore } from '../state/context'
import { DestinationBar, useDestinationPage } from '../panels/destination-page'
import { ReviewFilter, ReviewIndex } from '../panels/review-index'
import type { WorkView } from '../state/destinations'
import { handOverToComposer } from '../lib/compose'
import { landedEdits, useSlowRead, useWorkingTree } from '../lib/tree-refresh'
import { branchFailed, branchFiles, committedStatus, COMMITTED_FAILED, COMMITTED_TITLE, useBranchChanges } from '../lib/branch-changes'
import { LineNotes, useLineNoteTarget } from './LineNotes'
import { ChangesWalkthrough, ReviewViews, reviewStep } from './ChangesWalkthrough'


/**
 * Changes as a review workspace: the captured working tree in main,
 * grouped by folder, every hunk carrying the one action a multi-agent tool
 * should own — "revise this hunk", which quotes the hunk into the composer
 * for the work that opened this review. Staging is the Changes
 * pane's: nothing here writes to the index, and the staged toggle only changes
 * what is read.
 *
 * The side panel's Changes tab answers "what just happened" beside the
 * conversation; this is where a person goes to *read* a day's work, which
 * needs the width and the folder shape the panel cannot give.
 */

/** A committed file's place on the page, apart from the same path still changing in the tree. */
const COMMITTED = 'committed:'

/** How much of a hunk rides a revise request; enough to identify, not a paste bomb. */
const QUOTE_CAP = 1_800

const dirname = (path: string): string => {
  const cut = path.lastIndexOf('/')
  return cut > 0 ? path.slice(0, cut) : ''
}
const basename = (path: string): string => path.split('/').pop() || path

/** The box a section scrolls in — null when nothing in between clips, so the window itself scrolls. */
const scrollBox = (from: Element | undefined): Element | null => {
  for (let node = from?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return node
  }
  return null
}

/** Whether a scrollable box (or the window) is scrolled to its end. A box with nothing to scroll is not "at the end". */
const atEnd = (box: Element | null): boolean => box
  ? box.scrollHeight > box.clientHeight + 1 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1
  : document.documentElement.scrollHeight > window.innerHeight + 1 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 1

interface FolderGroup {
  readonly folder: string
  readonly files: readonly GitFileStatus[]
}

/** Files by folder, folders in path order, so the index reads like the tree. */
const groupByFolder = (files: readonly GitFileStatus[]): FolderGroup[] => {
  const map = new Map<string, GitFileStatus[]>()
  for (const file of files) {
    const key = dirname(file.path)
    const list = map.get(key) ?? []
    list.push(file)
    map.set(key, list)
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, grouped]) => ({
      folder,
      files: [...grouped].sort((a, b) => a.path.localeCompare(b.path)),
    }))
}

/** A file's `+N −M`; "binary" for a binary file, whose zero counts read as no change (#2453). */
const Counts = ({ added, removed, binary, title }: { added: number; removed: number; binary?: boolean; title?: string }) =>
  binary ? <ChangeStats binary /> : added + removed > 0 ? <ChangeStats added={added} removed={removed} {...(title ? { title } : {})} /> : null

/** The index's numbers for one file: its counts, and whether it is binary. */
const indexCount = (diff: string): { added: number; removed: number; binary?: true } =>
  isBinaryDiff(diff) ? { added: 0, removed: 0, binary: true } : countChanges(diff)

/**
 * How many rows a file's hunks draw: every line, context included, which is
 * what a fold is for. Counting changed lines alone let 350 one-line additions
 * spread over many hunks draw about 2,450 rows unfolded (#2525).
 */
const renderedRows = (hunks: readonly DiffHunk[]): number =>
  hunks.reduce((rows, hunk) => rows + hunk.text.replace(/\n$/, '').split('\n').length, 0)

interface ReviewProps { readonly root: string | null; readonly returnTo: WorkView }

/** Length and a 32-bit FNV-1a hash: enough to tell one diff from the next. */
const diffFingerprint = (diff: string | null | undefined): string | null => {
  if (diff == null) return null
  let hash = 0x811c9dc5
  for (let index = 0; index < diff.length; index++) hash = Math.imul(hash ^ diff.charCodeAt(index), 0x01000193)
  return `${diff.length}:${(hash >>> 0).toString(36)}`
}

/**
 * The conversation this review was opened from is waiting on the person: its
 * question is answered there, so the page says so and offers the way back.
 * Without it the only sign was a dot in the sidebar (2026-12-15).
 */
const WaitingApproval = ({ returnTo }: { returnTo: WorkView }) => {
  const store = useStore()
  const { approvals, runtimes } = useSnapshot()
  const key = returnTo.kind === 'conversation' ? returnTo.session : null
  const count = key ? approvals.filter(entry => entry.key === key).length : 0
  if (!key || count === 0) return null
  const agent = runtimes.find(entry => entry.id === splitSessionKey(key).runtime)?.presentation.name ?? 'The agent'
  return (
    <Banner tone="warning" role="alert" title={`${agent} is waiting for your answer`}
      actions={<Button variant="outline" size="sm" onClick={() => store.returnToWork()}>
        {count === 1 ? 'Answer it' : `Answer ${count} questions`}
      </Button>}>
      The conversation stops until you answer, and the answer is given there.
    </Banner>
  )
}

export const ChangesReview = (props: ReviewProps) => <ReviewBody key={JSON.stringify([props.root, props.returnTo])} {...props} />

const ReviewBody = ({ root, returnTo }: ReviewProps) => {
  const store = useStore()
  const { active } = useDestinationPage()
  /** The conversation that opened this review: its notes ride to its agent, but only for a diff of its own checkout. */
  const sessionKey = useSessionKey()
  const session = useActiveSession()
  const cwd = session?.cwd
  const noteKey = sessionKey && root && cwd && (cwd === root || cwd.startsWith(`${root.replace(/\/$/, '')}/`)) ? sessionKey : null

  const original = returnTo.kind === 'conversation' ? returnTo.session : null
  const snapshot = useSnapshot()
  const owner = original ? snapshot.sessions.get(original) : undefined
  const ownedReview = !!(original && root && owner?.cwd === root)
  const [view, setView] = useState<'files' | 'walkthrough'>('files')
  const walkthroughOpen = ownedReview && view === 'walkthrough'
  const [staged, setStaged] = useState(false)
  const walkthroughAddress = useMemo(() => {
    if (!original) return null
    const { runtime, id } = splitSessionKey(original)
    return { runtime, sessionId: id, staged }
  }, [original, staged])
  const [query, setQuery] = useState('')
  useEffect(() => { if (!active) setQuery('') }, [active])
  /** Large files the person asked to read in full. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  /* Each hunk draws its own diff, so the view options sit once in the file's
     header rather than as a bar of their own above every hunk. */
  const diffPreferences = useDiffPreferences()
  const sections = useRef<Map<string, HTMLElement>>(new Map())

  // The page is read when it opens and again whenever the tree may have
  // changed outside a turn: the window coming back, or a quiet interval while
  // it is in front. Only the page being looked at reads (#2338).
  //
  // And when a turn of the conversation that opened it ends, as the side
  // panel's Changes does: an agent that amends its commit moves HEAD and
  // nothing else, and a window that is not in front never polls, so the page
  // went on showing the first commit's lines (blind test round 9, G4).
  const turn = noteKey ? latestTurnHere(snapshot, session) : undefined
  const busy = noteKey !== null && session?.status?.type === 'active'
  // The turn's diff keys the read by a fingerprint taken once per new diff,
  // not by the text itself, which the trigger would serialize every render.
  const diffKey = useMemo(() => diffFingerprint(turn?.diff), [turn?.diff])
  // Each edit the turn lands is a reason too, as in the side panel (round 19, G4).
  const edits = landedEdits(turn)
  const read = useWorkingTree(root, staged, active, [busy, turn?.id, turn?.status, diffKey, edits], !busy)
  const git = read.git ?? null
  /* Git has not answered yet. Until it does the page says it is reading, not
     that the folder is no repository: the first paint called a worktree that
     was being read a non-repository, then showed its diff (mara-46, kenji-48). */
  const reading = read.git === undefined
  const treeDiff = read.diffStaged === staged ? read.treeDiff : ''

  /* What the conversation's checkout committed since it started (HEAD after its start) — only
     for its own checkout, and only beside the working tree, not the index. */
  const branchNow = useBranchChanges(noteKey, root, git?.headSha, true)
  /* A moved HEAD is read again: what was shown stays, marked as updating, rather
     than a page that says there is nothing while the answer is on its way. */
  const shownBranch = useRef<{ readonly scope: string; readonly value: typeof branchNow }>({ scope: '', value: undefined })
  const branchScope = JSON.stringify([noteKey, root])
  if (branchNow !== undefined) shownBranch.current = { scope: branchScope, value: branchNow }
  const branch = branchNow ?? (shownBranch.current.scope === branchScope ? shownBranch.current.value : undefined)
  const updating = git !== null && (read.statusPending || read.diffState === 'reading' || (!staged && branchNow === undefined))

  const slow = useSlowRead(updating)

  /** Each path's own diff, cut once from the tree's. */
  const diffs = useMemo(() => {
    const map = new Map<string, string>()
    for (const file of splitByFile(treeDiff)) {
      if (file.path) map.set(file.path, file.diff)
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
  const groups = useMemo(() => groupByFolder(files), [files])
  /* What is staged and has no unstaged change on top: uncommitted all the
     same, so the working tree's view never calls the tree clean over it (#2384). */
  const stagedOnly = useMemo(() => {
    const all = git?.files ?? []
    const inTree = new Set(all.filter((file) => inView(file, false)).map((file) => file.path))
    return new Set(all.filter((file) => file.staged && !inTree.has(file.path)).map((file) => file.path)).size
  }, [git])
  const committed = useMemo(
    () => staged ? [] : branchFiles(branch).filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [branch, staged, needle],
  )
  const noMatches = git !== null && needle.length > 0 && files.length === 0 && committed.length === 0 && !updating

  const total = files.reduce(
    (sum, file) => {
      const count = countChanges(diffs.get(file.path) ?? '')
      return { added: sum.added + count.added, removed: sum.removed + count.removed }
    },
    { added: 0, removed: 0 },
  )

  // The same file can read differently on a turn's card, which counts only
  // that turn's edits: these counts say their own scope (UX round 12-15).
  const countTitle = staged
    ? 'What is staged for the next commit, whichever turn or person wrote it.'
    : 'Each file against its last commit: everything it holds now, whichever turn or person wrote it. A turn’s card counts only that turn’s edits, so its figure for the same file can differ.'

  /** Puts text into the composer for the work that opened this review, and hands the window back. */
  const toComposer = (text: string): void => {
    if (!store.selectWork(returnTo)) return
    // The composer takes a hand-over only while its own pane holds the focus,
    // and a review opened from a docked panel left that panel holding it.
    store.focusView(null)
    void handOverToComposer({ text }).then(received => {
      if (!received) store.notice('warning', 'The message box did not take it — click into the conversation and try again.')
    })
  }
  /** The hunk action: quote it into the composer. */
  const reviseHunk = (path: string, hunk: DiffHunk): void => {
    const quoted = hunk.text.length > QUOTE_CAP ? `${hunk.text.slice(0, QUOTE_CAP)}\n…` : hunk.text
    toComposer(`Please revise this hunk of ${path}:\n\`\`\`diff\n${quoted}\n\`\`\`\n`)
  }

  const jumpTo = (path: string): void => {
    // The pane's smooth-scroll silently no-ops in some hosts; land it plainly.
    sections.current.get(path)?.scrollIntoView({ block: 'start', behavior: 'auto' })
  }

  /**
   * J and K step the page one file at a time. "Where we are" is read off the
   * page, not remembered, so scrolling by hand and then pressing J goes on
   * from what is in view: the last file whose top has reached the top of the
   * scrolling box. Plain keys, so only while this page is the one in view,
   * the focus is on the review or nowhere, and nothing that takes typing, or a
   * menu or dialog, has it.
   */
  const paths = useMemo(() => [
    ...committed.map(file => `${COMMITTED}${file.path}`),
    ...groups.flatMap(group => group.files.map(file => file.path)),
  ], [committed, groups])
  useEffect(() => {
    if (!active || walkthroughOpen || paths.length === 0) return
    const step = (event: KeyboardEvent): void => {
      const first = sections.current.get(paths[0]!)
      const delta = reviewStep(event, first?.closest('[data-slot="page-columns"]'))
      if (!delta) return
      const box = scrollBox(first)
      const top = box ? box.getBoundingClientRect().top : 0
      // -1 above the first file, so J reaches it rather than skipping it.
      let current = -1
      paths.forEach((path, index) => {
        if ((sections.current.get(path)?.getBoundingClientRect().top ?? Infinity) <= top + 8) current = index
      })
      // A last file shorter than the box never gets its top to the box's edge; at the end of the scroll it is where we are.
      if (atEnd(box)) current = paths.length - 1
      const next = paths[current + delta]
      if (next === undefined) return
      event.preventDefault()
      jumpTo(next)
    }
    document.addEventListener('keydown', step)
    return () => document.removeEventListener('keydown', step)
  }, [active, paths, walkthroughOpen])

  /*
   * The keyboard starts on the review, not on the window's chrome. Opened
   * from a turn's card, the page left the focus on a control the
   * conversation no longer shows, so the first Tab went to Toggle sidebar
   * and Search (blind test, 2026-12-15). The first file in the index takes
   * it once the page has files — Enter there reads that file — unless the
   * person has already put the focus in the review itself or is typing in a
   * field outside the terminal. A control of the window's own that is still on screen does not
   * count as a choice: Review opened by keyboard from a conversation reached
   * through its sidebar row left the focus on that row, which stayed in view,
   * and the first file never took it (blind test, 2026-12-15).
   * Each visit places it once: a review page kept while the person was away
   * places it again when they come back to it.
   */
  const placed = useRef(false)
  useEffect(() => {
    if (!active) { placed.current = false; return }
    if (placed.current || paths.length === 0) return
    const entry = [...document.querySelectorAll<HTMLElement>('[data-review-entry]')]
      .find(node => node.closest('[inert], [hidden], [data-hidden]') === null)
    if (!entry) return
    placed.current = true
    const held = document.activeElement
    const lost = !held || held === document.body || !held.isConnected || held.closest('[inert], [hidden], [data-hidden]') !== null
    const page = entry.closest('[data-page-destination]') ?? entry.closest('[data-slot="page-columns"]')
    const chosen = !lost && (page?.contains(held) === true || held.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
    if (!chosen || held?.closest('[data-terminal-frame]')) entry.focus({ preventScroll: true })
  }, [active, paths, walkthroughOpen])

  const absolute = (path: string): string => (path.startsWith('/') || !root ? path : `${root}/${path}`)
  const empty = git !== null && git.files.length === 0 && branch !== undefined && !branchFailed(branch) && branchFiles(branch).length === 0
  const noteTo = useLineNoteTarget(noteKey)
  const walkthroughNotes = useLineNoteTarget(ownedReview ? original : null)
  const ownerTurn = owner ? currentTurn(owner) : undefined
  const ownerQueue = original ? snapshot.queues.get(original) : undefined
  const treeFingerprint = useMemo(() => diffFingerprint(treeDiff), [treeDiff])
  const walkthroughRefresh = walkthroughOpen ? JSON.stringify([read.sweep, git?.headSha, treeFingerprint,
    git?.files, ownerTurn?.id, ownerTurn?.status, ownerQueue?.status, ownerQueue?.messages.map(message => [message.id, message.state])]) : ''

  /** One file's card: its header, then its hunks, each with Revise. `id` is where J, K and the index find it. */
  const fileCard = (id: string, path: string, diff: string | undefined, status: GitFileStatus['status'], origin?: string,
    guided?: { readonly highlight?: WalkthroughRange; readonly reveal: number }) => {
    const hunks = splitHunks(diff ?? '')
    const count = countChanges(diff ?? '')
    const binary = isBinaryDiff(diff ?? '')
    const diffState = !guided && !id.startsWith(COMMITTED) && diff === undefined && status !== 'untracked' ? read.diffState : 'read'
    // The card owns the fold, so the hunks below draw in full once it is open.
    const folded = !guided?.highlight && renderedRows(hunks) > COLLAPSE_AFTER && !unfolded.has(id)
    return (
      <section
        key={id}
        data-review-file={path}
        ref={(element) => {
          if (guided) return
          if (element) sections.current.set(id, element)
          else sections.current.delete(id)
        }}
      >
        <Card as="article" variant="flush">
          <PatchHeader>
            <Text role="row" truncate title={origin ? `${origin} → ${path}` : path}>
              {basename(path)}
            </Text>
            {/* A rename names where the file came from, not only where it is (#2455). */}
            {origin && <Text role="meta" truncate title={origin}>from {origin}</Text>}
            <Counts added={count.added} removed={count.removed} binary={binary} {...(id.startsWith(COMMITTED) ? {} : { title: countTitle })} />
            <ToolbarGap />
            <Button variant="quiet" size="xs" onClick={() => store.openFile(guided && git?.root ? `${git.root}/${path}` : absolute(path))}>
              Open
            </Button>
            {!folded && hunks.length > 0 && <DiffOptions prefs={diffPreferences.prefs} set={diffPreferences.set} />}
          </PatchHeader>
          {diffState === 'reading' ? (
            <Note inset="patch" role="status">Reading diff…</Note>
          ) : diffState === 'unavailable' ? (
            <Note inset="patch">Could not read the diff.</Note>
          ) : folded ? (
            <Note inset="patch" action={
              <Button variant="ghost" size="sm" onClick={() => setUnfolded(before => new Set(before).add(id))}>
                Show all
              </Button>
            }>
              {(count.added + count.removed).toLocaleString()} changed lines, folded.
            </Note>
          ) : hunks.length === 0 ? (
            <Note inset="patch">
              {binary
                ? 'Binary file — open it to see it.'
                : origin && status === 'renamed'
                  ? 'Moved, with its content unchanged.'
                : status === 'untracked'
                ? 'New file — open it to read it.'
                : staged
                  ? 'No staged diff for this file.'
                  : 'No diff to show.'}
            </Note>
          ) : (
            hunks.map((hunk, index) => (
              /* Hunks are told apart by the app's one hairline. */
              <section key={`${id}-${index}`}>
                {index > 0 && <Separator />}
                {/* The hunk's one header: its range and context beside its action, on one line.
                    The diff below leaves out its own copy of it (V2, mara-38). */}
                <PatchHeader level="hunk">
                  <Text role="meta" truncate title={hunk.header}><CodeText as="code">{hunk.header}</CodeText></Text>
                  <ToolbarGap />
                  <Button
                    variant="quiet" size="xs"
                    title="Quote this hunk into the composer as a revision request"
                    onClick={() => reviseHunk(path, hunk)}
                  >
                    Revise this hunk…
                  </Button>
                </PatchHeader>
                <DiffView diff={hunk.text} options={false} unfolded hunkHeader={false}
                  {...(guided?.highlight ? { highlight: guided.highlight, reveal: guided.reveal } : {})}
                  quote={{ path, send: toComposer, ...(guided ? walkthroughNotes : noteTo) }} />
              </section>
            ))
          )}
        </Card>
      </section>
    )
  }

  return (
    <>
      <DestinationBar place="Changes" state={slow ? <span role="status"><Text role="meta">Updating…</Text></span> : undefined} />
      <Page width="canvas" measure="wide" topInset="page">
        <WaitingApproval returnTo={returnTo} />
        {/* The way back Escape and ⌘W take is a button at the head of the page, whatever the page holds:
            a review that is empty, clean or long is never a dead end, and the way out does not depend on
            where the keyboard is — a terminal that has the focus keeps Escape for its shell (2026-12-15). */}
        <PageOptions action={{ label: returnTo.kind === 'room' ? 'Back to the Team' : 'Back to the conversation', quiet: true, run: () => store.returnToWork() }}
          choices={read.gitNotInstalled || (empty && !ownedReview) ? [] : [{ id: 'view', label: 'Changes views', value: staged ? 'staged' : 'working', mode: 'menu',
            items: [{ value: 'working', label: 'Working tree' }, { value: 'staged', label: 'Staged' }],
            change: value => setStaged(value === 'staged') }]}>
          {ownedReview && <ReviewViews value={view} change={setView} />}
        </PageOptions>
        {/* Nothing to review is a page with nothing on it, and says so. */}
        {walkthroughOpen && walkthroughAddress ? (
          <ChangesWalkthrough key={String(staged)} active={active} address={walkthroughAddress} refresh={walkthroughRefresh}
            notes={<LineNotes sessionKey={original} />}
            renderFile={(file, place, reveal) => fileCard(`walkthrough:${file.part}:${file.path}`, file.path, file.diff, file.status, file.origin,
              { reveal, ...(place.side !== undefined && place.start !== undefined && place.end !== undefined
                ? { highlight: { side: place.side, start: place.start, end: place.end } } : {}) })} />
        ) : read.gitNotInstalled ? (
          <EmptyState title={GIT_NOT_INSTALLED_TITLE} />
        ) : reading ? (
          <EmptyState role="status" title="Reading the working tree…" description="Its changes show here once Git has answered." />
        ) : empty ? (
          /* A clean tree while the agent works is not finished: the edits are on
             their way, and the page says so here as it does over a list (mara-41). */
          busy
            ? <EmptyState role="status" title="No changes yet" description="The agent is working. Each edit it makes shows here as it lands." />
            : <EmptyState title="No changes yet" description="Nothing in this folder differs from its last commit." />
        ) : (
          <PageColumns stuck aside={<>
            <ReviewFilter query={query} change={setQuery} />
            <SummaryList><SummaryItem label={git?.branch ? <>on <MiddleTruncate>{git.branch}</MiddleTruncate></> : null}>
              {/* The count is the list's: every row in the index, committed and not. It counted the
                  uncommitted files alone and said 0 files beside a list of committed ones (kenji-47). */}
              <span title={countTitle}>
                {files.length + committed.length} file{files.length + committed.length === 1 ? '' : 's'}
                {committed.length > 0
                  ? ` · ${committed.length} committed, ${files.length} uncommitted`
                  : total.added + total.removed > 0 ? ` · +${total.added} −${total.removed} ${staged ? 'staged' : 'since the last commit'}` : ''}
              </span>
            </SummaryItem></SummaryList>
            <ReviewIndex jump={jumpTo} groups={[...(committed.length > 0 ? [{
              folder: COMMITTED_TITLE, files: committed.map(file => ({ path: `${COMMITTED}${file.path}`, name: basename(file.path), ...indexCount(file.diff) })),
            }] : []), ...groups.map(group => ({
              folder: group.folder, countTitle, files: group.files.map(file => ({ path: file.path, name: basename(file.path),
                ...indexCount(diffs.get(file.path) ?? '') })),
            }))]} />
          </>}>
            <PageStack>
              <LineNotes sessionKey={noteKey} />
              {/* A note sent from here left only a spinner in the sidebar to say the agent took it, and
                  the page gave no word that what it showed would move (blind test, 2026-12-15). While the
                  conversation works, the page says so, and reads the files again as each edit lands. */}
              {busy && <Note role="status">The agent is working. Each edit it makes shows here as it lands.</Note>}
              {!staged && branchFailed(branch) && (
                <Section level="heading" title={COMMITTED_TITLE}><EmptyState variant="inline" title={COMMITTED_FAILED} /></Section>
              )}
              {committed.length > 0 && (
                <Section level="heading" title={COMMITTED_TITLE}>
                  {committed.map((file) => fileCard(`${COMMITTED}${file.path}`, file.path, file.diff, committedStatus(file.diff)))}
                </Section>
              )}
              {noMatches ? (
                <EmptyState variant="inline" title="No files match">
                  <Button variant="outline" size="sm" onClick={() => setQuery('')}>Clear filter</Button>
                </EmptyState>
              ) : groups.length === 0 && (needle.length === 0 || git === null) && (
                <EmptyState
                  variant="inline"
                  title={git === null
                    ? 'This folder is not a git repository, so there is nothing to compare against.'
                    : staged
                      ? 'Nothing staged.'
                      : stagedOnly > 0
                        ? 'Nothing unstaged.'
                        : 'No uncommitted changes.'}
                  {...(!staged && stagedOnly > 0 ? { description: `${stagedOnly} file${stagedOnly === 1 ? ' is' : 's are'} staged. Choose Staged above to read ${stagedOnly === 1 ? 'it' : 'them'}.` } : {})}
                />
              )}
              {/* One folder and nothing beside it: the index above already names it, and the same
                  heading again over the first diff said it twice (blind test, 2026-12-15). */}
              {groups.length === 1 && committed.length === 0 && !(!staged && branchFailed(branch))
                ? groups[0]!.files.map((file) => fileCard(file.path, file.path, diffs.get(file.path), file.status, file.origin))
                : groups.map((group) => (
                  <Section level="heading" key={group.folder || '.'} title={group.folder || 'in this folder'}>
                    {group.files.map((file) => fileCard(file.path, file.path, diffs.get(file.path), file.status, file.origin))}
                  </Section>
                ))}
            </PageStack>
          </PageColumns>
        )}
      </Page>
    </>
  )
}

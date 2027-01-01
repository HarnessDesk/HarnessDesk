import { useEffect, useMemo, useRef, useState } from 'react'

import { currentTurn, movedFrom, splitSessionKey, type GitFileStatus, type SessionKey, type WalkthroughRange } from '@harnessdesk/protocol'

import { latestTurnHere } from '../lib/session-folders'
import { COLLAPSE_AFTER, countChanges, DiffOptions, isBinaryDiff, splitByFile, splitHunks, type DiffHunk, DiffView, useDiffPreferences } from '../editor'
import { GIT_NOT_INSTALLED_TITLE, inView } from '../lib/git-view'
import { Banner, Button, Card, ChangeStats, CodeText, EmptyState, InlineParts, Note, Page, PageColumns, PageOptions, PageStack, PatchHeader, Section, Separator, SummaryList, SummaryItem, MiddleTruncate, Text, ToolbarGap } from '../design'
import { PaneProvider, useActiveSession, useSessionKey, useSnapshot, useStore } from '../state/context'
import { DestinationBar, useDestinationPage } from '../panels/destination-page'
import { ReviewFilter, ReviewIndex } from '../panels/review-index'
import type { WorkView } from '../state/destinations'
import { handOverToComposer } from '../lib/compose'
import { landedEdits, useSlowRead, useWorkingTree } from '../lib/tree-refresh'
import { sanitizeText } from '../lib/sanitize'
import { useCommitPatch, useCommitStanding, useReviewParts, type CommitStanding, type SinceRead } from '../lib/review-parts'
import { branchFailed, branchFiles, committedStatus, committedTitle, COMMITTED_FAILED, COMMITTED_TITLE, mergeOf, noChangesTitle, notMergedTitle, useBranchChanges, wholeBranch } from '../lib/branch-changes'
import { LineNotes, useLineNoteTarget } from './LineNotes'
import { ChangesWalkthrough, ReviewViews, reviewStep } from './ChangesWalkthrough'


/**
 * Changes as a review workspace: the captured change in main,
 * grouped by folder, every hunk carrying the one action a multi-agent tool
 * should own — "revise this hunk", which quotes the hunk into the composer
 * for the work that opened this review. Staging is the Changes
 * pane's: nothing here writes to the index, and the views only change
 * what is read.
 *
 * The menu names what is shown: everything, what is new since the person's
 * last message, one commit, what is not committed, what is staged. Once work
 * was sent back and answered the page opens on what is new, because the rest
 * was read before, and says so. What is being read stays until the person
 * chooses another: a message sent from here, and what the agent does then, only
 * add to the menu.
 *
 * The side panel's Changes tab answers "what just happened" beside the
 * conversation; this is where a person goes to *read* a day's work, which
 * needs the width and the folder shape the panel cannot give.
 */

/** A committed file's place on the page, apart from the same path still changing in the tree. */
const COMMITTED = 'committed:'
/** The same for what a merge would bring beyond this conversation's own; read as committed wherever that is asked. */
const WHOLE = `${COMMITTED}whole:`
/** A file of a comparison that is fixed: what is new since the last message, or one commit. */
const PATCH = 'patch:'
const fromTree = (id: string): boolean => !id.startsWith(COMMITTED) && !id.startsWith(PATCH)

/** The views of the menu; a commit's is `COMMIT` and its id, an earlier answer's `BEFORE` and its message's time. */
const ALL = 'all', SINCE = 'since', BEFORE = 'before:', OPEN = 'open', STAGED = 'staged', COMMIT = 'commit:'
/** How long the page waits to learn what is new before it opens with what is known. */
const SINCE_WAIT_MS = 1500

/** Why a commit is there to be read and no more, for what is known of it. Of any other nothing is said. */
const READ_ONLY: Partial<Record<NonNullable<CommitStanding>, string>> = {
  before: 'This commit is from before this conversation started, so it is here to read only.',
  'came-in': 'This commit was made elsewhere and brought in, so it is here to read only.',
  gone: 'This commit is not on this branch now: it was replaced, or is another branch’s. It is here to read only.',
}

/** What came in since the last message, by the names Git gave it. */
const cameIn = (merged: SinceRead['merged']): string => {
  const names = [...new Set(merged.flatMap(one => one.name ? [sanitizeText(one.name)] : []))]
  const all = merged.every(one => one.name) ? names : [...names, names.length > 0 ? 'other work' : 'Other work']
  return `${all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]} ${all.length > 1 ? 'were' : 'was'} ${merged.every(one => one.sha) ? 'merged' : 'brought'} in`
}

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

/** Each file once, whatever part of it is staged. What was staged and then taken back altogether is no change at all. */
const uncommitted = (files: readonly GitFileStatus[], changed: ((path: string) => boolean) | null): GitFileStatus[] => {
  const map = new Map<string, GitFileStatus[]>()
  for (const file of files) map.set(file.path, [...map.get(file.path) ?? [], file])
  return [...map.values()].flatMap(entries => {
    if (entries.length === 1) return entries
    if (changed && !changed(entries[0]!.path)) return []
    // What is staged knows a new or a moved file as one; an edit on top is still part of it.
    return [entries.find(file => file.status === 'conflicted') ?? entries.find(file => file.staged) ?? entries[0]!]
  })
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

/** `member` is whose changes a review opened from a Team shows: it stands where the conversation does for one opened from a chat.
    `whole`: opened from all that is not merged yet, where that is more than the conversation's own. `commit`: opened from that one. */
interface ReviewProps { readonly root: string | null; readonly returnTo: WorkView; readonly member?: SessionKey | undefined; readonly whole?: boolean | undefined; readonly commit?: string | undefined }

/** The conversation the review belongs to. */
const reviewedBy = ({ returnTo, member }: Pick<ReviewProps, 'returnTo' | 'member'>): SessionKey | null =>
  returnTo.kind === 'conversation' ? returnTo.session : member ?? null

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
const WaitingApproval = ({ original: key }: { original: SessionKey | null }) => {
  const store = useStore()
  const { approvals, runtimes } = useSnapshot()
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

export const ChangesReview = (props: ReviewProps) => {
  const body = <ReviewBody key={JSON.stringify([props.root, props.returnTo, props.member, props.whole, props.commit])} {...props} />
  // A Team in front is no conversation, so the page says whose it is: its notes, its turn and what it committed are that member's.
  return props.member ? <PaneProvider scope={{ paneId: `review:${props.member}`, view: { kind: 'conversation', session: props.member }, sessionKey: props.member }}>{body}</PaneProvider> : body
}

/** What was new after one message, as it was read. `diff` is null where it could not be told apart. */
interface Compared { readonly message: number; readonly diff: string | null; readonly unsure: boolean; readonly merged: SinceRead['merged'] }
/** The same once another message went, at `until`: it stays as it was then. */
interface Kept extends Compared { readonly until: number }

/** The time of a message, with its day when that is not today, and the second where the minute says it of two. */
const timeOf = (at: number, second = false): string => {
  const date = new Date(at)
  return date.toLocaleString(undefined, { ...(date.toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit', ...(second ? { second: '2-digit' } : {}) })
}

const ReviewBody = ({ root, returnTo, member, whole: asked = false, commit }: ReviewProps) => {
  const store = useStore()
  const { active } = useDestinationPage()
  /** The conversation that opened this review: its notes ride to its agent, but only for a diff of its own checkout. */
  const sessionKey = useSessionKey()
  const session = useActiveSession()
  const cwd = session?.cwd
  const noteKey = sessionKey && root && cwd && (cwd === root || cwd.startsWith(`${root.replace(/\/$/, '')}/`)) ? sessionKey : null

  const original = reviewedBy({ returnTo, member })
  const snapshot = useSnapshot()
  const owner = original ? snapshot.sessions.get(original) : undefined
  const ownedReview = !!(original && root && owner?.cwd === root)
  const [view, setView] = useState<'files' | 'walkthrough'>('files')
  /** What the person chose, or came for; null leaves it to the page. */
  const [picked, setPicked] = useState<string | null>(commit ? `${COMMIT}${commit}` : asked ? ALL : null)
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
  const read = useWorkingTree(root, picked === STAGED || 'uncommitted', active, [busy, turn?.id, turn?.status, diffKey, edits], !busy)
  const git = read.git ?? null
  /* Git has not answered yet. Until it does the page says it is reading, not
     that the folder is no repository: the first paint called a worktree that
     was being read a non-repository, then showed its diff (mara-46, kenji-48). */
  const reading = read.git === undefined
  const treeDiff = read.diffStaged === (picked === STAGED || 'uncommitted') ? read.treeDiff : ''
  const treeFingerprint = useMemo(() => diffFingerprint(treeDiff), [treeDiff])

  /* What the review can be narrowed to. While the agent works each edit moves the tree; what is
     new is read again for each only where that is what is shown, and once more when it is done. */
  const visit = useRef<{ readonly turn: string; readonly since: boolean; readonly late: boolean } | null>(null)
  const turnKey = JSON.stringify([turn?.id ?? null, busy])
  const treeKey = git === null || read.diffState === 'reading' || picked === STAGED || (busy && (picked ?? (visit.current?.since ? SINCE : ALL)) !== SINCE)
    ? null : JSON.stringify([git.headSha, git.files, treeFingerprint])
  const { parts, since: sinceRead, pending } = useReviewParts(noteKey, root, turnKey, treeKey, active)
  const late = useSlowRead(pending && visit.current === null, SINCE_WAIT_MS)
  /* The page opens once on what fits then, and does not change under the reader. In a folder that is slow to
     read it opens with what is known, and what is new is offered when it is there. */
  if (visit.current === null && active && (!pending || late)) visit.current = { turn: turnKey, since: !busy && !pending && sinceRead?.since?.state === 'new', late: pending }
  /* A page that was kept is the same page on the way back, until there is another answer to read. */
  const away = useRef(false)
  useEffect(() => {
    if (!active) { away.current = true; return }
    if (!away.current) return
    away.current = false
    if (visit.current === null || visit.current.turn === turnKey) return
    visit.current = null
    setPicked(commit ? `${COMMIT}${commit}` : null)
    // Only `active`: what counts is what stands when the page comes back.
  }, [active])

  /* A message sent from here, a note on a line too, starts another comparison. The one before it is kept as it
     was then, and whoever was reading it goes on reading it. Each is kept, also one the page never saw while it
     was the last: the desk tells what was done between two messages. */
  const [held, setHeld] = useState<{ readonly read: SinceRead | undefined; readonly message: number | null; readonly latest: Compared | null; readonly kept: readonly Kept[] }>({ read: undefined, message: null, latest: null, kept: [] })
  if (sinceRead && sinceRead !== held.read) {
    const { message, since, merged, answers } = sinceRead
    const moved = message !== null && held.message !== null && held.message !== message
    const mine = moved ? held.latest : null
    const kept = new Map(held.kept.map(one => [one.message, one]))
    for (const one of answers) {
      if (kept.has(one.message)) continue
      const own = mine?.message === one.message ? mine : null
      // Where files were in doubt when the next message went, what was read here before has them.
      if (own && (one.since?.state !== 'new' || !one.whole)) kept.set(one.message, { ...own, until: one.until })
      else if (one.since || one.merged.length > 0) kept.set(one.message, { message: one.message, until: one.until, merged: one.merged,
        diff: one.since?.state === 'new' ? one.since.diff : one.since ? null : '', unsure: one.since?.state === 'new' && one.since.unsure })
    }
    if (mine && !kept.has(mine.message)) kept.set(mine.message, { ...mine, until: message! })
    setHeld({ read: sinceRead, message: message ?? held.message, kept: [...kept.values()].sort((one, other) => other.message - one.message),
      latest: message !== null && since?.state === 'new' ? { message, diff: since.diff, unsure: since.unsure, merged } : since?.state === 'mixed' && !moved ? held.latest : null })
    if (mine && (picked ?? (visit.current?.since ? SINCE : null)) === SINCE) setPicked(`${BEFORE}${mine.message}`)
  }

  /* What the conversation's checkout committed since it started (HEAD after its start) — only
     for its own checkout, and only beside the working tree, not the index. The commit is known
     before the files are, so what was committed does not wait for them. */
  const head = git?.headSha ?? (reading ? parts?.head : null)
  const branchNow = useBranchChanges(noteKey, root, head, true, read.sweep)
  /* A moved HEAD is read again: what was shown stays, marked as updating, rather
     than a page that says there is nothing while the answer is on its way. */
  const shownBranch = useRef<{ readonly scope: string; readonly value: typeof branchNow }>({ scope: '', value: undefined })
  const branchScope = JSON.stringify([noteKey, root])
  if (head && branchNow !== undefined) shownBranch.current = { scope: branchScope, value: branchNow }
  const branch = !head ? reading ? undefined : null : branchNow ?? (shownBranch.current.scope === branchScope ? shownBranch.current.value : undefined)

  /** The view that has all of it; without a conversation, or a start for it, that is what is not committed. */
  const merge = mergeOf(branch)
  const base = noteKey && ((parts?.started ?? true) || merge) ? ALL : OPEN
  const asCommit = picked?.startsWith(COMMIT) ? picked.slice(COMMIT.length) : null
  const listed = asCommit ? parts?.commits.find(one => one.sha === asCommit) : undefined
  const patch = useCommitPatch(root, asCommit)
  const standing = useCommitStanding(noteKey, parts && !listed ? asCommit : null, turnKey)
  /** Commits looked at here that are not this conversation's: they stay in the menu, to go back to. */
  const others = useRef(new Map<string, string | undefined>(commit ? [[commit, undefined]] : []))
  if (asCommit && (patch?.subject || !others.current.has(asCommit))) others.current.set(asCommit, patch?.subject)
  const commitName = (sha: string, subject: string | undefined): string => sanitizeText(subject ?? '').trim() || `Commit ${sha.slice(0, 7)}`
  const wanted = picked ?? (visit.current === null ? null : visit.current.since ? SINCE : base)
  const fresh = sinceRead?.since?.state === 'new' ? sinceRead.since : null
  /** The earlier answer that is shown, and what each is called: by the message it follows. */
  const kept = held.kept.find(one => wanted === `${BEFORE}${one.message}`)
  const sentAt = (at: number): string => timeOf(at, held.kept.some(one => one.message !== at && timeOf(one.message) === timeOf(at)))
  const writtenAt = kept ? timeOf(kept.until, timeOf(kept.until) === timeOf(kept.message)) : ''
  const merges = [...new Map([sinceRead?.merged ?? [], ...held.kept.map(one => one.merged)].flat().map(one => [one.sha, one])).values()].flatMap(({ sha, name }) => sha ? [{ sha, name: name ? `Merge of ${sanitizeText(name)}` : 'Merge' }] : [])
  // What was chosen stays in the menu when it has emptied, and says so on the page.
  const views = [
    // Measured from where the branches last met, it is not all since the start: what is merged is not in it.
    ...(base === ALL ? [{ value: ALL, label: merge && branch && !branchFailed(branch) && branch.base !== branch.start ? `Everything not in ${merge.into} yet` : 'Everything since this conversation started' }] : []),
    ...(fresh || wanted === SINCE ? [{ value: SINCE, label: 'New since your last message' }] : []),
    ...held.kept.map(one => ({ value: `${BEFORE}${one.message}`, label: `New after your message at ${sentAt(one.message)}` })),
    ...(parts?.commits ?? []).map(one => ({ value: `${COMMIT}${one.sha}`, label: commitName(one.sha, one.subject), title: one.sha.slice(0, 7) })),
    ...merges.map(one => ({ value: `${COMMIT}${one.sha}`, label: one.name, title: one.sha.slice(0, 7) })),
    ...[...others.current].filter(([sha]) => ![...parts?.commits ?? [], ...merges].some(one => one.sha === sha)).map(([sha, subject]) => ({ value: `${COMMIT}${sha}`, label: commitName(sha, subject), title: sha.slice(0, 7) })),
    ...(base === OPEN || wanted === OPEN || (git?.files.length ?? 0) > 0 ? [{ value: OPEN, label: 'Not committed' }] : []),
    ...(wanted === STAGED || git?.files.some(file => inView(file, true)) ? [{ value: STAGED, label: 'Staged' }] : []),
  ]
  /** Null until the page knows what it opens on. */
  const shown = wanted === null || views.some(one => one.value === wanted) ? wanted : base
  const staged = shown === STAGED
  /** The files of a view that is one fixed comparison; undefined while it is read, null where the view is no such one. */
  const compared = kept ? kept.diff ?? undefined : shown !== SINCE ? undefined
    // Half a rebase cannot be told apart: while the agent works, what was read last stays.
    : fresh?.diff ?? (busy || pending ? held.latest?.diff : undefined)
  /** It cannot be told apart, and that is no number of files. */
  const untold = compared === undefined && (kept !== undefined || (shown === SINCE && sinceRead?.since?.state === 'mixed'))
  const fixed = useMemo(() => shown === SINCE || kept ? splitByFile(compared ?? '').filter(file => file.path)
    : shown?.startsWith(COMMIT) ? patch?.files : null, [shown, compared, patch, kept])
  /** Another's commit is here to be read: the conversation's agent is not asked to change what it did not make. */
  const readOnly = asCommit !== null && !listed && (standing === undefined || (standing !== null && READ_ONLY[standing] !== undefined))
  const updating = git !== null && (read.statusPending || read.diffState === 'reading' || (shown === ALL && branchNow === undefined) || (shown === SINCE && pending))

  /* A walkthrough explains all of the change, or what is staged of it. */
  const walkthroughOpen = ownedReview && view === 'walkthrough' && (shown === base || staged)
  const walkthroughAddress = useMemo(() => {
    if (!original) return null
    const { runtime, id } = splitSessionKey(original)
    return { runtime, sessionId: id, staged }
  }, [original, staged])
  const choose = (value: string): void => {
    setPicked(value)
    if (value !== base && value !== STAGED) setView('files')
  }

  const slow = useSlowRead(updating)

  /** Each path's own diff, cut once from what is compared. */
  const diffs = useMemo(() => {
    const map = new Map<string, string>()
    for (const file of fixed === null ? splitByFile(treeDiff) : fixed ?? []) {
      if (file.path) map.set(file.path, file.diff)
    }
    return map
  }, [treeDiff, fixed])
  /** Where a file of the folder groups is on the page. */
  const place = (path: string): string => fixed === null ? path : `${PATCH}${path}`

  const needle = query.trim().toLowerCase()
  const files = useMemo((): readonly GitFileStatus[] => {
    const all = fixed === undefined ? [] : fixed
      ? fixed.map(file => { const origin = movedFrom(file.diff); return { path: file.path, status: committedStatus(file.diff), staged: false, ...(origin ? { origin } : {}) } })
      // What is staged is uncommitted all the same, so the page never calls the tree clean over it (#2384).
      : staged ? (git?.files ?? []).filter(file => inView(file, true))
        : uncommitted(git?.files ?? [], read.diffState === 'read' ? path => diffs.has(path) : null)
    return all.filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle))
  }, [git, staged, needle, fixed, read.diffState, diffs])
  const groups = useMemo(() => groupByFolder(files), [files])
  const committed = useMemo(
    () => shown !== ALL ? [] : branchFiles(branch).filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [branch, shown, needle],
  )
  const [wholeOpen, setWholeOpen] = useState(asked)
  const whole = useMemo(
    () => shown !== ALL ? [] : wholeBranch(branch).filter((file) => needle.length === 0 || file.path.toLowerCase().includes(needle)),
    [branch, shown, needle],
  )
  const wholeShown = wholeOpen ? whole : []
  const committedCount = committed.length + wholeShown.length
  const noMatches = git !== null && needle.length > 0 && files.length === 0 && committed.length === 0 && whole.length === 0 && !updating

  const total = files.reduce(
    (sum, file) => {
      const count = countChanges(diffs.get(file.path) ?? '')
      return { added: sum.added + count.added, removed: sum.removed + count.removed }
    },
    { added: 0, removed: 0 },
  )

  // The same file can read differently on a turn's card, which counts only
  // that turn's edits: these counts say their own scope (UX round 12-15).
  const countTitle = shown === SINCE ? 'Each file against what it held when you sent your last message.'
    : kept ? `Each file as it was at ${writtenAt}, against what it held at ${timeOf(kept.message)}.`
    : fixed !== null ? 'Each file against the commit before this one.'
    : staged ? 'What is staged for the next commit, whichever turn or person wrote it.'
    : 'Each file against its last commit: everything it holds now, whichever turn or person wrote it. A turn’s card counts only that turn’s edits, so its figure for the same file can differ.'

  /** Puts text into the composer for the work that opened this review, and hands the window back. */
  const toComposer = (text: string): void => {
    if (!store.selectWork(returnTo)) return
    // The words are for this member, so its own message box takes them, not the Team's.
    if (member && returnTo.kind === 'room') store.openTeamMemberChat(returnTo.room, member)
    // The composer takes a hand-over only while its own pane holds the focus,
    // and a review opened from a docked panel left that panel holding it.
    store.focusView(null)
    void handOverToComposer({ text, ...(member ? { sessionKey: member } : {}) }).then(received => {
      if (!received) store.notice('warning', 'The message box did not take it — click into the conversation and try again.')
    })
  }
  /** Lines of one commit, and of an earlier answer, are numbered as they were in it, so what is said of them names it. */
  const inCommit = asCommit && fixed !== null ? ` in commit ${asCommit.slice(0, 7)}` : ''
  const version = kept ? ` as it was at ${writtenAt} (it may have changed since)` : inCommit
  const named = (quoted: string): string => version ? quoted.replace(/^[^\n]*/, first => `${first}${version}`) : quoted
  /** The hunk action: quote it into the composer. */
  const reviseHunk = (path: string, hunk: DiffHunk): void => {
    const quoted = hunk.text.length > QUOTE_CAP ? `${hunk.text.slice(0, QUOTE_CAP)}\n…` : hunk.text
    toComposer(`Please revise this hunk of ${path}${version}:\n\`\`\`diff\n${quoted}\n\`\`\`\n`)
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
    ...(wholeOpen ? whole : []).map(file => `${WHOLE}${file.path}`),
    ...groups.flatMap(group => group.files.map(file => fixed === null ? file.path : `${PATCH}${file.path}`)),
  ], [committed, whole, wholeOpen, groups, fixed])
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
  /** What came in and is left out of what is shown. */
  const came = kept ? kept.merged : shown === SINCE || (shown === ALL && sinceRead?.since === null) ? sinceRead?.merged ?? [] : []
  /** Nothing can be measured from where the conversation began: that is not a page with no changes. */
  const unmeasured = base === ALL && branch === null && parts?.rewritten === true
  const empty = shown === base && !unmeasured && !(base === ALL && branch === null && (parts?.commits.length ?? 0) > 0) && git !== null && git.files.length === 0 && branch !== undefined && !branchFailed(branch) && branchFiles(branch).length === 0 && wholeBranch(branch).length === 0
  const target = useLineNoteTarget(noteKey)
  const noteTo = target.addNote && target.sendNote && version ? { ...target,
    addNote: (quoted: string, note: string) => target.addNote!(named(quoted), note), sendNote: (quoted: string, note: string) => target.sendNote!(named(quoted), note) } : target
  const walkthroughNotes = useLineNoteTarget(ownedReview ? original : null)
  const ownerTurn = owner ? currentTurn(owner) : undefined
  const ownerQueue = original ? snapshot.queues.get(original) : undefined
  const walkthroughRefresh = walkthroughOpen ? JSON.stringify([read.sweep, git?.headSha, treeFingerprint,
    git?.files, ownerTurn?.id, ownerTurn?.status, ownerQueue?.status, ownerQueue?.messages.map(message => [message.id, message.state])]) : ''

  /** One file's card: its header, then its hunks, each with Revise. `id` is where J, K and the index find it. */
  const fileCard = (id: string, path: string, diff: string | undefined, status: GitFileStatus['status'], origin?: string,
    guided?: { readonly highlight?: WalkthroughRange; readonly reveal: number }) => {
    const hunks = splitHunks(diff ?? '')
    const count = countChanges(diff ?? '')
    const binary = isBinaryDiff(diff ?? '')
    const diffState = !guided && fromTree(id) && diff === undefined && status !== 'untracked' ? read.diffState : 'read'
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
            <Counts added={count.added} removed={count.removed} binary={binary} {...(id.startsWith(COMMITTED) || guided ? {} : { title: countTitle })} />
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
                  {!readOnly && <Button
                    variant="quiet" size="xs"
                    title="Quote this hunk into the composer as a revision request"
                    onClick={() => reviseHunk(path, hunk)}
                  >
                    Revise this hunk…
                  </Button>}
                </PatchHeader>
                <DiffView diff={hunk.text} options={false} unfolded hunkHeader={false}
                  {...(guided?.highlight ? { highlight: guided.highlight, reveal: guided.reveal } : {})}
                  {...(readOnly ? {} : { quote: { path, send: (quoted: string) => toComposer(named(quoted)), ...(guided ? walkthroughNotes : noteTo) } })} />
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
        <WaitingApproval original={original} />
        {/* The way back Escape and ⌘W take is a button at the head of the page, whatever the page holds:
            a review that is empty, clean or long is never a dead end, and the way out does not depend on
            where the keyboard is — a terminal that has the focus keeps Escape for its shell (2026-12-15). */}
        <PageOptions title="Changes" action={{ label: returnTo.kind === 'room' ? 'Back to the Team' : 'Back to the conversation', quiet: true, run: () => store.returnToWork() }}
          choices={read.gitNotInstalled || shown === null || (views.length < 2 && (git === null || (empty && !ownedReview))) ? [] : [{ id: 'view', label: 'Changes views', value: shown, mode: 'menu', items: views, change: choose }]}>
          {ownedReview && <ReviewViews value={walkthroughOpen ? 'walkthrough' : 'files'} change={next => {
            setView(next)
            if (next === 'walkthrough' && shown !== base && !staged) setPicked(base)
          }} />}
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
        ) : shown === null || (reading && fixed === null && committed.length === 0 && whole.length === 0) ? (
          <EmptyState role="status" title="Reading the working tree…" description="Its changes show here once Git has answered." />
        ) : empty ? (
          /* A clean tree while the agent works is not finished: the edits are on
             their way, and the page says so here as it does over a list (mara-41). */
          busy
            ? <EmptyState role="status" title="No changes yet" description="The agent is working. Each edit it makes shows here as it lands." />
            : <EmptyState title={noChangesTitle(branch)} description="Nothing in this folder differs from its last commit." />
        ) : (
          <PageColumns stuck aside={<>
            <ReviewFilter query={query} change={setQuery} />
            <SummaryList><SummaryItem label={inCommit ? inCommit.replace('commit ', '').trim() : git?.branch ? <>on <MiddleTruncate>{git.branch}</MiddleTruncate></> : null}>
              {/* The count is the list's: every row in the index, committed and not. It counted the
                  uncommitted files alone and said 0 files beside a list of committed ones (kenji-47). */}
              {/* A number stands only for what is read: one that is on its way was counted as none. */}
              <span title={countTitle}>
                {fixed === undefined || untold ? '' : reading && fixed === null ? committedCount > 0 ? `${committedCount} committed` : ''
                  : shown === ALL && branch === undefined ? `${files.length} uncommitted`
                  : <>{files.length + committedCount} file{files.length + committedCount === 1 ? '' : 's'}
                {committedCount > 0
                  ? ` · ${committedCount} committed, ${files.length} uncommitted`
                  : total.added + total.removed > 0 ? ` · +${total.added} −${total.removed}${fixed !== null ? '' : staged ? ' staged' : ' since the last commit'}` : ''}</>}
              </span>
            </SummaryItem></SummaryList>
            <ReviewIndex jump={jumpTo} groups={[...(committed.length > 0 ? [{
              folder: committedTitle(branch), files: committed.map(file => ({ path: `${COMMITTED}${file.path}`, name: basename(file.path), ...indexCount(file.diff) })),
            }] : []), ...(wholeShown.length > 0 ? [{
              folder: notMergedTitle(mergeOf(branch)!.into), files: wholeShown.map(file => ({ path: `${WHOLE}${file.path}`, name: basename(file.path), ...indexCount(file.diff) })),
            }] : []), ...groups.map(group => ({
              folder: group.folder, countTitle, files: group.files.map(file => ({ path: place(file.path), name: basename(file.path),
                ...indexCount(diffs.get(file.path) ?? '') })),
            }))]} />
          </>}>
            <PageStack>
              <LineNotes sessionKey={noteKey} />
              {/* A note sent from here left only a spinner in the sidebar to say the agent took it, and
                  the page gave no word that what it showed would move (blind test, 2026-12-15). While the
                  conversation works, the page says so, and reads the files again as each edit lands. */}
              {busy && (fixed === null || shown === SINCE) && <Note role="status">The agent is working. Each edit it makes shows here as it lands.</Note>}
              {/* The page says that it is a part, and the rest is one press away. */}
              {shown === SINCE && sinceRead?.since?.state !== 'mixed' && <Note action={base === ALL && <Button variant="outline" size="sm" onClick={() => choose(ALL)}>Show everything</Button>}>
                Only what is new since your last message.{fresh?.unsure ? ' Edits from before it may be among these.' : ''}
              </Note>}
              {kept && <Note action={(fresh || base === ALL) && <InlineParts>
                {fresh && <Button variant="outline" size="sm" onClick={() => choose(SINCE)}>Show what is new</Button>}
                {base === ALL && <Button variant="outline" size="sm" onClick={() => choose(ALL)}>Show everything</Button>}
              </InlineParts>}>
                {kept.diff === null ? `What was new after your message at ${sentAt(kept.message)} cannot be told apart from other work that came in here.`
                  : `What was new after your message at ${sentAt(kept.message)}, as it was when you wrote again at ${writtenAt}.${kept.unsure ? ' Edits from before it may be among these.' : ''}`}
              </Note>}
              {/* Opened before this was known: it is offered, and takes nothing from whoever reads by now. */}
              {shown === ALL && picked === null && visit.current?.late && (pending
                ? parts?.marked && <Note role="status">Reading what is new since your last message…</Note>
                : fresh && !busy && <Note action={<Button variant="outline" size="sm" onClick={() => choose(SINCE)}>Show what is new</Button>}>What is new since your last message is here now.</Note>)}
              {(shown === ALL || shown === SINCE) && !pending && sinceRead?.since?.state === 'mixed' && (
                <Note action={shown === SINCE && base === ALL && <Button variant="outline" size="sm" onClick={() => choose(ALL)}>Show everything</Button>}>What is new since your last message cannot be told apart from other work that came in here.{(parts?.commits.length ?? 0) > 0 ? ' Each commit is in the menu above.' : ''}</Note>
              )}
              {/* What came in is no answer of the agent's, so it is left out; that it came in is said, with the way there. */}
              {came.length > 0 && (
                <Note action={came.length === 1 && came[0]!.sha && <Button variant="outline" size="sm" onClick={() => choose(`${COMMIT}${came[0]!.sha}`)}>Show what came in</Button>}>
                  {shown === ALL ? `Since your last message ${cameIn(came).replace(/^Other/, 'other')}.` : `${cameIn(came)} and ${came.length > 1 ? 'are' : 'is'} not among these.`}
                  {came.every(one => !one.sha) ? ' Its commits are in History.' : came.length > 1 ? ' Each merge is in the menu above.' : ''}
                </Note>
              )}
              {/* The start is not behind HEAD any more, and nothing is measured from it. */}
              {shown === ALL && unmeasured && (
                <Note>The commit this conversation started from is not behind this branch any more, so what was committed since cannot be shown in one piece. {parts.commits.length > 0 ? 'Each commit is in the menu above.' : 'Every commit is in History.'}</Note>
              )}
              {parts?.shared && (shown === ALL || shown === SINCE || kept || (asCommit !== null && (listed || standing === 'own'))) && (
                <Note>Commits made in this folder: some may be yours or another conversation’s.</Note>
              )}
              {asCommit !== null && standing && READ_ONLY[standing] && <Note>{READ_ONLY[standing]}</Note>}
              {shown === ALL && branchFailed(branch) && (
                <Section level="heading" title={COMMITTED_TITLE}><EmptyState variant="inline" title={COMMITTED_FAILED} /></Section>
              )}
              {committed.length > 0 && (
                <Section level="heading" title={committedTitle(branch)}>
                  {committed.map((file) => fileCard(`${COMMITTED}${file.path}`, file.path, file.diff, committedStatus(file.diff)))}
                </Section>
              )}
              {/* The rest of the branch is another conversation's: it is said, and read when it is asked for. */}
              {whole.length > 0 && (
                <Section level="heading" title={`${notMergedTitle(mergeOf(branch)!.into)} · ${whole.length}`}
                  action={<Button variant="outline" size="sm" aria-expanded={wholeOpen} title="Everything a merge would bring, whoever committed it here"
                    onClick={() => setWholeOpen(open => !open)}>{wholeOpen ? 'Hide' : 'Show'}</Button>}>
                  {wholeShown.map((file) => fileCard(`${WHOLE}${file.path}`, file.path, file.diff, committedStatus(file.diff)))}
                </Section>
              )}
              {noMatches ? (
                <EmptyState variant="inline" title="No files match">
                  <Button variant="outline" size="sm" onClick={() => setQuery('')}>Clear filter</Button>
                </EmptyState>
              ) : groups.length === 0 && (needle.length === 0 || git === null) && !(shown === SINCE && sinceRead?.since?.state === 'mixed') && kept?.diff !== null && (
                <EmptyState
                  variant="inline"
                  {...(fixed === undefined || (fixed === null && reading) ? { role: 'status' as const } : {})}
                  title={fixed === undefined ? 'Reading the commit…'
                    : shown === SINCE ? 'Nothing is new since your last message now.'
                    : kept ? 'Nothing else was new then.'
                    : fixed === null && reading ? 'Reading what is not committed…'
                    : git === null && !reading ? 'This folder is not a git repository, so there is nothing to compare against.'
                    : inCommit ? patch?.failed ? 'Could not read that commit. It may have been rewritten away.' : 'This commit changes no files.'
                    : staged ? 'Nothing staged.' : 'No uncommitted changes.'}
                />
              )}
              {/* One folder and nothing beside it: the index above already names it, and the same
                  heading again over the first diff said it twice (blind test, 2026-12-15). */}
              {groups.length === 1 && committed.length === 0 && !(shown === ALL && branchFailed(branch))
                ? groups[0]!.files.map((file) => fileCard(place(file.path), file.path, diffs.get(file.path), file.status, file.origin))
                : groups.map((group) => (
                  <Section level="heading" key={group.folder || '.'} title={group.folder || 'in this folder'}>
                    {group.files.map((file) => fileCard(place(file.path), file.path, diffs.get(file.path), file.status, file.origin))}
                  </Section>
                ))}
            </PageStack>
          </PageColumns>
        )}
      </Page>
    </>
  )
}

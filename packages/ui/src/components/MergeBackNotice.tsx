import { useCallback, useEffect, useRef, useState } from 'react'
import { isBusy, subagentsOutlastTurn, type SessionKey, type WorktreeMergeAsked, type WorktreeMergeBack, type WorktreeMergeState } from '@harnessdesk/protocol'

import { ActionError, Button, ComposerNotice, DecisionNotice, Input } from '../design'
import { mergeBackCalledOffView, mergeBackMark, mergeBackMergingView, mergeBackPendingView, mergeBackShown, mergeBackStoppedView, mergeBackView, resolvePrompt, type MergeBackChoiceId, type MergeBackSight, type MergeBackView } from '../lib/merge-back'
import { readCommitted } from '../lib/branch-changes'
import { offerMergeBack, type MergeBackOffer } from '../lib/merge-back-offer'
import { indexedSessionLabel } from '../lib/sessions'
import { sanitizeText } from '../lib/sanitize'
import { useTreeRefresh } from '../lib/tree-refresh'
import { useSnapshot, useStore } from '../state/context'
import { MergeIcon } from './Icons'
import { RemoveWorktree } from './RemoveWorktree'

type Merged = Extract<WorktreeMergeBack, { kind: 'merged' }>

/** Work that a merge reported before does not account for. */
const hasWork = (state: WorktreeMergeState): boolean => state.ahead > 0 || state.uncommitted.length > 0 || state.merging

/** Answers that leave a merge that was not made as it is: they only look at something, or say how it went themselves. */
const LOOKS: ReadonlySet<MergeBackChoiceId> = new Set(['look', 'see', 'history', 'review', 'self', 'show', 'remove', 'agent', 'push'])

/**
 * Mounted with the conversation's key, so nothing read for one conversation
 * — a merge just made, a dismissal — is shown over another.
 *
 * The question over a worktree conversation whose work is not in the main
 * checkout's branch yet, asked when a turn ends: commit and merge, merge,
 * resolve a conflict, push. Every step lands as this one notice changing,
 * in the conversation that made the work, rather than in a pane the person
 * has to go and find.
 *
 * Work not committed is committed by the desk, with the merge, in the one
 * press: the files the card names under the message on it. An agent held to
 * its folder cannot write a commit, so it is not asked for one (B19).
 * Resolving a conflict needs the agent: that is queued to it as an ordinary
 * message, and the host is asked with it to merge when that turn ends, so one click
 * carries the work the whole way. The host makes that merge, never this
 * notice, which is only there while somebody looks at the conversation; how it
 * stands is in `snapshot.merges`, and is said here. A conflict never lands
 * in the main checkout: the host tries the merge first and, when it would
 * conflict, merges the other way, into this worktree, where the agent can
 * write and an abort risks nothing of the person's.
 *
 * While it is showing, it also follows the worktree the way the Changes
 * view does (`useTreeRefresh`): when the window comes back, and every few
 * seconds while it is in front. A merge concluded or aborted by hand — from
 * Changes after **Review first** or **Resolve myself**, in a terminal — has
 * no turn end to re-read on, and the notice must not go on offering steps for
 * a merge that is over (#2557).
 *
 * **No merge without its changes.** The commits a merge would take are read the
 * way Changes reads them before the button works, and before one can be asked
 * for ahead: where they cannot be, the notice says so and offers none. The host
 * holds itself to the same for the one it makes.
 *
 * It fills in `DecisionNotice` and adds nothing of its own to draw.
 */
export const MergeBackNotice = ({ sessionKey: key }: { sessionKey: SessionKey }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const session = snapshot.sessions.get(key)
  const worktree = session ? snapshot.worktrees.find((entry) => entry.managed && !entry.isMain && entry.path === session.cwd) : undefined
  const busy = session ? isBusy(session) : false
  // The turn can end with work it started still going: a test run in the background, sub-agents. Merging then
  // takes half-checked work, so neither the offer nor a merge already asked for goes ahead until that ends.
  const running = session ? subagentsOutlastTurn(session) || (snapshot.tasks.get(key) ?? []).some((task) => task.state === 'running') : false
  // Coming back to the conversation shows what the notice last said — and why
  // the last step failed — at once, while the worktree list and the read
  // catch up, rather than nothing until they do (U12).
  // Looked up on every render: the conversation itself may arrive after the
  // notice mounts, and its memory must still be found then.
  // Asked on every render of every composer, so a partial store (a test's,
  // a preview's) that keeps no such memory simply has none.
  const seen = session?.cwd ? store.mergeBackSeen?.(key) ?? null : null
  const remembered = seen && session?.cwd === seen.path ? seen : null
  // Without its project or its folder a worktree is in no list, so the conversation's own record of it says where to ask.
  const row = snapshot.history.find((entry) => entry.runtime === session?.runtime && entry.id === session?.id)
  const own = row?.worktree && row.worktree.state !== 'removed' && row.worktree.path === session?.cwd ? row.worktree.path : null
  /** The merge asked for ahead of the turn's end, as the host says it stands. */
  const asked = snapshot.merges?.get(key) ?? null
  const making = asked?.phase === 'waiting' || asked?.phase === 'merging'
  // It could not be made, or the person called it off: either way it is offered again, with why.
  const unmade = asked?.phase === 'stopped' || asked?.phase === 'off' ? asked : null
  // Whether it was on its way before the person's eyes: then why it is not made is said without a gap.
  const [stood, setStood] = useState(false)
  if (!stood && asked && (making || busy)) setStood(true)
  const path = worktree?.path ?? remembered?.path ?? own ?? asked?.path ?? null

  const [said, setState] = useState<WorktreeMergeState | null>(remembered?.state ?? null)
  const state = worktree || remembered || asked || said?.projectGone || said?.folderGone ? said : null
  /** The outcome the worktree was read after: what was read before it is out of date. */
  const [readAfter, setReadAfter] = useState<WorktreeMergeAsked | null>(null)
  const [merged, setMerged] = useState<Merged | null>(remembered?.merged ?? null)
  const [working, setWorking] = useState(false)
  const [mergingInto, setMergingInto] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(remembered?.error ?? null)
  const [removing, setRemoving] = useState(false)
  /** The commit's message as the person changed it; null while it is the one proposed. */
  const [written, setWritten] = useState<string | null>(null)
  /** The branch the person looked at last, once it was another than the conversation's own. Nothing of a branch nobody looked at is offered. */
  const [read, setRead] = useState<string | null>(remembered?.read ?? null)
  // An older conversation has no branch on record: what the notice was first read for stands in for it.
  const [first, setFirst] = useState<string | null>(remembered?.state.branch ?? null)
  if (first === null && state?.branch) setFirst(state.branch)
  const given = row?.worktree?.path === path ? row?.worktree?.branch ?? null : null
  const branches = { own: given ?? first, read: read ?? given ?? first }
  const [dismissed, setDismissed] = useState(() => remembered ? store.mergeBackDismissed(key, mergeBackMark(remembered.state)) : false)

  // A memory that turns up after mount (the conversation loaded late) still
  // fills the notice in until the first read answers.
  useEffect(() => {
    if (state !== null || remembered === null) return
    setState(remembered.state)
    setMerged(remembered.merged)
    setError(remembered.error)
    setRead(remembered.read)
    setDismissed(store.mergeBackDismissed(key, mergeBackMark(remembered.state)))
  }, [store, key, state, remembered])
  // Only a known state is remembered: a mount that has not read yet must not
  // wipe what the last one knew.
  useEffect(() => {
    if (path && state) store.rememberMergeBack(key, { path, state, merged, error, read })
  }, [store, key, path, state, merged, error, read])
  /** Whether the commits last read, those of the work named by `of`, can be opened in Changes. */
  const [seenWork, setSeenWork] = useState<{ readonly of: string; readonly shown: boolean } | null>(null)
  /** The last look at the worktree itself got no answer, so what is shown is from before. */
  const [folderSilent, setFolderSilent] = useState(false)
  const reads = useRef(0)
  const offered = useRef<MergeBackOffer | null>(null)
  useEffect(() => { offerMergeBack(key, offered.current) })
  useEffect(() => () => offerMergeBack(key, null), [key])
  /** The read a turn's end is waiting on, which a refresh must not supersede. */
  const turnRead = useRef<number | null>(null)

  const act = useCallback(async (step: () => Promise<void>): Promise<void> => {
    setWorking(true)
    setError(null)
    try {
      await step()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setWorking(false)
    }
  }, [])

  /** Whether Changes can show everything `of` would merge. A read measured from anything but that merge is not of it. */
  const readWork = useCallback(async (at: string, of: WorktreeMergeState): Promise<boolean> => {
    if (of.ahead === 0) return true
    const shown = of.tip !== null && await readCommitted(store, key, at, of.tip).then(read => read?.merge !== undefined && read.merge.into === of.base, () => false)
    setSeenWork({ of: workOf(of), shown })
    return shown
  }, [store, key])
  // Read once for each work found. One that could not be read is tried again with each look at the worktree.
  useEffect(() => {
    if (!path || !state || busy || making || state.ahead === 0 || seenWork?.of === workOf(state) && seenWork.shown) return
    void readWork(path, state)
    // `seenWork` is the answer, not a reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, state, busy, making, readWork])
  const work = state && seenWork?.of === workOf(state) ? seenWork : null
  const sight: MergeBackSight = folderSilent ? 'folder' : !state || state.ahead === 0 || work?.shown ? 'shown' : work ? 'commits' : 'reading'

  /** What the worktree says now, unless a later read has been asked for since. */
  const reread = useCallback(async (at: string): Promise<WorktreeMergeState> => {
    const read = ++reads.current
    const next = await store.mergeState(at)
    if (read === reads.current) { setState(next); setFolderSilent(false) }
    return next
  }, [store])

  /** `from` is what the notice showed when it was pressed: the merge is of that work, or none. */
  const merge = useCallback(async (at: string, from: WorktreeMergeState, commit?: { readonly files: readonly string[]; readonly message: string }): Promise<void> => {
    const base = from.base ?? ''
    setMergingInto(base)
    try {
      const outcome = await store.mergeWorktreeBack(at, base, mergeBackShown(from), commit)
      if (outcome.kind === 'merged') setMerged(outcome)
      setWritten(null)
      await reread(at)
    } catch (failure) {
      // A merge can be refused once its commit is made: the card then says what is left, with the reason under it.
      // Its project gone is a card of its own, which says all of it.
      if (!(await reread(at).catch(() => null))?.projectGone) throw failure
    } finally { setMergingInto(null) }
  }, [store, reread])

  // A read on its own, the turn not in it: what the person did by hand.
  const following = !!path && !busy && !making && !working && state !== null && !dismissed && mergeBackView(state, merged) !== null
  const { tick } = useTreeRefresh(following)
  useEffect(() => {
    if (tick === 0 || !path || busy || making || turnRead.current !== null) return
    const read = ++reads.current
    let current = true
    void store.mergeState(path).then(
      (next) => {
        if (!current || read !== reads.current) return
        setState(next)
        setFolderSilent(false)
        if (hasWork(next)) setMerged(null)
        setDismissed(store.mergeBackDismissed(key, mergeBackMark(next)))
      },
      // A failed look keeps what was said and offers no merge of it; the next one tries again.
      () => { if (current && read === reads.current) setFolderSilent(true) },
    )
    return () => {
      current = false
    }
    // Only a tick asks; the effect below reads when the path or a turn changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick])

  // Read when the conversation opens, each time a turn ends, and once the
  // host is through with a merge asked for — never while the agent is still
  // writing or the host still merges, when the answer would be out of date at once.
  useEffect(() => {
    if (!path || busy || making) return
    const read = ++reads.current
    turnRead.current = read
    const settled = (): void => {
      if (turnRead.current === read) turnRead.current = null
    }
    let current = true
    void store.mergeState(path).then(
      (next) => {
        settled()
        if (!current || read !== reads.current) return
        setState(next)
        setFolderSilent(false)
        setReadAfter(asked)
        // A merge reported earlier accounts for no work found since: the
        // notice is about that work now, not the merge before it.
        if (hasWork(next)) setMerged(null)
        setDismissed(store.mergeBackDismissed(key, mergeBackMark(next)))
      },
      () => {
        settled()
        if (!current) return
        // What was said before stays, and no merge of it is offered.
        setFolderSilent(true)
        setReadAfter(asked)
      },
    )
    return () => {
      current = false
    }
  }, [store, key, path, busy, running, making, asked])

  // The step on show, for ⌘K (`lib/merge-back-offer`): set below once there is one, and taken away otherwise.
  offered.current = null
  // An answer handed to the agent is under way, with the host's merge behind it:
  // one progress line, through the turn and until that is made —
  // never the offer from before the turn beside the commit it already made.
  if (asked?.phase === 'merging') return <MergeBackCard view={mergeBackMergingView(asked.base)} busy onChoose={() => {}} />
  if (asked?.phase === 'waiting') return <MergeBackCard view={mergeBackPendingView(asked.base, running && !busy)} onChoose={() => void store.callOffMerge(key)} />
  // Said at once and for as long as its work goes on, which is the host's to say: from the press of Continue the chat is not
  // busy until the agent begins, and on a later turn it is busy with something else.
  if (unmade?.work) return <MergeBackCard view={mergeBackCalledOffView(unmade)} onChoose={() => void store.askMergeAgain(key)} />
  if (!path) return null
  if (mergingInto !== null && !merged) return <MergeBackCard view={mergeBackMergingView(mergingInto)} busy onChoose={() => {}} />
  if (busy) return null
  // Merged while the person was elsewhere, unless there is work since.
  const done = merged ?? (asked?.phase === 'merged' && asked.merged && !(readAfter === asked && state && hasWork(state)) ? asked.merged : null)
  // What is known of the worktree is from before that. Why it was not made is the host's to say, and is said meanwhile.
  if (unmade && readAfter !== unmade) return unmade.phase === 'stopped' || stood ? <MergeBackCard view={mergeBackCalledOffView(unmade)} onChoose={() => {}} /> : null
  const name = session ? indexedSessionLabel(row ?? session, session, '') : ''
  const holds = state && mergeBackView(state, done, name, path, branches, sight)
  // One that stopped waits to be read even where nothing is left to do; the person knows of one they called off.
  const found = holds ?? (unmade?.phase === 'stopped' ? mergeBackStoppedView(unmade, state) : null)
  // Why the merge asked for did not come, with what there is to do about it. A card that says it all has none.
  const why = unmade?.reason && holds && holds.kind !== 'project-gone' && holds.kind !== 'folder-gone' ? sanitizeText(unmade.reason) : null
  // What the person called off themselves is a fact beside the offer, not an error under it.
  const view = found && why && unmade?.phase === 'off' ? { ...found, detail: found.detail ? `${why} ${found.detail}` : why } : found
  if (!view || (dismissed && !done && !unmade)) return null
  // What still runs holds back an offer nobody asked for, not the one that takes the place of a merge asked for.
  if (running && !unmade && (view.kind === 'moved' || view.kind === 'uncommitted' || view.kind === 'ready' || view.kind === 'hooks')) return null

  const choose = (id: MergeBackChoiceId): void => {
    // It is read by now; an answer that does something also takes its place.
    if (!LOOKS.has(id)) store.answerMerge(key)
    if (id === 'later' || id === 'done') {
      if (state) store.dismissMergeBack(key, mergeBackMark(state))
      setMerged(null)
      setError(null)
      setDismissed(true)
      return
    }
    if (!state) return
    const base = state.base ?? ''
    const branch = state.branch ?? ''
    switch (id) {
      case 'look':
        void act(async () => setRead((await reread(path)).branch))
        return
      case 'commit':
        if (view.files && commitMessage) void act(() => merge(path, state, { files: view.files!, message: commitMessage }))
        return
      case 'agent':
        void act(async () => {
          await store.queueAndMerge([{ type: 'text', text: resolvePrompt(base, state.conflicts) }], key, { path, base, branch })
        })
        return
      case 'see':
        store.reviewWork(key, 'commits')
        return
      case 'history':
        store.openGitHistory(path)
        return
      case 'review':
      case 'self':
        // Hooks can be changed by commits alone, and then there is nothing uncommitted to review.
        store.reviewWork(key, state.ahead > 0 && state.uncommitted.length === 0 && !state.merging ? 'commits' : 'uncommitted')
        return
      case 'merge':
        void act(() => merge(path, state))
        return
      case 'bring':
        void act(async () => {
          // Into the branch this notice read, so a worktree switched since is refused.
          await store.transport.request('git/merge', { root: path, ref: base, expectedBranch: branch })
          await reread(path)
        })
        return
      case 'abort':
        void act(async () => {
          // The merge this notice read, never a newer one started since —
          // not even the same commit merged into the same branch again (#2558).
          if (!state.mergeHead) throw new Error('No merge is underway here, so there is nothing to abort.')
          await store.abortMerge(path, { mergeHead: state.mergeHead, branch, ...(state.mergeAttempt ? { attempt: state.mergeAttempt } : {}) })
          await reread(path)
        })
        return
      case 'push':
        void act(async () => {
          if (!done) return
          // The branch the merge landed on, so a checkout switched since is refused, not pushed.
          store.resultNotice('info', (await store.transport.request('git/push', { root: done.root, branch: done.base })).summary)
          setMerged(null)
          store.answerMerge(key)
        })
        return
      case 'remove':
        setRemoving(true)
        return
      case 'show':
        void store.revealWorkspace(path)
        return
      case 'archive':
        if (session) void store.archiveSession(session.id, session.runtime, name)
        return
    }
  }

  const commitMessage = (written ?? view.commitMessage ?? '').trim()

  // After a merge the filled button is Done, which is no command to look for: ⌘K keeps the push, by name.
  const step = working ? undefined : view.choices.find((choice) => view.kind === 'merged' ? choice.id === 'push' : choice.primary && !choice.disabled)
  if (step) offered.current = { label: step.label, ...(step.title ? { title: step.title } : {}), run: () => choose(step.id) }

  return (
    <>
      <MergeBackCard view={view} busy={working} error={error ?? (unmade?.phase === 'stopped' ? why : null)} onChoose={choose} message={written} onMessage={setWritten} />
      {removing && worktree && <RemoveWorktree worktree={worktree} onClose={() => setRemoving(false)} />}
    </>
  )
}

/** The work a read of the commits is of: other commits, or another place to merge them, are another read. */
const workOf = (state: WorktreeMergeState): string => `${state.tip}|${state.baseTip}`

/**
 * The card alone, for the preview rig and the tests: one view, its answers.
 *
 * Committed work waiting to merge is the one state nobody asked about: the
 * agent committed, the turn ended. So it is not a question card but a status
 * line with the step on it — "1 commit is not in main yet." and a Merge
 * button — and a × for not now. Every other state answers something the
 * person or the merge started, and keeps the decision card.
 */
export const MergeBackCard = ({
  view,
  busy = false,
  error = null,
  onChoose,
  message = null,
  onMessage,
}: {
  view: MergeBackView
  busy?: boolean
  error?: string | null
  onChoose: (id: MergeBackChoiceId) => void
  /** The commit's message as the person changed it; null shows the one proposed. */
  message?: string | null
  onMessage?: (message: string) => void
}) => view.kind === 'ready' || view.kind === 'pending' || view.kind === 'called-off' || view.kind === 'folder-gone' ? (
  <>
    <ReadyLine view={view} busy={busy} onChoose={onChoose} />
    {error ? <ActionError>{error}</ActionError> : null}
  </>
) : (
  <DecisionNotice
    message={view.message}
    {...(view.detail ? { detail: view.detail } : {})}
    tone={view.tone}
    {...(view.tone === 'neutral' ? { mark: <MergeIcon size={14} /> } : {})}
    choices={view.files && (message ?? view.commitMessage ?? '').trim() === '' ? view.choices.map((choice) => choice.id === 'commit' ? { ...choice, disabled: true, title: 'Write a commit message first' } : choice) : view.choices}
    busy={busy}
    onChoose={(id) => onChoose(id as MergeBackChoiceId)}
    // Everything the press commits is here: each file by its whole name, and the message.
    {...(view.files ? {
      names: { label: 'Files to commit', items: view.files },
      beforeActions: <Input aria-label="Commit message" placeholder="Commit message" value={message ?? view.commitMessage ?? ''} disabled={busy} onChange={(event) => onMessage?.(event.target.value)} />,
    } : {})}
  >
    {error ? <ActionError>{error}</ActionError> : null}
  </DecisionNotice>
)

const ReadyLine = ({ view, busy, onChoose }: { view: MergeBackView; busy: boolean; onChoose: (id: MergeBackChoiceId) => void }) => {
  // While a merge is on its way the line keeps its words and drops its
  // buttons, so a second click cannot start a second merge.
  const merge = busy ? undefined : view.choices.find((choice) => choice.primary && !choice.disabled || choice.id === 'calloff')
  const see = busy ? undefined : view.choices.find((choice) => choice.id === 'see')
  // Only what comes up by itself can be put away. The line of a merge on its way stays as long as it waits.
  const offer = !busy && view.kind !== 'pending' && view.kind !== 'called-off'
  const bring = busy ? undefined : view.choices.find((choice) => choice.id === 'bring')
  return (
    <ComposerNotice
      // It comes up by itself when a turn ends; "Don't merge" and its way back each come up where the other was pressed.
      {...(busy ? {} : { request: view.message })}
      message={{
        id: 'merge-back',
        tone: view.tone,
        ...(view.tone === 'neutral' ? { mark: <MergeIcon size={14} /> } : {}),
        title: view.message,
        // The bar holds two buttons, and those are the merge and what it brings. This one stands by the words it answers.
        ...(view.detail ? { body: bring ? <>{view.detail} <Button variant="link" size="inline" onClick={() => onChoose(bring.id)}>{bring.label}</Button></> : view.detail } : {}),
        ...(merge ? { action: { label: merge.label, onSelect: () => onChoose(merge.id), ...(merge.title ? { title: merge.title } : {}) } } : {}),
      }}
      {...(see ? { secondaryAction: { label: see.label, onSelect: () => onChoose(see.id), ...(see.title ? { title: see.title } : {}) } } : {})}
      {...(offer ? { onDismiss: () => onChoose('later') } : {})}
    />
  )
}

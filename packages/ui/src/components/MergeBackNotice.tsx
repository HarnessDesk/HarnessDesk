import { useCallback, useEffect, useRef, useState } from 'react'
import { isBusy, subagentsOutlastTurn, type SessionKey, type WorktreeMergeBack, type WorktreeMergeState } from '@harnessdesk/protocol'

import { ActionError, ComposerNotice, DecisionNotice, Input } from '../design'
import { mergeBackMark, mergeBackMergingView, mergeBackPendingView, mergeBackShown, mergeBackView, resolvePrompt, type MergeBackChoiceId, type MergeBackView } from '../lib/merge-back'
import { offerMergeBack, type MergeBackOffer } from '../lib/merge-back-offer'
import { indexedSessionLabel } from '../lib/sessions'
import { useTreeRefresh } from '../lib/tree-refresh'
import { useSnapshot, useStore } from '../state/context'
import { MergeIcon } from './Icons'
import { RemoveWorktree } from './RemoveWorktree'

type Merged = Extract<WorktreeMergeBack, { kind: 'merged' }>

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
 * message and arms a merge for when that turn
 * ends, so one click carries the work the whole way. A conflict never lands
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
  // Without its project a worktree is in no list, so the conversation's own record of it says where to ask.
  const row = snapshot.history.find((entry) => entry.runtime === session?.runtime && entry.id === session?.id)
  const own = row?.worktree && row.worktree.state !== 'removed' && row.worktree.path === session?.cwd ? row.worktree.path : null
  const path = worktree?.path ?? remembered?.path ?? own

  const [said, setState] = useState<WorktreeMergeState | null>(remembered?.state ?? null)
  const state = worktree || remembered || said?.projectGone ? said : null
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
  const reads = useRef(0)
  const offered = useRef<MergeBackOffer | null>(null)
  useEffect(() => { offerMergeBack(key, offered.current) })
  useEffect(() => () => offerMergeBack(key, null), [key])
  /** The read a turn's end is waiting on, which a refresh must not supersede: it carries the armed merge. */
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

  /** What the worktree says now, unless a later read has been asked for since. */
  const reread = useCallback(async (at: string): Promise<WorktreeMergeState> => {
    const read = ++reads.current
    const next = await store.mergeState(at)
    if (read === reads.current) setState(next)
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
  const following = !!path && !busy && !working && state !== null && !dismissed && mergeBackView(state, merged) !== null
  const { tick } = useTreeRefresh(following)
  useEffect(() => {
    if (tick === 0 || !path || busy || turnRead.current !== null) return
    const read = ++reads.current
    let current = true
    void store.mergeState(path).then(
      (next) => {
        if (!current || read !== reads.current) return
        setState(next)
        if (next.ahead > 0 || next.uncommitted.length > 0 || next.merging) setMerged(null)
        setDismissed(store.mergeBackDismissed(key, mergeBackMark(next)))
      },
      // A failed look keeps what was shown; the next one tries again.
      () => {},
    )
    return () => {
      current = false
    }
    // Only a tick asks; the effect below reads when the path or a turn changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick])

  // Read when the conversation opens and each time a turn ends — never while
  // the agent is still writing, when the answer would be out of date at once.
  useEffect(() => {
    if (!path || busy) return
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
        // A merge reported earlier accounts for no work found since: the
        // notice is about that work now, not the merge before it.
        if (next.ahead > 0 || next.uncommitted.length > 0 || next.merging) setMerged(null)
        setDismissed(store.mergeBackDismissed(key, mergeBackMark(next)))
        // The answer given before the turn: merge once the agent is done —
        // from the branch it was given on into the one it was given for.
        // Either checkout switched meanwhile asks again instead.
        const armed = running ? null : store.takeMergeBack(key)
        if (armed !== null && next.base === armed.base && next.branch === armed.branch && mergeBackView(next)?.kind === 'ready') void act(() => merge(path, next))
      },
      () => {
        settled()
        // An answer armed for a turn whose end cannot be read is dropped,
        // not left to merge at the end of some later, unrelated turn.
        store.takeMergeBack(key)
        if (current) setState(null)
      },
    )
    return () => {
      current = false
    }
  }, [store, key, path, busy, running, act, merge])

  // The step on show, for ⌘K (`lib/merge-back-offer`): set below once there is one, and taken away otherwise.
  offered.current = null
  if (!path || !state) return null
  // An answer handed to the agent is under way, with a merge armed behind it:
  // one progress line, through the turn and until its end has been read —
  // never the offer from before the turn beside the commit it already made.
  const armed = store.mergeBackArmedFor(key)
  if (armed !== null && !merged) return <MergeBackCard view={mergeBackPendingView(armed, running && !busy)} busy onChoose={() => {}} />
  if (mergingInto !== null && !merged) return <MergeBackCard view={mergeBackMergingView(mergingInto)} busy onChoose={() => {}} />
  if (busy) return null
  const name = session ? indexedSessionLabel(row ?? session, session, '') : ''
  const view = mergeBackView(state, merged, name, path, branches)
  if (!view || (dismissed && !merged)) return null
  if (running && (view.kind === 'moved' || view.kind === 'uncommitted' || view.kind === 'ready' || view.kind === 'hooks')) return null

  const choose = (id: MergeBackChoiceId): void => {
    const base = state.base ?? ''
    const branch = state.branch ?? ''
    // Any other answer replaces one given before: only the one that hands the
    // agent work arms a merge, and it arms it again below.
    store.takeMergeBack(key)
    switch (id) {
      case 'look':
        void act(async () => setRead((await reread(path)).branch))
        return
      case 'commit':
        if (view.files && commitMessage) void act(() => merge(path, state, { files: view.files!, message: commitMessage }))
        return
      case 'agent':
        void act(async () => {
          if (await store.queue([{ type: 'text', text: resolvePrompt(base, state.conflicts) }], key)) store.armMergeBack(key, base, branch)
        })
        return
      case 'review':
      case 'self':
        store.openDetailsTab('changes')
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
          if (!merged) return
          // The branch the merge landed on, so a checkout switched since is refused, not pushed.
          store.resultNotice('info', (await store.transport.request('git/push', { root: merged.root, branch: merged.base })).summary)
          setMerged(null)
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
      case 'later':
      case 'done':
        store.dismissMergeBack(key, mergeBackMark(state))
        setMerged(null)
        setError(null)
        setDismissed(true)
        return
    }
  }

  const commitMessage = (written ?? view.commitMessage ?? '').trim()

  // After a merge the filled button is Done, which is no command to look for: ⌘K keeps the push, by name.
  const step = working ? undefined : view.choices.find((choice) => view.kind === 'merged' ? choice.id === 'push' : choice.primary)
  if (step) offered.current = { label: step.label, ...(step.title ? { title: step.title } : {}), run: () => choose(step.id) }

  return (
    <>
      <MergeBackCard view={view} busy={working} error={error} onChoose={choose} message={written} onMessage={setWritten} />
      {removing && worktree && <RemoveWorktree worktree={worktree} onClose={() => setRemoving(false)} />}
    </>
  )
}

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
}) => view.kind === 'ready' || view.kind === 'pending' ? (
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
  const merge = busy ? undefined : view.choices.find((choice) => choice.primary)
  const bring = busy ? undefined : view.choices.find((choice) => choice.id === 'bring')
  return (
    <ComposerNotice
      // The line nobody asked for: it comes up when a turn ends.
      {...(busy ? {} : { request: view.message })}
      message={{
        id: 'merge-back',
        tone: 'neutral',
        mark: <MergeIcon size={14} />,
        title: view.message,
        ...(view.detail ? { body: view.detail } : {}),
        ...(merge ? { action: { label: merge.label, onSelect: () => onChoose(merge.id), ...(merge.title ? { title: merge.title } : {}) } } : {}),
      }}
      {...(bring ? { secondaryAction: { label: bring.label, onSelect: () => onChoose(bring.id) } } : {})}
      {...(busy ? {} : { onDismiss: () => onChoose('later') })}
    />
  )
}

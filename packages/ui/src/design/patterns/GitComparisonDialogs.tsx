import { useEffect, useMemo, useState } from 'react'
import type { GitMergeOutcome, GitRefsSummary } from '@harnessdesk/protocol'

import { useStore } from '../../state/context'
import { shortSha } from '../../lib/git-refs'
import { useSessionBranches } from '../../lib/session-branches'
import { DiffFilesView, splitByFile } from '../../editor'
import { DiffIcon, MergeIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { NativeSelect } from '../ui/native-select'
import { Note } from './Settings'
import { ActionError } from './ActionError'
import { Dialog } from './ModalDialog'

/** Shared Git questions for the Changes pane and a recorded comparison. */
const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)

// -------------------------------------------------------------------- merge

/** The toolbar's Merge: pick what joins the current branch. */
export const MergeDialog = ({
  root,
  refs,
  preselect,
  fixedRef,
  fixedLabel,
  expectedBranch,
  beforeMerge,
  performMerge,
  onMerged,
  onDone,
  returnFocus,
}: {
  root: string
  refs: GitRefsSummary
  preselect?: string
  /** A comparison merges its recorded revision; the generic Git dialog keeps its picker. */
  fixedRef?: string
  /** What `fixedRef` is to the person, where a commit id alone would not say. */
  fixedLabel?: string
  expectedBranch?: string
  beforeMerge?: () => Promise<void>
  performMerge?: () => Promise<void>
  onMerged?: (outcome: GitMergeOutcome) => Promise<void>
  onDone: (done: boolean) => void
  returnFocus?: () => HTMLElement | null
}) => {
  const store = useStore()
  const current = refs.branch
  const choices = useMemo(() => {
    if (fixedRef) return [fixedRef]
    const locals = refs.branches.filter((branch) => !branch.current).map((branch) => branch.name)
    const remotes = refs.remotes.map((remote) => `${remote.remote}/${remote.name}`)
    const tags = refs.tags.map((tag) => tag.name)
    return [...locals, ...remotes, ...tags]
  }, [refs, fixedRef])
  // The first branch in the list is nobody's choice, and with sessions it is
  // another conversation's: preselect the one in front, or nothing (#2444).
  // In the conversation's own checkout its branch is the one merged into, so
  // the likely ask is bringing the main line in: offer that instead.
  const sessions = useSessionBranches(root)
  const mainLine = current !== null && current === sessions.focused ? choices.find((choice) => choice === 'main' || choice === 'master') : undefined
  const [ref, setRef] = useState(fixedRef ?? preselect ?? (sessions.focused && choices.includes(sessions.focused) ? sessions.focused : mainLine ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const merge = async (): Promise<void> => {
    if (!ref) return
    setBusy(true)
    setError(null)
    try {
      await beforeMerge?.()
      if (performMerge) { await performMerge(); onDone(true); return }
      const outcome = await store.transport.request('git/merge', { root, ref, ...(expectedBranch ? {expectedBranch} : {}) })
      settle(store, root, outcome)
      // Once it landed, conflicts are those of the person's own edits coming back.
      if (outcome.merged || outcome.conflicts.length === 0) await onMerged?.(outcome)
      onDone(true)
    } catch (raised) {
      setError(reason(raised))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={current ? `Merge into ${current}` : 'Merge'}
      finalFocus={returnFocus}
      icon={<MergeIcon size={16} />}
      onClose={() => onDone(false)}
      footer={
        <>
          <Button variant="default" onClick={() => void merge()} disabled={busy || !ref}>
            {busy ? 'Merging…' : 'Merge'}
          </Button>
          <Button variant="secondary" onClick={() => onDone(false)} disabled={busy}>
            Cancel
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <NativeSelect
          variant="filled" controlSize="compact"
          value={ref} disabled={busy || Boolean(fixedRef)}
          aria-label="What to merge"
          onChange={(event) => setRef(event.target.value)}
        >
          {ref === '' && <option value="" disabled>Choose what to merge…</option>}
          {choices.map((choice) => {
            const label = choice === fixedRef ? fixedLabel ?? revisionLabel(choice) : sessions.label(choice)
            // The ref goes on hover only when a conversation's title stands in for it.
            return (
              <option key={choice} value={choice} {...(label === choice ? {} : { title: choice === fixedRef ? `Commit ${choice}` : choice })}>
                {label}
              </option>
            )
          })}
        </NativeSelect>
        <Note>
          If both sides changed the same lines, the merge stops there: Changes lists the files to settle, and
          committing them finishes it.
        </Note>
        {error && (
          <ActionError>{error}</ActionError>
        )}
      </div>
    </Dialog>
  )
}

/**
 * Every outcome said once, in git's words, as a passing line: a conflict is
 * state, and the Changes surface opened for it carries that state until the
 * merge is concluded or aborted. A warning persists, so it outstayed the
 * merge over the diff and the editor (#2446).
 */
const settle = (store: ReturnType<typeof useStore>, root: string, outcome: GitMergeOutcome): void => {
  store.notice('info', outcome.summary)
  // Open, never toggle: a Changes panel already showing must stay. On the
  // folder merged in, which need not be the conversation's (#2442).
  if (outcome.conflicts.length > 0) store.openChangesFor(root)
}

// -------------------------------------------------------------- range diff

const revisionLabel = (ref: string): string => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(ref) ? shortSha(ref) : ref

/** Compare two revisions, optionally from where their histories parted. */
export const DiffRangeDialog = ({
  root,
  from,
  to,
  fromMergeBase,
  subject,
  onDone,
  returnFocus,
}: {
  root: string
  from: string
  to: string
  fromMergeBase?: boolean
  /** A named comparison subject, such as the chosen attempt. */
  subject?: string
  onDone: () => void
  returnFocus?: () => HTMLElement | null
}) => {
  const store = useStore()
  const [diff, setDiff] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void store.transport
      .request('git/diffRange', { root, from, to, ...(fromMergeBase ? { fromMergeBase } : {}) })
      .then((result) => {
        if (!cancelled) setDiff(result.diff)
      })
      .catch((raised: unknown) => {
        if (!cancelled) setError(reason(raised))
      })
    return () => {
      cancelled = true
    }
  }, [root, from, to, fromMergeBase, store])

  return (
    <Dialog
      title={`${subject ? `${subject} · ` : ''}${revisionLabel(from)} → ${revisionLabel(to)}`}
      finalFocus={returnFocus}
      icon={<DiffIcon size={16} />}
      size="xl"
      tall
      onClose={onDone}
      footer={<Button variant="default" onClick={onDone}>Close</Button>}
    >
      {error ? (
        <ActionError>{error}</ActionError>
      ) : diff === null ? (
        <Note>Reading the difference…</Note>
      ) : diff.length === 0 ? (
        <Note>The two are identical.</Note>
      ) : (
        <DiffFilesView files={splitByFile(diff)} />
      )}
    </Dialog>
  )
}


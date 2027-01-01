import { useEffect, useState } from 'react'
import { flowStepOf, type FlowExecution, type GitMergeOutcome, type GitRefsSummary, type Intent, type ReviewCandidate } from '@harnessdesk/protocol'
import { ComparisonDecision, DiffRangeDialog, MergeDialog } from '../design'
import type { ComparisonVerdictModel } from '../lib/comparison-verdict'
import { encodeComparisonMerge, type ComparisonMergeReceipt } from '../lib/comparison-merge'
import type { RunAttempt } from '../lib/run-timeline'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'

/** Presents the Run's pick using the same Git dialogs and person completion as the workbench. */
export const ComparisonActions = ({ room, root, execution, cards, verdict, choice, onKeep, onMerged }: {
  room: string
  root: string
  execution: FlowExecution
  cards: readonly Intent[]
  verdict: Extract<ComparisonVerdictModel, {kind:'picked'}>
  choice: RunAttempt
  onKeep: (card: number) => void
  onMerged: (receipt: ComparisonMergeReceipt) => void
}) => {
  const store = useStore()
  const [refs, setRefs] = useState<GitRefsSummary | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'merge' | { readonly compare: RunAttempt } | null>(null)
  const [readVersion, setReadVersion] = useState(0)
  const refresh = () => setReadVersion(value => value + 1)
  const attempts = verdict.judge.pick?.attempts ?? []
  // Every attempt but the one chosen: a race can have three or four.
  const others = attempts.filter(one => one.card !== choice.card)
  const letter = (attempt: RunAttempt) => attempt.label.replace(/^Attempt /, '')
  const label = letter(choice)
  const card = cards.find(one => one.id === verdict.next?.card)
  const step = card ? flowStepOf(card, undefined, [execution]) : null
  const canComplete = card?.state === 'open' && step?.kind === 'person' && step.outcomes.includes('merged') && execution.state === 'running'
  const unchanged = step?.unchanged
  const [candidates, setCandidates] = useState<readonly ReviewCandidate[] | null>(null)
  const [answerError, setAnswerError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const candidateFor = (attempt: RunAttempt) => candidates?.find(one => one.card === attempt.card && one.at === attempt.revision)
  const candidate = candidateFor(choice)
  const accept = canComplete && unchanged && candidate?.outcomes?.includes(unchanged)
  const canMerge = canComplete && (!unchanged || candidate?.outcomes?.includes('merged'))
  const canKeep = (attempt: RunAttempt) => Boolean(attempt.revision && (!unchanged || candidateFor(attempt)?.outcomes?.length))
  const uncommitted = (attempt: RunAttempt) => attempt.revision ? undefined : `${letter(attempt)} has no recorded commit.`
  const comparable = !verdict.accepted && (!unchanged || (candidates !== null && candidates.some(one => one.outcomes?.includes('merged'))))
  const refusal = answerError ?? (saving ? 'Saving the answer…' : accept ? undefined
    : canMerge ? !choice.revision ? 'This attempt has no recorded commit.' : readError ?? (!refs ? 'Reading the merge destination…' : undefined)
      : unchanged && canComplete ? candidates === null ? 'Checking which answer is available…' : 'This attempt is no longer available. Refresh the decision.' : undefined)
  useEffect(() => {
    if (!canComplete || !unchanged || !card) return
    let live = true
    setCandidates(null)
    setAnswerError(null)
    void store.flowReviewCandidates(execution.id, card.id).then(next => {
      if (live) setCandidates(next)
    }).catch(() => { if (live) setAnswerError('The host could not read which answer is available.') })
    return () => { live = false }
  }, [store, execution.id, card?.id, canComplete, unchanged, readVersion])
  const acceptAnswer = async () => {
    if (!card || !unchanged || !candidate || saving) return
    setSaving(true)
    try {
      await store.decideFlowReview(execution.id, card.id, candidate.id, unchanged)
    } catch (error) {
      setAnswerError(error instanceof Error ? error.message : 'The answer could not be saved.')
    } finally {
      setSaving(false)
    }
  }
  useEffect(() => {
    let live = true
    setRefs(null)
    setReadError(null)
    void store.transport.request('git/refs', {root}).then(next => {
      if (live) { setRefs(next); setReadError(next?.branch ? null : 'Choose a branch in Changes before merging.') }
    }).catch(() => { if (live) setReadError('The merge destination could not be read. Open Changes to check the repository.') })
    return () => { live = false }
  }, [store, root, readVersion])
  const merged = async (outcome: GitMergeOutcome) => {
    if (!choice.revision || !card) return
    if (!outcome.merged || outcome.merged.branch !== refs?.branch) throw new Error('The merge finished, but its commit could not be confirmed. Check Changes before recording the answer.')
    const receipt: ComparisonMergeReceipt = {version:1, run:execution.id, card:choice.card, revision:choice.revision, commit:outcome.merged.commit, branch:outcome.merged.branch, at:Date.now(),
      ...(outcome.merged.note ? {note:outcome.merged.note} : {})}
    const handoff = encodeComparisonMerge(receipt)
    await store.teamIntent(room, card.id, 'done', undefined, 'merged', handoff)
    // The window's answer can resolve after the engine rolled a failed save
    // back. Only the saved person handoff earns a completion summary.
    const saved = await store.transport.request('team/state', {room})
    const answer = saved.intents.find(one => one.id === card.id)
    if (saved.problem || answer?.state !== 'done' || answer.outcome !== 'merged' || answer.handoff !== handoff) {
      throw new Error('The merge finished, but its answer was not saved. Check the Board before recording it again.')
    }
    onMerged(receipt)
  }
  const beforeMerge = async () => {
    const now = await store.transport.request('git/refs', {root})
    if (!now?.branch || now.branch !== refs?.branch) throw new Error('The destination branch changed. Close this question and check Changes before merging.')
    const current = store.getSnapshot().teams.get(room)?.intents.find(one => one.id === card?.id)
    const run = store.getSnapshot().flowExecutions.get(execution.id)
    if (current?.state !== 'open' || run?.state !== 'running') throw new Error('This person step is no longer waiting for a merge.')
  }
  const mergeAttempt = async () => {
    if (!card || !candidate || !refs?.branch) throw new Error('The attempt or its merge destination is unavailable.')
    const fresh = (await store.flowReviewCandidates(execution.id, card.id)).find(one =>
      one.card === candidate.card && one.at === candidate.at && one.branch === candidate.branch && one.outcomes?.includes('merged'))
    if (!fresh) throw new Error('This step or its attempt changed. Reopen the question before merging.')
    await store.decideFlowReview(execution.id, card.id, fresh.id, 'merged', refs.branch, true)
  }
  const reason = verdict.reason ? <>{choice.card !== verdict.attempt.card && `${verdict.judge.kind === 'person' ? 'You' : 'Judge'} picked ${verdict.attempt.label.replace(/^Attempt /, '')}: `}“{sanitizeText(verdict.reason)}”</> : undefined
  // The two that are compared, in the order the race has them.
  const pair = dialog && dialog !== 'merge' ? attempts.filter(one => one.card === choice.card || one.card === dialog.compare.card) : []
  return <>
    <ComparisonDecision
      title={verdict.accepted ? 'Answer accepted' : accept ? 'Accept the picked answer' : verdict.judge.kind === 'person' || choice.card !== verdict.attempt.card ? `You picked ${label}` : `The judge picked ${label}`}
      reason={accept || verdict.accepted ? <>{choice.label} made no changes.{reason && <> {reason}</>}</> : reason}
      primaryLabel={accept ? 'Accept' : `Merge ${label} into ${sanitizeText(refs?.branch ?? '…')}`}
      primaryRefusal={refusal}
      primaryOpens={!accept}
      onPrimary={accept ? () => void acceptAnswer() : canMerge ? () => setDialog('merge') : undefined}
      onRefresh={canComplete ? refresh : undefined}
      refreshLabel={unchanged && !canMerge ? 'Refresh decision' : undefined}
      compare={comparable ? others.map(one => ({ label: `${label} with ${letter(one)}`, refusal: uncommitted(choice) ?? uncommitted(one), run: () => setDialog({ compare: one }) })) : []}
      keep={canComplete && !saving ? others.filter(canKeep).map(one => ({ label: `Keep ${letter(one)}`, run: () => { setAnswerError(null); onKeep(one.card) } })) : []}
    />
    {dialog === 'merge' && refs && choice.revision && <MergeDialog key={choice.revision} root={root} refs={refs} fixedRef={choice.revision} expectedBranch={refs.branch ?? undefined}
      {...(unchanged ? { performMerge: mergeAttempt } : { beforeMerge, onMerged: merged })}
      onDone={() => {setDialog(null); refresh()}} />}
    {pair[0]?.revision && pair[1]?.revision && <DiffRangeDialog root={root} from={pair[0].revision} to={pair[1].revision} onDone={() => setDialog(null)} />}
  </>
}

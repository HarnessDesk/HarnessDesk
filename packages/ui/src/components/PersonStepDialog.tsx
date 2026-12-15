import { useEffect, useRef, useState } from 'react'
import { sessionKey, type FlowStep, type GitRefsSummary, type Intent, type ReviewCandidate, type SessionId } from '@harnessdesk/protocol'
import { Button, Chip, Dialog, DiffRangeDialog, Fieldset, MergeDialog, Note, RowChoice, Rows, Text, Textarea } from '../design'
import { shortSha } from '../lib/git-refs'
import { personAnswerWords, personMergeDestination } from '../lib/person-answer'
import { stepDoor } from '../lib/needs-you'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { Markdown } from './Markdown'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'

const sameTarget = (a: ReviewCandidate['reviewTarget'], b: ReviewCandidate['reviewTarget']): boolean =>
  a === undefined && b === undefined || !!a && !!b && a.repository === b.repository && a.number === b.number &&
    a.head === b.head && a.baseRef === b.baseRef && a.baseTip === b.baseTip

/** The Board and comparison shelf open the same person-step question and write the same recorded answer. */
export const PersonStepDialog = ({ room, intent, role, mode, onClose }: {
  room: string
  intent: Intent
  role: FlowStep
  mode: 'review' | 'answer'
  onClose: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const record = isRecord(snapshot.goals.get(room))
  const team = snapshot.teams.get(room)
  const root = team?.cwd ?? team?.root
  const [refs, setRefs] = useState<GitRefsSummary | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [gitDialog, setGitDialog] = useState<'merge' | 'diff' | null>(null)
  const saving = useRef(false)
  const [feedback, setFeedback] = useState('')
  const [reviewDialog, setReviewDialog] = useState<{
    readonly run: string
    readonly mode: 'review' | 'answer'
    readonly candidates: readonly ReviewCandidate[]
    readonly selected: string | null
    readonly answer: string | null
    readonly pending: boolean
    readonly error: string | null
  }>({ mode, run: role.run ?? '', candidates: [], selected: null, answer: mode === 'review' && role.outcomes.length === 1 ? role.outcomes[0]! : null, pending: mode === 'review', error: null })
  // What is being answered: the handoff each card this one waits on left, the proposal itself on a plan's approval.
  const answering = mode === 'answer' ? (team?.intents ?? []).filter(one => intent.dependsOn.includes(one.id) && (one.handoff || one.note)) : []
  // What each answer does in this Run, as the Run inspector says it.
  const opened = mode === 'answer' ? [...snapshot.flowExecutions.values()].find(run => run.goal === room && run.rounds.some(round => round.cards.includes(intent.id))) : undefined
  const door = opened ? stepDoor(intent, opened) : null
  const effectOf = (outcome: string): string | undefined => door?.kind === 'answer' ? door.answers.find(one => one.outcome === outcome)?.effect ?? undefined : undefined
  const mergeOffered = mode === 'review' && role.outcomes.includes('merged')
  const mergeAnswer = mode === 'review' && reviewDialog.answer === 'merged'
  const selected = reviewDialog.candidates.find(one => one.id === reviewDialog.selected)
  // Read before the answer is chosen, so the choice can name where it merges.
  const destination = refs ? personMergeDestination(refs, selected?.branch ?? reviewDialog.candidates[0]?.branch) : null
  const attemptLabel = (card: number): string => {
    const execution = role.run ? snapshot.flowExecutions.get(role.run) : undefined
    const cards = execution?.rounds.find(one => one.cards.includes(card))?.cards ?? reviewDialog.candidates.map(one => one.card).sort((a, b) => a - b)
    const index = cards.indexOf(card)
    return `Attempt ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] ?? index + 1}`
  }
  useEffect(() => {
    if (!mergeOffered || !root) return
    let live = true
    void store.transport.request('git/refs', { root }).then(next => {
      if (live) { setRefs(next); setGitError(null) }
    }).catch(() => { if (live) setGitError('The merge destination could not be read. Check Changes and reopen this question.') })
    return () => { live = false }
  }, [mergeOffered, root, store])
  useEffect(() => {
    if (mode !== 'review' || !role.run) return
    let live = true
    void store.flowReviewCandidates(role.run, intent.id).then(candidates => {
      if (live) setReviewDialog(was => ({ ...was, candidates, pending: false }))
    }).catch((error: unknown) => {
      if (live) setReviewDialog(was => ({ ...was, pending: false, error: error instanceof Error && error.message ? error.message : 'The host could not load review candidates.' }))
    })
    return () => { live = false }
  }, [store, role.run, intent.id, mode])
  const confirmReview = async (merge = false): Promise<void> => {
    if (saving.current || !reviewDialog.answer || (reviewDialog.mode === 'review' && !reviewDialog.selected) || isRecord(store.getSnapshot().goals.get(room))) return
    if (mergeAnswer && !destination) return
    saving.current = true
    setReviewDialog({ ...reviewDialog, pending: true, error: null })
    try {
      if (reviewDialog.mode === 'answer') {
        if (feedback.trim()) await store.teamIntent(room, intent.id, 'done', undefined, reviewDialog.answer, feedback.trim())
        else await store.teamIntent(room, intent.id, 'done', undefined, reviewDialog.answer)
      }
      else if (mergeAnswer) {
        const candidates = await store.flowReviewCandidates(reviewDialog.run, intent.id)
        const fresh = candidates.find(one => one.card === selected?.card && one.at === selected.at && one.branch === selected.branch && sameTarget(one.reviewTarget, selected.reviewTarget))
        if (!fresh) throw new Error('This step or its attempt changed. Reopen the question before merging.')
        if (merge) await store.decideFlowReview(reviewDialog.run, intent.id, fresh.id, reviewDialog.answer, destination!.branch, true)
        else await store.decideFlowReview(reviewDialog.run, intent.id, fresh.id, reviewDialog.answer, destination!.branch)
      }
      else await store.decideFlowReview(reviewDialog.run, intent.id, reviewDialog.selected!, reviewDialog.answer)
      onClose()
    } catch (error) {
      setReviewDialog({
        ...reviewDialog,
        pending: false,
        error: error instanceof Error && error.message ? error.message : 'The host did not record this review.',
      })
      throw error
    } finally {
      saving.current = false
    }
  }

  const reviewAgain = async (): Promise<void> => {
    if (saving.current || !selected?.unreviewed || isRecord(store.getSnapshot().goals.get(room))) return
    saving.current = true
    setReviewDialog({ ...reviewDialog, pending: true, error: null })
    try {
      await store.reviewFlowAgain(reviewDialog.run, intent.id)
      onClose()
    } catch (error) {
      setReviewDialog({ ...reviewDialog, pending: false, error: error instanceof Error && error.message ? error.message : 'The host did not send this back for another review.' })
    } finally {
      saving.current = false
    }
  }

  if (gitDialog === 'merge' && root && refs && selected) return <MergeDialog
    root={root} refs={refs} fixedRef={selected.at} expectedBranch={refs.branch ?? undefined}
    performMerge={() => confirmReview(true)}
    onDone={() => setGitDialog(null)}
  />
  // The diff is read against where the attempt would land: the destination's tip.
  const landsOn = destination && !destination.checkedOut ? refs?.branches.find(one => one.name === destination.branch)?.sha ?? null : refs?.headSha ?? null
  /* Attempts that wrote an answer rather than a change: every one is the same commit, so the ids tell them apart not at
     all, and a picked one already on the destination has nothing to merge. Choosing it records the answer as it is
     (UX round 12-15, sam-46). */
  const sameCommit = reviewDialog.candidates.length > 1 && !reviewDialog.candidates.some(one => one.reviewTarget) &&
    new Set(reviewDialog.candidates.map(one => one.at)).size === 1
  const nothingToMerge = mergeAnswer && Boolean(selected) && !selected?.reviewTarget && landsOn !== null && selected?.at === landsOn
  if (gitDialog === 'diff' && root && selected && (selected.reviewTarget || landsOn)) return <DiffRangeDialog root={root} from={selected.reviewTarget?.baseTip ?? landsOn!} to={selected.at} onDone={() => setGitDialog(null)} />

  const disabled = (reviewDialog.mode === 'review' && !selected) || !reviewDialog.answer || reviewDialog.pending || record || (mergeAnswer && (!root || !destination || Boolean(gitError)))
  // A destination checked out here is merged in its working tree, behind the
  // Git merge question; a base branch that only moves forward needs no tree,
  // so approving merges it at once.
  const mergeNow = (): void => {
    if (nothingToMerge) void confirmReview().catch(() => {})
    else if (destination?.checkedOut) setGitDialog('merge')
    else void confirmReview(true).catch(() => {})
  }
  const mergeLabel = selected && nothingToMerge ? sameCommit ? `Choose ${attemptLabel(selected.card)}` : 'I merged it'
    : selected && destination ? `Merge ${attemptLabel(selected.card)} into ${destination.branch}${destination.checkedOut ? '…' : ''}` : selected ? 'Merge' : 'Choose an attempt'
  const mergeNote = gitError ?? (!root ? 'The merge destination is unavailable.' : !refs ? 'Reading the merge destination…'
    : nothingToMerge && destination ? sameCommit
      ? `${attemptLabel(selected!.card)} changed no files, so nothing merges: ${destination.branch} already has it. Choosing it records its answer.`
      // One attempt on the destination's own tip was merged outside this question: a person did it, or the branch moved to it.
      : `${destination.branch} is already at ${attemptLabel(selected!.card)}, so nothing is left to merge. This records the answer.`
    : !destination ? `${selected?.branch ?? 'The attempt'} is the branch checked out here, and there is no base branch to merge it into. Check out the branch it merges into in Changes.`
    : destination.checkedOut ? `The answer is saved only after the picked commit is verified on ${destination.branch}.`
    : `${destination.branch} moves forward to the picked attempt; ${refs.branch ?? 'this checkout'} stays checked out. The answer is saved once that is verified.`)
  return (
      <Dialog
        title={intent.title}
        description={reviewDialog.mode === 'review' ? 'Choose the attempt this step answers for.' : 'Choose the answer for this step.'}
        flush
        onClose={onClose}
        footer={(
          <>
            <Button variant="default" disabled={disabled} title={record ? RECORD_REASON : undefined} onClick={() => mergeAnswer ? mergeNow() : void confirmReview().catch(() => {})}>
              {reviewDialog.pending ? 'Saving…' : mergeAnswer ? mergeLabel : 'Record answer'}
            </Button>
            {mergeAnswer && !nothingToMerge && <Button variant="quiet" disabled={disabled} onClick={() => void confirmReview().catch(() => {})}>I merged it</Button>}
            {reviewDialog.mode === 'review' && selected?.unreviewed && (
              <Button variant="quiet" disabled={reviewDialog.pending || record} title={record ? RECORD_REASON : 'The reviewer reads the branch as it is now; this step opens again after an approval.'} onClick={() => void reviewAgain()}>Review again</Button>
            )}
            <Button variant="quiet" onClick={onClose}>Cancel</Button>
          </>
        )}
      >
        {/* A Run that ends wraps its Team, even under a person who has an attempt chosen: the answer would be added
            to a record (#1317). */}
        {record && <Note>{RECORD_REASON}</Note>}
        {reviewDialog.error && <Note tone="bad">{reviewDialog.error}</Note>}
        {mergeAnswer && <Note tone={refs && !destination && !gitError ? 'bad' : undefined}>{mergeNote}</Note>}
        {answering.map(one => (
          <Fieldset key={one.id} legend={answering.length === 1 ? 'What you are answering' : `From #${one.id}`}>
            <Markdown text={(one.handoff || one.note)!} />
          </Fieldset>
        ))}
        {reviewDialog.mode === 'review' && sameCommit && <Note>Every attempt is the same commit, so none changed a file. Choose by what each one answered.</Note>}
        {reviewDialog.mode === 'review' && (reviewDialog.pending && reviewDialog.candidates.length === 0
          ? <Note>Loading attempts…</Note>
          : reviewDialog.candidates.length === 0
            ? <Note>No attempts are available to pick yet.</Note>
            : (
              <Rows role="radiogroup" aria-label="Attempts">
                {reviewDialog.candidates.map((candidate) => {
                  const attempt = snapshot.teams.get(room)?.intents.find((one) => one.id === candidate.card)
                  const candidateHolder = candidate.holder ?? (attempt?.claim
                    ? snapshot.teams.get(room)?.nicknames?.[sessionKey(attempt.claim.runtime, attempt.claim.sessionId)] ??
                      snapshot.sessions.get(sessionKey(attempt.claim.runtime, attempt.claim.sessionId as SessionId))?.title ??
                      snapshot.runtimes.find((one) => one.id === attempt.claim?.runtime)?.presentation.name ??
                      'Unknown holder'
                    : 'No holder')
                  // What the attempt answered, which is what the person compares; the commit and branch are on hover.
                  const answered = attempt?.handoff || attempt?.note || null
                  const live = attempt?.claim ? snapshot.sessions.get(sessionKey(attempt.claim.runtime, attempt.claim.sessionId as SessionId)) : undefined
                  const model = live?.settings?.model
                    ? snapshot.models.find(one => one.id === live.settings?.model)?.displayName ?? live.settings.model
                    : null
                  const where = `${candidate.at} · ${candidate.branch ?? 'detached'}`
                  const evidenceIds = new Set(candidate.evidence)
                  const checkFacts = (snapshot.boardEvidence.get(room)?.cards.flatMap((one) => one.facts) ?? [])
                    .filter((view) => evidenceIds.has(view.record.id) && view.record.fact.kind === 'check')
                  return (
                    <RowChoice
                      key={candidate.id}
                      title={(
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate">{attemptLabel(candidate.card)} · {candidateHolder}</span>
                          {model && <Chip tone="neutral">{sanitizeText(model)}</Chip>}
                          {checkFacts.map((view) => {
                            if (view.record.fact.kind !== 'check') return null
                            const result = view.record.fact.timedOut ? 'Timed out' : view.record.fact.exit === 0 ? 'Pass' : 'Fail'
                            return <Chip key={view.record.id} tone={result === 'Pass' ? 'success' : 'danger'}>{`${view.record.fact.name}: ${result}`}</Chip>
                          })}
                        </span>
                      )}
                      desc={candidate.reviewTarget
                        ? <span>{candidate.reviewTarget.repository} #{candidate.reviewTarget.number}: head {candidate.reviewTarget.head} against {candidate.reviewTarget.baseRef} at {candidate.reviewTarget.baseTip}; not an integrated merge tree</span>
                        : answered
                          ? <>
                            <Text as="div" role="muted" lines={3} data-attempt-answer="" title={where}>{sanitizeText(answered)}</Text>
                            {/* Ids that tell attempts apart stay, after the answer; the same commit on every row tells nothing. */}
                            {!sameCommit && <Text as="div" role="meta" truncate title={where}>{shortSha(candidate.at)} · {candidate.branch ?? 'detached'}</Text>}
                          </>
                          : <span title={where}>{shortSha(candidate.at)} · {candidate.branch ?? 'detached'}</span>}
                      truncateDesc={!candidate.reviewTarget && !answered}
                      selected={reviewDialog.selected === candidate.id}
                      disabled={reviewDialog.pending}
                      onClick={() => setReviewDialog({ ...reviewDialog, selected: candidate.id, error: null })}
                    />
                  )
                })}
              </Rows>
            ))}
        {reviewDialog.mode === 'review' && selected?.unreviewed && (
          <Note tone="warn">{`The review approved ${shortSha(selected.unreviewed.approved)}, but ${selected.branch ?? 'the branch'} has moved to ${shortSha(selected.at)} since. No reviewer has read ${shortSha(selected.at)}.`}</Note>
        )}
        {selected?.reviewTarget && root && <Button variant="quiet" disabled={reviewDialog.pending} onClick={() => setGitDialog('diff')}>Compare reviewed commits</Button>}
        {mergeAnswer && selected && !selected.reviewTarget && root && landsOn && !nothingToMerge && <Button variant="quiet" disabled={reviewDialog.pending} onClick={() => setGitDialog('diff')}>Show diff</Button>}
        {(reviewDialog.mode === 'answer' || role.outcomes.length > 1) && (
          <Rows role="radiogroup" aria-label="Answer">
            {role.outcomes.map((outcome) => {
              const words = personAnswerWords(outcome, reviewDialog.mode === 'review' ? { attempt: selected ? attemptLabel(selected.card) : null, destination } : null)
              return (
              <RowChoice
                key={outcome}
                title={words.title}
                desc={words.desc ?? effectOf(outcome)}
                selected={reviewDialog.answer === outcome}
                onClick={() => setReviewDialog({ ...reviewDialog, answer: outcome, error: null })}
              />
              )
            })}
          </Rows>
        )}
        {reviewDialog.mode === 'answer' && (
          <Fieldset legend="Feedback">
            <Textarea aria-label="Feedback" value={feedback} disabled={reviewDialog.pending || record} onChange={(event) => setFeedback(event.target.value)}
              placeholder="Optional. Kept on the card with your answer; the step that follows reads it." />
          </Fieldset>
        )}
      </Dialog>
  )
}

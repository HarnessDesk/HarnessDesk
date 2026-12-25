import { useEffect, useRef, useState } from 'react'
import { landedWords, sessionKey, type FlowStep, type GitRefsSummary, type Intent, type ReviewCandidate, type SessionId } from '@harnessdesk/protocol'
import { Button, Chip, Dialog, DiffRangeDialog, Fieldset, MergeDialog, Note, RowButton, RowChoice, Rows, StateMark, Text, Textarea } from '../design'
import { shortSha } from '../lib/git-refs'
import { changeStart, personAnswerWords, personMergeDestination } from '../lib/person-answer'
import { findingState, moreLeft } from '../lib/findings'
import { stepDoor } from '../lib/needs-you'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { FindingDetail } from './FindingDetail'
import { Markdown } from './Markdown'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'
import { useFindingsLeft } from '../state/findings-left'
import type { AppStore } from '../state/store'

const sameTarget = (a: ReviewCandidate['reviewTarget'], b: ReviewCandidate['reviewTarget']): boolean =>
  a === undefined && b === undefined || !!a && !!b && a.repository === b.repository && a.number === b.number &&
    a.head === b.head && a.baseRef === b.baseRef && a.baseTip === b.baseTip

const sameCandidate = (a: ReviewCandidate, b: ReviewCandidate): boolean =>
  a.card === b.card && a.at === b.at && a.branch === b.branch && sameTarget(a.reviewTarget, b.reviewTarget)

/** One dismissed decision per window. Fresh candidate tokens are always read again. */
const rememberedAttempts = new WeakMap<AppStore, { readonly run: string; readonly card: number; readonly attempt: ReviewCandidate }>()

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
  const [gitDialog, setGitDialog] = useState<'merge' | 'diff' | 'landed' | null>(null)
  const saving = useRef(false)
  const diffButton = useRef<HTMLButtonElement>(null)
  const landedButton = useRef<HTMLButtonElement>(null)
  const mergeButton = useRef<HTMLButtonElement>(null)
  const [feedback, setFeedback] = useState('')
  // An attempt that arrived chosen stays short until it is pressed, so the answers under it are in view.
  const [readWhole, setReadWhole] = useState(false)
  const [finding, setFinding] = useState<string | null>(null)
  const [reviewDialog, setReviewDialog] = useState<{
    readonly run: string
    readonly mode: 'review' | 'answer'
    readonly candidates: readonly ReviewCandidate[]
    readonly selected: string | null
    readonly answer: string | null
    /** The person acted and the host has not answered yet: the only time the button says Saving…. */
    readonly pending: boolean
    /** The attempts are being read; the button keeps its own words, disabled (UX round 12-15, sam-50). */
    readonly loading: boolean
    readonly error: string | null
  }>({ mode, run: role.run ?? '', candidates: [], selected: null, answer: mode === 'review' && role.outcomes.length === 1 ? role.outcomes[0]! : null, pending: false, loading: mode === 'review', error: null })
  // What is being answered: the handoff each card this one waits on left, the proposal itself on a plan's approval.
  const answering = mode === 'answer' ? (team?.intents ?? []).filter(one => intent.dependsOn.includes(one.id) && (one.handoff || one.note)) : []
  // What each answer does in this Run, as the Run inspector says it.
  const opened = mode === 'answer' ? [...snapshot.flowExecutions.values()].find(run => run.goal === room && run.rounds.some(round => round.cards.includes(intent.id))) : undefined
  const door = opened ? stepDoor(intent, opened) : null
  /* What the answer leaves open. The Flow's sentence counts the findings; which they are is what the person decides on. */
  const asking = (role.run ? snapshot.flowExecutions.get(role.run) : undefined) ?? opened
  const left = useFindingsLeft(room, asking?.findings ? asking.id : null)
  // Nobody answers before they can be named; a read that failed says so and leaves the answer to the person.
  const leftUnread = left !== null && left.page === null && left.read === 'reading'
  const effectOf = (outcome: string): string | undefined => door?.kind === 'answer' ? door.answers.find(one => one.outcome === outcome)?.effect ?? undefined : undefined
  const mergeOffered = mode === 'review' && role.outcomes.includes('merged')
  const selected = reviewDialog.candidates.find(one => one.id === reviewDialog.selected)
  const outcomes = mode === 'review' && role.unchanged ? selected?.outcomes ?? role.outcomes.filter(outcome =>
      outcome === role.unchanged ? selected?.unchanged : outcome !== 'merged' || (selected && !selected.unchanged))
    : role.outcomes
  const answer = outcomes.length === 1 && role.unchanged ? outcomes[0]! : reviewDialog.answer
  const mergeAnswer = mode === 'review' && answer === 'merged'
  const acceptAnswer = role.unchanged !== undefined && answer === role.unchanged
  // The checked-out branch can itself be the attempt. Resolve the destination only against a known candidate.
  const candidate = selected ?? (reviewDialog.candidates.length === 1 ? reviewDialog.candidates[0] : undefined)
  const lands = refs && candidate ? personMergeDestination(refs, candidate.branch) : null
  // What the Team already put on that branch, as the host read it. A branch checked out since then is another question.
  const landed = lands && candidate?.landed?.branch === lands.branch ? candidate.landed : undefined
  const destination = lands && landed?.inPlace ? { ...lands, already: true as const } : lands
  const reading = reviewDialog.loading || (mergeOffered && (!role.unchanged || mergeAnswer) && Boolean(root) && !refs && !gitError)
  const attemptLabel = (card: number): string => {
    const execution = role.run ? snapshot.flowExecutions.get(role.run) : undefined
    const cards = execution?.rounds.find(one => one.cards.includes(card))?.cards ?? reviewDialog.candidates.map(one => one.card).sort((a, b) => a - b)
    const index = cards.indexOf(card)
    return `Attempt ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] ?? index + 1}`
  }
  /* The model an attempt ran on: its conversation's while that is open, else the seat the run recorded for its card. A
     finished attempt has released its claim, so reading only the live conversation named no model (UX round 12-15, sam-46). */
  const goal = snapshot.goals.get(room)
  const modelOf = (card: number, live: string | undefined): string | null => {
    const seatId = live ? null : (role.run ? snapshot.flowExecutions.get(role.run) : undefined)?.operations.find(one => one.kind === 'seat' && one.card === card)?.seat
    const record = seatId ? [...(goal?.members ?? []), ...(goal?.pastMembers ?? [])].find(one => one.id === seatId) : undefined
    const id = live ?? record?.seat.model
    if (id) return snapshot.models.find(one => one.id === id)?.displayName ?? id
    // A seat left on its agent's own model names none; what it ran on is in the label read back when it was kept.
    const ran = record?.seatLabel?.split(' · ') ?? []
    return snapshot.models.find(one => ran.includes(one.displayName))?.displayName ?? record?.seatLabel ?? null
  }
  // A holder's name tells attempts apart only when they differ; the same agent on every row is said by none of them.
  const oneHolder = new Set(reviewDialog.candidates.map(one => one.holder ?? null)).size <= 1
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
      if (!live) return
      const remembered = rememberedAttempts.get(store)
      const dismissed = remembered?.run === role.run && remembered?.card === intent.id ? remembered.attempt : undefined
      const selection = dismissed && candidates.find(candidate => sameCandidate(candidate, dismissed))
      // One attempt is no choice: it arrives chosen, and only the answer is asked for. Not when the person had chosen
      // it and it has changed since: they choose the new one themselves.
      const only = candidates.length === 1 && !dismissed ? candidates[0] : undefined
      setReviewDialog(was => ({ ...was, candidates, selected: (selection ?? candidates.find(candidate => candidate.recommended) ?? only)?.id ?? null, loading: false }))
    }).catch((error: unknown) => {
      if (live) setReviewDialog(was => ({ ...was, loading: false, error: error instanceof Error && error.message ? error.message : 'The host could not load review candidates.' }))
    })
    return () => { live = false }
  }, [store, role.run, intent.id, mode])
  const confirmReview = async (merge = false): Promise<void> => {
    if (saving.current || !answer || !outcomes.includes(answer) || (reviewDialog.mode === 'review' && !reviewDialog.selected) || isRecord(store.getSnapshot().goals.get(room))) return
    if (mergeAnswer && !destination) return
    saving.current = true
    setReviewDialog({ ...reviewDialog, pending: true, error: null })
    try {
      if (reviewDialog.mode === 'answer') {
        if (feedback.trim()) await store.teamIntent(room, intent.id, 'done', undefined, answer, feedback.trim())
        else await store.teamIntent(room, intent.id, 'done', undefined, answer)
      }
      else if (mergeAnswer) {
        const candidates = await store.flowReviewCandidates(reviewDialog.run, intent.id)
        const fresh = selected && candidates.find(one => sameCandidate(one, selected))
        if (!fresh) throw new Error('This step or its attempt changed. Reopen the question before merging.')
        if (merge) await store.decideFlowReview(reviewDialog.run, intent.id, fresh.id, answer, destination!.branch, true)
        else await store.decideFlowReview(reviewDialog.run, intent.id, fresh.id, answer, destination!.branch)
      }
      else await store.decideFlowReview(reviewDialog.run, intent.id, reviewDialog.selected!, answer)
      rememberedAttempts.delete(store)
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
      rememberedAttempts.delete(store)
      onClose()
    } catch (error) {
      setReviewDialog({ ...reviewDialog, pending: false, error: error instanceof Error && error.message ? error.message : 'The host did not send this back for another review.' })
    } finally {
      saving.current = false
    }
  }

  // The diff is read against where the attempt would land: the destination's tip.
  const landsOn = destination && !destination.checkedOut ? refs?.branches.find(one => one.name === destination.branch)?.sha ?? null : refs?.headSha ?? null
  /* Attempts that wrote an answer rather than a change: every one is the same commit, so the ids tell them apart not at
     all, and a picked one already on the destination has nothing to merge. Choosing it records the answer as it is
     (UX round 12-15, sam-46). */
  const sameCommit = reviewDialog.candidates.length > 1 && !reviewDialog.candidates.some(one => one.reviewTarget) &&
    new Set(reviewDialog.candidates.map(one => one.at)).size === 1
  const nothingToMerge = mergeAnswer && Boolean(selected) && !selected?.reviewTarget && (Boolean(destination?.already) || Boolean(landed?.whole) || (landsOn !== null && selected?.at === landsOn))
  // Made on the destination itself, a change is compared with the commit the Team began from.
  const inPlace = mergeAnswer && Boolean(destination?.already) && Boolean(selected) && !selected?.reviewTarget && !sameCommit
  const madeBy = inPlace && role.run ? snapshot.flowExecutions.get(role.run) : undefined
  const beganAt = landed ? landed.since : madeBy ? changeStart(madeBy, [...(goal?.members ?? []), ...(goal?.pastMembers ?? [])], destination?.branch ?? null) : null
  // With part of it landed, the destination's tip would leave that part out of the comparison.
  const diffBase = selected?.reviewTarget?.baseTip ?? (mergeAnswer && !nothingToMerge && !landed ? landsOn : beganAt === selected?.at ? null : beganAt)
  const showDiff = Boolean(root && selected && diffBase)
  // The card keeps the words it was made with; the heading asks what is left to answer now.
  const read = reviewDialog.candidates.length > 0 && Boolean(refs)
  const restLeft = reviewDialog.candidates.some(one => one.landed && !one.landed.whole && !one.landed.apart)
  const madeThere = Boolean(refs) && reviewDialog.candidates.some(one => one.landed?.inPlace || personMergeDestination(refs!, one.branch)?.already)
  const title = mode === 'review' && (sameCommit || role.unchanged) ? 'Choose an attempt'
    : mergeOffered ? intent.title
      .replace(/^Approve publishing the reviewed change[.!]?$/i, 'Merge the reviewed change')
      .replace(/^(Merge the (?:rest of the|reviewed|picked) change) into .+$/i, '$1')
      .replace(/^Merge the rest of the change$/, read && !restLeft ? 'Merge the reviewed change' : '$&')
      .replace(/^Approve the reviewed change$/, read && !madeThere ? 'Merge the reviewed change' : '$&')
    : intent.title

  const disabled = (reviewDialog.mode === 'review' && !selected) || !answer || !outcomes.includes(answer) || reviewDialog.pending || reviewDialog.loading || leftUnread || record || (mergeAnswer && (!root || !destination || Boolean(gitError)))
  // A destination checked out here is merged in its working tree, behind the
  // Git merge question; a base branch that only moves forward needs no tree,
  // so approving merges it at once.
  const mergeNow = (): void => {
    if (nothingToMerge) void confirmReview().catch(() => {})
    else if (destination?.checkedOut) setGitDialog('merge')
    else void confirmReview(true).catch(() => {})
  }
  const mergeLabel = selected && nothingToMerge ? sameCommit ? `Choose ${attemptLabel(selected.card)}` : destination?.already ? 'Approve' : 'I merged it'
    : selected && destination ? `Merge ${attemptLabel(selected.card)} into ${destination.branch}${destination.checkedOut ? '…' : ''}` : selected ? 'Merge' : 'Choose an attempt'
  const mergeNote = gitError ?? (!root ? 'The merge destination is unavailable.' : !refs ? 'Reading the merge destination…'
    : nothingToMerge && destination ? sameCommit
      ? `${attemptLabel(selected!.card)} changed no files, so nothing merges: ${destination.branch} already has it. Choosing it records its answer.`
      : destination.already ? `The Team worked on ${destination.branch}, so ${attemptLabel(selected!.card)} is already there and nothing is left to merge. This records the answer.${inPlace && beganAt === null ? ' The commit it began from could not be confirmed, so there is no diff here; read it in Changes.' : ''}`
      // One attempt on the destination's own tip was merged outside this question: a person did it, or the branch moved to it.
      : `${destination.branch} already has ${attemptLabel(selected!.card)}, so nothing is left to merge. This records the answer.`
    : !candidate ? 'Choose an attempt to see its merge destination.'
    : !destination ? `${candidate.branch ?? 'The attempt'} is the branch checked out here, and there is no base branch to merge it into. Check out the branch it merges into in Changes.`
    : destination.checkedOut ? `The answer is saved only after the picked commit is verified on ${destination.branch}.`
    : `${destination.branch} moves forward to the picked attempt; ${refs.branch ?? 'this checkout'} stays checked out. The answer is saved once that is verified.`)
  const landedNote = !landed || !selected || destination?.already || (landed.whole && mergeAnswer) ? null
    : landed.whole ? landedWords(landed)
    : `${landedWords(landed)} ${landed.apart ? `${attemptLabel(selected.card)} was made without it.` : 'Show diff has the whole change.'}`
  const dismiss = (): void => {
    if (selected && role.run) rememberedAttempts.set(store, { run: role.run, card: intent.id, attempt: selected })
    onClose()
  }

  return (
      <Dialog
        // The Flow's own title says merge; when no attempt changed a file, the question is only which one (sam-54).
        // It never turns on a pick: a title that changes under the choice reads as another question.
        title={title}
        description={reviewDialog.mode === 'review' ? 'Choose the attempt this step answers for.' : 'Choose the answer for this step.'}
        tall={mode === 'review'}
        onClose={dismiss}
        footerReadingOrder
        concealWhileNested
        footer={(
          <>
            {showDiff && <Button ref={diffButton} variant="secondary" disabled={reviewDialog.pending} onClick={() => setGitDialog('diff')}>
              {selected?.reviewTarget ? 'Compare reviewed commits' : 'Show diff'}
            </Button>}
            {selected && landed?.apart && <Button ref={landedButton} variant="secondary" disabled={reviewDialog.pending} onClick={() => setGitDialog('landed')}>Show {shortSha(landed.at)}</Button>}
            {reviewDialog.mode === 'review' && selected?.unreviewed && (
              <Button variant="secondary" disabled={reviewDialog.pending || record} title={record ? RECORD_REASON : 'The reviewer reads the branch as it is now; this step opens again after an approval.'} onClick={() => void reviewAgain()}>Review again</Button>
            )}
            {!reading && mergeAnswer && !nothingToMerge && <Button variant="secondary" disabled={disabled} onClick={() => void confirmReview().catch(() => {})}>I merged it</Button>}
            {!showDiff && <Button variant="secondary" onClick={dismiss}>Cancel</Button>}
            <Button ref={mergeButton} variant="default" disabled={reading || disabled} title={record ? RECORD_REASON : undefined} onClick={() => mergeAnswer ? mergeNow() : void confirmReview().catch(() => {})}>
              {reviewDialog.pending ? 'Saving…' : acceptAnswer ? 'Accept' : mergeAnswer ? mergeLabel : 'Record answer'}
            </Button>
          </>
        )}
      >
        {/* A Run that ends wraps its Team, even under a person who has an attempt chosen: the answer would be added
            to a record (#1317). */}
        {record && <Note>{RECORD_REASON}</Note>}
        {reviewDialog.error && <Note tone="bad">{reviewDialog.error}</Note>}
        {reading && <Note role="status">{reviewDialog.loading ? 'Loading attempts…' : 'Reading the merge destination…'}</Note>}
        {!reading && (mergeAnswer || landedNote) && <Note tone={mergeAnswer && refs && candidate && !destination && !gitError ? 'bad' : undefined}>{[landedNote, mergeAnswer ? mergeNote : null].filter(Boolean).join(' ')}</Note>}
        {answering.map(one => (
          <Fieldset key={one.id} legend={answering.length === 1 ? 'What you are answering' : `From #${one.id}`}>
            <Markdown text={(one.handoff || one.note)!} />
          </Fieldset>
        ))}
        {!reading && reviewDialog.mode === 'review' && sameCommit && !role.unchanged && <Note>Every attempt is the same commit, so none changed a file. Choose by what each one answered.</Note>}
        {!reading && reviewDialog.mode === 'review' && (reviewDialog.candidates.length === 0
            ? <Note>No attempts are available to pick yet.</Note>
            : (
              <Rows role="radiogroup" aria-label="Attempts">
                {reviewDialog.candidates.map((candidate, index) => {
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
                  const model = modelOf(candidate.card, live?.settings?.model ?? undefined)
                  const chosen = reviewDialog.selected === candidate.id
                  const whole = chosen && (readWhole || reviewDialog.candidates.length > 1)
                  const where = `${candidate.at} · ${candidate.branch ?? 'detached'}`
                  const evidenceIds = new Set(candidate.evidence)
                  const checkFacts = (snapshot.boardEvidence.get(room)?.cards.flatMap((one) => one.facts) ?? [])
                    .filter((view) => evidenceIds.has(view.record.id) && view.record.fact.kind === 'check')
                  return (
                    <RowChoice
                      key={candidate.id}
                      title={(
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate" title={sanitizeText(candidateHolder)}>{attemptLabel(candidate.card)} · {sanitizeText(model ?? candidateHolder)}</span>
                          {model && !oneHolder && <Chip tone="neutral">{sanitizeText(candidateHolder)}</Chip>}
                          {role.unchanged && candidate.unchanged && <Chip tone="neutral">No changes</Chip>}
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
                            {/* Enough of each answer to compare them; the chosen one whole, scrolled with the dialog. */}
                            <Text as="div" role="muted" {...(whole ? {} : { lines: 6 })} data-attempt-answer="" data-whole={whole ? '' : undefined} title={where}>{sanitizeText(answered)}</Text>
                            {/* Ids that tell attempts apart stay, after the answer; the same commit on every row tells nothing. */}
                            {!sameCommit && <Text as="div" role="meta" truncate title={where}>{shortSha(candidate.at)} · {candidate.branch ?? 'detached'}</Text>}
                          </>
                          : <span title={where}>{shortSha(candidate.at)} · {candidate.branch ?? 'detached'}</span>}
                      truncateDesc={!candidate.reviewTarget && !answered}
                      selected={chosen}
                      // One Tab stop, on the chosen attempt or else the first, focused as the list arrives; the arrows choose (mara-56).
                      tabStop={!reviewDialog.selected && index === 0}
                      autoFocus={reviewDialog.selected ? chosen : index === 0}
                      disabled={reviewDialog.pending}
                      onClick={() => {
                        setReadWhole(true)
                        setReviewDialog({ ...reviewDialog, selected: candidate.id, ...(role.unchanged ? { answer: null } : {}), error: null })
                      }}
                    />
                  )
                })}
              </Rows>
            ))}
        {reviewDialog.mode === 'review' && selected?.unreviewed && (
          <Note tone="warn">{`The review approved ${shortSha(selected.unreviewed.approved)}, but ${selected.branch ?? 'the branch'} has moved to ${shortSha(selected.at)} since. No reviewer has read ${shortSha(selected.at)}.`}</Note>
        )}
        {!reading && leftUnread && <Note role="status">Reading the findings that are still open…</Note>}
        {left?.read === 'failed' && <Note tone="warn" action={<Button variant="secondary" onClick={left.again}>Try again</Button>}>
          {left.page ? 'The findings could not be read again, so this list may be out of date.' : 'The findings that are still open could not be read.'}
        </Note>}
        {left?.page && (left.page.rows.length > 0 || left.page.problem) && (
          <Fieldset legend="Findings still open">
            {left.page.problem && <Note tone="warn">{left.page.problem}</Note>}
            {left.page.rows.length > 0 && <Rows>
              {left.page.rows.map(one => {
                const { state, word } = findingState(one)
                return <RowButton key={one.id} kind="record" title={sanitizeText(one.title.trim() || 'Untitled finding')}
                  desc={one.anchor ? sanitizeText(`${one.anchor.path}:${one.anchor.line}`) : undefined}
                  control={<StateMark state={state}>{word}</StateMark>} onClick={() => setFinding(one.id)} />
              })}
            </Rows>}
            {left.page.next && <Note>{moreLeft(left.page)}</Note>}
          </Fieldset>
        )}
        {finding && <FindingDetail goal={room} finding={finding} onClose={() => setFinding(null)} />}
        {gitDialog === 'diff' && root && selected && diffBase && <DiffRangeDialog root={root} from={diffBase} to={selected.at}
          subject={attemptLabel(selected.card)}
          onDone={() => setGitDialog(null)} returnFocus={() => diffButton.current} />}
        {gitDialog === 'landed' && root && landed && <DiffRangeDialog root={root} from={landed.since} to={landed.at}
          subject={`What is on ${landed.branch}`}
          onDone={() => setGitDialog(null)} returnFocus={() => landedButton.current} />}
        {gitDialog === 'merge' && root && refs && selected && <MergeDialog
          root={root} refs={refs} fixedRef={selected.at} fixedLabel={`${attemptLabel(selected.card)} · ${selected.at.slice(0, 7)}`} expectedBranch={refs.branch ?? undefined}
          performMerge={() => confirmReview(true)}
          onDone={() => setGitDialog(null)} returnFocus={() => mergeButton.current}
        />}
        {!reading && (role.unchanged ? outcomes.length > 1 : reviewDialog.mode === 'answer' || outcomes.length > 1) && (
          <Rows role="radiogroup" aria-label="Answer">
            {outcomes.map((outcome) => {
              const words = personAnswerWords(outcome, reviewDialog.mode === 'review' ? { attempt: selected ? attemptLabel(selected.card) : null, destination, ...(landed ? { landed } : {}) } : null)
              return (
              <RowChoice
                key={outcome}
                title={words.title}
                desc={words.desc ?? effectOf(outcome)}
                selected={answer === outcome}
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

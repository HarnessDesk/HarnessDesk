import { useEffect, useId, useMemo, useRef, useState } from 'react'

import type { GoalReceipt, GoalView, IntentState, Lane, WrapChoices, WrapPreview } from '@harnessdesk/protocol'

import { ActionError, Button, Dialog, DisclosureChevron, Field, FormStack, Input, NativeSelect, Note, Row, Rows, SectionHead, StateMark, Text, Textarea } from '../design'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { reportsOf } from '../lib/archived'
import { goalRunOf } from '../lib/goal-run'
import { ownCheckouts, recordedDraft, wrapDraft, type WrapDraft, type WrapFacts } from '../lib/wrap-draft'
import { useSnapshot, useStore } from '../state/context'
import { GoalReceipt as GoalReceiptView, keptLine } from './GoalReceipt'

export type { WrapDraft } from '../lib/wrap-draft'

type Resolution = WrapChoices['cards'][number]['resolution']
type EditedCard = { resolution: Resolution | null; reasons: Partial<Record<Resolution, string>> }
type Reviewed = WrapPreview & { choices: WrapChoices }

const needsReason = (resolution: Resolution | null, state: IntentState): boolean =>
  resolution === 'dropped' || (resolution === 'finished' && state !== 'done')

export const choicesOf = (draft: WrapDraft, intents: GoalView['board']['intents']): WrapChoices | null => {
  if (!draft.summary.trim()) return null
  const cards: WrapChoices['cards'][number][] = []
  for (const { id, state } of intents) {
    const choice = draft.cards.get(id)
    if (!choice?.resolution) return null
    const reason = needsReason(choice.resolution, state) ? choice.reason.trim() : null
    if (reason === '') return null
    cards.push({ id, resolution: choice.resolution, reason })
  }
  return { summary: draft.summary.trim(), cards }
}

/** What still keeps the receipt from being reviewed once the summary is written: a grey button names nothing. */
const missingOf = (draft: WrapDraft, intents: GoalView['board']['intents']): string | null => {
  if (!draft.summary.trim()) return null
  const numbers = (rows: typeof intents): string => rows.length > 6 ? `${rows.length} cards` : rows.map(({ id }) => `#${id}`).join(', ')
  const undecided = intents.filter(({ id }) => !draft.cards.get(id)?.resolution)
  if (undecided.length) return `Still to choose: ${numbers(undecided)}.`
  const unexplained = intents.filter(({ id, state }) => { const card = draft.cards.get(id)!; return needsReason(card.resolution, state) && !card.reason.trim() })
  return unexplained.length ? `Still needs a reason: ${numbers(unexplained)}.` : null
}

/** The one question: what goes, what stays and what is recorded. Ids, paths and evidence wait under Details. */
const WrapQuestion = ({ preview, facts, view, lanes }: { readonly preview: Reviewed; readonly facts: WrapFacts; readonly view: GoalView; readonly lanes: readonly Lane[] }) => {
  const [details, setDetails] = useState(false)
  const detailsId = useId()
  const { receipt, branchesGo, reportsGo, choices } = preview
  const unaccepted = choices.cards.some(({ id }) => !facts.cards.get(id)?.resolution)
  const dropped = choices.cards.filter(card => card.resolution === 'dropped')
  const finished = choices.cards.length - dropped.length
  const own = ownCheckouts(receipt, view.goal, lanes)
  const teamLanes = receipt.lanes.length > 0 || lanes.some(lane => lane.goal === view.goal.id)
  return (
    <FormStack>
      {unaccepted && <Note>{`${facts.interrupted ? `${facts.earlier ? 'An earlier Run' : 'The Run'} stopped short (${facts.interrupted}). ` : ''}What was not accepted is recorded as Dropped. Work that is not merged stays on its branch.`}</Note>}
      <SectionHead name="Goes" />
      <Rows>
        {branchesGo ? <Row title={branchesGo === 1 ? '1 merged branch is deleted' : `${branchesGo} merged branches are deleted`} /> : null}
        {reportsGo && <Row title={`${reportsOf(reportsGo.length)} ${reportsGo.length === 1 ? 'moves' : 'move'} to the Trash`} desc={[...new Set(reportsGo)].join(', ')} />}
        <Row title="Idle conversations are archived" desc={receipt.kept && teamLanes ? 'Their worktrees go with them, except those listed under Stays.' : undefined} />
      </Rows>
      <SectionHead name="Stays" />
      <Rows>
        {!receipt.kept ? <Row title="Branches and worktrees are left as they are" /> : <>
          {receipt.kept.map(one => <Row key={`${one.what}:${one.why}`} title={keptLine(one, receipt.members)} desc={one.todo} />)}
          {own && <Row title="A member’s own worktree follows the Archive setting" desc="Its branch stays unless that setting deletes merged ones." />}
          {!own && receipt.kept.length === 0 && <Row title="No branch or worktree is left over" />}
        </>}
      </Rows>
      {choices.cards.length > 0 && <>
        <SectionHead name="Recorded" />
        {finished > 0 && <Note>{finished === 1 ? '1 card is recorded as Finished.' : `${finished} cards are recorded as Finished.`}</Note>}
        {dropped.length > 0 && <Rows>{dropped.map(card => <Row key={card.id}
          title={`#${card.id} · ${view.board.intents.find(one => one.id === card.id)?.title ?? 'Card title not recorded'}`}
          desc={card.reason ?? undefined}
          control={<StateMark state="quiet">{facts.notKept.has(card.id) ? 'Not kept' : 'Dropped'}</StateMark>} />)}</Rows>}
      </>}
      <div>
        <Button variant="quiet" size="fold" aria-expanded={details} aria-controls={detailsId} onClick={() => setDetails(open => !open)}>
          <DisclosureChevron open={details} size="sm" />
          <Text as="span" role="muted">Details</Text>
        </Button>
      </div>
      <div id={detailsId} hidden={!details}>{details && <FormStack><GoalReceiptView receipt={receipt} root={view.goal.root} inDialog /></FormStack>}</div>
    </FormStack>
  )
}

export const GoalWrap = ({ view, onClose }: { readonly view: GoalView; readonly onClose: () => void }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  /* Nothing is answered for the person from half the facts: a done card of a Run not read yet reads as accepted, and
     an attempt whose evidence is missing reads as kept. */
  const [known, setKnown] = useState<'reading' | 'read' | 'unread'>('reading')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let gone = false
    setKnown('reading')
    // The lane list only sharpens a sentence: without it, a released lane reads as a member's own worktree.
    void Promise.all([store.loadTeamRuns(view.goal.id), store.loadBoardEvidence(view.board.id), store.loadLanePreferences().catch(() => {})]).then(
      () => { if (!gone) setKnown(store.getSnapshot().boardEvidenceFailed.has(view.board.id) ? 'unread' : 'read') },
      () => { if (!gone) setKnown('unread') })
    return () => { gone = true }
  }, [store, view.goal.id, view.board.id, reload])
  const facts = useMemo<WrapFacts>(() => {
    const read = wrapDraft(view, goalRunOf(view.goal.id, view, snapshot.flowExecutions), snapshot.boardEvidence.get(view.board.id),
      [...snapshot.flowExecutions.values()].filter(one => one.goal === view.goal.id))
    if (known !== 'unread') return read
    return { ...read, summary: '', interrupted: null, cards: new Map(view.board.intents.map(({ id }) => [id, { resolution: null, reason: '' }])) }
  }, [view, snapshot.flowExecutions, snapshot.boardEvidence, known])
  const initial = useMemo<WrapDraft>(() => known === 'unread' ? facts : recordedDraft(view, facts), [view, facts, known])
  /* A Run that ends wraps its Team too, even under a person who has the receipt open for review: wrapping a Team that
     is wrapped is not a decision left to make, so the question stays and says so (#1317). `view` is the live Goal. */
  const record = isRecord(view)
  /* "Change what is recorded": today's form, then its receipt, then the wrap. */
  const [changing, setChanging] = useState(false)
  const [edited, setDraft] = useState<{ summary: string | null; cards: ReadonlyMap<number, EditedCard> }>({ summary: null, cards: new Map() })
  /* Each default follows readable Run facts until the person edits that field. */
  const draft = useMemo<WrapDraft>(() => ({
    summary: edited.summary ?? initial.summary,
    cards: new Map([...initial.cards].map(([id, initialChoice]) => {
      const edit = edited.cards.get(id)
      if (!edit) return [id, initialChoice]
      const { resolution } = edit
      const initialReason = resolution === initialChoice.resolution ? initialChoice.reason : ''
      const reason = resolution ? edit.reasons[resolution] ?? initialReason : ''
      return [id, { resolution, reason }]
    })),
  }), [edited, initial])
  const [preview, setPreview] = useState<Reviewed | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  const choices = choicesOf(draft, view.board.intents)
  const missing = !changing || preview || record ? null : missingOf(draft, view.board.intents)

  /* The question's own reading, taken again when what it would record or the Team changes, and after a refusal. */
  const asked = known === 'read' && !changing && !record ? choicesOf(initial, view.board.intents) : null
  const askedKey = asked ? JSON.stringify([asked, view.goal.revision, view.board.updatedAt]) : null
  const [question, setQuestion] = useState<Reviewed | null>(null)
  const [unreadable, setUnreadable] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    // While this dialog's own wrap is in flight the Team changes under it: that is the question being answered.
    if (!asked || pending.current) return
    let gone = false
    setQuestion(null); setUnreadable(null)
    void store.previewGoalWrap(view.goal.id, asked).then(
      next => { if (!gone) setQuestion({ ...next, choices: asked }) },
      error => { if (!gone) setUnreadable(error instanceof Error ? error.message : 'The desk could not check what goes and what stays.') })
    return () => { gone = true }
    // `asked` is new on every render; its key says when it says something else.
  }, [askedKey, again, store, view.goal.id])

  const changeCards = (ids: readonly number[], resolution: Resolution | null, reason?: string): void => {
    setDraft(current => {
      const cards = new Map(current.cards)
      for (const id of ids) {
        const reasons = cards.get(id)?.reasons ?? {}
        cards.set(id, { resolution, reasons: resolution && reason !== undefined ? { ...reasons, [resolution]: reason } : reasons })
      }
      return { ...current, cards }
    })
    setPreview(null)
  }
  const changeCard = (id: number, resolution: Resolution | null, reason?: string): void => changeCards([id], resolution, reason)

  /* The cards the desk could not answer for, which one choice can answer together: a stopped Team leaves every one of
     its cards so. The row reads back what they share, so a card changed by itself below shows as no shared choice. */
  const undecided = view.board.intents.filter(({ id }) => !facts.cards.get(id)?.resolution)
  const shared = <T,>(values: readonly T[]): T | null => values.length > 0 && values.every(one => one === values[0]) ? values[0]! : null
  const together = shared(undecided.map(({ id }) => draft.cards.get(id)?.resolution ?? null))
  const unexplained = undecided.filter(({ state }) => needsReason(together, state))
  const togetherReason = shared(unexplained.map(({ id }) => draft.cards.get(id)?.reason ?? '')) ?? ''
  const review = async (): Promise<void> => {
    if (!choices || pending.current || record) return
    pending.current = true
    setBusy(true); setProblem(null)
    try { setPreview({ ...await store.previewGoalWrap(view.goal.id, choices), choices }) }
    catch (error) { setProblem(error instanceof Error ? error.message : 'The desk could not preview this receipt.') }
    finally { pending.current = false; setBusy(false) }
  }
  const commit = async (reviewed: Reviewed | null): Promise<void> => {
    if (!reviewed || pending.current || record) return
    pending.current = true
    setBusy(true); setProblem(null)
    try {
      await store.wrapGoal(view.goal.id, reviewed.stamp, reviewed.choices)
      onClose()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The desk did not wrap this Team.'
      setProblem(message)
      setPreview(null)
      setAgain(count => count + 1)
    } finally { pending.current = false; setBusy(false) }
  }

  /* The question's receipt, or in today's form the one just reviewed: what Wrap Team stands on. */
  const reviewed = changing ? preview : question
  /* A read that failed stands until it is tried again: a member that was still saying its last words changes nothing
     this dialog would read again for. */
  const stuck = changing ? null : known === 'unread' ? 'The desk could not read this Team’s Run and evidence. Try again, or choose what each card became under Change what is recorded.' : unreadable
  const checking = !changing && !record && (known === 'reading' || (known === 'read' && !question && !unreadable))
  const tryAgain = (): void => {
    setProblem(null); setUnreadable(null)
    if (known === 'unread') setReload(count => count + 1)
    else setAgain(count => count + 1)
  }

  const goes = [preview?.branchesGo && (preview.branchesGo === 1 ? '1 merged branch is deleted with it.' : `${preview.branchesGo} merged branches are deleted with it.`),
    preview?.reportsGo && `${reportsOf(preview.reportsGo.length)} (${[...new Set(preview.reportsGo)].join(', ')}) ${preview.reportsGo.length === 1 ? 'moves' : 'move'} to the Trash.`].filter(Boolean).join(' ')

  return (
    <Dialog
      title={preview ? 'Review receipt' : 'Wrap this Team'}
      size="lg"
      onClose={onClose}
      // Beside the button it keeps grey, not below cards that may run past the edge. And what the press takes away.
      footerAside={!changing ? <Button variant="quiet" disabled={known === 'reading' || busy || record} title={record ? RECORD_REASON : undefined}
          onClick={() => { setProblem(null); setChanging(true) }}>Change what is recorded</Button>
        : missing ? <Note role="status">{`${missing}`}</Note>
        : goes ? <Note>{`${goes}`}</Note> : null}
      footer={!changing || preview ? (
        <>
          <Button disabled={!reviewed || busy || record} title={record ? RECORD_REASON : undefined} onClick={() => void commit(reviewed)}>{busy ? 'Wrapping…' : 'Wrap Team'}</Button>
          <Button variant="secondary" disabled={busy} onClick={changing ? () => setPreview(null) : onClose}>{changing ? 'Edit' : 'Cancel'}</Button>
        </>
      ) : (
        <>
          <Button disabled={!choices || busy || record} title={record ? RECORD_REASON : undefined} onClick={() => void review()}>{busy ? 'Reading receipt…' : 'Review receipt'}</Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        </>
      )}
    >
      {/* First, because a refused wrap comes back to the top of this question. */}
      {problem && problem !== stuck ? <Note tone="bad">{problem}</Note> : null}
      {stuck ? <ActionError action={record ? undefined : { label: 'Try again', onSelect: tryAgain }}>{stuck}</ActionError> : null}
      {checking ? <Note role="status">Checking what goes and what stays…</Note> : null}
      {!changing ? (question ? <WrapQuestion preview={question} facts={facts} view={view} lanes={snapshot.lanes} /> : null)
        : preview ? <GoalReceiptView receipt={preview.receipt} root={view.goal.root} inDialog /> : (
        <FormStack>
          {known === 'unread' && <Note>The desk could not read this Team’s Run and evidence, so nothing is filled in. Choose what each card became.</Note>}
          {facts.interrupted && <Note>{`${facts.earlier ? 'An earlier Run' : 'The Run'} stopped short (${facts.interrupted}), so the cards it did not accept start as Dropped. Change what any of them became.`}</Note>}
          <Field label="What finished">
            {(control) => <Textarea {...control} aria-label="What finished" autoFocus disabled={busy} value={draft.summary} onChange={(event) => {
              const summary = event.target.value
              setDraft(current => ({ ...current, summary }))
            }} />}
          </Field>
          <Rows>
            {undecided.length > 1 && (
              <Row
                title={`Set ${undecided.length} cards at once`}
                desc={unexplained.length > 0 ? (
                  <Input aria-label={`Reason for ${unexplained.length} cards`} placeholder={together === 'dropped' ? 'Why are these cards being dropped?' : 'Why are these cards finished?'}
                    disabled={busy} value={togetherReason} onChange={(event) => changeCards(unexplained.map(({ id }) => id), together, event.target.value)} />
                ) : undefined}
                control={
                  <NativeSelect value={together ?? ''} disabled={busy} aria-label={`Disposition for ${undecided.length} cards`}
                    onChange={(event) => changeCards(undecided.map(({ id }) => id), event.target.value === '' ? null : event.target.value as Resolution)}>
                    <option value="">Choose…</option>
                    <option value="finished">Finished</option>
                    <option value="dropped">Dropped</option>
                  </NativeSelect>
                }
              />
            )}
            {view.board.intents.map((intent) => {
              const choice = draft.cards.get(intent.id)!
              const notKept = facts.notKept.has(intent.id)
              const dropped = choice.resolution === 'dropped'
              return (
                <Row
                  key={intent.id}
                  title={`#${intent.id} · ${intent.title}`}
                  desc={needsReason(choice.resolution, intent.state) ? (
                    <Input aria-label={dropped ? `Reason for ${notKept ? 'not keeping' : 'dropping'} ${intent.title}` : `Reason for marking ${intent.title} finished`}
                      placeholder={dropped ? (notKept ? 'Why was this attempt not kept?' : 'Why is this card being dropped?') : 'Why is this card finished?'}
                      disabled={busy} value={choice.reason} onChange={(event) => changeCard(intent.id, choice.resolution, event.target.value)} />
                  ) : undefined}
                  control={
                    <NativeSelect value={choice.resolution ?? ''} disabled={busy} aria-label={`Disposition for #${intent.id} · ${intent.title}`} onChange={(event) => changeCard(intent.id, event.target.value === '' ? null : event.target.value as Resolution)}>
                      <option value="">Choose…</option>
                      <option value="finished">Finished</option>
                      <option value="dropped">{notKept ? 'Not kept' : 'Dropped'}</option>
                    </NativeSelect>
                  }
                />
              )
            })}
          </Rows>
        </FormStack>
      )}
      {/* Not while this dialog's own wrap is in flight: the host says the Team is wrapped a moment before it answers,
          and that is this question being answered, not a different one. */}
      {record && !busy ? <Note>{RECORD_REASON}</Note> : null}
    </Dialog>
  )
}

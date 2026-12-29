import { useMemo, useRef, useState } from 'react'

import type { GoalReceipt, GoalView, IntentState, WrapChoices, WrapPreview } from '@harnessdesk/protocol'

import { Button, Dialog, Field, FormStack, Input, NativeSelect, Note, Row, Rows, Textarea } from '../design'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { goalRunOf } from '../lib/goal-run'
import { wrapDraft, type WrapDraft } from '../lib/wrap-draft'
import { useSnapshot, useStore } from '../state/context'
import { GoalReceipt as GoalReceiptView } from './GoalReceipt'

export type { WrapDraft } from '../lib/wrap-draft'

type Resolution = WrapChoices['cards'][number]['resolution']
type EditedCard = { resolution: Resolution | null; reasons: Partial<Record<Resolution, string>> }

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

export const GoalWrap = ({ view, onClose }: { readonly view: GoalView; readonly onClose: () => void }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const initial = useMemo(() => wrapDraft(view, goalRunOf(view.goal.id, view, snapshot.flowExecutions), snapshot.boardEvidence.get(view.board.id),
    [...snapshot.flowExecutions.values()].filter(one => one.goal === view.goal.id)), [view, snapshot.flowExecutions, snapshot.boardEvidence])
  /* A Run that ends wraps its Team too, even under a person who has the receipt open for review: wrapping a Team that
     is wrapped is not a decision left to make, so the question stays and says so (#1317). `view` is the live Goal. */
  const record = isRecord(view)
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
  const [preview, setPreview] = useState<(WrapPreview & { choices: WrapChoices }) | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  const choices = choicesOf(draft, view.board.intents)
  const missing = preview || record ? null : missingOf(draft, view.board.intents)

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
  const undecided = view.board.intents.filter(({ id }) => initial.cards.get(id)?.resolution === null)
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
  const commit = async (): Promise<void> => {
    if (!preview || pending.current || record) return
    pending.current = true
    setBusy(true); setProblem(null)
    try {
      await store.wrapGoal(view.goal.id, preview.stamp, preview.choices)
      onClose()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The desk did not wrap this Team.'
      setProblem(message)
      setPreview(null)
    } finally { pending.current = false; setBusy(false) }
  }

  return (
    <Dialog
      title={preview ? 'Review receipt' : 'Wrap this Team'}
      size="lg"
      onClose={onClose}
      // Beside the button it keeps grey, not below cards that may run past the edge. And what the press takes away.
      footerAside={missing ? <Note role="status">{`${missing}`}</Note>
        : preview?.branchesGo ? <Note>{preview.branchesGo === 1 ? '1 merged branch is deleted with it.' : `${preview.branchesGo} merged branches are deleted with it.`}</Note> : null}
      footer={preview ? (
        <>
          <Button disabled={busy || record} title={record ? RECORD_REASON : undefined} onClick={() => void commit()}>{busy ? 'Wrapping…' : 'Wrap Team'}</Button>
          <Button variant="secondary" disabled={busy} onClick={() => setPreview(null)}>Edit</Button>
        </>
      ) : (
        <>
          <Button disabled={!choices || busy || record} title={record ? RECORD_REASON : undefined} onClick={() => void review()}>{busy ? 'Reading receipt…' : 'Review receipt'}</Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        </>
      )}
    >
      {/* First, because a refused wrap comes back to the top of this question. */}
      {problem ? <Note tone="bad">{problem}</Note> : null}
      {preview ? <GoalReceiptView receipt={preview.receipt} root={view.goal.root} inDialog /> : (
        <FormStack>
          {initial.interrupted && <Note>{`${initial.earlier ? 'An earlier Run' : 'The Run'} stopped short (${initial.interrupted}), so the cards it did not accept are not marked Finished for you. Choose what each one became.`}</Note>}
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
              const notKept = initial.notKept.has(intent.id)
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

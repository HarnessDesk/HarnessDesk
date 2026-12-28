import { useState } from 'react'

import type { FindingDecisionAction, FindingRunView } from '@harnessdesk/protocol'

import { Banner, Button, Chip, DecisionCardContent, Dialog, Field, Input, MiddleTruncate, Note, Text, Textarea } from '../design'
import { CATEGORY_WORDS } from '../lib/findings'
import { sanitizeText } from '../lib/sanitize'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { useSnapshotSelector, useStore } from '../state/context'
import { Markdown } from './Markdown'

/**
 * The person's bounded controls on a stopped or stoppable run: one or more
 * further rounds, an override to merge anyway, or dropping it. Every action
 * needs a reason and the exact stamp this view was read at; a stale read (the
 * run moved on while this was open) is refused rather than silently retried.
 */

export interface FindingDecisionProps {
  readonly goal: string
  readonly view: FindingRunView
  readonly onClose: () => void
}

const OTHER_ACTIONS: readonly { readonly kind: 'merge-anyway' | 'drop'; readonly label: string; readonly tone: 'default' | 'destructive' }[] = [
  { kind: 'merge-anyway', label: 'Merge anyway', tone: 'destructive' },
  { kind: 'drop', label: 'Drop', tone: 'destructive' },
]

const MIN_ROUNDS = 1
const MAX_ROUNDS = 20

// The count is the label's own word, not a fact beside it (rule 9): one round reads as it always has.
// "from here" says a fresh authorization replaces any rounds left over from an earlier one, past this same stop.
const anotherRoundLabel = (rounds: number): string => (rounds > 1 ? `Authorise ${rounds} more rounds from here` : 'Authorise another round')

export const FindingDecision = (props: FindingDecisionProps) => props.view.pendingExceptions.length
  ? <WaitingFindings {...props} /> : <RunDecision {...props} />

const WaitingFindings = ({ goal, view, onClose }: FindingDecisionProps) => {
  const store = useStore()
  const record = useSnapshotSelector(snapshot => isRecord(snapshot.goals.get(goal)))
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const closed = view.undecidable ?? (record ? RECORD_REASON : null)
  const decide = async (id: string, back: boolean) => {
    setSaving(true)
    setError(null)
    try {
      const now = await store.decideFindingRun({
        goal, run: view.run, round: view.round, stamp: view.stamp, reason: reason.trim(),
        action: { kind: 'decide-findings', back: back ? [id] : [], dismiss: back ? [] : [id] },
      })
      if (!now.pendingExceptions.length) onClose()
      setReason('')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      void store.loadFindingRun(goal, view.run).catch(() => {})
    } finally {
      setSaving(false)
    }
  }
  const findings = view.waitingFindings ?? []
  return <Dialog title="Decide findings" onClose={onClose} size="md">
    {closed && <Banner tone="neutral" title="Nothing more is decided here">{closed}</Banner>}
    {error && <Banner tone="danger" title="This decision could not be recorded">{error}</Banner>}
    {!findings.length && <Note>{view.embargoed ? 'Wait for the review to finish.' : 'Waiting findings could not be read.'}</Note>}
    {findings.length > 0 && <Field label="Reason" optional>
      {control => <Textarea {...control} value={reason} maxLength={4096} disabled={saving || Boolean(closed)}
        onChange={event => setReason(event.target.value)} />}
    </Field>}
    {findings.map(finding => {
      const title = sanitizeText(finding.title) || 'Untitled finding'
      const file = finding.anchor ? `${sanitizeText(finding.anchor.path)}:${finding.anchor.line}` : null
      return <section key={finding.id} aria-label={title}>
        <DecisionCardContent heading={<Text role="subject">{title}</Text>} aside={<Chip tone="neutral">{CATEGORY_WORDS[finding.category] ?? sanitizeText(finding.category)}</Chip>} actions={<>
          <Button size="sm" disabled={saving || Boolean(closed)} onClick={() => void decide(finding.id, true)}>Send back to the writer</Button>
          <Button size="sm" variant="outline" disabled={saving || Boolean(closed)} onClick={() => void decide(finding.id, false)}>Not a problem</Button>
        </>}>
          {file && <Text role="meta"><MiddleTruncate>{file}</MiddleTruncate></Text>}
          <Markdown text={finding.body} />
        </DecisionCardContent>
      </section>
    })}
  </Dialog>
}

const RunDecision = ({ goal, view, onClose }: FindingDecisionProps) => {
  const store = useStore()
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState<FindingDecisionAction['kind'] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rounds, setRounds] = useState(MIN_ROUNDS)

  // Merge anyway needs a pull request the desk bound, whatever posting is set to; the reason is the desk's own.
  const mergeRefusal = view.boundPr ? null : (view.unbound ?? 'Publish a pull request before merging here.')
  // A Goal no longer open takes no decision: every action is greyed, with this reason. The run this was opened on
  // says so for a Goal that had wrapped by then; the Team itself says so for one that wraps while this is open — a Run
  // that ends wraps its Team, under whoever is deciding it (#1317).
  const record = useSnapshotSelector((snapshot) => isRecord(snapshot.goals.get(goal)))
  const closed = view.undecidable ?? (record ? RECORD_REASON : null)

  const decide = async (kind: FindingDecisionAction['kind'], action: FindingDecisionAction): Promise<void> => {
    const trimmed = reason.trim()
    if (trimmed === '') { setError('Say why.'); return }
    if (pending || closed) return
    setPending(kind)
    setError(null)
    try {
      await store.decideFindingRun({
        goal, run: view.run, round: view.round, stamp: view.stamp,
        action, reason: trimmed,
      })
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setPending(null)
    }
  }

  const act = (kind: 'merge-anyway' | 'drop'): Promise<void> => decide(kind, { kind })
  // A count past one only ever means anything at a round-ceiling stop (the server refuses it on any other), and the
  // field is not even shown otherwise — so `rounds` is never sent outside that case, and never at the smallest step.
  const authoriseRounds = (): Promise<void> =>
    decide('another-round', view.ceilingStop && rounds > 1 ? { kind: 'another-round', rounds } : { kind: 'another-round' })

  return (
    <Dialog title="Decide this run" onClose={onClose} size="md">
      <div className="flex flex-col gap-3">
        {view.reason && <Text as="p" role="prose">{view.reason}</Text>}
        <label className="flex flex-col gap-1.5">
          <Text role="meta">Reason</Text>
          <Textarea
            aria-label="Reason"
            value={reason}
            disabled={pending !== null}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Say why you are deciding this now."
          />
        </label>
        {error && <Banner tone="danger" title="This decision could not be recorded">{error}</Banner>}
        {closed && <Banner tone="neutral" title="Nothing more is decided here">{closed}</Banner>}
        {!closed && mergeRefusal && <Note>{`${mergeRefusal} You can still continue or Drop.`}</Note>}
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="default"
              disabled={pending !== null || closed !== null}
              title={closed ?? undefined}
              onClick={() => void authoriseRounds()}
            >
              {pending === 'another-round' ? 'Working…' : anotherRoundLabel(view.ceilingStop ? rounds : MIN_ROUNDS)}
            </Button>
            {/* Only a round-ceiling stop may be answered with more than one round; every other stop keeps the single button. */}
            {view.ceilingStop && (
              <Input
                type="number"
                controlSize="compact"
                className="w-16"
                aria-label="Number of rounds to authorise"
                min={MIN_ROUNDS}
                max={MAX_ROUNDS}
                value={rounds}
                disabled={pending !== null || closed !== null}
                onChange={(event) => {
                  const parsed = Math.trunc(Number(event.target.value))
                  setRounds(Number.isFinite(parsed) ? Math.min(MAX_ROUNDS, Math.max(MIN_ROUNDS, parsed)) : MIN_ROUNDS)
                }}
              />
            )}
          </div>
          {OTHER_ACTIONS.map((action) => (
            <Button
              key={action.kind}
              type="button"
              variant={action.tone === 'destructive' ? 'destructive' : 'default'}
              disabled={pending !== null || closed !== null || (action.kind === 'merge-anyway' && mergeRefusal !== null)}
              title={closed ?? (action.kind === 'merge-anyway' ? mergeRefusal ?? undefined : undefined)}
              onClick={() => void act(action.kind)}
            >
              {pending === action.kind ? 'Working…' : action.label}
            </Button>
          ))}
        </div>
      </div>
    </Dialog>
  )
}

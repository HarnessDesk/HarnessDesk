import { useEffect, useRef, useState } from 'react'

import type { FindingDetailPage, FindingOrigin, FindingRecord, FindingRunView, FindingView } from '@harnessdesk/protocol'

import { Banner, Button, Chip, CodeText, Dialog, Fieldset, KeyValue, KeyValueRow, Note, Text, Textarea } from '../design'
import { openExternal } from '../lib/desktop'
import { acceptedFindingEvidence, blockingWords, postWords } from '../lib/findings'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { roundWords } from '../lib/team-run-facts'
import { useSnapshotSelector, useStore } from '../state/context'
import { Markdown } from './Markdown'
import { SeatRecordView } from './SeatRecordBlock'

/**
 * One finding's full history: the historical raise first — title, category,
 * weight, where it was raised and, if any, the changed line it anchors to —
 * then every later event in the order the ledger recorded them, then where it
 * was posted. Loaded explicitly (`readFinding`) rather than during render,
 * and never sends a message or touches an embargo: this is a read.
 */

const CATEGORY_WORDS: Readonly<Record<string, string>> = { ordinary: 'Ordinary', regression: 'Regression', security: 'Security' }

/** Who did this, in the reader's own words — never a raw Seat id standing in for a name. */
const actorWords = (record: FindingRecord, origin: FindingOrigin): string => {
  const event = record.finding.event
  if (record.seat === null) return event.kind === 'verdict' && event.by === 'person' ? 'A person' : 'The host'
  return record.seat === origin.seat ? 'The raising Agent' : 'A later reviewing Agent'
}

const eventSentence = (record: FindingRecord, origin: FindingOrigin): string => {
  const who = actorWords(record, origin)
  const event = record.finding.event
  switch (event.kind) {
    case 'repair':
      return `${who} claimed a repair, at revision ${record.fact.at.slice(0, 12)}`
    case 'verdict':
      return event.state === 'open'
        ? `${who} recorded this as still open`
        : event.state === 'repaired'
          ? `${who} confirmed the repair`
          : `${who} confirmed it withdrawn`
    case 'carry':
      return `Carried from ${event.from} into ${event.to}`
    case 'post':
      return `Posted as a ${postWords(event.location)}`
    default:
      return ''
  }
}

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly page: FindingDetailPage }

export const FindingDetail = ({
  goal,
  finding,
  onClose,
  decide,
  verdictAfterRun = false,
}: {
  readonly goal: string
  readonly finding: string
  readonly onClose: () => void
  /** The run a person may decide this finding against, as they last read it; absent where no decision is offered. */
  readonly decide?: FindingRunView
  /**
   * Whether a person's verdict may still be recorded against `decide` once
   * that run itself has stopped or settled — true while its Goal is open,
   * since a finding outlives the run that raised it (#890). The host refuses
   * once the Goal is closed, whatever this says.
   */
  readonly verdictAfterRun?: boolean
}) => {
  const store = useStore()
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [more, setMore] = useState(false)
  const [generation, setGeneration] = useState(0)
  const readEpoch = useRef(0)
  // The dialog owns an explicit history read, independently of the list's
  // cache. Honour an accepted comparison even when this dialog was already
  // open, without rereading (and resetting history paging) on routine pushes.
  const selection = useSnapshotSelector(snapshot => JSON.stringify([...snapshot.flowExecutions.values()]
    .filter(run => run.goal === goal)
    .map(run => [run.id, acceptedFindingEvidence(run)] as const)
    .filter(([, evidence]) => evidence !== '[]')
    .sort(([left], [right]) => left.localeCompare(right))))
  /* The round it was raised in, counted as the Run card, Recent activity and the Findings summary count it: the
     origin records the engine round, which a write-and-review Flow takes two of per review round (S15/S17). */
  const executions = useSnapshotSelector(snapshot => snapshot.flowExecutions)
  const raisedIn = (() => {
    if (read.kind !== 'ready') return null
    const origin = read.page.finding.origin
    const run = executions.get(origin.run)
    return run?.document && run.rounds ? roundWords(run, origin.round) : `Round ${origin.round}`
  })()
  /**
   * A person's still-unsent reason for "Decide it yourself" (#1089), held
   * here rather than beside the decision. The decision is only offered
   * while `decide` is truthy (`usePersonVerdict` below); nothing
   * observed in the real store ever makes an already-loaded `decide` blink
   * false and back — `flowExecutions` and `findingRuns` are only ever added
   * to, and a live push keeps a Goal's cached run views in place while it
   * refetches (#1090's review). Keeping the draft here anyway is defensive:
   * `FindingDetail` itself does not remount for as long as this exact
   * finding's dialog stays open (see `key={finding}` below), so a reason
   * cannot be lost to a remount of the decision from any cause this file does
   * not yet know about, and it can never survive onto a different finding.
   */
  const [why, setWhy] = useState('')
  // Cleared the moment this instance is asked to show a different finding,
  // even if its caller never unmounts it first — a reason typed for one
  // finding must never reach another's `finding/decide`.
  useEffect(() => { setWhy('') }, [goal, finding])

  useEffect(() => {
    let live = true
    readEpoch.current += 1
    setMore(false)
    setRead({ kind: 'loading' })
    store.readFinding(goal, finding).then(
      (page) => { if (live) setRead({ kind: 'ready', page }) },
      (error: unknown) => { if (live) setRead({ kind: 'error', message: error instanceof Error ? error.message : String(error) }) },
    )
    return () => { live = false; readEpoch.current += 1 }
  }, [store, goal, finding, generation, selection])

  const loadMore = async (): Promise<void> => {
    if (read.kind !== 'ready' || !read.page.next || more) return
    const epoch = readEpoch.current
    setMore(true)
    try {
      const next = await store.readFinding(goal, finding, read.page.next)
      if (epoch !== readEpoch.current) return
      setRead((was) => was.kind === 'ready'
        ? { kind: 'ready', page: { ...next, records: [...was.page.records, ...next.records] } }
        : was)
    } catch (error) {
      if (epoch === readEpoch.current) setRead({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (epoch === readEpoch.current) setMore(false)
    }
  }

  const title = read.kind === 'ready' ? (read.page.finding.title.trim() || read.page.finding.id) : 'Finding'
  const verdict = usePersonVerdict({
    goal, view: read.kind === 'ready' ? read.page.finding : null, run: decide ?? null, afterRun: verdictAfterRun, why,
    onDecided: () => { setWhy(''); setGeneration((one) => one + 1) },
  })

  return (
    // Keyed by `finding`: a defensive floor under the lifted `why` state above — a
    // draft can never survive a swap to a different finding's dialog, whatever else changes.
    <Dialog key={finding} title={title} onClose={onClose} size="lg" tall
      // The decision stays in reach in the footer, however long the history above it runs.
      footer={verdict && (verdict.repaired ? <>
        <Button variant="default" disabled={verdict.blocked} title={verdict.refusal ?? undefined} onClick={() => void verdict.choose('Accept the repair', 'repaired')}>{verdict.pending === 'Accept the repair' ? 'Working…' : 'Accept the repair'}</Button>
        <Button variant="secondary" disabled={verdict.blocked} title={verdict.refusal ?? undefined} onClick={() => void verdict.choose('Reject the repair', 'open')}>{verdict.pending === 'Reject the repair' ? 'Working…' : 'Reject the repair'}</Button>
        <Button variant="secondary" disabled={verdict.blocked} title={verdict.refusal ?? undefined} onClick={() => void verdict.choose('Withdraw it', 'withdrawn')}>{verdict.pending === 'Withdraw it' ? 'Working…' : 'Withdraw it'}</Button>
      </> : (
        <Button variant="default" disabled={verdict.blocked} title={verdict.refusal ?? undefined} onClick={() => void verdict.choose('Withdraw it', 'withdrawn')}>{verdict.pending === 'Withdraw it' ? 'Working…' : 'Withdraw it'}</Button>
      ))}>
      {read.kind === 'loading' && <Text role="muted">Reading this finding…</Text>}
      {read.kind === 'error' && <Banner tone="danger" title="This finding could not be read">{read.message}</Banner>}
      {read.kind === 'ready' && (() => {
        const { finding: view, records, seat, problem } = read.page
        const later = records.filter((record) => record.finding.event.kind !== 'raise')
        /* The dialog's own stack spaces these; each later part of the history
           is one of its named groups, the way a form's are. */
        return (
          <>
            {problem && <Banner tone="warning" title="This history cannot be shown as complete">{problem}</Banner>}
            {view.inactiveReason && <Text role="muted">{view.inactiveReason}</Text>}
            <Markdown text={view.body} />
            {verdict && <VerdictFields verdict={verdict} why={why} setWhy={setWhy} />}
            <KeyValue>
              <KeyValueRow label="Id"><CodeText>{view.id}</CodeText></KeyValueRow>
              <KeyValueRow label="Category">{CATEGORY_WORDS[view.category] ?? view.category}</KeyValueRow>
              <KeyValueRow label="Weight"><Chip tone={(view.activeBlocking ?? view.blocking) ? 'warning' : 'neutral'}>{blockingWords(view)}</Chip></KeyValueRow>
              <KeyValueRow label="Raised">{`${raisedIn ?? `Round ${view.origin.round}`}, at ${view.origin.at.slice(0, 12)}`}</KeyValueRow>
              {view.restored && <KeyValueRow label="History">From a backup — history here, not live clearance.</KeyValueRow>}
              {view.anchor && (
                <KeyValueRow label="Location" kind="path">{`${view.anchor.path}:${view.anchor.line}`}</KeyValueRow>
              )}
            </KeyValue>
            {/* Only once there is a later event, or more of them to read: a named
                group with nothing under it reads as a history that failed to load. */}
            {(later.length > 0 || read.page.next) && (
              <Fieldset legend="History">
                {later.map((record) => (
                  <div key={record.id} className="flex flex-col gap-1">
                    <Text role="meta">{eventSentence(record, view.origin)}</Text>
                    {(record.finding.event.kind === 'repair' || record.finding.event.kind === 'verdict') && record.finding.event.note && (
                      <Markdown text={record.finding.event.note} />
                    )}
                  </div>
                ))}
                {read.page.next && (
                  <Button variant="ghost" size="sm" className="justify-self-start" disabled={more} onClick={() => void loadMore()}>
                    {more ? 'Loading…' : 'Show more history'}
                  </Button>
                )}
              </Fieldset>
            )}
            <Fieldset legend="Where it was posted">
              {view.posted.length === 0 ? (
                <Text role="muted">Not published yet</Text>
              ) : (
                view.posted.map((post) => (
                  post.url.startsWith('https://') ? (
                    <Button key={post.operation} variant="link" size="inline" className="justify-self-start" onClick={() => openExternal(post.url)}>
                      {postWords(post)}
                    </Button>
                  ) : (
                    <Text key={post.operation} role="muted">{`${postWords(post)} (its address could not be verified)`}</Text>
                  )
                ))
              )}
            </Fieldset>
            <Fieldset legend="Raised by">
              {seat ? <SeatRecordView seat={seat} presentation="content" /> : <Text role="muted">This Seat is unavailable.</Text>}
            </Fieldset>
          </>
        )
      })()}
    </Dialog>
  )
}

/**
 * A person's own verdict on a finding (`adjudicate`): the same lifecycle
 * event a raising Agent's later review records, by a person, with a reason.
 * Offered only on an unresolved finding; a repair is accepted or rejected
 * only once one has been claimed. Bound to the run view the person read, so
 * a run that moved on refuses it rather than applying it to something else.
 */
interface Verdict {
  readonly refusal: string | null
  readonly pending: string | null
  readonly error: string | null
  /** A repair has been claimed, so it can be accepted or rejected as well as withdrawn. */
  readonly repaired: boolean
  /** Refused, or a decision already on its way. */
  readonly blocked: boolean
  readonly choose: (label: string, state: 'open' | 'repaired' | 'withdrawn') => Promise<void>
}

const usePersonVerdict = ({ goal, view, run, afterRun, why, onDecided }: {
  readonly goal: string
  readonly view: FindingView | null
  readonly run: FindingRunView | null
  readonly afterRun: boolean
  /** The reason as typed so far — owned by `FindingDetail` (#1089). */
  readonly why: string
  readonly onDecided: () => void
}): Verdict | null => {
  const store = useStore()
  /* The run view this was handed says whether the Goal was open when it was read; a Run that ends wraps its Team,
     even under a person who is deciding one of its findings, so only the Team can say it is open now (#1317). */
  const record = useSnapshotSelector((snapshot) => isRecord(snapshot.goals.get(goal)))
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A refusal shown for one finding is never left standing over another's.
  const shown = view?.id ?? null
  useEffect(() => { setError(null) }, [shown])
  if (!view || !run || view.lifecycle.confirmed || view.restored || view.problem !== null) return null
  const refusal = (afterRun ? null : run.undecidable) ?? (record ? RECORD_REASON : null) ??
    (view.origin.run !== run.run && view.origin.goal === goal ? 'This finding belongs to an earlier run on this Team.' : null)
  const choose = async (label: string, state: 'open' | 'repaired' | 'withdrawn'): Promise<void> => {
    if (pending || refusal) return
    const reason = why.trim()
    if (reason === '') { setError('Say why.'); return }
    setPending(label)
    setError(null)
    try {
      await store.decideFindingRun({
        goal, run: run.run, round: run.round, stamp: run.stamp,
        action: { kind: 'adjudicate', finding: view.id, state }, reason,
      })
      // `why` is cleared by `onDecided`, one level up, where it lives.
      onDecided()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setPending(null)
    }
  }
  return { refusal, pending, error, repaired: view.lifecycle.state === 'repaired', blocked: refusal !== null || pending !== null, choose }
}

/** The reason a person gives, beside the finding it answers. */
const VerdictFields = ({ verdict, why, setWhy }: { readonly verdict: Verdict; readonly why: string; readonly setWhy: (value: string) => void }) => (
  <Fieldset legend="Decide it yourself">
    {verdict.refusal && <Note>{verdict.refusal}</Note>}
    <Textarea aria-label="Why" value={why} disabled={verdict.refusal !== null || verdict.pending !== null} onChange={(event) => setWhy(event.target.value)} placeholder="Say why you are deciding this rather than a reviewer." />
    {verdict.error && <Banner tone="danger" title="This decision could not be recorded">{verdict.error}</Banner>}
  </Fieldset>
)


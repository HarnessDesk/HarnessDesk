import { useEffect, useState, type ReactNode } from 'react'
import type { BoardEvidence, FlowExecution, FlowSeat, RuntimeInfo } from '@harnessdesk/protocol'
import { Button, Chip, CodeText, Dialog, FormStack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text, ToolFold } from '../design'
import { useSnapshot, useStore } from '../state/context'
import type { AppStore } from '../state/store'
import { wordOf } from '../lib/agents'
import { currentRunEnd } from '../lib/run-timeline'
import { sanitizeText } from '../lib/sanitize'
import { formatDuration } from './TurnTail'

type Saved = Awaited<ReturnType<AppStore['flowExecutionSource']>>
type SourceRead = Saved | 'reading' | 'unavailable'

// Both reads settle independently. A missing source on one side leaves the other side readable.
const useSource = (run: string | undefined): SourceRead => {
  const store = useStore()
  const [read, setRead] = useState<{ store: AppStore; run: string; value: SourceRead } | null>(null)
  useEffect(() => {
    if (!run) return
    let live = true
    void store.flowExecutionSource(run).then(value => {
      if (live) setRead({ store, run, value })
    }, () => { if (live) setRead({ store, run, value: 'unavailable' }) })
    return () => { live = false }
  }, [store, run])
  return read?.store === store && read.run === run ? read.value : 'reading'
}

const elapsed = (execution: FlowExecution) => {
  const end = currentRunEnd(execution)
  if (execution.state === 'running' && execution.startedAt != null) return 'In progress'
  return execution.startedAt != null && end != null ? formatDuration(Math.max(0, end - execution.startedAt)) : 'Not recorded'
}

const seats = (list: readonly FlowSeat[] | undefined, runtimes: readonly RuntimeInfo[]) =>
  list?.length ? list.map(seat => [
    runtimes.find(one => one.id === seat.runtime)?.presentation.name ?? 'Unavailable agent',
    seat.model, seat.effort, seat.thinking === undefined ? null : seat.thinking ? 'Thinking on' : 'Thinking off',
  ].filter(Boolean).join(' · ')).join('\n') : 'Flow default'

const seatSettings = (run: FlowExecution, role: string) => JSON.stringify(
  (run.overrides?.[role] ?? []).map(seat => [seat.runtime, seat.model, seat.effort, seat.thinking]),
)

const checkRecords = (run: FlowExecution, evidence: BoardEvidence | undefined, failed: boolean): ReactNode => {
  if (failed || !evidence || evidence.room !== run.goal) return failed ? 'Check evidence unavailable' : 'Reading check evidence…'
  const cards = new Set(run.rounds.flatMap(round => round.cards))
  const scoped = evidence.cards.filter(card => cards.has(card.card))
  const records = scoped.flatMap(card => card.facts.flatMap(({ record, freshness }) => {
    const fact = record.fact
    if (fact.kind !== 'check' || record.restored) return []
    const round = run.rounds.find(one => one.n === record.round && one.cards.includes(card.card))
    const role = run.document.flow.roles.find(one => one.id === round?.role && one.id === fact.name)
    const check = role?.kind === 'check' && role.check?.run === fact.run ? role.check : null
    const mapped = check && fact.exit !== null && !fact.timedOut ? check.exits[String(fact.exit)] ?? check.otherwise : null
    const outcome = mapped === 'pass' || mapped === 'passed' ? 'Passed' : mapped === 'fail' || mapped === 'failed' ? 'Failed' : mapped && wordOf(mapped)
    const result = fact.timedOut ? 'Timed out' : fact.exit === null ? 'No exit recorded' : `Exit ${fact.exit}`
    const revision = fact.dirty ? 'Uncommitted changes' : fact.counted === false ? 'Unverified revision' : `Commit ${fact.at.slice(0, 12)}`
    const context = [revision, fact.advisory ? 'Advisory' : null,
      freshness.state !== 'fresh' && freshness.state !== 'final' ? 'Earlier observation' : null].filter(Boolean).join(' · ')
    return [<div key={record.id} className="flex min-w-0 flex-col gap-1">
      <Text role="row">{sanitizeText(fact.name)} · {outcome && `${sanitizeText(outcome)} · `}{result}</Text>
      <CodeText wrap>{sanitizeText(fact.run)}</CodeText>
      <Text role="meta" title={sanitizeText(fact.at)}>{sanitizeText(context)}</Text>
      {fact.tail && <ToolFold label="Output"><CodeText block wrap>{sanitizeText(fact.tail)}</CodeText></ToolFold>}
    </div>]
  }))
  if (records.length) return <div className="flex min-w-0 flex-col gap-3">{records}</div>
  return scoped.some(card => card.facts.some(one => one.record.fact.kind === 'check' && one.record.restored))
    ? 'Only restored check records are available' : 'No checks recorded'
}

const Pair = ({ label, before, after, changed = false }: { label: string; before: ReactNode; after: ReactNode; changed?: boolean }) =>
  <TableRow>
    <TableHead variant="row" className="align-top py-2 [overflow-wrap:anywhere]"><span className="inline-flex flex-wrap items-center gap-1">{label}{changed && <Chip tone="info">Changed</Chip>}</span></TableHead>
    {[before, after].map((value, index) => <TableCell key={index} variant="panel" className="align-top whitespace-pre-wrap py-2">
      {typeof value === 'string' ? sanitizeText(value) : value}
    </TableCell>)}
  </TableRow>

const readWords = (value: SourceRead) => value === 'reading' ? 'Reading saved inputs…' : 'Saved inputs unavailable'
const valueOf = (source: SourceRead, key: string) => typeof source === 'string' ? readWords(source)
  : Object.hasOwn(source.vars, key) ? source.vars[key] || '(empty)' : 'Not set'
const stateOf = (run: FlowExecution) => run.end?.kind === 'complete' ? 'Completed'
  : run.end?.kind === 'unrouted' || run.end?.kind === 'budget' ? 'Needs you'
  : ({ running: 'Running', settled: 'Settled', stopped: 'Stopped', stalled: 'Needs you' } as const)[run.state]
const baseOf = (run: FlowExecution) => run.base
  ? [run.base.remote, run.base.branch ?? 'Default branch', run.base.at].join(' · ') : 'Not recorded'

const ComparisonDialog = ({ execution, predecessor, onClose }: { execution: FlowExecution; predecessor: string; onClose: () => void }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const cached = snapshot.flowExecutions.get(predecessor)
  const [loaded, setLoaded] = useState<FlowExecution | 'unavailable' | null>(null)
  useEffect(() => {
    if (cached) return
    let live = true
    void store.readFlowExecution(predecessor).then(value => {
      if (live) setLoaded(value)
    }, () => { if (live) setLoaded('unavailable') })
    return () => { live = false }
  }, [store, cached, predecessor])
  const prior = cached ?? loaded
  const earlier = prior && typeof prior !== 'string' && prior.id === predecessor && prior.goal === execution.goal ? prior : null
  const unavailable = prior ? 'Earlier Run unavailable' : 'Reading earlier Run…'
  const first = useSource(earlier?.id)
  const second = useSource(execution.id)
  const earlierValue = (get: (run: FlowExecution) => ReactNode) => earlier ? get(earlier) : unavailable
  const evidence = snapshot.boardEvidence.get(execution.goal)
  const failedRead = snapshot.boardEvidenceFailed.has(execution.goal)
  const [missingRead, setMissingRead] = useState(false)
  useEffect(() => {
    if (evidence || failedRead) return
    let live = true
    void store.loadBoardEvidence(execution.goal).then(() => {
      if (live) setMissingRead(!store.getSnapshot().boardEvidence.has(execution.goal))
    }, () => { if (live) setMissingRead(true) })
    return () => { live = false }
  }, [store, execution.goal, evidence, failedRead])
  const evidenceFailed = !evidence && (failedRead || missingRead)
  const inputs = [...new Set([...(typeof first === 'object' ? Object.keys(first.vars) : []),
    ...(typeof second === 'object' ? Object.keys(second.vars) : [])])].sort()
  const roles = [...new Set([...Object.keys(earlier?.overrides ?? {}), ...Object.keys(execution.overrides ?? {})])].sort()
  const sourcesMatch = typeof first === 'object' && typeof second === 'object' ? first.source === second.source : null
  const sourceCell = (source: SourceRead, run?: FlowExecution | null) => {
    if (!run) return unavailable
    return <div className="flex min-w-0 flex-col items-start gap-1">
      <span>{sanitizeText(run.document.flow.name)}</span>
      {run.revision && <CodeText wrap>{sanitizeText(run.revision)}</CodeText>}
      {typeof source === 'object' ? <ToolFold label="Saved source"><CodeText block wrap>{sanitizeText(source.source)}</CodeText></ToolFold>
        : <Text role="meta">{source === 'reading' ? 'Reading saved source…' : 'Saved source unavailable'}</Text>}
    </div>
  }
  const attendance = (run: FlowExecution) => (run.attended ?? !run.intake) ? 'Attended' : 'Unattended'
  return <Dialog title="Compare runs" size="wide" onClose={onClose}>
    <FormStack>
      <Table aria-label="Recorded Run comparison" variant="framed" density="compact" className="table-fixed">
        <TableHeader><TableRow><TableHead className="w-1/4">Record</TableHead><TableHead>Earlier Run</TableHead><TableHead>This Run</TableHead></TableRow></TableHeader>
        <TableBody>
          <Pair label="Run state" before={earlierValue(stateOf)} after={stateOf(execution)} />
          {inputs.map(key => <Pair key={key} label={sanitizeText(execution.document.flow.inputs?.find(input => input.id === key)?.label ?? key)}
            changed={typeof first === 'object' && typeof second === 'object' && first.vars[key] !== second.vars[key]}
            before={earlier ? valueOf(first, key) : unavailable} after={valueOf(second, key)} />)}
          {!inputs.length && <Pair label="Saved inputs" before={earlier ? typeof first === 'object' ? 'None' : readWords(first) : unavailable}
            after={typeof second === 'object' ? 'None' : readWords(second)} />}
          {roles.map(role => <Pair key={role} label={`${sanitizeText(role)} seats`} changed={Boolean(earlier && seatSettings(earlier, role) !== seatSettings(execution, role))}
            before={earlierValue(run => seats(run.overrides?.[role], snapshot.runtimes))}
            after={seats(execution.overrides?.[role], snapshot.runtimes)} />)}
          {earlier && attendance(earlier) !== attendance(execution) && <Pair label="Attendance" changed before={attendance(earlier)} after={attendance(execution)} />}
          <Pair label="Elapsed" before={earlierValue(elapsed)} after={elapsed(execution)} />
          <Pair label="Base revision" before={earlierValue(baseOf)} after={baseOf(execution)} />
          <Pair label="Recorded checks" before={earlierValue(run => checkRecords(run, evidence, evidenceFailed))} after={checkRecords(execution, evidence, evidenceFailed)} />
          <Pair label="Flow" changed={sourcesMatch === false} before={sourceCell(first, earlier)} after={<div className="flex flex-col items-start gap-1">{sourceCell(second, execution)}
            {sourcesMatch === true && <Chip tone="neutral">Same source</Chip>}</div>} />
        </TableBody>
      </Table>
    </FormStack>
  </Dialog>
}

/** A continuation names exactly one earlier Run; opening its comparison starts no work. */
export const RunComparison = ({ execution }: { execution: FlowExecution }) => {
  const [open, setOpen] = useState(false)
  if (!execution.continues) return null
  return <><Button variant="link" size="inline-link" onClick={() => setOpen(true)}>Compare runs</Button>
    {open && <ComparisonDialog key={execution.id} execution={execution} predecessor={execution.continues} onClose={() => setOpen(false)} />}</>
}

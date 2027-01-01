import { useEffect, useState } from 'react'
import { seatRunsWords, type PlayDecision, type PlayFinding, type PlayReport, type PlayRun, type Session } from '@harnessdesk/protocol'
import {
  AttachmentMedia, Banner, Button, Chip, CodeText, NativeSelect, Note, Row, Rows, Table, TableBody,
  TableCell, TableHead, TableHeader, TableRow, Text,
} from '../design'
import { useSnapshot, useStore } from '../state/context'
import { sanitizeText } from '../lib/sanitize'

const message = (error: unknown) => sanitizeText(error instanceof Error ? error.message : String(error))

export function PictureLink({ id, name }: { id: string; name: string }) {
  const store = useStore()
  const [problem, setProblem] = useState('')
  return <>
    <Row density="compact" title={sanitizeText(name)} control={
      <Button variant="ghost" size="sm" onClick={() => {
        setProblem('')
        void store.transport.request('finding/picture', { id, reveal: true }).catch(error => setProblem(message(error)))
      }}>Show in Finder</Button>
    } />
    {problem && <Note>{problem}</Note>}
  </>
}

export function Picture({ id, inReport = false }: { id: string; inReport?: boolean }) {
  const store = useStore()
  const [picture, setPicture] = useState<{ name: string; url: string } | null>()
  useEffect(() => {
    let current = true
    void store.transport.request('finding/picture', { id }).then(value => {
      if (current) setPicture(value ?? null)
    }, () => { if (current) setPicture(null) })
    return () => { current = false }
  }, [id, store])
  return picture && picture.url.startsWith('data:image/png;base64,') ? <div>
    <AttachmentMedia variant="picture" fill={inReport ? 'width' : false} src={picture.url} alt={sanitizeText(picture.name)} />
    <PictureLink id={id} name={picture.name} />
  </div> : <Note>{picture === undefined ? 'Loading picture…' : 'Picture unavailable'}</Note>
}

function Tester({ id }: { id: string }) {
  const goals = useSnapshot().goals
  for (const view of goals.values()) {
    const seat = [...view.members, ...view.pastMembers ?? []].find(one => one.id === id)
    if (seat) return <span title={id}>{sanitizeText(seat.agent?.name ?? seatRunsWords(seat))} · {id.slice(-6)}</span>
  }
  return <>{sanitizeText(id)}</>
}

function Report({ report, attached = false }: { report: PlayReport; attached?: boolean }) {
  return <Row kind="record" layout="record" title={sanitizeText(report.title)} titleChip={<Chip tone="neutral">{report.confidence}</Chip>}
    desc={<>{attached && 'Also seen by '}<Tester id={report.tester} /> · {sanitizeText(report.where)} · {report.commit ?
      <CodeText title={report.commit}>{report.commit.slice(0, 8)}</CodeText> : 'No commit'}</>}
    body={<>
      <Text as="div" role="prose" className="whitespace-pre-wrap break-words">{sanitizeText(report.steps)}</Text>
      {report.consoleErrors.length > 0 && <Banner tone="warning" measure="container" title="Console errors">
        {report.consoleErrors.map((error, index) => <div key={index}>{sanitizeText(error)}</div>)}
      </Banner>}
      {report.pictures.map((id, index) => <Picture key={id + index} id={id} inReport />)}
    </>} />
}

export function ConversationFindings({ session }: { session: Session }) {
  const store = useStore()
  const [rows, setRows] = useState<readonly PlayFinding[]>([])
  const last = session.turns.at(-1)
  const report = last?.items.filter(item => item.type === 'toolCall' && item.tool.endsWith('report_play_finding')).at(-1)
  useEffect(() => {
    let current = true
    if (!store.transport?.request) return
    void store.transport.request('finding/conversation', { runtime: session.runtime, sessionId: session.id })
      .then(value => { if (current && Array.isArray(value)) setRows(value) }, () => {})
    return () => { current = false }
  }, [store, session.runtime, session.id, last?.id, last?.status, report?.id, report?.type === 'toolCall' && report.status])
  return rows.length ? <Rows aria-label="Play findings">{rows.map(row => <Report key={row.id} report={row} />)}</Rows> : null
}

export function PlayFindings({ play, goal, run, editable, filter }: {
  play: PlayRun; goal: string; run: string; editable: boolean; filter: 'all' | 'open' | 'blocking'
}) {
  const store = useStore()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const decide = async (finding: string, state: PlayDecision['state'], fault?: number) => {
    setBusy(true)
    setProblem('')
    try {
      await store.transport.request('finding/play', { goal, run, finding, state, fault })
      await store.loadFindingRun(goal, run)
    } catch (error) { setProblem(message(error)) }
    finally { setBusy(false) }
  }
  return <>
    {play.faults.length > 0 && <Table aria-label="Tester trust" variant="panel">
      <TableHeader><TableRow>
        <TableHead>Tester</TableHead><TableHead numeric>Planted found</TableHead><TableHead numeric>False reports</TableHead>
        <TableHead numeric>Sure</TableHead><TableHead numeric>Unsure</TableHead><TableHead numeric>First finding</TableHead>
      </TableRow></TableHeader>
      <TableBody>{play.trust.map(row => <TableRow key={row.tester}>
        <TableCell><Tester id={row.tester} /></TableCell><TableCell numeric>{row.found} / {play.faults.length}</TableCell>
        <TableCell numeric>{row.falseReports}</TableCell><TableCell numeric>{row.sure}</TableCell><TableCell numeric>{row.unsure}</TableCell>
        <TableCell numeric>{row.firstMs === null ? '—' : (row.firstMs / 1000).toFixed(1) + ' s'}</TableCell>
      </TableRow>)}</TableBody>
    </Table>}
    {problem && <Banner tone="danger" title="Decision failed">{problem}</Banner>}
    {play.findings.filter(row => filter === 'all' || (filter === 'open' && !row.verdict)).map(row =>
      <Rows key={row.id} aria-label="Play finding">
        <Report report={row} />
        {row.alsoSeenBy.map(other => <div key={other.id}>
          <Report report={other} attached />
          {editable && <Button variant="outline" size="sm" disabled={busy} onClick={() => void decide(other.id, 'split')}>Split into separate finding</Button>}
        </div>)}
        <Row title={row.verdict ? 'Verdict' : 'Awaiting verdict'} control={editable ?
          <NativeSelect aria-label="Verdict" disabled={busy} value={row.verdict ?? ''} onChange={event => void decide(row.id, event.target.value as PlayDecision['state'])}>
            <option value="" disabled>Choose verdict</option><option value="real">Real</option>
            <option value="not real">Not real</option><option value="intended">Intended</option>
          </NativeSelect> : <Chip tone="neutral">{row.verdict ?? 'Open'}</Chip>} />
        {row.verdict === 'real' && play.faults.length > 0 && <Row title="Planted fault" control={
          <NativeSelect aria-label="Planted fault" disabled={!editable || busy} value={row.fault ?? ''}
            onChange={event => void decide(row.id, 'real', event.target.value === '' ? undefined : Number(event.target.value))}>
            <option value="">None</option>{play.faults.map((fault, i) => <option key={i} value={i}>{sanitizeText(fault)}</option>)}
          </NativeSelect>} />}
        {row.card ? <Note>Card #{row.card}</Note> : editable && row.verdict === 'real' &&
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void decide(row.id, 'card')}>Add to board</Button>}
      </Rows>)}
  </>
}

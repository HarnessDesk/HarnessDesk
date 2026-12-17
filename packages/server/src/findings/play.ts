import type { PlayDecision, PlayFinding, PlayInput, PlayReport, PlayRun } from '@harnessdesk/protocol'

export type PlayEvent =
  | { id: string; run: string; report: PlayReport; parent?: string | undefined }
  | { id: string; run: string; decision: PlayDecision; card?: number | undefined }

export function playInput(value: PlayInput): PlayInput {
  const { title, where, steps, confidence, pictures = [] } = value
  for (const [field, s, limit] of [['title', title, 200], ['where', where, 1024], ['steps', steps, 4096]] as const) {
    if (typeof s !== 'string' || !s.trim() || s.length > limit) throw new Error(`Give ${field} in 1 to ${limit} characters.`)
  }
  if (confidence !== 'sure' && confidence !== 'unsure') throw new Error('Choose sure or unsure.')
  if (!Array.isArray(pictures) || pictures.length > 9 || !pictures.every(p => typeof p === 'string'))
    throw new Error('Give up to nine saved picture ids or names.')
  return { title, where, steps, confidence, pictures }
}

export function validPlay(value: unknown): value is PlayEvent {
  const event = value as PlayEvent
  if (!event || typeof event.id !== 'string' || typeof event.run !== 'string') return false
  if ('report' in event) {
    const r = event.report
    try { playInput(r) } catch { return false }
    return (event.parent === undefined || typeof event.parent === 'string') && r.kind === 'play' && r.id === event.id && typeof r.tester === 'string' && Number.isFinite(r.at) &&
      typeof r.turn === 'string' && (r.commit === null || typeof r.commit === 'string') &&
      Array.isArray(r.consoleErrors) && r.consoleErrors.every(s => typeof s === 'string') &&
      Array.isArray(r.pictures) && r.pictures.every(id => /^[a-f0-9]{64}-[a-f0-9-]{36}$/.test(id))
  }
  return !!event.decision && typeof event.decision.finding === 'string' && event.decision.run === event.run &&
    typeof event.decision.goal === 'string' &&
    (event.decision.fault === undefined || (event.decision.state === 'real' && Number.isSafeInteger(event.decision.fault) && event.decision.fault >= 0)) &&
    (event.decision.state !== 'card' || (Number.isSafeInteger(event.card) && event.card! > 0)) &&
    ['real', 'not real', 'intended', 'split', 'card'].includes(event.decision.state)
}

const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')
function similar(a: string, b: string) {
  const words = (text: string) => new Set(normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [])
  const left = words(a), right = words(b)
  const common = [...left].filter(word => right.has(word)).length
  return common > 0 && 2 * common >= 0.75 * (left.size + right.size)
}

export const duplicate = (rows: readonly PlayFinding[], report: PlayReport) => rows.find(row =>
  !row.verdict && row.tester !== report.tester && !row.alsoSeenBy.some(other => other.tester === report.tester) &&
  normalize(row.where) === normalize(report.where) && similar(row.title, report.title) && similar(row.steps, report.steps))

export function foldPlay(events: readonly PlayEvent[], scope: {
  faults?: readonly string[]; testers?: readonly string[]; startedAt?: number | undefined
  slots?: Readonly<Record<string, string>>
}): PlayRun {
  const rows = new Map<string, PlayFinding>()
  const parents = new Map<string, string>()
  for (const event of events) {
    if ('report' in event) {
      const parent = event.parent && rows.get(event.parent)
      if (parent) {
        parents.set(event.id, parent.id)
        rows.set(parent.id, { ...parent, alsoSeenBy: [...parent.alsoSeenBy, event.report] })
      } else rows.set(event.id, { ...event.report, alsoSeenBy: [] })
      continue
    }
    const { finding, state, fault } = event.decision
    const row = rows.get(parents.get(finding) ?? finding)
    if (!row) throw new Error('Missing play report in the findings history.')
    if (state === 'split') {
      const report = row.alsoSeenBy.find(one => one.id === finding)
      if (!report) throw new Error('Missing attached play report.')
      parents.delete(finding)
      rows.set(row.id, { ...row, alsoSeenBy: row.alsoSeenBy.filter(one => one !== report) })
      rows.set(finding, { ...report, alsoSeenBy: [] })
    } else if (state === 'card') rows.set(row.id, { ...row, card: event.card! })
    else {
      const { fault: _old, ...rest } = row
      rows.set(row.id, { ...rest, verdict: state, ...(fault !== undefined ? { fault } : {}) })
    }
  }
  const findings = [...rows.values()]
  const reports = findings.flatMap(row => [row, ...row.alsoSeenBy].map(report => ({ report, row })))
  const testers = new Set([...scope.testers ?? [], ...reports.map(one => one.report.tester)])
  // A role can have any name. Include its other seats even if they filed no reports.
  const roles = new Set(reports.map(({ report }) => scope.slots?.[report.tester]?.split(':')[0]).filter(Boolean))
  for (const [seat, slot] of Object.entries(scope.slots ?? {})) {
    if (roles.has(slot.split(':')[0])) testers.add(seat)
  }
  const trust = [...testers].map(tester => {
    const mine = reports.filter(one => one.report.tester === tester)
    const found = new Set(mine.flatMap(({ row }) => row.fault === undefined ? [] : [row.fault])).size
    const sure = mine.filter(one => one.report.confidence === 'sure').length
    const first = mine.reduce((time, one) => Math.min(time, one.report.at), Infinity)
    return { tester, found, sure, unsure: mine.length - sure, falseReports: mine.filter(one => one.row.verdict === 'not real').length,
      firstMs: scope.startedAt !== undefined && mine.length ? Math.max(0, first - scope.startedAt) : null }
  })
  return { findings, trust, faults: scope.faults ?? [] }
}

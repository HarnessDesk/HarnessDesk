import { Fragment, useEffect, useId, useMemo, useState } from 'react'
import type { InsightReport, LedgerReport, LedgerRow, RuntimeId } from '@harnessdesk/protocol'

import { Button, DashboardProjectName, DashboardProjectTokens, DashboardTable, EmptyState, PageOptions, Section, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '../../design'
import { formatTokens } from '../../lib/context-usage'
import { folderName } from '../../lib/projects'
import { coverageLabel, formatMoney, provenanceLabel, reportedCount } from '../../lib/usage'
import { InsightUsage } from '../InsightUsage'
import { FIND_EVENT } from '../../lib/transcript-find'
import { RANGES } from './shared'

const INSIGHT_OPTIONS = [
  { value: 'goal', label: 'By team' },
  { value: 'agent', label: 'By agent' },
] as const
const PROJECT_PAGE_SIZE = 10
const FILTER_LABEL = 'Filter projects'

// A legacy report can carry a zero accumulator on an unpriced project if any
// other project had a price. That zero cannot establish a free project.
const projectCost = (row: LedgerRow) => row.hasUnpriced && row.cost === 0 ? null : row.cost

/** Whether a row is the project or path the person typed, in any case. */
const matches = (row: LedgerRow, query: string): boolean => {
  const words = query.trim().toLowerCase()
  return !words || row.label.toLowerCase().includes(words) || row.key.toLowerCase().includes(words)
}

/*
  Five hundred projects in one ranking had no way to find one (UX round
  12-15): the filter narrows the rows by name or path, and the project open
  in the window leads the table, out of rank, with a chip that says why.
*/
const ProjectRanking = ({ ledger, current, query }: { readonly ledger: LedgerReport | null | undefined; readonly current: string | null; readonly query: string }) => {
  const detailId = useId()
  const [expanded, setExpanded] = useState<string | null>(null)
  const [visible, setVisible] = useState(PROJECT_PAGE_SIZE)
  const all = useMemo(() => [...(ledger?.rows ?? [])].sort((a, b) =>
    Number(b.key === current) - Number(a.key === current) ||
    (b.tokens ?? -1) - (a.tokens ?? -1) || (b.requests ?? -1) - (a.requests ?? -1) || a.label.localeCompare(b.label)
  ), [ledger, current])
  const ranked = useMemo(() => all.filter(row => matches(row, query)), [all, query])
  const peak = useMemo(() => all.reduce<number | null>((top, row) => row.tokens === null ? top : Math.max(top ?? 0, row.tokens), null), [all])
  const duplicateLabels = useMemo(() => {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const row of ranked) {
      if (seen.has(row.label)) duplicates.add(row.label)
      seen.add(row.label)
    }
    return duplicates
  }, [ranked])
  if (ledger === undefined) return <Text role="muted">Reading project usage…</Text>
  if (ledger === null) return <Text role="muted">Project ledger unavailable.</Text>
  if (all.length === 0) return <EmptyState tight title="No project usage recorded in this window" />
  if (ranked.length === 0) return <EmptyState tight title={`No project matches “${query.trim()}”`} />

  const hasRequests = ranked.some(row => row.requests !== undefined || row.accounting === 'unreported')
  const hasCost = ranked.some(row => projectCost(row) !== null)
  const count = ranked.length === all.length
    ? `${all.length.toLocaleString()} ${all.length === 1 ? 'project' : 'projects'}`
    : `${ranked.length.toLocaleString()} of ${all.length.toLocaleString()} projects`
  return <>
    <Text role="meta">{[count, coverageLabel(ledger), hasCost && provenanceLabel(ledger)].filter(Boolean).join(' · ')}</Text>
    <DashboardTable kind="projects">
      <TableHeader><TableRow>
        <TableHead>Project</TableHead><TableHead numeric aria-sort="descending">Tokens</TableHead>
        {hasRequests && <TableHead numeric collapseBelow="sm"><span>Requests</span></TableHead>}
        {hasCost && <TableHead numeric collapseBelow="sm"><span>Usage cost</span></TableHead>}
      </TableRow></TableHeader>
      <TableBody>{ranked.slice(0, visible).map(row => {
        const open = row.key === expanded
        const label = duplicateLabels.has(row.label) ? row.key || row.label : row.label
        const lastSlash = Math.max(label.lastIndexOf('/'), label.lastIndexOf('\\'))
        const name = label.slice(lastSlash + 1) || row.label
        const parent = lastSlash > 0 ? label.slice(0, lastSlash) : undefined
        const cost = projectCost(row)
        const amount = formatMoney(cost, ledger.currency) ?? '—'
        const partialCost = row.hasUnpriced || row.accounting === 'partial'
        return <Fragment key={row.key}>
          <TableRow>
            <TableCell><DashboardProjectName name={name} parent={parent} path={row.key || row.label} current={current !== null && row.key === current}
              open={open} controls={open ? detailId : undefined} toggle={() => setExpanded(open ? null : row.key)} /></TableCell>
            <TableCell numeric><DashboardProjectTokens tokens={row.tokens} peak={peak} value={reportedCount(row.tokens === null ? undefined : formatTokens(row.tokens), row.accounting)} /></TableCell>
            {hasRequests && <TableCell numeric collapseBelow="sm"><span>{reportedCount(row.requests?.toLocaleString(), row.accounting)}</span></TableCell>}
            {hasCost && <TableCell numeric collapseBelow="sm"><Text role="value" numeric>{amount}</Text>
              {partialCost && cost !== null && <Text as="div" role="meta" align="end" className="whitespace-normal">Known subtotal</Text>}</TableCell>}
          </TableRow>
          {open && <TableRow><TableCell id={detailId} variant="detail" colSpan={2 + Number(hasRequests) + Number(hasCost)}>
            <Text as="div" role="subject">{row.key || row.label}</Text>
            <Text as="div" role="meta">{[
              row.accounting === 'unreported' ? 'Tokens not reported' : row.tokens !== null && `${row.tokens.toLocaleString()} tokens${row.accounting === 'partial' ? ' known' : ''}`,
              row.accounting === 'unreported' ? 'Requests not reported' : row.requests !== undefined && `${row.requests.toLocaleString()} requests${row.accounting === 'partial' ? ' known' : ''}`,
              cost !== null && `${amount}${partialCost ? ' known subtotal' : ''}`,
            ].filter(Boolean).join(' · ')}</Text>
          </TableCell></TableRow>}
        </Fragment>
      })}</TableBody>
    </DashboardTable>
    {visible < ranked.length && <Button variant="outline" size="sm" onClick={() => setVisible(count => count + PROJECT_PAGE_SIZE)}>Show more projects</Button>}
  </>
}

export const ProjectsView = ({
  root, scope, ledger, range, onRangeChange, insightView, onInsightViewChange,
  onGoal, insightReport, insightProblem, rangeDays, onInsightRangeChange,
}: {
  root: string | null
  scope: RuntimeId | null
  ledger: LedgerReport | null | undefined
  range: number
  onRangeChange: (days: number) => void
  insightView: 'goal' | 'agent'
  onInsightViewChange: (view: 'goal' | 'agent') => void
  onGoal: (goal: string) => void
  insightReport: InsightReport | null
  insightProblem: string | null
  rangeDays: number
  onInsightRangeChange: (days: number) => void
}) => {
  const [query, setQuery] = useState('')
  // ⌘F on Projects goes to the project filter; where a conversation holds the keyboard, it answers instead.
  useEffect(() => {
    const onFind = (event: Event): void => {
      if ((event as CustomEvent<unknown>).detail) return
      const field = document.querySelector<HTMLInputElement>(`input[aria-label="${FILTER_LABEL}"]`)
      const pane = field?.closest('[data-pane-id]')
      const focus = document.activeElement
      if (!field || (focus && focus !== document.body && pane && !pane.contains(focus))) return
      field.focus()
      field.select()
    }
    window.addEventListener(FIND_EVENT, onFind)
    return () => window.removeEventListener(FIND_EVENT, onFind)
  }, [])
  return <>
  <Section level="heading" title="Project usage" action={<PageOptions choices={[
    { id: 'range', label: 'Project ledger range', value: String(range), items: RANGES, change: value => onRangeChange(Number(value)) },
  ]} search={{ label: FILTER_LABEL, value: query, change: setQuery }} />}>
    <ProjectRanking key={JSON.stringify([scope, range])} ledger={ledger} current={root} query={query} />
  </Section>
  <Section level="heading" title={`${insightView === 'goal' ? 'Team' : 'Agent'} usage${root ? ` in ${folderName(root)}` : ''}`} action={root && <PageOptions choices={[
    { id: 'range', label: 'Project usage range', value: String(rangeDays), items: [{ value: '1', label: 'Last 24 hours' }, { value: '30', label: 'Last 30 days' }], change: value => onInsightRangeChange(Number(value)) },
    { id: 'view', label: 'Project usage view', value: insightView, items: INSIGHT_OPTIONS, change: value => onInsightViewChange(value as 'goal' | 'agent') },
  ]} />}>
    <InsightUsage root={root} runtime={scope} view={insightView} onGoal={onGoal} report={insightReport} problem={insightProblem}
      rangeDays={rangeDays} showSummary onShorterRange={rangeDays === 1 ? undefined : () => onInsightRangeChange(1)} />
  </Section>
</>
}

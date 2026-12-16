import { useRef, useState } from 'react'

import type { RuntimeId, RuntimeInfo, UsagePreference } from '@harnessdesk/protocol'
import { keptReading } from '@harnessdesk/protocol'

import { usageReadingTone } from '../../lib/limits'
import {
  moneyRowOf,
  SHAPE_CHIP_LABEL,
  SHAPE_LABEL,
  STATUS_TONE,
  statusPresentation,
  type PlanRow,
  type RowShape,
  type ShapeCounts,
} from '../../lib/plans-table'
import {
  Button,
  Card as SurfaceCard,
  CardContent,
  Chip,
  EmptyState,
  ToggleGroup, ToggleGroupItem, DashboardTable, DashboardPlanName, DashboardPlanReading, DashboardAccountActivity,
  Progress,
  IconTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from '../../design'
import { formatTokens } from '../../lib/context-usage'
import { accountActivitySummary, UNAVAILABLE_LABEL, UNAVAILABLE_TITLE, type AccountActivitySummary } from '../../lib/usage'
import { accountForUsage, runtimeAccountBadge, runtimeTint, shownAccountLabel } from '../../lib/accounts'
import type { AppSnapshot } from '../../state/store'
import { CaretIcon } from '../Icons'
import { RuntimeMark } from '../BrandIcons'
import { Card, HistoricalReading } from './shared'
import { AllowanceBody, BalanceBody, FreeBody, KeyBody } from './ShapeBodies'
import { MoneyRowView } from './PlanFrame'
import { useAccountLabel } from '../../state/context'
import { entriesFromReports, NotReportingList } from './NotReporting'

/**
 * The Plans table: shape filters above one table, one row per account, and
 * an expand-in-place into that account's own shape body.
 *
 * Design: `docs/usage-dashboard.md`, "The screen › Plans". One reading per
 * shape; the account's lanes, pace and money remain in its expanded detail.
 * The account cell is plain content and the trailing button owns disclosure.
 *
 * Built on `design/ui/table` — a real `<table>`, not a `Button` standing in
 * for a row (review of #1069, B8): a screen reader used to announce the
 * whole row as one long button name, with no column headers and a meter
 * nested inside it. Each row's trailing cell holds the disclosure control
 * (`aria-expanded`/`aria-controls`); the expanded body is a full-width row
 * of its own, `<TableCell colSpan>`.
 */

export type ShapeFilter = 'all' | RowShape

const SHAPE_FILTER_ORDER: readonly RowShape[] = ['windows', 'allowance', 'balance', 'metered', 'free', 'none']

export const ShapeFilters = ({
  counts,
  value,
  onChange,
}: {
  counts: ShapeCounts
  value: ShapeFilter
  onChange: (next: ShapeFilter) => void
}) => (
  <ToggleGroup type="single" wrap aria-label="Filter accounts by shape" value={value}
    onValueChange={next => { if (next) onChange(next as ShapeFilter) }}>
    {[{value:'all',label:`All · ${counts.all}`},...SHAPE_FILTER_ORDER.filter(shape=>counts[shape]>0).map(shape=>({value:shape,label:`${SHAPE_CHIP_LABEL[shape]} · ${counts[shape]}`}))].map(item =>
      <ToggleGroupItem key={item.value} value={item.value}>{item.label}</ToggleGroupItem>)}
  </ToggleGroup>
)

// A not-reporting row has no shape to name — its own status chip already
// says "Not reporting"; this cell reads "—" rather than the same word twice
// beside it.
const ShapeChip = ({ shape }: { shape: RowShape }) =>
  shape === 'none' ? <Text role="muted">—</Text> : <Chip variant="outline" tone="neutral" label={SHAPE_LABEL[shape]} />

export const PlansTable = ({
  rows,
  byId,
  now,
  filter,
  preferenceFor,
  onRefreshAccount,
  onStopTracking,
  onOpenPlanSettings,
  initialExpanded = null,
  onSignIn,
  signInRuntimes,
  snapshot = { accountsByRuntime: {}, accountPrefs: {} },
}: {
  /** Every row, already described and sorted — `planRows(...)`, computed once by the caller (review of #1069, B3) and never recomputed here. */
  rows: readonly PlanRow[]
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  now: number
  filter: ShapeFilter
  preferenceFor: (report: PlanRow['report']) => UsagePreference
  onRefreshAccount: (runtime: RuntimeId) => void
  onStopTracking: (runtime: RuntimeId) => void
  onOpenPlanSettings: (runtime: RuntimeId) => void
  /** Opens one row already expanded — the catalogue's own `row-expanded` case. */
  initialExpanded?: string | null
  onSignIn?: (runtime: RuntimeId) => void
  signInRuntimes?: ReadonlySet<RuntimeId>
  snapshot?: Pick<AppSnapshot, 'accountsByRuntime' | 'accountPrefs'>
}) => {
  const [expanded, setExpanded] = useState<string | null>(initialExpanded)
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const shown = filter === 'all' ? rows : rows.filter((row) => row.shape === filter)

  if (shown.length === 0) {
    return <EmptyState tight title="No account matches this filter" description="Try a different shape, or All." />
  }

  const collapse = (key: string): void => {
    setExpanded(null)
    buttonRefs.current.get(key)?.focus()
  }

  return (
    <DashboardTable kind="plans">
        <TableHeader>
          <TableRow>
            <TableHead>Account</TableHead>
            <TableHead>Status</TableHead>
            <TableHead numeric>Left</TableHead>
            <TableHead collapseBelow="sm" numeric>Resets</TableHead>
            <TableHead><span className="sr-only">Details</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((row) => {
            const info = byId.get(row.report.runtime) ?? null
            const account = accountForUsage(row.report.runtime, row.report.account, snapshot.accountsByRuntime)
            const status = snapshot.accountsByRuntime[row.report.runtime]
            const signedIn = Boolean(status?.accounts.length && !status.refusal && !status.unchecked)
            const badge = info && account ? runtimeAccountBadge(info, [...byId.values()], snapshot.accountsByRuntime, snapshot.accountPrefs, account) : undefined
            const isOpen = expanded === row.key
            const bodyId = `plans-row-body-${row.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`
            const name = info?.presentation.name ?? 'Unavailable runtime'
            const shown = row.report.account ? shownAccountLabel(row.report.runtime, row.report.account, snapshot) : null
            const toggle = (): void => setExpanded(isOpen ? null : row.key)
            return (
              <TableRowGroup
                key={row.key}
                row={row}
                info={info}
                name={name}
                account={shown?.trim().toLowerCase() === 'signed in' ? null : shown}
                badge={badge}
                signedIn={signedIn}
                needsLogin={Boolean(status?.refusal || (!signedIn && !row.raw.account && signInRuntimes?.has(row.raw.runtime)))}
                onSignIn={onSignIn && !signedIn && !row.raw.account && signInRuntimes?.has(row.raw.runtime) ? () => onSignIn(row.report.runtime) : undefined}
                bodyId={bodyId}
                isOpen={isOpen}
                onToggle={toggle}
                onCollapse={() => collapse(row.key)}
                buttonRef={(node) => {
                  if (node) buttonRefs.current.set(row.key, node)
                  else buttonRefs.current.delete(row.key)
                }}
                now={now}
                preference={preferenceFor(row.report)}
                onRefresh={() => onRefreshAccount(row.report.runtime)}
                onStopTracking={() => onStopTracking(row.report.runtime)}
                onOpenPlanSettings={() => onOpenPlanSettings(row.report.runtime)}
              />
            )
          })}
        </TableBody>
    </DashboardTable>
  )
}

const shapeWords = (row: PlanRow): string => ({
  windows: `${row.view.hero?.title.toLowerCase() ?? 'plan'} window`,
  allowance: 'plan allowance', balance: 'prepaid balance', metered: 'Pay as you go', free: 'free tier', none: 'plan usage unavailable',
})[row.shape]

const LeftCell = ({ row, name }: { row: PlanRow; name: string }) => {
  if (row.shape === 'free') return <Text role="muted">No limit</Text>
  if (row.shape === 'metered' && !row.report.billing?.budget) return <Text role="muted">No budget set</Text>
  if (row.status === 'unknown') return <Text role="meta">—</Text>
  if (row.shape === 'balance') return <DashboardPlanReading value={<Text role="value" numeric>{row.ownUnit.replace(/ balance$/, '')}</Text>}
    estimate={row.approxTurns !== '—' ? <Text role="meta" numeric>≈ {row.approxTurns.replace(/^~/, '')} turns</Text> : undefined} />
  if (row.left.percent === null) return <Text role="meta">—</Text>
  return <DashboardPlanReading meter={<Progress value={row.left.percent} label={false} tone={statusPresentation(row.status).tone} aria-label={`${name} — what is left`} />}
    value={<Text role="value" numeric tone={usageReadingTone(STATUS_TONE[row.status])}>{Math.round(row.left.percent)}%</Text>} />
}

const TableRowGroup = ({
  row,
  info,
  name,
  account,
  badge,
  signedIn,
  needsLogin,
  onSignIn,
  bodyId,
  isOpen,
  onToggle,
  onCollapse,
  buttonRef,
  now,
  preference,
  onRefresh,
  onStopTracking,
  onOpenPlanSettings,
}: {
  row: PlanRow
  info: RuntimeInfo | null
  name: string
  /** The account as rows write it (`shownAccountLabel`), or null for a reading with none. */
  account: string | null
  badge?: string
  signedIn: boolean
  needsLogin: boolean
  onSignIn?: () => void
  bodyId: string
  isOpen: boolean
  onToggle: () => void
  onCollapse: () => void
  buttonRef: (node: HTMLButtonElement | null) => void
  now: number
  preference: UsagePreference
  onRefresh: () => void
  onStopTracking: () => void
  onOpenPlanSettings: () => void
}) => {
  const noQuota = row.shape === 'none' && !row.raw.error && signedIn && row.status === 'notReporting'
  const note = noQuota
    ? info?.capabilities.metered ? 'Waiting for plan usage' : 'No quota provided by this runtime'
    : row.shape === 'metered' && !row.report.billing?.budget ? 'Pay as you go · No plan allowance' : shapeWords(row)
  const label = needsLogin ? 'Sign in required'
    : row.raw.error?.needsSignIn ? UNAVAILABLE_LABEL
    : row.status === 'unknown' && row.raw.error ? 'Refresh failed'
    : noQuota ? 'Signed in' : statusPresentation(row.status).label
  const description = [account && name, row.report === row.raw && (row.raw.planLabel ?? row.raw.plan), note].filter(Boolean).join(' · ')
  return (
    <>
      <TableRow data-state={isOpen ? 'selected' : undefined}>
        <TableCell lead={info && <IconTile shape="face" badge={badge} tint={runtimeTint(info)}><RuntimeMark runtime={info} /></IconTile>}>
          <DashboardPlanName name={account ?? name} meta={description} />
        </TableCell>
        <TableCell>
          <Chip tone={needsLogin || row.raw.error ? 'warning' : statusPresentation(row.status).tone} label={label}
            title={noQuota ? note : needsLogin || row.raw.error?.needsSignIn ? UNAVAILABLE_TITLE : row.raw.error?.message ?? statusPresentation(row.status).title} stale={keptReading(row.raw)} />
        </TableCell>
        <TableCell numeric>
          <LeftCell row={row} name={account ?? name} />
        </TableCell>
        <TableCell collapseBelow="sm" numeric>
          <Text role="muted" numeric>{row.resets}</Text>
        </TableCell>
        <TableCell align="end">
          <Button ref={buttonRef} variant="ghost" size="icon-sm" aria-label={`Details for ${account ?? name}`} aria-expanded={isOpen} aria-controls={bodyId} onClick={onToggle} onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onToggle() }
            else if (event.key === 'Escape' && isOpen) { event.preventDefault(); onCollapse() }
          }}><CaretIcon className={isOpen ? 'rotate-180' : undefined} size={14} /></Button>
        </TableCell>
      </TableRow>
      {isOpen && (
        <TableRow>
          <TableCell
            id={bodyId}
            colSpan={5}
            variant="detail"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                onCollapse()
              }
            }}
          >
            <Text as="p" role="meta" data-plan-description="">{description}</Text>
            <ExpandedBody
              row={row}
              info={info}
              noQuota={noQuota}
              onSignIn={onSignIn}
              preference={preference}
              now={now}
              onRefresh={onRefresh}
              onStopTracking={onStopTracking}
              onOpenPlanSettings={onOpenPlanSettings}
            />
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

const ExpandedBody = ({
  noQuota,
  onSignIn,
  row,
  info,
  preference,
  now,
  onRefresh,
  onStopTracking,
  onOpenPlanSettings,
}: {
  noQuota: boolean
  onSignIn?: () => void
  row: PlanRow
  info: RuntimeInfo | null
  preference: UsagePreference
  now: number
  onRefresh: () => void
  onStopTracking: () => void
  onOpenPlanSettings: () => void
}) => {
  const label = useAccountLabel()
  const body = (() => {
    switch (row.shape) {
      case 'windows':
        // The existing card body, reused rather than redrawn — see `Card`'s own
        // `shapeChip`/`moneyRow` slots, added for exactly this frame.
        return (
          <Card
            allWindows
            report={row.raw}
            info={info}
            preference={preference}
            now={now}
            onRefresh={onRefresh}
            onStopTracking={onStopTracking}
            shapeChip={<ShapeChip shape={row.shape} />}
            moneyRow={<MoneyRowView money={moneyRowOf(row.report, now)} onOpenPlanSettings={onOpenPlanSettings} />}
          />
        )
      case 'allowance':
        return <AllowanceBody row={row} info={info} now={now} onRefresh={onRefresh} />
      case 'balance':
        return <BalanceBody row={row} info={info} now={now} onRefresh={onRefresh} />
      case 'metered':
        return <KeyBody row={row} info={info} now={now} onRefresh={onRefresh} onOpenPlanSettings={onOpenPlanSettings} />
      case 'free':
        return <FreeBody row={row} info={info} now={now} />
      case 'none':
        if (noQuota) return <Text role="muted">{info?.capabilities.metered
          ? 'Signed in. Refresh to check for available plan windows.'
          : 'Signed in. This connection does not provide remaining allowance or reset times.'}</Text>
        return info ? (
          <NotReportingList entries={entriesFromReports([row.report], new Map([[row.report.runtime, info]]), onRefresh, label).map(entry => onSignIn ? { ...entry, reason: row.raw.error?.message || 'Sign in to read plan usage.', fix: { label: `Sign in to ${info.presentation.name}`, onClick: onSignIn } } : entry)} />
        ) : null
    }
  })()

  const activity = row.report.accountActivity
  const summary = activity ? accountActivitySummary(activity, now) : null
  return (
    <>
      {body}
      {row.shape !== 'windows' && row.raw.historical && <HistoricalReading history={row.raw.historical} now={now} />}
      {onSignIn && row.shape !== 'none' && <Button variant="outline" size="sm" onClick={onSignIn}>Sign in to {info?.presentation.name ?? 'the account'}</Button>}
      {summary && <AccountActivityBand summary={summary} />}
    </>
  )
}

export const AccountActivityBand = ({ summary }: { summary: AccountActivitySummary }) => (
  <DashboardAccountActivity label={<Text role="meta" title="The account's own count across every machine; the figures above come from this machine's transcripts.">All machines</Text>}
    readings={[
      summary.last30 !== null ? <Text key="last30" role="value" numeric>{formatTokens(summary.last30)} tokens · 30d</Text> : null,
      summary.streak !== null ? <Text key="streak" role="value" numeric>{summary.streak}-day streak</Text> : null,
      summary.lifetime !== null ? <Text key="lifetime" role="value" numeric>{formatTokens(summary.lifetime)} lifetime</Text> : null,
    ]} />
)

import { isRecord, RECORD_REASON } from '../lib/team-record'
import { useEffect, useState } from 'react'

import {
  Banner,
  Button,
  EmptyState,
  NativeSelect,
  Note,
  Page,
  Row,
  RowButton,
  Rows,
  Switch,
  Menu,
  MenuToggle,
  StateMark,
  Text,
  Toolbar,
  ToolPane,
  ToolPaneBody,
  ToolPaneMessage,
} from '../design'
import { emptyFindingsState, FILTER_LABEL, findingState, goalHasBoundPr, type FindingFilter } from '../lib/findings'
import { runPublication } from '../lib/review-publication'
import { goalRunLabel, goalRunOf, goalRunsOf } from '../lib/goal-run'
import { usePane, useSnapshot, useStore } from '../state/context'
import { useTopBarView } from '../panels/top-bar'
import { PlayFindings } from './PlayFindings'
import { FindingDecision } from './FindingDecision'
import { FindingDetail } from './FindingDetail'
import { FindingPublications } from './FindingPublications'
import { FindingRoundStatus } from './FindingRoundStatus'
import { recordedRoundLimit, reviewRound } from '../lib/team-run-facts'

/**
 * The Goal's findings, as a person reads them: filterable, paged, with the
 * ledger's own words for a claimed repair, a withdrawn row and a publication
 * that has not landed. Every read is explicit — an effect, never a render —
 * and stays on this one Goal: switching away and back reuses the cache
 * `store.loadFindings` already keeps.
 */

const FILTERS: readonly FindingFilter[] = ['all', 'open', 'blocking']

type OpenedFinding = Readonly<{ finding: string; originRun: string | null }>

export const GoalFindings = ({ goal }: { readonly goal: string }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [opened, setOpened] = useState<OpenedFinding | null>(null)
  const [deciding, setDeciding] = useState(false)
  const [publicationPending, setPublicationPending] = useState<boolean | null>(null)
  const [publicationError, setPublicationError] = useState<string | null>(null)

  const goalView = snapshot.goals.get(goal)
  const record = isRecord(goalView)
  const [recordFilter, setRecordFilter] = useState<FindingFilter>('all')
  const frozen = record ? goalView?.receipt?.findings?.findings : undefined
  const open = frozen?.filter(one => !one.lifecycle.confirmed) ?? []
  const blocking = open.filter(one => (one.activeBlocking ?? one.blocking) && !one.inactiveReason)
  const state = frozen ? { ...emptyFindingsState(recordFilter),
    rows: recordFilter === 'open' ? open : recordFilter === 'blocking' ? blocking : frozen,
    totals: { all: frozen.length, open: open.length, blocking: blocking.length },
  } : snapshot.findings.get(goal)
  /* The same run the room's header reads, among those keeping findings (#890),
     unless the person chose an earlier one to read as history. */
  const live = goalRunOf(goal, goalView, snapshot.flowExecutions, (one) => Boolean(one.findings))
  const runs = goalRunsOf(goal, snapshot.flowExecutions)
  const [chosen, setChosen] = useState<string | null>(null)
  const run = (chosen ? runs.find((one) => one.id === chosen) : undefined) ?? live
  const runView = run ? snapshot.findingRuns.get(run.id) : undefined
  // A finding a run of this Goal raised is decided against that run, whichever one is shown.
  // A finding's decision belongs to the run that raised it, captured when the
  // row opens: a fresh first page may replace the list — and drop a later
  // page's row — while the person's dialog is still in progress (#1091). Not
  // re-checked against this Goal's runs either, which can briefly lack it
  // (#1090); the host judges the decision against the run itself.
  const originRun = opened?.originRun ?? null
  const decideView = originRun ? snapshot.findingRuns.get(originRun) : runView
  // A verdict on a finding outlives the run that raised it while its Goal is open; the host refuses once it is not (or came from a backup).
  const goalOpen = goalView !== undefined && goalView.goal.state === 'open'

  useEffect(() => {
    setRecordFilter('all')
    if (!frozen) void store.loadFindings(goal, 'all')
  }, [store, goal, frozen])

  useEffect(() => {
    if (run) void store.loadFindingRun(goal, run.id)
  }, [store, goal, run?.id])

  useEffect(() => {
    if (originRun && originRun !== run?.id) void store.loadFindingRun(goal, originRun)
  }, [store, goal, originRun, run?.id])

  const filter = state?.filter ?? 'all'
  const setFilter = (next: FindingFilter): void => {
    if (next === filter) return
    if (frozen) setRecordFilter(next)
    else void store.loadFindings(goal, next)
  }

  const boundPr = goalHasBoundPr(snapshot.boardEvidence.get(goal))
  const confirmedPublication = goalView?.goal.findingPublication !== false
  const publicationOn = publicationPending ?? confirmedPublication

  const setPublication = async (enabled: boolean): Promise<void> => {
    if (!goalView) return
    setPublicationPending(enabled)
    setPublicationError(null)
    try {
      await store.setFindingPublication(goal, goalView.goal.revision, enabled)
    } catch (error) {
      setPublicationError(error instanceof Error ? error.message : String(error))
    } finally {
      setPublicationPending(null)
    }
  }

  const rows = state?.rows ?? []
  const loadingFirstPage = !state || (state.loading && rows.length === 0)
  const noFindings = Boolean(state && !loadingFirstPage && !state.problem && !state.error && state.next === null
    && state.totals?.all === 0 && rows.length === 0 && (runView?.open ?? 0) === 0 && (runView?.blocking ?? 0) === 0)
  const reports = runView?.play?.findings ?? []
  const hasCountedFindings = reports.length > 0 || rows.length > 0 || (state?.totals?.all ?? 0) > 0
  const openCount = (state?.totals?.open ?? 0) + reports.filter(one => !one.verdict).length
  const allCount = (state?.totals?.all ?? 0) + reports.length
  // Other runs' open findings stay decidable, each against its own run.
  const fromEarlier = run
    ? rows.filter((one) => one.origin.goal === goal && one.origin.run !== run.id && runs.some((other) => other.id === one.origin.run) &&
      one.lifecycle.state === 'open' && !one.lifecycle.confirmed).length
    : 0

  const owner = usePane()?.paneId ?? ''
  const refusal = record ? RECORD_REASON : runView?.undecidable ?? (!runView || (runView.reason === null && runView.blocking === 0)
    ? 'This Run has no decision waiting' : false)
  useTopBarView(owner, {
    verb: { label: runView?.pendingExceptions.length ? 'Decide findings' : 'Decide this run', quiet: true, disabled: refusal, run: () => setDeciding(true) },
    view: { narrowed: filter !== 'all', content: close => <Menu close={close}>
      {FILTERS.map(one => <MenuToggle key={one} label={FILTER_LABEL[one]} checked={filter === one}
        onChange={() => { setFilter(one); close() }} />)}
    </Menu> },
  }, Boolean(owner))

  return (
    <ToolPane variant="integrated" ground="page" aria-label="Findings">
      <ToolPaneBody bleed>
        <Page width="wide" align="start">
        {!noFindings && (hasCountedFindings || !boundPr) && <Toolbar facts role="group" aria-label="Findings summary">
          {hasCountedFindings && <span><Text role="member">{openCount} open</Text><Text role="muted">{` · ${state?.totals ? `${state.totals.blocking} blocking` : 'blocking not recorded'}${allCount > openCount ? ` · ${allCount} in all` : ''}`}</Text></span>}
          {!boundPr && <Text role="meta" title={record ? undefined : 'These findings stay on this desk until the Team has a pull request.'}>{record ? 'No pull request was bound' : 'No pull request yet'}</Text>}
        </Toolbar>}
        {runs.length > 1 && run && (
          <NativeSelect aria-label="Run" value={run.id} onChange={(event) => setChosen(event.target.value)}>
            {runs.map((one, index) => (
              <option key={one.id} value={one.id}>{goalRunLabel(one, index, runs.length)}</option>
            ))}
          </NativeSelect>
        )}
        {runView && !record && !noFindings && (
          <>
            <FindingRoundStatus view={runView} publicationOn={confirmedPublication} round={run?.document ? reviewRound(run, null) ?? { now: run.rounds.at(-1)?.n ?? 1, of: recordedRoundLimit(run) } : null} />
            {runView.undecidable && <Note>{runView.undecidable}</Note>}
            {!runView.undecidable && <FindingPublications goal={goal} run={runView.run} stamp={runView.stamp} />}
          </>
        )}
        {record && <Note>This Team is wrapped. Its findings are kept as history.</Note>}
        {record && runView && <Note>
          {runPublication(runView, confirmedPublication)?.label}
          {runView.reason ? ` — ${runView.reason}` : ''}
        </Note>}
        {boundPr ? (
          /* A setting is a settings row: its switch keeps the row's end. */
          <Rows>
            <Row
              title="Post closed rounds to the pull request"
              control={
                <Switch
                  checked={publicationOn}
                  disabled={record || publicationPending !== null || !goalView}
                  title={record ? RECORD_REASON : undefined}
                  aria-label="Post closed rounds to the pull request"
                  onCheckedChange={(checked: boolean) => void setPublication(checked)}
                />
              }
            />
          </Rows>
        ) : null}
        {publicationError && (
          <Banner tone="danger" title="This preference could not be saved">{publicationError}</Banner>
        )}
        {!record && fromEarlier > 0 && (
          <Note>
            {`${fromEarlier} open finding${fromEarlier === 1 ? ' here was' : 's here were'} raised by another run of this Team. Open one to decide it yourself; it is decided against the run that raised it.`}
          </Note>
        )}
        {state?.stale && state.error && (
          <Banner tone="danger" title="These findings could not be reloaded">{state.error}</Banner>
        )}
        {runView?.play && <PlayFindings key={runView.run} play={runView.play} goal={goal} run={runView.run}
          editable={goalOpen && !record} filter={filter} />}
        {loadingFirstPage ? (
          <ToolPaneMessage>Reading findings…</ToolPaneMessage>
        ) : state!.problem ? (
          <Banner tone="warning" title="This ledger cannot be shown as complete">{state!.problem}</Banner>
        ) : rows.length === 0 ? (
          reports.some(one => filter === 'all' || (filter === 'open' && !one.verdict)) ? null :
            <EmptyState variant="inline" align="start" title="No findings recorded" />
        ) : (
          <Rows>
            {rows.map((row) => {
              const { state: mark, word } = findingState(row)
              const elsewhere = row.origin.goal !== goal || (run && row.origin.run !== run.id)
              return <RowButton
                key={row.id}
                onClick={() => setOpened({
                  finding: row.id,
                  originRun: row.origin.goal === goal ? row.origin.run : null,
                })}
                kind="record"
                layout="record"
                title={<span title={`#${row.id}`}>{row.title || 'Untitled finding'}</span>}
                desc={elsewhere || row.restored ? [
                  elsewhere ? `Raised in round ${row.origin.round} of another ${row.origin.goal !== goal ? 'Team' : 'run'}` : null,
                  row.restored ? 'From a backup' : null,
                ].filter(Boolean).join(' · ') : undefined}
                control={<StateMark state={mark}>{word}</StateMark>}
              />
            })}
          </Rows>
        )}
        {state?.next && !loadingFirstPage && (
          <Button variant="ghost" size="sm" disabled={state.loadingMore} onClick={() => void store.loadFindings(goal, filter, state.next!)}>
            {state.loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        )}
        </Page>
      </ToolPaneBody>
      {opened && (
        <FindingDetail
          goal={goal}
          finding={opened.finding}
          onClose={() => setOpened(null)}
          {...(decideView ? { decide: decideView, verdictAfterRun: goalOpen } : {})}
        />
      )}
      {deciding && runView && <FindingDecision goal={goal} view={runView} onClose={() => setDeciding(false)} />}
    </ToolPane>
  )
}

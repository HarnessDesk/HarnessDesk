import type { ReactNode } from 'react'
import { RunComparison } from './RunComparison'
import { Button, InlineName, Text, SummaryList, SummaryItem, ChangeStats, ToolGroup, ToolProse, ToolFold } from '../design'
import { reviewRound, teamRunFacts } from '../lib/team-run-facts'
import { runTimeline, currentRunEnd, type RunTimelineInput } from '../lib/run-timeline'
import { sanitizeText } from '../lib/sanitize'
import { openExternal } from '../lib/desktop'
import { fullWhen, shortWhen } from '../lib/when'
import { formatDuration } from '../lib/duration'
import { CheckAllIcon, CommentIcon, CommitIcon, CostIcon, DiffIcon, FlowIcon, FolderIcon, PullRequestIcon, RefreshIcon, RouteIcon, ZapIcon } from './Icons'

/** A commit is read by its first seven characters; anything that is not a hash is said whole. */
const shortRevision = (revision: string): string => /^[0-9a-f]{8,}$/i.test(revision) ? revision.slice(0, 7) : revision

/** A folder path, on any platform, as opposed to a Run target such as `abc1234 on branch feature/retry`. */
const isFolderPath = (at: string): boolean => /^(\/|~[\\/]|[A-Za-z]:[\\/]|\\\\)/.test(at)
/** The last part of a folder path, whichever separator it uses. */
const lastPart = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** What became of the review, said whole: the row's glyph is no name for "Not posted". */
const reviewWords = (label: string): string => label === 'This desk only' ? 'Review kept on this desk'
  : label === 'Not confirmed' ? 'Posting not confirmed' : `Review ${label.charAt(0).toLowerCase()}${label.slice(1)}`

/* A folder is named by its last part, with the whole path as the row's title.
   A Run target is not a path: it is said whole and wraps, so the commit and the
   whole branch stay readable. */
const AtRow = ({ at }: { at: string }) =>
  <SummaryItem label="At" icon={<FolderIcon />} title={sanitizeText(at)}>{sanitizeText(isFolderPath(at) ? lastPart(at) : at)}</SummaryItem>

export const TeamRunFacts = ({ input, number, chooser, at, flowFile, pullRequest, cost, trigger, continuesNumber, originAction, originNote, recordedResult }: {
  input: RunTimelineInput | null; number: number; chooser?: ReactNode; at: string | null
  recordedResult?: string; continuesNumber?: number
  originAction?: ReactNode; originNote?: string
  trigger?: ReactNode; flowFile?: ReactNode; pullRequest?: { number: number; url: string | null } | null; cost?: string | null
}) => {
  if (!input) return <><ToolProse variant="note">No Run recorded.</ToolProse><SummaryList surface="panel" keys="icon" aria-label="Team Run facts">
    {at && <AtRow at={at} />}
    {trigger && <SummaryItem label="Trigger" icon={<ZapIcon />}>{trigger}</SummaryItem>}
  </SummaryList></>
  const facts = teamRunFacts(input), model = runTimeline(input), execution = input.execution
  const request = facts.pr ?? pullRequest
  const link = request?.url
  const end = currentRunEnd(execution)
  /* Only a time that was measured is said: an unknown one is no row at all. */
  const elapsed = execution.startedAt != null && (execution.state === 'running' || end !== null)
    ? formatDuration(Math.max(0, (end ?? Date.now()) - execution.startedAt)) : null
  const round = execution.rounds.at(-1)?.n
  /* A write and its review are one round, as the Flow's summary counts them;
     a Flow with no review loop is counted in its own rounds. */
  const cycle = reviewRound(execution, facts.roundLimit)
  const progress = round == null ? 'Not started' : cycle ? `Round ${cycle.now}${cycle.of === null ? '' : ` of ${cycle.of}`}`
    : `Round ${round}${facts.roundLimit == null ? '' : ` of ${facts.roundLimit}`}`

  /* The card's head already says the Run's state, so no row repeats it; the
     round limit is in Progress, so a budget row would only say it again. */
  return <>
    <SummaryList surface="panel" keys="icon" aria-label="Team Run facts">
      <SummaryItem label="Flow" icon={<FlowIcon />} action={chooser ?? (number > 0 ? <Text role="meta">Run {number}</Text> : undefined)}><InlineName>{facts.flow}</InlineName></SummaryItem>
      {recordedResult && <SummaryItem label={execution.state === 'settled' || execution.state === 'stopped' ? 'Result' : 'State'} icon={<CheckAllIcon />}>{recordedResult}</SummaryItem>}
      {!recordedResult && <SummaryItem label="Progress" icon={<RefreshIcon />}>{progress}</SummaryItem>}
      {trigger && <SummaryItem label="Trigger" icon={<ZapIcon />}>{trigger}</SummaryItem>}
      {at && <AtRow at={at} />}
      {request && <SummaryItem label="Pull request" icon={<PullRequestIcon />} note={facts.stale ? 'Earlier observation' : undefined}
        action={link ? <Button variant="link" size="inline-link" onClick={() => void openExternal(link)}>Open</Button> : undefined}>
        {`#${request.number}`}
      </SummaryItem>}
      {model.header.answer && !request && <SummaryItem label="Answer at" icon={<CommitIcon />} title={sanitizeText(model.header.answer.revision)}>{sanitizeText(shortRevision(model.header.answer.revision))}</SummaryItem>}
      {model.header.publication?.label && <SummaryItem label="Publication" icon={<CommentIcon />}>{reviewWords(model.header.publication.label)}</SummaryItem>}
      {execution.continues && <SummaryItem label="Continues" icon={<RouteIcon />} action={<RunComparison key={execution.id} execution={execution} />}>{continuesNumber ? `Run ${continuesNumber}` : 'an earlier Run'}</SummaryItem>}
    </SummaryList>
    <ToolFold label="Record details">
      {/* A brief is a paragraph, not a value squeezed into a key column. */}
      {execution.brief && <ToolGroup label="Brief"><ToolProse>{sanitizeText(execution.brief)}</ToolProse></ToolGroup>}
      <SummaryList surface="panel" aria-label="Run record details">
        {flowFile && <SummaryItem label="Flow">{flowFile}</SummaryItem>}
        {recordedResult && <SummaryItem label="Progress">{progress}</SummaryItem>}
        {elapsed && <SummaryItem label="Elapsed" title={execution.startedAt != null ? `Started ${fullWhen(execution.startedAt)}` : undefined}>{elapsed}</SummaryItem>}
        {facts.origin !== 'Not recorded' && <SummaryItem label="Started by" action={originAction} note={originNote}>{facts.origin}</SummaryItem>}
        {facts.branch && <SummaryItem label="Branch">{sanitizeText(facts.branch)}</SummaryItem>}
        {facts.checks && <SummaryItem label="Checks" icon={<CheckAllIcon />}>{facts.checks.length ? [...new Set(facts.checks.map(one => one.state))].map(state => `${facts.checks!.filter(one => one.state === state).length} ${state}`).join(' · ') : 'No checks'}</SummaryItem>}
        {facts.changes && <SummaryItem label="Changes" icon={<DiffIcon />}><ChangeStats added={facts.changes.added} removed={facts.changes.removed} /></SummaryItem>}
        {cost && <SummaryItem label="Seat cost" icon={<CostIcon />}>{cost}</SummaryItem>}
        {execution.base && <SummaryItem label="Base" title={sanitizeText(execution.base.at)}>{sanitizeText(`${execution.base.remote} · ${execution.base.branch ?? 'Default branch'} · ${shortRevision(execution.base.at)}`)}</SummaryItem>}
        {facts.revision && <SummaryItem label="Revision" title={sanitizeText(facts.revision)}>{sanitizeText(shortRevision(facts.revision))}</SummaryItem>}
        {facts.idle !== 'Not recorded' && <SummaryItem label="No progress">{facts.idle}</SummaryItem>}
        {execution.startedAt != null && <SummaryItem label="Started" title={fullWhen(execution.startedAt)}>{shortWhen(execution.startedAt, Date.now())}</SummaryItem>}
        {facts.extra && <SummaryItem label="Extra rounds">{sanitizeText(facts.extra)}</SummaryItem>}
      </SummaryList>
    </ToolFold>
  </>
}

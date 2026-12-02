import type { LeadHandback, LeadPullRequest, LeadThread } from '@harnessdesk/protocol'
import { Button, Chip, Dot, Row, Rows } from '../design'
import { openExternal } from '../lib/desktop'
import { sanitizeText } from '../lib/sanitize'
import { BranchIcon, ExternalIcon, PullRequestIcon } from './Icons'

/** A repair may be waiting on its own published head. Neither head can speak for an outside push. */
export const repairOnHead = (pr: LeadPullRequest, repair: LeadHandback | null | undefined) => {
  const head = pr.observedHead ?? pr.head
  if (pr.state !== 'open' || pr.branchOwner === 'person' || !repair) return null
  return (repair.publishedHead ?? repair.head) === head ? repair : null
}

const stages = {
  prepared: 'Repair queued',
  running: 'Repair in progress',
  'awaiting-ci': 'Waiting for CI on the repair',
  completed: 'Repair completed',
  failed: 'Repair failed',
  abandoned: 'Repair abandoned',
  withdrawn: 'Repair withdrawn',
} as const

export const LeadPullRequestStatus = ({ pr, repair, phase, onOpenTeam }: {
  pr: LeadPullRequest
  repair: LeadHandback | null
  phase: LeadThread['state']
  onOpenTeam: (team: string) => void
}) => {
  const head = pr.observedHead ?? pr.head
  const check = pr.check?.head === head ? pr.check : null
  const review = pr.review?.head === head ? pr.review : null
  const open = pr.state === 'open'
  const url = `https://github.com/${pr.repository}/pull/${pr.number}`
  const checks = check?.state === 'absent' ? 'No checks reported' : check ? `Checks ${check.state}` : 'Checks not confirmed'
  const reviewText = review ? { approved: 'Latest review approved', commented: 'Latest review left a comment', 'changes-requested': 'Latest review requested changes' }[review.state] : 'Review not confirmed'
  const checkTone = check?.state === 'failed' ? 'danger' : check?.state === 'passed' ? 'success' : check?.state === 'pending' ? 'warning' : 'neutral'
  const reviewTone = review?.state === 'approved' ? 'success' : review?.state === 'changes-requested' ? 'warning' : 'neutral'
  const ownership = pr.branchOwner === 'person' ? 'Your branch' : 'Lead branch'
  const active = phase === 'running' && repair?.stage === 'running'
  const repairState = phase === 'waiting-for-user' ? 'Waiting for you' :
    phase === 'stopped' ? 'Goal stopped' : repair?.stage === 'running' && phase !== 'running' ? 'Repair recorded' : repair && stages[repair.stage]
  return <section aria-label="Tracked pull request" data-slot="lead-pr-status" className="min-w-0">
    <Rows>
      <Row title={<Button variant="link" size="inline-link" title={head} onClick={() => openExternal(url)}>
        <PullRequestIcon size={16} /><span className="break-all">{pr.repository} #{pr.number}</span><ExternalIcon size={12} />
      </Button>} desc={<span className="inline-flex max-w-full items-center gap-1">
        <BranchIcon size={12} /><span className="truncate">{sanitizeText(pr.branch)}</span><span>·</span><code>{head.slice(0, 7)}</code>
      </span>} control={<Chip variant="quiet" tone={pr.state === 'merged' ? 'brand' : 'neutral'}>{open ? ownership : pr.state === 'merged' ? 'Merged' : 'Closed'}</Chip>} />
      {open && <>
        <Row title={<span className="inline-flex items-center gap-2"><Dot tone={checkTone} />{checks}</span>} desc={check?.state === 'failed' && check.failedCheckNames?.length ? <ul className="m-0 list-none p-0">
          {check.failedCheckNames.map(name => <li key={name} className="break-words">{sanitizeText(name)}</li>)}
        </ul> : undefined} control={<Button variant="ghost" size="sm" onClick={() => openExternal(`${url}/checks`)}>View checks<ExternalIcon size={12} /></Button>} />
        <Row density="compact" title={<span className="inline-flex items-center gap-2"><Dot tone={reviewTone} />{reviewText}</span>} />
        {repair ? <Row title={active ? <span data-slot="lead-live-line" data-kind="handback">{`Repairing ${repair.kind === 'checks' ? 'checks' : 'review comments'} · round ${repair.round}`}</span> : repairState}
          desc={active ? undefined : `${repair.kind === 'checks' ? 'Check repair' : 'Review feedback'} · round ${repair.round}`}
          control={<Button variant="outline" size="sm" onClick={() => onOpenTeam(repair.teamId)}>Open repair Team</Button>} /> :
          pr.branchOwner === 'person' && <Row title="Automatic repairs paused" />}
      </>}
    </Rows>
  </section>
}

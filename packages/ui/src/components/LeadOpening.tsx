import type { LeadOpeningJob } from '../lib/lead-opening'
import { Button, Row, Rows } from '../design'
import { sanitizeText } from '../lib/sanitize'

/** Choosing a suggestion edits the composer. Sending stays with its existing send action. */
export const LeadOpening = ({ jobs, pending, hasDraft, onUse }: {
  readonly jobs: readonly LeadOpeningJob[]
  readonly pending: boolean
  readonly hasDraft: boolean
  readonly onUse: (goal: string) => void
}) => jobs.length ? <Rows>
  {jobs.map(job => <Row key={job.id} title={sanitizeText(job.title)} tooltip={sanitizeText(job.goal)} control={
    <Button variant="outline" size="sm" disabled={pending} aria-label={`${hasDraft ? 'Add to draft' : 'Use goal'}: ${sanitizeText(job.title)}`} onClick={() => onUse(job.goal)}>
      {hasDraft ? 'Add to draft' : 'Use goal'}
    </Button>
  } />)}
</Rows> : null

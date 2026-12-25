import type { LeadOpeningJob } from '../lib/lead-opening'
import { ListRow, ListRows, OutcomeMark, Text } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { AlertIcon, NotSoIcon, ReviewIcon } from './Icons'

const MARKS = { failed: <OutcomeMark tone="danger"><NotSoIcon size={16} /></OutcomeMark>, stalled: <AlertIcon size={16} />, finished: <ReviewIcon size={16} /> } as const

/**
 * What the desk already sees waiting in the open project, above an empty composer. Pressing one puts its words in the
 * box, where the person can change them: nothing is sent.
 */
export const LeadOpening = ({ jobs, project, pending, hasDraft, onUse }: {
  readonly jobs: readonly LeadOpeningJob[]
  readonly project?: string
  readonly pending: boolean
  readonly hasDraft: boolean
  readonly onUse: (goal: string) => void
}) => jobs.length ? <ListRows size="sm" aria-label="Suggestions">
  {jobs.map(job => { const title = sanitizeText(job.title); return <ListRow key={job.id} as="button" size="sm" interactive={!pending} aria-disabled={pending || undefined} aria-label={`${hasDraft ? 'Add to draft' : 'Use'}: ${title}`}
    title={title} lead={MARKS[job.kind]} trail={project && <Text role="meta">{project}</Text>} onClick={() => { if (!pending) onUse(job.goal) }} /> })}
</ListRows> : null

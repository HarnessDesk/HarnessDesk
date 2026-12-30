import type { ReactNode } from 'react'

import { CommentIcon, NotSoIcon, TodoDoneIcon, UnknownIcon, UserIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { ListRow, ListRows } from '../ui/list-row'
import { DecisionActionGroup, DecisionCard } from './DecisionCard'
import { Dot, OutcomeMark, Spinner, Text } from './Settings'

/*
 * What the Lead had done, drawn from plain values: no store, no protocol, and every word goes in as text. Each action is
 * a callback that may be left out, and a card without them only shows.
 */

/** What a line's mark is drawn as. `opinion` is another agent's word, never a tick. */
export type LeadProofLook = 'shown' | 'failed' | 'opinion' | 'against' | 'person' | 'waived' | 'missing' | 'running'

/** A tick is the desk's own finding or the person's word. Another agent's word is a speech bubble, never a tick. */
const PROOF_MARKS: Readonly<Record<LeadProofLook, ReactNode>> = {
  shown: <OutcomeMark tone="success"><TodoDoneIcon size={16} /></OutcomeMark>,
  person: <OutcomeMark tone="success"><UserIcon size={16} /></OutcomeMark>,
  failed: <OutcomeMark tone="danger"><NotSoIcon size={16} /></OutcomeMark>,
  against: <OutcomeMark tone="warning"><CommentIcon size={16} /></OutcomeMark>,
  opinion: <CommentIcon size={16} />,
  missing: <OutcomeMark tone="warning"><UnknownIcon size={16} /></OutcomeMark>,
  waived: <OutcomeMark><TodoDoneIcon size={16} /></OutcomeMark>,
  running: <Spinner aria-hidden />,
}

export interface LeadProofRow {
  readonly id: string
  /** What the person asked for. */
  readonly text: string
  readonly look: LeadProofLook
  /** The few words at the end of the row. */
  readonly label: string
  readonly detail?: string
  /** Nothing settles it yet: the row offers how. */
  readonly open?: boolean
  /** Only somebody looking can tell, so no check is offered. */
  readonly byLook?: boolean
}

/**
 * Finished work, read back against what the person asked for: one row for each thing, and what shows it is done.
 * Without rows it is work nobody checked, and says so.
 */
export const LeadProof = ({ id, title, count = 'Not checked', rows, busy = null, error, actions, onCheck, onChecked, onNotNeeded, children }: {
  readonly id: string
  readonly title: string
  /** How many are shown, in words: "2 of 5 shown". */
  readonly count?: string
  readonly rows?: readonly LeadProofRow[]
  /** The row at work: the others wait for it. */
  readonly busy?: string | null
  readonly error?: string | null
  /** The doors under the card: the chat, the changes, the pull request. */
  readonly actions?: ReactNode
  readonly onCheck?: (row: string) => void
  readonly onChecked?: (row: string) => void
  readonly onNotNeeded?: (row: string) => void
  readonly children?: ReactNode
}) => {
  // One act is the loud one: the first row nothing shows yet. One another agent said yes to can wait.
  const first = rows?.find(row => row.open && row.look !== 'opinion')?.id
  // An open line that can be settled here records the person's word. Without one the card only opens things.
  const asks = rows?.some(row => row.open && (onChecked || onNotNeeded || onCheck && !row.byLook))
  return <DecisionCard request={asks ? id : undefined} heading={title} aside={<Text role="meta" numeric>{count}</Text>} data-lead-proof={id} actions={actions}>
    {rows && <ListRows surface="decision" aria-label="What you asked for">{rows.map(row => {
      const check = row.byLook ? undefined : onCheck
      return <ListRow key={row.id} size="sm" data-proof-line={row.id} data-proof={row.look} lead={PROOF_MARKS[row.look]} title={row.text} wrapTitle
        subtitle={row.detail} wrapSubtitle subtitleLayout="below" trail={<Text role="meta">{row.label}</Text>}
        meta={row.open && (check || onChecked || onNotNeeded) ? <DecisionActionGroup>
          {check && <Button size="sm" variant={row.id === first ? 'default' : 'outline'} disabled={busy !== null} aria-busy={busy === row.id} data-answer="" aria-label={`Check it: ${row.text}`} onClick={() => check(row.id)}>Check it</Button>}
          {onChecked && <Button size="sm" variant={!check && row.id === first ? 'default' : 'outline'} disabled={busy !== null} data-answer="" aria-label={`I checked it: ${row.text}`} onClick={() => onChecked(row.id)}>I checked it</Button>}
          {onNotNeeded && <Button size="sm" variant="outline" disabled={busy !== null} data-answer="" aria-label={`Not needed: ${row.text}`} onClick={() => onNotNeeded(row.id)}>Not needed</Button>}
        </DecisionActionGroup> : undefined} />
    })}</ListRows>}
    {error && <Text as="p" role="muted" tone="warning">{error}</Text>}
    {children}
  </DecisionCard>
}

/** Where a piece of work stands. `finished` is done with something still not shown; `to-check` is not closed yet and says what is shown. */
export type LeadWorkLook = 'needs-you' | 'working' | 'to-check' | 'finished' | 'done'

/** Where work stands, at the end of its row: the same marks the rest of the app draws. */
export const LeadWorkMark = ({ look }: { readonly look: LeadWorkLook }) => look === 'needs-you' ? <Dot tone="warning" role="img" aria-label="Needs you" />
  : look === 'working' ? <Spinner size="sm" aria-label="Working" />
  : look === 'to-check' ? <OutcomeMark><UnknownIcon /></OutcomeMark>
  : <OutcomeMark tone={look === 'done' ? 'success' : 'neutral'} aria-label="Done"><TodoDoneIcon /></OutcomeMark>

export interface LeadJob {
  readonly id: string
  readonly title: string
  /** Who has it: an agent's mark, or a Team's. */
  readonly mark: ReactNode
  /** The project, what it waits for, how much is shown. */
  readonly facts?: readonly string[]
  /** Absent where there is nothing to say. */
  readonly look?: LeadWorkLook
  readonly onOpen?: () => void
}

/** The jobs a reply handed out, under it: who has each one, in which project, and where it stands now. */
export const LeadJobList = ({ jobs }: { readonly jobs: readonly LeadJob[] }) => <Card variant="plate" spacing="flush" data-slot="lead-jobs">
  <ListRows aria-label="Jobs">{jobs.map(job => <ListRow key={job.id} as={job.onOpen ? 'button' : 'div'} data-lead-job={job.id} lead={job.mark} title={job.title} wrapTitle
    subtitle={job.facts?.join(' · ') || undefined} wrapSubtitle trail={job.look && <LeadWorkMark look={job.look} />} interactive={!!job.onOpen} onClick={job.onOpen} />)}</ListRows>
</Card>

import { useId, useState, type ReactNode } from 'react'

import { Button } from '../ui/button'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { Chip, RowButton, Rows, Text } from './Settings'
import { IssueMark, issueSummary } from './Menu'
import styles from './AgentCatalogue.module.css'

/** A responsive catalogue of reusable roles; the host remains the authority for their seats. */
export const AgentCatalogue = ({ children }: { readonly children: ReactNode }) =>
  /* `Rows` names itself `data-slot="rows"`; the page contract reads that slot to hold a
     card's row titles to one edge, so the catalogue keeps its own name in an attribute. */
  <Rows data-agent-catalogue="">{children}</Rows>

export interface AgentCatalogueCardProps {
  readonly name: string
  readonly description: string
  readonly face: ReactNode
  /** The observed seat label, including its model and effort when the runtime named them. */
  readonly runtime?: string | null
  /** Why that seat: the role's own order of runtimes, on hover. */
  readonly runtimeTitle?: string
  readonly ceiling?: ReactNode
  readonly status?: string | null
  readonly problem?: string | null
  readonly broken?: boolean
  readonly onOpen: () => void
}

/** One role, its purpose, and its actual seating result, each with a distinct place. */
export const AgentCatalogueCard = ({ name, description, face, runtime, runtimeTitle, ceiling, status, problem, broken = false, onOpen }: AgentCatalogueCardProps) => {
  const descriptionId = useId()
  const runtimeId = useId()
  const stateId = useId()
  const problemId = useId()
  return <RowButton kind="record" layout="record" data-slot="agent-card" onClick={onOpen}
    aria-label={name} aria-describedby={[description && descriptionId, runtime && runtimeId, (status || ceiling) && stateId, problem && problemId].filter(Boolean).join(' ') || undefined}
    face={<span data-slot="agent-card-face" className="flex">{face}</span>}
    title={<span data-slot="agent-card-title">{name}</span>}
    desc={<>
      {description && <span id={descriptionId} data-slot="agent-card-description" className="block text-pretty [overflow-wrap:anywhere]"><Text role="muted">{description}</Text></span>}
      {runtime && <span id={runtimeId} data-slot="agent-card-runtime" className="block [overflow-wrap:anywhere]" {...(runtimeTitle ? { title: runtimeTitle } : {})}><Text role="meta">{runtime}</Text></span>}
      {problem && <><span id={problemId} className="sr-only">{problem}</span><Text role="meta" aria-hidden="true" className="block [overflow-wrap:anywhere]">{issueSummary(problem)}</Text></>}
    </>}
    control={(status || ceiling || problem) ? <span data-slot="agent-card-state" className={styles.state}>
      {(status || ceiling) && <span id={stateId} data-slot="agent-card-state-reading" className="inline-flex">
        {status ? <Chip tone={problem ? broken ? 'danger' : 'warning' : 'neutral'} size="sm">{status}</Chip> : ceiling}
      </span>}
      {problem && <IssueMark message={problem} tone={broken ? 'danger' : 'warning'} />}
    </span> : undefined} />
}

/** Sources and lower-precedence copies stay available without repeating source paragraphs between role cards. */
export const AgentCatalogueSources = ({ children }: { readonly children: ReactNode }) => {
  const [open, setOpen] = useState(false)
  const contentId = useId()
  return <div data-slot="agent-catalogue-sources" className={styles.sources}>
    <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen(value => !value)}>
      <DisclosureChevron open={open} />Sources and precedence
    </Button>
    {open && <div id={contentId} className={styles.sourceContent}>{children}</div>}
  </div>
}

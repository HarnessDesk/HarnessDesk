import type { ComponentProps } from 'react'

import { Chip, Dot } from './Settings'

export type SidebarMenuStateProps = {
  label: string
  /** A fuller explanation shown on hover when the state label needs a next step. */
  title?: string
  tone: NonNullable<ComponentProps<typeof Chip>['tone']>
  state: ComponentProps<typeof Dot>['state']
  /** Fold the full label to its compact mark at narrow row widths. */
  compactAtNarrow?: boolean
  /** Use the priority mark when the row has one fixed trailing slot. */
  compact?: boolean
}

/**
 * What each sidebar state mark means, said on hover. The marks are a dot, a
 * spinner or a red dot with no word beside them, so the hover is the only
 * place a newcomer learns the colours; a state the person acts on says what to do.
 */
export const ROW_STATE_TITLE = {
  needsYou: 'Needs you: waiting for your approval or answer. Open it to reply.',
  approval: 'Waiting for your approval. Open it to allow or decline.',
  answer: 'Waiting for your answer. Open it to reply.',
  merge: 'The merge you asked for stopped. Open it to see why.',
  new: 'New: finished since you last opened it. Open it to read the result.',
  working: 'Working: the agent is running now.',
  failed: 'Failed: the last turn stopped with an error. Open it to see why.',
  folderGone: 'The transcript can still be read, but nothing more can be sent here. Start a new conversation in an existing folder to go on.',
} as const

/** Orange limit means a person waits; blue new means unseen news.
 * A quiet conversation or room state ends on the inset rail and folds to a dot for its own row's actions. */
export const SidebarMenuState = ({ label, title = label, tone, state, compactAtNarrow = false, compact = false }: SidebarMenuStateProps) => (
  <span data-slot="sidebar-menu-state" data-sidebar-menu-state="" role="img" aria-label={label} title={title}
    {...(compactAtNarrow ? { 'data-compact-at-narrow': '' } : {})}
    className="inline-flex min-w-0 shrink-0 items-center">
    {compact ? <Dot state={state} variant="navigation" /> : <>
    <span data-sidebar-menu-state-full aria-hidden="true" className="inline-flex min-w-0"><Chip tone={tone} variant="quiet">{label}</Chip></span>
    <span data-sidebar-menu-state-compact aria-hidden="true" className="hidden shrink-0"><Dot state={state} variant="navigation" /></span>
    </>}
  </span>
)

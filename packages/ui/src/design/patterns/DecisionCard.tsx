import { useId, type ComponentProps, type ReactNode } from 'react'
import { cn } from '../../lib/utils'
import type { DialogTitle } from '../ui/dialog'
import { useAnswerPress } from '../ui/answer-press'
import { Card } from '../ui/card'

type DecisionContentProps = {
  heading: ReactNode
  mark?: ReactNode
  aside?: ReactNode
  actions: ReactNode
  children?: ReactNode
  options?: ReactNode
  choicesSlot?: string
  beforeActions?: ReactNode
  /** Names the request these actions answer. Given one, they take no press of
      the pointer until they have stood where they are (`useAnswerPress`). */
  request?: string
}

const actionRow = 'flex min-w-0 flex-wrap items-center gap-2 empty:hidden [&>button]:h-auto [&>button]:min-h-(--hd-btn-h-sm) [&>button]:max-w-full [&>button]:whitespace-normal'

/** Secondary choices can move to the next line together. */
export const DecisionActionGroup = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn(actionRow, className)}>{children}</div>
)

/** Shared reading order for inline decisions and the pane-local approval dialog. */
export const DecisionCardContent = ({ heading, mark, aside, actions, children, options, choicesSlot, beforeActions, request, headingId, titleAs: Title = 'h2' }: DecisionContentProps & {
  headingId?: string
  titleAs?: 'h2' | typeof DialogTitle
}) => {
  const press = useAnswerPress(request)
  return <div data-part="decision" data-asks={request === undefined ? undefined : ''} ref={press.ref} {...press.guard} className="flex min-w-0 items-start gap-2 wrap-anywhere">
    {mark && <span className="flex h-(--hd-line-lg) shrink-0 items-center">{mark}</span>}
    <div data-part="decision-body" className="flex min-w-0 flex-1 flex-col gap-2">
      <header className="flex min-w-0 items-start gap-2">
        <Title id={headingId} className="min-w-0 flex-1 text-lg leading-(--hd-line-lg) font-semibold">{heading}</Title>
        {aside}
      </header>
      {children && <div data-part="decision-evidence" className="min-w-0 empty:hidden">{children}</div>}
      {beforeActions}
      <div data-slot={choicesSlot} data-part="decision-actions" className={actionRow}>{actions}</div>
      {options}
    </div>
  </div>
}

/** An inline decision keeps the question, its evidence and the actions together.
 * The card foundation supplies the surface, edge, corners and inset. */
export const DecisionCard = ({ heading, mark, aside, actions, children, options, choicesSlot, beforeActions, request, className, ...props }: DecisionContentProps & Omit<ComponentProps<'section'>, 'title'>) => {
  const titleId = useId()
  return <Card as="section" variant="plate" aria-labelledby={titleId} data-slot="decision-card" data-decision-card=""
    className={cn('min-w-0 rounded-(--hd-notice-radius) p-(--hd-inset-card)', className)} {...props}>
    <DecisionCardContent headingId={titleId} heading={heading} mark={mark} aside={aside} actions={actions} choicesSlot={choicesSlot} options={options} beforeActions={beforeActions} request={request}>
      {children}
    </DecisionCardContent>
  </Card>
}

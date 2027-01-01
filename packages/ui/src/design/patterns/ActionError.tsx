import { useId, useState, type ReactNode } from 'react'

import { AlertIcon, InfoIcon } from '../../components/Icons'
import { Alert, AlertContent, AlertDescription } from '../ui/alert'
import { Button } from '../ui/button'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { cn } from '@/lib/utils'

/**
 * Reports that an action the person just took failed, together with the reason.
 * Use `Field`'s error instead when the problem belongs to one field.
 *
 * `action` is the one thing that helps, when there is one — a sign-in, another
 * try — beside the reason, as a quiet button: the failure is the news, the
 * remedy an offer. One at most; a failure with two remedies has not decided
 * what it was.
 *
 * `tone="neutral"` is for a stop that was nobody's failure (a quit cut the
 * turn): the same reason and the same one offer, drawn quietly and announced
 * politely as a status.
 */
const ActionError = ({
  children,
  className,
  action,
  details,
  tone = 'danger',
  ...rest
}: {
  children: ReactNode
  className?: string
  tone?: 'danger' | 'neutral'
  'data-turn-stopped'?: boolean
  action?: { readonly label: string; readonly onSelect: () => void; readonly disabled?: boolean; readonly title?: string }
  /** `revealed` shows them whatever their fold says: they hold what is being looked for. */
  details?: { readonly label: string; readonly content: ReactNode; readonly revealed?: boolean }
}) => {
  const detailsId = useId()
  const [opened, setExpanded] = useState(false)
  const expanded = opened || Boolean(details?.revealed)
  return (
    <Alert tone={tone} role={tone === 'danger' ? 'alert' : 'status'} className={cn(action && !details && 'items-center', className)} {...rest}>
      {tone === 'danger' ? <AlertIcon /> : <InfoIcon />}
      <AlertContent>
        <AlertDescription>{children}</AlertDescription>
        {details && <>
          <Button type="button" variant="ghost" size="sm" className="self-start px-0"
            aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
            <DisclosureChevron open={expanded} />{details.label}
          </Button>
          <AlertDescription id={detailsId} hidden={!expanded}>{details.content}</AlertDescription>
        </>}
      </AlertContent>
      {action ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={action.disabled}
          {...(action.title ? { title: action.title } : {})}
          onClick={action.onSelect}
        >
          {action.label}
        </Button>
      ) : null}
    </Alert>
  )
}

export { ActionError }

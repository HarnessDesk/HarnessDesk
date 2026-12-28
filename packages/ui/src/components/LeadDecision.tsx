import { useRef, useState, type ReactNode } from 'react'
import { ApprovalDialog, pressRefused, type ApprovalDialogAction } from '../design'
import { AlertIcon, DiffIcon } from './Icons'
import { useApprovalKeys } from './use-approval-keys'

/** Lead decisions use the session's docked approval surface and keyboard policy. */
export const LeadDecision = ({ id, type, title, pending, onApprove, onDecline, onOpenPr, approveLabel = 'Approve', link, focusRef, detail, evidence }: {
  readonly onOpenPr?: () => void
  readonly evidence?: ReactNode
  readonly detail?: string
  readonly id: string; readonly type?: string; readonly title: string; readonly pending: boolean
  readonly onApprove?: () => void; readonly onDecline?: () => void; readonly approveLabel?: 'Approve' | 'Accept' | 'Reclaim branch'
  readonly link?: { readonly label: string; readonly run: () => void }
  readonly focusRef?: (node: HTMLElement | null) => void
}) => {
  const scope = useRef<HTMLDivElement>(null), typedThrough = useRef(0), deliberateUntil = useRef(0)
  const review = type === 'result' && Boolean(link)
  const [expanded, setExpanded] = useState(false)
  const actions: ApprovalDialogAction[] = [
    ...(link ? [{ id: 'open', label: link.label, icon: review ? <DiffIcon /> : undefined, shortcut: 1, placement: 'safe' as const, opens: true, onSelect: link.run }] : []),
    ...(onApprove ? [{ id: 'approve', label: approveLabel, shortcut: link ? 3 : 2, placement: 'proceed' as const, disabled: pending, pending, onSelect: onApprove }] : []),
    ...(onDecline ? [{ id: 'decline', label: 'Decline', shortcut: link ? 2 : 1, placement: 'safe' as const, disabled: pending, pending, onSelect: onDecline }] : []),
    ...(onOpenPr ? [{ id: 'open-pr', label: 'Accept and open PR', shortcut: 4, placement: 'proceed' as const, disabled: pending, pending, onSelect: onOpenPr }] : []),
  ]
  useApprovalKeys(scope, true, true, review && !expanded ? actions.filter(action => action.id !== 'open-pr') : actions, pending ? undefined : onDecline, typedThrough)
  return <div onFocusCapture={event => {
    if ((event.target as HTMLElement).dataset.slot === 'approval-card' && Date.now() >= deliberateUntil.current) typedThrough.current = Date.now() + 500
    deliberateUntil.current = 0
  }} onPointerDownCapture={event => { if (pressRefused(event.nativeEvent)) return; deliberateUntil.current = Date.now() + 500; typedThrough.current = 0 }} data-lead-decision={id} data-lead-decision-type={type}><ApprovalDialog ref={node => { scope.current = node; focusRef?.(node) }} title={title} icon={review ? null : <AlertIcon />} focused={false} focusKey={id} placement="docked" dockPrimaryAction={type === 'result' && link ? 'open' : undefined} review={review ? { disclosure: 'Publication options', actionId: 'open-pr', expanded, toggle: () => setExpanded(value => !value) } : undefined} actions={actions}>{evidence ?? detail ?? null}</ApprovalDialog></div>
}

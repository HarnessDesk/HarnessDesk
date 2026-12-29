import { useRef, useState, type ReactNode } from 'react'
import { ApprovalDialog, type ApprovalDialogAction } from '../design'
import { AlertIcon, DiffIcon } from './Icons'
import { NO_KEY, YES_KEY } from '../lib/approval-order'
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
  const scope = useRef<HTMLDivElement>(null)
  const review = type === 'result' && Boolean(link)
  const [expanded, setExpanded] = useState(false)
  const actions: ApprovalDialogAction[] = [
    ...(link ? [{ id: 'open', label: link.label, icon: review ? <DiffIcon /> : undefined, placement: 'safe' as const, opens: true, onSelect: link.run }] : []),
    ...(onApprove ? [{ id: 'approve', label: approveLabel, shortcut: YES_KEY, placement: 'proceed' as const, disabled: pending, pending, onSelect: onApprove }] : []),
    ...(onDecline ? [{ id: 'decline', label: 'Decline', shortcut: NO_KEY, placement: 'safe' as const, disabled: pending, pending, onSelect: onDecline }] : []),
    ...(onOpenPr ? [{ id: 'open-pr', label: 'Accept and open PR', placement: 'proceed' as const, disabled: pending, pending, onSelect: onOpenPr }] : []),
  ]
  useApprovalKeys(scope, true, actions, pending ? undefined : onDecline, false)
  return <div data-lead-decision={id} data-lead-decision-type={type}><ApprovalDialog ref={node => { scope.current = node; focusRef?.(node) }} title={title} icon={review ? null : <AlertIcon />} focused={false} focusKey={id} placement="docked" dockPrimaryAction={type === 'result' && link ? 'open' : undefined} review={review ? { disclosure: 'Publication options', actionId: 'open-pr', expanded, toggle: () => setExpanded(value => !value) } : undefined} actions={actions}>{evidence ?? detail ?? null}</ApprovalDialog></div>
}

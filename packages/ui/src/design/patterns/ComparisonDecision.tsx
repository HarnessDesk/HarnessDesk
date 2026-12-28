import { useId, type ReactNode } from 'react'
import { DecisionCard } from './DecisionCard'
import { CardViewport } from '../ui/card'
import { Button } from '../ui/button'
import { Text } from './Settings'
import { CheckIcon, RefreshIcon } from '../../components/Icons'
import { IconTile } from '../ui/icon-tile'

/** A recorded recommendation and the person's next decision, above the shared composer. */
export const ComparisonDecision = ({ title, reason, primaryLabel, primaryRefusal, primaryOpens = false, onPrimary, onRefresh, refreshLabel = 'Refresh merge destination', onCompare, compareRefusal, keepLabel, onKeep }: {
  title: string
  reason?: ReactNode
  primaryLabel: string
  primaryRefusal?: string
  /** The primary action only opens its question, so it takes a press at once. */
  primaryOpens?: boolean
  onPrimary?: () => void
  onRefresh?: () => void
  refreshLabel?: string
  /** Absent when there is nothing to compare, such as attempts that changed no file. */
  onCompare?: () => void
  compareRefusal?: string
  keepLabel?: string
  onKeep?: () => void
}) => {
  const compareHint = useId()
  const primaryHint = useId()
  return <DecisionCard data-slot="comparison-decision" role="group" request={title}
    heading={title} mark={<IconTile size="sm" tone="success" aria-hidden><CheckIcon size={14} /></IconTile>}
    actions={<>
      {onCompare && <Button data-free="" variant="outline" size="sm" disabled={Boolean(compareRefusal)} title={compareRefusal} aria-describedby={compareRefusal ? compareHint : undefined} onClick={onCompare}>Compare changes</Button>}
      {onPrimary && <Button {...(primaryOpens ? { 'data-free': '' } : {})} size="sm" disabled={Boolean(primaryRefusal)} title={primaryRefusal} aria-describedby={primaryRefusal ? primaryHint : undefined} onClick={onPrimary}>{primaryLabel}</Button>}
      {onKeep && keepLabel && <Button variant="quiet" size="sm" onClick={onKeep}>{keepLabel}</Button>}
      {onRefresh && <Button data-free="" variant="ghost" size="icon-sm" aria-label={refreshLabel} title={refreshLabel} onClick={onRefresh}><RefreshIcon /></Button>}
    </>}>
    {reason && <CardViewport size="lines" maxLines={4} tabIndex={0} aria-label="Judge reason"><Text role="muted" as="div">{reason}</Text></CardViewport>}
    {onCompare && compareRefusal && <Text as="p" role="meta" id={compareHint}>{compareRefusal}</Text>}
    {primaryRefusal && <Text as="p" role="meta" id={primaryHint}>{primaryRefusal}</Text>}
  </DecisionCard>
}

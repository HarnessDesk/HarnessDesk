import { useId, type ReactNode } from 'react'
import { DecisionCard } from './DecisionCard'
import { CardViewport } from '../ui/card'
import { Button } from '../ui/button'
import { Text } from './Settings'
import { CheckIcon, RefreshIcon } from '../../components/Icons'
import { IconTile } from '../ui/icon-tile'

/** A recorded recommendation and the person's next decision, above the shared composer. */
export const ComparisonDecision = ({ title, reason, mergeLabel, mergeRefusal, onMerge, onRefresh, onCompare, compareRefusal, keepLabel, onKeep }: {
  title: string
  reason?: ReactNode
  mergeLabel: string
  mergeRefusal?: string
  onMerge?: () => void
  onRefresh?: () => void
  onCompare: () => void
  compareRefusal?: string
  keepLabel?: string
  onKeep?: () => void
}) => {
  const compareHint = useId()
  const mergeHint = useId()
  return <DecisionCard data-slot="comparison-decision" role="group"
    heading={title} mark={<IconTile size="sm" tone="success" aria-hidden><CheckIcon size={14} /></IconTile>}
    actions={<>
      <Button variant="outline" size="sm" disabled={Boolean(compareRefusal)} title={compareRefusal} aria-describedby={compareRefusal ? compareHint : undefined} onClick={onCompare}>Compare changes</Button>
      {onMerge && <Button size="sm" disabled={Boolean(mergeRefusal)} title={mergeRefusal} aria-describedby={mergeRefusal ? mergeHint : undefined} onClick={onMerge}>{mergeLabel}</Button>}
      {onKeep && keepLabel && <Button variant="quiet" size="sm" onClick={onKeep}>{keepLabel}</Button>}
      {onRefresh && <Button variant="ghost" size="icon-sm" aria-label="Refresh merge destination" title="Refresh destination" onClick={onRefresh}><RefreshIcon size={14} /></Button>}
    </>}>
    {reason && <CardViewport size="lines" maxLines={4} tabIndex={0} aria-label="Judge reason"><Text role="muted" as="div">{reason}</Text></CardViewport>}
    {compareRefusal && <Text as="p" role="meta" id={compareHint}>{compareRefusal}</Text>}
    {onMerge && mergeRefusal && <Text as="p" role="meta" id={mergeHint}>{mergeRefusal}</Text>}
  </DecisionCard>
}

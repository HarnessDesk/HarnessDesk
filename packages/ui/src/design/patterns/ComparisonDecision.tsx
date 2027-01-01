import { useId, type ReactNode } from 'react'
import { DecisionCard } from './DecisionCard'
import { CardViewport } from '../ui/card'
import { Button } from '../ui/button'
import { Text } from './Settings'
import { CaretIcon, CheckIcon, RefreshIcon } from '../../components/Icons'
import { Menu, MenuItem } from './Menu'
import { Popover } from './Popover'
import { IconTile } from '../ui/icon-tile'

/** One of several attempts a thing can be done with, and why it cannot when it cannot. */
export interface ComparisonChoice { readonly label: string; readonly refusal?: string | undefined; readonly run: () => void }

/** One of two is a button that names it; among more, one button opens them. */
const Choices = ({ one, many, variant, choices }: {
  readonly one: string | undefined; readonly many: string; readonly variant: 'outline' | 'quiet'; readonly choices: readonly ComparisonChoice[]
}) => {
  if (!choices.length) return null
  if (choices.length === 1 && one) return <Button {...(variant === 'outline' ? { 'data-free': '' } : {})} variant={variant} size="sm" disabled={Boolean(choices[0]!.refusal)} title={choices[0]!.refusal} onClick={choices[0]!.run}>{one}</Button>
  return <Popover title={many} aria-label={many} icons="none" label={<>{many}<CaretIcon /></>} triggerVariant={{ variant, size: 'sm' }}>{close => <Menu close={close}>
    {choices.map(choice => <MenuItem key={choice.label} label={choice.label} disabled={choice.refusal} onSelect={() => { choice.run(); close() }} />)}
  </Menu>}</Popover>
}

/** A recorded recommendation and the person's next decision, above the shared composer. */
export const ComparisonDecision = ({ title, reason, primaryLabel, primaryRefusal, primaryOpens = false, onPrimary, onRefresh, refreshLabel = 'Refresh merge destination', compare = [], keep = [] }: {
  title: string
  reason?: ReactNode
  primaryLabel: string
  primaryRefusal?: string
  /** The primary action only opens its question, so it takes a press at once. */
  primaryOpens?: boolean
  onPrimary?: () => void
  onRefresh?: () => void
  refreshLabel?: string
  /** What the chosen attempt can be compared with. Empty when there is nothing to compare, such as attempts that changed no file. */
  compare?: readonly ComparisonChoice[]
  /** The attempts that can be kept in its place. */
  keep?: readonly ComparisonChoice[]
}) => {
  const primaryHint = useId()
  return <DecisionCard data-slot="comparison-decision" role="group" request={title}
    heading={title} mark={<IconTile size="sm" tone="success" aria-hidden><CheckIcon size={14} /></IconTile>}
    actions={<>
      <Choices one="Compare changes" many="Compare" variant="outline" choices={compare} />
      {onPrimary && <Button {...(primaryOpens ? { 'data-free': '' } : {})} size="sm" disabled={Boolean(primaryRefusal)} title={primaryRefusal} aria-describedby={primaryRefusal ? primaryHint : undefined} onClick={onPrimary}>{primaryLabel}</Button>}
      <Choices one={keep[0] && `${keep[0].label} instead`} many="Keep another" variant="quiet" choices={keep} />
      {onRefresh && <Button data-free="" variant="ghost" size="icon-sm" aria-label={refreshLabel} title={refreshLabel} onClick={onRefresh}><RefreshIcon /></Button>}
    </>}>
    {reason && <CardViewport size="lines" maxLines={4} tabIndex={0} aria-label="Judge reason"><Text role="muted" as="div">{reason}</Text></CardViewport>}
    {compare.length === 1 && compare[0]!.refusal && <Text as="p" role="meta">{compare[0]!.refusal}</Text>}
    {primaryRefusal && <Text as="p" role="meta" id={primaryHint}>{primaryRefusal}</Text>}
  </DecisionCard>
}

import { useState, type MouseEvent, type ReactNode } from 'react'

import { CaretIcon, KeyIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { ComposerTrack } from './ComposerTrack'
import { DecisionCard } from './DecisionCard'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './Menu'
import { Popover } from './Popover'
import { InlineParts, Text } from './Settings'

/*
 * What runs the Lead, drawn from plain values: no store, no protocol, and every word goes in as text. Left without its
 * callback, each only shows.
 */

export interface LeadAgentOption {
  readonly id: string
  readonly name: string
  readonly mark: ReactNode
  /** A word on its state: Signed out, Used up, Stopped. */
  readonly badge?: string
  readonly selected?: boolean
  /** Why it can't be chosen. */
  readonly refused?: string
  readonly title?: string
}

/** What runs the Lead, beside Send, as the session composer names its agent. */
export const LeadAgentPicker = ({ label, name, mark, model, agents = [], apiKey, onChoose }: {
  /** What the Lead is called. */
  readonly label: string
  /** What runs it now, or that it wants choosing. */
  readonly name: string
  readonly mark: ReactNode
  readonly model?: string
  readonly agents?: readonly LeadAgentOption[]
  /** The way to a key, after the agents. */
  readonly apiKey?: { readonly label: string; readonly selected?: boolean; readonly onSelect: () => void }
  readonly onChoose?: (agent: string) => void
}) => {
  const now = <>{mark}<Text role="row">{name}</Text>{model && <Text role="meta">{model}</Text>}</>
  return <ComposerTrack name="agent" contentSized>
    {onChoose ? <Popover title={`${label} runs on ${name}`} fullWidth drop="up" align="right" icons="all" label={<InlineParts wrap={false}>{now}<CaretIcon size={11} /></InlineParts>}>
      {close => <Menu close={close}>
        <MenuLabel>{`${label} runs on`}</MenuLabel>
        {agents.map(agent => <MenuItem key={agent.id} icon={agent.mark} label={agent.name} badge={agent.badge} selected={agent.selected} disabled={agent.refused ?? false} title={agent.title} onSelect={() => onChoose(agent.id)} />)}
        {apiKey && <><MenuSeparator /><MenuItem icon={<KeyIcon size={16} />} label={apiKey.label} selected={apiKey.selected} onSelect={apiKey.onSelect} /></>}
      </Menu>}
    </Popover> : <InlineParts wrap={false} title={`${label} runs on ${name}`}>{now}</InlineParts>}
  </ComposerTrack>
}

/** How long the question, just come up, takes no press of the pointer. */
const AWAY_ASK_SETTLE_MS = 600

/** Asked once, when the Lead first has work under way: may its agent go on while nobody is there? */
export const LeadAwayAsk = ({ id, agent, label, busy = false, error, onAnswer }: {
  readonly id: string
  readonly agent: string
  /** What the Lead is called. */
  readonly label: string
  readonly busy?: boolean
  readonly error?: string | null
  readonly onAnswer?: (allow: boolean) => void
}) => {
  // A press meant for what stood here a moment ago is not an answer. One from the keyboard has no such place.
  const [shownAt] = useState(() => Date.now())
  const answer = (event: MouseEvent, allow: boolean) => { if (event.detail === 0 || Date.now() - shownAt >= AWAY_ASK_SETTLE_MS) onAnswer?.(allow) }
  return <DecisionCard heading={`Let ${agent} work when you're away?`} data-lead-away-question={id} actions={onAnswer && <>
    <Button disabled={busy} aria-busy={busy} onClick={event => answer(event, true)}>{`Allow ${agent}`}</Button>
    <Button variant="outline" disabled={busy} onClick={event => answer(event, false)}>Only when I write</Button>
  </>}>
    <Text as="p" role="prose">{`${label} can then check results and start the next step. It uses your ${agent} plan. Without it, what's running finishes and you still get notices.`}</Text>
    {error && <Text as="p" role="muted" tone="warning">{error}</Text>}
  </DecisionCard>
}

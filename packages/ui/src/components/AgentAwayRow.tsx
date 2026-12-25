import { useEffect, useState, useSyncExternalStore } from 'react'

import { Row, Switch, Text } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import { leadRefusalText } from './lead-refusals'

/**
 * Whether one agent may work while nobody is there, on that agent's own page: the switch Settings › Lead shows for every
 * agent, reachable with the Lead off, because what goes on by itself after a limit resets asks it too. A desk that does
 * not know the switch has no row.
 */
export const AgentAwayRow = ({ name, runtimes }: { readonly name: string; readonly runtimes: readonly string[] }) => {
  const store = useStore(), active = useDestinationActive(), { leadAvailable } = useSnapshot()
  const view = useSyncExternalStore(store.lead.subscribe, () => store.lead.state).agent
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null)
  // Read again when the Lead is switched on or off: that clears what this window held.
  useEffect(() => { if (active) void store.lead.readAgent().catch(() => {}) }, [store, active, leadAvailable])
  const agent = view?.agents.find(one => runtimes.includes(one.id))
  if (!agent) return null
  const set = async (on: boolean) => {
    setPending(true); setError(null)
    try { await store.lead.setAgentAway(agent.id, on) } catch (failure) { setError(leadRefusalText(failure)) } finally { setPending(false) }
  }
  return <Row title="Work when I'm away" desc={error ?? (agent.away === 'never' ? undefined : 'Also goes on by itself when a limit resets')}
    control={agent.away === 'never' ? <Text role="meta">Only while you're here</Text>
      : <Switch aria-label={`${name} works when I'm away`} checked={agent.away === 'on'} disabled={pending} onCheckedChange={on => void set(on)} />} />
}

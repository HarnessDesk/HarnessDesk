import { useState, useSyncExternalStore } from 'react'
import type { LeadAgentChoose, LeadBrainNext } from '@harnessdesk/protocol'
import { InlineParts, NativeSelect, Row, Rows, Section, Switch, Text } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { leadBackAt, leadChosenAgent } from '../lib/lead-agents'
import { LeadAgentMark, useLeadAgents } from './LeadRunsOn'
import { leadRefusalText } from './lead-refusals'

const NEXT_WAIT = ':wait', KEY = ':key'

/**
 * Settings › Lead, first: which agent runs it, which one takes over when that one runs out, and which of them may
 * work while nobody is there. All three are the person's alone: the Lead can neither change nor propose one.
 */
export const LeadBrainSettings = ({ onKey }: { readonly onKey: () => void }) => {
  const store = useStore(), active = useDestinationActive()
  useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  const view = useLeadAgents(active)
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<unknown>) => {
    if (pending) return
    setPending(true); setError(null)
    try { await work() } catch (failure) { setError(leadRefusalText(failure)) } finally { setPending(false) }
  }
  if (!view) return null
  const choose = (choice: LeadAgentChoose) => run(() => store.lead.chooseAgent(choice))
  // With nothing chosen a stored key still answers, so the key is what this says, as the composer does.
  const key = view.use.kind === 'key' || view.runs === 'key', chosen = key ? null : leadChosenAgent(view)
  const able = view.agents.filter(agent => agent.manages !== false), others = able.filter(agent => agent.id !== chosen?.id && !agent.same)
  // Which one would answer: the named one, or the first able one when none is named.
  const next = view.next.kind === 'wait' ? null : view.next.kind === 'agent' ? view.agents.find(agent => agent.id === (view.next as { readonly agent: string }).agent) ?? null
    : others.find(agent => agent.manages && !agent.problem) ?? others[0] ?? null
  const nextOf = (value: string): LeadBrainNext => value === NEXT_WAIT ? { kind: 'wait' } : { kind: 'agent', agent: value }
  return <>
      <Rows aria-label="Runs on">
        <Row title="Runs on" desc={chosen?.problem === 'limit' && chosen.retryAt !== undefined ? `Back at ${leadBackAt(chosen.retryAt, Date.now())}` : chosen?.problem === 'signed-out' ? 'Signed out' : undefined}
          control={<InlineParts>{chosen && <LeadAgentMark id={chosen.id} />}
            <NativeSelect aria-label="Runs on" value={key ? KEY : chosen?.id ?? ''} disabled={pending}
              onChange={event => { const value = event.target.value
                if (value === KEY && !view.keyStored) onKey()
                else void choose({ use: value === KEY ? { kind: 'key' } : { kind: 'agent', agent: value } }) }}>
              {!chosen && !key && <option value="" disabled>Choose an agent</option>}
              {view.agents.map(agent => <option key={agent.id} value={agent.id} disabled={agent.manages === false} title={agent.manages === false ? "Can't be kept from reading your files" : undefined}>{agent.name}</option>)}
              <option value={KEY}>{view.keyStored ? 'API key' : 'Use an API key…'}</option>
            </NativeSelect></InlineParts>} />
        {!key && others.length > 0 && <Row title="When it runs out" desc={next && next.away !== 'on' ? "Only while you're here" : undefined}
          control={<InlineParts>{next && <LeadAgentMark id={next.id} />}
            <NativeSelect aria-label="When it runs out" value={next?.id ?? NEXT_WAIT} disabled={pending}
              onChange={event => void choose({ next: nextOf(event.target.value) })}>
              {others.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              <option value={NEXT_WAIT}>Wait for it</option>
            </NativeSelect></InlineParts>} />}
      </Rows>
    {view.agents.length > 0 && <Section title="Work when I'm away">
      <Rows>
        {view.agents.map(agent => <Row key={agent.id} mark={<LeadAgentMark id={agent.id} />} title={agent.name}
          control={agent.away === 'never' ? <Text role="meta">Only while you're here</Text>
            : <Switch aria-label={`${agent.name} works when I'm away`} checked={agent.away === 'on'} disabled={pending} onCheckedChange={on => void run(() => store.lead.setAgentAway(agent.id, on))} />} />)}
      </Rows>
    </Section>}
    {error && <Text role="muted">{error}</Text>}
  </>
}

import { useEffect, useState } from 'react'
import { isBlocked, runtimeId, type LeadAgentChoice, type LeadAgentChoose, type LeadAgentView } from '@harnessdesk/protocol'
import { Button, ComposerFacts, LeadAgentPicker, LeadAwayAsk, Text } from '../design'
import { leadAwayQuestion, leadBackAt, leadCurrentAgent } from '../lib/lead-agents'
import { useShell } from '../panels/views'
import { useSnapshot, useStore } from '../state/context'
import type { LeadState } from '../state/lead'
import { RuntimeMark } from './RuntimeBrandIcons'
import { AgentIcon, KeyIcon } from './Icons'
import { leadRefusalText } from './lead-refusals'

/** Reads what runs the Lead while its page is open: again when its conversation moves on, or an agent starts, stops, signs in or out, runs out or has room again. */
export const useLeadAgents = (active: boolean): LeadAgentView | null => {
  const store = useStore(), snapshot = useSnapshot(), state = store.lead.state
  const agents = snapshot.runtimes.map(({ id }) => [id, snapshot.healthByRuntime[id]?.state, snapshot.accountsByRuntime[id]?.accounts.map(account => account.label).join(),
    ...snapshot.usage.filter(report => report.runtime === id).map(report => report.error?.needsSignIn ? 'out' : isBlocked(report) ? 'spent' : 'room')].join(':')).join(' ')
  // A locked key refuses the conversation, not this: what runs the Lead needs neither.
  const ready = active && (state.revision >= 0 || !!state.projectMissing || !!state.keyLocked)
  useEffect(() => { if (ready) void store.lead.readAgent().catch(() => {}) }, [store, ready, agents, state.revision, state.waitReason, state.requestInFlight])
  return state.agent ?? null
}

/** An agent's mark, by its id on this desk. */
export const LeadAgentMark = ({ id, size = 16 }: { readonly id: string; readonly size?: number }) => {
  const runtime = useSnapshot().runtimes.find(one => String(one.id) === id)
  return runtime ? <RuntimeMark runtime={runtime} size={size} /> : <AgentIcon size={size} />
}

const badge = (agent: LeadAgentChoice): string | undefined => agent.problem === 'signed-out' ? 'Signed out'
  : agent.problem === 'limit' ? agent.retryAt === undefined ? 'Used up' : `Back at ${leadBackAt(agent.retryAt, Date.now())}`
  : agent.problem === 'failed' || agent.problem === 'stopped' ? 'Stopped' : undefined

/**
 * What runs the Lead, beside Send, as the session composer names its agent. Choosing one is the person's alone, and
 * takes effect at the next message: a reply under way is finished by whoever began it.
 */
export const LeadRunsOn = ({ view, label, onSettings, onError }: {
  readonly view: LeadAgentView; readonly label: string; readonly onSettings: () => void; readonly onError: (error: unknown) => void
}) => {
  const store = useStore(), shell = useShell()
  const current = view.runs === 'agent' ? leadCurrentAgent(view) : null
  const choose = (choice: LeadAgentChoose) => { void store.lead.chooseAgent(choice).catch(onError) }
  const pick = (id: string) => {
    if (view.agents.find(agent => agent.id === id)?.problem === 'signed-out') shell.signIn(runtimeId(id))
    else choose({ use: { kind: 'agent', agent: id } })
  }
  return <LeadAgentPicker label={label} name={view.runs === 'key' ? 'API key' : current?.name ?? 'Choose an agent'} model={current && view.model ? view.model : undefined}
    mark={view.runs === 'key' ? <KeyIcon size={13} /> : current ? <LeadAgentMark id={current.id} size={13} /> : <AgentIcon size={13} />}
    agents={view.agents.map(agent => ({ id: agent.id, name: agent.name, mark: <LeadAgentMark id={agent.id} />, badge: badge(agent), selected: view.runs === 'agent' && view.current === agent.id,
      refused: agent.manages === false ? "Can't be kept from reading your files" : undefined, title: agent.away === 'never' ? "Only while you're here" : undefined }))}
    apiKey={view.keyStored ? { label: 'API key', selected: view.runs === 'key', onSelect: () => choose({ use: { kind: 'key' } }) } : { label: 'Use an API key…', onSelect: onSettings }}
    onChoose={pick} />
}

/** What runs the Lead, on its resting box. */
export const LeadRestFact = ({ view }: { readonly view: LeadAgentView | undefined }) => {
  const name = !view ? undefined : view.runs === 'key' ? 'API key' : leadCurrentAgent(view)?.name
  return name ? <ComposerFacts title="What runs it"><Text role="muted" ink="muted">{[name, view?.runs === 'agent' && view.model].filter(Boolean).join(' ')}</Text></ComposerFacts> : null
}

/** The sign-ins that would let the Lead answer; without one installed, where agents are set up. */
export const LeadSignIns = ({ agents, onSettings }: { readonly agents: readonly LeadAgentChoice[]; readonly onSettings: () => void }) => {
  const store = useStore(), shell = useShell()
  return <>
    {agents.map(agent => <Button key={agent.id} variant="outline" onClick={() => shell.signIn(runtimeId(agent.id))}><LeadAgentMark id={agent.id} />{`Sign in to ${agent.name}`}</Button>)}
    {agents.length === 0 && <Button variant="outline" onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'runtimes', focus: null } })}><AgentIcon size={16} />Set up an agent</Button>}
    <Button variant="ghost" onClick={onSettings}>Use an API key…</Button>
  </>
}

/**
 * Asked once, when the Lead first has work under way: may its agent go on while nobody is there? Off until the person
 * says so, and either answer stands until they change it in Settings › Lead.
 */
export const LeadAwayQuestion = ({ state, label, working }: { readonly state: LeadState; readonly label: string; readonly working: boolean }) => {
  const store = useStore(), agent = leadAwayQuestion(state.agent, state.work)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  // It waits for the reply to end: coming in under it moved Stop from under the pointer, and took the press. Once here, it stays while it applies.
  const [asked, setAsked] = useState<string | null>(null)
  const now = !agent ? null : working ? asked : agent.id
  if (now !== asked) setAsked(now)
  if (!agent || now !== agent.id) return null
  const answer = async (on: boolean) => {
    if (busy) return
    setBusy(true); setError(null)
    try { await store.lead.setAgentAway(agent.id, on) } catch (failure) { setError(leadRefusalText(failure)) } finally { setBusy(false) }
  }
  return <LeadAwayAsk key={agent.id} id={agent.id} agent={agent.name} label={label} busy={busy} error={error} onAnswer={allow => void answer(allow)} />
}

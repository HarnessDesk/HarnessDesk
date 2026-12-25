import { useEffect, useState } from 'react'
import { isBlocked, runtimeId, type LeadAgentChoice, type LeadAgentChoose, type LeadAgentView } from '@harnessdesk/protocol'
import { Button, ComposerTrack, DecisionCard, InlineParts, Menu, MenuItem, MenuLabel, MenuSeparator, Popover, Text } from '../design'
import { leadAwayQuestion, leadBackAt, leadCurrentAgent } from '../lib/lead-agents'
import { useShell } from '../panels/views'
import { useSnapshot, useStore } from '../state/context'
import type { LeadState } from '../state/lead'
import { RuntimeMark } from './BrandIcons'
import { AgentIcon, CaretIcon, KeyIcon } from './Icons'
import { leadRefusalText } from './lead-refusals'

/** Reads what runs the Lead while its page is open: again when its conversation moves on, or an agent starts, stops, signs in or out, runs out or has room again. */
export const useLeadAgents = (active: boolean): LeadAgentView | null => {
  const store = useStore(), snapshot = useSnapshot(), state = store.lead.state
  const agents = snapshot.runtimes.map(({ id }) => [id, snapshot.healthByRuntime[id]?.state, snapshot.accountsByRuntime[id]?.accounts.map(account => account.label).join(),
    ...snapshot.usage.filter(report => report.runtime === id).map(report => report.error?.needsSignIn ? 'out' : isBlocked(report) ? 'spent' : 'room')].join(':')).join(' ')
  const ready = active && (state.revision >= 0 || !!state.projectMissing)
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
  const name = view.runs === 'key' ? 'API key' : current?.name ?? 'Choose an agent'
  return <ComposerTrack name="agent" contentSized>
    <Popover title={`${label} runs on ${name}`} fullWidth drop="up" align="right" icons="all" label={<InlineParts wrap={false}>
      {view.runs === 'key' ? <KeyIcon size={13} /> : current ? <LeadAgentMark id={current.id} size={13} /> : <AgentIcon size={13} />}
      <Text role="row">{name}</Text>{current && view.model && <Text role="meta">{view.model}</Text>}<CaretIcon size={11} /></InlineParts>}>
      {close => <Menu close={close}>
        <MenuLabel>{`${label} runs on`}</MenuLabel>
        {view.agents.map(agent => <MenuItem key={agent.id} icon={<LeadAgentMark id={agent.id} />} label={agent.name} badge={badge(agent)}
          selected={view.runs === 'agent' && view.current === agent.id}
          disabled={agent.manages === false ? "Can't be kept from reading your files" : false}
          title={agent.away === 'never' ? "Only while you're here" : undefined}
          onSelect={() => { if (agent.problem === 'signed-out') shell.signIn(runtimeId(agent.id)); else choose({ use: { kind: 'agent', agent: agent.id } }) }} />)}
        <MenuSeparator />
        {view.keyStored ? <MenuItem icon={<KeyIcon size={16} />} label="API key" selected={view.runs === 'key'} onSelect={() => choose({ use: { kind: 'key' } })} />
          : <MenuItem icon={<KeyIcon size={16} />} label="Use an API key…" onSelect={onSettings} />}
      </Menu>}
    </Popover>
  </ComposerTrack>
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
export const LeadAwayQuestion = ({ state, label }: { readonly state: LeadState; readonly label: string }) => {
  const store = useStore(), agent = leadAwayQuestion(state.agent, state.work)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  if (!agent) return null
  const answer = async (on: boolean) => {
    if (busy) return
    setBusy(true); setError(null)
    try { await store.lead.setAgentAway(agent.id, on) } catch (failure) { setError(leadRefusalText(failure)) } finally { setBusy(false) }
  }
  return <DecisionCard heading={`Let ${agent.name} work when you're away?`} data-lead-away-question={agent.id} actions={<>
    <Button disabled={busy} aria-busy={busy} onClick={() => void answer(true)}>{`Allow ${agent.name}`}</Button>
    <Button variant="outline" disabled={busy} onClick={() => void answer(false)}>Only when I write</Button>
  </>}>
    <Text as="p" role="prose">{`${label} can then check results and start the next step. It uses your ${agent.name} plan. Without it, what's running finishes and you still get notices.`}</Text>
    {error && <Text as="p" role="muted" tone="warning">{error}</Text>}
  </DecisionCard>
}

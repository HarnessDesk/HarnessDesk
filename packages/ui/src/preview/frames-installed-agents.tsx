import { useEffect, useMemo, useRef } from 'react'
import { runtimeId, sessionId, sessionKey, type AcpRegistryAgentInfo, type Session } from '@harnessdesk/protocol'
import { App } from '../app/App'
import { AddAgents } from '../components/SettingsAgents'
import { StoreProvider } from '../state/context'
import { DestinationPageScope } from '../panels/destination-page'
import { AgentControl } from '../components/ComposerControls'
import { ComposerTools } from '../design'
import { PaneProvider } from '../state/context'
import { Frame } from './main'
import { previewStore, runtime } from './harness'

/** Placeholder agents only: names that belong to no product. */
const delta: AcpRegistryAgentInfo = {
  id: 'delta', name: 'Delta', version: '1.0.0', run: 'npx', available: true, registered: false,
  installed: { path: '/usr/local/bin/delta', version: '1.0.0', channelLabel: 'your PATH' },
}
const echo: AcpRegistryAgentInfo = { ...delta, id: 'echo', name: 'Echo', description: 'A placeholder agent.', installed: undefined }

const base = () => previewStore({
  status: 'open', theme: 'system', runtimes: [{ ...runtime('alpha', 'Alpha'), presentation: { name: 'Alpha' } }],
  activeRuntime: runtimeId('alpha'), health: { state: 'ready' }, healthByRuntime: { alpha: { state: 'ready' } },
  workspace: null, workspaces: [], worktrees: [], activeSessionKey: null, sessions: new Map(), history: [],
  teams: new Map(), goals: new Map(), draftOptions: [], tasks: new Map(), approvals: [], inbox: [], usage: [],
})

/** A new draft whose strip offers an agent that only the public registry knows about. */
const OfferedFrame = () => {
  const store = useMemo(() => {
    const next = base()
    next.agentCatalog = async () => []
    const second = new URLSearchParams(location.search).has('two-offers')
      ? { ...echo, name: 'Echo Workspace Agent', installed: { path: '/usr/local/bin/echo-agent', version: '1.0.0', channelLabel: 'your PATH' } }
      : echo
    next.acpRegistry = async () => ({ agents: [delta, second], fetchedAt: 1 })
    return next
  }, [])
  return <div className="relative h-176 overflow-hidden" style={{ transform: 'translateZ(0)' }}>
    <StoreProvider store={store}><App /></StoreProvider>
  </div>
}

/**
 * A conversation's agent menu with an agent installed on this Mac but not
 * added: it sits inside Start fresh with and Bring this chat’s work to, and
 * choosing it adds it on the way (blind test round 16).
 */
const ConversationFrame = () => {
  const key = sessionKey(runtimeId('alpha'), sessionId('installed-offer'))
  const store = useMemo(() => {
    const next = base()
    const session = { id: sessionId('installed-offer'), runtime: runtimeId('alpha'), cwd: '/workspace', status: { type: 'idle' },
      createdAt: 0, updatedAt: 0, turns: [{ id: 't1', items: [] }], itemsLoaded: true } as unknown as Session
    next.patch({
      runtimes: [{ ...runtime('alpha', 'Alpha'), presentation: { name: 'Alpha' } }, { ...runtime('beta', 'Beta'), presentation: { name: 'Beta' } }],
      sessions: new Map([[key, session]]), activeSessionKey: key,
    })
    next.agentCatalog = async () => []
    next.acpRegistry = async () => ({ agents: [delta], fetchedAt: 1 })
    return next
  }, [key])
  return <div className="flex h-96 items-end px-8 pb-6" data-frame="installed-agents-conversation">
    <StoreProvider store={store}><PaneProvider scope={{ paneId: 'installed-offer' as never, view: { kind: 'conversation', session: key } as never, sessionKey: key }}>
      <ComposerTools className="w-full min-w-0" data-composer-layout="live"><AgentControl /></ComposerTools>
    </PaneProvider></StoreProvider>
  </div>
}

/** The registry list after a failed read: the reason and Try again, in place. */
const RetryFrame = () => {
  const ref = useRef<HTMLDivElement>(null)
  const store = useMemo(() => {
    const next = base()
    next.agentCatalog = async () => []
    next.acpRegistry = async () => ({
      agents: [], fetchedAt: null, unavailable: 'The ACP registry could not be reached. The list appears when it can be.',
    })
    return next
  }, [])
  useEffect(() => {
    const timer = setInterval(() => {
      const button = [...(ref.current?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes('Browse more'))
      if (button && button.getAttribute('aria-expanded') !== 'true') button.click()
    }, 100)
    return () => clearInterval(timer)
  }, [])
  return <div ref={ref} className="mx-auto max-w-[760px] px-8 py-10">
    <StoreProvider store={store}><DestinationPageScope owner="destination:settings" active><AddAgents onBack={() => {}} onDone={() => {}} /></DestinationPageScope></StoreProvider>
  </div>
}

/** `?installed-agents`: the draft strip with a registry agent offered, a conversation's offer, and the registry's Try again. */
export const InstalledAgentsFrames = () => <>
  <Frame id="installed-agents-offer" title="New draft: a registry agent installed on this Mac is offered"><OfferedFrame /></Frame>
  <Frame id="installed-agents-conversation" title="Conversation: an agent installed on this Mac is offered inside the new-chat choices"><ConversationFrame /></Frame>
  <Frame id="installed-agents-retry" title="Browse more: the registry could not be read"><RetryFrame /></Frame>
</>

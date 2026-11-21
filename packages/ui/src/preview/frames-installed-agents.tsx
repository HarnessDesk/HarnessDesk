import { useEffect, useMemo, useRef } from 'react'
import { runtimeId, type AcpRegistryAgentInfo } from '@harnessdesk/protocol'
import { App } from '../app/App'
import { AddAgents } from '../components/SettingsAgents'
import { StoreProvider } from '../state/context'
import { DestinationPageScope } from '../panels/destination-page'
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
    next.acpRegistry = async () => ({ agents: [delta, echo], fetchedAt: 1 })
    return next
  }, [])
  return <div className="relative h-176 overflow-hidden" style={{ transform: 'translateZ(0)' }}>
    <StoreProvider store={store}><App /></StoreProvider>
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

/** `?installed-agents`: the draft strip with a registry agent offered, and the registry's Try again. */
export const InstalledAgentsFrames = () => <>
  <Frame id="installed-agents-offer" title="New draft: a registry agent installed on this Mac is offered"><OfferedFrame /></Frame>
  <Frame id="installed-agents-retry" title="Browse more: the registry could not be read"><RetryFrame /></Frame>
</>

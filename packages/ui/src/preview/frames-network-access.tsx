import { useMemo } from 'react'
import { runtimeId, sessionKey, type AgentItem, type Approval, type Session, type SessionId, type SessionKey, type Turn } from '@harnessdesk/protocol'

import { Approvals } from '../components/Approvals'
import { Conversation } from '../components/Conversation'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { ConversationFrame } from './ConversationFrame'
import { previewPrimaryRuntime, previewStore } from './harness'
import { Frame } from './main'
import { previewSession } from './sidebar-fixture'

/**
 * A command the sandbox stopped at the network, on the real transcript and
 * the real card.
 *
 * `?network-access` draws the request while it waits (the card names the
 * site, and the row under the command says it is waiting), then a finished
 * turn with one site allowed and one denied.
 */
const RUNTIME = runtimeId('codex')
const CWD = '/workspace/storefront'
const KEYS = {
  waiting: sessionKey(RUNTIME, 'network-access-waiting' as SessionId),
  settled: sessionKey(RUNTIME, 'network-access-settled' as SessionId),
} as const

const user = (id: string, text: string): AgentItem => ({ id: id as never, type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: id as never, type: 'assistantMessage', phase: 'final', text })
const shell = (id: string, command: string, description: string, status: 'inProgress' | 'completed' | 'failed', output = ''): AgentItem =>
  ({
    id: id as never, type: 'toolCall', tool: 'Bash', source: { kind: 'builtin' }, status,
    args: { command, description },
    ...(status === 'inProgress' ? {} : { result: [{ type: 'json', value: { commandLine: command, combinedOutput: output, exitCode: status === 'completed' ? 0 : 1 } }] }),
  }) as AgentItem
const site = (id: string, host: string, status: 'inProgress' | 'completed' | 'declined'): AgentItem =>
  ({ id: id as never, type: 'toolCall', tool: `Access ${host}`, source: { kind: 'builtin' }, status, args: null, networkAccess: { host } }) as AgentItem

const waitingTurn: Turn = {
  id: 'na-waiting' as never,
  status: 'inProgress',
  items: [
    user('na-w-u', 'Check that the status page answers before the release.'),
    shell('na-w-s1', 'curl -sI https://status.example.com', 'Check the status page', 'inProgress'),
    site('na-w-site', 'status.example.com', 'inProgress'),
  ],
}

const settledTurn: Turn = {
  id: 'na-settled' as never,
  status: 'completed',
  durationMs: 41_000,
  items: [
    user('na-s-u', 'Install the dependencies and check the status page.'),
    shell('na-s-s1', 'npm ci', 'Install from the lockfile', 'completed', 'added 142 packages'),
    site('na-s-site1', 'registry.example.com', 'completed'),
    shell('na-s-s2', 'curl -sI https://status.example.com', 'Check the status page', 'failed', 'curl: (56) CONNECT tunnel failed, response 403'),
    site('na-s-site2', 'status.example.com', 'declined'),
    answer('na-s-a', 'The dependencies are installed. I did not check the status page, because access to it was denied.'),
  ],
}

const APPROVALS: { key: SessionKey; approval: Approval }[] = [{
  key: KEYS.waiting,
  approval: {
    id: 'network-access-ask' as never, sessionId: 'network-access-waiting' as SessionId, turnId: 'na-waiting' as never,
    itemId: 'na-w-site' as never, requestedAt: 0, type: 'permission',
    summary: 'Allow access to status.example.com?',
    networkAccess: { host: 'status.example.com' }, network: ['status.example.com'],
    options: [
      { id: 'yes', label: 'Yes', intent: 'approve' },
      { id: 'no', label: 'No', intent: 'deny' },
    ],
  },
}]

const networkStore = (theme: 'light' | 'dark') => {
  const base = previewSession as unknown as Session
  const sessions = new Map(previewStore().getSnapshot().sessions)
  const conversation = (key: SessionKey, turns: Turn[], running: boolean): Session => ({
    ...base, id: key.split('\u0000')[1] as SessionId, runtime: RUNTIME, title: 'Check the status page', cwd: CWD, goal: null,
    status: running ? { type: 'active' } : { type: 'idle' }, itemsLoaded: true, turns,
  })
  sessions.set(KEYS.waiting, conversation(KEYS.waiting, [waitingTurn], true))
  sessions.set(KEYS.settled, conversation(KEYS.settled, [settledTurn], false))
  return previewStore({ sessions: sessions as never, runtimes: [previewPrimaryRuntime()], approvals: APPROVALS as never, theme })
}

const Pane = ({ id, sessionKey: key, card }: { id: string; sessionKey: SessionKey; card: boolean }) => (
  <PaneProvider scope={{ paneId: id as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
    <ConversationFrame>
      <Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} />
      {card && <Approvals />}
    </ConversationFrame>
  </PaneProvider>
)

const NetworkAccessPanes = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    <Frame id="network-access-waiting" title="A blocked site — the card names it, and the row waits">
      <div className="relative flex h-[520px] min-h-0 flex-col"><Pane id="network-access-waiting-pane" sessionKey={KEYS.waiting} card /></div>
    </Frame>
    <Frame id="network-access-settled" title="A finished turn — one site allowed, one denied">
      <div className="relative flex h-[520px] min-h-0 flex-col"><Pane id="network-access-settled-pane" sessionKey={KEYS.settled} card={false} /></div>
    </Frame>
  </main>
}

export const NetworkAccessFrames = () => {
  const store = useMemo(() => networkStore(new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'), [])
  return <StoreProvider store={store}><NetworkAccessPanes /></StoreProvider>
}

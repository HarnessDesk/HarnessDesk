import { expect, it, vi } from 'vitest'
import { itemId, runtimeId, sessionId, sessionKey, turnId, type AgentEvent, type Session } from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

const runtime = runtimeId('fake'), other = runtimeId('other'), id = sessionId('s1'), key = sessionKey(runtime, id)
const turn = { id: turnId('t1'), status: 'inProgress' as const, items: [] }

const rig = () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockResolvedValue([] as never)
  const session = { id, runtime, cwd: '/work', createdAt: 0, updatedAt: 0, status: { type: 'active' }, itemsLoaded: true, turns: [turn] } as unknown as Session
  Object.assign(store.getSnapshot(), { sessions: new Map([[key, session]]) })
  const { handlers } = store.transport as unknown as { handlers: TransportEvents }
  return { store, told: (event: AgentEvent, from = runtime) => handlers.onEvent(from, event), handlers }
}
const retry = (attempt: number): AgentEvent => ({ type: 'error', sessionId: id, error: { code: 'network', message: `Reconnecting... ${attempt}/5`, retrying: true, retry: { attempt, of: 5 } } })
const refused = { code: 'auth' as const, message: 'Fake is signed out.' }

it('holds one retry at a time, outside the conversation', () => {
  const { store, told } = rig()
  for (const attempt of [1, 2, 3]) told(retry(attempt))
  expect(store.getSnapshot().retries.get(key)).toEqual({ attempt: 3, of: 5 })
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items).toEqual([])
  expect(store.getSnapshot().sessions.get(key)?.status.type).toBe('active')
})

it.each<[string, AgentEvent]>([
  ['the answer goes on', { type: 'item/started', sessionId: id, turnId: turn.id, item: { id: itemId('a'), type: 'assistantMessage', text: 'On' } }],
  ['the turn ends', { type: 'turn/completed', sessionId: id, turn: { ...turn, status: 'failed', error: refused } }],
  ['the failure is told first', { type: 'error', sessionId: id, error: refused }],
  ['the plan is updated', { type: 'turn/plan', sessionId: id, turnId: turn.id, steps: [] }],
  ['a file changes', { type: 'turn/diff', sessionId: id, turnId: turn.id, diff: '' }],
  ['it asks the person something', { type: 'approval/requested', approval: { id: 'a1', type: 'command', sessionId: id, turnId: turn.id, command: 'ls' } } as never],
  ['the agent goes away', { type: 'session/detached', sessionId: id } as never],
])('lets the retry go once %s', (_name, event) => {
  const { store, told } = rig()
  told(retry(1))
  told(event)
  expect(store.getSnapshot().retries.has(key)).toBe(false)
})

it.each<[string, AgentEvent]>([
  ['the person adds a message', { type: 'item/started', sessionId: id, turnId: turn.id, item: { id: itemId('u'), type: 'userMessage', content: [] } }],
  ['a command already running prints', { type: 'item/delta', sessionId: id, turnId: turn.id, itemId: itemId('c'), delta: { kind: 'commandOutput', stream: 'stdout', chunk: 'ready' } }],
  ['the desk records the wait', { type: 'turn/connection', sessionId: id, turnId: turn.id, gaps: [{ wentAt: 1 }] }],
])('keeps the retry while %s: none of that is the agent getting through', (_name, event) => {
  const { store, told } = rig()
  told(retry(1))
  told(event)
  expect(store.getSnapshot().retries.has(key)).toBe(true)
})

it('knows a sign-in that worked, for that agent, until the next refusal', () => {
  const { store, told } = rig()
  const done = (success: boolean): AgentEvent => ({ type: 'account/loginCompleted', runtime, loginId: 'l1', success, error: null })
  told(done(false))
  expect(store.getSnapshot().signedInSince.size).toBe(0)
  told(done(true))
  expect([...store.getSnapshot().signedInSince]).toEqual([runtime])
  told({ type: 'error', sessionId: id, error: refused }, other)
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(true)
  told({ type: 'error', sessionId: id, error: refused })
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(false)
})

const signedInRig = (account: () => object = () => ({ accounts: [{ kind: 'oauth', label: 'dev@example.com' }], signInMethods: [] })) => {
  const made = rig()
  Object.assign(made.store.getSnapshot(), { activeRuntime: runtime, runtimes: [{ id: runtime, presentation: { name: 'Fake' }, capabilities: {} }] })
  vi.mocked(made.store.transport.request).mockImplementation((async (method: string) =>
    method === 'runtime/account' ? account() : method === 'runtime/apiKey/store' ? { applied: 'restarted' } : null) as never)
  made.told({ type: 'account/loginCompleted', runtime, loginId: 'l1', success: true, error: null })
  expect(made.store.getSnapshot().signedInSince.has(runtime)).toBe(true)
  return made
}

it.each<[string, (store: AppStore) => Promise<void>]>([
  ['Sign out', (store) => store.signOutAgent(runtime)],
  ['Sign out of the agent in use', (store) => store.logout()],
  ['Remove this account', (store) => store.removeAccount(runtime)],
  ['Remove the key', (store) => store.clearApiKey(runtime, 'key')],
])('forgets the sign-in after %s', async (_name, act) => {
  const { store } = signedInRig()
  await act(store)
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(false)
})

it('keeps the sign-in when signing out failed', async () => {
  const { store } = signedInRig()
  vi.mocked(store.transport.request).mockRejectedValue(new Error('no'))
  await store.signOutAgent(runtime)
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(true)
})

it('forgets the sign-in once the agent says nobody is signed in, wherever that was done', async () => {
  let answer: object = { accounts: [], signInMethods: [], unchecked: true }
  const { store } = signedInRig(() => answer)
  await store.loadAccounts()
  expect(store.getSnapshot().signedInSince.has(runtime), 'an agent that cannot say yet is no sign-out').toBe(true)
  answer = { accounts: [], signInMethods: [] }
  await store.loadAccounts()
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(false)
})

it('knows a key that was saved as a way in that worked', async () => {
  const { store, told } = signedInRig()
  told({ type: 'error', sessionId: id, error: refused })
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(false)
  expect(await store.storeApiKey(runtime, 'key', 'synthetic-value')).toBe(true)
  expect(store.getSnapshot().signedInSince.has(runtime)).toBe(true)
})

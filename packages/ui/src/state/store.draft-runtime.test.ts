import { expect, it, vi } from 'vitest'
import type { HostMethodName } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A pick in one draft's composer is for that chat (#2421). It changed the default for every new session without saying
 * so: the account button read "New sessions run as" the picked agent, and the next ⌘N started on it. The default moves
 * only by an explicit pick — the account menu, Settings — and a new draft goes back to it.
 */

const agent = (id: string, name: string) => ({ id, name, presentation: { name }, capabilities: { account: false } })

const connected = async (preferences: Record<string, unknown>) => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(store.transport, 'status', 'get').mockReturnValue('open')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'host/hello') return { runtimes: [agent('alpha', 'Alpha'), agent('beta', 'Beta')], home: '/fixture', stateDir: '/fixture' }
    if (method === 'app/state/get') return preferences
    if (method === 'usage/reports') return []
    if (method === 'session/index') return { data: [], nextCursor: null }
    if (method === 'app/features/read') return { lead: false, mobile: false }
    return null
  }) as never)
  await store.connect()
  await vi.waitFor(() => expect(store.getSnapshot().defaultRuntime).toBe('alpha'))
  await new Promise(resolve => setTimeout(resolve, 0))
  const saved = () => request.mock.calls.filter(([method, params]) =>
    method === 'app/state/set' && (params as { patch?: Record<string, unknown> }).patch?.['activeRuntime'] !== undefined)
  return { store, saved }
}

it('an agent picked for one draft runs that chat, and leaves the default for new sessions', async () => {
  const { store, saved } = await connected({ activeRuntime: 'alpha' })
  await store.selectRuntime('beta' as never, { thisChat: true })
  expect(store.getSnapshot().activeRuntime).toBe('beta')
  expect(store.getSnapshot().defaultRuntime).toBe('alpha')
  expect(saved()).toEqual([])

  // The next new session starts on the default again.
  store.newDraft()
  await vi.waitFor(() => expect(store.getSnapshot().activeRuntime).toBe('alpha'))
  expect(store.getSnapshot().defaultRuntime).toBe('alpha')
  expect(saved()).toEqual([])
})

it('an explicit pick still moves the default, and is saved', async () => {
  const { store, saved } = await connected({ activeRuntime: 'alpha' })
  await store.selectRuntime('beta' as never)
  expect(store.getSnapshot().activeRuntime).toBe('beta')
  expect(store.getSnapshot().defaultRuntime).toBe('beta')
  expect(saved()).toHaveLength(1)
  store.newDraft()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().activeRuntime).toBe('beta')
})

it('a fresh desk with nothing saved keeps its first agent as the default through a draft’s own pick', async () => {
  const { store, saved } = await connected({})
  await store.selectRuntime('beta' as never, { thisChat: true })
  expect(store.getSnapshot().defaultRuntime).toBe('alpha')
  store.newDraft()
  await vi.waitFor(() => expect(store.getSnapshot().activeRuntime).toBe('alpha'))
  expect(saved()).toEqual([])
})

it('an explicit pick of the agent a draft already runs is still saved as the default', async () => {
  const { store, saved } = await connected({ activeRuntime: 'alpha' })
  await store.selectRuntime('beta' as never, { thisChat: true })
  await store.selectRuntime('beta' as never)
  expect(store.getSnapshot().defaultRuntime).toBe('beta')
  await vi.waitFor(() => expect(saved()).toHaveLength(1))
})

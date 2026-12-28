import { expect, it, vi } from 'vitest'
import { runtimeId, type RuntimeCatalog } from '@harnessdesk/protocol'
import { AppStore } from './store'

it('preserves a catalogue read rejection so a failed refresh cannot masquerade as an empty catalogue', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  await store.selectRuntime(runtimeId('test-runtime'))
  request.mockClear()
  const error = new Error('Runtime unavailable')
  const catalog: RuntimeCatalog = { plugins: [], marketplaces: ['test'], loadErrors: [], featured: [] }
  request.mockRejectedValueOnce(error).mockResolvedValueOnce(catalog as never)
  await expect(store.loadCatalog()).rejects.toBe(error)
  await expect(store.loadCatalog()).resolves.toEqual(catalog)
  expect(request).toHaveBeenNthCalledWith(1, 'runtime/catalog', { runtime: runtimeId('test-runtime') })
  expect(request).toHaveBeenNthCalledWith(2, 'runtime/catalog', { runtime: runtimeId('test-runtime') })
})

it('asks a resting agent what a new chat starts with only while somebody is at the window', async () => {
  const agent = runtimeId('test-runtime')
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation(async method => (method === 'runtime/health' ? { state: 'idle' } : []) as never)
  const here = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  try {
    // The desk's own choice at launch: a person's pick starts the agent wherever the focus is.
    await store.selectRuntime(agent, { remember: false })
    const asked = () => request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').length
    // A folder another program opens on this desk, with the window behind.
    await store.loadDraftOptions()
    expect(asked()).toBe(0)
    here.mockReturnValue(true)
    await store.loadWaitingDraftOptions()
    expect(asked()).toBeGreaterThan(0)
    request.mockClear()
    await store.loadWaitingDraftOptions()
    expect(asked()).toBe(0)
  } finally { here.mockRestore() }
})

it('a person who picks a resting agent has it started, also when the window has lost the focus since', async () => {
  const agent = runtimeId('test-runtime')
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation(async method => (method === 'runtime/health' ? { state: 'idle' } : []) as never)
  const here = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  try {
    const asked = () => request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => (params as { fresh?: boolean }).fresh === true)
    await store.selectRuntime(agent)
    await vi.waitFor(() => expect(asked()[0]).toBe(true))
    // The pick was answered, so nothing is left for the window's return.
    await vi.waitFor(() => expect(store.getSnapshot().draftsBeingRead.has(agent)).toBe(false))
    request.mockClear()
    here.mockReturnValue(true)
    await store.loadWaitingDraftOptions()
    expect(asked()).toEqual([])
  } finally { here.mockRestore() }
})

it('a window that comes back asks as nobody asking, so that no agent is started for it', async () => {
  const agent = runtimeId('test-runtime')
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: agent, runtimes: [{ id: agent, catalogCheckedAt: 1 }] })
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  await store.refreshCatalogIfStale()
  expect(request.mock.calls).toEqual([['runtime/refreshCatalog', { runtime: agent, background: true }]])
})

it('a first message has an agent that waits for a sign-in asked again, once, and a menu does not', async () => {
  const agent = runtimeId('test-runtime')
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: agent })
  const request = vi.spyOn(store.transport, 'request').mockImplementation(async method => {
    if (method === 'runtime/sessionDefaults') throw new Error('Authentication required')
    return null as never
  })
  const asked = () => request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => (params as { starting?: boolean }).starting === true)
  await expect(store.newSessionDefaultsFor(agent)).rejects.toThrow('Authentication required')
  expect(asked()).toEqual([false, false])
  request.mockClear()
  expect(await store.newSession({ runtime: agent })).toBeNull()
  expect(asked()).toEqual([true, false])
  expect(request.mock.calls.some(([method]) => method === 'session/create')).toBe(false)
})

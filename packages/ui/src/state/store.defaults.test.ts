import { describe, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, turnId, type AgentEvent, type ConfigOption, type HostMethodName, type Session } from '@harnessdesk/protocol'
import { AppStore } from './store'
import { startKey } from '../lib/agent-default'
import { draftCarriedOf } from '../lib/carried-levels'
import type { TransportEvents } from '../lib/transport'

const runtime = runtimeId('test-agent')
const declared: ConfigOption[] = [
  { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'old', choices: [
    { value: 'old', label: 'Old model' }, { value: 'current', label: 'Current model' },
  ] },
  { id: 'mode', label: 'Mode', category: 'mode', type: 'select', currentValue: 'plan', choices: [{ value: 'plan', label: 'Plan' }] },
]

it('discovers folderless recommendations instead of the open project defaults for cwd null', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, workspace: { path: '/project', name: 'project' } })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { cwd?: string; values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      const recommendation = params.cwd === '/project' ? 'old' : 'current'
      return [{ ...declared[0]!, currentValue: params.values?.model ?? recommendation, recommendedValue: recommendation }]
    }
    if (method === 'session/create') return { runtime, id: sessionId('folderless'), cwd: '/data/chats/new', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return []
  }) as never)
  await store.newSession({ cwd: null, reveal: false })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toEqual({ runtime, options: { options: { model: 'current' } } })
  expect(request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => params))
    .toEqual([{ runtime, starting: true }, { runtime, values: { model: 'current' } }])
})

it.each(['missing', 'different choices'] as const)('keeps saved reasoning for the saved model when discovery has %s', async (discovery) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      const model = params.values?.model ?? 'old'
      const effort: ConfigOption = { id: 'effort', label: 'Reasoning', category: 'thought_level', type: 'select',
        currentValue: params.values?.effort === 'high' && model === 'current' ? 'high' : 'low',
        choices: (model === 'current' ? ['low', 'high'] : ['low']).map((value) => ({ value, label: value })) }
      return [{ ...declared[0]!, currentValue: model }, ...(model === 'current' || discovery === 'different choices' ? [effort] : [])]
    }
    if (method === 'session/create') return { runtime, id: sessionId('reasoning'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'current')
  await store.setNewSessionDefault(runtime, 'effort', 'high')
  request.mockClear()

  await store.newSessionDefaultsFor(runtime)
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { model: 'current', effort: 'high' } } })
  expect(request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => params))
    .toContainEqual({ runtime, values: { model: 'current' } })
})

it('applies the saved model before reasoning even when reasoning was persisted first', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'app/state/get') return { draftValues: { [runtime]: { effort: 'high', model: 'current' } } }
    if (method === 'runtime/sessionDefaults') {
      let model = 'old'
      let effort = 'low'
      // Like an agent applying configuration entries in request order, each
      // reasoning write must be valid for the model already selected.
      for (const [id, value] of Object.entries(params.values ?? {})) {
        if (id === 'model') model = String(value)
        if (id === 'effort') {
          if (model !== 'current' && value === 'high') throw new Error('This model has no high effort.')
          effort = String(value)
        }
      }
      return [{ ...declared[0]!, currentValue: model }, { id: 'effort', label: 'Reasoning', category: 'thought_level', type: 'select',
        currentValue: effort, choices: (model === 'current' ? ['low', 'high'] : ['low']).map((value) => ({ value, label: value })) }]
    }
    if (method === 'session/create') return { runtime, id: sessionId('ordered'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return []
  }) as never)
  await store.loadPreferences()
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { model: 'current', effort: 'high' } } })
  const created = request.mock.calls.find(([method]) => method === 'session/create')?.[1] as { options: { options: Record<string, unknown> } }
  expect(Object.keys(created.options.options)).toEqual(['model', 'effort'])
})

it('keeps saved reasoning when a saved profile selects the model that supports it', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      const profile = params.values?.profile ?? ''
      return [{ ...declared[0]!, currentValue: profile === 'reasoning' ? 'current' : 'old' },
        { id: 'profile', label: 'Profile', category: '_profile', type: 'select', currentValue: profile,
          choices: [{ value: '', label: 'None' }, { value: 'reasoning', label: 'Reasoning profile' }] },
        { id: 'effort', label: 'Reasoning', category: 'thought_level', type: 'select', currentValue: params.values?.effort ?? 'low',
          choices: (profile === 'reasoning' ? ['low', 'high'] : ['low']).map((value) => ({ value, label: value })) }]
    }
    if (method === 'session/create') return { runtime, id: sessionId('profile'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return []
  }) as never)
  await store.setNewSessionDefault(runtime, 'profile', 'reasoning')
  await store.setNewSessionDefault(runtime, 'effort', 'high')
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { profile: 'reasoning', effort: 'high' } } })
})

it('revalidates session creation when another refresh supersedes its pending validation', async () => {
  const store = new AppStore('ws://localhost:0/')
  const pending: ((options: readonly ConfigOption[]) => void)[] = []
  let reads = 0
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') {
      if (++reads === 1) return declared
      if (reads <= 3) return new Promise<readonly ConfigOption[]>((resolve) => { pending.push(resolve) })
      return [declared[1]!]
    }
    if (method === 'session/create') return { runtime, id: sessionId('racing'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return []
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  const creating = store.newSession({ runtime, cwd: '/workspace' })
  await vi.waitFor(() => expect(pending).toHaveLength(1))
  const refresh = store.newSessionDefaultsFor(runtime)
  pending[0]!([declared[1]!])
  await creating
  pending[1]!([declared[1]!])
  await refresh
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toEqual({ runtime, options: { cwd: '/workspace' } })
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toMatchObject([{ id: 'model', value: 'old' }])
})

it('serializes concurrent creations so their defaults validations do not invalidate one another', async () => {
  const store = new AppStore('ws://localhost:0/')
  let reads = 0
  let creates = 0
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') {
      // Bounded equal-latency replies reproduce competing revision retries,
      // then answer immediately so an incorrect implementation can settle.
      if (++reads <= 10) await new Promise((resolve) => setTimeout(resolve, 0))
      return declared
    }
    if (method === 'session/create') return { runtime, id: sessionId(`parallel-${++creates}`), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return []
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  await Promise.all([store.newSession({ runtime, cwd: '/workspace', reveal: false }), store.newSession({ runtime, cwd: '/workspace', reveal: false })])
  expect(creates).toBe(2)
  expect(reads).toBe(5) // One saved pick, then discovery and application per creation.
})

it.each(['saved model', 'first pick'] as const)('waits for a delayed model pick before starting with %s', async (initial) => {
  const store = new AppStore('ws://localhost:0/')
  let preferences: Record<string, unknown> = {}
  let release!: () => void
  let delay = true
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown>; patch?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      if (params.values?.model === 'current' && delay) {
        delay = false
        await new Promise<void>((resolve) => { release = resolve })
      }
      return [{ ...declared[0]!, currentValue: params.values?.model ?? 'old' }, declared[1]!]
    }
    if (method === 'app/state/set') preferences = { ...preferences, ...params.patch }
    if (method === 'session/create') return { runtime, id: sessionId('pending-pick'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  if (initial === 'saved model') await store.setNewSessionDefault(runtime, 'model', 'old')
  const picked = store.setNewSessionDefault(runtime, 'model', 'current')
  const creating = store.newSession({ runtime, cwd: '/workspace' })
  // Let creation reach its defaults boundary while the user pick is pending.
  await new Promise((resolve) => setTimeout(resolve, 0))
  release()
  await Promise.all([picked, creating])

  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { model: 'current' } } })
  expect(preferences).toMatchObject({ draftValues: { [runtime]: { model: 'current' } }, staleDraftDefaults: { [runtime]: [] } })
})

it.each(['refusal', 'transient error'] as const)('keeps a saved non-default model when a mode update fails with %s', async (failure) => {
  const store = new AppStore('ws://localhost:0/')
  let preferences: Record<string, unknown> = {}
  let failing = true
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown>; patch?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      if (params.values?.mode === 'act' && failing) {
        failing = failure === 'refusal'
        throw new Error(failure === 'refusal' ? 'The agent refused this mode.' : 'Request interrupted.')
      }
      return [{ ...declared[0]!, currentValue: params.values?.model ?? 'old' },
        { ...declared[1]!, choices: [{ value: 'plan', label: 'Plan' }, { value: 'act', label: 'Act' }] }]
    }
    if (method === 'app/state/set') preferences = { ...preferences, ...params.patch }
    if (method === 'session/create') return { runtime, id: sessionId('failed-mode'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'current')
  await store.setNewSessionDefault(runtime, 'mode', 'act')

  // Taken back, and said in one sentence: it was never a saved default, so none is marked as gone.
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
  expect(store.getSnapshot().notices.map((one) => one.message))
    .toEqual([`Couldn't set Mode to Act: ${failure === 'refusal' ? 'The agent refused this mode.' : 'Request interrupted.'}`])
  expect(preferences).toMatchObject({ draftValues: { [runtime]: { model: 'current' } } })
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { model: 'current' } } })
})

it('retains a rejected saved pick with its original value while accepted defaults still send', async () => {
  const store = new AppStore('ws://localhost:0/')
  let options = declared
  const writes: Record<string, unknown>[] = []
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
    if (method === 'runtime/sessionDefaults') return options
    if (method === 'app/state/set') { writes.push(params); return {} }
    if (method === 'session/create') return { runtime, id: sessionId('new'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return null
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  await store.setNewSessionDefault(runtime, 'mode', 'plan')
  options = [{ ...declared[0]!, currentValue: 'current', choices: [{ value: 'current', label: 'Current model' }] } as ConfigOption, declared[1]!]
  await store.newSessionDefaultsFor(runtime)
  expect(store.getSnapshot().staleDraftDefaults?.[runtime]).toMatchObject([{ id: 'model', value: 'old', valueLabel: 'Old model', category: 'model' }])
  await store.newSession({ runtime, cwd: '/workspace' })
  const create = request.mock.calls.find(([method]) => method === 'session/create')
  expect(create?.[1]).toMatchObject({ options: { options: { mode: 'plan' } } })
  expect(writes.at(-1)).toMatchObject({ patch: { staleDraftDefaults: { [runtime]: [{ id: 'model', value: 'old' }] } } })
})

it('persists rejected picks across reload and clears both the warning and preference in one action', async () => {
  let preferences: Record<string, unknown> = {}
  let options = declared
  const setup = () => {
    const store = new AppStore('ws://localhost:0/')
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
      if (method === 'runtime/sessionDefaults') return options
      if (method === 'app/state/get') return preferences
      if (method === 'app/state/set') { preferences = { ...preferences, ...(params.patch as Record<string, unknown>) }; return {} }
      return null
    }) as never)
    return { store, request }
  }
  const first = setup()
  await first.store.setNewSessionDefault(runtime, 'model', 'old')
  await first.store.setNewSessionDefault(runtime, 'mode', 'plan')
  options = [declared[1]!]
  await first.store.newSessionDefaultsFor(runtime)
  expect(first.store.getSnapshot().staleDraftDefaults[runtime]).toMatchObject([{ id: 'model', value: 'old', reason: 'This setting is no longer offered.' }])
  const reloaded = setup()
  await reloaded.store.loadPreferences()
  await reloaded.store.newSessionDefaultsFor(runtime)
  expect(reloaded.store.getSnapshot().staleDraftDefaults[runtime]).toEqual(first.store.getSnapshot().staleDraftDefaults[runtime])
  expect(reloaded.request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => params)).toEqual([{ runtime }, { runtime, values: { mode: 'plan' } }])
  await reloaded.store.clearNewSessionDefault(runtime, 'model')
  expect(reloaded.store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
  expect(preferences).toMatchObject({ draftValues: { [runtime]: { mode: 'plan' } }, staleDraftDefaults: { [runtime]: [] } })
  const afterClear = setup()
  await afterClear.store.loadPreferences()
  expect(afterClear.store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
})

it('takes a refused pick back and does not send it in the next defaults request', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method !== 'runtime/sessionDefaults') return {}
    if (params.values?.model === 'rejected') throw new Error('The agent refused this model.')
    return declared
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'rejected')
  expect(store.getSnapshot().staleDraftDefaults[runtime] ?? []).toEqual([])
  expect(store.getSnapshot().notices.map((one) => one.message)).toEqual(["Couldn't set Model to rejected: The agent refused this model."])
  await store.newSessionDefaultsFor(runtime)
  const last = request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').at(-1)
  expect(last?.[1]).toEqual({ runtime })
})

it('says so when the agent answers an offered pick with another value', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => method === 'runtime/sessionDefaults' ? declared : {}) as never)
  await store.setNewSessionDefault(runtime, 'model', 'current')
  expect(store.getSnapshot().staleDraftDefaults[runtime] ?? []).toEqual([])
  expect(store.getSnapshot().notices.map((one) => one.message)).toEqual(["Couldn't set Model to current: it stays on Old model."])
  // Not kept anywhere: not in the picks, not in what is saved, and not in the next question.
  expect(store.savedNewSessionDefaults(runtime)).toEqual({})
  const saved = request.mock.calls.filter(([method]) => method === 'app/state/set').map(([, params]) => (params as { patch: { draftValues?: Record<string, unknown> } }).patch)
  expect(saved.filter((patch) => JSON.stringify(patch.draftValues?.[runtime] ?? {}) !== '{}')).toEqual([])
  await store.newSessionDefaultsFor(runtime)
  expect(request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').at(-1)?.[1]).toEqual({ runtime })
})

it('treats a known list replaced by no controls as stale, while first discovery stays unknown', async () => {
  const store = new AppStore('ws://localhost:0/')
  let options: readonly ConfigOption[] = declared
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => method === 'runtime/sessionDefaults' ? options : {}) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  options = []
  await store.newSessionDefaultsFor(runtime)
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toMatchObject([{ id: 'model', value: 'old' }])
  await store.newSessionDefaultsFor(runtime)
  expect(request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').at(-1)?.[1]).toEqual({ runtime })
})

it('does not restore a cleared pick when an older defaults refresh answers later', async () => {
  const store = new AppStore('ws://localhost:0/')
  let release!: (value: readonly ConfigOption[]) => void
  let read = 0
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method !== 'runtime/sessionDefaults') return {}
    if (++read === 2) return new Promise((resolve) => { release = resolve })
    return declared
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  const pending = store.newSessionDefaultsFor(runtime)
  await store.clearNewSessionDefault(runtime, 'model')
  release([declared[1]!])
  await pending
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toEqual([])
})

it('orders preference writes so an older pending save cannot overwrite clearing', async () => {
  const store = new AppStore('ws://localhost:0/')
  let preferences: Record<string, unknown> = {}
  let release!: () => void
  let writes = 0
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { patch?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') return declared
    if (method === 'app/state/set') {
      if (++writes === 1) await new Promise<void>((resolve) => { release = resolve })
      preferences = { ...preferences, ...params.patch }
    }
    return {}
  }) as never)
  const picked = store.setNewSessionDefault(runtime, 'model', 'old')
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  const cleared = store.clearNewSessionDefault(runtime, 'model')
  release()
  await Promise.all([picked, cleared])
  await Promise.resolve()
  await vi.waitFor(() => expect(writes).toBe(2))
  // Exactly: an empty object inside `toMatchObject` matches anything.
  expect(preferences['draftValues']).toEqual({ [runtime]: {} })
  expect(preferences['staleDraftDefaults']).toEqual({ [runtime]: [] })
})

it('remembers the affected slot and original label when a saved option disappears after reload', async () => {
  let preferences: Record<string, unknown> = {}
  let options: readonly ConfigOption[] = declared
  const setup = () => {
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { patch?: Record<string, unknown> }) => {
      if (method === 'runtime/sessionDefaults') return options
      if (method === 'app/state/get') return preferences
      if (method === 'app/state/set') preferences = { ...preferences, ...params.patch }
      return {}
    }) as never)
    return store
  }
  await setup().setNewSessionDefault(runtime, 'model', 'old')
  options = [declared[1]!]
  const reloaded = setup()
  await reloaded.loadPreferences()
  await reloaded.newSessionDefaultsFor(runtime)
  expect(reloaded.getSnapshot().staleDraftDefaults[runtime]).toMatchObject([{ id: 'model', label: 'Model', category: 'model', value: 'old', valueLabel: 'Old model' }])
})

it('flags saved picks from a live whole-list replacement without changing the current selection', async () => {
  const store = new AppStore('ws://localhost:0/')
  let options = declared
  const id = sessionId('live')
  const session = { runtime, id, cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0, options }
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') return options
    if (method === 'session/read' || method === 'session/resume') return session
    return {}
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  await store.openSession(id, { runtime })
  options = [{ ...declared[0]!, currentValue: 'old', choices: [{ value: 'current', label: 'Current model' }] } as ConfigOption, declared[1]!]
  const transport = store.transport as unknown as { handlers: TransportEvents }
  transport.handlers.onEvent(runtime, { type: 'session/options', sessionId: id, options })
  await vi.waitFor(() => expect(store.getSnapshot().staleDraftDefaults[runtime]).toMatchObject([{ id: 'model', value: 'old' }]))
  expect(request.mock.calls.some(([method]) => method === 'session/options/set')).toBe(false)
})

it('does not submit a saved value that the refreshed declarations no longer offer', async () => {
  const store = new AppStore('ws://localhost:0/')
  let options = declared
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => method === 'runtime/sessionDefaults' ? options : {}) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  request.mockClear()
  options = [declared[1]!]
  await store.newSessionDefaultsFor(runtime)
  expect(request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => params)).toEqual([{ runtime }])
})

it('keeps an option-only live update local when no saved picks need validation', async () => {
  const store = new AppStore('ws://localhost:0/')
  const id = sessionId('live-no-defaults')
  const session = { runtime, id, cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0, options: declared }
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) =>
    method === 'session/read' || method === 'session/resume' ? session : []) as never)
  await store.openSession(id, { runtime })
  request.mockClear()
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/options', sessionId: id, options: [declared[1]!] })
  expect(request.mock.calls).toEqual([])
})

it('reports a defaults resolver rejection from a live option update', async () => {
  const store = new AppStore('ws://localhost:0/')
  const id = sessionId('live-defaults')
  const session = { runtime, id, cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0, options: declared }
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) =>
    method === 'runtime/sessionDefaults' ? declared : method === 'session/read' || method === 'session/resume' ? session : {}) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  await store.openSession(id, { runtime })
  vi.spyOn(store, 'newSessionDefaultsFor').mockRejectedValue(new Error('Recommendation unavailable.'))
  const notice = vi.spyOn(store, 'resultNotice')
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/options', sessionId: id, options: declared })
  await vi.waitFor(() => expect(notice).toHaveBeenCalledWith('warning', "Couldn't load the agent's options: Recommendation unavailable.", undefined, undefined, 'draft-options:test-agent'))
})

it('validates saved picks again at session creation before sending any start options', async () => {
  const store = new AppStore('ws://localhost:0/')
  let options = declared
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') return options
    if (method === 'session/create') return { runtime, id: sessionId('fresh'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return []
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  options = [declared[1]!]
  await store.newSession({ runtime, cwd: '/workspace' })
  const create = request.mock.calls.find(([method]) => method === 'session/create')
  expect(create?.[1]).toEqual({ runtime, options: { cwd: '/workspace' } })
  expect(request.mock.calls.filter(([method]) => method === 'runtime/sessionDefaults').at(-1)?.[1]).toEqual({ runtime, cwd: '/workspace', starting: true })
  expect(store.getSnapshot().staleDraftDefaults[runtime]).toMatchObject([{ id: 'model', value: 'old' }])
})


it('starts an unsaved conversation with adapter recommendations and preserves explicit picks', async () => {
  const store = new AppStore('ws://localhost:0/')
  const options = [
    { id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: 'large', recommendedValue: 'small', choices: [{ value: 'small', label: 'Small' }, { value: 'large', label: 'Large' }] },
    { id: 'effort', type: 'select', category: 'thought_level', label: 'Effort', currentValue: 'high', recommendedValue: 'medium', choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] },
    { id: 'access', type: 'select', category: '_permissions', label: 'Access', currentValue: 'full', recommendedValue: 'workspace', choices: [{ value: 'workspace', label: 'Workspace' }, { value: 'full', label: 'Full' }] },
  ]
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') return options.map(option => ({ ...option, currentValue: params.values?.[option.id] ?? option.currentValue }))
    if (method === 'session/create') return { runtime, id: sessionId('careful'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1]).toMatchObject({ options: { options: { model: 'small', effort: 'medium', access: 'workspace' } } })
  await store.setNewSessionDefault(runtime, 'model', 'large')
  await store.setNewSessionDefault(runtime, 'access', 'full')
  request.mockClear()
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1]).toMatchObject({ options: { options: { model: 'large', effort: 'medium', access: 'full' } } })
})

it.each([false, true])('resolves recommended model and effort with an obsolete saved model: %s', async (obsolete) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      const selected = params.values?.model ?? 'large'
      if (params.values?.effort === 'high' && selected === 'small') throw new Error('Small has no high effort')
      return [
        { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: selected, recommendedValue: 'small', choices: [{ value: 'small', label: 'Small' }, { value: 'large', label: 'Large' }] },
        { id: 'effort', label: 'Effort', category: 'thought_level', type: 'select', currentValue: selected === 'small' ? 'low' : 'high', recommendedValue: selected === 'small' ? 'low' : 'high', choices: [{ value: selected === 'small' ? 'low' : 'high', label: 'Effort' }] },
      ]
    }
    if (method === 'app/state/get') return obsolete ? { draftValues: { [runtime]: { model: 'gone' } } } : {}
    if (method === 'session/create') return { runtime, id: sessionId('dependent'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  await store.loadPreferences()
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1]).toMatchObject({ options: { options: { model: 'small', effort: 'low' } } })
})

it('does not start when a runtime ignores the recommended access value', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') return [{ id: 'access', label: 'Access', type: 'select', category: '_permissions', currentValue: 'full', recommendedValue: 'workspace', choices: [{ value: 'workspace', label: 'Workspace' }, { value: 'full', label: 'Full' }] }]
    return {}
  }) as never)
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.some(([method]) => method === 'session/create')).toBe(false)
})

it('reports a refused recommendation during composer refresh without rejecting the refresh task', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime })
  vi.spyOn(store, 'newSessionDefaultsFor').mockRejectedValue(new Error('The runtime refused its recommendation.'))
  const notice = vi.spyOn(store, 'resultNotice')
  await expect(store.loadDraftOptions()).resolves.toBeUndefined()
  expect(notice).toHaveBeenCalledWith('warning', "Couldn't load the agent's options: The runtime refused its recommendation.", undefined, undefined, 'draft-options:test-agent')
})

/* An agent that is signed out refuses this read in so many words, and its
   page already says it is not signed in: the banner, and the Accounts card.
   The refusal as a toast repeated that as a paragraph of protocol text, and
   stayed up on the next agent's page (#1775). */
const refusal = 'Authentication required — No authentication method selected. Either call the `authenticate` method, or set `auth.type` in settings.json.'

it.each([
  ['signed out', { accounts: [], signInMethods: [] }],
  ['not heard from yet', undefined],
] as const)('keeps a sign-in refusal out of the toasts while the agent is %s', async (_, account) => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, accountsByRuntime: account ? { [runtime]: account } : {} })
  vi.spyOn(store, 'newSessionDefaultsFor').mockRejectedValue(new Error(refusal))
  const notice = vi.spyOn(store, 'resultNotice')
  await store.loadDraftOptions()
  expect(notice).not.toHaveBeenCalled()
})

it('still raises a sign-in refusal from an agent the desk shows as signed in', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, accountsByRuntime: {
    [runtime]: { accounts: [{ kind: 'oauth', label: 'dev@example.com' }], signInMethods: [] },
  } })
  vi.spyOn(store, 'newSessionDefaultsFor').mockRejectedValue(new Error(refusal))
  const notice = vi.spyOn(store, 'resultNotice')
  await store.loadDraftOptions()
  expect(notice).toHaveBeenCalledWith('warning', `Couldn't load the agent's options: ${refusal}`, undefined, undefined, 'draft-options:test-agent')
})


it.each(['accepts', 'ignores', 'fails again'] as const)('resolves recommendations after discovery retries and the runtime %s them', async (reply) => {
  const store = new AppStore('ws://localhost:0/')
  let reads = 0
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      if (++reads === 1 || reply === 'fails again') throw new Error('Discovery interrupted.')
      return [{ id: 'access', label: 'Access', type: 'select', category: '_permissions',
        currentValue: reply === 'accepts' ? params.values?.access ?? 'full' : 'full', recommendedValue: 'workspace',
        choices: [{ value: 'workspace', label: 'Workspace' }, { value: 'full', label: 'Full' }] }]
    }
    if (method === 'session/create') return { runtime, id: sessionId('retried'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  await store.newSession({ runtime, cwd: '/workspace' })
  const create = request.mock.calls.find(([method]) => method === 'session/create')
  if (reply === 'accepts') expect(create?.[1]).toMatchObject({ options: { options: { access: 'workspace' } } })
  else expect(create).toBeUndefined()
})

it.each([['_permissions', 'gone'], ['model', 'gone'], ['_permissions', 'careful']])('checks a replacement recommendation for a rejected saved %s pick %s', async (category, saved) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'app/state/get') return { draftValues: { [runtime]: { pick: saved } } }
    if (method === 'runtime/sessionDefaults') return [{ id: 'pick', label: 'Pick', type: 'select', category,
      currentValue: 'expensive', recommendedValue: 'careful', choices: [{ value: 'careful', label: 'Careful' }, { value: 'expensive', label: 'Expensive' }] }]
    return {}
  }) as never)
  await store.loadPreferences()
  await expect(store.newSessionDefaultsFor(runtime)).rejects.toThrow('did not accept its recommended Pick')
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.some(([method]) => method === 'session/create')).toBe(false)
})

it('falls back to the effort the agent holds when it will not take its recommended one (#2332)', async () => {
  const store = new AppStore('ws://localhost:0/')
  const notice = vi.spyOn(store, 'resultNotice')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') return [{ id: 'effort', label: 'Effort', type: 'select', category: 'thought_level',
      currentValue: 'medium', recommendedValue: 'xhigh', choices: [{ value: 'xhigh', label: 'Extra high' }, { value: 'medium', label: 'Medium' }] }]
    return {}
  }) as never)
  const options = await store.newSessionDefaultsFor(runtime)
  expect(options[0]?.currentValue).toBe('medium')
  await store.loadDraftOptions()
  expect(notice).not.toHaveBeenCalled()
})

it('tells a failed read of an agent\'s options once, until a read succeeds (#2332)', async () => {
  const store = new AppStore('ws://localhost:0/')
  const notice = vi.spyOn(store, 'resultNotice')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime })
  let fail = true
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') { if (fail) throw new Error('Agent unavailable.'); return [] }
    return {}
  }) as never)
  await store.loadDraftOptions()
  await store.loadDraftOptions()
  await store.loadDraftOptions()
  expect(notice).toHaveBeenCalledTimes(1)
  fail = false
  await store.loadDraftOptions()
  fail = true
  await store.loadDraftOptions()
  expect(notice).toHaveBeenCalledTimes(2)
})

it('names the agent and the action when loading its new-session options fails (#2281)', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), {
    activeRuntime: runtime,
    runtimes: [{ id: runtime, name: 'Test Agent', presentation: { name: 'Test Agent' } }],
  })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') {
      throw new Error('Internal service failure — LocationNotFoundError')
    }
    return {}
  }) as never)
  await store.loadDraftOptions()
  expect(store.getSnapshot().notices.at(-1)?.message)
    .toBe("Couldn't load Test Agent's options: Internal service failure — LocationNotFoundError")
})

it('tells nothing of a read the agent\'s stop cut short, and takes a toast down when another agent is chosen (blind test sam-27)', async () => {
  const store = new AppStore('ws://localhost:0/')
  const other = 'runtime-other' as typeof runtime
  Object.assign(store.getSnapshot(), {
    activeRuntime: runtime,
    runtimes: [{ id: runtime, name: 'Test Agent', presentation: { name: 'Test Agent' } }, { id: other, name: 'Other', presentation: { name: 'Other' } }],
  })
  let refusal = 'The agent was stopped.'
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') throw new Error(refusal)
    return {}
  }) as never)
  await store.loadDraftOptions()
  expect(store.getSnapshot().notices).toEqual([])
  refusal = 'Internal service failure'
  await store.loadDraftOptions()
  expect(store.getSnapshot().notices.map(notice => notice.message)).toEqual(["Couldn't load Test Agent's options: Internal service failure"])
  await store.selectRuntime(other).catch(() => {})
  expect(store.getSnapshot().notices).toEqual([])
})

it('reads the Team start model, note and actual effort from a fresh probe', async () => {
  const store = new AppStore('ws://localhost:0/')
  const model: ConfigOption = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'current',
    description: 'The model for new chats.',
    choices: [{ value: 'old', label: 'Old model', description: 'Old note.' }, { value: 'current', label: 'Current model', description: ' Current note. ' }] }
  const effort: ConfigOption = { id: 'thinking', label: 'Effort', category: 'thought_level', type: 'select', currentValue: 'max', recommendedValue: 'medium',
    choices: [{ value: 'medium', label: 'Medium' }, { value: 'max', label: 'Max' }] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue([model, effort] as never)
  expect(await store.startModelFor(runtime, '/project')).toEqual({ model: 'current', note: 'Current note.', effort: 'max', effortLabel: 'Max' })
  // A fresh read never inherits the composer's or Settings' shared draft picks.
  expect(request).toHaveBeenCalledWith('runtime/sessionDefaults', { runtime, cwd: '/project', fresh: true })
  request.mockResolvedValue([{ ...model, choices: [{ value: 'current', label: 'Current model' }] }] as never)
  expect(await store.startModelFor(runtime, '/project')).toEqual({ model: 'current', note: null, effort: null, effortLabel: null })
})

it('shares one start-model read across Seats on the same agent and folder (#2524)', async () => {
  const store = new AppStore('ws://localhost:0/')
  const model: ConfigOption = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'current',
    choices: [{ value: 'current', label: 'Current model' }] }
  let answer!: (value: never) => void
  const request = vi.spyOn(store.transport, 'request').mockImplementation(() => new Promise(resolve => { answer = resolve as never }))
  const first = store.startModelFor(runtime, '/project'), second = store.startModelFor(runtime, '/project')
  expect(request).toHaveBeenCalledTimes(1)
  answer([model] as never)
  expect(await Promise.all([first, second])).toEqual([
    { model: 'current', note: null, effort: null, effortLabel: null }, { model: 'current', note: null, effort: null, effortLabel: null },
  ])
  // Once answered, a later read asks again: the agent's configuration may have changed.
  request.mockResolvedValue([model] as never)
  await store.startModelFor(runtime, '/project')
  await store.startModelFor(runtime, '/other')
  expect(request).toHaveBeenCalledTimes(3)
})

it('keeps what an agent starts with for the menus to show, until its catalogue changes', async () => {
  const store = new AppStore('ws://localhost:0/')
  const model: ConfigOption = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'current',
    choices: [{ value: 'current', label: 'Current model' }] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue([model] as never)
  const key = startKey(runtime, '/project')
  expect(key in store.getSnapshot().startModels).toBe(false)
  await store.startModelFor(runtime, '/project')
  expect(store.getSnapshot().startModels[key]).toMatchObject({ model: 'current' })

  const changed = () => (store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'catalog/changed', runtime } as AgentEvent)
  changed()
  expect(key in store.getSnapshot().startModels).toBe(false)

  // Waking the agent for the read changes its catalogue first: the answer on its way comes after that, and is kept.
  let answer!: (value: never) => void
  request.mockImplementation(() => new Promise(resolve => { answer = resolve as never }))
  const late = store.startModelFor(runtime, '/project')
  changed()
  answer([model] as never)
  await late
  expect(store.getSnapshot().startModels[key]).toMatchObject({ model: 'current' })
  changed()

  // A read that failed is not an answer; an agent that offers nothing has given one.
  request.mockRejectedValue(new Error('Signed out.'))
  await store.startModelFor(runtime, '/project')
  expect(key in store.getSnapshot().startModels).toBe(false)
  request.mockResolvedValue([] as never)
  await store.startModelFor(runtime, '/project')
  expect(store.getSnapshot().startModels[key]).toBeNull()
})

describe('what an agent starts with', () => {
  const setup = async () => {
    const store = new AppStore('ws://localhost:0/')
    Object.assign(store.getSnapshot(), { workspace: { path: '/project', name: 'project' } })
    const key = startKey(runtime, '/project')
    let model = 'old', refreshed = true, answer: (() => void) | null = null, held = false
    const fresh = vi.fn()
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { fresh?: boolean }) => {
      if (method === 'runtime/refreshCatalog') return { refreshed, installation: null }
      if (method !== 'runtime/sessionDefaults' || !params.fresh) return null
      fresh()
      const options = [{ ...declared[0]!, currentValue: model }]
      if (held) await new Promise<void>(resolve => { answer = resolve })
      return options
    }) as never)
    await store.startModelFor(runtime, '/project')
    expect(store.getSnapshot().startModels[key]).toMatchObject({ model: 'old' })
    const events = (store.transport as unknown as { handlers: TransportEvents }).handlers
    return { store, key, fresh, events, known: () => store.getSnapshot().startModels[key], set: (next: { model?: string; refreshed?: boolean; held?: boolean }) => {
      model = next.model ?? model; refreshed = next.refreshed ?? refreshed; held = next.held ?? held
    }, answer: () => answer!() }
  }

  it('is forgotten when the agent signs in as somebody else, with the answer on its way', async () => {
    const { store, events, known, set, answer } = await setup()
    // A poll that changes nothing about who is signed in leaves it.
    events.onEvent(runtime, { type: 'account/changed', runtime, background: true } as AgentEvent)
    expect(known()).toMatchObject({ model: 'old' })
    set({ held: true })
    const late = store.startModelFor(runtime, '/project')
    await Promise.resolve()
    events.onEvent(runtime, { type: 'account/changed', runtime } as AgentEvent)
    expect(known()).toBeUndefined()
    answer()
    await late
    expect(known()).toBeUndefined()
  })

  it('is read again when a person refreshes the models, also when the list stays the same', async () => {
    const { store, fresh, known, set } = await setup()
    set({ model: 'current' })
    await store.refreshCatalog(runtime)
    await vi.waitFor(() => expect(known()).toMatchObject({ model: 'current' }))
    expect(fresh).toHaveBeenCalledTimes(2)
    // An agent that would not refresh is not asked.
    set({ refreshed: false })
    await store.refreshCatalog(runtime)
    expect(fresh).toHaveBeenCalledTimes(2)
  })
})

describe('a model default that cannot be used', () => {
  const setup = () => {
    const store = new AppStore('ws://localhost:0/')
    let preferences: Record<string, unknown> = {}
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
      if (method === 'runtime/sessionDefaults') {
        const model = (params.values as Record<string, unknown> | undefined)?.['model'] ?? 'old'
        return [{ ...declared[0]!, currentValue: model }]
      }
      if (method === 'app/state/set') { preferences = { ...preferences, ...(params.patch as Record<string, unknown>) }; return {} }
      return null
    }) as never)
    const id = sessionId('one')
    const key = sessionKey(runtime, id)
    const modelOn = (model: string): Session => ({
      id, runtime, cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0, itemsLoaded: true,
      options: [{ ...declared[0]!, currentValue: model }],
    } as never)
    const finish = (model: string, status: 'completed' | 'failed', code?: string) => {
      Object.assign(store.getSnapshot(), { sessions: new Map([[key, modelOn(model)]]) })
      ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'turn/completed', sessionId: id,
        turn: { id: turnId('t'), status, items: [], ...(code ? { error: { message: 'x', code } } : {}) } } as AgentEvent)
    }
    return { store, finish, preferences: () => preferences }
  }

  it('moves to the last model that finished a turn when the new pick does not exist', async () => {
    const { store, finish, preferences } = setup()
    await store.setNewSessionDefault(runtime, 'model', 'old')
    finish('old', 'completed')
    await store.setNewSessionDefault(runtime, 'model', 'current')
    finish('current', 'failed', 'modelUnavailable')
    await vi.waitFor(() => expect(preferences()['draftValues']).toEqual({ [runtime]: { model: 'old' } }))
    expect(preferences()['completedModels']).toEqual({ [runtime]: ['old'] })
  })

  it('drops a never-worked pick when nothing is known to have worked', async () => {
    const { store, finish, preferences } = setup()
    await store.setNewSessionDefault(runtime, 'model', 'current')
    finish('current', 'failed', 'modelUnavailable')
    await vi.waitFor(() => expect(preferences()['draftValues']).toEqual({ [runtime]: {} }))
  })

  it.each(['auth', 'network', 'credits', 'rateLimit', 'unknown'])('keeps the default when the failure is %s, not the model', async code => {
    const { store, finish, preferences } = setup()
    await store.setNewSessionDefault(runtime, 'model', 'current')
    finish('current', 'failed', code)
    await new Promise(done => setTimeout(done, 20))
    expect(preferences()['draftValues']).toEqual({ [runtime]: { model: 'current' } })
  })

  it('never demotes a pick that has finished a turn before', async () => {
    const { store, finish, preferences } = setup()
    await store.setNewSessionDefault(runtime, 'model', 'current')
    finish('current', 'completed')
    finish('current', 'failed', 'modelUnavailable')
    await new Promise(done => setTimeout(done, 20))
    expect(preferences()['draftValues']).toEqual({ [runtime]: { model: 'current' } })
  })

  it('does not restore a last-good model the catalogue no longer lists', async () => {
    const { store, finish, preferences } = setup()
    finish('retired', 'completed')
    await store.setNewSessionDefault(runtime, 'model', 'current')
    finish('current', 'failed', 'modelUnavailable')
    await vi.waitFor(() => expect(preferences()['draftValues']).toEqual({ [runtime]: {} }))
  })
})

it('starts a desk conversation on a high-risk mode saved as the agent default, which a phone start drops (phone-work.test.ts)', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') {
      return [{ id: 'mode', label: 'Mode', category: 'mode', type: 'select', currentValue: params.values?.mode ?? 'default', recommendedValue: 'default',
        choices: [{ value: 'default', label: 'Default' }, { value: 'bypassPermissions', label: 'Skip all permissions', risk: 'high' }] }]
    }
    if (method === 'session/create') return { runtime, id: sessionId('skip-all'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return {}
  }) as never)
  await store.setNewSessionDefault(runtime, 'mode', 'bypassPermissions')
  await store.newSession({ runtime, cwd: '/workspace' })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { mode: 'bypassPermissions' } } })
})

describe('a draft pick before the runtime answers', () => {
  it('shows on the control at once and is replaced by the answer', async () => {
    const store = new AppStore('ws://localhost:0/')
    Object.assign(store.getSnapshot(), { activeRuntime: runtime, draftOptions: declared })
    let answer!: (options: readonly ConfigOption[]) => void
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
      if (method === 'runtime/sessionDefaults') return new Promise<readonly ConfigOption[]>((resolve) => { answer = resolve })
      return {}
    }) as never)
    const picked = store.setNewSessionDefault(runtime, 'model', 'current')
    expect(store.getSnapshot().draftOptions?.find((one) => one.id === 'model')?.currentValue).toBe('current')
    answer([{ ...declared[0]!, currentValue: 'current' } as ConfigOption, declared[1]!])
    await picked
    expect(store.getSnapshot().draftOptions?.find((one) => one.id === 'model')?.currentValue).toBe('current')
    expect(store.getSnapshot().draftValues).toEqual({ model: 'current' })
  })

  it('goes back to the last known value when nothing answers', async () => {
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
      if (method === 'runtime/sessionDefaults' && !params.values) return declared
      if (method === 'runtime/sessionDefaults') throw new Error('The runtime stopped.')
      return {}
    }) as never)
    Object.assign(store.getSnapshot(), { activeRuntime: runtime })
    await store.loadDraftOptions()
    expect(store.getSnapshot().draftOptions?.find((one) => one.id === 'model')?.currentValue).toBe('old')
    const picked = store.setNewSessionDefault(runtime, 'model', 'current')
    expect(store.getSnapshot().draftOptions?.find((one) => one.id === 'model')?.currentValue).toBe('current')
    await picked
    expect(store.getSnapshot().draftOptions?.find((one) => one.id === 'model')?.currentValue).toBe('old')
  })

  it('never draws a choice the runtime does not offer', async () => {
    const store = new AppStore('ws://localhost:0/')
    Object.assign(store.getSnapshot(), { activeRuntime: runtime, draftOptions: declared })
    vi.spyOn(store.transport, 'request').mockImplementation((async () => new Promise(() => {})) as never)
    void store.setNewSessionDefault(runtime, 'model', 'missing')
    expect(store.getSnapshot().draftOptions?.find((one) => one.id === 'model')?.currentValue).toBe('old')
  })
})

it('a model picked in a conversation is the next new chat\'s model for that agent', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, workspace: { path: '/workspace', name: 'workspace' } })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') return [{ ...declared[0]!, currentValue: params.values?.model ?? 'old' }]
    if (method === 'session/create') return { runtime, id: sessionId('next'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    return null
  }) as never)
  const key = sessionKey(runtime, sessionId('running'))
  const running = { runtime, id: sessionId('running'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 } as unknown as Session
  const layout = store.getSnapshot().layout
  Object.assign(store.getSnapshot(), { sessions: new Map([[key, running]]),
    layout: { ...layout, root: { kind: 'pane', id: 'running-pane', view: { kind: 'conversation', session: key } } } })

  await store.setOption('model', 'current', key)
  await vi.waitFor(() => expect(store.getSnapshot().draftValues).toEqual({ model: 'current' }))

  request.mockClear()
  await store.newSession({ runtime, cwd: '/workspace', reveal: false })
  expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
    .toMatchObject({ options: { options: { model: 'current' } } })
})

it('models picked quickly one after another leave the last one taken for the next chat, whatever order they are answered in', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, workspace: { path: '/workspace', name: 'workspace' } })
  const answers = new Map<unknown, (error?: Error) => void>()
  vi.spyOn(store.transport, 'request').mockImplementation(((method: HostMethodName, params: { value?: unknown }) => method === 'session/options/set'
    ? new Promise((resolve, reject) => answers.set(params.value, error => error ? reject(error) : resolve(null)))
    : Promise.resolve(null)) as never)
  const key = sessionKey(runtime, sessionId('running'))
  const running = { runtime, id: sessionId('running'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 } as unknown as Session
  const layout = store.getSnapshot().layout
  Object.assign(store.getSnapshot(), { sessions: new Map([[key, running]]),
    layout: { ...layout, root: { kind: 'pane', id: 'running-pane', view: { kind: 'conversation', session: key } } } })
  const [first, second, third] = ['a', 'b', 'c'].map(model => store.setOption('model', model, key))
  answers.get('a')!()
  await first
  answers.get('c')!()
  await third
  expect(store.getSnapshot().draftValues).toEqual({ model: 'c' })
  answers.get('b')!()
  await second
  expect(store.getSnapshot().draftValues).toEqual({ model: 'c' })
  // A later pick that was refused took nothing: the one before it stands.
  const [fourth, fifth] = ['d', 'e'].map(model => store.setOption('model', model, key))
  answers.get('e')!(new Error('No such model.'))
  await fifth
  answers.get('d')!()
  await fourth
  expect(store.getSnapshot().draftValues).toEqual({ model: 'd' })
})

it('a model picked in a Team seat\'s conversation leaves the agent\'s next-chat model alone', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  const key = sessionKey(runtime, sessionId('seat'))
  const seat = { runtime, id: sessionId('seat'), cwd: '/workspace', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 } as unknown as Session
  Object.assign(store.getSnapshot(), { sessions: new Map([[key, seat]]), teams: new Map([['t1', { members: [key] }]]) })
  await store.setOption('model', 'seat-model', key)
  expect(store.getSnapshot().draftValues?.['model']).toBeUndefined()
  expect(request.mock.calls.map(([method]) => method)).toEqual(['session/options/set'])
  const agentSeat = { ...seat, id: sessionId('agent'), settings: { agent: 'reviewer' } } as unknown as Session
  const agentKey = sessionKey(runtime, sessionId('agent'))
  Object.assign(store.getSnapshot(), { sessions: new Map([[agentKey, agentSeat]]), teams: new Map() })
  await store.setOption('model', 'seat-model', agentKey)
  expect(store.getSnapshot().draftValues?.['model']).toBeUndefined()
})

it('an open new chat keeps its own model pick when a conversation picks another', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime, workspace: { path: '/workspace', name: 'workspace' } })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method === 'runtime/sessionDefaults') return [{ ...declared[0]!, currentValue: params.values?.model ?? 'old' }]
    return null
  }) as never)
  await store.setNewSessionDefault(runtime, 'model', 'old')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'old' })
  const key = sessionKey(runtime, sessionId('running'))
  const running = { runtime, id: sessionId('running'), cwd: '/elsewhere', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 } as unknown as Session
  const layout = store.getSnapshot().layout
  Object.assign(store.getSnapshot(), {
    sessions: new Map([[key, running]]),
    layout: { ...layout, root: { kind: 'pane', id: 'draft-pane', view: { kind: 'conversation', session: null } } },
  })
  await store.setOption('model', 'current', key)
  expect(store.getSnapshot().draftValues).toEqual({ model: 'old' })
})

describe('a permission level picked in a conversation (blind test round 23)', () => {
  // A control that ranks its levels and says where the agent starts, like Codex's approvals.
  const ranked: ConfigOption = { id: 'approvals', label: 'Approvals', category: '_permissions', type: 'select', currentValue: 'on-request',
    recommendedValue: 'on-request', carefulOrder: ['untrusted', 'on-request', 'never'],
    choices: [{ value: 'untrusted', label: 'Ask for everything' }, { value: 'on-request', label: 'Agent decides' },
      { value: 'on-failure', label: 'Ask on failure' }, { value: 'never', label: 'Never ask', risk: 'high' }] }
  // One like Claude Code's modes: ranked, with no recommendation, a reviewer that answers in the person's place and Plan.
  const modes: ConfigOption = { id: 'mode', label: 'Mode', category: '_permissions', type: 'select', currentValue: 'acceptEdits',
    carefulOrder: ['default', 'acceptEdits', 'auto', 'bypassPermissions'], collaboration: { planValue: 'plan', actValue: 'acceptEdits' },
    choices: [{ value: 'default', label: 'Manual' }, { value: 'acceptEdits', label: 'Accept edits' }, { value: 'auto', label: 'Auto', risk: 'elevated' },
      { value: 'bypassPermissions', label: 'Bypass', risk: 'high' }, { value: 'plan', label: 'Plan' }] }
  // One that says nothing about risk or order.
  const unmarked: ConfigOption = { id: 'approval', label: 'Permissions', category: '_permissions', type: 'select', currentValue: 'auto',
    choices: [{ value: 'manual', label: 'Manual' }, { value: 'auto', label: 'Auto' }] }
  const projects = [{ path: '/project-a', name: 'project-a', lastOpenedAt: 0 }, { path: '/project-b', name: 'project-b', lastOpenedAt: 0 }]
  const running = (store: AppStore, options: readonly ConfigOption[], cwd = '/project-a') => {
    const key = sessionKey(runtime, sessionId('running'))
    const session = { runtime, id: sessionId('running'), cwd, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0, options } as unknown as Session
    const layout = store.getSnapshot().layout
    Object.assign(store.getSnapshot(), { activeRuntime: runtime, sessions: new Map([[key, session]]), workspaces: projects,
      layout: { ...layout, root: { kind: 'pane', id: 'running-pane', view: { kind: 'conversation', session: key } } } })
    return key
  }
  const started = () => {
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
    return store
  }
  /** What a new chat in a project would start on, from what the store kept. */
  const draftIn = (store: AppStore, project: string, options: readonly ConfigOption[]) =>
    draftCarriedOf({ ...store.getSnapshot(), workspace: projects.find((one) => one.path === project)!, draftOptions: options, draftValues: {} })

  it('carries a level no wider than the agent’s own start to the project’s next chat', async () => {
    const store = started()
    await store.setOption('approvals', 'untrusted', running(store, [ranked]))
    expect(draftIn(store, '/project-a', [ranked])).toEqual({ approvals: 'untrusted' })
    // Kept for the project, never written as the agent's default for every project.
    expect(store.getSnapshot().draftValues['approvals']).toBeUndefined()
  })

  it.each([
    ['a level that runs without asking', [ranked], 'approvals', 'never'],
    ['a reviewer answering in the person’s place', [modes], 'mode', 'auto'],
    ['a level wider than the most careful, with no recommendation', [modes], 'mode', 'acceptEdits'],
    ['a level the control leaves unranked', [ranked], 'approvals', 'on-failure'],
    ['Plan', [modes], 'mode', 'plan'],
    ['a level on a control that says nothing about risk', [unmarked], 'approval', 'manual'],
  ] as const)('leaves %s with its conversation', async (_name, options, id, value) => {
    const store = started()
    await store.setOption(id, value, running(store, options))
    expect(store.getSnapshot().carriedLevels).toEqual({})
    expect(draftIn(store, '/project-a', options)).toBeNull()
  })

  it('carries the most careful level of a control with no recommendation', async () => {
    const store = started()
    await store.setOption('mode', 'default', running(store, [modes]))
    expect(draftIn(store, '/project-a', [modes])).toEqual({ mode: 'default' })
  })

  it('keeps one project’s level out of another project', async () => {
    const store = started()
    await store.setOption('approvals', 'untrusted', running(store, [ranked]))
    expect(draftIn(store, '/project-b', [ranked])).toBeNull()
  })

  it('forgets the kept level when a wider one is picked later', async () => {
    const store = started()
    const key = running(store, [ranked])
    await store.setOption('approvals', 'untrusted', key)
    await store.setOption('approvals', 'never', key)
    expect(draftIn(store, '/project-a', [ranked])).toBeNull()
  })

  it('starts the new conversation on the level the composer showed', async () => {
    const store = new AppStore('ws://localhost:0/')
    Object.assign(store.getSnapshot(), { activeRuntime: runtime })
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
      if (method === 'runtime/sessionDefaults') return [ranked]
      if (method === 'session/create') return { runtime, id: sessionId('carried'), cwd: '/project-a', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
      return []
    }) as never)
    await store.newSession({ cwd: '/project-a', reveal: false, carried: { runtime, values: { approvals: 'untrusted' } } })
    expect(request.mock.calls.find(([method]) => method === 'session/create')?.[1])
      .toMatchObject({ options: { options: { approvals: 'untrusted' } } })
  })

  it('yields to a default saved for the agent', async () => {
    const store = started()
    await store.setOption('approvals', 'untrusted', running(store, [ranked]))
    expect(draftCarriedOf({ ...store.getSnapshot(), workspace: projects[0]!, draftOptions: [ranked], draftValues: { approvals: 'on-request' } })).toBeNull()
  })
})

it('keeps the model an agent answers for a project, and has it before the next answer', async () => {
  let saved: Record<string, unknown> = {}
  const open = () => {
    const store = new AppStore('ws://localhost:0/')
    const workspace = { path: '/project-a', name: 'project-a', lastOpenedAt: 0 }
    Object.assign(store.getSnapshot(), { activeRuntime: runtime, workspace, workspaces: [workspace] })
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { patch?: Record<string, unknown> }) => {
      if (method === 'runtime/sessionDefaults') return [{ ...declared[0]!, currentValue: 'current' }]
      if (method === 'app/state/get') return saved
      if (method === 'app/state/set') saved = { ...saved, ...params.patch }
      return null
    }) as never)
    return store
  }
  const store = open()
  await store.newSessionDefaultsFor(runtime)
  const kept = { [runtime]: { '/project-a': { option: 'model', id: 'current', label: 'Current model' } } }
  expect(store.getSnapshot().lastModels).toEqual(kept)

  // An answer for another folder is not this project's.
  await store.newSessionDefaultsFor(runtime, '/elsewhere')
  expect(store.getSnapshot().lastModels).toEqual(kept)

  const reloaded = open()
  await reloaded.loadPreferences()
  expect(reloaded.getSnapshot().lastModels).toEqual(kept)
  expect(reloaded.getSnapshot().draftOptions).toBeNull()
})

it('takes defaults another program saved on the desk, over a read that was already on its way', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: runtime })
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  let first = true
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { values?: Record<string, unknown> }) => {
    if (method !== 'runtime/sessionDefaults') return {}
    if (first) { first = false; await held }
    return [{ ...declared[0]!, currentValue: params.values?.['model'] ?? 'old' }]
  }) as never)
  const older = store.loadDraftOptions()
  const { handlers } = store.transport as unknown as { handlers: { onNotification(value: unknown): void } }
  handlers.onNotification({ method: 'runtime/defaultsChanged', params: { runtime, values: { model: 'current' } } })
  expect(store.getSnapshot().draftValues).toEqual({ model: 'current' })
  await vi.waitFor(() => expect(store.getSnapshot().draftOptions?.[0]?.currentValue).toBe('current'))
  release()
  await older
  expect(store.getSnapshot().draftValues).toEqual({ model: 'current' })
  expect(store.getSnapshot().draftOptions?.[0]?.currentValue).toBe('current')
  expect(request.mock.calls.filter(([method]) => method === 'app/state/set'), 'the desk already saved it').toEqual([])
  // One that is not open keeps its own values, and the open one's stay.
  const other = runtimeId('other-agent')
  handlers.onNotification({ method: 'runtime/defaultsChanged', params: { runtime: other, values: { model: 'old' } } })
  expect(store.getSnapshot().draftValues).toEqual({ model: 'current' })
})

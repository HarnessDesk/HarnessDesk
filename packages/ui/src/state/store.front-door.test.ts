import { beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, type ConfigOption, type FrontDoorPreview, type FrontDoorPreviewInput, type HostMethodName, type StartContext } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * The front door's store state: one open request, and the one live
 * generation `previewFrontDoor` owns.
 *
 * The dry run a person sees before Start is store state, not a component's
 * own — a reply for a shape or set of variables this dialog has already
 * moved past can never land in `snapshot.frontDoor.preview` and enable Start
 * on a token nobody asked for any more.
 */

let store: AppStore

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
})

const CONTEXT: StartContext = { kind: 'project', root: '/repo' }

const previewOf = (token: string): FrontDoorPreview => ({
  flow: {
    token,
    compiled: { document: { format: 'agents', flow: { version: 2, name: 'Review', inputs: [], roles: [], rules: [], seed: { role: 'reviewer', title: 'Go' }, messaging: 'board-only', wait: 240 } }, bindings: [], problems: [] },
    seats: [], commands: [], guards: [], messaging: 'board-only', problems: [],
  },
  target: { label: 'this project', base: null, head: null, dirty: false, independence: 'unknown' },
  vars: {},
  source: 'version: 2\n',
  sentence: `Review — this project (${token})`,
  goal: null,
})

it('a page-local preview neither clears the dialog preview nor retires its in-flight generation', async () => {
  store.openFrontDoor(CONTEXT)
  let finishDialog!: (value: FrontDoorPreview) => void
  const request = vi.fn().mockImplementationOnce(() => new Promise<FrontDoorPreview>(resolve => { finishDialog = resolve })).mockResolvedValueOnce(previewOf('page'))
  store.transport.request = request as typeof store.transport.request
  const dialog = store.previewFrontDoor({ context: CONTEXT, source: 'dialog', vars: {} })
  await store.previewFrontDoor({ context: CONTEXT, source: 'page', vars: {} }, { publish: false })
  expect(store.getSnapshot().frontDoor?.preview).toBeNull()
  finishDialog(previewOf('dialog'))
  await dialog
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('dialog')
  request.mockResolvedValueOnce(previewOf('another-page'))
  await store.previewFrontDoor({ context: CONTEXT, source: 'another-page', vars: {} }, { publish: false })
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('dialog')
})

it('openFrontDoor sets the one open request; closeFrontDoor clears it', () => {
  expect(store.getSnapshot().frontDoor).toBeNull()
  store.openFrontDoor(CONTEXT)
  expect(store.getSnapshot().frontDoor).toEqual({ context: CONTEXT, goal: null, preview: null })
  store.closeFrontDoor()
  expect(store.getSnapshot().frontDoor).toBeNull()
})

it('openFrontDoor carries the empty Goal it reuses', () => {
  const goal = { id: 'goal-1', revision: 3 }
  store.openFrontDoor(CONTEXT, goal)
  expect(store.getSnapshot().frontDoor).toEqual({ context: CONTEXT, goal, preview: null })
})

it('previewFrontDoor calls authoring/start/preview with exactly the given input, and keeps the reply', async () => {
  const preview = previewOf('t1')
  const spy = vi.spyOn(store.transport, 'request').mockResolvedValue(preview)
  store.openFrontDoor(CONTEXT)

  const result = await store.previewFrontDoor({ context: CONTEXT, source: 'version: 2\n', vars: { branch: 'main' } })

  expect(result).toEqual(preview)
  // A person is at the dialog, so the dry run asks (#2316): nothing is confirmed yet.
  expect(spy).toHaveBeenCalledWith('authoring/start/preview', { context: CONTEXT, source: 'version: 2\n', vars: { branch: 'main' }, independent: [] })
  expect(store.getSnapshot().frontDoor?.preview).toEqual(preview)
})

it('previewFrontDoor is a no-op on frontDoor.preview once the door is closed', async () => {
  const preview = previewOf('t1')
  vi.spyOn(store.transport, 'request').mockResolvedValue(preview)
  // No openFrontDoor call: nothing is open to write the reply into.
  const result = await store.previewFrontDoor({ context: CONTEXT, source: 'version: 2\n', vars: {} })
  expect(result).toEqual(preview)
  expect(store.getSnapshot().frontDoor).toBeNull()
})

it('clears the live preview synchronously on every call, before the request even resolves', async () => {
  const first = previewOf('t1')
  let resolveFirst!: (value: FrontDoorPreview) => void
  vi.spyOn(store.transport, 'request').mockImplementation((async () => new Promise<FrontDoorPreview>((resolve) => { resolveFirst = resolve })) as never)
  store.openFrontDoor(CONTEXT)

  const inFlight = store.previewFrontDoor({ context: CONTEXT, source: 'version: 2\n', vars: {} })
  resolveFirst(first)
  await inFlight
  expect(store.getSnapshot().frontDoor?.preview).toEqual(first)

  // A second call — a different shape or a typed variable — must blank the
  // live preview immediately, synchronously, so a stale token cannot enable
  // Start for even one render while the fresh dry run is still in flight.
  vi.spyOn(store.transport, 'request').mockImplementation((async () => new Promise<FrontDoorPreview>(() => {})) as never)
  void store.previewFrontDoor({ context: CONTEXT, source: 'version: 2\nname: Other\n', vars: {} })
  expect(store.getSnapshot().frontDoor?.preview).toBeNull()
})

it('older preview cannot reenable Start: a stale reply landing after a newer request is dropped', async () => {
  store.openFrontDoor(CONTEXT)
  let resolveOld!: (value: FrontDoorPreview) => void
  let resolveNew!: (value: FrontDoorPreview) => void
  const spy = vi.spyOn(store.transport, 'request').mockImplementation((async (_method: HostMethodName, params: unknown) => {
    const source = (params as { readonly source: string }).source
    return new Promise<FrontDoorPreview>((resolve) => {
      if (source === 'old') resolveOld = resolve
      else resolveNew = resolve
    })
  }) as never)

  // The person chooses a shape (the "old" request starts)…
  const old = store.previewFrontDoor({ context: CONTEXT, source: 'old', vars: {} })
  // …then changes their mind and chooses a different one before the first ever answers.
  const fresh = store.previewFrontDoor({ context: CONTEXT, source: 'new', vars: {} })

  // The newer request's own reply lands first…
  resolveNew(previewOf('new-token'))
  await fresh
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('new-token')

  // …and the older one, asked for first, answers last. Its token must never
  // reach `frontDoor.preview` — a component reading store state for Start
  // can never see it, however late it arrives.
  resolveOld(previewOf('old-token'))
  await old
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe('new-token')
  expect(spy).toHaveBeenCalledTimes(2)
})

// #2316: the person's answer to the dry run's one question goes with every later dry run of
// this door, whoever asks for it (the form, the shape editor inside it), and reopening asks again.
it('carries a confirmed independent role into every later dialog dry run until the door reopens', async () => {
  store.openFrontDoor(CONTEXT)
  const request = vi.fn().mockResolvedValue(previewOf('t'))
  store.transport.request = request as typeof store.transport.request
  await store.previewFrontDoor({ context: CONTEXT, source: 'a', vars: {} })
  expect(request.mock.lastCall?.[1]).toHaveProperty('independent', [])
  store.confirmFrontDoorIndependent('reviewer')
  store.confirmFrontDoorIndependent('reviewer')
  expect(store.getSnapshot().frontDoor?.independent).toEqual(['reviewer'])
  await store.previewFrontDoor({ context: CONTEXT, source: 'b', vars: {} })
  expect(request.mock.lastCall?.[1]).toMatchObject({ independent: ['reviewer'] })
  await store.previewFrontDoor({ context: CONTEXT, source: 'page', vars: {} }, { publish: false })
  expect(request.mock.lastCall?.[1]).not.toHaveProperty('independent')
  store.openFrontDoor(CONTEXT)
  await store.previewFrontDoor({ context: CONTEXT, source: 'c', vars: {} })
  expect(request.mock.lastCall?.[1]).toHaveProperty('independent', [])
})

/*
 * A role nobody chose a model for starts on what a new conversation with that
 * agent would start on: the person's last pick there, or the agent's own
 * default as it reports it — never whatever the agent's configuration holds
 * underneath them (#2979).
 */
const agentDesk = () => {
  const offered = ['strongest', 'usual', 'picked'].map(value => ({ value, label: value }))
  const options = (values: Record<string, unknown> = {}): ConfigOption[] => [
    // The agent's configuration holds the strongest model at its highest effort; a new conversation does not start there.
    { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: String(values['model'] ?? 'strongest'), recommendedValue: 'usual', choices: offered },
    { id: 'effort', label: 'Effort', category: 'thought_level', type: 'select', currentValue: String(values['effort'] ?? 'max'), recommendedValue: 'medium',
      choices: ['medium', 'high', 'max'].map(value => ({ value, label: value })) },
  ]
  const seat = (role: string, spec: { runtime: string; model?: string }) => ({
    role, index: 0, agent: role, isolate: false, reviews: false,
    plan: { candidates: [{ seat: spec, label: spec.runtime, state: 'taken' }], winner: 0, from: 'prefer', ceiling: null, blocked: null },
  })
  const asked: FrontDoorPreviewInput[] = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'runtime/sessionDefaults') return options((params as { values?: Record<string, unknown> }).values)
    if (method === 'authoring/start/preview') {
      asked.push(params as FrontDoorPreviewInput)
      const preview = previewOf(`t${asked.length}`)
      return { ...preview, flow: { ...preview.flow, seats: [seat('writer', { runtime: 'alpha' }), seat('reviewer', { runtime: 'beta', model: 'named' })] } }
    }
    return {}
  }) as never)
  return asked
}

it.each([
  ['nothing was ever chosen', null, { model: 'usual', effort: 'medium' }],
  ['the person last chose a model', 'picked', { model: 'picked', effort: 'medium' }],
] as const)('New Team starts a role nobody chose a model for on what a new conversation would: %s', async (_name, pick, expected) => {
  const asked = agentDesk()
  if (pick) await store.setNewSessionDefault(runtimeId('alpha'), 'model', pick)
  store.openFrontDoor(CONTEXT)

  await store.previewFrontDoor({ context: CONTEXT, source: 'version: 2\n', vars: {} })

  // Only the agent a seat names no model for is read; the role whose model is named stays as it is.
  expect(asked.at(-1)?.starts).toEqual({ alpha: expected })
  expect(store.getSnapshot().frontDoor?.preview?.flow.token).toBe(`t${asked.length}`)
  // What the seat's button reads is the same value, from the same place.
  expect(await store.startModelFor(runtimeId('alpha'), '/repo')).toMatchObject({ model: expected.model, effort: expected.effort })
})

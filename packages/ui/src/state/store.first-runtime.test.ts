import { expect, it, vi } from 'vitest'
import type { HostMethodName, UsageReport } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A desk nobody has picked a runtime on starts its draft on one that can run
 * (#2333): the roster's first runtime is only the host's detection order, and
 * on a first launch it was one out of quota beside a ready one.
 */

const agent = (id: string, name: string) => ({ id, name, presentation: { name }, capabilities: { account: false } })

const spent = (runtime: string): UsageReport => ({
  runtime, account: null, plan: null, credits: null, spend: null, reached: 'session', error: null,
  lanes: [{ id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: null }],
  source: { kind: 'api', label: 'from the account' }, fetchedAt: Date.now(), staleAfterMs: 600_000,
} as unknown as UsageReport)

const connected = async (preferences: Record<string, unknown>, answers: Partial<Record<HostMethodName, unknown>> = {}) => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(store.transport, 'status', 'get').mockReturnValue('open')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method in answers) return answers[method]
    if (method === 'host/hello') return { runtimes: [agent('alpha', 'Alpha'), agent('beta', 'Beta')], home: '/fixture', stateDir: '/fixture' }
    if (method === 'app/state/get') return preferences
    if (method === 'usage/reports') return [spent('alpha')]
    if (method === 'session/index') return { data: [], nextCursor: null }
    if (method === 'app/features/read') return { lead: false, mobile: false }
    return null
  }) as never)
  await store.connect()
  await vi.waitFor(() => expect(request.mock.calls.some(([method]) => method === 'usage/reports')).toBe(true))
  await new Promise(resolve => setTimeout(resolve, 0))
  const saved = () => request.mock.calls.filter(([method, params]) =>
    method === 'app/state/set' && (params as { patch?: Record<string, unknown> }).patch?.['activeRuntime'] !== undefined)
  return { store, saved }
}

it('a first launch steps off a runtime out of its window onto the first ready one, without saving it as a pick', async () => {
  const { store, saved } = await connected({})
  await vi.waitFor(() => expect(store.getSnapshot().activeRuntime).toBe('beta'))
  expect(saved()).toEqual([])
})

it('a runtime the person picked before stays, even out of its window', async () => {
  const { store } = await connected({ activeRuntime: 'alpha' })
  expect(store.getSnapshot().activeRuntime).toBe('alpha')
})

it('once the person picks a runtime, a reading never moves the draft off it', async () => {
  const { store } = await connected({ activeRuntime: 'alpha' })
  await store.selectRuntime('alpha' as never)
  await store.loadUsage()
  expect(store.getSnapshot().activeRuntime).toBe('alpha')
})

const controls = [{ id: 'fast', label: 'Fast', type: 'boolean', currentValue: true }]
const idle = { 'runtime/health': { state: 'idle' }, 'runtime/sessionDefaults': controls } as const
/** Who was asked for draft controls, which is what starts an idle runtime. */
const asked = (store: AppStore) => vi.mocked(store.transport.request).mock.calls
  .filter(([method]) => method === 'runtime/sessionDefaults').map(([, params]) => (params as { runtime: string }).runtime)

it.each([
  ['with nothing picked on it before', {}],
  ['with picks remembered for it', { draftValues: { beta: { fast: false } } }],
])('a saved runtime that is idle is not started at launch, %s', async (_name, more) => {
  const { store } = await connected({ activeRuntime: 'beta', ...more }, idle)
  expect(asked(store)).toEqual([])
  expect(store.getSnapshot().draftOptions).toBeNull()
})

it('its draft controls arrive once the person picks it, though the draft already shows it', async () => {
  const { store } = await connected({ activeRuntime: 'beta' }, idle)
  await store.selectRuntime('beta' as never)
  await vi.waitFor(() => expect(store.getSnapshot().draftOptions).toEqual(controls))
})

it('the desk’s own first pick starts nothing', async () => {
  const { store } = await connected({}, idle)
  await vi.waitFor(() => expect(store.getSnapshot().activeRuntime).toBe('beta'))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(asked(store)).toEqual([])
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, type HostMethodName, type UsageReport, type WireNotification } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * Which account new sessions use is the person's. One running out, one coming
 * back, or an agent's own rule for a usage limit moves nothing here.
 */

const report = (usedPercent: number, runtime: string, resetsIn = 86_400_000): UsageReport =>
  ({
    runtime: runtimeId(runtime),
    account: null,
    plan: null,
    lanes: [{ id: 'weekly', label: 'Weekly', usedPercent, windowMinutes: 10_080, resetsAt: Date.now() + resetsIn }],
    credits: null,
    spend: null,
    reached: usedPercent >= 100 ? 'weekly' : null,
    source: { kind: 'api', label: 'from a test' },
    fetchedAt: Date.now(),
    staleAfterMs: 60_000,
    error: null,
  }) as UsageReport

let store: AppStore
let preferences: Record<string, unknown>

const push = (notification: WireNotification): void => {
  const transport = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
  transport.handlers.onNotification(notification)
}

beforeEach(async () => {
  store = new AppStore('ws://localhost:0/')
  preferences = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { runtime?: string }) => {
    if (method === 'app/state/get') return preferences
    if (method === 'runtime/account') {
      const label = params.runtime === 'codex' ? 'work' : 'personal'
      return { accounts: [{ kind: 'chatgpt', label, email: null }], signInMethods: [] }
    }
    return null
  }) as never)
  for (const id of ['codex', 'codex-2']) {
    push({
      method: 'runtime/added',
      params: { info: { id: runtimeId(id), name: 'Agent', slot: { agent: runtimeId('codex') }, presentation: { name: 'Agent' }, capabilities: {} } },
    } as unknown as WireNotification)
  }
  await store.loadAccounts()
})

describe('the account pool', () => {
  it.each(['handoff', 'ask', undefined])('leaves new sessions on the account the person uses when it runs out, whatever the rule (%s)', async whenOut => {
    preferences = { activeRuntime: 'codex', accountPools: { codex: { order: ['codex', 'codex-2'], ...(whenOut ? { whenOut } : {}) } } }
    await store.loadPreferences()
    push({ method: 'usage/updated', params: { report: report(30, 'codex-2') } })
    push({ method: 'usage/updated', params: { report: report(100, 'codex') } })
    push({ method: 'runtime/healthChanged', params: { runtime: runtimeId('codex-2'), health: { state: 'ready' } } } as unknown as WireNotification)
    await store.loadAccounts()
    expect(store.getSnapshot().activeRuntime).toBe('codex')
    expect(store.getSnapshot().defaultRuntime).toBe('codex')
    expect(store.transport.request).not.toHaveBeenCalledWith('app/state/set', { patch: { activeRuntime: 'codex-2' } })
  })

  it('leaves them there when a spent reading is already cached at connect', async () => {
    preferences = { activeRuntime: 'codex' }
    await store.loadPreferences()
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => {
      if (method === 'usage/reports') return [report(100, 'codex'), report(30, 'codex-2')]
      return null
    }) as never)
    await store.loadUsage()
    expect(store.getSnapshot().activeRuntime).toBe('codex')
  })

  it('retains separate account reports on the same runtime in arrival order', () => {
    const first = { ...report(100, 'codex'), account: 'selected' }
    const second = { ...report(20, 'codex'), account: 'other', fetchedAt: first.fetchedAt - 120_000 }
    push({ method: 'usage/updated', params: { report: first } })
    push({ method: 'usage/updated', params: { report: second } })
    expect(store.getSnapshot().usage.map(item => [item.runtime, item.account])).toEqual([['codex', 'selected'], ['codex', 'other']])
  })

  it('remembers a new order', async () => {
    store.setAccountPool(runtimeId('codex'), { order: [runtimeId('codex-2'), runtimeId('codex')] })
    expect(store.getSnapshot().accountPools['codex']).toEqual({ order: ['codex-2', 'codex'] })
    expect(store.transport.request).toHaveBeenCalledWith('app/state/set', { patch: { accountPools: { codex: { order: ['codex-2', 'codex'] } } } })
  })
})

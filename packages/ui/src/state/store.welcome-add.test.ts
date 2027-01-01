/**
 * Which agent the next new chat starts on after one was added on the welcome.
 * The desk's own way back to its default is not a pick of the person's.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, type HostMethodName } from '@harnessdesk/protocol'
import { draftIdOf } from './snapshot'
import { AppStore } from './store'

afterEach(() => { sessionStorage.clear(); localStorage.clear() })

const agent = (id: string, name: string) => ({ id, name, presentation: { name }, capabilities: { account: true } })
const settle = () => new Promise(resolve => setTimeout(resolve, 30))

/** The desk's first agent is signed out; the second was just added on the welcome and can run. */
const desk = async (alphaRuns: boolean) => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(store.transport, 'status', 'get').mockReturnValue('open')
  let made = 0
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
    if (method === 'host/hello') return { runtimes: [agent('alpha', 'Alpha')], home: '/fixture', stateDir: '/fixture' }
    if (method === 'app/state/get') return {}
    if (method === 'session/index') return { data: [], nextCursor: null }
    if (method === 'app/features/read') return { lead: false, mobile: false }
    if (method === 'runtime/health') return { state: 'ready' }
    if (method === 'runtime/account') return params['runtime'] === 'alpha' && !alphaRuns
      ? { accounts: [], signInMethods: [{ id: 'browser', label: 'Browser' }] }
      : { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [] }
    if (method === 'session/create') return { id: `s-${++made}`, runtime: params['runtime'], cwd: '/fixture', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    if (method === 'workspace/open') return { path: params['path'], name: 'fixture', lastOpenedAt: 0, git: null }
    if (['usage/reports', 'runtime/sessionDefaults', 'runtime/models', 'runtime/options', 'routes/list', 'runtime/skills'].includes(method)) return []
    if (method === 'session/archive') return {}
    return null
  }) as never)
  await store.connect()
  await settle()
  const push = (notification: unknown) => (store.transport as unknown as { handlers: { onNotification(one: unknown): void } }).handlers.onNotification(notification)
  for (const [id, name] of [['alpha', 'Alpha'], ['beta', 'Beta']] as const) {
    if (id === 'beta') push({ method: 'runtime/added', params: { info: agent(id, name) } })
    push({ method: 'runtime/healthChanged', params: { runtime: id, health: { state: 'ready' } } })
  }
  await settle()
  return store
}
const leaving = {
  'New session': (store: AppStore) => store.newDraft(),
  'closing the chat': (store: AppStore) => store.closePane(store.getSnapshot().layout.focused, { returnToPrevious: true }),
  'archiving the chat': (store: AppStore) => void store.archiveSession(sessionId('s-1'), runtimeId('beta')),
}

it.each(Object.keys(leaving) as (keyof typeof leaving)[])('stays on the added agent after %s when the first one cannot run', async leave => {
  const store = await desk(false)
  // What Add on the welcome asks for when the agent it had cannot run (lib/first-run.ts).
  await store.selectRuntime(runtimeId('beta'), { remember: false, background: false, welcomeAdd: true })
  expect(await store.newSession({ cwd: '/fixture' })).not.toBeNull()
  await settle()
  leaving[leave](store)
  await settle()
  expect(store.getSnapshot().activeRuntime).toBe('beta')
})

it('goes back to an agent that can run, and does not call that a pick of the person', async () => {
  const store = await desk(true)
  await store.selectRuntime(runtimeId('beta'), { thisChat: true, remember: false, background: false, welcomeAdd: true })
  expect(await store.newSession({ cwd: '/fixture' })).not.toBeNull()
  await settle()
  store.closePane(store.getSnapshot().layout.focused, { returnToPrevious: true })
  await settle()
  const now = store.getSnapshot()
  expect(now.activeRuntime).toBe('alpha')
  expect(now.draftRuntimeChoices.get(draftIdOf(now))).toBeUndefined()
})

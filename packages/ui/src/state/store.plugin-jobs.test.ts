import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionKey, type BackgroundTask, type HostMethodName, type PluginJob, type RuntimeInfo } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * The store's copy of the desk's Jobs list: `jobs/changed` keeps it current
 * while the link is up, and a reconnect reads it again, since a job that
 * ended meanwhile told no one.
 */

const job = (state: PluginJob['state']): PluginJob => ({
  id: 'job_1',
  plugin: 'acme.builds',
  kind: 'archive',
  title: 'Archive the app',
  state,
  startedBy: 'agent',
  createdAt: 1_000,
  artifacts: [],
})

let store: AppStore
let request: ReturnType<typeof vi.fn>
let answers: Partial<Record<HostMethodName, unknown>>

const status = (next: 'open' | 'reconnecting'): void =>
  (store.transport as unknown as { handlers: { onStatus(status: string): void } }).handlers.onStatus(next)

const jobReads = (): number => request.mock.calls.filter(([method]) => method === 'jobs/list').length

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = {}
  request = vi.fn(async (method: HostMethodName) => answers[method] ?? null)
  vi.spyOn(store.transport, 'request').mockImplementation(request as never)
  Object.assign(store.getSnapshot(), { preferencesLoaded: true })
})

describe('plugin jobs in the store', () => {
  it('reads a Jobs list already shown again after a reconnect, so a job that ended meanwhile does not stay running', async () => {
    answers['jobs/list'] = [job('running')]
    await store.refreshJobs()
    expect(store.getSnapshot().pluginJobs?.[0]?.state).toBe('running')
    Object.assign(store.getSnapshot(), { status: 'open' })
    status('reconnecting')
    answers['jobs/list'] = [job('interrupted')]
    status('open')
    await vi.waitFor(() => expect(store.getSnapshot().pluginJobs?.[0]?.state).toBe('interrupted'))
    expect(jobReads()).toBe(2)
  })

  it('leaves a Jobs list nobody has opened for its first paint to read', async () => {
    Object.assign(store.getSnapshot(), { status: 'open' })
    status('reconnecting')
    status('open')
    await Promise.resolve()
    expect(jobReads()).toBe(0)
    expect(store.getSnapshot().pluginJobs).toBeNull()
  })

  it('reads the task list of an agent that keeps none of its own, for the jobs the desk keeps for it', async () => {
    const quiet = { id: runtimeId('quiet'), presentation: { name: 'Quiet' }, capabilities: { backgroundTasks: false } } as unknown as RuntimeInfo
    Object.assign(store.getSnapshot(), { runtimes: [quiet] })
    const card: BackgroundTask = { id: 'job_1', label: 'Archive the app', kind: 'other', state: 'stopped', startedAt: 1_000, summary: 'The desk restarted while this job was running.', job: { plugin: 'acme.builds', kind: 'archive', state: 'interrupted' }, stoppable: false }
    answers['tasks/list'] = [card]
    const key = sessionKey(quiet.id, 's1')
    expect(await store.refreshTasks(key)).toBe('loaded')
    expect(store.getSnapshot().tasks.get(key)?.map((task) => task.id)).toEqual(['job_1'])
  })
})

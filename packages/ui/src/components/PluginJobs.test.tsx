import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type BackgroundTask, type PluginInstance, type PluginJob, type RuntimeId, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { BackgroundTasksView } from './BackgroundTasks'
import { PluginJobsView } from './PluginJobs'

/**
 * Plugin jobs, through the DOM: the card a job gets among its conversation's
 * background tasks, and the desk's Jobs list in Activity with Stop and the
 * log. Every control is a request to the desk, which owns the jobs; a plugin's
 * words are shown as text, never as markup.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  for (const call of Object.values(calls)) call.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const KEY = sessionKey('alpha', 's1')

const calls = {
  refreshTasks: vi.fn(),
  stopTask: vi.fn(),
  clearTasks: vi.fn(),
  refreshJobs: vi.fn(),
  stopJob: vi.fn(),
  readJob: vi.fn(),
  notice: vi.fn(),
}

const plugin = { instanceId: 'acme.builds#1', identity: { name: 'Acme builds' } } as unknown as PluginInstance

const mount = (node: React.ReactNode, patch: Partial<AppSnapshot> = {}): void => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    runtimes: [{ id: 'alpha', presentation: { name: 'Alpha' }, capabilities: { backgroundTasks: true } } as unknown as RuntimeInfo],
    activeRuntime: 'alpha' as RuntimeId,
    sessions: new Map([[KEY, { id: 's1', runtime: 'alpha', cwd: '/w', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true } as unknown as Session]]),
    activeSessionKey: KEY,
    plugins: [plugin],
    ...patch,
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, ...calls } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}>{node}</StoreProvider>))
}

const button = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find(
    (element) => element.getAttribute('aria-label') === label || element.textContent === label,
  )
  if (!found) throw new Error(`no ${label} button; saw ${[...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent).join(' | ')}`)
  return found
}
const click = (element: Element): void => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

const jobTask = (extra: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id: 'job-1',
  label: 'Archive the app',
  kind: 'other',
  state: 'running',
  startedAt: Date.now() - 65_000,
  stoppable: true,
  job: { plugin: 'acme.builds', kind: 'archive', state: 'running', progress: { fraction: 0.4, message: 'Compiling sources' } },
  ...extra,
})

const job = (id: string, extra: Partial<PluginJob> = {}): PluginJob => ({
  id,
  plugin: 'acme.builds',
  kind: 'archive',
  title: 'Archive the app',
  state: 'running',
  startedBy: 'agent',
  createdAt: Date.now() - 90_000,
  startedAt: Date.now() - 60_000,
  progress: { fraction: 0.25, message: 'Signing' },
  artifacts: [],
  ...extra,
})

describe('a job among its conversation\'s background tasks', () => {
  it('reads as a job, says how far along it is and what it is doing, and stops through the desk', () => {
    mount(<BackgroundTasksView />, { tasks: new Map([[KEY, [jobTask()]]]) })
    const card = container.querySelector('[data-slot="task-card"]')!
    expect(card.textContent).toContain('Archive the app')
    expect(card.textContent).toContain('Job · Running · 40%')
    expect(card.textContent).toContain('Compiling sources')
    click(button('Stop Archive the app'))
    expect(calls.stopTask).toHaveBeenCalledWith('job-1', KEY)
  })

  it('names the files a finished job made, and why one that failed ended', () => {
    mount(<BackgroundTasksView />, {
      tasks: new Map([[KEY, [
        jobTask({ id: 'a', state: 'completed', stoppable: false, endedAt: Date.now(), job: { plugin: 'acme.builds', kind: 'archive', state: 'succeeded', artifacts: [{ reference: 'artifact:abcdef12', name: 'App.ipa', kind: 'archive' }] } }),
        jobTask({ id: 'b', label: 'Render the film', state: 'stopped', stoppable: false, endedAt: Date.now(), summary: 'The desk restarted while this job was running.', job: { plugin: 'acme.builds', kind: 'render', state: 'interrupted' } }),
      ]]]),
    })
    const text = container.textContent ?? ''
    expect(text).toContain('Made App.ipa')
    expect(text).toContain('Interrupted')
    expect(text).toContain('The desk restarted while this job was running.')
  })

  it('shows a plugin\'s words as text, never as markup', () => {
    mount(<BackgroundTasksView />, { tasks: new Map([[KEY, [jobTask({ label: '<img src=x onerror=alert(1)>Build' })]]]) })
    expect(container.querySelector('img')).toBeNull()
  })

  it('leaves jobs out where the Jobs card lists them already', () => {
    mount(<BackgroundTasksView jobs={false} />, { tasks: new Map([[KEY, [jobTask(), { ...jobTask({ id: 't', label: 'npm run dev' }), job: undefined, kind: 'command' } as BackgroundTask]]]) })
    const text = container.textContent ?? ''
    expect(text).toContain('npm run dev')
    expect(text).not.toContain('Archive the app')
  })
})

describe('the desk\'s Jobs list', () => {
  it('asks the desk for the list the first time, and shows nothing while there are none', () => {
    mount(<PluginJobsView />, { pluginJobs: null })
    expect(calls.refreshJobs).toHaveBeenCalledTimes(1)
    expect(container.textContent).toBe('')
    mount(<PluginJobsView />, { pluginJobs: [] })
    expect(container.textContent).toBe('')
  })

  it('lists every job with its plugin, state and progress, and offers Stop only on live ones', () => {
    mount(<PluginJobsView />, {
      pluginJobs: [
        job('j1'),
        job('j2', { title: 'Export screenshots', state: 'queued', progress: undefined }),
        job('j3', { title: 'Render the film', state: 'succeeded', endedAt: Date.now(), progress: undefined }),
        job('j4', { title: 'Daily step', state: 'interrupted', endedAt: Date.now(), error: 'The desk restarted while this job was running.', progress: undefined }),
      ],
    })
    const rows = [...container.querySelectorAll('[data-slot="job-row"]')]
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual(['running', 'queued', 'succeeded', 'interrupted'])
    expect(rows[0]!.textContent).toContain('Acme builds · Running · 25%')
    expect(rows[0]!.textContent).toContain('Signing')
    expect(rows[1]!.textContent).toContain('Waiting')
    expect(rows[2]!.textContent).toContain('Done')
    expect(rows[3]!.textContent).toContain('Interrupted')
    expect(rows[3]!.textContent).toContain('The desk restarted while this job was running.')
    expect(container.textContent).toContain('2 running · 1 need a look')
    const stops = [...container.querySelectorAll('button')].filter((element) => element.getAttribute('aria-label')?.startsWith('Stop '))
    expect(stops.map((element) => element.getAttribute('aria-label'))).toEqual(['Stop Archive the app', 'Stop Export screenshots'])
    click(button('Stop Export screenshots'))
    expect(calls.stopJob).toHaveBeenCalledWith('j2')
  })

  it('reads a job\'s log only when asked, and names what it made', async () => {
    calls.readJob.mockResolvedValue({
      job: job('j1'),
      log: 'step 1\nstep 2',
      logTruncated: true,
      artifacts: [{ id: 'abcdef12', reference: 'artifact:abcdef12', kind: 'archive', name: 'App.ipa', mimeType: 'application/octet-stream', size: 10, sha256: '0', plugin: 'acme.builds', createdAt: 0, retention: { keep: 10 } }],
    })
    mount(<PluginJobsView />, { pluginJobs: [job('j1')] })
    expect(calls.readJob).not.toHaveBeenCalled()
    await act(async () => { button('Log').dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(calls.readJob).toHaveBeenCalledWith('j1')
    const text = container.textContent ?? ''
    expect(text).toContain('step 1')
    expect(text).toContain('Showing the end of a longer log.')
    expect(text).toContain('Made App.ipa')
  })
})

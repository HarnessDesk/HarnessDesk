import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionBrowserProfile, sessionKey, type BackgroundTask, type RuntimeId, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { BackgroundTasksView } from './BackgroundTasks'

/**
 * The background-task panel, through the DOM.
 *
 * What it has to hold: every task on screen as a card with the command it ran
 * and what it printed; the running work first and never behind a count; a
 * stop button on exactly the tasks that can be stopped; an honest empty state
 * for an agent that keeps no such list; and every control a request to the
 * host rather than a local edit, because the runtime owns the list and two
 * windows must not disagree about what is alive.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const KEY = sessionKey('alpha', 's1')

const session = (): Session =>
  ({
    id: 's1',
    runtime: 'alpha',
    cwd: '/w',
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [],
    itemsLoaded: true,
  }) as unknown as Session

const runtime = (backgroundTasks: boolean): RuntimeInfo =>
  ({
    id: 'alpha',
    presentation: { name: 'Alpha' },
    capabilities: { backgroundTasks },
  }) as unknown as RuntimeInfo

const calls = {
  refreshTasks: vi.fn(),
  openBrowser: vi.fn(),
  stopTask: vi.fn(),
  clearTasks: vi.fn(),
  notice: vi.fn(),
}

const PaintProbe = ({ inspect }: { inspect: () => void }) => { useLayoutEffect(inspect); return null }

const mount = (tasks: readonly BackgroundTask[], { capable = true, open = true, card = false, servers = true, key = KEY, transcript = session(), inspect = () => {} } = {}): void => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    runtimes: [runtime(capable)],
    activeRuntime: 'alpha' as RuntimeId,
    sessions: open ? new Map([[key, transcript]]) : new Map(),
    activeSessionKey: open ? key : null,
    tasks: tasks.length > 0 ? new Map([[key, tasks]]) : new Map(),
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    ...calls,
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <BackgroundTasksView card={card} servers={servers} />
        <PaintProbe inspect={inspect} />
      </StoreProvider>,
    )
  })
}

const running = (id: string, label: string, extra: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id,
  label,
  kind: 'command',
  state: 'running',
  startedAt: Date.now() - 65_000,
  stoppable: true,
  ...extra,
})

const done = (id: string, label: string, extra: Partial<BackgroundTask> = {}): BackgroundTask => ({
  id,
  label,
  kind: 'command',
  state: 'completed',
  startedAt: Date.now() - 120_000,
  endedAt: Date.now() - 60_000,
  stoppable: false,
  ...extra,
})

const cards = (): HTMLElement[] => [...container.querySelectorAll('[data-slot="task-card"]')] as HTMLElement[]
/** A rail card's rows: one line each, with the log behind the row. */
const rows = (): HTMLElement[] => [...container.querySelectorAll('[data-slot="task-row"]')] as HTMLElement[]

it('keeps a finished plugin job’s result visible and opens its log on request', () => {
  mount([done('render', 'Render the video', {
    kind: 'other', command: 'render video', output: 'Rendered frame 240',
    job: { plugin: 'demo.video', kind: 'render', state: 'succeeded', artifacts: [{ reference: 'artifact:clip', name: 'launch.mp4', kind: 'video' }] },
  })])
  const card = cards()[0]!
  for (const text of ['Render the video', 'Made launch.mp4', 'Job · Done · 1m']) expect(card.textContent).toContain(text)
  expect(card.querySelector('[data-slot="code-block"]')).toBeNull()
  const log = card.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
  act(() => log.click())
  expect(card.textContent).toContain('Rendered frame 240')
  act(() => log.click())
  expect(card.textContent).not.toContain('Rendered frame 240')
})

it('keeps only the requested running log open across updates and completion', () => {
  const render = (output: string) => running('render', 'Render the video', {
    kind: 'other', output, job: { plugin: 'demo.video', kind: 'render', state: 'running' },
  })
  mount([render('First frame')])
  expect(container.textContent).not.toContain('First frame')
  act(() => cards()[0]!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click())
  mount([render('Final frame'), running('archive', 'Archive', {
    kind: 'other', output: 'Archiving files', job: { plugin: 'demo.video', kind: 'archive', state: 'running' },
  })])
  expect(container.textContent).toContain('Final frame')
  expect(container.textContent).not.toContain('Archiving files')
  mount([done('render', 'Render the video', {
    kind: 'other', output: 'Finished rendering', job: { plugin: 'demo.video', kind: 'render', state: 'succeeded' },
  })])
  expect(container.textContent).toContain('Finished rendering')
})

it('keeps the focused Log disclosure when a job finishes without writing output', () => {
  const job = { plugin: 'demo.video', kind: 'render' }
  mount([running('render', 'Render the video', { kind: 'other', job: { ...job, state: 'running' } })])
  const log = button('Log for Render the video')
  act(() => { log.focus(); log.click() })
  expect(cards()[0]!.textContent).toContain('Nothing logged yet.')
  mount([done('render', 'Render the video', { kind: 'other', job: { ...job, state: 'succeeded' } })])
  expect(cards()[0]!.contains(log)).toBe(true)
  expect(document.activeElement).toBe(log)
  expect(log.getAttribute('aria-expanded')).toBe('true')
  expect(cards()[0]!.textContent).toContain('Nothing was logged.')
  act(() => log.click())
  expect(document.activeElement).toBe(log)
  expect(log.getAttribute('aria-expanded')).toBe('false')
})

const button = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find(
    (element) => element.getAttribute('aria-label') === label || element.textContent?.includes(label),
  )
  if (!found) throw new Error(`no ${label} button; saw ${[...container.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`)
  return found as HTMLButtonElement
}
const click = (element: HTMLButtonElement): void => {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

beforeEach(() => {
  for (const call of Object.values(calls)) call.mockReset()
})

describe('BackgroundTasksView', () => {
  it('shows the server address, sanitizes the log and stops the owned task without native task support', () => {
    const url = 'http://localhost:5733/'
    mount([running('server:1', 'web', { server: { name: 'web', url }, command: 'node app.js', output: '\x1b[31mfailed\x1b[0m <script>literal</script>' })], { capable: false, card: true })
    expect(rows()[0]?.textContent).toContain('web')
    expect(rows()[0]?.querySelector('[title*="node app.js"]')).not.toBeNull()
    click(button(url))
    expect(calls.openBrowser).toHaveBeenCalledWith(url, { profile: sessionBrowserProfile('alpha', 's1') })
    expect(rows()[0]?.textContent).not.toContain('literal')
    click(button('Log for web'))
    expect(rows()[0]?.textContent).toContain('failed <script>literal</script>')
    expect(rows()[0]?.textContent).not.toContain('\x1b')
    expect(rows()[0]?.querySelector('script')).toBeNull()
    click(button('Stop web'))
    expect(calls.stopTask).toHaveBeenCalledWith('server:1', KEY)
  })

  it('keeps a stopped server out of the warning count and removes its Open action', () => {
    const server = { name: 'web', url: 'http://localhost:5733/' }
    mount([done('server:1', 'web', { server, state: 'stopped', exitCode: 143 })], { card: true })
    expect(rows()[0]?.querySelector('[data-tool-row-reading]')?.textContent).toBe('Stopped')
    expect(rows()[0]?.querySelector('[aria-label="Stop web"]')).toBeNull()
    expect(container.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('1')
    expect(container.querySelector('[data-slot="tool-section-value"]')?.getAttribute('title')).toBe('1 finished')
    expect(container.querySelector('[data-tone="warning"]')).toBeNull()
    mount([done('server:1', 'web', { server, state: 'stopped', exitCode: 143 })])
    expect(cards()[0]?.textContent).toContain('Stopped')
    expect(cards()[0]?.textContent).not.toContain(server.url)
    expect(cards()[0]?.querySelector('[data-tone="warning"]')).toBeNull()
  })

  it('asks the host for the list when it opens', () => {
    // The list arrives unasked only when it *changes*; a job that has been
    // running since before this window opened has nothing to announce.
    mount([])
    expect(calls.refreshTasks).toHaveBeenCalledWith(KEY)
  })

  it('says why it is empty, and the reason depends on the agent', () => {
    mount([], { capable: true })
    expect(container.textContent).toContain('Nothing in the background')
    expect(container.textContent).toContain('Alpha')

    // An agent without the concept: an empty list would suggest the work was
    // lost, and it was never kept.
    mount([], { capable: false })
    expect(container.textContent).toContain('keeps no list')

    mount([], { open: false })
    expect(container.textContent).toContain('No conversation')
  })

  it('turns the system spinner while a task runs, and only then', () => {
    mount([running('t1', 'Watch the tests'), done('t2', 'Ran the build')])
    const [live, over] = cards()
    const spinner = live?.querySelector('[data-slot="spinner"]')
    expect(spinner?.getAttribute('data-size')).toBe('sm')
    expect(spinner?.getAttribute('data-tone')).toBe('success')
    expect(over?.querySelector('[data-slot="spinner"]')).toBeNull()
  })

  it('names each plate’s copy button for its own task', () => {
    mount([
      running('t1', 'Watch the tests', { command: 'pnpm test --watch' }),
      running('t2', 'Serve the site', { command: 'pnpm dev' }),
    ])
    const names = [...container.querySelectorAll('[data-slot="code-block"] button')].map((one) =>
      one.getAttribute('aria-label'),
    )
    expect(names).toEqual(['Copy the command for Watch the tests', 'Copy the command for Serve the site'])
  })

  it('draws every task as a card, running work first', () => {
    mount([done('t2', 'Ran the build'), running('t1', 'Watch the tests')])
    expect(cards().map((card) => card.dataset['state'])).toEqual(['running', 'completed'])
    expect(container.textContent).toContain('1 running · 1 finished')
  })

  it('shows the command and what it printed, where the task is', () => {
    // The whole reason the panel exists. The strip this replaced could say a
    // label and a clock; the output — the half a person opens it for — had
    // nowhere to go but a notice in the transcript.
    mount([done('t1', 'Run the test suite', { command: 'node --test test/', output: 'ℹ tests 1\nℹ pass 1\n' })])
    expect(container.textContent).toContain('node --test test/')
    expect(container.querySelector('[data-slot="task-card"] [data-slot="code-block-body"]')?.textContent).toContain('ℹ pass 1')
  })

  it('shows startup output from the transcript for a registered process after reopening', () => {
    const transcript = { ...session(), turns: [{ id: 'turn', status: 'completed', items: [
      { id: 'other', type: 'command', processId: 'other-process', command: 'pnpm dev', output: 'unrelated output' },
      { id: 'startup', type: 'command', processId: 'serve-process', command: 'pnpm dev', output: 'Preview ready' },
    ] }] } as unknown as Session
    mount([running('serve-process', 'Serve the preview', { command: 'pnpm dev' })], { transcript })
    expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('Preview ready')
  })

  it('updates the running card with log snapshots while keeping Stop available', () => {
    const task = running('live', 'Serve the app', { command: 'pnpm dev' })
    mount([task])
    expect(container.textContent).toContain('No output received from the task yet.')
    mount([{ ...task, output: 'ready\n' }])
    expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('ready\n')
    mount([{ ...task, output: 'ready\n<img src=x onerror=alert(1)>\n' }])
    expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toContain('<img src=x')
    expect(container.querySelector('img')).toBeNull()
    expect(button('Stop Serve the app')).toBeTruthy()
    expect(cards()[0]?.dataset['state']).toBe('running')
  })

  it('gives the plate the card’s row edge in a rail card, and nothing extra on its own', () => {
    // In a card the rows stand 12px in from the border, and a plate flush with
    // the border read as spilling out of it. Standing alone, the panel owns
    // its gutter, so the plate takes no edge of its own there.
    const task = done('t1', 'Run the test suite', { command: 'node --test test/', output: 'ok\n' })
    const plateEdge = () => container.querySelector('[data-slot="code-block"]')?.parentElement
    mount([task])
    expect(plateEdge()?.dataset['slot']).toBe('task-card')
    mount([task], { card: true })
    click(button('Log for Run the test suite'))
    expect(plateEdge()?.dataset['slot']).toBe('section-body')
    expect(plateEdge()?.dataset['spacing']).toBe('inline')
  })

  it('says the kind and the state in words, with the duration', () => {
    mount([done('t1', 'Ran the build')])
    expect(container.textContent).toContain('Shell · Completed · 1m 00s')
  })

  it('does not pretend a running task printed nothing yet is silence', () => {
    mount([running('t1', 'Watch the tests', { command: 'pnpm test --watch' })])
    expect(container.textContent).toContain('No output received from the task yet')
    // The plate says so a step quieter than output, and prints nothing that
    // could be read as what the task wrote.
    expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('No output received from the task yet.')
  })

  it('tells "still fetching" from "never found" on a finished task with no output', () => {
    // A race and a loss look the same on the wire — no `output` — unless the
    // runtime says it gave up. One sentence each, so a person can wait for
    // the first and stop waiting for the second.
    mount([done('t1', 'Ran the build', { command: 'pnpm build' })])
    expect(container.textContent).toContain('Fetching what it printed')
    mount([done('t1', 'Ran the build', { command: 'pnpm build', outputMissing: true })])
    expect(container.textContent).toContain('Its output was never found')
    expect(container.textContent).not.toContain('Fetching')
  })

  it('marks the end of a longer log', () => {
    mount([done('t1', 'Tail', { output: 'last lines', outputTruncated: true })])
    expect(container.textContent).toContain('Showing the end of a longer log')
  })

  it('offers stop on running work only, and asks the host to do it', () => {
    mount([running('t1', 'Still going'), done('t2', 'Over')])
    const stops = [...container.querySelectorAll('button')].filter((element) =>
      element.getAttribute('aria-label')?.startsWith('Stop '),
    )
    expect(stops).toHaveLength(1)
    expect(stops[0]?.getAttribute('data-variant')).toBe('quiet')
    click(button('Stop Still going'))
    expect(calls.stopTask).toHaveBeenCalledWith('t1', KEY)
  })

  it('clears the finished ones through the host, never locally', () => {
    mount([running('t1', 'Still going'), done('t2', 'Over')])
    click(button('Clear'))
    expect(calls.clearTasks).toHaveBeenCalledWith(KEY)
    // Nothing moved on screen: the rows redraw from the event that answers,
    // which is what keeps two windows agreeing.
    expect(cards()).toHaveLength(2)
  })

  it('has no Clear while nothing has finished', () => {
    mount([running('t1', 'Still going')])
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Clear')).toBe(false)
  })

  it('marks a task that failed or was stopped differently from one that finished', () => {
    mount([done('t1', 'Broke', { state: 'failed' }), done('t2', 'Killed', { state: 'stopped' })])
    expect(cards().map((card) => card.dataset['state'])).toEqual(['failed', 'stopped'])
    expect(container.textContent).toContain('Failed')
    expect(container.textContent).toContain('Stopped')
  })

  it('says nothing about elapsed time when the runtime never said when it started', () => {
    mount([running('t1', 'Since who knows when', { startedAt: undefined })])
    expect(container.textContent).toContain('Since who knows when')
    expect(container.textContent).not.toMatch(/\d+s/)
  })
})

describe('the rail card', () => {
  const server = (id: string, name: string, extra: Partial<BackgroundTask> = {}): BackgroundTask =>
    running(id, name, { server: { name, url: 'http://127.0.0.1:54935/' }, command: 'pnpm dev', ...extra })

  it('gives a task one line: its name, the largest unit of its time, Stop, and its log behind the row', () => {
    mount([running('t1', 'terminal-find-preview', { startedAt: Date.now() - (14 * 60 + 45) * 60_000, command: 'pnpm dev', output: 'ready' })], { card: true })
    const row = rows()[0]!
    expect(row.querySelector('[data-tool-row-reading]')?.textContent).toBe('14h')
    // The whole time and the state are on hover, and the state is said to a reader.
    expect(row.querySelector('[aria-label="Log for terminal-find-preview"]')?.getAttribute('title')).toContain('Shell · Running · 14h 45m')
    expect(row.querySelector('[data-slot="tool-row-mark"]')?.textContent).toBe('Running')
    expect(row.querySelector('[data-slot="code-block"]')).toBeNull()
    click(button('Log for terminal-find-preview'))
    expect(row.querySelector('[data-slot="code-block"]')?.textContent).toContain('ready')
    click(button('Stop terminal-find-preview'))
    expect(calls.stopTask).toHaveBeenCalledWith('t1', KEY)
  })

  it('counts finished tasks on one line, and never counts a failure away', () => {
    mount([
      running('t1', 'Still going'), done('t2', 'Build'), done('t3', 'Lint'), done('t4', 'Types'),
      done('t5', 'Broke', { state: 'failed', exitCode: 1 }), done('t6', 'Killed', { state: 'stopped' }),
    ], { card: true })
    expect(rows().map((row) => row.dataset['state'])).toEqual(['running', 'failed', 'stopped'])
    expect(container.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('1 failed · 1 stopped')
    click(button('3 finished tasks'))
    expect(rows()).toHaveLength(6)
    // One that is over is its own row: a line that hides one row saves nothing.
    mount([done('t2', 'Build')], { card: true })
    expect(rows()).toHaveLength(1)
    expect(container.textContent).not.toContain('1 finished task')
  })

  it('leaves out the servers the Servers card lists, and keeps the ones it does not', () => {
    const tasks = [server('s1', 'web'), server('s2', 'old', { state: 'stopped', endedAt: Date.now(), stoppable: false }), running('t1', 'Watch the tests', { command: 'pnpm vitest --watch' })]
    mount(tasks, { card: true, servers: false })
    expect(rows().map((row) => row.querySelector('[data-tool-row-name]')?.textContent)).toEqual(['Watch the tests', 'old'])
    mount(tasks, { card: true })
    expect(rows()).toHaveLength(3)
    mount([server('s1', 'web')], { card: true, servers: false, capable: false })
    expect(container.querySelector('[aria-label="Background tasks"]')).toBeNull()
  })
})

it('keeps a finished task name at the compact name weight', () => {
  mount([done('t1', 'Check the row types')])
  expect(container.querySelector('[data-slot="inspector-row"] [data-role="navigation"]')).toBeNull()
})


it('keeps a long task name available on hover, running or finished', () => {
  const name = 'install React and the router, then start the dev server on its own port'
  mount([running('t1', name), done('t2', name)])
  const names = [...container.querySelectorAll<HTMLElement>('[data-slot="task-card"] [data-slot="inspector-row"] [title]')].filter(node => node.textContent === name)
  expect(names).toHaveLength(2)
  for (const node of names) {
    expect(node.getAttribute('title')).toBe(name)
  }
})

it('omits an unsupported optional card before paint, including after a conversation switch', async () => {
  const frames: string[] = []
  const inspect = () => { frames.push(container.textContent ?? '') }
  mount([], { capable: false, card: true, inspect })
  expect(frames).toEqual([''])
  // Still read: the desk keeps plugin jobs for an agent that keeps no list of its own.
  expect(calls.refreshTasks).toHaveBeenCalledWith(KEY)
  calls.refreshTasks.mockImplementation(() => new Promise(() => {}))
  mount([], { card: true })
  expect(container.textContent).toContain('Reading background tasks')
  mount([], { capable: false, card: true, key: sessionKey('alpha', 'unsupported'), inspect })
  expect(frames).toEqual(['', ''])
})

it('hides only successfully empty optional cards while the standalone empty doorway stays', async () => {
  calls.refreshTasks.mockResolvedValue('loaded')
  mount([], { card: true })
  await act(async () => {})
  expect(container.querySelector('[aria-label="Background tasks"]')).toBeNull()
  mount([])
  expect(container.textContent).toContain('Nothing in the background')
})
it('keeps optional loading and failed reads visible, with a retry instead of a false empty state', async () => {
  let finish!: (value: string) => void
  calls.refreshTasks.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  mount([], { card: true })
  expect(container.textContent).toContain('Reading background tasks')
  await act(async () => finish('failed'))
  expect(container.textContent).toContain('Background tasks could not be read')
  expect(container.textContent).not.toContain('Nothing in the background')
  calls.refreshTasks.mockResolvedValue('loaded')
  await act(async () => button('Try again').click())
  expect(container.querySelector('[aria-label="Background tasks"]')).toBeNull()
})
it('ignores an empty read from the prior conversation and keeps the current failed read visible', async () => {
  let finishFirst!: (value: string) => void
  calls.refreshTasks.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve })).mockResolvedValueOnce('failed')
  mount([], { card: true })
  mount([], { card: true, key: sessionKey('alpha', 's2') })
  await act(async () => {})
  expect(container.textContent).toContain('Background tasks could not be read')
  await act(async () => finishFirst('loaded'))
  expect(container.textContent).toContain('Background tasks could not be read')
})
it('retains real task data on a failed optional refresh', async () => {
  calls.refreshTasks.mockResolvedValue('failed')
  mount([running('retained', 'Keep this watcher')], { card: true })
  await act(async () => {})
  expect(container.textContent).toContain('Keep this watcher')
  expect(button('Stop Keep this watcher')).toBeTruthy()
})


it('keeps failed task records open and names the failure in the collapsed summary', async () => {
  mount([done('broken', 'Failed build', { state: 'failed', exitCode: 2 })], { card: true })
  await act(async () => {})
  const section = container.querySelector('[data-slot="tool-section"]')!
  // The count says how many; its hover says which, and how it ended.
  expect(section.querySelector('[data-slot="tool-section-value"] [title]')?.getAttribute('title')).toBe('Failed build — failed, exit 2')
  const toggle = section.querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(section.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('1 failed')
  click(toggle)
  expect(section.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('1 failed')
  expect(button('Clear')).toBeTruthy()
})

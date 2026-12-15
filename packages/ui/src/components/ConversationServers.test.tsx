import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionBrowserProfile, sessionKey, type BackgroundTask } from '@harnessdesk/protocol'
import { emptySnapshot, type AppStore } from '../state/store'
import { StoreProvider } from '../state/context'
import { ConversationServers } from './ConversationServers'

it('opens and stops only the explicit owning conversation and gates on its capability', () => {
  const owner = sessionKey('alpha', 'owned'), other = sessionKey('beta', 'other')
  const task: BackgroundTask = { id: 'task', label: 'Serve app', kind: 'command', state: 'running', command: 'pnpm dev', output: 'http://localhost:5733/', stoppable: true }
  const snapshot = { ...emptySnapshot(), activeSessionKey: other, runtimes: [{ id: 'alpha', capabilities: { backgroundTasks: true } }], tasks: new Map([[owner, [task]], [other, [{ ...task, command: 'unrelated command' }]]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, refreshTasks: vi.fn(), stopTask: vi.fn(), openBrowser: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  const paint = () => act(() => root.render(<StoreProvider store={store}><ConversationServers sessionKey={owner} /></StoreProvider>))
  try {
    paint()
    expect(host.textContent).toContain('pnpm dev')
    expect(host.textContent).not.toContain('unrelated command')
    act(() => [...host.querySelectorAll('button')].find(one => one.textContent === 'http://localhost:5733/')!.click())
    expect(store.openBrowser).toHaveBeenCalledWith('http://localhost:5733/', { profile: sessionBrowserProfile('alpha', 'owned') })
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Stop pnpm dev"]')!.click())
    expect(store.stopTask).toHaveBeenCalledWith('task', owner)
    snapshot.runtimes[0]!.capabilities.backgroundTasks = false; paint()
    expect(host.textContent).toBe('')
  } finally { act(() => root.unmount()); host.remove() }
})

it('opens a running server where it is asked to, and offers the fallback only while nothing runs', () => {
  const owner = sessionKey('alpha', 'owned')
  // No output carried while it runs: the command's own port is the address.
  const task: BackgroundTask = { id: 'task', label: 'Preview', kind: 'command', state: 'running', command: 'npm exec -- vite preview --host 127.0.0.1 --port 4178 --strictPort', stoppable: true }
  const snapshot = { ...emptySnapshot(), runtimes: [{ id: 'alpha', capabilities: { backgroundTasks: true } }], tasks: new Map([[owner, [task]]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, refreshTasks: vi.fn(), stopTask: vi.fn(), openBrowser: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  const onOpen = vi.fn()
  const paint = () => act(() => root.render(<StoreProvider store={store}>
    <ConversationServers sessionKey={owner} compact onOpen={onOpen} otherwise={<button type="button">Run the project</button>} />
  </StoreProvider>))
  try {
    paint()
    expect(host.textContent).not.toContain('Run the project')
    const open = [...host.querySelectorAll('button')].find(one => one.textContent === 'http://127.0.0.1:4178/')!
    expect(open.title).toBe('Open in this tab')
    act(() => open.click())
    expect(onOpen).toHaveBeenCalledWith('http://127.0.0.1:4178/')
    expect(store.openBrowser).not.toHaveBeenCalled()
    snapshot.tasks = new Map([[owner, [{ ...task, state: 'completed' }]]]); paint()
    expect(host.textContent).toBe('Run the project')
  } finally { act(() => root.unmount()); host.remove() }
})

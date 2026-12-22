import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionBrowserProfile, sessionKey, type BackgroundTask, type Session } from '@harnessdesk/protocol'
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
    // The rail says the address without its scheme, and copies it whole.
    expect(host.textContent).toContain('localhost:5733')
    expect(host.textContent).not.toContain('http://')
    expect(host.querySelector('[aria-label="Copy http://localhost:5733/"]')).not.toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="http://localhost:5733/"]')!.click())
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

it('keeps the startup output a reopened conversation still holds for its recovered server', () => {
  const owner = sessionKey('alpha', 'owned')
  // Recovered by its process handle, with no output carried: only the transcript has what it printed.
  const task: BackgroundTask = { id: 'serve-process', label: 'Dev', kind: 'command', state: 'running', command: 'pnpm dev', stoppable: true }
  const transcript = { id: 'owned', turns: [{ id: 'turn', status: 'completed', items: [
    { id: 'other', type: 'command', processId: 'other-process', command: 'pnpm dev', output: 'unrelated output' },
    { id: 'startup', type: 'command', processId: 'serve-process', command: 'pnpm dev', output: 'Preview ready' },
  ] }] } as unknown as Session
  const snapshot = { ...emptySnapshot(), runtimes: [{ id: 'alpha', capabilities: { backgroundTasks: true } }], tasks: new Map([[owner, [task]]]), sessions: new Map([[owner, transcript]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, refreshTasks: vi.fn(), stopTask: vi.fn(), openBrowser: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    act(() => root.render(<StoreProvider store={store}><ConversationServers sessionKey={owner} /></StoreProvider>))
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Log for pnpm dev"]')!.click())
    expect(host.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('Preview ready')
  } finally { act(() => root.unmount()); host.remove() }
})

// UX round 12-15: the card led with the login shell (`/bin/zsh -lc '…'`) and broke `--host` between its dashes and
// the word.
it('names a server by the command inside its shell, with its options held whole and the full line on hover', () => {
  const owner = sessionKey('alpha', 'owned')
  const command = "/bin/zsh -lc 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort'"
  const task: BackgroundTask = { id: 'task', label: 'Dev', kind: 'command', state: 'running', command, stoppable: true }
  const snapshot = { ...emptySnapshot(), runtimes: [{ id: 'alpha', capabilities: { backgroundTasks: true } }], tasks: new Map([[owner, [task]]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, refreshTasks: vi.fn(), stopTask: vi.fn(), openBrowser: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    act(() => root.render(<StoreProvider store={store}><ConversationServers sessionKey={owner} compact /></StoreProvider>))
    const row = host.querySelector<HTMLElement>('[data-slot="row"]')!
    expect(row.querySelector('[data-slot="row-title"]')?.textContent).toBe('npm run dev -- --host 127.0.0.1 --port 5173 --strictPort')
    expect([...row.querySelectorAll('[data-command-option]')].map(one => one.textContent)).toEqual(['--host', '--port', '--strictPort'])
    expect(row.title).toBe(command)
  } finally { act(() => root.unmount()); host.remove() }
})

it('keeps a named server and its Stop control even without native tasks or the original ready line', () => {
  const owner = sessionKey('alpha', 'owned')
  const task = { id: 'server:1', label: 'web · http://localhost:5733/', server: { name: 'web', url: 'http://localhost:5733/' }, kind: 'command', state: 'running', command: 'node app.js', output: 'http://localhost:9999/', stoppable: true }
  const snapshot = { ...emptySnapshot(), runtimes: [{ id: 'alpha', capabilities: { backgroundTasks: false } }], tasks: new Map([[owner, [task]]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, stopTask: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host)
  try {
    act(() => root.render(<StoreProvider store={store}><ConversationServers sessionKey={owner} compact /></StoreProvider>))
    expect(host.textContent).toContain('web')
    expect(host.textContent).toContain('http://localhost:5733/')
    expect(host.textContent).not.toContain('9999')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Stop web"]')!.click())
    expect(store.stopTask).toHaveBeenCalledWith('server:1', owner)
  } finally { act(() => root.unmount()) }
})

it('pairs each Browser address with its copy action and offers one Stop for the server', () => {
  const owner = sessionKey('alpha', 'owned')
  const urls = ['http://localhost:4178/', 'http://localhost:4179/']
  const task: BackgroundTask = { id: 'both', label: 'Serve', kind: 'command', state: 'running', command: 'pnpm dev', output: urls.join('\n'), stoppable: true }
  const snapshot = { ...emptySnapshot(), runtimes: [{ id: 'alpha', capabilities: { backgroundTasks: true } }], tasks: new Map([[owner, [task]]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, refreshTasks: vi.fn(), stopTask: vi.fn() } as unknown as AppStore
  const writeText = vi.fn(async (_url: string) => {})
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  try {
    act(() => root.render(<StoreProvider store={store}><ConversationServers sessionKey={owner} compact /></StoreProvider>))
    for (const url of urls) {
      const copy = host.querySelector<HTMLButtonElement>(`[aria-label="Copy ${url}"]`)!
      expect(copy.parentElement?.textContent).toContain(url)
      act(() => copy.click())
      expect(writeText).toHaveBeenLastCalledWith(url)
    }
    const stops = host.querySelectorAll<HTMLButtonElement>('[aria-label^="Stop "]')
    expect(stops).toHaveLength(1)
    act(() => stops[0]!.click())
    expect(store.stopTask).toHaveBeenCalledWith('both', owner)
  } finally { vi.unstubAllGlobals(); act(() => root.unmount()); host.remove() }
})

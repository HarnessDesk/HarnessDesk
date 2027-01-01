import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionBrowserProfile, sessionKey, type BackgroundTask, type Session } from '@harnessdesk/protocol'
import { emptySnapshot, type AppStore } from '../state/store'
import { PaneProvider, StoreProvider } from '../state/context'
import { JobsBar } from './SessionBars'

const key = sessionKey('alpha', 's1')
const server: BackgroundTask = { id: 'srv', label: 'Serve', kind: 'command', state: 'running', command: 'python3 -m http.server 8080', stoppable: true }
const session = (status: string) => ({ id: 's1', turns: [{ id: 't1', status, items: [] }] }) as unknown as Session

const draw = (status: string, tasks: BackgroundTask[]) => {
  const snapshot = { ...emptySnapshot(), activeSessionKey: sessionKey('alpha', 'other'), sessions: new Map([[key, session(status)]]), tasks: new Map([[key, tasks]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, stopTask: vi.fn(), openBrowser: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  act(() => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'fixture' as never, view: { kind: 'conversation', session: key }, sessionKey: key }}><JobsBar /></PaneProvider></StoreProvider>))
  return { host, store, done: () => { act(() => root.unmount()); host.remove() } }
}

it('says the turn is over and names what it left running, with its own Stop', () => {
  const { host, store, done } = draw('completed', [server, { ...server, id: 'old', state: 'completed', command: 'old job' }])
  try {
    expect(host.textContent).toContain('Still running')
    expect(host.querySelector('[data-strip]')?.getAttribute('title')).toBe('The turn has finished. This is still running.')
    expect(host.textContent).toContain('python3 -m http.server 8080')
    expect(host.textContent).not.toContain('old job')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Stop python3 -m http.server 8080"]')!.click())
    expect(store.stopTask).toHaveBeenCalledWith('srv', key)
  } finally { done() }
})

it('stays out of the way while the turn itself is running', () => {
  const { host, done } = draw('inProgress', [server])
  try { expect(host.textContent).toBe('') } finally { done() }
})

it('offers no Stop for work the agent cannot stop', () => {
  const { host, done } = draw('completed', [{ ...server, stoppable: false }])
  try {
    expect(host.textContent).toContain('python3 -m http.server 8080')
    expect(host.querySelector('button')).toBeNull()
  } finally { done() }
})

it('shows the server name beside the ready address and opens it in the owning conversation', () => {
  const url = 'http://localhost:5733/'
  const { host, store, done } = draw('completed', [{ ...server, command: 'npm run dev', server: { name: 'web', url } }])
  try {
    expect(host.querySelector('[data-strip]')?.textContent).toContain('web')
    expect(host.textContent).not.toContain('npm run dev')
    const open = [...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === url)
    expect(open).toBeDefined()
    act(() => open!.click())
    expect(store.openBrowser).toHaveBeenCalledWith(url, { profile: sessionBrowserProfile('alpha', 's1') })
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Stop web"]')!.click())
    expect(store.stopTask).toHaveBeenCalledWith('srv', key)
  } finally { done() }
})

it.each([null, 'https://example.com/'])('does not offer an address before a local URL is ready (%s)', url => {
  const { host, done } = draw('completed', [{ ...server, server: { name: 'web', url } }])
  try {
    expect(host.textContent).toContain('web')
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Stop'])
  } finally { done() }
})

it('uses the task clock for a server left running for days', () => {
  const { host, done } = draw('completed', [{ ...server, startedAt: Date.now() - 432_060_000, server: { name: 'web', url: 'http://localhost:5733/' } }])
  try { expect(host.textContent).toContain('120h 01m') } finally { done() }
})

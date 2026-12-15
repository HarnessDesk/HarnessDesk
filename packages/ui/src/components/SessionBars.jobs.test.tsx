import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionKey, type BackgroundTask, type Session } from '@harnessdesk/protocol'
import { emptySnapshot, type AppStore } from '../state/store'
import { StoreProvider } from '../state/context'
import { JobsBar } from './SessionBars'

const key = sessionKey('alpha', 's1')
const server: BackgroundTask = { id: 'srv', label: 'Serve', kind: 'command', state: 'running', command: 'python3 -m http.server 8080', stoppable: true }
const session = (status: string) => ({ id: 's1', turns: [{ id: 't1', status, items: [] }] }) as unknown as Session

const draw = (status: string, tasks: BackgroundTask[]) => {
  const snapshot = { ...emptySnapshot(), activeSessionKey: key, sessions: new Map([[key, session(status)]]), tasks: new Map([[key, tasks]]) }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, stopTask: vi.fn() } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  act(() => root.render(<StoreProvider store={store}><JobsBar /></StoreProvider>))
  return { host, store, done: () => { act(() => root.unmount()); host.remove() } }
}

it('says the turn is over and names what it left running, with its own Stop', () => {
  const { host, store, done } = draw('completed', [server, { ...server, id: 'old', state: 'completed', command: 'old job' }])
  try {
    expect(host.textContent).toContain('Turn finished')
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

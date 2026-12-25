;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { runtimeId, sessionId, sessionKey } from '@harnessdesk/protocol'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ProjectCommands, ConversationRunCommand } from './ProjectCommands'

it('reads the saved command without execution, then opens it in the existing terminal provider on click', async () => {
  const request = vi.fn(async () => ({ run: 'pnpm dev' })), openTerminal = vi.fn(async () => {})
  const session = { runtime: runtimeId('test'), id: sessionId('feature'), cwd: '/display-name', folderBinding: { path: '/project/feature' } }
  const snapshot = emptySnapshot()
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request }, openTerminal } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ConversationRunCommand session={session} /></StoreProvider>))
    expect(request).toHaveBeenCalledWith('workspace/commands/read', { root: '/project/feature' })
    expect(openTerminal).not.toHaveBeenCalled()
    expect(host.textContent).toContain('pnpm dev')
    await act(async () => [...host.querySelectorAll('button')].find(one => one.textContent === 'Run')!.click())
    expect(openTerminal).toHaveBeenCalledWith({ cwd: '/project/feature', command: 'pnpm dev', session: sessionKey(session.runtime, session.id) })
  } finally { act(() => root.unmount()); host.remove() }
})
it('keeps unsaved edits separate from the command Run executes and saves under the project root', async () => {
  const request = vi.fn().mockResolvedValueOnce({ run: null }).mockResolvedValue({ run: 'pnpm dev' }), openTerminal = vi.fn()
  const snapshot = emptySnapshot()
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request }, openTerminal } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ProjectCommands root="/project" /></StoreProvider>))
    expect(host.querySelector('input')?.getAttribute('aria-label')).toBe('Run command')
    expect(openTerminal).not.toHaveBeenCalled()
    expect([...host.querySelectorAll('button')].find(one => one.textContent === 'Run')?.disabled).toBe(true)
    const input = host.querySelector('input')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'pnpm dev'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => [...host.querySelectorAll('button')].find(one => one.textContent === 'Save')!.click())
    expect(request).toHaveBeenCalledWith('workspace/commands/set', { root: '/project', run: 'pnpm dev', setup: null })
    await act(async () => [...host.querySelectorAll('button')].find(one => one.textContent === 'Run')!.click())
    expect(openTerminal).toHaveBeenCalledWith({ cwd: '/project', command: 'pnpm dev' })
  } finally { act(() => root.unmount()); host.remove() }
})

it('saves only the named command while the other draft stays editable', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ run: 'run old', setup: 'setup old' })
    .mockResolvedValueOnce({ run: 'run new', setup: 'setup old' })
  const snapshot = emptySnapshot()
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {}, transport: { request } } as unknown as AppStore
  const host = document.createElement('div'), root = createRoot(host); document.body.append(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><ProjectCommands root="/project" /></StoreProvider>))
    const run = host.querySelector<HTMLInputElement>('input[aria-label="Run command"]')!
    const setup = host.querySelector<HTMLInputElement>('input[aria-label="Setup command"]')!
    const button = (name: string) => [...host.querySelectorAll('button')].find(one => one.textContent === name)!
    const edit = (input: HTMLInputElement, value: string) => act(() => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    edit(run, 'run new')
    edit(setup, 'setup new')
    await act(async () => button('Save').click())
    expect(request).toHaveBeenLastCalledWith('workspace/commands/set', { root: '/project', run: 'run new', setup: 'setup old' })
    expect(setup.value).toBe('setup new')
    edit(run, 'another draft')
    const names = () => [...host.querySelectorAll('button')].map(one => one.textContent)
    let finish = (_: unknown) => {}
    request.mockReset().mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => button('Save setup').click())
    expect(request).toHaveBeenLastCalledWith('workspace/commands/set', { root: '/project', run: 'run new', setup: 'setup new' })
    expect(names(), 'no button changes width while a save is out').toEqual(['Save', 'Run', 'Save setup'])
    expect(button('Save').disabled && button('Save setup').disabled).toBe(true)
    await act(async () => finish({ run: 'run new', setup: 'setup new' }))
    expect(run.value).toBe('another draft')
  } finally { act(() => root.unmount()); host.remove() }
})

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { itemId, NO_CAPABILITIES, runtimeId, sessionId, turnId, type HostMethodName, type Session } from '@harnessdesk/protocol'
import { AppStore, emptySnapshot } from '../state/store'
import { StoreProvider } from '../state/context'
import { SettingsTestPage } from '../test-support/settings-page'

/*
 * A hand-off moves one conversation to another agent and does not save that
 * agent as the default (5db6596f1). Settings › Default runtime still showed the
 * hand-off target, because it drew the runtime in use rather than the saved
 * default, and a tester read that as the hand-off changing their default.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SOURCE = runtimeId('source')
const TARGET = runtimeId('target')
const OTHER = runtimeId('other')
const ID = sessionId('s-1')

const conversation = (): Session => ({
  id: ID, runtime: SOURCE, cwd: '/w', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
  turns: [{ id: turnId('t-1'), status: 'completed', items: [
    { id: itemId('u1'), type: 'userMessage', content: [{ type: 'text', text: 'Build pong' }] },
  ] }],
}) as unknown as Session

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
let store: AppStore

beforeEach(async () => {
  store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), emptySnapshot(), {
    activeRuntime: SOURCE,
    runtimes: [
      { id: SOURCE, presentation: { name: 'Source agent' }, capabilities: NO_CAPABILITIES },
      { id: TARGET, presentation: { name: 'Target agent' }, capabilities: NO_CAPABILITIES },
      { id: OTHER, presentation: { name: 'Other agent' }, capabilities: NO_CAPABILITIES },
    ],
  })
  const answers: Partial<Record<HostMethodName, unknown>> = {
    'app/state/get': { activeRuntime: SOURCE },
    'runtime/sessionDefaults': [],
    'session/read': conversation(),
  }
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => answers[method] ?? null) as never)
  // The person's saved default comes back at launch, as it does on a desk.
  await store.loadPreferences()
  await store.openSession(ID, { runtime: SOURCE })
  await store.handOff(TARGET, 'summary')
  expect(store.getSnapshot().activeRuntime).toBe(TARGET)
})

afterEach(() => { act(() => root.render(null)); vi.restoreAllMocks() })

const defaultRuntimeControl = () => host.querySelector<HTMLButtonElement>('button[title="Default runtime"]')
const savedRuntimes = () => vi.mocked(store.transport.request).mock.calls
  .filter(([method, params]) => method === 'app/state/set' && 'activeRuntime' in ((params as { patch?: object })?.patch ?? {}))
  .map(([, params]) => (params as { patch: { activeRuntime: string } }).patch.activeRuntime)

it('still shows the saved default after a hand-off, and reads that agent’s defaults', async () => {
  const defaults = vi.spyOn(store, 'newSessionDefaultsFor')
  await act(async () => root.render(<StoreProvider store={store}><SettingsTestPage section="general" onSignIn={() => {}} /></StoreProvider>))
  expect(defaultRuntimeControl()?.textContent).toContain('Source agent')
  expect(defaultRuntimeControl()?.textContent).not.toContain('Target agent')
  expect(defaults.mock.calls.map(([runtime]) => runtime)).toEqual([SOURCE])
  expect(store.getSnapshot().defaultRuntime).toBe(SOURCE)
})

it('saves the hand-off agent as the default when the person picks it there', async () => {
  await act(async () => root.render(<StoreProvider store={store}><SettingsTestPage section="general" onSignIn={() => {}} /></StoreProvider>))
  await act(async () => defaultRuntimeControl()!.click())
  const target = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.includes('Target agent'))
  expect(target).toBeTruthy()
  await act(async () => target!.click())
  expect(savedRuntimes()).toEqual([TARGET])
  expect(store.getSnapshot().defaultRuntime).toBe(TARGET)
  expect(defaultRuntimeControl()?.textContent).toContain('Target agent')
})

it('saves another default without moving the open hand-off draft', async () => {
  await act(async () => root.render(<StoreProvider store={store}><SettingsTestPage section="general" onSignIn={() => {}} /></StoreProvider>))
  await act(async () => defaultRuntimeControl()!.click())
  const other = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.includes('Other agent'))
  expect(other).toBeTruthy()
  await act(async () => other!.click())
  expect(savedRuntimes()).toEqual([OTHER])
  expect(defaultRuntimeControl()?.textContent).toContain('Other agent')
  // The hand-off's draft is still on its agent, carrying its conversation.
  expect(store.getSnapshot().activeRuntime).toBe(TARGET)
  expect(store.getSnapshot().draftHandoff?.sessionId).toBe(ID)
})

/**
 * A first message from the press of Send until its agent has it: whatever goes
 * wrong, the words are in the box they were written in, and Stop is at hand.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { contributionId, pluginInstanceId, runtimeId, sessionId, sessionKey, type ConfigOption, type HostMethodName, type RuntimeInfo } from '@harnessdesk/protocol'
import type { TransportEvents } from '../lib/transport'
import { StoreProvider } from '../state/context'
import { Drafts, newSessionDraftKey } from '../state/drafts'
import { AppStore } from '../state/store'
import { Composer } from './Composer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const AGENT = runtimeId('test-agent')
const REPO = { path: '/project-a', name: 'project-a', lastOpenedAt: 0, git: null }
const OTHER = { path: '/project-b', name: 'project-b', lastOpenedAt: 0, git: null }
const FILE = { id: 'file', name: 'notes.txt', path: '/project-a/notes.txt', kind: 'file' as const }
const MODEL: ConfigOption = { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'large',
  choices: [{ value: 'large', label: 'Large' }, { value: 'small', label: 'Small' }] }
const FIRST = { runtime: AGENT, id: sessionId('first'), cwd: REPO.path, status: { type: 'idle' }, turns: [], itemsLoaded: true, createdAt: 0, updatedAt: 0 }

let container: HTMLDivElement
let root: Root
let store: AppStore
let answers: Partial<Record<HostMethodName, (params: Record<string, unknown>) => unknown>>
const asked = (method: HostMethodName) => vi.mocked(store.transport.request).mock.calls.filter(([name]) => name === method).map(([, params]) => params)

beforeEach(async () => {
  sessionStorage.clear()
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
  answers = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
    const answer = answers[method]
    if (answer) return answer(params)
    switch (method) {
      case 'runtime/health': return { state: 'ready' }
      case 'runtime/account': return { accounts: [], signInMethods: [] }
      case 'runtime/sessionDefaults': return [{ ...MODEL, currentValue: (params['values'] as { model?: string } | undefined)?.model ?? 'large' }]
      case 'workspace/open': return params['path'] === OTHER.path ? OTHER : REPO
      case 'workspace/recent': return [REPO, OTHER]
      case 'git/status': return null
      case 'session/create': return FIRST
      case 'turn/queue': return { queuedId: null, sent: true }
      default: return []
    }
  }) as typeof store.transport.request)
  const { handlers } = store.transport as unknown as { handlers: TransportEvents }
  handlers.onNotification({ method: 'runtime/added', params: { info: { id: AGENT, name: 'Test Agent', capabilities: {}, presentation: { name: 'Test Agent' } } as unknown as RuntimeInfo } })
  await store.selectRuntime(AGENT, { remember: false })
  await store.openWorkspace(REPO.path)
  store.newDraft()
  store.startDraftIn(null, { remember: false })
  store.drafts.setLive(newSessionDraftKey(store.getSnapshot()), { text: 'Fix the parser', attachments: [FILE] })
  await act(async () => root.render(<StoreProvider store={store}><Composer onChooseProject={() => {}} /></StoreProvider>))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const box = () => container.querySelector('textarea')!
const button = (name: string) => [...container.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent?.trim()) === name)
const type = (value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), value)
  box().dispatchEvent(new Event('input', { bubbles: true }))
})
const press = async (key: string) => { await act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) }) }
/** The composer is redrawn with the next frame. */
const rest = async () => { await act(async () => { await new Promise((done) => setTimeout(done, 50)) }) }

it('keeps a message that was not sent in the box, with its attachments', async () => {
  answers['session/create'] = () => { throw new Error('The agent could not start.') }
  await press('Enter')
  await rest()
  expect(box().value).toBe('Fix the parser')
  expect(container.textContent).toContain('notes.txt')
  expect(button('Restore')).toBeUndefined()
  expectRefusal('The agent could not start.', true)
  expect(store.drafts.live(newSessionDraftKey(store.getSnapshot()))).toMatchObject({ text: 'Fix the parser' })
})

it('leaves newer words in the box, and offers the message that was not sent beside them', async () => {
  let refuse!: (error: Error) => void
  answers['session/create'] = () => new Promise((_, reject) => { refuse = reject })
  await press('Enter')
  await rest()
  type('And the tests')
  await act(async () => refuse(new Error('The agent could not start.')))
  await rest()
  expect(box().value).toBe('And the tests')
  act(() => button('Restore')!.click())
  expect(box().value).toBe('Fix the parser')
})

it('puts a first message its new chat refused into the box of that chat', async () => {
  answers['turn/queue'] = () => { throw new Error('The agent is not signed in.') }
  await press('Enter')
  await rest()
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('first')))
  expect(box().value).toBe('Fix the parser')
  expect(container.textContent).toContain('notes.txt')
  expect(container.textContent).toContain('The agent is not signed in.')
  expect(button('Restore')).toBeUndefined()
})

it.each(['Stop', 'Escape'] as const)('ends a start that hangs with %s, and gives the message back', async (way) => {
  answers['session/create'] = () => new Promise(() => {})
  // Which click is the second of a double-click is told by the clock, so the clock stands still: a slow machine takes longer than that.
  const pressed = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(pressed)
  await press('Enter')
  await rest()
  expect(box().value).toBe('')
  expect(button('Send')).toBeUndefined()
  if (way === 'Escape') await press('Escape')
  else {
    // The second click of a double-click on Send lands on Stop, and is not one.
    await act(async () => button('Stop')!.click())
    await rest()
    expect(box().value).toBe('')
    clock.mockReturnValue(pressed + 1_000)
    await act(async () => button('Stop')!.click())
  }
  await rest()
  expect(box().value).toBe('Fix the parser')
  expect(container.textContent).toContain('notes.txt')
  expect(button('Send')!.disabled).toBe(false)
  expect(store.getSnapshot().notices).toEqual([])
})

const withContext = async (resolve: () => unknown) => {
  Object.assign(store.getSnapshot(), { contributions: [{
    kind: 'context', id: contributionId('issue-picker'), owner: pluginInstanceId('fixture'), revision: 0, scope: { kind: 'global' },
    form: 'resource', label: 'Issues', chip: { icon: 'issue', prompt: 'Find a reference' },
  }] })
  answers['context/resolve'] = resolve
  await act(async () => window.dispatchEvent(new CustomEvent('harnessdesk:compose', { detail: { text: 'Work on this issue', newDraft: true,
    attachments: [{ name: 'Issue 1', path: 'context:issue-picker:1', kind: 'context', contextId: 'issue-picker', ref: '1' }] } })))
}

it('starts where Send was pressed when the person leaves while the context is still being read', async () => {
  let read!: (value: unknown) => void
  const git = { branch: 'main', sha: 'abc' }
  answers['workspace/open'] = (params) => ({ ...(params['path'] === OTHER.path ? OTHER : REPO), git })
  answers['worktree/create'] = (params) => ({ path: `/trees${String(params['root'])}`, branch: 'task', head: 'abc', isMain: false, managed: true })
  await act(async () => { await store.openWorkspace(REPO.path) })
  await withContext(() => new Promise((resolve) => { read = resolve }))
  await act(async () => { await store.armWorktree(REPO.path, 'task') })
  await press('Enter')
  await act(async () => { await store.openWorkspace(OTHER.path) })
  await act(async () => { await store.setOption('model', 'small') })
  await act(async () => read({ text: 'The drawer closes too soon.', label: 'Issues' }))
  await rest()
  // The worktree is made of the project Send was pressed in.
  expect(asked('worktree/create')).toMatchObject([{ root: REPO.path }])
  expect(asked('session/create')).toMatchObject([{ options: { cwd: `/trees${REPO.path}` } }])
  expect(JSON.stringify(asked('session/create'))).not.toContain('small')
  expect(JSON.stringify(asked('turn/queue'))).toContain('The drawer closes too soon.')
  expect(store.getSnapshot().workspace?.path).toBe(OTHER.path)
})

it('can be stopped while the context is still being read, with the words where they were', async () => {
  await withContext(() => new Promise(() => {}))
  await press('Enter')
  await press('Escape')
  await rest()
  expect(box().value).toBe('Work on this issue')
  expect(button('Send')!.disabled).toBe(false)
  expect(asked('session/create')).toEqual([])
  expect(store.getSnapshot().draftsStarting.size).toBe(0)
  // Send is Send again, not held behind the one that was stopped.
  await press('Enter')
  expect(asked('context/resolve')).toHaveLength(2)
})

const drawAgain = async () => {
  act(() => root.unmount())
  root = createRoot(container)
  await act(async () => root.render(<StoreProvider store={store}><Composer onChooseProject={() => {}} /></StoreProvider>))
  await rest()
}

it('warns that a message may have arrived for as long as it is in the box, also drawn again and after a reload', async () => {
  answers['turn/queue'] = () => { throw Object.assign(new Error('The connection was lost.'), { unanswered: true }) }
  await press('Enter')
  await rest()
  expect(container.textContent).toContain('may have arrived')
  await drawAgain()
  expect(box().value).toBe('Fix the parser')
  expect(container.textContent).toContain('may have arrived')
  // What a reload of the window reads.
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  expect(new Drafts().live(sessionKey(AGENT, sessionId('first')))).toMatchObject({ text: 'Fix the parser', refusal: expect.stringContaining('may have arrived') })
  // Sent again on purpose, it takes its warning along.
  answers['turn/queue'] = () => ({ queuedId: null, sent: true })
  await press('Enter')
  await rest()
  expect(box().value).toBe('')
  expect(container.textContent).not.toContain('may have arrived')
})

it('drops the warning with the words, not with a word more', async () => {
  store.drafts.setLive(newSessionDraftKey(store.getSnapshot()), { text: 'Fix the parser', attachments: [] })
  await drawAgain()
  answers['turn/queue'] = () => { throw Object.assign(new Error('The connection was lost.'), { unanswered: true }) }
  await press('Enter')
  await rest()
  type('Fix the parser, please')
  await rest()
  expect(container.textContent).toContain('may have arrived')
  type('')
  await rest()
  expect(container.textContent).not.toContain('may have arrived')
})

it('shows nothing of a chat whose start was stopped while the window was moving to its folder', async () => {
  let open!: (value: unknown) => void
  answers['session/create'] = () => ({ ...FIRST, cwd: '/trees/x' })
  answers['workspace/open'] = (params) => params['path'] === REPO.path ? REPO : new Promise((resolve) => { open = resolve })
  await press('Enter')
  await rest()
  await press('Escape')
  await act(async () => open({ path: '/trees/x', name: 'x', lastOpenedAt: 0, git: null }))
  await rest()
  expect(store.getSnapshot().activeSessionKey).toBeNull()
  expect(box().value).toBe('Fix the parser')
  expect(asked('session/startRecovery/takeBack')).toEqual([{ chat: { runtime: AGENT, sessionId: 'first' } }])
})

const BACK = 'Your message is back in the box.'
const expectRefusal = (reason: string, returned: boolean) => {
  expect(container.textContent?.split(reason)).toHaveLength(2)
  expect(container.textContent?.includes(BACK)).toBe(returned)
  expect(store.getSnapshot().notices.some(notice => notice.message.includes(reason))).toBe(false)
}

it('says the Git refusal once, with Use Local on the same notice', async () => {
  answers['git/status'] = () => { throw new Error('Git is unavailable.') }
  await act(async () => store.newDraft())
  expect(store.getSnapshot().draftPlace).toBeNull()
  expect(store.getSnapshot().workspace?.git).toBeNull()
  const checked = asked('git/status').length
  type('Fix the parser')
  await press('Enter')
  await rest()
  expect(asked('git/status')).toHaveLength(checked + 1)
  expect(asked('session/create')).toHaveLength(0)
  const text = 'Could not check this folder’s Git state.'
  const notices = store.getSnapshot().notices.filter(notice => notice.message.includes(text))
  expect(notices).toHaveLength(1)
  expect(notices[0]?.action?.label).toBe('Use Local')
  expect(notices[0]?.message).toContain(BACK)
  expect(container.textContent).not.toContain(text)
  expect(box().value).toBe('Fix the parser')
  await act(async () => notices[0]?.action?.run())
  await press('Enter')
  expect(asked('worktree/create')).toHaveLength(0)
  expect(asked('session/create')).toHaveLength(1)
})

const SLOW = 'Could not make the worktree: git took too long. Try again when the disk is less busy.'
/** A first message whose worktree is still being made, and what ends the making. */
const sendIntoWorktree = async () => {
  let refuse!: (error: Error) => void
  answers['workspace/open'] = () => ({ ...REPO, git: { branch: 'main', sha: 'abc' } })
  answers['worktree/create'] = () => new Promise((_, reject) => { refuse = reject })
  await act(async () => { await store.openWorkspace(REPO.path) })
  await act(async () => { await store.armWorktree(REPO.path, 'task') })
  type('Fix the parser')
  await press('Enter')
  await rest()
  return (message: string) => act(async () => refuse(new Error(message)))
}

it('reports which startup step is underway as the worktree hands over to the agent', async () => {
  let made!: (value: unknown) => void
  answers['workspace/open'] = () => ({ ...REPO, git: { branch: 'main', sha: 'abc' } })
  answers['worktree/create'] = () => new Promise((resolve) => { made = resolve })
  answers['session/create'] = () => new Promise(() => {})
  await act(async () => { await store.openWorkspace(REPO.path) })
  await act(async () => { await store.armWorktree(REPO.path, 'task') })
  await press('Enter')
  const sent = () => [...store.getSnapshot().draftsStarting.values()][0]
  expect(sent()?.stage).toBe('worktree')
  await act(async () => made({ path: '/trees/task', branch: 'task', head: 'abc', isMain: false, managed: true }))
  expect(asked('session/create')).toHaveLength(1)
  expect(sent()?.stage).toBe('agent')
  await press('Escape')
})

it('says a message is back in the box when its worktree could not be made and it is', async () => {
  const refuse = await sendIntoWorktree()
  await refuse(SLOW)
  await rest()
  expect(box().value).toBe('Fix the parser')
  expectRefusal(SLOW, true)
})

it('does not say a message is back in the box when newer words are in it', async () => {
  const refuse = await sendIntoWorktree()
  type('And the tests')
  await refuse(SLOW)
  await rest()
  expect(box().value).toBe('And the tests')
  expectRefusal(SLOW, false)
  expect(button('Restore')).toBeDefined()
})

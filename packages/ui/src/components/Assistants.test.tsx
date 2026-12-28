import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ASSISTANT_NEVER, ASSISTANT_PLACES, type AssistantPage, type AssistantsState, type HostMethodName, type McpStartsView, type PhoneLinkState, type PhonePairing } from '@harnessdesk/protocol'

import { accountWithAssistants, answerAssistants, assistantAccountAskFixture, assistantAskFixture, assistantProjectFixture, assistantsFixture } from '../preview/assistants-fixture'
import { previewStore } from '../preview/harness'
import { createAssistantsState } from '../state/assistants'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { SettingsTestPage as Settings } from '../test-support/settings-page'
import { AssistantAsk, AssistantProject, useAssistantPage } from './Assistants'
import { CONNECT_DESC, CONNECT_NEEDS_BOTH, CONNECT_NEEDS_MOBILE, CONNECT_NEEDS_REACHABLE, CONNECT_STOPPED } from './ConnectAssistant'
import { PhoneAsk } from './PhoneSettings'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const clean: (() => void)[] = []
afterEach(() => { clean.splice(0).forEach(fn => fn()); document.body.innerHTML = '' })

const NOW = Date.UTC(2026, 11, 23, 20)
const desk = (first: AssistantsState) => {
  const store = previewStore()
  const calls: [string, unknown][] = []
  let refuse: string | null = null
  const assistants = createAssistantsState({
    request: (async (method: HostMethodName, params: unknown) => {
      calls.push([method, params])
      if (refuse) throw new Error(refuse)
      return answerAssistants(assistants.state, method, params)
    }) as never,
  })
  assistants.changed({ method: 'assistants/changed', params: first })
  Object.assign(store, { assistants })
  return { store, assistants, calls, refuse: (message: string | null) => { refuse = message } }
}
const mount = async (node: React.ReactNode, store: AppStore) => {
  const box = document.createElement('div'); document.body.append(box)
  const root = createRoot(box)
  clean.push(() => { act(() => root.unmount()); box.remove() })
  await act(async () => { root.render(<StoreProvider store={store}>{node}</StoreProvider>) })
  return box
}
const page = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const button = (within: ParentNode, words: string) => [...within.querySelectorAll('button')].find(one => (one.getAttribute('aria-label') ?? one.textContent) === words)!
const press = (within: ParentNode, words: string) => act(async () => { button(within, words).click() })
/** The three boxes by the words that name them, as a screen reader would find them. */
const tick = (within: ParentNode, words: string) => [...within.querySelectorAll<HTMLElement>('[role="checkbox"]')]
  .find(one => document.getElementById(one.getAttribute('aria-labelledby')!)?.textContent?.startsWith(words))!
const ticks = (within: ParentNode) => ['Read', 'Start work', 'Change settings'].map(one => tick(within, one).getAttribute('aria-checked') === 'true')

it('says the name is only what the program calls itself, and starts with Read alone', async () => {
  const { store, calls } = desk(assistantAskFixture(NOW))
  await mount(<AssistantAsk />, store as never)
  const ask = page()!
  expect(ask.textContent).toContain('Allow this assistant?')
  expect(ask.textContent).toContain('A program on this computer calls itself example-client')
  expect(ask.textContent).toContain('HarnessDesk can’t check that name.')
  expect(ask.textContent).toContain('Only on this computer. No account needed.')
  expect(ask.textContent).not.toContain('end-to-end encrypted')
  expect(ask.textContent).toContain(ASSISTANT_NEVER)
  expect(ask.textContent).not.toMatch(/sign in/i)
  expect(ticks(ask)).toEqual([true, false, false])
  expect(tick(ask, 'Read').hasAttribute('data-disabled')).toBe(true)
  // What the call needs is marked, never ticked for the person.
  expect(tick(ask, 'Start work').closest('label')!.textContent).toContain('Asked for')
  expect(tick(ask, 'Change settings').closest('label')!.textContent).not.toContain('Asked for')
  await press(ask, 'Allow')
  expect(calls).toEqual([['assistants/answer', { id: 'ask-1', allow: true, start: false, settings: false }]])
  expect(page()).toBeNull()
})

it('sends what was ticked, and Don’t allow or Escape turns it away', async () => {
  const first = desk(assistantAskFixture(NOW))
  await mount(<AssistantAsk />, first.store as never)
  await act(async () => { tick(page()!, 'Start work').click() })
  await act(async () => { tick(page()!, 'Change settings').click() })
  await press(page()!, 'Allow')
  expect(first.calls).toEqual([['assistants/answer', { id: 'ask-1', allow: true, start: true, settings: true }]])
  clean.splice(0).forEach(fn => fn())

  const second = desk(assistantAskFixture(NOW))
  await mount(<AssistantAsk />, second.store as never)
  await press(page()!, 'Don’t allow')
  expect(second.calls).toEqual([['assistants/answer', { id: 'ask-1', allow: false }]])
  clean.splice(0).forEach(fn => fn())

  const third = desk(assistantAskFixture(NOW))
  await mount(<AssistantAsk />, third.store as never)
  await act(async () => { page()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(third.calls).toEqual([['assistants/answer', { id: 'ask-1', allow: false }]])
})

it('asked for more, keeps what it has and lets Allow be pressed only once something more is ticked', async () => {
  const { store, calls } = desk(assistantAskFixture(NOW, true))
  await mount(<AssistantAsk />, store as never)
  const ask = page()!
  expect(ask.textContent).toContain('Allow this assistant to do more?')
  expect(ticks(ask)).toEqual([true, false, false])
  expect(button(ask, 'Allow').disabled).toBe(true)
  await act(async () => { tick(ask, 'Start work').click() })
  expect(button(ask, 'Allow').disabled).toBe(false)
  await press(ask, 'Allow')
  expect(calls).toEqual([['assistants/answer', { id: 'ask-1', allow: true, start: true, settings: false }]])
})

it('asks one at a time, after a phone, and never carries a tick from one question to the next', async () => {
  const one = assistantAskFixture(NOW).asking[0]!
  const { store, assistants } = desk({ everyone: false, page: null, assistants: [], asking: [one, { ...one, id: 'ask-2', name: 'notes-helper' }] })
  const phone = { ...store.phone.state, pending: [{ id: 'p1', name: 'Jane Doe’s phone', deviceId: 'd2e4f6a8b0c1', requestedAt: 1 }] }
  store.phone.changed({ method: 'phone/changed', params: phone })
  await mount(<AssistantAsk />, store as never)
  expect(page()).toBeNull()
  await act(async () => { store.phone.changed({ method: 'phone/changed', params: { ...phone, pending: [] } }) })
  expect(page()!.textContent).toContain('example-client')
  await act(async () => { tick(page()!, 'Start work').click() })
  // The first is gone (it gave up, or another window answered): the next page is its own question.
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { everyone: false, page: null, assistants: [], asking: [{ ...one, id: 'ask-2', name: 'notes-helper' }] } }) })
  expect(page()!.textContent).toContain('notes-helper')
  expect(ticks(page()!)).toEqual([true, false, false])
})

it('keeps the page up and says why when the desk refuses the answer', async () => {
  const { store, refuse } = desk(assistantAskFixture(NOW))
  await mount(<AssistantAsk />, store as never)
  refuse('This request is no longer waiting. Ask the assistant to try again.')
  await press(page()!, 'Allow')
  expect(page()!.querySelector('[role="alert"]')!.textContent).toContain('no longer waiting')
})

const settings = (store: unknown) => mount(<Settings section="permissions" onSection={() => {}} onClose={() => {}} onSignIn={() => {}} />, store as never)
const row = (box: ParentNode, name: string) => [...box.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.startsWith(name))!

it('lists who has asked with what each may do, and has no switch that allows one', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  const box = await settings(store)
  expect(row(box, 'example-client').textContent).toMatch(/Read, Start work.*Last used /)
  expect(row(box, 'notes-helper').textContent).toMatch(/Read.*Not used yet/)
  expect(row(box, 'build-watcher').textContent).toContain('Not allowed')
  expect(box.textContent).not.toMatch(/MCP client/i)
  expect(box.querySelector('[role="switch"][aria-label*="start work" i]')).toBeNull()
  expect(row(box, 'Starts a day').textContent).toContain('0 of 20 used today')
})

it('changes what one may do from the same three ticks, and taking Read away takes everything', async () => {
  const { store, calls } = desk(assistantsFixture(Date.now()))
  const box = await settings(store)
  await press(box, 'Change what example-client may do')
  expect(ticks(dialog()!)).toEqual([true, true, false])
  await act(async () => { tick(dialog()!, 'Start work').click() })
  await act(async () => { tick(dialog()!, 'Change settings').click() })
  await press(dialog()!, 'Save')
  expect(calls).toEqual([
    ['assistants/update', { id: 'a1', permission: 'start', allowed: false }],
    ['assistants/update', { id: 'a1', permission: 'settings', allowed: true }],
  ])
  expect(dialog()).toBeNull()
  expect(row(box, 'example-client').textContent).toContain('Read, Change settings')

  calls.length = 0
  await press(box, 'Change what example-client may do')
  await act(async () => { tick(dialog()!, 'Read').click() })
  expect(ticks(dialog()!)).toEqual([false, false, false])
  await press(dialog()!, 'Save')
  expect(calls).toEqual([['assistants/update', { id: 'a1', permission: 'look', allowed: false }]])
  expect(row(box, 'example-client').textContent).toContain('Not allowed')
})

it('asks before removing one', async () => {
  const { store, calls } = desk(assistantsFixture(Date.now()))
  const box = await settings(store)
  await press(box, 'Remove notes-helper')
  expect(calls).toEqual([])
  expect(page()!.textContent).toContain('has to ask you again')
  await press(page()!, 'Remove')
  expect(calls).toEqual([['assistants/remove', { id: 'a2' }]])
  expect(row(box, 'notes-helper')).toBeUndefined()
})

it('saves the daily number from the revision it read, and puts it back when the desk refuses', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  const view = (over: Partial<McpStartsView> = {}): McpStartsView => ({ version: 1, revision: 3, dailyStarts: 5, day: '2026-12-23', started: 2, remaining: 3, ...over })
  const load = vi.fn(async () => view()), save = vi.fn(async (_revision: number, dailyStarts: number): Promise<McpStartsView | null> => view({ revision: 4, dailyStarts }))
  Object.assign(store, { loadMcpStarts: load, setMcpStarts: save })
  const box = await settings(store)
  const daily = () => box.querySelector<HTMLSelectElement>('select[aria-label="Starts a day"]')!
  expect([...daily().options].map(option => option.value)).toEqual(['1', '3', '5', '10', '20', '50'])
  const choose = (value: string) => act(async () => { daily().value = value; daily().dispatchEvent(new Event('change', { bubbles: true })) })
  await choose('20')
  expect(save).toHaveBeenCalledWith(3, 20)
  expect(row(box, 'Starts a day').textContent).toContain('2 of 20 used today')
  save.mockResolvedValueOnce(null)
  await choose('50')
  expect(load).toHaveBeenCalledTimes(2)
  expect(daily().value).toBe('5')
})

it('names no agent of its own in either place', async () => {
  const { store } = desk({ ...assistantsFixture(Date.now()), asking: assistantAskFixture(Date.now()).asking })
  await mount(<AssistantAsk />, store as never)
  expect(page()!.textContent).not.toMatch(/Codex|Claude|Cursor|Gemini/i)
})

it('reads who is asking when the window connects, and forgets it when the link drops', async () => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'assistants/state' ? assistantAskFixture(NOW) : null) as never)
  const handlers = (store.transport as unknown as { handlers: { onStatus(status: string): void } }).handlers
  handlers.onStatus('open')
  await vi.waitFor(() => expect(store.assistants.state.asking).toHaveLength(1))
  handlers.onStatus('reconnecting')
  expect(store.assistants.state.asking).toHaveLength(0)
  request.mockImplementation((async (method: string) => { if (method === 'app/mcpStarts/set') throw new Error('stale'); return null }) as never)
  expect(await store.setMcpStarts(3, 9)).toBeNull()
  expect(request).toHaveBeenLastCalledWith('app/mcpStarts/set', { revision: 3, dailyStarts: 9 })
  expect(store.getSnapshot().notices.map(notice => notice.message).join(' ')).toContain('Starts a day could not be saved')
})

it('an answer the desk has already moved past is not put back over its newer state', async () => {
  let settle: (state: AssistantsState) => void = () => {}
  const assistants = createAssistantsState({ request: (() => new Promise(resolve => { settle = resolve as never })) as never })
  const reading = assistants.refresh()
  assistants.changed({ method: 'assistants/changed', params: assistantAskFixture(NOW) })
  settle({ everyone: false, page: null, assistants: [], asking: [] })
  await reading
  expect(assistants.state.asking).toHaveLength(1)
})

it('opens a page an assistant asked for once, and tells the desk it did', async () => {
  const { store, assistants, calls } = desk(assistantsFixture(NOW))
  const opened: string[] = []
  const open = (page: Exclude<AssistantPage, { page: 'addProject' }>) => { opened.push(page.page === 'signIn' ? page.runtime : page.page === 'project' ? page.path : page.source) }
  const Page = () => { useAssistantPage(open); return null }
  await mount(<Page />, store as never)
  expect(opened).toEqual([])
  const asked = (id: string, runtime: string) => act(async () => {
    assistants.changed({ method: 'assistants/changed', params: { ...assistants.state, page: { id, page: 'signIn', runtime: runtime as never } } })
  })
  await asked('p1', 'one')
  expect(opened).toEqual(['one'])
  expect(calls).toContainEqual(['assistants/pageOpened', { id: 'p1' }])
  expect(assistants.state.page).toBeNull()
  // The same page, said again by a change that was already on its way.
  await asked('p1', 'one')
  expect(opened).toEqual(['one'])
  await asked('p2', 'two')
  expect(opened).toEqual(['one', 'two'])
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { ...assistants.state, page: { id: 'p3', page: 'installPlugin', source: '/plugins/example' } } }) })
  expect(opened).toEqual(['one', 'two', '/plugins/example'])
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { ...assistants.state, page: { id: 'p4', page: 'project', path: '/work/example' } } }) })
  expect(opened.splice(3)).toEqual(['/work/example'])
  expect(calls).toContainEqual(['assistants/pageOpened', { id: 'p4' }])
  // A folder is a question. It is not a page to open, and the desk is not told it was.
  calls.length = 0
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: assistantProjectFixture(NOW) }) })
  expect(opened).toEqual(['one', 'two', '/plugins/example'])
  expect(calls).toEqual([])
})

it('says what Read reaches, where it goes, and how much work Start work can start', async () => {
  const { store } = desk(assistantAskFixture(NOW))
  await mount(<AssistantAsk />, store as never)
  const read = tick(page()!, 'Read').closest('label')!.textContent!
  for (const word of ['Agents', 'projects', 'plugins', 'tasks', 'results', 'code changes', 'not your own chats', 'that assistant’s provider', 'ask you to add one']) expect(read).toContain(word)
  const start = tick(page()!, 'Start work').closest('label')!.textContent!
  expect(start).toContain('Up to 20 a day')
  expect(start).toContain('in the projects you have open')
  expect(ASSISTANT_NEVER).toContain('add a project')
})

it('Change sends only what was pressed, so it never puts back what was taken away meanwhile', async () => {
  const { store, assistants, calls } = desk(assistantsFixture(Date.now()))
  const box = await settings(store)
  await press(box, 'Change what example-client may do')
  expect(ticks(dialog()!)).toEqual([true, true, false])
  // Another window takes Start work away while this one is open.
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { ...assistants.state, assistants: assistants.state.assistants.map(one => one.id === 'a1' ? { ...one, start: false } : one) } }) })
  expect(ticks(dialog()!)).toEqual([true, false, false])
  await act(async () => { tick(dialog()!, 'Change settings').click() })
  await press(dialog()!, 'Save')
  expect(calls).toEqual([['assistants/update', { id: 'a1', permission: 'settings', allowed: true }]])
})

it('keeps what was pressed on top of Read from giving Read back once another window took it away', async () => {
  const { store, assistants, calls } = desk(assistantsFixture(Date.now()))
  const box = await settings(store)
  await press(box, 'Change what notes-helper may do')
  await act(async () => { tick(dialog()!, 'Start work').click() })
  expect(ticks(dialog()!)).toEqual([true, true, false])
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { ...assistants.state, assistants: assistants.state.assistants.map(one => one.id === 'a2' ? { ...one, look: false } : one) } }) })
  expect(ticks(dialog()!)).toEqual([false, false, false])
  await press(dialog()!, 'Save')
  expect(calls).toEqual([])
  // Pressed with Read plainly off, it ticks Read too, where the person sees it, and Read is asked for first.
  await press(box, 'Change what notes-helper may do')
  await act(async () => { tick(dialog()!, 'Start work').click() })
  expect(ticks(dialog()!)).toEqual([true, true, false])
  await press(dialog()!, 'Save')
  expect(calls).toEqual([
    ['assistants/update', { id: 'a2', permission: 'look', allowed: true }],
    ['assistants/update', { id: 'a2', permission: 'start', allowed: true }],
  ])
})

const FOLDER = { path: '/Users/dev/projects/example-app' }

it('adds the folder an assistant asked for only when the person says so, and stays when the desk refuses', async () => {
  const { store, assistants, calls } = desk(assistantProjectFixture(NOW))
  let opens = false
  const reopen = vi.fn(async (_path: string, _folder: unknown) => opens)
  Object.assign(store, { reopenWorkspaceInPlace: reopen })
  await mount(<AssistantProject />, store as never)
  expect(page()!.textContent).toContain(FOLDER.path)
  expect(reopen).not.toHaveBeenCalled()
  await press(page()!, 'Add project')
  // The folder that was shown, and none put in its place since.
  expect(reopen).toHaveBeenCalledWith(FOLDER.path, FOLDER)
  expect(calls).toEqual([])
  expect(page()).not.toBeNull()
  opens = true
  await press(page()!, 'Add project')
  expect(calls).toEqual([['assistants/pageOpened', { id: 'page-1' }]])
  expect(page()).toBeNull()
  reopen.mockClear()
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: assistantProjectFixture(NOW) }) })
  await press(page()!, 'Don’t add')
  expect(reopen).not.toHaveBeenCalled()
  expect(calls).toHaveLength(2)
  expect(page()).toBeNull()
})

it('goes to a folder added while HarnessDesk was opened on it, and nowhere for one that was not added', async () => {
  const asked = assistantProjectFixture(NOW)
  const { store, assistants, calls } = desk({ ...asked, page: { ...asked.page!, show: true } as never })
  const show = vi.fn(async (_folder: unknown) => true), stay = vi.fn(async () => true)
  Object.assign(store, { goToAddedProject: show, reopenWorkspaceInPlace: stay })
  await mount(<AssistantProject />, store as never)
  await press(page()!, 'Don’t add')
  expect(show).not.toHaveBeenCalled()
  expect(calls).toEqual([['assistants/pageOpened', { id: 'page-1' }]])
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { ...asked, page: { ...asked.page!, show: true } as never } }) })
  await press(page()!, 'Add project')
  expect(show).toHaveBeenCalledWith(FOLDER)
  expect(stay).not.toHaveBeenCalled()
  expect(page()).toBeNull()
})

it('a folder question another window answered goes away here too', async () => {
  const { store, assistants } = desk(assistantProjectFixture(NOW))
  await mount(<AssistantProject />, store as never)
  expect(page()).not.toBeNull()
  await act(async () => { assistants.changed({ method: 'assistants/changed', params: { ...assistants.state, page: null } }) })
  expect(page()).toBeNull()
})

it('asks about the assistant before the folder it wants', async () => {
  const { store } = desk({ ...assistantAskFixture(NOW), page: assistantProjectFixture(NOW).page })
  await mount(<><AssistantAsk /><AssistantProject /></>, store as never)
  expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1)
  await press(page()!, 'Allow')
  expect(page()!.textContent).toContain('Add this folder as a project?')
})

/** The code the dialog offers, which is gone once it pairs nothing. */
const code = () => dialog()!.querySelector<HTMLInputElement>('input[readonly]')?.value
const link = (store: AppStore, over: Partial<PhoneLinkState>) =>
  store.phone.changed({ method: 'phone/changed', params: { ...store.phone.state, enabled: true, relay: 'connected', ...over } })

/** What the account service answered: that it makes codes for assistants, or nothing about it. */
const offered = (store: AppStore, says = true, reachable = true) => {
  const { assistants, ...rest } = accountWithAssistants
  const silent = { ...rest, desk: { ...rest.desk, reachable } }
  ;(store as unknown as ReturnType<typeof previewStore>).patch({ harnessDeskAccount: says ? { ...silent, assistants: assistants! } : silent })
}

it('offers to connect one through the account only while the account service says it can', async () => {
  const { store, assistants } = desk({ ...assistantsFixture(Date.now()), assistants: [] })
  link(store, {})
  const box = await settings(store)
  const section = () => box.querySelector('[data-search-section="assistants"]') ?? box
  const words = () => section().textContent!
  // Signed out, then signed in to a service that says nothing of it: no row, no greyed one, and no word about it.
  for (const says of [null, false] as const) {
    if (says !== null) await act(async () => { offered(store, says) })
    expect(row(box, 'Connect an assistant')).toBeUndefined()
    expect(button(box, 'Connect')).toBeUndefined()
    expect(words()).toContain('They use HarnessDesk for you, from this computer. Each asks you the first time.')
    expect(words()).not.toMatch(/through your (HarnessDesk )?account|not available/)
  }
  await act(async () => { offered(store) })
  expect(row(box, 'Connect an assistant').textContent).toContain(CONNECT_DESC)
  expect(words()).toContain('from this computer or through your account')
  // Gone again with what said it. One connected before is still listed, and still the person's to change and remove.
  await act(async () => { offered(store, false); assistants.changed({ method: 'assistants/changed', params: assistantsFixture(Date.now()) }) })
  expect(row(box, 'Connect an assistant')).toBeUndefined()
  expect(words()).toContain('from this computer or through your account')
  expect(button(box, 'Remove Example Assistant')).toBeDefined()
})

it('takes the code away when the account service no longer offers it', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  vi.spyOn(store.phone, 'pairing').mockResolvedValue({ id: 'code-1', kind: 'assistant', url: 'harnessdesk://pair?c=code-1', expiresAt: Date.now() + 600_000, addresses: [], away: true })
  link(store, {}); offered(store)
  const box = await settings(store)
  await press(box, 'Connect')
  expect(code()).toBe('harnessdesk://pair?c=code-1')
  await act(async () => { offered(store, false) })
  expect(dialog()).toBeNull()
  // Offered again, it waits for a press: a code nobody asked for a second time does not come back by itself.
  await act(async () => { offered(store) })
  expect(row(box, 'Connect an assistant')).toBeDefined()
  expect(dialog()).toBeNull()
})

it('takes the code away when Mobile or Reachable is turned off, which ends it, and never brings it back', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  let answer: ((made: PhonePairing) => void) | undefined
  const made = (id: string): PhonePairing => ({ id, kind: 'assistant', url: `harnessdesk://pair?c=${id}`, expiresAt: Date.now() + 600_000, addresses: [], away: true })
  vi.spyOn(store.phone, 'pairing').mockImplementation(() => new Promise(resolve => { answer = resolve }))
  link(store, {}); offered(store)
  const box = await settings(store)
  const off = [
    // Each switch is told off while the relay still says it is connected: it stops a moment after.
    [() => link(store, { enabled: false }), () => link(store, {}), CONNECT_NEEDS_MOBILE],
    [() => offered(store, true, false), () => offered(store), CONNECT_NEEDS_REACHABLE],
  ] as const
  for (const [turnOff, turnOn, why] of off) {
    await press(box, 'Connect'); await act(async () => answer!(made('code-1')))
    expect(code()).toBe('harnessdesk://pair?c=code-1')
    await act(async () => { turnOff() })
    expect(dialog()).toBeNull()
    expect(row(box, 'Connect an assistant').textContent).toContain(why)
    await act(async () => { turnOn() })
    expect(dialog()).toBeNull()
    // One asked for before the switch and made after it is as dead.
    await press(box, 'Connect')
    await act(async () => { turnOff() }); await act(async () => { turnOn() })
    await act(async () => answer!(made('code-2')))
    expect(dialog()).toBeNull()
    expect(button(row(box, 'Connect an assistant'), 'Connect')).toBeDefined()
  }
})

it('says beside the row why no code was made, and takes that away with the row', async () => {
  const { store } = desk({ ...assistantsFixture(Date.now()), assistants: [] })
  const why = 'Connecting an assistant through your account is not available yet.'
  vi.spyOn(store.phone, 'pairing').mockRejectedValue(new Error(why))
  link(store, {}); offered(store)
  const box = await settings(store)
  await press(box, 'Connect')
  expect(dialog()).toBeNull()
  expect(row(box, 'Connect an assistant').querySelector('[role="alert"]')!.textContent).toBe(why)
  await act(async () => { offered(store, false) })
  expect(box.textContent).not.toMatch(/through your (HarnessDesk )?account|not available/)
  await act(async () => { offered(store) })
  expect(box.querySelector('[role="alert"]')).toBeNull()
  expect(row(box, 'Connect an assistant').textContent).toContain(CONNECT_DESC)
})

it('asks about one that connects through the account in the words agreed for it, and offers it less', async () => {
  const { store, calls } = desk(assistantAccountAskFixture(NOW))
  await mount(<><AssistantAsk /><PhoneAsk /></>, store as never)
  // The link lists it as waiting too: it is this question, and no phone's beside it.
  await act(async () => { link(store, { pending: [{ id: 'ask-2', kind: 'assistant', name: 'Example Assistant', deviceId: 'd2e4f6a8b0c1', requestedAt: 1 }] }) })
  expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1)
  const ask = page()!
  expect(ask.textContent).toContain('An assistant that calls itself Example Assistant wants to connect through your HarnessDesk account. HarnessDesk can’t check that name. Allow it only if you are connecting it now.')
  expect(ask.textContent).toContain(ASSISTANT_PLACES.account.reads)
  expect(ask.textContent).toContain(ASSISTANT_PLACES.account.never)
  expect(ask.textContent).not.toMatch(/Match on both screens|Codex|Claude|Cursor|Gemini|ChatGPT/i)
  expect([...ask.querySelectorAll('[role="checkbox"]')]).toHaveLength(2)
  expect(tick(ask, 'Change settings')).toBeUndefined()
  expect(tick(ask, 'Read').getAttribute('aria-checked')).toBe('true')
  expect(tick(ask, 'Start work').getAttribute('aria-checked')).toBe('false')
  await act(async () => { tick(ask, 'Start work').click() })
  await press(ask, 'Allow')
  expect(calls).toEqual([['assistants/answer', { id: 'ask-2', allow: true, start: true, settings: false }]])
})

it('lists one from the account beside the others, with the ticks it can have and its own way back', async () => {
  const { store, calls } = desk(assistantsFixture(Date.now()))
  const box = await settings(store)
  expect(row(box, 'Example Assistant').textContent).toMatch(/Read.*Account.*Last used /)
  expect(row(box, 'example-client').textContent).not.toContain('Account')
  await press(box, 'Change what Example Assistant may do')
  expect(dialog()!.textContent).toContain(ASSISTANT_PLACES.account.reads)
  expect([...dialog()!.querySelectorAll('[role="checkbox"]')]).toHaveLength(2)
  await act(async () => { tick(dialog()!, 'Start work').click() })
  await press(dialog()!, 'Save')
  expect(calls).toEqual([['assistants/update', { id: 'a4', permission: 'start', allowed: true }]])
  await press(box, 'Remove Example Assistant')
  expect(page()!.textContent).toContain('needs a new pairing code to come back')
})

it('says what is missing before an assistant can connect through the account, and leads to it', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  const open = vi.fn()
  Object.assign(store, { openDestination: open })
  offered(store)
  const box = await settings(store)
  const connect = () => row(box, 'Connect an assistant')
  // It asks only for a switch that is off. Reachable on and no connection is the account's or the relay's doing.
  for (const [over, reachable, why] of [
    [{ enabled: false, relay: 'off' }, false, CONNECT_NEEDS_BOTH], [{ enabled: false, relay: 'off' }, true, CONNECT_NEEDS_MOBILE],
    [{ relay: 'off' }, false, CONNECT_NEEDS_REACHABLE], [{ relay: 'off' }, true, CONNECT_STOPPED], [{ relay: 'replaced' }, true, CONNECT_STOPPED],
  ] as const) {
    await act(async () => { offered(store, true, reachable); link(store, over) })
    expect(connect().textContent).toContain(why)
    expect(button(connect(), 'Connect')).toBeUndefined()
  }
  // The account offers no connection: the same words as the rows in Settings › Mobile, which the button leads to.
  await act(async () => { link(store, { relay: 'unavailable' }) })
  expect(connect().textContent).toContain('Your account offers no connection right now; turn Reachable from your phone off and on to ask again.')
  expect(connect().textContent).not.toContain(CONNECT_STOPPED)
  expect(button(connect(), 'Connect')).toBeUndefined()
  await press(connect(), 'Mobile settings')
  expect(open).toHaveBeenCalledWith({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })
  for (const relay of ['connecting', 'connected', 'unreachable'] as const) {
    await act(async () => { link(store, { relay }) })
    expect(connect().textContent).toContain(CONNECT_DESC)
  }
})

it('shows a code for an assistant until one uses it, and offers another once it is over', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  const made: unknown[] = []
  let refuse = false
  const pairing = vi.spyOn(store.phone, 'pairing').mockImplementation(async kind => {
    made.push(kind)
    if (refuse) throw new Error('Connecting an assistant through your account is not available yet.')
    return { id: `code-${made.length}`, kind: 'assistant', url: `harnessdesk://pair?c=code-${made.length}`, expiresAt: Date.now() + 600_000, addresses: [], away: true }
  })
  link(store, {}); offered(store)
  const box = await settings(store)
  await press(box, 'Connect')
  expect(made).toEqual(['assistant'])
  expect(code()).toBe('harnessdesk://pair?c=code-1')
  expect(dialog()!.textContent).toMatch(/Works once\. Expires in (10:00|9:59)\./)
  // Another page made a code since: this one pairs nothing, so it is not offered any more.
  await act(async () => { link(store, { replacedCodes: ['code-1'] }) })
  expect(dialog()!.textContent).toContain('A newer code replaced this one.')
  expect(code()).toBeUndefined()
  refuse = true
  await press(dialog()!, 'New code')
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain('is not available yet')
  refuse = false
  await press(dialog()!, 'New code')
  expect(code()).toBe('harnessdesk://pair?c=code-3')
  // Used: the question about the assistant takes this dialog's place.
  await act(async () => { link(store, { usedCodes: ['code-3'] }) })
  expect(dialog()).toBeNull()
  // A desk that lost its connection meanwhile shows no code either.
  await press(box, 'Connect')
  expect(dialog()).not.toBeNull()
  await act(async () => { link(store, { relay: 'off' }) })
  expect(dialog()).toBeNull()
  expect(pairing).toHaveBeenCalledTimes(4)
})

it('drops the code when its ten minutes are up', async () => {
  const { store } = desk(assistantsFixture(Date.now()))
  vi.spyOn(store.phone, 'pairing').mockResolvedValue({ id: 'code-1', kind: 'assistant', url: 'harnessdesk://pair?c=code-1', expiresAt: Date.now() + 600_000, addresses: [], away: true })
  link(store, {}); offered(store)
  const box = await settings(store)
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setInterval', 'clearInterval'] })
  clean.push(() => { vi.useRealTimers() })
  await press(box, 'Connect')
  await act(async () => { vi.advanceTimersByTime(601_000) })
  expect(dialog()!.textContent).toContain('This code expired.')
  expect(button(dialog()!, 'New code')).toBeDefined()
  expect(code()).toBeUndefined()
})

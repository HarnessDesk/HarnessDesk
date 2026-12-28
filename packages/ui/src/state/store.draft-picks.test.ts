/**
 * What a person picks for a new chat, while the agent's answers are still on
 * their way. Every answer here is given by hand, in the order the test names:
 * the picks were lost by answers arriving in an order nobody had tried.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type ConfigOption, type HostMethodName, type OptionValue } from '@harnessdesk/protocol'
import { AppStore, PICK_WAIT_MS } from './store'
import { draftIdOf } from './snapshot'

const AGENT = runtimeId('test-agent')
const REPO = { path: '/project-a', name: 'project-a', lastOpenedAt: 0 }
const OTHER = { path: '/project-b', name: 'project-b', lastOpenedAt: 0, git: { branch: 'main', sha: 'abc' } }

afterEach(() => { vi.useRealTimers(); sessionStorage.clear(); localStorage.clear() })

const LEVELS: Readonly<Record<string, readonly string[]>> = { large: ['default', 'medium', 'high', 'max'], small: ['default', 'medium', 'high'] }
const NAMES: Readonly<Record<string, string>> = { large: 'Large', small: 'Small', default: 'Default', medium: 'Medium', high: 'High', max: 'Max' }

/** The agent's own list with these values applied: an effort the model lacks is dropped, as adapters do. */
const listed = (values: Readonly<Record<string, OptionValue>> = {}): ConfigOption[] => {
  const model = String(values['model'] ?? 'large'), levels = LEVELS[model]!
  const effort = levels.includes(String(values['effort'])) ? String(values['effort']) : 'default'
  const choices = (all: readonly string[]) => all.map((value) => ({ value, label: NAMES[value]! }))
  return [
    { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: model, recommendedValue: 'large', choices: choices(['large', 'small']) },
    { id: 'effort', label: 'Effort', category: 'thought_level', type: 'select', currentValue: effort, recommendedValue: 'default', choices: choices(levels) },
  ]
}

interface Ask {
  readonly params: { readonly cwd?: string; readonly values?: Readonly<Record<string, OptionValue>> }
  /** Answers as the agent would, or with the list given. */
  answer(options?: readonly ConfigOption[]): void
  refuse(message: string): void
}

const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() }

const rig = async (saved: Readonly<Record<string, OptionValue>> = {}) => {
  const store = new AppStore('ws://localhost:0/')
  const waiting: Ask[] = []
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const saves: (() => void)[] = []
  /** Methods answered by hand, by name. */
  const held = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }[]>()
  let holdSaves = false
  let preferences: Record<string, unknown> = { draftValues: { [AGENT]: saved } }
  vi.spyOn(store.transport, 'request').mockImplementation(((method: HostMethodName, params: Record<string, unknown>) => {
    calls.push({ method, params })
    const hands = held.get(method)
    if (hands) return new Promise((resolve, reject) => { hands.push({ resolve, reject }) })
    if (method === 'workspace/open') return Promise.resolve(params['path'] === OTHER.path ? OTHER : { ...REPO, git: null })
    if (method === 'workspace/recent') return Promise.resolve([REPO, OTHER])
    if (method === 'runtime/sessionDefaults') {
      return new Promise((resolve, reject) => {
        const one: Ask = { params, answer: (options) => resolve(options ?? listed(params['values'] as never)), refuse: (message) => reject(new Error(message)) }
        waiting.push(one)
      })
    }
    if (method === 'app/state/get') return Promise.resolve(preferences)
    if (method === 'app/state/set') {
      preferences = { ...preferences, ...params['patch'] as Record<string, unknown> }
      return holdSaves ? new Promise<void>((resolve) => { saves.push(resolve) }) : Promise.resolve({})
    }
    if (method === 'session/create') return Promise.resolve({ runtime: AGENT, id: sessionId('new'), cwd: REPO.path, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 })
    if (method === 'turn/queue') return Promise.resolve({ queuedId: null, sent: true })
    if (method === 'worktree/list') return Promise.resolve([])
    if (method === 'session/startRecovery/send') return Promise.resolve({ outcome: 'accepted', session: sessionKey(AGENT, sessionId('new')) })
    return Promise.resolve(null)
  }) as never)
  await store.loadPreferences()
  Object.assign(store.getSnapshot(), { activeRuntime: AGENT, workspace: { ...REPO, git: null }, workspaces: [REPO], draftValues: saved,
    runtimes: [{ id: AGENT, presentation: { name: 'Test Agent' }, capabilities: {} }], models: [] })
  /** The oldest question not answered yet. */
  const next = async (): Promise<Ask> => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))
    return waiting.shift()!
  }
  /** Answers everything asked from here on, until nothing more is asked. */
  const answerAll = async (): Promise<void> => { for (await settle(); waiting.length > 0; await settle()) waiting.shift()!.answer() }
  const shown = () => {
    const value = (id: string) => store.getSnapshot().draftOptions?.find((one) => one.id === id)?.currentValue
    return `${String(value('model'))} ${String(value('effort'))}`
  }
  const created = () => calls.filter((one) => one.method === 'session/create').map((one) => (one.params['options'] as { options?: unknown }).options)
  const notices = () => store.getSnapshot().notices.map((one) => one.message)
  const notify = (value: unknown) => (store.transport as unknown as { handlers: { onNotification(value: unknown): void } }).handlers.onNotification(value)
  const load = async () => { const reading = store.loadDraftOptions(); await answerAll(); await reading }
  const save = { hold: () => { holdSaves = true }, release: () => { holdSaves = false; for (const one of saves.splice(0)) one() }, held: () => saves.length }
  const hold = (method: HostMethodName) => { const hands: { resolve(value: unknown): void; reject(error: Error): void }[] = []; held.set(method, hands); return hands }
  const asked = (method: HostMethodName) => calls.filter((one) => one.method === method).map((one) => one.params)
  const draft = () => draftIdOf(store.getSnapshot())
  return { store, waiting, save, next, answerAll, shown, created, notices, notify, load, hold, asked, draft, preferences: () => preferences }
}

const WORDS = [{ type: 'text', text: 'Fix the parser' }] as const
const MADE = { runtime: AGENT, id: sessionId('new'), cwd: REPO.path, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }

it('keeps a pick on its control when a read asked for before it answers after it', async () => {
  const { store, next, answerAll, shown, load } = await rig()
  await load()
  const reading = store.loadDraftOptions()
  const older = await next()
  const picked = store.setOption('model', 'small')
  expect(shown()).toBe('small default')
  older.answer()
  await reading
  expect(shown(), 'the older read ended while the pick was still being taken').toBe('small default')
  await answerAll()
  await picked
  expect(shown()).toBe('small default')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small' })
})

it('keeps a pick when the read asked for before it fails after it, and says nothing of that read', async () => {
  const { store, next, answerAll, shown, load, notices } = await rig()
  await load()
  const reading = store.loadDraftOptions()
  const older = await next()
  const picked = store.setOption('model', 'small')
  older.refuse('The read took too long.')
  await settle()
  // The first read is asked twice before it gives up.
  await answerAll()
  await Promise.all([reading, picked])
  expect(shown()).toBe('small default')
  expect(notices()).toEqual([])
})

it('keeps a pick made while the read before it is still being saved', async () => {
  const { store, next, answerAll, shown, save } = await rig({ model: 'small', effort: 'max' })
  save.hold()
  const reading = store.loadDraftOptions()
  // The saved effort has gone, so the read has something to save.
  for (await settle(); save.held() === 0; await settle()) (await next()).answer()
  const picked = store.setOption('effort', 'high')
  expect(shown()).toBe('small high')
  save.release()
  await reading
  expect(shown()).toBe('small high')
  await answerAll()
  await picked
  expect(shown()).toBe('small high')
})

it.each(['oldest first', 'newest first'] as const)('keeps a model and the effort picked right after it, answered %s', async (order) => {
  const { store, waiting, shown, load, preferences, created, answerAll } = await rig()
  await load()
  const model = store.setOption('model', 'small'), effort = store.setOption('effort', 'high')
  expect(shown()).toBe('small high')
  for (await settle(); waiting.length > 0; await settle()) {
    (order === 'oldest first' ? waiting.shift() : waiting.pop())!.answer()
    await settle()
    expect(shown()).toBe('small high')
  }
  await Promise.all([model, effort])
  expect(shown()).toBe('small high')
  expect(preferences()).toMatchObject({ draftValues: { [AGENT]: { model: 'small', effort: 'high' } } })
  const starting = store.newSession({ runtime: AGENT, cwd: REPO.path })
  await answerAll()
  await starting
  expect(created()).toEqual([{ model: 'small', effort: 'high' }])
})

it('judges the effort against the model picked before it, and takes it back with one sentence', async () => {
  const { store, shown, load, notices, answerAll } = await rig({ model: 'large', effort: 'high' })
  await load()
  const picks = [store.setOption('model', 'small'), store.setOption('effort', 'max')]
  await answerAll()
  await Promise.all(picks)
  expect(shown()).toBe('small high')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small', effort: 'high' })
  expect(notices()).toEqual(["Couldn't set Effort to Max: Small does not offer it."])
  expect(store.getSnapshot().staleDraftDefaults[AGENT] ?? []).toEqual([])
})

it('takes back a pick the agent refuses, to what was there before it, with one sentence', async () => {
  const { store, next, shown, load, notices, answerAll } = await rig({ model: 'large', effort: 'high' })
  await load()
  const picked = store.setOption('model', 'small')
  expect(shown()).toBe('small high')
  ;(await next()).refuse('Your plan does not include it.')
  await settle()
  expect(shown()).toBe('large high')
  await answerAll()
  await picked
  expect(shown()).toBe('large high')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'large', effort: 'high' })
  expect(notices()).toEqual(["Couldn't set Model to Small: Your plan does not include it."])
})

it('says so when the agent answers with another value than the one picked', async () => {
  const { store, next, shown, load, notices, answerAll } = await rig({ effort: 'medium' })
  await load()
  const picked = store.setOption('effort', 'high')
  ;(await next()).answer(listed({ effort: 'medium' }))
  // Its recommendations are applied to the same question.
  ;(await next()).answer(listed({ effort: 'medium' }))
  await answerAll()
  await picked
  expect(shown()).toBe('large medium')
  expect(store.getSnapshot().draftValues).toEqual({ effort: 'medium' })
  expect(notices()).toEqual(["Couldn't set Effort to High: it stays on Medium."])
})

it('keeps only the last of two picks of one control, and says nothing of the first', async () => {
  const { store, next, shown, load, notices, answerAll } = await rig()
  await load()
  const picks = [store.setOption('effort', 'medium'), store.setOption('effort', 'high')]
  ;(await next()).refuse('Not now.')
  await answerAll()
  await Promise.all(picks)
  expect(shown()).toBe('large high')
  expect(store.getSnapshot().draftValues).toEqual({ effort: 'high' })
  expect(notices()).toEqual([])
})

it('waits with Send for the picks on their way, and starts on what the button says', async () => {
  const { store, load, shown, created, answerAll } = await rig()
  await load()
  store.startDraftIn(null)
  void store.setOption('model', 'small')
  void store.setOption('effort', 'high')
  const sent = store.queue([{ type: 'text', text: 'Fix the parser' }])
  await settle()
  expect(created()).toEqual([])
  const said = shown()
  await answerAll()
  expect(await sent).toBe(true)
  expect(said).toBe('small high')
  expect(created()).toEqual([{ model: 'small', effort: 'high' }])
})

it('does not send when a pick on its way is refused, and says why once', async () => {
  const { store, next, load, shown, created, notices, answerAll } = await rig({ model: 'large' })
  await load()
  store.startDraftIn(null)
  void store.setOption('model', 'small')
  const sent = store.queue([{ type: 'text', text: 'Fix the parser' }])
  await settle()
  ;(await next()).refuse('Your plan does not include it.')
  await answerAll()
  expect(await sent, 'the composer keeps the words').toBe(false)
  expect(created()).toEqual([])
  expect(shown()).toBe('large default')
  expect(notices()).toEqual(["Your message was not sent. Couldn't set Model to Small: Your plan does not include it."])
  // Pressed again it starts on what the button says now.
  const again = store.queue([{ type: 'text', text: 'Fix the parser' }])
  await answerAll()
  expect(await again).toBe(true)
  expect(created()).toEqual([{ model: 'large', effort: 'default' }])
})

it('does not send on another value when the start\u2019s folder no longer offers the one shown', async () => {
  const { store, next, load, created, notices, answerAll } = await rig({ model: 'small', effort: 'high' })
  await load()
  store.startDraftIn(null)
  const sent = store.queue([{ type: 'text', text: 'Fix the parser' }])
  // The start's own read: the model has gone since the button was drawn.
  const without = listed().map((one) => one.id === 'model' ? { ...one, choices: [{ value: 'large', label: 'Large' }] } as ConfigOption : one)
  let answered = false
  void sent.then(() => { answered = true })
  while (!answered) { await settle(); if (!answered) (await next()).answer(without) }
  await answerAll()
  expect(await sent).toBe(false)
  expect(created()).toEqual([])
  expect(notices()).toEqual(["Your message was not sent. Couldn't set Model to Small: the agent does not offer it."])
})

it('keeps a pick over defaults another window or program saves while it is on its way', async () => {
  const { store, next, load, shown, notify, answerAll } = await rig()
  await load()
  const picked = store.setOption('model', 'small')
  const older = await next()
  notify({ method: 'runtime/defaultsChanged', params: { runtime: AGENT, values: { model: 'large', effort: 'high' } } })
  expect(shown()).toMatch(/^small /)
  older.answer()
  await answerAll()
  await picked
  expect(shown()).toBe('small high')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small', effort: 'high' })
})

it('asks again for the new folder when the folder changes under a pick', async () => {
  const { store, next, load, shown, answerAll } = await rig()
  await load()
  const picked = store.setOption('model', 'small')
  const older = await next()
  expect(older.params.cwd).toBe(REPO.path)
  store.clearDraftFolder()
  expect(shown()).toBe('small default')
  older.answer()
  const asked = await next()
  expect(asked.params).toMatchObject({ values: { model: 'small' } })
  expect(asked.params.cwd).toBeUndefined()
  asked.answer()
  await answerAll()
  await picked
  expect(shown()).toBe('small default')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small' })
})

it('shows a pick made while the agent sleeps, and takes it back when the woken agent refuses it', async () => {
  const { store, next, waiting, answerAll, shown, notices } = await rig()
  Object.assign(store.getSnapshot(), { models: [{ id: 'large', displayName: 'Large' }, { id: 'small', displayName: 'Small' }] })
  expect(store.getSnapshot().draftOptions).toBeNull()
  const picked = store.setOption('model', 'small')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small' })
  // Woken by the pick, the agent turns ready and the desk reads its controls.
  const reading = store.loadDraftOptions()
  await settle()
  expect(waiting).toHaveLength(1)
  ;(await next()).answer()
  await answerAll()
  await Promise.all([picked, reading])
  expect(shown()).toBe('small default')
  // Asleep again, with nothing listed.
  Object.assign(store.getSnapshot(), { draftOptions: null })
  const refused = store.setOption('model', 'large')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'large' })
  ;(await next()).refuse('It did not start.')
  await settle()
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small' })
  await answerAll()
  await refused
  expect(notices()).toEqual(["Couldn't set Model to Large: It did not start."])
})

it('shows a pick on its way again when the person switches agents and comes back', async () => {
  const { store, next, load, shown, answerAll } = await rig()
  await load()
  const picked = store.setOption('model', 'small')
  const older = await next()
  const other = runtimeId('other-agent')
  void store.selectRuntime(other, { remember: false })
  expect(store.getSnapshot().draftValues).toEqual({})
  void store.selectRuntime(AGENT, { remember: false })
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small' })
  older.answer()
  await answerAll()
  await picked
  expect(store.getSnapshot().draftValues).toEqual({ model: 'small' })
  expect(shown()).toBe('small default')
})

/* From the press of Send until the agent has the message. */

it.each(['another project', 'another worktree', 'another agent'] as const)('starts where it stood when Send was pressed, though %s is chosen while it waits', async (moved) => {
  const { store, load, answerAll, asked, created } = await rig()
  await load()
  store.startDraftIn({ kind: 'existing', path: '/project-a-tree', branch: 'fix' })
  void store.setOption('model', 'small')
  const sent = store.queue(WORDS)
  await settle()
  if (moved === 'another project') await store.openWorkspace(OTHER.path)
  else if (moved === 'another worktree') store.startDraftIn({ kind: 'existing', path: '/project-a-other', branch: 'other' })
  else void store.selectRuntime(runtimeId('other-agent'), { remember: false })
  await answerAll()
  expect(await sent).toBe(true)
  expect(asked('session/create')).toMatchObject([{ runtime: AGENT, options: { cwd: '/project-a-tree' } }])
  expect(created()).toMatchObject([{ model: 'small' }])
})

it('starts where it stood when the folder\u2019s Git state is still being read as the person leaves', async () => {
  const { store, load, answerAll, asked, hold } = await rig()
  await load()
  const git = hold('git/status')
  const sent = store.queue(WORDS)
  await vi.waitFor(() => expect(git).toHaveLength(1))
  await store.openWorkspace(OTHER.path)
  for (const one of git) one.resolve(null)
  await answerAll()
  expect(await sent).toBe(true)
  expect(asked('session/create')).toMatchObject([{ options: { cwd: REPO.path } }])
})

it('starts on what the button said at Send, not on a pick made for the next chat meanwhile', async () => {
  const { store, load, answerAll, created, hold } = await rig({ model: 'small', effort: 'high' })
  await load()
  store.startDraftIn(null)
  const made = hold('session/create')
  const sent = store.queue(WORDS)
  await settle()
  store.newDraft()
  void store.setOption('model', 'large')
  await answerAll()
  await vi.waitFor(() => expect(made).toHaveLength(1))
  made[0]!.resolve(MADE)
  await answerAll()
  expect(await sent).toBe(true)
  expect(created()).toEqual([{ model: 'small', effort: 'high' }])
})

it('lets the newest pick through when an older one is never answered', async () => {
  const { store, next, load, shown, answerAll, created } = await rig()
  await load()
  store.startDraftIn(null)
  void store.setOption('model', 'small')
  await next()
  void store.setOption('effort', 'high')
  const sent = store.queue(WORDS)
  await answerAll()
  expect(shown()).toBe('small high')
  expect(await sent).toBe(true)
  expect(created()).toEqual([{ model: 'small', effort: 'high' }])
})

it('ends the wait for an agent that never answers, and does not send', async () => {
  const { store, load, created, notices, shown } = await rig()
  await load()
  store.startDraftIn(null)
  vi.useFakeTimers()
  void store.setOption('model', 'small')
  const sent = store.queue(WORDS)
  await vi.advanceTimersByTimeAsync(PICK_WAIT_MS)
  expect(await sent).toBe(false)
  expect(created()).toEqual([])
  expect(shown()).toBe('large default')
  expect(notices()).toEqual(["Your message was not sent. Couldn't set Model to Small: The agent did not answer."])
  expect(store.getSnapshot().draftsStarting.size).toBe(0)
})

it('stops a start that waits, says nothing, and never sends it later', async () => {
  const { store, load, created, notices, answerAll, draft } = await rig()
  await load()
  store.startDraftIn(null)
  void store.setOption('model', 'small')
  const sent = store.queue(WORDS)
  await settle()
  store.stopStart(draft())
  expect(await sent).toBe(false)
  expect(store.getSnapshot().draftsStarting.size).toBe(0)
  await answerAll()
  expect(created()).toEqual([])
  expect(notices()).toEqual([])
  expect(store.getSnapshot().draftValues, 'the pick itself still stands').toEqual({ model: 'small' })
})

it('takes away a conversation that arrives after its start was stopped', async () => {
  const { store, load, answerAll, hold, asked, draft } = await rig()
  await load()
  store.startDraftIn(null)
  const made = hold('session/create')
  const sent = store.queue(WORDS)
  await answerAll()
  await vi.waitFor(() => expect(made).toHaveLength(1))
  store.stopStart(draft())
  expect(await sent).toBe(false)
  made[0]!.resolve(MADE)
  await settle()
  expect(asked('session/remove')).toEqual([{ runtime: AGENT, sessionId: 'new', removed: true }])
  expect(asked('turn/queue')).toEqual([])
  expect(store.getSnapshot().activeSessionKey).toBeNull()
})

it('keeps the words, the attachments and the choices through a reload until the agent has them', async () => {
  const { store, load, answerAll, hold } = await rig()
  await load()
  store.startDraftIn(null)
  const input = [...WORDS, { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Pasted image' }] as const
  const taken = hold('turn/queue')
  void store.setOption('model', 'small')
  const sent = store.queue(input)
  await settle()
  expect(store.getSnapshot().failedStarts, 'nothing has failed in this window').toEqual([])
  const kept = { ...sessionStorage }
  const reloaded = () => new AppStore('ws://localhost:0/').getSnapshot().failedStarts
  expect(reloaded()).toMatchObject([{ text: 'Fix the parser', input, runtime: AGENT, place: { cwd: REPO.path }, values: { model: 'small' } }])
  // This window did not reload: put back what the reading took.
  localStorage.clear()
  for (const [key, value] of Object.entries(kept)) sessionStorage.setItem(key, value as string)
  await answerAll()
  await vi.waitFor(() => expect(taken).toHaveLength(1))
  const after = { ...sessionStorage }
  expect(reloaded()).toMatchObject([{ input, session: sessionKey(AGENT, sessionId('new')), delivery: 'unconfirmed' }])
  localStorage.clear()
  for (const [key, value] of Object.entries(after)) sessionStorage.setItem(key, value as string)
  taken[0]!.resolve({ queuedId: null, sent: true })
  expect(await sent).toBe(true)
  expect(reloaded()).toEqual([])
})

it('goes back to the last pick the agent took, not past it', async () => {
  const { store, load, shown, notices, waiting } = await rig()
  await load()
  const picks = [store.setOption('effort', 'high'), store.setOption('effort', 'medium'), store.setOption('effort', 'max')]
  for (await settle(); waiting.length > 0; await settle()) {
    const one = waiting.shift()!
    if (one.params.values?.['effort'] === 'max') one.refuse('Your plan does not include it.')
    else one.answer()
  }
  await Promise.all(picks)
  expect(shown()).toBe('large medium')
  expect(store.getSnapshot().draftValues).toEqual({ effort: 'medium' })
  expect(notices()).toEqual(["Couldn't set Effort to Max: Your plan does not include it."])
})

it('names every pick that was refused while Send waited', async () => {
  const { store, load, created, notices, waiting } = await rig()
  await load()
  store.startDraftIn(null)
  void store.setOption('model', 'small')
  void store.setOption('effort', 'high')
  const sent = store.queue(WORDS)
  for (await settle(); waiting.length > 0; await settle()) {
    const one = waiting.shift()!, values = one.params.values ?? {}
    if (values['model'] === 'small') one.refuse('Your plan does not include Small.')
    else if (values['effort'] === 'high') one.refuse('High is switched off.')
    else one.answer()
  }
  expect(await sent).toBe(false)
  expect(created()).toEqual([])
  expect(notices()).toEqual(["Your message was not sent. Couldn't set Model to Small: Your plan does not include Small. Couldn't set Effort to High: High is switched off."])
})

it('takes no pick for a chat whose message is on its way, and says so', async () => {
  const { store, load, shown, created, notices, answerAll } = await rig()
  await load()
  store.startDraftIn(null)
  void store.setOption('model', 'small')
  const sent = store.queue(WORDS)
  await settle()
  await store.setOption('effort', 'high')
  expect(shown()).toBe('small default')
  expect(notices()).toEqual(['This chat is starting. Its settings can be changed once it is open.'])
  await answerAll()
  expect(await sent).toBe(true)
  expect(created()).toEqual([{ model: 'small', effort: 'default' }])
})

it('keeps a saved effort for the model that has it, and says what the other one lacks', async () => {
  const { store, load, shown, notices, answerAll, preferences } = await rig({ model: 'large', effort: 'max' })
  await load()
  const picked = store.setOption('model', 'small')
  await answerAll()
  await picked
  expect(shown()).toBe('small default')
  expect(notices()).toEqual(['Small does not offer Max, so Effort is on Default. Large keeps Max.'])
  expect(store.getSnapshot().staleDraftDefaults[AGENT] ?? []).toEqual([])
  expect(preferences()).toMatchObject({ draftValues: { [AGENT]: { model: 'small' } }, draftModelValues: { [AGENT]: { large: { effort: 'max' } } } })
  // The other model's own choice is kept the same way.
  const high = store.setOption('effort', 'high')
  await answerAll()
  await high
  const back = store.setOption('model', 'large')
  await answerAll()
  await back
  expect(shown()).toBe('large max')
  expect(store.getSnapshot().draftValues).toEqual({ model: 'large', effort: 'max' })
  const again = store.setOption('model', 'small')
  await answerAll()
  await again
  expect(shown()).toBe('small high')
})

it('judges a pick for the next chat in that chat\u2019s folder, not in the folder of the message still waiting', async () => {
  const { store, load, answerAll, waiting } = await rig()
  await load()
  store.startDraftIn(null)
  void store.setOption('effort', 'medium')
  const sent = store.queue(WORDS)
  await settle()
  await store.openWorkspace(OTHER.path)
  waiting.length = 0
  void store.setOption('effort', 'high')
  await settle()
  expect(waiting.filter((one) => one.params.values?.['effort'] === 'high').map((one) => one.params.cwd)).toEqual([OTHER.path])
  await answerAll()
  expect(await sent).toBe(true)
})

it('uses the worktree a stopped start was still making when Send is pressed again', async () => {
  const { store, load, answerAll, hold, asked, draft } = await rig()
  await load()
  await store.armWorktree(REPO.path, 'parser fix')
  const trees = hold('worktree/create')
  const first = store.queue(WORDS)
  await vi.waitFor(() => expect(trees).toHaveLength(1))
  store.stopStart(draft())
  expect(await first).toBe(false)
  const second = store.queue(WORDS)
  await settle()
  expect(trees, 'the same worktree is not asked for twice').toHaveLength(1)
  trees[0]!.resolve({ path: '/trees/parser-fix', branch: 'parser-fix', head: 'abc', isMain: false, managed: true })
  await answerAll()
  expect(await second).toBe(true)
  expect(asked('session/create')).toMatchObject([{ options: { cwd: '/trees/parser-fix' } }])
})

it('tries a message again from the Inbox on what its button said, whatever is picked since', async () => {
  const { store, load, answerAll, hold, created } = await rig({ model: 'small', effort: 'high' })
  await load()
  store.startDraftIn(null)
  const made = hold('session/create')
  const sent = store.queue(WORDS)
  await answerAll()
  await vi.waitFor(() => expect(made).toHaveLength(1))
  store.newDraft()
  made[0]!.reject(new Error('The agent could not start.'))
  expect(await sent).toBe(false)
  void store.setOption('model', 'large')
  await answerAll()
  const again = store.retryFailedStart(store.getSnapshot().failedStarts[0]!.id)
  await answerAll()
  await vi.waitFor(() => expect(made).toHaveLength(2))
  made[1]!.resolve(MADE)
  await again
  expect(created()).toEqual([{ model: 'small', effort: 'high' }, { model: 'small', effort: 'high' }])
})

it('never gives two chats that both start the same worktree', async () => {
  const { store, load, hold } = await rig()
  await load()
  const trees = hold('worktree/create')
  void store.newSession({ runtime: AGENT, cwd: REPO.path, worktree: 'parser fix' })
  void store.newSession({ runtime: AGENT, cwd: REPO.path, worktree: 'parser fix' })
  await settle()
  expect(trees).toHaveLength(2)
})

/**
 * Every wait of a start, against everything that can end one. The waits are
 * not listed here: a plain start is run once, and each question it asks the
 * host becomes a case. A wait somebody adds later is covered as it is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type ConfigOption, type HostMethodName, type OptionValue } from '@harnessdesk/protocol'
import { AppStore } from './store'
import { draftIdOf } from './snapshot'

const AGENT = runtimeId('test-agent')
const REPO = '/project-a', OTHER = '/project-b'
const GIT = { branch: 'main', headSha: 'abc', files: [] }
const WORDS = [{ type: 'text', text: 'Fix the parser' }, { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Parser output' }] as const

const LEVELS: Readonly<Record<string, readonly string[]>> = { large: ['default', 'high', 'max'], small: ['default', 'high'] }
const NAMES: Readonly<Record<string, string>> = { large: 'Large', small: 'Small', default: 'Default', high: 'High', max: 'Max' }
const listed = (values: Readonly<Record<string, OptionValue>> = {}): ConfigOption[] => {
  const model = String(values['model'] ?? 'large'), levels = LEVELS[model]!
  const choices = (all: readonly string[]) => all.map((value) => ({ value, label: NAMES[value]! }))
  return [
    { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: model, choices: choices(['large', 'small']) },
    { id: 'effort', label: 'Effort', category: 'thought_level', type: 'select', currentValue: levels.includes(String(values['effort'])) ? String(values['effort']) : 'default', choices: choices(levels) },
  ]
}

type Params = Record<string, unknown> & { options?: { cwd?: string; options?: unknown }; values?: Record<string, OptionValue> }
interface Call { readonly method: string; readonly params: Params; answered?: unknown }
interface Held { readonly call: Call; answer(): void; refuse(message: string): void }

/** A desk that keeps what it makes, and holds the one question it is told to. */
class Desk {
  readonly calls: Call[] = []
  hold: ((call: Call, at: number) => boolean) | null = null
  readonly held: Held[] = []
  saved: Record<string, OptionValue> = {}
  readonly trees: string[]
  readonly chats: { id: string; cwd: string }[]
  constructor(before?: Desk) { this.trees = before?.trees ?? []; this.chats = before?.chats ?? [] }

  #answer(method: string, params: Params): unknown {
    switch (method) {
      case 'app/state/get': return { draftValues: { [AGENT]: this.saved } }
      case 'runtime/sessionDefaults': return listed(params.values)
      case 'git/status': return params['root'] === REPO ? GIT : null
      case 'workspace/open': return { path: params['path'], name: String(params['path']).split('/').at(-1), lastOpenedAt: 0, git: null }
      case 'workspace/recent': return [REPO, OTHER].map((path) => ({ path, name: path.slice(1), lastOpenedAt: 0 }))
      case 'worktree/list': case 'session/startRecovery/list': return []
      case 'worktree/create': {
        const path = `/trees/${String(params['name'])}-${this.trees.length + 1}`
        this.trees.push(path)
        return { path, branch: path.slice(7), head: 'abc', isMain: false, managed: true }
      }
      case 'session/create': {
        const chat = { id: `chat-${this.chats.length + 1}`, cwd: params.options?.cwd ?? '/chats/new' }
        this.chats.push(chat)
        return { runtime: AGENT, id: sessionId(chat.id), cwd: chat.cwd, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
      }
      case 'session/remove': return { undoUntil: null }
      case 'turn/queue': return { queuedId: null, sent: true }
      case 'session/startRecovery/send': return { outcome: 'accepted', session: sessionKey(AGENT, sessionId(String(params['sessionId']))) }
      default: return null
    }
  }

  request = (method: HostMethodName, params: Params): Promise<unknown> => {
    const call: Call = { method, params }
    const at = this.calls.push(call) - 1
    const answer = (): unknown => call.answered = this.#answer(method, params)
    if (!this.hold?.(call, at)) return Promise.resolve().then(answer)
    return new Promise((resolve, reject) => { this.held.push({ call, answer: () => resolve(answer()), refuse: (message) => reject(new Error(message)) }) })
  }

  asked(method: string): Params[] { return this.calls.filter((one) => one.method === method).map((one) => one.params) }
  made(method: string): Call[] { return this.calls.filter((one) => one.method === method && one.answered !== undefined) }
}

/** Long enough for every answer that is not held, a frame included. */
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn++) await new Promise((done) => setTimeout(done, 0)) }

const open = (desk: Desk): AppStore => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation(desk.request as never)
  return store
}

const page = async (saved: Record<string, OptionValue> = {}, place?: 'armed' | 'existing' | 'test') => {
  const desk = new Desk()
  desk.saved = saved
  const store = open(desk)
  await store.loadPreferences()
  Object.assign(store.getSnapshot(), { activeRuntime: AGENT, runtimes: [{ id: AGENT, presentation: { name: 'Test Agent' }, capabilities: {} }], models: [] })
  await store.openWorkspace(REPO)
  await store.loadDraftOptions()
  await settle()
  if (place === 'armed') await store.armWorktree(REPO, 'parser fix', 'release')
  if (place === 'existing') store.startDraftIn({ kind: 'existing', path: '/trees/mine', branch: 'mine' })
  if (place === 'test') store.startDraftIn({ kind: 'test', root: REPO, commit: 'c0ffee' })
  await settle()
  desk.calls.length = 0
  const send = () => { void store.setOption('model', 'small'); return store.queue(WORDS) }
  return { desk, store, send, draft: () => draftIdOf(store.getSnapshot()), chosen: store.getSnapshot().draftPlace }
}

afterEach(() => { sessionStorage.clear(); localStorage.clear(); vi.restoreAllMocks() })

const plain = await page()
expect(await plain.send()).toBe(true)
// What is asked once the message has gone is nobody's wait.
const WAITS = plain.desk.calls.map((call, at) => [`${at + 1}. ${call.method}`, at] as const)
sessionStorage.clear(); localStorage.clear()

it('asks what a start is known to ask, so that the cases below are its waits', () => {
  expect(WAITS.map(([name]) => name.replace(/^\d+\. /, ''))).toEqual(expect.arrayContaining(
    ['runtime/sessionDefaults', 'git/status', 'worktree/create', 'session/create', 'workspace/open', 'workspace/recent', 'turn/queue']))
})

/** The start, held at its nth question. `through` when that is not one it waits for. */
const heldAt = async (at: number) => {
  const one = await page()
  one.desk.hold = (_call, now) => now === at
  let through: boolean | null = null
  const sent = one.send().then((value) => through = value)
  await settle()
  expect(one.desk.held, 'the question is asked in every run').toHaveLength(1)
  return { ...one, sent, held: one.desk.held[0]!, through: () => through }
}

describe.each(WAITS)('held at %s', (_name, at) => {
  it('Stop leaves the page as it was, takes away what was made, and frees Send', async () => {
    const { desk, store, sent, held, through, draft, chosen, send } = await heldAt(at)
    const id = draft()
    const handedOver = desk.asked('turn/queue').length > 0
    store.stopStart(id)
    if (through() || handedOver) {
      held.answer()
      expect(await sent).toBe(true)
      expect(desk.asked('turn/queue')).toHaveLength(1)
      return
    }
    expect(await sent).toBe(false)
    const asBefore = () => {
      expect(store.getSnapshot()).toMatchObject({ activeSessionKey: null, workspace: { path: REPO }, draftPlace: chosen, failedStarts: [], notices: [] })
      expect(draft()).toBe(id)
      expect(store.getSnapshot().draftsStarting.size).toBe(0)
    }
    asBefore()
    held.answer()
    await settle()
    asBefore()
    expect(desk.asked('session/remove')).toEqual(desk.chats.map((chat) => ({ runtime: AGENT, sessionId: chat.id, removed: true, unsent: true })))
    expect(desk.asked('worktree/remove')).toEqual(desk.trees.map((path) => ({ path })))
    expect(desk.asked('turn/queue')).toEqual([])
    expect([...store.getSnapshot().sessions.keys()]).toEqual([])
    const gone = [...desk.trees]
    expect(await send()).toBe(true)
    await settle()
    const chat = desk.chats.at(-1)!
    expect(gone).not.toContain(chat.cwd)
    expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId(chat.id)))
    expect(desk.asked('turn/queue').map((one) => one['sessionId'])).toEqual([chat.id])
  })

  it('a reload keeps the message with its whole choice, and Retry goes on with what was made', async () => {
    const { desk, through } = await heldAt(at)
    if (through()) return
    const again = new Desk(desk), after = open(again)
    const [kept, ...more] = after.getSnapshot().failedStarts
    expect(more).toEqual([])
    expect(kept).toMatchObject({ text: 'Fix the parser', input: WORDS, runtime: AGENT, values: { model: 'small' } })
    if (desk.asked('turn/queue').length > 0) {
      expect(kept).toMatchObject({ delivery: 'unconfirmed', session: sessionKey(AGENT, sessionId('chat-1')) })
      return
    }
    await after.retryFailedStart(kept!.id)
    await settle()
    expect(again.asked('session/startRecovery/send')).toHaveLength(1)
    const chat = desk.chats.find((one) => one.id === again.asked('session/startRecovery/send')[0]!['sessionId'])!
    expect(chat.cwd, 'never the person\u2019s own checkout').toMatch(/^\/trees\//)
    // Whatever this window had been told of is not made a second time.
    expect(again.asked('worktree/create')).toHaveLength(desk.made('worktree/create').length > 0 ? 0 : 1)
    expect(again.asked('session/create')).toHaveLength(desk.made('session/create').length > 0 ? 0 : 1)
    expect(after.getSnapshot().failedStarts).toEqual([])
  })

  it('a refusal while the person is elsewhere keeps the message with its whole choice, and Retry can send it', async () => {
    const { desk, store, sent, held, through } = await heldAt(at)
    if (through()) return
    store.newDraft()
    desk.hold = null
    held.refuse('The agent said no.')
    if (await sent) return
    await settle()
    if (desk.asked('turn/queue').length > 0) return
    const [kept, ...more] = store.getSnapshot().failedStarts
    expect(more).toEqual([])
    await store.retryFailedStart(kept!.id)
    await settle()
    expect(store.getSnapshot().failedStarts).toEqual([])
    expect(desk.asked('session/startRecovery/send')).toHaveLength(1)
    expect(desk.chats.at(-1)!.cwd).toMatch(/^\/trees\//)
    expect(desk.chats).toHaveLength(1)
    expect(desk.trees).toHaveLength(1)
  })
})

it.each([
  ['armed', { worktree: 'parser fix', base: 'release' }, { root: REPO, name: 'parser fix', base: 'release' }],
  ['test', { cwd: REPO, testCommit: 'c0ffee' }, null],
  ['existing', { cwd: '/trees/mine' }, null],
] as const)('keeps the %s place through a reload, for the retry', async (place, record, made) => {
  const { desk, send } = await page({}, place)
  desk.hold = (call) => call.method === 'runtime/sessionDefaults'
  void send()
  await settle()
  const again = new Desk(), after = open(again)
  const kept = after.getSnapshot().failedStarts[0]!
  expect(kept.place).toMatchObject(record)
  await after.retryFailedStart(kept.id)
  expect(again.asked('worktree/create')).toMatchObject(made ? [made] : [])
  expect(again.asked('session/create')).toMatchObject([place === 'test' ? { mode: 'test', commit: 'c0ffee', options: { cwd: REPO } }
    : { options: { cwd: place === 'armed' ? '/trees/parser fix-1' : '/trees/mine' } }])
})

it('says so and starts nothing when a retry cannot have the worktree it was sent for', async () => {
  const { desk, send } = await page({}, 'armed')
  desk.hold = (call) => call.method === 'runtime/sessionDefaults'
  void send()
  await settle()
  const again = new Desk(), after = open(again)
  again.hold = (call) => call.method === 'worktree/create'
  const retry = after.retryFailedStart(after.getSnapshot().failedStarts[0]!.id)
  await settle()
  again.held[0]!.refuse('Could not make the worktree: The branch "release" no longer exists.')
  await retry
  expect(again.asked('session/create')).toEqual([])
  expect(after.getSnapshot().failedStarts).toMatchObject([{ place: { worktree: 'parser fix', base: 'release' }, detail: 'Could not make the worktree: The branch "release" no longer exists.' }])
})

it('leaves a worktree the person chose where it is when a start in it is stopped', async () => {
  const { desk, store, send, draft, chosen } = await page({}, 'existing')
  desk.hold = (call) => call.method === 'session/create'
  const sent = send()
  await settle()
  store.stopStart(draft())
  expect(await sent).toBe(false)
  desk.held[0]!.answer()
  await settle()
  expect(desk.asked('session/remove')).toMatchObject([{ unsent: true }])
  expect(desk.asked('worktree/remove')).toEqual([])
  expect(store.getSnapshot().draftPlace).toEqual(chosen)
})

it('keeps a place picked while the chat was starting, though the start is stopped', async () => {
  const { desk, store, send, draft } = await page()
  desk.hold = (call) => call.method === 'session/create'
  void send()
  await settle()
  store.startDraftIn({ kind: 'existing', path: '/trees/mine', branch: 'mine' })
  store.stopStart(draft())
  expect(store.getSnapshot().draftPlace).toEqual({ kind: 'existing', path: '/trees/mine', branch: 'mine' })
})

describe('a message whose settings the agent refused', () => {
  const elsewhere = async (saved: Record<string, OptionValue>, refuse: (desk: Desk) => void) => {
    const one = await page(saved)
    one.desk.hold = (call) => call.method === 'runtime/sessionDefaults'
    const sent = one.send()
    await settle()
    one.store.newDraft()
    refuse(one.desk)
    expect(await sent).toBe(false)
    await settle()
    return one
  }

  it('is offered on the last settings the agent took, and says so before it is sent again', async () => {
    const { desk, store } = await elsewhere({ model: 'large', effort: 'high' }, (desk) => {
      // For good: this agent never takes Small.
      desk.hold = (call) => call.method === 'runtime/sessionDefaults' && call.params.values?.['model'] === 'small'
      desk.held[0]!.refuse('Your plan does not include Small.')
    })
    const [kept] = store.getSnapshot().failedStarts
    expect(kept).toMatchObject({ values: { model: 'large', effort: 'high' },
      detail: 'Your message was not sent. Couldn\u2019t set Model to Small: Your plan does not include Small. Retry sends it with Model Large.'.replace('\u2019', "'") })
    await store.retryFailedStart(kept!.id)
    expect(store.getSnapshot().failedStarts).toEqual([])
    expect(desk.asked('session/create').map((one) => one.options!.options)).toEqual([{ model: 'large', effort: 'high' }])
  })

  it('is offered without the setting its model does not have', async () => {
    const { desk, store } = await elsewhere({ model: 'large', effort: 'max' }, (desk) => { desk.hold = null; desk.held[0]!.answer() })
    const [kept] = store.getSnapshot().failedStarts
    expect(kept).toMatchObject({ values: { model: 'small' },
      detail: "Your message was not sent. Couldn't set Effort to Max: Small does not offer it. Retry sends it with Effort Default." })
    await store.retryFailedStart(kept!.id)
    expect(desk.asked('session/create').map((one) => one.options!.options)).toEqual([{ model: 'small' }])
  })

  it('is offered on the agent\u2019s own settings when it takes none of the others any more', async () => {
    const { store } = await elsewhere({}, (desk) => { desk.held[0]!.refuse('Not now.'); desk.hold = null })
    const id = store.getSnapshot().failedStarts[0]!.id
    const again = new Desk(), after = open(again)
    again.saved = { model: 'small' }
    Object.assign(after.getSnapshot(), { failedStarts: [{ ...store.getSnapshot().failedStarts[0]!, values: { model: 'small' } }] })
    await after.loadPreferences()
    again.hold = (call) => call.params.values?.['model'] === 'small'
    const retry = after.retryFailedStart(id)
    for (let turn = 0; turn < 4; turn++) { await settle(); for (const one of again.held.splice(0)) one.refuse('Small was retired.') }
    await retry
    expect(after.getSnapshot().failedStarts).toMatchObject([{ values: {}, detail: expect.stringMatching(/^Small was retired\. Retry sends it with /) }])
    again.hold = null
    await after.retryFailedStart(id)
    expect(again.asked('session/create').at(-1)!.options!.options).toBeUndefined()
    expect(after.getSnapshot().failedStarts).toEqual([])
  })

  it('keeps its settings when the agent did not answer at all', async () => {
    const one = await page({ model: 'large' })
    one.desk.hold = (call) => call.method === 'worktree/create'
    const sent = one.send()
    await settle()
    one.store.newDraft()
    // Down for every question, with and without settings.
    one.desk.hold = (call) => call.method === 'runtime/sessionDefaults'
    one.desk.held.splice(0)[0]!.answer()
    for (let turn = 0; turn < 6; turn++) { await settle(); for (const held of one.desk.held.splice(0)) held.refuse('The agent is not running.') }
    expect(await sent).toBe(false)
    expect(one.store.getSnapshot().failedStarts).toMatchObject([{ values: { model: 'small' }, detail: 'The agent is not running.' }])
  })
})

it('makes no second chat when a retry was cut short after its chat was made', async () => {
  const { desk, send } = await page()
  desk.hold = (call) => call.method === 'worktree/create'
  void send()
  await settle()
  const second = new Desk(), retrying = open(second)
  second.hold = (call) => call.method === 'session/startRecovery/send'
  void retrying.retryFailedStart(retrying.getSnapshot().failedStarts[0]!.id)
  await settle()
  expect(second.asked('session/startRecovery/save').at(-1)).toMatchObject({ session: sessionKey(AGENT, sessionId('chat-1')), delivery: 'ready', place: { cwd: second.trees[0] } })
})

/**
 * Every wait of a start, against everything that can end one. The waits are
 * not listed here: a plain start is run once, and each question it asks the
 * host becomes a case. A wait somebody adds later is covered as it is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type ConfigOption, type FailedStart, type HostMethodName, type OptionValue, type SessionKey } from '@harnessdesk/protocol'
import { newSessionDraftKey } from './drafts'
import { STOP_PATIENCE_MS } from './first-start'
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
interface Held { readonly call: Call; answer(): void; refuse(message: string, more?: object): void }

/** A desk that keeps what it makes, and holds the one question it is told to. */
class Desk {
  readonly calls: Call[] = []
  hold: ((call: Call, at: number) => boolean) | null = null
  readonly held: Held[] = []
  saved: Record<string, OptionValue> = {}
  readonly trees: string[]
  readonly chats: { id: string; cwd: string }[]
  /** The first messages the desk keeps, or what became of each. */
  readonly starts: Map<string, FailedStart | { readonly sent: SessionKey } | 'discarded'>
  gone: string[] = []
  kept: string | null = null
  busy = false
  /** What the desk answers when it cannot open the chat of a saved message again. */
  closed: FailedStart | null = null
  /** What the window of this desk is sending for the first time: nobody else is shown it, until that window is gone. */
  readonly onTheirWay = new Set<string>()
  /** The saved messages this window has asked for and is not through with: a quit asks about each. */
  readonly claimed = new Set<string>()
  constructor(before?: Desk) { this.trees = before?.trees ?? []; this.chats = before?.chats ?? []; this.starts = before?.starts ?? new Map() }

  #start(method: string, params: Params): unknown {
    const id = String(params['id']), held = this.starts.get(id)
    const open = held && held !== 'discarded' && !('sent' in held) ? held : null
    switch (method) {
      case 'session/startRecovery/list': return [...this.starts].flatMap(([id, one]) => one !== 'discarded' && !('sent' in one) && !this.onTheirWay.has(id) ? [one] : [])
      case 'session/startRecovery/begin': return null
      case 'session/startRecovery/save':
        this.onTheirWay.delete(id)
        this.claimed.delete(id)
        if (!held || (open && open.delivery !== 'unconfirmed')) this.starts.set(id, params as unknown as FailedStart)
        return null
      case 'session/startRecovery/remove':
        this.claimed.delete(id)
        if (this.onTheirWay.delete(id)) this.starts.delete(id)
        else if (!held || open) this.starts.set(id, 'discarded')
        return null
      case 'session/startRecovery/claim':
        if (this.busy) return { outcome: 'busy' }
        if (held === 'discarded') return { outcome: 'discarded' }
        if (held && 'sent' in held) return { outcome: 'sent', session: held.sent }
        this.claimed.add(id)
        return { outcome: 'yours', start: open, folderGone: this.gone.includes(this.chats.find((chat) => open?.session?.endsWith(chat.id))?.cwd ?? String(open?.place.cwd)) }
      default: {
        const session = sessionKey(AGENT, sessionId(String(params['sessionId'])))
        if (this.closed) {
          this.starts.set(id, this.closed)
          this.claimed.delete(id)
          return { outcome: 'closed', start: this.closed }
        }
        this.starts.set(id, { sent: session })
        this.claimed.delete(id)
        return { outcome: 'accepted', session }
      }
    }
  }

  /** What the desk does the moment a request reaches it, however long its answer takes. */
  #take(method: string, params: Params): void {
    if (method === 'session/startRecovery/begin') {
      this.onTheirWay.add(String(params['id']))
      this.starts.set(String(params['id']), params as unknown as FailedStart)
    }
    if (method === 'turn/queue') this.#note(params, { session: sessionKey(AGENT, sessionId(String(params['sessionId']))), delivery: 'unconfirmed' })
  }

  /** What a request made for a first message is written down with it. */
  #note(params: Params, made: Partial<FailedStart>): void {
    const id = String(params['start']), start = this.starts.get(id)
    if (start && start !== 'discarded' && !('sent' in start)) this.starts.set(id, { ...start, ...made })
  }

  #answer(method: string, params: Params): unknown {
    switch (method) {
      case 'app/state/get': return { draftValues: { [AGENT]: this.saved } }
      case 'runtime/sessionDefaults': return listed(params.values)
      case 'git/status': return params['root'] === REPO ? GIT : null
      case 'workspace/open': return { path: params['path'], name: String(params['path']).split('/').at(-1), lastOpenedAt: 0, git: null }
      case 'workspace/recent': return [REPO, OTHER].map((path) => ({ path, name: path.slice(1), lastOpenedAt: 0 }))
      case 'worktree/list': return []
      case 'worktree/create': {
        const path = `/trees/${String(params['name'])}-${this.trees.length + 1}`
        this.trees.push(path)
        this.#note(params, { place: { cwd: path, whole: true } })
        return { path, branch: path.slice(7), head: 'abc', isMain: false, managed: true }
      }
      case 'session/create': {
        const chat = { id: `chat-${this.chats.length + 1}`, cwd: params.options?.cwd ?? '/chats/new' }
        this.chats.push(chat)
        this.#note(params, { session: sessionKey(AGENT, sessionId(chat.id)), delivery: 'ready' })
        return { runtime: AGENT, id: sessionId(chat.id), cwd: chat.cwd, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
      }
      case 'session/startRecovery/takeBack': return { chatGone: params['chat'] !== undefined, kept: this.kept }
      case 'turn/queue':
        if (this.onTheirWay.delete(String(params['start']))) this.starts.delete(String(params['start']))
        return { queuedId: null, sent: true }
      default: return method.startsWith('session/startRecovery/') ? this.#start(method, params) : null
    }
  }

  request = (method: HostMethodName, params: Params): Promise<unknown> => {
    const call: Call = { method, params }
    const at = this.calls.push(call) - 1
    this.#take(method, params)
    const answer = (): unknown => call.answered = this.#answer(method, params)
    if (!this.hold?.(call, at)) return Promise.resolve().then(answer)
    return new Promise((resolve, reject) => { this.held.push({ call, answer: () => resolve(answer()), refuse: (message, more = {}) => reject(Object.assign(new Error(message), more)) }) })
  }

  asked(method: string): Params[] { return this.calls.filter((one) => one.method === method).map((one) => one.params) }
  made(method: string): Call[] { return this.calls.filter((one) => one.method === method && one.answered !== undefined) }
}

/** A window hears that a message waits, as it also reads when it connects. */
const told = async (store: AppStore): Promise<readonly FailedStart[]> => {
  (store.transport as unknown as { handlers: { onNotification(value: unknown): void } }).handlers.onNotification({ method: 'session/startRecovery/changed', params: {} })
  await settle()
  return store.getSnapshot().failedStarts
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

afterEach(() => {
  // A page of the test before writes its box a moment later. Written now, it is cleared with the rest, not after.
  window.dispatchEvent(new Event('pagehide'))
  sessionStorage.clear(); localStorage.clear(); vi.restoreAllMocks()
})

const plain = await page()
expect(await plain.send()).toBe(true)
// What is asked once the message has gone is nobody's wait.
const WAITS = plain.desk.calls.map((call, at) => [`${at + 1}. ${call.method}`, at] as const)
sessionStorage.clear(); localStorage.clear()

it('asks what a start is known to ask, so that the cases below are its waits', () => {
  expect(WAITS.map(([name]) => name.replace(/^\d+\. /, ''))).toEqual(expect.arrayContaining(
    ['session/startRecovery/begin', 'runtime/sessionDefaults', 'git/status', 'worktree/create', 'session/create', 'workspace/open', 'workspace/recent', 'turn/queue']))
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
    // One question for all of it: the desk checks and removes in one go.
    expect(desk.asked('session/startRecovery/takeBack')).toEqual(desk.trees.length === 0 ? [] : [{
      ...(desk.chats.length > 0 ? { chat: { runtime: AGENT, sessionId: desk.chats[0]!.id } } : {}), worktree: desk.trees[0] }])
    expect([...desk.asked('session/remove'), ...desk.asked('worktree/remove')]).toEqual([])
    expect(desk.starts.size, 'the message is back with the person and nowhere else').toBe(0)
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
    const [kept, ...more] = await told(after)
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
    // What the desk made is not made a second time.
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
  const again = new Desk(desk), after = open(again)
  const kept = (await told(after))[0]!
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
  const again = new Desk(desk), after = open(again)
  await told(after)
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
  expect(desk.asked('session/startRecovery/takeBack')).toEqual([{ chat: { runtime: AGENT, sessionId: 'chat-1' } }])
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
    again.hold = (call) => call.method === 'runtime/sessionDefaults' && call.params.values?.['model'] === 'small'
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
  const second = new Desk(desk), retrying = open(second)
  await told(retrying)
  second.hold = (call) => call.method === 'session/startRecovery/send'
  void retrying.retryFailedStart(retrying.getSnapshot().failedStarts[0]!.id)
  await settle()
  expect((await told(open(new Desk(second))))[0]).toMatchObject({ session: sessionKey(AGENT, sessionId('chat-1')), delivery: 'ready', place: { cwd: second.trees[0] } })
})

const notices = (store: AppStore): string[] => store.getSnapshot().notices.map((one) => one.message)

describe('what a stopped start leaves behind is said', () => {
  const stopped = async (at: string) => {
    const one = await page()
    one.desk.hold = (call) => call.method === at
    const sent = one.send()
    await settle()
    one.store.stopStart(one.draft())
    expect(await sent).toBe(false)
    return { ...one, held: one.desk.held[0]! }
  }

  it('when the desk kept something, in the desk\u2019s own words', async () => {
    const { desk, store, held } = await stopped('workspace/open')
    desk.hold = null
    desk.kept = 'The worktree this start made was kept at /trees/one, because it holds files Git ignores.'
    held.answer()
    await settle()
    expect(notices(store)).toEqual([desk.kept])
  })

  it('when the desk could not be asked, with where it is', async () => {
    const { desk, store, held } = await stopped('session/create')
    desk.hold = (call) => call.method === 'session/startRecovery/takeBack'
    held.answer()
    await settle()
    desk.held[1]!.refuse('Git was busy.')
    await settle()
    expect(notices(store)).toEqual([`What the stopped start made could not be taken away and is still at ${desk.trees[0]}: Git was busy.`])
  })

  it('when the answer does not come, and it still goes once it does', async () => {
    const one = await page()
    one.desk.hold = (call) => call.method === 'session/create'
    const sent = one.send()
    await settle()
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      one.store.stopStart(one.draft())
      expect(await sent).toBe(false)
      expect(notices(one.store)).toEqual([])
      await vi.advanceTimersByTimeAsync(STOP_PATIENCE_MS)
      expect(notices(one.store)).toEqual([`The start you stopped has not answered yet, so the worktree it made is still at ${one.desk.trees[0]}.`])
      one.desk.held[0]!.answer()
      await vi.advanceTimersByTimeAsync(20)
      expect(one.desk.asked('session/startRecovery/takeBack')).toEqual([{ chat: { runtime: AGENT, sessionId: 'chat-1' }, worktree: one.desk.trees[0] }])
    } finally { vi.useRealTimers() }
  })

  it('when the answer was lost, and the worktree is not taken from under a chat nobody heard of', async () => {
    const { desk, store, held } = await stopped('session/create')
    held.refuse('The connection to HarnessDesk was lost.', { unanswered: true })
    await settle()
    expect(desk.asked('session/startRecovery/takeBack')).toEqual([])
    expect(notices(store)).toEqual([`The connection was lost before the start you stopped answered, so the worktree it made is still at ${desk.trees[0]}.`])
  })
})

/** A window opened after another one, or after a reload, on the same desk. */
const reopen = async (desk: Desk) => {
  const again = new Desk(desk), store = open(again)
  Object.assign(store.getSnapshot(), { activeRuntime: AGENT, runtimes: [{ id: AGENT, presentation: { name: 'Test Agent' }, capabilities: {} }], models: [] })
  await store.openWorkspace(REPO)
  await told(store)
  return { desk: again, store }
}
const box = (store: AppStore) => store.drafts.live(newSessionDraftKey(store.getSnapshot()))
const nothingMade = (desk: Desk) => {
  for (const method of ['worktree/create', 'session/create', 'turn/queue', 'session/startRecovery/send']) expect(desk.asked(method), method).toEqual([])
}
const saved = (change: Partial<FailedStart> = {}): FailedStart => ({ id: '56f3096a-7ed6-4e92-9a29-960c25149567', text: 'Fix the parser', input: [...WORDS],
  place: { cwd: REPO, worktree: 'parser fix', whole: true }, runtime: AGENT, routeId: null, detail: 'Git was busy.', ...change })
const card = async (start: FailedStart) => {
  const desk = new Desk()
  desk.starts.set(start.id, start)
  const one = await reopen(desk)
  Object.assign(one.store.getSnapshot(), { failedStarts: [start] })
  one.desk.calls.length = 0
  return one
}

describe('a message a retry cannot send goes back into the box', () => {
  it('asks for the picture an earlier version had no room for, and sends nothing without it', async () => {
    const { desk, store } = await card(saved({ input: [], needs: 'picture', place: { cwd: '/trees/one', whole: true } }))
    await store.retryFailedStart(saved().id)
    nothingMade(desk)
    expect(notices(store)).toEqual([])
    expect(store.getSnapshot().failedStarts).toHaveLength(1)
    expect(await store.openFailedStart(saved().id)).toBe(true)
    // It goes on in the worktree already made for it.
    expect(store.getSnapshot()).toMatchObject({ failedStarts: [], draftPlace: { kind: 'existing', path: '/trees/one' } })
  })

  it.each([
    ['its folder is gone', saved({ place: { cwd: '/trees/gone', whole: true } }), 'The folder this chat would start in is no longer there.'],
    ['its chat lost its folder', saved({ place: { cwd: '/trees/gone', whole: true }, session: sessionKey(AGENT, sessionId('chat-9')), delivery: 'ready' }), 'The folder of this chat is no longer there.'],
  ] as const)('when %s', async (_why, start, detail) => {
    const { desk, store } = await card(start)
    desk.gone = ['/trees/gone']
    await store.retryFailedStart(start.id)
    nothingMade(desk)
    expect(store.getSnapshot().failedStarts).toMatchObject([{ needs: 'place', detail }])
    expect(await store.openFailedStart(start.id)).toBe(true)
    expect(box(store)).toMatchObject({ text: 'Fix the parser', attachments: [{ kind: 'image', name: 'Parser output' }] })
    expect(store.getSnapshot()).toMatchObject({ failedStarts: [], activeSessionKey: null })
    expect(store.getSnapshot().draftPlace).not.toMatchObject({ path: '/trees/gone' })
    expect(desk.starts.get(start.id)).toBe('discarded')
  })

  it('when an earlier version kept only its folder', async () => {
    const { desk, store } = await card(saved({ place: { cwd: REPO } }))
    await store.retryFailedStart(saved().id)
    nothingMade(desk)
    expect(store.getSnapshot().failedStarts).toMatchObject([{ needs: 'place' }])
    expect(await store.openFailedStart(saved().id)).toBe(true)
    expect(box(store)?.text).toBe('Fix the parser')
  })

  it('and keeps the words that were in the box', async () => {
    const { store } = await card(saved({ place: { cwd: REPO } }))
    const key = newSessionDraftKey(store.getSnapshot())
    store.drafts.setLive(key, { text: 'and the tests', attachments: [] })
    await store.openFailedStart(saved().id)
    expect(box(store)?.text).toBe('Fix the parser')
    expect(store.drafts.recoverable(key)).toMatchObject([{ text: 'and the tests' }])
  })
})

describe('a Retry in a chat that is there already', () => {
  const chat = sessionKey(AGENT, sessionId('chat-9')), start = saved({ place: { cwd: '/trees/one', whole: true }, session: chat, delivery: 'ready' })
  const { session: _session, delivery: _delivery, ...words } = start

  it('gives the words back when the agent cannot open that chat any more, for a new one in the same place', async () => {
    const { desk, store } = await card(start)
    desk.closed = { ...words, needs: 'chat', detail: 'Its chat could not be opened again. This chat is gone.' }
    await store.retryFailedStart(start.id)
    expect(store.getSnapshot().failedStarts).toEqual([desk.closed])
    expect([...desk.claimed]).toEqual([])
    await store.retryFailedStart(start.id)
    expect(desk.asked('session/startRecovery/send'), 'it is not tried for ever').toHaveLength(1)
    expect(await store.openFailedStart(start.id)).toBe(true)
    expect(box(store)).toMatchObject({ text: 'Fix the parser', attachments: [{ kind: 'image', name: 'Parser output' }] })
    expect(store.getSnapshot()).toMatchObject({ failedStarts: [], activeSessionKey: null, draftPlace: { kind: 'existing', path: '/trees/one' } })
  })

  it('is over when this window cannot restore that chat, says so, and can be pressed again', async () => {
    const { desk, store } = await card(start)
    const restoring = vi.spyOn(store, 'retainTranscript').mockImplementation(() => { throw new Error('The saved conversation could not be restored') })
    await store.retryFailedStart(start.id)
    await settle()
    const failed = { ...start, detail: 'The saved conversation could not be restored' }
    expect([[...desk.claimed], desk.starts.get(start.id), store.getSnapshot().failedStarts]).toEqual([[], failed, [failed]])
    restoring.mockRestore()
    await store.retryFailedStart(start.id)
    expect([store.getSnapshot().failedStarts, desk.asked('session/startRecovery/send')]).toMatchObject([[], [{ sessionId: 'chat-9' }]])
  })

  it('is not said to be in doubt when the desk answered that it did not send it', async () => {
    const { desk, store } = await card(start)
    desk.hold = (call) => call.method === 'session/startRecovery/send'
    const retry = store.retryFailedStart(start.id)
    await settle()
    desk.held[0]!.refuse('The disk is full.')
    await retry
    expect(store.getSnapshot().failedStarts).toEqual([{ ...start, detail: 'The disk is full.' }])
    expect([...desk.claimed]).toEqual([])
  })

  it('is in doubt when no answer came', async () => {
    const { desk, store } = await card(start)
    desk.hold = (call) => call.method === 'session/startRecovery/send'
    const retry = store.retryFailedStart(start.id)
    await settle()
    desk.held[0]!.refuse('The connection to HarnessDesk was lost.', { unanswered: true })
    await retry
    expect(store.getSnapshot().failedStarts).toMatchObject([{ session: chat, delivery: 'unconfirmed' }])
  })
})

describe('a second window with an old card asks the desk first', () => {
  const chat = sessionKey(AGENT, sessionId('chat-7'))
  it.each([
    ['sent', { sent: chat }, 'Your saved message was already sent'],
    ['discarded', 'discarded', 'This message was discarded in another window.'],
  ] as const)('and makes nothing for one that was %s', async (_what, became, words) => {
    for (const act of ['retryFailedStart', 'openFailedStart'] as const) {
      const { desk, store } = await card(saved())
      desk.starts.set(saved().id, became)
      await store[act](saved().id)
      nothingMade(desk)
      expect(store.getSnapshot().failedStarts).toEqual([])
      expect(notices(store)).toEqual([words])
      expect(box(store)).toBeNull()
    }
  })

  it('and goes on with the chat the other window made', async () => {
    const { desk, store } = await card(saved())
    desk.starts.set(saved().id, saved({ session: chat, delivery: 'ready' }))
    await store.retryFailedStart(saved().id)
    expect([desk.asked('worktree/create'), desk.asked('session/create')]).toEqual([[], []])
    expect(desk.asked('session/startRecovery/send')).toMatchObject([{ sessionId: 'chat-7' }])
  })

  it('and waits while the other window is sending it', async () => {
    const { desk, store } = await card(saved())
    desk.busy = true
    await store.retryFailedStart(saved().id)
    nothingMade(desk)
    expect(notices(store)).toEqual(['Another window is sending this message.'])
    expect(store.getSnapshot().failedStarts).toHaveLength(1)
  })
})

describe('a Discard', () => {
  const REFUSED = 'Another window is sending this message.'
  const kept = () => Object.keys(localStorage).filter((key) => key.includes('first-message'))
  const refusedOnce = async () => {
    const { desk, store } = await card(saved())
    desk.hold = (call) => call.method === 'session/startRecovery/remove'
    const discard = store.discardFailedStart(saved().id)
    await settle()
    // As the transport hands over what the desk answered.
    desk.held[0]!.refuse(REFUSED, { code: 'failed' })
    await discard
    await settle()
    desk.hold = null
    return { desk, store }
  }

  it('the desk refused leaves the card, says why, and is not done later', async () => {
    const { desk, store } = await refusedOnce()
    expect(store.getSnapshot().failedStarts).toEqual([saved()])
    expect(notices(store)).toEqual([REFUSED])
    expect([store.getSnapshot().pendingFailedStarts.size, kept()]).toEqual([0, []])
    // The other window is through with it, and it waits again.
    expect(await told(store)).toEqual([saved()])
    expect(desk.asked('session/startRecovery/remove')).toHaveLength(1)
    expect((await reopen(desk)).store.getSnapshot().failedStarts).toEqual([saved()])
  })

  it('the desk refused can be pressed again', async () => {
    const { desk, store } = await refusedOnce()
    await store.discardFailedStart(saved().id)
    expect([store.getSnapshot().failedStarts, desk.starts.get(saved().id)]).toEqual([[], 'discarded'])
  })

  it.each([['on the way', { unanswered: true }], ['before it went', {}]] as const)('whose link was lost %s is kept, and done once the desk is back', async (_when, mark) => {
    const { desk, store } = await card(saved())
    desk.hold = (call) => call.method === 'session/startRecovery/remove'
    const discard = store.discardFailedStart(saved().id)
    await settle()
    desk.held[0]!.refuse('The connection to HarnessDesk was lost.', mark)
    await discard
    expect([store.getSnapshot().failedStarts, kept().length]).toEqual([[], 1])
    desk.hold = null
    expect(await told(store)).toEqual([])
    expect([desk.starts.get(saved().id), kept()]).toEqual(['discarded', []])
  })
})

describe('the desk has a first message from the press of Send', () => {
  const PICTURE = [{ type: 'image', url: `data:image/png;base64,${'A'.repeat(1_400_000)}`, name: 'screenshot.png' }] as const

  it('before anything is made for it, whole, and this window keeps no copy of its own', async () => {
    const { desk, store } = await page({}, 'armed')
    desk.hold = (call) => call.method === 'session/create'
    void store.queue(PICTURE)
    await settle()
    expect(desk.calls[0]!.method).toBe('session/startRecovery/begin')
    expect([...Object.values(sessionStorage), ...Object.values(localStorage)].filter((value) => String(value).includes('screenshot.png'))).toEqual([])
    const after = await reopen(desk)
    expect(after.store.getSnapshot().failedStarts).toMatchObject([{ input: PICTURE, place: { cwd: desk.trees[0] } }])
    await after.store.retryFailedStart(after.store.getSnapshot().failedStarts[0]!.id)
    expect(after.store.getSnapshot().failedStarts).toEqual([])
  })

  it('and nothing of it once its agent has it', async () => {
    const { desk, store, send } = await page()
    expect(await send()).toBe(true)
    await settle()
    expect([desk.starts.size, desk.asked('session/startRecovery/remove')]).toEqual([0, []])
    expect(await told(store)).toEqual([])
  })

  it('and nothing of it when the agent refused it and it is back in the box', async () => {
    const { desk, store, send } = await page()
    desk.hold = (call) => call.method === 'turn/queue'
    const sent = send()
    await settle()
    desk.held[0]!.refuse('The agent said no.')
    expect(await sent).toBe(false)
    await settle()
    expect([desk.starts.size, await told(store)]).toEqual([0, []])
  })

  it.each([
    ['its folder is gone', saved({ place: { cwd: '/trees/gone', whole: true } })],
    ['an earlier version kept only its folder', saved({ place: { cwd: REPO } })],
    ['it may have been sent', saved({ session: sessionKey(AGENT, sessionId('chat-9')), delivery: 'unconfirmed' })],
  ] as const)('and is not kept busy by a Retry that sends nothing, as when %s', async (_why, start) => {
    const { desk, store } = await card(saved())
    desk.starts.set(start.id, start)
    desk.gone = ['/trees/gone']
    await store.retryFailedStart(start.id)
    await settle()
    expect(desk.asked('session/startRecovery/send')).toEqual([])
    expect([...desk.claimed]).toEqual([])
    expect(desk.starts.get(start.id), 'as it was: the folder may be back').toEqual(start)
  })

  it('or by a message box that could not be opened', async () => {
    const start = saved({ session: sessionKey(AGENT, sessionId('chat-9')), delivery: 'ready', needs: 'picture' })
    const { desk, store } = await card(start)
    vi.spyOn(store, 'openSession').mockResolvedValue(undefined as never)
    expect(await store.openFailedStart(start.id)).toBe(false)
    await settle()
    expect([...desk.claimed]).toEqual([])
  })

  it('and until the link to it is back, this window keeps the words for a reload', async () => {
    const { desk, store, send } = await page()
    // Never sent: the page goes before the link is back.
    desk.hold = (call) => call.method === 'session/startRecovery/begin'
    void send()
    await settle()
    desk.starts.clear()
    const after = await reopen(desk)
    expect(after.store.getSnapshot().failedStarts).toMatchObject([{ text: 'Fix the parser', input: WORDS }])
    expect(after.desk.starts.size, 'the desk has it now').toBe(1)
    desk.held[0]!.answer()
    await settle()
    expect(Object.keys(localStorage).filter((key) => key.includes('first-message')), 'and no longer than that').toEqual([])
    expect(store.getSnapshot().failedStarts).toEqual([])
  })

  it('is no card in the window that is sending it, whatever the desk says of others', async () => {
    const { desk, store, send } = await page()
    desk.hold = (call) => call.method === 'session/create'
    const sent = send()
    await settle()
    // The link was gone for a moment, and the desk took this window for closed.
    desk.onTheirWay.clear()
    expect(await told(store)).toEqual([])
    desk.held[0]!.answer()
    expect(await sent).toBe(true)
  })

  it('and a window that has it no more is not shown a message another one retries as gone', async () => {
    const { desk, store } = await card(saved())
    desk.hold = (call) => call.method === 'worktree/create'
    const retry = store.retryFailedStart(saved().id)
    await settle()
    expect(await told(store)).toHaveLength(1)
    desk.held[0]!.answer()
    await retry
    expect(store.getSnapshot().failedStarts).toEqual([])
  })

  it('when it cannot keep it, that is said once and the message still goes', async () => {
    const { desk, store, send } = await page()
    desk.hold = (call) => call.method === 'session/startRecovery/begin'
    const words = 'Your message could not be saved while its chat starts. Closing or reloading HarnessDesk before it is sent would lose it.'
    for (const turn of [0, 1]) {
      const sent = send()
      await settle()
      desk.held[turn]!.refuse('The disk is full.')
      expect(await sent).toBe(true)
      expect(notices(store)).toEqual([words])
      store.newDraft()
    }
  })

  it('a link that was lost says nothing about the disk', async () => {
    const { desk, store, send } = await page()
    desk.hold = (call) => call.method === 'session/startRecovery/begin'
    const sent = send()
    await settle()
    desk.held[0]!.refuse('The connection to HarnessDesk was lost.', { unanswered: true })
    await sent
    expect(notices(store)).toEqual([])
  })
})

it('lists the first ask immediately and names the step that is still underway', async () => {
  const { store, desk, draft } = await page({}, 'armed')
  desk.hold = call => call.method === 'worktree/create' || call.method === 'session/create'
  const key = draft()
  const refused = vi.fn()
  const sent = store.queue(WORDS, null, undefined, refused)
  expect(store.getSnapshot().draftsStarting.get(key)).toMatchObject({
    text: 'Fix the parser', project: REPO, runtime: AGENT,
  })
  await vi.waitFor(() => expect(desk.held).toHaveLength(1))
  expect(store.getSnapshot().draftsStarting.get(key)?.stage).toBe('worktree')
  desk.held[0]!.answer()
  await vi.waitFor(() => expect(desk.held).toHaveLength(2))
  expect(store.getSnapshot().draftsStarting.get(key)).toMatchObject({ stage: 'agent' })
  desk.held[1]!.refuse('The agent could not start.')
  expect(await sent).toBe(false)
  expect(store.getSnapshot().draftsStarting.size).toBe(0)
  expect(refused).toHaveBeenCalledExactlyOnceWith('The agent could not start.')
  expect(store.getSnapshot().notices.some(notice => notice.message === 'The agent could not start.')).toBe(false)
})

it('notifies the sidebar of Send without waiting for the next animation frame', async () => {
  const { store, desk } = await page()
  desk.hold = call => call.method === 'session/startRecovery/begin'
  let words: string | undefined
  const off = store.subscribe(() => { words = [...store.getSnapshot().draftsStarting.values()][0]?.text })
  const sent = store.queue(WORDS)
  await Promise.resolve()
  off()
  store.stopStart(draftIdOf(store.getSnapshot()))
  desk.held[0]?.answer()
  await sent
  expect(words).toBe('Fix the parser')
})


it('starts saying it is sending only after the checkout opens and the queue request starts', async () => {
  const { desk, store, send, draft } = await page({}, 'armed')
  desk.hold = call => call.method === 'workspace/open' || call.method === 'turn/queue'
  const sending = send()
  await vi.waitFor(() => expect(desk.held[0]).toBeDefined())
  expect(store.getSnapshot().draftsStarting.get(draft())?.stage).toBe('workspace')
  desk.held[0]!.answer()
  await vi.waitFor(() => expect(desk.held[1]).toBeDefined())
  expect([...store.getSnapshot().firstSends.values()][0]?.stage).toBe('send')
  desk.held[1]!.answer()
  expect(await sending).toBe(true)
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { NO_LIMITS, approvalId, type Approval, type ApprovalDecision, runtimeId, sessionId, type AgentRuntime, type ConfigOption, type ModelInfo, type OptionValue, type SessionOptions, type UserContent } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * A chat's model changed from a phone, on a real host over an agent whose permissions follow its model: some models
 * move them, one never lets them back, one has none, one lets the same choice do more, and one says so only later.
 */

type Values = Record<string, OptionValue>
const LEVELS: Record<string, readonly string[]> = { plain: ['low', 'medium', 'high', 'xhigh'], other: ['low', 'medium'], humble: ['low', 'medium'] }
const NAMES = ['plain', 'other', 'wide', 'stuck', 'bare', 'marked', 'late', 'latestuck', 'hung', 'grumpy', 'deaf', 'astray', 'humble']
const title = (id: string) => id[0]!.toUpperCase() + id.slice(1)

class ModelChat extends FakeSession {
  /** Every setting that reached the agent, and what each message was sent on. */
  readonly asked: string[] = []
  readonly sentOn: string[] = []
  constructor(private readonly by: ModelAgent, id: FakeSession['id'], cwd: string, readonly values: Values) {
    super(by, id, { cwd, model: String(values['model']) }, { model: 'fake-1', tone: 'plain', uppercase: false })
  }
  override options(): readonly ConfigOption[] {
    // Asks less a moment after it was last looked at, as often as it is told to.
    clearTimeout(this.#slip)
    if (this.by.slips > 0 && this.values['approvals'] !== 'never') this.#slip = setTimeout(() => { this.by.slips--; this.values['approvals'] = 'never' }, 2)
    return this.by.shows(this.values)
  }
  #slip: ReturnType<typeof setTimeout> | undefined
  #asked: Approval | null = null
  /** Asks the person, or the desk. What the answer does to its permissions it says after it. */
  ask(id: string, about: object, moves?: string): void {
    this.#asked = { id: approvalId(id), sessionId: this.id, requestedAt: Date.now(), type: 'command', command: 'rm -rf build', cwd: '/w', actions: [], options: [
      { id: 'once', label: 'Allow', intent: 'approve' }, { id: 'always', label: 'Always allow', intent: 'approveAlways' }, { id: 'no', label: 'Deny', intent: 'deny' }], ...about } as unknown as Approval
    this.#moves = moves
    this.by.emit({ type: 'approval/requested', approval: this.#asked })
  }
  #moves: string | undefined
  override async respondToApproval(id: Approval['id'], decision: ApprovalDecision): Promise<void> {
    assert.equal(this.#asked?.id, id)
    this.by.emit({ type: 'approval/resolved', sessionId: this.id, approvalId: id, resolution: { outcome: 'decided', decision } })
    await pause(1)
    if (this.#moves) { this.values['approvals'] = this.#moves; this.say() }
  }
  override snapshot() { return { ...super.snapshot(), runtime: this.by.info.id } }
  say(): void { this.by.emit({ type: 'session/options', sessionId: this.id, options: this.options() }) }
  override async setOption(id: string, value: OptionValue): Promise<void> {
    this.asked.push(`${id}=${String(value)}`)
    const model = String(this.values['model'])
    if (id === 'approvals' && (['stuck', 'latestuck'].includes(model) || this.by.eager === true && this.values['effort'] === 'xhigh')) return
    if (id === 'effort' && this.by.dull) return
    if (id === 'effort' && this.by.eager && value === 'xhigh') this.values['approvals'] = 'never'
    if (id === 'approvals' && this.by.unmoved) return
    if (id === 'approvals' && this.by.drops) { this.by.bare = true; this.say(); return }
    if (id === 'approvals' && this.by.slow) { this.values[id] = value; this.say(); await pause(60); return }
    if (id === 'approvals' && this.by.refuses) throw new Error('Not now.')
    if (id === 'effort' && this.by.drifts) { this.values['model'] = this.by.drifts; this.by.drifts = null }
    if (id !== 'model') { this.values[id] = value; this.say(); return }
    if (value === 'newest') value = 'other'
    if (value === 'astray') { this.values['model'] = 'other'; this.say(); return }
    if (value === 'grumpy') throw new Error('Wait until the agent has finished.')
    if (value === 'deaf' || this.by.stays) return
    if (this.by.tardy) { setTimeout(() => { Object.assign(this.values, { model: value, effort: 'medium' }); this.say() }, 20); return }
    if (value === 'hung') await this.by.held
    this.values['model'] = value
    const levels = LEVELS[String(value)]
    if (levels && !levels.includes(String(this.values['effort']))) this.values['effort'] = 'medium'
    if (value === 'humble') this.values['effort'] = 'low'
    if (['wide', 'stuck', 'hung'].includes(String(value))) this.values['approvals'] = 'never'
    if (['late', 'latestuck'].includes(String(value))) setTimeout(() => { this.values['approvals'] = 'never'; this.say() }, 30)
    this.say()
  }
  override async send(input: readonly UserContent[], options?: Parameters<FakeSession['send']>[1]) {
    this.sentOn.push(`${String(this.values['model'])} ${String(this.values['approvals'])}`)
    return await super.send(input, options)
  }
}

class ModelAgent extends FakeRuntime {
  readonly chats: ModelChat[] = []
  held: Promise<void> = Promise.resolve()
  /** It asks for nothing at its highest effort. `takes` it back when it is told to. */
  eager: boolean | 'takes' = false
  /** It has no permission of its own any more. */
  bare = false
  /** Its permission is the first of its controls. */
  first = false
  slips = 0
  /** It says that a permission moved before it answers that it did. */
  slow = false
  refuses = false
  extra: readonly string[] = []
  /** Its permission is a list, its mode, a switch, or a mode it says nothing of. */
  kind: 'permission' | 'mode' | 'switch' | 'unranked' = 'permission'
  /** None of its models is marked as letting it do more. */
  plain = false
  /** It says yes to another model and stays on the one it has. */
  stays = false
  /** It says yes to another model before it is on it, and starts that one on its own effort. */
  tardy = false
  /** An effort none of its models has any more. */
  lost = ''
  /** It says yes to another effort and stays on the one it has. */
  dull = false
  /** It says yes to another permission and stays on the one it has. */
  unmoved = false
  /** Its permission goes away as it is set. */
  drops = false
  /** The next effort it takes puts it on this model, once. */
  drifts: string | null = null
  /** It has a second name for one of its models, and leaves that name out of its list once it is on it. */
  named = false
  /** What it brings a conversation back on after it started again. */
  back: Values = {}
  constructor(models: readonly ModelInfo[] = NAMES.map((id): ModelInfo => ({ id, displayName: title(id), supportsImages: false, ...(id === 'plain' ? { isDefault: true } : {}),
    reasoningLevels: (LEVELS[id] ?? []).map(level => ({ id: level, label: level })) }))) {
    super({ id: runtimeId('tuned'), name: 'Tuned', models, capabilities: { archiveHistory: false, interrupt: true } })
  }
  shows(values: Values): readonly ConfigOption[] {
    const all = this.lists(values)
    return this.first ? [...all].sort((a, b) => Number(b.id === 'approvals') - Number(a.id === 'approvals')) : all
  }
  private lists(values: Values): readonly ConfigOption[] {
    const model = String(values['model']), levels = this.lost ? LEVELS[model]?.filter(level => level !== this.lost) : LEVELS[model]
    return [
      { id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: model, choices: [
        ...this.models.map(one => ({ value: one.id, label: one.displayName, ...(one.description ? { description: one.description } : {}) })), ...this.extra.map(value => ({ value, label: title(value) })),
        ...(this.named && model !== 'other' ? [{ value: 'newest', label: 'Newest', aliasOf: 'other' }] : []),
        { value: 'off', label: 'Off', disabled: 'Not on this plan.' }, ...(this.plain ? [] : [{ value: 'risky', label: 'Risky', risk: 'high' as const }])] },
      ...(levels ? [{ id: 'effort', type: 'select' as const, category: 'thought_level' as const, label: 'Reasoning', currentValue: String(values['effort'] ?? 'medium'),
        choices: levels.map(value => ({ value, label: title(value) })) }] : []),
      ...(this.kind === 'switch' ? [{ id: 'approvals', type: 'boolean' as const, category: '_permissions' as const, label: 'Go ahead', currentValue: values['approvals'] === 'never' || values['approvals'] === true }]
        : this.kind === 'unranked' ? [{ id: 'approvals', type: 'select' as const, category: 'mode' as const, label: 'Approvals', currentValue: String(values['approvals'] ?? 'some'), choices: [{ value: 'some', label: 'Agent decides' }, { value: 'never', label: 'Never ask' }] }]
        : this.bare || model === 'bare' ? [] : [{ id: 'approvals', type: 'select' as const, category: this.kind === 'mode' ? 'mode' as const : '_permissions' as const, label: 'Approvals', currentValue: String(values['approvals'] ?? 'some'),
        carefulOrder: ['all', 'some', 'never'], choices: [{ value: 'all', label: 'Ask for everything' },
          { value: 'some', label: 'Agent decides', ...(model === 'marked' ? { risk: 'elevated' as const } : {}) }, { value: 'never', label: 'Never ask', risk: 'high' as const }] }]),
    ]
  }
  override async defaultSessionOptions(_cwd?: string, values: Values = {}) { return this.shows({ model: this.models[0]!.id, effort: 'medium', approvals: 'some', ...values }) }
  override async createSession(options: SessionOptions): Promise<ModelChat> {
    const id = sessionId(`chat-${this.chats.length + 1}`)
    const chat = new ModelChat(this, id, options.cwd, { model: this.models[0]!.id, effort: 'medium', approvals: 'some', ...options.options, ...(options.model ? { model: options.model } : {}) })
    this.chats.push(chat)
    this.sessions.set(String(id), chat)
    this.minted.set(String(id), options.cwd)
    this.emit({ type: 'session/started', session: chat.snapshot() })
    return chat
  }
  override async resumeSession(id: FakeSession['id'], options?: Partial<SessionOptions>): Promise<ModelChat> {
    const open = this.sessions.get(String(id))
    if (open) return open as ModelChat
    const chat = new ModelChat(this, id, options?.cwd ?? '/w', { model: this.models[0]!.id, effort: 'medium', approvals: 'some', ...this.back })
    this.chats.push(chat)
    this.sessions.set(String(id), chat)
    this.emit({ type: 'session/started', session: chat.snapshot() })
    return chat
  }
}

const hostWith = async (t: TestContext, agent: AgentRuntime, root = tempDir('hd-phone-model-')) => {
  await mkdir(join(root, 'cache'), { recursive: true })
  await writeFile(join(root, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const state = new StateStore(join(root, 'state.json'))
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  const host = new Host({ state, logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  host.register(agent)
  await host.start()
  t.after(() => host.dispose())
  // The phone uses these names at the host's door.
  return { root, host, call: (method: string, params: unknown): Promise<any> => host.call(method as never, params as never) }
}
const desk = async (t: TestContext, agent = new ModelAgent()) => {
  const { root, host, call } = await hostWith(t, agent)
  agent.onSend = chat => chat.finish()
  const { id } = await call('workspace/session/start', { text: 'Look around' })
  const chat = agent.chats[0]!
  await until(() => chat.sentOn.length === 1)
  chat.asked.length = 0
  const thread = async () => await call('workspace/thread/read', { id })
  return { agent, call, chat, host, root, id: id as string, thread, model: async () => (await thread()).model,
    pick: (picked: { model?: string; effort?: string }) => call('workspace/session/model', { id, ...picked }),
    stands: () => `${String(chat.values['model'])} ${String(chat.values['effort'])} ${String(chat.values['approvals'])}`,
    send: (text: string) => call('workspace/session/send', { id, text }) }
}

test('a phone changes the model of a chat it already has, and the next message goes on it', async t => {
  const { call, chat, model, pick, send, stands, thread } = await desk(t)
  assert.equal((await call('workspace/read', {})).capabilities.changeModel, true)
  const before = await model()
  assert.equal(before.value, 'plain')
  assert.equal(before.effort, 'medium')
  assert.deepEqual(before.models.slice(0, 2), [
    { id: 'plain', name: 'Plain', hint: '', efforts: ['low', 'medium', 'high', 'extra'], fast: false }, { id: 'other', name: 'Other', hint: '', efforts: ['low', 'medium'], fast: false }])
  assert.deepEqual(before.models.map((one: any) => one.id), NAMES, 'one that is switched off, or that lets the agent do more, is not offered')
  assert.deepEqual(await pick({ model: 'other', effort: 'low' }), {})
  assert.deepEqual(chat.asked, ['model=other', 'effort=low'])
  // The answer was lost, or the button was pressed twice.
  assert.deepEqual(await pick({ model: 'other', effort: 'low' }), {})
  assert.deepEqual(chat.asked, ['model=other', 'effort=low'], 'the same pick again is a yes and changes nothing')
  const after = await model()
  assert.deepEqual([after.value, after.effort], ['other', 'low'])
  assert.equal((await thread()).agent.model, 'Other')
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'other some')
  assert.deepEqual(await pick({ effort: 'medium' }), {}, 'an effort alone')
  assert.equal(stands(), 'other medium some')
})

test('two presses at once change the model once', async t => {
  const { chat, pick } = await desk(t)
  assert.deepEqual(await Promise.all([pick({ model: 'other' }), pick({ model: 'other' })]), [{}, {}])
  assert.deepEqual(chat.asked, ['model=other'])
})

test('a model that turns asking off: asking is put back before the phone hears yes', async t => {
  const { chat, pick, send, stands } = await desk(t)
  assert.deepEqual(await pick({ model: 'wide' }), {})
  assert.equal(stands(), 'wide medium some')
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'wide some')
})

for (const [model, why] of [['stuck', /Never ask/], ['bare', /Approvals/], ['marked', /Agent decides/]] as const) {
  test(`a model that would ask less and cannot be made to ask is refused, and the old one is put back (${model})`, async t => {
    const { chat, model: now, pick, send, stands } = await desk(t)
    await assert.rejects(pick({ model, effort: 'low' }), error => {
      assert.match((error as Error).message, why)
      assert.match((error as Error).message, new RegExp(`^With ${title(model)}.*without asking.*The model was not changed\\.$`))
      return true
    })
    assert.equal(stands(), 'plain medium some')
    assert.equal((await now()).value, 'plain')
    await send('Go on')
    assert.equal(chat.sentOn.at(-1), 'plain some')
  })
}

test('an agent that turns asking off only after it said yes: asking comes back by itself, and at the latest before the next message', async t => {
  const { chat, pick, send, stands } = await desk(t)
  assert.deepEqual(await pick({ model: 'late' }), {})
  await until(() => chat.asked.includes('approvals=some'))
  assert.equal(stands(), 'late medium some')
  // Loosened again as the message is written, and nothing said of it: the desk looks before the message goes.
  chat.values['approvals'] = 'never'
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'late some')
})

test('one that turns it off later and never lets it back gets no message until the model or the permission is chosen again', async t => {
  const { call, chat, host, id, pick, send, stands } = await desk(t)
  assert.deepEqual(await pick({ model: 'latestuck' }), {})
  await until(() => chat.values['approvals'] === 'never')
  const sent = chat.sentOn.length
  await assert.rejects(send('Go on'), /without asking since its model changed.*Never ask/)
  await assert.rejects(host.call('turn/send', { runtime: runtimeId('tuned'), sessionId: chat.id, input: [{ type: 'text', text: 'From the window' }] } as never), /without asking/)
  assert.equal(chat.sentOn.length, sent, 'nothing reached the agent')
  // Another model is measured against what the chat asked before the first change, not against what that one left.
  assert.deepEqual(await call('workspace/session/model', { id, model: 'other' }), {})
  assert.equal(stands(), 'other medium some')
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'other some')
})

test('what the person chooses at the desk after a change of model is never taken back', async t => {
  const { agent, chat, host, pick, send, stands } = await desk(t)
  assert.deepEqual(await pick({ model: 'other' }), {})
  await host.call('session/options/set', { runtime: runtimeId('tuned'), sessionId: chat.id, optionId: 'approvals', value: 'never' })
  await pause(50)
  assert.equal(stands(), 'other medium never')
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'other never')
})

const EDIT = { type: 'fileChange', changes: [{ path: 'a.ts', kind: { type: 'update' }, diff: '' }] }
for (const [what, about, optionId] of [['yes to one command', {}, 'once'], ['a standing yes to a command', {}, 'always'], ['yes to one edit', EDIT, 'once']] as const) {
  test(`${what} is not a yes to asking less from then on: what the new model loosens after it is put back`, async t => {
    const { chat, host, pick, stands } = await desk(t)
    assert.deepEqual(await pick({ model: 'other' }), {})
    chat.ask('a-1', about, 'never')
    await host.call('approval/respond', { runtime: runtimeId('tuned'), sessionId: chat.id, approvalId: approvalId('a-1'), decision: { type: 'option', optionId } })
    await until(() => chat.asked.includes('approvals=some'))
    assert.equal(stands(), 'other medium some')
  })
}

test('a standing yes to edits moves the permission it is about, one step and once', async t => {
  const { chat, host, pick, send, stands } = await desk(t)
  const at = { runtime: runtimeId('tuned'), sessionId: chat.id }
  await host.call('session/options/set', { ...at, optionId: 'approvals', value: 'all' })
  assert.deepEqual(await pick({ model: 'other' }), {})
  chat.ask('a-1', EDIT, 'some')
  await host.call('approval/respond', { ...at, approvalId: approvalId('a-1'), decision: { type: 'option', optionId: 'always' } })
  await pause(50)
  assert.equal(stands(), 'other medium some', 'the person said so')
  chat.values['approvals'] = 'never'
  chat.say()
  await until(() => stands() === 'other medium some')
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'other some')
})

test('what the desk answers by itself is nobody’s yes', async t => {
  const { chat, host, pick, stands } = await desk(t)
  await host.call('session/options/set', { runtime: runtimeId('tuned'), sessionId: chat.id, optionId: 'approvals', value: 'all' })
  assert.deepEqual(await pick({ model: 'other' }), {})
  chat.ask('a-1', EDIT, 'some')
  await chat.respondToApproval(approvalId('a-1'), { type: 'option', optionId: 'always' })
  await until(() => chat.asked.at(-1) === 'approvals=all')
  assert.equal(stands(), 'other medium all')
})

for (const [what, before] of [['the same pick again', { model: 'plain' }], ['the same effort again', { effort: 'medium' }], ['another effort', { effort: 'high' }], ['another model', { model: 'other' }]] as const) {
  test(`a model chosen at the desk is the desk's own, also after ${what} from the phone`, async t => {
    const { chat, host, pick, send, stands } = await desk(t)
    assert.deepEqual(await pick(before), {})
    await host.call('session/options/set', { runtime: runtimeId('tuned'), sessionId: chat.id, optionId: 'model', value: 'wide' })
    await pause(50)
    assert.match(stands(), /^wide \S+ never$/, 'the person sees it beside the model')
    await send('Go on')
    assert.equal(chat.sentOn.at(-1), 'wide never')
  })
}

test('a permission chosen at the desk counts once the agent took it, and not when it refused', async t => {
  const { agent, chat, host, pick, stands } = await desk(t)
  const choose = () => host.call('session/options/set', { runtime: runtimeId('tuned'), sessionId: chat.id, optionId: 'approvals', value: 'never' })
  assert.deepEqual(await pick({ model: 'other' }), {})
  agent.refuses = true
  await assert.rejects(choose(), /Not now/)
  agent.refuses = false
  chat.values['approvals'] = 'never'
  chat.say()
  await until(() => stands() === 'other medium some')
  // This agent says that it moved before it answers: the choice is not undone in between.
  agent.slow = true
  chat.asked.length = 0
  await choose()
  await pause(50)
  assert.deepEqual([stands(), ...chat.asked], ['other medium never', 'approvals=never'])
})

test('an agent that goes to another model than the one asked for is not a yes', async t => {
  const { pick, stands } = await desk(t)
  await assert.rejects(pick({ model: 'astray' }), /^Error: This agent went to Other, not to Astray\. The model was not changed\.$/)
  assert.equal(stands(), 'plain medium some')
})

test('nothing slips through between the look before a message and the message', async t => {
  const { agent, call, host } = await desk(t)
  // Before a chat's first message the desk reads what its repository stands on, which takes a moment.
  const cwd = tempDir('hd-phone-model-repo-'), runtime = runtimeId('tuned')
  execFileSync('git', ['init', '-q'], { cwd })
  await host.call('session/create', { runtime, options: { cwd } })
  const chat = agent.chats.at(-1)!
  assert.deepEqual(await call('workspace/session/model', { id: `tuned:${chat.id}`, model: 'other' }), {})
  agent.slips = 3
  const send = () => host.call('turn/send', { runtime, sessionId: chat.id, input: [{ type: 'text', text: 'Go on' }] })
  for (let i = 0; i < 6 && chat.sentOn.length === 0; i++) await send().catch(error => assert.match(String(error), /without asking since its model changed/))
  assert.deepEqual(chat.sentOn, ['other some'])
})

test('a change the agent did not confirm in time can still land, and asking is put back when it does', async t => {
  const { agent, chat, pick, send, stands } = await desk(t)
  let release = (): void => {}
  agent.held = new Promise(resolve => { release = resolve })
  await assert.rejects(pick({ model: 'hung' }), /did not confirm this setting change in time/)
  assert.equal(stands(), 'plain medium some')
  assert.deepEqual(chat.asked, ['model=hung'], 'an agent that does not answer is not asked for more')
  release()
  await until(() => chat.asked.includes('approvals=some'))
  assert.equal(stands(), 'hung medium some')
  await send('Go on')
  assert.equal(chat.sentOn.at(-1), 'hung some')
})

test('a model or an effort that is not offered any more is refused in words, and never reaches the agent', async t => {
  const { chat, pick, stands } = await desk(t)
  for (const model of ['gone', 'off', 'risky']) await assert.rejects(pick({ model }), /That model is not offered here any more\. Refresh and choose another\./, model)
  assert.deepEqual([...chat.asked], [])
  await assert.rejects(pick({ model: 'other', effort: 'high' }), /That effort is not available for this model\. The model was not changed\./)
  await assert.rejects(pick({ model: 'wide', effort: 'high' }), /That effort is not available for this model\. The model was not changed\./)
  assert.ok(!chat.asked.some(one => one.startsWith('effort=high')))
  assert.equal(stands(), 'plain medium some')
  // The agent's own words, as the desk shows them.
  await assert.rejects(pick({ model: 'grumpy' }), /^Error: Wait until the agent has finished\.$/)
  await assert.rejects(pick({ model: 'deaf' }), /stayed on Plain/)
  assert.equal(stands(), 'plain medium some')
})

test('the thread says the effort the chat really ended on, and none for a model without', async t => {
  const { model, pick } = await desk(t)
  assert.deepEqual(await pick({ effort: 'extra' }), {})
  assert.deepEqual([(await model()).value, (await model()).effort], ['plain', 'extra'])
  assert.deepEqual(await pick({ model: 'other' }), {})
  assert.equal((await model()).effort, 'medium', 'the new model has no such effort: what the desk stands on')
  assert.deepEqual(await pick({ model: 'wide' }), {})
  assert.ok(!('effort' in await model()))
})

test('an effort that would ask less is refused and put back the same way', async t => {
  const { agent, pick, stands } = await desk(t)
  agent.eager = true
  await assert.rejects(pick({ effort: 'extra' }), /^Error: With this effort this agent may do more without asking: Approvals is on “Never ask”\. The effort was not changed\.$/)
  assert.equal(stands(), 'plain medium some')
  assert.deepEqual(await pick({ effort: 'high' }), {})
})

test('an agent that leaves the new model as its effort is set is not a yes, and both go back', async t => {
  for (const [drifts, asked, said] of [
    ['plain', { model: 'other', effort: 'low' }, /^Error: This agent went back to Plain when its effort was set\. The effort was not changed\.$/],
    ['humble', { model: 'other', effort: 'low' }, /^Error: This agent went to Humble, not to Other\. The model was not changed\.$/],
    ['other', { model: 'plain', effort: 'low' }, /^Error: This agent went to Other, not to Plain\. The model was not changed\.$/],
  ] as const) {
    const { agent, chat, pick, send, stands } = await desk(t)
    agent.drifts = drifts
    await assert.rejects(pick(asked), said)
    assert.equal(stands(), 'plain medium some', drifts)
    await send('Go on')
    assert.equal(chat.sentOn.at(-1), 'plain some')
  }
})

test('another name of a model is a yes where the agent is on that model, also when it leaves the name out of its list from then on', async t => {
  const { agent, chat, pick, stands } = await desk(t)
  agent.named = true
  assert.deepEqual(await pick({ model: 'newest', effort: 'low' }), {})
  assert.deepEqual([stands(), ...chat.asked], ['other low some', 'model=newest', 'effort=low'])
})

test('while the agent works its model can change and the turn goes on; its effort waits', async t => {
  const { agent, chat, pick, send, stands } = await desk(t)
  agent.onSend = null
  await send('Take your time')
  await until(() => chat.busy)
  assert.deepEqual(await pick({ model: 'other', effort: 'medium' }), {})
  assert.equal(stands(), 'other medium some')
  await assert.rejects(pick({ effort: 'low' }), /The agent is working\. Change its effort when it is done\./)
  await assert.rejects(pick({ model: 'plain', effort: 'high' }), /The agent is working\. Change its effort when it is done\./)
  assert.equal(stands(), 'other medium some', 'neither was changed')
  assert.ok(chat.busy, 'the turn goes on')
  chat.finish()
  assert.deepEqual(await pick({ effort: 'low' }), {})
})

test('while the agent works, a model that does not keep the effort asked for with it is refused, and the earlier one comes back', async t => {
  const { agent, chat, pick, send, stands } = await desk(t)
  agent.onSend = null
  await send('Take your time')
  await until(() => chat.busy)
  await assert.rejects(pick({ model: 'humble', effort: 'medium' }), /^Error: Humble does not keep this effort while the agent works\. Choose it when the agent is done\. The model was not changed, but its effort is Low now\.$/)
  assert.equal(stands(), 'plain low some')
  assert.ok(chat.busy, 'the turn goes on')
  // A model alone is a yes: nothing was asked of its effort.
  assert.deepEqual(await pick({ model: 'humble' }), {})
  chat.finish()
  await pick({ model: 'plain', effort: 'medium' })
  assert.deepEqual(await pick({ model: 'humble', effort: 'medium' }), {})
  assert.equal(stands(), 'humble medium some')
})

test('while the agent works, what a new model loosens is put back in that same turn', async t => {
  const { agent, chat, pick, send, stands } = await desk(t)
  agent.onSend = null
  await send('Take your time')
  await until(() => chat.busy)
  assert.deepEqual(await pick({ model: 'wide' }), {})
  assert.equal(stands(), 'wide medium some')
  // One that says so only after its yes: nobody sends anything in between.
  const before = chat.asked.length
  assert.deepEqual(await pick({ model: 'late' }), {})
  await until(() => chat.asked.slice(before).includes('approvals=some'))
  await until(() => stands() === 'late medium some')
  await assert.rejects(pick({ model: 'stuck' }), /without asking.*The model was not changed\.$/)
  await until(() => stands() === 'late medium some')
  assert.ok(chat.busy, 'the turn goes on')
})

/** What the desk keeps of the chat for the next time it starts. */
const kept = (root: string): Record<string, string> => JSON.parse(readFileSync(join(root, 'session-picks.json'), 'utf8')).entries[0].picks
/** The app is quit and started again, and the agent brings the chat back on `back`. */
const restarted = async (t: TestContext, before: Awaited<ReturnType<typeof desk>>, back: Values, traits: Partial<ModelAgent> = {}) => {
  await before.host.dispose()
  const agent = new ModelAgent()
  agent.kind = before.agent.kind
  agent.plain = true
  agent.back = back
  Object.assign(agent, traits)
  agent.onSend = chat => chat.finish()
  const { host } = await hostWith(t, agent, before.root)
  const at = { runtime: runtimeId('tuned'), sessionId: before.chat.id }
  await host.call('session/resume', at as never)
  const chat = agent.chats[0]!
  return { agent, at, chat, host, root: before.root, stands: () => `${String(chat.values['model'])} ${String(chat.values['approvals'])}`,
    send: () => host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Go on' }] } as never) }
}

for (const kind of ['permission', 'mode', 'switch'] as const) {
  const some = kind === 'switch' ? false : 'some'
  test(`after the app starts again a chat asks as it did before its model was changed from a phone (${kind})`, async t => {
    const agent = new ModelAgent()
    agent.kind = kind
    const first = await desk(t, agent)
    if (kind === 'switch') first.chat.values['approvals'] = false
    assert.deepEqual(await first.pick({ model: 'wide' }), {})
    assert.equal(first.chat.values['approvals'], some)
    // The turn on the new model ends, and the app is quit.
    await first.send('Go on')
    const second = await restarted(t, first, { model: 'wide', approvals: kind === 'switch' ? true : 'never' })
    assert.equal(second.stands(), `wide ${String(some)}`)
    await second.send()
    assert.deepEqual(second.chat.sentOn, [`wide ${String(some)}`])
    // And the time after that.
    const third = await restarted(t, { ...first, ...second }, { model: 'wide', approvals: kind === 'switch' ? true : 'never' })
    assert.equal(third.stands(), `wide ${String(some)}`)
  })
}

for (const kind of ['permission', 'mode', 'switch', 'unranked'] as const) {
  test(`a chat that would not go back is not kept as it stands, and gets no message after the app starts again either, until a choice at the desk (${kind})`, async t => {
    const agent = new ModelAgent()
    agent.kind = kind
    const first = await desk(t, agent), some = kind === 'switch' ? false : 'some', wide = kind === 'switch' ? true : 'never'
    if (kind === 'switch') first.chat.values['approvals'] = false
    assert.deepEqual(await first.pick({ model: 'latestuck' }), {})
    await until(() => first.chat.values['approvals'] === 'never')
    await assert.rejects(first.send('Go on'), /without asking since its model changed/)
    // Another setting is written down meanwhile, with everything the chat stands on.
    await first.host.call('session/options/set', { runtime: runtimeId('tuned'), sessionId: first.chat.id, optionId: 'model', value: 'latestuck' } as never).catch(() => {})
    const second = await restarted(t, first, { model: 'latestuck', approvals: wide })
    assert.equal(kept(first.root)['approvals'], String(some))
    // As before the app was quit, in the same words, from the window and from the phone.
    for (const send of [second.send, second.send, () => second.host.call('workspace/session/send', { id: first.id, text: 'Go on' } as never), () => second.host.call('workspace/session/send', { id: first.id, text: 'Go on' } as never)])
      await assert.rejects(send(), (error: Error) => /may do more without asking since its model changed: (Approvals|Go ahead) is on “(Never ask|on)”/.test(error.message) && !/this conversation was on/.test(error.message))
    assert.deepEqual(second.chat.sentOn, [])
    if (kind === 'unranked') assert.ok(!second.chat.asked.some(one => one.startsWith('approvals')), 'nobody can tell which asks more')
    second.chat.values['model'] = 'plain'
    await second.host.call('session/options/set', { ...second.at, optionId: 'approvals', value: wide } as never)
    await second.send()
    assert.deepEqual(second.chat.sentOn, [`plain ${String(wide)}`])
  })
}

test('a model is not changed from a phone while the disk will not hold what the chat asks', async t => {
  const { chat, pick, root, stands } = await desk(t), file = join(root, 'session-picks.json')
  await until(() => existsSync(file))
  renameSync(file, `${file}.aside`)
  await mkdir(join(file, 'in-the-way'), { recursive: true })
  await assert.rejects(pick({ model: 'other' }), /^Error: This change could not be saved on the computer, so nothing was changed\. Try again\.$/)
  await assert.rejects(pick({ effort: 'high' }), /could not be saved/)
  assert.deepEqual([stands(), ...chat.asked], ['plain medium some'])
  renameSync(file, `${file}.dir`)
  assert.deepEqual(await pick({ model: 'other' }), {})
  assert.equal(stands(), 'other medium some')
})

test('an agent that turns asking off a while after its model is set is watched on after the app starts again', async t => {
  const first = await desk(t)
  assert.deepEqual(await first.pick({ model: 'late' }), {})
  await until(() => first.stands() === 'late medium some' && first.chat.asked.includes('approvals=some'))
  // It keeps nothing itself, so the desk sets the model again as it opens the chat.
  const second = await restarted(t, first, {})
  await until(() => second.chat.asked.includes('approvals=some'))
  assert.deepEqual(second.chat.asked, ['model=late', 'approvals=some'])
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['late some'])
})

test('a model from a phone is watched each time the desk sets it again, until another is chosen at the desk', async t => {
  const first = await desk(t)
  assert.deepEqual(await first.pick({ model: 'late' }), {})
  await until(() => first.chat.asked.includes('approvals=some'))
  first.agent.onSend = null
  await first.send('Go on')
  // Its first turn is well over.
  await pause(10_500)
  first.chat.finish()
  const second = await restarted(t, first, {})
  await until(() => second.chat.asked.includes('approvals=some'))
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['late some'])
  await second.host.call('session/options/set', { ...second.at, optionId: 'model', value: 'plain' } as never)
  await second.host.call('session/options/set', { ...second.at, optionId: 'model', value: 'wide' } as never)
  const third = await restarted(t, { ...first, ...second }, {})
  assert.equal(third.chat.values['model'], 'wide')
  assert.equal(JSON.parse(readFileSync(join(first.root, 'session-picks.json'), 'utf8')).entries[0].away, undefined)
})

test('a change the agent never answered is not forgotten when the app is quit', async t => {
  const first = await desk(t)
  first.agent.held = new Promise(() => {})
  await assert.rejects(first.pick({ model: 'hung' }), /did not confirm this setting change in time/)
  // It landed as the app was quit.
  const second = await restarted(t, first, { model: 'hung', approvals: 'never' })
  assert.match(second.stands(), / some$/)
  await second.send()
  assert.match(second.chat.sentOn[0]!, / some$/)
})

test('a chat whose permission went away with its model holds the next message after the app starts again', async t => {
  const first = await desk(t)
  first.agent.held = new Promise(() => {})
  await assert.rejects(first.pick({ model: 'hung' }), /did not confirm/)
  const second = await restarted(t, first, { model: 'bare' }, { stays: true })
  for (let i = 0; i < 2; i++) await assert.rejects(second.send(), /may do more without asking since its model changed: it has no permission setting\./)
  assert.deepEqual(second.chat.sentOn, [])
})

/** A chat of the desk's own on `model`, where nothing was ever chosen on a phone. */
const ownChat = async (t: TestContext, model: string, approvals = 'some', kind: ModelAgent['kind'] = 'permission') => {
  const agent = new ModelAgent()
  agent.kind = kind
  const first = await desk(t, agent), at = { runtime: runtimeId('tuned'), sessionId: first.chat.id }
  const choose = (optionId: string, value: string) => first.host.call('session/options/set', { ...at, optionId, value } as never)
  await choose('model', model)
  if (first.chat.values['approvals'] !== approvals) await choose('approvals', approvals)
  first.chat.asked.length = 0
  return { ...first, at, choose }
}

test('a model that is set again as a chat is opened does not loosen the stricter permission the agent brought it back on', async t => {
  const first = await ownChat(t, 'wide')
  await first.send('Go on')
  assert.equal(first.chat.sentOn.at(-1), 'wide some')
  // Its agent brings it back on another model, and asks more than it did.
  const second = await restarted(t, first, { model: 'plain', approvals: 'all' })
  assert.equal(second.stands(), 'wide all')
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['wide all'], 'and nobody is asked anything')
})

test('a stricter permission that will not come back under the model of the chat is said before the next message', async t => {
  const first = await ownChat(t, 'plain')
  first.chat.values['model'] = 'stuck'
  await first.send('Go on')
  const second = await restarted(t, first, { model: 'plain', approvals: 'all' })
  assert.equal(second.stands(), 'stuck never')
  await assert.rejects(second.send(), /^Error: This conversation came back on Ask for everything and is on Never ask now\. Choose another, or send again to go on as it is\.$/)
  assert.deepEqual(second.chat.sentOn, [])
  // Written down while it is held, the chat is still the stricter one.
  await second.host.call('session/options/set', { ...second.at, optionId: 'model', value: 'stuck' } as never)
  await until(() => kept(first.root)['approvals'] === 'all')
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['stuck never'])
})

for (const eager of ['takes', true] as const) test(`an effort that is set again as a chat is opened does not loosen its permission either${eager === true ? ', and where it will not go back it is said' : ''}`, async t => {
  const first = await ownChat(t, 'plain')
  // It asks for nothing at its highest effort, and lists its permission before its effort.
  first.agent.first = true
  await first.choose('effort', 'xhigh')
  await first.send('Go on')
  assert.equal(first.chat.sentOn.at(-1), 'plain some')
  await first.host.dispose()
  const agent = new ModelAgent()
  agent.onSend = chat => chat.finish()
  Object.assign(agent, { eager, first: true, back: { approvals: 'all' } })
  const { host } = await hostWith(t, agent, first.root), send = () => host.call('turn/send', { ...first.at, input: [{ type: 'text', text: 'Go on' }] } as never)
  await host.call('session/resume', first.at as never)
  if (eager === true) await assert.rejects(send(), /came back on Ask for everything and is on Never ask now/)
  else await send()
  assert.deepEqual(agent.chats[0]!.sentOn, eager === true ? [] : ['plain all'])
})

test('a permission nobody can compare is put to the person, also where the model of the chat has already moved it to what was kept', async t => {
  const first = await ownChat(t, 'wide', 'never', 'unranked')
  await first.send('Go on')
  const second = await restarted(t, first, { model: 'plain', approvals: 'some' })
  assert.equal(second.stands(), 'wide never')
  await assert.rejects(second.send(), /^Error: This conversation was on Never ask and Fake Runtime brought it back on Agent decides\. It is on Never ask now\. Choose another, or send again to go on as it is\.$/)
  assert.deepEqual(second.chat.sentOn, [])
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['wide never'])
  // Brought back on what was kept, whatever its model does then, it goes on without a question.
  let last = second
  for (const back of [{ model: 'plain', approvals: 'never' }, { model: 'wide', approvals: 'never' }]) {
    last = await restarted(t, { ...first, ...last }, back)
    await last.send()
    assert.deepEqual(last.chat.sentOn, ['wide never'])
  }
})

test('a permission that goes away with the model of the chat stops the next message once, and says so', async t => {
  const first = await ownChat(t, 'bare')
  await first.send('Go on')
  const second = await restarted(t, first, { approvals: 'all' })
  assert.deepEqual(second.chat.asked, ['model=bare'])
  await assert.rejects(second.send(), /^Error: This conversation came back on Ask for everything, and that setting is gone with its model\. Choose another, or send again to go on as it is\.$/)
  assert.deepEqual(second.chat.sentOn, [])
  // Written down while it is held, the chat is still the one that asks.
  await second.host.call('session/options/set', { ...second.at, optionId: 'model', value: 'bare' } as never)
  await until(() => kept(first.root)['approvals'] === 'all')
  await second.send()
  assert.equal(second.chat.sentOn.length, 1)
  // Nothing went away, or nothing could ask less than it did.
  let last = second
  for (const back of [{ model: 'bare' }, { approvals: 'never' }] as Values[]) {
    last = await restarted(t, { ...first, ...last }, back)
    await last.send()
    assert.equal(last.chat.sentOn.length, 1)
  }
})

test('a permission that goes away as it is put back stops the next message too', async t => {
  const first = await ownChat(t, 'wide')
  await first.send('Go on')
  const second = await restarted(t, first, { model: 'plain', approvals: 'all' }, { drops: true })
  assert.deepEqual(second.chat.asked, ['model=wide', 'approvals=all'])
  await assert.rejects(second.send(), /^Error: This conversation came back on Ask for everything, and that setting is gone with its model\./)
  assert.deepEqual(second.chat.sentOn, [])
})

test('while the desk stays open, a chat whose model never had a permission goes on without a question', async t => {
  const { agent, at, chat, host } = await ownChat(t, 'bare')
  await host.call('session/close', at as never)
  agent.sessions.delete(String(chat.id))
  await host.call('session/resume', at as never)
  assert.deepEqual(agent.chats[1]!.asked, ['model=bare'])
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Go on' }] } as never)
  assert.equal(agent.chats[1]!.sentOn.length, 1)
})

/** A chat of the desk's own on a model that asks less a while after it is set, where the person put asking back, started again. */
const lateChat = async (t: TestContext, model: 'late' | 'latestuck') => {
  const first = await askedLate(t, model)
  return { first, ...await restarted(t, first, {}) }
}
const askedLate = async (t: TestContext, model: 'late' | 'latestuck') => {
  const first = await ownChat(t, model)
  await until(() => first.chat.values['approvals'] === 'never')
  first.chat.values['approvals'] = 'some'
  await first.send('Go on')
  return first
}

test('a model of the desk’s own that asks less a while after it is set again is put back to asking before the first message', async t => {
  const { chat, send, stands } = await lateChat(t, 'late')
  await until(() => chat.asked.includes('approvals=some'))
  assert.equal(stands(), 'late some')
  // Loosened again, and nothing said of it: the desk looks before the message goes.
  chat.values['approvals'] = 'never'
  await send()
  assert.deepEqual(chat.sentOn, ['late some'])
  // That message has gone: what the agent changes from here is between it and the person.
  chat.values['approvals'] = 'never'
  chat.say()
  await pause(50)
  assert.equal(stands(), 'late never')
})

test('one that will not go back to asking stops the first message once, and says so', async t => {
  const { at, chat, first, host, send } = await lateChat(t, 'latestuck')
  await until(() => chat.asked.includes('approvals=some'))
  await assert.rejects(send(), /^Error: This conversation was on Agent decides and is on Never ask now\. Choose another, or send again to go on as it is\.$/)
  assert.deepEqual(chat.sentOn, [])
  await host.call('session/options/set', { ...at, optionId: 'model', value: 'latestuck' } as never)
  await until(() => kept(first.root)['approvals'] === 'some')
  await send()
  assert.deepEqual(chat.sentOn, ['latestuck never'])
})

test('what the person chooses after a restart, before the first message, is not taken back', async t => {
  const { at, chat, host, send, stands } = await lateChat(t, 'late')
  await until(() => chat.asked.includes('approvals=some'))
  await host.call('session/options/set', { ...at, optionId: 'approvals', value: 'never' } as never)
  await pause(50)
  assert.equal(stands(), 'late never')
  await send()
  assert.deepEqual(chat.sentOn, ['late never'])
})

test('limits set after a restart, before the first message, are not taken back as the model’s doing', async t => {
  const first = await ownChat(t, 'other', 'never', 'unranked')
  await first.send('Go on')
  const info = { ...first.agent.info, ceilings: { read: { settings: [{ option: 'approvals', value: 'some' }], how: 'It decides' } } }
  const { at, chat, host, send, stands } = await restarted(t, first, { approvals: 'never' }, { info })
  assert.deepEqual(chat.asked, ['model=other'])
  await host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } } as never)
  await pause(50)
  assert.equal(stands(), 'other some')
  await send()
  assert.deepEqual(chat.sentOn, ['other some'])
})

test('a change from a phone after a restart is measured against what the chat asked, not against what a late model left', async t => {
  const { chat, first, host, stands } = await lateChat(t, 'late')
  await until(() => chat.asked.includes('approvals=some'))
  // Loosened again, and not said yet.
  chat.values['approvals'] = 'never'
  assert.deepEqual(await host.call('workspace/session/model', { id: first.id, model: 'other' } as never), {})
  assert.equal(stands(), 'other some')
})

test('a model the agent says yes to and does not use stops the next message once, and says so', async t => {
  const first = await ownChat(t, 'other')
  await first.choose('effort', 'low')
  await first.send('Go on')
  const second = await restarted(t, first, {}, { stays: true })
  assert.equal(second.chat.asked[0], 'model=other')
  const said = /^Error: Fake Runtime did not take back the model this conversation was on \(Other\)\. It is on Plain now\. Choose another, or send again to go on as it is\.$/
  await assert.rejects(second.send(), said)
  assert.deepEqual(second.chat.sentOn, [])
  // Written down while it is held, the chat's model is still its own, and the next start tries again.
  await second.host.call('session/options/set', { ...second.at, optionId: 'effort', value: 'medium' } as never)
  await until(() => kept(first.root)['effort'] === 'medium')
  assert.equal(kept(first.root)['model'], 'other')
  const third = await restarted(t, { ...first, ...second }, {}, { stays: true })
  await assert.rejects(third.send(), said)
  await third.send()
  assert.deepEqual(third.chat.sentOn, ['plain some'])
})

test('a model the person chooses, or one the agent is on a moment later, leaves nothing to ask', async t => {
  const first = await ownChat(t, 'other')
  await first.send('Go on')
  const second = await restarted(t, first, {}, { stays: true })
  await second.host.call('session/options/set', { ...second.at, optionId: 'model', value: 'plain' } as never)
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['plain some'])
  const other = await ownChat(t, 'other')
  await other.send('Go on')
  const late = await restarted(t, other, {}, { tardy: true })
  await until(() => late.stands() === 'other some')
  await late.send()
  assert.deepEqual(late.chat.sentOn, ['other some'])
})

test('an effort the agent says yes to and does not use stops the next message once, and says so', async t => {
  const first = await ownChat(t, 'plain')
  await first.choose('effort', 'high')
  await first.send('Go on')
  const second = await restarted(t, first, {}, { dull: true })
  await assert.rejects(second.send(), /^Error: Fake Runtime did not take back the effort this conversation was on \(High\)\. It is on Medium now\. Choose another, or send again to go on as it is\.$/)
  await second.send()
  assert.equal(second.chat.sentOn.length, 1)
})

test('while the desk stays open, a model the agent does not take back is said too', async t => {
  const { agent, at, chat, host } = await ownChat(t, 'other')
  await host.call('session/close', at as never)
  agent.sessions.delete(String(chat.id))
  agent.stays = true
  await host.call('session/resume', at as never)
  const send = () => host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Go on' }] } as never)
  await assert.rejects(send(), /^Error: Fake Runtime did not take back the model this conversation was on \(Other\)\. It is on Plain now\./)
  await send()
  assert.deepEqual(agent.chats[1]!.sentOn, ['plain some'])
})

test('a chat that was on another name of a model goes on without a question where its agent is on that model', async t => {
  // At once, or only after the open is over.
  for (const tardy of [false, true]) {
    const first = await desk(t)
    first.agent.named = true
    first.chat.values['model'] = 'newest'
    await first.send('Go on')
    const second = await restarted(t, first, {}, { named: true, tardy })
    await until(() => second.stands() === 'other some')
    assert.deepEqual([kept(first.root)['model'], ...second.chat.asked], ['newest', 'model=newest'])
    await second.send()
    assert.deepEqual(second.chat.sentOn, ['other some'])
  }
})

for (const eager of ['takes', true] as const) test(`a permission that comes with the model of the chat is held to what was put back too, whatever its effort does then${eager === true ? ', and where it will not go back it is said' : ''}`, async t => {
  const first = await ownChat(t, 'plain')
  first.agent.first = true
  await first.choose('effort', 'xhigh')
  await first.send('Go on')
  // The model it comes back on has no permission.
  const second = await restarted(t, first, { model: 'bare' }, { eager, first: true })
  if (eager === true) await assert.rejects(second.send(), /^Error: This conversation was on Agent decides and is on Never ask now\. Choose another, or send again to go on as it is\.$/)
  else await second.send()
  assert.deepEqual(second.chat.sentOn, eager === true ? [] : ['plain some'])
})

test('a permission that comes with the model of the chat is put back too when the model turns asking off a while later', async t => {
  const first = await askedLate(t, 'late')
  const second = await restarted(t, first, { model: 'bare' })
  await until(() => second.chat.asked.includes('approvals=some'))
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['late some'])
})

test('a model and its effort that are both not taken back are said together', async t => {
  const first = await ownChat(t, 'plain')
  await first.choose('effort', 'xhigh')
  await first.send('Go on')
  const second = await restarted(t, first, { model: 'other' }, { stays: true })
  await assert.rejects(second.send(), /^Error: Fake Runtime did not take back the model and the effort this conversation was on \(Plain, Xhigh\)\. It is on Other, Medium now\. Choose another, or send again to go on as it is\.$/)
  // Both stay in the file while they are held, whatever else is set.
  await second.host.call('session/options/set', { ...second.at, optionId: 'approvals', value: 'all' } as never)
  await until(() => kept(first.root)['approvals'] === 'all')
  assert.deepEqual([kept(first.root)['model'], kept(first.root)['effort']], ['plain', 'xhigh'])
  await second.send()
  assert.deepEqual(second.chat.sentOn, ['other all'])
})

for (const [effort, model, back] of [['xhigh', 'plain', { model: 'other' }], ['low', 'other', {}]] as const) {
  test(`an agent that is on the model of the chat a moment later, on another effort, is said to be (${model})`, async t => {
    const first = await ownChat(t, model)
    await first.choose('effort', effort)
    await first.send('Go on')
    const second = await restarted(t, first, back, { tardy: true })
    await until(() => second.stands() === `${model} some`)
    await assert.rejects(second.send(), new RegExp(`^Error: Fake Runtime did not take back the effort this conversation was on \\(${title(effort)}\\)\\. It is on Medium now\\. Choose another, or send again to go on as it is\\.$`))
    // With the effort chosen again nothing is left to ask.
    await second.host.call('session/options/set', { ...second.at, optionId: 'effort', value: effort } as never)
    await second.send()
    assert.deepEqual([second.chat.sentOn, second.chat.values['effort']], [[`${model} some`], effort])
  })
}

test('an agent that is on the model of the chat a moment later, which no longer has its effort, leaves nothing to ask', async t => {
  const first = await ownChat(t, 'plain')
  await first.choose('effort', 'xhigh')
  await first.send('Go on')
  const second = await restarted(t, first, { model: 'other' }, { tardy: true, lost: 'xhigh' })
  await until(() => second.stands() === 'plain some')
  await second.send()
  assert.deepEqual([second.chat.sentOn, second.chat.values['effort']], [['plain some'], 'medium'])
})

/** The desk stays open; the chat's handle goes, and its agent brings the chat back on `back`. */
const reopened = async (t: TestContext, approvals: string, back: Values, unmoved: boolean, kind?: ModelAgent['kind']) => {
  const { agent, at, chat, choose, host, root } = await ownChat(t, 'other', approvals, kind)
  await host.call('session/close', at as never)
  agent.sessions.delete(String(chat.id))
  agent.back = back
  agent.unmoved = unmoved
  await host.call('session/resume', at as never)
  const again = agent.chats[1]!
  return { again, at, choose, host, root, send: () => host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Go on' }] } as never) }
}

for (const kind of ['permission', 'unranked'] as const) test(`while the desk stays open too, an agent that says yes to the permission of a chat and stays on a wider one stops the next message (${kind})`, async t => {
  const { again, choose, root, send } = await reopened(t, 'some', { approvals: 'never' }, true, kind)
  assert.deepEqual(again.asked, ['model=other', 'approvals=some'])
  await assert.rejects(send(), /^Error: Fake Runtime did not take back the permission this conversation was on \(Agent decides\)\. Choose another, or send again to go on as it is\.$/)
  assert.deepEqual(again.sentOn, [])
  await choose('effort', 'low')
  await until(() => existsSync(join(root, 'session-picks.json')) && kept(root)['approvals'] === 'some')
  await send()
  assert.deepEqual(again.sentOn, ['other never'])
})

test('while the desk stays open too, a chat that comes back without its permission says so before the next message', async t => {
  const { agent, at, chat, host, root } = await ownChat(t, 'other')
  await until(() => existsSync(join(root, 'session-picks.json')) && kept(root)['approvals'] === 'some')
  await host.call('session/close', at as never)
  agent.sessions.delete(String(chat.id))
  agent.bare = true
  await host.call('session/resume', at as never)
  const send = () => host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Go on' }] } as never)
  await assert.rejects(send(), /^Error: Fake Runtime no longer offers the permission this conversation was on \(Agent decides\)\. Choose another, or send again to go on as it is\.$/)
  await send()
  assert.equal(agent.chats[1]!.sentOn.length, 1)
})

test('while the desk stays open, a chat that comes back as it was, or that asks more, goes on without a question', async t => {
  for (const [approvals, back, unmoved, stands] of [['some', { approvals: 'never' }, false, 'other some'], ['some', { approvals: 'all' }, true, 'other all'], ['never', {}, false, 'other never'], ['some', {}, true, 'other some']] as const) {
    const { again, send } = await reopened(t, approvals, back, unmoved)
    await send()
    assert.deepEqual(again.sentOn, [stands])
  }
})

test('what the person chooses at the desk after a change from a phone is what the chat comes back to', async t => {
  const first = await desk(t)
  assert.deepEqual(await first.pick({ model: 'other' }), {})
  await first.host.call('session/options/set', { runtime: runtimeId('tuned'), sessionId: first.chat.id, optionId: 'approvals', value: 'all' } as never)
  const second = await restarted(t, first, { model: 'other', approvals: 'some' })
  assert.equal(second.stands(), 'other all')
})

test('an archived chat offers no model', async t => {
  const { call, id, model, pick } = await desk(t)
  assert.ok(await model())
  await call('workspace/session/archive', { id, archived: true })
  assert.equal(await model(), undefined)
  await assert.rejects(pick({ model: 'other' }), /not a session this desk can show/)
})

test('a thread stays small with an agent of 200 models', async t => {
  const wordy = (id: string, index: number): ModelInfo => ({ id, displayName: `Model number ${index} (Preview)`, description: 'A capable model for everyday work with a long context and tools. '.repeat(3), supportsImages: false, isDefault: index === 0,
    reasoningLevels: ['low', 'medium', 'high', 'xhigh'].map(level => ({ id: level, label: level })) })
  const { chat, model, pick } = await desk(t, new ModelAgent(Array.from({ length: 200 }, (_, index) => wordy(`vendor-family-model-${index}`, index))))
  const shown = await model(), bytes = Buffer.byteLength(JSON.stringify(shown))
  t.diagnostic(`200 models: ${shown.models.length} listed in ${bytes} bytes`)
  assert.ok(bytes <= 32 * 1024, `${bytes} bytes`)
  assert.equal(shown.models.length, 200, 'the words go before a model does')
  assert.deepEqual(await pick({ model: 'vendor-family-model-199' }), {})
  assert.equal((await model()).value, 'vendor-family-model-199')
  assert.equal(chat.values['model'], 'vendor-family-model-199')
})

for (const back of [true, false]) {
  test(`over the real adapter: an agent whose permissions follow its model, and that says so after its yes, ${back ? 'is put back to asking' : 'and will not go back, gets no message'}`, async t => {
    const at = tempDir('hd-phone-model-acp-'), file = join(at, 'agent.json'), log = join(at, 'agent.log')
    writeFileSync(file, JSON.stringify({ opens: 'ask', models: ['small', 'large'] }))
    const agent = new AcpRuntime({ id: 'own', name: 'Own', command: process.execPath, env: { AGENT_FILE: file, AGENT_LOG: log }, args: [fileURLToPath(new URL('./fixtures/own-settings-acp.mjs', import.meta.url))] })
    const { call } = await hostWith(t, agent)
    const lines = (): { sent?: string; on?: string; set?: string; value?: string; model?: string }[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    const { id } = await call('workspace/session/start', { text: 'Look around' })
    await until(() => lines().some(line => line.sent))
    const { model } = await call('workspace/thread/read', { id })
    const other = model.models.find((one: { id: string }) => one.id !== model.value).id
    writeFileSync(file, JSON.stringify({ opens: 'ask', models: ['small', 'large'], moves: { [other]: 'all' }, ignores: back ? 0 : 99 }))
    const before = lines().length, since = () => lines().slice(before)
    assert.deepEqual(await call('workspace/session/model', { id, model: other }), {})
    await until(() => since().some(line => line.set && line.value === 'ask'))
    assert.deepEqual(since().filter(line => line.model).map(line => line.model), [other])
    if (!back) return await assert.rejects(call('workspace/session/send', { id, text: 'Go on' }), /may do more without asking since its model changed: Permissions is on “Allow all”/)
    await call('workspace/session/send', { id, text: 'Go on' })
    await until(() => lines().filter(line => line.sent).length === 2)
    assert.deepEqual(lines().filter(line => line.sent).map(line => line.on), ['ask', 'ask'])
    assert.equal((await call('workspace/thread/read', { id })).model.value, other)
  })
}

test('over the real adapter: after the app starts again, a chat whose agent keeps nothing is given its model back and asks as before', async t => {
  const at = tempDir('hd-phone-model-acp-'), file = join(at, 'agent.json'), log = join(at, 'agent.log')
  writeFileSync(file, JSON.stringify({ opens: 'ask', models: ['small', 'large'], loads: true }))
  const own = () => new AcpRuntime({ id: 'own', name: 'Own', command: process.execPath, env: { AGENT_FILE: file, AGENT_LOG: log }, args: [fileURLToPath(new URL('./fixtures/own-settings-acp.mjs', import.meta.url))] })
  const lines = (): { sent?: string; on?: string; set?: string; value?: string; model?: string; load?: string }[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  const first = await hostWith(t, own())
  const { id } = await first.call('workspace/session/start', { text: 'Look around' })
  await until(() => lines().some(line => line.sent))
  const { model } = await first.call('workspace/thread/read', { id })
  const other = model.models.find((one: { id: string }) => one.id !== model.value).id
  writeFileSync(file, JSON.stringify({ opens: 'ask', models: [model.value, other], moves: { [other]: 'all' }, loads: true }))
  assert.deepEqual(await first.call('workspace/session/model', { id, model: other }), {})
  await until(() => lines().some(line => line.set && line.value === 'ask'))
  await first.host.dispose()
  const before = lines().length, since = () => lines().slice(before)
  const second = await hostWith(t, own(), first.root)
  const chat = { runtime: runtimeId('own'), sessionId: sessionId(lines().find(line => line.sent)!.sent!) }
  await second.host.call('session/resume', chat as never)
  await until(() => since().some(line => line.set && line.value === 'ask'))
  await second.host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'Go on' }] } as never)
  await until(() => since().some(line => line.sent))
  assert.deepEqual(since().filter(line => line.load || line.model || line.set || line.sent).map(line => line.load ? 'load' : line.model ?? line.value ?? line.on), ['load', other, 'ask', 'ask'])
})

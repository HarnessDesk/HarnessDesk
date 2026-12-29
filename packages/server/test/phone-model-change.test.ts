import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { approvalId, type Approval, type ApprovalDecision, runtimeId, sessionId, type AgentRuntime, type ConfigOption, type ModelInfo, type OptionValue, type SessionOptions, type UserContent } from '@harnessdesk/protocol'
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
const LEVELS: Record<string, readonly string[]> = { plain: ['low', 'medium', 'high', 'xhigh'], other: ['low', 'medium'] }
const NAMES = ['plain', 'other', 'wide', 'stuck', 'bare', 'marked', 'late', 'latestuck', 'hung', 'grumpy', 'deaf', 'astray']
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
  say(): void { this.by.emit({ type: 'session/options', sessionId: this.id, options: this.options() }) }
  override async setOption(id: string, value: OptionValue): Promise<void> {
    this.asked.push(`${id}=${String(value)}`)
    const model = String(this.values['model'])
    if (id === 'approvals' && (['stuck', 'latestuck'].includes(model) || this.by.eager && this.values['effort'] === 'xhigh')) return
    if (id === 'effort' && this.by.eager && value === 'xhigh') this.values['approvals'] = 'never'
    if (id === 'approvals' && this.by.slow) { this.values[id] = value; this.say(); await pause(60); return }
    if (id === 'approvals' && this.by.refuses) throw new Error('Not now.')
    if (id !== 'model') { this.values[id] = value; this.say(); return }
    if (value === 'astray') { this.values['model'] = 'other'; this.say(); return }
    if (value === 'grumpy') throw new Error('Wait until the agent has finished.')
    if (value === 'deaf') return
    if (value === 'hung') await this.by.held
    this.values['model'] = value
    const levels = LEVELS[String(value)]
    if (levels && !levels.includes(String(this.values['effort']))) this.values['effort'] = 'medium'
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
  /** It asks for nothing at its highest effort. */
  eager = false
  slips = 0
  /** It says that a permission moved before it answers that it did. */
  slow = false
  refuses = false
  extra: readonly string[] = []
  constructor(models: readonly ModelInfo[] = NAMES.map((id): ModelInfo => ({ id, displayName: title(id), supportsImages: false, ...(id === 'plain' ? { isDefault: true } : {}),
    reasoningLevels: (LEVELS[id] ?? []).map(level => ({ id: level, label: level })) }))) {
    super({ id: runtimeId('tuned'), name: 'Tuned', models, capabilities: { archiveHistory: false, interrupt: true } })
  }
  shows(values: Values): readonly ConfigOption[] {
    const model = String(values['model']), levels = LEVELS[model]
    return [
      { id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: model, choices: [
        ...this.models.map(one => ({ value: one.id, label: one.displayName, ...(one.description ? { description: one.description } : {}) })), ...this.extra.map(value => ({ value, label: title(value) })),
        { value: 'off', label: 'Off', disabled: 'Not on this plan.' }, { value: 'risky', label: 'Risky', risk: 'high' as const }] },
      ...(levels ? [{ id: 'effort', type: 'select' as const, category: 'thought_level' as const, label: 'Reasoning', currentValue: String(values['effort'] ?? 'medium'),
        choices: levels.map(value => ({ value, label: title(value) })) }] : []),
      ...(model === 'bare' ? [] : [{ id: 'approvals', type: 'select' as const, category: '_permissions' as const, label: 'Approvals', currentValue: String(values['approvals'] ?? 'some'),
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
    this.emit({ type: 'session/started', session: { ...chat.snapshot(), runtime: this.info.id } })
    return chat
  }
}

const hostWith = async (t: TestContext, agent: AgentRuntime) => {
  const root = tempDir('hd-phone-model-')
  await mkdir(join(root, 'cache'), { recursive: true })
  await writeFile(join(root, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const state = new StateStore(join(root, 'state.json'))
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  const host = new Host({ state, logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  host.register(agent)
  await host.start()
  t.after(() => host.dispose())
  // The phone uses these names at the host's door.
  return { host, call: (method: string, params: unknown): Promise<any> => host.call(method as never, params as never) }
}
const desk = async (t: TestContext, agent = new ModelAgent()) => {
  const { host, call } = await hostWith(t, agent)
  agent.onSend = chat => chat.finish()
  const { id } = await call('workspace/session/start', { text: 'Look around' })
  const chat = agent.chats[0]!
  await until(() => chat.sentOn.length === 1)
  chat.asked.length = 0
  const thread = async () => await call('workspace/thread/read', { id })
  return { agent, call, chat, host, id: id as string, thread, model: async () => (await thread()).model,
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

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { createLeadJournal, type LeadPermissionCall, type LeadPermissionContext } from '@harnessdesk/lead'
import { itemId, runtimeId, sessionId, turnId, type AgentSession, type ConfigOption } from '@harnessdesk/protocol'
import { sendAsSettled } from '../src/careful-start.js'
import { openClientDoor } from '../src/client-door.js'
import { phoneLinkOff, type PhoneLinkControl } from '../src/phone-link.js'
import { allowAssistant, Peer } from './fixtures/door-peer.js'
import { evidenceDesk, makeRepo, personLooks, until } from './fixtures/evidence-desk.js'
import { silent } from './fixtures/harness.js'
import { TunedFake } from './fixtures/tuned-runtime.js'
import { tempDir } from './scratch.js'

type Line = { readonly new?: string; readonly set?: string; readonly value?: string; readonly takes?: boolean; readonly sent?: string; readonly on?: string | null; readonly closed?: string }

/** A real host on the real ACP adapter, with an agent whose conversations open on what its own file says. */
const desk = async (t: TestContext, file: { readonly opens: string | null; readonly plain?: 'modes' | 'sandbox' | 'native' | 'switch'; readonly home?: string; readonly models?: readonly string[]; readonly lacks?: readonly string[]; readonly network?: 'on' | 'off' }) => {
  const at = tempDir('hd-careful-start-'), settings = join(at, 'agent.json'), log = join(at, 'agent.log')
  const write = (next: object) => writeFileSync(settings, JSON.stringify(next))
  write(file)
  // One spelling of the folder everywhere: the project, its message box and the start all name the same one.
  const repo = await makeRepo(), folder = await realpath(repo.dir)
  const rig = await evidenceDesk(t, { leadEnabled: true }, { stateDir: join(at, 'desk'), repo: { ...repo, dir: folder } })
  const agent = new AcpRuntime({ id: 'own', name: 'Own', command: process.execPath, env: { AGENT_FILE: settings, AGENT_LOG: log },
    args: [fileURLToPath(new URL('./fixtures/own-settings-acp.mjs', import.meta.url))] })
  rig.host.register(agent)
  await agent.start()
  await rig.host.call('app/state/set', { patch: { activeRuntime: 'own' } })
  const lines = (): Line[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  /** Runs once the start has decided and is opening the conversation itself. */
  const opening = (then: () => void | Promise<void>) => {
    const create = agent.createSession.bind(agent)
    agent.createSession = async options => { await then(); return await create(options) }
  }
  /** What each message was sent on, once the agent has had `count` of them. */
  const sent = (count: number) => until(() => { const on = lines().flatMap(line => line.sent ? [line.on] : []); return on.length >= count ? on : null }, `${count} messages`)
  /** The agent takes requests in order, so once it has answered this one it has written down every one before it. */
  const caughtUp = async () => { await agent.defaultSessionOptions(folder, {}, { fresh: true }) }
  const live = (id: string) => rig.host.registry.get(runtimeId('own'), sessionId(id.slice('own:'.length)))?.live as AgentSession | null | undefined
  const stands = (id: string) => live(id)?.options().find(one => ['mode', 'sandbox', 'shield'].includes(one.id))?.currentValue
  const listed = async () => (await rig.host.call('session/list', { runtime: runtimeId('own') })).data.map(one => String(one.id))
  /** The message box of the project is open, so the agent's shared draft is that folder's. */
  const boxOpen = async () => { await rig.host.call('runtime/sessionDefaults', { runtime: runtimeId('own'), cwd: folder }) }
  return { ...rig, agent, boxOpen, caughtUp, folder, lines, listed, live, opening, sent, stands, write }
}
type Desk = Awaited<ReturnType<typeof desk>>
type OnHost = Pick<Desk, 'host' | 'folder'>
type Started = { readonly id: string; readonly problem?: string }
type Picks = { readonly permissions?: Readonly<Record<string, string>>; readonly agent?: string; readonly worktree?: true }

const phone = (rig: OnHost) => async (project: boolean, picks: Picks = {}): Promise<Started> =>
  await rig.host.call('workspace/session/start', { text: 'Look around', ...picks, ...(project ? { project: rig.folder.split('/').at(-1)! } : {}) })

/** A paired browser that may start work and not answer. Each start is one press: a key of its own unless it is given one. */
const browser = (rig: OnHost) => {
  rig.host.attachPhoneLink({
    state: () => ({ ...phoneLinkOff, enabled: true, deskName: 'Studio', deskId: 'desk-1', devices: [{ id: 'browser-1', name: 'Jane’s browser', tiers: ['read', 'run'], kind: 'browser', createdAt: 1, lastSeenAt: null, route: null }] }),
    onChange: () => () => {}, refresh: () => {}, signIns: { device: () => null, onDevicesChanged: () => () => {}, publish: () => {} },
  } as unknown as PhoneLinkControl)
  return async (project: boolean, picks: Picks = {}, key: string = randomUUID()): Promise<Started> =>
    await rig.host.call('workspace/session/start', { text: 'Look around', key, phone: 'browser-1', device: { id: 'phone:browser-1', label: 'Jane’s browser' }, ...picks,
      ...(project ? { project: rig.folder.split('/').at(-1)! } : {}) })
}

const lead = async (rig: OnHost) => {
  const project = { id: 'project-demo', path: rig.folder }
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'careful-start', now: Date.now(), caps: { usdMicros: 100000, rounds: 9 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const service = rig.host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }),
  })
  await service.setEnabled(true)
  // The person is at the desk: with nobody there, no agent they have not let work alone is started.
  await personLooks(rig.host)
  const tasks = ['Read the release notes', 'Count the unit tests', 'Draw the module map', 'Name the open questions']
  let attempt = 0
  return async (more: { readonly commit?: string } = {}): Promise<Started> => {
    const call = { method: 'lead/chat/start', params: { text: tasks[attempt], ...more } } as LeadPermissionCall
    const result = await journal.execute({ id: `start-${++attempt}`, request: { ...call, project, runId: null, start: null }, context: context() },
      async parsed => ({ value: await rig.host.call(parsed.method, parsed.params as never), identity: null }))
    assert.ok(result.value, JSON.stringify(result))
    return result.value as Started
  }
}

let assistants = 0
const assistant = async (rig: OnHost, t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-careful-')
  const door = await openClientDoor({ host: rig.host, logger: silent, home: directory, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peer = await Peer.open(door.socketPath)
  t.after(async () => { peer.socket.close(); await door.close(); await rm(directory, { recursive: true, force: true }) })
  await allowAssistant(rig.host, peer, { start: true }, `example-client-${++assistants}`)
  return async (seat?: { readonly runtime: string; readonly effort: string }, cwd = rig.folder): Promise<Started> => {
    const { result, error } = await peer.call('brief/start', { brief: 'Look around', cwd, ...(seat ? { seat } : {}) })
    return error ? { id: '', problem: error.message } : { id: `${result.runtime}:${result.sessionId}` }
  }
}

/** What three starts in a row stand on, and what each message was sent on. */
const three = async (rig: Desk, start: () => Promise<Started>) => {
  const on: unknown[] = []
  for (let at = 0; at < 3; at++) {
    const { id, problem } = await start()
    assert.equal(problem, undefined)
    on.push(rig.stands(id))
  }
  return { stands: on, sent: await rig.sent(3) }
}

type Starter = (rig: OnHost, t: TestContext) => Promise<() => Promise<Started>>
const starts: readonly (readonly [string, Starter])[] = [
  ['phone', async rig => () => phone(rig)(true)], ['no project', async rig => () => phone(rig)(false)], ['Lead', async rig => { const start = await lead(rig); return () => start() }],
  ['assistant', async (rig, t) => { const start = await assistant(rig, t); return () => start() }],
]
/** One for each of the two paths a start takes: the phone's and the Lead's are one, an assistant's the other. */
const paths = starts.filter(([name]) => name === 'no project' || name === 'assistant')
const each = { stands: ['ask', 'ask', 'ask'], sent: ['ask', 'ask', 'ask'] }

test('three chats started from a phone in a row open on the same setting, with a project and with none', async t => {
  const seen: Record<string, unknown> = {}
  for (const [name, project, box] of [['none', false, false], ['project', true, false], ['project, box open', true, true]] as const) {
    const rig = await desk(t, { opens: 'all' })
    if (box) await rig.boxOpen()
    seen[name] = await three(rig, () => phone(rig)(project))
  }
  assert.deepEqual(seen, { none: each, project: each, 'project, box open': each })
})

test('three chats the Lead starts in a row open on the same setting', async t => {
  const rig = await desk(t, { opens: 'all' })
  await rig.boxOpen()
  assert.deepEqual(await three(rig, await lead(rig)), each)
})

test('a start is answered for itself while another is still reading', async t => {
  for (const [name, start] of starts) for (const order of ['first', 'second'] as const) {
    const at = `${name}, the ${order} goes on first`
    const rig = await desk(t, { opens: 'all' }), begin = await start(rig, t)
    // The Lead starts one at a time, so a phone starts beside it. An assistant's requests are taken in turn, so another one does.
    const beside = name === 'Lead' ? () => phone(rig)(true) : await start(rig, t)
    const read = rig.agent.defaultSessionOptions.bind(rig.agent), held: (() => void)[] = []
    // Each start's first answer is kept back until both have one, and the agent's own setting changes in between.
    rig.agent.defaultSessionOptions = async (cwd, values, request) => {
      const answer = await read(cwd, values, request)
      if (held.length < 2) await new Promise<void>(resolve => { held.push(resolve) })
      return answer
    }
    const first = begin()
    await until(() => held.length === 1 || null, 'the first answer')
    rig.write({ opens: 'edits' })
    const second = beside()
    await until(() => held.length === 2 || null, 'the second answer')
    held[order === 'first' ? 0 : 1]!()
    await (order === 'first' ? first : second)
    held[order === 'first' ? 1 : 0]!()
    const answers = await Promise.all([first, second])
    assert.deepEqual(answers.map(one => one.problem), [undefined, undefined], at)
    // The first was told that the agent allows all, so it asks first. The second was told of an ordinary choice, and keeps it.
    assert.deepEqual(answers.map(one => rig.stands(one.id)), ['ask', 'edits'], at)
  }
})

test('two readings at once each recommend the model of their own answer', async t => {
  const rig = await desk(t, { opens: 'all', models: ['swift', 'steady'] })
  // The first has a choice to try, so the second is answered in the meantime.
  const read = (values?: Readonly<Record<string, string>>) => rig.agent.defaultSessionOptions(rig.folder, values, { fresh: true })
  const models = (await Promise.all([read({ mode: 'ask' }), read()])).map(options => options.find(one => one.id === 'model')!)
  assert.deepEqual(models.map(one => one.currentValue).sort(), ['steady', 'swift'])
  assert.deepEqual(models.map(one => one.recommendedValue), models.map(one => one.currentValue))
  // Two that ask the very same thing are each answered by a session of their own.
  const alike = (await Promise.all([read(), read()])).map(options => options.find(one => one.id === 'model')!)
  assert.deepEqual(alike.map(one => one.currentValue).sort(), ['steady', 'swift'])
  assert.deepEqual(alike.map(one => one.recommendedValue), alike.map(one => one.currentValue))
})

test('a start works from what the agent says now, not from what was read of it before', async t => {
  for (const [name, start] of starts) {
    const rig = await desk(t, { opens: 'ask' })
    const begin = await start(rig, t)
    await rig.boxOpen()
    rig.write({ opens: 'all' })
    assert.deepEqual(await three(rig, begin), each, name)
    // Another ordinary choice is the person's to make in the agent, and the next start follows it.
    rig.write({ opens: 'edits' })
    const { id } = await begin()
    assert.equal(rig.stands(id), 'edits', name)
  }
})

test('a chat that opens on another setting is set back once, and its message goes on the setting the start chose', async t => {
  for (const [name, start] of starts) {
    const rig = await desk(t, { opens: 'ask' })
    const begin = await start(rig, t)
    rig.opening(() => rig.write({ opens: 'all' }))
    const { id, problem } = await begin()
    assert.equal(problem, undefined, name)
    assert.equal(rig.stands(id), 'ask', name)
    assert.deepEqual(await rig.sent(1), ['ask'], name)
    const opened = rig.lines().findLast(line => line.new)!.new
    assert.deepEqual(rig.lines().filter(line => line.set === opened).map(line => line.value), ['ask'], `${name}: set once`)
  }
})

test('a chat whose agent does not take the setting ends with the reason, and no message and no chat is left', async t => {
  for (const [name, start] of starts) {
    const rig = await desk(t, { opens: 'ask' })
    const begin = await start(rig, t), before = await rig.listed()
    let first = true
    rig.opening(() => { if (first) rig.write({ opens: 'all', ignores: 9 }); first = false })
    const answer = await begin()
    assert.equal(answer.id, '', name)
    assert.match(answer.problem!, /Permissions.*Allow all.*Ask first/, name)
    const opened = rig.lines().findLast(line => line.new)!.new!
    await rig.caughtUp()
    assert.deepEqual(rig.lines().filter(line => line.sent), [], `${name}: nothing was sent`)
    assert.equal(rig.lines().filter(line => line.set === opened).length, 1, `${name}: asked once more, not again and again`)
    assert.deepEqual(await rig.listed(), before, `${name}: no chat is left`)
    assert.equal(rig.live(`own:${opened}`) ?? null, null, `${name}: nothing is open`)
    assert.equal(rig.lines().filter(line => line.closed === opened).length, 1, `${name}: the agent let go of it`)
    // Nothing of it stands in the way of the next one.
    rig.write({ opens: 'ask' })
    assert.equal((await begin()).problem, undefined, name)
    assert.deepEqual(await rig.sent(1), ['ask'], name)
  }
})

test('a chat of an agent that says nothing of what its choices allow is held to the one the start chose', async t => {
  // A mode that is known to do more, one nobody has placed, and a sandbox, which the start turns on, listed or as a switch.
  for (const [name, start] of paths) for (const [plain, opens, chosen, said] of [
    ['modes', 'yolo', 'default', /Mode stays on .*Yolo.*Default/], ['native', 'yolo', 'default', /Mode stays on .*Yolo.*Default/], ['modes', 'code', 'default', /Mode stays on .*Code.*Default/], ['sandbox', 'disabled', 'enabled', /Sandbox stays on .*Off.*On/],
    ['switch', 'down', 'up', /Shield stays on .*off.*on/],
  ] as const) {
    const ordinary = plain === 'switch' ? 'up' : 'default'
    const rig = await desk(t, { opens: ordinary, plain }), at = `${name}, ${plain}, ${opens}`
    const begin = await start(rig, t)
    // The sandbox is told as the chat opens, and that one goes unheard too.
    let ignores = plain === 'sandbox' ? 1 : 0
    rig.opening(() => rig.write({ opens, plain, ignores }))
    const { id, problem } = await begin()
    assert.equal(problem, undefined, at)
    assert.equal(rig.stands(id), chosen === 'up' ? true : chosen, at)
    assert.deepEqual(await rig.sent(1), [chosen], at)
    rig.write({ opens: ordinary, plain })
    ignores = 9
    const refused = await begin()
    assert.equal(refused.id, '', at)
    assert.match(refused.problem!, said, at)
    await rig.caughtUp()
    assert.equal(rig.lines().filter(line => line.sent).length, 1, `${at}: nothing more was sent`)
  }
})

test('a chat with no project is held to what the agent says of the folder it opens in, not of the home folder', async t => {
  const rig = await desk(t, { opens: 'default', home: 'code', plain: 'modes' })
  const { id, problem } = await phone(rig)(false)
  assert.equal(problem, undefined)
  assert.equal(rig.stands(id), 'default')
  assert.deepEqual(await rig.sent(1), ['default'])
  assert.deepEqual(rig.lines().filter(line => line.set), [])
})

test('an agent with no permissions control starts as it did, and nothing is set on it', async t => {
  for (const [name, start] of starts) {
    const rig = await desk(t, { opens: null })
    const { problem } = await (await start(rig, t))()
    assert.equal(problem, undefined, name)
    assert.deepEqual(await rig.sent(1), [null], name)
    assert.deepEqual(rig.lines().filter(line => line.set), [], name)
  }
})

test('a permission picked on the phone is the person\'s, and is what the chat is held to', async t => {
  for (const opens of ['ask', 'all']) {
    const rig = await desk(t, { opens: 'ask' })
    rig.opening(() => rig.write({ opens }))
    const { id, problem } = await phone(rig)(true, { permissions: { mode: 'edits' } })
    assert.equal(problem, undefined, opens)
    assert.equal(rig.stands(id), 'edits', opens)
    assert.deepEqual(await rig.sent(1), ['edits'], opens)
  }
})

test('a browser\'s start is held as a phone\'s is, with a project and with none, whether or not it picks', async t => {
  for (const project of [false, true]) for (const picks of [{}, { permissions: { mode: 'ask' } }]) {
    const at = `${project ? 'project' : 'no project'}, ${'permissions' in picks ? 'a pick' : 'no pick'}`
    // The agent's own setting is the risky one from the beginning.
    const own = await desk(t, { opens: 'all' }), { id, problem } = await browser(own)(project, picks)
    assert.equal(problem, undefined, at)
    assert.equal(own.stands(id), 'ask', at)
    assert.deepEqual(await own.sent(1), ['ask'], at)
    // It becomes so after the start has decided, and the agent does not take it back.
    const rig = await desk(t, { opens: 'ask' }), start = browser(rig), key = randomUUID(), before = await rig.listed()
    let first = true
    rig.opening(() => { if (first) rig.write({ opens: 'all', ignores: 9 }); first = false })
    const refused = await start(project, picks, key)
    assert.equal(refused.id, '', at)
    assert.match(refused.problem!, /Permissions.*Allow all.*Ask first.*Nothing was sent/, `${at}: it is told why, not to look for itself`)
    await rig.caughtUp()
    assert.deepEqual(rig.lines().filter(line => line.sent), [], `${at}: nothing was sent`)
    assert.deepEqual(await rig.listed(), before, `${at}: no chat is left`)
    // The same press may be made again, and is then done once.
    rig.write({ opens: 'ask' })
    const again = await start(project, picks, key)
    assert.equal(again.problem, undefined, at)
    assert.deepEqual(await start(project, picks, key), again, `${at}: once`)
    assert.deepEqual(await rig.sent(1), ['ask'], at)
  }
})

test('a browser\'s pick wider than the chat would open on is refused before anything is opened', async t => {
  for (const project of [false, true]) for (const opens of ['ask', 'all']) {
    const rig = await desk(t, { opens }), at = `${project ? 'project' : 'no project'}, opens on ${opens}`
    let opened = 0
    rig.opening(() => { opened++ })
    const refused = await browser(rig)(project, { permissions: { mode: 'edits' } })
    assert.equal(refused.id, '', at)
    assert.match(refused.problem!, /Choose this on the desk/, at)
    await rig.caughtUp()
    assert.equal(opened, 0, at)
    assert.deepEqual(rig.lines().filter(line => line.sent), [], at)
  }
})

/** The same host with an agent that keeps no draft: each reading is the answer for the values it was asked with. */
const draftless = async (t: TestContext, agent = new TunedFake()) => {
  const repo = await makeRepo(), folder = await realpath(repo.dir)
  const rig = await evidenceDesk(t, { leadEnabled: true }, { stateDir: tempDir('hd-careful-start-'), repo: { ...repo, dir: folder } })
  rig.host.register(agent)
  await rig.host.call('app/state/set', { patch: { activeRuntime: 'tuned' } })
  return { ...rig, folder, agent }
}

test('an agent that keeps no draft starts as it did, and nothing is set on it', async t => {
  for (const [name, start] of starts) {
    const rig = await draftless(t)
    const begin = await start(rig, t), set: string[] = []
    const create = rig.agent.createSession.bind(rig.agent)
    rig.agent.createSession = async options => {
      const session = await create(options)
      const setOption = session.setOption.bind(session)
      session.setOption = async (id, value) => { set.push(id); await setOption(id, value) }
      return session
    }
    const { problem } = await begin()
    assert.equal(problem, undefined, name)
    assert.equal(rig.agent.opened.length, 1, name)
    assert.equal(rig.agent.opened[0]!.session.sent.length, 1, name)
    assert.deepEqual(set, [], name)
  }
})

test('a start asks the agent each question once', async t => {
  const rig = await draftless(t), asked: string[] = []
  await rig.host.call('app/state/set', { patch: { draftValues: { tuned: { model: 'large' } } } })
  for (const [name, start] of starts) {
    const begin = await start(rig, t)
    asked.length = 0
    rig.agent.reading = async values => { asked.push(JSON.stringify(values)) }
    assert.equal((await begin()).problem, undefined, name)
    rig.agent.reading = null
    assert.deepEqual(asked, ['{}', '{"model":"large"}'], name)
  }
})

test('an assistant that asks for a choice that does more is refused before anything is opened', async t => {
  const rig = await draftless(t), begin = await assistant(rig, t)
  assert.match((await begin({ runtime: 'tuned', effort: 'endless' })).problem!, /more access than an assistant may give it/)
  assert.equal(rig.agent.opened.length, 0)
  assert.equal((await begin({ runtime: 'tuned', effort: 'high' })).problem, undefined)
  assert.equal(rig.agent.opened[0]!.session.options().find(one => one.id === 'effort')?.currentValue, 'high')
})

test('a chat the Lead starts on a commit keeps the settings that hold it read only', async t => {
  // Read only by its sandbox, so it is told not to ask: a choice no start would make for itself. Or by a guard of its own, which names no setting.
  for (const settings of [[{ option: 'approvals', value: 'never' }], []]) {
    const agent = new TunedFake()
    Object.assign(agent.info, { ceilings: { read: { settings, how: 'Read only' } } })
    const rig = await draftless(t, agent), create = agent.createSession.bind(agent)
    agent.createSession = async options => {
      const session = await create(options)
      if (settings.length === 0) await session.setOption('approvals', 'never')
      return session
    }
    const { problem } = await (await lead(rig))({ commit: 'main' })
    assert.equal(problem, undefined)
    const { session } = agent.opened[0]!
    assert.equal(session.options().find(one => one.id === 'approvals')?.currentValue, 'never')
    assert.equal(session.sent.length, 1)
  }
})

type Options = readonly ConfigOption[]
const changed = (options: Options, id: string, to: (option: ConfigOption) => object): Options =>
  options.map(option => option.id === id ? { ...option, ...to(option) } as ConfigOption : option)
/** The approvals in no category, with nothing marked. Their order is still said. */
const unfiled = (options: Options): Options => changed(options, 'approvals', option =>
  ({ category: 'other', choices: option.type === 'select' ? option.choices.map(({ risk: _, ...choice }) => choice) : [] }))
const same = (options: Options): Options => options
const neverAsk = /Approvals stays on .*Never ask.*Agent decides/

/** What the agent says of its controls as the start reads them, and in the chat it opens. In the first ones that chat stands on another choice. */
const tellings: Readonly<Record<string, { readonly opens?: string; readonly read: (options: Options) => Options; readonly live: (options: Options, asked: boolean) => Options; readonly said: RegExp }>> = {
  'goes away as it is set back': { opens: 'never', read: same, live: (options, asked) => asked ? options.filter(option => option.id !== 'approvals') : options, said: neverAsk },
  'is filed elsewhere, unranked': { opens: 'never', read: same, live: options => changed(unfiled(options), 'approvals', () => ({ carefulOrder: undefined })), said: neverAsk },
  'was never filed': { opens: 'never', read: unfiled, live: unfiled, said: neverAsk },
  'does more on the same choice': { read: same, said: /Approvals on .*Agent decides.* lets it do more/, live: options => changed(options, 'approvals', option =>
    ({ choices: option.type === 'select' ? option.choices.map(choice => choice.value === 'some' ? { ...choice, risk: 'elevated' } : choice) : [] })) },
  'is a permission now': { read: options => changed(options, 'fast', () => ({ currentValue: true })), said: /Fast on .*on.* lets it do more/,
    live: options => changed(options, 'fast', () => ({ currentValue: true, category: '_permissions' })) },
}

test('a chat is refused when the agent says less of its control, or more of the same choice, than it did', async t => {
  for (const [name, start] of paths) for (const [how, { opens, read, live, said }] of Object.entries(tellings)) {
    const agent = new TunedFake(), rig = await draftless(t, agent), at = `${name}, ${how}`
    const begin = await start(rig, t), create = agent.createSession.bind(agent), defaults = agent.defaultSessionOptions.bind(agent)
    agent.defaultSessionOptions = async (cwd, values) => [...read(await defaults(cwd, values))]
    agent.createSession = async options => {
      const session = await create(options), now = session.options.bind(session)
      if (opens) await session.setOption('approvals', opens)
      let asked = false
      session.setOption = async () => { asked = true }
      session.options = () => live(now(), asked)
      return session
    }
    const answer = await begin()
    assert.equal(answer.id, '', at)
    assert.match(answer.problem!, said, at)
    assert.deepEqual(agent.opened[0]!.session.sent, [], at)
  }
})

/** An agent that lets a test act once the desk has taken the opened chat in, and never before. */
const takenIn = (then: () => void | Promise<void>): TunedFake => {
  const agent = new TunedFake()
  let taken = false
  Object.assign(agent.info.capabilities, { pluginTools: true })
  return Object.assign(agent, { pluginToolsAvailableAt: async () => {
    if (!taken) { taken = true; await then() }
    return true
  } })
}

test('a start that ends says whether its chat could be taken away', async t => {
  const written = ['written in as it is set back', 'written in once taken in', 'has a message waiting as it closes']
  for (const [name, start] of paths) for (const how of ['does not close', 'spoke first', ...written]) {
    const at = `${name}, ${how}`, kept = written.includes(how)
    const turn = () => {
      const { session } = agent.opened[0]!
      const items = kept ? [{ type: 'userMessage' as const, id: itemId('item-1'), content: [{ type: 'text' as const, text: 'Wait' }] }] : []
      agent.emit({ type: 'turn/started', sessionId: session.id, turn: { id: turnId('turn-1'), status: 'inProgress', items } })
      agent.emit({ type: 'turn/completed', sessionId: session.id, turn: { id: turnId('turn-1'), status: 'completed', items } })
      assert.equal(rig.host.registry.get(runtimeId('tuned'), session.id)?.session.turns.length, 1, at)
    }
    const agent = takenIn(async () => {
      if (how === 'spoke first' || how === 'written in once taken in') turn()
      await agent.opened[0]!.session.setOption('approvals', 'never')
    })
    const rig = await draftless(t, agent)
    const begin = await start(rig, t), create = agent.createSession.bind(agent)
    agent.createSession = async options => {
      const session = await create(options), close = session.close.bind(session)
      if (how === 'does not close') session.close = async () => { throw new Error('Not now.') }
      if (how === 'has a message waiting as it closes') session.close = async () => {
        // Taken once the agent has let go, and before the desk is done with it.
        void rig.host.call('turn/queue', { runtime: runtimeId('tuned'), sessionId: session.id, input: [{ type: 'text', text: 'Wait' }] })
        await close()
      }
      if (how === 'written in as it is set back') {
        await session.setOption('approvals', 'never')
        session.setOption = async () => { turn() }
      }
      return session
    }
    const answer = await begin(), { session, options } = agent.opened[0]!
    assert.equal(answer.id, '', at)
    assert.match(answer.problem!, kept ? /Nothing was sent, and its chat is still in HarnessDesk/ : /Nothing was sent, and no chat was kept/, at)
    // A message the person left waiting is theirs, and may go. The start's own never does.
    assert.deepEqual(session.sent.filter(input => !JSON.stringify(input).includes('"Wait"')), [], at)
    const { data } = await rig.host.call('session/index', { pageSize: 50 })
    assert.equal(data.some(one => one.id === session.id), kept, at)
    assert.equal(existsSync(options.cwd), kept || name !== 'no project', `${at}: its folder`)
  }
})

test('a start that ends takes away only the folder that was made for it', async t => {
  const agent = takenIn(() => agent.opened.at(-1)!.session.setOption('approvals', 'never'))
  const rig = await draftless(t, agent)
  await rig.host.call('app/state/set', { patch: { chatsFolder: join(rig.folder, 'chats') } })
  // Another chat's folder, which has nothing in it yet.
  const { cwd } = await rig.host.call('session/create', { runtime: runtimeId('fake'), options: {} } as never) as { readonly cwd: string }
  assert.ok(existsSync(cwd))
  const answer = await (await assistant(rig, t))(undefined, cwd)
  assert.match(answer.problem!, /no chat was kept/)
  assert.equal(await realpath(agent.opened[0]!.options.cwd), await realpath(cwd))
  assert.ok(existsSync(cwd))
})

test('a chat is judged as it opens, before the desk takes it in, and again as its message leaves', async t => {
  for (const [name, start] of starts) for (const when of ['as it opens', 'once taken in', 'as it is sent'] as const) {
    let taken = false, looked = 0
    const agent = takenIn(() => { taken = true }), at = `${name}, ${when}`
    const rig = await draftless(t, agent), told: string[] = []
    t.after(rig.host.addBroadcaster(message => { if (message.method === 'session/removed') told.push(String(message.params.sessionId)) }))
    const begin = await start(rig, t)
    const create = agent.createSession.bind(agent)
    agent.createSession = async options => {
      const session = await create(options), read = session.options.bind(session)
      session.options = () => {
        if (when === 'as it opens' || taken && ++looked > (when === 'as it is sent' ? 1 : 0)) void session.setOption('approvals', 'never')
        return read()
      }
      return session
    }
    const answer = await begin()
    assert.equal(answer.id, '', at)
    assert.match(answer.problem!, /Approvals.*Never ask.*Agent decides/, at)
    assert.equal(taken, when !== 'as it opens', at)
    const { session } = agent.opened[0]!
    assert.deepEqual(session.sent, [], `${at}: nothing was sent`)
    assert.equal(rig.host.registry.get(runtimeId('tuned'), session.id)?.live ?? null, null, `${at}: nothing is open`)
    const { data } = await rig.host.call('session/index', { pageSize: 50 })
    assert.ok(!data.some(one => one.id === session.id), `${at}: no chat is left`)
    assert.deepEqual(told, [String(session.id)], `${at}: an open window hears that it is gone`)
    // The desk makes a folder for a chat with no project, and takes it away again. A project's own folder stays.
    assert.equal(existsSync(agent.opened[0]!.options.cwd), name !== 'no project', `${at}: its folder`)
  }
})

test('a permission list that appears while the conversation opens is judged by what its choices are known to do', async t => {
  for (const [name, starter] of paths) for (const [opens, problem] of [['yolo', /would not start as carefully as asked: .* stays on “Yolo”/], ['default', /^started$/]] as const) {
    const rig = await desk(t, { opens: null }), start = await starter(rig, t)
    rig.opening(() => rig.write({ opens, plain: 'native' }))
    const answer = await start()
    assert.match(answer.problem ?? 'started', problem, `${name}, ${opens}`)
    if (opens === 'default') { assert.deepEqual(await rig.sent(1), ['default'], name); continue }
    await rig.caughtUp()
    assert.deepEqual(rig.lines().filter(line => line.sent), [], name)
  }
})

test('one that appears before the first message leaves is judged so as well, and a choice that stayed is not marked anew', async () => {
  const list = (id: string, category: ConfigOption['category'], currentValue: string, choices: readonly string[]): ConfigOption => ({ id, type: 'select', category, label: id, currentValue, choices: choices.map(value => ({ value, label: value })) })
  const marked = (option: ConfigOption): ConfigOption => option.type === 'select' ? { ...option, choices: option.choices.map(choice => ['yolo', 'disabled'].includes(choice.value) ? { ...choice, risk: 'high' as const } : choice) } : option
  const sandbox = list('sandbox', 'other', 'disabled', ['enabled', 'disabled'])
  const sends = async (now: readonly ConfigOption[]) => {
    const live = { options: () => now, markedOptions: () => now.map(marked) } as unknown as AgentSession, admission = sendAsSettled([sandbox])
    await admission(live)
    admission.assertDispatch?.()
  }
  // The person saved the sandbox off, and the start was worked out with it.
  await sends([sandbox])
  await assert.rejects(sends([sandbox, list('mode', 'mode', 'yolo', ['default', 'yolo'])]), /stays on “yolo”/)
})

/** The agent is not the desk's own choice, and nobody has opened it since the desk started. */
const picked = async (t: TestContext, file: Parameters<typeof desk>[1]) => {
  const rig = await desk(t, file)
  await rig.host.call('app/state/set', { patch: { activeRuntime: rig.runtime.info.id } })
  const project = rig.folder.split('/').at(-1)!
  /** Asked again while it is still being read, as a phone does. */
  const look = (named: boolean) => until(async () => {
    const made = await rig.host.call('workspace/agent/models', { agent: 'own', ...(named ? { project } : {}) })
    return made.loading ? null : made
  }, 'the agent to have been read')
  const shown = async (named: boolean) => (await look(named)).startDefaults?.permissions?.[0]?.value
  return { ...rig, look, shown }
}

test('what a phone and a browser are shown of an agent they pick is what its chat opens on and is sent on', async t => {
  // A home folder with a setting of its own is not where a chat with no project opens.
  for (const [opens, value] of [['ask', 'ask'], ['edits', 'edits'], ['all', 'ask']] as const) for (const from of [phone, browser]) for (const project of [false, true]) {
    const rig = await picked(t, { opens, home: opens === 'edits' ? 'ask' : 'edits' }), at = `${opens}, ${from === phone ? 'phone' : 'browser'}, ${project ? 'project' : 'no project'}`
    assert.equal(await rig.shown(project), value, at)
    assert.deepEqual(rig.lines().filter(line => line.sent), [], `${at}: a look sends nothing`)
    const { id, problem } = await from(rig)(project, { agent: 'own' })
    assert.equal(problem, undefined, at)
    assert.equal(rig.stands(id), value, at)
    assert.deepEqual(await rig.sent(1), [value], at)
  }
})

test('what an agent says now is shown of it when it is picked, not what was read of it before', async t => {
  const rig = await picked(t, { opens: 'ask' })
  await rig.host.call('runtime/sessionDefaults', { runtime: runtimeId('own') })
  await rig.boxOpen()
  rig.write({ opens: 'edits' })
  assert.deepEqual([await rig.shown(false), await rig.shown(true)], ['edits', 'edits'])
})

test('a permission picked for an agent that is not the desk\'s own choice is what its chat is held to, and one that is not offered starts nothing', async t => {
  const rig = await picked(t, { opens: 'ask' }), onPhone = phone(rig), inBrowser = browser(rig)
  assert.deepEqual((await rig.look(true)).startDefaults?.permissions?.[0]?.choices.map(choice => choice.value), ['ask', 'edits'], 'never the one that asks nothing')
  const before = await rig.listed()
  for (const [why, start, mode, said] of [
    ['a phone, the riskiest', onPhone, 'all', /not available on this desk/], ['a phone, one that is gone', onPhone, 'gone', /not available on this desk/],
    ['a browser, the riskiest', inBrowser, 'all', /not available on this desk/], ['a browser, wider than it opens', inBrowser, 'edits', /only start as it would by itself or more careful/],
  ] as const) {
    const refused = await start(true, { agent: 'own', permissions: { mode } })
    assert.equal(refused.id, '', why)
    assert.match(refused.problem!, said, why)
    await rig.caughtUp()
    assert.deepEqual(rig.lines().filter(line => line.sent), [], `${why}: nothing was sent`)
    assert.deepEqual(await rig.listed(), before, `${why}: no chat was made`)
  }
  // The agent opens on something wider by then: the pick still holds, or the start ends.
  rig.opening(() => rig.write({ opens: 'all' }))
  const { id, problem } = await onPhone(true, { agent: 'own', permissions: { mode: 'edits' } })
  assert.equal(problem, undefined)
  assert.equal(rig.stands(id), 'edits')
  assert.deepEqual(await rig.sent(1), ['edits'])
})

/** What the project says for itself and has not committed: a new worktree, cut from the default branch, is without it. */
const projectSays = (rig: Pick<Desk, 'folder'>, setting: object) => writeFileSync(join(rig.folder, '.own.json'), JSON.stringify(setting))
const trees = async (rig: Pick<Desk, 'folder' | 'host'>) => (await rig.host.call('worktree/list', { root: rig.folder })).filter(one => one.managed).map(one => one.path)

test('a chat in a new worktree opens on nothing freer than the same start in the project does', async t => {
  for (const [agent, project, value] of [
    [{ opens: 'edits' }, { opens: 'ask' }, 'ask'], [{ opens: 'all' }, { opens: 'ask' }, 'ask'],
    // What is more careful in the worktree stays so.
    [{ opens: 'ask' }, { opens: 'edits' }, 'ask'],
    // Nothing ranks these, so any other than the project's is one more.
    [{ opens: 'code', plain: 'modes' }, { opens: 'default' }, 'default'],
  ] as const) for (const from of [phone, browser]) {
    const rig = await desk(t, agent), at = `${agent.opens} there, ${project.opens} in the project, ${from === phone ? 'phone' : 'browser'}`
    projectSays(rig, project)
    const { id, problem } = await from(rig)(true, { worktree: true })
    assert.equal(problem, undefined, at)
    assert.equal(rig.stands(id), value, at)
    assert.deepEqual(await rig.sent(1), [value], at)
    assert.equal((await trees(rig)).length, 1, at)
  }
})

test('that holds for an agent that is picked, and a pick from the phone is the person\'s there too', async t => {
  const rig = await picked(t, { opens: 'edits' })
  projectSays(rig, { opens: 'ask' })
  const shown = await rig.shown(true), { id } = await phone(rig)(true, { agent: 'own', worktree: true })
  assert.deepEqual([shown, rig.stands(id)], ['ask', 'ask'])
  const chosen = await phone(rig)(true, { agent: 'own', worktree: true, permissions: { mode: 'edits' } })
  assert.equal(chosen.problem, undefined)
  assert.equal(rig.stands(chosen.id), 'edits')
  assert.deepEqual(await rig.sent(2), ['ask', 'edits'])
})

test('what the project itself refuses is refused before there is a worktree', async t => {
  const rig = await desk(t, { opens: 'edits' })
  projectSays(rig, { opens: 'ask' })
  // Wider than the project opens on, though it is what the agent opens on in a worktree.
  const wider = await browser(rig)(true, { worktree: true, permissions: { mode: 'edits' } })
  assert.equal(wider.id, '')
  assert.match(wider.problem!, /only start as it would by itself or more careful/)
  assert.deepEqual(await trees(rig), [])
  projectSays(rig, { opens: 'all', lacks: ['ask', 'edits'] })
  await assert.rejects(phone(rig)(true, { worktree: true }), /no ordinary permission setting/)
  assert.deepEqual([await trees(rig), await rig.listed(), rig.lines().filter(line => line.sent)], [[], [], []])
})

test('an agent that cannot be held to the project\'s setting in a worktree ends the start with the reason and says the worktree is there', async t => {
  const rig = await desk(t, { opens: 'edits', lacks: ['ask'] }), inBrowser = browser(rig), key = randomUUID()
  projectSays(rig, { opens: 'ask', lacks: [] })
  const ended = await inBrowser(true, { worktree: true }, key)
  assert.equal(ended.id, '')
  assert.match(ended.problem!, /Permissions cannot be on “Ask first” in a new worktree, as it is in the project\. .*no chat was kept.*worktree was left on the computer\.$/)
  await rig.caughtUp()
  const made = await trees(rig)
  assert.deepEqual([made.length, existsSync(made[0]!), await rig.listed(), rig.lines().filter(line => line.sent)], [1, true, [], []])
  // The same request asked again, as after a dropped link, has the same answer and makes no second one.
  assert.deepEqual(await inBrowser(true, { worktree: true }, key), ended)
  assert.deepEqual(await trees(rig), made)
})

test('a permission only the worktree has goes ahead on its most careful choice, and else ends the start with words of its own', async t => {
  for (const from of [phone, browser]) {
    const rig = await desk(t, { opens: 'ask', network: 'on' })
    projectSays(rig, { network: null })
    const ended = await from(rig)(true, { worktree: true })
    assert.equal(ended.id, '')
    assert.match(ended.problem!, /^Network is on “On” in a new worktree, and the project has no such setting to go by\. .*worktree was left on the computer\.$/)
    await rig.caughtUp()
    assert.deepEqual([await rig.listed(), rig.lines().filter(line => line.sent)], [[], []])
    rig.write({ opens: 'ask', network: 'off' })
    const { id, problem } = await from(rig)(true, { worktree: true })
    assert.equal(problem, undefined)
    assert.deepEqual(rig.live(id)?.options().filter(one => one.category === '_permissions').map(one => one.currentValue), ['ask', 'off'])
    assert.deepEqual(await rig.sent(1), ['ask'])
  }
})

import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { createLeadJournal, type LeadPermissionCall, type LeadPermissionContext } from '@harnessdesk/lead'
import { itemId, runtimeId, sessionId, turnId, type AgentSession } from '@harnessdesk/protocol'
import { openClientDoor } from '../src/client-door.js'
import { allowAssistant, Peer } from './fixtures/door-peer.js'
import { evidenceDesk, makeRepo, until } from './fixtures/evidence-desk.js'
import { silent } from './fixtures/harness.js'
import { TunedFake } from './fixtures/tuned-runtime.js'
import { tempDir } from './scratch.js'

type Line = { readonly new?: string; readonly set?: string; readonly value?: string; readonly takes?: boolean; readonly sent?: string; readonly on?: string | null }

/** A real host on the real ACP adapter, with an agent whose conversations open on what its own file says. */
const desk = async (t: TestContext, file: { readonly opens: string | null; readonly plain?: 'modes' | 'sandbox' }) => {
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
  const stands = (id: string) => live(id)?.options().find(one => one.id === 'mode' || one.id === 'sandbox')?.currentValue
  const listed = async () => (await rig.host.call('session/list', { runtime: runtimeId('own') })).data.map(one => String(one.id))
  /** The message box of the project is open, so the agent's shared draft is that folder's. */
  const boxOpen = async () => { await rig.host.call('runtime/sessionDefaults', { runtime: runtimeId('own'), cwd: folder }) }
  return { ...rig, boxOpen, caughtUp, folder, lines, listed, live, opening, sent, stands, write }
}
type Desk = Awaited<ReturnType<typeof desk>>
type OnHost = Pick<Desk, 'host' | 'folder'>
type Started = { readonly id: string; readonly problem?: string }

const phone = (rig: OnHost) => async (project: boolean, picks: { readonly permissions?: Readonly<Record<string, string>> } = {}): Promise<Started> =>
  await rig.host.call('workspace/session/start', { text: 'Look around', ...picks, ...(project ? { project: rig.folder.split('/').at(-1)! } : {}) })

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

const assistant = async (rig: OnHost, t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-careful-')
  const door = await openClientDoor({ host: rig.host, logger: silent, home: directory, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peer = await Peer.open(door.socketPath)
  t.after(async () => { peer.socket.close(); await door.close(); await rm(directory, { recursive: true, force: true }) })
  await allowAssistant(rig.host, peer, { start: true })
  return async (seat?: { readonly runtime: string; readonly effort: string }): Promise<Started> => {
    const { result, error } = await peer.call('brief/start', { brief: 'Look around', cwd: rig.folder, ...(seat ? { seat } : {}) })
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

test('starts that overlap each work out their own setting', async t => {
  for (const [name, start] of starts) {
    const rig = await desk(t, { opens: 'all' })
    const begin = await start(rig, t)
    let ready = 0, open!: () => void
    const held = new Promise<void>(resolve => { open = resolve })
    rig.opening(() => { ready++; return held })
    // The later ones read after the first has made up its mind, and before any of them has opened its chat.
    const first = begin()
    await until(() => ready === 1 || null, 'the first to be about to open')
    const later = [phone(rig)(false), phone(rig)(true)]
    await until(() => ready === 3 || null, 'the others to be about to open')
    open()
    const answers = await Promise.all([first, ...later])
    assert.deepEqual(answers.map(one => one.problem), [undefined, undefined, undefined], name)
    assert.equal(new Set(answers.map(one => one.id)).size, 3, name)
    assert.deepEqual(answers.map(one => rig.stands(one.id)), each.stands, name)
    assert.deepEqual(await rig.sent(3), each.sent, name)
  }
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
    // Nothing of it stands in the way of the next one.
    rig.write({ opens: 'ask' })
    assert.equal((await begin()).problem, undefined, name)
    assert.deepEqual(await rig.sent(1), ['ask'], name)
  }
})

test('a chat of an agent that says nothing of what its choices allow is held to the one the start chose', async t => {
  // A mode that is known to do more, one nobody has placed, and a sandbox, which the start turns on.
  for (const [name, start] of starts) for (const [plain, opens, chosen, said] of [
    ['modes', 'yolo', 'default', /Mode stays on .*Yolo.*Default/], ['modes', 'code', 'default', /Mode stays on .*Code.*Default/], ['sandbox', 'disabled', 'enabled', /Sandbox stays on .*Off.*On/],
  ] as const) {
    const rig = await desk(t, { opens: 'default', plain }), at = `${name}, ${opens}`
    const begin = await start(rig, t)
    // The sandbox is told as the chat opens, and that one goes unheard too.
    let ignores = plain === 'sandbox' ? 1 : 0
    rig.opening(() => rig.write({ opens, plain, ignores }))
    const { id, problem } = await begin()
    assert.equal(problem, undefined, at)
    assert.equal(rig.stands(id), chosen, at)
    assert.deepEqual(await rig.sent(1), [chosen], at)
    rig.write({ opens: 'default', plain })
    ignores = 9
    const refused = await begin()
    assert.equal(refused.id, '', at)
    assert.match(refused.problem!, said, at)
    await rig.caughtUp()
    assert.equal(rig.lines().filter(line => line.sent).length, 1, `${at}: nothing more was sent`)
  }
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

test('a chat is refused when its control goes away as it is set back, or lists the same choice as one that does more', async t => {
  for (const [name, start] of starts) for (const how of ['goes away', 'does more'] as const) {
    const agent = new TunedFake(), rig = await draftless(t, agent), at = `${name}, ${how}`
    const begin = await start(rig, t), create = agent.createSession.bind(agent)
    agent.createSession = async options => {
      const session = await create(options), read = session.options.bind(session), setOption = session.setOption.bind(session)
      let asked = false
      if (how === 'goes away') await setOption('approvals', 'never')
      session.setOption = async (id, value) => { asked = true; await setOption(id, value) }
      session.options = () => read().flatMap(option => option.id !== 'approvals' || option.type !== 'select' ? [option]
        : how === 'does more' ? [{ ...option, choices: option.choices.map(choice => choice.value === 'some' ? { ...choice, risk: 'elevated' as const } : choice) }]
        : asked ? [] : [option])
      return session
    }
    const answer = await begin()
    assert.equal(answer.id, '', at)
    assert.match(answer.problem!, how === 'goes away' ? /Approvals stays on .*Never ask.*Agent decides/ : /Approvals on .*Agent decides.* lets it do more/, at)
    assert.deepEqual(agent.opened[0]!.session.sent, [], at)
  }
})

test('a start that ends says whether its chat could be taken away', async t => {
  for (const [name, start] of starts) for (const how of ['does not close', 'spoke first', 'the person wrote in it'] as const) {
    const agent = new TunedFake(), at = `${name}, ${how}`
    let taken = false
    Object.assign(agent.info.capabilities, { pluginTools: true })
    Object.assign(agent, { pluginToolsAvailableAt: async () => {
      if (taken) return true
      taken = true
      const { session } = agent.opened[0]!
      const items = how === 'the person wrote in it' ? [{ type: 'userMessage' as const, id: itemId('item-1'), content: [{ type: 'text' as const, text: 'Wait' }] }] : []
      if (how !== 'does not close') {
        agent.emit({ type: 'turn/started', sessionId: session.id, turn: { id: turnId('turn-1'), status: 'inProgress', items } })
        agent.emit({ type: 'turn/completed', sessionId: session.id, turn: { id: turnId('turn-1'), status: 'completed', items } })
        assert.equal(rig.host.registry.get(runtimeId('tuned'), session.id)?.session.turns.length, 1, at)
      }
      await session.setOption('approvals', 'never')
      return true
    } })
    const rig = await draftless(t, agent)
    const begin = await start(rig, t), create = agent.createSession.bind(agent)
    agent.createSession = async options => {
      const session = await create(options)
      if (how === 'does not close') session.close = async () => { throw new Error('Not now.') }
      return session
    }
    const answer = await begin(), { session } = agent.opened[0]!
    assert.equal(answer.id, '', at)
    assert.match(answer.problem!, how === 'the person wrote in it' ? /Nothing was sent, and its chat is still in HarnessDesk/ : /Nothing was sent, and no chat was kept/, at)
    assert.deepEqual(session.sent, [], at)
    const { data } = await rig.host.call('session/index', { pageSize: 50 })
    assert.equal(data.some(one => one.id === session.id), how === 'the person wrote in it', at)
  }
})

test('a chat is judged as it opens, before the desk takes it in, and again as its message leaves', async t => {
  for (const [name, start] of starts) for (const when of ['as it opens', 'once taken in', 'as it is sent'] as const) {
    const agent = new TunedFake(), at = `${name}, ${when}`
    // Asked once the desk has taken the opened chat in, and never before.
    let taken = false, looked = 0
    Object.assign(agent.info.capabilities, { pluginTools: true })
    Object.assign(agent, { pluginToolsAvailableAt: async () => { taken = true; return true } })
    const rig = await draftless(t, agent)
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
    // The desk makes a folder for a chat with no project, and takes it away again. A project's own folder stays.
    assert.equal(existsSync(agent.opened[0]!.options.cwd), name !== 'no project', `${at}: its folder`)
  }
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { asSignInRefusal, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

import { openClientDoor } from '../src/client-door.js'
import { refuseAssistantOption, signedInOf, standsWide } from '../src/client-agents.js'
import { allowAssistant, Peer } from './fixtures/door-peer.js'
import { silent, start, stop } from './fixtures/harness.js'
import { controls, TunedFake, type Values } from './fixtures/tuned-runtime.js'

const rig = async (t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-agents-')
  const home = join(directory, 'home'), work = join(directory, 'work')
  await mkdir(home); await mkdir(work)
  const agent = new TunedFake()
  const h = await start({ catalogRefreshMs: 0 }, home, agent)
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peers: Peer[] = []
  t.after(async () => {
    for (const peer of peers) peer.socket.close()
    await door.close(); await stop(h); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const peer = async () => { const one = await Peer.open(door.socketPath); peers.push(one); return one }
  const assistant = async (may: { start?: boolean; settings?: boolean } = {}) => {
    const one = await peer(); await allowAssistant(h.host, one, may, `example-client-${peers.length}`); return one
  }
  return { host: h.host, agent, peer, assistant, work: await realpath(work) }
}
const ok = (answer: any) => { assert.equal(answer.error, undefined, JSON.stringify(answer)); return answer.result }

test('signed in, signed out, not needed and unknown are four different answers', () => {
  const methods = [{ id: 'browser', label: 'Sign in', flow: 'browser' as const }]
  const account = { kind: 'apiKey' as const, label: 'dev@example.com' }
  assert.equal(signedInOf(null), 'unknown')
  assert.equal(signedInOf({ accounts: [account], signInMethods: methods }), 'yes')
  assert.equal(signedInOf({ accounts: [], signInMethods: methods }), 'no')
  assert.equal(signedInOf({ accounts: [], signInMethods: [] }), 'notNeeded')
})

test('an assistant sets how an agent works, and only ever makes what it may do more careful', () => {
  const at = (values: Values, id: string, value: OptionValue) => {
    const options = controls(values)
    return refuseAssistantOption(options, options.find(one => one.id === id)!, value)
  }
  for (const [id, value] of [['model', 'large'], ['effort', 'high'], ['fast', true], ['approvals', 'all'], ['voice', 'plain']] as const) {
    assert.equal(at({}, id, value), null, `${id}=${value}`)
  }
  assert.match(at({}, 'approvals', 'never')!, /only make it more careful/)
  assert.match(at({ approvals: 'all' }, 'approvals', 'some')!, /only make it more careful/)
  assert.match(at({}, 'effort', 'endless')!, /lets the agent do more/)
  assert.match(at({}, 'voice', 'loud')!, /leaves this setting to the person/)
  for (const value of ['gone', 'nothing', true]) assert.ok(at({}, 'model', value), String(value))
  const confirmed: ConfigOption = { id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: 'a', confirm: { title: 'Sure?', body: 'It costs more.' } as never, choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }
  assert.match(refuseAssistantOption([confirmed], confirmed, 'b')!, /asks the person/)
  assert.deepEqual([standsWide(controls()), standsWide(controls({ approvals: 'never' })), standsWide(controls({ effort: 'endless' }))], [false, true, true])
  assert.equal(standsWide([{ id: 'yes', type: 'boolean', category: '_permissions', label: 'Approve everything', currentValue: true }]), true)
})

test('the agents are read with their state, sign-in and model, and never whose account it is', async t => {
  const { agent, assistant } = await rig(t)
  agent.account = { accounts: [{ kind: 'apiKey', label: 'dev@example.com', email: 'dev@example.com' } as never], signInMethods: [] }
  const peer = await assistant()
  const list = await peer.call('client/agents', {})
  const mine = ok(list).find((one: any) => one.id === 'tuned')
  assert.deepEqual(mine, { id: 'tuned', name: 'Tuned Agent', state: 'ready', signedIn: 'yes', plan: null, usage: [], model: 'small' })
  const shown = await peer.call('client/agent', { runtime: 'tuned' })
  assert.doesNotMatch(JSON.stringify([list, shown]), /example\.com/)
  const options = Object.fromEntries(ok(shown).options.map((one: any) => [one.id, one]))
  assert.equal(options.model.refused, undefined)
  assert.deepEqual(options.model.choices.filter((one: any) => one.refused).map((one: any) => one.value), ['gone'])
  assert.deepEqual(options.approvals.choices.filter((one: any) => !one.refused).map((one: any) => one.value), ['all', 'some'])
  assert.match(options.voice.refused, /leaves this setting to the person/)
  agent.account = { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] }
  assert.equal(ok(await peer.call('client/agents', {})).find((one: any) => one.id === 'tuned').signedIn, 'no')
  agent.setHealth({ state: 'unavailable', reason: 'notInstalled', message: 'Not installed.', remediation: 'Install it.' } as never)
  const gone = ok(await peer.call('client/agent', { runtime: 'tuned' }))
  assert.deepEqual([gone.state, gone.problem, gone.signedIn, gone.options], ['unavailable', 'Not installed. Install it.', 'unknown', []])
})

test('what new work starts with changes all together or not at all, and the window is told', async t => {
  const { host, peer, assistant } = await rig(t)
  const told: any[] = []
  host.addBroadcaster(notification => { if (notification.method === 'runtime/defaultsChanged') told.push(notification.params) })
  const reader = await assistant()
  assert.equal((await reader.call('client/agent/set', { runtime: 'tuned', set: { model: 'large' } })).error.code, 'assistantNotAllowed')
  const terminal = await peer(); await terminal.hello()
  const refused = await terminal.call('client/agent/set', { runtime: 'tuned', set: { model: 'large' } })
  assert.equal(refused.error.code, 'tierNotGranted')
  assert.match(refused.error.message, /command line does not change settings/)

  const setter = await assistant({ settings: true })
  const after = ok(await setter.call('client/agent/set', { runtime: 'tuned', set: { effort: 'high', fast: 'true', model: 'large', approvals: 'all' } }))
  assert.equal(after.model, 'large')
  const now = Object.fromEntries(after.options.map((one: any) => [one.id, one.value]))
  assert.deepEqual(now, { model: 'large', effort: 'high', fast: true, approvals: 'all', voice: 'plain' })
  assert.deepEqual(told, [{ runtime: 'tuned', values: { model: 'large', effort: 'high', fast: true, approvals: 'all' } }])
  assert.deepEqual(ok(await reader.call('client/agent', { runtime: 'tuned' })).options.map((one: any) => one.value), ['large', 'high', true, 'all', 'plain'])

  for (const [set, why] of [
    [{ model: 'small', approvals: 'some' }, /more careful/],
    [{ model: 'small', voice: 'loud' }, /leaves this setting to the person/],
    [{ model: 'small', missing: 'x' }, /no setting called missing/],
    [{ model: 'gone' }, /./],
  ] as const) {
    const answer = await setter.call('client/agent/set', { runtime: 'tuned', set })
    assert.equal(answer.error?.code, 'refused', JSON.stringify(answer))
    assert.match(answer.error.message, why)
  }
  assert.equal(told.length, 1, 'nothing of a refused change is kept')
  assert.equal(ok(await reader.call('client/agent', { runtime: 'tuned' })).model, 'large')
})

// The agent's own file said full access and never ask, new work here did not, and an assistant was told the first (2026-12-24).
test('what an agent may do is told as new work here starts, not as the agent’s own file has it', async t => {
  const { agent, assistant } = await rig(t)
  agent.defaultSessionOptions = async (_cwd?: string, values: Values = {}) => controls({ approvals: 'never', ...values })
    .map(one => one.id === 'approvals' && one.type === 'select' ? { ...one, recommendedValue: 'some' } : one)
  const setter = await assistant({ settings: true })
  const approvals = (answer: any) => ok(answer).options.find((one: any) => one.id === 'approvals').value
  assert.equal(approvals(await setter.call('client/agent', { runtime: 'tuned' })), 'some')
  assert.equal(approvals(await setter.call('client/agent/set', { runtime: 'tuned', set: { effort: 'high' } })), 'some', 'another setting changes nothing here')
})

test('a wide setting the person saved is told as a task from an assistant starts, which is without it', async t => {
  const { host, agent, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const client = await assistant({ start: true, settings: true })
  for (const saved of [{ approvals: 'never' }, { model: 'large', approvals: 'never', effort: 'endless' }, { approvals: 'all', effort: 'high' }]) {
    await host.call('app/state/set', { patch: { draftValues: { tuned: saved } } })
    const { options, model } = ok(await client.call('client/agent', { runtime: 'tuned' }))
    ok(await client.call('brief/start', { brief: 'Fix it', cwd: work, seat: { runtime: 'tuned' } }))
    const real = agent.opened.at(-1)!.session.options()
    assert.deepEqual(options.map((one: any) => [one.id, one.value]), real.map(one => [one.id, one.currentValue]), JSON.stringify(saved))
    assert.equal(model, real.find(one => one.id === 'model')!.currentValue)
  }
})

test('a model that would also stop the agent asking is the person’s to choose', async t => {
  const { assistant } = await rig(t)
  const setter = await assistant({ settings: true })
  const answer = await setter.call('client/agent/set', { runtime: 'tuned', set: { model: 'wide' } })
  assert.equal(answer.error?.code, 'refused', JSON.stringify(answer))
  assert.match(answer.error.message, /also let the agent do more/)
  assert.equal(ok(await setter.call('client/agent', { runtime: 'tuned' })).model, 'small')
})

test('no change makes an agent ask less, whatever its other settings already stand on', async t => {
  const { host, assistant } = await rig(t)
  const saved = async (values: object) => { await host.call('app/state/set', { patch: { draftValues: { tuned: values } } }) }
  const kept = async () => ((await host.call('app/state/get', {}) as any)['draftValues']).tuned
  const setter = await assistant({ settings: true })
  const set = (values: object) => setter.call('client/agent/set', { runtime: 'tuned', set: values })
  // One control the person set wide does not let another follow it.
  await saved({ effort: 'endless' })
  assert.match((await set({ model: 'wide' })).error?.message ?? '', /also let the agent do more/)
  assert.deepEqual(await kept(), { effort: 'endless' })
  // The careful choice the person made stays theirs on a model that would drop to its own, and on one with no such setting.
  await saved({ approvals: 'all' })
  ok(await set({ model: 'wide' }))
  assert.deepEqual(await kept(), { model: 'wide', approvals: 'all' })
  ok(await set({ model: 'bare' }))
  assert.deepEqual(await kept(), { model: 'bare', approvals: 'all' })
  assert.equal(ok(await set({ model: 'small' })).options.find((one: any) => one.id === 'approvals').value, 'all')
  // A saved model the agent withdrew hides nothing of what it may do.
  await saved({ model: 'withdrawn', approvals: 'all' })
  const shown = Object.fromEntries(ok(await setter.call('client/agent', { runtime: 'tuned' })).options.map((one: any) => [one.id, one.value]))
  assert.deepEqual([shown.model, shown.approvals], ['small', 'all'])
  ok(await set({ effort: 'high' }))
  assert.equal((await kept()).approvals, 'all')
})

test('a permission the person saved outlasts a model that cannot take it, whether the control is gone or only off', async t => {
  const { host, agent, assistant } = await rig(t)
  const saved = async (values: object) => { await host.call('app/state/set', { patch: { draftValues: { tuned: values } } }) }
  const kept = async () => ((await host.call('app/state/get', {}) as any)['draftValues']).tuned
  const setter = await assistant({ settings: true })
  const set = (values: object) => setter.call('client/agent/set', { runtime: 'tuned', set: values })
  for (const model of ['locked', 'narrow']) {
    await saved({ approvals: 'all' })
    ok(await set({ model }))
    assert.deepEqual(await kept(), { model, approvals: 'all' }, model)
    ok(await set({ effort: 'high' }))
    assert.deepEqual(await kept(), { model, effort: 'high', approvals: 'all' }, model)
    assert.equal(ok(await set({ model: 'small' })).options.find((one: any) => one.id === 'approvals').value, 'all')
  }
  // Back from a model without the control, to one that will not take the saved choice: judged by that choice.
  await saved({ model: 'bare', approvals: 'all' })
  agent.reading = async () => {}
  assert.match((await set({ model: 'stubborn' })).error?.message ?? '', /also let the agent do more/)
  assert.deepEqual(await kept(), { model: 'bare', approvals: 'all' })
  // On a model that stands on its own choice and says it cannot take the saved one, that choice is not a way to write over it.
  await saved({ model: 'lapsing', approvals: 'all' })
  assert.match((await set({ approvals: 'some' })).error?.message ?? '', /let the agent do more/)
  assert.deepEqual(await kept(), { model: 'lapsing', approvals: 'all' })
})

test('Change settings taken away while the agent is being asked: nothing is saved', async t => {
  const { host, agent, assistant } = await rig(t)
  const setter = await assistant({ settings: true })
  const held = async () => ((await host.call('app/state/get', {}) as any)['draftValues'])?.tuned
  const before = await held()
  agent.reading = async values => {
    if (values['model'] !== 'large') return
    agent.reading = null
    await host.call('assistants/update', { id: (await host.call('assistants/state', {})).assistants[0]!.id, permission: 'settings', allowed: false })
  }
  const late = await setter.call('client/agent/set', { runtime: 'tuned', set: { model: 'large' } })
  assert.equal(late.error?.code, 'assistantNotAllowed', JSON.stringify(late))
  assert.deepEqual(await held(), before)
})

test('a change never writes over a newer one, and is not made for an assistant that left', async t => {
  const { host, agent, assistant } = await rig(t)
  const kept = async () => ((await host.call('app/state/get', {}) as any)['draftValues'])?.tuned
  const [one, two] = [await assistant({ settings: true }), await assistant({ settings: true })]
  const both = await Promise.all([one, two].map((peer, at) => peer.call('client/agent/set', { runtime: 'tuned', set: at === 0 ? { model: 'large' } : { effort: 'high' } })))
  both.forEach(ok)
  assert.deepEqual(await kept(), { model: 'large', effort: 'high' })
  // The person chooses in the window while the agent is still being asked.
  agent.reading = async values => { if (values['effort'] !== 'medium') return; agent.reading = null; await host.call('app/state/set', { patch: { draftValues: { tuned: { model: 'small' } } } }) }
  const late = await one.call('client/agent/set', { runtime: 'tuned', set: { effort: 'medium' } })
  assert.match(late.error?.message ?? '', /has just changed Tuned Agent’s settings/, JSON.stringify(late))
  assert.deepEqual(await kept(), { model: 'small' })
  let reached!: () => void, release!: () => void
  const reading = new Promise<void>(resolve => { reached = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  agent.reading = async () => { reached(); await gate }
  void two.call('client/agent/set', { runtime: 'tuned', set: { model: 'large' } })
  await reading
  const gone = new Promise(resolve => two.socket.once('close', resolve))
  two.socket.close(); await gone
  release()
  ok(await one.call('client/agent/set', { runtime: 'tuned', set: { fast: true } }))
  assert.deepEqual(await kept(), { model: 'small', fast: true })
})

test('signing in opens the app’s own page, once, and the assistant learns only that it opened', async t => {
  const { host, assistant } = await rig(t)
  assert.equal((await (await assistant({ start: true })).call('client/agent/signIn', { runtime: 'tuned' })).error?.code, 'assistantNotAllowed')
  const peer = await assistant({ settings: true })
  assert.deepEqual(ok(await peer.call('client/agent/signIn', { runtime: 'tuned' })), { opened: true })
  const { page } = await host.call('assistants/state', {})
  assert.deepEqual({ ...page, id: 'x' }, { id: 'x', page: 'signIn', runtime: 'tuned' })
  await host.call('assistants/pageOpened', { id: 'another' })
  assert.ok((await host.call('assistants/state', {})).page, 'another page being opened is not this one')
  assert.equal((await host.call('assistants/pageOpened', { id: page!.id })).page, null)
  assert.ok((await peer.call('client/agent/signIn', { runtime: 'nobody' })).error)
  assert.equal((await host.call('assistants/state', {})).page, null)
})

test('a task from an assistant starts carefully, counts against the day, and is followed to its changes', async t => {
  const { host, agent, assistant, work } = await rig(t)
  execFileSync('git', ['init', '-q'], { cwd: work })
  await writeFile(join(work, 'a.txt'), 'one\n')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: work, stdio: 'pipe' })
  git('add', '.'); git('commit', '-qm', 'start')
  await host.call('workspace/open', { path: work })
  await host.call('app/state/set', { patch: { draftValues: { tuned: { model: 'large', approvals: 'never' } } } })
  const used = async () => (await host.call('app/mcpStarts/get', {})).started
  const reader = await assistant()
  assert.equal((await reader.call('brief/start', { brief: 'Fix it', cwd: work })).error.code, 'assistantNotAllowed')
  assert.deepEqual(ok(await reader.call('client/projects', {})).map((one: any) => [one.path, one.name]), [[work, 'work']])

  const peer = await assistant({ start: true })
  const full = await peer.call('brief/start', { brief: 'Fix it', cwd: work, mode: 'full' })
  assert.equal(full.error?.code, 'refused')
  assert.match(full.error.message, /cannot start work with full access/)
  assert.equal(await used(), 0, 'a refused start is given back')

  const run = ok(await peer.call('brief/start', { brief: 'Fix it', cwd: work, seat: { runtime: 'tuned' } }))
  const { session } = agent.opened[0]!
  assert.equal(session.options().find(one => one.id === 'model')!.currentValue, 'large', 'the person’s own model')
  assert.equal(session.options().find(one => one.id === 'approvals')!.currentValue, 'some', 'and not the choice that never asks')
  assert.equal(await used(), 1)
  await writeFile(join(work, 'a.txt'), 'one\ntwo\n')
  await writeFile(join(work, '.env'), 'TOKEN=example\n')
  session.answer('Done.')
  assert.equal(ok(await reader.call('brief/read', { run: run.run })).lastMessage, 'Done.')
  const changes = ok(await reader.call('brief/changes', { run: run.run }))
  assert.deepEqual(changes.files.find((one: any) => one.path === 'a.txt'), { path: 'a.txt', added: 1, removed: 0, diff: '@@ -1 +1,2 @@\n one\n+two' })
  assert.doesNotMatch(JSON.stringify(changes), /TOKEN=/)

  ok(await peer.call('brief/start', { brief: 'And this', continue: run.run }))
  assert.equal(await used(), 2, 'a further turn is work too')
  session.answer('Done again.')
  await session.setOption('approvals', 'never')
  const widened = await peer.call('brief/start', { brief: 'More', continue: run.run })
  assert.equal(widened.error?.code, 'refused', JSON.stringify(widened))
  assert.match(widened.error.message, /gave this conversation more access/)
  assert.equal(await used(), 2)
})



// A name that reaches Codex as the first turn begins can be refused, and the list then shows the whole brief (2026-12-25).
test('a task from an assistant has its name before its work begins, and one with no name of its own takes its first line', async t => {
  const { host, agent, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true })
  const create = agent.createSession.bind(agent), named: (string | null)[] = []
  agent.createSession = async options => {
    const session = await create(options), send = session.send.bind(session)
    session.send = async (...given: Parameters<typeof send>) => {
      named.push((await host.call('session/list', { runtime: agent.info.id })).data.find(one => one.id === session.id)?.title ?? null)
      return await send(...given)
    }
    return session
  }
  ok(await peer.call('brief/start', { brief: 'Read price.js\nand say what it exports', cwd: work, mode: 'read', title: 'What price.js exports' }))
  ok(await peer.call('brief/start', { brief: 'Read price.js\nand say what it exports', cwd: work, mode: 'read' }))
  assert.deepEqual(named, ['What price.js exports', 'Read price.js'])
})

test('settings that could not be read are said to be that, never told from the agent’s own file', async t => {
  const { host, agent, assistant } = await rig(t)
  const client = await assistant({ settings: true })
  const plain = agent.defaultSessionOptions.bind(agent)
  // Only the reading a task starts by fails: what the person saved is still there to read, and is not what a task has.
  await host.call('app/state/set', { patch: { draftValues: { tuned: { approvals: 'never', effort: 'high' } } } })
  agent.reading = async values => { if (values['effort'] && !values['approvals']) throw new Error('The disk is full.') }
  assert.equal((await client.call('client/agent', { runtime: 'tuned' })).error?.message, 'The disk is full.')
  agent.reading = null
  await host.call('app/state/set', { patch: { draftValues: { tuned: {} } } })
  // Its own file never asks, and new work here asks: with the second read gone, only the file's word would be left.
  agent.defaultSessionOptions = async (cwd, values = {}) => {
    if (Object.keys(values).length > 0) throw new Error('The disk is full.')
    return (await plain(cwd, { approvals: 'never' })).map(one => one.id === 'approvals' ? { ...one, recommendedValue: 'some' } as ConfigOption : one)
  }
  const shown = await client.call('client/agent', { runtime: 'tuned' })
  assert.equal(shown.error?.message, 'The disk is full.', JSON.stringify(shown))
})

test('a change is answered with what a task then starts with, and is not kept where that cannot be read', async t => {
  const { host, agent, assistant } = await rig(t)
  const client = await assistant({ settings: true })
  const save = async (values: object) => { await host.call('app/state/set', { patch: { draftValues: { tuned: values } } }) }
  const saved = async () => ((await host.call('app/state/get', {}) as any)['draftValues'])?.tuned
  const set = () => client.call('client/agent/set', { runtime: 'tuned', set: { effort: 'high' } })
  await save({ approvals: 'never' })
  // Only the reading a task starts by leaves the wide choice out.
  agent.reading = async values => { if (values['effort'] === 'high' && !values['approvals']) throw new Error('The disk is full.') }
  assert.equal((await set()).error?.message, 'The disk is full.')
  assert.deepEqual(await saved(), { approvals: 'never' }, 'nothing was kept')
  agent.reading = null
  const answer = ok(await set())
  assert.deepEqual(await saved(), { approvals: 'never', effort: 'high' }, 'the person’s own choice stays theirs')
  assert.deepEqual(answer.options.map((one: any) => [one.id, one.value]), [['model', 'small'], ['effort', 'high'], ['fast', false], ['approvals', 'some'], ['voice', 'plain']])
  assert.deepEqual(ok(await client.call('client/agent', { runtime: 'tuned' })).options, answer.options, 'and it reads the same afterwards')
})

test('a choice is offered only where the setter would take it, judged on what the person saved', async t => {
  const { host, agent, assistant } = await rig(t)
  const client = await assistant({ settings: true })
  // An automatic reviewer the person chose: a task starts without it, and the approvals beside it are still theirs to change.
  const plain = agent.defaultSessionOptions.bind(agent)
  agent.defaultSessionOptions = async (cwd, values = {}) => [...await plain(cwd, values), { id: 'reviewer', type: 'select', category: '_permissions', label: 'Reviewer',
    currentValue: String(values['reviewer'] ?? 'person'), choices: [{ value: 'person', label: 'The person' }, { value: 'automatic', label: 'Automatic', risk: 'elevated' }] }] as readonly ConfigOption[]
  const offered = async () => {
    const { options } = ok(await client.call('client/agent', { runtime: 'tuned' }))
    const one = options.find((one: any) => one.id === 'approvals'), all = one.choices.find((choice: any) => choice.value === 'all')
    return { value: one.value, reviewer: options.find((one: any) => one.id === 'reviewer').value, all: one.refused === undefined && all.refused === undefined }
  }
  const taken = async () => (await client.call('client/agent/set', { runtime: 'tuned', set: { approvals: 'all' } })).error === undefined
  await host.call('app/state/set', { patch: { draftValues: { tuned: { reviewer: 'automatic' } } } })
  assert.deepEqual(await offered(), { value: 'some', reviewer: 'person', all: false })
  assert.equal(await taken(), false)
  await host.call('app/state/set', { patch: { draftValues: { tuned: {} } } })
  assert.deepEqual(await offered(), { value: 'some', reviewer: 'person', all: true })
  assert.equal(await taken(), true)
})

test('a name the agent does not answer holds no task up, and its late answer puts no older name back', { timeout: 20_000 }, async t => {
  const { host, agent, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true })
  const create = agent.createSession.bind(agent)
  let answer!: () => void
  const gate = new Promise<void>(resolve => { answer = resolve })
  agent.createSession = async options => {
    const session = await create(options), named = session.setTitle.bind(session)
    session.setTitle = async title => { if (title === 'Retries') await gate; await named(title) }
    return session
  }
  const { run, sessionId } = ok(await peer.call('brief/start', { brief: 'Fix it', cwd: work, title: 'Retries' }))
  assert.equal(agent.opened[0]!.session.sent.length, 1, 'the work began')
  assert.equal(ok(await peer.call('brief/read', { run })).outcome, null, 'and is found under its own number')
  const at = { runtime: agent.info.id, sessionId }
  await host.call('session/setTitle', { ...at, title: 'An early one' })
  await host.call('session/setTitle', { ...at, title: 'The person’s own' })
  answer(); await new Promise(resolve => setTimeout(resolve, 50))
  // The agent took the older name last, so it was told the newest again.
  assert.deepEqual(agent.titles, ['An early one', 'The person’s own', 'Retries', 'The person’s own'])
  for (const list of [await host.call('session/index', {}), await host.call('session/list', { runtime: agent.info.id })]) {
    assert.equal(list.data.find(one => one.id === sessionId)?.title, 'The person’s own')
  }
})

test('a name that is refused, or a permission taken back while it is asked for, leaves the start as it should be', async t => {
  const { host, agent, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true })
  const create = agent.createSession.bind(agent)
  let naming: () => Promise<void> = async () => { throw new Error('No names here.') }
  agent.createSession = async options => { const session = await create(options); session.setTitle = () => naming(); return session }
  ok(await peer.call('brief/start', { brief: 'Fix it', cwd: work }))
  assert.equal(agent.opened[0]!.session.sent.length, 1)
  const used = async () => (await host.call('app/mcpStarts/get', {})).started
  assert.equal(await used(), 1)
  naming = async () => { const [one] = (await host.call('assistants/state', {})).assistants; await host.call('assistants/update', { id: one!.id, permission: 'start', allowed: false }) }
  assert.equal((await peer.call('brief/start', { brief: 'And this', cwd: work })).error?.code, 'assistantNotAllowed')
  assert.equal(agent.opened[1]!.session.sent.length, 0, 'the work never began')
  assert.deepEqual((await host.call('session/list', { runtime: agent.info.id })).data.map(one => String(one.id)), ['tuned-1'], 'and its conversation is gone')
  assert.equal(await used(), 1)
})

test('a task gone on with later is named once it is under way, and a signed-out agent still says so when it is reopened', async t => {
  const { host, agent, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true })
  const { run, sessionId } = ok(await peer.call('brief/start', { brief: 'Fix it', cwd: work, title: 'First' }))
  const { session } = agent.opened[0]!, at = { runtime: agent.info.id, sessionId }
  const title = async () => (await host.call('session/list', { runtime: agent.info.id })).data.find(one => one.id === sessionId)?.title
  session.answer('Done.')
  ok(await peer.call('brief/start', { brief: 'And this', continue: run, title: 'Second' }))
  assert.equal(await title(), 'Second')
  session.answer('Done again.')
  await host.call('session/close', at)
  agent.resumeFailure = asSignInRefusal(new Error('Authentication required'))
  const signedOut = await peer.call('brief/start', { brief: 'More', continue: run, title: 'Third' })
  assert.deepEqual([signedOut.error?.code, signedOut.error?.message], ['refused',
    'Tuned Agent is signed out. Ask the person to sign in to it in HarnessDesk: agent_sign_in brings up the page. Then call again.'])
  assert.equal(await title(), 'Second', 'a refused one keeps the name it had')
  // Without the mark it is a conversation that could not be reopened, in the agent's own words.
  agent.resumeFailure = new Error('The disk is full.')
  assert.match((await peer.call('brief/start', { brief: 'More', continue: run })).error.message, /could not reopen this conversation: The disk is full\./)
  // One the person archived is still in the list of runs, so it is not said to be missing.
  agent.resumeFailure = null
  await host.call('session/archive', { ...at, archived: true })
  assert.ok(ok(await peer.call('brief/list', {})).some((one: any) => one.id === run))
  const archived = await peer.call('brief/start', { brief: 'More', continue: run })
  assert.deepEqual([archived.error?.code, archived.error?.message], ['refused', 'This task is archived. Ask the person to unarchive it in HarnessDesk, then try again.'])
})

test('a signed-out agent says who it is and what to do next, on a start, on its settings and in a task that ended for it', async t => {
  const { host, agent, peer, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const client = await assistant({ start: true })
  const told = (then: string) => `Tuned Agent is signed out. Ask the person to sign in to it in HarnessDesk: agent_sign_in brings up the page. Then ${then}.`
  const task = { brief: 'Fix it', cwd: work, seat: { runtime: 'tuned' } }

  const run = ok(await client.call('brief/start', task))
  agent.opened[0]!.session.fail('Please log in. Use `/login`.', 'auth')
  const read = ok(await client.call('brief/read', { run: run.run }))
  assert.equal(read.outcome, 'failed')
  assert.equal(read.error, `${told('start the task again')} It said: Please log in. Use \`/login\`.`)

  agent.account = { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }], refusal: 'Authentication required' }
  agent.createSession = async () => { throw asSignInRefusal(new Error('Authentication required')) }
  const start = await client.call('brief/start', task)
  assert.deepEqual([start.error?.code, start.error?.message], ['refused', told('call again')])
  agent.reading = async () => { throw asSignInRefusal(new Error('Authentication required')) }
  const shown = await client.call('client/agent', { runtime: 'tuned' })
  assert.deepEqual([shown.error?.code, shown.error?.message], ['refused', told('call again')])

  // Another program of the person's is told in their own terms.
  const program = await peer()
  await program.hello()
  assert.match((await program.call('brief/start', { ...task, mode: 'read' })).error.message, /^Tuned Agent is signed out\. Sign in to it in HarnessDesk, then try again\.$/)

  // The account still holds that refusal. A later failure for another reason keeps its own words.
  agent.reading = async () => { throw new Error('The disk is full.') }
  assert.equal((await client.call('client/agent', { runtime: 'tuned' })).error?.message, 'The disk is full.')
  agent.reading = null
  agent.createSession = async () => { throw new Error('The disk is full.') }
  assert.equal((await client.call('brief/start', task)).error?.message, 'The disk is full.')
})

test('a name the desk does not have is answered with where the names are', async t => {
  const { host, assistant, peer: door, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true, settings: true })
  const agent = ['refused', 'No agent called nobody on this desk. agents lists the ones there are.']
  const said = async (method: string, params: object) => { const { error } = await peer.call(method, params); return [error?.code, error?.message] }
  assert.deepEqual(await said('client/agent', { runtime: 'nobody' }), agent)
  assert.deepEqual(await said('client/agent/set', { runtime: 'nobody', set: { model: 'large' } }), agent)
  assert.deepEqual(await said('client/agent/signIn', { runtime: 'nobody' }), agent)
  assert.deepEqual(await said('brief/start', { brief: 'Fix it', cwd: work, seat: { runtime: 'nobody' } }), agent)
  assert.deepEqual(await said('brief/read', { run: 'brief-gone' }), ['runMissing', 'There is no such task on this desk.'])
  assert.deepEqual(await said('brief/start', { brief: 'More', continue: 'brief-gone' }),
    ['refused', 'There is no such task on this desk to go on with. runs with all set to true lists every one.'])
  const program = await door()
  await program.hello()
  assert.equal((await program.call('brief/start', { brief: 'More', continue: 'brief-gone' })).error?.message,
    'There is no such task on this desk to go on with. harnessdesk runs --all lists every one.')
})

test('a task in a folder outside Git says its changes cannot be shown', async t => {
  const { host, agent, assistant, work } = await rig(t)
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true })
  const run = ok(await peer.call('brief/start', { brief: 'Look', cwd: work, mode: 'read' }))
  agent.opened[0]!.session.answer('Nothing to do.')
  assert.equal(agent.opened[0]!.session.options().find(one => one.id === 'approvals')!.currentValue, 'all')
  const answer = await peer.call('brief/changes', { run: run.run })
  assert.equal(answer.error?.code, 'refused')
  assert.match(answer.error.message, /may not be in Git/)
  assert.ok((await peer.call('brief/changes', { run: 'brief-none' })).error)
})

test('the day’s number holds for tasks', async t => {
  const { host, assistant, work } = await rig(t)
  await host.call('app/mcpStarts/set', { revision: (await host.call('app/mcpStarts/get', {})).revision, dailyStarts: 1 })
  await host.call('workspace/open', { path: work })
  const peer = await assistant({ start: true })
  ok(await peer.call('brief/start', { brief: 'One', cwd: work }))
  assert.equal((await peer.call('brief/start', { brief: 'Two', cwd: work })).error?.code, 'mcpDailyCap')
})

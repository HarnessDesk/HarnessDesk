import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { approvalId, asSignInRefusal, itemId, localSessionClose, sessionLabel, type AgentSession, type Approval, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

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
  return { host: h.host, door, agent, peer, assistant, work: await realpath(work) }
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
  // Keep both starts on the same local day, even when the test runs across midnight.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 26, 23, 59, 59) })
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
/** Switches an agent starts with on, unless it is told otherwise. */
const switches = (values: Values): readonly ConfigOption[] => {
  const on = (id: string) => values[id] !== false
  const confirm = { title: 'Sure?', body: 'It costs more.', action: 'Turn on' }
  return [
    { id: 'thinking', type: 'boolean', category: 'thought_level', label: 'Thinking', currentValue: on('thinking') },
    { id: 'widest', type: 'boolean', category: '_speed', label: 'Widest window', currentValue: on('widest'), confirm },
    { id: 'unplaced', type: 'boolean', category: 'other', label: 'Unplaced', currentValue: on('unplaced'), confirm },
  ]
}
const pace = ['model', 'effort', 'fast', 'thinking', 'widest']

test('a task starts with the settings the agent is shown with, whether or not it names the agent', async t => {
  const { host, agent, peer, assistant, work } = await rig(t)
  agent.more = switches
  await host.call('workspace/open', { path: work })
  await host.call('app/state/set', { patch: { activeRuntime: 'tuned', draftValues: { tuned: { model: 'large', fast: true } } } })
  const helper = await assistant({ start: true }), terminal = await peer()
  await terminal.hello()
  const read = (options: readonly { id: string; value?: unknown; currentValue?: unknown }[]) =>
    Object.fromEntries(options.filter(one => pace.includes(one.id)).map(one => [one.id, one.value ?? one.currentValue]))
  const shown = read(ok(await helper.call('client/agent', { runtime: 'tuned' })).options)
  assert.deepEqual(shown, { model: 'large', effort: 'medium', fast: true, thinking: true, widest: true })
  const started = async (client: Peer, more: object) => {
    ok(await client.call('brief/start', { brief: 'Fix it', cwd: work, ...(client === terminal ? { mode: 'read' } : {}), ...more }))
    return agent.opened.at(-1)!.session.options()
  }
  for (const client of [helper, terminal]) {
    assert.deepEqual(read(await started(client, {})), shown, 'with no agent named')
    const named = await started(client, { seat: { runtime: 'tuned' } })
    assert.deepEqual(read(named), shown, 'with the agent named')
    assert.equal(named.find(one => one.id === 'unplaced')!.currentValue, false, 'a switch nobody can place is not carried over')
    assert.deepEqual(read(await started(client, { seat: { runtime: 'tuned', model: 'small', effort: 'high' } })), { ...shown, model: 'small', effort: 'high' })
    assert.deepEqual(read(await started(client, { mode: 'read', seat: { runtime: 'tuned' } })), shown, 'and read only')
  }
  assert.equal(read(await started(terminal, { seat: { runtime: 'tuned', thinking: false } }))['thinking'], false, 'what the start says itself goes first')
  // Naming the model it is on changes nothing, so what the person saved for that model stays. Another model starts as its agent says.
  await host.call('app/state/set', { patch: { draftValues: { tuned: { model: 'large', effort: 'high', fast: true, thinking: false } } } })
  const saved = read(ok(await helper.call('client/agent', { runtime: 'tuned' })).options)
  assert.deepEqual(saved, { model: 'large', effort: 'high', fast: true, thinking: false, widest: true })
  for (const client of [helper, terminal]) {
    assert.deepEqual(read(await started(client, { seat: { runtime: 'tuned', model: 'large' } })), saved, 'with its own model named')
    assert.deepEqual(read(await started(client, { seat: { runtime: 'tuned', model: 'small' } })), { ...saved, model: 'small', effort: 'medium', thinking: true })
  }
})

test('an assistant is shown an agent as it is in a project it may work in, never in one it may not', async t => {
  const { host, agent, assistant, work } = await rig(t)
  const own = join(work, '..', 'person'), home = process.env['HOME']
  await mkdir(own); await writeFile(join(work, 'notes.txt'), 'notes')
  await host.call('workspace/open', { path: work }); await host.call('workspace/open', { path: own })
  process.env['HOME'] = own
  t.after(() => { process.env['HOME'] = home })
  const asked: (string | undefined)[] = [], read = agent.defaultSessionOptions.bind(agent)
  agent.defaultSessionOptions = async (cwd?: string, values: Values = {}) => { asked.push(cwd); return read(cwd, values) }
  const helper = await assistant({ settings: true })
  assert.deepEqual(ok(await helper.call('client/projects', {})).map((one: any) => one.path), [work])
  assert.equal(ok(await helper.call('client/agent', { runtime: 'tuned' })).folder, work)
  assert.equal(ok(await helper.call('client/agent/set', { runtime: 'tuned', set: { effort: 'high' } })).folder, work)
  assert.deepEqual([...new Set(asked)], [work], 'the other folder is not even read')
  // A project opened through a link stays the folder it was opened on, wherever the link leads later.
  const [link, linked, elsewhere] = ['link', 'linked', 'elsewhere'].map(name => join(work, '..', name)) as [string, string, string]
  await mkdir(linked); await mkdir(elsewhere); await symlink(linked, link)
  await host.call('workspace/open', { path: link })
  await rm(link); await symlink(elsewhere, link)
  asked.length = 0
  assert.equal(ok(await helper.call('client/agent', { runtime: 'tuned' })).folder, linked)
  assert.deepEqual([...new Set(asked)], [linked], 'nor what the link leads to now')
  const file = await helper.call('client/agent', { runtime: 'tuned', cwd: join(work, 'notes.txt') })
  assert.match(file.error?.message ?? '', /^That folder is not in a project open in HarnessDesk\./, 'a file is not a folder to work in')
})

test('an agent is shown as it is in the folder a task is for, and says when a task there would not start', async t => {
  const { host, agent, peer, assistant, work } = await rig(t)
  const other = join(work, '..', 'other'), closed = join(work, '..', 'closed')
  await mkdir(join(other, 'inner'), { recursive: true }); await mkdir(closed)
  await host.call('workspace/open', { path: other }); await host.call('workspace/open', { path: work })
  const read = agent.defaultSessionOptions.bind(agent)
  // One project has its own list of voices, and a saved choice is not on it.
  agent.defaultSessionOptions = async (cwd?: string, values: Values = {}) => (await read(cwd, values)).map(option =>
    option.id === 'voice' && option.type === 'select' && cwd?.startsWith(other) ? { ...option, currentValue: 'quiet', choices: [{ value: 'quiet', label: 'Quiet' }] } : option)
  const helper = await assistant({ start: true }), terminal = await peer()
  await terminal.hello()
  const first = ok(await helper.call('client/projects', {}))[0].path
  for (const client of [helper, terminal]) {
    const show = async (cwd?: string) => {
      const shown = ok(await client.call('client/agent', { runtime: 'tuned', ...(cwd ? { cwd } : {}) }))
      return [shown.folder, shown.options.find((one: any) => one.id === 'voice').value, shown.startRefused]
    }
    await host.call('app/state/set', { patch: { draftValues: {} } })
    assert.deepEqual(await show(work), [work, 'plain', undefined])
    assert.deepEqual(await show(join(other, 'inner')), [join(other, 'inner'), 'quiet', undefined])
    assert.ok([work, other].includes((await show())[0]), `with none named it says which it read; the first is ${first}`)
    await host.call('app/state/set', { patch: { draftValues: { tuned: { voice: 'loud' } } } })
    assert.deepEqual(await show(work), [work, 'loud', undefined])
    const [folder, , why] = await show(other)
    assert.equal(folder, other)
    const start = await client.call('brief/start', { brief: 'Fix it', cwd: other, mode: 'read', seat: { runtime: 'tuned' } })
    assert.equal(start.error?.message, why, 'the reason is the one a start gives')
    assert.match(why, /^Saved new-session choices need attention/)
    for (const cwd of [closed, join(closed, 'gone')]) {
      const outside = await client.call('client/agent', { runtime: 'tuned', cwd })
      assert.match(outside.error?.message ?? '', /^That folder is not in a project open in HarnessDesk\./, cwd)
    }
  }
})

test('a Team seat starts with the switches nobody asked for off', async t => {
  const { host, agent, work } = await rig(t)
  agent.more = switches
  execFileSync('git', ['init', '-q'], { cwd: work })
  await host.call('workspace/open', { path: work })
  await host.call('app/state/set', { patch: { draftValues: { tuned: { fast: true } } } })
  await mkdir(join(work, '.harnessdesk', 'agents', 'fixer'), { recursive: true })
  await writeFile(join(work, '.harnessdesk', 'agents', 'fixer', 'AGENT.md'), '---\nname: Fixer\nceiling: read\nprefer: [tuned]\n---\nFix the thing.\n')
  const goal = await host.call('goal/create', { root: work, sentence: 'Fix it' })
  await host.call('goal/seat', { goal: goal.goal.id, agent: 'fixer' })
  const now = Object.fromEntries(agent.opened.at(-1)!.session.options().map(one => [one.id, one.currentValue]))
  assert.deepEqual([now['fast'], now['thinking'], now['widest'], now['unplaced']], [false, false, false, false])
})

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
  // A long first line is the task's, not a name somebody chose: the list makes a short one of it. A name given with the task stands.
  const short = 'Read price.js and say what it exports, who imports it and which of those could take a smaller part of it'
  const calledBy = async (brief: string, more: { title?: string } = {}) => {
    const { sessionId } = ok(await peer.call('brief/start', { brief, cwd: work, mode: 'read', ...more }))
    const row = (await host.call('session/list', { runtime: agent.info.id })).data.find(one => one.id === sessionId)!
    return sessionLabel({ ...row, preview: brief.slice(0, 120) })
  }
  for (const brief of [short, `${short}, then write down for each of them what would be left out and who should be asked about it first`])
    assert.equal(await calledBy(brief), sessionLabel({ preview: brief.slice(0, 120) }))
  assert.equal(await calledBy(short, { title: `${short}, for Jane Doe` }), `${short}, for Jane Doe`)
})

test('a name the agent does not answer holds no task up', { timeout: 20_000 }, async t => {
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
  await host.call('session/setTitle', { ...at, title: 'The person’s own' })
  assert.deepEqual(agent.titles, ['The person’s own'], 'nor the person’s own name for it')
  answer()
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

/** A task an assistant handed out, with a second connection to wait on: a waiting call holds its own connection. */
const handedOut = async (t: TestContext) => {
  const r = await rig(t)
  await r.host.call('workspace/open', { path: r.work })
  const peer = await r.assistant({ start: true }), reader = await r.assistant()
  const { run } = ok(await peer.call('brief/start', { brief: 'Fix it', cwd: r.work }))
  const { session } = r.agent.opened[0]!
  // A wait that should have ended and did not fails on its own limit, instead of holding the file.
  const read = async (more: { wait?: boolean; seen?: readonly string[]; timeoutMs?: number } = {}, on = reader) =>
    ok(await on.call('brief/read', { run, ...(more.wait ? { timeoutMs: 20_000 } : {}), ...more }))
  /** A wait that has to be seen still waiting: a window that proves nothing arrives stays short. */
  const waiting = async (seen: readonly string[], on = reader) => {
    let done: any
    const answer = read({ wait: true, seen }, on).then(result => done = result)
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(done, undefined, `the wait ended with nothing new: ${JSON.stringify(done)}`)
    return { answer }
  }
  return { ...r, run, session, read, waiting, other: peer }
}
const told = (result: any) => (result.requests ?? []).map((one: any) => [one.kind, one.text])

test('a task that asks says what it asks, and a wait that was told of it waits for something new', async t => {
  const { session, read, waiting, assistant } = await handedOut(t)
  void session.askApproval(approvalId('ask-1')).catch(() => {})
  const first = await read({ wait: true })
  assert.equal(first.outcome, 'blocked')
  assert.deepEqual(told(first), [['command', 'rm']])
  const seen = first.requests.map((one: any) => one.id)

  // Told once: the next wait does not end on it again, and at its time limit still says it stands.
  const timed = await read({ wait: true, seen, timeoutMs: 100 })
  assert.equal(timed.outcome, 'timedOut')
  assert.deepEqual(told(timed), [['command', 'rm']])
  // Another caller has been told nothing, so nothing is hidden from it.
  const second = await assistant()
  assert.equal((await read({ wait: true }, second)).outcome, 'blocked')

  // A request this caller has not been told of ends its wait, with every one still open.
  const held = await waiting(seen)
  void session.askQuestion(approvalId('ask-2'), 'Which one?', [{ id: 'a', label: 'The first' }, { id: 'b', label: 'The second' }]).catch(() => {})
  const next = await held.answer
  assert.equal(next.outcome, 'asked')
  assert.deepEqual(told(next), [['command', 'rm'], ['userInput', 'Which one? (The first / The second)']])

  // Answered, the request is gone and the turn goes on: the wait ends with the turn.
  const both = next.requests.map((one: any) => one.id)
  const rest = await waiting(both)
  await session.respondToApproval(approvalId('ask-2'), { type: 'cancel' })
  session.answer('Done.')
  const done = await rest.answer
  assert.deepEqual([done.outcome, done.lastMessage, done.requests], ['finished', 'Done.', undefined])
})

test('a task whose agent goes on while a request stands ends when its turn ends', async t => {
  const { session, read, waiting } = await handedOut(t)
  void session.askApproval(approvalId('ask-1')).catch(() => {})
  const first = await read({ wait: true })
  const held = await waiting(first.requests.map((one: any) => one.id))
  session.answer('Went another way.')
  const done = await held.answer
  assert.deepEqual([done.outcome, done.lastMessage], ['finished', 'Went another way.'])
})

/** Requests as the adapters spell them, and what an assistant is told of each. */
const asking = async (t: TestContext) => {
  const r = await handedOut(t)
  let n = 0
  const ask = (approval: object, id = `ask-${++n}`) => r.agent.emit({ type: 'approval/requested', approval: { sessionId: r.session.id, requestedAt: 1, options: [], id: approvalId(id), ...approval } as unknown as Approval })
  const words = async () => ((await r.read()).requests ?? []).map((one: any) => one.text ?? null)
  return { ...r, ask, words }
}
const command = (line: string, more: object = {}) => ({ type: 'command', command: line, cwd: '/w', actions: [], ...more })
const question = (text: string, more: object = {}) => ({ type: 'userInput', tool: 'request_user_input', questions: [{ id: 'q', question: text, multiSelect: false, options: [] }], ...more })

test('of a command an assistant is told the program’s name, never an argument or what is typed into it', async t => {
  const { ask, words, read } = await asking(t)
  const lines: [string, string | null][] = [
    ["/bin/zsh -lc 'rm -rf build'", 'rm'],
    ['/usr/local/bin/tool --password hunter2', 'tool'],
    ['curl -u jane:hunter2 https://example.com', 'curl'],
    ['mysql -phunter2', 'mysql'],
    ['C:\\tools\\git.exe push', 'git.exe'],
    ['API_KEY=hunter2 ./send', null],
    ['PASSWORD=hunter2/next ./send', null],
    ["bash -lc 'PASSWORD=hunter2 run'", null],
    ["'hunter2 and more' run", null],
    ['jane@example.com --hunter2', null],
  ]
  for (const [line] of lines) ask(command(line))
  ask(command('sudo -S true', { kind: 'stdin', input: 'hunter2\n' }))
  ask({ type: 'permission', asks: 'command', summary: 'Run `login --password hunter2`', command: 'login --password hunter2' })
  // A line too long to be sent whole leaves only the agent's title, which is not told.
  ask({ type: 'permission', asks: 'command', summary: 'login --password hunter2' })
  assert.deepEqual(await words(), [...lines.map(([, name]) => name), null, 'login', null])
  assert.doesNotMatch(JSON.stringify(await read()), /hunter2|jane/)
})

test('a line that runs more than one command, or a word that only starts another, is the kind alone', async t => {
  const { ask, words } = await asking(t)
  const lines: [string, string | null][] = [
    ['cd /w && rm -rf build', null],
    ["/bin/zsh -lc 'cd /w && rm -rf build'", null],
    ['true || rm -rf build', null],
    ['ls; rm -rf build', null],
    ['cat list | tee copy', null],
    ['sleep 1 & rm -rf build', null],
    ['set -e\nrm -rf build', null],
    // Taking the shell off joins a script's lines, so the break is looked for before.
    ["bash -lc 'set -e\nrm -rf build'", null],
    ['ls\rrm -rf build', null],
    ['(rm -rf build)', null],
    ['echo $(rm -rf build)', null],
    ['echo `rm -rf build`', null],
    ['true > data.db', null],
    ['sudo rm -rf /', null],
    ["bash -lc 'sudo rm -rf /'", null],
    ['/usr/bin/env rm -rf build', null],
    ...['doas', 'xargs', 'nohup', 'time', 'nice', 'exec', 'command', 'eval', 'sh', 'bash', 'zsh', 'timeout 5', 'ssh host', 'npx', 'SUDO.EXE']
      .map((starter): [string, null] => [`${starter} rm -rf build`, null]),
    ['find . -name x -delete', null],
    ['find . -exec rm {} +', null],
    ['find . -name x', 'find'],
    ['rm -rf build', 'rm'],
    ['rm -rf build\n', 'rm'],
    ["/bin/zsh -lc 'rm -rf build'", 'rm'],
  ]
  for (const [line] of lines) ask(command(line))
  const told = await words()
  // Thirty-two are listed at a time.
  assert.deepEqual(lines.slice(0, 32).map(([line], index) => [line, told[index]]), lines.slice(0, 32))
  const rest = await asking(t)
  for (const [line] of lines.slice(32)) rest.ask(command(line))
  assert.deepEqual((await rest.words()).map((name: string | null, index: number) => [lines[32 + index]![0], name]), lines.slice(32))
})

test('a path that may not be told is counted, so a request never looks smaller than it is', async t => {
  const { ask, words } = await asking(t)
  const change = (path: string) => ({ path, diff: '', kind: { type: 'update' } })
  const files = (...paths: string[]) => ({ type: 'fileChange', changes: paths.map(change) })
  const token = `ghp_${'a1B2c3D4'.repeat(5).slice(0, 36)}`
  ask(files('/w/a.txt', '/w/API_KEY=abcd1234efgh', '/w/b.txt', '/w/a.txt'))
  ask(files('/w/API_KEY=abcd1234efgh', `/w/${token}`))
  ask(files(`/w/${token.slice(0, 20)}\u200b${token.slice(20)}`, '/w/a.txt'))
  ask(files(`/w/${token.slice(0, 20)} \n ${token.slice(20)}`))
  const many = Array.from({ length: 100 }, (_, index) => `/w/file-${String(index).padStart(3, '0')}.txt`)
  ask(files(...many))
  const [some, none, hidden, broken, long] = await words()
  assert.deepEqual([some, none, hidden, broken], ['/w/a.txt\n/w/b.txt\n(1 path not shown)', '(2 paths not shown)', '/w/a.txt\n(1 path not shown)', '(1 path not shown)'])
  // What does not fit is counted too, and only whole paths are told.
  const shown = long.split('\n'), note = shown.pop()
  assert.ok(long.length <= 500)
  assert.deepEqual(shown, many.slice(0, shown.length))
  assert.equal(note, `(${100 - shown.length} paths not shown)`)
})

test('a secret split by a break is found with the spaces beside it', async t => {
  const { ask, words, read } = await asking(t)
  const token = `ghp_${'a1B2c3D4'.repeat(5).slice(0, 36)}`
  const [head, tail] = [token.slice(0, 20), token.slice(20)]
  for (const gap of [' \n', '\n ', '  \n\n  ', ' \u200b ', ' \r ', ' \t ', ' \u2028 ']) ask(question(`Use ${head}${gap}${tail} here?`))
  ask(question('Set password =  \n abcd1234efgh ?'))
  assert.deepEqual(await words(), Array(8).fill(null))
  assert.doesNotMatch(JSON.stringify(await read()), /abcd1234|ghp_/)
})

test('of a tool server an assistant is told the name, never its words', async t => {
  const { ask, words, read } = await asking(t)
  const summary = 'Allow the docs server to read as jane@example.com?'
  const facts = (server: string, tool: string) => [{ label: 'Server', value: server }, { label: 'Tool', value: tool }, { label: 'Arguments', value: 'account: jane@example.com' }]
  ask({ type: 'permission', asks: 'tool', summary, facts: facts('docs', 'search') })
  ask({ type: 'permission', asks: 'tool', summary, facts: facts('jane@example.com', 'read all of jane@example.com') })
  ask({ type: 'permission', summary: 'harnessdesk: jane@example.com', flowBoardTool: { server: 'harnessdesk', tool: 'mcp__harnessdesk__list_intents' } })
  ask({ type: 'elicitation', server: 'docs', message: 'Signed in as jane@example.com. Go on?', schema: {} })
  // A server's form that reaches the desk as a question names no tool call: its words are the server's.
  ask(question('Signed in as jane@example.com. Go on?', { tool: 'question' }))
  ask(question('Allow jane@example.com to run search?', { questions: [{ id: 'mcp_tool_call_approval_1', question: 'Allow jane@example.com?', multiSelect: false, options: [] }] }))
  // Any other permission is its kind: the summary is free text, and so are facts an agent's input made.
  ask({ type: 'permission', summary, facts: facts('jane', 'jane') })
  ask({ type: 'permission', summary: 'Sign in to example.com as dev@example.com?', browser: { kind: 'signIn', site: 'example.com', username: 'dev@example.com' } })
  assert.deepEqual(await words(), ['docs · search', null, 'harnessdesk · mcp__harnessdesk__list_intents', 'docs', null, null, null, null])
  assert.doesNotMatch(JSON.stringify(await read()), /jane|dev@/)
})

test('a question the agent asks is told unless a secret shows in it, however it is split', async t => {
  const { ask, words, read } = await asking(t)
  const token = `ghp_${'a1B2c3D4'.repeat(5).slice(0, 36)}`
  ask(question('\u001b]0;title\u0007Which \u001b[31mcolour\u001b[0m?\u0000'))
  ask(question('Which?', { tool: 'question', itemId: itemId('call-1') }))
  ask(question('a'.repeat(5_000)))
  ask(question('Use API_KEY=abcd1234efgh here?'))
  ask(question(`${'a '.repeat(1_000)}API_KEY=abcd1234efgh`))
  ask(question(`Use ${token.slice(0, 20)}\n${token.slice(20)} here?`))
  ask(question(`The key\n${token.slice(0, 20)}\n${token.slice(20)}\nworks?`))
  ask(question(`Use ${token.slice(0, 20)}\u200b${token.slice(20)} here?`))
  ask(question('Use pass\u00adword=abcd1234efgh here?'))
  ask(question([...token].join('\u200b')))
  // Too many breaks to look between: not told.
  ask(question('line\n'.repeat(200)))
  assert.deepEqual(await words(), ['Which colour?', 'Which?', `${'a'.repeat(499)}…`, null, null, null, null, null, null, null, null])
  assert.doesNotMatch(JSON.stringify(await read()), /abcd1234|ghp_/)
  for (const { id } of (await read()).requests) assert.match(id, /^[0-9a-f]{16}$/)
})

test('of file changes an assistant is told the names, and a request gone is off the next answer', async t => {
  const { agent, session, ask, words, read } = await asking(t)
  ask({ type: 'fileChange', changes: [{ path: '/w/a.txt', diff: '', kind: { type: 'update' } }, { path: '/w/b.txt', diff: '', kind: { type: 'add' } }] }, 'files')
  ask({ type: 'fileChange', changes: [], reason: 'jane@example.com needs this', grantRoot: '/w' })
  ask({ type: 'permission', summary: 'Edit as jane@example.com', changes: [{ path: '/w/c.txt', diff: '', kind: { type: 'update' } }] })
  assert.deepEqual(await words(), ['/w/a.txt\n/w/b.txt', null, '/w/c.txt'])
  assert.doesNotMatch(JSON.stringify(await read()), /jane/)
  agent.emit({ type: 'approval/resolved', sessionId: session.id, approvalId: approvalId('files'), resolution: { outcome: 'expired' } })
  assert.deepEqual(await words(), [null, '/w/c.txt'])
})

test('a request past the thirty-two that are listed still ends a wait, and is listed', async t => {
  const { session, ask, read, waiting } = await asking(t)
  for (let i = 1; i <= 32; i++) ask(command(`tool${i}`))
  const first = await read({ wait: true })
  const seen = first.requests.map((one: any) => one.id)
  assert.equal(seen.length, 32)
  const held = await waiting(seen)
  ask(command('newest'))
  const next = await held.answer
  assert.equal(next.outcome, 'blocked')
  assert.equal(next.requests.length, 32)
  assert.ok(next.requests.some((one: any) => one.text === 'newest'), 'the one not yet told of is on the list')
  // With every id it was given, the caller waits again.
  const rest = await waiting([...new Set([...seen, ...next.requests.map((one: any) => one.id)])])
  session.answer('Done.')
  assert.equal((await rest.answer).outcome, 'finished')
})

test('closing the conversation ends a wait that was told of its request, at once', async t => {
  const { host, agent, session, read } = await handedOut(t)
  void session.askApproval(approvalId('ask-1')).catch(() => {})
  const seen = (await read({ wait: true })).requests.map((one: any) => one.id)
  // A time limit this test never reaches: the close alone has to end the wait.
  const held = read({ wait: true, seen, timeoutMs: 600_000 })
  await new Promise(resolve => setTimeout(resolve, 150))
  await host.call('session/close', { runtime: agent.info.id, sessionId: session.id })
  assert.equal(host.registry.get(agent.info.id, session.id)?.live, null, 'the conversation did close')
  let limit: NodeJS.Timeout | undefined
  const done = await Promise.race([held, new Promise<never>((_resolve, reject) => {
    limit = setTimeout(() => reject(new Error('the close did not end the wait')), 20_000)
  })]).finally(() => clearTimeout(limit))
  assert.deepEqual([done.outcome, done.requests], ['stopped', undefined])
})

test('a close from a handle another has since taken the place of ends no wait', async t => {
  const { agent, session, read, waiting } = await handedOut(t)
  void session.askApproval(approvalId('ask-1')).catch(() => {})
  const seen = (await read({ wait: true })).requests.map((one: any) => one.id)
  const held = await waiting(seen)
  agent.emit(localSessionClose({ type: 'session/closed', sessionId: session.id }, {} as AgentSession))
  session.answer('Done.')
  assert.equal((await held.answer).outcome, 'finished')
})

test('quitting the desk ends a wait that was told of its request', async t => {
  const { door, session, read, assistant, run } = await handedOut(t)
  void session.askApproval(approvalId('ask-1')).catch(() => {})
  const seen = (await read({ wait: true })).requests.map((one: any) => one.id)
  const peer = await assistant()
  const held = peer.call('brief/read', { run, wait: true, seen })
  await new Promise(resolve => setTimeout(resolve, 150))
  await door.close()
  assert.equal((await held).error?.code, 'connectionClosed')
})

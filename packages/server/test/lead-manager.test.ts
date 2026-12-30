import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { leadToolDefinitions } from '@harnessdesk/lead'
import type { AgentRuntime, LeadBrainUse, UsageReport } from '@harnessdesk/protocol'
import { LeadManager } from '../src/lead/manager.js'
import { tempDir } from './scratch.js'

interface Made { id: string; slot?: string; brand?: string; manager?: 'ask' | 'never'; alone?: 'never'; health?: string; learns?: 'ask' | 'never' }
const usageOf = (value: { signedOut?: boolean; reached?: number | 'undated'; fetchedAt?: number }): UsageReport => ({ fetchedAt: value.fetchedAt ?? 1000, lanes: value.reached ? [{ id: 'week', label: 'Week', usedPercent: 100, resetsAt: value.reached === 'undated' ? null : value.reached }] : [], reached: value.reached ? 'week' : null,
  ...(value.signedOut ? { error: { message: 'Signed out', needsSignIn: true } } : {}) }) as unknown as UsageReport
const rig = (made: Made[], options: { starting?: () => Promise<void>; key?: boolean; here?: boolean; now?: number; usage?: Record<string, UsageReport>; answers?: true } = {}) => {
  const home = tempDir('hd-lead-manager-'), started: string[] = [], opened: string[] = [], state = { key: options.key ?? false, here: options.here ?? true }
  const infos = made.map(one => ({ ...one }))
  const runtimes = infos.map(one => ({
    get info() { return { id: one.id, presentation: { name: one.id.toUpperCase(), ...(one.brand ? { brand: one.brand } : {}) }, ...(one.manager ? { manager: { how: 'x' } } : {}), ...(one.manager === 'never' || one.alone === 'never' ? { unattended: 'never' } : {}) } },
    health: () => one.health === 'missing' ? { state: 'unavailable', reason: 'notInstalled', message: '' } : { state: one.health ?? 'ready' },
    openManager: async () => {
      opened.push(one.id)
      if (!options.answers) throw new Error('unused')
      return { model: 'm', ended: null, turn: async () => ({ text: `From ${one.id}.` }), usage: () => ({ inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }), close: async () => {} }
    },
  })) as unknown as AgentRuntime[]
  const manager = new LeadManager({ home, runtimes: () => runtimes, now: () => options.now ?? 1000,
    // Only the desk knows that a runtime is one more account of another: the runtime itself never says so.
    accountOf: runtime => infos.find(info => info.id === String(runtime.info.id))?.slot ?? null,
    start: async runtime => { const one = infos.find(info => info.id === String(runtime.info.id))!; started.push(one.id); await options.starting?.(); one.health = 'ready'; if (one.learns) one.manager = one.learns },
    usage: runtime => options.usage?.[String(runtime.info.id)] ?? null, keyStored: async () => state.key, keyUnreadable: async () => false, here: async () => state.here })
  return { home, manager, started, opened, state }
}

const send = (r: ReturnType<typeof rig>) => r.manager.transport.send({ requestId: 'request-1', origin: 'https://api.anthropic.com', path: '/v1/messages', method: 'POST', headers: {} as never,
  body: JSON.stringify({ model: 'm', max_tokens: 10, stream: false, system: [{ type: 'text', text: 'Manage.' }], tools: leadToolDefinitions, messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }] }), maxResponseBytes: 1_048_576, signal: new AbortController().signal })

test('with nothing chosen a stored key runs the Lead, and an agent does otherwise', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }])
  assert.equal(await r.manager.active(), true)
  r.state.key = true
  assert.equal(await r.manager.active(), false)
  await r.manager.choose({ use: { kind: 'agent', agent: 'one' } })
  assert.equal(await r.manager.active(), true)
  assert.deepEqual(JSON.parse(await readFile(join(r.home, 'lead', 'manager.json'), 'utf8')), { version: 1, use: { kind: 'agent', agent: 'one' }, next: { kind: 'auto' }, away: [], asked: [] })
})

test('only an agent that can be held to managing may answer, and a second account of it is never another agent', async () => {
  const r = rig([{ id: 'plain' }, { id: 'one', manager: 'ask' }, { id: 'one-2', slot: 'one', manager: 'ask' }, { id: 'two', manager: 'never' }])
  const view = await r.manager.view()
  assert.deepEqual(view.agents.map(agent => [agent.id, agent.manages, agent.away]), [['plain', false, 'off'], ['one', true, 'off'], ['two', true, 'never']])
  assert.equal(view.current, 'one')
  await r.manager.choose({ use: { kind: 'agent', agent: 'one-2' } })
  assert.deepEqual((await r.manager.view()).agents.map(agent => agent.id), ['one-2', 'plain', 'two'], 'the account the person chose stands for the agent')
})

test('an agent that is out, signed out or missing is passed over, and the reason is given when nobody is left', async () => {
  const out = usageOf({ reached: 9000 }), signedOut = usageOf({ signedOut: true })
  const next = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], { usage: { one: out } })
  assert.deepEqual(await next.manager.standing(), { agent: 'two', model: null, name: 'TWO', problem: null })
  const spent = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], { usage: { one: out, two: signedOut } })
  assert.deepEqual(await spent.manager.standing(), { agent: 'one', model: null, name: 'ONE', problem: 'limit', retryAt: 9000 }, 'the one that comes back by itself is named first')
  const signed = rig([{ id: 'one', manager: 'ask' }], { usage: { one: signedOut } })
  assert.equal((await signed.manager.standing()).problem, 'signed-out')
  assert.deepEqual(await rig([{ id: 'plain' }]).manager.standing(), { agent: null, name: null, model: null, problem: 'missing' })
  // A reading whose window has ended says nothing about now.
  assert.equal((await rig([{ id: 'one', manager: 'ask' }], { usage: { one: usageOf({ reached: 500 }) } }).manager.standing()).problem, null)
})

test('a brand is only a name: another entry of it has its own switch and never takes over, and an allowance spent with no date is still spent', async () => {
  const twins = rig([{ id: 'one', brand: 'same', manager: 'ask' }, { id: 'own-row', brand: 'same', manager: 'ask' }, { id: 'two', brand: 'other', manager: 'ask' }], { usage: { one: usageOf({ reached: 9000 }) } })
  const view = await twins.manager.view()
  assert.deepEqual([view.agents.map(agent => [agent.id, agent.same]), view.current], [[['one', undefined], ['own-row', true], ['two', undefined]], 'two'], 'the other entry never takes over from the one that is out')
  await twins.manager.setAway('one', true)
  assert.deepEqual((await twins.manager.view()).agents.map(agent => agent.away), ['on', 'off', 'off'], 'and what is let to one is not let to the other')
  twins.state.here = false
  assert.deepEqual([await twins.manager.mayWork('one'), await twins.manager.mayWork('own-row')], [true, false])
  await twins.manager.choose({ use: { kind: 'agent', agent: 'own-row' } })
  assert.deepEqual((await twins.manager.view()).agents.map(agent => [agent.id, agent.same]), [['own-row', undefined], ['one', true], ['two', undefined]], 'the person may choose it all the same')
  const undated = { one: usageOf({ reached: 'undated' }) }, agents: Made[] = [{ id: 'one', manager: 'ask' }]
  assert.deepEqual(await rig(agents, { usage: undated }).manager.standing(), { agent: 'one', model: null, name: 'ONE', problem: 'limit' })
  assert.equal((await rig(agents, { usage: undated, now: 1000 + 61 * 60_000 }).manager.standing()).problem, null, 'an old reading is not believed for ever')
})

test('an allowance spent with no date is not tried, and the send says why', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }], { usage: { one: usageOf({ reached: 'undated' }) } })
  await assert.rejects(send(r), (error: any) => error.leadTransport === 'agent-limit')
  assert.deepEqual(r.opened, [])
})

test('somebody comes back while another agent is still starting to stand in: the one they chose answers', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const r = rig([{ id: 'one', manager: 'never' }, { id: 'two', health: 'idle', learns: 'ask' }], { here: false, starting: () => held })
  await r.manager.setAway('two', true)
  await r.manager.choose({ use: { kind: 'agent', agent: 'one' } })
  const sent = send(r).catch(() => {})
  while (!r.started.length) await new Promise(resolve => setImmediate(resolve))
  r.state.here = true
  await r.manager.returned(); release(); await sent
  assert.equal(r.opened[0], 'one', JSON.stringify(r.opened))
})

test('an agent nobody asked yet is not called missing, and reading never starts it', async () => {
  const r = rig([{ id: 'one', health: 'idle', learns: 'ask' }])
  assert.deepEqual(await r.manager.standing(), { agent: 'one', name: null, model: null, problem: null })
  await r.manager.view()
  assert.deepEqual(r.started, [])
})

test('the person lets an agent work while they are away, one agent at a time', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'one-2', slot: 'one', manager: 'ask' }, { id: 'two', manager: 'never' }])
  await r.manager.setAway('one-2', true)
  assert.equal((await r.manager.view()).agents[0]!.away, 'on', 'the switch belongs to the agent, not to one account of it')
  await assert.rejects(r.manager.setAway('two', true), /lead-agent-missing/, 'an agent the desk does not offer for this cannot be switched on')
  await r.manager.setAway('one', false)
  assert.equal((await r.manager.view()).agents[0]!.away, 'off')
})

test('a choice that names nothing is refused, and a damaged file is said, never read as a choice', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }])
  await assert.rejects(r.manager.choose({ use: { kind: 'agent', agent: 'nobody' } }), /lead-agent-missing/)
  await assert.rejects(r.manager.choose({ use: { kind: 'key' } }), /lead-key-missing/)
  await assert.rejects(r.manager.choose({ use: { kind: 'agent', agent: '../x' } as LeadBrainUse }), /lead-agent-missing/)
  const damaged = rig([{ id: 'one', manager: 'ask' }])
  await mkdir(join(damaged.home, 'lead'), { recursive: true })
  await writeFile(join(damaged.home, 'lead', 'manager.json'), '{"version":1,"use":{"kind":"agent"}}')
  await assert.rejects(damaged.manager.active(), (error: any) => error.wireCode === 'lead-unavailable')
})

test('a change between the key and an agent restarts the Lead; one agent for another does not', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], { key: true }), restarts: string[] = []
  const restart = (why: string) => async (apply: () => Promise<void>) => { restarts.push(why); await apply() }
  await r.manager.choose({ use: { kind: 'agent', agent: 'one' } }, restart('key to agent'))
  await r.manager.choose({ use: { kind: 'agent', agent: 'two' } }, restart('agent to agent'))
  await r.manager.choose({ use: { kind: 'key' } }, restart('agent to key'))
  assert.deepEqual(restarts, ['key to agent', 'agent to key'])
})

test('a choice says whether another one runs the Lead now', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], { key: true })
  const choose = (use: LeadBrainUse) => r.manager.choose({ use })
  assert.equal(await choose({ kind: 'key' }), false, 'the key ran it already')
  assert.equal(await choose({ kind: 'agent', agent: 'one' }), true)
  assert.equal(await choose({ kind: 'agent', agent: 'one', model: 'large' }), false, 'another model is the same agent')
  assert.equal(await r.manager.choose({ next: { kind: 'agent', agent: 'two' } }), false, 'who takes over is not who runs it')
  assert.equal(await choose({ kind: 'agent', agent: 'two' }), true)
  assert.equal(await choose({ kind: 'key' }), true)
  const open = rig([{ id: 'one', manager: 'ask' }])
  assert.equal(await open.manager.choose({ use: { kind: 'agent', agent: 'one' } }), true, 'nobody was chosen before')
})

test('with nobody there only an agent switched on for it may work or wake the Lead, and the key goes on as before', async () => {
  const made: Made[] = [{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }, { id: 'plain' }, { id: 'three', manager: 'never' }]
  const r = rig(made, { here: false }), may = async () => Promise.all(made.map(one => r.manager.mayWork(one.id)))
  assert.deepEqual(await may(), [false, false, false, false])
  assert.equal(await r.manager.mayWake(), false)
  await r.manager.setAway('plain', true)
  assert.equal(await r.manager.mayWake(), false, 'an agent that cannot manage wakes nobody')
  await r.manager.setAway('two', true)
  assert.deepEqual(await may(), [false, true, true, false])
  assert.deepEqual(await r.manager.alone(), ['TWO', 'PLAIN'])
  assert.equal(await r.manager.mayWake(), true)
  assert.equal(await r.manager.mayWork('nobody'), false)
  r.state.here = true
  assert.deepEqual(await may(), [true, true, true, true], 'somebody is there: every agent may')
  assert.equal(await r.manager.mayWorkAlone('one'), false, 'which is not the same as being switched on')
  const key = rig([{ id: 'one', manager: 'ask' }], { here: false, key: true })
  assert.equal(await key.manager.mayWake(), true)
})

test('an agent switched on but out of allowance wakes nobody', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], { here: false, usage: { one: usageOf({ reached: 9000 }) } })
  await r.manager.setAway('one', true)
  assert.equal(await r.manager.mayWake(), false, 'the other one has room, and was never switched on')
})

test('who takes over when the chosen agent runs out is the person\'s: any, one they name, or nobody', async () => {
  const out = usageOf({ reached: 9000 }), made: Made[] = [{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }, { id: 'three', manager: 'ask' }]
  const r = rig(made, { usage: { one: out } })
  const ask = async () => { await r.manager.transport.send({ requestId: 'request-1', origin: 'https://api.anthropic.com', path: '/v1/messages', method: 'POST', headers: {} as never,
    body: JSON.stringify({ model: 'm', max_tokens: 10, stream: false, system: [{ type: 'text', text: 'Manage.' }], tools: leadToolDefinitions, messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }] }), maxResponseBytes: 1_048_576, signal: new AbortController().signal }).catch(() => {}); return [...new Set(r.opened.splice(0))] }
  await r.manager.choose({ use: { kind: 'agent', agent: 'one' } })
  assert.equal((await r.manager.standing()).agent, 'two', 'the next one that can, unless they say otherwise')
  await r.manager.choose({ next: { kind: 'agent', agent: 'three' } })
  assert.equal((await r.manager.standing()).agent, 'three')
  assert.deepEqual(await ask(), ['three'], 'the one they named is the one asked')
  await r.manager.choose({ next: { kind: 'wait' } })
  assert.deepEqual(await r.manager.standing(), { agent: 'one', name: 'ONE', model: null, problem: 'limit', retryAt: 9000 }, 'told to wait, nobody takes over')
  assert.deepEqual(await ask(), [], 'and nobody is asked to')
  assert.deepEqual((await r.manager.view()).next, { kind: 'wait' })
  assert.deepEqual((await r.manager.view()).use, { kind: 'agent', agent: 'one' }, 'who it runs on is as it was')
  await assert.rejects(r.manager.choose({ next: { kind: 'agent', agent: 'nobody' } }), /lead-agent-missing/)
})

test('a stand-in gives way once the person says anew who takes over, and the one they chose to run it stays', async () => {
  for (const [use, next, then] of [['one', { kind: 'agent', agent: 'three' }, 'three'], ['one', { kind: 'wait' }, null], ['two', { kind: 'agent', agent: 'three' }, 'two']] as const) {
    const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }, { id: 'three', manager: 'ask' }], { usage: { one: usageOf({ reached: 9000 }) }, answers: true })
    const said: object[] = []
    const ask = async (text: string): Promise<string> => {
      said.push({ role: 'user', content: [{ type: 'text', text }] })
      const response = await r.manager.transport.send({ requestId: text, origin: 'https://api.anthropic.com', path: '/v1/messages', method: 'POST', headers: {} as never, maxResponseBytes: 1_048_576, signal: new AbortController().signal,
        body: JSON.stringify({ model: 'm', max_tokens: 10, stream: false, system: [{ type: 'text', text: 'Manage.' }], tools: leadToolDefinitions, messages: said }) })
      const { content } = JSON.parse(response.body) as { content: { text: string }[] }
      said.push({ role: 'assistant', content }); return content[0]!.text
    }
    await r.manager.choose({ use: { kind: 'agent', agent: use } })
    assert.equal(await ask('Hi'), 'From two.')
    assert.equal(await ask('And now?'), 'From two.')
    assert.deepEqual(r.opened, ['two'], 'one conversation')
    await r.manager.choose({ next })
    if (then) assert.equal(await ask('Still there?'), `From ${then}.`)
    else await assert.rejects(ask('Still there?'))
    assert.deepEqual(r.opened, then === 'three' ? ['two', 'three'] : ['two'])
  }
})

test('waiting is for an agent that ran out: one that is signed out is passed over whatever was chosen', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], { usage: { one: usageOf({ signedOut: true }) } })
  await r.manager.choose({ use: { kind: 'agent', agent: 'one' }, next: { kind: 'wait' } })
  assert.equal((await r.manager.standing()).agent, 'two')
})

test('an agent the person answered for is not asked about again, whichever way they answered', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }])
  assert.deepEqual((await r.manager.view()).agents.map(agent => agent.asked), [undefined, undefined])
  await r.manager.setAway('one', false)
  assert.deepEqual((await r.manager.view()).agents.map(agent => agent.asked), [true, undefined])
  await r.manager.setAway('two', true)
  assert.deepEqual((await r.manager.view()).agents.map(agent => [agent.asked, agent.away]), [[true, 'off'], [true, 'on']])
})

test('the model the person chose is named beside its agent, and only for that agent', async () => {
  const r = rig([{ id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }])
  await r.manager.choose({ use: { kind: 'agent', agent: 'one', model: 'large' } })
  assert.deepEqual([(await r.manager.view()).current, (await r.manager.view()).model], ['one', 'large'])
  await r.manager.choose({ use: { kind: 'agent', agent: 'two' } })
  assert.deepEqual([(await r.manager.view()).current, (await r.manager.view()).model], ['two', null])
})

test('somebody is back: the Lead goes to the one they chose, never to an agent that only has not said it cannot', async t => {
  const made: Made[] = [{ id: 'plain', health: 'idle' }, { id: 'one', manager: 'ask' }, { id: 'two', manager: 'ask' }], r = rig(made)
  let live = 'one'
  Object.defineProperty(r.manager.transport, 'agent', { get: () => live })
  const retire = t.mock.method(r.manager.transport, 'retire', () => {})
  await r.manager.returned()
  assert.equal(retire.mock.callCount(), 0, 'the first that can manage already answers')
  live = 'two'
  await r.manager.returned()
  assert.equal(retire.mock.callCount(), 1, 'one that stood in gives it back')
  await r.manager.choose({ use: { kind: 'agent', agent: 'plain' } })
  assert.equal(r.started.length, 0)
  const before = retire.mock.callCount()
  await r.manager.returned()
  assert.equal(retire.mock.callCount(), before + 1, 'the one they chose is asked, started or not')
})

test('somebody named to take over who can\'t is as if nobody was named, for the send and for Settings', async () => {
  const usage: Record<string, UsageReport> = {}
  const r = rig([{ id: 'one', brand: 'a', manager: 'ask' }, { id: 'one-b', brand: 'a', manager: 'ask' }, { id: 'two', brand: 'b', manager: 'ask' }], { usage })
  await r.manager.choose({ use: { kind: 'agent', agent: 'two' }, next: { kind: 'agent', agent: 'one' } })
  assert.deepEqual((await r.manager.view()).next, { kind: 'agent', agent: 'one' })
  // The person now runs the Lead on another entry of that maker, so the first never takes over.
  await r.manager.choose({ use: { kind: 'agent', agent: 'one-b' } })
  assert.deepEqual((await r.manager.view()).next, { kind: 'auto' })
  usage['one-b'] = usageOf({ reached: 9000 })
  assert.equal((await r.manager.standing()).agent, 'two')
  // Nor does the one that runs it take over from itself.
  await r.manager.choose({ use: { kind: 'agent', agent: 'two' }, next: { kind: 'agent', agent: 'one' } }); await r.manager.choose({ use: { kind: 'agent', agent: 'one' } })
  assert.deepEqual((await r.manager.view()).next, { kind: 'auto' })
})

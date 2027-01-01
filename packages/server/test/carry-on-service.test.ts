import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { existsSync, renameSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { itemId, turnId, type CarryOnChoice, type CarryOnIncidentView, type CarryOnItem, type CarryOnOwner, type CarryOnScope, type ModelInfo, type Turn } from '@harnessdesk/protocol'

import { type CarryOnAccount, BACKOFF_MS, INCIDENT_LIMIT, CarryOnIncidents, type CarryOnRecord } from '../src/carry-on/incidents.js'
import { CarryOnService, type CarryOnPorts, type CarryOnRuntime, type CarryOnSeatPorts } from '../src/carry-on/service.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'
import { WHO, told } from './fixtures/who-ran-out.js'

/** The service of the design's §11.2, over fake ports, a fake clock and a fake timer. */

const HOUR = 60 * 60 * 1000
const LIMIT = { id: 't1', status: 'failed', error: { message: 'You have hit your usage limit.', code: 'credits' } }

interface Rig {
  readonly service: CarryOnService
  readonly file: string
  readonly calls: string[]
  readonly published: { key: string; incident: CarryOnIncidentView | null }[]
  readonly marks: { at: string; item: CarryOnItem }[]
  readonly rules: { scope: CarryOnScope; agent: string; choice: string }[]
  readonly timers: { at: number; run: () => void; cancelled: boolean }[]
  clock: number
  /** Who the agent says is signed in. */
  signedInAs: CarryOnAccount | null
  /** Runs every timer due by `clock`. */
  readonly tick: (to: number) => Promise<void>
  readonly reopen: (over?: Partial<CarryOnPorts>) => CarryOnService
}

const runtimes: Record<string, CarryOnRuntime> = {
  codex: { id: 'codex', agent: 'codex', name: 'Codex', account: 'work', sessionStore: '/store', ownSessions: false, gateway: false, signedIn: true, resume: true },
  'codex-2': { id: 'codex-2', agent: 'codex', name: 'Codex', account: 'personal', sessionStore: '/store', ownSessions: false, gateway: false, signedIn: true, resume: true },
  claude: { id: 'claude', agent: 'claude', name: 'Claude Code', sessionStore: null, ownSessions: false, gateway: false, signedIn: true, resume: true },
}

/**
 * The person at the card: takes the other account of the same agent when it is listed, else the agent offered first.
 * What the card then does is what most of these tests are about, and no rule picks an account.
 */
const picking = (service: CarryOnService): CarryOnService => {
  const ended = service.ended.bind(service)
  service.ended = async (runtime, sessionId, ...rest) => {
    const took = await ended(runtime, sessionId, ...rest)
    const asked = service.list().find(one => one.runtime === runtime && one.sessionId === sessionId && one.state === 'asked' && !one.note)
    const target = asked?.others.find(one => one.sameAgent) ?? asked?.choices.target
    if (asked && target) await service.decide({ incidentId: asked.incidentId, ...(asked.question ? { question: asked.question } : {}), choice: 'switch', target: target.runtime, always: false })
    return took
  }
  return service
}

const rig = async (t: TestContext, options: {
  /** The rule. Without one the desk asks, and the person answers at once (`picking`). */
  readonly choice?: CarryOnChoice
  readonly from?: CarryOnScope
  readonly owner?: CarryOnOwner
  readonly available?: readonly string[]
  readonly resetsAt?: number | null
  readonly reached?: boolean
  readonly dir?: string
  readonly seat?: CarryOnSeatPorts
  readonly packets?: { blind?: boolean; billing?: boolean }[]
  /** Nobody is there and the agent's switch is off: what the desk may not do by itself. */
  readonly away?: boolean
} = {}): Promise<Rig> => {
  const dir = options.dir ?? await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  const file = join(dir, 'carry-on', 'incidents.json')
  const state = {
    calls: [] as string[], published: [] as Rig['published'], marks: [] as Rig['marks'], rules: [] as Rig['rules'],
    timers: [] as Rig['timers'], clock: 1_000_000_000, signedInAs: null as CarryOnAccount | null,
  }
  const available = options.available ?? ['codex', 'codex-2', 'claude']
  let created = 0
  const ports = (over: Partial<CarryOnPorts> = {}): CarryOnPorts => ({
    file,
    now: () => state.clock,
    schedule: (run, delay) => {
      const timer = { at: state.clock + delay, run, cancelled: false }
      state.timers.push(timer)
      return () => { timer.cancelled = true }
    },
    owner: async () => options.owner ?? 'chat',
    policy: () => ({ choice: options.choice ?? 'ask', from: options.from ?? 'desk', otherAgents: true }),
    describe: id => runtimes[id] ?? null,
    runtimes: () => available,
    mayGoOn: async () => !options.away,
    signedInAs: async () => state.signedInAs,
    signInFence: () => () => true,
    rank: () => ({ tier: 1, resetsAt: null }),
    meter: async () => ({ reached: options.reached ?? true, blocked: options.reached ?? true, resetsAt: options.resetsAt === undefined ? null : options.resetsAt, known: true }),
    models: async (): Promise<readonly ModelInfo[]> => [],
    modelOf: () => undefined,
    titleOf: () => 'Fix the build',
    busy: () => false,
    footprint: () => 'quiet',
    close: async (runtime, id) => { state.calls.push(`close ${runtime} ${id}`) },
    resume: async (runtime, id) => { state.calls.push(`resume ${runtime} ${id}`); return `handle ${runtime} ${id}` },
    send: async (runtime, id, text, _kind, _stillOurs, admitted, _seat, accepted, _unconfirmed, _removed, lastLook) => {
      await lastLook?.()
      admitted?.(['t1'])
      // Claim before send: whatever is being sent is already on disk.
      const disk = JSON.parse(await readFile(file, 'utf8')) as { records: { state: string }[] }
      state.calls.push(`send ${runtime} ${id} ${text.slice(0, 40)} [${disk.records.map(record => record.state).join(',')}]`)
      accepted?.('continuation-turn', 'fixture-owner')
    },
    create: async runtime => { created += 1; state.calls.push(`create ${runtime}`); return { sessionId: `new-${created}`, handle: `handle ${runtime} new-${created}` } },
    packet: async (_from, meta) => { options.packets?.push({ ...(meta.blind ? { blind: meta.blind } : {}), ...(meta.billing ? { billing: meta.billing } : {}) }); return { text: 'packet' } },
    record: (runtime, id, item) => {
      const at = `${runtime} ${id}`
      if (!state.marks.some(mark => mark.at === at && mark.item.id === item.id)) state.marks.push({ at, item })
      return true
    },
    publish: (key, incident) => { state.published.push({ key: `${key.runtime} ${key.sessionId}`, incident }) },
    writeRule: async (scope, agent, choice) => { state.rules.push({ scope, agent, choice }) },
    ...(options.seat ? { seat: options.seat } : {}),
    ...over,
  })
  const made = (over?: Partial<CarryOnPorts>): CarryOnService => options.choice ? new CarryOnService(ports(over)) : picking(new CarryOnService(ports(over)))
  const service = made()
  const services = new Set([service])
  t.after(async () => {
    for (const one of services) one.close()
    await Promise.all([...services].map(one => one.storageIdle()))
    if (!options.dir) await rm(dir, { recursive: true, force: true })
  })
  const out: Rig = Object.assign(state, {
    service, file,
    tick: async (to: number) => {
      state.clock = to
      for (const timer of state.timers.filter(timer => !timer.cancelled && timer.at <= to)) { timer.cancelled = true; timer.run() }
      await out.service.idle()
    },
    reopen: (over: Partial<CarryOnPorts> = {}) => { const next = made(over); services.add(next); return next },
  }) as Rig
  return out
}

const disk = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as { version: number; records: Record<string, unknown>[] }

test('the claim is on disk before the continuing message is sent, and the thread moves to the account the person picked', async t => {
  const r = await rig(t)
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.idle()
  assert.deepEqual(r.calls.slice(0, 2), ['close codex s1', 'resume codex-2 s1'])
  assert.match(r.calls[2]!, /^send codex-2 s1 Continue from where you stopped\. \[sending\]$/)
  const [record] = (await disk(r.file)).records
  assert.equal(record!['state'], 'moved')
  assert.equal(record!['runtime'], 'codex-2', 'the incident follows the conversation to the account that holds it')
  assert.equal(r.marks.at(-1)?.item.phase, 'switched')
  assert.equal(r.marks.at(-1)?.at, 'codex-2 s1')
  assert.equal(r.published.findLast(entry => entry.incident?.state === 'moved')?.incident?.state, 'moved')
})

test('a second ended event for the same turn opens no second incident', async t => {
  const r = await rig(t, { choice: 'ask' })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.ended('codex', 's1', { ...LIMIT, id: 't2' })
  assert.equal((await disk(r.file)).records.length, 1)
  assert.equal(r.service.list().length, 1)
  assert.equal(r.published.filter(entry => entry.incident?.state === 'asked').length, 1)
})

test('a changed account with room clears the card; one still spent, or unread, keeps it (#2377)', async t => {
  const options = { choice: 'ask' as const, reached: true }
  const r = await rig(t, options)
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(r.service.list()[0]?.state, 'asked')
  // The account now signed in is spent too: the card still applies.
  await r.service.accountChanged('codex')
  assert.equal(r.service.list()[0]?.state, 'asked')
  // Another runtime's change says nothing about this one.
  options.reached = false
  await r.service.accountChanged('claude')
  assert.equal(r.service.list()[0]?.state, 'asked')
  await r.service.accountChanged('codex')
  assert.equal(r.service.list().length, 0)
  assert.equal(r.published.at(-1)?.incident, null, 'the card is taken down')
  assert.equal(r.calls.length, 0, 'and nothing is sent for the person')
})

test('a changed account the meter cannot read leaves the card (#2377)', async t => {
  const r = await rig(t, { choice: 'ask' })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.idle()
  const quiet = r.reopen({ meter: async () => null })
  await quiet.loaded()
  await quiet.accountChanged('codex')
  assert.equal(quiet.list()[0]?.state, 'asked')
  await quiet.idle()
  // A report with no figures (no lanes, no balance) is neither reached nor blocked, and still not room.
  const empty = r.reopen({ meter: async () => ({ reached: false, blocked: false, resetsAt: null, known: false }) })
  await empty.loaded()
  await empty.accountChanged('codex')
  assert.equal(empty.list()[0]?.state, 'asked')
})

test('waiting for the reset fires just after it, never before', async t => {
  const r = await rig(t, { choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(r.service.list()[0]?.state, 'waiting-reset')
  assert.equal(r.marks.at(-1)?.item.phase, 'waiting')
  await r.tick(1_000_000_000 + HOUR)
  assert.equal(r.calls.length, 0, 'not at the reset itself')
  await r.tick(1_000_000_000 + HOUR + 1_250)
  assert.deepEqual(r.calls.map(call => call.split(' ').slice(0, 3).join(' ')), ['resume codex s1', 'send codex s1'])
  assert.equal(r.marks.at(-1)?.item.phase, 'resumed')
  assert.equal(r.published.at(-1)?.incident, null)
})

const short = (calls: readonly string[]) => calls.map(call => call.split(' ').slice(0, 3).join(' '))

test('at a reset nobody is there for, a rule or an unanswered card sends nothing and asks; the answer goes on where it was', async t => {
  for (const owner of ['chat', 'seat'] as const) for (const choice of ['wait', 'ask'] as const) {
    const r = await rig(t, { choice, resetsAt: 1_000_000_000 + HOUR, away: true, owner, ...(owner === 'seat' ? { seat: seatPorts().ports } : {}) })
    await r.service.ended('codex', 's1', LIMIT)
    await r.tick(1_000_000_000 + HOUR + 1_250)
    assert.deepEqual(r.calls, [], 'nothing leaves the desk')
    const [view] = r.service.list()
    assert.equal(view?.state, 'asked')
    assert.deepEqual([view?.choices.continue, view?.choices.wait], [true, false], 'the wait is over; going on is the question now')
    assert.equal(r.published.at(-1)?.incident?.choices.continue, true, 'every window hears of it')
    await r.tick(1_000_000_000 + 40 * HOUR)
    assert.deepEqual(r.calls, [], 'and it is asked once, not tried again later')
    await r.service.decide({ incidentId: view!.incidentId, choice: 'continue', always: true })
    await r.service.idle()
    assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
    assert.deepEqual(r.rules, [], 'going on now is never a rule')
    assert.equal(r.marks.at(-1)?.item.phase, 'resumed')
  }
})

/** Runs every timer due by `to` and returns with their work still going on. */
const strike = (r: Rig, to: number): void => {
  r.clock = to
  for (const timer of r.timers.filter(timer => !timer.cancelled && timer.at <= to)) { timer.cancelled = true; timer.run() }
}
const offered = (r: Rig) => r.published.filter(one => one.incident?.choices.continue).length

test('Continue is not offered while the desk may still go on by itself, however late it hears who is signed in', async t => {
  for (const away of [false, true]) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away })
    let said = (): void => {}
    const late = new Promise<null>(resolve => { said = () => resolve(null) })
    const s = r.reopen({ signedInAs: async (_runtime, when) => when === 'turnEnds' ? late : null })
    const ended = s.ended('codex', 's1', LIMIT)
    while (!s.live('codex', 's1')) await new Promise(setImmediate)
    // The reset comes and goes before the answer is in, so the card goes up after it.
    r.clock = 1_000_000_000 + 2 * HOUR
    said()
    await ended
    assert.deepEqual([s.list()[0]?.state, s.list()[0]?.choices.continue, offered(r)], ['asked', undefined, 0], 'the desk has not looked yet')
    strike(r, r.clock)
    await s.idle()
    assert.deepEqual([sends(r).length, offered(r)], away ? [0, 1] : [1, 0])
  }
})

test('a Continue pressed while the desk works out whether to go on is sent once, or refused as answered', async t => {
  for (const away of [false, true]) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
    let answer = (_may: boolean): void => {}
    const may = new Promise<boolean>(resolve => { answer = resolve })
    const s = r.reopen({ mayGoOn: () => may })
    await s.ended('codex', 's1', LIMIT)
    strike(r, 1_000_000_000 + HOUR + 1_250)
    await new Promise(setImmediate)
    const [view] = s.list()
    assert.deepEqual([view?.state, view?.choices.continue], ['asked', undefined], 'a window that connects now is not offered it')
    const pressed = s.decide({ incidentId: view!.incidentId, choice: 'continue', always: false }).then(() => 'taken', (error: unknown) => (error as Error).name)
    answer(!away)
    assert.equal(await pressed, away ? 'taken' : 'CarryOnStaleError')
    await s.idle()
    assert.deepEqual([sends(r).length, offered(r)], [1, away ? 1 : 0])
  }
})

test('a look at the reset that fails leaves the question to the person', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  let fails = true
  const s = r.reopen({ busy: () => { if (fails) throw new Error('The conversation could not be read.'); return false } })
  await s.ended('codex', 's1', LIMIT)
  strike(r, 1_000_000_000 + HOUR + 1_250)
  await s.idle()
  await new Promise(setImmediate)
  assert.deepEqual([sends(r).length, offered(r), s.list()[0]?.choices.continue], [0, 1, true])
  fails = false
  await s.decide({ incidentId: s.list()[0]!.incidentId, choice: 'continue', always: false })
  assert.equal(sends(r).length, 1)
})

test('a desk started again after the reset does not offer Continue before it has looked', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = await rig(t, { dir, choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  for (const id of ['s1', 's2']) await before.service.ended('codex', id, LIMIT)
  before.service.close()
  // It quit while the first was being decided, so that one is written again before the second has its timer back.
  const kept = await disk(before.file)
  kept.records[0]!['state'] = 'deciding'
  await writeFile(before.file, JSON.stringify(kept))
  assert.equal(kept.records[1]!['sessionId'], 's2')

  const r = await rig(t, { dir, choice: 'ask' })
  r.clock = 1_000_000_000 + 3 * HOUR
  const second = () => r.service.list().find(one => String(one.sessionId) === 's2')
  let done = false
  void r.service.restore().finally(() => { done = true })
  while (!done) {
    assert.equal(second()?.choices.continue, undefined, 'a window that connects as the desk starts')
    await new Promise(setImmediate)
  }
  assert.deepEqual([second()?.state, second()?.choices.continue], ['asked', undefined])
  await r.tick(r.clock)
  assert.deepEqual(short(r.calls), ['resume codex s2', 'send codex s2'])
})

test('"Wait until reset" on the card is a yes for that one reset, through a restart, and not for the next', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = await rig(t, { dir, choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  await before.service.ended('codex', 's1', LIMIT)
  await before.service.decide({ incidentId: before.service.list()[0]!.incidentId, choice: 'wait', always: false })
  before.service.close()

  const r = await rig(t, { dir, choice: 'ask', resetsAt: 1_000_000_000 + 9 * HOUR, away: true })
  await r.service.restore()
  await r.tick(1_000_000_000 + HOUR + 1_250)
  assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
  await r.service.idle()
  await r.service.ended('codex', 's1', { ...LIMIT, id: 'continuation-turn' })
  await r.service.idle()
  assert.equal((await disk(r.file)).records[0]!['agreed'], undefined)
  await r.tick(1_000_000_000 + 9 * HOUR + 1_250)
  assert.equal(r.calls.length, 2, 'the next limit needs its own yes')
  assert.equal(r.service.list()[0]?.choices.continue, true)
})

test('a wait an older desk left behind says nothing of who chose it, so it is asked about', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = await rig(t, { dir, choice: 'wait', resetsAt: 1_000_000_000 + HOUR, away: true })
  await before.service.ended('codex', 's1', LIMIT)
  before.service.close()
  const [record] = (await disk(before.file)).records
  assert.deepEqual([record!['state'], 'agreed' in record!], ['waiting-reset', false])

  const r = await rig(t, { dir, away: true })
  r.clock = 1_000_000_000 + 3 * HOUR
  await r.service.restore()
  await r.tick(r.clock)
  assert.deepEqual(r.calls, [])
  assert.equal(r.service.list()[0]?.choices.continue, true)
})

test('only the account that ran out goes on by itself, whoever is there, whatever the switch says and however the wait was chosen', async t => {
  for (const { name, meant, now, goes } of WHO) for (const how of ['card', 'card, away', 'rule', 'no answer'] as const) {
    const r = await rig(t, { choice: how === 'rule' ? 'wait' : 'ask', resetsAt: 1_000_000_000 + HOUR, away: how === 'card, away' })
    r.signedInAs = meant
    await r.service.ended('codex', 's1', LIMIT)
    if (how.startsWith('card')) await r.service.decide({ incidentId: r.service.list()[0]!.incidentId, choice: 'wait', always: false })
    assert.ok(!(await readFile(r.file, 'utf8')).includes('jane'), 'the file never holds a name')
    r.signedInAs = now
    await r.tick(1_000_000_000 + HOUR + 1_250)
    assert.equal(sends(r).length, goes ? 1 : 0, `${name}, ${how}`)
    if (goes) continue
    const { incidentId, choices, note } = r.service.list()[0]!
    assert.deepEqual([choices.continue, note], [true, 'The account signed in may not be the one that ran out'], `${name}, ${how}`)
    assert.ok(!r.marks.some(mark => mark.item.phase === 'resumed'), 'and the conversation does not say it went on')
    await r.service.decide({ incidentId, choice: 'continue', always: false })
    assert.equal(sends(r).length, told(now) || now === null ? 1 : 0, `${name}, ${how}: and it goes on when told to, on an account that can be told`)
  }
})

test('Continue is for the account signed in when it was pressed', async t => {
  for (const { name, meant, now, goes } of WHO.filter(one => told(one.meant) || !told(one.now))) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
    const s = r.reopen({ resume: async () => { r.signedInAs = now; return 'handle' } })
    r.signedInAs = { id: 'ran-out' }
    await s.ended('codex', 's1', LIMIT)
    r.clock = 1_000_000_000 + 2 * HOUR
    r.signedInAs = meant
    await s.decide({ incidentId: s.list()[0]!.incidentId, choice: 'continue', always: false })
    // An agent that could not say when it was pressed is asked again once the conversation is open.
    assert.equal(sends(r).length, goes || !told(meant) && now === null ? 1 : 0, name)
    if (sends(r).length) continue
    const [left] = s.list()
    assert.deepEqual([left!.state, left!.choices.continue, left!.note], ['asked', true, 'The account signed in changed, or could not be checked'], name)
  }
})

test('Continue on an agent that names its account only once a conversation is open goes on with that one', async t => {
  for (const atRest of [{}, null]) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
    const s = r.reopen({ resume: async () => { r.signedInAs = { shown: 'jane' }; return 'handle' } })
    r.signedInAs = { shown: 'jane' }
    await s.ended('codex', 's1', LIMIT)
    r.clock = 1_000_000_000 + 2 * HOUR
    r.signedInAs = atRest
    await s.decide({ incidentId: s.list()[0]!.incidentId, choice: 'continue', always: false })
    assert.equal(sends(r).length, 1)
  }
})

test('a restart once Continue has read the account keeps every card', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  let left = ''
  const s = r.reopen({ resume: async () => { r.signedInAs = { id: 'two', shown: 'jane' }; return 'handle' },
    // The last thing written before its marker is staged is who is signed in: this is what a quit there leaves behind.
    incarnation: () => { left = readFileSync(r.file, 'utf8'); return 'owner' } })
  r.signedInAs = {}
  for (const id of ['s1', 's2']) await s.ended('codex', id, LIMIT)
  r.clock = 1_000_000_000 + 2 * HOUR
  await s.decide({ incidentId: s.list().find(one => one.sessionId === 's1')!.incidentId, choice: 'continue', always: false })
  s.close(); await s.storageIdle()
  assert.match(left, /"account":\{"id":"[0-9a-f]{32}","shown"/)
  await writeFile(r.file, left)
  const again = r.reopen()
  await again.restore()
  assert.deepEqual(again.list().map(one => [one.sessionId, one.state]).sort(), [['s1', 'asked'], ['s2', 'asked']])
})

test('a slot an earlier version took, with no room counted for the account, is still read', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  let left = ''
  const s = r.reopen({ incarnation: () => { left = readFileSync(r.file, 'utf8'); return 'owner' } })
  await s.ended('codex', 's1', LIMIT)
  r.clock = 1_000_000_000 + 2 * HOUR
  await s.decide({ incidentId: s.list()[0]!.incidentId, choice: 'continue', always: false })
  s.close(); await s.storageIdle()
  const kept = JSON.parse(left) as { records: { account?: unknown; reservation: { ceilingBytes: number } }[] }, [record] = kept.records
  delete record!.account
  const room = JSON.stringify({ account: { id: '\0'.repeat(100), shown: '\0'.repeat(100) } }).length - 1
  // Nor for what ran out, which its one marker may have to carry.
  const reason = JSON.stringify({ limit: { window: 'session', model: '\0'.repeat(60), budget: 'organization', askAdmin: true, inSettings: true } }).length - 1
  record!.reservation.ceilingBytes -= room + reason
  await writeFile(r.file, JSON.stringify(kept))
  const again = r.reopen()
  await again.restore()
  assert.deepEqual(again.list().map(one => [one.sessionId, one.state]), [['s1', 'asked']])
  // One byte less than that version counted is no reservation of its own.
  record!.reservation.ceilingBytes -= 1
  await writeFile(r.file, JSON.stringify(kept))
  const broken = r.reopen()
  await broken.restore()
  assert.deepEqual(broken.list(), [])
})

test('who ran out is who was signed in as the turn ended, not after the meter was read', async t => {
  for (const throttled of [false, true]) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
    let later: CarryOnAccount = { id: 'one' }
    const s = r.reopen({ meter: async () => { r.signedInAs = later; return { reached: !throttled, blocked: !throttled, resetsAt: 1_000_000_000 + HOUR, known: true } } })
    r.signedInAs = { id: 'one' }
    if (throttled) for (const id of ['a', 'b']) {
      await s.ended('codex', 's1', { ...LIMIT, id, error: { message: 'Too many requests', code: 'rateLimit' } })
      r.timers.at(-1)!.cancelled = true
    }
    later = { id: 'two' }
    await s.ended('codex', 's1', { ...LIMIT, id: 'c', error: { message: 'Limit', code: throttled ? 'rateLimit' : 'credits', resetsAt: 1_000_000_000 + HOUR } })
    r.clock = 1_000_000_000 + HOUR + 1_250
    for (const timer of r.timers.filter(timer => !timer.cancelled && timer.at <= r.clock)) { timer.cancelled = true; timer.run() }
    await s.idle()
    assert.deepEqual([sends(r).length, s.list()[0]?.choices.continue], [0, true], String(throttled))
  }
})

test('a wait an older version left is asked about, unless its agent has no account to tell', async t => {
  for (const [now, goes] of [[{ id: 'one' }, false], [{}, false], [null, true]] as const) for (const state of ['asked', 'waiting-reset'] as const) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
    r.signedInAs = { id: 'one' }
    await r.service.ended('codex', 's1', LIMIT)
    r.service.close()
    await r.service.storageIdle()
    const kept = await disk(r.file)
    const { account: _account, ...older } = kept.records[0]!
    await writeFile(r.file, JSON.stringify({ ...kept, records: [{ ...older, state }] }))
    r.signedInAs = now
    const next = r.reopen()
    await next.restore()
    r.clock = 1_000_000_000 + HOUR + 1_250
    for (const timer of r.timers.filter(timer => !timer.cancelled && timer.at <= r.clock)) { timer.cancelled = true; timer.run() }
    await next.idle()
    assert.equal(sends(r).length, goes ? 1 : 0, JSON.stringify([now, state]))
    if (!goes) assert.equal(next.list()[0]?.choices.continue, true)
  }
})

test('a timer already on its way when Continue was pressed sends nothing after it', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  r.signedInAs = { id: 'one' }
  const s = r.reopen({ resume: async (runtime, id) => {
    r.calls.push(`resume ${runtime} ${id}`)
    if (r.calls.length > 1) return 'handle'
    throw new Error('It is gone.')
  } })
  await s.ended('codex', 's1', LIMIT)
  r.clock = 1_000_000_000 + HOUR + 1_250
  const timer = r.timers.findLast(one => !one.cancelled)!
  const ranOut = (await disk(r.file)).records[0]!['account'] as CarryOnAccount
  r.signedInAs = { id: 'two' }
  const answer = s.decide({ incidentId: s.list()[0]!.incidentId, choice: 'continue', always: false })
  timer.run()
  await answer
  await s.idle()
  assert.deepEqual([r.calls, s.list()[0]?.state, s.list()[0]?.choices.continue], [['resume codex s1'], 'asked', true])
  const kept = (await disk(r.file)).records[0]!['account'] as CarryOnAccount
  assert.ok(ranOut.id && kept.id && kept.id !== ranOut.id, 'and it keeps the account it was pressed on, not the one that ran out')
})

test('a desk that quits before it has read who ran out asks at the reset, with an account to tell or none', async t => {
  for (const later of [{ id: 'two' }, null]) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
    r.service.close()
    const first = r.reopen({ signedInAs: () => new Promise(() => {}) })
    void first.ended('codex', 's1', LIMIT)
    while (!existsSync(r.file)) await new Promise(resolve => setTimeout(resolve, 5))
    await first.storageIdle()
    const [left] = (await disk(r.file)).records
    assert.deepEqual([left!['state'], left!['account']], ['deciding', {}])
    first.close()
    r.signedInAs = later
    const next = r.reopen()
    await next.restore()
    r.clock = 1_000_000_000 + HOUR + 1_250
    for (const timer of r.timers.filter(timer => !timer.cancelled && timer.at <= r.clock)) { timer.cancelled = true; timer.run() }
    await next.idle()
    assert.ok(!r.calls.some(call => call.startsWith('send')))
    assert.equal(next.list()[0]?.choices.continue, true)
  }
})

test('choosing to wait is for the account signed in then, or the one that ran out when it could not be read', async t => {
  for (const [then, chosen, later, sent] of [['one', { id: 'two' }, 'two', true], ['one', { id: 'two' }, 'one', false], ['one', {}, 'one', true], ['one', {}, 'two', false], ['one', null, 'two', false]] as const) {
    const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
    r.signedInAs = { id: then }
    await r.service.ended('codex', 's1', LIMIT)
    r.signedInAs = chosen
    await r.service.decide({ incidentId: r.service.list()[0]!.incidentId, choice: 'wait', always: false })
    r.signedInAs = { id: later }
    await r.tick(1_000_000_000 + HOUR + 1_250)
    assert.equal(r.calls.some(call => call.startsWith('send')), sent, JSON.stringify([then, chosen, later]))
  }
})

test('a clock set back a little does not send before the reset', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.decide({ incidentId: r.service.list()[0]!.incidentId, choice: 'wait', always: false })
  const timer = r.timers.findLast(one => !one.cancelled)!
  timer.cancelled = true
  r.clock = 1_000_000_000 + HOUR - 500
  timer.run()
  await r.service.idle()
  assert.deepEqual([r.calls.length, r.service.list()[0]?.state], [0, 'waiting-reset'])
  await r.tick(1_000_000_000 + HOUR + 1_250)
  assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
})

test('a restart while a conversation was being opened again leaves every answer open', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  let opening = () => {}
  const reached = new Promise<void>(resolve => { opening = resolve })
  const stuck = r.reopen({ resume: () => { opening(); return new Promise(() => {}) } })
  await stuck.ended('codex', 's1', LIMIT)
  const { incidentId } = stuck.list()[0]!
  await r.tick(1_000_000_000 + HOUR + 1_250)
  await stuck.idle()
  void stuck.decide({ incidentId, choice: 'continue', always: false }).catch(() => {})
  await reached
  assert.deepEqual(((await disk(r.file)).records[0]!['reservation'] as { stage: string }).stage, 'reserved')

  const service = r.reopen()
  await service.restore()
  assert.equal((await disk(r.file)).records[0]!['reservation'], undefined)
  assert.equal(service.list()[0]?.choices.continue, true)
  await service.decide({ incidentId, choice: 'continue', always: false })
  assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
})

test('an account removed since still says which agent ran out', async t => {
  const r = await rig(t, { choice: 'handoff', available: ['codex', 'codex-2', 'claude'] })
  let gone = false
  const service = r.reopen({ describe: id => gone && id === 'codex' ? null : runtimes[id] ?? null, runtimes: () => gone ? ['codex-2', 'claude'] : ['codex', 'codex-2', 'claude'] })
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  assert.ok(r.calls.some(call => call.startsWith('create claude')))
  gone = true
  await service.ended('claude', 'new-1', { ...LIMIT, id: 'continuation-turn' })
  await service.idle()
  const asked = service.list()[0]!
  assert.deepEqual([asked.state, asked.choices.target, asked.others.map(one => [one.runtime, one.sameAgent])], ['asked', undefined, [['codex-2', true]]])
  assert.equal(r.calls.filter(call => /codex-2/.test(call)).length, 0)
})

test('a reset further off than a timer can hold is not acted on early', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + 30 * 24 * HOUR })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.decide({ incidentId: r.service.list()[0]!.incidentId, choice: 'wait', always: false })
  // `setTimeout` gives up at some 24 days: the timer fires then, whatever it was set to.
  r.clock = 1_000_000_000 + 2_147_483_647
  r.timers.findLast(timer => !timer.cancelled)!.run()
  await r.service.idle()
  assert.deepEqual([r.calls.length, r.service.list()[0]?.state], [0, 'waiting-reset'])
  await r.tick(1_000_000_000 + 30 * 24 * HOUR + 1_250)
  assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
})

test('a sign-in read after the reset leaves the question whether to go on', async t => {
  const options = { choice: 'ask' as const, resetsAt: 1_000_000_000 + HOUR, reached: true, away: true }
  const r = await rig(t, options)
  await r.service.ended('codex', 's1', LIMIT)
  await r.tick(1_000_000_000 + HOUR + 1_250)
  options.reached = false
  await r.service.accountChanged('codex')
  assert.equal(r.service.list()[0]?.choices.continue, true)
})

test('going on where the agent no longer opens says so, and every answer still works', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  let open = false
  const service = r.reopen({ resume: async (runtime, id) => { if (!open) throw new Error('signed out'); r.calls.push(`resume ${runtime} ${id}`); return `handle ${runtime} ${id}` } })
  await service.ended('codex', 's1', LIMIT)
  const { incidentId } = service.list()[0]!
  await r.tick(1_000_000_000 + HOUR + 1_250)
  await service.idle()
  const after = await service.decide({ incidentId, choice: 'continue', always: false })
  assert.deepEqual([after.state, after.choices.continue, after.note], ['asked', true, 'It could not be opened again; nothing was sent'])
  assert.equal((await disk(r.file)).records[0]!['reservation'], undefined)
  open = true
  await service.decide({ incidentId, choice: 'continue', always: false })
  assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
})

test('an answer to the question before is refused by the one that follows it, whose rule is the new agent’s', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  const service = r.reopen({ policy: agent => ({ choice: 'ask', from: agent === 'claude' ? 'agent' : 'desk', otherAgents: true }) })
  await service.ended('codex', 's1', LIMIT)
  const first = service.list()[0]!
  assert.equal(first.question, undefined)
  await service.decide({ incidentId: first.incidentId, choice: 'switch', target: 'claude' as never, always: false })
  await service.idle()
  await service.ended('claude', 'new-1', { ...LIMIT, id: 'continuation-turn' })
  const second = service.list()[0]!
  assert.deepEqual([second.incidentId, second.runtime, second.question, second.state], [first.incidentId, 'claude', 1, 'asked'])
  const stale = (error: Error & { wireCode?: string }) => error.wireCode === 'carryOnStale'
  await assert.rejects(service.decide({ incidentId: first.incidentId, choice: 'wait', always: false }), stale)
  assert.equal((await disk(r.file)).records[0]!['agreed'], undefined)
  // The agent it began on has another account: the person's to pick, never offered first and never a rule.
  assert.equal(second.choices.target, undefined)
  assert.deepEqual(second.others.map(one => [one.runtime, one.sameAgent]), [['codex-2', true]])
  await service.decide({ incidentId: second.incidentId, question: 1, choice: 'wait', always: true })
  assert.deepEqual(r.rules, [{ scope: 'agent', agent: 'claude', choice: 'wait' }])
})

test('a pick by the person is none of the moves a rule may make, and an answer after the reset is never a rule', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  await r.service.ended('codex', 's1', LIMIT)
  const { incidentId } = r.service.list()[0]!
  await r.tick(1_000_000_000 + HOUR + 1_250)
  await r.service.decide({ incidentId, choice: 'switch', target: 'claude' as never, always: true })
  await r.service.idle()
  assert.deepEqual(r.rules, [])
  assert.equal((await disk(r.file)).records[0]!['hops'], 0)
})

test('going on is refused before the reset, and once the conversation has moved on by itself', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR, away: true })
  await r.service.ended('codex', 's1', LIMIT)
  const { incidentId } = r.service.list()[0]!
  const stale = (error: Error & { wireCode?: string }) => error.wireCode === 'carryOnStale'
  await assert.rejects(r.service.decide({ incidentId, choice: 'continue', always: false }), stale)
  await r.tick(1_000_000_000 + HOUR + 1_250)
  await r.service.personSent('codex', 's1')
  await assert.rejects(r.service.decide({ incidentId, choice: 'continue', always: false }), stale)
  assert.deepEqual(r.calls, [])
})

test('a message the person sends while the desk asks whether it may go on wins', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  let asked = 0
  const service: CarryOnService = r.reopen({ mayGoOn: async () => { asked++; void service.personSent('codex', 's1'); return true } })
  await service.ended('codex', 's1', LIMIT)
  r.clock = 1_000_000_000 + HOUR + 1_250
  r.timers.findLast(timer => !timer.cancelled)!.run()
  await service.idle()
  assert.equal(asked, 1)
  assert.deepEqual(r.calls, [])
  assert.equal(service.list().length, 0)
})

test('a throttle’s short pause belongs to the turn it follows, and is retried with nobody there', async t => {
  const r = await rig(t, { choice: 'ask', reached: false, away: true })
  await r.service.ended('codex', 's1', { id: 't1', status: 'failed', error: { message: 'Slow down.', code: 'rateLimit' } })
  await r.tick(r.clock + BACKOFF_MS[0])
  assert.deepEqual(short(r.calls), ['resume codex s1', 'send codex s1'])
})

test('a reset the failure itself states is the one the card shows when the meter knows none (#2331)', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: null })
  const stated = 1_000_000_000 + 114 * 60_000
  await r.service.ended('claude', 's1', { id: 't1', status: 'failed', error: { message: 'Usage limit reached. It resets in 1h 54m.', code: 'credits', resetsAt: stated } })
  assert.equal(r.service.list()[0]?.resetsAt, stated)
})

test('a reset that passes while the meter is still being read has come: the conversation goes on, or the card offers Continue', async t => {
  const reset = 1_000_000_000 + 5_000, out = { reached: true, blocked: true, known: true }
  const cases = [
    { name: 'the meter names it', meter: { ...out, resetsAt: reset }, stated: undefined },
    { name: 'only the refusal names it', meter: null, stated: reset },
    { name: 'the meter was read after it and has room', meter: { reached: false, blocked: false, known: true, resetsAt: reset + 5 * HOUR }, stated: reset },
  ]
  for (const { name, meter, stated } of cases) for (const choice of ['ask', 'wait', 'handoff'] as const) for (const away of [false, true]) for (const again of [false, true]) {
    const r = await rig(t, { choice, away, available: ['codex'], resetsAt: 1_000_000_000 - HOUR })
    let slow = false
    const s = r.reopen({ meter: async () => { if (!slow) return { ...out, resetsAt: r.clock + 1 }; r.clock = reset + 1_000; return meter } })
    const says = `${name}, ${choice}${away ? ', away' : ''}${again ? ', after it went on' : ''}`
    if (again) {
      // It went on once already, and that turn is the one that runs out just before the reset.
      await s.ended('codex', 's1', LIMIT)
      strike(r, r.clock + 1_251)
      await s.idle()
      if (away) await s.decide({ incidentId: s.list()[0]!.incidentId, choice: 'continue', always: false })
      await s.idle()
      r.calls.length = 0; r.published.length = 0
    }
    slow = true
    await s.ended('codex', 's1', { id: again ? 'continuation-turn' : 't1', status: 'failed', error: { ...LIMIT.error, ...(stated ? { resetsAt: stated } : {}) } })
    assert.deepEqual([s.list()[0]?.resetsAt, offered(r)], [reset, 0], says)
    strike(r, r.clock + 1_250)
    await s.idle()
    assert.deepEqual([sends(r).length, offered(r)], away ? [0, 1] : [1, 0], says)
  }
})

test('a refusal that names a reset already come leaves a later one of the meter’s standing while the account is out', async t => {
  const reset = 1_000_000_000 + 5_000
  const r = await rig(t, { choice: 'ask' })
  const s = r.reopen({ meter: async () => { r.clock = reset + 1_000; return { reached: true, blocked: true, known: true, resetsAt: reset + HOUR } } })
  await s.ended('codex', 's1', { ...LIMIT, error: { ...LIMIT.error, resetsAt: reset } })
  assert.deepEqual([s.list()[0]?.resetsAt, s.list()[0]?.choices.wait], [reset + HOUR, true])
})

test('a fresh meter’s reset still wins over the words, and a stated reset already past is none', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  await r.service.ended('claude', 's1', { id: 't1', status: 'failed', error: { message: 'limit', code: 'credits', resetsAt: 1_000_000_000 + 2 * HOUR } })
  assert.equal(r.service.list()[0]?.resetsAt, 1_000_000_000 + HOUR)
  const past = await rig(t, { choice: 'ask', resetsAt: null })
  await past.service.ended('claude', 's1', { id: 't1', status: 'failed', error: { message: 'limit', code: 'credits', resetsAt: 1 } })
  assert.equal(past.service.list()[0]?.resetsAt, undefined)
})

test('a billing refusal opens a billing incident with no reset, whatever the meter knows (blind tests sam-26, kenji-18)', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  await r.service.ended('claude', 's1', { id: 't1', status: 'failed', error: { message: 'Alpha was refused for billing: Insufficient Balance.', code: 'credits', billing: true } })
  const view = r.service.list()[0]
  assert.equal(view?.cause, 'billing')
  assert.equal(view?.resetsAt, undefined)
  assert.equal(view?.choices.wait, false)
})

test('a restart while sending asks again and never resends', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const r = await rig(t, { dir })
  // The send never comes back: the host went down mid-send.
  const entered = deferred()
  const hung = r.reopen({ send: () => { entered.resolve(); return new Promise(() => {}) } })
  void hung.ended('codex', 's1', LIMIT)
  await entered.promise
  hung.close()

  const after = await rig(t, { dir })
  await after.service.restore()
  const [view] = after.service.list()
  assert.equal(view?.state, 'asked')
  assert.match(view?.note ?? '', /may already have been sent/)
  assert.equal(after.calls.length, 0)
})

test('a restart while waiting re-arms the timer', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = await rig(t, { dir, choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  await before.service.ended('codex', 's1', LIMIT)
  before.service.close()

  const after = await rig(t, { dir })
  await after.service.restore()
  assert.equal(after.timers.length, 1)
  await after.tick(1_000_000_000 + HOUR + 1_250)
  assert.deepEqual(after.calls.map(call => call.split(' ').slice(0, 3).join(' ')), ['resume codex s1', 'send codex s1'])
})

test('the person’s own message cancels the incident', async t => {
  const r = await rig(t, { choice: 'ask', resetsAt: 1_000_000_000 + HOUR })
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(r.service.live('codex', 's1'), true)
  await r.service.personSent('codex', 's1')
  assert.equal(r.service.live('codex', 's1'), false)
  assert.equal(r.service.list().length, 0)
  assert.equal(r.published.at(-1)?.incident, null)
  // The fallback at the reset is gone with it.
  await r.tick(1_000_000_000 + 2 * HOUR)
  assert.equal(r.calls.length, 0)
})

test('"Always do this" writes the level the rule was read from: another agent, never another account', async t => {
  for (const from of ['desk', 'agent'] as const) {
    const r = await rig(t, { choice: 'ask', from })
    await r.service.ended('codex', 's1', LIMIT)
    const [view] = r.service.list()
    assert.equal(view?.alwaysScope, from)
    assert.equal(view?.choices.target?.runtime, 'claude')
    assert.deepEqual(view?.others.map(one => [one.runtime, one.sameAgent]), [['codex-2', true]])
    await r.service.decide({ incidentId: view!.incidentId, choice: 'switch', always: true })
    assert.deepEqual(r.rules, [{ scope: from, agent: 'codex', choice: 'handoff' }])
    assert.ok(r.calls.includes('create claude'))

    const same = await rig(t, { choice: 'ask', from })
    await same.service.ended('codex', 's1', LIMIT)
    await same.service.decide({ incidentId: same.service.list()[0]!.incidentId, choice: 'switch', target: 'codex-2' as never, always: true })
    assert.ok(same.calls.includes('resume codex-2 s1'), 'the pick is taken')
    assert.deepEqual(same.rules, [], 'for this conversation alone, whatever a window asked for')
  }
})

test('a rule hands over to an agent that may work now, and asks while the person is away and has not let it', async t => {
  const here = await rig(t, { choice: 'handoff' })
  await here.service.ended('codex', 's1', LIMIT)
  assert.deepEqual(short(here.calls), ['create claude', 'send claude new-1'], 'past the account with room beside it')

  const away = await rig(t, { choice: 'handoff', away: true })
  await away.service.ended('codex', 's1', LIMIT)
  const [view] = away.service.list()
  assert.deepEqual([view?.state, view?.choices.target?.runtime, away.calls.length], ['asked', 'claude', 0])
  await away.service.decide({ incidentId: view!.incidentId, choice: 'switch', target: 'claude' as never, always: false })
  assert.deepEqual(short(away.calls), ['create claude', 'send claude new-1'], 'the answer is its yes')

  const only = await rig(t, { choice: 'handoff', available: ['codex', 'codex-2'] })
  await only.service.ended('codex', 's1', LIMIT)
  assert.deepEqual([only.service.list()[0]?.state, only.calls.length], ['asked', 0], 'room on another account is the person’s to use')
})

test('an answer is for one move: the next limit asks again, past the moves a rule may make', async t => {
  const r = await rig(t, { choice: 'ask' })
  const names = ['codex', 'codex-2', 'codex-3', 'codex-4', 'codex-5', 'codex-6']
  let sent = 0
  const service = r.reopen({ runtimes: () => names, describe: id => ({ ...runtimes['codex']!, id }),
    send: async (_runtime, _id, _text, _kind, _fence, admitted, _seat, accepted) => { sent++; admitted?.([]); accepted?.(`turn-${sent}`, 'fixture-owner') } })
  await service.ended('codex', 's1', LIMIT)
  for (const [at, target] of names.slice(1).entries()) {
    assert.deepEqual([service.list()[0]?.state, sent], ['asked', at])
    const { incidentId, question } = service.list()[0]!
    await service.decide({ incidentId, ...(question ? { question } : {}), choice: 'switch', target: target as never, always: false })
    await service.idle()
    assert.equal((await disk(r.file)).records[0]!['state'], 'moved', target)
    await service.ended(target, 's1', { ...LIMIT, id: `turn-${sent}` })
    await service.idle()
  }
})

test('an answer to a question that has moved on is refused with the current incident', async t => {
  const r = await rig(t, { choice: 'ask' })
  await r.service.ended('codex', 's1', LIMIT)
  const [view] = r.service.list()
  await assert.rejects(r.service.decide({ incidentId: view!.incidentId, choice: 'switch', target: 'nowhere' as never, always: false }),
    (error: Error & { wireCode?: string; wireData?: { incident: CarryOnIncidentView | null } }) =>
      error.wireCode === 'carryOnStale' && error.wireData?.incident?.state === 'asked')
  await r.service.decide({ incidentId: view!.incidentId, choice: 'stop', always: false })
  await assert.rejects(r.service.decide({ incidentId: view!.incidentId, choice: 'stop', always: false }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'carryOnStale')
  assert.equal(r.marks.at(-1)?.item.phase, 'stopped')
  assert.equal(r.marks.at(-1)?.item.note, 'You stopped it', 'the note speaks to the person, never about them')
})

test('the ledger keeps at most 64 incidents, oldest first out', async t => {
  const r = await rig(t, { choice: 'stop' })
  for (let at = 0; at < INCIDENT_LIMIT + 3; at += 1) await r.service.ended('codex', `s${at}`, LIMIT)
  const records = (await disk(r.file)).records
  assert.equal(records.length, INCIDENT_LIMIT)
  assert.equal(records[0]!['sessionId'], 's3')
})

test('a Lead chat is the Lead’s: no incident, no card, no marker', async t => {
  const r = await rig(t, { owner: 'lead' })
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(r.published.length, 0)
  assert.equal(r.marks.length, 0)
  assert.equal(r.calls.length, 0)
  assert.equal(r.service.list().length, 0)
})

test('a throttle backs off on the same account twice, silently, before it becomes a limit', async t => {
  const r = await rig(t, { choice: 'ask', reached: false })
  const throttled = { id: 't1', status: 'failed', error: { message: 'Slow down.', code: 'rateLimit' } }
  await r.service.ended('codex', 's1', throttled)
  assert.equal(r.service.list().length, 0)
  await r.tick(r.clock + BACKOFF_MS[0])
  assert.deepEqual(r.calls.map(call => call.split(' ').slice(0, 3).join(' ')), ['resume codex s1', 'send codex s1'])
  await r.service.ended('codex', 's1', { ...throttled, id: 't2' })
  await r.tick(r.clock + BACKOFF_MS[1])
  assert.equal(r.calls.length, 4)
  assert.equal(r.published.length, 0, 'no card while it is backing off')
  assert.equal(r.marks.length, 0, 'and no marker')
  await r.service.ended('codex', 's1', { ...throttled, id: 't3' })
  assert.equal(r.service.list()[0]?.state, 'asked')
  assert.equal(r.service.list()[0]?.cause, 'rateLimit')
})

test('a 429 that names a reset hours away asks at once, with that reset to wait for', async t => {
  const r = await rig(t, { choice: 'ask', reached: false })
  const resetsAt = 1_000_000_000 + 3 * HOUR
  await r.service.ended('codex', 's1', { id: 't1', status: 'failed', error: { message: 'Slow down.', code: 'rateLimit', resetsAt } })
  const [asked] = r.service.list()
  assert.deepEqual([asked?.state, asked?.resetsAt, asked?.choices.wait, asked?.turnId], ['asked', resetsAt, true, 't1'])
  assert.deepEqual(sends(r), [], 'nothing is retried first')
})

test('what ran out goes with the question and onto both markers, and not into the next one', async t => {
  const r = await rig(t, { choice: 'ask', available: ['codex', 'claude'], resetsAt: 1_000_000_000 + 90 * HOUR })
  const limit = { window: 'week', model: 'Large' } as const, resetsAt = 1_000_000_000 + 5 * HOUR
  await r.service.ended('codex', 's1', { ...LIMIT, error: { ...LIMIT.error, limit, resetsAt } })
  const [asked] = r.service.list()
  assert.deepEqual([asked?.limit, asked?.resetsAt], [limit, resetsAt], 'one model’s reset is the refusal’s to say, not the account meter’s')
  await r.service.decide({ incidentId: asked!.incidentId, choice: 'switch', target: 'claude' as never, always: false })
  await r.service.idle()
  assert.deepEqual(r.marks.map(one => [one.item.phase, one.item.limit]).sort(), [['arrived', limit], ['left', limit]])
  await r.service.ended('claude', 'new-1', { ...LIMIT, id: 'continuation-turn' })
  assert.equal(r.service.list().find(one => one.state === 'asked')?.limit, undefined)
})

test('what could not go along is said where the conversation goes on', async t => {
  const r = await rig(t, { choice: 'ask', available: ['codex', 'claude'] })
  const service = r.reopen({ packet: async () => ({ text: 'packet', lost: ['the skill “review”', '“shot.png”'] }) })
  await service.ended('codex', 's1', LIMIT)
  await service.decide({ incidentId: service.list()[0]!.incidentId, choice: 'switch', target: 'claude' as never, always: false })
  await service.idle()
  assert.deepEqual(r.marks.map(one => [one.item.phase, one.item.note]).sort(), [['arrived', 'Not passed on: the skill “review”, “shot.png”'], ['left', undefined]])
})

test('a throttle that becomes a limit keeps the last refusal’s stated reset (#2546)', async t => {
  const r = await rig(t, { choice: 'ask', reached: false })
  const resetsAt = r.clock + 2 * HOUR
  const throttled = { id: 't1', status: 'failed', error: { message: 'Slow down.', code: 'rateLimit' } }
  await r.service.ended('codex', 's1', throttled)
  await r.tick(r.clock + BACKOFF_MS[0])
  await r.service.ended('codex', 's1', { ...throttled, id: 't2' })
  await r.tick(r.clock + BACKOFF_MS[1])
  await r.service.ended('codex', 's1', { ...throttled, id: 't3', error: { ...throttled.error, resetsAt } })
  const incident = r.service.list()[0]
  assert.equal(incident?.state, 'asked')
  assert.equal(incident?.resetsAt, resetsAt)
  assert.equal(incident?.choices.wait, true, 'Wait until reset has a time to wait for')
})

test('a handoff creates the new conversation, links both ways and follows its first turn', async t => {
  const r = await rig(t, { choice: 'handoff', available: ['codex', 'claude'] })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.idle()
  assert.deepEqual(r.calls.map(call => call.split(' ').slice(0, 3).join(' ')), ['create claude', 'send claude new-1'])
  assert.deepEqual(r.marks.map(mark => [mark.at, mark.item.phase, mark.item.link?.sessionId]).sort(), [['claude new-1', 'arrived', 's1'], ['codex s1', 'left', 'new-1']])
  const view = r.published.findLast(entry => entry.incident?.state === 'moved')?.incident
  assert.equal(view?.state, 'moved')
  assert.deepEqual(view?.link, { runtime: 'claude', sessionId: 'new-1' })
  // Its first turn hits a limit too: the same incident tries what is left, and nothing is.
  await r.service.ended('claude', 'new-1', { ...LIMIT, id: 'continuation-turn' })
  const records = (await disk(r.file)).records
  assert.equal(records.length, 1, 'one incident, carried into the conversation that holds it')
  assert.equal(records[0]!['runtime'], 'claude')
  assert.equal(records[0]!['state'], 'stopped')
  assert.equal(r.marks.at(-1)?.item.phase, 'exhausted')
})

// ------------------------------------------------------------ review round 1

const deferred = <T = void>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const until = async (check: () => boolean, what: string): Promise<void> => {
  for (let at = 0; at < 200 && !check(); at += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(check(), what)
}
const sends = (r: Rig) => r.calls.filter(call => call.startsWith('send '))

test('limit recovery needs a later turn with a reply to clear an asked card', async t => {
  const r = await rig(t, { choice: 'ask' })
  const refusedAt = r.clock
  const turns: Turn[] = [{ ...LIMIT, id: turnId(LIMIT.id), status: 'failed', items: [], completedAt: refusedAt }]
  const service = r.reopen({ turns: () => turns })
  await service.ended('codex', 's1', LIMIT)
  assert.equal(service.list()[0]?.state, 'asked')

  const reply = { id: itemId('reply'), type: 'assistantMessage', text: 'The timeout is covered.' } as const
  const complete = async (turn: Turn) => {
    turns.push(turn)
    await service.ended('codex', 's1', { id: turn.id, status: turn.status, observed: true })
    return service.list()[0]?.state
  }
  r.clock += 10
  const earlier = await complete({ id: turnId('earlier'), status: 'completed', startedAt: refusedAt - 1, completedAt: r.clock, items: [reply] })
  const inferred = await complete({ id: turnId('inferred'), status: 'completed', startedAt: refusedAt + 1, completedAt: r.clock,
    items: [{ id: itemId('late-call'), type: 'toolCall', tool: 'check', source: { kind: 'builtin' }, status: 'completed', args: {} }] })
  assert.deepEqual([earlier, inferred], ['asked', 'asked'], 'an older reply and a tool-only completion both keep the card')
  assert.equal(await complete({ id: turnId('newer'), status: 'completed', startedAt: refusedAt + 2, completedAt: r.clock, items: [reply] }), undefined)
  assert.equal(r.published.at(-1)?.incident, null)
})

test('limit recovery skips the card when a later reply completes during the meter read', async t => {
  const r = await rig(t, { choice: 'ask' })
  const meter = deferred<{ reached: boolean; blocked: boolean; resetsAt: number | null }>()
  const refusedAt = r.clock
  const turns: Turn[] = [{ ...LIMIT, id: turnId(LIMIT.id), status: 'failed', items: [], completedAt: refusedAt }]
  const service = r.reopen({ turns: () => turns, meter: () => meter.promise })
  const refusal = service.ended('codex', 's1', LIMIT)
  r.clock += 10
  turns.push({ id: turnId('newer'), status: 'completed', startedAt: refusedAt + 1, completedAt: r.clock,
    items: [{ id: itemId('reply'), type: 'assistantMessage', text: 'The timeout is covered.' }] })
  await service.ended('codex', 's1', { id: 'newer', status: 'completed', observed: true })
  meter.resolve({ reached: true, blocked: true, resetsAt: null })

  assert.equal(await refusal, false)
  assert.deepEqual(r.published, [], 'no old question is published')
  assert.equal(service.live('codex', 's1'), false)
})

for (const [name, startedAt] of [['in the same second', 1_000_000_000], ['with no start time', null]] as const) {
  test(`limit recovery takes a reply that began ${name} as the refusal`, async t => {
    const r = await rig(t, { choice: 'ask' })
    const turns: Turn[] = [{ ...LIMIT, id: turnId(LIMIT.id), status: 'failed', items: [], completedAt: r.clock + 400 }]
    const service = r.reopen({ turns: () => turns })
    await service.ended('codex', 's1', LIMIT)
    assert.equal(service.list()[0]?.state, 'asked')
    turns.push({ id: turnId('newer'), status: 'completed', startedAt, completedAt: r.clock + 900,
      items: [{ id: itemId('reply'), type: 'assistantMessage', text: 'The timeout is covered.' }] })
    await service.ended('codex', 's1', { id: 'newer', status: 'completed', observed: true })
    assert.equal(service.list()[0]?.state, undefined)
  })
}

test('a limit whose turn the transcript does not have is not over for an answer given before it, in the same second', async t => {
  const r = await rig(t, { choice: 'ask' })
  const turns: Turn[] = [{ id: turnId('older'), status: 'completed', startedAt: r.clock + 100, completedAt: r.clock + 200,
    items: [{ id: itemId('reply'), type: 'assistantMessage', text: 'The timeout is covered.' }] }]
  const service = r.reopen({ turns: () => turns })
  r.clock += 400
  await service.ended('codex', 's1', LIMIT)
  assert.equal(service.list()[0]?.state, 'asked')
  // One from a later second is after it, wherever the transcript has it.
  turns.push({ id: turnId('newer'), status: 'completed', startedAt: r.clock + 1000, completedAt: r.clock + 1500,
    items: [{ id: itemId('later'), type: 'assistantMessage', text: 'And the retry.' }] })
  await service.ended('codex', 's1', { id: 'newer', status: 'completed', observed: true })
  assert.equal(service.list()[0]?.state, undefined)
})

test('a person’s message during the first meter read wins: the old failure opens nothing', async t => {
  const r = await rig(t)
  const meter = deferred<{ reached: boolean; blocked: boolean; resetsAt: number | null }>()
  const service = r.reopen({ meter: () => meter.promise })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await service.personSent('codex', 's1')
  meter.resolve({ reached: true, blocked: true, resetsAt: null })
  await ended
  assert.deepEqual(r.calls, [], 'no close, no resume, no send')
  assert.equal(service.live('codex', 's1'), false)
})

test('a person’s message during the model lookup stops the switch before it touches the thread', async t => {
  const r = await rig(t)
  const models = deferred<readonly ModelInfo[]>()
  let asked = false
  const service = r.reopen({ models: () => { asked = true; return models.promise } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => asked, 'the model lookup')
  const person = service.personSent('codex', 's1')
  models.resolve([])
  await ended; await person
  assert.deepEqual(r.calls, [], 'the person’s message is the continuation')
  assert.equal(service.live('codex', 's1'), false)
})

test('a person’s message during the reset’s resume stops the retry before it sends', async t => {
  const r = await rig(t, { choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  const resumed = deferred()
  let resuming = false
  const service = r.reopen({ resume: async (runtime, id) => { r.calls.push(`resume ${runtime} ${id}`); resuming = true; await resumed.promise; return `handle ${runtime} ${id}` } })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  r.clock = 1_000_000_000 + HOUR + 1_250
  r.timers.find(timer => !timer.cancelled)!.run()
  await until(() => resuming, 'the resume at the reset')
  const person = service.personSent('codex', 's1')
  resumed.resolve()
  await service.idle(); await person
  assert.deepEqual(sends(r), [], 'no continue behind the person’s message')
  assert.equal(service.live('codex', 's1'), false)
})

test('a repeated completion of the failed turn after the thread moved sends no second continuation', async t => {
  const r = await rig(t)
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(sends(r).length, 1)
  // The stuck account reports the same failed turn again, after the record moved to its sibling.
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(sends(r).length, 1, 'the first account’s turn is still fenced')
  const records = (await disk(r.file)).records
  assert.equal(records.length, 1)
  assert.deepEqual([records[0]!['runtime'], records[0]!['state'], records[0]!['hops']], ['codex-2', 'moved', 0], 'the person picked it: no move of a rule’s')
})

test('a send left uncertain by a restart waits for an answer, through any later restart, never for the reset', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const reset = 1_000_000_000 + HOUR
  const r = await rig(t, { dir, resetsAt: reset })
  const entered = deferred()
  const hung = r.reopen({ send: () => { entered.resolve(); return new Promise(() => {}) } })
  void hung.ended('codex', 's1', LIMIT)
  await entered.promise
  hung.close()

  for (let restart = 0; restart < 2; restart += 1) {
    const after = await rig(t, { dir })
    await after.service.restore()
    assert.equal(after.service.list()[0]?.state, 'asked')
    assert.equal(after.timers.filter(timer => !timer.cancelled).length, 0, `no timer after restart ${restart + 1}`)
    await after.tick(reset + 2 * HOUR)
    assert.deepEqual(after.calls, [], 'nothing goes out on its own')
    after.service.close()
  }
})

test('an account that ran out after the card offered it is refused as stale, before any rule is written', async t => {
  const r = await rig(t, { choice: 'ask' })
  const ranks: Record<string, { tier: 0 | 1 | 2 | 3; resetsAt: number | null }> = {}
  const service = r.reopen({ rank: id => ranks[id] ?? { tier: 1, resetsAt: null } })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  const [view] = service.list()
  assert.equal(view?.others[0]?.runtime, 'codex-2')
  ranks['codex-2'] = { tier: 3, resetsAt: null }
  await assert.rejects(service.decide({ incidentId: view!.incidentId, choice: 'switch', target: 'codex-2' as never, always: true }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'carryOnStale')
  assert.deepEqual(r.rules, [], 'no rule written')
  assert.deepEqual(r.calls, [], 'nothing moved')
})

// ------------------------------------------------------------ review round 2

test('a person who starts using the sibling while carry-on reopens it keeps it: the cancel never closes their work', async t => {
  const r = await rig(t)
  const resumed = deferred()
  let resuming = false
  const service = r.reopen({ resume: async (runtime, id) => { r.calls.push(`resume ${runtime} ${id}`); resuming = true; await resumed.promise; return `handle ${runtime} ${id}` } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => resuming, 'the sibling’s reopen')
  // The person writes, and goes on in the conversation the sibling now holds.
  // Not awaited here: the person's message queues behind the incident's step, as on the desk.
  const people = [service.personSent('codex', 's1'), service.personSent('codex-2', 's1')]
  resumed.resolve()
  await ended; await Promise.all(people)
  assert.ok(!r.calls.includes('close codex-2 s1'), `the sibling is not closed under the person: ${r.calls.join(' | ')}`)
  assert.deepEqual(sends(r), [])
  const incident = r.published.at(-1)?.incident
  assert.equal(incident?.state, 'stopped')
  assert.match(incident?.note ?? '', /^You sent a message first\. The conversation is also open on Codex · personal/)
})

test('a sibling nobody touched is still let go when the person’s message wins', async t => {
  const r = await rig(t)
  const resumed = deferred()
  let resuming = false
  const service = r.reopen({ resume: async (runtime, id) => { r.calls.push(`resume ${runtime} ${id}`); resuming = true; await resumed.promise; return `handle ${runtime} ${id}` } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => resuming, 'the sibling’s reopen')
  const person = service.personSent('codex', 's1')
  resumed.resolve()
  await ended; await person
  assert.ok(r.calls.includes('close codex-2 s1'))
  assert.deepEqual(sends(r), [])
})

test('a new conversation the person has started using while it was created is never closed by the cancel', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const made = deferred<string>()
  let creating = false
  const service = r.reopen({ create: async runtime => { r.calls.push(`create ${runtime}`); creating = true; const sessionId = await made.promise; return { sessionId, handle: `handle ${runtime} ${sessionId}` } } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => creating, 'the new conversation')
  const people = [service.personSent('codex', 's1'), service.personSent('claude', 'new-1')]
  made.resolve('new-1')
  await ended; await Promise.all(people)
  assert.ok(!r.calls.includes('close claude new-1'), `the person’s new conversation stays: ${r.calls.join(' | ')}`)
  assert.deepEqual(sends(r), [])
  const incident = r.published.at(-1)?.incident
  assert.equal(incident?.state, 'stopped')
  assert.equal(String(incident?.link?.sessionId), 'new-1')
})

test('a person’s message while the handoff link is being saved stops the packet', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let service!: CarryOnService
  service = r.reopen({
    publish: (key, incident) => {
      r.published.push({ key: `${key.runtime} ${key.sessionId}`, incident })
      if (incident?.link) void service.personSent('codex', 's1')
    },
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.deepEqual(sends(r), [], `no packet behind the person’s message: ${r.calls.join(' | ')}`)
})

test('a person’s message during the first sending claim stops the move before the source is closed', async t => {
  const r = await rig(t)
  let service!: CarryOnService
  service = r.reopen({
    publish: (key, incident) => {
      r.published.push({ key: `${key.runtime} ${key.sessionId}`, incident })
      if (incident?.state === 'sending') void service.personSent('codex', 's1')
    },
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.deepEqual(r.calls, [], 'the source stays open, nothing reopened, nothing sent')
})

test('after a restart left a switch unconfirmed, its target is off the card and the note says where it went', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-carry-on-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const r = await rig(t, { dir })
  const entered = deferred()
  const hung = r.reopen({ send: () => { entered.resolve(); return new Promise(() => {}) } })
  void hung.ended('codex', 's1', LIMIT)
  await entered.promise
  hung.close()

  const after = await rig(t, { dir, available: ['codex', 'codex-2'] })
  await after.service.restore()
  const [view] = after.service.list()
  assert.equal(view?.state, 'asked')
  const offered = [view?.choices.target, ...(view?.others ?? [])].filter(Boolean).map(target => String(target!.runtime))
  assert.ok(!offered.includes('codex-2'), `the account it was going to is not offered again: ${offered.join(', ')}`)
  assert.match(view?.note ?? '', /may already have been sent to Codex · personal/)
  await assert.rejects(after.service.decide({ incidentId: view!.incidentId, choice: 'switch', target: 'codex-2' as never, always: false }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'carryOnStale')
  assert.deepEqual(after.calls, [])
})

// ------------------------------------------------------------ review round 3

test('a cancel never closes a sibling handle carry-on cannot prove it attached', async t => {
  const r = await rig(t)
  const resumed = deferred()
  let resuming = false
  // Another opener attached alongside carry-on's resume: the host hands back no handle of carry-on's own.
  const service = r.reopen({ resume: async (runtime, id) => { r.calls.push(`resume ${runtime} ${id}`); resuming = true; await resumed.promise; return null } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => resuming, 'the sibling’s reopen')
  const person = service.personSent('codex', 's1')
  resumed.resolve()
  await ended; await person
  assert.ok(!r.calls.some(call => call.startsWith('close codex-2')), `nothing of the sibling’s is closed: ${r.calls.join(' | ')}`)
})

test('the cancel closes only the handle carry-on attached', async t => {
  const r = await rig(t)
  const closed: string[] = []
  const resumed = deferred()
  let resuming = false
  const service = r.reopen({
    resume: async (runtime, id) => { resuming = true; await resumed.promise; return `handle ${runtime} ${id}` },
    close: async (runtime, id, handle) => { closed.push(`${runtime} ${id} ${handle ?? 'any'}`) },
  })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => resuming, 'the sibling’s reopen')
  const person = service.personSent('codex', 's1')
  resumed.resolve()
  await ended; await person
  assert.deepEqual(closed, ['codex s1 any', 'codex-2 s1 handle codex-2 s1'])
})

/** A send port that dispatches the way the host does: an await, then the person writes, then the effect. */
const dispatching = (r: Rig, service: () => CarryOnService, source = { runtime: 'codex', sessionId: 's1' }) =>
  async (runtime: string, id: string, text: string, _kind: string, stillOurs?: () => boolean, admitted?: (known: readonly string[]) => void) => {
    await new Promise(resolve => setTimeout(resolve, 1))
    void service().personSent(source.runtime, source.sessionId)
    // The host's admission, at its effect boundary.
    if (stillOurs && !stillOurs()) throw new Error('You sent a message first.')
    admitted?.([])
    r.calls.push(`send ${runtime} ${id} ${text.slice(0, 40)}`)
  }

test('a person who writes inside the host’s dispatch of the same-thread continue wins', async t => {
  const r = await rig(t)
  let service!: CarryOnService
  service = r.reopen({ send: dispatching(r, () => service) })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  assert.deepEqual(sends(r), [], 'the continue never left')
  assert.notEqual(r.published.at(-1)?.incident?.state, 'asked', 'and the person is not asked about a failure')
})

test('a person who writes inside the host’s dispatch of the handoff packet wins', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let service!: CarryOnService
  service = r.reopen({ send: dispatching(r, () => service) })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  assert.deepEqual(sends(r), [], 'the packet never left')
  assert.notEqual(r.published.at(-1)?.incident?.state, 'asked')
})

test('a person who writes inside the host’s dispatch of the reset retry wins', async t => {
  const r = await rig(t, { choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  let service!: CarryOnService
  service = r.reopen({ send: dispatching(r, () => service) })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  r.clock = 1_000_000_000 + HOUR + 1_250
  r.timers.find(timer => !timer.cancelled)!.run()
  await until(() => r.calls.includes('resume codex s1'), 'the retry at the reset')
  await service.idle()
  assert.deepEqual(sends(r), [], 'the retry never left')
  assert.notEqual(r.published.at(-1)?.incident?.state, 'asked')
})

test('a destination left open for the person is recorded in the conversation, with its link, to outlive a reconnect', async t => {
  const r = await rig(t)
  const resumed = deferred()
  let resuming = false
  const service = r.reopen({ resume: async (runtime, id) => { r.calls.push(`resume ${runtime} ${id}`); resuming = true; await resumed.promise; return `handle ${runtime} ${id}` } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => resuming, 'the sibling’s reopen')
  const people = [service.personSent('codex', 's1'), service.personSent('codex-2', 's1')]
  resumed.resolve()
  await ended; await Promise.all(people)
  const stopped = r.marks.find(mark => mark.item.phase === 'stopped')
  assert.ok(stopped, `a stopped marker: ${r.marks.map(mark => mark.item.phase).join(', ')}`)
  assert.equal(stopped.at, 'codex s1', 'in the conversation the person is in')
  assert.deepEqual(stopped.item.link, { runtime: 'codex-2', sessionId: 's1' })
  assert.match(stopped.item.note ?? '', /^You sent a message first\. The conversation is also open on Codex · personal/)
})

// ------------------------------------------------------------ the transcript stays true when the person wins

const phases = (r: Rig) => r.marks.map(mark => `${mark.at} ${mark.item.phase}`)

test('a same-thread continue the person overtook in dispatch leaves no “switched” marker', async t => {
  const r = await rig(t)
  let service!: CarryOnService
  service = r.reopen({ send: dispatching(r, () => service) })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  assert.deepEqual(sends(r), [])
  assert.ok(!r.marks.some(mark => mark.item.phase === 'switched'), `the thread never says it moved: ${phases(r).join(', ')}`)
})

test('a handoff packet the person overtook in dispatch leaves no “left” marker', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let service!: CarryOnService
  service = r.reopen({ send: dispatching(r, () => service) })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  assert.deepEqual(sends(r), [])
  assert.ok(!r.marks.some(mark => mark.item.phase === 'left' || mark.item.phase === 'arrived'), `the conversation never says it left: ${phases(r).join(', ')}`)
})

test('a reset retry the person overtook in dispatch leaves no “resumed” marker', async t => {
  const r = await rig(t, { choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  let service!: CarryOnService
  service = r.reopen({ send: dispatching(r, () => service) })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  r.clock = 1_000_000_000 + HOUR + 1_250
  r.timers.find(timer => !timer.cancelled)!.run()
  await until(() => r.calls.includes('resume codex s1'), 'the retry at the reset')
  await service.idle()
  assert.deepEqual(sends(r), [])
  assert.ok(!r.marks.some(mark => mark.item.phase === 'resumed'), `the conversation never says it resumed: ${phases(r).join(', ')}`)
})

test('an admitted switch protects its marker before send and writes it after the accepted receipt', async t => {
  const r = await rig(t)
  const order: string[] = []
  const service = r.reopen({
    record: (runtime, id, item) => { order.push(`mark ${item.phase}`); r.marks.push({ at: `${runtime} ${id}`, item }); return true },
    send: async (runtime, id, _text, _kind, _stillOurs, admitted, _seat, accepted) => {
      const record = (await disk(r.file)).records[0]!
      assert.ok((record['unwritten'] as { phase: string; prospective?: boolean }[]).some(one => one.phase === 'switched' && one.prospective))
      admitted?.(['t1']); order.push(`send ${runtime} ${id}`); accepted?.('continuation-turn', 'fixture-owner')
    },
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  assert.deepEqual(order, ['send codex-2 s1', 'mark switched'])
})

// ------------------------------------------------------------ markers the conversation cannot take yet

test('a stopped marker the released source cannot take is kept, listed across a reconnect, and written when it reopens', async t => {
  const r = await rig(t)
  const resumed = deferred()
  let resuming = false
  // The same-thread close let the source's body go; the person's reopen of it is still on its way.
  let released = true
  const record: CarryOnPorts['record'] = (runtime, id, item) => {
    if (released && runtime === 'codex' && id === 's1') return false
    r.marks.push({ at: `${runtime} ${id}`, item })
    return true
  }
  const service = r.reopen({ record, resume: async (runtime, id) => { r.calls.push(`resume ${runtime} ${id}`); resuming = true; await resumed.promise; return `handle ${runtime} ${id}` } })
  t.after(() => service.close())
  const ended = service.ended('codex', 's1', LIMIT)
  await until(() => resuming, 'the sibling’s reopen')
  const people = [service.personSent('codex', 's1'), service.personSent('codex-2', 's1')]
  resumed.resolve()
  await ended; await Promise.all(people)
  assert.ok(!r.marks.some(mark => mark.item.phase === 'stopped'), 'nothing could be written yet')

  // A window reconnecting — here, after a restart — still finds the note and the link.
  const again = r.reopen({ record })
  t.after(() => again.close())
  await again.restore()
  const [listed] = again.list()
  assert.equal(listed?.state, 'stopped', 'the incident is listed while its marker waits')
  assert.deepEqual(listed?.link, { runtime: 'codex-2', sessionId: 's1' })
  assert.match(listed?.note ?? '', /also open on Codex · personal/)

  // The person's reopen brings the body back: the marker goes in, and the incident is no longer listed.
  released = false
  await again.reachable('codex', 's1')
  const stopped = r.marks.find(mark => mark.item.phase === 'stopped')
  assert.ok(stopped, 'the stopped marker is written')
  assert.equal(stopped.at, 'codex s1')
  assert.deepEqual(stopped.item.link, { runtime: 'codex-2', sessionId: 's1' })
  assert.equal((await disk(r.file)).records[0]!['unwritten'], undefined, 'nothing waits any more')
  assert.deepEqual(again.list(), [])
})

test('an admitted handoff whose markers could not be written yet settles moved and writes both once the turns are there', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  // The old conversation's body was let go, and the new one's turn has not started when the packet is accepted.
  const ready = new Set<string>()
  const service = r.reopen({
    record: (runtime, id, item) => {
      if (!ready.has(`${runtime} ${id}`)) return false
      r.marks.push({ at: `${runtime} ${id}`, item })
      return true
    },
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.equal(r.published.at(-1)?.incident?.state, 'moved')
  assert.deepEqual(phases(r), [], 'none could be written at the move')
  const kept = (await disk(r.file)).records[0]!['unwritten'] as { phase: string }[]
  assert.deepEqual(kept.map(one => one.phase), ['left', 'arrived'], 'both are kept, not counted as written')

  // The new conversation's turn starts: its marker goes in. Then the old one reopens.
  ready.add('claude new-1')
  await service.reachable('claude', 'new-1')
  ready.add('codex s1')
  await service.reachable('codex', 's1')
  assert.deepEqual(phases(r), ['claude new-1 arrived', 'codex s1 left'])
  const left = r.marks.find(mark => mark.item.phase === 'left')!
  assert.deepEqual(left.item.link, { runtime: 'claude', sessionId: 'new-1' })
  assert.equal((await disk(r.file)).records[0]!['unwritten'], undefined)
})

test('retry after the marker lands but its ledger clear fails keeps the same identity across restart', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const transcript = new Map<string, CarryOnItem>()
  let ready = false, barrier = true
  const directory = join(r.file, '..'), backup = `${directory}-held`
  const record: CarryOnPorts['record'] = (_runtime, _id, item) => {
    if (!ready) return false
    transcript.set(String(item.id), item)
    if (barrier) {
      barrier = false
      renameSync(directory, backup)
      writeFileSync(directory, 'block the ledger directory')
    }
    return true
  }
  const service = r.reopen({ record })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  ready = true
  await assert.rejects(service.reachable('codex', 's1'))
  assert.equal(transcript.size, 1, 'the marker landed before the ledger failed')
  unlinkSync(directory); renameSync(backup, directory)
  service.close()
  const restarted = r.reopen({ record })
  t.after(() => restarted.close())
  await restarted.restore()
  await restarted.reachable('codex', 's1')
  assert.equal(transcript.size, 1, 'the retry refers to the marker already inserted')
  await restarted.reachable('claude', 'new-1')
  assert.equal(transcript.size, 2, 'the other marker has its own identity')
  assert.equal((await disk(r.file)).records[0]!['unwritten'], undefined)
})

test('legacy unanchored markers get durable distinct identities and remain pending across restart', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const initially = r.reopen({ record: () => false })
  await initially.ended('codex', 's1', LIMIT)
  initially.close()
  const saved = await disk(r.file)
  const record = saved.records[0]!
  const waiting = record['unwritten'] as Record<string, unknown>[]
  const legacy = { ...waiting[0] }; delete legacy['id']; delete legacy['anchor']; delete legacy['receipt']; delete legacy['prospective']; delete legacy['snapshot']
  record['unwritten'] = [legacy, { ...legacy }]
  delete record['reservation']
  await writeFile(r.file, JSON.stringify(saved))
  let inserts = 0
  const service = r.reopen({ record: () => { inserts++; return true } })
  t.after(() => service.close())
  await service.restore(); await service.reachable('codex', 's1')
  const persisted = (await disk(r.file)).records[0]!['unwritten'] as { id: string }[]
  assert.equal(new Set(persisted.map(one => one.id)).size, 2)
  assert.ok(persisted.every(one => one.id))
  assert.equal(inserts, 0, 'legacy entries have no authoritative turn')
  service.close()
  const restarted = r.reopen({ record: () => { inserts++; return true } })
  t.after(() => restarted.close())
  await restarted.restore(); await restarted.reachable('codex', 's1')
  assert.deepEqual(((await disk(r.file)).records[0]!['unwritten'] as { id: string }[]).map(one => one.id), persisted.map(one => one.id))
  assert.equal(inserts, 0)
})

// ------------------------------------------------------------ seats (piece D)

/** A seat's run, as the flow engine would answer for it: who it refuses, and the Seats it opens in place. */
const seatPorts = (over: {
  readonly blind?: boolean
  readonly overBudget?: boolean
  readonly refuse?: Readonly<Record<string, string>>
  readonly refuseOnOpen?: Readonly<Record<string, string>>
  readonly held?: boolean
} = {}) => {
  const log: string[] = []
  let opened = 0
  const ports: CarryOnSeatPorts = {
    of: async () => over.held === false ? null : { blind: over.blind ?? false, overBudget: over.overBudget ?? false },
    refuse: async (_runtime, _sessionId, target) => over.refuse?.[target] ?? null,
    replace: async (from, to) => {
      log.push(`replace ${from.runtime} ${from.sessionId} -> ${to.runtime} ${to.mode}`)
      const refused = over.refuseOnOpen?.[to.runtime]
      if (refused) return { refused, beforeEffect: true as const }
      opened += 1
      return { runtime: to.runtime, sessionId: to.mode === 'sameThread' ? from.sessionId : `seat-session-${opened}` }
    },
    recover: (runtime, sessionId) => { log.push(`recover ${runtime} ${sessionId}`) },
  }
  return { ports, log }
}

test('a seat moves by replacement on the same thread, and its own recovery waits', async t => {
  const seat = seatPorts()
  const r = await rig(t, { owner: 'seat', seat: seat.ports })
  assert.equal(await r.service.ended('codex', 's1', LIMIT), true, 'carry-on took the turn: no re-arm behind it')
  await r.service.idle()
  assert.deepEqual(seat.log, ['replace codex s1 -> codex-2 sameThread'])
  assert.deepEqual(r.calls.filter(call => call.startsWith('close') || call.startsWith('resume')), [], 'the replacement reopens the thread, not the service')
  assert.match(r.calls.at(-1)!, /^send codex-2 s1 Continue from where you stopped\./)
  assert.equal(r.marks.at(-1)?.item.phase, 'switched')
  assert.equal(r.published.findLast(entry => entry.incident?.state === 'moved')?.incident?.owner, 'seat', 'the Team view hears about it; the composer card filters it out')
  // The continuing turn went through: the move held, and the new seat's own recovery takes it from here.
  assert.equal(await r.service.ended('codex-2', 's1', { id: 't2', status: 'completed' }), false)
})

test('a candidate the run refuses for independence is skipped, with its reason on the marker', async t => {
  const seat = seatPorts({ refuse: { 'codex-2': 'it shares a provider with the work this seat must be independent of' } })
  const packets: { blind?: boolean }[] = []
  const r = await rig(t, { owner: 'seat', seat: seat.ports, packets, choice: 'handoff' })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.idle()
  assert.deepEqual(seat.log, ['replace codex s1 -> claude handoff'])
  const left = r.marks.find(mark => mark.item.phase === 'left')
  assert.match(left?.item.note ?? '', /skipped Codex · personal: it shares a provider with the work this seat must be independent of/)
  assert.equal(r.marks.find(mark => mark.item.phase === 'arrived')?.at, 'claude seat-session-1')
  assert.deepEqual(packets, [{}], 'a seat that reads its siblings gets the whole packet')
})

test('a rule passes over an agent that would not take the seat, and spends no hop', async t => {
  const seat = seatPorts({ refuseOnOpen: { claude: 'Its attachments do not carry over to another agent.' } })
  const r = await rig(t, { owner: 'seat', seat: seat.ports, choice: 'handoff' })
  const names = ['codex', 'claude', 'grok']
  const service = r.reopen({ runtimes: () => names, describe: id => id === 'grok' ? { ...runtimes['claude']!, id, agent: id, name: 'Grok Build' } : runtimes[id] ?? null })
  await service.ended('codex', 's1', LIMIT)
  assert.deepEqual(seat.log, ['replace codex s1 -> claude handoff', 'replace codex s1 -> grok handoff'])
  const [record] = (await disk(r.file)).records
  assert.equal(record!['state'], 'moved')
  assert.equal(record!['hops'], 1)
  assert.match(String(record!['note'] ?? r.marks.find(mark => mark.item.phase === 'left')?.item.note), /skipped Claude Code: Its attachments do not carry over/)
})

test('an account the person picked that would not take the seat is asked about again, with why, and no other is tried', async t => {
  const seat = seatPorts({ refuseOnOpen: { 'codex-2': 'Its attachments do not carry over to another account.' } })
  const r = await rig(t, { owner: 'seat', seat: seat.ports })
  await r.service.ended('codex', 's1', LIMIT)
  // It failed to reopen the thread, and then failed to seat the agent again.
  assert.deepEqual(seat.log, ['replace codex s1 -> codex-2 sameThread', 'replace codex s1 -> codex-2 handoff'])
  const [view] = r.service.list()
  assert.deepEqual([view?.state, view?.choices.target?.runtime, view?.others.length], ['asked', 'claude', 0])
  assert.equal(view?.note, 'Codex · personal could not take this seat: Its attachments do not carry over to another account.')
  const [record] = (await disk(r.file)).records
  assert.deepEqual([record!['hops'], record!['reservation']], [0, undefined], 'no move is counted, and its place in the ledger is given back')
  await r.service.decide({ incidentId: view!.incidentId, choice: 'switch', target: 'claude' as never, always: false })
  assert.equal(seat.log.at(-1), 'replace codex s1 -> claude handoff')
})

test('no candidate passes: the seat stays stopped on its limit, and its own recovery runs', async t => {
  const why = 'it would leave a later step with no independent provider'
  const seat = seatPorts({ refuse: { 'codex-2': why, claude: why } })
  const r = await rig(t, { owner: 'seat', seat: seat.ports, choice: 'handoff' })
  assert.equal(await r.service.ended('codex', 's1', LIMIT), true)
  assert.deepEqual(seat.log, ['recover codex s1'], 'nothing opened; the stop hands the seat back to its re-arm')
  assert.equal(r.marks.at(-1)?.item.phase, 'exhausted')
  assert.match(r.marks.at(-1)?.item.note ?? '', /skipped Codex · personal: it would leave/)
  assert.equal(r.marks.at(-1)?.item.cause, 'credits')
})

test('a handoff after a billing refusal tells the packet it was billing (blind tests sam-26, kenji-18)', async t => {
  const seat = seatPorts()
  const packets: { blind?: boolean; billing?: boolean }[] = []
  const r = await rig(t, { owner: 'seat', seat: seat.ports, packets, available: ['codex', 'claude'] })
  await r.service.ended('codex', 's1', { ...LIMIT, error: { message: 'Refused for billing: Insufficient Balance.', code: 'credits', billing: true } })
  assert.deepEqual(seat.log, ['replace codex s1 -> claude handoff'])
  assert.deepEqual(packets, [{ billing: true }])
})

test('a blind reviewer’s handoff carries the request and the instruction only', async t => {
  const seat = seatPorts({ blind: true })
  const packets: { blind?: boolean }[] = []
  const r = await rig(t, { owner: 'seat', seat: seat.ports, packets, available: ['codex', 'claude'] })
  await r.service.ended('codex', 's1', LIMIT)
  assert.deepEqual(seat.log, ['replace codex s1 -> claude handoff'])
  assert.deepEqual(packets, [{ blind: true }])
})

test('a run at its budget gets no switch: stopped, "Run budget reached", and the seat’s own path runs', async t => {
  const seat = seatPorts({ overBudget: true })
  const r = await rig(t, { owner: 'seat', seat: seat.ports })
  assert.equal(await r.service.ended('codex', 's1', LIMIT), true)
  assert.deepEqual(seat.log, ['recover codex s1'])
  assert.equal(r.marks.at(-1)?.item.phase, 'stopped')
  assert.equal(r.marks.at(-1)?.item.note, 'Run budget reached')
  assert.equal(r.calls.length, 0)
})

test('a seat no running run holds is left to its own recovery', async t => {
  const seat = seatPorts({ held: false })
  const r = await rig(t, { owner: 'seat', seat: seat.ports })
  assert.equal(await r.service.ended('codex', 's1', LIMIT), false)
  assert.equal(r.marks.length, 0)
  assert.equal(r.service.list().length, 0)
})

test('a seat asked is answered through the same decide, and a stop hands it back', async t => {
  const seat = seatPorts()
  const r = await rig(t, { owner: 'seat', seat: seat.ports, choice: 'ask' })
  assert.equal(await r.service.ended('codex', 's1', LIMIT), true)
  const [incident] = r.service.list()
  assert.equal(incident?.owner, 'seat')
  assert.equal(incident?.state, 'asked')
  assert.equal(r.service.live('codex', 's1'), true, 'the host leaves its re-arm alone while the question is open')
  await r.service.decide({ incidentId: incident!.incidentId, choice: 'stop', always: false })
  assert.deepEqual(seat.log, ['recover codex s1'])
  assert.equal(r.service.live('codex', 's1'), false)
})

/*
 * Review fix 2: a replacement Seat starts on its brief, and its packet goes
 * after it (queued behind it when the brief is still running). Only the
 * continuation's own end says whether the move held, so a limit there goes on
 * as the same incident, with its hops and the accounts it tried.
 */
for (const queued of [false, true]) test(`a replacement Seat’s brief never ends the watch; a limit on its ${queued ? 'queued ' : ''}continuation carries the same incident on`, async t => {
  const seat = seatPorts({ refuse: { 'codex-2': 'it shares a provider with the work this seat must be independent of' } })
  const r = await rig(t, { choice: 'handoff', owner: 'seat', seat: seat.ports })
  let drain: (() => void) | null = null
  const service = r.reopen({
    send: async (runtime, id, text, _kind, _stillOurs, admitted, _seat, accepted) => {
      r.calls.push(`send ${runtime} ${id} ${text.slice(0, 40)}`)
      // A queued packet receives its own exact turn ID only when actually sent.
      const dispatch = () => { admitted?.(['brief-1']); accepted?.('t-continue', 'fixture-owner') }
      if (queued) drain = dispatch
      else dispatch()
    },
  })
  t.after(() => service.close())
  assert.equal(await service.ended('codex', 's1', LIMIT), true)
  assert.deepEqual(seat.log, ['replace codex s1 -> claude handoff'])
  const [moved] = (await disk(r.file)).records
  assert.equal(moved!['state'], 'moved')
  assert.equal(moved!['hops'], 1)

  // The brief finishing is not the continuation: the watch stays where it was.
  assert.equal(await service.ended('claude', 'seat-session-1', { id: 'brief-1', status: 'completed' }), false)
  if (queued) {
    assert.deepEqual((await disk(r.file)).records[0]!['watch'], { runtime: 'claude', sessionId: 'seat-session-1', pending: true })
    drain!()
    await service.idle()
  }
  await service.idle()
  assert.deepEqual((await disk(r.file)).records[0]!['watch'], { runtime: 'claude', sessionId: 'seat-session-1', skip: ['brief-1'], turnId: 't-continue' })

  // The continuation itself hits a limit: the same incident goes on, never a fresh one at hops 0.
  assert.equal(await service.ended('claude', 'seat-session-1', { ...LIMIT, id: 't-continue' }), true)
  await service.idle()
  const records = (await disk(r.file)).records
  assert.equal(records.length, 1, 'no second incident')
  assert.equal(records[0]!['incidentId'], moved!['incidentId'])
  assert.ok(Number(records[0]!['hops']) >= 1, 'its hops are kept')
  assert.ok((records[0]!['tried'] as string[]).includes('codex') && (records[0]!['tried'] as string[]).includes('claude'), 'and the accounts it tried')
})

/* Round 2, P1: a seat's sends say they go into a Seat, so the host refuses one it finds no run's gate for. */
test('every send into a seat says so, and a chat’s never does', async t => {
  const seen: string[] = []
  const recording = (r: Rig): CarryOnPorts['send'] => async (_runtime, _id, _text, kind, _stillOurs, admitted, seat) => {
    admitted?.([])
    seen.push(`${kind} ${seat === true ? 'seat' : 'chat'}`)
  }
  const seat = seatPorts()
  const s = await rig(t, { owner: 'seat', seat: seat.ports })
  const seatService = s.reopen({ send: recording(s) })
  t.after(() => seatService.close())
  await seatService.ended('codex', 's1', LIMIT)
  await seatService.idle()
  assert.ok(seen.length > 0 && seen.every(one => one.endsWith(' seat')), seen.join(', '))

  seen.length = 0
  const c = await rig(t)
  const chatService = c.reopen({ send: recording(c) })
  t.after(() => chatService.close())
  await chatService.ended('codex', 's1', LIMIT)
  await chatService.idle()
  assert.ok(seen.length > 0 && seen.every(one => one.endsWith(' chat')), seen.join(', '))
})

test('three deferred handoffs preserve all six promised markers across independent incidents', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const service = r.reopen({ record: () => false })
  t.after(() => service.close())
  for (let n = 1; n <= 3; n++) await service.ended('codex', 's1', { ...LIMIT, id: `source-${n}` })
  const markers = (await disk(r.file)).records[0]!['unwritten'] as { id: string; phase: string }[]
  assert.deepEqual(markers.map(marker => marker.phase), ['left', 'arrived', 'left', 'arrived', 'left', 'arrived'])
  assert.equal(new Set(markers.map(marker => marker.id)).size, 6)
})

test('an unanchored legacy marker is retained instead of being attributed to a later turn', async t => {
  const r = await rig(t, { choice: 'stop' })
  const first = r.reopen({ record: () => false })
  await first.ended('codex', 's1', LIMIT)
  first.close()
  const saved = await disk(r.file)
  const pending = saved.records[0]!['unwritten'] as Record<string, unknown>[]
  delete pending[0]!['anchor']
  await writeFile(r.file, JSON.stringify(saved))
  const service = r.reopen({ record: (runtime, id, item) => { r.marks.push({ at: `${runtime} ${id}`, item }); return true } })
  t.after(() => service.close())
  await service.restore()
  await service.reachable('codex', 's1')
  assert.equal(r.marks.length, 0, 'without an exact turn the marker is never inserted')
  assert.equal(((await disk(r.file)).records[0]!['unwritten'] as unknown[]).length, 1)
})


test('capacity refusal leaves protected history intact and reports why before any move', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const ledger = new CarryOnIncidents({ file: r.file })
  for (let n = 0; n < 64; n++) {
    const id = `kept-${n}`
    await ledger.serial(() => ledger.put({
      incidentId: id, runtime: 'codex', sessionId: id, owner: 'chat', state: 'stopped', cause: 'credits', turnId: 't1',
      agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null, openedAt: 1, lastAt: 1,
      tried: [], hops: 0, alwaysScope: 'desk', unwritten: [{ id: `marker-${n}`, runtime: 'codex', sessionId: id, phase: 'stopped' }],
    } as CarryOnRecord))
  }
  const before = await readFile(r.file)
  const notices: string[] = []
  const service = r.reopen({ capacityNotice: (_runtime: string, _sessionId: string, reason: string) => { notices.push(reason) } } as unknown as Partial<CarryOnPorts>)
  t.after(() => service.close())
  await service.restore()
  await service.ended('codex', 'new-session', LIMIT)
  assert.deepEqual(r.calls, [], 'no close, create, replace, or send follows a refused admission')
  assert.ok(notices.some(reason => /capacity|space|full/i.test(reason)), 'the person can see why it stopped')
  assert.deepEqual(await readFile(r.file), before)
})

test('a move holds its two-slot durable reservation before closing the source', async t => {
  const r = await rig(t)
  let reservation: { slots?: number; markerIds?: string[] } | undefined
  const service = r.reopen({ close: async () => {
    const stored = await disk(r.file)
    reservation = stored.records[0]?.['reservation'] as typeof reservation
    assert.equal(reservation?.slots, 2, 'both potential handoff markers are reserved before close')
    assert.equal(reservation?.markerIds?.length, 2)
  } })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.ok(reservation)
})

test('an outstanding reservation at restart is kept uncertain and is never automatically resent', async t => {
  const r = await rig(t)
  const ledger = new CarryOnIncidents({ file: r.file })
  const base: CarryOnRecord = {
    incidentId: 'reserved', runtime: 'codex', sessionId: 's1', owner: 'chat', state: 'deciding', cause: 'credits', turnId: 't1',
    agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null, openedAt: 1, lastAt: 1, tried: [], hops: 0, alwaysScope: 'desk',
  }
  await ledger.serial(() => ledger.put(base))
  await ledger.serial(() => ledger.reserve(base, 2, 'move'))
  const service = r.reopen()
  t.after(() => service.close())
  await service.restore()
  const after = (await disk(r.file)).records[0]!
  assert.ok(after['reservation'], 'crash cannot reclaim the reservation')
  assert.equal(after['uncertain'], true)
  assert.equal(after['state'], 'asked')
  assert.equal(r.calls.length, 0)
  assert.equal(r.timers.filter(timer => !timer.cancelled).length, 0)
})

test('a queued handoff binds its arrived marker only to the exact accepted turn receipt', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let receipt: ((id: string, incarnation: string) => void) | undefined
  const marked: { id: string; turn: string }[] = []
  const service = r.reopen({
    incarnation: () => 'owner-generation-1',
    send: (async (_runtime: string, _session: string, _text: string, _kind: string, _fence: unknown, admitted: (known: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted([]); receipt = accepted }) as unknown as CarryOnPorts['send'],
    record: (runtime: string, _id: string, item: CarryOnItem, turn: string) => { if (runtime === 'claude') marked.push({ id: String(item.id), turn }); return true },
  } as unknown as Partial<CarryOnPorts>)
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  const waiting = (await disk(r.file)).records[0]!
  const pending = waiting['unwritten'] as { id: string; phase: string; anchor?: { kind: string }; receipt?: { operationId: string; ceilingBytes: number } }[]
  const arrived = pending.find(one => one.phase === 'arrived')!
  assert.equal(arrived.anchor?.kind, 'continuation')
  assert.ok(arrived.receipt?.operationId && arrived.receipt.ceilingBytes > 0, 'the queued turn retains its materialized byte reservation')
  assert.ok(receipt, 'the actual send owns a receipt callback')
  receipt('unrelated-turn', 'stale-owner')
  await service.idle()
  await service.reachable('claude', 'new-1')
  assert.equal(marked.length, 0, 'an old owner cannot bind an unrelated turn')
  receipt('actual-continuation', 'owner-generation-1')
  await service.idle()
  await service.reachable('claude', 'new-1')
  assert.deepEqual(marked, [{ id: arrived.id, turn: 'actual-continuation' }])
})

test('opening a later incident preserves unknown legacy fields with inherited markers', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const ledger = new CarryOnIncidents({ file: r.file })
  const prior = { incidentId: 'prior', runtime: 'codex', sessionId: 's1', owner: 'chat', state: 'stopped', cause: 'credits', turnId: 'earlier',
    agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null, openedAt: 1, lastAt: 1, tried: [], hops: 0, alwaysScope: 'desk',
    unwritten: [{ id: 'old', runtime: 'codex', sessionId: 's1', phase: 'stopped' }], futureMetadata: { value: 'must survive' } } as unknown as CarryOnRecord
  await ledger.serial(() => ledger.put(prior))
  const service = r.reopen({ record: () => false })
  t.after(() => service.close())
  await service.restore()
  await service.ended('codex', 's1', LIMIT)
  const saved = (await disk(r.file)).records[0]!
  assert.deepEqual(saved['futureMetadata'], { value: 'must survive' })
  assert.ok((saved['unwritten'] as { id: string }[]).some(marker => marker.id === 'old'))
})

test('a reset retry reserves its resumed marker before reopening the conversation', async t => {
  const r = await rig(t, { choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  let observed: unknown
  const service = r.reopen({ resume: async (runtime, id) => {
    observed = (await disk(r.file)).records[0]?.['reservation']
    return `handle ${runtime} ${id}`
  } })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  const timer = r.timers.find(one => !one.cancelled)!
  r.clock = timer.at; timer.cancelled = true; timer.run()
  await service.idle()
  assert.ok(observed, 'a marker slot is durable before the resume effect')
})

test('inherited pending markers retain their original incident cause and source metadata', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const service = r.reopen({ record: () => false })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.ended('codex', 's1', { id: 'next-failure', status: 'failed', error: { message: 'rate limit', code: 'rateLimit' } })
  const saved = (await disk(r.file)).records[0]!
  const pending = saved['unwritten'] as { snapshot?: { cause: string; from: { name: string } } }[]
  assert.equal(pending[0]?.snapshot?.cause, 'credits')
  assert.equal(pending[0]?.snapshot?.from.name, 'Codex')
  assert.equal(pending[2]?.snapshot?.cause, 'rateLimit')
})

test('an unconfirmed seat replacement is not retried as a handoff or another candidate', async t => {
  const attempts: string[] = []
  const seat: CarryOnSeatPorts = {
    of: async () => ({ blind: false, overBudget: false }), refuse: async () => null,
    replace: async (_from, target) => { attempts.push(`${target.runtime}:${target.mode}`); throw new Error('replacement outcome unknown') },
    recover: () => {},
  }
  const r = await rig(t, { owner: 'seat', seat })
  await r.service.ended('codex', 's1', LIMIT)
  assert.deepEqual(attempts, ['codex-2:sameThread'], 'an ambiguous replacement is never retried')
  const saved = (await disk(r.file)).records[0]!
  assert.equal(saved['uncertain'], true)
  assert.ok(saved['reservation'])
})

test('a legacy seat refusal without proof of no effect stays uncertain', async t => {
  const attempts: string[] = []
  const seat: CarryOnSeatPorts = {
    of: async () => ({ blind: false, overBudget: false }), refuse: async () => null,
    replace: async (_from, target) => { attempts.push(`${target.runtime}:${target.mode}`); return { refused: 'outcome not proven' } },
    recover: () => {},
  }
  const r = await rig(t, { owner: 'seat', seat })
  await r.service.ended('codex', 's1', LIMIT)
  assert.deepEqual(attempts, ['codex-2:sameThread'])
  const saved = (await disk(r.file)).records[0]!
  assert.equal(saved['uncertain'], true)
  assert.ok(saved['reservation'])
})

test('a later unrelated failed turn cannot be treated as the accepted continuation', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  await r.service.ended('codex', 's1', LIMIT)
  await r.service.idle()
  const before = r.calls.length
  const took = await r.service.ended('claude', 'new-1', { ...LIMIT, id: 'unrelated-later-turn' })
  await r.service.idle()
  assert.equal(took, false)
  assert.equal(r.calls.length, before, 'no carry-on effect may be attributed to a different turn')
})

test('a legacy watch with no accepted turn never claims a later unrelated failure', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const ledger = new CarryOnIncidents({ file: r.file })
  const old: CarryOnRecord = { incidentId: 'legacy-watch', runtime: 'codex', sessionId: 's1', owner: 'chat', state: 'moved', cause: 'credits',
    turnId: 'old-failure', agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null, openedAt: 1, lastAt: 1,
    tried: [], hops: 1, alwaysScope: 'desk', watch: { runtime: 'claude', sessionId: 'dest', skip: ['old-brief'] } }
  await ledger.serial(() => ledger.put(old))
  const service = r.reopen()
  t.after(() => service.close())
  await service.restore()
  const took = await service.ended('claude', 'dest', { ...LIMIT, id: 'unrelated' })
  await service.idle()
  assert.equal(took, false)
  assert.deepEqual(r.calls, [])
  const saved = (await disk(r.file)).records.find(one => one['incidentId'] === 'legacy-watch')!
  assert.equal(saved['uncertain'], true)
})

test('restart retains a materialized but unconfirmed queued receipt and never resends it', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const service = r.reopen({ send: async () => {} })
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  service.close()
  const after = r.reopen()
  t.after(() => after.close())
  await after.restore()
  const saved = (await disk(r.file)).records[0]!
  const pending = saved['unwritten'] as { receipt?: { uncertain?: true }; prospective?: true }[]
  assert.ok(pending.some(one => one.receipt?.uncertain), 'the materialized receipt remains explicitly uncertain')
  assert.ok(pending.some(one => one.prospective), 'an unconfirmed effect is never asserted as a completed marker')
  assert.equal(saved['uncertain'], true)
  assert.equal(r.calls.length, 1, 'only the original destination creation occurred')
})


test('a real Flow refusal after its card moved preserves carry-on reservation and does not retry', async t => {
  const flow = await goalRig(t)
  flow.providers.set('alpha', 'one').set('alpha-two', 'one')
  const yaml = `
version: 2
name: Carry-on receipt
roles:
  author: { kind: agent, uses: writer, seats: [alpha] }
  person: { kind: person, outcomes: [done] }
seed: { role: author, title: Write }
rules:
  - { id: decide, on: author, then: { role: person, title: Decide } }
`
  const started = await flow.start(yaml, [agent('writer', ['done'])])
  await flow.flows.flush()
  const old = flow.sessionOf('seat-1')
  flow.closeFails = 'replacement owner vanished after the card moved'
  const push = flow.events.push.bind(flow.events)
  flow.events.push = (...messages: string[]) => {
    if (messages.some(message => message.startsWith('replace-unclosed:'))) {
      const replacement = flow.seats.get('seat-2')!
      flow.seats.set('seat-2', { ...replacement, closed: { at: Date.now(), why: 'released' } })
    }
    return push(...messages)
  }
  let attempts = 0
  const seat: CarryOnSeatPorts = {
    of: async () => ({ blind: false, overBudget: false }), refuse: async () => null,
    replace: async (_from, target) => {
      attempts++
      const result = await flow.flows.replaceSeat(old.runtime, old.sessionId, { runtime: 'alpha-two', mode: target.mode })
      return 'refused' in result ? result : { runtime: String(result.session.runtime), sessionId: String(result.session.sessionId) }
    },
    recover: () => {},
  }
  const r = await rig(t, { owner: 'seat', seat })
  await r.service.ended('codex', 's1', LIMIT)
  assert.equal(attempts, 1, 'no second replacement follows an ambiguous first effect')
  assert.ok(flow.events.some(message => message.startsWith('replace-unclosed:')))
  assert.equal(flow.flows.executionsFor(started.goal)[0]?.state, 'stalled')
  const saved = (await disk(r.file)).records[0]!
  assert.equal(saved['uncertain'], true)
  assert.ok(saved['reservation'])
  assert.equal(r.calls.filter(call => call.startsWith('send ')).length, 0)
})

test('a late queued receipt follows its exact marker across an unrelated incident and rekey', async t => {
  const r = await rig(t)
  let available = ['codex', 'claude']
  const receipts: ((turn: string, owner: string) => void)[] = []
  const service = r.reopen({
    runtimes: () => available,
    incarnation: (runtime: string) => `owner-${runtime}`,
    send: (async (_runtime: string, _session: string, _text: string, _kind: string, _fence: unknown, admitted: (known: readonly string[]) => void, _seat: unknown, accepted: (turn: string, owner: string) => void) => {
      admitted(['prior-turn']); receipts.push(accepted)
    }) as unknown as CarryOnPorts['send'],
    record: () => false,
  } as unknown as Partial<CarryOnPorts>)
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  const old = (await disk(r.file)).records[0]!
  const oldIncident = String(old['incidentId'])
  const oldMarker = (old['unwritten'] as { id: string; phase: string }[]).find(one => one.phase === 'arrived')!
  available = ['codex', 'codex-2']
  await service.ended('codex', 's1', { ...LIMIT, id: 'another-failure' })
  const moved = (await disk(r.file)).records[0]!
  assert.equal(moved['runtime'], 'codex-2')
  assert.notEqual(moved['incidentId'], oldIncident)
  const newerWatch = moved['watch']
  receipts[0]!('actual-old-continuation', 'owner-claude')
  await service.idle()
  const after = (await disk(r.file)).records[0]!
  const markers = after['unwritten'] as { id: string; anchor?: { kind: string; turnId?: string } }[]
  assert.deepEqual(markers.find(one => one.id === oldMarker.id)?.anchor, { kind: 'turn', turnId: 'actual-old-continuation' })
  assert.deepEqual(after['watch'], newerWatch, 'an old receipt never overwrites the newer incident watch')
  assert.ok(markers.some(one => one.id !== oldMarker.id && one.anchor?.kind === 'continuation'), 'the newer intent remains unresolved')
})

test('an unidentifiable accepted turn leaves the operation visibly uncertain and protected', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let receipt: ((turn: string, owner: string) => void) | undefined
  const service = r.reopen({
    incarnation: () => 'owner-generation-1',
    send: (async (_runtime: string, _session: string, _text: string, _kind: string, _fence: unknown, admitted: (known: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted([]); receipt = accepted }) as unknown as CarryOnPorts['send'],
    record: () => false,
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  receipt!('x'.repeat(301), 'owner-generation-1')
  await service.idle()
  const saved = (await disk(r.file)).records[0]!
  assert.equal(saved['state'], 'asked')
  assert.equal(saved['uncertain'], true)
  assert.equal(saved['nextAt'], null)
  const arrival = (saved['unwritten'] as { phase: string; anchor: { kind: string }; receipt?: { uncertain?: boolean } }[]).find(one => one.phase === 'arrived')!
  assert.equal(arrival.anchor.kind, 'continuation')
  assert.equal(arrival.receipt?.uncertain, true)
  assert.equal(r.calls.filter(call => call.startsWith('send ')).length, 0)
})

test('an ambiguous same-thread close never falls back to creating another conversation', async t => {
  const r = await rig(t)
  let closeAttempts = 0
  const service = r.reopen({ close: async () => { closeAttempts++; throw new Error('close may have taken effect') } })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  const saved = (await disk(r.file)).records[0]!
  assert.equal(closeAttempts, 1)
  assert.equal(saved['state'], 'asked')
  assert.equal(saved['uncertain'], true)
  assert.ok(saved['reservation'])
  assert.equal(r.calls.filter(call => call.startsWith('create ') || call.startsWith('send ')).length, 0)
})

for (const owner of ['chat', 'seat'] as const) test(`a ${owner} model lookup overtaken by the person releases its unused reservation across restart`, async t => {
  const seat = seatPorts()
  const r = await rig(t, { owner, ...(owner === 'seat' ? { seat: seat.ports } : {}) })
  const models = deferred<readonly ModelInfo[]>(), entered = deferred()
  const service = r.reopen({ models: () => { entered.resolve(); return models.promise } })
  t.after(() => service.close())
  const moving = service.ended('codex', 's1', LIMIT)
  await entered.promise
  const before = (await disk(r.file)).records[0]!
  assert.equal((before['reservation'] as { slots: number }).slots, 2, 'two real slots were reserved before lookup')
  const person = service.personSent('codex', 's1')
  models.resolve([])
  await moving; await person
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'cleared')
  assert.equal(after['reservation'], undefined, 'unused reservation must be released')
  assert.deepEqual(r.calls, [])
  assert.deepEqual(seat.log, [])
  service.close()
  const restart = r.reopen(); t.after(() => restart.close())
  await restart.restore()
  const restored = (await disk(r.file)).records[0]!
  assert.equal(restored['state'], 'cleared')
  assert.equal(restored['reservation'], undefined)
  assert.equal(restored['uncertain'], undefined)
  assert.equal(restart.list().length, 0)
})

for (const owner of ['chat', 'seat'] as const) for (const scenario of ['all turns', 'missing original', 'missing accepted'] as const) test(`a ${owner} same-thread switch anchors to the accepted continuation with ${scenario}`, async t => {
  const seat = seatPorts()
  const r = await rig(t, { owner, ...(owner === 'seat' ? { seat: seat.ports } : {}) })
  const present = new Set(scenario === 'missing original' ? ['t2', 't3'] : scenario === 'missing accepted' ? ['t1', 't2'] : ['t1', 't2', 't3'])
  const attempted: string[] = [], written: string[] = []
  const service = r.reopen({
    send: async (_runtime, _id, _text, _kind, _fence, admitted, _seat, accepted) => { admitted?.(scenario === 'missing original' ? ['t2'] : ['t1', 't2']); accepted?.('t3', 'fixture-owner') },
    record: (_runtime, _id, _item, turn) => { attempted.push(turn); if (!present.has(turn)) return false; written.push(turn); return true },
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.idle()
  present.add('t4') // A later unrelated turn never changes the accepted target.
  await service.reachable('codex-2', 's1')
  await service.idle()
  const saved = (await disk(r.file)).records[0]!
  assert.equal((saved['watch'] as { turnId: string }).turnId, 't3', 'watch uses the accepted continuation ID')
  assert.ok(attempted.length > 0 && attempted.every(turn => turn === 't3'), `only the accepted continuation is addressed: ${attempted}`)
  if (scenario === 'missing accepted') {
    assert.deepEqual(written, [], 'a missing accepted turn cannot be replaced with t1, t2, or t4')
    const pending = saved['unwritten'] as { phase: string; anchor: unknown }[]
    assert.deepEqual(pending.find(one => one.phase === 'switched')?.anchor, { kind: 'turn', turnId: 't3' })
  } else assert.deepEqual(written, ['t3'], 'the accepted continuation owns the switched marker')
})

for (const owner of ['chat', 'seat'] as const) for (const timing of ['before', 'after'] as const) test(`a ${owner} queued handoff removed ${timing} settlement drops only its own prospective markers`, async t => {
  const seat = seatPorts({ refuse: { 'codex-2': 'different agent required' } })
  const r = await rig(t, { owner, available: ['codex', 'claude'], ...(owner === 'seat' ? { seat: seat.ports } : {}) })
  const entered = deferred(), release = deferred()
  let removed: (() => void) | undefined, accepted: ((turn: string, owner: string) => void) | undefined
  const service = r.reopen({
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, receipt: typeof accepted, _unconfirmed: unknown, cancellation: typeof removed) => {
      accepted = receipt; removed = cancellation; entered.resolve(); if (timing === 'before') await release.promise
    }) as CarryOnPorts['send'],
    record: () => false,
  })
  t.after(() => { release.resolve(); service.close() })
  const moving = service.ended('codex', 's1', LIMIT)
  await entered.promise
  assert.equal(typeof removed, 'function', 'the queue owns a cancellation receipt')
  if (timing === 'before') { removed!(); release.resolve(); await moving } else { await moving; removed!() }
  await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'asked')
  assert.equal(after['uncertain'], undefined)
  assert.equal(after['unwritten'], undefined)
  assert.equal(after['reservation'], undefined)
  assert.match(String(after['note']), /removed before sending/i)
  assert.ok(after['link'], 'the opened/replaced destination remains recorded')
  const beforeLate = JSON.stringify(after)
  accepted?.('late-turn', 'fixture-owner')
  await service.idle()
  assert.equal(JSON.stringify((await disk(r.file)).records[0]), beforeLate, 'late acceptance cannot resurrect a cancelled intent')
})

test('a stale removal for an older operation cannot change the same incident’s newer move', async t => {
  const r = await rig(t)
  let available = ['codex', 'claude']
  const removed: (() => void)[] = [], uncertain: (() => void)[] = []
  const service = r.reopen({
    runtimes: () => available,
    incarnation: runtime => `owner-${runtime}`,
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, _accepted: unknown, unconfirmed: () => void, cancelled: () => void) => { uncertain.push(unconfirmed); if (cancelled) removed.push(cancelled) }) as CarryOnPorts['send'],
    record: () => false,
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.equal(removed.length, 1)
  uncertain[0]!(); await service.idle()
  const asked = service.list().find(one => one.state === 'asked')!
  assert.ok(asked)
  available = ['codex', 'codex-2']
  await service.decide({ incidentId: asked.incidentId, choice: 'switch', target: 'codex-2' as never, always: false })
  const newer = (await disk(r.file)).records[0]!
  assert.equal(newer['incidentId'], asked.incidentId)
  assert.equal(newer['state'], 'moved')
  const newWatch = newer['watch'], newLink = newer['link'], newReservation = newer['reservation']
  const newMarkers = (newer['unwritten'] as { id: string; receipt?: { operationId: string } }[]).filter(one => one.receipt?.operationId !== (newer['unwritten'] as { receipt?: { operationId: string } }[])[0]?.receipt?.operationId)
  assert.ok(newMarkers.length)
  removed[0]!(); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'moved', 'older receipt cannot reset the new action')
  assert.deepEqual(after['watch'], newWatch)
  assert.deepEqual(after['link'], newLink)
  assert.deepEqual(after['reservation'], newReservation)
  assert.ok(newMarkers.every(marker => (after['unwritten'] as { id: string }[]).some(one => one.id === marker.id)))
})

for (const outcome of ['completed', 'limit'] as const) test(`an accepted continuation that ${outcome === 'limit' ? 'hit a limit' : 'completed'} before its receipt is reconciled by exact turn`, async t => {
  const r = await rig(t, { choice: 'handoff', available: ['codex', 'claude'] })
  let receipt: ((id: string, owner: string) => void) | undefined
  const completed = new Map<string, { id: string; status: string; error?: { code: string; message: string } }>()
  const service = r.reopen({
    incarnation: () => 'same-owner',
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, admitted: (turns: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted(['brief']); receipt = accepted }) as CarryOnPorts['send'],
    completedTurn: (_runtime: string, _id: string, turn: string, owner: string) => owner === 'same-owner' ? { kind: 'available', turn: completed.get(turn) } : { kind: 'unavailable' },
    record: () => false,
  } as Partial<CarryOnPorts>)
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  const incident = (await disk(r.file)).records[0]!
  const finished = outcome === 'limit' ? { ...LIMIT, id: 'actual-continuation' } : { id: 'actual-continuation', status: 'completed' }
  completed.set(finished.id, finished)
  await service.ended('claude', 'new-1', finished)
  assert.deepEqual((await disk(r.file)).records[0]!['watch'], { runtime: 'claude', sessionId: 'new-1', pending: true })
  receipt!('actual-continuation', 'same-owner')
  await until(() => {
    const record = (JSON.parse(readFileSync(r.file, 'utf8')) as { records: { state: string; watch?: unknown }[] }).records[0]
    return outcome === 'limit' ? record?.state === 'stopped' : record?.watch === undefined
  }, 'the exact accepted completion is reconciled')
  await service.idle()
  const after = (await disk(r.file)).records[0]!
  if (outcome === 'limit') {
    assert.equal(after['state'], 'stopped')
    assert.equal(after['incidentId'], incident['incidentId'])
    assert.equal(after['turnId'], 'actual-continuation')
  } else assert.equal(after['watch'], undefined)
})

test('equal turn IDs on different conversations do not hide an accepted continuation limit', async t => {
  const r = await rig(t, { choice: 'handoff', available: ['codex', 'claude'] })
  const service = r.reopen({ send: async (_runtime, _id, _text, _kind, _fence, admitted, _seat, accepted) => { admitted?.([]); accepted?.('t1', 'fixture-owner') }, record: () => false })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT); await service.idle()
  const before = (await disk(r.file)).records[0]!
  assert.equal((before['watch'] as { turnId: string }).turnId, 't1')
  await service.ended('claude', 'new-1', LIMIT); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['incidentId'], before['incidentId'])
  assert.equal(after['runtime'], 'claude')
  assert.equal(after['state'], 'stopped')
})

test('a stale unconfirmed receipt for an older operation cannot change the same incident’s newer move', async t => {
  const r = await rig(t)
  let available = ['codex', 'claude']
  const removed: (() => void)[] = [], uncertain: (() => void)[] = []
  const service = r.reopen({
    runtimes: () => available,
    incarnation: runtime => `owner-${runtime}`,
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, _accepted: unknown, unconfirmed: () => void, cancelled: () => void) => { uncertain.push(unconfirmed); if (cancelled) removed.push(cancelled) }) as CarryOnPorts['send'],
    record: () => false,
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.equal(removed.length, 1)
  uncertain[0]!(); await service.idle()
  const asked = service.list().find(one => one.state === 'asked')!
  assert.ok(asked)
  available = ['codex', 'codex-2']
  await service.decide({ incidentId: asked.incidentId, choice: 'switch', target: 'codex-2' as never, always: false })
  const newer = (await disk(r.file)).records[0]!
  assert.equal(newer['incidentId'], asked.incidentId)
  assert.equal(newer['state'], 'moved')
  const newWatch = newer['watch'], newLink = newer['link'], newReservation = newer['reservation']
  const newMarkers = (newer['unwritten'] as { id: string; receipt?: { operationId: string } }[]).filter(one => one.receipt?.operationId !== (newer['unwritten'] as { receipt?: { operationId: string } }[])[0]?.receipt?.operationId)
  assert.ok(newMarkers.length)
  uncertain[0]!(); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'moved', 'older receipt cannot reset the new action')
  assert.deepEqual(after['watch'], newWatch)
  assert.deepEqual(after['link'], newLink)
  assert.deepEqual(after['reservation'], newReservation)
  assert.ok(newMarkers.every(marker => (after['unwritten'] as { id: string }[]).some(one => one.id === marker.id)))
})


test('a stale invalid accepted receipt for an older operation cannot change the same incident’s newer move', async t => {
  const r = await rig(t)
  let available = ['codex', 'claude']
  const removed: (() => void)[] = [], uncertain: (() => void)[] = [], accepted: ((turn: string, owner: string) => void)[] = []
  const service = r.reopen({
    runtimes: () => available,
    incarnation: runtime => `owner-${runtime}`,
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, receipt: (turn: string, owner: string) => void, unconfirmed: () => void, cancelled: () => void) => { accepted.push(receipt); uncertain.push(unconfirmed); if (cancelled) removed.push(cancelled) }) as CarryOnPorts['send'],
    record: () => false,
  })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.equal(removed.length, 1)
  uncertain[0]!(); await service.idle()
  const asked = service.list().find(one => one.state === 'asked')!
  assert.ok(asked)
  available = ['codex', 'codex-2']
  await service.decide({ incidentId: asked.incidentId, choice: 'switch', target: 'codex-2' as never, always: false })
  const newer = (await disk(r.file)).records[0]!
  assert.equal(newer['incidentId'], asked.incidentId)
  assert.equal(newer['state'], 'moved')
  const newWatch = newer['watch'], newLink = newer['link'], newReservation = newer['reservation']
  const newMarkers = (newer['unwritten'] as { id: string; receipt?: { operationId: string } }[]).filter(one => one.receipt?.operationId !== (newer['unwritten'] as { receipt?: { operationId: string } }[])[0]?.receipt?.operationId)
  assert.ok(newMarkers.length)
  accepted[0]!('x'.repeat(301), 'owner-claude'); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'moved', 'older receipt cannot reset the new action')
  assert.deepEqual(after['watch'], newWatch)
  assert.deepEqual(after['link'], newLink)
  assert.deepEqual(after['reservation'], newReservation)
  assert.ok(newMarkers.every(marker => (after['unwritten'] as { id: string }[]).some(one => one.id === marker.id)))
})



test('an unrelated earlier completion cannot satisfy the accepted continuation watch', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let receipt: ((id: string, owner: string) => void) | undefined
  const looked: string[] = []
  const service = r.reopen({ incarnation: () => 'owner',
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, admitted: (turns: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted(['earlier']); receipt = accepted }) as CarryOnPorts['send'],
    completedTurn: (_runtime: string, _id: string, turn: string) => { looked.push(turn); return { kind: 'available', ...(turn === 'unrelated' ? { turn: { id: 'unrelated', status: 'failed', error: { code: 'credits' } } } : {}) } },
    record: () => false,
  } as Partial<CarryOnPorts>)
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  await service.ended('claude', 'new-1', { ...LIMIT, id: 'unrelated' })
  receipt!('actual', 'owner'); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.deepEqual(looked, ['actual'])
  assert.equal(after['state'], 'moved')
  assert.equal((after['watch'] as { turnId: string }).turnId, 'actual')
})

test('a changed live incarnation during reconciliation cannot trigger recovery on a stale completion', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let owner = 'owner-one', receipt: ((id: string, owner: string) => void) | undefined
  const entered = deferred(), release = deferred<{ reached: boolean; blocked: boolean; resetsAt: null }>()
  const service = r.reopen({ incarnation: () => owner,
    meter: async runtime => runtime === 'claude' ? (entered.resolve(), release.promise) : { reached: true, blocked: true, resetsAt: null },
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, admitted: (turns: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted([]); receipt = accepted }) as CarryOnPorts['send'],
    completedTurn: () => ({ kind: 'available', turn: { ...LIMIT, id: 'actual' } }), record: () => false,
  } as Partial<CarryOnPorts>)
  t.after(() => { release.resolve({ reached: true, blocked: true, resetsAt: null }); service.close() })
  await service.ended('codex', 's1', LIMIT)
  receipt!('actual', 'owner-one'); await entered.promise
  owner = 'owner-two'; release.resolve({ reached: true, blocked: true, resetsAt: null }); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'moved')
  assert.equal((after['watch'] as { turnId: string }).turnId, 'actual')
  assert.equal(after['runtime'], 'codex')
})

test('an unavailable exact completion lookup preserves an uncertain question', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let receipt: ((id: string, owner: string) => void) | undefined
  const service = r.reopen({ incarnation: () => 'owner',
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, admitted: (turns: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted([]); receipt = accepted }) as CarryOnPorts['send'],
    completedTurn: () => ({ kind: 'unavailable' }), record: () => false,
  } as Partial<CarryOnPorts>)
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  receipt!('actual', 'owner'); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'asked'); assert.equal(after['uncertain'], true)
  assert.equal(after['nextAt'], null); assert.ok(after['unwritten'])
})

test('cancelling a queued handoff preserves earlier pending markers and the opened destination', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  const ledger = new CarryOnIncidents({ file: r.file })
  const old: CarryOnRecord = { incidentId: 'prior', runtime: 'codex', sessionId: 's1', owner: 'chat', state: 'stopped', cause: 'credits',
    turnId: 'older-turn', agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null, openedAt: 1, lastAt: 1, tried: [], hops: 0, alwaysScope: 'desk',
    unwritten: [{ id: 'older-protected', runtime: 'codex', sessionId: 's1', phase: 'stopped' }] }
  await ledger.serial(() => ledger.put(old))
  let removed: (() => void) | undefined
  const service = r.reopen({ send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, _accepted: unknown, _unconfirmed: unknown, cancellation: typeof removed) => { removed = cancellation }) as CarryOnPorts['send'], record: () => false })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.ok(removed)
  removed(); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.deepEqual(after['unwritten'], old.unwritten)
  assert.equal(after['state'], 'asked')
  assert.deepEqual(after['link'], { runtime: 'claude', sessionId: 'new-1' })
})

test('shutdown drains a queue-cancellation ledger write that already started', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let removed: (() => void) | undefined
  const service = r.reopen({ send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, _accepted: unknown, _unconfirmed: unknown, cancellation: typeof removed) => { removed = cancellation }) as CarryOnPorts['send'], record: () => false })
  await service.ended('codex', 's1', LIMIT)
  assert.ok(removed)
  const entered = deferred(), release = deferred()
  const rename = fsPromises.rename
  const mock = t.mock.method(fsPromises, 'rename', async (...args: Parameters<typeof rename>) => {
    if (String(args[1]) === r.file) { entered.resolve(); await release.promise }
    return rename(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { release.resolve(); mock.mock.restore(); syncBuiltinESMExports() })
  removed(); await entered.promise
  service.close()
  let drained = false
  const idle = service.storageIdle().then(() => { drained = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(drained, false, 'shutdown waits for the already started ledger write')
  release.resolve(); await idle
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['unwritten'], undefined)
  assert.equal(after['state'], 'asked')
})

test('an older queue removal cannot clear uncertainty from a newer reserved action', async t => {
  const r = await rig(t)
  let available = ['codex', 'claude'], sends = 0
  let removed: (() => void) | undefined, uncertain: (() => void) | undefined
  const service = r.reopen({ runtimes: () => available, incarnation: runtime => `owner-${runtime}`,
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, _admitted: unknown, _seat: unknown, _accepted: unknown, unconfirmed: () => void, cancelled: () => void) => {
      sends++; if (sends === 1) { uncertain = unconfirmed; removed = cancelled; return }
      throw new Error('newer action outcome unknown')
    }) as CarryOnPorts['send'], record: () => false })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT)
  assert.ok(removed && uncertain)
  uncertain(); await service.idle()
  const question = service.list().find(one => one.state === 'asked')!
  available = ['codex', 'codex-2']
  await service.decide({ incidentId: question.incidentId, choice: 'switch', target: 'codex-2' as never, always: false })
  const newer = (await disk(r.file)).records[0]!
  assert.equal(newer['uncertain'], true)
  assert.ok(newer['reservation'])
  const witness = { reservation: newer['reservation'], watch: newer['watch'], note: newer['note'], state: newer['state'], uncertain: newer['uncertain'] }
  removed(); await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.deepEqual({ reservation: after['reservation'], watch: after['watch'], note: after['note'], state: after['state'], uncertain: after['uncertain'] }, witness)
})

test('a continuation rolled back during the meter read cannot trigger recovery from the old completion', async t => {
  const r = await rig(t, { available: ['codex', 'claude'] })
  let receipt: ((id: string, owner: string) => void) | undefined, present = true
  const entered = deferred(), release = deferred<{ reached: boolean; blocked: boolean; resetsAt: null }>()
  const service = r.reopen({ incarnation: () => 'owner',
    meter: async runtime => runtime === 'claude' ? (entered.resolve(), release.promise) : { reached: true, blocked: true, resetsAt: null },
    send: (async (_runtime: string, _id: string, _text: string, _kind: string, _fence: unknown, admitted: (turns: readonly string[]) => void, _seat: unknown, accepted: typeof receipt) => { admitted([]); receipt = accepted }) as CarryOnPorts['send'],
    completedTurn: () => present ? { kind: 'available', turn: { ...LIMIT, id: 'actual' } } : { kind: 'available' }, record: () => false,
  } as Partial<CarryOnPorts>)
  t.after(() => { release.resolve({ reached: true, blocked: true, resetsAt: null }); service.close() })
  await service.ended('codex', 's1', LIMIT)
  receipt!('actual', 'owner'); await entered.promise
  present = false
  release.resolve({ reached: true, blocked: true, resetsAt: null }); await release.promise; await service.idle()
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'asked')
  assert.equal(after['uncertain'], true)
  assert.equal(after['runtime'], 'codex', 'the old completion cannot move the incident to the destination')
})

for (const boundary of ['the answer', 'seat facts', 'sending write', 'pre-effect refusal'] as const) test(`a person during ${boundary} prevents a Seat replacement effect`, async t => {
  const entered = deferred(), release = deferred(), seat = seatPorts()
  let facts = 0, replacements = 0
  const originalOf = seat.ports.of
  const ports: CarryOnSeatPorts = {
    ...seat.ports,
    of: async (...args) => { facts++; if (boundary === 'the answer' && facts === 3 || boundary === 'seat facts' && facts === 5) { entered.resolve(); await release.promise } return originalOf(...args) },
    replace: async () => { replacements++; if (boundary === 'pre-effect refusal' && replacements === 1) { entered.resolve(); await release.promise; return { refused: 'no effect', beforeEffect: true } } return { runtime: 'codex-2', sessionId: 's1' } },
  }
  const r = await rig(t, { owner: 'seat', seat: ports })
  const service = r.reopen(); t.after(() => { release.resolve(); service.close() })
  const put = CarryOnIncidents.prototype.put
  if (boundary === 'sending write') t.mock.method(CarryOnIncidents.prototype, 'put', async function (this: CarryOnIncidents, record: CarryOnRecord, ...args: Parameters<CarryOnIncidents['put']> extends [CarryOnRecord, ...infer Rest] ? Rest : never) {
    await put.call(this, record, ...args)
    if (record.state === 'sending') { entered.resolve(); await release.promise }
  })
  const moving = service.ended('codex', 's1', LIMIT)
  await entered.promise
  const person = service.personSent('codex', 's1')
  release.resolve(); await moving; await person
  assert.equal(replacements, boundary === 'pre-effect refusal' ? 1 : 0, 'no unapproved replacement follows the person')
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'cleared'); assert.equal(after['reservation'], undefined)
})

for (const owner of ['chat', 'seat'] as const) for (const protection of ['uncertain', 'watch', 'live state'] as const) test(`a ${owner} same-thread move refuses an unrelated destination protected by ${protection} before effects`, async t => {
  const seat = seatPorts()
  const r = await rig(t, { owner, ...(owner === 'seat' ? { seat: seat.ports } : {}) })
  const ledger = new CarryOnIncidents({ file: r.file })
  const destination: CarryOnRecord = {
    incidentId: 'other-incident', runtime: 'codex-2', sessionId: 's1', owner: 'chat', state: protection === 'live state' ? 'asked' : 'moved',
    cause: 'credits', turnId: 'older-turn', agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null,
    openedAt: 1, lastAt: 1, tried: [], hops: 0, alwaysScope: 'desk',
    ...(protection === 'uncertain' ? { uncertain: true as const } : {}),
    ...(protection === 'watch' ? { watch: { runtime: 'codex-2', sessionId: 's1', turnId: 'accepted-old' } } : {}),
  }
  await ledger.serial(() => ledger.put(destination))
  const notices: string[] = []
  const service = r.reopen({ capacityNotice: (_runtime, _id, reason) => { notices.push(reason) } })
  t.after(() => service.close())
  await service.ended('codex', 's1', LIMIT); await service.idle()
  assert.deepEqual(seat.log, [], 'no Seat replacement follows a protected collision')
  assert.deepEqual(r.calls, [], 'no source close, target resume, create or send follows a protected collision')
  const records = (await disk(r.file)).records
  assert.deepEqual(records.find(one => one['incidentId'] === destination.incidentId), destination, 'unrelated destination history is preserved')
  const source = records.find(one => one['runtime'] === 'codex' && one['sessionId'] === 's1')!
  assert.equal(source['state'], 'asked')
  assert.equal(source['reservation'], undefined, 'the unused action reservation is released')
  assert.match(String(source['note']), /destination has protected carry-on history/i)
  assert.ok(notices.length > 0, 'the refusal is visible')
})

test('a person who sends while an automatic stop reserves capacity prevents the stopped marker', async t => {
  const r = await rig(t, { choice: 'stop' })
  const entered = deferred(), release = deferred()
  const reserve = CarryOnIncidents.prototype.reserve
  t.mock.method(CarryOnIncidents.prototype, 'reserve', async function (this: CarryOnIncidents, record: CarryOnRecord, slots: 1 | 2, action: 'move' | 'retry' | 'stop' | 'wait') {
    const reserved = await reserve.call(this, record, slots, action)
    if (action === 'stop') { entered.resolve(); await release.promise }
    return reserved
  })
  const service = r.reopen(); t.after(() => { release.resolve(); service.close() })
  const ending = service.ended('codex', 's1', LIMIT)
  await entered.promise
  const held = (await disk(r.file)).records[0]!
  assert.equal((held['reservation'] as { action: string; slots: number }).action, 'stop')
  assert.equal((held['reservation'] as { action: string; slots: number }).slots, 1, 'the actual reservation was durable')
  const person = service.personSent('codex', 's1')
  release.resolve(); await ending; await person; await service.idle()
  assert.deepEqual(r.marks, [], 'the old stop must not write a marker after the person wins')
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'cleared')
  assert.equal(after['reservation'], undefined)
  assert.equal(after['unwritten'], undefined)
})

for (const owner of ['chat', 'seat'] as const) test(`a ${owner} same-thread move may replace unrelated unprotected destination history`, async t => {
  const seat = seatPorts()
  const r = await rig(t, { owner, ...(owner === 'seat' ? { seat: seat.ports } : {}) })
  const ledger = new CarryOnIncidents({ file: r.file })
  await ledger.serial(() => ledger.put({ incidentId: 'old-unprotected', runtime: 'codex-2', sessionId: 's1', owner: 'chat', state: 'stopped',
    cause: 'credits', turnId: 'old', agent: 'codex', from: { name: 'Codex' }, resetsAt: null, nextAt: null,
    openedAt: 1, lastAt: 1, tried: [], hops: 0, alwaysScope: 'desk' }))
  await r.service.ended('codex', 's1', LIMIT); await r.service.idle()
  assert.ok(r.calls.some(call => call.startsWith('send codex-2 s1')), 'the normal continuation is sent')
  if (owner === 'seat') assert.ok(seat.log.some(call => call.startsWith('replace ')), 'the normal Seat replacement occurs')
  const current = (await disk(r.file)).records.find(one => one['runtime'] === 'codex-2' && one['sessionId'] === 's1')!
  assert.notEqual(current['incidentId'], 'old-unprotected')
})

test('a person who sends while an automatic wait reserves capacity prevents the waiting marker and timer', async t => {
  const r = await rig(t, { choice: 'wait', resetsAt: 1_000_000_000 + HOUR })
  const entered = deferred(), release = deferred()
  const reserve = CarryOnIncidents.prototype.reserve
  t.mock.method(CarryOnIncidents.prototype, 'reserve', async function (this: CarryOnIncidents, record: CarryOnRecord, slots: 1 | 2, action: 'move' | 'retry' | 'stop' | 'wait') {
    const reserved = await reserve.call(this, record, slots, action)
    if (action === 'wait') { entered.resolve(); await release.promise }
    return reserved
  })
  const service = r.reopen(); t.after(() => { release.resolve(); service.close() })
  const ending = service.ended('codex', 's1', LIMIT)
  await entered.promise
  const held = (await disk(r.file)).records[0]!
  assert.equal((held['reservation'] as { action: string; slots: number }).action, 'wait')
  assert.equal((held['reservation'] as { action: string; slots: number }).slots, 1, 'the actual reservation was durable')
  const person = service.personSent('codex', 's1')
  release.resolve(); await ending; await person; await service.idle()
  assert.deepEqual(r.marks, [], 'the old wait must not write a marker after the person wins')
  assert.equal(r.timers.filter(timer => !timer.cancelled).length, 0, 'no retry timer is armed')
  const after = (await disk(r.file)).records[0]!
  assert.equal(after['state'], 'cleared')
  assert.equal(after['reservation'], undefined)
  assert.equal(after['unwritten'], undefined)
})

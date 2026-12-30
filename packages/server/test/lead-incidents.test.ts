import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { initialLeadState, reduceLeadBudget } from '@harnessdesk/lead'
import { turnId, type RateLimits, type Turn } from '@harnessdesk/protocol'
import { onFileSetAside } from '../src/home-file.js'
import { WHO, told, type Who } from './fixtures/who-ran-out.js'

/** What was put aside of this file, oldest first. */
const putAside = async (file: string): Promise<string[]> => Promise.all((await readdir(dirname(file))).filter(name => name.startsWith(`${basename(file)}.damaged-`)).sort()
  .map(name => readFile(join(dirname(file), name), 'utf8')))
type Told = readonly [id: string, status: Turn['status'], code?: string]
const rig = async (t: TestContext) => {
  const { LeadChatIncidents } = await import('../src/lead/' + 'incidents.js')
  const home = await mkdtemp('/tmp/hd-incidents-'), file = join(home, 'incidents.json')
  let signedIn: Who = null
  let now = 1000, held = false, allowed = true, busy = false, personRevision = 0, alone = true
  let entered!: () => void
  const retryEntered = new Promise<void>(resolve => { entered = resolve })
  let retryHook: (() => Promise<void | 'not-started' | 'busy'>) | undefined, retryCurrent: (() => boolean) | undefined
  const problems: string[] = []
  let turns: readonly Turn[] = []
  const scheduled = new Map<() => void, number>(), retries: string[] = [], wakes: any[] = []
  const state = { ...initialLeadState(), policy: { version: 1, revision: 7, mode: 'manage', rules: [{ id: 'deny-publish', effect: 'deny', method: 'git/*' }] }, workerApprovals: [{ id: 'saved-rule', contractDigest: 'a'.repeat(64), goalStartedSeq: 1, key: { kind: 'tool', tool: 'read' }, target: 'Read files', count: 4 }], budget: reduceLeadBudget(null, { version: 1, type: 'initialize', logicalGoalId: 'fixture', now,
    freshnessMs: 60_000, caps: { usdMicros: 10000, rounds: 3 } }) }
  const before = JSON.stringify(state)
  const ports = { file, project: 'fixture-project', now: () => now, personRevision: () => personRevision,
    schedule: (run: () => void, delay: number) => { scheduled.set(run, now + delay); return () => { scheduled.delete(run) } },
    problem: (reason: string) => { problems.push(reason) }, signedInAs: async () => signedIn, turns: () => turns, mayContinue: async () => alone, busy: () => busy, allowed: async () => allowed, held: () => held, retry: async (id: string, current: () => boolean, started: () => void) => { retryCurrent = current; retries.push(id); entered(); const result = await retryHook?.(); if (result !== 'not-started' && result !== 'busy' && current()) started(); return result },
    publish: async (incident: any) => { wakes.push(incident) } }
  let service = new LeadChatIncidents(ports)
  t.after(async () => { service.close(); await service.idle(); await rm(home, { recursive: true, force: true }) })
  return { retryEntered, answer: () => ++personRevision, get service() { return service }, retries, wakes, scheduled, state, before, file,
    problems, hold: (value: boolean) => { held = value }, stayAsleep: () => { alone = false }, revoke: () => { allowed = false }, allow: () => { allowed = true }, setBusy: (value: boolean) => { busy = value },
    elapse: (ms: number) => { now += ms },
    signIn: (who: Who) => { signedIn = who },
    /** What the chat's own turns say, told apart from what the record heard. */
    has: (...all: readonly Told[]) => {
      turns = all.map(([id, status, code]) => ({ id: turnId(id), items: [], status, ...(code ? { error: { message: code, code: code as never } } : {}) }))
    },
    currentRetry: () => retryCurrent?.(),
    onRetry: (hook: () => Promise<void | 'not-started' | 'busy'>) => { retryHook = hook },
    restart: async () => { service.close(); service = new LeadChatIncidents(ports); await service.restore() },
    advance: async (ms: number) => { now += ms; for (const [run, at] of [...scheduled]) if (at <= now) { scheduled.delete(run); run() }; await service.idle() },
  }
}

test('quota waits on the named provider window, retries twice, then asks; waiting costs no allowance', async t => {
  const r = await rig(t)
  const limits = { reached: 'weekly', windows: [{ label: 'Weekly', usedPercent: 100, windowMinutes: 10080, resetsAt: 5000 }] }
  await r.service.ended('fixture:chat', 'turn-1', { code: 'rateLimit', message: 'Quota for dev@example.com at /tmp/private/file' }, limits)
  assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset')
  assert.equal(r.service.get('fixture:chat')?.resetsAt, 5000)
  await r.advance(3999)
  assert.deepEqual(r.retries, []); assert.equal(r.wakes.length, 0)
  assert.equal(JSON.stringify(r.state), r.before, 'no reserve, charge, round, policy or approval write during wait')
  await r.advance(2000)
  assert.deepEqual(r.retries, ['fixture:chat'])
  await r.service.ended('fixture:chat', 'turn-2', { code: 'rateLimit', message: 'Quota' }, limits)
  await r.advance(299_999)
  assert.equal(r.retries.length, 1, 'stale reset uses five-minute backoff')
  await r.advance(1)
  assert.equal(r.retries.length, 2)
  await r.service.ended('fixture:chat', 'turn-3', { code: 'rateLimit', message: 'Quota' }, limits)
  assert.equal(r.wakes.length, 1); assert.equal(r.wakes[0]!.attempts, 2)
  await r.service.ended('fixture:chat', 'turn-3', { code: 'rateLimit', message: 'Quota' }, limits)
  assert.equal(r.wakes.length, 1, 'duplicate completion is not another incident')
  await r.service.ended('fixture:chat', 'turn-4', null)
  assert.equal(r.service.get('fixture:chat')?.state, 'cleared')
  assert.equal(JSON.stringify(r.state), r.before)
})

test('the reset waited for is the limit an agent names by its id, or the spent one when it only says that a limit was reached', async t => {
  const lane = (id: string, usedPercent: number, resetsAt: number, scope?: string) => ({ id, label: `The ${id} limit`, usedPercent, windowMinutes: null, resetsAt, ...(scope ? { scope } : {}) })
  const resetOf = async (limits: RateLimits) => {
    const r = await rig(t)
    await r.service.ended('fixture:chat', 'one', { code: 'rateLimit', message: 'Quota' }, limits)
    return r.service.get('fixture:chat')?.resetsAt
  }
  assert.equal(await resetOf({ reached: 'five-hour', lanes: [lane('five-hour', 100, 5000), lane('week', 60, 90_000)] }), 5000)
  assert.equal(await resetOf({ reached: 'rate_limit_reached', lanes: [lane('five-hour', 100, 5000), lane('week', 60, 90_000)] }), 5000)
  assert.equal(await resetOf({ reached: 'five-hour', lanes: [lane('five-hour', 100, 5000), lane('week', 100, 90_000)] }), 90_000, 'the last of two spent limits holds the account')
  assert.equal(await resetOf({ reached: 'large', lanes: [lane('week', 60, 90_000), lane('large', 100, 7000, 'Large')] }), 7000, 'one model is out: its own limit stopped the turn')
  assert.equal(await resetOf({ reached: null, lanes: [lane('week', 60, 90_000)] }), null, 'nothing is out, so there is no reset to wait for')
  assert.equal(await resetOf({ reached: 'old', lanes: [lane('week', 60, 90_000), { ...lane('old', 100, 7000, 'Old'), inactive: true }] }), null, 'the limit of a model nobody uses stops nothing')
  assert.equal(await resetOf({ reached: 'five-hour', lanes: [{ ...lane('five-hour', 100, 0), resetsAt: null }, lane('week', 100, 90_000)] }), null, 'one of two that gives no time leaves none to wait for')
  assert.equal(await resetOf({ reached: 'spend_limit_reached', lanes: [lane('week', 100, 90_000)] }), null, 'a window does not say when the money is back')
})

test('an agent not switched on to work alone is not sent on when its allowance is back: the person is asked', async t => {
  const r = await rig(t)
  r.stayAsleep()
  const limits = { reached: 'weekly', windows: [{ label: 'Weekly', usedPercent: 100, windowMinutes: 10080, resetsAt: 5000 }] }
  await r.service.ended('fixture:chat', 'turn-1', { code: 'rateLimit', message: 'Quota' }, limits)
  assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset', 'nobody is asked before there is something to decide')
  await r.advance(5999)
  assert.deepEqual(r.retries, [])
  assert.equal(r.service.get('fixture:chat')?.state, 'asked')
  assert.equal(r.wakes.length, 1); assert.equal(r.wakes[0]!.attempts, 0, 'it was never tried')
  r.answer()
  assert.ok(await r.service.beginRetry('fixture:chat'), 'their own go-ahead still sends it on')
})

test('restart mid-wait and overdue restart claim exactly one retry', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline', retrying: false })
  await r.advance(30_000); await r.restart(); await r.advance(29_999)
  assert.equal(r.retries.length, 0)
  await r.advance(1); assert.equal(r.retries.length, 1)
  await r.restart(); await r.advance(600_000)
  assert.equal(r.retries.length, 1, 'an already claimed retry cannot replay after restart')
  assert.equal(r.wakes.at(-1)?.state, 'asked', 'uncertain in-flight recovery asks instead of replaying')
})

for (const code of ['credits', 'auth', 'versionGate', 'sandboxDenied', 'unknown'] as const) test(`${code} asks immediately without retry and scrubs persisted errors`, async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code, message: 'dev@example.com /tmp/private/file token=secret ' + 'x'.repeat(1000) })
  assert.equal(r.wakes.length, 1); assert.equal(r.scheduled.size, 0)
  assert.equal(r.service.get('fixture:chat')?.state, 'asked')
  const disk = await readFile(r.file, 'utf8')
  assert.doesNotMatch(disk, /dev@example.com|private\/file|token=secret/)
  assert.ok(r.service.get('fixture:chat')!.lastError!.message.length <= 300)
})

test('person hold or scope withdrawal creates no incident, retries or wakes; cancellation stops existing waits', async t => {
  const r = await rig(t); r.revoke()
  await r.service.ended('fixture:held', 'one', { code: 'credits', message: 'No credit' })
  assert.equal(r.service.get('fixture:held'), undefined); assert.equal(r.wakes.length, 0)
  const s = await rig(t)
  await s.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  s.service.cancel(); await s.service.idle(); await s.advance(600_000)
  assert.equal(s.retries.length, 0); assert.equal(s.wakes.length, 0)
  assert.equal(s.service.get('fixture:chat')?.state, 'stopped')
})

test('a move is durable and cannot move an incident twice; the new chat starts fresh', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:old', 'one', { code: 'credits', message: 'No credit' })
  await r.service.moved('fixture:old', 'other:new')
  assert.equal(r.service.get('fixture:old')?.movedTo, 'other:new')
  await assert.rejects(r.service.moved('fixture:old', 'third:duplicate'), /moved|incident/i)
  await r.service.ended('other:new', 'one', { code: 'credits', message: 'No credit' })
  assert.equal(r.service.get('other:new')?.attempts, 0)
  assert.equal(JSON.stringify(r.state), r.before)
})

test('every new failed turn republishes an asked incident, including identical failures', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  await r.service.ended('fixture:chat', 'two', { code: 'auth', message: 'Sign in' })
  assert.equal(r.wakes.length, 2)
  await r.advance(1000)
  await r.service.ended('fixture:chat', 'three', { code: 'auth', message: 'Sign in' })
  assert.equal(r.wakes.length, 3)
  await r.service.ended('fixture:chat', 'three', { code: 'auth', message: 'Sign in' })
  assert.equal(r.wakes.length, 3)
})


test('an in-flight ordinary send never holds the incident writer needed by Stop', async t => {
  const r = await rig(t)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  r.onRetry(() => held)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  const advance = r.advance(60_000)
  try {
    await r.retryEntered
    const order: string[] = []
    const stopped = r.service.stop('fixture:chat').then(() => { order.push('stopped') })
    await stopped
    assert.deepEqual(order, ['stopped'], 'Stop settles before release()')
  } finally { release(); await advance }
})

test('missing or unmatched reset windows use one minute then five minutes and adapter retries stay owned by the adapter', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'adapter', { code: 'network', message: 'Recovering', retrying: true })
  assert.equal(r.service.get('fixture:chat'), undefined)
  await r.service.ended('fixture:chat', 'one', { code: 'rateLimit', message: 'Quota' }, { reached: 'weekly', windows: [{ label: 'Daily', usedPercent: 40, windowMinutes: 1440, resetsAt: 3000 }] })
  assert.equal(r.service.get('fixture:chat')?.resetsAt, null, 'a window with room says nothing about when the account is back')
  await r.advance(59_999); assert.equal(r.retries.length, 0)
  await r.advance(1); assert.equal(r.retries.length, 1)
  await r.service.ended('fixture:chat', 'two', { code: 'interrupted', message: 'Connection interrupted', retrying: false })
  await r.advance(299_999); assert.equal(r.retries.length, 1)
  await r.advance(1); assert.equal(r.retries.length, 2)
})

test('incident storage and timers stay within the tracked-chat bound', async t => {
  const r = await rig(t)
  for (let i = 0; i < 65; i++) await r.service.ended(`fixture:chat-${i}`, 'one', { code: 'network', message: 'Offline' })
  assert.equal(r.service.get('fixture:chat-0'), undefined)
  assert.equal(JSON.parse(await readFile(r.file, 'utf8')).records.length, 64)
  assert.equal(r.scheduled.size, 64)
})


test('successful work after Stop clears the incident, and a later failure begins fresh', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  await r.service.stop('fixture:chat')
  await r.service.ended('fixture:chat', 'two', null)
  assert.equal(r.service.get('fixture:chat')?.state, 'cleared')
  await r.service.ended('fixture:chat', 'three', { code: 'network', message: 'Offline' })
  assert.equal(r.service.get('fixture:chat')?.attempts, 0)
  assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset')
  assert.equal(JSON.stringify(r.state), r.before, 'policy, caps and nonempty saved approvals are unchanged through all transitions')
})


test('simultaneously overdue chats serialize their ordinary sends without locking incident Stop', async t => {
  const r = await rig(t)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let first = true
  r.onRetry(async () => { if (first) { first = false; await held } })
  for (const id of ['fixture:first', 'fixture:second']) await r.service.ended(id, 'one', { code: 'network', message: 'Offline' })
  const advanced = r.advance(60_000)
  try {
    await r.retryEntered
    assert.equal(r.retries.length, 1, 'only one ordinary mutation is admitted at once')
    await r.service.stop('fixture:first')
  } finally { release(); await advanced }
  assert.equal(r.retries.length, 2)
})


test('a retry accepted into the ordinary queue retains its synchronous Stop fence', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  await r.advance(60_000)
  assert.equal(r.currentRetry(), true, 'accepted queued delivery keeps its claim')
  const stopping = r.service.stop('fixture:chat')
  assert.equal(r.currentRetry(), false, 'Stop revokes even before the durable write yields')
  await stopping
})

for (const content of ['{private truncated', JSON.stringify({ version: 99, project: 'fixture-project', records: [] })]) test('invalid incident files recover empty, log no content and allow future wakes', async t => {
  const r = await rig(t)
  await writeFile(r.file, content)
  await r.service.restore()
  await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  assert.equal(r.wakes.length, 1)
  assert.equal(r.problems.length, 1)
  assert.doesNotMatch(r.problems.join(''), /private|99/)
  assert.equal(JSON.parse(await readFile(r.file, 'utf8')).records.length, 1)
  assert.deepEqual(await putAside(r.file), [content], 'and what could not be read is kept beside the new file')
  await r.service.ended('fixture:chat', 'two', { code: 'credits', message: 'No credit' })
  assert.equal((await putAside(r.file)).length, 1, 'once')
})

test('an incident file that may not be read is kept as well, and stays in its place until there is a new one', async t => {
  const r = await rig(t), content = JSON.stringify({ version: 1, project: 'fixture-project', records: [] })
  await writeFile(r.file, content); await chmod(r.file, 0o000)
  await r.service.restore()
  assert.deepEqual((await readdir(dirname(r.file))), [basename(r.file)], 'reading it moves nothing')
  const inPlace: boolean[] = []
  t.after(onFileSetAside(dirname(r.file), one => { inPlace.push(existsSync(one.file)) }))
  await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  assert.equal(r.wakes.length, 1)
  assert.deepEqual(inPlace, [true], 'there is never a moment without a file')
  const [kept] = (await readdir(dirname(r.file))).filter(name => name.includes('.damaged-'))
  await chmod(join(dirname(r.file), kept!), 0o600)
  assert.deepEqual(await putAside(r.file), [content])
})

test('loading salvages valid records individually and bounds an oversized record list', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:good', 'one', { code: 'credits', message: 'No credit' })
  const disk = JSON.parse(await readFile(r.file, 'utf8')), good = disk.records[0]
  disk.records = [good, { ...good, chatId: 'fixture:bad', lastError: { code: 'future-code', message: 'private' } }]
  await writeFile(r.file, JSON.stringify(disk)); await r.restart()
  assert.equal(r.service.get('fixture:good')?.state, 'asked')
  assert.equal(r.service.get('fixture:bad'), undefined)
  await r.service.ended('fixture:good', 'two', { code: 'credits', message: 'No credit' })
  assert.equal(r.wakes.length, 2)
  disk.records = Array.from({ length: 65 }, (_, i) => ({ ...good, chatId: `fixture:chat-${i}` }))
  await writeFile(r.file, JSON.stringify(disk)); await r.restart()
  assert.equal(r.service.get('fixture:chat-0'), undefined)
  assert.equal(r.service.get('fixture:chat-64')?.state, 'asked')
  await r.service.ended('fixture:new', 'one', { code: 'credits', message: 'No credit' })
  assert.equal(JSON.parse(await readFile(r.file, 'utf8')).records.length, 64)
})

test('a stopped chat can fail freshly after take-over and hand-back without an intervening success', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  await r.service.stop('fixture:chat'); r.revoke()
  await r.service.ended('fixture:chat', 'held', { code: 'network', message: 'Offline' })
  r.allow()
  await r.service.ended('fixture:chat', 'two', { code: 'network', message: 'Offline' })
  assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset')
  assert.equal(r.service.get('fixture:chat')?.attempts, 0)
})

test('temporary admission failures back off then ask instead of silently stopping', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  r.revoke(); await r.advance(60_000)
  assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset')
  assert.equal(r.retries.length, 0)
  await r.advance(60_000)
  assert.equal(r.service.get('fixture:chat')?.state, 'asked')
  assert.equal(r.wakes.length, 1)
  assert.equal(r.service.get('fixture:chat')?.attempts, 0)
})

test('a busy chat defers a due retry without consuming an automatic attempt', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  r.setBusy(true); await r.advance(60_000)
  assert.equal(r.retries.length, 0); assert.equal(r.service.get('fixture:chat')?.attempts, 0)
  r.setBusy(false); await r.advance(60_000)
  assert.equal(r.retries.length, 1); assert.equal(r.service.get('fixture:chat')?.attempts, 1)
})

test('a reset already in the past uses the one-minute backoff, including at initial failure', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'rateLimit', message: 'Quota' }, { reached: 'daily', windows: [{ label: 'Daily', resetsAt: 1000, usedPercent: 100, windowMinutes: 1440 }] })
  await r.advance(59_999); assert.equal(r.retries.length, 0)
  await r.advance(1); assert.equal(r.retries.length, 1)
})

test('an overdue persisted reset fires once after restart and preserves policy, caps and approvals', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'rateLimit', message: 'Quota' }, { reached: 'daily', windows: [{ label: 'Daily', resetsAt: 2000, usedPercent: 100, windowMinutes: 1440 }] })
  r.elapse(60_000); await r.restart(); await r.advance(0); await r.advance(60_000)
  assert.equal(r.retries.length, 1)
  assert.equal(JSON.stringify(r.state), r.before)
})


test('a chosen reset retry starts a fresh bounded generation and fires once on the provider clock', async t => {
  const r = await rig(t)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' }); await r.advance(60_000)
  await r.service.ended('fixture:chat', 'two', { code: 'network', message: 'Offline' }); await r.advance(300_000)
  await r.service.ended('fixture:chat', 'three', { code: 'rateLimit', message: 'Quota' }, { reached: 'daily', windows: [{ label: 'Daily', resetsAt: 400_000, usedPercent: 100, windowMinutes: 1440 }] })
  assert.equal(r.service.get('fixture:chat')?.attempts, 2)
  r.answer(); await r.service.beginRetry('fixture:chat', true)
  assert.equal(r.service.get('fixture:chat')?.attempts, 0)
  await r.advance(38_999); assert.equal(r.retries.length, 2)
  await r.advance(2000); assert.equal(r.retries.length, 3)
  await r.advance(60_000); assert.equal(r.retries.length, 3)
  assert.equal(JSON.stringify(r.state), r.before)
})


test('a proven pre-effect retry refusal backs off without consuming the automatic attempt bound', async t => {
  const r = await rig(t)
  r.onRetry(async () => 'not-started')
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  await r.advance(60_000)
  assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset')
  assert.equal(r.service.get('fixture:chat')?.attempts, 0)
  await r.advance(60_000)
  assert.equal(r.service.get('fixture:chat')?.state, 'asked')
  assert.equal(r.service.get('fixture:chat')?.attempts, 0)
  assert.equal(r.wakes.length, 1)
})


test('a superseding turn revokes an undispatched retry before its incident write can yield', async t => {
  const r = await rig(t)
  let release!: () => void
  r.onRetry(() => new Promise<void>(resolve => { release = resolve }))
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  const advanced = r.advance(60_000)
  try {
    await r.retryEntered
    assert.equal(r.currentRetry(), true)
    const ending = r.service.ended('fixture:chat', 'two', { code: 'network', message: 'Person follow-up failed' })
    // Drain promise continuations, without allowing the atomic file write to finish.
    for (let i = 0; i < 20; i++) await Promise.resolve()
    assert.equal(r.currentRetry(), false, 'revoked synchronously before the successor persistence yields')
    await ending
    assert.equal(r.service.get('fixture:chat')?.attempts, 0)
  } finally { release?.(); await advanced }
})


test('a goal boundary expires asked incidents as well as waiting retries', async t => {
  const r = await rig(t); await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  r.service.cancel(); await r.service.idle()
  assert.equal(r.service.get('fixture:chat')?.state, 'stopped')
})
test('a busy refusal during dispatch defers without counting a blocked admission', async t => {
  const r = await rig(t); r.onRetry(async () => 'busy' as any)
  await r.service.ended('fixture:chat', 'one', { code: 'network', message: 'Offline' })
  for (let i = 0; i < 4; i++) { await r.advance(60_000); assert.equal(r.service.get('fixture:chat')?.state, 'waiting-reset') }
  assert.equal(r.service.get('fixture:chat')?.attempts, 0); assert.equal(r.wakes.length, 0)
})


test("consent counts only the person's own messages after a failed move releases its claim", async t => {
  const r = await rig(t); await r.service.ended('fixture:chat', 'one', { code: 'credits', message: 'No credit' })
  r.answer(); assert.equal(r.service.hasPersonAnswer('fixture:chat'), true)
  await r.service.claimMove('fixture:chat'); await r.service.releaseMove('fixture:chat')
  assert.equal(r.service.hasPersonAnswer('fixture:chat'), false)
  r.answer(); assert.equal(r.service.hasPersonAnswer('fixture:chat'), true)
})

const chat = 'fixture:chat', spent = { code: 'rateLimit', message: 'Quota' } as const
const until5000 = { reached: 'weekly', windows: [{ label: 'Weekly', usedPercent: 100, windowMinutes: 10080, resetsAt: 5000 }] }

test('after a limit a chat goes on by itself only with the account that ran out, else the person is asked at once', async t => {
  for (const { name, meant, now, goes } of WHO) {
    const r = await rig(t)
    let sent = 0
    r.onRetry(async () => { try { await r.service.lastLook(chat) } catch { return 'not-started' }; sent++ })
    await r.service.ended(chat, 'one', spent, until5000, undefined, async () => meant)
    assert.ok(!(await readFile(r.file, 'utf8')).includes('jane'), 'the file never holds a name')
    r.signIn(now)
    await r.advance(6000)
    assert.equal(sent, goes ? 1 : 0, name)
    if (goes) continue
    const left = r.service.get(chat)!
    assert.deepEqual([left.state, left.attempts, r.wakes.length], ['asked', 0, 1], `${name}: asked once, with no retry used up`)
    assert.match(left.lastError.message, /may not be the one that ran out/)
  }
})

test('a chat the person sends on goes to the account signed in when they said so', async t => {
  for (const { name, meant, now, goes } of WHO) for (const how of ['now', 'at the reset', 'without a claim'] as const) {
    const r = await rig(t)
    let sent = 0
    const send = async () => { try { await r.service.lastLook(chat) } catch { return 'not-started' as const }; sent++ }
    r.onRetry(send)
    await r.service.ended(chat, 'one', { code: 'credits', message: 'Credits' }, null, undefined, async () => ({ id: 'ran-out' }))
    r.signIn(meant)
    void r.service.said(chat, r.answer())
    // Whoever signs in next, the word is for who was there as it came in.
    r.signIn(now)
    if (how !== 'without a claim') assert.ok(await r.service.beginRetry(chat, how === 'at the reset'))
    await r.service.idle()
    assert.ok(!(await readFile(r.file, 'utf8')).includes('jane'), 'the file never holds a name')
    if (how === 'at the reset') await r.advance(3_600_000); else await send()
    // Not known when they said so: it is still the account that ran out.
    assert.equal(sent, goes && told(meant) ? 1 : 0, `${name}, ${how}`)
  }
})

test('a word that could not tell the account leaves the one that ran out, and an old word is not an answer to a new question', async t => {
  const r = await rig(t), ranOut = { id: 'ran-out' }
  await r.service.ended(chat, 'one', spent, until5000, undefined, async () => ranOut)
  r.signIn({})
  await r.service.said(chat, r.answer())
  r.signIn(ranOut)
  await r.service.lastLook(chat)
  // Said while it still waits for the reset: the Lead may send it on with the new one, the timer may not.
  r.signIn({ id: 'two' })
  await r.service.said(chat, r.answer())
  await r.service.lastLook(chat)
  let sent = 0
  r.onRetry(async () => { try { await r.service.lastLook(chat) } catch { return 'not-started' }; sent++ })
  await r.advance(6000)
  assert.deepEqual([sent, r.service.get(chat)!.state], [0, 'asked'])
  await assert.rejects(r.service.lastLook(chat), /may not be the one that ran out/)
  r.answer()
  await assert.rejects(r.service.lastLook(chat), /may not be the one that ran out/, 'a message about something else')
  await r.service.said(chat, r.answer())
  await r.service.lastLook(chat)
  await r.restart()
  await r.service.lastLook(chat)
})

test('a wait an older version left goes on by itself only for an agent with no account to tell', async t => {
  for (const [now, goes] of [[{ id: 'one' }, false], [{}, false], [null, true]] as const) {
    const r = await rig(t)
    let sent = 0
    r.onRetry(async () => { try { await r.service.lastLook(chat) } catch { return 'not-started' }; sent++ })
    await r.service.ended(chat, 'one', spent, until5000, undefined, async () => ({ id: 'one' }))
    const kept = JSON.parse(await readFile(r.file, 'utf8')); delete kept.records[0].account
    await writeFile(r.file, JSON.stringify(kept))
    r.signIn(now)
    await r.restart()
    await r.advance(6000)
    assert.deepEqual([sent, r.service.get(chat)!.state], goes ? [1, 'retrying'] : [0, 'asked'], JSON.stringify(now))
  }
})

test('the Lead’s own message into a chat that ran out is held to the same account until the person has said something', async t => {
  const r = await rig(t)
  await r.service.ended(chat, 'one', { code: 'credits', message: 'Credits' }, null, undefined, async () => ({ id: 'one' }))
  r.signIn({ id: 'two' })
  await assert.rejects(r.service.lastLook(chat), /may not be the one that ran out/)
  await r.service.said(chat, r.answer())
  await r.service.lastLook(chat)
  await r.service.ended(chat, 'two', null)
  r.signIn({ id: 'three' })
  await r.service.lastLook(chat)
  await r.service.ended(chat, 'three', { code: 'network', message: 'Lost' }, null, undefined, async () => ({ id: 'one' }))
  await r.service.lastLook(chat)
})

test('the chat itself says whether it has worked since the account ran out', async t => {
  const cases: readonly (readonly [name: string, turns: readonly Told[], goes: boolean])[] = [
    ['nothing since', [['zero', 'completed'], ['one', 'failed', 'credits']], false],
    ['one that went well', [['one', 'failed', 'credits'], ['two', 'completed']], true],
    ['one that went well, then one that was stopped', [['one', 'failed', 'credits'], ['two', 'completed'], ['three', 'interrupted']], true],
    ['one that went well, then ran out again', [['one', 'failed', 'credits'], ['two', 'completed'], ['three', 'failed', 'rateLimit']], false],
    ['one that was stopped', [['one', 'failed', 'credits'], ['two', 'interrupted']], false],
    ['one that failed', [['one', 'failed', 'credits'], ['two', 'failed', 'network']], false],
    ['one still running', [['one', 'failed', 'credits'], ['two', 'inProgress']], false],
    ['a notice of the desk’s own', [['one', 'failed', 'credits'], ['notice:two', 'completed']], false],
    ['the turn it ran out on is not there', [['two', 'completed']], false],
    ['no turns to read', [], false],
  ]
  for (const [name, turns, goes] of cases) {
    const r = await rig(t)
    await r.service.ended(chat, 'one', spent, null, undefined, async () => ({ id: 'ran-out' }))
    r.signIn({ id: 'two' }); r.has(...turns)
    if (goes) await r.service.lastLook(chat); else await assert.rejects(r.service.lastLook(chat), /may not be the one that ran out/, name)
    assert.deepEqual(r.service.stuck(), goes ? [] : [chat], name)
  }
})

test('another failure on top of a limit keeps the account that ran out, until the chat has worked', async t => {
  for (const [who, other] of [[{ id: 'ran-out' }, { id: 'two' }], [null, { id: 'two' }]] as const) {
    const r = await rig(t)
    await r.service.ended(chat, 'one', spent, null, undefined, async () => who)
    r.has(['one', 'failed', 'credits'], ['two', 'failed', 'unknown'], ['three', 'failed', 'network'])
    await r.service.ended(chat, 'two', { code: 'unknown', message: 'Failed' })
    await r.service.ended(chat, 'three', { code: 'network', message: 'Offline' })
    await r.restart()
    assert.equal(r.service.get(chat)!.kind, 'transient')
    r.signIn(who); await r.service.lastLook(chat)
    r.signIn(other); await assert.rejects(r.service.lastLook(chat), /may not be the one that ran out/)
    // Said by name, it goes on with the other one, through one more failure as well.
    await r.service.said(chat, r.answer()); await r.service.lastLook(chat)
    await r.service.ended(chat, 'four', { code: 'unknown', message: 'Failed' }); await r.service.lastLook(chat)
    await r.service.ended(chat, 'five', null)
    r.signIn({ id: 'three' }); await r.service.lastLook(chat)
    await r.service.ended(chat, 'six', { code: 'network', message: 'Offline' }); await r.service.lastLook(chat)
  }
  // Worked in between, while nobody told the record: the failure after it is not about an account.
  const r = await rig(t)
  await r.service.ended(chat, 'one', spent, null, undefined, async () => ({ id: 'ran-out' }))
  r.has(['one', 'failed', 'credits'], ['two', 'completed'], ['three', 'failed', 'network'])
  await r.service.ended(chat, 'three', { code: 'network', message: 'Offline' })
  r.signIn({ id: 'two' }); await r.service.lastLook(chat)
})

test('#2982: a failure while a stop holds is kept through a new goal and a restart, and starts its wait when the person is back', async t => {
  const r = await rig(t), id = 'fixture:chat'
  r.hold(true)
  await r.service.ended(id, 'turn-1', { code: 'network', message: 'Lost connection' })
  assert.deepEqual([r.service.get(id), r.service.waiting(id)], [undefined, false], 'nobody waits for it yet and nobody was asked')
  r.service.cancel(); await r.service.idle(); await r.restart(); await r.advance(24 * 60 * 60_000)
  await r.service.release(); await r.service.idle()
  assert.deepEqual([r.retries, r.wakes, r.scheduled.size], [[], [], 0])
  r.hold(false); r.service.cancel(); await r.service.release()
  assert.equal(r.service.waiting(id), true)
  await r.advance(59_999); assert.deepEqual(r.retries, [])
  await r.advance(1); assert.deepEqual(r.retries, [id])
  assert.equal(r.service.get(id)?.attempts, 1)
})

test('#2982: a failure that is being kept as the person comes back is not left lying', async t => {
  const r = await rig(t), id = 'fixture:chat'
  r.hold(true)
  const ending = r.service.ended(id, 'turn-1', { code: 'credits', message: 'Empty' })
  r.hold(false); await r.service.release(); await ending
  assert.equal(r.wakes.length, 1)
})

test('#2982: switching the Lead off ends what was kept for the person\'s return', async t => {
  const r = await rig(t)
  r.hold(true); await r.service.ended('fixture:chat', 'turn-1', { code: 'network', message: 'Lost connection' })
  r.service.cancel(true); await r.service.idle(); r.hold(false); await r.service.release(); await r.advance(24 * 60 * 60_000)
  assert.deepEqual([r.retries, r.wakes], [[], []])
})

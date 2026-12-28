import { IntakeEffects } from '../src/intake/apply.js'
import type { IntakeOperation } from '../src/intake/store.js'
import { executionOf } from '../src/flow-recovery.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, open, readFile, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ConsentPolicyStore, ConsentRecordLog } from '../src/consent/store.js'
import { flushesFolders } from '../src/directory-sync.js'
import { parsePendingConsentAnswer, parsePendingConsentRead } from '@harnessdesk/protocol'
import type { ConsentMode, ConsentRecordEntry, FlowExecution, PluginAction, PluginJob } from '@harnessdesk/protocol'
import { ConsentGate } from '../src/consent/gate.js'
import { PendingConsent } from '../src/consent/pending.js'
import { leadInbox } from '../src/lead/inbox.js'
import { PluginHostProcess, SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { ExtensionKernel, folderFingerprint } from '@harnessdesk/cordis-host'
import { PluginFlows } from '../src/plugin-flows.js'
import { sourceDigest } from '../src/flow-execution.js'
import { agent, goalRig, validateFixtureProvider } from './fixtures/flow-goal-rig.js'
import { until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const source = `
version: 2
name: Release
roles:
  ask: { kind: consent, consent: { plugin: release, action: publish, for: upload, details: { build: 42 } } }
  upload: { kind: job, job: { plugin: release, kind: upload, input: { build: 42, flag: true } } }
seed: { role: ask, title: Approve }
rules:
  - { on: ask, when: { every: [yes] }, then: { role: upload, title: Upload } }
complete: { upload: [succeeded] }
`

function setup(mode: ConsentMode = 'ask', directory = tempDir('consent-'), store?: ConsentPolicyStore) {
  const records: ConsentRecordEntry[] = []
  const state = { launches: 0, standing: 0, standingFail: false, fail: false, revision: 1, now: Date.now(), public: false }
  const now = () => state.now
  const gate = new ConsentGate({
    now, projectOf: async scope => scope.workspaceRoot ?? null,
    policy: { modeFor: async () => mode, standing: async (project, plugin, action, recheck) => {
      if (state.standingFail) throw new Error('policy disk')
      if (store) await store.set(project, plugin, action.id, 'act', binding, recheck)
      state.standing++
    } },
    record: { append: async entry => { if (state.fail) throw new Error('disk'); records.push(entry) } },
    ask: async () => assert.fail('no conversation'),
  })
  const validate = async () => ({ plugin: 'release', version: '1', digest: String(state.revision) })
  const action = (): PluginAction => ({ id: 'publish', sentence: 'Upload {build}', undoable: !state.public,
    audience: state.public ? 'public' : 'private', defaultMode: 'ask', fromNowOn: !state.public })
  const consent = new PendingConsent({ directory, gate, validate, now,
    provider: () => ({ name: 'Release', revision: state.revision, action: action() }), changed() {} })
  const hostSteps = { consent, validate: validateFixtureProvider, release() {}, reserve: async () => ({
    jobId: 'job_12345678', launch() { state.launches++ }, cancel() {},
    terminal: Promise.resolve({ id: 'job_12345678', state: 'succeeded', artifacts: [] } as unknown as PluginJob),
  }) }
  return { state, consent, records, hostSteps }
}

function expectDecision(run: FlowExecution, id: string, outcome: 'cancelled' | 'yes' | 'no') {
  assert.equal(run.state, 'stopped')
  assert.equal(run.rounds.length, 1)
  assert.deepEqual(run.steps?.flatMap(event => event.phase === 'terminal'
    ? [[event.output.kind, event.output.consentId, event.output.outcome]] : []), [['consent', id, outcome]])
}

for (const mode of ['off', 'observe', 'act', 'ask'] as const) test(`Flow consent uses the gate in ${mode}`, async t => {
  const { state, consent, records, hostSteps } = setup(mode)
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  if (mode === 'ask') {
    await until(() => consent.read().length === 1)
    const row = consent.read(run.id)[0]!
    const inbox = leadInbox({ window: null, desk: null, kept: [], now: Date.now(), consent: consent.read() })
    assert.equal(inbox.needsYou, 1)
    assert.equal(inbox.items[0]?.target, row.id)
    assert.equal(row.card, rig.team.stateFor(run.goal).intents[0]?.id)
    assert.deepEqual(row.input, { build: 42, flag: true })
    const answer = { id: row.id, expectedRevision: row.revision, answer: 'allow' as const, fromNowOn: true }
    const answers = await Promise.allSettled([consent.answer(answer), consent.answer(answer)])
    assert.equal(answers.filter(one => one.status === 'fulfilled').length, 1)
    assert.equal(state.standing, 1)
  }
  const yes = mode === 'act' || mode === 'ask'
  await until(() => rig.executions.stored(run.id)?.state === (yes ? 'settled' : 'stopped'))
  assert.equal(state.launches, Number(yes))
  assert.equal(records[0]?.mode, mode)
  if (yes) {
    assert.equal(records[1]?.answer, 'spent')
    if (mode === 'ask') assert.equal(records[1]?.fromNowOn, true)
    assert.deepEqual(records[1]?.flow, records[0]?.flow)
  }
  assert.equal(records[0]?.sessionId, undefined)
  assert.equal(Object.hasOwn(records[0]!, 'device'), false)
  assert.equal(consent.read().length, 0)
  assert.equal(rig.executions.stored(run.id)?.steps?.filter(event => event.phase === 'consent-consumed').length, Number(yes))
})

for (const fate of ['stop', 'expire', 'disk', 'refuse', 'changed', 'refuse-disk'] as const) test(`Flow Ask stops on ${fate}`, async t => {
  const { state, consent, hostSteps } = setup()
  state.public = true
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  const answer = { id: row.id, expectedRevision: row.revision, answer: 'allow' as const }
  assert.equal(row.fromNowOn, false)
  await assert.rejects(consent.answer({ ...answer, fromNowOn: true }))
  if (fate === 'stop') {
    const stopped = rig.executions.stop(run.id)
    await assert.rejects(consent.answer(answer))
    expectDecision(await stopped, row.id, 'cancelled')
    consent.withdraw(run.id)
    expectDecision(await rig.executions.stop(run.id), row.id, 'cancelled')
    const next = await rig.restart()
    expectDecision(next.executions.runs()[0]!, row.id, 'cancelled')
  } else {
    if (fate === 'expire') state.now = row.deadlineAt
    if (fate === 'disk' || fate === 'refuse-disk') state.fail = true
    if (fate === 'changed') state.revision++
    if (fate === 'refuse') await consent.answer({ ...answer, answer: 'refuse' })
    else await assert.rejects(consent.answer(fate === 'refuse-disk' ? { ...answer, answer: 'refuse' } : answer))
  }
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  assert.equal(state.launches, 0)
  assert.equal(consent.read().length, 0)
})

test('Stop after yes cancels the running target', async t => {
  const { state, hostSteps } = setup('act')
  let cancelled = 0
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps, reserve: async () => ({
    jobId: 'job_12345678', launch() { state.launches++ }, cancel() { cancelled++ }, terminal: new Promise<PluginJob>(() => {}),
  }) } } })
  const run = await rig.start(source, [])
  await until(() => state.launches === 1)
  await rig.executions.stop(run.id)
  assert.equal(cancelled, 1)
  assert.equal(rig.executions.stored(run.id)?.state, 'stopped')
})

for (const change of ['input', 'provider', 'project', 'spend-write', 'target', 'duplicate', 'withdraw', 'unchanged'] as const) {
  test(`a Flow yes is bound and spent once: ${change}`, async () => {
    const { state, consent, records } = setup('act')
    const signal = new AbortController().signal
    const pins = Object.assign(Object.create(null), { ask: { plugin: 'release', version: '1', digest: '1' } })
    const common = { project: '/project', deadline: state.now + 1000, signal, pins }
    const input = { build: 42, value: 'A'.repeat(300) + 'X' }
    const role = { id: 'upload', kind: 'job', job: { plugin: 'release', kind: 'upload', timeout: 1, input } } as const
    const opened = await consent.open({
      ...common, identity: { run: 'run', operation: 'ask', role: 'ask', kind: 'consent', card: 1 },
      role: { kind: 'consent', id: 'ask', consent: { for: 'upload', plugin: 'release', action: 'publish', details: { build: 42 }, timeout: 1 } },
      details: { build: 42 }, target: { role, input, operation: 'upload' },
    })
    opened.launch()
    assert.equal((await opened.terminal).outcome, 'yes')
    const request = { ...common, role, input, consentId: opened.consentId, consentOperation: 'ask',
      identity: { run: 'run', operation: 'upload', role: 'upload', kind: 'job' as const, card: 2 } }
    if (change === 'input') request.input = { build: 42, value: 'A'.repeat(300) + 'Y' }
    if (change === 'project') request.project = '/other'
    if (change === 'provider') state.revision++
    if (change === 'target') request.identity.operation = 'another'
    if (change === 'spend-write') state.fail = true
    if (change === 'withdraw') consent.withdraw('run')
    if (change === 'unchanged' || change === 'duplicate') {
      const one = consent.consume(request)
      if (change === 'duplicate') await assert.rejects(consent.consume(request))
      await one
      assert.equal(records.at(-1)?.answer, 'spent')
    } else await assert.rejects(consent.consume(request))
    await assert.rejects(consent.consume(request))
  })
}

test('From now on cannot outlive a failed audit write', async t => {
  const { state, consent, hostSteps } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  state.fail = true
  await assert.rejects(consent.answer({ id: row.id, expectedRevision: row.revision, answer: 'allow', fromNowOn: true }))
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  assert.equal(state.standing, 0)
  assert.equal(state.launches, 0)
  const started = rig.executions.stored(run.id)?.steps?.find(step => step.phase === 'started')
  assert.equal(started?.consent?.action, 'publish')
  assert.deepEqual(started?.consent?.input, row.input)
})

test('a failed standing preference is recorded as permission for this step only', async t => {
  const { state, consent, hostSteps, records } = setup()
  state.standingFail = true
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  await consent.answer({ id: row.id, expectedRevision: row.revision, answer: 'allow', fromNowOn: true })
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  assert.equal(state.launches, 1)
  assert.equal(records.some(entry => entry.fromNowOn), false)
  assert.match(records.at(-1)?.reason ?? '', /allowed once/)
  const terminal = rig.executions.stored(run.id)?.steps?.find(event => event.kind === 'consent' && event.phase === 'terminal')
  assert.match(terminal?.phase === 'terminal' ? terminal.output.reason ?? '' : '', /allowed once/)
})

test('the person wire accepts only request identity, revision and a valid choice', () => {
  const answer = { id: 'f'.repeat(64), expectedRevision: 2, answer: 'allow' }
  assert.deepEqual(parsePendingConsentAnswer(answer), answer)
  assert.deepEqual(parsePendingConsentRead({ run: 'run' }), { run: 'run' })
  for (const bad of [{ expectedRevision: 0 }, { answer: 'act' }, { token: 'not granted' }, { answer: 'refuse', fromNowOn: true }]) {
    assert.throws(() => parsePendingConsentAnswer({ ...answer, ...bad }))
  }
  assert.throws(() => parsePendingConsentRead({ sessionId: 'chat' }))
})

test('a failed consumption journal write cancels the reservation without launch', async t => {
  const { state, records, hostSteps } = setup('act')
  let cancelled = false
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps, reserve: async () => ({
    ...await hostSteps.reserve(), cancel() { cancelled = true },
  }) } } })
  rig.files.failOnce = run => run.steps?.at(-1)?.phase === 'consent-consumed'
  const run = await rig.start(source, [])
  await until(() => rig.executions.stored(run.id)?.state === 'stalled')
  assert.equal(records.at(-1)?.answer, 'spent')
  assert.equal(cancelled, true)
  assert.equal(state.launches, 0)
})

test('the step deadline closes an unanswered question without another read or an answer', async t => {
  const { consent, hostSteps, state, records } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source.replace('for: upload', 'timeout: 1, for: upload'), [])
  await until(() => consent.read().length === 1)
  const view = consent.read()[0]!
  state.now = view.deadlineAt
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  assert.equal(records[0]?.by, 'deadline')
  assert.equal(state.launches, 0)
  assert.deepEqual(rig.executions.stored(run.id)?.end, { kind: 'consent', outcome: 'expired', card: view.card })
})

const binding = { source: 'fixture', digest: 'release' }
async function monitorSync(t: TestContext, directory: string, visit: (ino: number) => Promise<void>) {
  const handle = await open(directory, 'r')
  const prototype = Object.getPrototypeOf(handle) as FileHandle
  await handle.close()
  const original = prototype.sync
  t.mock.method(prototype, 'sync', async function (this: FileHandle) {
    const info = await this.stat()
    if (info.isDirectory()) await visit(info.ino)
    return original.call(this)
  })
}

for (const boundary of ['deadline', 'stop', 'failed Stop write', 'sync failure', 'persistent sync failure'] as const) {
  test(`a recorded standing answer survives a policy rename crossing ${boundary}`, { skip: !flushesFolders() }, async t => {
    const directory = tempDir('standing-')
    const store = new ConsentPolicyStore(directory)
    const { consent, hostSteps, state, records } = setup('ask', tempDir('pending-'), store)
    const reserve = t.mock.method(hostSteps, 'reserve')
    const rig = await goalRig(t, { executionOptions: { hostSteps } })
    const run = await rig.start(source, [])
    await until(() => consent.read().length === 1)
    const row = consent.read()[0]!
    const policyInode = (await stat(directory)).ino
    let hit = false
    await monitorSync(t, directory, async ino => {
      if (ino !== policyInode || (hit && boundary !== 'persistent sync failure')) return
      assert.match(await readFile(store.file, 'utf8'), /"mode":"act"/)
      hit = true
      if (boundary === 'deadline') state.now = row.deadlineAt + 1
      if (boundary === 'stop') await rig.executions.stop(run.id)
      if (boundary === 'failed Stop write') {
        rig.files.failOnce = current => current.state === 'stopped'
        await assert.rejects(rig.executions.stop(run.id), /journal write failed/)
      }
      if (boundary.endsWith('sync failure')) throw new Error('policy directory sync after rename')
    })
    const answer = await consent.answer({ id: row.id, expectedRevision: row.revision, answer: 'allow', fromNowOn: true })
    assert.equal(hit, true)
    assert.equal(answer.recorded, true)
    const project = records[0]!.project!
    assert.equal(await new ConsentPolicyStore(directory).modeFor(project, 'release', 'publish', binding), 'act')
    assert.equal(await store.modeFor(project, 'release', 'publish', binding), 'act')
    await until(() => rig.executions.stored(run.id)?.steps?.some(event => event.phase === 'terminal' && event.kind === 'consent') === true)
    const stopped = boundary === 'stop' || boundary === 'failed Stop write'
    if (boundary === 'failed Stop write') {
      await rig.executions.idle()
      assert.equal(reserve.mock.callCount(), 0)
      expectDecision(rig.executions.runs()[0]!, row.id, 'yes')
      assert.deepEqual(rig.executions.stored(run.id)?.rounds.map(round => round.state), ['closed'])
      assert.equal(rig.team.stateFor(run.goal).intents[0]?.state, 'abandoned')
    }
    await until(() => rig.executions.stored(run.id)?.state === (stopped ? 'stopped' : 'settled'))
    const terminal = rig.executions.stored(run.id)?.steps?.find(event => event.phase === 'terminal' && event.kind === 'consent')
    assert.ok(terminal?.phase === 'terminal')
    assert.equal(terminal.output.outcome, 'yes')
    if (boundary === 'persistent sync failure') {
      assert.equal(terminal.output.fromNowOn, undefined)
      assert.match(terminal.output.reason ?? '', /could not be confirmed/)
      assert.match(records.at(-1)?.reason ?? '', /could not be confirmed/)
    } else assert.equal(terminal.output.fromNowOn, true)
    assert.equal(state.launches, stopped ? 0 : 1)
  })
}

test('new consent ancestors, operation directory entry and audit create and rotation are flushed', { skip: !flushesFolders() }, async t => {
  const root = tempDir('sync-')
  const directory = join(root, 'consent')
  const flows = join(directory, 'flows')
  const seen: number[] = []
  await monitorSync(t, root, async ino => { seen.push(ino) })
  const { consent, hostSteps } = setup('ask', flows)
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  await rig.executions.stop(run.id)
  for (const dir of [root, directory, flows, join(flows, row.id)]) assert.ok(seen.includes((await stat(dir)).ino), dir)
  const log = new ConsentRecordLog(join(root, 'audit'))
  const entry = { at: 1, project: null, plugin: 'release', action: 'upload', sentence: 'Upload', details: [], mode: 'ask', answer: 'yes', by: 'person' } as const
  seen.length = 0
  await log.append(entry)
  const audit = (await stat(join(root, 'audit'))).ino
  assert.ok(seen.includes((await stat(root)).ino) && seen.includes(audit))
  await writeFile(log.file, 'a'.repeat((4 << 20) + 1))
  seen.length = 0
  await log.append(entry)
  assert.ok(seen.includes(audit))
  assert.ok((await stat(log.file + '.1')).size > 4 << 20)
})

test('restart withdraws an unanswered question and never asks or dispatches again', async t => {
  const directory = tempDir('pending-restart-')
  const { state, consent, hostSteps } = setup('ask', directory)
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  // A new process only has the pending file. No old callback can supply the result.
  hostSteps.consent = setup('ask', directory).consent
  const next = await rig.restart()
  await next.executions.resume()
  expectDecision(next.executions.runs()[0]!, row.id, 'cancelled')
  assert.match(next.executions.stored(run.id)?.reason ?? '', /withdrawn/i)
  assert.equal(hostSteps.consent.read().length, 0)
  const again = await rig.restart()
  await again.executions.resume()
  expectDecision(again.executions.runs()[0]!, row.id, 'cancelled')
  assert.equal(state.launches, 0)
})

test('recovered protected job requires a single exact consent spend and immutable question', async t => {
  const { hostSteps } = setup('act')
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  const saved = rig.executions.stored(run.id)!
  assert.equal(executionOf(saved).state, 'settled')
  const events = saved.steps!
  for (const steps of [
    events.filter(event => event.phase !== 'consent-consumed'),
    events.map(event => event.phase === 'consent-consumed' ? { ...event, targetOperation: 'wrong' } : event),
    events.map(event => event.phase === 'started' && event.consent ? { ...event, consent: { ...event.consent, input: {} } } : event),
    events.map(event => event.phase === 'terminal' ? { ...event, output: { ...event.output, fromNowOn: 'yes' } } : event),
  ]) assert.throws(() => executionOf({ ...saved, steps }), /host step/)
})

test('restart after a yes without a committed spend stops before launch', async t => {
  const { hostSteps, state } = setup('act')
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  rig.files.dieWhen = run => run.steps?.at(-1)?.phase === 'consent-consumed'
  const run = await rig.start(source, [])
  await until(() => rig.files.dead)
  const next = await rig.restart()
  await next.executions.resume()
  assert.equal(next.executions.stored(run.id)?.state, 'stopped')
  assert.match(next.executions.stored(run.id)?.reason ?? '', /approval.*launch/i)
  assert.equal(state.launches, 0)
})

test('a committed answer survives a crash before the Flow terminal write without granting a launch', async t => {
  const { hostSteps, state } = setup('act')
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  rig.files.dieWhen = saved => saved.steps?.at(-1)?.phase === 'terminal'
  const run = await rig.start(source, [])
  await until(() => rig.files.dead)
  const next = await rig.restart()
  await next.executions.resume()
  const history = next.executions.stored(run.id)!
  const answer = history.steps?.find(event => event.phase === 'terminal')
  assert.equal(answer?.output.outcome, 'yes')
  assert.equal(history.state, 'stopped')
  assert.match(history.reason ?? '', /approval.*launch/i)
  assert.equal(state.launches, 0)
})

test('provider loss synchronously withdraws a pending Flow question', async t => {
  const { state, consent, hostSteps } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  const stopped = rig.flows.providerLost('release')
  assert.equal(consent.read().length, 0)
  await assert.rejects(consent.answer({ id: row.id, expectedRevision: row.revision, answer: 'allow' }))
  await stopped
  expectDecision(rig.executions.runs()[0]!, row.id, 'cancelled')
  await rig.flows.providerLost('release')
  expectDecision(rig.executions.runs()[0]!, row.id, 'cancelled')
  assert.equal(state.launches, 0)
})

for (const answer of ['allow', 'refuse'] as const) test(`Stop keeps a committed ${answer} delivered after cancellation`, async t => {
  const { state, consent, hostSteps } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const open = consent.open.bind(consent)
  let release!: () => void, delivered!: () => void, replay!: () => Promise<void>
  const paused = new Promise<void>(resolve => { release = resolve })
  const settled = new Promise<void>(resolve => { delivered = resolve })
  consent.open = async request => {
    const held = await open(request)
    const terminal = held.terminal.then(async output => { await paused; return output })
    void terminal.then(delivered)
    const subscribed = t.mock.method(terminal, 'then')
    replay = async () => {
      const callback = subscribed.mock.calls[0]!.arguments[0]!
      const output = await terminal
      await callback(output)
      await callback({ ...output, outcome: 'cancelled' })
    }
    return { ...held, terminal }
  }
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  await consent.answer({ id: row.id, expectedRevision: row.revision, answer })
  await rig.executions.stop(run.id)
  release()
  await settled
  await rig.executions.idle()
  const outcome = answer === 'allow' ? 'yes' : 'no'
  await replay()
  expectDecision(rig.executions.runs()[0]!, row.id, outcome)
  const next = await rig.restart()
  expectDecision(next.executions.runs()[0]!, row.id, outcome)
  assert.equal(state.launches, 0)
})

for (const mode of ['ask', 'act'] as const) test(`the ${mode} decision waits for the durable started event`, async t => {
  const { records, consent, state, hostSteps } = setup(mode)
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  let entered!: () => void, release!: () => void
  const paused = new Promise<void>(resolve => { entered = resolve })
  const resumed = new Promise<void>(resolve => { release = resolve })
  const save = rig.files.save.bind(rig.files)
  rig.files.save = async run => {
    if (run.steps?.at(-1)?.phase === 'started') {
      entered()
      await resumed
      throw new Error('could not save started')
    }
    return save(run)
  }
  const starting = rig.start(source, [])
  await paused
  await new Promise(resolve => setTimeout(resolve, 120))
  const observed = { asks: consent.read().length, decisions: records.length }
  release()
  const run = await starting
  assert.deepEqual(observed, { asks: 0, decisions: 0 })
  assert.equal(state.launches, 0)
  assert.equal(rig.executions.stored(run.id)?.state, 'stalled')
})

for (const mode of ['disable', 'proposal', 'reload'] as const) test(`installed provider ${mode} fences questions and selected sources before child disposal`, async t => {
  let allowed = true
  const root = tempDir('flow-supervisor-')
  const directory = join(root, 'source')
  await mkdir(directory)
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'release', name: 'Release', version: '1.0.0', main: './index.js', proposedApi: ['flows', 'jobs'],
  }))
  const text = 'version: 2\nname: Write\nroles:\n  writer: { kind: agent, uses: writer }\nseed: { role: writer, title: Write }\nrules: []\n'
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'release', apply(ctx) {
    ctx.flows.define('write', { source: ${JSON.stringify(text)} })
    ctx.jobs.define('upload', { title: 'Upload', run: async () => 'done' })
  } }`)
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { env: { HARNESSDESK_PLUGINS: join(root, 'plugins') }, proposedApiAllowed: () => allowed })
  t.after(() => host.dispose())
  await host.loadInstalledPlugins()
  await host.installPlugin(directory, (await host.inspectPlugin(directory)).manifestDigest)
  const providers = new PluginFlows()
  const { consent, hostSteps, state } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const lost: Promise<void>[] = []
  const refresh = () => providers.refresh(host.plugins(), host.list('flow'), host.list('job'), plugin => { lost.push(rig.flows.providerLost(plugin)) })
  refresh()
  t.after(host.subscribe(refresh))
  const selected = providers.rows()[0]!
  assert.equal(selected.id, 'write')
  const run = await rig.flows.startGoal({ root: '/repo', sentence: 'Write', source: text, sourcePath: null,
    compiled: { ...rig.compile(text, [agent('writer', ['done'])]), sourceProjectDigest: sourceDigest('project'),
      pluginSource: { root: '/repo', id: 'write', plugin: 'release', contributionId: selected.provider.contributionId, revision: selected.provider.revision } },
    authorization: { sourceDigest: sourceDigest(text), commandDigest: sourceDigest(''), approvedAt: 1 } })
  await rig.start(source, [])
  await until(() => consent.read().length === 1)
  let observed: { asks: number; available: boolean; state?: string } | undefined
  const dispose = PluginHostProcess.prototype.dispose
  t.mock.method(PluginHostProcess.prototype, 'dispose', async function (this: PluginHostProcess) {
    const asks = consent.read().length, available = !!providers.provider('release')
    await rig.executions.idle()
    observed = { asks, available, state: rig.executions.stored(run.id)?.state }
    await dispose.call(this)
  })
  if (mode === 'reload') assert.equal((await host.reloadPlugin(directory, await folderFingerprint(directory))).outcome, 'reloaded')
  else {
    allowed = mode !== 'proposal'
    const stopping = mode === 'disable' ? host.setEnabled('release', false) : host.reconsiderProposedApis()
    const atStop = consent.read().length
    await stopping
    assert.equal(atStop, 0)
  }
  assert.deepEqual(observed, { asks: 0, available: false, state: 'stopped' })
  assert.equal(state.launches, 0)
  // What a lost provider stops is still being written down: let it finish before the folder goes.
  await Promise.all(lost)
  await rig.executions.idle()
})

test('restart withdraws a prepared-only reservation without deciding it or creating a grant', async t => {
  const directory = tempDir('flow-before-start-')
  const { hostSteps, records, state } = setup('act', directory)
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const open = hostSteps.consent.open.bind(hostSteps.consent)
  let file = '', prepared = ''
  hostSteps.consent.open = async request => {
    const held = await open(request)
    file = join(directory, held.consentId, 'request.json')
    prepared = await readFile(file, 'utf8')
    return held
  }
  rig.files.failOnce = saved => saved.steps?.at(-1)?.phase === 'started'
  const run = await rig.start(source, [])
  await until(() => JSON.parse(readFileSync(file, 'utf8')).state === 'cancelled')
  await writeFile(file, prepared)
  const next = await rig.restart()
  await next.executions.resume()
  assert.equal(JSON.parse(await readFile(file, 'utf8')).state, 'cancelled')
  assert.equal(next.executions.stored(run.id)?.steps?.length, 1)
  const again = await rig.restart()
  assert.deepEqual(again.executions.runs()[0]?.steps?.map(event => event.phase), ['prepared'])
  assert.equal(records.length, 0)
  assert.equal(state.launches, 0)
})

test('a later trigger firing withdraws an unfinished question and records attention without another round', async t => {
  const { hostSteps, state, consent } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.startTriggered(source, [], { again: 'ask' })
  await rig.flows.resumeTriggered(run.id)
  await until(() => consent.read().length === 1)
  const pending = consent.read()[0]!
  const effects = new IntakeEffects({
    flows: rig.flows, goals: { ensureTriggerGoal: async () => assert.fail() }, gate: async () => null,
    evidence: { observeTrigger: async () => [] },
    supersede: async op => { await rig.flows.supersedeTriggered(op.run, 'New head', 'round', op.key) },
  })
  const reason = await effects.ensureRound({ mode: 'again', run: run.id, key: 'b'.repeat(64),
    payload: { definition: { opens: { flow: 'review' } } } } as IntakeOperation, [])
  assert.match(reason ?? '', /inspect/i)
  assert.equal(consent.read().length, 0)
  await assert.rejects(consent.answer({ id: pending.id, expectedRevision: pending.revision, answer: 'allow' }))
  await rig.executions.stop(run.id)
  const next = await rig.restart()
  await next.executions.resume()
  assert.equal(next.executions.stored(run.id)?.state, 'stopped')
  assert.equal(next.executions.stored(run.id)?.rounds.length, 1)
  assert.equal(next.flows.cleanupReady(), true)
  assert.equal(state.launches, 0)
})

test('Flow consent phone and desktop race for one current request and only one launch', async t => {
  const { phoneConsentCall } = await import('../src/phone-work.js')
  const { consent, hostSteps, state } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  const answer = { id: row.id, expectedRevision: row.revision, answer: 'allow' as const }
  const port = { read: async () => consent.read().map(item => ({ ...item, team: run.goal })), answer: consent.answer.bind(consent) }
  const phone = () => phoneConsentCall(port, ['answer'], 'consent/pending/answer', answer)
  const results = await Promise.allSettled([phone(), Promise.resolve().then(() => consent.answer(answer))])
  assert.equal(results[0].status, 'fulfilled')
  assert.equal(results[1].status, 'rejected')
  await assert.rejects(phone())
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  assert.equal(state.launches, 1)
})

test('a failed Stop write reconciles the withdrawn question and closes its card', async t => {
  const { state, consent, hostSteps } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  rig.files.failOnce = current => current.state === 'stopped'
  await assert.rejects(rig.executions.stop(run.id), /journal write failed/)
  await rig.executions.idle()
  expectDecision(rig.executions.runs()[0]!, row.id, 'cancelled')
  assert.equal(rig.team.stateFor(run.goal).intents[0]?.state, 'done')
  assert.equal(state.launches, 0)
  assert.deepEqual(consent.read(), [])
})

for (const snapshotOnly of [false, true]) test(`an installed plugin withdrawing only its Flow closes the pending question and keeps the job (snapshot only: ${snapshotOnly})`, async t => {
  const root = tempDir('flow-withdraw-')
  const directory = join(root, 'source')
  await mkdir(directory)
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'release', name: 'Release', version: '1.0.0', main: './index.js', proposedApi: ['flows', 'jobs'],
    actions: [{ id: 'publish', sentence: 'Upload {build}', undoable: true }],
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'release', inject: ['commands'], apply(ctx) {
    const withdraw = ctx.flows.define('release', { source: ${JSON.stringify(source)} })
    ctx.jobs.define('upload', { title: 'Upload', flowAction: 'publish', run: async () => 'done' })
    ctx.commands.register({ name: 'withdraw', description: 'Withdraw release', run() {
      if (${snapshotOnly}) {
        const send = process.stdout.write.bind(process.stdout)
        process.stdout.write = line => JSON.parse(line).notification?.kind === 'event' || send(line)
      }
      withdraw()
    } })
  } }`)
  const host = new SupervisedExtensionHost(new ExtensionKernel(), {
    env: { HARNESSDESK_PLUGINS: join(root, 'plugins') }, proposedApiAllowed: () => true,
  })
  t.after(() => host.dispose())
  await host.loadInstalledPlugins()
  await host.installPlugin(directory, (await host.inspectPlugin(directory)).manifestDigest)
  const providers = new PluginFlows()
  const { consent, hostSteps, state } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const refresh = () => providers.refresh(host.plugins(), host.list('flow'), host.list('job'), plugin => { void rig.flows.providerLost(plugin) })
  refresh()
  t.after(host.subscribe(refresh))
  const selected = providers.rows()[0]!
  const run = await rig.flows.startGoal({ root: '/repo', sentence: 'Release', source, sourcePath: null,
    compiled: { ...rig.compile(source, []), sourceProjectDigest: sourceDigest('project'),
      pluginSource: { root: '/repo', id: selected.id, plugin: 'release', contributionId: selected.provider.contributionId, revision: selected.provider.revision } },
    authorization: { sourceDigest: sourceDigest(source), commandDigest: sourceDigest(''), approvedAt: 1 } })
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  assert.equal(await host.runCommand('withdraw', '', {}), true)
  await until(() => host.list('flow').length === 0)
  assert.equal(host.list('job')[0]?.name, 'upload')
  assert.deepEqual(providers.rows(), [])
  assert.deepEqual(consent.read(), [])
  await assert.rejects(consent.answer({ id: row.id, expectedRevision: row.revision, answer: 'allow' }))
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  assert.equal(state.launches, 0)
})

test('the Flow question and audit use the target job’s build when details omit it', async t => {
  const { state, consent, records, hostSteps } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source.replace('details: { build: 42 }', 'details: {}'), [])
  await until(() => consent.read().length === 1 || rig.executions.stored(run.id)?.state !== 'running')
  const row = consent.read()[0]!
  assert.equal(row?.sentence, 'Upload “42”')
  await consent.answer({ id: row.id, expectedRevision: row.revision, answer: 'allow' })
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  assert.equal(records[0]?.sentence, row.sentence)
  assert.equal(state.launches, 1)
})

test('a conflicting build at dispatch cannot use a standing answer', async t => {
  const { state, hostSteps } = setup('act')
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source.replace('details: { build: 42 }', 'details: { build: 1 }'), [])
  await until(() => rig.executions.stored(run.id)?.state !== 'running')
  assert.equal(state.launches, 0)
  assert.equal(rig.executions.stored(run.id)?.state, 'stopped')
})

test('the phone that answered is recorded only on the person’s decision', async t => {
  const { consent, hostSteps, records } = setup()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => consent.read().length === 1)
  const row = consent.read()[0]!
  const device = { id: 'phone:paired', label: 'Jane’s phone' }
  const answer = { id: row.id, expectedRevision: row.revision, answer: 'allow' as const, device }
  await consent.answer(answer)
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  assert.deepEqual(records[0]?.device, device)
  assert.equal(Object.hasOwn(records[1]!, 'device'), false)
})

test('a parent sync failure cannot interrupt an ordinary person card but still fences plugin journals', { skip: !flushesFolders() }, async t => {
  const rig = await goalRig(t)
  const parent = await stat(dirname(rig.files.dir))
  const person = 'version: 2\nname: Ship it\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship it }\n'
  await monitorSync(t, dirname(rig.files.dir), async ino => {
    if (ino === parent.ino) throw new Error('Cannot sync parent')
  })
  const run = await rig.start(person, [])
  const stored = rig.executions.stored(run.id)!
  assert.equal(stored.rounds[0]?.cards[0], rig.team.stateFor(run.goal).intents[0]?.id)
  await assert.rejects(rig.files.save({ ...stored, stepProject: '/repo' }), /Cannot sync parent/)
})

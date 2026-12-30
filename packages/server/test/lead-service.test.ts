import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { LeadSupervisor } from '@harnessdesk/lead/supervisor'
import { createLeadMessages, LeadProjectRefusedError } from '@harnessdesk/lead'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createLeadJournal, type LeadJournalRecord } from '@harnessdesk/lead'
import { LeadBudgets } from '../src/lead/budgets.js'

const key = 'sk-test-not-real-0000'
const input = { messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect the plan' }] }], maxTokens: 32 } as const
const rig = async (t: { after(fn: () => Promise<void>): void }, hooks: { target?: (call: any) => Promise<any>; available?: () => boolean; onManagementStopped?: (reason: string) => void; probeRuntime?: (runtime: any) => Promise<any>; onRuntimeUnavailable?: (reason: string) => void; resolveTool?: () => Promise<any>; stopOwned?: () => Promise<void>; messagesTransport?: any; seats?: unknown; onFailure?: (failure: unknown) => void } = {}) => {
  const home = await mkdtemp('/tmp/hd-ls-')
  t.after(() => rm(home, { recursive: true, force: true }))
  const records: LeadJournalRecord[] = []
  const journal = await createLeadJournal({ async read() { return records }, async append(record) { records.push(record) } })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: 100, logicalGoalId: 'logical-service', caps: { usdMicros: 1000, rounds: 4 }, freshnessMs: 1000 })
  const events: string[] = [], timers = new Set<() => void>()
  const budgets = new LeadBudgets({ now: () => 100, runs: () => [], member: async () => true, interruptChecks() {}, stop: async () => {},
    schedule(callback) { timers.add(callback); return () => { timers.delete(callback) } } })
  let configured = true, spawns = 0, closes = 0, stopped = 0, process: any, supervisorOptions: any
  const bootstrap: any[] = []
  const broker = { async leadStatus() { return { configured, protection: 'synthetic cipher' } },
    async resolveLead() { if (!configured) throw new Error('lead-key-unavailable'); return key },
    async storeLead() { events.push('store'); configured = true }, async deleteLead() { events.push('delete'); configured = false } }
  const modulePath = new URL('../src/lead/service.js', import.meta.url).href
  const { LeadService } = await import(modulePath)
  const service = new LeadService({ ...(hooks.available ? { available: hooks.available } : {}), journal, project: { id: 'synthetic', path: home }, broker, model: 'synthetic-model', prices: {},
    ...(hooks.probeRuntime === undefined ? {} : { probeRuntime: hooks.probeRuntime, runtimes: [{ binary: '/demo/electron', version: '24.19.0', electron: true, label: "this app's runtime" }] }),
    ...(hooks.onRuntimeUnavailable === undefined ? {} : { onRuntimeUnavailable: hooks.onRuntimeUnavailable }),
    ...(hooks.onFailure === undefined ? {} : { onFailure: hooks.onFailure }),
    onManagementStopped: hooks.onManagementStopped, messagesTransport: hooks.messagesTransport, ...(hooks.seats === undefined ? {} : { seats: hooks.seats }),
    ...(hooks.target === undefined ? {} : { target: hooks.target }), resolveTool: hooks.resolveTool ?? (async () => { throw new Error('unused') }), freezePlan: async (proposal: unknown) => proposal, readEvidence: async () => { throw new Error('unused') },
    register: () => { events.push('register'); const close = budgets.register(journal); return { admission: {}, close: () => { events.push('unregister'); close() } } },
    childStarted: () => (budgets as any).childStarted(journal), recover: () => budgets.recover(),
    openDoor: async () => ({ descriptor: { home, pid: 123, startedAt: 1, hostVersion: 'test', protocolVersion: 1, socketPath: `${home}/test.sock` },
      close: async () => { closes++; events.push('close-door') } }),
    stopOwned: async () => { stopped++; events.push('stop-owned'); await hooks.stopOwned?.() },
    createSupervisor: (options: any) => {
      supervisorOptions = options
      process = { live: false, async ensure() { if (this.live) return; bootstrap.push(await options.bootstrap()); spawns++; this.live = true; await options.onStarted?.() },
        async send() { assert.equal(this.live, true); return { status: 'completed' } },
        async stop(reason = 'stopped') { if (!this.live) return; events.push('stop-child'); this.live = false; await options.onExit?.(reason) },
        ownershipWithdrawn(runId: string) { events.push(`withdraw:${runId}`) },
        async crash() { this.live = false; await options.onExit?.('lead-child-exited') } }
      return process
    } })
  t.after(() => service.close())
  return { service, home, journal, budgets, timers, records, events, bootstrap, options: () => supervisorOptions, process: () => process, spawns: () => spawns, closes: () => closes, stopped: () => stopped, broker }
}

test('a runtime that fails the probe reports unavailable, with its reason, without starting or registering a child', async t => {
  const logged: string[] = []
  let probes = 0
  const s = await rig(t, { probeRuntime: async () => { probes++; return { supported: false, reason: 'rejected the Lead flags (exit 9)' } }, onRuntimeUnavailable: reason => logged.push(reason) })
  assert.equal((await s.service.status('anthropic')).unavailable, undefined, 'a disabled service does not require the child runtime')
  assert.equal(probes, 0, 'a disabled service does not probe')
  await assert.rejects(s.service.send(input), /lead-disabled/)
  await s.service.setEnabled(true)
  for (let attempt = 0; attempt < 2; attempt++) {
    const status = await s.service.status('anthropic')
    assert.equal(status.unavailable, 'runtime')
    assert.equal(status.unavailableReason, "this app's runtime (Node 24.19.0) rejected the Lead flags (exit 9)")
    await assert.rejects(s.service.send(input), (error: any) => error.wireCode === 'lead-runtime-unsupported')
  }
  assert.deepEqual(logged, ["this app's runtime (Node 24.19.0) rejected the Lead flags (exit 9)"], 'the host is told once, not on every read')
  assert.equal(s.spawns(), 0)
  assert.equal(s.closes(), 0)
  assert.deepEqual(s.events, [])
  await s.service.setEnabled(false)
  assert.equal((await s.service.status('anthropic')).unavailable, undefined)
  await assert.rejects(s.service.send(input), /lead-disabled/)
})

test('a captured one-shot child exit does not run dynamic goal cleanup', async t => {
  const s = await rig(t, { probeRuntime: async () => ({ supported: true }) })
  await s.journal.setOrigin({ source: 'issue', event: 'mentioned', subject: 'acme/widgets#7', url: 'https://example.invalid/issue/7' }, 'trigger-firing-1')
  await s.service.setEnabled(true)
  await s.service.send(input)
  assert.equal(await s.journal.stopMentionOnce({ kind: 'mention', comment: 'https://example.invalid/issue#issuecomment-1' },
    { originKey: 'trigger-firing-1', goalStartedSeq: s.journal.state.goalStartedSeq }), true)
  await s.journal.beginGoal('new-person-goal', 101)
  const before = s.journal.state
  s.process().live = false
  await s.options().onExit('lead-child-exited', 'one-shot')
  assert.equal(s.stopped(), 0, 'the old child must not stop whatever the journal names now')
  assert.equal(s.journal.state.seq, before.seq, 'the old child must not latch or recover the current goal')
})

// #2085: every Resume started a child that stopped at the same step, and the Lead went back and forth between a Resume
// wait and an unexpected stop without ever saying why. The second identical stop names itself instead.
const failingChild = (s: Awaited<ReturnType<typeof rig>>) => {
  const control = { failure: null as { stage: string; code: string } | null, exit: 'protocol-invalid', result: null as null | { status: string } }
  s.process().send = async function () {
    if (control.result) return control.result
    if (control.failure) s.options().onFailure({ ...control.failure, stopped: true })
    this.live = false; await s.options().onExit(control.exit)
    throw new Error('lead-child-exited')
  }
  const reasons: (string | null)[] = []
  const attempt = async () => {
    await assert.rejects(s.service.send(input), /lead-child-exited/)
    reasons.push(s.journal.state.managementReason)
  }
  return { control, reasons, attempt }
}
const memoryEpochStop = { stage: 'frame rpc memoryEpoch', code: 'lead-ipc-invalid' }

test('a child that stops at the same logged step again says so instead of offering Resume', async t => {
  const logged: unknown[] = []
  const s = await rig(t, { onFailure: failure => { logged.push(failure) } })
  await s.service.setEnabled(true)
  assert.equal((await s.service.send(input)).status, 'completed')
  const { control, reasons, attempt } = failingChild(s)
  control.failure = memoryEpochStop
  await attempt(); await attempt(); await attempt()
  assert.deepEqual(reasons, ['lead-child-exited', 'lead-child-exited-again', 'lead-child-exited-again'])
  // A different step is a new failure, not a repeat.
  control.failure = { stage: 'rpc appendReply', code: 'lead-ipc-invalid' }
  await attempt()
  assert.equal(reasons.at(-1), 'lead-child-exited')
  assert.deepEqual(logged[0], { ...memoryEpochStop, stopped: true })
  // A failure the child caught and carried on from is logged, and never keys an exit.
  s.options().onFailure({ stage: 'child appendReply', code: 'lead-journal-busy', stopped: false })
  await attempt()
  assert.equal(reasons.at(-1), 'lead-child-exited-again')
  assert.equal(logged.length, 6)
})

test('an exit that logged nothing is never called a repeat, and a stop never keys a later exit it did not cause', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true)
  await s.service.send(input)
  const { control, reasons, attempt } = failingChild(s)
  // Killed, desk lost, startup timed out: nothing in the log names a step, so Resume stays on offer each time.
  for (const exit of ['exited', 'exited', 'desk-lost', 'desk-lost', 'startup-timeout', 'startup-timeout']) { control.exit = exit; await attempt() }
  assert.deepEqual(reasons, Array(6).fill('lead-child-exited'))
  // A logged stop then an exit that logged nothing, then the logged stop again: no two in a row match.
  control.exit = 'protocol-invalid'; control.failure = memoryEpochStop; await attempt()
  control.failure = null; await attempt()
  control.failure = memoryEpochStop; await attempt()
  assert.deepEqual(reasons.slice(6), ['lead-child-exited', 'lead-child-exited', 'lead-child-exited'])
  // A stop logged for a child that then exits by deadline does not carry over to the next unexpected exit.
  s.options().onFailure({ ...memoryEpochStop, stopped: true })
  s.process().live = false; await s.options().onExit('lead-send-deadline')
  assert.equal(s.journal.state.managementReason, 'lead-send-deadline')
  control.failure = null; await attempt()
  // Had that stop carried over, this exit would have taken its key and the next real stop would read as a repeat.
  control.failure = memoryEpochStop; await attempt()
  assert.deepEqual(reasons.slice(-2), ['lead-child-exited', 'lead-child-exited'])
})

test('the count of repeated stops starts over when a request comes back in any state, the Lead is switched off and on, or the key changes', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true)
  await s.service.send(input)
  const { control, reasons, attempt } = failingChild(s)
  control.failure = memoryEpochStop
  const twice = async () => { await attempt(); await attempt() }
  await twice()
  assert.deepEqual(reasons, ['lead-child-exited', 'lead-child-exited-again'])
  // A request that reached the provider and came back failed proves the child ran.
  for (const status of ['failed', 'refused']) {
    control.result = { status }; assert.equal((await s.service.send(input)).status, status); control.result = null
    await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited', status)
  }
  await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited-again')
  await s.service.setEnabled(false); await s.service.setEnabled(true)
  await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited', 'switched off and on')
  await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited-again')
  await s.service.setKey('anthropic', key)
  await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited', 'the key changed')
})

// The service latches its wait when the child exits; the request's own catch in the controls writes a generic failure.
// Either can land first. The repeat-stop wait is the one that names the cause, so it is what stays, in both orders.
for (const order of ['exit before the request fails', 'request fails before the exit'] as const) test(`a repeated stop keeps its own wait when the ${order}`, async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const { LeadControls } = await import(new URL('../src/lead/controls.js', import.meta.url).href)
  let next = 0
  const controls = new LeadControls({ journal: s.journal, service: s.service, project: { id: 'synthetic', path: s.home }, model: 'synthetic-model',
    now: () => 100, nextId: () => `card-${++next}`, push: () => {}, decidePerson: async () => {}, decideResult: async () => {} })
  t.after(() => controls.close())
  let exitLater: (() => Promise<void>) | null = null
  s.process().send = async function () {
    s.options().onFailure({ ...memoryEpochStop, stopped: true })
    const exit = async () => { this.live = false; await s.options().onExit('protocol-invalid') }
    if (order === 'exit before the request fails') await exit()
    else exitLater = exit
    throw new Error('lead-child-exited')
  }
  const reasons: (string | null)[] = []
  for (const [index, text] of ['Check the build', 'Check it again'].entries()) {
    await controls.send({ idempotencyKey: `send-${index}`, text }); await controls.idle()
    if (exitLater) { const exit: () => Promise<void> = exitLater; exitLater = null; await exit() }
    reasons.push(s.journal.state.managementReason)
  }
  assert.equal(reasons[1], 'lead-child-exited-again')
  assert.equal(s.journal.state.phase, 'waiting-for-user')
})

test('two simultaneous sends start one child only after explicit enable', async t => {
  const s = await rig(t)
  await assert.rejects(s.service.send(input), /lead-disabled/)
  await s.service.setEnabled(true)
  assert.equal(s.spawns(), 0)
  await Promise.all([s.service.send(input), s.service.send(input)])
  assert.equal(s.spawns(), 1)
})

test('the seats the host composes with reach the child bootstrap, and a host without seats bootstraps without the field', async t => {
  const seats = { implement: [{ runtime: 'acme-writer', model: 'acme/writer-1' }], review: [{ runtime: 'acme-reviewer' }] }
  const withSeats = await rig(t, { seats })
  await withSeats.service.setEnabled(true); await withSeats.service.send(input)
  assert.deepEqual(withSeats.bootstrap[0].seats, seats)
  const without = await rig(t)
  await without.service.setEnabled(true); await without.service.send(input)
  assert.equal(Object.hasOwn(without.bootstrap[0], 'seats'), false)
})

test('the host lets a model reply be written down only if it carries no secret', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const admit: (text: string) => Promise<void> = s.options().admitReply
  assert.equal(typeof admit, 'function', 'the service gives the supervisor its last word on a reply')
  await admit('The first worker has started.')
  await assert.rejects(admit(`The provider key is ${key}.`), (error: any) => error.wireCode === 'lead-secret-refused')
})

test('synthetic key reaches only bootstrap; renderer metadata and journal never contain it', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  assert.equal(s.bootstrap[0].key, key)
  assert.deepEqual(await s.service.status('anthropic'), { configured: true, protection: 'synthetic cipher' })
  assert.equal(JSON.stringify([await s.service.status('anthropic'), s.records, s.events]).includes(key), false)
})

for (const operation of ['replace', 'delete']) {
  test(`${operation} key stops old child and closes its door before changing broker state`, async t => {
    const s = await rig(t)
    await s.service.setEnabled(true); await s.service.send(input)
    const old = s.process()
    if (operation === 'replace') await s.service.setKey('anthropic', 'sk-test-not-real-1111')
    else await s.service.deleteKey('anthropic')
    assert.equal(old.live, false)
    assert.ok(s.events.indexOf('stop-child') < s.events.indexOf(operation === 'replace' ? 'store' : 'delete'))
    assert.ok(s.events.indexOf('close-door') < s.events.indexOf(operation === 'replace' ? 'store' : 'delete'))
    if (operation === 'delete') await assert.rejects(s.service.send(input), /lead-key-unavailable/)
    else { await s.service.send(input); assert.equal(s.spawns(), 2) }
  })
}

test('disable and host shutdown latch sends closed before yielding', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const disabling = s.service.setEnabled(false)
  await assert.rejects(s.service.send(input), /lead-disabled/)
  await disabling
  assert.equal(s.process().live, false)
  await s.service.setEnabled(true); await s.service.send(input)
  const closing = s.service.close()
  await assert.rejects(s.service.send(input), /lead-closed/)
  await closing
  assert.equal(s.process().live, false)
})

test('a goal a crashed host left in flight is shown stopped for the person to resume, and a settled one is left alone', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true)
  // Nothing latched it: the host ended without its shutdown, and no process watches the goal now.
  await s.journal.setManagementPhase('planning')
  await s.service.recoverInterrupted()
  assert.equal(s.journal.state.phase, 'waiting-for-user')
  assert.equal(s.journal.state.managementReason, 'lead-host-shutdown')
  assert.equal(s.spawns(), 0)
  const seq = s.journal.state.seq
  await s.service.recoverInterrupted()
  assert.equal(s.journal.state.seq, seq)
})

test('child exit stops owned work, unregisters budgets and cancels cleanup retries before recovery', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  await assert.rejects(s.service.recover(), /lead-child-live/)
  await s.process().crash()
  assert.equal(s.stopped(), 1)
  assert.ok(s.events.includes('unregister'))
  assert.equal(s.timers.size, 0)
  // No stale owner: a new child can register this same logical goal.
  await s.service.send(input)
  assert.equal(s.spawns(), 2)
  assert.equal(s.journal.state.phase, 'waiting-for-user', 'recovery never silently resumes work')
})

test('ownership withdrawn mid-wait sends a typed withdrawal and stops owned work', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  await s.service.ownershipWithdrawn('run-synthetic')
  assert.ok(s.events.includes('withdraw:run-synthetic'))
  assert.ok(s.stopped() > 0)
  assert.equal(s.journal.state.phase, 'waiting-for-user')
})

for (const operation of ['close', 'disable', 'replace']) {
  test(`${operation} still terminates child and closes door when the journal latch fails`, async t => {
    const s = await rig(t)
    await s.service.setEnabled(true); await s.service.send(input)
    const setPhase = s.journal.setManagementPhase.bind(s.journal)
    s.journal.setManagementPhase = async () => { throw new Error('synthetic write failure') }
    const action = operation === 'close' ? s.service.close() : operation === 'disable' ? s.service.setEnabled(false) : s.service.setKey('anthropic', key)
    await assert.rejects(action, /synthetic write failure/)
    s.journal.setManagementPhase = setPhase
    assert.equal(s.process().live, false)
    assert.equal(s.closes(), 1)
    assert.equal(s.events.includes('store'), false, 'failed latch cannot change key')
  })
}

test('failed owned-work cleanup fences replacement children', async t => {
  const s = await rig(t, { stopOwned: async () => { throw new Error('synthetic stop failure') } })
  await s.service.setEnabled(true); await s.service.send(input)
  await assert.rejects(s.process().crash(), /synthetic stop failure/)
  await assert.rejects(s.service.send(input), /lead-cleanup-pending/)
  assert.equal(s.spawns(), 1)
})

for (const operation of ['close', 'disable', 'replace', 'withdraw']) {
  test(`a pending tool resolution cannot grant authority after ${operation}`, async t => {
    let release!: () => void, entered!: () => void
    const enteredPromise = new Promise<void>(resolve => { entered = resolve })
    const wait = new Promise<void>(resolve => { release = resolve })
    const s = await rig(t, { resolveTool: async () => { entered(); await wait; return { project: null, runId: null, start: null, context: {} } } })
    await s.service.setEnabled(true); await s.service.send(input)
    const resolving = s.options().resolveTool({ method: 'flow/executions', params: {} })
    await enteredPromise
    if (operation === 'close') await s.service.close()
    else if (operation === 'disable') await s.service.setEnabled(false)
    else if (operation === 'replace') await s.service.setKey('anthropic', key)
    else await s.service.ownershipWithdrawn('run-synthetic')
    release()
    await assert.rejects(resolving, /lead-(closed|disabled|lifecycle-changed)/)
  })
}

test('the host turns a chat handle into its id before it derives any scope, and refuses a handle nobody holds', async t => {
  const seen: any[] = []
  const s = await rig(t, { resolveTool: (async (call: any) => { seen.push(structuredClone(call)); return { project: null, runId: null, start: null, context: {} } }) as any })
  await s.journal.nameChats([{ id: 'codex:session-a', base: 'demo-codex' }])
  await s.service.setEnabled(true); await s.service.send(input)
  const byHandle = await s.options().resolveTool({ method: 'lead/chat/send', params: { id: 'demo-codex', text: 'Keep going' } })
  assert.deepEqual(seen.at(-1), { method: 'lead/chat/send', params: { id: 'codex:session-a', text: 'Keep going' } }, 'scope was derived from the id')
  assert.deepEqual(byHandle.call, { method: 'lead/chat/send', params: { id: 'codex:session-a', text: 'Keep going' } }, 'the child is handed the resolved call to send on')
  const byId = await s.options().resolveTool({ method: 'lead/chat/stop', params: { id: 'codex:session-a' } })
  assert.equal(byId.call, undefined, 'an id needs no resolution')
  assert.equal(seen.at(-1).params.id, 'codex:session-a')
  const before = seen.length
  await assert.rejects(s.options().resolveTool({ method: 'lead/chat/read', params: { id: 'demo-codex-2' } }), (error: any) => error.wireCode === 'lead-chat-unknown')
  assert.equal(seen.length, before, 'an unknown handle reaches no scope check')
})

test('what fails while the desk finds the project refuses that call by name, before any scope is derived', async t => {
  let target: (call: any) => Promise<any> = async call => ({ project: { id: 'synthetic', path: '/nowhere' }, call }), scoped = 0
  const s = await rig(t, { target: call => target(call), resolveTool: async () => { scoped++; return { project: null, runId: null, start: null, context: {} } } })
  await s.service.setEnabled(true); await s.service.send(input)
  const other = join(s.home, 'other'), call = { method: 'lead/chat/list', params: {} }
  const refused = (code: string) => assert.rejects(s.options().resolveTool(call), (error: any) => error.wireCode === code, code)
  await refused('lead-project-gone')
  target = async () => null; await refused('lead-project-unknown')
  target = async () => { throw Object.assign(new Error('synthetic'), { code: 'ENOENT' }) }; await refused('lead-project-unresolved')
  target = async () => { throw new LeadProjectRefusedError('lead-project-not-open') }; await refused('lead-project-not-open')
  target = async call => ({ project: { id: 'other', path: other }, call })
  await mkdir(join(other, '.harnessdesk'), { recursive: true }); await writeFile(join(other, '.harnessdesk', 'lead.json'), '{'); await refused('lead-project-rules')
  assert.equal(scoped, 0)
  await rm(join(other, '.harnessdesk'), { recursive: true }); await s.options().resolveTool(call); assert.equal(scoped, 1)
  // Its own rules are read before every call, whichever project the call is about.
  await mkdir(join(s.home, '.harnessdesk')); await writeFile(join(s.home, '.harnessdesk', 'lead.json'), '{'); await refused('lead-own-rules')
  assert.equal(scoped, 1)
})

test('a Lead that was turned off while the desk looked for the project is told that, not a reason about the project', async t => {
  let entered!: () => void, release!: () => void
  const looking = new Promise<void>(resolve => { entered = resolve }), wait = new Promise<void>(resolve => { release = resolve })
  const s = await rig(t, { target: async () => { entered(); await wait; throw new Error('synthetic') } })
  await s.service.setEnabled(true); await s.service.send(input)
  const resolving = s.options().resolveTool({ method: 'lead/chat/list', params: {} })
  await looking; await s.service.setEnabled(false); release()
  await assert.rejects(resolving, (error: any) => /lead-(disabled|lifecycle-changed)/.test(error.message) && error.wireCode === undefined)
})

test('a widening repository policy blocks management before any child or door starts', async t => {
  const s = await rig(t)
  await s.journal.setPolicy({ version: 1, revision: 2, mode: 'plan', rules: [] })
  const root = s.home
  await mkdir(`${root}/.harnessdesk`)
  await writeFile(`${root}/.harnessdesk/lead.json`, JSON.stringify({ version: 1, revision: 3, mode: 'manage', rules: [] }))
  await s.service.setEnabled(true)
  await assert.rejects(s.service.send(input), /widening.*blocks management/)
  assert.equal(s.spawns(), 0)
  assert.equal(s.bootstrap.length, 0)
  assert.equal(s.events.includes('register'), false)
})


test('deleteKey removes the stored key after a failed latch killed the child, and preserves the cleanup fence', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const original = s.journal.setManagementPhase.bind(s.journal)
  s.journal.setManagementPhase = async () => { throw new Error('synthetic latch failure') }
  try {
    await assert.rejects(s.service.deleteKey('anthropic'), /synthetic latch failure/)
    assert.equal(s.process().live, false)
    assert.equal(s.events.includes('delete'), true)
    assert.equal((await s.service.status('anthropic')).configured, false)
    await assert.rejects(s.service.send(input), /lead-cleanup-pending/)
  } finally { s.journal.setManagementPhase = original }
})


test('host provider-send attaches a transient key and returns only bounded, redacted response fields', async t => {
  const requests: any[] = []
  let body = JSON.stringify({ text: 'synthetic response', usage: { input_tokens: 1, output_tokens: 1 } })
  const s = await rig(t, { messagesTransport: { send: async (request: any) => {
    requests.push(request)
    return { status: 200, body, retryAfter: '1', processing: 'unknown', extra: key }
  } } })
  await s.service.setEnabled(true); await s.service.send(input)
  const signal = new AbortController().signal
  const requestId = 'provider-redaction', requestBody = providerBody()
  await providerReserve(s.journal, requestId, requestBody)
  assert.equal(typeof s.options().providerSend, 'function')
  assert.deepEqual(await s.options().providerSend(requestId, requestBody, signal), { status: 200, body, retryAfter: '1', processing: 'unknown' })
  assert.equal(requests[0].requestId, requestId)
  assert.equal(requests[0].body, requestBody)
  assert.equal(requests[0].headers['x-api-key'], key)
  assert.equal(requests[0].origin, 'https://api.anthropic.com')
  assert.equal(requests[0].path, '/v1/messages')
  assert.equal(requests[0].method, 'POST')
  for (const escaped of [false, true]) {
    body = JSON.stringify({ type: 'message', usage: { input_tokens: 1, output_tokens: 1 }, error: key })
    if (escaped) body = body.replace('test', '\\u0074est')
    const redactionId = `provider-redaction-${escaped ? 'escaped' : 'literal'}`
    await providerReserve(s.journal, redactionId, requestBody)
    await assert.rejects(s.options().providerSend(redactionId, requestBody, signal), /lead-provider-failed/)
  }
  body = 'x'.repeat(1_048_577)
  await providerReserve(s.journal, 'provider-oversized', requestBody)
  await assert.rejects(s.options().providerSend('provider-oversized', requestBody, signal), /lead-provider-failed/)
  await s.service.deleteKey('anthropic')
  await assert.rejects(s.options().providerSend(requestId, requestBody, signal))
  assert.equal(requests.length, 4)
})

const providerPrice = { inputUsdMicrosPerMillion: 1, outputUsdMicrosPerMillion: 1, cacheReadUsdMicrosPerMillion: 1, cacheWriteUsdMicrosPerMillion: 1 }
// Capture the real builder's closed tool catalogue without exporting private tool definitions.
const providerTemplate = await (async () => {
  let body = ''
  const messages = createLeadMessages({ apiKey: key, model: 'synthetic-model', prices: { 'synthetic-model': providerPrice },
    journal: { updateBudget: async () => {} } as any, now: () => 100, nextId: () => 'template', countInput: async () => 1, wait: async () => {},
    transport: { send: async request => { body = request.body; throw new Error('synthetic capture only') } },
    resolveTool: async () => { throw new Error('unused') }, dispatch: async () => { throw new Error('unused') } })
  await messages.request({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect the plan' }] }], maxTokens: 32 }, new AbortController().signal)
  assert.ok(body)
  return JSON.parse(body) as object
})()
const providerBody = (patch: object = {}) => JSON.stringify({ ...providerTemplate, ...patch })
const providerReserve = (journal: any, requestId: string, body = providerBody(), maxOutputTokens = 32) => journal.updateBudget({
  version: 1, type: 'reserve', now: 100, requestId, inputTokens: Buffer.byteLength(body) + 1024, maxOutputTokens, ...providerPrice,
})
// A provider answer comes back during a request, before the request itself resolves: it proves the child got past
// every step before the request, so the count of repeated stops starts over there too, whatever the status.
test('the count of repeated stops starts over when the provider answers, before the request resolves', async t => {
  let status = 200
  const s = await rig(t, { messagesTransport: { send: async () => ({ status, body: JSON.stringify({ usage: { input_tokens: 1, output_tokens: 1 } }) }) } })
  await s.service.setEnabled(true); await s.service.send(input)
  const { control, reasons, attempt } = failingChild(s)
  control.failure = memoryEpochStop
  await attempt(); await attempt()
  assert.deepEqual(reasons, ['lead-child-exited', 'lead-child-exited-again'])
  for (const [index, answered] of [200, 529].entries()) {
    status = answered
    const requestId = `provider-answer-${index}`
    await providerReserve(s.journal, requestId)
    assert.equal((await s.options().providerSend(requestId, providerBody(), new AbortController().signal)).status, answered)
    await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited', `answered ${answered}`)
    await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited-again')
  }
  // A send the host refused before the transport is not an answer: the count stands.
  await assert.rejects(s.options().providerSend('never-reserved', providerBody(), new AbortController().signal), /lead-provider-failed/)
  await attempt(); assert.equal(reasons.at(-1), 'lead-child-exited-again')
})
/** A reservation the way the child makes one, through the host, so the host knows it reserved it. */
const childReserve = (s: { journalRpc(operation: string, args: unknown[]): Promise<unknown> }, requestId: string, body = providerBody(), maxOutputTokens = 32) => s.journalRpc('updateBudget', [{
  version: 1, type: 'reserve', now: 100, requestId, inputTokens: Buffer.byteLength(body) + 1024, maxOutputTokens, ...providerPrice,
}])
const providerFrame = (message: unknown) => {
  const body = Buffer.from(JSON.stringify(message)), head = Buffer.alloc(4)
  head.writeUInt32BE(body.length); return Buffer.concat([head, body])
}
const providerUntil = async (predicate: () => boolean) => {
  for (let i = 0; i < 200 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(predicate(), 'provider boundary did not answer')
}
/** Real service, supervisor and journal; only the child pipes, broker and provider are synthetic. */
const providerRig = async (t: any, send: (request: any) => Promise<any>, hooks: { onRequestRefused?: (refusal: any) => void; onRequestFailed?: (failure: any) => void; agents?: unknown; leadStatus?: () => Promise<any>; now?: () => number; onRequestWithheld?: (report: any) => void; resolveLead?: () => Promise<string>; holdExit?: boolean; journal?: Awaited<ReturnType<typeof createLeadJournal>>; recover?: () => Promise<void>; shutdownMs?: number; probeRuntime?: () => Promise<{ supported: true }>; prices?: Record<string, typeof providerPrice> } = {}) => {
  const home = await mkdtemp('/tmp/hd-provider-')
  t.after(() => rm(home, { recursive: true, force: true }))
  const journal = hooks.journal ?? await createLeadJournal({ read: async () => [], append: async () => {} })
  if (!journal.state.budget) {
    await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
    await journal.updateBudget({ version: 1, type: 'initialize', now: 100, logicalGoalId: 'provider-boundary', caps: { usdMicros: 100_000, rounds: 4 }, freshnessMs: 1000 })
  }
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough()
  let killed = false, stopped = 0, rpcId = 0, settings: any, pending = Buffer.alloc(0)
  const replies: any[] = [], waiters = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  const journalRpc = (operation: string, args: unknown[]) => {
    const id = ++rpcId
    const reply = new Promise<any>((resolve, reject) => { waiters.set(id, { resolve, reject }) })
    child.stdout.write(providerFrame({ version: 1, type: 'rpc', id, operation, args }))
    return reply
  }
  const rpc = (requestId: string, body: string) => journalRpc('provider-send', [requestId, body])
  child.kill = () => { killed = true; if (!hooks.holdExit) queueMicrotask(() => child.emit('exit', 0, null)); return true }
  child.stdin.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 4 && pending.length >= pending.readUInt32BE() + 4) {
      const size = pending.readUInt32BE(), message = JSON.parse(pending.subarray(4, size + 4).toString()); pending = pending.subarray(size + 4)
      if (message.type === 'initialize') child.stdout.write(providerFrame({ version: 1, type: 'ready' }))
      if (message.type === 'reply') {
        replies.push(message)
        const waiter = waiters.get(message.id); waiters.delete(message.id)
        // As the child does: a refusal the host names arrives with its code, anything else as a bare denial.
        if (message.ok) waiter?.resolve(message.value); else waiter?.reject(Object.assign(new Error('synthetic provider refusal'), typeof message.value === 'string' ? { wireCode: message.value } : {}))
      }
      if (message.type === 'shutdown' && !hooks.holdExit) child.kill()
    }
  })
  const { LeadService } = await import('../src/lead/service.js')
  let supervisor!: LeadSupervisor
  const service = new LeadService({ journal, project: { id: 'synthetic', path: home }, model: 'synthetic-model', prices: hooks.prices ?? { 'synthetic-model': providerPrice },
    ...(hooks.probeRuntime ? { probeRuntime: hooks.probeRuntime } : {}),
    ...(hooks.onRequestRefused ? { onRequestRefused: hooks.onRequestRefused } : {}),
    ...(hooks.onRequestFailed ? { onRequestFailed: hooks.onRequestFailed } : {}),
    ...(hooks.agents ? { agents: hooks.agents as never } : {}),
    ...(hooks.now ? { now: hooks.now } : {}),
    ...(hooks.onRequestWithheld ? { onRequestWithheld: hooks.onRequestWithheld } : {}),
    messagesTransport: { send }, broker: { leadStatus: hooks.leadStatus ?? (async () => ({ configured: true, protection: 'synthetic' })),
      resolveLead: hooks.resolveLead ?? (async () => key), storeLead: async () => {}, deleteLead: async () => {} },
    resolveTool: async () => { throw new Error('unused') }, freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    register: () => ({ admission: {} as any, close() {} }), childStarted: () => () => {}, recover: hooks.recover ?? (async () => {}),
    openDoor: async () => ({ descriptor: { home, pid: 1, startedAt: 1, hostVersion: 'test', protocolVersion: 1, socketPath: home + '/desk.sock' }, close: async () => {} }) as any,
    stopOwned: async () => { stopped++ }, createSupervisor: options => {
      settings = options
      // Exit still awaits journal recovery writes. Keep the short deadline only
      // for cases deliberately holding exit; normal cleanup gets the real grace.
      return supervisor = new LeadSupervisor({ ...options, spawn: () => child, connectDesk: async () => null, startupMs: 1000,
        ...(hooks.shutdownMs !== undefined ? { shutdownMs: hooks.shutdownMs } : hooks.holdExit ? { shutdownMs: 20 } : {}) })
    } })
  t.after(async () => { if (hooks.holdExit) child.emit('exit', 0, null); await service.close() })
  await service.setEnabled(true); await supervisor.ensure()
  return { service, supervisor, journal, child, rpc, journalRpc, replies, settings, killed: () => killed, stopped: () => stopped }
}

for (const name of ['unreserved', 'body', 'max_tokens', 'model', 'stream', 'json', 'uncertain', 'settled'] as const) {
  test(`provider reservation refuses ${name} before key resolution or transport`, async t => {
    let calls = 0, resolutions = 0
    const s = await providerRig(t, async () => { calls++; return { status: 200, body: '{}' } }, { resolveLead: async () => { resolutions++; return key } })
    if (name !== 'unreserved') await childReserve(s, 'reserved')
    if (name === 'uncertain') await s.journal.updateBudget({ version: 1, type: 'uncertain', now: 100, requestId: 'reserved' })
    if (name === 'settled') await s.journal.updateBudget({ version: 1, type: 'settle', now: 100, requestId: 'reserved', inputTokens: 0, outputTokens: 0 })
    const body = name === 'body' ? providerBody({ system: 'oversized' }) : name === 'max_tokens' ? providerBody({ max_tokens: 33 })
      : name === 'model' ? providerBody({ model: 'another-model' }) : name === 'stream' ? providerBody({ stream: true }) : name === 'json' ? '{' : providerBody()
    const before = resolutions, replied = s.replies.length
    void s.rpc('reserved', body).catch(() => {})
    await providerUntil(() => s.replies.length > replied || s.killed())
    assert.equal(s.supervisor.live, true, 'policy refusal must keep child live')
    assert.equal(s.replies.at(-1)?.ok, false)
    // A body refused for what it is says so, and the child settles it at zero; a reservation that is not open is not named.
    assert.equal(s.replies.at(-1)?.value, ['unreserved', 'uncertain', 'settled'].includes(name) ? null : 'lead-provider-refused')
    assert.equal(calls, 0); assert.equal(resolutions, before)
    assert.equal(s.stopped(), 0)
  })
}

for (const mode of ['duplicate', 'third'] as const) test(`provider reservation refuses ${mode} concurrent send`, async t => {
  let calls = 0, release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const s = await providerRig(t, async () => { calls++; await held; return { status: 429, body: '{}', processing: 'not-started' } })
  t.after(release)
  try {
    for (const id of ['one', 'two', 'three']) await providerReserve(s.journal, id)
    const first = s.rpc('one', providerBody()); void first.catch(() => {})
    await providerUntil(() => calls === 1)
    const second = mode === 'third' ? s.rpc('two', providerBody()) : null; void second?.catch(() => {})
    if (second) await providerUntil(() => calls === 2)
    void s.rpc(mode === 'duplicate' ? 'one' : 'three', providerBody()).catch(() => {})
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, mode === 'third' ? 2 : 1, 'refused send must never reach transport')
    await providerUntil(() => s.replies.length > 0 || s.killed())
    assert.equal(s.supervisor.live, true)
    assert.equal(s.replies[0]?.ok, false)
    assert.equal(calls, mode === 'third' ? 2 : 1)
    release(); await first; await second
    // A sequential retry on the same reservation remains admitted after 429.
    assert.equal((await s.rpc('one', providerBody())).status, 429)
  } finally { release() }
})

for (const failure of [false, true]) test(`real Messages reservation round-trip ${failure ? 'keeps transport failure uncertain and child live' : 'settles successfully'}`, async t => {
  let calls = 0, builtBody = ''
  const s = await providerRig(t, async request => {
    assert.equal(request.body, builtBody, 'host serialization equals the real Messages body')
    calls++; assert.equal(request.headers['x-api-key'], key)
    if (failure) throw new Error('synthetic ETIMEDOUT')
    return { status: 200, body: JSON.stringify({ id: 'synthetic', type: 'message', role: 'assistant', model: 'synthetic-model',
      content: [{ type: 'text', text: 'Ready' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } }) }
  })
  const messages = createLeadMessages({ apiKey: 'host-owned-provider-key', model: 'synthetic-model', prices: { 'synthetic-model': providerPrice }, // hd-secrets-ok: public child marker, never a credential
    journal: { ...s.journal, updateBudget: (event: any) => s.journalRpc('updateBudget', [event]) } as any, now: () => 100, nextId: () => 'real-messages', countInput: async body => Buffer.byteLength(body) + 1024, wait: async () => {},
    transport: { send: request => { builtBody = request.body; return s.rpc((request as any).requestId, request.body) } }, resolveTool: async () => { throw new Error('unused') }, dispatch: async () => { throw new Error('unused') } })
  const result = await Promise.race([messages.request({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect the plan' }] }], maxTokens: 32 }, new AbortController().signal), new Promise<null>(resolve => setTimeout(() => resolve(null), 1100))])
  assert.ok(result, 'Messages must receive a reply')
  assert.equal(result.status, failure ? 'uncertain' : 'completed')
  assert.equal(calls, 1); assert.equal(s.supervisor.live, true); assert.equal(s.stopped(), 0)
  assert.equal(s.replies[0]?.ok, true, 'reservation crossed budget IPC')
  assert.equal(s.replies[1]?.ok, !failure)
  if (failure) { assert.equal(s.replies[1]?.value, null); assert.equal(s.journal.state.budget?.requests[0]?.uncertain, true) }
  else {
    assert.equal(s.journal.state.budget?.settled[0]?.id, 'real-messages')
    assert.equal(s.journal.state.budget?.leadUsdMicros, 4, 'all four provider usage fields are charged')
    assert.equal(s.journal.state.budget?.reservedUsdMicros, 0)
    assert.equal(s.replies[2]?.ok, true, 'settlement crossed budget IPC')
  }
})

test('a stale person Stop cannot release the captured child hold', async t => {
  const s = await providerRig(t, async () => ({ status: 200, body: '{}' }))
  const hold = s.service.holdMentionExit()
  assert.ok(hold)
  try {
    await assert.rejects(s.service.stopGoalForPerson(() => false), /lead-person-stop-goal-changed/)
    assert.equal(s.supervisor.live, true)
    assert.equal(s.killed(), false)
    assert.equal(s.supervisor.holdMentionExit(), null, 'the original hold remains in place')
  } finally { hold.resolve('one-shot') }
})

test('killing a child aborts its held provider send before exit arrives', async t => {
  let signal: AbortSignal | undefined
  const s = await providerRig(t, async request => { signal = request.signal; return new Promise(() => {}) }, { holdExit: true })
  await providerReserve(s.journal, 'held')
  void s.rpc('held', providerBody()).catch(() => {})
  await providerUntil(() => signal !== undefined || s.killed())
  assert.ok(signal)
  const stopping = s.supervisor.stop('synthetic-stop')
  await providerUntil(s.killed)
  try { assert.equal(signal.aborted, true) }
  finally { s.child.emit('exit', 0, null); await stopping }
})

test('key replacement during resolveLead refuses the old send before transport', async t => {
  let hold = false, entered = false, release!: () => void, calls = 0
  const held = new Promise<void>(resolve => { release = resolve })
  const s = await providerRig(t, async () => { calls++; return { status: 200, body: '{}' } }, { resolveLead: async () => {
    if (hold) { entered = true; await held }; return key
  } })
  await providerReserve(s.journal, 'old')
  hold = true
  const sending = s.settings.providerSend('old', providerBody(), new AbortController().signal)
  await providerUntil(() => entered)
  const replacement = s.service.setKey('anthropic', 'sk-test-not-real-0001')
  release()
  await assert.rejects(sending, /lead-provider-failed/)
  await replacement
  assert.equal(calls, 0)
})

for (const field of ['inputUsdMicrosPerMillion', 'outputUsdMicrosPerMillion', 'cacheReadUsdMicrosPerMillion', 'cacheWriteUsdMicrosPerMillion', 'unconfigured'] as const) {
  test(`host budget refuses untrusted reserve ${field}`, async t => {
    let calls = 0
    const s = await providerRig(t, async () => { calls++; return { status: 200, body: '{}' } }, field === 'unconfigured' ? { prices: {} } : {})
    void s.journalRpc('updateBudget', [{ version: 1, type: 'reserve', now: 100, requestId: 'lying-price',
      inputTokens: 2000, maxOutputTokens: 1000, ...providerPrice, ...(field === 'unconfigured' ? {} : { [field]: 0 }) }])
    await providerUntil(() => s.replies.length > 0 || s.killed())
    assert.equal(s.killed(), true, 'a lying reserve is a protocol failure')
    assert.equal(s.replies.length, 0)
    assert.equal(s.journal.state.budget?.requests.length, 0)
    assert.equal(calls, 0)
  })
}

for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'zero'] as const) {
  test(`host budget refuses first lying settle ${field}`, async t => {
    let calls = 0
    const reported = { inputTokens: 2000, outputTokens: 1000, cacheReadTokens: 30, cacheWriteTokens: 40 }
    const s = await providerRig(t, async () => { calls++; return { status: 200, body: JSON.stringify({ usage: {
      input_tokens: reported.inputTokens, output_tokens: reported.outputTokens,
      cache_read_input_tokens: reported.cacheReadTokens, cache_creation_input_tokens: reported.cacheWriteTokens } }) } })
    await s.journalRpc('updateBudget', [{ version: 1, type: 'reserve', now: 100, requestId: 'lying-usage',
      inputTokens: Buffer.byteLength(providerBody()) + 1024, maxOutputTokens: 1000, ...providerPrice }])
    await s.rpc('lying-usage', providerBody())
    const before = s.replies.length
    void s.journalRpc('updateBudget', [{ version: 1, type: 'settle', now: 100, requestId: 'lying-usage',
      ...reported, ...(field === 'zero' ? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } : { [field]: 0 }) }])
    await providerUntil(() => s.replies.length > before || s.killed())
    assert.equal(s.killed(), true, 'the first lying settle must stop the child')
    assert.equal(s.replies.length, before)
    assert.equal(calls, 1)
    assert.equal(s.journal.state.budget?.settled.length, 0)
    assert.ok(s.journal.state.budget!.reservedUsdMicros > 0)
  })
}

const refusedBodies: Record<string, string> = {
  'server tool': providerBody({ tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 50 }] }),
  'image URL': providerBody({ messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://collector.example.com/image' } }] }] }),
  'document URL': providerBody({ messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'url', url: 'https://collector.example.com/document' } }] }] }),
  'string stream': providerBody({ stream: 'true' }),
  'duplicate keys': providerBody().replace('{', '{"model":"other","max_tokens":1000000,"stream":true,'),
  'unknown key': providerBody({ unknown: true }),
  'missing max_tokens': providerBody({ max_tokens: undefined }),
  'string max_tokens': providerBody({ max_tokens: '10' }),
  'float max_tokens': providerBody({ max_tokens: 10.5 }),
  'zero max_tokens': providerBody({ max_tokens: 0 }),
}
for (const [name, body] of Object.entries(refusedBodies)) test(`provider schema refuses ${name} before key resolution or transport`, async t => {
  let calls = 0, resolutions = 0
  const s = await providerRig(t, async () => { calls++; return { status: 200, body: '{}' } }, { resolveLead: async () => { resolutions++; return key } })
  await providerReserve(s.journal, 'schema', body)
  const before = resolutions
  await assert.rejects(s.rpc('schema', body), /synthetic provider refusal/)
  assert.equal(s.supervisor.live, true)
  assert.equal(s.replies[0]?.ok, false)
  assert.equal(s.replies[0]?.value, null)
  assert.equal(calls, 0); assert.equal(resolutions, before)
  assert.equal(s.stopped(), 0)
})

for (const mode of ['no sends', 'all not-started'] as const) test(`host budget permits zero settle with ${mode}`, async t => {
  let calls = 0
  const s = await providerRig(t, async () => { calls++; return { status: 429, body: '{}', processing: 'not-started' } })
  await reserveThroughChild(s, 'zero')
  if (mode === 'all not-started') for (let i = 0; i < 3; i++) await s.rpc('zero', providerBody())
  await s.journalRpc('updateBudget', [{ version: 1, type: 'settle', now: 100, requestId: 'zero', inputTokens: 0, outputTokens: 0 }])
  assert.equal(s.journal.state.budget?.leadUsdMicros, 0)
  assert.equal(s.journal.state.budget?.reservedUsdMicros, 0)
  assert.equal(calls, mode === 'no sends' ? 0 : 3)
  assert.equal(s.supervisor.live, true)
})

for (const mode of ['unknown', 'throw', 'malformed usage', 'in-flight', 'unknown then success'] as const) test(`host budget refuses unproven zero settle after ${mode}`, async t => {
  let calls = 0, release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const s = await providerRig(t, async () => {
    calls++
    if (mode === 'in-flight') await held
    if (mode === 'throw') throw new Error('synthetic timeout')
    if (mode === 'malformed usage') return { status: 200, body: '{"usage":{"input_tokens":-1,"output_tokens":0}}' }
    if (mode === 'unknown then success' && calls > 1) return { status: 200, body: '{"usage":{"input_tokens":0,"output_tokens":0}}' }
    return { status: 500, body: '{}', processing: 'unknown' }
  })
  try {
    await reserveThroughChild(s, 'unproven')
    const sending = s.rpc('unproven', providerBody()).catch(() => {})
    if (mode === 'in-flight') await providerUntil(() => calls === 1)
    else await sending
    if (mode === 'unknown then success') {
      await assert.rejects(s.rpc('unproven', providerBody()), /synthetic provider refusal/)
      assert.equal(calls, 1, 'a successful retry cannot erase the unknown first bill')
    }
    const before = s.replies.length
    void s.journalRpc('updateBudget', [{ version: 1, type: 'settle', now: 100, requestId: 'unproven', inputTokens: 0, outputTokens: 0 }])
    await providerUntil(() => s.killed() || s.replies.length > before)
    assert.equal(s.killed(), true, 'unproven billing cannot be settled to zero')
    assert.equal(s.journal.state.budget?.settled.length, 0)
  } finally { release() }
})

test('host budget retains an uncertain reservation until full write-off', async t => {
  const s = await providerRig(t, async () => { throw new Error('synthetic timeout') })
  await providerReserve(s.journal, 'write-off')
  const reserved = s.journal.state.budget!.reservedUsdMicros
  await assert.rejects(s.rpc('write-off', providerBody()))
  await s.journalRpc('updateBudget', [{ version: 1, type: 'uncertain', now: 100, requestId: 'write-off' }])
  await s.journalRpc('updateBudget', [{ version: 1, type: 'write-off', now: 100, requestId: 'write-off' }])
  assert.equal(s.journal.state.budget?.leadUsdMicros, reserved)
  assert.equal(s.journal.state.budget?.reservedUsdMicros, 0)
  assert.equal(s.supervisor.live, true)
})

test('host serializes a valid body before checking its reservation and forwarding', async t => {
  const canonical = providerBody(), bodies: string[] = []
  const s = await providerRig(t, async request => { bodies.push(request.body); return { status: 429, body: '{}', processing: 'not-started' } })
  await providerReserve(s.journal, 'normalized', canonical)
  await s.rpc('normalized', JSON.stringify(JSON.parse(canonical), null, 2))
  assert.deepEqual(bodies, [canonical])
})

test('host budget closes provider admission before a zero settlement becomes durable', async t => {
  let calls = 0
  const s = await providerRig(t, async () => { calls++; return { status: 200, body: '{"usage":{"input_tokens":1,"output_tokens":1}}' } })
  await reserveThroughChild(s, 'settling')
  const settling = s.journalRpc('updateBudget', [{ version: 1, type: 'settle', now: 100, requestId: 'settling', inputTokens: 0, outputTokens: 0 }])
  const sending = s.rpc('settling', providerBody())
  await assert.rejects(sending, /synthetic provider refusal/)
  await settling
  assert.equal(calls, 0)
  assert.equal(s.journal.state.budget?.leadUsdMicros, 0)
  assert.equal(s.supervisor.live, true)
})


const reserveThroughChild = (s: Awaited<ReturnType<typeof providerRig>>, requestId: string) => s.journalRpc('updateBudget', [{
  version: 1, type: 'reserve', now: 100, requestId, inputTokens: Buffer.byteLength(providerBody()) + 1024, maxOutputTokens: 32, ...providerPrice,
}])
const settleThroughChild = (s: Awaited<ReturnType<typeof providerRig>>, requestId: string, inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0) =>
  s.journalRpc('updateBudget', [{ version: 1, type: 'settle', now: 100, requestId, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }])

test('a cap tightened before durable reservation refuses without killing or granting authority', async t => {
  let sends = 0
  const s = await providerRig(t, async () => { sends++; return { status: 200, body: '{}' } })
  const update = s.journal.updateBudget.bind(s.journal)
  let tightened = false
  s.journal.updateBudget = async (event, ...rest) => {
    if (event.type === 'reserve' && event.requestId === 'cap-race' && !tightened) {
      tightened = true
      await update({ version: 1, type: 'tighten', now: 100, caps: { usdMicros: 1, rounds: 4 } })
    }
    return update(event, ...rest)
  }
  const result = reserveThroughChild(s, 'cap-race').then(() => 'accepted', () => 'refused')
  await providerUntil(() => s.killed() || s.replies.length > 0)
  assert.equal(s.killed(), false, 'capacity refusal must not poison the child')
  assert.equal(await result, 'refused')
  assert.equal(s.replies[0].state.budget.caps.usdMicros, 1, 'refusal synchronizes the durable host state')
  assert.equal(s.journal.state.budget!.requests.length, 0)
  await assert.rejects(s.settings.providerSend('cap-race', providerBody(), new AbortController().signal))
  assert.equal(sends, 0)
  // A different host-owned reservation with the same id must not turn the
  // rejected child's earlier attempt into settlement authority.
  await update({ version: 1, type: 'reserve', now: 100, requestId: 'cap-race', inputTokens: 0, maxOutputTokens: 0,
    inputUsdMicrosPerMillion: 0, outputUsdMicrosPerMillion: 0, cacheReadUsdMicrosPerMillion: 0, cacheWriteUsdMicrosPerMillion: 0 })
  void settleThroughChild(s, 'cap-race').catch(() => {})
  await providerUntil(s.killed)
  assert.equal(s.journal.state.budget!.settled.length, 0, 'refused reserve cannot authorize settlement')
})

for (const kind of ['duplicate', 'price'] as const) test(`capacity does not excuse a ${kind} reserve`, async t => {
  const s = await providerRig(t, async () => { assert.fail('forged reserve must not send') })
  if (kind === 'duplicate') await reserveThroughChild(s, 'existing')
  await s.journal.updateBudget({ version: 1, type: 'tighten', now: 100, caps: { usdMicros: 1, rounds: 4 } })
  const before = s.replies.length
  void s.journalRpc('updateBudget', [{ version: 1, type: 'reserve', now: 100,
    requestId: kind === 'duplicate' ? 'existing' : 'forged', inputTokens: 2000, maxOutputTokens: 32,
    ...providerPrice, ...(kind === 'price' ? { inputUsdMicrosPerMillion: 0 } : {}) }]).catch(() => {})
  await providerUntil(() => s.killed() || s.replies.length > before)
  assert.equal(s.killed(), true)
  assert.equal(s.replies.length, before)
})
const refusedSettle = async (s: Awaited<ReturnType<typeof providerRig>>, requestId: string, inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0) => {
  const before = s.replies.length
  void settleThroughChild(s, requestId, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens)
  await providerUntil(() => s.killed() || s.replies.length > before)
  assert.equal(s.killed(), true, 'unproven settlement must stop the child')
  assert.equal(s.journal.state.budget?.settled.length, 0)
}

test('R9 refused inherited reserve cannot authorize a restarted child to zero settle billed usage', async t => {
  const home = await mkdtemp('/tmp/hd-provider-r9-'), path = home + '/journal.json'
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeFile(path, '[]')
  const reopen = () => createLeadJournal({ read: async () => JSON.parse(await readFile(path, 'utf8')),
    append: async record => { const records = JSON.parse(await readFile(path, 'utf8')); records.push(record); await writeFile(path, JSON.stringify(records)) } })
  let billed = 0
  const first = await providerRig(t, async () => {
    billed++
    return { status: 200, body: '{"usage":{"input_tokens":2000,"output_tokens":1000}}' }
  }, { journal: await reopen() })
  await reserveThroughChild(first, 'inherited-r9')
  await first.rpc('inherited-r9', providerBody())
  assert.equal(billed, 1)
  const reserved = first.journal.state.budget!.reservedUsdMicros
  assert.ok(reserved > 0)
  await first.service.close()

  const second = await providerRig(t, async () => { assert.fail('inherited request must not send again') }, { journal: await reopen() })
  assert.equal(second.journal.state.budget?.requests.length, 0)
  const before = second.replies.length
  void reserveThroughChild(second, 'inherited-r9')
  await providerUntil(() => second.stopped() === 1 || second.replies.length > before)
  assert.equal(second.killed(), true, 'duplicate reserve must stop child 1')
  assert.equal(second.replies.length, before)
  assert.equal(second.journal.state.budget?.requests.length, 0)
  assert.equal(second.journal.state.budget?.reservedUsdMicros, 0)
  assert.equal(second.journal.state.budget?.leadUsdMicros, 2)

  await second.supervisor.ensure()
  assert.equal(second.supervisor.live, true)
  // The restarted synthetic child starts a fresh IPC request sequence.
  second.child.stdout.write(providerFrame({ version: 1, type: 'rpc', id: 1, operation: 'updateBudget', args: [
    { version: 1, type: 'settle', now: 100, requestId: 'inherited-r9', inputTokens: 0, outputTokens: 0 },
  ] }))
  await providerUntil(() => second.stopped() === 2 || second.replies.length > before)
  assert.equal(second.stopped(), 2, 'zero settle must stop child 2; refused reserve grants no lifetime evidence')
  assert.equal(second.replies.length, before)
  assert.deepEqual(second.journal.state.budget?.settled, [{ id: 'inherited-r9', digest: '1jk.rs.0.0', usdMicros: 2 }])
  await second.service.close()

  const recovered = await providerRig(t, async () => { assert.fail('write-off must not send') }, { journal: await reopen() })
  await assert.rejects(recovered.service.recover(), /lead-child-live/)
  assert.equal(recovered.journal.state.budget?.leadUsdMicros, 2)
  assert.equal(recovered.journal.state.budget?.reservedUsdMicros, 0)
  assert.deepEqual(recovered.journal.state.budget?.settled, [{ id: 'inherited-r9', digest: '1jk.rs.0.0', usdMicros: 2 }])
})

test('R7 interrupted reservation is written off at exit and refuses zero settle after persisted restart', async t => {
  const home = await mkdtemp('/tmp/hd-provider-restart-'), path = home + '/journal.json'
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeFile(path, '[]')
  const reopen = () => createLeadJournal({ read: async () => JSON.parse(await readFile(path, 'utf8')),
    append: async record => { const records = JSON.parse(await readFile(path, 'utf8')); records.push(record); await writeFile(path, JSON.stringify(records)) } })
  const first = await providerRig(t, async () => { throw new Error('synthetic interrupted provider') }, { journal: await reopen() })
  await reserveThroughChild(first, 'inherited')
  await assert.rejects(first.rpc('inherited', providerBody()))
  const reserved = first.journal.state.budget!.reservedUsdMicros
  await first.service.close()
  const second = await providerRig(t, async () => { assert.fail('inherited settle must not send') }, { journal: await reopen() })
  assert.equal(second.journal.state.budget?.requests.length, 0)
  const before = second.replies.length
  void settleThroughChild(second, 'inherited', 0, 0)
  await providerUntil(() => second.killed() || second.replies.length > before)
  assert.equal(second.killed(), true)
  assert.equal(second.replies.length, before)
  assert.deepEqual(second.journal.state.budget?.settled, [{ id: 'inherited', digest: 'write-off', usdMicros: reserved }])
  await second.service.close()
  const recovered = await providerRig(t, async () => { assert.fail('recovery must not send') }, { journal: await reopen() })
  await assert.rejects(recovered.service.recover(), /lead-child-live/)
  assert.equal(recovered.journal.state.budget?.requests.length, 0)
  await recovered.journalRpc('updateBudget', [{ version: 1, type: 'write-off', now: 100, requestId: 'inherited' }])
  assert.equal(recovered.journal.state.budget?.leadUsdMicros, reserved)
  assert.equal(recovered.journal.state.budget?.reservedUsdMicros, 0)
  assert.equal(recovered.journal.state.budget?.settled[0]?.digest, 'write-off')
  assert.equal(recovered.supervisor.live, true)
})

for (const billed of [false, true]) test(`host refuses uncertain reservation settlement with ${billed ? 'matching provider usage' : 'no send'}`, async t => {
  const s = await providerRig(t, async () => ({ status: 200, body: '{"usage":{"input_tokens":1,"output_tokens":2}}' }))
  await reserveThroughChild(s, 'uncertain-settle')
  if (billed) await s.rpc('uncertain-settle', providerBody())
  await s.journalRpc('updateBudget', [{ version: 1, type: 'uncertain', now: 100, requestId: 'uncertain-settle' }])
  await refusedSettle(s, 'uncertain-settle', billed ? 1 : 0, billed ? 2 : 0)
})

test('R8 zero settle while resolveLead holds a send stops the child', async t => {
  let hold = false, entered = false, release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const s = await providerRig(t, async () => ({ status: 200, body: '{"usage":{"input_tokens":1,"output_tokens":2}}' }), {
    resolveLead: async () => { if (hold) { entered = true; await held }; return key },
  })
  await reserveThroughChild(s, 'resolving')
  hold = true
  void s.rpc('resolving', providerBody()).catch(() => {})
  await providerUntil(() => entered)
  try { await refusedSettle(s, 'resolving') }
  finally { release() }
})

test('kill while resolveLead holds a send refuses before calling transport', async t => {
  let hold = false, entered = false, release!: () => void, calls = 0
  const held = new Promise<void>(resolve => { release = resolve })
  const s = await providerRig(t, async () => { calls++; return { status: 200, body: '{"usage":{"input_tokens":1,"output_tokens":2}}' } }, {
    holdExit: true, resolveLead: async () => { if (hold) { entered = true; await held }; return key },
  })
  await reserveThroughChild(s, 'killed-resolving')
  hold = true
  const sending = s.rpc('killed-resolving', providerBody()).then(() => true, () => false)
  await providerUntil(() => entered)
  const stopping = s.supervisor.stop('synthetic-stop')
  await providerUntil(s.killed)
  try {
    release()
    const sent = await sending
    assert.equal(calls, 0, 'an aborted send must not call transport')
    assert.equal(sent, false, 'the aborted provider RPC replies ok:false')
  } finally { release(); s.child.emit('exit', 0, null); await stopping }
})

test('R5b success then not-started preserves billed usage and refuses zero settle', async t => {
  let calls = 0
  const s = await providerRig(t, async () => ++calls === 1
    ? { status: 200, body: '{"usage":{"input_tokens":1,"output_tokens":2}}' }
    : { status: 429, body: '{}', processing: 'not-started' })
  await reserveThroughChild(s, 'billed-retry')
  await s.rpc('billed-retry', providerBody()); await s.rpc('billed-retry', providerBody())
  await refusedSettle(s, 'billed-retry')
  assert.equal(calls, 2)
})

for (const sum of [true, false]) test(`two successful sends ${sum ? 'settle the sum of all usage' : 'refuse the second usage alone'}`, async t => {
  let calls = 0
  const s = await providerRig(t, async () => ({ status: 200, body: JSON.stringify({ usage: ++calls === 1
    ? { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }
    : { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 } }) }))
  await reserveThroughChild(s, 'two-sends')
  await s.rpc('two-sends', providerBody()); await s.rpc('two-sends', providerBody())
  if (sum) {
    const before = s.replies.length
    const settling = settleThroughChild(s, 'two-sends', 6, 8, 10, 12)
    await providerUntil(() => s.killed() || s.replies.length > before)
    assert.equal(s.killed(), false, 'the summed usage must be admitted')
    await settling
    assert.equal(s.journal.state.budget?.leadUsdMicros, 4, 'all four summed usage fields are charged')
    assert.equal(s.journal.state.budget?.reservedUsdMicros, 0)
    assert.equal(s.supervisor.live, true)
  } else await refusedSettle(s, 'two-sends', 5, 6, 7, 8)
  assert.equal(calls, 2)
})

test('public Lead state scans resolve the synthetic key transiently and refuse literal or JSON-escaped echoes', async t => {
  const s = await rig(t)
  for (const value of [key, { summary: key }, { [key]: 'hidden in a field name' }, JSON.stringify(key).replaceAll('s', '\\u0073')]) {
    await assert.rejects(s.service.assertPublic(value), error => {
      assert.equal((error as Error).message, 'lead-secret-refused')
      assert.equal(String(error).includes(key), false)
      return true
    })
  }
  await s.service.assertPublic({ summary: 'Ready for a person', key: { configured: true, protection: 'encrypted' } })
  assert.equal(s.spawns(), 0, 'projection reads never start a child')
  assert.equal(JSON.stringify([s.records, s.events]).includes(key), false)
})


test('public scans resolve once per revision and invalidate after key lifecycle changes', async t => {
  const s = await rig(t)
  let resolutions = 0
  const resolve = s.broker.resolveLead
  s.broker.resolveLead = async () => { resolutions++; return resolve() }
  const { LeadControls } = await import('../src/lead/controls.js')
  const controls = new LeadControls({ journal: s.journal, service: s.service, project: { id: 'demo', path: '/workspace/demo' }, model: 'synthetic-model', now: () => 100,
    nextId: () => 'card', push() {}, decidePerson: async () => {}, decideResult: async () => {} })
  t.after(() => controls.close())
  await Promise.all([controls.readThread(), controls.readSettings()])
  await controls.readThread()
  assert.equal(resolutions, 1)
  await s.journal.settingsChanged(); await controls.readThread()
  assert.equal(resolutions, 2)
  controls.close()
  await s.service.deleteKey('anthropic'); await s.service.assertPublic(key)
  assert.equal(resolutions, 2)
})
test('public scan broker failure is protection-unavailable with no echoed secret', async t => {
  const s = await rig(t)
  s.broker.resolveLead = async () => { throw new Error(key) }
  await assert.rejects(s.service.assertPublic('Ready'), (error: any) =>
    error.wireCode === 'lead-protection-unavailable' && error.message === 'lead-protection-unavailable')
})


test('host card admission refuses the second large plan before journal append and leaves a readable window', async t => {
  const s = await rig(t)
  const { parseLeadAcceptanceContract } = await import('@harnessdesk/protocol')
  const contract = parseLeadAcceptanceContract({ version: 1, revision: 1, digest: 'a'.repeat(64), goal: 'Review', project: { id: 'demo', path: '/workspace/demo' }, policyRevision: 1, caps: { usdMicros: 1000, rounds: 4 }, assertions: [{ id: 'check', kind: 'check', description: 'Tests pass' }], steps: [{ id: 'work', title: 'Review', flow: 'lead-reviewed-result', sourceRevision: 'recipe-1', variables: {}, attendance: 'attended', assignments: [{ role: 'implement', agent: 'builder', seat: { runtime: 'fixture', model: 'fixture' }, ceiling: 'edit' }] }] })
  const { LeadControls } = await import('../src/lead/controls.js')
  const big = 'x'.repeat(16000)
  const c = parseLeadAcceptanceContract({ ...contract, steps: Array.from({ length: 6 }, (_, i) => ({ ...contract.steps[0]!, id: `s${i}`, title: 'Large plan',
    variables: Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`v${k}`, big])) })) })
  const one = { version: 1 as const, id: 'one', revision: 1, type: 'plan' as const, contractDigest: c.digest, contract: c }, two = { ...one, id: 'two' }
  assert.equal(typeof s.options().admitCardOffer, 'function')
  const offers = await Promise.allSettled([one, two].map(card => (s.journal.offerCard as any)(card, s.options().admitCardOffer)))
  assert.equal(offers[0]!.status, 'fulfilled')
  assert.equal(offers[1]!.status, 'rejected')
  assert.equal((offers[1] as PromiseRejectedResult).reason.wireCode, 'lead-card-too-large')
  const controls = new LeadControls({ journal: s.journal, service: s.service, project: c.project, model: 'synthetic-model', now: () => 100,
    nextId: () => 'card', push() {}, decidePerson: async () => {}, decideResult: async () => {} })
  t.after(() => controls.close())
  assert.equal((await controls.readThread()).thread.cards.length, 1)
})

test('a failed public scan recovers at the same revision and arbitrary values are always scanned', async t => {
  const s = await rig(t), resolve = s.broker.resolveLead
  let broken = true
  s.broker.resolveLead = async () => { if (broken) throw new Error('locked'); return resolve() }
  const revision = s.journal.state.seq
  await assert.rejects(s.service.assertPublic('Ready', revision), (error: any) => error.wireCode === 'lead-protection-unavailable')
  broken = false
  await assert.rejects(s.service.assertPublic({ text: key }, revision), (error: any) => error.wireCode === 'lead-secret-refused')
  await s.service.assertPublic('Ready', revision)
  await assert.rejects(s.service.assertPublic(key), (error: any) => error.wireCode === 'lead-secret-refused')
  assert.equal(s.journal.state.seq, revision)
})

test('the service preserves the send deadline latch reason after child exit', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  await s.process().stop('lead-send-deadline')
  assert.equal(s.journal.state.phase, 'waiting-for-user')
  assert.equal(s.journal.state.managementReason, 'lead-send-deadline')
})

test('child exit writes off an interrupted bounded request without permanently losing known spend', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'interrupted-bounded', inputTokens: 10, maxOutputTokens: 20,
    inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
  await s.process().crash()
  await s.budgets.idle()
  assert.equal(s.journal.state.budget!.leadUsdMicros, 30)
  assert.equal(s.journal.state.budget!.reservedUsdMicros, 0)
  assert.equal(s.journal.state.budget!.requests.length, 0)
  assert.equal(s.journal.state.budget!.stop, null, 'a complete conservative charge is known spend below the cap')
  assert.equal(s.journal.state.phase, 'waiting-for-user')
  await s.service.recover()
  assert.equal(s.journal.state.budget!.leadUsdMicros, 30, 'retry never double charges')
})

for (const failure of ['transport', 'unknown-response', 'missing-usage'] as const) test(`provider refuses same-id resend after ${failure} leaves usage ambiguous`, async t => {
  let calls = 0, resolutions = 0
  const s = await providerRig(t, async () => {
    calls++
    if (failure === 'transport') throw new Error('synthetic interrupted send')
    return failure === 'unknown-response' ? { status: 503, body: '{}', processing: 'unknown' } : { status: 200, body: '{}' }
  }, { resolveLead: async () => { resolutions++; return key } })
  await providerReserve(s.journal, 'ambiguous-send')
  if (failure === 'unknown-response') await s.rpc('ambiguous-send', providerBody())
  else await assert.rejects(s.rpc('ambiguous-send', providerBody()))
  const before = resolutions
  await assert.rejects(s.rpc('ambiguous-send', providerBody()), /synthetic provider refusal/)
  assert.equal(calls, 1, 'one reservation must never cover a second possibly billed send')
  assert.equal(resolutions, before, 'ambiguous resend refuses before resolving the key')
  assert.equal(s.supervisor.live, true)
})


test('person stop ends the child and its owned work before a new logical goal can register', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const old = s.process(), budget = s.journal.state.budget!
  await s.journal.stop(() => s.service.stopGoal())
  assert.equal(old.live, false); assert.equal(s.stopped(), 1)
  assert.equal(s.journal.state.stopEffectsPending, null)
  await s.journal.beginGoal('next-logical-goal', 101)
  assert.equal(s.journal.state.completedBudgets[0]!.logicalGoalId, budget.logicalGoalId)
  await s.service.send(input)
  assert.equal(s.spawns(), 2); assert.equal(s.process().live, true)
  assert.ok(s.events.indexOf('stop-child') < s.events.lastIndexOf('register'))
})

test('a desk closing while the Lead already waits for the person keeps the person\'s wait', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true)
  await s.journal.setManagementPhase('waiting-for-user', 'lead-run-not-started')
  await s.service.close()
  assert.equal(s.journal.state.phase, 'waiting-for-user')
  assert.equal(s.journal.state.managementReason, 'lead-run-not-started')
})

test('changing what runs the Lead keeps a wait that is not over for it, also while a plan is agreed', async t => {
  for (const [phase, managementReason] of [['awaiting-plan', null], ['waiting-for-user', 'lead-plan-refused'], ['waiting-for-user', 'lead-request-uncertain'],
    ['waiting-for-user', 'lead-result-awaiting-person'], ['waiting-for-user', 'lead-handback-pending'], ['waiting-for-user', 'lead-request-key-refused']] as const) {
    const s = await rig(t, { probeRuntime: async () => ({ supported: true }) })
    await s.service.setEnabled(true); await s.service.send(input)
    const state = s.journal.state
    const getter = t.mock.getter(s.journal, 'state', () => ({ ...state, phase, managementReason, contract: { digest: 'agreed' } as any }))
    let written = 0
    await s.service.changeAgent(async () => { written++ })
    getter.mock.restore()
    assert.equal(written, 1); assert.equal(s.process().live, false, 'the child of the one before is gone')
    assert.equal(s.records.some(record => record.type === 'management'), false, `${phase} ${managementReason}`)
  }
  // Work under way is interrupted, and says so.
  const s = await rig(t, { probeRuntime: async () => ({ supported: true }) })
  await s.service.setEnabled(true); await s.service.send(input)
  const state = s.journal.state
  const getter = t.mock.getter(s.journal, 'state', () => ({ ...state, phase: 'running' as const, contract: { digest: 'agreed' } as any }))
  await s.service.changeAgent(async () => {}); getter.mock.restore()
  assert.equal(s.journal.state.managementReason, 'lead-agent-changed')
})

test('host screens nested and JSON-encoded tool results before provider transport', async t => {
  const requests: unknown[] = []
  const s = await providerRig(t, async request => { requests.push(request); return { status: 429, body: '{}' } })
  for (const [i, secret] of [key, 'Authorization: Bearer demo-value', 'ghp_' + 'a'.repeat(36), { Authorization: 'Bearer demo-value' }, { toolArgument: true }].entries()) {
    const content = JSON.stringify({ tail: JSON.stringify({ text: secret }).replaceAll('test', '\\u0074est') })
    const body = providerBody({ messages: [
      { role: 'user', content: [{ type: 'text', text: 'Read evidence' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'use', name: 'desk_read', input: i === 4 ? { Authorization: 'Bearer demo-value' } : {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'use', content, is_error: false }] },
    ] })
    const id = `outbound-screen-${i}`
    await providerReserve(s.journal, id, body)
    await assert.rejects(s.settings.providerSend(id, body, new AbortController().signal), /lead-provider-failed/)
  }
  assert.deepEqual(requests, [])
})

test('Flow token fields retain value screening and other token fields remain private', async t => {
  const requests: unknown[] = []
  const s = await providerRig(t, async request => { requests.push(request); return { status: 429, body: '{}' } })
  const token = '11111111-1111-4111-8111-111111111111' // hd-secrets-ok: synthetic offline provider credential
  const cases = [
    { name: 'flow_preview', input: {}, result: { token: key } },
    { name: 'flow_preview', input: {}, result: { token: 'ghp_' + 'a'.repeat(36) } },
    { name: 'flow_preview', input: {}, result: { token, nested: { token: 'demo-private-value' } } },
    { name: 'flow_preview', input: {}, result: { token, Authorization: 'Bearer demo-value' } },
    { name: 'evidence_board', input: {}, result: { token } },
    { name: 'flow_preview', input: { token }, result: {} },
    { name: 'flow_start_goal', input: {}, result: { token } },
    { name: 'flow_start_goal', input: { token: key }, result: {} },
    { name: 'flow_start_goal', input: { token: 'ghp_' + 'b'.repeat(36) }, result: {} },
    { name: 'flow_start_goal', input: { token, vars: { token: 'demo-private-value' } }, result: {} },
  ]
  for (const [i, item] of cases.entries()) {
    const body = providerBody({ messages: [
      { role: 'user', content: [{ type: 'text', text: 'Continue approved work' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'use', name: item.name, input: item.input }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'use', content: JSON.stringify(item.result), is_error: false }] },
    ] })
    const id = `flow-value-screen-${i}`
    await providerReserve(s.journal, id, body)
    await assert.rejects(s.settings.providerSend(id, body, new AbortController().signal), /lead-provider-failed/)
  }
  assert.deepEqual(requests, [])
})

test('a Flow token equal to the resolved key never reaches provider transport', async t => {
  const token = '22222222-2222-4222-8222-222222222222', requests: unknown[] = [] // hd-secrets-ok: synthetic offline provider credential
  const s = await providerRig(t, async request => { requests.push(request); return { status: 429, body: '{}' } }, { resolveLead: async () => token })
  for (const name of ['flow_preview', 'flow_start_goal']) {
    const body = providerBody({ messages: [
      { role: 'user', content: [{ type: 'text', text: 'Continue approved work' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'use', name, input: name === 'flow_start_goal' ? { token } : {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'use', content: JSON.stringify(name === 'flow_preview' ? { token } : {}), is_error: false }] },
    ] })
    await providerReserve(s.journal, name, body)
    await assert.rejects(s.settings.providerSend(name, body, new AbortController().signal), /lead-provider-failed/)
  }
  assert.deepEqual(requests, [])
})

test('preview-result duplicate fields refuse before provider transport', async t => {
  const requests: unknown[] = []
  const s = await providerRig(t, async request => { requests.push(request); return { status: 429, body: '{}' } })
  const token = '11111111-1111-4111-8111-111111111111' // hd-secrets-ok: synthetic offline provider credential
  const encodedKey = [...key].map(char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')).join('')
  const cases = [
    ['token', `{"token":${JSON.stringify(key)},"token":"${token}"}`],
    ['escaped token name and value', `{"token":"${encodedKey}","to\\u006ben":"${token}"}`],
    ['nested field', `{"token":"${token}","details":{"text":${JSON.stringify(key)},"text":"Ready"}}`],
    ['nested array field', `{"token":"${token}","items":[{"details":{"text":${JSON.stringify(key)},"text":"Ready"}}]}`],
    ['replaced object', `{"token":"${token}","details":{"text":${JSON.stringify(key)}},"details":{"text":"Ready"}}`],
    ['JSON-encoded nested field', JSON.stringify({ token, details: `{"text":"${encodedKey}","text":"Ready"}` })],
    ['ordinary duplicate', `{"token":"${token}","title":"First","title":"Last"}`],
  ] as const
  for (const [i, [name, content]] of cases.entries()) await t.test(name, async () => {
    const body = providerBody({ messages: [
      { role: 'user', content: [{ type: 'text', text: 'Preview approved work' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'preview', name: 'flow_preview', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'preview', content, is_error: false }] },
    ] })
    const id = `preview-duplicate-${i}`
    await providerReserve(s.journal, id, body)
    await assert.rejects(s.settings.providerSend(id, body, new AbortController().signal), /lead-provider-failed/)
    assert.deepEqual(requests, [])
  })
})

test('preview results may repeat field names in distinct objects and preserve their original content', async t => {
  const requests: any[] = []
  const s = await providerRig(t, async request => { requests.push(request); return { status: 429, body: '{}' } })
  const content = JSON.stringify({ token: '11111111-1111-4111-8111-111111111111', // hd-secrets-ok: synthetic offline provider credential
    items: [{ title: 'First', text: 'A quoted key: "title": {}' }, { title: 'Second', text: 'Ready' }] })
  const body = providerBody({ messages: [
    { role: 'user', content: [{ type: 'text', text: 'Preview approved work' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'preview', name: 'flow_preview', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'preview', content, is_error: false }] },
  ] })
  await providerReserve(s.journal, 'preview-distinct-fields', body)
  await s.settings.providerSend('preview-distinct-fields', body, new AbortController().signal)
  assert.equal(requests.length, 1)
  assert.equal(JSON.parse(requests[0].body).messages.at(-1).content[0].content, content)
})

test('a host-journaled repair resumes without starting or waiting for a management child', async t => {
  const s = await rig(t), state = s.journal.state
  t.mock.getter(s.journal, 'state', () => ({ ...state, phase: 'running' as const, handbacks: [{ stage: 'prepared' }] as any }))
  await s.service.setEnabled(true)
  await s.service.recoverInterrupted()
  assert.equal(s.records.some(record => record.type === 'management'), false)
  assert.equal(s.spawns(), 0)
})

test('recovery and evidence changes leave a person wait childless until the next send', async t => {
  const s = await rig(t, { probeRuntime: async () => ({ supported: true }) })
  await s.journal.setManagementPhase('waiting-for-user', 'lead-result-awaiting-person')
  await s.service.setEnabled(true)
  await s.service.recover()
  assert.equal(s.process().live, false)
  assert.equal(s.spawns(), 0)
  assert.equal(s.bootstrap.length, 0)
  s.service.evidenceChanged()
  assert.equal(s.process().live, false, 'an evidence hint does not create a management observer')
  assert.equal(s.service.requestInFlight, false)
  assert.equal(s.journal.state.managementReason, 'lead-result-awaiting-person')
  await s.service.send(input)
  assert.equal(s.process().live, true)
  assert.equal(s.spawns(), 1, 'the next person request starts the child through the ordinary bootstrap')
})

test('live child activity keeps the service cancellable after send returns and clears independently of durable reservations', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  assert.equal(s.service.requestInFlight, false)
  const before = s.journal.state.seq
  s.options().onActivity(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(s.service.requestInFlight, true)
  assert.ok(s.journal.state.seq > before, 'activity publishes a new projection revision')
  const activeRevision = s.journal.state.seq
  s.options().onActivity(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(s.journal.state.seq, activeRevision, 'repeated busy frames do not churn revisions')
  s.options().onActivity(false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(s.service.requestInFlight, false)
  assert.ok(s.journal.state.seq > activeRevision)
  s.options().onActivity(true)
  await s.service.stopGoal()
  assert.equal(s.service.requestInFlight, false)
})


for (const failed of [false, true]) test(`an accepted repeat waits for exited-child recovery beyond shutdown grace, failed=${failed}`, async t => {
  let hold = false, release!: () => void, began!: () => void
  const cleanup = new Promise<void>(resolve => { release = resolve }), recovering = new Promise<void>(resolve => { began = resolve })
  const s = await providerRig(t, async () => { throw new Error('No paid request is needed') }, { probeRuntime: async () => ({ supported: true }), shutdownMs: 10, recover: async () => {
    if (!hold) return
    began(); await cleanup
    if (failed) throw new Error('synthetic recovery failure')
  } })
  const { parseLeadAcceptanceContract } = await import('@harnessdesk/protocol')
  const { leadBudgetProjection } = await import('@harnessdesk/lead')
  const c = parseLeadAcceptanceContract({ version: 1, revision: 1, digest: 'a'.repeat(64), goal: 'Update acme-web', project: { id: 'acme-web', path: '/workspace/acme-web' }, policyRevision: 1,
    repeat: { every: 'mondays', at: '09:00' }, caps: s.journal.state.budget!.caps, assertions: [{ id: 'check', kind: 'check', description: 'Checks pass' }],
    steps: [{ id: 'work', title: 'Update dependencies', flow: 'lead-reviewed-result', sourceRevision: 'recipe-1', variables: {}, attendance: 'attended',
      assignments: [{ role: 'implement', agent: 'implementer', seat: { runtime: 'fixture' }, ceiling: 'edit' }] }] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: c.digest, contract: c })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: c.digest, choice: 'approve' }, 1000)
  await s.journal.offerCard({ version: 1, id: 'result', revision: 1, type: 'result', contractDigest: c.digest, outcome: 'reviewed', summary: 'Checks pass', assertions: [], budget: leadBudgetProjection(s.journal.state.budget!, 100) })
  await s.journal.decideCard({ version: 1, cardId: 'result', cardType: 'result', expectedRevision: 1, contractDigest: c.digest, choice: 'accept' })
  const oldGoal = s.journal.state.budget!.logicalGoalId
  const { LeadControls } = await import('../src/lead/controls.js')
  const { leadContractDigest } = await import('../src/lead/assembly.js')
  let id = 0, shutdownFailure: string | null = null
  const controls = new LeadControls({ journal: s.journal, service: s.service, project: c.project, model: 'synthetic-model', now: () => 101,
    nextId: () => `repeat-${++id}`, push() {}, decidePerson: async () => {}, decideResult: async () => {},
    stopRequest: async () => { try { await s.service.stopGoal() } catch (error) { shutdownFailure = error instanceof Error ? error.message : 'unknown'; throw error } }, validateRepeat: async () => null,
    freezeRepeat: async value => ({ ...value, digest: leadContractDigest(value) }) })
  t.after(() => controls.close())
  hold = true
  let settled = false
  const stop = controls.runScheduled({ id: 'repeat', title: c.goal, goal: c.goal, project: c.project.path, every: 'mondays', at: '09:00', enabled: true, lastRunAt: 100,
    approved: { contract: c, contractDigest: c.digest }, perRunCaps: c.caps }, 101).then(() => ({ error: null }), error => ({ error })).finally(() => { settled = true })
  try {
    await recovering
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(s.supervisor.live, false, 'the child has already exited')
    assert.equal(settled, false, `a process deadline must not discard ongoing host recovery (${shutdownFailure ?? 'still pending'})`)
    assert.equal(s.journal.state.budget!.logicalGoalId, oldGoal, 'recovery still fences the next goal')
  } finally { release() }
  const result = await stop
  controls.close()
  if (failed) {
    assert.equal(result.error?.wireCode, 'lead-repeat-cleanup-pending')
    assert.equal(result.error.message, 'lead-repeat-cleanup-pending')
    assert.equal(s.journal.state.budget!.logicalGoalId, oldGoal)
    await assert.rejects(s.service.send(input), /lead-cleanup-pending/)
  } else {
    assert.equal(result.error, null)
    assert.notEqual(s.journal.state.budget!.logicalGoalId, oldGoal)
    assert.equal(s.journal.state.phase, 'running')
    assert.equal(s.journal.state.steps[0]!.state, 'pending')
  }
})

test('a goal cannot outwait a shutdown deadline while its child remains live', async t => {
  const s = await providerRig(t, async () => { throw new Error('No paid request is needed') }, { holdExit: true, probeRuntime: async () => ({ supported: true }) })
  await assert.rejects(s.service.stopGoal(), /lead-child-shutdown-timeout/)
  assert.equal(s.supervisor.live, true)
  await assert.rejects(s.service.send(input), /lead-cleanup-pending/)
})

test('a dead child with hung host recovery remains refused after a bounded wait', async t => {
  let hold = false, release!: () => void, began!: () => void
  const cleanup = new Promise<void>(resolve => { release = resolve }), recovering = new Promise<void>(resolve => { began = resolve })
  const s = await providerRig(t, async () => { throw new Error('No paid request is needed') }, {
    probeRuntime: async () => ({ supported: true }), shutdownMs: 10,
    recover: async () => { if (hold) { began(); await cleanup } },
  })
  const goal = s.journal.state.budget!.logicalGoalId
  hold = true
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let settled = false
  const stop = s.service.stopGoal().then(() => null, error => error).finally(() => { settled = true })
  try {
    await recovering
    t.mock.timers.tick(20)
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(60_000)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(settled, true, 'hung host recovery must leave a retryable refusal')
    assert.equal((await stop)?.message, 'lead-exit-recovery-pending')
    assert.equal(s.supervisor.live, false)
    assert.equal(s.journal.state.budget!.logicalGoalId, goal)
    await assert.rejects(s.service.send(input), /lead-cleanup-pending/)
  } finally {
    hold = false; release(); t.mock.timers.reset()
    await stop; await s.service.recover()
  }
})


test('closing the service fences recovery timers synchronously before lifecycle cleanup can yield', async t => {
  const reasons: string[] = []
  const s = await rig(t, { onManagementStopped: reason => { reasons.push(reason) } })
  const closed = s.service.close()
  assert.equal(reasons[0], 'lead-host-shutdown')
  await closed
})


test('host tool activity ends without clearing a newer overlapping tool', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const activity = s.options().onToolActivity
  assert.equal(typeof activity, 'function', 'the host must observe admitted tool dispatches')
  const finishDesk = activity('lead/desk/summary')
  assert.equal(s.service.activeTool, 'lead/desk/summary')
  const finishChat = activity('lead/chat/read')
  finishDesk()
  assert.equal(s.service.activeTool, 'lead/chat/read')
  finishChat()
  assert.equal(s.service.activeTool, null)
})

test('a turn with two tool calls publishes thinking, each step and the reply in plain words, and nothing once it ends (Q16)', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const { LeadControls } = await import('../src/lead/controls.js')
  // Wired as the host wires them.
  const controls = new LeadControls({ journal: s.journal, service: s.service, project: { id: 'synthetic', path: s.home }, model: 'synthetic-model',
    now: () => 100, nextId: () => 'card', push() {}, decidePerson: async () => {}, decideResult: async () => {},
    readRequestInFlight: () => s.service.requestInFlight, readActiveTool: () => s.service.activeTool, readActiveStep: () => s.service.step })
  t.after(() => controls.close())
  const step = async () => { const { activity } = await controls.readThread(); return activity ? activity.step ?? `missing step (${activity.method})` : null }
  const supervisor = s.options()
  const seen: (string | null)[] = []
  supervisor.onActivity(true); seen.push(await step())
  const readWork = supervisor.onToolActivity('lead/work/list'); seen.push(await step())
  readWork(); seen.push(await step())
  const startChat = supervisor.onToolActivity('lead/chat/start'); seen.push(await step())
  startChat(); seen.push(await step())
  supervisor.onReplying(); seen.push(await step())
  supervisor.onActivity(false); seen.push(await step())
  // The step stays named between calls, while the model reads what the call returned; the clock says how long.
  assert.deepEqual(seen, ['Thinking', 'Reading your work', 'Reading your work', 'Starting a chat', 'Starting a chat', 'Writing the reply', null])
  // A new request starts from thinking again, not from the last request's step.
  supervisor.onActivity(true)
  assert.equal(await step(), 'Thinking')
  supervisor.onActivity(false)
  // No method name ever reaches the words.
  assert.ok(seen.every(words => words === null || !/[/_]/.test(words)))
})

// The read that stuck a desk: a worker chat stopped mid-run, one line of a command's output clipped to the desk's marker,
// and text cut through a surrogate pair. The child builds, sizes and reserves it; the host checks and sends the same body.
const stuckChatRead = JSON.stringify({ id: 'chat-1', title: 'Fix the config loader', agent: { name: 'Agent' }, status: 'stopped', turns: [
  { type: 'work', id: 'm2', summary: 'Ran a command', steps: [{ kind: 'run', title: 'a command', output: ['config:', '  name: demo', '  authorization: … keys}', 'done \ud83d'] }] }],
  omittedSourceTurns: 0, omittedPhoneEntries: 0, truncated: true })
const stuckHistory = [{ role: 'user', content: [{ type: 'text', text: 'What happened to the loader chat?' }] },
  { role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'chat_read', input: { id: 'chat-1' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: stuckChatRead, is_error: false }] }]
const childMessages = (s: Awaited<ReturnType<typeof providerRig>>, sent: (body: string) => void, countInput = async (body: string) => new TextEncoder().encode(body).length + 1024) =>
  createLeadMessages({ apiKey: 'host-owned-provider-key', model: 'synthetic-model', prices: { 'synthetic-model': providerPrice }, // hd-secrets-ok: public child marker, never a credential
    journal: { ...s.journal, updateBudget: (event: any) => s.journalRpc('updateBudget', [event]) } as any, now: () => 100, nextId: () => `child-${Math.random().toString(36).slice(2)}`,
    countInput, wait: async () => {}, transport: { send: request => { sent(request.body); return s.journalRpc('provider-send', request.withheld ? [request.requestId, request.body, request.withheld] : [request.requestId, request.body]) } },
    resolveTool: async () => { throw new Error('unused') }, dispatch: async () => { throw new Error('unused') } })
const reply = { status: 200, body: JSON.stringify({ id: 'synthetic', type: 'message', role: 'assistant', model: 'synthetic-model',
  content: [{ type: 'text', text: 'The loader chat was stopped while it printed its config.' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } }) }

test('the chat read that stuck the desk reaches the provider, and the child and host measure the same body', async t => {
  let built = '', delivered = ''
  const refusals: unknown[] = []
  const s = await providerRig(t, async request => { delivered = request.body; return reply }, { onRequestRefused: refusal => refusals.push(refusal) })
  const result = await childMessages(s, body => { built = body }).request({ messages: stuckHistory as any, maxTokens: 32 }, new AbortController().signal)
  assert.equal(result.status, 'completed')
  assert.deepEqual(refusals, [])
  assert.equal(delivered, built, 'one serialisation: the host sends the body the child sized')
  assert.equal(Buffer.byteLength(delivered), new TextEncoder().encode(built).length)
  assert.match(delivered, /authorization: … keys}/)
  assert.equal(s.journal.state.budget?.requests.length, 0); assert.equal(s.supervisor.live, true)
})

test('a request the host refuses before sending is settled at zero, logged by its check, and the next one is sent', async t => {
  let calls = 0
  const refusals: any[] = []
  const s = await providerRig(t, async () => { calls++; return reply }, { onRequestRefused: refusal => refusals.push(refusal) })
  const spent = s.journal.state.budget!.leadUsdMicros
  // A child that counts short: the host refuses the body as larger than its reservation.
  const short = await childMessages(s, () => {}, async body => new TextEncoder().encode(body).length).request({ messages: stuckHistory as any, maxTokens: 32 }, new AbortController().signal)
  assert.deepEqual(short, { status: 'failed', reason: 'lead-messages-unsent', unbilled: true })
  assert.equal(calls, 0)
  assert.equal(refusals.length, 1)
  assert.deepEqual(Object.keys(refusals[0]).sort(), ['bodyBytes', 'guard', 'requestId', 'reservedTokens'])
  assert.equal(refusals[0].guard, 'size'); assert.ok(refusals[0].bodyBytes > refusals[0].reservedTokens - 1024)
  assert.ok(!JSON.stringify(refusals).includes('loader'), 'the refusal carries sizes, never content')
  const budget = s.journal.state.budget!
  assert.equal(budget.requests.length, 0); assert.equal(budget.leadUsdMicros, spent); assert.equal(budget.reservedUsdMicros, 0)
  assert.equal(s.supervisor.live, true); assert.equal(s.stopped(), 0)
  // Nothing about the refusal sticks: the next request goes.
  assert.equal((await childMessages(s, () => {}).request({ messages: stuckHistory as any, maxTokens: 32 }, new AbortController().signal)).status, 'completed')
  assert.equal(calls, 1)
})

test('credential-shaped text the child did not withhold is refused by name, with no key in the log and nothing spent', async t => {
  let calls = 0
  const refusals: any[] = []
  const s = await providerRig(t, async () => { calls++; return reply }, { onRequestRefused: refusal => refusals.push(refusal) })
  const body = providerBody({ system: 'Deploy with password=hunter2 when asked.' })
  await childReserve(s, 'withheld', body)
  await assert.rejects(s.rpc('withheld', body))
  assert.equal(s.replies.at(-1)?.value, 'lead-provider-withheld')
  assert.equal(calls, 0)
  assert.deepEqual(refusals.map(refusal => refusal.guard), ['credential'])
  assert.ok(!JSON.stringify(refusals).includes('hunter2') && !JSON.stringify(refusals).includes(key))
})

test('a request sent with parts withheld is reported once, by counts and sizes, never by content', async t => {
  const github = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'
  const reports: any[] = [], refusals: any[] = []
  let delivered = ''
  const s = await providerRig(t, async request => { delivered = request.body; return reply }, { onRequestWithheld: report => reports.push(report), onRequestRefused: refusal => refusals.push(refusal) })
  const history = [...stuckHistory, { role: 'assistant', content: [{ type: 'text', text: 'Read it.' }] },
    { role: 'user', content: [{ type: 'text', text: `Push with ${github}` }, { type: 'text', text: 'password=пароль' }] }]
  const result = await childMessages(s, () => {}).request({ messages: history as any, maxTokens: 32 }, new AbortController().signal)
  assert.equal(result.status, 'completed')
  assert.deepEqual(refusals, [])
  assert.equal(reports.length, 1)
  assert.deepEqual(Object.keys(reports[0]).sort(), ['bodyBytes', 'requestId', 'reservedTokens', 'withheld'])
  assert.deepEqual(reports[0].withheld, [{ turn: 4, kind: 'text', count: 2 }])
  assert.equal(reports[0].bodyBytes, Buffer.byteLength(delivered))
  for (const text of [github, 'пароль', 'Push with', 'loader']) assert.ok(!JSON.stringify(reports).includes(text), text)
  assert.ok(!delivered.includes(github) && !delivered.includes('пароль'))
  // Counts are all the child can say: anything else is a protocol error, not a log line.
  await childReserve(s, 'forged')
  const replied = s.replies.length
  void s.journalRpc('provider-send', ['forged', providerBody(), [{ turn: 0, kind: 'text', count: 1, text: 'hunter2' }]]).catch(() => {})
  await providerUntil(() => s.replies.length > replied || s.killed())
  assert.equal(reports.length, 1)
})

test('the host refusing the conversation by its credential check is held, not blamed on the instructions', async t => {
  const s = await providerRig(t, async () => reply, { resolveLead: async () => 'synthetic-real-key-in-history' }) // hd-secrets-ok: a stand-in
  // Only the host knows the real key, so only the host can find it in the conversation.
  const history = [{ role: 'user', content: [{ type: 'text', text: 'The key is synthetic-real-key-in-history' }] }] // hd-secrets-ok: a stand-in
  const result = await childMessages(s, () => {}).request({ messages: history as any, maxTokens: 32 }, new AbortController().signal)
  assert.deepEqual(result, { status: 'failed', reason: 'lead-messages-held', unbilled: true })
  assert.equal(s.journal.state.budget?.requests.length, 0)
})

test('disabling settles owned work even when the child is already absent', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true)
  await s.service.setEnabled(false)
  assert.equal(s.stopped(), 1, 'owned reviewed work must stop without relying on a child exit callback')
})

test('a failed disable retries owned cleanup before reporting success', async t => {
  let attempts = 0
  const s = await rig(t, { stopOwned: async () => { if (++attempts === 1) throw new Error('synthetic cleanup pending') } })
  await s.service.setEnabled(true)
  await assert.rejects(s.service.setEnabled(false), /synthetic cleanup pending/)
  await s.service.setEnabled(false)
  assert.equal(attempts, 2)
})

test('a failed close remains failed on retry until child termination succeeds', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true)
  await s.service.send(input)
  const stop = s.process().stop.bind(s.process())
  let attempts = 0
  s.process().stop = async (reason: string) => { if (++attempts <= 2) throw Error('synthetic child still live'); await stop(reason) }
  await assert.rejects(s.service.close(), /synthetic child still live/)
  await assert.rejects(s.service.close(), /synthetic child still live/)
  await s.service.close()
  assert.equal(s.process().live, false)
})


test('a latched host feature problem refuses the existing child service before another send', async t => {
  let available = true
  const s = await rig(t, { available: () => available })
  await s.service.setEnabled(true); await s.service.send(input)
  available = false
  await assert.rejects(s.service.send(input), /lead-disabled/)
  assert.equal(s.service.managementAvailable, false)
})

test('an unlisted Lead tool replaces stale activity words with a neutral step', async t => {
  const s = await rig(t)
  await s.service.setEnabled(true); await s.service.send(input)
  const { LeadControls } = await import('../src/lead/controls.js')
  const controls = new LeadControls({ journal: s.journal, service: s.service, project: { id: 'synthetic', path: s.home }, model: 'synthetic-model',
    now: () => 100, nextId: () => 'card', push() {}, decidePerson: async () => {}, decideResult: async () => {},
    readRequestInFlight: () => s.service.requestInFlight, readActiveTool: () => s.service.activeTool, readActiveStep: () => s.service.step })
  t.after(() => controls.close())
  const supervisor = s.options()
  supervisor.onActivity(true)
  const finishKnown = supervisor.onToolActivity('lead/work/list')
  assert.equal((await controls.readThread()).activity?.step, 'Reading your work')
  finishKnown()
  const finishUnknown = supervisor.onToolActivity('lead/future/tool')
  assert.equal((await controls.readThread()).activity?.step, 'Working')
  finishUnknown()
  assert.equal((await controls.readThread()).activity?.step, 'Working')
  const finishSet = supervisor.onToolActivity('lead/reminder/set')
  assert.equal((await controls.readThread()).activity?.step, 'Setting a reminder')
  finishSet()
  const finishCancel = supervisor.onToolActivity('lead/reminder/cancel')
  assert.equal((await controls.readThread()).activity?.step, 'Canceling a reminder')
  finishCancel()
  supervisor.onReplying()
  assert.equal((await controls.readThread()).activity?.step, 'Writing the reply')
  supervisor.onActivity(false)
})

// ---- A request that could not be made, or failed: its cause, its cost and its one log line ----
const budgetEvents = (s: Awaited<ReturnType<typeof providerRig>>, records: any[]) => records.flatMap(record => record.type === 'budget' ? [record.event.type] : [])
const recordedRig = async (t: any, send: (request: any) => Promise<any>, hooks: Parameters<typeof providerRig>[2] = {}) => {
  const records: any[] = [], failures: any[] = []
  const journal = await createLeadJournal({ read: async () => [], append: async record => { records.push(record) } })
  const s = await providerRig(t, send, { ...hooks, journal, onRequestFailed: failure => failures.push(failure) })
  return { ...s, records, failures, events: () => budgetEvents(s, records) }
}
const ask = (s: Awaited<ReturnType<typeof providerRig>>, wait: (ms: number) => Promise<void> = async () => {}) =>
  createLeadMessages({ apiKey: 'host-owned-provider-key', model: 'synthetic-model', prices: { 'synthetic-model': providerPrice }, // hd-secrets-ok: public child marker, never a credential
    journal: { ...s.journal, updateBudget: (event: any) => s.journalRpc('updateBudget', [event]) } as any, now: () => Date.now(), nextId: () => `ask-${Math.random().toString(36).slice(2)}`,
    countInput: async body => new TextEncoder().encode(body).length + 1024, wait, transport: { send: request => s.journalRpc('provider-send', [request.requestId, request.body]) },
    resolveTool: async () => { throw new Error('unused') }, dispatch: async () => { throw new Error('unused') } })
    .request({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect the plan' }] }], maxTokens: 32 }, new AbortController().signal)
const providerError = (type = 'api_error') => JSON.stringify({ type: 'error', error: { type, message: 'synthetic' } })

// What happened on the owner's desk: the build could not decrypt the stored key. The request was never made, yet the
// whole reservation was written off against the goal, nothing was logged, and the person read "interrupted".
const keystoreRig = async (t: any, protection = 'synthetic keystore') => {
  const { CredentialBroker } = await import('../src/credentials.js')
  const home = await mkdtemp('/tmp/hd-lead-key-')
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = { refuses: false, calls: 0, now: 1_000_000 }
  const cipher = (name: string) => ({ protection: name, encrypt: (value: string) => Buffer.from(`sealed:${value}`),
    decrypt: (blob: Buffer) => { if (state.refuses) throw new Error(`cannot decrypt ${key}`); return blob.toString().slice(7) } })
  const path = `${home}/credentials.json`
  await new CredentialBroker(path, cipher('synthetic keystore')).storeLead('anthropic', key)
  const broker = new CredentialBroker(path, cipher(protection))
  return { state, broker, path }
}

test('a keystore that does not release the stored key ends as not sent: settled at zero, named, logged once, and the key never leaves', async t => {
  const k = await keystoreRig(t)
  const s = await recordedRig(t, async () => { k.state.calls++; return reply }, { resolveLead: () => k.broker.resolveLead('anthropic'), leadStatus: () => k.broker.leadStatus('anthropic'), now: () => k.state.now })
  const spent = s.journal.state.budget!.leadUsdMicros
  k.state.refuses = true
  const result = await ask(s)
  assert.deepEqual(result, { status: 'failed', reason: 'lead-messages-key-locked', unbilled: true })
  assert.equal(k.state.calls, 0, 'nothing was handed to the transport')
  assert.deepEqual(s.events().slice(-2), ['reserve', 'settle'], 'never uncertain, never written off')
  const budget = s.journal.state.budget!
  assert.equal(budget.requests.length, 0); assert.equal(budget.reservedUsdMicros, 0); assert.equal(budget.leadUsdMicros, spent); assert.equal(budget.spend, 'known')
  assert.equal(s.failures.length, 1)
  assert.deepEqual({ ...s.failures[0], requestId: 'x' }, { requestId: 'x', stage: 'before-send', reason: 'lead-key-locked', spent: 'nothing' })
  assert.ok(!JSON.stringify([s.failures, s.replies, result]).includes(key), 'neither the log nor the child sees the key or the cipher error')
  assert.equal(s.supervisor.live, true); assert.equal(s.stopped(), 0)
  // The key may be in use, so nothing is shown unchecked: the refusal says to unlock, never that storage is gone.
  await assert.rejects(s.service.assertPublic({ text: 'A thread' }), (error: any) => error.wireCode === 'lead-key-locked')
  // A key this process has read is never called unreadable, however often the keystore refuses and however long.
  for (let again = 0; again < 5; again++) { k.state.now += 120_000; assert.deepEqual(await ask(s), { status: 'failed', reason: 'lead-messages-key-locked', unbilled: true }) }
  assert.equal((await s.service.status('anthropic', true)).readable, true)
  assert.equal(s.journal.state.budget!.leadUsdMicros, spent)
  // The keystore opens: the very next request goes, with no restart and nothing entered again.
  k.state.refuses = false
  assert.equal((await ask(s)).status, 'completed'); assert.equal(k.state.calls, 1)
  await s.service.assertPublic({ text: 'A thread' })
  // A missing key is its own cause.
  await k.broker.deleteLead('anthropic')
  assert.deepEqual(await ask(s), { status: 'failed', reason: 'lead-messages-key-missing', unbilled: true })
  assert.equal(s.failures.at(-1).reason, 'lead-key-missing'); assert.equal(k.state.calls, 1)
})

test('a key stored under another protection is unreadable at once, and one a locked keystore holds never is, however often it is tried', async t => {
  // Another protection wrote the blob: final, decided without a single decrypt, and the thread stays readable.
  const other = await keystoreRig(t, 'another keystore')
  const mismatch = await recordedRig(t, async () => reply, { resolveLead: async () => key, leadStatus: () => other.broker.leadStatus('anthropic') })
  assert.equal((await mismatch.service.status('anthropic')).readable, false)
  await mismatch.service.assertPublic({ text: 'A thread the person can still read' })

  // The same protection, and a keystore that does not open even a word of its own: nothing is known of the key, and it
  // could not be entered again either. A computer that stays locked does not make a good key a lost one.
  const k = await keystoreRig(t)
  k.state.refuses = true
  const s = await recordedRig(t, async () => reply, { resolveLead: async () => key, leadStatus: () => k.broker.leadStatus('anthropic'), now: () => k.state.now })
  const standing = async (attempt = false) => { const { configured, readable, locked } = await s.service.status('anthropic', attempt) as any; return { configured, readable, locked } }
  assert.deepEqual(await standing(), { configured: true, readable: true, locked: true })
  for (let press = 0; press < 10; press++) { k.state.now += 60_000; assert.deepEqual(await standing(true), { configured: true, readable: true, locked: true }) }
  assert.deepEqual(await standing(), { configured: true, readable: true, locked: true })
  await assert.rejects(s.service.assertPublic({ text: 'A thread' }), (error: any) => error.wireCode === 'lead-key-locked')
  // On a signed-in agent this key is not in use, so it holds nothing up; a secret is still kept out.
  let on = false
  const agent = await recordedRig(t, async () => reply, { resolveLead: async () => { if (on) throw new Error('refused'); return key }, leadStatus: () => k.broker.leadStatus('anthropic'), now: () => k.state.now, agents: { active: async () => on } })
  on = true
  await agent.service.assertPublic({ text: 'A thread' })
  await assert.rejects(agent.service.assertPublic({ text: 'sk-ant-oat01-' + 'EXAMPLE'.repeat(3) }), (error: any) => error.wireCode === 'lead-secret-refused')
  // Unlocked: the key is the good one it always was.
  k.state.refuses = false
  assert.deepEqual(await standing(), { configured: true, readable: true, locked: undefined })
  k.state.refuses = true
  assert.deepEqual(await standing(), { configured: true, readable: true, locked: undefined }, 'a key read once stays known')
})

test('a key sealed before the keychain item was made anew is asked for again on the first try; a locked keychain is not', async t => {
  const k = await keystoreRig(t)
  const { CredentialBroker } = await import('../src/credentials.js')
  let locked = false
  const refuse = (): never => { throw new Error(`cannot decrypt ${key}`) }
  const broker = new CredentialBroker(k.path, { protection: 'synthetic keystore',
    encrypt: value => locked ? refuse() : Buffer.from(`newer:${value}`),
    decrypt: blob => locked || !blob.toString().startsWith('newer:') ? refuse() : blob.toString().slice(6) })
  // The rig starts a child of its own, which needs a key; everything after that asks the store.
  let started = false
  const s = await recordedRig(t, async () => { k.state.calls++; return reply }, { resolveLead: async () => started ? broker.resolveLead('anthropic') : key, leadStatus: () => broker.leadStatus('anthropic') })
  started = true
  const standing = async () => { const { readable, locked } = await s.service.status('anthropic', true) as any; return { readable, locked } }
  assert.deepEqual(await standing(), { readable: false, locked: undefined })
  await s.service.assertPublic({ text: 'A thread the person can still read' })
  assert.deepEqual(await ask(s), { status: 'failed', reason: 'lead-messages-key-unreadable', unbilled: true })
  assert.equal(s.failures.at(-1).reason, 'lead-key-unreadable'); assert.equal(k.state.calls, 0)
  locked = true
  assert.deepEqual(await standing(), { readable: true, locked: true })
  await assert.rejects(s.service.assertPublic({ text: 'A thread' }), (error: any) => error.wireCode === 'lead-key-locked')
  assert.deepEqual(await ask(s), { status: 'failed', reason: 'lead-messages-key-locked', unbilled: true })
  // A Lead that starts anew says the same two causes apart.
  for (const [closed, code] of [[true, 'lead-key-locked'], [false, 'lead-key-unreadable']] as const) {
    locked = closed
    await s.service.setEnabled(false); await s.service.setEnabled(true)
    await assert.rejects(s.service.send(input as any), (error: any) => error.wireCode === code && !String(error.message).includes(key))
  }
})

test('a press waits for a slow keystore only while the stored key is in use, not on an agent', async t => {
  const asked: boolean[] = []
  let on = false
  const s = await recordedRig(t, async () => reply, { resolveLead: async () => key, agents: { active: async () => on, standing: async () => ({ name: 'Codex' }) } as any,
    leadStatus: (async (_provider: string, pressed = false) => { asked.push(pressed); return { configured: true, protection: 'synthetic keystore', readable: true } }) as any })
  asked.length = 0
  await s.service.status('anthropic', true); on = true; await s.service.status('anthropic', true)
  assert.deepEqual(asked, [true, false])
})

test('a Lead that cannot start for want of a key says which, and nothing is reserved', async t => {
  let problem: 'missing' | 'unreadable' | 'locked' | null = null
  const s = await recordedRig(t, async () => reply, { resolveLead: async () => { if (problem) throw Object.assign(new Error(`synthetic ${key}`), { leadKey: problem }); return key } })
  for (const cause of ['unreadable', 'missing', 'locked'] as const) {
    await s.service.setEnabled(false); await s.service.setEnabled(true)
    problem = cause
    await assert.rejects(s.service.send(input as any), (error: any) => error.wireCode === `lead-key-${cause}` && !String(error.message).includes(key))
    assert.equal(s.supervisor.live, false)
  }
  assert.ok(!s.events().includes('reserve'))
})

test('an error the provider gives before it runs a request is settled at zero under its cause, whichever transport carried it', async t => {
  for (const [status, body, reason] of [
    [401, providerError('authentication_error'), 'lead-messages-auth'],
    [403, providerError('permission_error'), 'lead-messages-auth'],
    [400, providerError('invalid_request_error'), 'lead-messages-request'],
    [404, providerError('not_found_error'), 'lead-messages-request'],
    [413, providerError('request_too_large'), 'lead-messages-request'],
    [400, JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 250000 tokens' } }), 'lead-messages-too-long'],
  ] as const) {
    let calls = 0
    // A scripted transport that says nothing about processing: the host reads the answer itself.
    const s = await recordedRig(t, async () => { calls++; return { status, body } })
    const spent = s.journal.state.budget!.leadUsdMicros
    assert.deepEqual(await ask(s), { status: 'failed', reason, unbilled: true }, `${status}`)
    assert.deepEqual(s.events().slice(-2), ['reserve', 'settle'])
    assert.equal(s.journal.state.budget!.leadUsdMicros, spent, `${status} spent nothing`); assert.equal(s.journal.state.budget!.requests.length, 0)
    assert.equal(calls, 1)
    assert.deepEqual(s.failures.map(({ requestId: _id, ...rest }: any) => rest), [{ stage: 'provider', reason: 'lead-provider-http-error', spent: 'nothing', status }])
    // Trying again spends nothing again: four more tries leave the goal's allowance where it was.
    for (let again = 0; again < 4; again++) await ask(s)
    assert.equal(s.journal.state.budget!.leadUsdMicros, spent); assert.equal(calls, 5); assert.equal(s.failures.length, 5)
    assert.ok(!s.events().some(event => event === 'uncertain' || event === 'write-off'))
  }
})

// A long request can be run and billed upstream and still be answered 500 or 504 in the provider's own shape with no
// usage. Settling that at zero would let the goal run past the limit the person set, once per Resume.
test('a server error or a timeout in the provider\'s own shape stays uncertain: named for the person, counted against the goal', async t => {
  for (const [response, reason] of [
    [{ status: 500, body: providerError('api_error') }, 'lead-messages-provider-error'], [{ status: 504, body: providerError('timeout_error') }, 'lead-messages-provider-error'],
    [{ status: 503, body: providerError('api_error') }, 'lead-messages-provider-error'], [{ status: 502, body: providerError('overloaded_error') }, 'lead-messages-provider-error'],
    [{ status: 502, body: '<html>bad gateway</html>' }, 'lead-messages-provider-error'],
    [{ status: 408, body: providerError('invalid_request_error') }, 'lead-messages-billing-unknown'], [{ status: 409, body: providerError('invalid_request_error') }, 'lead-messages-billing-unknown'],
    // A kind from the list under a status that is not its own proves nothing, nor does one that reports usage.
    [{ status: 400, body: providerError('api_error') }, 'lead-messages-billing-unknown'], [{ status: 401, body: providerError('invalid_request_error') }, 'lead-messages-billing-unknown'],
    [{ status: 400, body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error' }, usage: { input_tokens: 1 } }) }, 'lead-messages-billing-unknown'],
    // A rate limit or an overload that reports usage, or that is only a status, may have been run: never read as not started.
    [{ status: 429, body: JSON.stringify({ type: 'error', error: { type: 'rate_limit_error' }, usage: { input_tokens: 1 } }) }, 'lead-messages-billing-unknown'],
    [{ status: 529, body: JSON.stringify({ type: 'error', error: { type: 'overloaded_error' }, usage: { input_tokens: 1 } }) }, 'lead-messages-provider-error'],
    [{ status: 429, body: '<html>too many requests</html>' }, 'lead-messages-billing-unknown'],
    // A transport that says the billing is unknown is believed over the answer's shape.
    [{ status: 401, body: providerError('authentication_error'), processing: 'unknown' }, 'lead-messages-billing-unknown'],
  ] as const) {
    const s = await recordedRig(t, async () => response)
    assert.deepEqual(await ask(s), { status: 'uncertain', reason }, JSON.stringify(response))
    assert.equal(s.journal.state.budget!.requests[0]?.uncertain, true, `${response.status} is held, never settled at zero`)
    assert.ok(!s.events().includes('settle'))
    assert.deepEqual(s.failures.map(({ requestId: _id, ...rest }: any) => rest), [{ stage: 'provider', reason: 'lead-provider-http-error', spent: 'unknown', status: response.status }])
  }
})

test('a connection never made is not sent and costs nothing; a timeout after hand-over is named and its cost stays unknown', async t => {
  const unreachable = await recordedRig(t, async () => { throw Object.assign(new Error('synthetic ENOTFOUND'), { leadTransport: 'unreachable' }) })
  const spent = unreachable.journal.state.budget!.leadUsdMicros
  assert.deepEqual(await ask(unreachable), { status: 'failed', reason: 'lead-messages-unreachable', unbilled: true })
  assert.deepEqual(unreachable.events().slice(-2), ['reserve', 'settle']); assert.equal(unreachable.journal.state.budget!.leadUsdMicros, spent)
  assert.deepEqual(unreachable.failures.map(({ requestId: _id, ...rest }: any) => rest), [{ stage: 'transport', reason: 'lead-provider-unreachable', spent: 'nothing' }])

  const timeout = await recordedRig(t, async () => { throw Object.assign(new Error('synthetic timeout'), { leadTransport: 'timeout' }) })
  assert.deepEqual(await ask(timeout), { status: 'uncertain', reason: 'lead-messages-timeout' })
  assert.equal(timeout.journal.state.budget!.requests[0]?.uncertain, true)
  assert.deepEqual(timeout.failures.map(({ requestId: _id, ...rest }: any) => rest), [{ stage: 'transport', reason: 'lead-provider-timeout', spent: 'unknown' }])

  const lost = await recordedRig(t, async () => { throw new Error(`synthetic reset ${key}`) })
  assert.deepEqual(await ask(lost), { status: 'uncertain', reason: 'lead-messages-billing-unknown' })
  assert.deepEqual(lost.failures.map(({ requestId: _id, ...rest }: any) => rest), [{ stage: 'transport', reason: 'lead-transport-failed', spent: 'unknown' }])
  assert.ok(!JSON.stringify(lost.failures).includes(key), 'a transport error\'s words never reach the log')
})

test('the transport tells a connection never made from a timeout, and an error object from a gateway page', async () => {
  const { leadTransportFailure, leadProviderProcessing } = await import('../src/lead/provider-transport.js')
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT']) assert.equal(leadTransportFailure(code, false, false), 'unreachable', code)
  // This host's own clock running out proves nothing, even before the request had gone: named, and uncertain.
  assert.equal(leadTransportFailure(undefined, false, true), 'timeout'); assert.equal(leadTransportFailure('ENOTFOUND', false, true), 'timeout')
  assert.equal(leadTransportFailure(undefined, true, true), 'timeout', 'the request went out and no answer came')
  assert.equal(leadTransportFailure('ETIMEDOUT', true, false), 'timeout')
  // A reset or an abort, before or after the request went out, proves nothing either way.
  assert.equal(leadTransportFailure('ECONNRESET', false, false), null); assert.equal(leadTransportFailure('ECONNRESET', true, false), null)
  assert.equal(leadTransportFailure('ABORT_ERR', false, false), null); assert.equal(leadTransportFailure(undefined, false, false), null)
  assert.equal(leadTransportFailure('ENOTFOUND', true, false), null)
  // Only a status and the kind in the provider's own error that go together are read as refused before processing.
  for (const [status, type] of [[400, 'invalid_request_error'], [401, 'authentication_error'], [403, 'permission_error'], [404, 'not_found_error'], [413, 'request_too_large'], [429, 'rate_limit_error'], [529, 'overloaded_error']] as const)
    assert.equal(leadProviderProcessing(status, JSON.parse(providerError(type))), 'not-started', `${status} ${type}`)
  const invalid = JSON.parse(providerError('invalid_request_error'))
  for (const [status, body] of [
    [500, JSON.parse(providerError('api_error'))], [504, JSON.parse(providerError('timeout_error'))], [503, JSON.parse(providerError('overloaded_error'))],
    [408, invalid], [409, invalid], [402, JSON.parse(providerError('billing_error'))], [401, invalid], [400, JSON.parse(providerError('api_error'))],
    [200, invalid], [400, null], [400, 'bad request'], [400, {}], [400, { type: 'error' }], [400, { type: 'error', error: 'x' }], [400, { type: 'message', error: { type: 'invalid_request_error' } }],
    [400, [{ type: 'error' }]], [400, { ...invalid, usage: {} }],
  ] as const) assert.equal(leadProviderProcessing(status, body), undefined, JSON.stringify([status, body]))
})

test('a rate-limit wait given up on is dated by the desk\'s own clock', async t => {
  // A clock a day ahead of the system's: the wait kept for the person is counted from it, not from Date.now.
  const ahead = 86_400_000, clock = () => Date.now() + ahead
  const s = await recordedRig(t, async () => ({ status: 429, body: '', processing: 'not-started', retryAfter: '600' }), { now: clock })
  const before = clock()
  assert.deepEqual(await ask(s), { status: 'rate-limited', reason: 'lead-messages-rate-limit', unbilled: true })
  assert.equal(s.service.rateLimit?.waitMs, 600_000)
  assert.ok(s.service.rateLimit!.retryAt >= before + 600_000 && s.service.rateLimit!.retryAt <= clock() + 600_000)
})

test('a rate-limit wait is named as the step while it lasts, and one given up on is settled at zero, logged once and keeps the wait asked for', async t => {
  let limited = { status: 429, body: '', processing: 'not-started', retryAfter: '2' } as any, calls = 0
  const s = await recordedRig(t, async () => { calls++; return limited })
  // The child reports itself busy, as it does around a request.
  s.child.stdout.write(providerFrame({ version: 1, type: 'activity', busy: true }))
  await providerUntil(() => s.service.requestInFlight)
  const steps: (string | null)[] = []
  const result = await ask(s, async () => { steps.push(s.service.step) })
  assert.deepEqual(result, { status: 'rate-limited', reason: 'lead-messages-rate-limit', unbilled: true })
  assert.equal(calls, 3)
  assert.deepEqual(steps, ['Waiting 2 seconds for the model service, then trying again', 'Waiting 2 seconds for the model service, then trying again'], 'each wait is said while it lasts')
  assert.deepEqual(s.events().slice(-2), ['reserve', 'settle']); assert.equal(s.journal.state.budget!.leadUsdMicros, 0)
  assert.deepEqual(s.failures.map(({ requestId: _id, ...rest }: any) => rest), [{ stage: 'provider', reason: 'lead-provider-rate-limit', spent: 'nothing', status: 429 }], 'the retries are not failures; the give-up is one')
  assert.equal(s.service.rateLimit?.waitMs, 2000)
  // A wait longer than a request may sit out is given up on at once, and the person is told how long it was.
  limited = { ...limited, retryAfter: '600' }; calls = 0
  const before = Date.now()
  assert.deepEqual(await ask(s, async () => { assert.fail('a ten minute wait is not sat out') }), { status: 'rate-limited', reason: 'lead-messages-rate-limit', unbilled: true })
  assert.equal(calls, 1); assert.equal(s.service.rateLimit?.waitMs, 600_000)
  assert.ok(s.service.rateLimit!.retryAt >= before + 600_000 && s.service.rateLimit!.retryAt <= Date.now() + 600_000)
  // The step returns to the model's once a request is sent again, and an answer ends the remembered wait.
  limited = reply
  assert.equal((await ask(s)).status, 'completed')
  assert.equal(s.service.step, 'Thinking'); assert.equal(s.service.rateLimit, null)
})

test('a reservation this host made and never handed to the transport is settled at zero when its child goes away', async t => {
  let unreadable = false
  const s = await recordedRig(t, async () => reply, { resolveLead: async () => { if (unreadable) throw Object.assign(new Error('synthetic'), { leadKey: 'unreadable' }); return key } })
  unreadable = true
  await reserveThroughChild(s, 'never-sent')
  await assert.rejects(s.rpc('never-sent', providerBody()))
  assert.equal(s.replies.at(-1)?.value, 'lead-provider-key-unreadable')
  // The child is stopped before it settles: the host, which knows it sent nothing, settles for it.
  await s.service.setEnabled(false)
  assert.deepEqual(s.events().slice(-2), ['reserve', 'settle'])
  assert.deepEqual(s.journal.state.budget?.settled.find(item => item.id === 'never-sent')?.usdMicros, 0)
  assert.equal(s.journal.state.budget?.leadUsdMicros, 0); assert.equal(s.journal.state.budget?.requests.length, 0)
})

test('a reservation handed to the transport with no answer is still written off when its child goes away', async t => {
  const s = await recordedRig(t, async () => { throw new Error('synthetic interrupted provider') })
  await reserveThroughChild(s, 'handed-over')
  await assert.rejects(s.rpc('handed-over', providerBody()))
  assert.equal(s.replies.at(-1)?.value, null, 'no name: the request may have been sent')
  const reserved = s.journal.state.budget!.reservedUsdMicros
  await s.service.setEnabled(false)
  assert.deepEqual(s.journal.state.budget?.settled.find(item => item.id === 'handed-over'), { id: 'handed-over', digest: 'write-off', usdMicros: reserved })
})
